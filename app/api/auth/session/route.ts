import { NextRequest } from 'next/server';
import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { verifyAuth, unauthorizedResponse } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { endTokenSession, revokeAccountSessions } from '@/lib/auth/session-store';
import { SESSION_POLICY } from '@/lib/auth/session-policy';

export const runtime = 'nodejs';

// The browser's side of the session limits (lib/auth/session.ts).
//
// GET    - heartbeat. While the person is active the browser calls this every
//          few minutes, so the server's idle clock follows what they do on
//          screen and not only the API calls they happen to cause. verifyAuth
//          does the work: it refuses an ended session and renews a live one.
// DELETE - sign out. Marks this sign-in ended on the server, so its tokens
//          are refused from now on, including ones minted later from the
//          same refresh token. With ?everywhere=1 (the Sign out button) the
//          account's refresh tokens are revoked as well, which signs it out
//          on every device. An idle or absolute time-out ends only its own
//          session: one forgotten tab must not sign out the phone in use.
export async function GET(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await verifyAuth(request);
  if (!auth.authenticated) {
    return unauthorizedResponse(auth.error);
  }

  return Response.json(
    {
      ok: true,
      absoluteExpiresAt: auth.authTime
        ? auth.authTime * 1000 + SESSION_POLICY.absoluteLifetimeMs
        : null,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

// No CSRF token: the caller is identified by a bearer token a cross-site page
// cannot send, the csrf cookie may itself have expired by now, and the only
// effect is signing the caller's own session out. No whitelist check either:
// anyone holding a valid token may end that token's session.
export async function DELETE(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const header = request.headers.get('Authorization');
  const idToken = header?.startsWith('Bearer ') ? header.substring(7) : '';
  if (idToken.length < 100 || getApps().length === 0) {
    return unauthorizedResponse();
  }

  try {
    const decoded = await getAuth().verifyIdToken(idToken);
    const recorded = await endTokenSession(decoded);
    const everywhere = request.nextUrl.searchParams.get('everywhere') === '1';
    const revoked = everywhere ? await revokeAccountSessions(decoded.uid) : false;
    return Response.json({ ok: true, recorded, revoked }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return unauthorizedResponse();
  }
}
