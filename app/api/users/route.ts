import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import type { User } from '@/types';

export const runtime = 'nodejs';

// GET - Get all users (Admin only)
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication
  const { response } = await requireAdmin(request);
  if (response) return response;

  try {
    const db = await getRequestDb();
    const usersSnapshot = await db.collection('users').orderBy('firstName').get();
    const users: User[] = usersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as User[];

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
    const db = await getRequestDb();
    const body = await request.json();
    const {
      email,
      firstName,
      middleName,
      lastName,
      nickname,
      email2,
      email3,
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
    if (!email || !firstName || !lastName) {
      return Response.json(
        { error: 'Missing required fields: email, firstName, lastName' },
        { status: 400 }
      );
    }

    // Check if email already exists in whitelist (optimized queries)
    const normalizedEmail = email.toLowerCase().trim();

    let existingUser = await db
      .collection('users')
      .where('email', '==', normalizedEmail)
      .limit(1)
      .get();

    if (existingUser.empty) {
      existingUser = await db
        .collection('users')
        .where('email2', '==', normalizedEmail)
        .limit(1)
        .get();
    }

    if (existingUser.empty) {
      existingUser = await db
        .collection('users')
        .where('email3', '==', normalizedEmail)
        .limit(1)
        .get();
    }

    if (!existingUser.empty) {
      return Response.json(
        { error: 'A user with this email already exists in the whitelist' },
        { status: 400 }
      );
    }

    // Create user document in Firestore (whitelist entry)
    const userData: any = {
      firstName,
      lastName,
      email,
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
    if (notes) userData.notes = notes;
    if (familyMemberId) userData.familyMemberId = familyMemberId;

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

    // Create document with auto-generated ID
    const docRef = await db.collection('users').add(userData);

    return Response.json({
      success: true,
      user: { id: docRef.id, ...userData },
    });
  } catch (error: any) {
    console.error('Error creating user:', error);
    return Response.json(
      { error: error.message || 'Failed to create user' },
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
    const db = await getRequestDb();
    const body = await request.json();
    const {
      userId,
      firstName,
      middleName,
      lastName,
      nickname,
      email,
      email2,
      email3,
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

    // Get current user data
    const userDoc = await db.collection('users').doc(userId).get();
    if (!userDoc.exists) {
      return Response.json({ error: 'User not found' }, { status: 404 });
    }

    // Update Firestore document
    const updateData: any = {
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
    if (notes !== undefined) updateData.notes = notes;
    if (role !== undefined) updateData.role = role;
    if (mailingList !== undefined) updateData.mailingList = mailingList;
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

    await db.collection('users').doc(userId).update(updateData);

    // If user has a linked Firebase Auth account and email changed, update it there too
    const userData = userDoc.data();
    if (userData?.authUid && email !== undefined && getApps().length > 0) {
      try {
        await getAuth().updateUser(userData.authUid, { email });
      } catch (authError: any) {
        // Log but don't fail - the user can re-auth with the new email
        console.warn('Could not update email in Firebase Auth:', authError.message);
      }
    }

    return Response.json({ success: true });
  } catch (error: any) {
    console.error('Error updating user:', error);
    return Response.json(
      { error: error.message || 'Failed to update user' },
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
    const db = await getRequestDb();
    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('userId');

    if (!userId) {
      return Response.json({ error: 'User ID is required' }, { status: 400 });
    }

    // Get the user document to check for linked Firebase Auth account
    const userDoc = await db.collection('users').doc(userId).get();

    if (!userDoc.exists) {
      return Response.json({ error: 'User not found' }, { status: 404 });
    }

    const userData = userDoc.data();

    // If user has a linked Firebase Auth account, delete it
    if (userData?.authUid && getApps().length > 0) {
      try {
        await getAuth().deleteUser(userData.authUid);
        console.log(`Deleted Firebase Auth account for user ${userId} (authUid: ${userData.authUid})`);
      } catch (authError: any) {
        // If user doesn't exist in Auth, that's okay - continue with Firestore deletion
        if (authError.code !== 'auth/user-not-found') {
          console.error('Failed to delete Firebase Auth account:', authError.message);
          // Don't throw - still delete from Firestore
        }
      }
    }

    // Delete from Firestore
    await db.collection('users').doc(userId).delete();

    return Response.json({ success: true });
  } catch (error: any) {
    console.error('Error deleting user:', error);
    return Response.json(
      { error: error.message || 'Failed to delete user' },
      { status: 500 }
    );
  }
}
