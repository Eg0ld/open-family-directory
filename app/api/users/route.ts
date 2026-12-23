import { NextRequest } from 'next/server';
import { FieldValue, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase/admin';
import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import type { User } from '@/types';
import { refreshMembersGeo } from '@/lib/geo/server';
import { revokeAccountSessions } from '@/lib/auth/session-store';
import { auditAction } from '@/lib/audit-log';
import { changedFieldNames, roleChange, roleOf } from '@/lib/audit-details';
import { mailingChange, mailingStamp } from '@/lib/users/mailing-change';
import { USER_EMAIL_FIELDS, addressTaken, normalizeUserEmails, type UserEmailField } from '@/lib/users/emails';
import { normalizeEmail } from '@/lib/auth/whitelist';
import { USER_NOTES_COLLECTION, notesText, withNotes } from '@/lib/users/notes';
import { deleteRefusal, isRole, roleChangeRefusal } from '@/lib/admin-guard';

/** How many users records are admins (lib/admin-guard.ts). */
async function countAdmins(): Promise<number> {
  const snap = await adminDb.collection('users').where('role', '==', 'admin').count().get();
  return snap.data().count;
}

export const runtime = 'nodejs';

// Two are enough: one may be the record being edited.
const recordsWith = async (field: UserEmailField, address: string) =>
  (await adminDb.collection('users').where(field, '==', address).limit(2).get()).docs;

// GET - Get all users (Admin only)
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication
  const { response, auth } = await requireAdmin(request);
  if (response) return response;

  try {
    const [usersSnapshot, notesSnapshot] = await Promise.all([
      adminDb.collection('users').orderBy('firstName').get(),
      adminDb.collection(USER_NOTES_COLLECTION).get(),
    ]);
    // Admin notes live in userNotes, which members cannot read (lib/users/notes.ts).
    const notesById = new Map<string, string>();
    notesSnapshot.docs.forEach((doc: QueryDocumentSnapshot) => {
      const text = notesText(doc.data());
      if (text !== undefined) notesById.set(doc.id, text);
    });
    const users: User[] = withNotes(
      usersSnapshot.docs.map((doc: QueryDocumentSnapshot) => ({ id: doc.id, ...doc.data() })) as User[],
      notesById
    );

    return Response.json({ users });
  } catch (error) {
    console.error('Error fetching users:', error);
    return Response.json({ error: 'Failed to fetch users' }, { status: 500 });
  }
}

// POST - Create new user in whitelist (Admin only)
// This creates a whitelist entry - user will create their own Firebase Auth account
export async function POST(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const body = await request.json();
    const {
      firstName,
      middleName,
      lastName,
      nickname,
      phone1,
      phone2,
      birthday,
      addressStreet,
      addressCity,
      addressRegion,
      addressPostalCode,
      addressCountry,
      notes,
      role,
      mailingList,
      familyMemberId,
    } = body;

    // Validate required fields (password no longer required - users self-register)
    if (!body.email || !firstName || !lastName) {
      return Response.json(
        { error: 'Missing required fields: email, firstName, lastName' },
        { status: 400 }
      );
    }
    if (role !== undefined && role !== '' && !isRole(role)) {
      return Response.json({ error: 'Role must be admin or user' }, { status: 400 });
    }

    // Stored lowercased and trimmed: every sign-in lookup compares that form.
    const normalized = normalizeUserEmails(body);
    if (!normalized.ok) {
      return Response.json({ error: normalized.error }, { status: 400 });
    }
    const { email2, email3 } = normalized.emails;
    const normalizedEmail = normalized.emails.email!;

    const taken = await addressTaken([normalizedEmail, email2, email3], recordsWith);
    if (taken) {
      return Response.json({ error: `${taken} is already on another member's record` }, { status: 400 });
    }

    // Create user document in Firestore (whitelist entry)
    const userData: Record<string, unknown> = {
      firstName,
      lastName,
      email: normalizedEmail,
      role: role || 'user',
      mailingList: mailingList !== undefined ? mailingList : true,
      hasAccount: false, // User hasn't created Firebase Auth account yet
      createdAt: new Date().toISOString(),
      createdBy: auth.userId || 'admin',
    };

    // Add optional fields
    if (middleName) userData.middleName = middleName;
    if (nickname) userData.nickname = nickname;
    if (email2) userData.email2 = email2;
    if (email3) userData.email3 = email3;
    if (phone1) userData.phone1 = phone1;
    if (phone2) userData.phone2 = phone2;
    if (birthday) userData.birthday = birthday;
    if (familyMemberId) userData.familyMemberId = familyMemberId;
    // Admin notes go to userNotes, never onto the record the member can read.
    const notesToSave = typeof notes === 'string' && notes.trim() ? notes : undefined;

    // Handle address
    if (addressStreet || addressCity || addressRegion || addressPostalCode || addressCountry) {
      userData.address = {
        ...(addressStreet && { street: addressStreet }),
        ...(addressCity && { city: addressCity }),
        ...(addressRegion && { region: addressRegion }),
        ...(addressPostalCode && { postalCode: addressPostalCode }),
        ...(addressCountry && { country: addressCountry }),
      };
    }

    // Create document with auto-generated ID, and its notes beside it
    const docRef = adminDb.collection('users').doc();
    const batch = adminDb.batch();
    batch.set(docRef, userData);
    if (notesToSave) {
      batch.set(adminDb.collection(USER_NOTES_COLLECTION).doc(docRef.id), {
        notes: notesToSave,
        updatedAt: userData.createdAt,
        updatedBy: auth.userId || 'admin',
      });
    }
    await batch.commit();

    // A linked member with no address of their own is mapped from this one
    if (familyMemberId) await refreshMembersGeo([familyMemberId]);

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'user.create', {
      targetId: docRef.id,
      targetType: 'user',
      details: { fields: changedFieldNames({ ...userData, notes: notesToSave }), role: roleOf(userData.role) },
    });

    return Response.json({
      success: true,
      user: { id: docRef.id, ...userData, ...(notesToSave ? { notes: notesToSave } : {}) },
    });
  } catch (error) {
    console.error('Error creating user:', error);
    return Response.json(
      { error: (error instanceof Error && error.message) || 'Failed to create user' },
      { status: 500 }
    );
  }
}

// PUT - Update user (Admin only)
export async function PUT(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const body = await request.json();
    const {
      userId,
      firstName,
      middleName,
      lastName,
      nickname,
      phone1,
      phone2,
      birthday,
      addressStreet,
      addressCity,
      addressRegion,
      addressPostalCode,
      addressCountry,
      notes,
      role,
      mailingList,
      familyMemberId,
    } = body;

    if (!userId) {
      return Response.json({ error: 'User ID is required' }, { status: 400 });
    }

    // Stored lowercased and trimmed: every sign-in lookup compares that form.
    const normalized = normalizeUserEmails(body);
    if (!normalized.ok) {
      return Response.json({ error: normalized.error }, { status: 400 });
    }
    const { email, email2, email3 } = normalized.emails;

    // Get current user data
    const userDoc = await adminDb.collection('users').doc(userId).get();
    if (!userDoc.exists) {
      return Response.json({ error: 'User not found' }, { status: 404 });
    }
    // Never leave the directory without an admin.
    const demoting = userDoc.data()?.role === 'admin' && role !== undefined && role !== 'admin';
    const roleRefusal = roleChangeRefusal({
      currentRole: userDoc.data()?.role,
      newRole: role,
      isSelf: userId === auth.whitelistId,
      adminCount: demoting ? await countAdmins() : Number.POSITIVE_INFINITY,
    });
    if (roleRefusal) {
      return Response.json({ error: roleRefusal }, { status: 400 });
    }
    // Only addresses new to this record, so one that is already shared does not block every other edit.
    const had = USER_EMAIL_FIELDS.map((field) => normalizeEmail(userDoc.data()?.[field]));
    const taken = await addressTaken([email, email2, email3].filter((each) => each && !had.includes(each)), recordsWith, userId);
    if (taken) {
      return Response.json({ error: `${taken} is already on another member's record` }, { status: 400 });
    }

    // Update Firestore document
    const updateData: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
    };

    if (firstName !== undefined) updateData.firstName = firstName;
    if (middleName !== undefined) updateData.middleName = middleName;
    if (lastName !== undefined) updateData.lastName = lastName;
    if (nickname !== undefined) updateData.nickname = nickname;
    if (email !== undefined) updateData.email = email;
    if (email2 !== undefined) updateData.email2 = email2;
    if (email3 !== undefined) updateData.email3 = email3;
    if (phone1 !== undefined) updateData.phone1 = phone1;
    if (phone2 !== undefined) updateData.phone2 = phone2;
    if (birthday !== undefined) updateData.birthday = birthday;
    // Admin notes go to userNotes (below); any legacy copy on the record,
    // which the member can read, is removed.
    if (notes !== undefined) updateData.notes = FieldValue.delete();
    if (role !== undefined) updateData.role = role;
    if (mailingList !== undefined) updateData.mailingList = mailingList;
    const mailing = mailingChange(userDoc.data()?.mailingList, mailingList);
    if (mailing) Object.assign(updateData, mailingStamp('admin', updateData.updatedAt as string));
    if (familyMemberId !== undefined) updateData.familyMemberId = familyMemberId;

    // Handle address - reconstruct the whole address object
    if (addressStreet !== undefined || addressCity !== undefined || addressRegion !== undefined || addressPostalCode !== undefined || addressCountry !== undefined) {
      updateData.address = {
        ...(addressStreet && { street: addressStreet }),
        ...(addressCity && { city: addressCity }),
        ...(addressRegion && { region: addressRegion }),
        ...(addressPostalCode && { postalCode: addressPostalCode }),
        ...(addressCountry && { country: addressCountry }),
      };
    }

    const batch = adminDb.batch();
    batch.update(adminDb.collection('users').doc(userId), updateData);
    if (notes !== undefined) {
      const notesRef = adminDb.collection(USER_NOTES_COLLECTION).doc(userId);
      if (typeof notes === 'string' && notes.trim()) {
        batch.set(notesRef, { notes, updatedAt: updateData.updatedAt, updatedBy: auth.userId || 'admin' });
      } else {
        batch.delete(notesRef);
      }
    }
    await batch.commit();

    const actor = { userId: auth.userId, email: auth.email };
    await auditAction(request, actor, 'user.update', {
      targetId: userId,
      targetType: 'user',
      details: { fields: changedFieldNames(updateData) },
    });
    // The monthly-email switch gets its own record too: who turned it on or off.
    if (mailing) {
      await auditAction(request, actor, 'user.mailing_change', {
        targetId: userId,
        targetType: 'user',
        details: { ...mailing, self: false },
      });
    }
    // A role change gets its own record, with before and after: it is the
    // one edit that changes what an account can do.
    const roleChanged = roleChange(userDoc.data()?.role, role);
    if (roleChanged) {
      await auditAction(request, actor, 'user.role_change', {
        targetId: userId,
        targetType: 'user',
        details: { ...roleChanged },
      });
      // A demoted admin is signed out everywhere. Their role is read from
      // the record on every request, so the admin routes already refuse
      // them; this also ends the pages they have open.
      const linkedUid = userDoc.data()?.authUid;
      if (roleChanged.kind === 'demotion' && typeof linkedUid === 'string' && linkedUid) {
        const revoked = await revokeAccountSessions(linkedUid);
        await auditAction(request, actor, 'user.sessions_revoked', {
          targetId: userId,
          targetType: 'user',
          details: { why: 'demotion' },
          success: revoked,
        });
      }
    }

    // The linked member's home pin may come from this profile's address
    // (city level, lib/geo): refresh both the old and the new link.
    if (updateData.address !== undefined || familyMemberId !== undefined) {
      await refreshMembersGeo([userDoc.data()?.familyMemberId, familyMemberId]);
    }

    // If user has a linked Firebase Auth account and email changed, update it there too
    const userData = userDoc.data();
    if (userData?.authUid && email !== undefined && getApps().length > 0) {
      try {
        // A new address is not verified just because the old one was: the
        // account has to prove it again before the address counts on its own.
        const account = await getAuth().getUser(userData.authUid);
        if (normalizeEmail(account.email) !== email) {
          await getAuth().updateUser(userData.authUid, { email, emailVerified: false });
        }
      } catch (authError) {
        // Log but don't fail - the user can re-auth with the new email
        console.warn('Could not update email in Firebase Auth:', authError instanceof Error ? authError.message : authError);
      }
    }

    return Response.json({ success: true });
  } catch (error) {
    console.error('Error updating user:', error);
    return Response.json(
      { error: (error instanceof Error && error.message) || 'Failed to update user' },
      { status: 500 }
    );
  }
}

// DELETE - Delete user (Admin only)
export async function DELETE(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('userId');

    if (!userId) {
      return Response.json({ error: 'User ID is required' }, { status: 400 });
    }

    // Get the user document to check for linked Firebase Auth account
    const userDoc = await adminDb.collection('users').doc(userId).get();

    if (!userDoc.exists) {
      return Response.json({ error: 'User not found' }, { status: 404 });
    }

    const userData = userDoc.data();

    // Never delete yourself or the last admin.
    const refusal = deleteRefusal({
      role: userData?.role,
      isSelf: userId === auth.whitelistId,
      adminCount: userData?.role === 'admin' ? await countAdmins() : Number.POSITIVE_INFINITY,
    });
    if (refusal) {
      return Response.json({ error: refusal }, { status: 400 });
    }

    // If user has a linked Firebase Auth account, sign it out everywhere
    // (in case the delete below fails) and delete it
    if (userData?.authUid && getApps().length > 0) {
      await revokeAccountSessions(userData.authUid);
      try {
        await getAuth().deleteUser(userData.authUid);
      } catch (authError) {
        // If user doesn't exist in Auth, that's okay - continue with Firestore deletion
        if ((authError as { code?: unknown })?.code !== 'auth/user-not-found') {
          console.error('Failed to delete Firebase Auth account:', authError instanceof Error ? authError.message : authError);
          // Don't throw - still delete from Firestore
        }
      }
    }

    // Delete from Firestore, with the admin notes about them
    const batch = adminDb.batch();
    batch.delete(adminDb.collection('users').doc(userId));
    batch.delete(adminDb.collection(USER_NOTES_COLLECTION).doc(userId));
    await batch.commit();
    // The linked member may have been mapped from this profile's address
    await refreshMembersGeo([userData?.familyMemberId]);

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'user.delete', {
      targetId: userId,
      targetType: 'user',
      details: { role: roleOf(userData?.role), hadAccount: !!userData?.authUid },
    });

    return Response.json({ success: true });
  } catch (error) {
    console.error('Error deleting user:', error);
    return Response.json(
      { error: (error instanceof Error && error.message) || 'Failed to delete user' },
      { status: 500 }
    );
  }
}
