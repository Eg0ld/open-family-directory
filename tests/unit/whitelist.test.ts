import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCheckWhitelistHandler,
  findOwnRecord,
  firestoreWhitelistLookup,
  linkedToAnother,
  withQuotaRetry,
  type DecodedToken,
  type WhitelistLookup,
  type WhitelistRecord,
} from '../../lib/auth/whitelist.ts';

const TOKEN = 't'.repeat(120);

const ALICE: WhitelistRecord = {
  id: 'rec-alice',
  data: { firstName: 'Alice', lastName: 'Example', role: 'user', email: 'alice@example.com', hasAccount: true, authUid: 'uid-alice' },
};
const ADMIN: WhitelistRecord = {
  id: 'rec-admin',
  data: { firstName: 'Ada', lastName: 'Example', role: 'admin', email: 'ada@example.com' },
};

/** An in-memory whitelist that records every lookup made. */
function fakeLookup(records: WhitelistRecord[]) {
  const calls: string[] = [];
  const lookup: WhitelistLookup = {
    async byAuthUid(uid) {
      calls.push(`uid:${uid}`);
      return records.find((r) => r.data.authUid === uid) ?? null;
    },
    async byEmail(email) {
      calls.push(`email:${email}`);
      return records.find((r) => ['email', 'email2', 'email3'].some((f) => r.data[f] === email)) ?? null;
    },
  };
  return { lookup, calls };
}

function handlerWith(tokens: Record<string, DecodedToken>, records: WhitelistRecord[] = [ALICE, ADMIN]) {
  const { lookup, calls } = fakeLookup(records);
  const verified: string[] = [];
  const handler = createCheckWhitelistHandler({
    rateLimit: async () => null,
    ready: () => true,
    async verifyIdToken(token) {
      verified.push(token);
      const decoded = tokens[token];
      if (!decoded) throw Object.assign(new Error('bad token'), { code: 'auth/argument-error' });
      return decoded;
    },
    lookup,
  });
  return { handler, calls, verified };
}

function post(body: unknown, token?: string): Request {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Request('https://family.test/api/auth/check-whitelist', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

test('without a token check-whitelist answers 401 and looks nothing up', async () => {
  const { handler, calls, verified } = handlerWith({});
  for (const email of ['alice@example.com', 'stranger@example.com']) {
    const res = await handler(post({ email }));
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal('allowed' in body, false);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(verified, []);
});

test('a bad or short token is a 401 with no lookup', async () => {
  const { handler, calls } = handlerWith({});
  assert.equal((await handler(post({ email: 'alice@example.com' }, TOKEN))).status, 401);
  assert.equal((await handler(post({ email: 'alice@example.com' }, 'short'))).status, 401);
  const basic = new Request('https://family.test/x', { method: 'POST', headers: { Authorization: `Basic ${TOKEN}` } });
  assert.equal((await handler(basic)).status, 401);
  assert.deepEqual(calls, []);
});

test('an unverified token gets the same answer whether or not its address is listed, and no email lookup', async () => {
  const listed = 'u'.repeat(120);
  const unlisted = 'v'.repeat(120);
  const { handler, calls } = handlerWith({
    [listed]: { uid: 'attacker-1', email: 'ada@example.com', email_verified: false },
    [unlisted]: { uid: 'attacker-2', email: 'nobody@example.com', email_verified: false },
  });
  const a = await handler(post({ email: 'ada@example.com' }, listed));
  const b = await handler(post({ email: 'nobody@example.com' }, unlisted));
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const bodyA = await a.json();
  const bodyB = await b.json();
  assert.deepEqual(bodyA, bodyB);
  assert.equal(bodyA.verificationRequired, true);
  assert.equal('allowed' in bodyA, false);
  assert.deepEqual(calls, ['uid:attacker-1', 'uid:attacker-2']);
});

test('the body email is ignored: a verified caller can only ask about their own address', async () => {
  const token = 'w'.repeat(120);
  const { handler, calls } = handlerWith({
    [token]: { uid: 'uid-stranger', email: 'stranger@example.com', email_verified: true },
  });
  const res = await handler(post({ email: 'ada@example.com' }, token));
  assert.deepEqual(await res.json(), {
    allowed: false,
    message: 'This email is not authorized to access the Family Directory. Please contact an administrator.',
  });
  assert.ok(!calls.includes('email:ada@example.com'));
  assert.ok(calls.includes('email:stranger@example.com'));
});

test('a verified member gets their own profile fields', async () => {
  const token = 'x'.repeat(120);
  const { handler } = handlerWith({
    [token]: { uid: 'uid-new', email: ' Ada@Example.com ', email_verified: true },
  });
  const body = await (await handler(post({}, token))).json();
  assert.deepEqual(body, {
    allowed: true,
    user: { id: 'rec-admin', firstName: 'Ada', lastName: 'Example', role: 'admin', hasAccount: false },
  });
});

test('an account already linked to a record is recognised by uid, verified or not', async () => {
  const token = 'y'.repeat(120);
  const { handler, calls } = handlerWith({
    // Legacy email/password member: linked before verification existed.
    [token]: { uid: 'uid-alice', email: 'alice-old@example.com', email_verified: false },
  });
  const body = await (await handler(post({ email: 'alice-old@example.com' }, token))).json();
  assert.equal(body.allowed, true);
  assert.equal(body.user.id, 'rec-alice');
  assert.deepEqual(calls, ['uid:uid-alice']);
});

test('rate limiting runs first', async () => {
  let looked = false;
  const handler = createCheckWhitelistHandler({
    rateLimit: async () => Response.json({ error: 'Too many requests' }, { status: 429 }),
    ready: () => true,
    verifyIdToken: async () => {
      looked = true;
      return { uid: 'x' };
    },
    lookup: fakeLookup([]).lookup,
  });
  assert.equal((await handler(post({}, TOKEN))).status, 429);
  assert.equal(looked, false);
});

test('a quota error is a 503 and other failures a generic 500', async () => {
  const token = 'z'.repeat(120);
  const failing = (error: Error): WhitelistLookup => ({
    byAuthUid: async () => { throw error; },
    byEmail: async () => null,
  });
  const make = (lookup: WhitelistLookup) => createCheckWhitelistHandler({
    rateLimit: async () => null,
    ready: () => true,
    verifyIdToken: async () => ({ uid: 'u', email: 'a@b.c', email_verified: true }),
    lookup,
  });
  const quota = await make(failing(Object.assign(new Error('8 RESOURCE_EXHAUSTED'), { code: 8 })))(post({}, token));
  assert.equal(quota.status, 503);
  assert.equal((await quota.json()).quotaExceeded, true);
  const other = await make(failing(new Error('secret internals')))(post({}, token));
  assert.equal(other.status, 500);
  assert.ok(!JSON.stringify(await other.json()).includes('secret internals'));
});

test('findOwnRecord: verified email match, and no email match without an address', async () => {
  const { lookup } = fakeLookup([ADMIN]);
  const r = await findOwnRecord({ uid: 'u1', email: 'ada@example.com', emailVerified: true }, lookup);
  assert.equal(r.kind, 'member');
  assert.equal(r.kind === 'member' && r.via, 'email');
  assert.deepEqual(await findOwnRecord({ uid: 'u2', emailVerified: true }, lookup), { kind: 'not-member' });
});

test('firestoreWhitelistLookup tries email, email2 then email3, and authUid', async () => {
  const queries: string[] = [];
  const docs: Record<string, { id: string; data: Record<string, unknown> }> = {
    'email3=third@example.com': { id: 'rec-3', data: { firstName: 'T' } },
    'authUid=uid-9': { id: 'rec-9', data: {} },
  };
  const db = {
    collection(name: string) {
      assert.equal(name, 'users');
      return {
        where(field: string, _op: '==', value: string) {
          return {
            limit() {
              return {
                async get() {
                  queries.push(`${field}=${value}`);
                  const hit = docs[`${field}=${value}`];
                  return { empty: !hit, docs: hit ? [{ id: hit.id, data: () => hit.data }] : [] };
                },
              };
            },
          };
        },
      };
    },
  };
  const lookup = firestoreWhitelistLookup(db);
  assert.equal((await lookup.byEmail('third@example.com'))?.id, 'rec-3');
  assert.deepEqual(queries, ['email=third@example.com', 'email2=third@example.com', 'email3=third@example.com']);
  assert.equal((await lookup.byAuthUid('uid-9'))?.id, 'rec-9');
  assert.equal(await lookup.byAuthUid('uid-0'), null);
});

test('withQuotaRetry retries quota errors only', async () => {
  let n = 0;
  const noSleep = async () => {};
  const value = await withQuotaRetry(async () => {
    n++;
    if (n < 3) throw Object.assign(new Error('quota'), { code: 8 });
    return 'ok';
  }, 3, 1, noSleep);
  assert.equal(value, 'ok');
  assert.equal(n, 3);

  let m = 0;
  await assert.rejects(withQuotaRetry(async () => {
    m++;
    throw new Error('permission denied');
  }, 3, 1, noSleep), /permission denied/);
  assert.equal(m, 1);
});

test('a verified account is not let in as a member whose record is linked to another account', async () => {
  const linked: WhitelistRecord = {
    id: 'rec-bea',
    data: { firstName: 'Bea', lastName: 'Example', role: 'admin', email: 'bea@example.com', email2: 'bea@old-job.example', authUid: 'uid-bea' },
  };
  const { handler } = handlerWith(
    { [TOKEN]: { uid: 'uid-other', email: 'bea@old-job.example', email_verified: true } },
    [linked]
  );
  const body = (await (await handler(post({}, TOKEN))).json()) as Record<string, unknown>;
  assert.equal(body.allowed, false);
  assert.equal(body.user, undefined);

  assert.equal(linkedToAnother(linked, 'uid-other'), true);
  assert.equal(linkedToAnother(linked, 'uid-bea'), false);
  assert.equal(linkedToAnother(ADMIN, 'uid-other'), false, 'a record nobody has linked yet');
});
