import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMailerSwitch, readMailerSwitch, type SwitchStore } from '../../lib/email/mailerSwitch.ts';

const store = (get: () => Promise<{ exists: boolean; data(): unknown }>): SwitchStore => ({
  collection: (name) => {
    assert.equal(name, 'settings');
    return { doc: (id) => { assert.equal(id, 'monthlyMailer'); return { get }; } };
  },
});

test('only enabled: true is on', () => {
  assert.equal(parseMailerSwitch({ enabled: true }).enabled, true);
  for (const off of [undefined, null, {}, { enabled: false }, { enabled: 'true' }, { enabled: 1 }, 'on']) {
    assert.equal(parseMailerSwitch(off).enabled, false, JSON.stringify(off));
  }
});

test('keeps who switched it and when, and nothing else', () => {
  const s = parseMailerSwitch({ enabled: true, updatedAt: '2026-10-27T20:00:00.000Z', updatedBy: 'a@b.c', extra: 'x' });
  assert.deepEqual(s, { enabled: true, updatedAt: '2026-10-27T20:00:00.000Z', updatedBy: 'a@b.c' });
});

test('no record yet is off: a new install never sends by surprise', async () => {
  const s = await readMailerSwitch(store(async () => ({ exists: false, data: () => undefined })));
  assert.equal(s.enabled, false);
});

test('a stored true is on', async () => {
  const s = await readMailerSwitch(store(async () => ({ exists: true, data: () => ({ enabled: true }) })));
  assert.equal(s.enabled, true);
});

test('a read that fails is off, not an error that lets mail through', async () => {
  const original = console.error;
  console.error = () => {};
  try {
    const s = await readMailerSwitch(store(async () => { throw new Error('unavailable'); }));
    assert.equal(s.enabled, false);
  } finally {
    console.error = original;
  }
});
