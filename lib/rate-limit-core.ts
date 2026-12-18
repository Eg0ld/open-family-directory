/**
 * What a rate-limit check decides, kept free of Next.js and Upstash imports so
 * tests/unit can run it with a fake limiter. lib/upstash-rate-limit.ts wires it
 * to the real Upstash limiters and turns the decision into a response.
 *
 * WHEN UPSTASH FAILS (quota exhausted, network refused, bad credentials), the
 * limiter's limit() throws. That used to escape applyRateLimit, which every
 * API route calls outside its try block, so one Upstash error took down every
 * route, sign-in included. Now:
 *   - standard and admin: the request goes through, unlimited. These routes
 *     all check the caller's ID token and membership themselves, so a missing
 *     limit costs little, while a 500 costs the whole site.
 *   - auth and sensitive: 503 with Retry-After, the same answer as when Upstash
 *     is not configured in production. These guard sign-in lookups and the
 *     expensive or mail-sending routes, where an unthrottled path is the risk.
 * Either way one line is logged, carrying the tier and the error's class name
 * only. Never the error's message: an UpstashError's message repeats the whole
 * command, keys included, and the key holds the caller's IP address.
 */

export type RateLimitTier = 'standard' | 'auth' | 'admin' | 'sensitive';

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
}

/** The part of an @upstash/ratelimit Ratelimit that is used here. */
export interface LimiterLike {
  limit(identifier: string): Promise<{ success: boolean; limit: number; remaining: number; reset: number }>;
}

export const TIER_LIMITS: Record<RateLimitTier, { limit: number; windowMs: number }> = {
  standard: { limit: 100, windowMs: 60_000 },
  auth: { limit: 10, windowMs: 60_000 },
  admin: { limit: 30, windowMs: 60_000 },
  sensitive: { limit: 5, windowMs: 60_000 },
};

/** Tiers that refuse (503) rather than run unlimited when limiting is unavailable. */
export function failsClosed(tier: RateLimitTier): boolean {
  return tier === 'auth' || tier === 'sensitive';
}

export type RateLimitDecision =
  | { kind: 'allow'; result: RateLimitResult }
  | { kind: 'limited'; result: RateLimitResult }
  | { kind: 'unavailable'; result: RateLimitResult };

export interface DecideOptions {
  tier: RateLimitTier;
  identifier: string;
  /** The Upstash limiter for this tier, or null when Upstash is not configured. */
  limiter: LimiterLike | null;
  isProduction: boolean;
  /** Per-instance fallback used when no limiter is configured (dev, or standard/admin in production). */
  inMemory: (key: string, limit: number, windowMs: number) => RateLimitResult;
  log?: (line: string) => void;
  now?: () => number;
}

/** The error's class name, and nothing it says. */
export function errorKind(error: unknown): string {
  const name = error instanceof Error ? error.name || error.constructor?.name : typeof error;
  return /^[A-Za-z0-9_]{1,40}$/.test(name) ? name : 'Error';
}

function unavailableResult(tier: RateLimitTier, now: number): RateLimitResult {
  const { limit, windowMs } = TIER_LIMITS[tier];
  return { success: false, limit, remaining: 0, reset: Math.floor((now + windowMs) / 1000) };
}

export async function decideRateLimit(options: DecideOptions): Promise<RateLimitDecision> {
  const { tier, identifier, limiter, isProduction, inMemory } = options;
  const log = options.log ?? ((line: string) => console.error(line));
  const now = options.now ?? Date.now;
  const { limit, windowMs } = TIER_LIMITS[tier];

  if (limiter) {
    try {
      const r = await limiter.limit(identifier);
      // Upstash gives reset in MILLISECONDS; everything here (the in-memory
      // fallback, X-RateLimit-Reset, Retry-After) uses seconds. Passing the
      // milliseconds through made Retry-After about 1.7 trillion seconds.
      const result = { success: r.success, limit: r.limit, remaining: r.remaining, reset: Math.ceil(r.reset / 1000) };
      return { kind: result.success ? 'allow' : 'limited', result };
    } catch (error) {
      if (failsClosed(tier)) {
        log(`[rate-limit] Upstash unavailable (${errorKind(error)}): ${tier} request refused with 503`);
        return { kind: 'unavailable', result: unavailableResult(tier, now()) };
      }
      log(`[rate-limit] Upstash unavailable (${errorKind(error)}): ${tier} request let through without a limit`);
      return { kind: 'allow', result: { success: true, limit, remaining: limit, reset: Math.floor((now() + windowMs) / 1000) } };
    }
  }

  // In production the per-instance in-memory store does NOT throttle across
  // Vercel's many concurrent instances, so it cannot be relied on to protect
  // auth/sensitive endpoints (membership enumeration via check-whitelist,
  // secret guessing, expensive PDF renders). Fail CLOSED for these rather
  // than silently allowing N x the intended limit.
  if (isProduction && failsClosed(tier)) {
    return { kind: 'unavailable', result: unavailableResult(tier, now()) };
  }

  const result = inMemory(`${tier}:${identifier}`, limit, windowMs);
  return { kind: result.success ? 'allow' : 'limited', result };
}

export interface RateLimitReply {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

/** The HTTP answer for a decision, or null to let the request through. */
export function replyFor(decision: RateLimitDecision, now: number = Date.now()): RateLimitReply | null {
  if (decision.kind === 'allow') return null;
  if (decision.kind === 'unavailable') {
    return {
      status: 503,
      body: {
        error: 'Rate limiting unavailable',
        message: 'This service is temporarily unavailable. Please try again in a minute.',
      },
      headers: { 'Retry-After': '60' },
    };
  }
  const { result } = decision;
  const retryAfter = Math.max(1, Math.ceil((result.reset * 1000 - now) / 1000));
  return {
    status: 429,
    body: { error: 'Too many requests', message: 'Please slow down and try again later', retryAfter },
    headers: {
      'Retry-After': String(retryAfter),
      'X-RateLimit-Limit': String(result.limit),
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Reset': String(result.reset),
    },
  };
}
