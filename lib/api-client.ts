/**
 * Authenticated API Client
 * Wraps fetch to include Firebase ID token in Authorization header
 * and CSRF token for state-changing requests
 */

import { auth } from './firebase/config';
import { SESSION_EXPIRED_CODE } from './auth/session-policy';
import { scopedKey } from '@/family.config';

/**
 * Fired on `window` when an API route answers that the server has ended this
 * session (idle too long, past the absolute limit, or signed out elsewhere).
 * AuthContext listens and signs the browser out.
 */
export const SESSION_EXPIRED_EVENT = scopedKey('session-expired', ':');

/** True when a response is the server's "session ended" 401. Does not consume the body. */
export async function isSessionExpiredResponse(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  try {
    const body: unknown = await response.clone().json();
    return typeof body === 'object' && body !== null && (body as { code?: unknown }).code === SESSION_EXPIRED_CODE;
  } catch {
    return false;
  }
}

export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

/**
 * Get the current user's ID token
 */
async function getIdToken(): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) {
    return null;
  }
  try {
    return await user.getIdToken();
  } catch (error) {
    console.error('Failed to get ID token:', error);
    return null;
  }
}

/**
 * Get CSRF token from cookie
 * Required for POST/PUT/DELETE requests (Double Submit Cookie pattern)
 */
function getCsrfTokenFromCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const cookies = document.cookie.split(';');
  for (const cookie of cookies) {
    const [name, value] = cookie.trim().split('=');
    if (name === 'csrf-token') {
      return decodeURIComponent(value);
    }
  }
  return null;
}

/**
 * Authenticated fetch wrapper
 * Automatically includes Authorization header with Firebase ID token
 * and CSRF token for state-changing requests (POST, PUT, DELETE)
 */
export async function authFetch(
  url: string,
  options: RequestInit = {}
): Promise<Response> {
  const token = await getIdToken();

  if (!token) {
    throw new Error('Not authenticated');
  }

  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);

  // Set Content-Type for JSON requests if not already set
  if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  // Add CSRF token for state-changing requests
  const method = (options.method || 'GET').toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    let csrfToken = getCsrfTokenFromCookie();
    if (!csrfToken) {
      // The cookie lasts an hour and used to be fetched only at sign-in, so
      // after an hour in one tab every save failed until a reload. Get a
      // new one (GET /api/csrf sets the cookie) and carry on.
      try {
        await fetch('/api/csrf', { headers: { Authorization: `Bearer ${token}` } });
      } catch {
        // Fall through: the request below is refused with the usual message.
      }
      csrfToken = getCsrfTokenFromCookie();
    }
    if (csrfToken) {
      headers.set('X-CSRF-Token', csrfToken);
    } else {
      console.warn('CSRF token not found in cookie for', method, url);
    }
  }

  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (typeof window !== 'undefined' && (await isSessionExpiredResponse(response))) {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  }

  return response;
}

/**
 * GET request with authentication
 */
export async function apiGet<T = any>(url: string): Promise<ApiResponse<T>> {
  try {
    const response = await authFetch(url);
    const data = await response.json();

    if (!response.ok) {
      return { success: false, error: data.error || 'Request failed' };
    }

    return { success: true, data };
  } catch (error) {
    console.error('API GET error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Request failed',
    };
  }
}

/**
 * POST request with authentication
 */
export async function apiPost<T = any>(
  url: string,
  body: any
): Promise<ApiResponse<T>> {
  try {
    const response = await authFetch(url, {
      method: 'POST',
      body: JSON.stringify(body),
    });

    // Handle streaming responses (like birthday emails)
    const contentType = response.headers.get('content-type');
    if (contentType?.includes('text/event-stream')) {
      return { success: true, data: response as any };
    }

    const data = await response.json();

    if (!response.ok) {
      return { success: false, error: data.error || 'Request failed' };
    }

    return { success: true, data };
  } catch (error) {
    console.error('API POST error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Request failed',
    };
  }
}

/**
 * PUT request with authentication
 */
export async function apiPut<T = any>(
  url: string,
  body: any
): Promise<ApiResponse<T>> {
  try {
    const response = await authFetch(url, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
    const data = await response.json();

    if (!response.ok) {
      return { success: false, error: data.error || 'Request failed' };
    }

    return { success: true, data };
  } catch (error) {
    console.error('API PUT error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Request failed',
    };
  }
}

/**
 * DELETE request with authentication
 */
export async function apiDelete<T = any>(url: string): Promise<ApiResponse<T>> {
  try {
    const response = await authFetch(url, {
      method: 'DELETE',
    });
    const data = await response.json();

    if (!response.ok) {
      return { success: false, error: data.error || 'Request failed' };
    }

    return { success: true, data };
  } catch (error) {
    console.error('API DELETE error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Request failed',
    };
  }
}
