import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { verifyAuth, unauthorizedResponse } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { familyConfig } from '@/family.config';

export const runtime = 'nodejs';

// In-memory cache for root member ID (refreshes every 5 minutes)
let cachedRootMemberId: string | null = null;
let cacheTimestamp: number = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// GET - Get root member ID (any whitelisted family member). The admin's pick
// (settings/theme.rootMemberId) wins; else the deployment's
// NEXT_PUBLIC_ROOT_MEMBER_ID; else null, and the tree picks a root itself.
// This endpoint is optimized to minimize Firestore reads
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  // Any whitelisted family member may read this; admin is not required.
  // verifyAuth checks the ID token's signature and expiry AND that it maps to
  // a whitelist record. (This used to accept any header starting "Bearer ".)
  // It runs before the cache lookup so a cached value is never served to an
  // unauthenticated caller.
  const auth = await verifyAuth(request);
  if (!auth.authenticated) {
    return unauthorizedResponse(auth.error);
  }

  // Use cached value if still valid
  const now = Date.now();
  if (cachedRootMemberId !== null && now - cacheTimestamp < CACHE_TTL) {
    return Response.json({ rootMemberId: cachedRootMemberId });
  }

  try {
    const doc = await adminDb.collection('settings').doc('theme').get();

    if (doc.exists) {
      const data = doc.data();
      cachedRootMemberId = data?.rootMemberId || familyConfig.rootMemberId || null;
    } else {
      cachedRootMemberId = familyConfig.rootMemberId || null;
    }

    cacheTimestamp = now;

    return Response.json({ rootMemberId: cachedRootMemberId });
  } catch (error) {
    console.error('Error fetching root member setting:', error);
    return Response.json({ rootMemberId: null });
  }
}
