import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as schedule from '../../lib/email/schedule.ts';

// A family whose send day is the 29th, the day with a February to get right.
const at = (iso: string) => schedule.nextMonthlyEmail(new Date(iso), 29);
const runDayOf = (year: number, month: number) => schedule.runDayOf(year, month, 29);
const isRunTime = (now: Date) => schedule.isRunTime(now, 29);

test('before this month\'s run: this month\'s 29th, carrying next month', () => {
  const n = at('2026-11-15T12:00:00Z');
  assert.equal(n.runAt.toISOString(), '2026-11-29T18:00:00.000Z'); // Sunday, 1 PM Eastern
  assert.equal(n.birthdaysMonth, 11); // December
  assert.equal(n.birthdaysYear, 2026);
});

test('the run day itself: before 1 PM Eastern is today\'s run, from then on it is next month\'s', () => {
  assert.equal(at('2026-11-29T17:59:00Z').runAt.toISOString(), '2026-11-29T18:00:00.000Z');
  const after = at('2026-11-29T18:00:00Z');
  assert.equal(after.runAt.toISOString(), '2026-12-29T18:00:00.000Z');
  assert.deepEqual([after.birthdaysMonth, after.birthdaysYear], [0, 2027]);
});

test('the year turns: Dec 29 → Jan 29 carrying February', () => {
  const a = at('2026-12-29T19:00:00Z');
  assert.equal(a.runAt.toISOString(), '2027-01-29T18:00:00.000Z');
  assert.deepEqual([a.birthdaysMonth, a.birthdaysYear], [1, 2027]);
});

test('February: its last day, the 28th or in a leap year the 29th, carrying March, never a day in March', () => {
  assert.equal(runDayOf(2027, 1), 28);
  assert.equal(runDayOf(2028, 1), 29);
  const n = at('2027-01-29T19:00:00Z');
  assert.equal(n.runAt.toISOString(), '2027-02-28T18:00:00.000Z');
  assert.deepEqual([n.birthdaysMonth, n.birthdaysYear], [2, 2027]);
  const next = at('2027-02-28T18:30:00Z');
  assert.equal(next.runAt.toISOString(), '2027-03-29T17:00:00.000Z'); // daylight time from March 14
  assert.deepEqual([next.birthdaysMonth, next.birthdaysYear], [3, 2027]);
});

test('any day of the week: Shabbat and Yom Tov do not move it', () => {
  // Saturday May 29 2027, and Pesach VII on Thursday Apr 29 2027: both stay put.
  assert.equal(runDayOf(2027, 4), 29);
  assert.equal(runDayOf(2027, 3), 29);
  assert.equal(isRunTime(new Date('2027-05-29T17:30:00Z')), true, '1:30 PM Eastern on a Saturday');
  assert.equal(isRunTime(new Date('2027-05-28T17:30:00Z')), false, 'never the day before');
});

test('only the run day, from 1 PM Eastern: this month\'s two firings and the day before', () => {
  assert.equal(isRunTime(new Date('2026-11-28T18:30:00Z')), false, 'the 28th fires but does nothing');
  assert.equal(isRunTime(new Date('2026-11-29T17:30:00Z')), false, '12:30 PM Eastern');
  assert.equal(isRunTime(new Date('2026-11-29T18:30:00Z')), true, '1:30 PM Eastern');
  assert.equal(isRunTime(new Date('2026-11-29T19:05:00Z')), true, 'a late firing still sends');
  assert.equal(isRunTime(new Date('2026-11-30T18:30:00Z')), false);
});

test('1 PM Eastern in summer as in winter', () => {
  assert.equal(at('2027-06-01T12:00:00Z').runAt.toISOString(), '2027-06-29T17:00:00.000Z');
  assert.equal(at('2027-01-01T12:00:00Z').runAt.toISOString(), '2027-01-29T18:00:00.000Z');
  assert.equal(isRunTime(new Date('2027-06-29T17:30:00Z')), true);
  assert.equal(isRunTime(new Date('2027-01-29T17:30:00Z')), false);
  assert.equal(isRunTime(new Date('2027-01-29T18:30:00Z')), true);
});

test('every month through 2031: the 29th, or February\'s last day', () => {
  for (let year = 2026; year <= 2031; year++) {
    for (let month = 0; month < 12; month++) {
      const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
      const expected = month === 1 ? (leap ? 29 : 28) : 29;
      assert.equal(runDayOf(year, month), expected, `${year}-${month + 1}`);
    }
  }
});

test('the send day is the family\'s setting: the 28th unless it says otherwise', () => {
  assert.equal(schedule.nextMonthlyEmail(new Date('2026-11-09T15:00:00Z')).runAt.toISOString(), '2026-11-28T18:00:00.000Z');
  assert.equal(schedule.isRunTime(new Date('2026-11-28T18:30:00Z')), true);
  assert.equal(schedule.runDayOf(2027, 1, 31), 28);
  assert.equal(schedule.runDayOf(2027, 3, 31), 30);
  assert.equal(schedule.runDayOf(2027, 4, 31), 31);
  assert.equal(schedule.nextMonthlyEmail(new Date('2027-01-31T19:00:00Z'), 31).runAt.toISOString(), '2027-02-28T18:00:00.000Z');
});

test('the send day in words, for the admin', () => {
  assert.equal(schedule.sendDayWords(28), 'on the 28th of each month');
  assert.equal(schedule.sendDayWords(1), 'on the 1st of each month');
  assert.equal(schedule.sendDayWords(29), "on the 29th of each month, or the month's last day if it is shorter");
  assert.deepEqual([1, 2, 3, 11, 12, 13, 21, 22, 23, 31].map(schedule.ordinal), ['1st', '2nd', '3rd', '11th', '12th', '13th', '21st', '22nd', '23rd', '31st']);
});
