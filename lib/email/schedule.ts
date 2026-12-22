/**
 * When the automatic monthly email next goes out, and whose birthdays it
 * carries. It goes on the family's send day (family.config.ts emailSendDay,
 * from NEXT_PUBLIC_EMAIL_SEND_DAY; the 28th by default) at 1 PM Eastern with
 * the FOLLOWING month's birthdays: the run in November sends December's. In a
 * month without that day (the 29th in most Februaries) it goes on the month's
 * last day, never in the next month, whose run carries other birthdays.
 *
 * Vercel's crons are in UTC and, on the free plan, fire somewhere within their
 * hour. So vercel.json has two, daily at 17:00 and 18:00 UTC (1 PM Eastern in
 * summer and in winter). Only the month's send day, from 1 PM Eastern on, sends,
 * and the month's lock stops the second one. The day after a run, the first
 * firing checks for bounces (lib/email/bounces.ts).
 *
 * Pure, so tests/unit can run it.
 */
import { familyConfig } from '../../family.config.ts';

/** 1 PM in New York, whatever the clocks are doing. */
export const RUN_HOUR_ET = 13;

const ET_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  hourCycle: 'h23',
});

function etClock(at: Date): { year: number; month: number; day: number; hour: number } {
  const part = (type: string) => Number(ET_CLOCK.formatToParts(at).find((p) => p.type === type)?.value);
  return { year: part('year'), month: part('month') - 1, day: part('day'), hour: part('hour') };
}

/** The day of this month (month 0-11) the email goes out: the send day, or the month's last day. */
export function runDayOf(year: number, month: number, sendDay: number = familyConfig.emailSendDay): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Math.min(sendDay, lastDay);
}

/** Whether this moment is on its month's send day, at or after 1 PM Eastern. */
export function isRunTime(now: Date = new Date(), sendDay: number = familyConfig.emailSendDay): boolean {
  const et = etClock(now);
  return et.day === runDayOf(et.year, et.month, sendDay) && et.hour >= RUN_HOUR_ET;
}

export interface NextMonthlyEmail {
  /** The moment the next run starts (UTC). */
  runAt: Date;
  /** 0-11: the month whose birthdays that run sends. */
  birthdaysMonth: number;
  /** The year of that birthdays month. */
  birthdaysYear: number;
}

function runIn(year: number, month: number, sendDay: number): Date {
  const first = new Date(Date.UTC(year, month, 1));
  const y = first.getUTCFullYear();
  const m = first.getUTCMonth();
  const day = runDayOf(y, m, sendDay);
  const summer = new Date(Date.UTC(y, m, day, 17));
  return etClock(summer).hour === RUN_HOUR_ET ? summer : new Date(Date.UTC(y, m, day, 18));
}

export function nextMonthlyEmail(now: Date = new Date(), sendDay: number = familyConfig.emailSendDay): NextMonthlyEmail {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const thisMonthsRun = runIn(year, month, sendDay);
  const runAt = now.getTime() < thisMonthsRun.getTime() ? thisMonthsRun : runIn(year, month + 1, sendDay);
  const covers = new Date(Date.UTC(runAt.getUTCFullYear(), runAt.getUTCMonth() + 1, 1));
  return { runAt, birthdaysMonth: covers.getUTCMonth(), birthdaysYear: covers.getUTCFullYear() };
}

/** The month (0-11) and year of the birthdays the last run before `now` carried. */
export function lastMonthlyEmail(now: Date = new Date(), sendDay: number = familyConfig.emailSendDay): { month: number; year: number } {
  const next = nextMonthlyEmail(now, sendDay);
  const last = new Date(Date.UTC(next.birthdaysYear, next.birthdaysMonth - 1, 1));
  return { month: last.getUTCMonth(), year: last.getUTCFullYear() };
}

/** "28th", "31st". */
export function ordinal(day: number): string {
  if (day > 3 && day < 21) return `${day}th`;
  return `${day}${['th', 'st', 'nd', 'rd'][day % 10] ?? 'th'}`;
}

/** "on the 29th of each month, or the month's last day", for the admin screen. */
export function sendDayWords(sendDay: number = familyConfig.emailSendDay): string {
  return `on the ${ordinal(sendDay)} of each month${sendDay > 28 ? ", or the month's last day if it is shorter" : ''}`;
}
