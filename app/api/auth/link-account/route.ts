import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { applyRateLimit } from '@/lib/upstash-rate-limit';

export const runtime = 'nodejs';

// POST - Link a Firebase Auth account to a whitelisted user
// Called after successful authentication to update user record
export async function POST(request: NextRequest) {
  // Apply rate limiting (auth operations are sensitive)
  const { response: rateLimitResponse } = await applyRateLimit(request, 'auth');
  if (rateLimitResponse) return rateLimitResponse;

  // Note: this endpoint authenticates with a non-ambient `Authorization: Bearer`
  // ID token (not a cookie), so it is not reachable via classic CSRF. The CSRF
  // cookie is also not yet set on first sign-in, when linking happens.

  try {
    // Verify the Firebase ID token
    const authHeader = request.headers.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const idToken = authHeader.substring(7);
    if (getApps().length === 0) {
      return Response.json({ error: 'Server configuration error' }, { status: 500 });
    }

    const decodedToken = await getAuth().verifyIdToken(idToken);
    const { uid, email, email_verified: emailVerified } = decodedToken;

    if (!email) {
      return Response.json({ error: 'No email associated with account' }, { status: 400 });
    }

    // Only a provably-owned email may claim a whitelist record. Without this,
    // anyone who can mint a token carrying an arbitrary unverified email could
    // bind an unlinked member record to their own uid.
    if (!emailVerified) {
      return Response.json(
        { error: 'Email must be verified before linking an account' },
        { status: 403 }
      );
    }

    const normalizedEmail = email.toLowerCase().trim();
    const db = await getRequestDb();

    // Find the whitelisted user with this email (optimized queries)
    let userSnapshot = await db
      .collection('users')
      .where('email', '==', normalizedEmail)
      .limit(1)
      .get();

    if (userSnapshot.empty) {
      userSnapshot = await db
        .collection('users')
        .where('email2', '==', normalizedEmail)
        .limit(1)
        .get();
    }

    if (userSnapshot.empty) {
      userSnapshot = await db
        .collection('users')
        .where('email3', '==', normalizedEmail)
        .limit(1)
        .get();
    }

    if (userSnapshot.empty) {
      // User not in whitelist - this shouldn't happen if frontend checks first
      // But we handle it gracefully
      return Response.json({
        success: false,
        error: 'Email not found in authorized users list',
      }, { status: 403 });
    }

    const userDocRef = userSnapshot.docs[0];
    const userDoc = userDocRef.data();
    const userId = userDocRef.id;

    // Refuse to re-bind a record that is already linked to a DIFFERENT account.
    // This blocks account-takeover: an attacker who controls a colliding email
    // cannot hijack a member whose identity is already established. Re-linking
    // the same uid (idempotent re-login) is still allowed.
    if (userDoc.authUid && userDoc.authUid !== uid) {
      return Response.json(
        { error: 'This member is already linked to another account' },
        { status: 409 }
      );
    }

    // Update the user record to mark as having an account
    await db.collection('users').doc(userId).update({
      hasAccount: true,
      authUid: uid,
      accountLinkedAt: new Date().toISOString(),
    });

    return Response.json({
      success: true,
      user: {
        id: userId,
        firstName: userDoc.firstName,
        lastName: userDoc.lastName,
        email: userDoc.email,
        role: userDoc.role,
        mailingList: userDoc.mailingList,
      },
    });
  } catch (error: any) {
    console.error('Error linking account:', error);

    // Handle specific Firebase errors
    if (error.code === 'auth/id-token-expired') {
      return Response.json({ error: 'Session expired' }, { status: 401 });
    }

    return Response.json(
      { error: error.message || 'Failed to link account' },
      { status: 500 }
    );
  }
}
