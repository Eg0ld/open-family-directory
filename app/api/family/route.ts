import { NextRequest } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getRequestDb, getRequestTenant } from '@/lib/tenant';
import { verifyAuth, requireAdminWithCsrf, unauthorizedResponse, forbiddenResponse } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import type { FamilyMember } from '@/types';

export const runtime = 'nodejs';

// Tenant-keyed cache: in managed mode each family has its own entry, so a
// hot serverless instance serving multiple subdomains never leaks members
// across families. Self-host requests resolve to the 'default' key.
const CACHE_TTL = 2 * 60 * 1000;
const cache = new Map<string, { members: FamilyMember[]; ts: number }>();

async function tenantKey(): Promise<string> {
  return (await getRequestTenant()) ?? 'default';
}

export async function invalidateFamilyCache(key?: string) {
  if (key) {
    cache.delete(key);
  } else {
    cache.delete(await tenantKey());
  }
}

// GET - Get all family members (Authenticated users)
export async function GET(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await verifyAuth(request);
  if (!auth.authenticated) {
    return auth.forbidden ? forbiddenResponse(auth.error) : unauthorizedResponse(auth.error);
  }

  try {
    const { searchParams } = new URL(request.url);
    const forceRefresh = searchParams.get('fresh') === 'true';
    const now = Date.now();
    const key = await tenantKey();

    const hit = cache.get(key);
    if (!forceRefresh && hit && now - hit.ts < CACHE_TTL) {
      return Response.json({ members: hit.members, cached: true });
    }

    const db = await getRequestDb();
    const membersSnapshot = await db.collection('familyMembers').orderBy('firstName').get();
    const members: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    cache.set(key, { members, ts: now });

    return Response.json({ members });
  } catch (error) {
    console.error('Error fetching family members:', error);
    return Response.json({ error: 'Failed to fetch family members' }, { status: 500 });
  }
}

// POST - Create new family member (Admin only)
export async function POST(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  const { response } = await requireAdminWithCsrf(request);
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
      birthPlace,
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

    if (!firstName || !lastName || !gender) {
      return Response.json(
        { error: 'Missing required fields: firstName, lastName, gender' },
        { status: 400 }
      );
    }

    const db = await getRequestDb();

    const memberData: any = {
      firstName,
      lastName,
      gender,
      createdAt: new Date().toISOString(),
      createdBy: 'admin',
      updatedAt: new Date().toISOString(),
      updatedBy: 'admin',
    };

    if (birthDate) memberData.birthDate = birthDate;
    if (middleName) memberData.middleName = middleName;
    if (maidenName) memberData.maidenName = maidenName;
    if (previousName) memberData.previousName = previousName;
    if (deathDate) memberData.deathDate = deathDate;
    if (birthPlace) memberData.birthPlace = birthPlace;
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

    const docRef = await db.collection('familyMembers').add(memberData);
    const newMemberId = docRef.id;

    if (spouseId) {
      const spouseDoc = await db.collection('familyMembers').doc(spouseId).get();
      if (spouseDoc.exists) {
        const spouseUpdate: any = {
          spouseId: newMemberId,
          updatedAt: new Date().toISOString(),
          updatedBy: 'admin',
        };
        if (marriageDate) {
          spouseUpdate.marriageDate = marriageDate;
        }
        await db.collection('familyMembers').doc(spouseId).update(spouseUpdate);
      }
    }

    await invalidateFamilyCache();

    return Response.json({
      success: true,
      member: { id: newMemberId, ...memberData },
    });
  } catch (error: any) {
    console.error('Error creating family member:', error);
    return Response.json(
      { error: error.message || 'Failed to create family member' },
      { status: 500 }
    );
  }
}

// PUT - Update family member (Admin only)
export async function PUT(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  const { response } = await requireAdminWithCsrf(request);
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
      birthPlace,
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

    const db = await getRequestDb();

    const currentMemberDoc = await db.collection('familyMembers').doc(memberId).get();
    const currentMember = currentMemberDoc.exists ? currentMemberDoc.data() : null;
    const oldSpouseId = currentMember?.spouseId || '';

    const updateData: any = {
      updatedAt: new Date().toISOString(),
      updatedBy: 'admin',
    };

    if (firstName !== undefined) updateData.firstName = firstName;
    if (middleName !== undefined) updateData.middleName = middleName;
    if (lastName !== undefined) updateData.lastName = lastName;
    if (maidenName !== undefined) updateData.maidenName = maidenName || FieldValue.delete();
    if (previousName !== undefined) updateData.previousName = previousName || FieldValue.delete();
    if (gender !== undefined) updateData.gender = gender;
    if (birthDate !== undefined) updateData.birthDate = birthDate;
    if (deathDate !== undefined) updateData.deathDate = deathDate;
    if (birthPlace !== undefined) updateData.birthPlace = birthPlace;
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

    await db.collection('familyMembers').doc(memberId).update(updateData);

    const newSpouseId = spouseId !== undefined ? spouseId : oldSpouseId;

    if (spouseId !== undefined && oldSpouseId !== newSpouseId) {
      const now = new Date().toISOString();

      if (oldSpouseId) {
        const oldSpouseDoc = await db.collection('familyMembers').doc(oldSpouseId).get();
        if (oldSpouseDoc.exists && oldSpouseDoc.data()?.spouseId === memberId) {
          await db.collection('familyMembers').doc(oldSpouseId).update({
            spouseId: '',
            updatedAt: now,
            updatedBy: 'admin',
          });
        }
      }

      if (newSpouseId) {
        const newSpouseDoc = await db.collection('familyMembers').doc(newSpouseId).get();
        if (newSpouseDoc.exists) {
          const spouseUpdate: any = {
            spouseId: memberId,
            updatedAt: now,
            updatedBy: 'admin',
          };
          if (marriageDate !== undefined) {
            spouseUpdate.marriageDate = marriageDate;
          } else if (currentMember?.marriageDate) {
            spouseUpdate.marriageDate = currentMember.marriageDate;
          }
          await db.collection('familyMembers').doc(newSpouseId).update(spouseUpdate);
        }
      }
    } else if (marriageDate !== undefined && newSpouseId) {
      await db.collection('familyMembers').doc(newSpouseId).update({
        marriageDate,
        updatedAt: new Date().toISOString(),
        updatedBy: 'admin',
      });
    }

    await invalidateFamilyCache();

    return Response.json({ success: true });
  } catch (error: any) {
    console.error('Error updating family member:', error);
    return Response.json(
      { error: error.message || 'Failed to update family member' },
      { status: 500 }
    );
  }
}

// DELETE - Delete family member (Admin only)
export async function DELETE(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  const { response } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const { searchParams } = new URL(request.url);
    const memberId = searchParams.get('memberId');

    if (!memberId) {
      return Response.json({ error: 'Member ID is required' }, { status: 400 });
    }

    const db = await getRequestDb();
    await db.collection('familyMembers').doc(memberId).delete();

    await invalidateFamilyCache();

    return Response.json({ success: true });
  } catch (error: any) {
    console.error('Error deleting family member:', error);
    return Response.json(
      { error: error.message || 'Failed to delete family member' },
      { status: 500 }
    );
  }
}
