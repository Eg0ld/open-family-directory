/**
 * Production-Ready Rate Limiting with Upstash Redis
 *
 * This module provides distributed rate limiting that works across
 * multiple server instances (perfect for Vercel serverless).
 *
 * Setup:
 * 1. Create account at https://console.upstash.com/
 * 2. Create a Redis database
 * 3. Copy REST URL and token to environment variables:
 *    - UPSTASH_REDIS_REST_URL
 *    - UPSTASH_REDIS_REST_TOKEN
 *
 * If Upstash is not configured, standard/admin limits fall back to in-memory
 * rate limiting (logs a warning in production). In production the auth and
 * sensitive tiers instead fail closed with a 503, because an in-memory limit
 * does not hold across serverless instances.
 *
 * If Upstash is configured but FAILS (quota, network), standard/admin requests
 * go through unlimited and auth/sensitive answer 503: see lib/rate-limit-core.ts.
 *
 * analytics is off: it costs extra Redis commands on every request, including
 * every anonymous one, and nothing reads it.
 */

import { NextResponse } from 'next/server';
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { decideRateLimit, replyFor, type RateLimitResult, type RateLimitTier } from './rate-limit-core';
import { familyConfig } from '@/family.config';

// Configuration
// Supports both Vercel KV integration (KV_*) and direct Upstash (UPSTASH_*)
const UPSTASH_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// Check if Upstash is configured
const isUpstashConfigured = !!(UPSTASH_URL && UPSTASH_TOKEN);

// Warn if Upstash is not configured in production
if (IS_PRODUCTION && !isUpstashConfigured) {
  console.warn(
    '⚠️ SECURITY WARNING: Upstash Redis not configured in production!\n' +
    'Rate limiting will use in-memory storage which does NOT work across serverless instances.\n' +
    'Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN environment variables.'
  );
}

// Initialize Redis client (or null if not configured)
let redis: Redis | null = null;
if (isUpstashConfigured) {
  redis = new Redis({
    url: UPSTASH_URL!,
    token: UPSTASH_TOKEN!,
  });
}

// App-specific prefix for sharing Redis across multiple apps: RATE_LIMIT_PREFIX,
// else the deployment's appSlug (family.config.ts).
const APP_PREFIX = (process.env.RATE_LIMIT_PREFIX || '').trim() || familyConfig.appSlug;
export const REDIS_APP_PREFIX = APP_PREFIX;

/** The shared Redis client, or null when Upstash is not configured. */
export function getRedis(): Redis | null {
  return redis;
}

// Create rate limiters with different configurations

/**
 * Standard rate limit: 100 requests per minute
 * For general API endpoints
 */
export const standardRateLimiter = isUpstashConfigured
  ? new Ratelimit({
      redis: redis!,
      limiter: Ratelimit.slidingWindow(100, '1 m'),
      analytics: false,
      prefix: `${APP_PREFIX}:ratelimit:standard`,
    })
  : null;

/**
 * Auth rate limit: 10 requests per minute
 * For authentication endpoints
 */
export const authRateLimiter = isUpstashConfigured
  ? new Ratelimit({
      redis: redis!,
      limiter: Ratelimit.slidingWindow(10, '1 m'),
      analytics: false,
      prefix: `${APP_PREFIX}:ratelimit:auth`,
    })
  : null;

/**
 * Admin rate limit: 30 requests per minute
 * For admin endpoints
 */
export const adminRateLimiter = isUpstashConfigured
  ? new Ratelimit({
      redis: redis!,
      limiter: Ratelimit.slidingWindow(30, '1 m'),
      analytics: false,
      prefix: `${APP_PREFIX}:ratelimit:admin`,
    })
  : null;

/**
 * Sensitive rate limit: 5 requests per minute
 * For sensitive operations
 */
export const sensitiveRateLimiter = isUpstashConfigured
  ? new Ratelimit({
      redis: redis!,
      limiter: Ratelimit.slidingWindow(5, '1 m'),
      analytics: false,
      prefix: `${APP_PREFIX}:ratelimit:sensitive`,
    })
  : null;

/**
 * Geocoder: one request per second for the WHOLE app, as OpenStreetMap's
 * Nominatim policy requires. A token bucket of size 1 refilling once a second
 * never lets two requests through inside the same second, across instances.
 * Used by lib/geo/server.ts with blockUntilReady, not by applyRateLimit.
 */
export const geocoderRateLimiter = isUpstashConfigured
  ? new Ratelimit({
      redis: redis!,
      limiter: Ratelimit.tokenBucket(1, '1 s', 1),
      prefix: `${APP_PREFIX}:ratelimit:geocoder`,
    })
  : null;

/**
 * Get client identifier from request.
 *
 * SECURITY: The leftmost value of a client-supplied `x-forwarded-for` header is
 * attacker-controlled — rotating it gives a fresh rate-limit bucket per request
 * and defeats throttling. On Vercel the platform sets `x-vercel-forwarded-for`
 * (and the rightmost hop of `x-forwarded-for`) to the real client IP, which the
 * client cannot forge. Prefer those trusted values and never trust the leftmost
 * client-appended XFF entry.
 */
export function getClientIdentifier(request: { headers: Headers }): string {
  // 1. Vercel-managed header — set by the platform, not client-spoofable.
  const vercelForwardedFor = request.headers.get('x-vercel-forwarded-for');
  if (vercelForwardedFor) {
    // Vercel puts the real client IP as the first (and only platform-trusted) entry.
    return vercelForwardedFor.split(',')[0].trim();
  }

  // 2. `x-real-ip` is set by the proxy, not the client.
  const realIp = request.headers.get('x-real-ip');
  if (realIp) {
    return realIp.trim();
  }

  // 3. Fallback: use the RIGHTMOST x-forwarded-for entry (closest trusted hop),
  // not the leftmost client-appended one.
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor) {
    const parts = forwardedFor.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  return 'unknown-ip';
}

export type { RateLimitResult } from './rate-limit-core';

// In-memory fallback store
const inMemoryStore = new Map<string, { count: number; resetAt: number }>();

/**
 * In-memory rate limit check (fallback when Upstash not configured)
 */
function checkInMemoryRateLimit(
  identifier: string,
  limit: number,
  windowMs: number
): RateLimitResult {
  const now = Date.now();
  const key = identifier;
  const entry = inMemoryStore.get(key);

  // Clean up old entries periodically
  if (inMemoryStore.size > 10000) {
    for (const [k, v] of inMemoryStore.entries()) {
      if (v.resetAt < now) {
        inMemoryStore.delete(k);
      }
    }
  }

  if (!entry || entry.resetAt < now) {
    inMemoryStore.set(key, {
      count: 1,
      resetAt: now + windowMs,
    });
    return {
      success: true,
      limit,
      remaining: limit - 1,
      reset: Math.floor((now + windowMs) / 1000),
    };
  }

  entry.count++;

  if (entry.count > limit) {
    return {
      success: false,
      limit,
      remaining: 0,
      reset: Math.floor(entry.resetAt / 1000),
    };
  }

  return {
    success: true,
    limit,
    remaining: limit - entry.count,
    reset: Math.floor(entry.resetAt / 1000),
  };
}

const LIMITERS: Record<RateLimitTier, Ratelimit | null> = {
  standard: standardRateLimiter,
  auth: authRateLimiter,
  admin: adminRateLimiter,
  sensitive: sensitiveRateLimiter,
};

/**
 * Apply rate limiting to a request. `response` is the answer to send (429 or
 * 503), or null to carry on. Never throws for an Upstash failure.
 */
export async function applyRateLimit(
  request: { headers: Headers },
  type: RateLimitTier = 'standard'
): Promise<{ response: NextResponse | null; result: RateLimitResult }> {
  const decision = await decideRateLimit({
    tier: type,
    identifier: getClientIdentifier(request),
    limiter: LIMITERS[type],
    isProduction: IS_PRODUCTION,
    inMemory: checkInMemoryRateLimit,
  });
  const reply = replyFor(decision);
  return {
    response: reply ? NextResponse.json(reply.body, { status: reply.status, headers: reply.headers }) : null,
    result: decision.result,
  };
}

/**
 * Check if Upstash is configured
 */
export function isDistributedRateLimitingEnabled(): boolean {
  return isUpstashConfigured;
}
