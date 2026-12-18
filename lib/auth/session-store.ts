/**
 * What the API routes call to decide whether a verified ID token may still
 * be used: the session limits (lib/auth/session.ts) and revocation
 * (lib/auth/revocation.ts), both backed by the Upstash Redis the rate
 * limiter uses. Without Upstash (local development, tests) only the absolute
 * limit is enforced and revocation is asked of Firebase on every request.
 */

import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getRedis, REDIS_APP_PREFIX } from '../upstash-rate-limit';
import {
  checkSession,
  endSession,
  redisSessionStore,
  type RedisLike,
  type SessionStore,
  type SessionToken,
  type SessionVerdict,
} from './session';
import {
  MISSING_ACCOUNT,
  RevocationUnavailableError,
  isRevoked,
  stateFromUser,
  type RevocationCache,
  type RevocationState,
} from './revocation';

let redisClient: RedisLike | null | undefined;
function redis(): RedisLike | null {
  if (redisClient === undefined) redisClient = (getRedis() as unknown as RedisLike | null) ?? null;
  return redisClient;
}

let store: SessionStore | null | undefined;
function sessionStore(): SessionStore | null {
  if (store === undefined) {
    const client = redis();
    store = client ? redisSessionStore(client, `${REDIS_APP_PREFIX}:session`) : null;
  }
  return store;
}

const revokedKey = (uid: string) => `${REDIS_APP_PREFIX}:session:account:${uid}`;

function revocationCache(): RevocationCache | null {
  const client = redis();
  if (!client) return null;
  return {
    // @upstash/redis parses stored JSON on the way out.
    get: async (uid) => (await client.get(revokedKey(uid))) as RevocationState | null,
    set: async (uid, state, ttlSeconds) => {
      await client.set(revokedKey(uid), JSON.stringify(state), { ex: ttlSeconds });
    },
    drop: async (uid) => {
      await client.del(revokedKey(uid));
    },
  };
}

async function lookupAccount(uid: string): Promise<RevocationState> {
  try {
    return stateFromUser(await getAuth().getUser(uid));
  } catch (error) {
    if ((error as { code?: string })?.code === 'auth/user-not-found') return MISSING_ACCOUNT;
    throw error;
  }
}

/**
 * Enforce the session limits and revocation for a verified ID token, and
 * record the session as seen. Revocation is checked first: a revoked token
 * must not renew its session's record.
 */
export async function checkTokenSession(token: SessionToken): Promise<SessionVerdict> {
  try {
    if (await isRevoked(token, { cache: revocationCache(), lookup: lookupAccount })) {
      return { ok: false, reason: 'ended' };
    }
  } catch (error) {
    if (error instanceof RevocationUnavailableError) return { ok: false, reason: 'unavailable' };
    throw error;
  }
  return checkSession(token, { store: sessionStore(), now: Date.now });
}

/**
 * Whether a verified ID token was revoked: its account signed out everywhere,
 * disabled or deleted. The same cached answer every API request uses. Throws
 * RevocationUnavailableError when neither the cache nor Firebase can answer,
 * so the caller can refuse until it can.
 */
export function tokenRevoked(token: SessionToken): Promise<boolean> {
  return isRevoked(token, { cache: revocationCache(), lookup: lookupAccount });
}

/** Record a sign-out for a verified ID token's session. */
export function endTokenSession(token: SessionToken): Promise<boolean> {
  return endSession(token, { store: sessionStore(), now: Date.now });
}

/**
 * Sign an account out everywhere: revoke its refresh tokens (no browser can
 * mint a new ID token from an old login) and drop the cached revocation
 * answer, so ID tokens already issued are refused on their next request
 * instead of living out their hour. Used at sign-out, when a member is
 * removed or demoted, and when an admin changes a sign-in link.
 *
 * Returns false if it could not be done; never throws.
 */
export async function revokeAccountSessions(uid: string): Promise<boolean> {
  if (!uid || getApps().length === 0) return false;
  let revoked = true;
  try {
    await getAuth().revokeRefreshTokens(uid);
  } catch (error) {
    if ((error as { code?: string })?.code !== 'auth/user-not-found') {
      console.error('Could not revoke refresh tokens:', (error as { code?: string })?.code ?? 'error');
      revoked = false;
    }
  }
  try {
    await revocationCache()?.drop(uid);
  } catch (error) {
    console.error('Could not drop the cached revocation answer:', error);
  }
  return revoked;
}
