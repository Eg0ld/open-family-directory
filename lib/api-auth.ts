/**
 * Server-side API Authentication Helper
 * Verifies Firebase ID tokens for secure API endpoints
 */

import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from './firebase/admin';
import { requireCsrf } from './csrf';
import { checkAbsolute } from './auth/session';
import { checkTokenSession } from './auth/session-store';
import { SESSION_EXPIRED_CODE, SESSION_CHECK_UNAVAILABLE_CODE, SESSION_CHECK_UNAVAILABLE_ERROR, SESSION_EXPIRED_ERROR } from './auth/session-policy';

export interface AuthResult {
  authenticated: boolean;
  userId?: string;
  email?: string;
  isAdmin?: boolean;
  /** id of the matched `users` whitelist record (not the auth uid) */
  whitelistId?: string;
  /** When the caller actually signed in (the token's auth_time, seconds). */
  authTime?: number;
  error?: string;
}

interface WhitelistUser {
  id: string;
  role?: string;
  hasAccount?: boolean;
  authUid?: string;
}

/**
 * Look up the whitelisted `users` doc that corresponds to an authenticated token.
 *
 * This is the server-side enforcement of the family whitelist trust boundary.
 * A token is only trusted if it maps to an existing whitelist record:
 *  1. Preferred: the doc was linked to this account (authUid == uid), the
 *     canonical link written by /api/auth/link-account.
 *  2. Fallback: the token's email matches a whitelisted email
 *     (email/email2/email3) AND the token says that email is verified. This
 *     covers freshly-authenticated users whose account-link call hasn't
 *     completed yet. The verified check is essential: anyone can create an
 *     email/password account for any address, and its token carries that
 *     address with email_verified: false.
 *
 * Returns null when no whitelist record matches, which callers treat as 403.
 */
async function findWhitelistUser(
  uid: string,
  email?: string,
  emailVerified?: boolean
): Promise<WhitelistUser | null> {
  if (!adminDb) {
    console.error('Whitelist check failed: Firestore Admin not available');
    return null;
  }

  // 1. Match by linked auth UID (set during account linking).
  const byUid = await adminDb
    .collection('users')
    .where('authUid', '==', uid)
    .limit(1)
    .get();

  if (!byUid.empty) {
    const doc = byUid.docs[0];
    return { id: doc.id, ...doc.data() } as WhitelistUser;
  }

  // 2. Fallback: match by Firebase-verified email across the whitelist fields.
  // An unverified email proves nothing (see above), so it never matches.
  const normalizedEmail = email?.toLowerCase().trim();
  if (normalizedEmail && emailVerified === true) {
    for (const field of ['email', 'email2', 'email3'] as const) {
      const snap = await adminDb
        .collection('users')
        .where(field, '==', normalizedEmail)
        .limit(1)
        .get();
      if (!snap.empty) {
        const doc = snap.docs[0];
        return { id: doc.id, ...doc.data() } as WhitelistUser;
      }
    }
  }

  return null;
}

/**
 * Verify Firebase ID token from Authorization header
 * Usage: const auth = await verifyAuth(request)
 *
 * Always enforces whitelist membership server-side and derives admin status from
 * the matched whitelist doc. The legacy `_checkAdminStatus` flag is retained for
 * call-site compatibility but is no longer needed (admin role is always resolved).
 */
export async function verifyAuth(request: NextRequest, _checkAdminStatus: boolean = false): Promise<AuthResult> {
  try {
    if (getApps().length === 0) {
      console.error('Firebase Admin not initialized');
      return { authenticated: false, error: 'Server configuration error' };
    }

    const authHeader = request.headers.get('Authorization');

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return { authenticated: false, error: 'Missing or invalid Authorization header' };
    }

    const idToken = authHeader.substring(7); // Remove 'Bearer ' prefix

    if (!idToken || idToken.length < 100) {
      return { authenticated: false, error: 'Invalid token format' };
    }

    const auth = getAuth();
    const decodedToken = await auth.verifyIdToken(idToken);

    // SESSION LIMITS (lib/auth/session.ts). A valid token only proves the
    // account exists: Firebase refreshes it for ever. The absolute limit is
    // checked here from the token alone, before any lookup.
    if (!checkAbsolute(decodedToken, Date.now()).ok) {
      return { authenticated: false, error: SESSION_EXPIRED_ERROR };
    }

    // SECURITY: A valid Firebase ID token only proves the caller registered with
    // this Firebase project (sign-up is open + the web API key is public). It does
    // NOT prove they are a whitelisted family member. The whitelist is the real
    // access-control list, so we MUST enforce it server-side here — never rely on
    // the client-side checkEmailWhitelist() in AuthContext. Without this gate, any
    // self-minted token reads the full family PII directory.
    const whitelistUser = await findWhitelistUser(
      decodedToken.uid,
      decodedToken.email,
      decodedToken.email_verified
    );

    if (!whitelistUser) {
      return { authenticated: false, error: 'Account is not authorized' };
    }

    // The idle limit and sign-out, which need the session store. Only for
    // members: an account that is not on the list never gets a record.
    const session = await checkTokenSession(decodedToken);
    if (!session.ok) {
      return {
        authenticated: false,
        error: session.reason === 'unavailable' ? SESSION_CHECK_UNAVAILABLE_ERROR : SESSION_EXPIRED_ERROR,
      };
    }

    const isAdmin = whitelistUser.role === 'admin';

    return {
      authenticated: true,
      userId: decodedToken.uid,
      email: decodedToken.email,
      isAdmin,
      whitelistId: whitelistUser.id,
      authTime: decodedToken.auth_time,
    };
  } catch (error) {
    console.error('Token verification failed:', error);

    // Don't expose internal error details
    const errorMessage =
      error instanceof Error && error.message.includes('expired')
        ? 'Token expired'
        : 'Authentication failed';

    return { authenticated: false, error: errorMessage };
  }
}

/**
 * Verify authentication and require admin role
 */
export async function verifyAdminAuth(request: NextRequest): Promise<AuthResult> {
  const authResult = await verifyAuth(request, true); // true = check admin status

  if (!authResult.authenticated) {
    return authResult;
  }

  if (!authResult.isAdmin) {
    return {
      authenticated: true,
      userId: authResult.userId,
      email: authResult.email,
      isAdmin: false,
      error: 'Admin access required',
    };
  }

  return authResult;
}

/**
 * Create unauthorized response (401)
 */
export function unauthorizedResponse(error: string = 'Unauthorized'): NextResponse {
  // The check could not run: a 503 with its own code, so the browser keeps the
  // person signed in and they can retry.
  if (error === SESSION_CHECK_UNAVAILABLE_ERROR) {
    return NextResponse.json(
      { success: false, error, code: SESSION_CHECK_UNAVAILABLE_CODE },
      { status: 503 }
    );
  }
  // A session the server has ended carries a code, so the browser can tell
  // "sign in again" from "not a member" (lib/api-client.ts).
  const body = error === SESSION_EXPIRED_ERROR
    ? { success: false, error, code: SESSION_EXPIRED_CODE }
    : { success: false, error };
  return NextResponse.json(body, { status: 401 });
}

/**
 * Create forbidden response (403)
 */
export function forbiddenResponse(error: string = 'Forbidden'): NextResponse {
  return NextResponse.json({ success: false, error }, { status: 403 });
}

/**
 * Helper to check auth and return appropriate response
 * Returns null if authenticated, otherwise returns error response
 */
export async function requireAuth(request: NextRequest): Promise<NextResponse | null> {
  const auth = await verifyAuth(request);

  if (!auth.authenticated) {
    return unauthorizedResponse(auth.error);
  }

  return null;
}

/**
 * Helper to check admin auth and return appropriate response
 * Returns null if admin, otherwise returns error response
 */
export async function requireAdmin(request: NextRequest): Promise<{ response: NextResponse | null; auth: AuthResult }> {
  const auth = await verifyAdminAuth(request);

  if (!auth.authenticated) {
    return { response: unauthorizedResponse(auth.error), auth };
  }

  if (!auth.isAdmin) {
    return { response: forbiddenResponse(auth.error), auth };
  }

  return { response: null, auth };
}

/**
 * Helper to check auth AND CSRF token for state-changing operations
 * Returns null if authenticated AND CSRF valid, otherwise returns error response
 */
export async function requireAuthWithCsrf(request: NextRequest): Promise<NextResponse | null> {
  // First check CSRF
  const csrfError = requireCsrf(request);
  if (csrfError) {
    return csrfError;
  }

  // Then check auth
  return requireAuth(request);
}

/**
 * Helper to check admin auth AND CSRF token for state-changing operations
 * Returns null if admin AND CSRF valid, otherwise returns error response
 */
export async function requireAdminWithCsrf(request: NextRequest): Promise<{ response: NextResponse | null; auth: AuthResult }> {
  // First check CSRF
  const csrfError = requireCsrf(request);
  if (csrfError) {
    return {
      response: csrfError,
      auth: { authenticated: false, error: 'CSRF validation failed' }
    };
  }

  // Then check admin auth
  return requireAdmin(request);
}
