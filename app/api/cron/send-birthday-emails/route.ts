import { NextRequest } from 'next/server';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { adminDb } from '@/lib/firebase/admin';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { sendEmail } from '@/lib/email/smtp';
import { createBirthdayEmailHTML } from '@/lib/email/templates';
import { resolveEmailTemplate } from '@/lib/email/templateSettings';
import { updateAllBiographies } from '@/lib/biography-generator';
import { getYahrzeitsInMonth } from '@/lib/yahrzeit';
import { defaultFromName, isEnabled } from '@/family.config';
import { readMailerSwitch } from '@/lib/email/mailerSwitch';
import { isRunTime, lastMonthlyEmail } from '@/lib/email/schedule';
import { deliverToAll, monthKey, type DeliveryCounts } from '@/lib/email/delivery';
import { claimCronRun, claimFollowUp, cronRunTaken, finishCronRun, firestoreLedger, noteNotReached, releaseFollowUp, startSendLog } from '@/lib/email/deliveryStore';
import { findNotReached, followUpRun, type FollowUp } from '@/lib/email/bounces';
import { mailConfigFromEnv, mailReady } from '@/lib/email/config';
import { sesAccess } from '@/lib/email/sesRole';
import { isVercelPreview } from '@/lib/vercel-preview';
import { mailingListRecipients } from '@/lib/email/recipients';
import { splitDeadAddresses, type DeadAddress } from '@/lib/email/deadAddresses';
import { sendBounceReport, sendRunReport, type RunReport } from '@/lib/email/runReport';
import type { FamilyMember, BirthdayInfo, SMTPConfig } from '@/types';
import { parseLocalDate, ageOnNextBirthday } from '@/lib/dates';

export const runtime = 'nodejs';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

/** The day after a run: who bounced since its report (lib/email/bounces.ts). Never an error. */
async function followUp(now: Date): Promise<FollowUp | 'off' | 'error'> {
  const smtpConfig = mailConfigFromEnv(process.env, defaultFromName());
  if (!isEnabled('email') || !mailReady(smtpConfig)) return 'off';
  const last = lastMonthlyEmail(now);
  const key = monthKey(last.year, last.month);
  try {
    return await followUpRun({
      ses: sesAccess(process.env),
      claim: () => claimFollowUp(adminDb, key, now),
      release: () => releaseFollowUp(adminDb, key),
      recipients: async () => (await mailingListRecipients(adminDb)).recipients,
      report: (people) =>
        sendBounceReport(
          { db: adminDb, send: (message) => sendEmail({ ...message, config: smtpConfig }) },
          last.month,
          last.year,
          people
        ),
    });
  } catch (error) {
    console.error('Bounce follow-up failed:', error instanceof Error ? error.name : typeof error);
    return 'error';
  }
}

// Constant-time secret comparison. Hashing first normalizes length so the
// comparison itself never short-circuits on a length mismatch.
function secretsMatch(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

// This endpoint is called by Vercel Cron
export async function GET(request: NextRequest) {
  // A preview deployment never runs the monthly job: no biography refresh,
  // no email (lib/vercel-preview.ts). Vercel calls crons on production only;
  // this covers a call made by hand with the secret. First, so it tells a
  // caller nothing.
  if (isVercelPreview()) {
    return Response.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  try {
    // Verify the request is from Vercel Cron
    // Fail closed when CRON_SECRET is unset: the old template literal made the
    // expected header the literal string "Bearer undefined", which anyone
    // could send to run the whole job. (Vercel sends no Authorization header
    // at all when the secret is unset, so the real cron never matched then.)
    const authHeader = request.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;

    if (!cronSecret || !authHeader || !secretsMatch(authHeader, `Bearer ${cronSecret}`)) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // The cron fires twice a day. Only the month's send day, from 1 PM Eastern
    // on, sends anything (lib/email/schedule.ts), and once that run has happened
    // the later firing stops here, before the biography refresh. Any other
    // firing only looks back at a run that has not had its follow-up.
    const firedAt = new Date();
    if (!isRunTime(firedAt)) {
      return Response.json({ success: true, skipped: 'Not this month\'s send time', sent: 0, followUp: await followUp(firedAt) });
    }
    const upcoming = (firedAt.getMonth() + 1) % 12;
    const upcomingYear = upcoming === 0 ? firedAt.getFullYear() + 1 : firedAt.getFullYear();
    if (await cronRunTaken(adminDb, monthKey(upcomingYear, upcoming))) {
      return Response.json({ success: true, skipped: 'This month\'s run already happened', sent: 0 });
    }

    // Update all biographies first (runs monthly to keep them current), when
    // this deployment has the Biography Generator (family.config.ts).
    let bioResult: { updated: number; errors: string[] } = { updated: 0, errors: [] };
    if (isEnabled('biographies')) {
      console.log('Updating biographies...');
      bioResult = await updateAllBiographies(adminDb, 'system-cron');
      console.log(`Biographies updated: ${bioResult.updated}, errors: ${bioResult.errors.length}`);
    }

    // A deployment without the email module never sends from here, whatever
    // the switch says.
    if (!isEnabled('email')) {
      return Response.json({
        success: true,
        skipped: 'The email module is off for this deployment',
        sent: 0,
        biographiesUpdated: bioResult.updated,
        biographyErrors: bioResult.errors,
      });
    }

    // The admin's on/off switch (Monthly Email Management). Off, missing or unreadable: nothing is sent.
    const mailer = await readMailerSwitch(adminDb);
    if (!mailer.enabled) {
      console.log('Birthday emails: the monthly email is switched off; nothing sent');
      return Response.json({
        success: true,
        skipped: 'The monthly email is switched off (Monthly Email Management)',
        sent: 0,
        biographiesUpdated: bioResult.updated,
        biographyErrors: bioResult.errors,
      });
    }

    // Get NEXT month (if December, wrap to January)
    // The cron runs on the 1st of each month, so we send reminders for the upcoming month
    const currentMonth = new Date().getMonth();
    const nextMonth = (currentMonth + 1) % 12;

    const smtpConfig = mailConfigFromEnv(process.env, defaultFromName());

    // Validate SMTP config
    if (!mailReady(smtpConfig)) {
      console.error('SMTP configuration is incomplete');
      return Response.json({ error: 'SMTP configuration is incomplete' }, { status: 500 });
    }

    // Get all family members from Firestore
    const membersSnapshot = await adminDb.collection('familyMembers').get();
    const members: FamilyMember[] = membersSnapshot.docs.map((doc: QueryDocumentSnapshot) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Get birthdays for the upcoming month
    // Excludes members with placeholder dates (January 1st) indicating unknown exact birthday
    // Deceased members are included, marked "In Loving Memory" with their years
    const birthdays: BirthdayInfo[] = members
      .filter(member => {
        if (!member.birthDate) return false;
        const birthDate = parseLocalDate(member.birthDate);
        // Exclude January 1st birthdays - placeholder dates for unknown exact birthdays
        if (birthDate.getMonth() === 0 && birthDate.getDate() === 1) return false;
        return birthDate.getMonth() === nextMonth;
      })
      .map(member => {
        const birthDate = parseLocalDate(member.birthDate!);
        // Uses next year if we're sending January birthdays from December
        const age = ageOnNextBirthday(birthDate, nextMonth);

        return {
          member,
          age,
          day: birthDate.getDate(),
        };
      })
      .sort((a, b) => a.day - b.day);

    if (birthdays.length === 0) {
      console.log(`No birthdays found for ${MONTH_NAMES[nextMonth]}`);
      return Response.json({
        success: true,
        message: `No birthdays found for ${MONTH_NAMES[nextMonth]}`,
        sent: 0,
        biographiesUpdated: bioResult.updated,
        biographyErrors: bioResult.errors,
      });
    }

    // Everyone on the mailing list with a usable address (lib/email/recipients.ts,
    // the same list the test send counts).
    const { recipients, withoutEmail } = await mailingListRecipients(adminDb);

    if (recipients.length === 0) {
      console.log('No users subscribed to the mailing list');
      return Response.json({
        success: true,
        message: 'No users subscribed to the mailing list',
        sent: 0,
        biographiesUpdated: bioResult.updated,
        biographyErrors: bioResult.errors,
      });
    }

    // Get email template from Firestore (or use default)
    const monthName = MONTH_NAMES[nextMonth];
    // The stored template, with any missing or invalid field replaced by its
    // default (lib/email/templateSettings.ts), so a bad template degrades to
    // the default wording instead of failing the send.
    let template = resolveEmailTemplate(undefined);
    try {
      const templateDoc = await adminDb.collection('settings').doc('emailTemplate').get();
      if (templateDoc.exists) template = resolveEmailTemplate(templateDoc.data());
    } catch {
      // Unreadable: send with the default wording rather than not at all.
    }

    // Create email content
    // Yahrzeits are only computed with the Jewish calendar on (family.config.ts)
    // and when the template opts in (template default: off)
    const yahrzeitYear = nextMonth === 0 ? new Date().getFullYear() + 1 : new Date().getFullYear();
    const yahrzeits = isEnabled('jewishCalendar') && template.showYahrzeits === true
      ? getYahrzeitsInMonth(members, yahrzeitYear, nextMonth)
      : [];

    const htmlContent = createBirthdayEmailHTML(birthdays, monthName, template, yahrzeits);
    const subject = template.subject.replace('{month}', monthName);

    // Once per month: the first run for this month's email takes the lock,
    // and any later run (a repeated cron delivery) sends nothing. Taken here,
    // after everything that can fail without sending, so a run that stopped
    // earlier (SMTP settings, no birthdays) does not hold it.
    const key = monthKey(yahrzeitYear, nextMonth);
    if (!(await claimCronRun(adminDb, key))) {
      console.log(`Birthday emails: the ${key} run already happened; nothing sent`);
      return Response.json({
        success: true,
        skipped: `This month's email (${key}) was already sent by an earlier run`,
        sent: 0,
        biographiesUpdated: bioResult.updated,
        biographyErrors: bioResult.errors,
      });
    }

    // An address whose domain takes no mail is left out and named in the
    // report (lib/email/deadAddresses.ts); everyone else is sent to.
    const resolver = new Resolver({ timeout: 2500, tries: 1 });
    let dead: DeadAddress[] = [];
    let sendTo = recipients;
    try {
      ({ live: sendTo, dead } = await splitDeadAddresses(resolver, recipients));
    } finally {
      resolver.cancel();
    }
    if (dead.length) console.log(`Birthday emails: ${dead.length} left out, their address can't receive mail`);

    // Each recipient is claimed in the month's delivery ledger before their
    // email goes and settled after (lib/email/delivery.ts), and the log entry
    // exists before the first email, so a run cut short leaves a record and
    // a manual send afterwards skips everyone already sent.
    const runId = `cron-${Date.now()}`;
    const log = await startSendLog(adminDb, {
      type: 'cron',
      subject,
      recipients: sendTo.map((r) => r.email ?? ''),
      recipientCount: sendTo.length,
      sentBy: 'system-cron',
      sentByEmail: 'system-cron',
      month: nextMonth,
      deliveryKey: key,
      runId,
    });
    // The report to the admins (lib/email/runReport.ts): after the run, and
    // never an error. If the run throws part-way it reports the counts so far.
    const report = async (c: RunReport['counts'], finished: boolean) => {
      const bounces = await findNotReached(sesAccess(process.env), sendTo);
      if (bounces.state === 'checked') {
        await noteNotReached(adminDb, key, bounces.people.map((p) => p.userId)).catch((error) => {
          console.error('Could not note who was not reached:', error instanceof Error ? error.name : typeof error);
        });
      }
      return sendRunReport(
        { db: adminDb, send: (message) => sendEmail({ ...message, config: smtpConfig }) },
        { via: 'cron', month: nextMonth, year: yahrzeitYear, counts: c, withoutEmail, finished, bounces, deadAddresses: dead }
      );
    };
    let soFar: DeliveryCounts = { total: sendTo.length, sent: 0, failed: 0, skipped: 0, errors: [] };
    let counts: DeliveryCounts;
    try {
      counts = await deliverToAll({
        recipients: sendTo,
        ledger: firestoreLedger(adminDb, key, 'cron', runId),
        send: (recipient) => sendEmail({ to: recipient.email, subject, html: htmlContent, config: smtpConfig }).then(() => {}),
        onProgress: (c, event) => {
          soFar = c;
          return event === 'sending' ? undefined : log.progress(c);
        },
      });
    } catch (error) {
      await report(soFar, false);
      throw error;
    }
    await log.finish(counts);
    await finishCronRun(adminDb, key, counts).catch((error) => {
      console.error('Birthday emails: could not mark the run finished:', error instanceof Error ? error.name : typeof error);
    });
    const { sent, failed, skipped, errors } = counts;
    for (const line of errors) console.error(line);
    console.log(`Birthday emails: ${sent} sent, ${failed} failed, ${skipped} already sent, of ${sendTo.length}`);
    const reported = await report(counts, true);

    return Response.json({
      success: true,
      message: `Birthday emails sent for ${monthName}`,
      month: monthName,
      birthdays: birthdays.length,
      yahrzeits: yahrzeits.length,
      recipients: sendTo.length,
      notSentDeadAddress: dead.length,
      withoutEmail,
      sent,
      failed,
      skipped,
      errors,
      report: reported,
      biographiesUpdated: bioResult.updated,
      biographyErrors: bioResult.errors,
    });
  } catch (error) {
    console.error('Error in cron job:', error);
    return Response.json(
      {
        error: 'Failed to send birthday emails',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}
