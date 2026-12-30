/**
 * The report after a real monthly send (the cron's, or an admin's manual
 * send): one email to each report recipient with the month, how many were on
 * the list, how many were sent, failed or already had it (skipped), and
 * whether the run finished or was cut short. Counts only, but for the people
 * the email is not reaching (lib/email/bounces.ts): their names and addresses,
 * since an admin has to know whose to fix.
 *
 * Who gets it: settings/mailerReport → reportTo (a list of addresses) when it
 * holds at least one usable address; otherwise every admin (`users` records
 * with role 'admin'), at their `email`.
 *
 * The report goes straight through the sender. It is not a delivery, so it
 * never touches the month's ledger, the cron's lock or emailLogs. A report
 * that cannot be sent is logged and dropped, never an error: the run it
 * describes has already happened and must not fail or be repeated over it.
 * The test send never sends one, and a run that sends nothing (switch off,
 * month already sent, no birthdays, nobody on the list) sends none either.
 *
 * Pure apart from the injected store and sender, so tests/unit can run it.
 */

import { sendErrorCode, type DeliveryCounts } from './delivery.ts';
import type { MailerStore } from './recipients.ts';
import type { BounceCheck, NotReached } from './bounces.ts';
import { DEAD_REASON_TEXT, type DeadAddress } from './deadAddresses.ts';
import { escapeHtml } from './templates.ts';
import { usableEmail } from '../users/emails.ts';
import { ADMIN_TABS } from '../screens.ts';

export const REPORT_SETTINGS_COLLECTION = 'settings';
export const REPORT_SETTINGS_DOC = 'mailerReport';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const MAILER_TAB = ADMIN_TABS.find((tab) => tab.key === 'mailer')!;

export interface RunReport {
  via: 'cron' | 'manual';
  /** The month (0-11) and year whose email this was. */
  month: number;
  year: number;
  counts: Pick<DeliveryCounts, 'total' | 'sent' | 'failed' | 'skipped'>;
  /** On the mailing list with no usable address, so never tried. */
  withoutEmail: number;
  /** False when the run stopped part-way. */
  finished: boolean;
  /** Who it is not reaching, when that was looked up. */
  bounces?: BounceCheck;
  /** Left out before sending: their address's domain takes no mail (lib/email/deadAddresses.ts). */
  deadAddresses?: DeadAddress[];
}

const UNCHECKED: Record<'no-key' | 'no-region' | 'failed', string> = {
  'no-key': 'not checked (it needs a read-only Amazon SES key: SES_ACCESS_KEY_ID and SES_SECRET_ACCESS_KEY, or SES_ROLE_ARN)',
  'no-region': 'not checked (set SES_REGION)',
  failed: 'could not be checked this time',
};

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

/** The people, as a list with what to do about them. */
function notReachedHtml(list: NotReached[]): string {
  return `<p>The email is not reaching ${list.length === 1 ? 'this person' : 'these people'}. Amazon SES no longer delivers to ${list.length === 1 ? 'this address' : 'these addresses'}:</p>
  <ul>
    ${list.map((p) => `<li><strong>${escapeHtml(p.name)}</strong>, ${escapeHtml(p.email)}: ${p.complaint ? 'an earlier email was marked as spam' : 'the address does not work'}</li>`).join('\n    ')}
  </ul>
  <p style="color: #666;">Give each of them a current address in the directory and they get the next email. If an address listed here works again, remove it in the SES console, under Suppression list.</p>`;
}

/** The people the run left out because their address cannot receive mail. */
function deadAddressesHtml(list: DeadAddress[]): string {
  return `<p>Not sent to ${list.length === 1 ? 'this person' : 'these people'}: the address cannot receive mail, so the email would only bounce.</p>
  <ul>
    ${list.map((p) => `<li><strong>${escapeHtml(p.name)}</strong>, ${escapeHtml(p.email)}: ${escapeHtml(DEAD_REASON_TEXT[p.reason])}</li>`).join('\n    ')}
  </ul>
  <p style="color: #666;">Give each of them a current address in the directory and they get the next email.</p>`;
}

/** settings/mailerReport → reportTo if it lists anyone usable, else every admin's address. */
export async function reportRecipients(db: MailerStore): Promise<string[]> {
  let configured: unknown;
  try {
    const snap = await db.collection(REPORT_SETTINGS_COLLECTION).doc(REPORT_SETTINGS_DOC).get();
    configured = snap.exists ? (snap.data() as { reportTo?: unknown } | undefined)?.reportTo : undefined;
  } catch (error) {
    console.error('Mailer report settings could not be read; reporting to the admins:', error instanceof Error ? error.name : typeof error);
  }
  const listed = unique(Array.isArray(configured) ? configured.map(usableEmail) : []);
  if (listed.length > 0) return listed;

  const admins = await db.collection('users').where('role', '==', 'admin').get();
  return unique(admins.docs.map((doc) => usableEmail((doc.data() as { email?: unknown } | undefined)?.email)));
}

function unique(addresses: string[]): string[] {
  return [...new Set(addresses.filter(Boolean))];
}

export function buildRunReport(report: RunReport): { subject: string; html: string } {
  const month = `${MONTH_NAMES[report.month]} ${report.year}`;
  const { total, sent, failed, skipped } = report.counts;
  const status = report.finished
    ? 'Finished: everyone on the list was handled.'
    : `Cut short after ${sent + failed + skipped} of ${total}. The rest were not sent; a manual send from ${MAILER_TAB.label} sends to them and skips everyone already sent.`;
  const bounces = report.bounces;
  const missed = bounces?.state === 'checked' ? bounces.people : [];
  const dead = report.deadAddresses ?? [];
  const subject = report.finished
    ? `Monthly email report, ${month}: ${sent} sent${failed > 0 ? `, ${failed} failed` : ''}${dead.length > 0 ? `, ${dead.length} not sent (address can't receive mail)` : ''}${missed.length > 0 ? `, not reaching ${people(missed.length)}` : ''}`
    : `Monthly email report, ${month}: cut short, ${sent} sent`;
  const rows: Array<[string, string]> = [
    ['Month', month],
    ['Sent by', report.via === 'cron' ? 'The automatic monthly run' : `A manual send from ${MAILER_TAB.label}`],
    ['Recipients', String(total)],
    ['Sent', String(sent)],
    ['Failed', String(failed)],
    ['Already sent (skipped)', String(skipped)],
    ...(report.withoutEmail > 0 ? [['No usable email address (not tried)', String(report.withoutEmail)] as [string, string]] : []),
    ...(dead.length > 0 ? [["Address can't receive mail (not sent)", String(dead.length)] as [string, string]] : []),
    ...(bounces?.state === 'checked' ? [['Not reaching (counted as sent)', String(missed.length)] as [string, string]] : []),
    ...(bounces?.state === 'unchecked' && bounces.why !== 'not-ses' ? [['Not reaching', UNCHECKED[bounces.why]] as [string, string]] : []),
    ['Run', status],
  ];
  const html = `<div style="font-family: Arial, sans-serif; font-size: 14px; color: #333; max-width: 600px;">
  <p>The monthly birthday email for <strong>${escapeHtml(month)}</strong> ${report.finished ? 'has been sent' : 'was cut short'}.</p>
  <table cellpadding="6" cellspacing="0" style="border-collapse: collapse;">
    ${rows.map(([label, value]) => `<tr><td style="border-bottom: 1px solid #eee; color: #666;">${escapeHtml(label)}</td><td style="border-bottom: 1px solid #eee;"><strong>${escapeHtml(value)}</strong></td></tr>`).join('\n    ')}
  </table>${dead.length > 0 ? `\n  ${deadAddressesHtml(dead)}` : ''}${missed.length > 0 ? `\n  ${notReachedHtml(missed)}` : ''}
  <p style="color: #666;">Who was sent what, and any errors, are in the email log: Admin &rarr; ${escapeHtml(MAILER_TAB.label)} &rarr; Email Logs (${escapeHtml(MAILER_TAB.path)}).</p>
</div>`;
  return { subject, html };
}

export interface ReportDeps {
  db: MailerStore;
  /** Sends one email. */
  send(message: { to: string; subject: string; html: string }): Promise<unknown>;
}

/** The day-after email: people whose address bounced after the run's report went out. */
export function buildBounceReport(month: number, year: number, list: NotReached[]): { subject: string; html: string } {
  const when = `${MONTH_NAMES[month]} ${year}`;
  return {
    subject: `Monthly email, ${when}: not reaching ${people(list.length)}`,
    html: `<div style="font-family: Arial, sans-serif; font-size: 14px; color: #333; max-width: 600px;">
  <p>The monthly birthday email for <strong>${escapeHtml(when)}</strong> went out, and the report counted ${list.length === 1 ? 'this one' : 'these'} as sent. Since then:</p>
  ${notReachedHtml(list)}
</div>`,
  };
}

/** Sends the report. Never throws: a failure is logged and the run goes on. */
export function sendRunReport(deps: ReportDeps, report: RunReport): Promise<{ recipients: number; sent: number }> {
  return sendToReporters(deps, () => buildRunReport(report));
}

/** Sends the day-after email. Never throws. */
export function sendBounceReport(deps: ReportDeps, month: number, year: number, list: NotReached[]): Promise<{ recipients: number; sent: number }> {
  return sendToReporters(deps, () => buildBounceReport(month, year, list));
}

async function sendToReporters(deps: ReportDeps, build: () => { subject: string; html: string }): Promise<{ recipients: number; sent: number }> {
  const outcome = { recipients: 0, sent: 0 };
  try {
    const to = await reportRecipients(deps.db);
    outcome.recipients = to.length;
    if (to.length === 0) {
      console.error('Monthly email report: nobody to send it to (no reportTo, and no admin with an address)');
      return outcome;
    }
    const { subject, html } = build();
    for (const address of to) {
      try {
        await deps.send({ to: address, subject, html });
        outcome.sent++;
      } catch (error) {
        // A code, never the SMTP text: that can hold the address.
        console.error('Monthly email report could not be sent to one recipient:', sendErrorCode(error));
      }
    }
  } catch (error) {
    console.error('Monthly email report could not be sent:', error instanceof Error ? error.name : typeof error);
  }
  return outcome;
}
