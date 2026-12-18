/**
 * The admin's "Send Test to Me": the month's email, sent to the admin who
 * asked and nobody else, with a short note at the top saying how far the
 * live run would reach right now:
 *   - how many people the automatic run would send it to, counted by the
 *     same mailingListRecipients the cron and the manual send use;
 *   - the date of that run and the month it carries (lib/email/schedule.ts,
 *     the same "next email" the Mailer tab shows);
 *   - whether the monthly on/off switch is on.
 * Then, when the route passes one, a delivery check of that same list
 * (lib/email/deliveryCheck.ts): which addresses may not receive it, and how
 * the sending domain is set up. It holds addresses, so it goes into this
 * email and the route's answer to the admin, and nowhere else. It is bounded
 * (DELIVERY_CHECK_MS) and cannot fail the test: at worst it says it could
 * not check.
 * Nothing here writes to the delivery ledger (the check only reads it), the
 * cron's lock or the report.
 *
 * Pure apart from the injected store and sender, so tests/unit can run it.
 */

import { deliveryLines, guardedCheck, type DeliveryCheck } from './deliveryCheck.ts';
import { readMailerSwitch } from './mailerSwitch.ts';
import { mailingListRecipients, type MailerStore } from './recipients.ts';
import { nextMonthlyEmail } from './schedule.ts';
import { escapeHtml } from './templates.ts';

/** The longest the test send waits for the delivery check (its own bound is 10 s). */
export const DELIVERY_CHECK_MS = 11_000;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

export interface LiveRunReach {
  /** How many people the live run would send to right now. */
  recipients: number;
  /** On the mailing list but with no usable address, so left out. */
  withoutEmail: number;
  /** When the next automatic run starts (ISO, UTC). */
  runAt: string;
  /** The month (0-11) whose birthdays that run sends, its name and year. */
  month: number;
  monthName: string;
  year: number;
  /** The monthly on/off switch. Off: the run sends nothing. */
  switchOn: boolean;
}

export async function liveRunReach(db: MailerStore, now: Date = new Date()): Promise<LiveRunReach> {
  return (await readLiveRun(db, now)).reach;
}

async function readLiveRun(db: MailerStore, now: Date = new Date()) {
  const [list, mailer] = await Promise.all([mailingListRecipients(db), readMailerSwitch(db)]);
  const next = nextMonthlyEmail(now);
  const reach: LiveRunReach = {
    recipients: list.recipients.length,
    withoutEmail: list.withoutEmail,
    runAt: next.runAt.toISOString(),
    month: next.birthdaysMonth,
    monthName: MONTH_NAMES[next.birthdaysMonth],
    year: next.birthdaysYear,
    switchOn: mailer.enabled,
  };
  return { reach, recipients: list.recipients.map((r) => ({ id: r.id, email: r.email })) };
}

/**
 * The delivery ledger's month keys worth reading for recent failures: the
 * next run's month and the two before it ("2026-12", "2026-11", "2026-10").
 */
export function recentLedgerMonths(now: Date = new Date()): string[] {
  const next = nextMonthlyEmail(now);
  return [0, 1, 2].map((back) => {
    const d = new Date(Date.UTC(next.birthdaysYear, next.birthdaysMonth - back, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

/** "Saturday, November 28". The run is at 17:00 or 18:00 UTC, so the UTC date is the day. */
function runDay(runAt: string): string {
  return new Date(runAt).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/** The note's lines, for a test of `testMonth`'s email. */
export function liveRunNote(reach: LiveRunReach, testMonth: number): string[] {
  const day = runDay(reach.runAt);
  const people = reach.recipients === 1 ? '1 person' : `${reach.recipients} people`;
  const lines = [
    testMonth === reach.month
      ? `Test only: the live run on ${day} will send this to ${people}.`
      : `Test only: this is ${MONTH_NAMES[testMonth]}'s email. The next live run, on ${day}, sends ${reach.monthName}'s to ${people}.`,
  ];
  if (reach.withoutEmail > 0) {
    lines.push(`${reach.withoutEmail} more on the mailing list ${reach.withoutEmail === 1 ? 'has' : 'have'} no usable email address and will not get it.`);
  }
  lines.push(reach.switchOn
    ? 'The monthly switch is on.'
    : `The monthly switch is off: nothing goes out on ${day} unless it is turned on before then.`);
  return lines;
}

/** The email with the note as a box at the top of the body, and the delivery check below it. */
export function withTestNote(html: string, lines: string[], delivery: string[] = []): string {
  let note = `<div class="mail-note" style="max-width: 600px; margin: 20px auto 0; padding: 12px 16px; background: #FFF3CD; border: 1px solid #E0C36A; border-radius: 8px; font-family: Arial, sans-serif; font-size: 14px; line-height: 1.5; color: #5C4813;">${lines.map(escapeHtml).join('<br>')}</div>`;
  if (delivery.length > 0) {
    note += `<div class="mail-check" style="max-width: 600px; margin: 8px auto 0; padding: 12px 16px; background: #F6F6F6; border: 1px solid #D0D0D0; border-radius: 8px; font-family: Arial, sans-serif; font-size: 13px; line-height: 1.5; color: #333333;"><strong>Delivery check</strong><br>${delivery.map(escapeHtml).join('<br>')}</div>`;
  }
  const body = /<body\b[^>]*>/i.exec(html);
  if (!body) return note + html;
  const at = body.index + body[0].length;
  return html.slice(0, at) + note + html.slice(at);
}

export interface TestSendDeps {
  db: MailerStore;
  /** Sends one email. Called once, to the admin who asked. */
  send(message: { to: string; subject: string; html: string }): Promise<unknown>;
  /**
   * The delivery check of the live run's list (lib/email/deliveryCheck.ts
   * checkDelivery), given the ledger months to read failures from. Omitted:
   * no check.
   */
  checkDelivery?(recipients: Array<{ id: string; email: string }>, ledgerMonths: string[]): Promise<DeliveryCheck>;
  /** How long to wait for the check. Default DELIVERY_CHECK_MS. */
  checkMs?: number;
  now?: Date;
}

/** Sends the test to `to` alone, with the live run's reach at the top and the delivery check under it. */
export async function sendTestEmail(
  deps: TestSendDeps,
  input: { to: string; month: number; subject: string; html: string }
): Promise<{ reach: LiveRunReach; note: string; delivery?: DeliveryCheck }> {
  const { reach, recipients } = await readLiveRun(deps.db, deps.now);
  const lines = liveRunNote(reach, input.month);
  const check = deps.checkDelivery;
  const delivery = check
    ? await guardedCheck(() => check(recipients, recentLedgerMonths(deps.now)), deps.checkMs ?? DELIVERY_CHECK_MS, recipients.length)
    : undefined;
  await deps.send({
    to: input.to,
    subject: input.subject,
    html: withTestNote(input.html, lines, delivery ? deliveryLines(delivery) : []),
  });
  return { reach, note: lines.join(' '), delivery };
}
