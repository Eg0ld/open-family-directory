import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { findOwnRecord, firestoreWhitelistLookup } from '@/lib/auth/whitelist';
import { tokenRevoked } from '@/lib/auth/session-store';
import { RevocationUnavailableError } from '@/lib/auth/revocation';

export const runtime = 'nodejs';

// Whether a Firebase Auth account still exists for this uid. A record's
// authUid can outlive its account: accounts can be deleted in the Firebase
// console, which does not clear the record's authUid.
// Any error other than "not found" is rethrown, so the caller fails closed.
async function authUserExists(uid: string): Promise<boolean> {
  try {
    await getAuth().getUser(uid);
    return true;
  } catch (error: unknown) {
    if ((error as { code?: string })?.code === 'auth/user-not-found') return false;
    throw error;
  }
}

// POST - Link a Firebase Auth account to a whitelisted user
// Called after successful authentication to update user record
export async function POST(request: NextRequest) {
  // Apply rate limiting (auth operations are sensitive)
  const { response: rateLimitResponse } = await applyRateLimit(request, 'auth');
  if (rateLimitResponse) return rateLimitResponse;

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

    // A token that does not verify is a 401, with no detail. (It used to
    // fall through to the 500 below, which echoed the Admin SDK's message.)
    let decodedToken;
    try {
      decodedToken = await getAuth().verifyIdToken(idToken);
    } catch {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }
    // A token from a session that was signed out everywhere, or from a
    // disabled or deleted account, links nothing: the same revocation check
    // every other API request makes (lib/auth/session-store.ts).
    try {
      if (await tokenRevoked(decodedToken)) {
        return Response.json({ error: 'Unauthorized' }, { status: 401 });
      }
    } catch (error) {
      if (error instanceof RevocationUnavailableError) {
        return Response.json({ error: 'Sign-in is unavailable for a moment. Please try again.' }, { status: 503 });
      }
      throw error;
    }
    const { uid, email, email_verified: emailVerified } = decodedToken;

    if (!email) {
      return Response.json({ error: 'No email associated with account' }, { status: 400 });
    }

    // Which record is the caller's own: the one already linked to this uid,
    // or one matching the token's email if (and only if) Firebase says that
    // email is verified. Anyone can mint a token carrying an arbitrary
    // UNVERIFIED email (email/password sign-up needs no proof of ownership),
    // so an unverified caller is never matched on email: without that they
    // could bind an unlinked member record to their own uid and receive the
    // `whitelisted` claim. A record already linked to this same uid still
    // refreshes without verification, or existing email/password members
    // (the app never sent verification emails before) would be locked out.
    // An unverified caller with no link gets the same 403 whether or not the
    // email is on the list, and no email lookup is made for it, so neither
    // the answer nor its timing reveals membership.
    const own = await findOwnRecord(
      { uid, email, emailVerified: emailVerified === true },
      firestoreWhitelistLookup(adminDb)
    );
    if (own.kind === 'verification-required') {
      return Response.json(
        { error: 'Please verify your email address before signing in.' },
        { status: 403 }
      );
    }

    if (own.kind === 'not-member') {
      return Response.json({
        success: false,
        error: 'Email not found in authorized users list',
      }, { status: 403 });
    }

    const userDoc = own.record.data as { authUid?: string; role?: string; firstName?: string; lastName?: string; email?: string; mailingList?: boolean };
    const userId = own.record.id;

    // Refuse to re-bind a record that is already linked to a DIFFERENT, still
    // existing account. This blocks account takeover: someone who controls a
    // colliding email cannot hijack a member whose identity is already
    // established. Re-linking the same uid (every normal re-login) is still
    // allowed, and so is replacing a link whose account no longer exists:
    // otherwise a member whose old account was deleted would get this 409
    // at their next sign-in (their new account has a new uid).
    if (
      userDoc.authUid &&
      userDoc.authUid !== uid &&
      (await authUserExists(userDoc.authUid))
    ) {
      return Response.json(
        {
          error:
            'This member is already linked to a different sign-in account. ' +
            'Sign in the way you did before, or ask an administrator for help.',
        },
        { status: 409 }
      );
    }

    // Update the user record to mark as having an account
    await adminDb.collection('users').doc(userId).update({
      hasAccount: true,
      authUid: uid,
      accountLinkedAt: new Date().toISOString(),
    });

    // Custom claims. firestore.rules no longer reads these: the browser's only
    // Firestore access is getting its own users record, matched on the
    // authUid written above, and everything else goes through API routes.
    // Claims are never revoked (demotion or removal leaves them on the token),
    // so do not base new rules on them. Kept for now as harmless metadata.
    await getAuth().setCustomUserClaims(uid, {
      whitelisted: true,
      admin: userDoc.role === 'admin',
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
  } catch (error: unknown) {
    // Details stay in the server log; the client gets a generic message.
    console.error('Error linking account:', error);
    return Response.json({ error: 'Failed to link account' }, { status: 500 });
  }
}
