/**
 * Server-side API Authentication Helper
 * Verifies Firebase ID tokens for secure API endpoints
 */

import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { NextRequest, NextResponse } from 'next/server';
import { assertTenantMembership } from './tenant';
import { requireCsrf } from './csrf';

export interface AuthResult {
  authenticated: boolean;
  userId?: string;
  email?: string;
  isAdmin?: boolean;
  /** Set when the token is valid but the caller is not a member of the
   *  Host-derived tenant. Callers should respond 403, not 401. */
  forbidden?: boolean;
  error?: string;
}

/**
 * Verify Firebase ID token from Authorization header
 * Usage: const auth = await verifyAuth(request)
 *
 * @param checkAdminStatus - If true, fetches user doc to check admin role (costs 1 read).
 *                           If false, skips admin check to save reads. Default: false.
 */
export async function verifyAuth(request: NextRequest, checkAdminStatus: boolean = false): Promise<AuthResult> {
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

    // CRITICAL: bind the caller to the Host-derived tenant. All tenants share
    // one Firebase project, so verifyIdToken accepts a token minted for ANY
    // tenant. Without this check a valid user of family A could read family B's
    // data simply by hitting B's subdomain. assertTenantMembership returns the
    // caller's role within this tenant, or null if they are not a member.
    const tenantRole = await assertTenantMembership(
      decodedToken.uid,
      (decodedToken as { tenantRoles?: Record<string, string> }).tenantRoles,
      { email: decodedToken.email, emailVerified: decodedToken.email_verified }
    );
    if (tenantRole === null) {
      return {
        authenticated: false,
        forbidden: true,
        error: 'You are not authorized to access this directory',
      };
    }

    // Role resolved during the membership check above — no extra read needed.
    const isAdmin = checkAdminStatus ? tenantRole === 'admin' : false;

    return {
      authenticated: true,
      userId: decodedToken.uid,
      email: decodedToken.email,
      isAdmin,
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
  return NextResponse.json({ success: false, error }, { status: 401 });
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
    return auth.forbidden ? forbiddenResponse(auth.error) : unauthorizedResponse(auth.error);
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
    return {
      response: auth.forbidden ? forbiddenResponse(auth.error) : unauthorizedResponse(auth.error),
      auth,
    };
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
