import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { sendEmail } from '@/lib/email/smtp';
import { createBirthdayEmailHTML, createBirthdayEmailText } from '@/lib/email/templates';
import { requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import type { FamilyMember, BirthdayInfo, SMTPConfig } from '@/types';
import { familyConfig } from '@/family.config';
import { parseLocalDate, ageOnNextBirthday } from '@/lib/dates';

export const runtime = 'nodejs';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

// POST - Send test email to current logged-in user only
export async function POST(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  const db = await getRequestDb();

  try {
    const body = await request.json();
    const { month } = body; // month is 0-11 (JavaScript month index)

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
      fromName: process.env.SMTP_FROM_NAME || familyConfig.siteName,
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
    const membersSnapshot = await db.collection('familyMembers').get();
    const members: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Get birthdays for the specified month
    // Excludes members with placeholder dates (January 1st) indicating unknown exact birthday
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
    let template: any = {
      subject: `🎂 {month} Birthday Reminders - ${familyConfig.familyName}`,
      headerTitle: '🎂 Birthday Reminders',
      headerSubtitle: '{month} Celebrations',
      bodyGreeting: 'Dear Family,',
      bodyText: 'Here are the upcoming birthdays for <strong>{month}</strong>. Please join us in celebrating these special family members!',
      footerText: `This is an automated message from ${familyConfig.siteName}.`,
      colors: {
        primary: '#D77A69',
        secondary: '#DAA520',
        accent: '#BFA674',
      },
    };

    try {
      const templateDoc = await db.collection('settings').doc('emailTemplate').get();
      if (templateDoc.exists) {
        template = templateDoc.data();
      }
    } catch (error) {
    }

    // Create email content
    const htmlContent = createBirthdayEmailHTML(birthdays, monthName, template);
    const subject = `[TEST] ${template.subject.replace('{month}', monthName)}`;

    // Send test email to current user only
    await sendEmail({
      to: currentUserEmail,
      subject,
      html: htmlContent,
      config: smtpConfig,
    });

    // Log the test email
    await db.collection('emailLogs').add({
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

    return Response.json({
      success: true,
      message: `Test email sent to ${currentUserEmail}`,
      recipient: currentUserEmail,
    });
  } catch (error) {
    console.error('Error sending test email:', error);

    // Log the failed attempt - use the auth we already have from the start
    if (auth?.email) {
      try {
        await db.collection('emailLogs').add({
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
