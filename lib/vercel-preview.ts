/**
 * Is this a Vercel PREVIEW deployment (a branch or pull request build)?
 *
 * A preview usually holds production's secrets and talks to production's
 * database: Vercel builds every branch and every Dependabot pull request,
 * and a variable added in its settings goes to Production, Preview and
 * Development unless two boxes are unticked. So nothing a preview does on
 * its own may reach the family:
 *   - the email module is off (family.config.ts, from NEXT_PUBLIC_VERCEL_ENV
 *     at build time): the Mailer screen and its routes are 404s;
 *   - the monthly cron route answers 404 before it reads or writes anything
 *     (Vercel calls crons on production only; this covers a manual call);
 *   - sendEmail() refuses (lib/email/smtp.ts), for any caller added later.
 *
 * Vercel sets VERCEL_ENV at run time and NEXT_PUBLIC_VERCEL_ENV at build
 * time on every deployment; either one saying 'preview' counts. Off Vercel
 * both are unset and nothing here applies.
 *
 * Plain TypeScript with no imports, so tests/unit can load it directly.
 */
export interface VercelEnv {
  VERCEL_ENV?: string;
  NEXT_PUBLIC_VERCEL_ENV?: string;
}

export function isVercelPreview(
  env: VercelEnv = { VERCEL_ENV: process.env.VERCEL_ENV, NEXT_PUBLIC_VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV }
): boolean {
  return env.VERCEL_ENV === 'preview' || env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
}

/** What sendEmail() throws on a preview. */
export const PREVIEW_SEND_REFUSED = 'Email is never sent from a preview deployment';
