/**
 * Server-side session limits.
 *
 * A Firebase ID token says who the caller is, and Firebase will keep minting
 * fresh ones from a refresh token for as long as the account exists. So "has
 * a valid token" was true for a login made months ago. This module adds the
 * two things a token cannot say on its own:
 *
 *  - ABSOLUTE: the token's `auth_time` is when the person actually signed in.
 *    It does not change when the token is refreshed. Past the absolute
 *    lifetime the session is refused. No storage needed.
 *  - IDLE and SIGNED OUT: a small record per session in Redis (the Upstash
 *    database the rate limiter already uses). The record expires by itself
 *    after the server idle window, and every accepted request renews it. No
 *    record, and a sign-in older than that window, means nobody used the
 *    session for too long. Signing out leaves an "ended" marker, so the same
 *    sign-in cannot be used again even by someone holding its refresh token.
 *
 * A session is one sign-in: `<uid>:<auth_time>`. Every tab of one browser
 * shares it; a sign-in on another device is a different session.
 *
 * If the store cannot be reached the request is refused (logged) until it is
 * back: this directory holds family members' private details, so an outage
 * must not let a signed-out or idle session through. The refusal is a 503, so nobody is signed out by it.
 *
 * Pure apart from the injected store, so tests/unit can run it.
 */

import {
  SESSION_POLICY,
  isPastAbsoluteLifetime,
  serverIdleWindowMs,
  type SessionPolicy,
} from './session-policy.ts';

export interface SessionToken {
  uid: string;
  /** Seconds since the epoch; present on every Firebase ID token. */
  auth_time?: unknown;
}

export interface SessionStore {
  /**
   * Renew the session's last-seen record IF it exists (never create it).
   * `ended`: the session was signed out. `alive`: a record existed.
   */
  touch(sessionId: string, ttlSeconds: number): Promise<{ ended: boolean; alive: boolean }>;
  /** Create the last-seen record for a session that has none. */
  start(sessionId: string, ttlSeconds: number): Promise<void>;
  /** Mark the session signed out for `ttlSeconds`, and drop its last-seen record. */
  end(sessionId: string, ttlSeconds: number): Promise<void>;
}

export type SessionVerdict =
  | { ok: true }
  | { ok: false; reason: 'no-auth-time' | 'absolute' | 'idle' | 'ended' | 'unavailable' };

export interface SessionDeps {
  /** null when no store is configured (local development, tests). */
  store: SessionStore | null;
  now(): number;
  policy?: SessionPolicy;
  logError?(message: string, error: unknown): void;
}

export function sessionIdFor(uid: string, authTimeSeconds: number): string {
  return `${uid}:${authTimeSeconds}`;
}

function authTimeOf(token: SessionToken): number | null {
  const value = token.auth_time;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** Whole seconds, rounded up, never below one (Redis rejects EX 0). */
function seconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}

/**
 * The absolute limit alone. For callers that must not touch the store, e.g.
 * before it is known that the caller is a family member.
 */
export function checkAbsolute(
  token: SessionToken,
  nowMs: number,
  policy: SessionPolicy = SESSION_POLICY
): SessionVerdict {
  const authTime = authTimeOf(token);
  if (authTime === null) return { ok: false, reason: 'no-auth-time' };
  if (isPastAbsoluteLifetime(authTime, nowMs, policy)) return { ok: false, reason: 'absolute' };
  return { ok: true };
}

/**
 * Decide whether this token's session may continue, and if so record that it
 * was just seen.
 */
export async function checkSession(token: SessionToken, deps: SessionDeps): Promise<SessionVerdict> {
  const policy = deps.policy ?? SESSION_POLICY;
  const nowMs = deps.now();

  const absolute = checkAbsolute(token, nowMs, policy);
  if (!absolute.ok) return absolute;
  if (!deps.store) return { ok: true };

  const authTime = authTimeOf(token) as number;
  const sessionId = sessionIdFor(token.uid, authTime);
  const windowMs = serverIdleWindowMs(policy);
  const ttl = seconds(windowMs);

  try {
    const { ended, alive } = await deps.store.touch(sessionId, ttl);
    if (ended) return { ok: false, reason: 'ended' };
    if (alive) return { ok: true };

    // No record. Either this sign-in is new and this is its first request,
    // or the record expired because nobody used the session. A record lives
    // for the whole idle window, so a sign-in younger than the window cannot
    // have had one expire: only that case may start a record. (touch never
    // creates one, or an idle session would revive itself on the request
    // that was refused.)
    if (nowMs - authTime * 1000 <= windowMs) {
      await deps.store.start(sessionId, ttl);
      return { ok: true };
    }
    return { ok: false, reason: 'idle' };
  } catch (error) {
    (deps.logError ?? console.error)('Session store unavailable; request refused:', error);
    return { ok: false, reason: 'unavailable' };
  }
}

/**
 * Sign this session out on the server. The marker is kept for as long as the
 * sign-in could otherwise still be used (the rest of its absolute lifetime).
 * Returns false if there was nothing to do or the store could not be reached.
 */
export async function endSession(token: SessionToken, deps: SessionDeps): Promise<boolean> {
  const policy = deps.policy ?? SESSION_POLICY;
  const authTime = authTimeOf(token);
  if (authTime === null || !deps.store) return false;

  const remainingMs = authTime * 1000 + policy.absoluteLifetimeMs - deps.now();
  if (remainingMs <= 0) return false; // already past the absolute limit

  try {
    await deps.store.end(sessionIdFor(token.uid, authTime), seconds(remainingMs));
    return true;
  } catch (error) {
    (deps.logError ?? console.error)('Session store unavailable; sign-out was not recorded:', error);
    return false;
  }
}

/** The slice of an @upstash/redis client the store needs. */
export interface RedisLike {
  get(key: string): Promise<unknown>;
  exists(key: string): Promise<number>;
  set(key: string, value: string | number, options: { ex: number; xx?: true; nx?: true }): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

/**
 * The store, on Redis. Two keys per session:
 *   <prefix>:seen:<sessionId>   last-seen record, expires after the idle window
 *   <prefix>:ended:<sessionId>  signed-out marker
 * `SET ... XX` renews only an existing record and answers null otherwise,
 * which is the "exists, and renew it" step in one command with no race.
 */
export function redisSessionStore(redis: RedisLike, prefix: string): SessionStore {
  const seenKey = (id: string) => `${prefix}:seen:${id}`;
  const endedKey = (id: string) => `${prefix}:ended:${id}`;
  return {
    async touch(sessionId, ttlSeconds) {
      const [ended, renewed] = await Promise.all([
        redis.exists(endedKey(sessionId)),
        redis.set(seenKey(sessionId), Date.now(), { ex: ttlSeconds, xx: true }),
      ]);
      return { ended: ended > 0, alive: renewed !== null && renewed !== undefined };
    },
    async start(sessionId, ttlSeconds) {
      await redis.set(seenKey(sessionId), Date.now(), { ex: ttlSeconds, nx: true });
    },
    async end(sessionId, ttlSeconds) {
      // Marker first: if the second call fails the session is still ended.
      await redis.set(endedKey(sessionId), 1, { ex: ttlSeconds });
      await redis.del(seenKey(sessionId));
    },
  };
}
