import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SESSION_STORAGE_KEYS,
  createSessionClock,
  parseEndSignal,
  type KeyValueStore,
} from '../../lib/auth/session-storage.ts';
import { clientSessionState } from '../../lib/auth/session-policy.ts';

const T0 = 1_800_000_000_000;
const MIN = 60_000;

/** One localStorage, as seen by every tab of a browser. */
function fakeStorage(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

const brokenStorage: KeyValueStore = {
  getItem() { throw new Error('SecurityError'); },
  setItem() { throw new Error('QuotaExceededError'); },
  removeItem() { throw new Error('SecurityError'); },
};

test('begin starts both clocks', () => {
  const clock = createSessionClock(fakeStorage());
  clock.begin(T0);
  assert.deepEqual(clock.read(), { start: T0, lastActivity: T0 });
});

test('activity moves lastActivity only', () => {
  const clock = createSessionClock(fakeStorage());
  clock.begin(T0);
  clock.markActivity(T0 + MIN);
  assert.deepEqual(clock.read(), { start: T0, lastActivity: T0 + MIN });
});

test('two tabs share one record: activity in one keeps the other alive', () => {
  const storage = fakeStorage();
  const tabA = createSessionClock(storage);
  const tabB = createSessionClock(storage);
  tabA.begin(T0);

  // 29 minutes on, tab B alone would be in its warning...
  assert.equal(clientSessionState(T0 + 29 * MIN, tabB.read()).phase, 'warning');
  // ...but the person is working in tab A.
  tabA.markActivity(T0 + 29 * MIN);
  assert.equal(clientSessionState(T0 + 29 * MIN, tabB.read()).phase, 'active');
});

test('end clears the record for every tab and leaves the reason', () => {
  const storage = fakeStorage();
  const tabA = createSessionClock(storage);
  const tabB = createSessionClock(storage);
  tabA.begin(T0);
  tabA.end('idle', T0 + 30 * MIN);

  assert.deepEqual(tabB.read(), { start: null, lastActivity: null });
  assert.equal(clientSessionState(T0 + 30 * MIN, tabB.read()).phase, 'expired');
  assert.equal(tabB.endSignal(), 'idle');
  assert.equal(storage.data.get(SESSION_STORAGE_KEYS.end), `idle:${T0 + 30 * MIN}`);
});

test('a new sign-in clears the last sign-out marker', () => {
  const storage = fakeStorage();
  const clock = createSessionClock(storage);
  clock.begin(T0);
  clock.end('user', T0 + MIN);
  assert.equal(clock.endSignal(), 'user');
  clock.begin(T0 + 2 * MIN);
  assert.equal(clock.endSignal(), null);
  assert.deepEqual(clock.read(), { start: T0 + 2 * MIN, lastActivity: T0 + 2 * MIN });
});

test('a reopened browser reads what the closed one left (persistence across tabs)', () => {
  const storage = fakeStorage();
  createSessionClock(storage).begin(T0);
  // A brand-new clock, as after closing and reopening the browser.
  const reopened = createSessionClock(storage);
  assert.deepEqual(reopened.read(), { start: T0, lastActivity: T0 });
  assert.equal(clientSessionState(T0 + 90 * 24 * 60 * MIN, reopened.read()).phase, 'expired');
});

test('garbage in storage reads as no record', () => {
  const storage = fakeStorage();
  const clock = createSessionClock(storage);
  for (const junk of ['', 'abc', '-5', '1e99', '12.5', '0', ' 123', '99999999999999999999', '{"a":1}']) {
    storage.data.set(SESSION_STORAGE_KEYS.start, junk);
    storage.data.set(SESSION_STORAGE_KEYS.lastActivity, junk);
    assert.deepEqual(clock.read(), { start: null, lastActivity: null }, `junk: ${JSON.stringify(junk)}`);
  }
});

test('no storage: the record lives in memory for this tab', () => {
  const clock = createSessionClock(null);
  assert.deepEqual(clock.read(), { start: null, lastActivity: null });
  clock.begin(T0);
  clock.markActivity(T0 + 5);
  assert.deepEqual(clock.read(), { start: T0, lastActivity: T0 + 5 });
  clock.end('user', T0 + 10);
  assert.deepEqual(clock.read(), { start: null, lastActivity: null });
  // ...and a reload (a new clock) has nothing, so it asks for a sign-in.
  assert.deepEqual(createSessionClock(null).read(), { start: null, lastActivity: null });
});

test('storage that throws on every call falls back to memory and never throws', () => {
  const clock = createSessionClock(brokenStorage);
  assert.doesNotThrow(() => clock.begin(T0));
  assert.doesNotThrow(() => clock.markActivity(T0 + 1));
  assert.deepEqual(clock.read(), { start: T0, lastActivity: T0 + 1 });
  assert.doesNotThrow(() => clock.end('idle', T0 + 2));
  assert.deepEqual(clock.read(), { start: null, lastActivity: null });
});

test('parseEndSignal accepts only the known reasons', () => {
  assert.equal(parseEndSignal(`user:${T0}`), 'user');
  assert.equal(parseEndSignal(`idle:${T0}`), 'idle');
  assert.equal(parseEndSignal(`absolute:${T0}`), 'absolute');
  assert.equal(parseEndSignal(`server:${T0}`), 'server');
  assert.equal(parseEndSignal('idle'), 'idle');
  assert.equal(parseEndSignal(null), null);
  assert.equal(parseEndSignal(''), null);
  assert.equal(parseEndSignal('<img src=x>:1'), null);
  assert.equal(parseEndSignal('constructor:1'), null);
});
