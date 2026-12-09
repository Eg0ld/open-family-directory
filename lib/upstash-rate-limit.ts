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
 * If Upstash is not configured, falls back to in-memory rate limiting
 * (logs a warning in production).
 */

import { NextRequest, NextResponse } from 'next/server';
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';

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

// App-specific prefix for sharing Redis across multiple apps
const APP_PREFIX = process.env.RATE_LIMIT_PREFIX || 'ofd';

// Create rate limiters with different configurations

/**
 * Standard rate limit: 100 requests per minute
 * For general API endpoints
 */
export const standardRateLimiter = isUpstashConfigured
  ? new Ratelimit({
      redis: redis!,
      limiter: Ratelimit.slidingWindow(100, '1 m'),
      analytics: true,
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
      analytics: true,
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
      analytics: true,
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
      analytics: true,
      prefix: `${APP_PREFIX}:ratelimit:sensitive`,
    })
  : null;

/**
 * Get client identifier from request
 */
export function getClientIdentifier(request: NextRequest): string {
  // Prefer the platform-trusted client IP. Vercel sets `x-vercel-forwarded-for`
  // to the real client address and it CANNOT be spoofed by the client (the edge
  // overwrites it). `x-forwarded-for` is partly client-controlled — the
  // left-most entry is whatever the client sent — so an attacker can rotate it
  // to dodge per-IP limits. When we must fall back to XFF we therefore take the
  // RIGHT-most hop (appended by the trusted proxy), not the left-most.
  const vercelIp = request.headers.get('x-vercel-forwarded-for');
  if (vercelIp) {
    return vercelIp.split(',')[0].trim();
  }

  const realIp = request.headers.get('x-real-ip');
  if (realIp) {
    return realIp.trim();
  }

  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor) {
    const parts = forwardedFor.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  return 'unknown-ip';
}

/**
 * Rate limit result
 */
export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
}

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

/**
 * Apply rate limiting to a request
 */
export async function applyRateLimit(
  request: NextRequest,
  type: 'standard' | 'auth' | 'admin' | 'sensitive' = 'standard'
): Promise<{ response: NextResponse | null; result: RateLimitResult }> {
  const identifier = getClientIdentifier(request);

  const configs = {
    standard: { limiter: standardRateLimiter, limit: 100, windowMs: 60000 },
    auth: { limiter: authRateLimiter, limit: 10, windowMs: 60000 },
    admin: { limiter: adminRateLimiter, limit: 30, windowMs: 60000 },
    sensitive: { limiter: sensitiveRateLimiter, limit: 5, windowMs: 60000 },
  };

  const config = configs[type];

  let result: RateLimitResult;

  if (config.limiter) {
    const upstashResult = await config.limiter.limit(identifier);
    result = {
      success: upstashResult.success,
      limit: upstashResult.limit,
      remaining: upstashResult.remaining,
      reset: upstashResult.reset,
    };
  } else if (IS_PRODUCTION && (type === 'auth' || type === 'sensitive')) {
    // In production the per-instance in-memory store does NOT throttle across
    // Vercel's many concurrent instances, so it cannot be relied on to protect
    // sensitive/auth endpoints (enumeration, secret-guessing). Fail CLOSED for
    // these rather than silently allowing N× the intended limit.
    return {
      response: NextResponse.json(
        {
          error: 'Rate limiting unavailable',
          message: 'This service is temporarily unavailable. Please try again later.',
        },
        { status: 503, headers: { 'Retry-After': '60' } }
      ),
      result: { success: false, limit: config.limit, remaining: 0, reset: Math.floor((Date.now() + config.windowMs) / 1000) },
    };
  } else {
    result = checkInMemoryRateLimit(
      `${type}:${identifier}`,
      config.limit,
      config.windowMs
    );
  }

  if (!result.success) {
    const retryAfter = Math.ceil((result.reset * 1000 - Date.now()) / 1000);

    return {
      response: NextResponse.json(
        {
          error: 'Too many requests',
          message: 'Please slow down and try again later',
          retryAfter,
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(retryAfter),
            'X-RateLimit-Limit': String(result.limit),
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': String(result.reset),
          },
        }
      ),
      result,
    };
  }

  return { response: null, result };
}

/**
 * Check if Upstash is configured
 */
export function isDistributedRateLimitingEnabled(): boolean {
  return isUpstashConfigured;
}
