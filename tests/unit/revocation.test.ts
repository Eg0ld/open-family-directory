import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MISSING_ACCOUNT,
  REVOCATION_CACHE_SECONDS,
  isRevoked,
  stateFromUser,
  tokenIsRevoked,
  type RevocationCache,
  type RevocationState,
  RevocationUnavailableError,
} from '../../lib/auth/revocation.ts';

const AUTH_TIME = 1_800_000_000;
const TOKEN = { uid: 'uid-alice', auth_time: AUTH_TIME };
const FINE: RevocationState = { validAfter: 0, disabled: false, missing: false };

function fakeCache(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial));
  const sets: { uid: string; ttl: number }[] = [];
  const cache: RevocationCache = {
    get: async (uid) => (data.get(uid) ?? null) as RevocationState | null,
    set: async (uid, state, ttl) => {
      data.set(uid, state);
      sets.push({ uid, ttl });
    },
    drop: async (uid) => void data.delete(uid),
  };
  return { cache, data, sets };
}

function counting(state: RevocationState | Error) {
  let calls = 0;
  const lookup = async () => {
    calls++;
    if (state instanceof Error) throw state;
    return state;
  };
  return { lookup, calls: () => calls };
}

test('tokenIsRevoked: a sign-in older than the revocation is revoked; a later one is not', () => {
  assert.equal(tokenIsRevoked(AUTH_TIME, FINE), false);
  assert.equal(tokenIsRevoked(AUTH_TIME, { ...FINE, validAfter: AUTH_TIME + 1 }), true);
  // Signed in again in the same second the old logins were revoked: fine.
  assert.equal(tokenIsRevoked(AUTH_TIME, { ...FINE, validAfter: AUTH_TIME }), false);
  assert.equal(tokenIsRevoked(AUTH_TIME + 5, { ...FINE, validAfter: AUTH_TIME }), false);
});

test('tokenIsRevoked: disabled or deleted accounts, and tokens without auth_time', () => {
  assert.equal(tokenIsRevoked(AUTH_TIME, { ...FINE, disabled: true }), true);
  assert.equal(tokenIsRevoked(AUTH_TIME, MISSING_ACCOUNT), true);
  assert.equal(tokenIsRevoked(undefined, FINE), true);
  assert.equal(tokenIsRevoked('1800000000', FINE), true);
});

test('stateFromUser reads Firebase\'s UTC date string, in whole seconds', () => {
  assert.deepEqual(stateFromUser({ disabled: false }), FINE);
  assert.deepEqual(stateFromUser({ disabled: true, tokensValidAfterTime: 'Thu, 15 Jan 2026 08:00:00 GMT' }), {
    validAfter: Date.UTC(2026, 0, 15, 8, 0, 0) / 1000,
    disabled: true,
    missing: false,
  });
  assert.equal(stateFromUser({ disabled: false, tokensValidAfterTime: 'not a date' }).validAfter, 0);
});

test('first check asks Firebase and caches the answer for a minute; the next does not ask', async () => {
  const { cache, sets } = fakeCache();
  const firebase = counting(FINE);
  assert.equal(await isRevoked(TOKEN, { cache, lookup: firebase.lookup }), false);
  assert.equal(await isRevoked(TOKEN, { cache, lookup: firebase.lookup }), false);
  assert.equal(firebase.calls(), 1);
  assert.deepEqual(sets, [{ uid: 'uid-alice', ttl: REVOCATION_CACHE_SECONDS }]);
});

test('a revoked account is refused, from the cache as well', async () => {
  const { cache } = fakeCache();
  const firebase = counting({ ...FINE, validAfter: AUTH_TIME + 60 });
  assert.equal(await isRevoked(TOKEN, { cache, lookup: firebase.lookup }), true);
  assert.equal(await isRevoked(TOKEN, { cache, lookup: firebase.lookup }), true);
  assert.equal(firebase.calls(), 1);
  // ...and the same account's NEW sign-in is accepted from the same answer.
  assert.equal(await isRevoked({ uid: 'uid-alice', auth_time: AUTH_TIME + 61 }, { cache, lookup: firebase.lookup }), false);
});

test('dropping the cached answer makes a revocation bite on the next request', async () => {
  const { cache } = fakeCache({ 'uid-alice': FINE });
  const firebase = counting({ ...FINE, validAfter: AUTH_TIME + 60 });
  assert.equal(await isRevoked(TOKEN, { cache, lookup: firebase.lookup }), false, 'stale answer still cached');
  await cache.drop('uid-alice'); // what revokeAccountSessions does
  assert.equal(await isRevoked(TOKEN, { cache, lookup: firebase.lookup }), true);
});

test('deleted and disabled accounts are refused', async () => {
  assert.equal(await isRevoked(TOKEN, { cache: null, lookup: async () => MISSING_ACCOUNT }), true);
  assert.equal(await isRevoked(TOKEN, { cache: null, lookup: async () => ({ ...FINE, disabled: true }) }), true);
});

test('no cache: Firebase is asked every time', async () => {
  const firebase = counting(FINE);
  await isRevoked(TOKEN, { cache: null, lookup: firebase.lookup });
  await isRevoked(TOKEN, { cache: null, lookup: firebase.lookup });
  assert.equal(firebase.calls(), 2);
});

test('a junk cache value is ignored, not trusted', async () => {
  for (const junk of ['{"validAfter":0}', { validAfter: 0 }, { validAfter: '0', disabled: false, missing: false }, 42, []]) {
    const { cache } = fakeCache({ 'uid-alice': junk });
    const firebase = counting({ ...FINE, disabled: true });
    assert.equal(await isRevoked(TOKEN, { cache, lookup: firebase.lookup }), true, JSON.stringify(junk));
    assert.equal(firebase.calls(), 1);
  }
});

test('cache down: falls back to Firebase and still answers', async () => {
  const errors: unknown[] = [];
  const down: RevocationCache = {
    get: async () => { throw new Error('ECONNRESET'); },
    set: async () => { throw new Error('ECONNRESET'); },
    drop: async () => {},
  };
  const revoked = await isRevoked(TOKEN, {
    cache: down,
    lookup: async () => ({ ...FINE, validAfter: AUTH_TIME + 1 }),
    logError: (_m, e) => void errors.push(e),
  });
  assert.equal(revoked, true);
  assert.equal(errors.length, 2);
});

test('Firebase lookup fails: the request is refused, logged, and nothing is cached', async () => {
  const { cache, sets } = fakeCache();
  const errors: unknown[] = [];
  const firebase = counting(new Error('UNAVAILABLE'));
  await assert.rejects(
    isRevoked(TOKEN, { cache, lookup: firebase.lookup, logError: (_m, e) => void errors.push(e) }),
    RevocationUnavailableError
  );
  assert.equal(errors.length, 1);
  assert.equal(sets.length, 0);
});
