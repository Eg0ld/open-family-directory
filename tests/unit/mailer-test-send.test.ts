import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mailingListRecipients, type MailerStore } from '../../lib/email/recipients.ts';
import { liveRunNote, sendTestEmail, withTestNote, type LiveRunReach } from '../../lib/email/testSend.ts';

const ROOT = join(import.meta.dirname, '..', '..');

type StoredDoc = { id: string; data: { [field: string]: unknown } };

/** An in-memory Firestore with only reads: any write would throw. Records every read. */
function fakeDb(collections: { [name: string]: StoredDoc[] }) {
  const reads: string[] = [];
  const db: MailerStore = {
    collection(name) {
      const docs = collections[name] ?? [];
      return {
        doc: (id) => ({
          async get() {
            reads.push(`${name}/${id}`);
            const found = docs.find((d) => d.id === id);
            return { exists: !!found, data: () => found?.data };
          },
        }),
        where: (field, op, value) => ({
          async get() {
            reads.push(`${name} where ${field} ${op} ${String(value)}`);
            return { docs: docs.filter((d) => d.data[field] === value).map((d) => ({ id: d.id, data: () => d.data })) };
          },
        }),
      };
    },
  };
  return { db, reads };
}

const ADMIN = 'admin@example.com';
const listMember = (i: number): StoredDoc => ({ id: `u${i}`, data: { email: `person${i}@example.com`, mailingList: true, role: 'user' } });
const users: StoredDoc[] = [
  ...Array.from({ length: 40 }, (_, i) => listMember(i)),
  { id: 'admin', data: { email: ADMIN, mailingList: true, role: 'admin' } },
  { id: 'noaddress', data: { email: '', mailingList: true, role: 'user' } },
  { id: 'broken', data: { email: 'not an address', mailingList: true, role: 'user' } },
  { id: 'off', data: { email: 'off@example.com', mailingList: false, role: 'user' } },
];
const NOW = new Date('2026-11-09T15:00:00Z'); // the next run is Saturday Nov 28, carrying December
const HTML = '<!DOCTYPE html><html><body style="margin: 0;"><table><tr><td>December birthdays</td></tr></table></body></html>';

test('the cron\'s list: on the mailing list with a usable address, lowercased and trimmed', async () => {
  const { db, reads } = fakeDb({
    users: [
      { id: 'a', data: { email: ' Ann@Example.com ', mailingList: true } },
      { id: 'b', data: { email: 'ben@example.com', mailingList: false } },
      { id: 'c', data: { mailingList: true } },
      { id: 'd', data: { email: 'dee@', mailingList: true } },
      { id: 'e', data: { email: 'eve@example.com', mailingList: 'true' } },
    ],
  });
  const list = await mailingListRecipients(db);
  assert.deepEqual(list.recipients.map((r) => [r.id, r.email]), [['a', 'ann@example.com']]);
  assert.equal(list.withoutEmail, 2);
  assert.deepEqual(reads, ['users where mailingList == true']);
});

test('the test email goes to the admin alone, exactly once, however many are on the list', async () => {
  const { db, reads } = fakeDb({ users, settings: [{ id: 'monthlyMailer', data: { enabled: true } }] });
  const sent: Array<{ to: string; subject: string; html: string }> = [];
  const result = await sendTestEmail(
    { db, send: async (message) => { sent.push(message); }, now: NOW },
    { to: ADMIN, month: 11, subject: '[TEST] December', html: HTML }
  );

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, ADMIN);
  assert.equal(sent[0].subject, '[TEST] December');
  // Counted the way the cron builds its list: 40 + the admin, not the two without an address.
  assert.equal(result.reach.recipients, 41);
  assert.equal(result.reach.withoutEmail, 2);
  assert.equal(result.reach.runAt, '2026-11-28T18:00:00.000Z');
  assert.deepEqual([result.reach.month, result.reach.monthName, result.reach.year], [11, 'December', 2026]);
  assert.equal(result.reach.switchOn, true);
  assert.match(result.note, /^Test only: the live run on Saturday, November 28 will send this to 41 people\./);
  assert.match(result.note, /The monthly switch is on\./);
  // Only reads: the list and the switch. No ledger, no lock, no log, no report.
  assert.deepEqual(reads.sort(), ['settings/monthlyMailer', 'users where mailingList == true']);
  // The note sits at the top of the body, and the email itself is intact after it.
  const at = sent[0].html.indexOf('Test only:');
  assert.ok(at > sent[0].html.indexOf('<body'), 'note inside the body');
  assert.ok(at < sent[0].html.indexOf('December birthdays'), 'note above the email');
  assert.ok(sent[0].html.includes('<table><tr><td>December birthdays</td></tr></table>'));
  // Nobody's address but the admin's is anywhere in what was sent.
  assert.doesNotMatch(JSON.stringify(sent), /person\d+@|off@/);
});

test('a send that fails is not retried, and goes to nobody else', async () => {
  const { db } = fakeDb({ users });
  const tried: string[] = [];
  await assert.rejects(
    sendTestEmail(
      { db, send: async (message) => { tried.push(message.to); throw new Error('SMTP down'); }, now: NOW },
      { to: ADMIN, month: 11, subject: 's', html: HTML }
    ),
    /SMTP down/
  );
  assert.deepEqual(tried, [ADMIN]);
});

const reach = (over: Partial<LiveRunReach> = {}): LiveRunReach => ({
  recipients: 41, withoutEmail: 0, runAt: '2026-11-28T18:00:00.000Z', month: 11, monthName: 'December', year: 2026, switchOn: true, ...over,
});

test('the switch off is said plainly, with the date it would go out', () => {
  const lines = liveRunNote(reach({ switchOn: false }), 11);
  assert.equal(lines.at(-1), 'The monthly switch is off: nothing goes out on Saturday, November 28 unless it is turned on before then.');
});

test('a test of another month says which month the live run carries', () => {
  const lines = liveRunNote(reach({ recipients: 1 }), 0);
  assert.equal(lines[0], 'Test only: this is January\'s email. The next live run, on Saturday, November 28, sends December\'s to 1 person.');
});

test('people with no usable address are counted, and only when there are some', () => {
  assert.equal(liveRunNote(reach(), 11).length, 2);
  assert.match(liveRunNote(reach({ withoutEmail: 1 }), 11)[1], /^1 more on the mailing list has no usable email address/);
  assert.match(liveRunNote(reach({ withoutEmail: 3 }), 11)[1], /^3 more on the mailing list have no usable/);
});

test('the note is escaped, and placed first even without a body tag', () => {
  const html = withTestNote('<p>email</p>', ['<b>&</b>']);
  assert.ok(html.startsWith('<div'));
  assert.ok(html.includes('&lt;b&gt;&amp;&lt;/b&gt;'));
  assert.ok(html.endsWith('<p>email</p>'));
});

test('the routes: the test send mails only the admin, and only real sends report', () => {
  const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
  const testRoute = read('app/api/send-test-email/route.ts');
  // One mailer call, handed to sendTestEmail, whose only recipient is the signed-in admin.
  assert.equal(testRoute.match(/sendEmail\(/g)?.length, 1);
  assert.match(testRoute, /sendTestEmail\(\s*\{ db: adminDb, send: \(message\) => sendEmail\(\{ \.\.\.message, config: smtpConfig \}\), checkDelivery: checkListDelivery \},\s*\{ to: currentUserEmail,/);
  // The delivery check only reads: DNS, SES's read calls and the ledger. It is handed no sender.
  const checkFn = testRoute.slice(testRoute.indexOf('const checkListDelivery'), testRoute.indexOf('const { reach, note, delivery }'));
  assert.ok(checkFn.includes('checkDelivery('), 'the route runs the check');
  assert.doesNotMatch(checkFn, /sendEmail|send:|\.add\(|\.set\(|\.update\(/);
  assert.match(testRoute, /const currentUserEmail = auth\?\.email;/);
  assert.doesNotMatch(testRoute, /sendRunReport|deliverToAll|mailingListRecipients|runReport/);

  for (const rel of ['app/api/cron/send-birthday-emails/route.ts', 'app/api/send-birthday-emails/route.ts']) {
    const source = read(rel);
    assert.match(source, /mailingListRecipients\(adminDb\)/, `${rel} builds its list with mailingListRecipients`);
    assert.doesNotMatch(source, /where\('mailingList'/, `${rel} has its own copy of the list rule`);
    assert.match(source, /sendRunReport\(/, `${rel} reports`);
  }
});
