import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_HOUR_ET } from '../../lib/email/schedule.ts';

const ROOT = join(import.meta.dirname, '..', '..');

// vercel.json fires the route daily at 17:00 and 18:00 UTC (1 PM Eastern in
// summer and winter), because the send day is the family's own setting. The
// route sends only on that day from 1 PM Eastern on (isRunTime), once (the
// month's lock).
test("vercel.json fires the monthly email cron daily at 1 PM Eastern's two UTC hours", () => {
  const config = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8')) as {
    crons?: { path: string; schedule: string }[];
  };
  const crons = (config.crons ?? []).filter((c) => c.path === '/api/cron/send-birthday-emails');
  assert.equal(RUN_HOUR_ET, 13);
  assert.deepEqual(crons.map((c) => c.schedule), ['0 17 * * *', '0 18 * * *']);
});

test('a firing on any other day reads nothing and sends nothing but the follow-up', () => {
  const route = readFileSync(join(ROOT, 'app/api/cron/send-birthday-emails/route.ts'), 'utf8');
  assert.ok(route.indexOf('isRunTime(firedAt)') < route.indexOf('updateAllBiographies(adminDb'));
  assert.ok(route.indexOf('isRunTime(firedAt)') < route.indexOf('claimCronRun(adminDb'));
});
