import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBulkImport } from '../../lib/users/bulk-import.ts';

const NOW = '2026-10-07T12:00:00.000Z';

test('a row becomes a whitelist record with no account and no password', () => {
  const plan = planBulkImport(
    [{ firstName: ' Alice ', lastName: 'Example', email: ' Alice@Example.com ', password: 'hunter2', phone1: '555-0100' }],
    [],
    NOW
  );
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(plan.records, [
    {
      firstName: 'Alice',
      lastName: 'Example',
      email: 'alice@example.com',
      role: 'user',
      mailingList: true,
      hasAccount: false,
      createdAt: NOW,
      createdBy: 'bulk-import',
      phone1: '555-0100',
    },
  ]);
});

test('nothing sent in a row can set a password, a role, or a link to an account', () => {
  const [record] = planBulkImport(
    [{
      firstName: 'Mallory', lastName: 'Example', email: 'm@example.com',
      password: 'x', defaultPassword: 'y', role: 'admin', authUid: 'uid-victim', hasAccount: true, familyMemberId: 'm1',
    }],
    [],
    NOW
  ).records;
  assert.equal(record.role, 'user');
  assert.equal(record.hasAccount, false);
  for (const key of ['password', 'defaultPassword', 'authUid', 'familyMemberId']) {
    assert.ok(!(key in record), key);
  }
});

test('rows missing a name or a usable email are skipped, by row number only', () => {
  const plan = planBulkImport(
    [
      { firstName: 'A', lastName: 'B' },
      { firstName: '', lastName: 'B', email: 'b@example.com' },
      { firstName: 'C', lastName: 'D', email: 'not-an-email' },
      'junk',
      null,
    ],
    [],
    NOW
  );
  assert.equal(plan.records.length, 0);
  assert.equal(plan.skipped.length, 5);
  assert.match(plan.skipped[0], /^Row 1: /);
  assert.match(plan.skipped[2], /^Row 3: .*not valid/);
  assert.ok(
    plan.skipped.every((message) => !message.includes('@') && !message.includes('not-an-email')),
    'no addresses in messages'
  );
});

test('an address already on the list is skipped, whichever field it is in', () => {
  const plan = planBulkImport(
    [
      { firstName: 'A', lastName: 'L', email: 'TAKEN@example.com' },
      { firstName: 'B', lastName: 'L', email: 'b@example.com', email2: 'taken@example.com' },
      { firstName: 'C', lastName: 'L', email: 'c@example.com' },
    ],
    ['taken@example.com'],
    NOW
  );
  assert.deepEqual(plan.records.map((r) => r.email), ['c@example.com']);
  assert.deepEqual(plan.skipped, ['Row 1: already on the list', 'Row 2: already on the list']);
});

test('the same address twice in one file is imported once', () => {
  const plan = planBulkImport(
    [
      { firstName: 'A', lastName: 'L', email: 'a@example.com', email2: 'a2@example.com' },
      { firstName: 'A', lastName: 'L', email: 'A@example.com' },
      { firstName: 'X', lastName: 'L', email: 'a2@example.com' },
    ],
    [],
    NOW
  );
  assert.equal(plan.records.length, 1);
  assert.equal(plan.records[0].email2, 'a2@example.com');
  assert.equal(plan.skipped.length, 2);
});

test('address keeps only its known parts; not an array is no rows', () => {
  const [record] = planBulkImport(
    [{ firstName: 'A', lastName: 'L', email: 'a@example.com', address: { city: 'Leeds', country: 'UK', evil: '<x>' } }],
    [],
    NOW
  ).records;
  assert.deepEqual(record.address, { city: 'Leeds', country: 'UK' });
  assert.deepEqual(planBulkImport({ length: 1 }, [], NOW), { records: [], skipped: [] });
});
