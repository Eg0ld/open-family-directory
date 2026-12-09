import { NextRequest } from 'next/server';
import { getRequestDb, getRequestTenant } from '@/lib/tenant';
import { verifyAuth, unauthorizedResponse, forbiddenResponse } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';

export const runtime = 'nodejs';

// Tenant-keyed cache so multi-tenant deployments never serve one family's
// root member id to another. Self-host requests resolve to the 'default' key.
const CACHE_TTL = 5 * 60 * 1000;
const cache = new Map<string, { rootMemberId: string | null; ts: number }>();

// GET - Get root member ID (any authenticated user)
// Optimized to minimize Firestore reads.
export async function GET(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  // Verify the Firebase ID token and bind the caller to this tenant.
  const auth = await verifyAuth(request);
  if (!auth.authenticated) {
    return auth.forbidden ? forbiddenResponse(auth.error) : unauthorizedResponse(auth.error);
  }

  const now = Date.now();
  const key = (await getRequestTenant()) ?? 'default';

  const hit = cache.get(key);
  if (hit && now - hit.ts < CACHE_TTL) {
    return Response.json({ rootMemberId: hit.rootMemberId });
  }

  try {
    const db = await getRequestDb();
    const doc = await db.collection('settings').doc('theme').get();
    const rootMemberId = doc.exists ? (doc.data()?.rootMemberId || null) : null;

    cache.set(key, { rootMemberId, ts: now });

    return Response.json({ rootMemberId });
  } catch (error) {
    console.error('Error fetching root member setting:', error);
    return Response.json({ rootMemberId: null });
  }
}
