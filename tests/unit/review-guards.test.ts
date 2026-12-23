import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trustedClientIp } from '../../lib/request-ip.ts';
import { chunks, queryLimit } from '../../lib/query-limit.ts';
import { deleteRefusal, isRole, roleChangeRefusal } from '../../lib/admin-guard.ts';

const h = (pairs: Record<string, string>) => new Headers(pairs);

test('trustedClientIp never takes the client-written left end of x-forwarded-for', () => {
  assert.equal(trustedClientIp(h({ 'x-vercel-forwarded-for': '203.0.113.7', 'x-forwarded-for': '1.2.3.4, 203.0.113.7' })), '203.0.113.7');
  assert.equal(trustedClientIp(h({ 'x-real-ip': '203.0.113.8', 'x-forwarded-for': '1.2.3.4' })), '203.0.113.8');
  assert.equal(trustedClientIp(h({ 'x-forwarded-for': '1.2.3.4, 198.51.100.2' })), '198.51.100.2');
  assert.equal(trustedClientIp(h({})), null);
});

test('queryLimit keeps a limit between 1 and max', () => {
  assert.equal(queryLimit(null, 50, 100), 50);
  assert.equal(queryLimit('20', 50, 100), 20);
  assert.equal(queryLimit('5000', 50, 100), 100);
  assert.equal(queryLimit('abc', 50, 100), 50);
  assert.equal(queryLimit('-3', 50, 100), 50);
  assert.equal(queryLimit('0', 50, 100), 50);
  assert.equal(queryLimit(null, 50, 10), 10);
});

test('chunks splits for 500-write Firestore batches', () => {
  assert.deepEqual(chunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunks([], 400), []);
  assert.equal(chunks(Array.from({ length: 1201 }, (_, i) => i), 400).length, 4);
});

test('roles are admin or user only', () => {
  assert.equal(isRole('admin'), true);
  assert.equal(isRole('user'), true);
  assert.equal(isRole('owner'), false);
  assert.equal(isRole(undefined), false);
  assert.equal(roleChangeRefusal({ currentRole: 'user', newRole: 'superuser', isSelf: false, adminCount: 3 }), 'Role must be admin or user');
});

test('the last admin and your own admin role cannot be removed', () => {
  assert.equal(roleChangeRefusal({ currentRole: 'admin', newRole: 'user', isSelf: false, adminCount: 2 }), null);
  assert.match(roleChangeRefusal({ currentRole: 'admin', newRole: 'user', isSelf: false, adminCount: 1 }) ?? '', /only admin/);
  assert.match(roleChangeRefusal({ currentRole: 'admin', newRole: 'user', isSelf: true, adminCount: 5 }) ?? '', /your own/);
  assert.equal(roleChangeRefusal({ currentRole: 'admin', newRole: 'admin', isSelf: true, adminCount: 1 }), null);
  assert.equal(roleChangeRefusal({ currentRole: 'admin', newRole: undefined, isSelf: true, adminCount: 1 }), null);
  assert.equal(roleChangeRefusal({ currentRole: 'user', newRole: 'admin', isSelf: false, adminCount: 1 }), null);
});

test('nobody deletes themselves or the last admin', () => {
  assert.match(deleteRefusal({ role: 'user', isSelf: true, adminCount: 3 }) ?? '', /your own/);
  assert.match(deleteRefusal({ role: 'admin', isSelf: false, adminCount: 1 }) ?? '', /only admin/);
  assert.equal(deleteRefusal({ role: 'admin', isSelf: false, adminCount: 2 }), null);
  assert.equal(deleteRefusal({ role: 'user', isSelf: false, adminCount: 1 }), null);
});
