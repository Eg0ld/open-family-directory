import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedFieldNames, idList, roleChange, roleOf, safeDetails } from '../../lib/audit-details.ts';

test('changedFieldNames: names only, sorted, never values', () => {
  const names = changedFieldNames({
    phone1: '555-0100',
    firstName: 'Alice',
    address: { street: '1 Main St' },
    notes: undefined,
    updatedAt: '2026-10-07',
    userId: 'abc',
  });
  assert.deepEqual(names, ['address', 'firstName', 'phone1']);
  assert.ok(!JSON.stringify(names).includes('Alice'));
  assert.ok(!JSON.stringify(names).includes('555'));
});

test('changedFieldNames: a cleared field is still a change; non-objects give nothing', () => {
  assert.deepEqual(changedFieldNames({ nickname: '', email2: null }), ['email2', 'nickname']);
  assert.deepEqual(changedFieldNames(null), []);
  assert.deepEqual(changedFieldNames('x'), []);
  assert.deepEqual(changedFieldNames(['a']), []);
});

test('roleOf: only the exact string admin is an admin', () => {
  assert.equal(roleOf('admin'), 'admin');
  for (const other of ['user', 'Admin', '', undefined, null, true, { role: 'admin' }]) {
    assert.equal(roleOf(other), 'user');
  }
});

test('roleChange: promotion, demotion, and nothing when the role is untouched or the same', () => {
  assert.deepEqual(roleChange('user', 'admin'), { from: 'user', to: 'admin', kind: 'promotion' });
  assert.deepEqual(roleChange(undefined, 'admin'), { from: 'user', to: 'admin', kind: 'promotion' });
  assert.deepEqual(roleChange('admin', 'user'), { from: 'admin', to: 'user', kind: 'demotion' });
  assert.deepEqual(roleChange('admin', ''), { from: 'admin', to: 'user', kind: 'demotion' });
  assert.equal(roleChange('admin', undefined), null);
  assert.equal(roleChange('admin', 'admin'), null);
  assert.equal(roleChange('user', 'user'), null);
  assert.equal(roleChange(undefined, 'guest'), null);
});

test('idList: caps the list and keeps the true count', () => {
  assert.deepEqual(idList(['a', 'b']), { count: 2, ids: ['a', 'b'] });
  const many = Array.from({ length: 120 }, (_, i) => `id${i}`);
  const capped = idList(many);
  assert.equal(capped.count, 120);
  assert.equal(capped.ids.length, 50);
  assert.equal(capped.truncated, true);
  assert.deepEqual(idList(['ok', 7, null, '', 'x'.repeat(200)]), { count: 1, ids: ['ok'] });
});

test('safeDetails: masks email addresses and cuts long strings', () => {
  const out = safeDetails({
    note: 'Failed to send to alice@example.com: mailbox full',
    long: 'x'.repeat(1000),
    count: 3,
    ok: true,
    nothing: null,
    dropped: undefined,
  });
  assert.equal(out.note, 'Failed to send to [email]: mailbox full');
  assert.equal((out.long as string).length, 300);
  assert.equal(out.count, 3);
  assert.equal(out.ok, true);
  assert.equal(out.nothing, null);
  assert.ok(!('dropped' in out));
});

test('safeDetails: nested values are cleaned too, and depth is bounded', () => {
  const out = safeDetails({
    deleted: { count: 2, ids: ['m1', 'm2'] },
    list: ['bob@example.org', 'plain'],
    deep: { a: { b: { c: { d: 'too deep' } } } },
    fn: () => 1,
  });
  assert.deepEqual(out.deleted, { count: 2, ids: ['m1', 'm2'] });
  assert.deepEqual(out.list, ['[email]', 'plain']);
  assert.ok(!JSON.stringify(out).includes('too deep'));
  assert.equal(out.fn, undefined);
});
