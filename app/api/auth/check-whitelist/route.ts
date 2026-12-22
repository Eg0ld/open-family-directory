import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { createCheckWhitelistHandler, firestoreWhitelistLookup } from '@/lib/auth/whitelist';
import { checkTokenSession } from '@/lib/auth/session-store';

export const runtime = 'nodejs';

// POST - Is the signed-in caller on the whitelist, and which record is theirs?
//
// Needs a Firebase ID token and answers only about the caller's own record
// (linked by authUid, or matched on a VERIFIED email). Without a token it
// answers 401 and looks nothing up, so it cannot be used to test whether an
// address belongs to the family. See lib/auth/whitelist.ts.
const handler = createCheckWhitelistHandler({
  rateLimit: async (request) => (await applyRateLimit(request as NextRequest, 'auth')).response,
  ready: () => getApps().length > 0 && !!adminDb,
  verifyIdToken: (idToken) => getAuth().verifyIdToken(idToken),
  lookup: firestoreWhitelistLookup(adminDb),
  sessionAlive: async (token) => {
    const verdict = await checkTokenSession(token);
    if (verdict.ok) return true;
    return verdict.reason === 'unavailable' ? 'unavailable' : false;
  },
});

export async function POST(request: NextRequest) {
  return handler(request);
}
