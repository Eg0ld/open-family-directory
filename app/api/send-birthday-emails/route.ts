import { NextRequest } from 'next/server';
import { Resolver } from 'node:dns/promises';
import { adminDb } from '@/lib/firebase/admin';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { sendEmail } from '@/lib/email/smtp';
import { createBirthdayEmailHTML } from '@/lib/email/templates';
import { resolveEmailTemplate } from '@/lib/email/templateSettings';
import { requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { auditAction } from '@/lib/audit-log';
import { getYahrzeitsInMonth } from '@/lib/yahrzeit';
import { defaultFromName, isEnabled } from '@/family.config';
import { deliverToAll, monthKey, runStatus, type DeliveryCounts } from '@/lib/email/delivery';
import { firestoreLedger, startSendLog } from '@/lib/email/deliveryStore';
import { mailingListRecipients } from '@/lib/email/recipients';
import { splitDeadAddresses, type DeadAddress } from '@/lib/email/deadAddresses';
import { sendGate } from '@/lib/email/sendConfirm';
import { sendRunReport, type RunReport } from '@/lib/email/runReport';
import { findNotReached } from '@/lib/email/bounces';
import { mailConfigFromEnv, mailReady } from '@/lib/email/config';
import { sesAccess } from '@/lib/email/sesRole';
import type { FamilyMember, BirthdayInfo, SMTPConfig } from '@/types';
import { featureOff } from '@/lib/feature-gate';
import { parseLocalDate, ageOnNextBirthday } from '@/lib/dates';

export const runtime = 'nodejs';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

// POST - Send birthday emails (Admin only)
export async function POST(request: NextRequest) {
  const off = featureOff('email');
  if (off) return off;

  // Apply rate limiting (sensitive for email sending)
  const { response: rateLimitResponse } = await applyRateLimit(request, 'sensitive');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const body = await request.json();
    const { month } = body; // month is 0-11 (JavaScript month index)
    if (!Number.isInteger(month) || month < 0 || month > 11) {
      return Response.json(
        { error: 'month must be a whole number from 0 (January) to 11 (December)' },
        { status: 400 }
      );
    }

    // Get SMTP configuration from environment
    const smtpConfig = mailConfigFromEnv(process.env, defaultFromName());

    // Validate SMTP config
    if (!mailReady(smtpConfig)) {
      return new Response(
        JSON.stringify({ error: 'SMTP configuration is incomplete. Please check environment variables.' }),
        { status: 500, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Get all family members from Firestore
    const membersSnapshot = await adminDb.collection('familyMembers').get();
    const members: FamilyMember[] = membersSnapshot.docs.map((doc: QueryDocumentSnapshot) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Get birthdays for the specified month
    // Excludes members with placeholder dates (January 1st) indicating unknown exact birthday
    // Deceased members are included, marked "In Loving Memory" with their years
    const birthdays: BirthdayInfo[] = members
      .filter(member => {
        if (!member.birthDate) return false;
        const birthDate = parseLocalDate(member.birthDate);
        // Exclude January 1st birthdays - placeholder dates for unknown exact birthdays
        if (birthDate.getMonth() === 0 && birthDate.getDate() === 1) return false;
        return birthDate.getMonth() === month;
      })
      .map(member => {
        const birthDate = parseLocalDate(member.birthDate!);
        const age = ageOnNextBirthday(birthDate, month);

        return {
          member,
          age,
          day: birthDate.getDate(),
        };
      })
      .sort((a, b) => a.day - b.day);

    if (birthdays.length === 0) {
      return new Response(
        JSON.stringify({ error: 'No birthdays found for this month.' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Everyone on the mailing list with a usable address (lib/email/recipients.ts,
    // the same list the cron sends to and the test send counts).
    const { recipients, withoutEmail } = await mailingListRecipients(adminDb);

    if (recipients.length === 0) {
      return new Response(
        JSON.stringify({ error: 'No users subscribed to the mailing list.' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // The "Are you sure?" step (lib/email/sendConfirm.ts): the screen asks for
    // the count first, and a send must carry the count the admin confirmed.
    const gate = sendGate(body, recipients.length);
    if (gate.kind === 'count') {
      return new Response(
        JSON.stringify({ recipients: recipients.length, withoutEmail, month }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (gate.kind === 'refuse') {
      return new Response(
        JSON.stringify({ error: gate.reason, recipients: recipients.length, withoutEmail }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Get email template from Firestore (or use default)
    const monthName = MONTH_NAMES[month];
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
    const now = new Date();
    const yahrzeitYear = month < now.getMonth() ? now.getFullYear() + 1 : now.getFullYear();
    const yahrzeits = isEnabled('jewishCalendar') && template.showYahrzeits === true
      ? getYahrzeitsInMonth(members, yahrzeitYear, month)
      : [];

    const htmlContent = createBirthdayEmailHTML(birthdays, monthName, template, yahrzeits);
    const subject = template.subject.replace('{month}', monthName);

    // The month's delivery ledger (lib/email/delivery.ts): each recipient is
    // claimed before their email goes and settled after, so a send cut short
    // by the time limit, a second click, or a send after the cron, mails
    // nobody twice. The log entry and the audit record are written BEFORE
    // the first email, so a run that never finishes still leaves both.
    const key = monthKey(yahrzeitYear, month);
    const runId = `manual-${Date.now()}`;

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
    const actor = { userId: auth?.userId, email: auth?.email };
    await auditAction(request, actor, 'email.send', {
      targetType: 'email',
      details: { phase: 'started', month, deliveryKey: key, recipients: sendTo.length, notSentDeadAddress: dead.length },
    });
    const log = await startSendLog(adminDb, {
      type: 'manual',
      subject,
      recipients: sendTo.map((r) => r.email ?? ''),
      recipientCount: sendTo.length,
      sentBy: auth?.userId || 'unknown',
      sentByEmail: auth?.email || 'unknown',
      month,
      deliveryKey: key,
      runId,
    });

    // Use Server-Sent Events for real-time progress
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        // The browser may go away mid-send; the sending carries on regardless.
        const emit = (data: Record<string, unknown>) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
          } catch {
            // stream closed
          }
        };

        emit({ total: sendTo.length, sent: 0, failed: 0, skipped: 0, current: 'Starting...', status: 'sending' });

        // The report to the admins (lib/email/runReport.ts): after the run, and
        // never an error. If the run throws part-way it reports the counts so far.
        const report = async (c: RunReport['counts'], finished: boolean) =>
          sendRunReport(
            { db: adminDb, send: (message) => sendEmail({ ...message, config: smtpConfig }) },
            {
              via: 'manual', month, year: yahrzeitYear, counts: c, withoutEmail, finished,
              bounces: await findNotReached(sesAccess(process.env), sendTo),
              deadAddresses: dead,
            }
          );
        let soFar: DeliveryCounts = { total: sendTo.length, sent: 0, failed: 0, skipped: 0, errors: [] };
        let counts: DeliveryCounts;
        try {
          counts = await deliverToAll({
            recipients: sendTo,
            ledger: firestoreLedger(adminDb, key, 'manual', runId),
            send: (recipient) => sendEmail({ to: recipient.email, subject, html: htmlContent, config: smtpConfig }).then(() => {}),
            label: (recipient) => `${recipient.firstName} ${recipient.lastName}`,
            onProgress: async (c, event, recipient) => {
              soFar = c;
              const name = `${recipient.firstName} ${recipient.lastName}`;
              const current = {
                sending: `Sending to ${name} (${recipient.email})...`,
                sent: `Sent to ${name}`,
                failed: `Failed to send to ${name}`,
                skipped: `${name} already has this month's email; skipped`,
              }[event];
              emit({
                total: c.total,
                sent: c.sent,
                failed: c.failed,
                skipped: c.skipped,
                current,
                status: 'sending',
                ...(event === 'failed' ? { errors: c.errors } : {}),
              });
              if (event !== 'sending') await log.progress(c);
            },
          });
        } catch (error) {
          await report(soFar, false);
          throw error;
        }
        await log.finish(counts);

        // Counts only: the addresses are in emailLogs, which admins can clear.
        await auditAction(request, actor, 'email.send', {
          targetType: 'email',
          details: {
            phase: 'finished',
            month,
            deliveryKey: key,
            recipients: sendTo.length,
            notSentDeadAddress: dead.length,
            sent: counts.sent,
            failed: counts.failed,
            skipped: counts.skipped,
          },
          success: runStatus(counts) === 'success',
        });

        emit({
          total: counts.total,
          sent: counts.sent,
          failed: counts.failed,
          skipped: counts.skipped,
          current: counts.skipped > 0
            ? `Completed. ${counts.skipped} already had this month's email and were skipped.`
            : 'Completed',
          status: 'completed',
          errors: counts.errors,
        });

        // Before the stream closes: once it has, the function may be stopped.
        await report(counts, true);

        try {
          controller.close();
        } catch {
          // already closed
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  } catch (error) {
    console.error('Error sending birthday emails:', error);
    return new Response(
      JSON.stringify({ error: 'Failed to send birthday emails' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}
