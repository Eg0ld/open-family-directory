import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findNotReached, followUpDue, followUpRun, FOLLOW_UP_AFTER_MS, FOLLOW_UP_UNTIL_MS, type FollowUpDeps, type NotReached, type StoredRun } from '../../lib/email/bounces.ts';
import { buildBounceReport, buildRunReport, sendBounceReport, type RunReport } from '../../lib/email/runReport.ts';
import { SesApiError, type SesAccess, type SuppressedAddress } from '../../lib/email/sesApi.ts';
import { lastMonthlyEmail } from '../../lib/email/schedule.ts';

const ROOT = join(import.meta.dirname, '..', '..');

function ses(addresses: SuppressedAddress[] | Error, complete = true): SesAccess {
  return {
    region: 'us-east-1',
    reader: {
      listSuppressed: async () => {
        if (addresses instanceof Error) throw addresses;
        return { addresses, complete };
      },
      getIdentity: async () => null,
      getAccount: async () => ({ productionAccess: true, sendingEnabled: true }),
    },
  };
}

const list = [
  { id: 'u1', firstName: 'Cleo', lastName: 'Sample', email: 'cleo@example.com' },
  { id: 'u2', firstName: 'Ada', lastName: 'Example', email: 'ada@example.org' },
  { id: 'u3', firstName: 'Ben', lastName: '', email: 'ben@example.net' },
];
const bounced = (email: string) => ({ email, reason: 'BOUNCE' });

async function quietly<T>(fn: () => Promise<T>): Promise<{ result: T; logged: string[] }> {
  const original = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  try {
    return { result: await fn(), logged };
  } finally {
    console.error = original;
  }
}

test('the people on the mailing list whose address SES no longer delivers to, by name', async () => {
  const check = await findNotReached(ses([bounced('ben@example.net'), { email: 'ada@example.org', reason: 'COMPLAINT' }, bounced('stranger@example.com')]), list);
  assert.deepEqual(check, {
    state: 'checked',
    people: [
      { userId: 'u2', name: 'Ada Example', email: 'ada@example.org', complaint: true },
      { userId: 'u3', name: 'Ben', email: 'ben@example.net', complaint: false },
    ],
  });
  assert.deepEqual(await findNotReached(ses([]), list), { state: 'checked', people: [] });
});

test('a list that cannot be read, or only in part, is "unchecked", never "nobody"', async () => {
  assert.deepEqual(await findNotReached({ missing: 'no-key' }, list), { state: 'unchecked', why: 'no-key' });
  assert.deepEqual(await findNotReached({ missing: 'not-ses' }, list), { state: 'unchecked', why: 'not-ses' });
  assert.deepEqual(await findNotReached(ses([bounced('ben@example.net')], false), list), { state: 'unchecked', why: 'failed' });
  const { result, logged } = await quietly(() => findNotReached(ses(new SesApiError('denied', 'arn:aws:iam::1:user/x on cleo@example.com')), list));
  assert.deepEqual(result, { state: 'unchecked', why: 'failed' });
  assert.deepEqual(logged, ['Suppression list could not be read: denied']);
});

const ben: NotReached = { userId: 'u3', name: 'Ben <b>', email: 'ben@example.net', complaint: false };
const report: RunReport = { via: 'cron', month: 11, year: 2026, counts: { total: 115, sent: 115, failed: 0, skipped: 0 }, withoutEmail: 0, finished: true };

test('the report names them, says what to do, and puts it in the subject', () => {
  const { subject, html } = buildRunReport({ ...report, bounces: { state: 'checked', people: [ben, { ...ben, userId: 'u2', name: 'Ada', email: 'ada@example.org', complaint: true }] } });
  assert.equal(subject, 'Monthly email report, December 2026: 115 sent, not reaching 2 people');
  assert.match(html, /Not reaching \(counted as sent\)<\/td><td[^>]*><strong>2</);
  assert.ok(html.includes('<strong>Ben &lt;b&gt;</strong>, ben@example.net: the address does not work'));
  assert.ok(html.includes('<strong>Ada</strong>, ada@example.org: an earlier email was marked as spam'));
  assert.ok(html.includes('Give each of them a current address in the directory'));
});

test('the report with nobody to name, and when it could not look', () => {
  const none = buildRunReport({ ...report, bounces: { state: 'checked', people: [] } });
  assert.equal(none.subject, 'Monthly email report, December 2026: 115 sent');
  assert.match(none.html, /Not reaching \(counted as sent\)<\/td><td[^>]*><strong>0</);
  assert.ok(!none.html.includes('@') && !none.html.includes('<ul>'));
  assert.match(buildRunReport({ ...report, bounces: { state: 'unchecked', why: 'no-key' } }).html, /Not reaching<\/td><td[^>]*><strong>not checked \(it needs a read-only Amazon SES key/);
  assert.match(buildRunReport({ ...report, bounces: { state: 'unchecked', why: 'failed' } }).html, /could not be checked this time/);
  assert.ok(!buildRunReport({ ...report, bounces: { state: 'unchecked', why: 'not-ses' } }).html.includes('Not reaching'));
});

test('the day-after email', async () => {
  const { subject, html } = buildBounceReport(11, 2026, [ben]);
  assert.equal(subject, 'Monthly email, December 2026: not reaching 1 person');
  assert.ok(html.includes('ben@example.net: the address does not work'));
  const sent: string[] = [];
  const db = {
    collection: () => ({
      doc: () => ({ get: async () => ({ exists: true, data: () => ({ reportTo: ['admin@example.com'] }) }) }),
      where: () => ({ get: async () => ({ docs: [] }) }),
    }),
  };
  assert.deepEqual(await sendBounceReport({ db, send: async (m) => { sent.push(`${m.to} ${m.subject}`); } }, 11, 2026, [ben]), { recipients: 1, sent: 1 });
  assert.deepEqual(sent, ['admin@example.com Monthly email, December 2026: not reaching 1 person']);
});

const FINISHED = Date.parse('2026-11-29T18:03:00Z');
const run = (over: StoredRun = {}): StoredRun => ({ status: 'finished', finishedAt: new Date(FINISHED).toISOString(), ...over });

test('a run is looked back at once, from half a day to a week later', () => {
  const at = (ms: number) => new Date(FINISHED + ms);
  assert.equal(followUpDue(run(), at(60 * 60 * 1000)), false, 'too soon');
  assert.equal(followUpDue(run(), at(FOLLOW_UP_AFTER_MS)), true);
  assert.equal(followUpDue(run(), at(23 * 60 * 60 * 1000)), true, 'the next day\'s first firing');
  assert.equal(followUpDue(run(), at(FOLLOW_UP_UNTIL_MS + 1)), false, 'next month\'s report covers it');
  assert.equal(followUpDue(run({ followUpAt: '2026-11-30T17:20:00Z' }), at(FOLLOW_UP_AFTER_MS)), false);
  assert.equal(followUpDue(run({ status: 'running' }), at(FOLLOW_UP_AFTER_MS)), false);
  assert.equal(followUpDue(run({ finishedAt: undefined }), at(FOLLOW_UP_AFTER_MS)), false);
  assert.equal(followUpDue(undefined, at(FOLLOW_UP_AFTER_MS)), false);
});

function deps(over: Partial<FollowUpDeps> = {}) {
  const calls: string[] = [];
  const all: FollowUpDeps = {
    claim: async () => { calls.push('claim'); return run({ notReached: ['u1'] }); },
    release: async () => { calls.push('release'); },
    recipients: async () => list,
    ses: ses([bounced('cleo@example.com'), bounced('ben@example.net')]),
    report: async (people) => { calls.push(`report ${people.map((p) => p.userId)}`); return { sent: 1 }; },
    ...over,
  };
  return { calls, all };
}

test('the follow-up reports only people the run\'s report did not name', async () => {
  const { calls, all } = deps();
  assert.equal(await followUpRun(all), 'reported');
  assert.deepEqual(calls, ['claim', 'report u3']);
});

test('nobody new: no email', async () => {
  const { calls, all } = deps({ ses: ses([bounced('cleo@example.com')]) });
  assert.equal(await followUpRun(all), 'nobody-new');
  assert.deepEqual(calls, ['claim']);
});

test('not due, or no key: nothing is read and nothing is sent', async () => {
  const idle = deps({ claim: async () => null });
  assert.equal(await followUpRun(idle.all), 'not-due');
  assert.deepEqual(idle.calls, []);
  const keyless = deps({ ses: { missing: 'no-key' } });
  assert.equal(await followUpRun(keyless.all), 'unchecked');
  assert.deepEqual(keyless.calls, []);
});

test('a look that failed, or an email that did not go, is tried again at the next firing', async () => {
  const unread = deps({ ses: ses([], false) });
  assert.equal(await followUpRun(unread.all), 'unchecked');
  assert.deepEqual(unread.calls, ['claim', 'release']);
  const unsent = deps({ report: async () => ({ sent: 0 }) });
  assert.equal(await followUpRun(unsent.all), 'not-sent');
  assert.deepEqual(unsent.calls, ['claim', 'release']);
  const broken = deps({ recipients: async () => { throw new Error('UNAVAILABLE'); } });
  await assert.rejects(() => followUpRun(broken.all));
  assert.deepEqual(broken.calls, ['claim', 'release']);
});

test('the last run\'s month: December from its run until January\'s', () => {
  assert.deepEqual(lastMonthlyEmail(new Date('2026-11-30T18:00:00Z'), 29), { month: 11, year: 2026 });
  assert.deepEqual(lastMonthlyEmail(new Date('2026-12-30T18:00:00Z'), 29), { month: 0, year: 2027 });
  assert.deepEqual(lastMonthlyEmail(new Date('2027-01-01T18:00:00Z'), 31), { month: 0, year: 2027 });
});

test('wiring: both sends look people up for the report, and only the cron looks back', () => {
  const cron = readFileSync(join(ROOT, 'app/api/cron/send-birthday-emails/route.ts'), 'utf8');
  const manual = readFileSync(join(ROOT, 'app/api/send-birthday-emails/route.ts'), 'utf8');
  // The people the run sent to: anyone left out for a dead address was never sent anything.
  assert.match(cron, /findNotReached\(sesAccess\(process\.env\), sendTo\)/);
  assert.match(manual, /findNotReached\(sesAccess\(process\.env\), sendTo\)/);
  for (const route of [cron, manual]) {
    assert.match(route, /splitDeadAddresses\(resolver, recipients\)/);
    assert.match(route, /deadAddresses: dead/);
  }
  assert.match(cron, /followUp: await followUp\(firedAt\)/);
  // Ids only are stored; addresses go in the email to the admins alone.
  assert.match(cron, /noteNotReached\(adminDb, key, bounces\.people\.map\(\(p\) => p\.userId\)\)/);
});
