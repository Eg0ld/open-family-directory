/**
 * What the sign-in screen tells someone who cannot be let in, and how the
 * auth endpoints' answers map to it.
 *
 * The wording is deliberately vague. It never says whether an address is on
 * the family list, who is on it, or how to reach an administrator.
 */

export const NOT_A_MEMBER_MESSAGE =
  "This account doesn't have access to the family directory. " +
  'If you think it should, please contact your family administrator.';

export const LINKED_ELSEWHERE_MESSAGE =
  'This family member is already linked to a different sign-in. ' +
  'Please sign in the way you did before, or contact your family administrator.';

export const SIGN_IN_UNAVAILABLE_MESSAGE =
  "We couldn't sign you in just now. Please try again in a few minutes.";

export const UNVERIFIED_EMAIL_MESSAGE =
  'Please verify your email address before signing in.';

/** How the person is signing in; it changes what "sign in again" means. */
export type SignInMethod = 'google' | 'password';

/**
 * What to tell someone whose email is not verified yet, after a verification
 * link has been mailed to them. They come back the same way they came.
 */
export function verifyEmailMessage(email: string, method: SignInMethod): string {
  const again = method === 'google'
    ? 'Open it, then come back and sign in with Google again.'
    : 'Open it, then come back and sign in with your password.';
  return `Please verify your email address first. We've sent a verification link to ${email} ` +
    `(check your spam folder too). ${again}`;
}

/**
 * Outcome of a /api/auth/check-whitelist call, which needs the caller's ID
 * token and answers only about the caller's own record:
 *  - 'member' / 'not-member': the record linked to this account, or the
 *    VERIFIED email's record, exists or does not;
 *  - 'unverified': no linked record and the email is not verified, so the
 *    server will not say either way;
 *  - 'unavailable': the check itself failed.
 */
export type WhitelistAnswer = 'member' | 'not-member' | 'unverified' | 'unavailable';

/**
 * Classify a check-whitelist reply. Only a successful reply with
 * `allowed: false` means "not a member". Rate limits (429), the fail-closed
 * 503, quota errors, 401s and 500s are 'unavailable', so a member is never
 * told they have no access because the server had a problem.
 */
export function classifyWhitelistReply(httpOk: boolean, body: unknown): WhitelistAnswer {
  if (!httpOk || typeof body !== 'object' || body === null) return 'unavailable';
  const { allowed, verificationRequired } = body as { allowed?: unknown; verificationRequired?: unknown };
  if (allowed === true) return 'member';
  if (allowed === false) return 'not-member';
  if (verificationRequired === true) return 'unverified';
  return 'unavailable';
}

/**
 * The message for a failed /api/auth/link-account call, chosen by HTTP status.
 * The server's own error text is never shown: a 500 carries raw exception
 * messages.
 */
export function linkFailureMessage(status: number | undefined, emailVerified: boolean): string {
  // The member record is bound to another account that still exists.
  if (status === 409) return LINKED_ELSEWHERE_MESSAGE;
  // With a verified email, link-account only returns 403 when no record
  // matches. Unverified callers get 403 whether or not they are on the list.
  if (status === 403) return emailVerified ? NOT_A_MEMBER_MESSAGE : UNVERIFIED_EMAIL_MESSAGE;
  return SIGN_IN_UNAVAILABLE_MESSAGE;
}

/**
 * What to do after /api/auth/link-account refused a sign-in. A 403 for an
 * unverified email is the one refusal the person can fix themselves: mail
 * them a verification link (Google accounts included; Google does not always
 * vouch for the address) and say so. Anything else is just a message.
 */
export function linkFailureOutcome(
  status: number | undefined,
  emailVerified: boolean,
  email: string,
  method: SignInMethod
): { sendVerification: boolean; message: string } {
  if (status === 403 && !emailVerified) {
    return { sendVerification: true, message: verifyEmailMessage(email, method) };
  }
  return { sendVerification: false, message: linkFailureMessage(status, emailVerified) };
}

/**
 * Whether a signed-in session belongs to someone who is not a family member.
 * Both server checks must refuse it: check-whitelist (with the caller's
 * token) finds no record for the email, and /api/csrf, which runs verifyAuth,
 * rejects the token. verifyAuth also matches a member by the account linked
 * to their record, so a member whose sign-in email no longer matches the
 * record is not thrown out. An error from either check is not a refusal.
 */
export function isConfirmedNonMember(
  whitelist: WhitelistAnswer,
  csrfStatus: number | undefined
): boolean {
  return whitelist === 'not-member' && (csrfStatus === 401 || csrfStatus === 403);
}

/**
 * Why a signed-in session must be turned away, or null to let it in. Both
 * server checks must refuse it (see isConfirmedNonMember): a member is never
 * signed out because one check failed. An unverified account with no linked
 * record is turned away with the verify-your-email message rather than "no
 * access", since check-whitelist will not say whether its address is listed.
 */
export function sessionRefusalMessage(
  whitelist: WhitelistAnswer,
  csrfStatus: number | undefined
): string | null {
  if (isConfirmedNonMember(whitelist, csrfStatus)) return NOT_A_MEMBER_MESSAGE;
  if (whitelist === 'unverified' && (csrfStatus === 401 || csrfStatus === 403)) {
    return UNVERIFIED_EMAIL_MESSAGE;
  }
  return null;
}

/** Shown on the sign-in screen after an automatic sign-out. */
export const SIGNED_OUT_IDLE_MESSAGE =
  'You were signed out because the directory was not used for a while. Please sign in again.';

export const SIGNED_OUT_ABSOLUTE_MESSAGE =
  'For security, the directory asks everyone to sign in again from time to time. Please sign in again.';

export const SESSION_ENDED_MESSAGE =
  'Your session has ended. Please sign in again.';

/**
 * The sign-in screen's message for a session that ended for `reason`:
 * nothing after the person signed out themselves.
 */
export function signedOutMessage(reason: 'user' | 'idle' | 'absolute' | 'server'): string | null {
  if (reason === 'idle') return SIGNED_OUT_IDLE_MESSAGE;
  if (reason === 'absolute') return SIGNED_OUT_ABSOLUTE_MESSAGE;
  if (reason === 'server') return SESSION_ENDED_MESSAGE;
  return null;
}
