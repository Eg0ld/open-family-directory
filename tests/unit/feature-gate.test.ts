import { test } from 'node:test';
import assert from 'node:assert/strict';
import { featureOff } from '../../lib/feature-gate.ts';
import { familyConfig } from '../../family.config.ts';

// The test process has no NEXT_PUBLIC_FEATURE_* set, so the defaults apply:
// every module on except the Jewish calendar.
test('an enabled module lets the route run', () => {
  assert.equal(familyConfig.features.email, true);
  assert.equal(featureOff('email'), null);
  assert.equal(featureOff('map'), null);
});

test('a module that is off answers 404 JSON, never cached, naming nothing', async () => {
  assert.equal(familyConfig.features.jewishCalendar, false);
  const res = featureOff('jewishCalendar');
  assert.ok(res);
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { error: 'Not found' });
});
