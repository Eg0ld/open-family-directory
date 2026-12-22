import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressTaken, maskEmail, normalizeUserEmails, planEmailBackfill, type UserEmailField } from '../../lib/users/emails.ts';

test('mixed case and spaces are stored the way sign-in looks them up', () => {
  const r = normalizeUserEmails({ email: ' Jane@Gmail.com ', email2: 'JANE.Work@Example.COM', email3: '' });
  assert.deepEqual(r, { ok: true, emails: { email: 'jane@gmail.com', email2: 'jane.work@example.com', email3: '' } });
});

test('absent fields are left out, so an update leaves them alone', () => {
  assert.deepEqual(normalizeUserEmails({ firstName: 'Jane' }), { ok: true, emails: {} });
  assert.deepEqual(normalizeUserEmails({ email2: 'A@B.CO' }), { ok: true, emails: { email2: 'a@b.co' } });
});

test('null or blank clears email2/email3', () => {
  assert.deepEqual(normalizeUserEmails({ email2: null, email3: '   ' }), { ok: true, emails: { email2: '', email3: '' } });
});

test('the primary email may not be empty', () => {
  for (const email of ['', '   ', null]) {
    const r = normalizeUserEmails({ email });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /^email cannot be empty/);
  }
});

test('not text, or not an address, is refused naming the field', () => {
  const notText = normalizeUserEmails({ email: 'a@b.co', email2: 42 });
  assert.deepEqual(notText, { ok: false, error: 'email2 must be text' });
  const notAddress = normalizeUserEmails({ email: 'a@b.co', email3: 'no at sign' });
  assert.deepEqual(notAddress, { ok: false, error: 'email3 is not a valid email address' });
  assert.equal(normalizeUserEmails({ email: 'jane@localhost' }).ok, false);
});

test('backfill plan: rewrites mixed case, skips collisions and non-text, leaves clean records alone', () => {
  const plan = planEmailBackfill([
    { id: 'jane', data: { email: 'Jane@Gmail.com ', email2: 'jane.work@example.com' } },
    { id: 'sam', data: { email: 'sam@example.com', email3: 'SAM@EXAMPLE.COM' } },
    { id: 'pat', data: { email: 'pat@example.com' } },
    { id: 'pat-dup', data: { email: 'PAT@example.com' } },
    { id: 'odd', data: { email: 'odd@example.com', email2: 7 } },
    { id: 'blank', data: { email: 'b@example.com', email2: '  ' } },
  ]);
  assert.deepEqual(plan.fixes, [
    { id: 'jane', field: 'email', from: 'Jane@Gmail.com ', to: 'jane@gmail.com' },
    // Same record twice is not a collision.
    { id: 'sam', field: 'email3', from: 'SAM@EXAMPLE.COM', to: 'sam@example.com' },
    { id: 'blank', field: 'email2', from: '  ', to: '' },
  ]);
  assert.deepEqual(plan.collisions, [
    { id: 'pat-dup', field: 'email', from: 'PAT@example.com', to: 'pat@example.com', otherIds: ['pat'] },
  ]);
  assert.deepEqual(plan.notText, [{ id: 'odd', field: 'email2' }]);
});

test('maskEmail keeps the first letter and the domain only', () => {
  assert.equal(maskEmail('jane@gmail.com'), 'j***@gmail.com');
  assert.equal(maskEmail('x'), 'x***');
  assert.equal(maskEmail(''), '');
});

test('an address on another record is taken, in whichever field it is there; the record being edited does not count', async () => {
  const records = [
    { id: 'jane', email: 'jane@example.com', email2: 'family@example.com' },
    { id: 'sam', email: 'sam@example.com', email2: '' },
  ];
  const holders = async (field: UserEmailField, address: string) =>
    records.filter((r) => (r as Record<string, string>)[field] === address);
  assert.equal(await addressTaken(['new@example.com', 'family@example.com'], holders), 'family@example.com');
  assert.equal(await addressTaken(['family@example.com'], holders, 'sam'), 'family@example.com');
  assert.equal(await addressTaken(['jane@example.com', 'family@example.com'], holders, 'jane'), null);
  assert.equal(await addressTaken(['new@example.com', '', undefined], holders), null);
});
