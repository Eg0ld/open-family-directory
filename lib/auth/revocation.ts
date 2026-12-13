/**
 * Has this token been revoked since it was issued?
 *
 * Firebase can answer that (`verifyIdToken(token, true)`), but only by
 * fetching the account from Firebase Auth on every request: a network round
 * trip of roughly 50 to 200 ms added to every API call. So the answer is
 * cached per account for a minute, in the Redis the rate limiter uses:
 *
 *   one Redis GET per request, and one Firebase lookup per active account
 *   per minute.
 *
 * What counts as revoked is what Firebase itself checks:
 *  - the account was deleted or disabled, or
 *  - the token's sign-in (`auth_time`) is older than the account's
 *    "tokens valid after" time, which `revokeRefreshTokens` sets to now.
 *
 * When this app revokes (sign-out, a member removed or demoted, an admin
 * changing a sign-in link) it drops the cached answer, so that bites on the
 * next request. A change made in the Firebase console bites within a minute.
 *
 * If the cache fails, Firebase is asked directly. If Firebase cannot answer
 * either, `isRevoked` throws RevocationUnavailableError and the request is
 * refused until it can, the same choice lib/auth/session.ts makes for its
 * store.
 *
 * Pure apart from the injected dependencies, so tests/unit can run it.
 */

export interface RevocationState {
  /** Tokens from a sign-in before this (seconds since the epoch) are revoked. 0: never revoked. */
  validAfter: number;
  disabled: boolean;
  /** The account no longer exists. */
  missing: boolean;
}

export interface RevocationCache {
  get(uid: string): Promise<RevocationState | null>;
  set(uid: string, state: RevocationState, ttlSeconds: number): Promise<void>;
  drop(uid: string): Promise<void>;
}

export interface RevocationDeps {
  /** null when no cache is configured: every check asks Firebase. */
  cache: RevocationCache | null;
  /** The account's state, from Firebase Auth. */
  lookup(uid: string): Promise<RevocationState>;
  logError?(message: string, error: unknown): void;
}

/** Neither the cache nor Firebase could say whether this token is still valid. */
export class RevocationUnavailableError extends Error {
  constructor() {
    super('Token revocation could not be checked');
    this.name = 'RevocationUnavailableError';
  }
}

/** How long an answer is reused. Also the longest a console-side change takes to bite. */
export const REVOCATION_CACHE_SECONDS = 60;

export function tokenIsRevoked(authTimeSeconds: unknown, state: RevocationState): boolean {
  if (state.missing || state.disabled) return true;
  if (typeof authTimeSeconds !== 'number' || !Number.isFinite(authTimeSeconds)) return true;
  return authTimeSeconds < state.validAfter;
}

function isState(value: unknown): value is RevocationState {
  const state = value as RevocationState | null;
  return (
    typeof state === 'object' &&
    state !== null &&
    typeof state.validAfter === 'number' &&
    typeof state.disabled === 'boolean' &&
    typeof state.missing === 'boolean'
  );
}

export async function isRevoked(
  token: { uid: string; auth_time?: unknown },
  deps: RevocationDeps
): Promise<boolean> {
  const log = deps.logError ?? console.error;

  let state: RevocationState | null = null;
  if (deps.cache) {
    try {
      const cached = await deps.cache.get(token.uid);
      if (isState(cached)) state = cached;
    } catch (error) {
      log('Revocation cache unavailable; asking Firebase directly:', error);
    }
  }

  if (!state) {
    try {
      state = await deps.lookup(token.uid);
    } catch (error) {
      log('Could not check token revocation; request refused:', error);
      throw new RevocationUnavailableError();
    }
    if (deps.cache) {
      try {
        await deps.cache.set(token.uid, state, REVOCATION_CACHE_SECONDS);
      } catch (error) {
        log('Revocation cache unavailable; answer not cached:', error);
      }
    }
  }

  return tokenIsRevoked(token.auth_time, state);
}

/** What Firebase Auth's UserRecord gives us (the fields used). */
export interface AuthUserLike {
  disabled: boolean;
  tokensValidAfterTime?: string;
}

/** A UserRecord as a RevocationState. `tokensValidAfterTime` is a UTC date string. */
export function stateFromUser(user: AuthUserLike): RevocationState {
  const ms = user.tokensValidAfterTime ? Date.parse(user.tokensValidAfterTime) : 0;
  return {
    validAfter: Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0,
    disabled: user.disabled === true,
    missing: false,
  };
}

export const MISSING_ACCOUNT: RevocationState = { validAfter: 0, disabled: false, missing: true };
