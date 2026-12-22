import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLocalDate, ageOnNextBirthday } from '../../lib/dates.ts';

// Run with TZ=America/New_York (npm test does).

test('parseLocalDate never shifts a day', () => {
  const d = parseLocalDate('1950-03-14');
  assert.equal(d.getFullYear(), 1950);
  assert.equal(d.getMonth(), 2);
  assert.equal(d.getDate(), 14);
  assert.equal(d.toLocaleDateString('en-US'), '3/14/1950');
});

test('parseLocalDate keeps the first and last day of the year', () => {
  assert.equal(parseLocalDate('2001-01-01').getDate(), 1);
  assert.equal(parseLocalDate('2001-12-31').getDate(), 31);
});

test('the old new Date(string) form does shift in New York (guards the reason for the helper)', () => {
  if (process.env.TZ !== 'America/New_York') return;
  assert.equal(new Date('1950-03-14').getDate(), 13);
});

test('December sending January counts the birthday next year', () => {
  const now = new Date(2026, 11, 1);
  assert.equal(ageOnNextBirthday('1990-01-15', 0, now), 37);
});

test('a mid-year month in the same year', () => {
  const now = new Date(2026, 5, 1);
  assert.equal(ageOnNextBirthday('1990-08-20', 7, now), 36);
  assert.equal(ageOnNextBirthday('1990-06-20', 5, now), 36);
});

test('a month that already passed counts next year', () => {
  const now = new Date(2026, 5, 1);
  assert.equal(ageOnNextBirthday('1990-03-20', 2, now), 37);
});

test('February 29 birthdays use the year difference', () => {
  assert.equal(ageOnNextBirthday('2000-02-29', 1, new Date(2026, 0, 10)), 26);
  assert.equal(ageOnNextBirthday('2000-02-29', 1, new Date(2026, 11, 10)), 27);
});
