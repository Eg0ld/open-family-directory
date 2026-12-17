/**
 * Which whitelist (`users`) record belongs to a signed-in caller, and the
 * /api/auth/check-whitelist handler built on it.
 *
 * check-whitelist used to answer `{ allowed }` for any email anyone posted,
 * signed in or not, so the family list could be enumerated one address at a
 * time. It now answers only a caller holding a Firebase ID token, and only
 * about that caller's OWN record. The email in the request body is ignored.
 *
 * "Own" is decided the way lib/api-auth.ts verifyAuth decides membership:
 *  1. the record linked to the caller's account (authUid == uid), written by
 *     /api/auth/link-account or the admin account-link action; otherwise
 *  2. a record whose email/email2/email3 is the token's email, but ONLY when
 *     the token says that email is verified. Anyone can create a password
 *     account for any address, so an unverified email proves nothing.
 *
 * An unverified caller with no linked record gets the same answer whether or
 * not the address is on the list, and no email lookup is made for it, so the
 * reply and its timing say nothing about membership.
 *
 * Pure apart from the injected dependencies, so tests/unit can run it.
 */

import {
  SESSION_CHECK_UNAVAILABLE_CODE,
  SESSION_CHECK_UNAVAILABLE_ERROR,
  SESSION_EXPIRED_CODE,
  SESSION_EXPIRED_ERROR,
} from './session-policy.ts';
import { notAuthorizedMessage } from '../../family.config.ts';

export interface CallerIdentity {
  uid: string;
  email?: string;
  emailVerified: boolean;
}

export interface WhitelistRecord {
  id: string;
  data: Record<string, unknown>;
}

export interface WhitelistLookup {
  /** The record whose authUid is this uid, if any. */
  byAuthUid(uid: string): Promise<WhitelistRecord | null>;
  /** The record with this (normalized) address in email, email2 or email3. */
  byEmail(normalizedEmail: string): Promise<WhitelistRecord | null>;
}

export type OwnRecordResult =
  | { kind: 'member'; record: WhitelistRecord; via: 'authUid' | 'email' }
  | { kind: 'not-member' }
  | { kind: 'verification-required' };

export function normalizeEmail(email: unknown): string {
  return typeof email === 'string' ? email.toLowerCase().trim() : '';
}

export async function findOwnRecord(
  caller: CallerIdentity,
  lookup: WhitelistLookup
): Promise<OwnRecordResult> {
  const linked = await lookup.byAuthUid(caller.uid);
  if (linked) return { kind: 'member', record: linked, via: 'authUid' };

  // Checked before any email lookup, so an unproven address is never looked
  // up at all.
  if (!caller.emailVerified) return { kind: 'verification-required' };

  const email = normalizeEmail(caller.email);
  if (!email) return { kind: 'not-member' };

  const byEmail = await lookup.byEmail(email);
  return byEmail ? { kind: 'member', record: byEmail, via: 'email' } : { kind: 'not-member' };
}

/**
 * Whether a record found by its address is already linked to someone else's
 * account. Only link-account may go on from there: it checks whether that
 * account still exists, and links the record again when it does not.
 */
export function linkedToAnother(record: WhitelistRecord, uid: string): boolean {
  const { authUid } = record.data;
  return typeof authUid === 'string' && authUid !== '' && authUid !== uid;
}

export const NOT_ON_LIST_MESSAGE = notAuthorizedMessage();

export const VERIFY_FIRST_MESSAGE = 'Please verify your email address before signing in.';

/** The JSON check-whitelist sends for a resolved caller (always HTTP 200). */
export function checkWhitelistBody(result: OwnRecordResult): Record<string, unknown> {
  if (result.kind === 'member') {
    const { id, data } = result.record;
    return {
      allowed: true,
      user: {
        id,
        firstName: data.firstName,
        lastName: data.lastName,
        role: data.role,
        hasAccount: data.hasAccount || false,
      },
    };
  }
  if (result.kind === 'not-member') {
    return { allowed: false, message: NOT_ON_LIST_MESSAGE };
  }
  // No `allowed` key at all: an older client reads this as "check failed",
  // never as "not a member".
  return { verificationRequired: true, message: VERIFY_FIRST_MESSAGE };
}

export interface DecodedToken {
  uid: string;
  email?: string;
  email_verified?: boolean;
  auth_time?: number;
}

export interface CheckWhitelistDeps {
  /** A response to send instead (429/503), or null to go on. */
  rateLimit(request: Request): Promise<Response | null>;
  /** False when the Admin SDK is not initialised. */
  ready(): boolean;
  /** Firebase Admin verifyIdToken; throws on a bad or expired token. */
  verifyIdToken(idToken: string): Promise<DecodedToken>;
  lookup: WhitelistLookup;
  /**
   * The session limits (lib/auth/session.ts): false when this token's
   * session is over. Asked only once the caller is known to be a member.
   */
  sessionAlive?(token: DecodedToken): Promise<boolean | 'unavailable'>;
}

export function isQuotaError(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return code === 8 || (typeof message === 'string' && message.includes('RESOURCE_EXHAUSTED'));
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.substring(7);
  // Same floor as verifyAuth: real Firebase ID tokens are far longer.
  return token.length >= 100 ? token : null;
}

export function createCheckWhitelistHandler(deps: CheckWhitelistDeps) {
  return async function checkWhitelist(request: Request): Promise<Response> {
    const limited = await deps.rateLimit(request);
    if (limited) return limited;

    const idToken = bearerToken(request);
    if (!idToken) {
      return Response.json({ error: 'Sign in first.' }, { status: 401 });
    }
    if (!deps.ready()) {
      return Response.json({ error: 'Server configuration error' }, { status: 500 });
    }

    let caller: CallerIdentity;
    let decoded: DecodedToken;
    try {
      decoded = await deps.verifyIdToken(idToken);
      caller = {
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: decoded.email_verified === true,
      };
    } catch {
      return Response.json({ error: 'Sign in first.' }, { status: 401 });
    }

    try {
      let result = await findOwnRecord(caller, deps.lookup);
      if (result.kind === 'member' && linkedToAnother(result.record, caller.uid)) result = { kind: 'not-member' };
      if (result.kind === 'member' && deps.sessionAlive) {
        const alive = await deps.sessionAlive(decoded);
        if (alive === 'unavailable') {
          return Response.json(
            { error: SESSION_CHECK_UNAVAILABLE_ERROR, code: SESSION_CHECK_UNAVAILABLE_CODE },
            { status: 503 }
          );
        }
        if (!alive) {
          return Response.json(
            { error: SESSION_EXPIRED_ERROR, code: SESSION_EXPIRED_CODE },
            { status: 401 }
          );
        }
      }
      return Response.json(checkWhitelistBody(result));
    } catch (error) {
      console.error('Error checking whitelist:', error);
      if (isQuotaError(error)) {
        return Response.json(
          {
            error: 'Database temporarily unavailable due to high usage. Please try again in a few minutes.',
            quotaExceeded: true,
          },
          { status: 503 }
        );
      }
      return Response.json({ error: 'Failed to check whitelist' }, { status: 500 });
    }
  };
}

/**
 * Retry a Firestore call on quota errors (code 8 / RESOURCE_EXHAUSTED) with
 * exponential backoff; any other error is thrown at once.
 */
export async function withQuotaRetry<T>(
  operation: () => Promise<T>,
  maxRetries = 3,
  baseDelay = 1000,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!isQuotaError(error)) throw error;
      await sleep(baseDelay * Math.pow(2, attempt));
    }
  }
  throw lastError;
}

/** Minimal Firestore surface the lookup needs (the Admin SDK's Firestore fits). */
interface QueryableDb {
  collection(name: string): {
    where(field: string, op: '==', value: string): {
      limit(n: number): {
        get(): Promise<{ empty: boolean; docs: { id: string; data(): Record<string, unknown> }[] }>;
      };
    };
  };
}

/** The whitelist lookups, against the `users` collection. */
export function firestoreWhitelistLookup(db: QueryableDb): WhitelistLookup {
  async function first(field: string, value: string): Promise<WhitelistRecord | null> {
    const snap = await withQuotaRetry(() =>
      db.collection('users').where(field, '==', value).limit(1).get()
    );
    if (snap.empty) return null;
    const doc = snap.docs[0];
    return { id: doc.id, data: doc.data() };
  }
  return {
    byAuthUid: (uid) => first('authUid', uid),
    async byEmail(normalizedEmail) {
      for (const field of ['email', 'email2', 'email3']) {
        const found = await first(field, normalizedEmail);
        if (found) return found;
      }
      return null;
    },
  };
}
