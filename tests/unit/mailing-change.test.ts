import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailingAuditLabel, mailingChange, mailingNote, mailingOn, mailingStamp } from '../../lib/users/mailing-change.ts';

test('mailingOn: only true is on, as the mailer picks its recipients', () => {
  assert.equal(mailingOn(true), true);
  for (const v of [false, undefined, null, 'true', 1]) assert.equal(mailingOn(v), false);
});

test('mailingChange: before and after, nothing when untouched or the same', () => {
  assert.deepEqual(mailingChange(true, false), { from: 'on', to: 'off' });
  assert.deepEqual(mailingChange(false, true), { from: 'off', to: 'on' });
  assert.deepEqual(mailingChange(undefined, true), { from: 'off', to: 'on' });
  assert.equal(mailingChange(true, true), null);
  assert.equal(mailingChange(undefined, false), null);
  assert.equal(mailingChange(true, undefined), null);
  assert.equal(mailingChange(true, 'no'), null);
});

test('mailingNote: the state now, the day in New York, and who', () => {
  const at = '2026-12-19T03:30:00.000Z'; // Dec 18, 22:30 in New York
  assert.equal(mailingNote({ mailingList: false, ...mailingStamp('self', at) }), 'Off since Dec 18, 2026, by themselves');
  assert.equal(mailingNote({ mailingList: true, ...mailingStamp('admin', at) }), 'On since Dec 18, 2026, by an admin');
  assert.equal(mailingNote({ mailingList: false }), null);
  assert.equal(mailingNote({ mailingList: false, mailingListChangedAt: 'not a date' }), null);
});

test('mailingAuditLabel: the switch and whose change it was', () => {
  assert.equal(mailingAuditLabel({ from: 'on', to: 'off', self: true }), 'Monthly Email Off · own change');
  assert.equal(mailingAuditLabel({ from: 'off', to: 'on', self: false }), 'Monthly Email On');
  assert.equal(mailingAuditLabel({ fields: ['mailingList'] }), null);
  assert.equal(mailingAuditLabel(null), null);
});
