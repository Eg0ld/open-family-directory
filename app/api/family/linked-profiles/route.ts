import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { verifyAuth, unauthorizedResponse } from '@/lib/api-auth';
import { cityOnlyAddress } from '@/lib/geo/mapFilters';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import type { User } from '@/types';

export const runtime = 'nodejs';

// GET - Get all users with linked family member profiles (for contact info display)
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  // Any authenticated user can view contact info
  const auth = await verifyAuth(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  try {
    // Get all users that have a familyMemberId set, and (for members) which
    // family members asked to be hidden from the map: their profile's street
    // address is left out too, as /api/family leaves out theirs
    // (lib/geo/mapFilters.ts withoutHiddenStreet). Admins get it whole.
    const [usersSnapshot, hiddenSnapshot] = await Promise.all([
      adminDb.collection('users').where('familyMemberId', '!=', null).get(),
      auth.isAdmin
        ? null
        : adminDb.collection('familyMembers').where('hideFromMap', '==', true).select().get(),
    ]);
    const hidden = new Set<string>(hiddenSnapshot?.docs.map((doc: QueryDocumentSnapshot) => doc.id) ?? []);

    const profiles: {
      familyMemberId: string;
      id: string;
      email: string;
      phone1?: string;
      phone2?: string;
      address?: User['address'];
    }[] = [];

    usersSnapshot.docs.forEach((doc: QueryDocumentSnapshot) => {
      const data = doc.data();
      if (data.familyMemberId) {
        const address = data.address && hidden.has(data.familyMemberId) ? cityOnlyAddress(data.address) : data.address;
        profiles.push({
          familyMemberId: data.familyMemberId,
          id: doc.id,
          email: data.email,
          phone1: data.phone1,
          phone2: data.phone2,
          address,
        });
      }
    });

    return Response.json({ profiles });
  } catch (error) {
    console.error('Error fetching linked profiles:', error);
    return Response.json(
      { error: (error instanceof Error && error.message) || 'Failed to fetch linked profiles' },
      { status: 500 }
    );
  }
}
