/**
 * Admin action: unlink a member's whitelist record from its sign-in account,
 * or link it to a different one (`users/{id}.authUid`).
 *
 * Why it exists: a link can point at the wrong account (one made by someone
 * else for a member's address, or a member's old account), and link-account
 * refuses (409) to move a link away from an account that still exists, so
 * nothing but a hand edit in the Firestore console could change authUid.
 * This is that edit, done safely and on the record:
 *
 *  - admin only (with CSRF) on the sensitive rate-limit tier;
 *  - refused if the link changed since the admin looked (expectedAuthUid);
 *  - an admin cannot change their own record's link, unlink their own
 *    account from any record, or link their own account to someone else's;
 *  - relink only to an existing, enabled account whose VERIFIED email is one
 *    of the record's own addresses, and which no other record is linked to;
 *  - the record change and its audit_logs entry are written in one
 *    transaction, so there is never a change without an audit record;
 *  - afterwards, best effort, the old account is deleted if the admin asked
 *    (deleteOldAccount), otherwise its sessions are revoked and its custom
 *    claims cleared; the new account gets the claims link-account would have
 *    set.
 *
 * Unlinking alone does not shut an old account out in two cases, and the
 * plan warns about both:
 *  - its VERIFIED email is still one of the record's addresses: verifyAuth
 *    accepts a verified address on a record, and link-account links an
 *    unlinked record to it again at its next sign-in;
 *  - it is an UNVERIFIED account holding the member's address (how a
 *    takeover looked): signing in with it makes the app mail that address a
 *    verification link, and if the member opens it the account is verified
 *    and links itself again. Firebase also keeps one account per address, so
 *    while it exists the member cannot sign up with that address.
 * Deleting the old account closes both, which is why it is offered here
 * rather than left to the Firebase console.
 *
 * Pure apart from the injected dependencies, so tests/unit can run it.
 */

import type { AuditAction } from '../audit-log.ts';
import { normalizeEmail, type WhitelistRecord } from './whitelist.ts';

export type LinkAction = 'unlink' | 'relink';

export interface LinkChangeRequest {
  userId: string;
  action: LinkAction;
  /** The authUid the admin was shown; null when the record was not linked. */
  expectedAuthUid: string | null;
  /** relink: the account to link, found by this address. */
  accountEmail?: string;
  /** Why, in the admin's words. Kept in the audit record. */
  reason: string;
  /** Delete the old sign-in account afterwards, not just sign it out. */
  deleteOldAccount: boolean;
}

/** What the admin sees of a Firebase Auth account. */
export interface AccountSummary {
  uid: string;
  email?: string;
  emailVerified: boolean;
  disabled: boolean;
  providerIds: string[];
  createdAt?: string;
  lastSignInAt?: string;
}

export interface AdminIdentity {
  uid: string;
  email?: string;
  /** The admin's own whitelist record id. */
  whitelistId?: string;
}

export type ParseResult =
  | { ok: true; value: LinkChangeRequest }
  | { ok: false; error: string };

const MAX_REASON = 500;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isDocId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 &&
    !value.includes('/') && value !== '.' && value !== '..';
}

export function parseLinkChangeRequest(body: unknown): ParseResult {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Invalid request body' };
  const b = body as Record<string, unknown>;

  if (!isDocId(b.userId)) return { ok: false, error: 'userId is required' };
  if (b.action !== 'unlink' && b.action !== 'relink') {
    return { ok: false, error: "action must be 'unlink' or 'relink'" };
  }
  if (!(b.expectedAuthUid === null || isDocId(b.expectedAuthUid))) {
    return { ok: false, error: 'expectedAuthUid is required (null when the record is not linked)' };
  }
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (reason.length < 3) return { ok: false, error: 'Say why (at least a few words); it goes in the audit log' };
  if (reason.length > MAX_REASON) return { ok: false, error: `Keep the reason under ${MAX_REASON} characters` };

  if (b.deleteOldAccount !== undefined && typeof b.deleteOldAccount !== 'boolean') {
    return { ok: false, error: 'deleteOldAccount must be true or false' };
  }
  if (b.deleteOldAccount === true && b.expectedAuthUid === null) {
    return { ok: false, error: 'There is no old account to delete: the record is not linked' };
  }

  const value: LinkChangeRequest = {
    userId: b.userId,
    action: b.action,
    expectedAuthUid: b.expectedAuthUid as string | null,
    reason,
    deleteOldAccount: b.deleteOldAccount === true,
  };
  if (b.action === 'relink') {
    const accountEmail = normalizeEmail(b.accountEmail);
    if (!EMAIL_SHAPE.test(accountEmail)) return { ok: false, error: 'accountEmail is required to relink' };
    value.accountEmail = accountEmail;
  }
  return { ok: true, value };
}

/** The record's sign-in addresses, normalized and de-duplicated. */
export function recordEmails(data: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const field of ['email', 'email2', 'email3']) {
    const e = normalizeEmail(data[field]);
    if (e && !out.includes(e)) out.push(e);
  }
  return out;
}

export function currentAuthUid(data: Record<string, unknown>): string | null {
  return typeof data.authUid === 'string' && data.authUid ? data.authUid : null;
}

export interface PlanInput {
  request: LinkChangeRequest;
  record: WhitelistRecord | null;
  admin: AdminIdentity;
  /** The account the record was linked to (looked up by expectedAuthUid), if it still exists. */
  previousAccount: AccountSummary | null;
  /** relink: the account found by accountEmail, or null if there is none. */
  target: AccountSummary | null;
  /** Ids of every record whose authUid is the target's uid. */
  targetLinkedTo: string[];
  /** Ids of every record whose authUid is the old account's uid (only read when deleting it). */
  previousLinkedTo?: string[];
  now: string;
  meta?: { ipAddress?: string; userAgent?: string };
}

export type Plan =
  | {
      ok: true;
      /** Fields to set on the record. */
      set: Record<string, unknown>;
      /** Fields to delete from the record. */
      remove: string[];
      /** The audit_logs document, written in the same transaction. */
      audit: Record<string, unknown>;
      previousUid: string | null;
      newUid: string | null;
      /** Delete the old account after the commit (it exists and the admin asked). */
      deleteOld: boolean;
      warnings: string[];
    }
  | { ok: false; status: number; error: string };

function refuse(status: number, error: string): Plan {
  return { ok: false, status, error };
}

/** What the audit keeps about an account: enough to recognise it later. */
function accountForAudit(account: AccountSummary | null, uid: string | null): Record<string, unknown> | null {
  if (!uid) return null;
  if (!account) return { uid, exists: false };
  return dropUndefined({
    uid,
    exists: true,
    email: account.email,
    emailVerified: account.emailVerified,
    disabled: account.disabled,
    providerIds: account.providerIds,
    createdAt: account.createdAt,
    lastSignInAt: account.lastSignInAt,
  });
}

function dropUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    out[k] = v !== null && typeof v === 'object' && !Array.isArray(v)
      ? dropUndefined(v as Record<string, unknown>)
      : v;
  }
  return out;
}

/**
 * Decide whether the change may happen and exactly what it writes. Run inside
 * the transaction, against the record as it is now.
 */
export function planLinkChange(input: PlanInput): Plan {
  const { request, record, admin, now } = input;
  if (!record) return refuse(404, 'Member record not found');
  if (admin.whitelistId && admin.whitelistId === record.id) {
    return refuse(403, "You can't change the sign-in link on your own record. Ask another admin.");
  }

  const previousUid = currentAuthUid(record.data);
  if (previousUid !== request.expectedAuthUid) {
    return refuse(409, 'The sign-in link changed since you loaded it. Reload and try again.');
  }
  if (previousUid && previousUid === admin.uid) {
    return refuse(403, "That is your own sign-in account. Ask another admin.");
  }

  let set: Record<string, unknown>;
  let remove: string[];
  let newUid: string | null;
  let action: AuditAction;
  let target: AccountSummary | null = null;

  if (request.action === 'unlink') {
    if (!previousUid) return refuse(400, 'This member is not linked to a sign-in account.');
    set = { hasAccount: false, accountUnlinkedAt: now, accountUnlinkedBy: admin.uid };
    remove = ['authUid', 'accountLinkedAt'];
    newUid = null;
    action = 'user.unlink_account';
  } else {
    const emails = recordEmails(record.data);
    const wanted = normalizeEmail(request.accountEmail);
    if (!wanted || !emails.includes(wanted)) {
      return refuse(400, "That address isn't one of this member's emails. Add it to the member first.");
    }
    target = input.target;
    if (!target) return refuse(404, 'No sign-in account uses that email address.');
    if (normalizeEmail(target.email) !== wanted) {
      return refuse(400, "That account's email doesn't match the address you chose.");
    }
    if (target.disabled) return refuse(400, 'That sign-in account is disabled.');
    if (!target.emailVerified) {
      return refuse(
        400,
        "That account's email address isn't verified. Ask them to sign in with it once: " +
          'the app mails them a verification link. Then try again.'
      );
    }
    if (target.uid === previousUid) return refuse(400, 'This member is already linked to that account.');
    if (target.uid === admin.uid) {
      return refuse(403, "You can't link your own sign-in account to another member's record.");
    }
    if (input.targetLinkedTo.some((id) => id !== record.id)) {
      return refuse(409, 'That sign-in account is linked to another member record. Unlink it there first.');
    }
    set = { authUid: target.uid, hasAccount: true, accountLinkedAt: now, accountLinkedBy: admin.uid };
    remove = [];
    newUid = target.uid;
    action = 'user.relink_account';
  }

  // The old account, if it still exists. It was looked up by expectedAuthUid,
  // which is previousUid by now.
  const previous = previousUid && input.previousAccount?.uid === previousUid ? input.previousAccount : null;
  const deleteOld = request.deleteOldAccount && !!previous;
  if (deleteOld) {
    if (input.previousLinkedTo === undefined) {
      return refuse(500, "Couldn't check what else the old account is linked to, so it was not deleted.");
    }
    if (input.previousLinkedTo.some((id) => id !== record.id)) {
      return refuse(
        409,
        'The old account is also linked to another member record, so deleting it would lock that member out. ' +
          'Unlink it there first, or leave it undeleted.'
      );
    }
  }

  const warnings: string[] = [];
  if (previous && !deleteOld) {
    const address = normalizeEmail(previous.email);
    const onRecord = !!address && recordEmails(record.data).includes(address);
    if (onRecord && previous.emailVerified) {
      warnings.push(
        `${address} is verified and still one of this member's addresses, so the old account can still ` +
          'get into the directory, and links itself to this record again whenever it is unlinked. ' +
          'Remove the address from the member, or delete the account.'
      );
    } else if (onRecord) {
      warnings.push(
        `The old account still holds ${address} without having verified it. If it isn't the member's, ` +
          `delete it: while it exists the member can't sign up with ${address}, and signing in with it ` +
          'mails that address a verification link which, if opened, lets the account link itself to this record again.'
      );
    }
    if (record.id === previous.uid) {
      // firestore.rules lets an account read the record whose id is its uid
      // (bulk-imported records are keyed that way), with or without authUid.
      warnings.push(
        "This record's id is the old account's uid, so that account can still read this one record " +
          'until the account is deleted.'
      );
    }
  }

  const audit = dropUndefined({
    action,
    userId: admin.uid,
    userEmail: admin.email,
    targetId: record.id,
    targetType: 'user',
    details: {
      reason: request.reason,
      memberName: [record.data.firstName, record.data.lastName].filter(Boolean).join(' ') || undefined,
      previousAuthUid: previousUid,
      previousAccount: accountForAudit(previous, previousUid),
      // What happens to the old account after the commit: deleted, or only
      // signed out. A failed delete is reported to the admin and logged.
      oldAccountAction: previous ? (deleteOld ? 'delete' : 'sign-out') : undefined,
      newAuthUid: newUid,
      newAccount: accountForAudit(target, newUid),
    },
    ipAddress: input.meta?.ipAddress,
    userAgent: input.meta?.userAgent,
    timestamp: now,
    success: true,
  });

  return { ok: true, set, remove, audit, previousUid, newUid, deleteOld, warnings };
}

export interface LinkState {
  record: WhitelistRecord | null;
  /** Ids of every record whose authUid is the target uid ([] with no target). */
  targetLinkedTo: string[];
  /** Ids of every record whose authUid is the old uid; read only when it is to be deleted. */
  previousLinkedTo?: string[];
}

export interface AccountLinkDeps {
  /** A response to send instead (429/503), or null to go on. */
  rateLimit(request: Request, tier: 'admin' | 'sensitive'): Promise<Response | null>;
  /** Admin check (and CSRF when asked); a response means refused. */
  requireAdmin(request: Request, opts: { csrf: boolean }): Promise<{ response: Response | null; admin?: AdminIdentity }>;
  getAccountByUid(uid: string): Promise<AccountSummary | null>;
  getAccountByEmail(email: string): Promise<AccountSummary | null>;
  /** Read the record and the records linked to targetUid. */
  readState(userId: string, targetUid: string | null): Promise<LinkState>;
  /**
   * In ONE transaction: read the state, call decide, and if it says ok apply
   * set/remove to the record and create the audit document. Returns decide's
   * plan. previousUid is given only when the old account is to be deleted;
   * then the state's previousLinkedTo lists the records linked to it.
   */
  commit(
    userId: string,
    targetUid: string | null,
    previousUid: string | null,
    decide: (state: LinkState) => Plan
  ): Promise<Plan>;
  /**
   * Best effort after a change: delete the old account (deleteOld) or revoke
   * its sessions, and set the new account's claims. Says whether the old
   * account is gone, with warnings for the admin.
   */
  afterChange(change: {
    previousUid: string | null;
    newUid: string | null;
    deleteOld: boolean;
    role: unknown;
  }): Promise<{ oldAccountDeleted: boolean; warnings: string[] }>;
  now(): string;
  meta(request: Request): { ipAddress?: string; userAgent?: string };
}

function summaryForClient(account: AccountSummary | null): AccountSummary | null {
  return account ? { ...account } : null;
}

export function createAccountLinkHandlers(deps: AccountLinkDeps) {
  /** GET ?userId=...[&accountEmail=...]: the current link, and a candidate to relink to. */
  async function GET(request: Request): Promise<Response> {
    const limited = await deps.rateLimit(request, 'admin');
    if (limited) return limited;
    const { response, admin } = await deps.requireAdmin(request, { csrf: false });
    if (response || !admin) return response ?? Response.json({ error: 'Forbidden' }, { status: 403 });

    const params = new URL(request.url).searchParams;
    const userId = params.get('userId');
    if (!isDocId(userId)) return Response.json({ error: 'userId is required' }, { status: 400 });
    const accountEmail = normalizeEmail(params.get('accountEmail'));

    try {
      const candidate = accountEmail && EMAIL_SHAPE.test(accountEmail)
        ? await deps.getAccountByEmail(accountEmail)
        : null;
      const state = await deps.readState(userId, candidate?.uid ?? null);
      if (!state.record) return Response.json({ error: 'Member record not found' }, { status: 404 });

      const authUid = currentAuthUid(state.record.data);
      const linkedAccount = authUid ? await deps.getAccountByUid(authUid) : null;

      // What unlinking (without deleting) would leave open, shown beside the
      // linked account before the admin chooses.
      const unlinkPreview = authUid
        ? planLinkChange({
            request: { userId, action: 'unlink', expectedAuthUid: authUid, reason: 'preview', deleteOldAccount: false },
            record: state.record,
            admin,
            previousAccount: linkedAccount,
            target: null,
            targetLinkedTo: [],
            now: deps.now(),
          })
        : null;

      let candidateProblem: string | null = null;
      if (accountEmail) {
        const preview = planLinkChange({
          request: { userId, action: 'relink', expectedAuthUid: authUid, accountEmail, reason: 'preview', deleteOldAccount: false },
          record: state.record,
          admin,
          previousAccount: linkedAccount,
          target: candidate,
          targetLinkedTo: state.targetLinkedTo,
          now: deps.now(),
        });
        candidateProblem = preview.ok ? null : preview.error;
      }

      return Response.json({
        record: {
          id: state.record.id,
          authUid,
          hasAccount: state.record.data.hasAccount === true,
          accountLinkedAt: state.record.data.accountLinkedAt ?? null,
          emails: recordEmails(state.record.data),
          isYou: admin.whitelistId === state.record.id,
        },
        linkedAccount: summaryForClient(linkedAccount),
        linkedAccountExists: authUid ? !!linkedAccount : null,
        linkedAccountWarnings: unlinkPreview?.ok ? unlinkPreview.warnings : [],
        candidate: accountEmail ? summaryForClient(candidate) : undefined,
        candidateProblem,
      });
    } catch (error) {
      console.error('Error reading account link:', error);
      return Response.json({ error: 'Failed to read the sign-in link' }, { status: 500 });
    }
  }

  /** POST { userId, action, expectedAuthUid, accountEmail?, reason, deleteOldAccount? }. */
  async function POST(request: Request): Promise<Response> {
    const limited = await deps.rateLimit(request, 'sensitive');
    if (limited) return limited;
    const { response, admin } = await deps.requireAdmin(request, { csrf: true });
    if (response || !admin) return response ?? Response.json({ error: 'Forbidden' }, { status: 403 });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: 'Invalid request body' }, { status: 400 });
    }
    const parsed = parseLinkChangeRequest(body);
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
    const req = parsed.value;

    try {
      const previousAccount = req.expectedAuthUid ? await deps.getAccountByUid(req.expectedAuthUid) : null;
      const target = req.action === 'relink' && req.accountEmail
        ? await deps.getAccountByEmail(req.accountEmail)
        : null;
      const now = deps.now();
      const meta = deps.meta(request);

      let role: unknown;
      const deleteUid = req.deleteOldAccount ? req.expectedAuthUid : null;
      const plan = await deps.commit(req.userId, target?.uid ?? null, deleteUid, (state) => {
        role = state.record?.data.role;
        return planLinkChange({
          request: req,
          record: state.record,
          admin,
          previousAccount,
          target,
          targetLinkedTo: state.targetLinkedTo,
          previousLinkedTo: state.previousLinkedTo,
          now,
          meta,
        });
      });
      if (!plan.ok) return Response.json({ error: plan.error }, { status: plan.status });

      const followUp = await deps.afterChange({
        previousUid: plan.previousUid,
        newUid: plan.newUid,
        deleteOld: plan.deleteOld,
        role,
      });
      return Response.json({
        success: true,
        action: req.action,
        authUid: plan.newUid,
        oldAccountDeleted: followUp.oldAccountDeleted,
        warnings: [...plan.warnings, ...followUp.warnings],
      });
    } catch (error) {
      console.error('Error changing account link:', error);
      return Response.json({ error: 'Failed to change the sign-in link' }, { status: 500 });
    }
  }

  return { GET, POST };
}
