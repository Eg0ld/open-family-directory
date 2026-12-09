import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { requireAuth } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import type { User } from '@/types';

export const runtime = 'nodejs';

// GET - Get all users with linked family member profiles (for contact info display)
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  // Any authenticated user can view contact info
  const errorResponse = await requireAuth(request);
  if (errorResponse) return errorResponse;

  try {
    const db = await getRequestDb();
    // Get all users that have a familyMemberId set
    const usersSnapshot = await db.collection('users')
      .where('familyMemberId', '!=', null)
      .get();

    const profiles: {
      familyMemberId: string;
      id: string;
      email: string;
      phone1?: string;
      phone2?: string;
      address?: User['address'];
    }[] = [];

    usersSnapshot.docs.forEach((doc: any) => {
      const data = doc.data();
      if (data.familyMemberId) {
        profiles.push({
          familyMemberId: data.familyMemberId,
          id: doc.id,
          email: data.email,
          phone1: data.phone1,
          phone2: data.phone2,
          address: data.address,
        });
      }
    });

    return Response.json({ profiles });
  } catch (error: any) {
    console.error('Error fetching linked profiles:', error);
    return Response.json(
      { error: error.message || 'Failed to fetch linked profiles' },
      { status: 500 }
    );
  }
}
