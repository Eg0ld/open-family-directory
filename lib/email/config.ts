/**
 * The monthly email's settings, read in one place for the cron job, the manual
 * send and the test send.
 *
 * Two ways out: a mail server's login (SMTP_*), or an Amazon SES role
 * (SES_ROLE_ARN) the site signs in to with Vercel's identity token, which
 * leaves no password to store (lib/email/sesRole.ts). With the role set, the
 * login is not used even when it is there.
 */
import type { SMTPConfig } from '@/types';
import { sesRoleFromEnv } from './sesRole.ts';

export function mailConfigFromEnv(env: Record<string, string | undefined>, defaultFromName: string): SMTPConfig {
  return {
    host: env.SMTP_HOST || '',
    port: parseInt(env.SMTP_PORT || '587'),
    user: env.SMTP_USER || '',
    password: env.SMTP_PASSWORD || '',
    fromName: env.SMTP_FROM_NAME || defaultFromName,
    fromEmail: env.SMTP_FROM_EMAIL || '',
    replyToEmail: env.SMTP_REPLY_TO_EMAIL || '',
    replyToName: env.SMTP_REPLY_TO_NAME || '',
    sesRole: sesRoleFromEnv(env),
  };
}

/** True when the settings are enough to send with. */
export const mailReady = (c: SMTPConfig): boolean =>
  Boolean(c.fromEmail && (c.sesRole || (c.host && c.user && c.password)));
