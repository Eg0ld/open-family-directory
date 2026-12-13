import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SESSION_POLICY,
  clientSessionState,
  heartbeatDue,
  isPastAbsoluteLifetime,
  serverIdleWindowMs,
  type SessionPolicy,
} from '../../lib/auth/session-policy.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = 1_800_000_000_000; // a fixed "now" far from zero

// A small policy so the arithmetic in each test is obvious.
const P: SessionPolicy = {
  idleTimeoutMs: 30 * MIN,
  absoluteLifetimeMs: 12 * HOUR,
  warningMs: 2 * MIN,
  heartbeatIntervalMs: 5 * MIN,
  activityWriteThrottleMs: 5000,
  serverSlackMs: MIN,
};

test('the shipped policy: 30 minutes idle, 12 hours absolute, and sane proportions', () => {
  assert.equal(SESSION_POLICY.idleTimeoutMs, 30 * MIN);
  assert.equal(SESSION_POLICY.absoluteLifetimeMs, 12 * HOUR);
  assert.ok(SESSION_POLICY.warningMs >= 20_000, 'WCAG 2.2.1: at least 20 seconds of warning');
  assert.ok(SESSION_POLICY.warningMs < SESSION_POLICY.idleTimeoutMs);
  assert.ok(SESSION_POLICY.heartbeatIntervalMs < SESSION_POLICY.idleTimeoutMs);
  assert.ok(SESSION_POLICY.activityWriteThrottleMs < SESSION_POLICY.warningMs);
  assert.ok(SESSION_POLICY.idleTimeoutMs < SESSION_POLICY.absoluteLifetimeMs);
});

test('the server waits longer than the browser, by a heartbeat and the slack', () => {
  assert.equal(serverIdleWindowMs(P), 36 * MIN);
  assert.ok(serverIdleWindowMs() > SESSION_POLICY.idleTimeoutMs);
});

test('absolute lifetime: from auth_time (seconds), inclusive at the limit', () => {
  const authTime = T0 / 1000;
  assert.equal(isPastAbsoluteLifetime(authTime, T0, P), false);
  assert.equal(isPastAbsoluteLifetime(authTime, T0 + 12 * HOUR - 1, P), false);
  assert.equal(isPastAbsoluteLifetime(authTime, T0 + 12 * HOUR, P), true);
  assert.equal(isPastAbsoluteLifetime(authTime, T0 + 90 * 24 * HOUR, P), true);
});

test('active: just signed in', () => {
  const s = clientSessionState(T0, { start: T0, lastActivity: T0 }, P);
  assert.deepEqual(s, { phase: 'active', reason: null, msLeft: 30 * MIN });
});

test('idle: active until the warning window, warning inside it, expired at the limit', () => {
  const times = { start: T0, lastActivity: T0 };
  assert.equal(clientSessionState(T0 + 28 * MIN - 1, times, P).phase, 'active');

  const warn = clientSessionState(T0 + 28 * MIN, times, P);
  assert.deepEqual(warn, { phase: 'warning', reason: 'idle', msLeft: 2 * MIN });

  const last = clientSessionState(T0 + 30 * MIN - 1, times, P);
  assert.deepEqual(last, { phase: 'warning', reason: 'idle', msLeft: 1 });

  assert.deepEqual(clientSessionState(T0 + 30 * MIN, times, P), { phase: 'expired', reason: 'idle', msLeft: 0 });
});

test('activity moves the idle limit, in whichever tab it happened', () => {
  // 29 minutes in (warning showing), then activity: a full window again.
  const s = clientSessionState(T0 + 29 * MIN, { start: T0, lastActivity: T0 + 29 * MIN }, P);
  assert.deepEqual(s, { phase: 'active', reason: null, msLeft: 30 * MIN });
});

test('a login left for months is expired (the reported bug)', () => {
  const s = clientSessionState(T0 + 90 * 24 * HOUR, { start: T0, lastActivity: T0 + MIN }, P);
  assert.equal(s.phase, 'expired');
  assert.equal(s.msLeft, 0);
});

test('no record at all is expired, not "probably fine"', () => {
  assert.equal(clientSessionState(T0, { start: null, lastActivity: null }, P).phase, 'expired');
  assert.equal(clientSessionState(T0, { start: T0, lastActivity: null }, P).phase, 'expired');
  assert.equal(clientSessionState(T0, { start: null, lastActivity: T0 }, P).phase, 'expired');
});

test('absolute: activity does not extend it', () => {
  const justActive = (now: number) => ({ start: T0, lastActivity: now - 1000 });

  const before = T0 + 12 * HOUR - 2 * MIN - 1;
  assert.equal(clientSessionState(before, justActive(before), P).phase, 'active');

  const warnAt = T0 + 12 * HOUR - 2 * MIN;
  assert.deepEqual(clientSessionState(warnAt, justActive(warnAt), P), {
    phase: 'warning',
    reason: 'absolute',
    msLeft: 2 * MIN,
  });

  const end = T0 + 12 * HOUR;
  assert.deepEqual(clientSessionState(end, justActive(end), P), { phase: 'expired', reason: 'absolute', msLeft: 0 });
});

test('when both limits are due, the sooner one is the reason; a tie is absolute', () => {
  // Idle would end in 1 minute, absolute in 90 seconds.
  const now = T0 + 12 * HOUR - 90_000;
  const s = clientSessionState(now, { start: T0, lastActivity: now - 29 * MIN }, P);
  assert.deepEqual(s, { phase: 'warning', reason: 'idle', msLeft: MIN });

  const tie = clientSessionState(T0 + 12 * HOUR - MIN, { start: T0, lastActivity: T0 + 12 * HOUR - 30 * MIN }, P);
  assert.equal(tie.reason, 'absolute');
});

test('a timestamp in the future never buys more than one window', () => {
  // The device clock was set back a year, or the record was edited.
  const future = T0 + 365 * 24 * HOUR;
  const s = clientSessionState(T0, { start: future, lastActivity: future }, P);
  assert.deepEqual(s, { phase: 'active', reason: null, msLeft: 30 * MIN });
});

test('heartbeat: due once the interval has passed', () => {
  assert.equal(heartbeatDue(T0 + 5 * MIN - 1, T0, P), false);
  assert.equal(heartbeatDue(T0 + 5 * MIN, T0, P), true);
  assert.equal(heartbeatDue(T0, 0, P), true, 'never sent');
});

test('an active person is never signed out by the server first', () => {
  // Worst case: a heartbeat, then activity for just under one interval (no
  // new heartbeat is due), then nothing. The browser signs out one idle
  // timeout after the last activity; the server record must outlive that.
  const lastHeartbeat = T0;
  const lastActivity = T0 + P.heartbeatIntervalMs - 1;
  const browserSignsOutAt = lastActivity + P.idleTimeoutMs;
  const serverRecordExpiresAt = lastHeartbeat + serverIdleWindowMs(P);
  assert.ok(serverRecordExpiresAt > browserSignsOutAt);
});
