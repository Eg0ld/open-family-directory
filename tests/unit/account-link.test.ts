import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createAccountLinkHandlers,
  parseLinkChangeRequest,
  planLinkChange,
  recordEmails,
  type AccountLinkDeps,
  type AccountSummary,
  type LinkChangeRequest,
  type LinkState,
  type Plan,
  type PlanInput,
} from '../../lib/auth/account-link.ts';
import type { WhitelistRecord } from '../../lib/auth/whitelist.ts';

const NOW = '2026-10-04T12:00:00.000Z';
const ADMIN = { uid: 'uid-admin', email: 'ada@example.com', whitelistId: 'rec-admin' };

const HIJACKED: WhitelistRecord = {
  id: 'rec-sam',
  data: {
    firstName: 'Sam',
    lastName: 'Example',
    role: 'user',
    email: 'sam@example.com',
    email2: 'Sam.Work@Example.com ',
    authUid: 'uid-hijacker',
    hasAccount: true,
    accountLinkedAt: '2026-08-01T00:00:00.000Z',
  },
};

const HIJACKER: AccountSummary = {
  uid: 'uid-hijacker',
  email: 'sam@example.com',
  emailVerified: false,
  disabled: false,
  providerIds: ['password'],
  createdAt: 'Fri, 01 Aug 2026 00:00:00 GMT',
};

const REAL_SAM: AccountSummary = {
  uid: 'uid-sam',
  email: 'sam.work@example.com',
  emailVerified: true,
  disabled: false,
  providerIds: ['google.com'],
};

function unlinkReq(over: Partial<LinkChangeRequest> = {}): LinkChangeRequest {
  return { userId: 'rec-sam', action: 'unlink', expectedAuthUid: 'uid-hijacker', reason: 'not created by Sam', deleteOldAccount: false, ...over };
}
function relinkReq(over: Partial<LinkChangeRequest> = {}): LinkChangeRequest {
  return { ...unlinkReq(), action: 'relink', accountEmail: 'sam.work@example.com', ...over };
}
function plan(over: Partial<PlanInput>): Plan {
  return planLinkChange({
    request: unlinkReq(),
    record: HIJACKED,
    admin: ADMIN,
    previousAccount: HIJACKER,
    target: null,
    targetLinkedTo: [],
    now: NOW,
    ...over,
  });
}

test('parseLinkChangeRequest validates the body', () => {
  assert.equal(parseLinkChangeRequest(null).ok, false);
  assert.equal(parseLinkChangeRequest({ ...unlinkReq(), userId: '' }).ok, false);
  assert.equal(parseLinkChangeRequest({ ...unlinkReq(), userId: 'a/b' }).ok, false);
  assert.equal(parseLinkChangeRequest({ ...unlinkReq(), action: 'delete' }).ok, false);
  const noExpected: Record<string, unknown> = { ...unlinkReq() };
  delete noExpected.expectedAuthUid;
  assert.equal(parseLinkChangeRequest(noExpected).ok, false, 'expectedAuthUid must be given, even as null');
  assert.equal(parseLinkChangeRequest({ ...unlinkReq(), reason: ' ' }).ok, false);
  assert.equal(parseLinkChangeRequest({ ...unlinkReq(), reason: 'x'.repeat(501) }).ok, false);
  assert.equal(parseLinkChangeRequest({ ...relinkReq(), accountEmail: 'not-an-email' }).ok, false);

  const ok = parseLinkChangeRequest({ ...relinkReq(), accountEmail: ' Sam.Work@Example.com ', reason: '  moved  ' });
  assert.ok(ok.ok);
  assert.equal(ok.ok && ok.value.accountEmail, 'sam.work@example.com');
  assert.equal(ok.ok && ok.value.reason, 'moved');
  const unlink = parseLinkChangeRequest({ ...unlinkReq(), accountEmail: 'ignored@example.com' });
  assert.ok(unlink.ok && unlink.value.accountEmail === undefined);
  assert.ok(parseLinkChangeRequest({ ...relinkReq(), expectedAuthUid: null }).ok);

  const noDelete: Record<string, unknown> = { ...unlinkReq() };
  delete noDelete.deleteOldAccount;
  const parsed = parseLinkChangeRequest(noDelete);
  assert.ok(parsed.ok && parsed.value.deleteOldAccount === false, 'deleteOldAccount defaults to false');
  assert.equal(parseLinkChangeRequest({ ...unlinkReq(), deleteOldAccount: 'yes' }).ok, false);
  assert.equal(
    parseLinkChangeRequest({ ...relinkReq(), expectedAuthUid: null, deleteOldAccount: true }).ok,
    false,
    'nothing to delete when the record is not linked'
  );
  const del = parseLinkChangeRequest({ ...unlinkReq(), deleteOldAccount: true });
  assert.ok(del.ok && del.value.deleteOldAccount === true);
});

test('recordEmails normalizes and de-duplicates', () => {
  assert.deepEqual(recordEmails({ email: 'A@x.com', email2: 'a@x.com ', email3: 'b@x.com' }), ['a@x.com', 'b@x.com']);
  assert.deepEqual(recordEmails({}), []);
});

test('unlink clears authUid and writes an audit record naming the old account', () => {
  const p = plan({ meta: { ipAddress: '203.0.113.9', userAgent: 'test' } });
  assert.ok(p.ok);
  if (!p.ok) return;
  assert.deepEqual(p.set, { hasAccount: false, accountUnlinkedAt: NOW, accountUnlinkedBy: 'uid-admin' });
  assert.deepEqual(p.remove, ['authUid', 'accountLinkedAt']);
  assert.equal(p.previousUid, 'uid-hijacker');
  assert.equal(p.newUid, null);
  assert.deepEqual(p.audit, {
    action: 'user.unlink_account',
    userId: 'uid-admin',
    userEmail: 'ada@example.com',
    targetId: 'rec-sam',
    targetType: 'user',
    details: {
      reason: 'not created by Sam',
      memberName: 'Sam Example',
      previousAuthUid: 'uid-hijacker',
      previousAccount: {
        uid: 'uid-hijacker',
        exists: true,
        email: 'sam@example.com',
        emailVerified: false,
        disabled: false,
        providerIds: ['password'],
        createdAt: 'Fri, 01 Aug 2026 00:00:00 GMT',
      },
      oldAccountAction: 'sign-out',
      newAuthUid: null,
      newAccount: null,
    },
    ipAddress: '203.0.113.9',
    userAgent: 'test',
    timestamp: NOW,
    success: true,
  });
});

test('unlink of a link whose account is gone records that it was gone', () => {
  const p = plan({ previousAccount: null });
  assert.ok(p.ok);
  assert.deepEqual(p.ok && (p.audit.details as Record<string, unknown>).previousAccount, { uid: 'uid-hijacker', exists: false });
});

test('a change against a link that moved since the admin looked is refused', () => {
  assert.deepEqual(plan({ request: unlinkReq({ expectedAuthUid: 'uid-someone-else' }) }), {
    ok: false,
    status: 409,
    error: 'The sign-in link changed since you loaded it. Reload and try again.',
  });
  const unlinked = { id: 'rec-sam', data: { ...HIJACKED.data, authUid: undefined } };
  assert.equal((plan({ record: unlinked }) as { status: number }).status, 409);
});

test('admins cannot change their own record; missing records are 404', () => {
  const self = plan({ record: { id: 'rec-admin', data: { authUid: 'uid-admin' } }, request: unlinkReq({ userId: 'rec-admin', expectedAuthUid: 'uid-admin' }) });
  assert.equal(!self.ok && self.status, 403);
  assert.equal((plan({ record: null }) as { status: number }).status, 404);
});

test('unlink of an unlinked record is a 400', () => {
  const p = plan({ record: { id: 'rec-x', data: { email: 'x@example.com' } }, request: unlinkReq({ userId: 'rec-x', expectedAuthUid: null }) });
  assert.equal(!p.ok && p.status, 400);
});

test('relink moves the link to a verified account on one of the record\'s addresses', () => {
  const p = plan({ request: relinkReq(), target: REAL_SAM, targetLinkedTo: [] });
  assert.ok(p.ok);
  if (!p.ok) return;
  assert.deepEqual(p.set, { authUid: 'uid-sam', hasAccount: true, accountLinkedAt: NOW, accountLinkedBy: 'uid-admin' });
  assert.deepEqual(p.remove, []);
  assert.equal(p.previousUid, 'uid-hijacker');
  assert.equal(p.newUid, 'uid-sam');
  assert.equal(p.audit.action, 'user.relink_account');
  const details = p.audit.details as Record<string, unknown>;
  assert.equal(details.newAuthUid, 'uid-sam');
  assert.deepEqual(details.newAccount, { uid: 'uid-sam', exists: true, email: 'sam.work@example.com', emailVerified: true, disabled: false, providerIds: ['google.com'] });
});

test('relink refuses the unsafe cases', () => {
  const cases: [string, Partial<PlanInput>, number][] = [
    ['address not on the record', { request: relinkReq({ accountEmail: 'other@example.com' }), target: { ...REAL_SAM, email: 'other@example.com' } }, 400],
    ['no such account', { request: relinkReq(), target: null }, 404],
    ['account email differs from the chosen address', { request: relinkReq(), target: { ...REAL_SAM, email: 'sam@example.com' } }, 400],
    ['unverified account (how the takeover happened)', { request: relinkReq({ accountEmail: 'sam@example.com' }), target: { ...HIJACKER, uid: 'uid-new-pw' } }, 400],
    ['disabled account', { request: relinkReq(), target: { ...REAL_SAM, disabled: true } }, 400],
    ['already linked to it', { request: relinkReq({ expectedAuthUid: 'uid-sam' }), record: { id: 'rec-sam', data: { ...HIJACKED.data, authUid: 'uid-sam' } }, target: REAL_SAM, targetLinkedTo: ['rec-sam'] }, 400],
    ['account linked to another record', { request: relinkReq(), target: REAL_SAM, targetLinkedTo: ['rec-other'] }, 409],
  ];
  for (const [name, over, status] of cases) {
    const p = plan(over);
    assert.equal(p.ok, false, name);
    assert.equal(!p.ok && p.status, status, name);
  }
});

test('a bulk-imported record keyed by the old uid comes with a warning', () => {
  const keyed = { id: 'uid-hijacker', data: { ...HIJACKED.data } };
  const p = plan({ record: keyed, request: unlinkReq({ userId: 'uid-hijacker' }) });
  assert.ok(p.ok);
  assert.ok(p.ok && p.warnings.some((w) => /can still read this one record/.test(w)));
});

test('admins cannot unlink their own account from a record, or link it to someone else', () => {
  const mine = { id: 'rec-other', data: { ...HIJACKED.data, authUid: 'uid-admin' } };
  const unlink = plan({ record: mine, request: unlinkReq({ userId: 'rec-other', expectedAuthUid: 'uid-admin' }), previousAccount: null });
  assert.equal(!unlink.ok && unlink.status, 403);
  const adminAccount: AccountSummary = { ...REAL_SAM, uid: 'uid-admin' };
  const relink = plan({ request: relinkReq(), target: adminAccount });
  assert.equal(!relink.ok && relink.status, 403);
});

test('unlinking alone warns about what the old account can still do', () => {
  // The takeover shape: an unverified account holding the member's address.
  const hijack = plan({});
  assert.ok(hijack.ok);
  assert.ok(hijack.ok && hijack.warnings.some((w) => /verification link/.test(w) && /delete it/.test(w)));

  // A verified account whose address is still on the record keeps getting in.
  const linkedToSam = { id: 'rec-sam', data: { ...HIJACKED.data, authUid: 'uid-sam' } };
  const verified = plan({ record: linkedToSam, request: unlinkReq({ expectedAuthUid: 'uid-sam' }), previousAccount: REAL_SAM });
  assert.ok(verified.ok);
  assert.ok(verified.ok && verified.warnings.some((w) => /sam\.work@example\.com is verified/.test(w)));

  // An account whose address is not on the record, and no longer reads it: nothing to warn about.
  const elsewhere = plan({ previousAccount: { ...HIJACKER, email: 'someone@else.com' } });
  assert.ok(elsewhere.ok && elsewhere.warnings.length === 0);
});

test('deleting the old account: no leftover warnings, recorded in the audit', () => {
  const keyed = { id: 'uid-hijacker', data: { ...HIJACKED.data } };
  const p = plan({
    record: keyed,
    request: unlinkReq({ userId: 'uid-hijacker', deleteOldAccount: true }),
    previousLinkedTo: ['uid-hijacker'],
  });
  assert.ok(p.ok);
  if (!p.ok) return;
  assert.equal(p.deleteOld, true);
  assert.deepEqual(p.warnings, []);
  assert.equal((p.audit.details as Record<string, unknown>).oldAccountAction, 'delete');

  const relink = plan({ request: relinkReq({ deleteOldAccount: true }), target: REAL_SAM, previousLinkedTo: ['rec-sam'] });
  assert.ok(relink.ok && relink.deleteOld && relink.newUid === 'uid-sam');
});

test('deleting the old account is refused when it would lock out another record, or was not checked', () => {
  const shared = plan({ request: unlinkReq({ deleteOldAccount: true }), previousLinkedTo: ['rec-sam', 'rec-other'] });
  assert.equal(!shared.ok && shared.status, 409);
  const unchecked = plan({ request: unlinkReq({ deleteOldAccount: true }) });
  assert.equal(!unchecked.ok && unchecked.status, 500);
  // An account that is already gone has nothing to delete; the unlink goes ahead.
  const gone = plan({ request: unlinkReq({ deleteOldAccount: true }), previousAccount: null });
  assert.ok(gone.ok && gone.deleteOld === false);
});

// ---- the handlers, with fake dependencies --------------------------------

function fakeDeps(opts: { admin?: boolean; records?: WhitelistRecord[]; accounts?: AccountSummary[] } = {}) {
  const records = new Map((opts.records ?? [HIJACKED]).map((r) => [r.id, { id: r.id, data: { ...r.data } }]));
  const accounts = opts.accounts ?? [HIJACKER, REAL_SAM];
  const audit: Record<string, unknown>[] = [];
  const after: unknown[] = [];
  const events: string[] = [];

  const linkedTo = (uid: string) => [...records.values()].filter((r) => r.data.authUid === uid).map((r) => r.id);
  const state = (userId: string, targetUid: string | null, previousUid: string | null = null): LinkState => ({
    record: records.get(userId) ?? null,
    targetLinkedTo: targetUid ? linkedTo(targetUid) : [],
    previousLinkedTo: previousUid ? linkedTo(previousUid) : undefined,
  });

  const deps: AccountLinkDeps = {
    rateLimit: async (_req, tier) => {
      events.push(`rate:${tier}`);
      return null;
    },
    requireAdmin: async (_req, { csrf }) => {
      events.push(`admin:${csrf ? 'csrf' : 'plain'}`);
      return opts.admin === false
        ? { response: Response.json({ success: false, error: 'Admin access required' }, { status: 403 }) }
        : { response: null, admin: ADMIN };
    },
    getAccountByUid: async (uid) => {
      events.push(`uid:${uid}`);
      return accounts.find((a) => a.uid === uid) ?? null;
    },
    getAccountByEmail: async (email) => {
      events.push(`email:${email}`);
      return accounts.find((a) => a.email === email) ?? null;
    },
    readState: async (userId, targetUid) => state(userId, targetUid),
    commit: async (userId, targetUid, previousUid, decide) => {
      events.push(`commit:${previousUid ?? '-'}`);
      const p = decide(state(userId, targetUid, previousUid));
      if (p.ok) {
        const rec = records.get(userId)!;
        Object.assign(rec.data, p.set);
        for (const f of p.remove) delete rec.data[f];
        audit.push(p.audit);
      }
      return p;
    },
    afterChange: async (change) => {
      after.push(change);
      return { oldAccountDeleted: change.deleteOld, warnings: [] };
    },
    now: () => NOW,
    meta: () => ({ ipAddress: '203.0.113.9' }),
  };
  return { deps, records, audit, after, events };
}

function postReq(body: unknown): Request {
  return new Request('https://family.test/api/admin/account-link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('POST: a non-admin is refused before anything is read or written', async () => {
  const { deps, audit, events } = fakeDeps({ admin: false });
  const res = await createAccountLinkHandlers(deps).POST(postReq(unlinkReq()));
  assert.equal(res.status, 403);
  assert.deepEqual(events, ['rate:sensitive', 'admin:csrf']);
  assert.equal(audit.length, 0);
});

test('POST: unlink changes the record and leaves exactly one audit record', async () => {
  const { deps, records, audit, after } = fakeDeps();
  const res = await createAccountLinkHandlers(deps).POST(postReq(unlinkReq()));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.success, true);
  assert.equal(body.authUid, null);
  assert.equal(body.oldAccountDeleted, false);
  assert.equal(body.warnings.length, 1, 'the account left in place is warned about');
  const rec = records.get('rec-sam')!.data;
  assert.equal(rec.authUid, undefined);
  assert.equal(rec.hasAccount, false);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'user.unlink_account');
  assert.equal(audit[0].ipAddress, '203.0.113.9');
  assert.deepEqual(after, [{ previousUid: 'uid-hijacker', newUid: null, deleteOld: false, role: 'user' }]);
});

test('POST: unlink and delete reads what the old account is linked to, then deletes it', async () => {
  const { deps, audit, after, events } = fakeDeps();
  const res = await createAccountLinkHandlers(deps).POST(postReq(unlinkReq({ deleteOldAccount: true })));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.oldAccountDeleted, true);
  assert.deepEqual(body.warnings, []);
  assert.ok(events.includes('commit:uid-hijacker'));
  assert.equal((audit[0].details as Record<string, unknown>).oldAccountAction, 'delete');
  assert.deepEqual(after, [{ previousUid: 'uid-hijacker', newUid: null, deleteOld: true, role: 'user' }]);
});

test('POST: delete refused when the old account is linked to a second record; nothing written', async () => {
  const twin = { id: 'rec-twin', data: { firstName: 'Twin', authUid: 'uid-hijacker', email: 'twin@example.com' } };
  const { deps, records, audit, after } = fakeDeps({ records: [HIJACKED, twin] });
  const res = await createAccountLinkHandlers(deps).POST(postReq(unlinkReq({ deleteOldAccount: true })));
  assert.equal(res.status, 409);
  assert.equal(records.get('rec-sam')!.data.authUid, 'uid-hijacker');
  assert.equal(audit.length, 0);
  assert.equal(after.length, 0);
});

test('POST: relink then a stale second attempt', async () => {
  const { deps, records, audit } = fakeDeps();
  const h = createAccountLinkHandlers(deps);
  const ok = await h.POST(postReq(relinkReq()));
  assert.equal(ok.status, 200);
  assert.equal(records.get('rec-sam')!.data.authUid, 'uid-sam');
  // Someone else, still looking at the old link, tries to unlink it.
  const stale = await h.POST(postReq(unlinkReq()));
  assert.equal(stale.status, 409);
  assert.equal(audit.length, 1);
});

test('POST: a refused plan writes nothing', async () => {
  const { deps, records, audit, after } = fakeDeps();
  const res = await createAccountLinkHandlers(deps).POST(postReq(relinkReq({ accountEmail: 'sam@example.com' })));
  assert.equal(res.status, 400);
  assert.equal(records.get('rec-sam')!.data.authUid, 'uid-hijacker');
  assert.equal(audit.length, 0);
  assert.equal(after.length, 0);
});

test('POST: bad JSON and bad bodies are 400s', async () => {
  const { deps } = fakeDeps();
  const h = createAccountLinkHandlers(deps);
  const bad = new Request('https://family.test/x', { method: 'POST', body: '{nope' });
  assert.equal((await h.POST(bad)).status, 400);
  assert.equal((await h.POST(postReq({ userId: 'rec-sam' }))).status, 400);
});

test('GET: shows the linked account and previews a candidate', async () => {
  const { deps, events } = fakeDeps();
  const h = createAccountLinkHandlers(deps);
  const res = await h.GET(new Request('https://family.test/api/admin/account-link?userId=rec-sam'));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.record.authUid, 'uid-hijacker');
  assert.deepEqual(body.record.emails, ['sam@example.com', 'sam.work@example.com']);
  assert.equal(body.linkedAccount.emailVerified, false);
  assert.equal(body.linkedAccountExists, true);
  assert.ok(body.linkedAccountWarnings.some((w: string) => /verification link/.test(w)));
  assert.equal(body.candidate, undefined);
  assert.equal(events[1], 'admin:plain');

  const preview = await (await h.GET(new Request('https://family.test/api/admin/account-link?userId=rec-sam&accountEmail=sam.work@example.com'))).json();
  assert.equal(preview.candidate.uid, 'uid-sam');
  assert.equal(preview.candidateProblem, null);

  const blocked = await (await h.GET(new Request('https://family.test/api/admin/account-link?userId=rec-sam&accountEmail=sam@example.com'))).json();
  assert.equal(blocked.candidate.uid, 'uid-hijacker');
  assert.match(blocked.candidateProblem, /already linked|isn't verified/);
});

test('GET: non-admins and unknown records', async () => {
  const refused = await createAccountLinkHandlers(fakeDeps({ admin: false }).deps).GET(new Request('https://family.test/x?userId=rec-sam'));
  assert.equal(refused.status, 403);
  const h = createAccountLinkHandlers(fakeDeps().deps);
  assert.equal((await h.GET(new Request('https://family.test/x?userId=nope'))).status, 404);
  assert.equal((await h.GET(new Request('https://family.test/x'))).status, 400);
});
