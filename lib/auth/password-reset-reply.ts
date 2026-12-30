/**
 * What the browser does with /api/auth/password-reset's answer. Kept apart
 * from lib/auth/password-reset.ts so the sign-in form loads none of the
 * email-building code.
 */

export const PASSWORD_RESET_UNAVAILABLE = 'password-reset-unavailable';

export const PASSWORD_RESET_SENT_MESSAGE =
  'If that address has an account, a reset link is on its way. Check your inbox, and your spam folder too.';

export type ResetReplyAction =
  | { kind: 'done' }
  /** The site can't send it itself: Firebase's own reset email instead. */
  | { kind: 'fallback' }
  | { kind: 'error'; message: string };

export function resetReplyAction(status: number, body: unknown): ResetReplyAction {
  if (status >= 200 && status < 300) return { kind: 'done' };
  const error = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined;
  if (status === 503 && error === PASSWORD_RESET_UNAVAILABLE) return { kind: 'fallback' };
  if (status === 429) return { kind: 'error', message: 'Too many tries. Please wait a minute and try again.' };
  return { kind: 'error', message: typeof error === 'string' && error ? error : 'Failed to send password reset email' };
}
