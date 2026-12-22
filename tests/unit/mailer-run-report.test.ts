import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MailerStore } from '../../lib/email/recipients.ts';
import { buildRunReport, reportRecipients, sendRunReport, type RunReport } from '../../lib/email/runReport.ts';

type StoredDoc = { id: string; data: { [field: string]: unknown } };

/** An in-memory Firestore with only reads: any write would throw. Records every read. */
function fakeDb(collections: { [name: string]: StoredDoc[] }, fail: { settings?: boolean; users?: boolean } = {}) {
  const reads: string[] = [];
  const db: MailerStore = {
    collection(name) {
      const docs = collections[name] ?? [];
      return {
        doc: (id) => ({
          async get() {
            reads.push(`${name}/${id}`);
            if (fail.settings && name === 'settings') throw new Error('UNAVAILABLE');
            const found = docs.find((d) => d.id === id);
            return { exists: !!found, data: () => found?.data };
          },
        }),
        where: (field, op, value) => ({
          async get() {
            reads.push(`${name} where ${field} ${op} ${String(value)}`);
            if (fail.users && name === 'users') throw new Error('UNAVAILABLE');
            return { docs: docs.filter((d) => d.data[field] === value).map((d) => ({ id: d.id, data: () => d.data })) };
          },
        }),
      };
    },
  };
  return { db, reads };
}

/** Runs fn with console.error collected instead of printed. */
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

const users: StoredDoc[] = [
  { id: 'admin-a', data: { email: 'Admin-A@Example.com', role: 'admin', mailingList: true } },
  { id: 'admin-b', data: { email: 'admin-b@example.com', role: 'admin', mailingList: true } },
  { id: 'noaddress', data: { email: '', role: 'admin' } },
  { id: 'cousin', data: { email: 'cousin@example.com', role: 'user', mailingList: true } },
];

const finished: RunReport = {
  via: 'cron',
  month: 11,
  year: 2026,
  counts: { total: 87, sent: 84, failed: 2, skipped: 1 },
  withoutEmail: 0,
  finished: true,
};

test('the report has the month, the counts and how the run ended, and nobody\'s address', () => {
  const { subject, html } = buildRunReport(finished);
  assert.equal(subject, 'Monthly email report, December 2026: 84 sent, 2 failed');
  for (const row of ['December 2026', 'The automatic monthly run', '>87<', '>84<', '>2<', '>1<', 'Already sent (skipped)', 'Finished: everyone on the list was handled.']) {
    assert.ok(html.includes(row), row);
  }
  assert.ok(html.includes('Email Logs (/admin/mailer)'), 'points at the email log');
  assert.ok(!html.includes('@') && !subject.includes('@'));
  assert.ok(html.includes('has been sent.'));
  assert.ok(!html.includes('No usable email address'), 'that row only when someone was left out');
});

test('a manual run, a cut-short run, and people left out for want of an address', () => {
  const { subject, html } = buildRunReport({
    ...finished,
    via: 'manual',
    counts: { total: 87, sent: 30, failed: 0, skipped: 0 },
    withoutEmail: 2,
    finished: false,
  });
  assert.equal(subject, 'Monthly email report, December 2026: cut short, 30 sent');
  assert.ok(html.includes('A manual send from Monthly Email Management'));
  assert.ok(html.includes('Cut short after 30 of 87.'));
  assert.ok(html.includes('was cut short.') && !html.includes('has been sent'), 'a cut-short run is never called sent');
  assert.ok(html.includes('No usable email address (not tried)'));
  assert.equal(buildRunReport({ ...finished, counts: { total: 3, sent: 3, failed: 0, skipped: 0 } }).subject, 'Monthly email report, December 2026: 3 sent');
});

test('the report goes to the admins by default, lowercased, without the ones with no address', async () => {
  const { db, reads } = fakeDb({ users });
  assert.deepEqual(await reportRecipients(db), ['admin-a@example.com', 'admin-b@example.com']);
  assert.deepEqual(reads, ['settings/mailerReport', 'users where role == admin']);
});

test('settings/mailerReport reportTo overrides the admins', async () => {
  const { db, reads } = fakeDb({
    users,
    settings: [{ id: 'mailerReport', data: { reportTo: ['Owner@Example.com', 'owner@example.com ', 'nonsense', 7, 'second@example.org'] } }],
  });
  assert.deepEqual(await reportRecipients(db), ['owner@example.com', 'second@example.org']);
  assert.deepEqual(reads, ['settings/mailerReport'], 'the admins are not even read');
});

test('an empty, unusable or unreadable reportTo falls back to the admins', async () => {
  for (const reportTo of [[], ['nonsense'], 'admin-a@example.com', null]) {
    const { db } = fakeDb({ users, settings: [{ id: 'mailerReport', data: { reportTo } }] });
    assert.deepEqual(await reportRecipients(db), ['admin-a@example.com', 'admin-b@example.com'], JSON.stringify(reportTo));
  }
  const { db } = fakeDb({ users }, { settings: true });
  const { result } = await quietly(() => reportRecipients(db));
  assert.deepEqual(result, ['admin-a@example.com', 'admin-b@example.com']);
});

test('one email to each report recipient, through the sender alone: only reads, no ledger', async () => {
  const { db, reads } = fakeDb({ users });
  const sent: Array<{ to: string; subject: string }> = [];
  const outcome = await sendRunReport({ db, send: async ({ to, subject }) => { sent.push({ to, subject }); } }, finished);
  assert.deepEqual(sent.map((m) => m.to), ['admin-a@example.com', 'admin-b@example.com']);
  assert.ok(sent.every((m) => m.subject === 'Monthly email report, December 2026: 84 sent, 2 failed'));
  assert.deepEqual(outcome, { recipients: 2, sent: 2 });
  // The fake has no write methods, and nothing outside settings and the admin query was read.
  assert.deepEqual(reads, ['settings/mailerReport', 'users where role == admin']);
});

test('a report that cannot be sent never throws, and one failure does not stop the next', async () => {
  const { db } = fakeDb({ users });
  const tried: string[] = [];
  const { result, logged } = await quietly(() =>
    sendRunReport(
      {
        db,
        send: async ({ to }) => {
          tried.push(to);
          if (to.startsWith('admin-a')) throw Object.assign(new Error('550 <admin-a@example.com> rejected'), { responseCode: 550 });
        },
      },
      finished
    )
  );
  assert.deepEqual(tried, ['admin-a@example.com', 'admin-b@example.com'], 'each tried once, never again');
  assert.deepEqual(result, { recipients: 2, sent: 1 });
  assert.equal(logged.length, 1);
  assert.match(logged[0], /550/);
  assert.ok(!logged[0].includes('@'), 'the log line holds a code, not the address');
});

test('nobody to report to, or no way to find out, is logged and not an error', async () => {
  const none = await quietly(() => sendRunReport({ db: fakeDb({ users: [] }).db, send: async () => { throw new Error('not called'); } }, finished));
  assert.deepEqual(none.result, { recipients: 0, sent: 0 });
  assert.match(none.logged[0], /nobody to send it to/);

  const broken = await quietly(() => sendRunReport({ db: fakeDb({ users }, { users: true }).db, send: async () => { throw new Error('not called'); } }, finished));
  assert.deepEqual(broken.result, { recipients: 0, sent: 0 });
  assert.match(broken.logged[0], /could not be sent/);
});
