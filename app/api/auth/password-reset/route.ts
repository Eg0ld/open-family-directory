import { createHash } from 'node:crypto';
import { NextRequest, after } from 'next/server';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { Ratelimit } from '@upstash/ratelimit';
import '@/lib/firebase/admin';
import { applyRateLimit, getRedis, REDIS_APP_PREFIX } from '@/lib/upstash-rate-limit';
import { checkRateLimit } from '@/lib/rate-limit';
import { mailConfigFromEnv, mailReady } from '@/lib/email/config';
import { sendEmail } from '@/lib/email/smtp';
import { isVercelPreview } from '@/lib/vercel-preview';
import { defaultFromName, familyConfig } from '@/family.config';
import {
  createPasswordResetHandler,
  RESET_WINDOW_MS,
  RESETS_PER_ADDRESS,
} from '@/lib/auth/password-reset';

export const runtime = 'nodejs';

// POST { email } - Email a password-reset link from the site's own address.
// The answer is the same whether or not the address has an account; the
// lookup and the send happen after it. See lib/auth/password-reset.ts.

const redis = getRedis();
const addressLimiter = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(RESETS_PER_ADDRESS, '1 h'),
      analytics: false,
      prefix: `${REDIS_APP_PREFIX}:ratelimit:password-reset`,
    })
  : null;

// The limiter's key is a hash, so the store never holds the address itself.
const addressKey = (email: string) => createHash('sha256').update(email).digest('hex');

const handler = createPasswordResetHandler({
  rateLimit: async (request) => (await applyRateLimit(request as NextRequest, 'auth')).response,
  ready: () =>
    getApps().length > 0 && !isVercelPreview() && mailReady(mailConfigFromEnv(process.env, defaultFromName())),
  later: (work) => after(work),
  addressAllowed: async (email) => {
    const key = addressKey(email);
    if (addressLimiter) return (await addressLimiter.limit(key)).success;
    return checkRateLimit(key, 'password-reset', { maxRequests: RESETS_PER_ADDRESS, windowMs: RESET_WINDOW_MS }).allowed;
  },
  findAccount: async (email) => {
    try {
      const account = await getAuth().getUserByEmail(email);
      return account.disabled || !account.email ? null : { email: account.email };
    } catch (error) {
      if ((error as { code?: string })?.code === 'auth/user-not-found') return null;
      throw error;
    }
  },
  // The link brings the person back to the site afterwards, when Firebase knows the site's
  // address; if it doesn't, the plain link still resets the password.
  resetLink: async (email) => {
    if (!familyConfig.siteUrl) return getAuth().generatePasswordResetLink(email);
    try {
      return await getAuth().generatePasswordResetLink(email, { url: `${familyConfig.siteUrl}/` });
    } catch (error) {
      const code = (error as { code?: string })?.code ?? '';
      if (code !== 'auth/unauthorized-continue-uri' && code !== 'auth/invalid-continue-uri') throw error;
      return getAuth().generatePasswordResetLink(email);
    }
  },
  send: ({ to, subject, html }) =>
    sendEmail({ to, subject, html, config: mailConfigFromEnv(process.env, defaultFromName()) }),
  siteName: familyConfig.siteName,
  log: (message) => console.log(message),
});

export async function POST(request: NextRequest) {
  return handler(request);
}
