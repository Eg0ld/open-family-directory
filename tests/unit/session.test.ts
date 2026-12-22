import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkAbsolute,
  checkSession,
  endSession,
  redisSessionStore,
  sessionIdFor,
  type RedisLike,
  type SessionDeps,
  type SessionStore,
} from '../../lib/auth/session.ts';
import { SESSION_POLICY, serverIdleWindowMs } from '../../lib/auth/session-policy.ts';
import { createCheckWhitelistHandler, type WhitelistRecord } from '../../lib/auth/whitelist.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = 1_800_000_000_000;
const AUTH_TIME = T0 / 1000;
const WINDOW = serverIdleWindowMs(); // 36 minutes
const TOKEN = { uid: 'uid-alice', auth_time: AUTH_TIME };

/**
 * A fake Redis with real expiry and real SET NX / XX semantics, on a clock
 * the test moves. `calls` records every command.
 */
function fakeRedis(clock: { now: number }) {
  const data = new Map<string, { value: string; expiresAt: number }>();
  const calls: string[] = [];
  const live = (key: string) => {
    const entry = data.get(key);
    if (entry && entry.expiresAt <= clock.now) data.delete(key);
    return data.get(key);
  };
  const redis: RedisLike = {
    async get(key) {
      calls.push(`GET ${key}`);
      return live(key)?.value ?? null;
    },
    async exists(key) {
      calls.push(`EXISTS ${key}`);
      return live(key) ? 1 : 0;
    },
    async set(key, value, options) {
      calls.push(`SET ${key}${options.xx ? ' XX' : ''}${options.nx ? ' NX' : ''} EX ${options.ex}`);
      const exists = !!live(key);
      if ((options.xx && !exists) || (options.nx && exists)) return null;
      data.set(key, { value: String(value), expiresAt: clock.now + options.ex * 1000 });
      return 'OK';
    },
    async del(key) {
      calls.push(`DEL ${key}`);
      return data.delete(key) ? 1 : 0;
    },
  };
  return { redis, data, calls, live };
}

function setup() {
  const clock = { now: T0 };
  const fake = fakeRedis(clock);
  const store = redisSessionStore(fake.redis, 'ofd:session');
  const errors: unknown[] = [];
  const deps: SessionDeps = { store, now: () => clock.now, logError: (_m, e) => void errors.push(e) };
  return { clock, ...fake, store, deps, errors };
}

test('a session is one sign-in: uid and auth_time', () => {
  assert.equal(sessionIdFor('u1', 1700000000), 'u1:1700000000');
});

test('absolute: refused 12 hours after auth_time, with no store involved', async () => {
  assert.deepEqual(checkAbsolute(TOKEN, T0 + 12 * HOUR - 1), { ok: true });
  assert.deepEqual(checkAbsolute(TOKEN, T0 + 12 * HOUR), { ok: false, reason: 'absolute' });

  const noStore: SessionDeps = { store: null, now: () => T0 + 12 * HOUR };
  assert.deepEqual(await checkSession(TOKEN, noStore), { ok: false, reason: 'absolute' });
});

test('a token with no usable auth_time is refused', async () => {
  for (const auth_time of [undefined, null, 'yesterday', NaN, 0, -1]) {
    assert.deepEqual(checkAbsolute({ uid: 'u', auth_time }, T0), { ok: false, reason: 'no-auth-time' });
  }
  const { deps, calls } = setup();
  assert.deepEqual(await checkSession({ uid: 'u' }, deps), { ok: false, reason: 'no-auth-time' });
  assert.equal(calls.length, 0);
});

test('with no store only the absolute limit applies', async () => {
  const deps: SessionDeps = { store: null, now: () => T0 + 11 * HOUR };
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: true });
});

test('first request of a new sign-in starts the record', async () => {
  const { deps, live, clock } = setup();
  clock.now = T0 + 2000;
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: true });
  const seen = live(`ofd:session:seen:uid-alice:${AUTH_TIME}`);
  assert.ok(seen, 'record exists');
  assert.equal(seen.expiresAt, clock.now + WINDOW);
});

test('each accepted request renews the record, so an active session stays open', async () => {
  const { deps, clock } = setup();
  assert.equal((await checkSession(TOKEN, deps)).ok, true);
  // A request every 20 minutes, for 11 hours.
  for (let t = 20 * MIN; t < 11 * HOUR; t += 20 * MIN) {
    clock.now = T0 + t;
    assert.deepEqual(await checkSession(TOKEN, deps), { ok: true }, `at +${t / MIN} min`);
  }
});

test('idle: nothing for longer than the window, and the session is refused', async () => {
  const { deps, clock } = setup();
  assert.equal((await checkSession(TOKEN, deps)).ok, true);

  clock.now = T0 + WINDOW - 1;
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: true });

  // Renewed just now; go quiet for a full window.
  clock.now += WINDOW;
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: false, reason: 'idle' });
});

test('a refused idle session does not revive itself on the next request', async () => {
  const { deps, clock, live } = setup();
  await checkSession(TOKEN, deps);
  clock.now = T0 + 2 * HOUR;
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(await checkSession(TOKEN, deps), { ok: false, reason: 'idle' });
    clock.now += 1000;
  }
  assert.equal(live(`ofd:session:seen:uid-alice:${AUTH_TIME}`), undefined);
});

test('a login made months ago, never seen by this server, is refused (the reported bug)', async () => {
  const { deps, clock, calls } = setup();
  clock.now = T0 + 90 * 24 * HOUR;
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: false, reason: 'absolute' });
  assert.equal(calls.length, 0, 'decided from the token alone');

  // And one a few hours old with no record (e.g. signed in before this
  // shipped): inside the absolute limit, but nothing shows it was in use.
  clock.now = T0 + 3 * HOUR;
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: false, reason: 'idle' });
});

test('signing in again is a new session and is accepted', async () => {
  const { deps, clock } = setup();
  await checkSession(TOKEN, deps);
  clock.now = T0 + 2 * HOUR;
  assert.equal((await checkSession(TOKEN, deps)).ok, false);

  const again = { uid: 'uid-alice', auth_time: clock.now / 1000 };
  assert.deepEqual(await checkSession(again, deps), { ok: true });
});

test('sign-out ends the session at once and for the rest of its lifetime', async () => {
  const { deps, clock, live } = setup();
  await checkSession(TOKEN, deps);

  clock.now = T0 + 10 * MIN;
  assert.equal(await endSession(TOKEN, deps), true);
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: false, reason: 'ended' });

  // Still inside the "new sign-in" window: the marker must win, or a copied
  // refresh token could start the record again.
  clock.now = T0 + 11 * MIN;
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: false, reason: 'ended' });

  // The marker lasts exactly as long as the sign-in could otherwise be used.
  const marker = live(`ofd:session:ended:uid-alice:${AUTH_TIME}`);
  assert.ok(marker);
  assert.equal(marker.expiresAt, T0 + SESSION_POLICY.absoluteLifetimeMs);

  clock.now = T0 + 12 * HOUR - 1;
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: false, reason: 'ended' });
  clock.now = T0 + 12 * HOUR;
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: false, reason: 'absolute' });
});

test('signing out one session leaves the same person\'s other device alone', async () => {
  const { deps, clock } = setup();
  const phone = { uid: 'uid-alice', auth_time: AUTH_TIME + 60 };
  clock.now = T0 + 2 * MIN;
  await checkSession(TOKEN, deps);
  await checkSession(phone, deps);
  await endSession(TOKEN, deps);
  assert.deepEqual(await checkSession(phone, deps), { ok: true });
  assert.equal((await checkSession(TOKEN, deps)).ok, false);
});

test('endSession: nothing to record without a store, auth_time, or remaining lifetime', async () => {
  const { deps, clock, calls } = setup();
  assert.equal(await endSession(TOKEN, { store: null, now: () => T0 }), false);
  assert.equal(await endSession({ uid: 'u' }, deps), false);
  clock.now = T0 + 13 * HOUR;
  assert.equal(await endSession(TOKEN, deps), false);
  assert.equal(calls.length, 0);
});

test('store down: the request is refused until it is back, and it is logged', async () => {
  const errors: unknown[] = [];
  const down: SessionStore = {
    touch: async () => { throw new Error('ECONNRESET'); },
    start: async () => { throw new Error('ECONNRESET'); },
    end: async () => { throw new Error('ECONNRESET'); },
  };
  const deps: SessionDeps = { store: down, now: () => T0 + MIN, logError: (_m, e) => void errors.push(e) };
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: false, reason: 'unavailable' });
  assert.equal(errors.length, 1);
  assert.equal(await endSession(TOKEN, deps), false);
  assert.equal(errors.length, 2);
});

test('store down: the absolute limit still holds', async () => {
  const down: SessionStore = {
    touch: async () => { throw new Error('down'); },
    start: async () => { throw new Error('down'); },
    end: async () => { throw new Error('down'); },
  };
  const deps: SessionDeps = { store: down, now: () => T0 + 12 * HOUR, logError: () => {} };
  assert.deepEqual(await checkSession(TOKEN, deps), { ok: false, reason: 'absolute' });
});

test('redis store: touch renews with XX and never creates; start uses NX', async () => {
  const { store, calls, live } = setup();
  const id = 'u:1';
  assert.deepEqual(await store.touch(id, 60), { ended: false, alive: false });
  assert.equal(live('ofd:session:seen:u:1'), undefined, 'touch did not create the record');
  assert.ok(calls.includes('SET ofd:session:seen:u:1 XX EX 60'));

  await store.start(id, 60);
  assert.ok(calls.includes('SET ofd:session:seen:u:1 NX EX 60'));
  assert.deepEqual(await store.touch(id, 60), { ended: false, alive: true });

  await store.end(id, 600);
  assert.deepEqual(await store.touch(id, 60), { ended: true, alive: false });
});

// --- /api/auth/check-whitelist: a member whose session is over gets the 401 ---

const ALICE: WhitelistRecord = {
  id: 'rec-alice',
  data: { firstName: 'Alice', lastName: 'Example', role: 'user', email: 'alice@example.com', authUid: 'uid-alice' },
};

function whitelistHandler(alive: boolean | 'unavailable', records: WhitelistRecord[] = [ALICE]) {
  const asked: string[] = [];
  const handler = createCheckWhitelistHandler({
    rateLimit: async () => null,
    ready: () => true,
    verifyIdToken: async () => ({ uid: 'uid-alice', email: 'alice@example.com', email_verified: true, auth_time: AUTH_TIME }),
    lookup: {
      byAuthUid: async (uid) => records.find((r) => r.data.authUid === uid) ?? null,
      byEmail: async () => null,
    },
    sessionAlive: async (token) => {
      asked.push(token.uid);
      return alive;
    },
  });
  const request = new Request('https://example.test/api/auth/check-whitelist', {
    method: 'POST',
    headers: { Authorization: `Bearer ${'t'.repeat(120)}` },
  });
  return { handler, request, asked };
}

test('check-whitelist: live session answers as before', async () => {
  const { handler, request } = whitelistHandler(true);
  const response = await handler(request);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).allowed, true);
});

test('check-whitelist: ended session is a 401 with the session-expired code', async () => {
  const { handler, request } = whitelistHandler(false);
  const response = await handler(request);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'session-expired');
});

test('check-whitelist: a check that cannot run is a 503 that does not sign the member out', async () => {
  const { handler, request } = whitelistHandler('unavailable');
  const response = await handler(request);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.code, 'session-check-unavailable');
  assert.notEqual(body.code, 'session-expired');
  assert.equal(body.allowed, undefined, 'it must not say the member is allowed');
});

test('check-whitelist: a non-member is told so, and no session record is consulted', async () => {
  const { handler, request, asked } = whitelistHandler(false, []);
  const response = await handler(request);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).allowed, false);
  assert.deepEqual(asked, []);
});
