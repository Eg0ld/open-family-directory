import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deliverToAll,
  mayClaim,
  monthKey,
  runStatus,
  sendErrorCode,
  type DeliveryLedger,
} from '../../lib/email/delivery.ts';

/** An in-memory ledger with the same claim rule as the Firestore one. */
function memoryLedger(initial: Record<string, { status: string }> = {}) {
  const entries = new Map(Object.entries(initial));
  const ledger: DeliveryLedger = {
    async claim(id) {
      if (!mayClaim(entries.get(id))) return false;
      entries.set(id, { status: 'sending' });
      return true;
    },
    async settle(id, outcome) {
      entries.set(id, { status: outcome.ok ? 'sent' : 'failed' });
    },
  };
  return { ledger, entries };
}

const people = ['ann', 'ben', 'cal', 'dee'].map((id) => ({ id, email: `${id}@example.com` }));
const noSleep = async () => {};

test('mayClaim: only no entry, or a failed one, may be sent to', () => {
  assert.equal(mayClaim(undefined), true);
  assert.equal(mayClaim(null), true);
  assert.equal(mayClaim({ status: 'failed' }), true);
  assert.equal(mayClaim({ status: 'sent' }), false);
  assert.equal(mayClaim({ status: 'sending' }), false);
  assert.equal(mayClaim({}), false);
});

test('monthKey is year and 1-based month', () => {
  assert.equal(monthKey(2026, 10), '2026-11');
  assert.equal(monthKey(2027, 0), '2027-01');
});

test('every recipient is sent once and recorded as it goes', async () => {
  const { ledger, entries } = memoryLedger();
  const sentTo: string[] = [];
  const seen: string[] = [];
  const counts = await deliverToAll({
    recipients: people,
    ledger,
    send: async (r) => { sentTo.push(r.id); },
    onProgress: (c, event, r) => {
      // Each result is in the ledger by the time progress reports it.
      if (event === 'sent') assert.equal(entries.get(r.id)?.status, 'sent');
      seen.push(`${event}:${r.id}:${c.sent}`);
    },
    sleep: noSleep,
  });
  assert.deepEqual(sentTo, ['ann', 'ben', 'cal', 'dee']);
  assert.deepEqual(counts, { total: 4, sent: 4, failed: 0, skipped: 0, errors: [] });
  assert.equal(seen[0], 'sending:ann:0');
  assert.equal(seen[1], 'sent:ann:1');
});

test('a run cut off part-way, then retried, mails nobody twice', async () => {
  const { ledger, entries } = memoryLedger();
  const sentTo: string[] = [];
  // First run: ann and ben are sent, then the function is killed while
  // sending to cal (the send never settles).
  await assert.rejects(
    deliverToAll({
      recipients: people,
      ledger,
      send: async (r) => { sentTo.push(r.id); },
      onProgress: (_c, event, r) => {
        if (event === 'sending' && r.id === 'cal') throw new Error('function timed out');
      },
      sleep: noSleep,
    }),
    /timed out/
  );
  assert.equal(entries.get('cal')?.status, 'sending');

  // The retry skips ann and ben (sent) and cal (unknown), and sends to dee.
  const counts = await deliverToAll({ recipients: people, ledger, send: async (r) => { sentTo.push(r.id); }, sleep: noSleep });
  assert.deepEqual(sentTo, ['ann', 'ben', 'dee']);
  assert.equal(counts.sent, 1);
  assert.equal(counts.skipped, 3);
});

test('a failed send is recorded by code, not address, and a retry sends it again', async () => {
  const { ledger, entries } = memoryLedger();
  const smtpError = Object.assign(new Error('550 5.1.1 <ben@example.com>: Recipient address rejected'), { responseCode: 550 });
  const first = await deliverToAll({
    recipients: people,
    ledger,
    send: async (r) => { if (r.id === 'ben') throw smtpError; },
    sleep: noSleep,
  });
  assert.equal(first.sent, 3);
  assert.equal(first.failed, 1);
  assert.deepEqual(first.errors, ['Failed to send to user ben: 550']);
  assert.ok(!JSON.stringify(first).includes('@'));
  assert.equal(entries.get('ben')?.status, 'failed');

  const retried: string[] = [];
  const second = await deliverToAll({ recipients: people, ledger, send: async (r) => { retried.push(r.id); }, sleep: noSleep });
  assert.deepEqual(retried, ['ben']);
  assert.equal(second.skipped, 3);
});

test('a ledger that cannot be read sends nothing to that recipient', async () => {
  const sentTo: string[] = [];
  const broken: DeliveryLedger = {
    claim: async () => { throw new Error('UNAVAILABLE'); },
    settle: async () => {},
  };
  const counts = await deliverToAll({ recipients: people.slice(0, 2), ledger: broken, send: async (r) => { sentTo.push(r.id); }, sleep: noSleep });
  assert.deepEqual(sentTo, []);
  assert.equal(counts.failed, 2);
  assert.deepEqual(counts.errors, ['Failed to send to user ann: ledger-unavailable', 'Failed to send to user ben: ledger-unavailable']);
});

test('a result that cannot be recorded is still counted once, and is never re-sent', async () => {
  const { ledger, entries } = memoryLedger();
  const flaky: DeliveryLedger = { claim: ledger.claim, settle: async () => { throw new Error('UNAVAILABLE'); } };
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    const counts = await deliverToAll({ recipients: people.slice(0, 1), ledger: flaky, send: async () => {}, sleep: noSleep });
    assert.deepEqual(counts, { total: 1, sent: 1, failed: 0, skipped: 0, errors: [] });
  } finally {
    console.error = original;
  }
  assert.equal(errors.length, 1);
  assert.equal(entries.get('ann')?.status, 'sending');
  assert.equal(await ledger.claim('ann'), false);
});

test('failure lines can name the person, never the address', async () => {
  const { ledger } = memoryLedger();
  const counts = await deliverToAll({
    recipients: [{ id: 'ann', firstName: 'Ann', email: 'ann@example.com' }],
    ledger,
    send: async () => { throw Object.assign(new Error('535 bad login for ann@example.com'), { code: 'EAUTH' }); },
    label: (r) => r.firstName,
    sleep: noSleep,
  });
  assert.deepEqual(counts.errors, ['Failed to send to Ann: EAUTH']);
});

test('sendErrorCode keeps a code and drops text', () => {
  assert.equal(sendErrorCode({ responseCode: 421 }), '421');
  assert.equal(sendErrorCode({ code: 'ECONNREFUSED' }), 'ECONNREFUSED');
  assert.equal(sendErrorCode({ code: 'bad <ben@example.com>' }), 'error');
  assert.equal(sendErrorCode(new Error('x')), 'error');
  assert.equal(sendErrorCode(null), 'error');
});

test('runStatus', () => {
  assert.equal(runStatus({ sent: 3, failed: 0 }), 'success');
  assert.equal(runStatus({ sent: 0, failed: 0 }), 'success');
  assert.equal(runStatus({ sent: 2, failed: 1 }), 'partial');
  assert.equal(runStatus({ sent: 0, failed: 2 }), 'failed');
});
