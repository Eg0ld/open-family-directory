import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { FieldValue, type DocumentData, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { verifyAuth, requireAdminWithCsrf, unauthorizedResponse } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import type { FamilyMember } from '@/types';
import { refreshMemberGeo } from '@/lib/geo/server';
import { withoutHiddenGeo, withoutHiddenStreet } from '@/lib/geo/mapFilters';
import { isFamilyCacheFresh, markFamilyChanged, readFamilyVersion } from '@/lib/family-cache';
import { cleanBurial } from '@/lib/geo/burial';
import { auditAction } from '@/lib/audit-log';
import { changedFieldNames } from '@/lib/audit-details';

export const runtime = 'nodejs';

// Server-side cache for family members (reduces Firestore reads dramatically).
// Per instance, for up to two minutes, and only while settings/familyCache's
// version matches the one it was read at: every write here bumps that
// version, so other instances refetch too (lib/family-cache.ts).
let cachedMembers: FamilyMember[] | null = null;
let cacheTimestamp: number = 0;
let cachedVersion: number | null = null;

// Function to invalidate cache (called after mutations)
export function invalidateFamilyCache() {
  cachedMembers = null;
  cacheTimestamp = 0;
  cachedVersion = null;
}

// After a write: this instance's copy and every other instance's.
async function familyChanged() {
  invalidateFamilyCache();
  await markFamilyChanged();
}

// A member hidden from the map also has their street address left out for
// everyone but admins, who edit the full record (lib/geo/mapFilters.ts).
function forCaller(members: FamilyMember[], isAdmin: boolean | undefined): FamilyMember[] {
  return isAdmin ? members : members.map(withoutHiddenStreet);
}

// GET - Get all family members (Authenticated users)
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  // Require authentication (any logged-in user can view family tree)
  const auth = await verifyAuth(request);
  if (!auth.authenticated) {
    return unauthorizedResponse(auth.error);
  }

  try {
    const { searchParams } = new URL(request.url);
    const forceRefresh = searchParams.get('fresh') === 'true';
    const now = Date.now();
    const currentVersion = await readFamilyVersion();

    // Return cached data if still valid (unless fresh=true)
    if (
      !forceRefresh &&
      cachedMembers !== null &&
      isFamilyCacheFresh({ cachedAt: cacheTimestamp, cachedVersion, currentVersion, now })
    ) {
      return Response.json({ members: forCaller(cachedMembers, auth.isAdmin), cached: true });
    }

    // Fetch fresh data from Firestore
    const membersSnapshot = await adminDb.collection('familyMembers').orderBy('firstName').get();
    // A member who asked to be hidden from the map has their pins removed
    // here, server-side, not just left undrawn by the client.
    const members: FamilyMember[] = (membersSnapshot.docs.map((doc: QueryDocumentSnapshot) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[]).map(withoutHiddenGeo);

    // Update cache. The version was read before the members, so a write in
    // between only makes the next request refetch.
    cachedMembers = members;
    cacheTimestamp = now;
    cachedVersion = currentVersion;

    return Response.json({ members: forCaller(members, auth.isAdmin) });
  } catch (error) {
    console.error('Error fetching family members:', error);
    return Response.json({ error: 'Failed to fetch family members' }, { status: 500 });
  }
}

// POST - Create new family member (Admin only)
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
      maidenName,
      previousName,
      gender,
      birthDate,
      deathDate,
      deathAfterSunset,
      birthPlace,
      deathPlace,
      burialPlace,
      burial,
      hideFromMap,
      marriageDate,
      photoUrl,
      biography,
      spouseId,
      spouseName,
      previousSpouseId,
      previousSpouseName,
      previousMarriageDate,
      parentIds,
      parentNames,
      email,
      phone,
      cell,
      fax,
      address,
    } = body;

    // Validate required fields
    if (!firstName || !lastName || !gender) {
      return Response.json(
        { error: 'Missing required fields: firstName, lastName, gender' },
        { status: 400 }
      );
    }

    // Create family member document
    const memberData: DocumentData = {
      firstName,
      lastName,
      gender,
      createdAt: new Date().toISOString(),
      createdBy: 'admin',
      updatedAt: new Date().toISOString(),
      updatedBy: 'admin',
    };

    // Add birthDate if provided
    if (birthDate) memberData.birthDate = birthDate;

    // Add optional fields
    if (middleName) memberData.middleName = middleName;
    if (maidenName) memberData.maidenName = maidenName;
    if (previousName) memberData.previousName = previousName;
    if (deathDate) {
      memberData.deathDate = deathDate;
      memberData.deathAfterSunset = !!deathAfterSunset;
    }
    if (birthPlace) memberData.birthPlace = birthPlace;
    if (deathDate && deathPlace) memberData.deathPlace = deathPlace;
    if (deathDate) {
      // Structured burial details win; the free-text field is legacy input
      const cleanedBurial = cleanBurial(burial);
      if (cleanedBurial) memberData.burial = cleanedBurial;
      else if (burialPlace) memberData.burialPlace = burialPlace;
    }
    if (hideFromMap === true) memberData.hideFromMap = true;
    if (marriageDate) memberData.marriageDate = marriageDate;
    if (photoUrl) memberData.photoUrl = photoUrl;
    if (biography) memberData.biography = biography;
    if (spouseId) memberData.spouseId = spouseId;
    if (spouseName) memberData.spouseName = spouseName;
    if (previousSpouseId) memberData.previousSpouseId = previousSpouseId;
    if (previousSpouseName) memberData.previousSpouseName = previousSpouseName;
    if (previousMarriageDate) memberData.previousMarriageDate = previousMarriageDate;
    if (parentIds && Array.isArray(parentIds) && parentIds.length > 0) {
      memberData.parentIds = parentIds;
    }
    if (parentNames && Array.isArray(parentNames) && parentNames.length > 0) {
      memberData.parentNames = parentNames;
    }
    if (email) memberData.email = email;
    if (phone) memberData.phone = phone;
    if (cell) memberData.cell = cell;
    if (fax) memberData.fax = fax;
    if (address && typeof address === 'object') {
      memberData.address = address;
    }

    const docRef = await adminDb.collection('familyMembers').add(memberData);
    const newMemberId = docRef.id;

    // City-level map pins (cached geocoder, never throws)
    await refreshMemberGeo(newMemberId);

    // If spouse is set, create bidirectional link
    if (spouseId) {
      const spouseDoc = await adminDb.collection('familyMembers').doc(spouseId).get();
      if (spouseDoc.exists) {
        const spouseUpdate: DocumentData = {
          spouseId: newMemberId,
          updatedAt: new Date().toISOString(),
          updatedBy: 'admin',
        };
        // Sync marriage date to spouse if provided
        if (marriageDate) {
          spouseUpdate.marriageDate = marriageDate;
        }
        await adminDb.collection('familyMembers').doc(spouseId).update(spouseUpdate);
      }
    }

    // Invalidate cache after successful mutation, on every instance
    await familyChanged();

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'member.create', {
      targetId: newMemberId,
      targetType: 'familyMember',
      details: { fields: changedFieldNames(memberData) },
    });

    return Response.json({
      success: true,
      member: { id: newMemberId, ...memberData },
    });
  } catch (error) {
    console.error('Error creating family member:', error);
    return Response.json(
      { error: error instanceof Error ? error.message : 'Failed to create family member' },
      { status: 500 }
    );
  }
}

// PUT - Update family member (Admin only)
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
      memberId,
      firstName,
      middleName,
      lastName,
      maidenName,
      previousName,
      gender,
      birthDate,
      deathDate,
      deathAfterSunset,
      birthPlace,
      deathPlace,
      burialPlace,
      burial,
      hideFromMap,
      marriageDate,
      photoUrl,
      biography,
      spouseId,
      spouseName,
      previousSpouseId,
      previousSpouseName,
      previousMarriageDate,
      parentIds,
      parentNames,
      email,
      phone,
      cell,
      fax,
      address,
    } = body;

    if (!memberId) {
      return Response.json({ error: 'Member ID is required' }, { status: 400 });
    }

    // Get the current member data to check for spouse changes
    const currentMemberDoc = await adminDb.collection('familyMembers').doc(memberId).get();
    const currentMember = currentMemberDoc.exists ? currentMemberDoc.data() : null;
    const oldSpouseId = currentMember?.spouseId || '';

    // Update Firestore document
    const updateData: DocumentData = {
      updatedAt: new Date().toISOString(),
      updatedBy: 'admin',
    };

    if (firstName !== undefined) updateData.firstName = firstName;
    if (middleName !== undefined) updateData.middleName = middleName;
    if (lastName !== undefined) updateData.lastName = lastName;
    // For maidenName and previousName, use FieldValue.delete() to actually remove the field when empty
    if (maidenName !== undefined) updateData.maidenName = maidenName || FieldValue.delete();
    if (previousName !== undefined) updateData.previousName = previousName || FieldValue.delete();
    if (gender !== undefined) updateData.gender = gender;
    if (birthDate !== undefined) updateData.birthDate = birthDate;
    if (deathDate !== undefined) {
      updateData.deathDate = deathDate;
      // Sunset flag only makes sense alongside a death date
      if (!deathDate) {
        updateData.deathAfterSunset = FieldValue.delete();
      }
    }
    if (deathAfterSunset !== undefined) {
      updateData.deathAfterSunset = (deathDate ?? currentMember?.deathDate)
        ? !!deathAfterSunset
        : FieldValue.delete();
    }
    if (birthPlace !== undefined) updateData.birthPlace = birthPlace;
    if (deathPlace !== undefined) updateData.deathPlace = deathPlace || FieldValue.delete();
    if (burial !== undefined) {
      // A structured save replaces the legacy free text (the form pre-fills
      // the structured fields from it, see lib/geo/burial.ts)
      const cleanedBurial = cleanBurial(burial);
      updateData.burial = cleanedBurial ?? FieldValue.delete();
      updateData.burialPlace = FieldValue.delete();
    } else if (burialPlace !== undefined) {
      updateData.burialPlace = burialPlace || FieldValue.delete();
    }
    if (hideFromMap !== undefined) updateData.hideFromMap = hideFromMap === true ? true : FieldValue.delete();
    if (marriageDate !== undefined) updateData.marriageDate = marriageDate;
    if (photoUrl !== undefined) updateData.photoUrl = photoUrl;
    if (biography !== undefined) updateData.biography = biography;
    if (spouseId !== undefined) updateData.spouseId = spouseId;
    if (spouseName !== undefined) updateData.spouseName = spouseName;
    if (previousSpouseId !== undefined) updateData.previousSpouseId = previousSpouseId || FieldValue.delete();
    if (previousSpouseName !== undefined) updateData.previousSpouseName = previousSpouseName || FieldValue.delete();
    if (previousMarriageDate !== undefined) updateData.previousMarriageDate = previousMarriageDate || FieldValue.delete();
    if (parentIds !== undefined) updateData.parentIds = parentIds;
    if (parentNames !== undefined) updateData.parentNames = parentNames;
    if (email !== undefined) updateData.email = email;
    if (phone !== undefined) updateData.phone = phone;
    if (cell !== undefined) updateData.cell = cell;
    if (fax !== undefined) updateData.fax = fax;
    if (address !== undefined) updateData.address = address;

    await adminDb.collection('familyMembers').doc(memberId).update(updateData);

    // Re-geocode only the places that changed (cached, never throws)
    await refreshMemberGeo(memberId);

    // Handle bidirectional spouse linking
    const newSpouseId = spouseId !== undefined ? spouseId : oldSpouseId;

    // If spouse changed, update both old and new spouse
    if (spouseId !== undefined && oldSpouseId !== newSpouseId) {
      const now = new Date().toISOString();

      // Remove link from old spouse (if they pointed to this member)
      if (oldSpouseId) {
        const oldSpouseDoc = await adminDb.collection('familyMembers').doc(oldSpouseId).get();
        if (oldSpouseDoc.exists && oldSpouseDoc.data()?.spouseId === memberId) {
          await adminDb.collection('familyMembers').doc(oldSpouseId).update({
            spouseId: '',
            updatedAt: now,
            updatedBy: 'admin',
          });
        }
      }

      // Add link to new spouse
      if (newSpouseId) {
        const newSpouseDoc = await adminDb.collection('familyMembers').doc(newSpouseId).get();
        if (newSpouseDoc.exists) {
          const spouseUpdate: DocumentData = {
            spouseId: memberId,
            updatedAt: now,
            updatedBy: 'admin',
          };
          // Sync marriage date to spouse
          if (marriageDate !== undefined) {
            spouseUpdate.marriageDate = marriageDate;
          } else if (currentMember?.marriageDate) {
            spouseUpdate.marriageDate = currentMember.marriageDate;
          }
          await adminDb.collection('familyMembers').doc(newSpouseId).update(spouseUpdate);
        }
      }
    } else if (marriageDate !== undefined && newSpouseId) {
      // Just sync marriage date if spouse didn't change but date did
      await adminDb.collection('familyMembers').doc(newSpouseId).update({
        marriageDate,
        updatedAt: new Date().toISOString(),
        updatedBy: 'admin',
      });
    }

    // Invalidate cache after successful mutation, on every instance
    await familyChanged();

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'member.update', {
      targetId: memberId,
      targetType: 'familyMember',
      details: { fields: changedFieldNames(updateData) },
    });

    return Response.json({ success: true });
  } catch (error) {
    console.error('Error updating family member:', error);
    return Response.json(
      { error: error instanceof Error ? error.message : 'Failed to update family member' },
      { status: 500 }
    );
  }
}

// DELETE - Delete family member (Admin only)
export async function DELETE(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const { searchParams } = new URL(request.url);
    const memberId = searchParams.get('memberId');

    if (!memberId) {
      return Response.json({ error: 'Member ID is required' }, { status: 400 });
    }

    await adminDb.collection('familyMembers').doc(memberId).delete();

    // Invalidate cache after successful mutation, on every instance
    await familyChanged();

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'member.delete', {
      targetId: memberId,
      targetType: 'familyMember',
    });

    return Response.json({ success: true });
  } catch (error) {
    console.error('Error deleting family member:', error);
    return Response.json(
      { error: error instanceof Error ? error.message : 'Failed to delete family member' },
      { status: 500 }
    );
  }
}
