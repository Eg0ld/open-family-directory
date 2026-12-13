import { NextRequest } from 'next/server';
import { Resolver } from 'node:dns/promises';
import { adminDb } from '@/lib/firebase/admin';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { sendEmail } from '@/lib/email/smtp';
import { createBirthdayEmailHTML, createBirthdayEmailText } from '@/lib/email/templates';
import { resolveEmailTemplate } from '@/lib/email/templateSettings';
import { getYahrzeitsInMonth } from '@/lib/yahrzeit';
import { defaultFromName, isEnabled } from '@/family.config';
import { requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { auditAction } from '@/lib/audit-log';
import { sendTestEmail } from '@/lib/email/testSend';
import { checkDelivery } from '@/lib/email/deliveryCheck';
import { ledgerEntries } from '@/lib/email/deliveryStore';
import { sesAccessFromEnv } from '@/lib/email/sesApi';
import type { FamilyMember, BirthdayInfo, SMTPConfig } from '@/types';
import { featureOff } from '@/lib/feature-gate';
import { parseLocalDate, ageOnNextBirthday } from '@/lib/dates';

export const runtime = 'nodejs';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

// POST - Send test email to current logged-in user only
export async function POST(request: NextRequest) {
  const off = featureOff('email');
  if (off) return off;

  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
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

    // Get the current user's email from the auth context
    const currentUserEmail = auth?.email;

    if (!currentUserEmail) {
      return Response.json(
        { error: 'Could not determine your email address' },
        { status: 400 }
      );
    }

    // Get SMTP configuration from environment
    const smtpConfig: SMTPConfig = {
      host: process.env.SMTP_HOST || '',
      port: parseInt(process.env.SMTP_PORT || '587'),
      user: process.env.SMTP_USER || '',
      password: process.env.SMTP_PASSWORD || '',
      fromName: process.env.SMTP_FROM_NAME || defaultFromName(),
      fromEmail: process.env.SMTP_FROM_EMAIL || '',
      replyToEmail: process.env.SMTP_REPLY_TO_EMAIL || '',
      replyToName: process.env.SMTP_REPLY_TO_NAME || '',
    };

    // Validate SMTP config
    if (!smtpConfig.host || !smtpConfig.user || !smtpConfig.password || !smtpConfig.fromEmail) {
      return Response.json(
        { error: 'SMTP configuration is incomplete. Please check environment variables.' },
        { status: 500 }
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
      return Response.json(
        { error: 'No birthdays found for this month.' },
        { status: 400 }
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
    const subject = `[TEST] ${template.subject.replace('{month}', monthName)}`;

    // The delivery check of the live run's list: each domain looked up once
    // (2.5 s per lookup, 10 s in all), SES's suppression list when there is
    // an SES API key, failed sends in the ledger, and the sender's SPF, DMARC
    // and DKIM (lib/email/deliveryCheck.ts). Read only; it cannot fail the test.
    const checkListDelivery = async (recipients: Array<{ id: string; email: string }>, ledgerMonths: string[]) => {
      const dns = new Resolver({ timeout: 2500, tries: 1 });
      try {
        return await checkDelivery(
          {
            dns,
            ses: sesAccessFromEnv(process.env),
            recentSends: () => ledgerEntries(adminDb, ledgerMonths),
            fromEmail: smtpConfig.fromEmail,
          },
          recipients
        );
      } finally {
        dns.cancel();
      }
    };

    // To the signed-in admin ONLY, with a note at the top saying how many
    // people the live run would reach right now, when, and whether the
    // monthly switch is on, and the delivery check under it
    // (lib/email/testSend.ts). No one else is mailed.
    const { reach, note, delivery } = await sendTestEmail(
      { db: adminDb, send: (message) => sendEmail({ ...message, config: smtpConfig }), checkDelivery: checkListDelivery },
      { to: currentUserEmail, month, subject, html: htmlContent }
    );

    // Log the test email
    await adminDb.collection('emailLogs').add({
      type: 'test',
      subject,
      recipients: [currentUserEmail],
      recipientCount: 1,
      sentBy: auth?.userId || 'unknown',
      sentByEmail: currentUserEmail,
      sentAt: new Date().toISOString(),
      status: 'success',
      successCount: 1,
      failedCount: 0,
      month,
    });

    // The one recipient is the admin who asked, already recorded as the actor.
    await auditAction(request, { userId: auth.userId, email: auth.email }, 'email.test', {
      targetType: 'email',
      details: { month, recipients: 1 },
    });

    return Response.json({
      success: true,
      message: `Test email sent to ${currentUserEmail}`,
      recipient: currentUserEmail,
      // The live run's reach: counts and the switch, never anyone's address.
      liveRun: reach,
      note,
      // Addresses that may not receive, by reason. Only to this admin.
      delivery,
    });
  } catch (error) {
    console.error('Error sending test email:', error);

    // Log the failed attempt - use the auth we already have from the start
    if (auth?.email) {
      try {
        await adminDb.collection('emailLogs').add({
          type: 'test',
          subject: '[TEST] Birthday Email',
          recipients: [auth.email],
          recipientCount: 1,
          sentBy: auth.userId || 'unknown',
          sentByEmail: auth.email,
          sentAt: new Date().toISOString(),
          status: 'failed',
          successCount: 0,
          failedCount: 1,
          errors: [error instanceof Error ? error.message : 'Unknown error'],
        });
      } catch (logError) {
        console.error('Failed to log email error:', logError);
      }
    }

    return Response.json(
      { error: error instanceof Error ? error.message : 'Failed to send test email' },
      { status: 500 }
    );
  }
}
