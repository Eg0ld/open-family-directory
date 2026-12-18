/**
 * Session lifetime policy: every number that decides when a signed-in person
 * is signed out again lives here, and nowhere else.
 *
 * Two limits, as the OWASP Session Management Cheat Sheet and ASVS 3.3 ask:
 *
 *  - IDLE: no activity for `idleTimeoutMs` ends the session. The browser
 *    shows a warning `warningMs` before that, with a "Stay signed in" button.
 *  - ABSOLUTE: `absoluteLifetimeMs` after the sign-in itself the session ends
 *    whatever the activity, and the person signs in again.
 *
 * Both are enforced twice. The browser enforces them so the screen locks and
 * every tab signs out together (components/auth/AuthContext.tsx). The server
 * enforces them so that a copied token, or a browser that ignores the
 * JavaScript, gets nothing: lib/auth/session.ts checks the ID token's
 * `auth_time` for the absolute limit and a last-seen record for the idle one.
 *
 * Why 12 hours and not longer for the absolute limit: with a 30 minute idle
 * limit a session only lives past a few hours if something touches it every
 * half hour without a break. A person does not; a script holding a stolen
 * token does. So a short absolute limit costs family members nothing and
 * bounds what a stolen session is worth.
 *
 * Pure: no browser or server APIs, so tests/unit can run it.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export interface SessionPolicy {
  /** No activity for this long ends the session. */
  idleTimeoutMs: number;
  /** The session ends this long after sign-in, active or not. */
  absoluteLifetimeMs: number;
  /** How long before the end the warning is shown. */
  warningMs: number;
  /** While the person is active, the browser tells the server at most this often. */
  heartbeatIntervalMs: number;
  /** Activity is written to shared storage at most this often. */
  activityWriteThrottleMs: number;
  /** Extra the server allows on top of idle + heartbeat (clocks, slow requests). */
  serverSlackMs: number;
}

export const SESSION_POLICY: SessionPolicy = {
  idleTimeoutMs: 30 * MINUTE,
  absoluteLifetimeMs: 12 * HOUR,
  warningMs: 2 * MINUTE,
  heartbeatIntervalMs: 5 * MINUTE,
  activityWriteThrottleMs: 5 * 1000,
  serverSlackMs: 1 * MINUTE,
};

/**
 * How long the SERVER lets a session go unseen. Longer than the browser's
 * idle limit by one heartbeat interval plus slack: an active person's last
 * heartbeat can be that old when they stop, and the browser must always be
 * the first to sign out, never the server under an active person.
 */
export function serverIdleWindowMs(policy: SessionPolicy = SESSION_POLICY): number {
  return policy.idleTimeoutMs + policy.heartbeatIntervalMs + policy.serverSlackMs;
}

/** True when a sign-in at `authTimeSeconds` (a JWT `auth_time`) is past the absolute limit. */
export function isPastAbsoluteLifetime(
  authTimeSeconds: number,
  nowMs: number,
  policy: SessionPolicy = SESSION_POLICY
): boolean {
  return nowMs - authTimeSeconds * 1000 >= policy.absoluteLifetimeMs;
}

export type SessionEndReason = 'idle' | 'absolute';

export interface ClientSessionTimes {
  /** When this browser's session began (ms), or null if it has no record. */
  start: number | null;
  /** The last activity in ANY tab (ms), or null if there is no record. */
  lastActivity: number | null;
}

export interface ClientSessionState {
  phase: 'active' | 'warning' | 'expired';
  /** Which limit is (about to be) hit; null while 'active'. */
  reason: SessionEndReason | null;
  /** Time left before sign-out; 0 when expired. */
  msLeft: number;
}

/**
 * Where a browser session stands at `nowMs`.
 *
 * A session with no record is expired: a saved Firebase login whose activity
 * record is gone (or was never written) has nothing to show it was used
 * recently, and "probably fine" is how a months-old login stayed open.
 *
 * A timestamp in the future (the device clock was set back) counts as "now",
 * so it can never buy more than one full window.
 */
export function clientSessionState(
  nowMs: number,
  times: ClientSessionTimes,
  policy: SessionPolicy = SESSION_POLICY
): ClientSessionState {
  if (times.start === null || times.lastActivity === null) {
    return { phase: 'expired', reason: 'idle', msLeft: 0 };
  }
  const idleLeft = Math.min(times.lastActivity, nowMs) + policy.idleTimeoutMs - nowMs;
  const absoluteLeft = Math.min(times.start, nowMs) + policy.absoluteLifetimeMs - nowMs;
  // On a tie the absolute limit wins: activity cannot extend it.
  const reason: SessionEndReason = absoluteLeft <= idleLeft ? 'absolute' : 'idle';
  const msLeft = Math.min(idleLeft, absoluteLeft);

  if (msLeft <= 0) return { phase: 'expired', reason, msLeft: 0 };
  if (msLeft <= policy.warningMs) return { phase: 'warning', reason, msLeft };
  return { phase: 'active', reason: null, msLeft };
}

/** Whether an active browser should tell the server it is still there. */
export function heartbeatDue(
  nowMs: number,
  lastHeartbeatMs: number,
  policy: SessionPolicy = SESSION_POLICY
): boolean {
  return nowMs - lastHeartbeatMs >= policy.heartbeatIntervalMs;
}

/**
 * The 401 body every API route sends for a session the server has ended.
 * lib/api-client.ts and AuthContext look for `code`, never the wording.
 */
export const SESSION_EXPIRED_CODE = 'session-expired';
export const SESSION_EXPIRED_ERROR = 'Your session has ended. Please sign in again.';

/**
 * The 503 body when the session check itself could not run. The person is not
 * signed out: the same sign-in works again as soon as the check is back.
 */
export const SESSION_CHECK_UNAVAILABLE_CODE = 'session-check-unavailable';
export const SESSION_CHECK_UNAVAILABLE_ERROR =
  "We can't confirm your sign-in right now. Please try again in a few minutes.";
