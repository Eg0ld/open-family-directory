/**
 * The site's own "forgot password" email, and the /api/auth/password-reset
 * handler built on it.
 *
 * Firebase's built-in reset email comes from the project's shared
 * firebaseapp.com address, which mail providers often file as spam. This
 * sends the same Firebase reset link from the site's own address, through
 * the mailer the birthday emails use.
 *
 * The reply is the same whether or not the address has an account, and the
 * lookup and the send run after the reply has gone (`later`), so neither the
 * answer nor its timing tells anyone which addresses belong to the family.
 * Each address gets at most a few emails an hour however often it is asked
 * for, on top of the per-IP limit.
 *
 * When the site cannot send mail itself (no mailer set up, or a preview
 * deployment, which never sends), the handler answers 503 with
 * PASSWORD_RESET_UNAVAILABLE and the browser falls back to Firebase's own
 * email, so a family without a mailer still gets its reset emails.
 *
 * Pure apart from the injected dependencies, so tests/unit can run it.
 */

import { normalizeEmail } from './whitelist.ts';
import { escapeHtml } from '../email/templates.ts';
import { PASSWORD_RESET_UNAVAILABLE } from './password-reset-reply.ts';

export { PASSWORD_RESET_UNAVAILABLE };
export const PASSWORD_RESET_INVALID_EMAIL = 'Enter a valid email address.';
/** Emails one address can receive per window, however often it is asked for. */
export const RESETS_PER_ADDRESS = 3;
export const RESET_WINDOW_MS = 60 * 60 * 1000;

export interface ResetMessage {
  to: string;
  subject: string;
  html: string;
}

export interface PasswordResetDeps {
  /** The per-IP limit: a Response to return when over it, null otherwise. */
  rateLimit(request: Request): Promise<Response | null>;
  /** False when this deployment cannot send the email itself. */
  ready(): boolean;
  /** Runs the work after the reply has been sent. */
  later(work: () => Promise<void>): void;
  /** The per-address limit, keyed by the normalized address. */
  addressAllowed(normalizedEmail: string): Promise<boolean>;
  /** The account with this address, or null when there is none or it is disabled. */
  findAccount(normalizedEmail: string): Promise<{ email: string } | null>;
  /** A Firebase password-reset link for the account's address. */
  resetLink(email: string): Promise<string>;
  send(message: ResetMessage): Promise<unknown>;
  siteName: string;
  log?(message: string): void;
}

export function isPlausibleEmail(email: string): boolean {
  return email.length > 0 && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/** The email itself: the reset link, plus a line for people who joined with Google. */
export function passwordResetEmail(to: string, link: string, siteName: string): ResetMessage {
  const site = escapeHtml(siteName);
  const href = escapeHtml(link);
  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#faf7f2;font-family:Georgia,'Times New Roman',serif;color:#2b2118;">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e8dfd3;border-radius:8px;padding:28px;">
<h1 style="font-size:22px;margin:0 0 16px;">Reset your password</h1>
<p style="font-size:16px;line-height:1.5;margin:0 0 20px;">Someone asked to reset the password for this address on the ${site}. To choose a new password, open this link. It works for one hour.</p>
<p style="margin:0 0 24px;"><a href="${href}" style="display:inline-block;background:#6b4f2a;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-family:Arial,sans-serif;font-size:15px;">Choose a new password</a></p>
<p style="font-size:16px;line-height:1.5;margin:0 0 16px;"><strong>Joined with Google?</strong> You don't need a password. On the sign-in page, choose Sign in with Google.</p>
<p style="font-size:14px;line-height:1.5;color:#6b5d50;margin:0;">If you didn't ask for this, you can ignore this email. Your password stays as it is.</p>
</div>
</body></html>`;
  return { to, subject: `Reset your password for the ${siteName}`, html };
}

export type ResetOutcome = 'sent' | 'no-account' | 'address-limited' | 'failed';

/** Looks the address up and, when it has an account, sends the email. Never throws. */
export async function sendResetIfAccount(normalizedEmail: string, deps: PasswordResetDeps): Promise<ResetOutcome> {
  try {
    if (!(await deps.addressAllowed(normalizedEmail))) return 'address-limited';
    const account = await deps.findAccount(normalizedEmail);
    if (!account) return 'no-account';
    const link = await deps.resetLink(account.email);
    await deps.send(passwordResetEmail(account.email, link, deps.siteName));
    return 'sent';
  } catch (error) {
    // The address stays out of the log.
    deps.log?.(`Password reset email failed: ${error instanceof Error ? error.name : typeof error}`);
    return 'failed';
  }
}

export function createPasswordResetHandler(deps: PasswordResetDeps) {
  return async function handle(request: Request): Promise<Response> {
    const limited = await deps.rateLimit(request);
    if (limited) return limited;
    if (!deps.ready()) return Response.json({ error: PASSWORD_RESET_UNAVAILABLE }, { status: 503 });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: PASSWORD_RESET_INVALID_EMAIL }, { status: 400 });
    }
    const email = normalizeEmail((body as { email?: unknown } | null)?.email);
    if (!isPlausibleEmail(email)) return Response.json({ error: PASSWORD_RESET_INVALID_EMAIL }, { status: 400 });

    deps.later(async () => {
      const outcome = await sendResetIfAccount(email, deps);
      deps.log?.(`Password reset request: ${outcome}`);
    });
    return Response.json({ ok: true });
  };
}
