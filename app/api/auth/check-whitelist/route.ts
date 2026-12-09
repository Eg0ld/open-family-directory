import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import type { QuerySnapshot, DocumentData } from 'firebase-admin/firestore';
import { familyConfig } from '@/family.config';

export const runtime = 'nodejs';

/**
 * Verify the bearer token (if any) and confirm the caller actually owns the
 * email being queried. Only such a caller may receive the full profile record;
 * everyone else gets a minimal allowed/not-allowed answer. Returns true when
 * the request is authenticated AS the requested email (verified).
 */
async function callerOwnsEmail(request: NextRequest, normalizedEmail: string): Promise<boolean> {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  if (getApps().length === 0) return false;
  const idToken = authHeader.substring(7);
  if (!idToken || idToken.length < 100) return false;
  try {
    const decoded = await getAuth().verifyIdToken(idToken);
    if (!decoded.email_verified) return false;
    return (decoded.email || '').toLowerCase().trim() === normalizedEmail;
  } catch {
    return false;
  }
}

type FirestoreQuery = QuerySnapshot<DocumentData, DocumentData>;

// Helper to retry Firestore operations with exponential backoff
async function withRetry<T>(
  operation: () => Promise<T>,
  maxRetries = 3,
  baseDelay = 1000
): Promise<T> {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error as Error;
      const errorCode = (error as { code?: number }).code;
      const errorMessage = (error as Error).message;
      // Only retry on quota/rate limit errors
      if (errorCode === 8 || errorMessage?.includes('RESOURCE_EXHAUSTED')) {
        const delay = baseDelay * Math.pow(2, attempt);
        console.log(`Firestore rate limited, retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`);
        await new Promise(resolve => setTimeout(resolve, delay));
      } else {
        throw error;
      }
    }
  }
  throw lastError;
}

// POST - Check if an email is in the whitelist (users collection)
// Optimized to query by email field instead of loading all users
export async function POST(request: NextRequest) {
  // Apply rate limiting (auth operations are sensitive)
  const { response: rateLimitResponse } = await applyRateLimit(request, 'auth');
  if (rateLimitResponse) return rateLimitResponse;

  try {
    const body = await request.json();
    const { email } = body;

    if (!email) {
      return Response.json({ error: 'Email is required' }, { status: 400 });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const db = await getRequestDb();

    // Query by primary email first (most common case) - uses 1 read
    let userSnapshot: FirestoreQuery = await withRetry(() =>
      db
        .collection('users')
        .where('email', '==', normalizedEmail)
        .limit(1)
        .get()
    );

    // If not found, try email2
    if (userSnapshot.empty) {
      userSnapshot = await withRetry(() =>
        db
          .collection('users')
          .where('email2', '==', normalizedEmail)
          .limit(1)
          .get()
      );
    }

    // If not found, try email3
    if (userSnapshot.empty) {
      userSnapshot = await withRetry(() =>
        db
          .collection('users')
          .where('email3', '==', normalizedEmail)
          .limit(1)
          .get()
      );
    }

    if (userSnapshot.empty) {
      return Response.json({
        allowed: false,
        message: `This email is not authorized to access ${familyConfig.siteName}. Please contact ${familyConfig.supportContact}.`,
      });
    }

    const doc = userSnapshot.docs[0];
    const userData = doc.data();

    // The full record (phones, address, role, authUid, secondary emails, etc.)
    // is PII and is only returned to a caller who has proven — via a verified
    // Firebase ID token — that they ARE this email. Unauthenticated callers (the
    // pre-sign-in gate) get only the allowed flag so the endpoint cannot be used
    // to enumerate members or harvest contact data.
    if (await callerOwnsEmail(request, normalizedEmail)) {
      return Response.json({
        allowed: true,
        user: {
          id: doc.id,
          ...userData,
          hasAccount: userData.hasAccount || false,
        },
      });
    }

    return Response.json({ allowed: true });
  } catch (error) {
    console.error('Error checking whitelist:', error);

    const errorCode = (error as { code?: number }).code;
    const errorMessage = (error as Error).message;

    // Give a user-friendly message for quota errors
    if (errorCode === 8 || errorMessage?.includes('RESOURCE_EXHAUSTED')) {
      return Response.json(
        {
          error: 'Database temporarily unavailable due to high usage. Please try again in a few minutes.',
          quotaExceeded: true
        },
        { status: 503 }
      );
    }

    return Response.json(
      { error: errorMessage || 'Failed to check whitelist' },
      { status: 500 }
    );
  }
}
