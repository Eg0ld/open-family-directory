import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { sendEmail } from '@/lib/email/smtp';
import { createBirthdayEmailHTML, createBirthdayEmailText } from '@/lib/email/templates';
import { requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import type { FamilyMember, User, BirthdayInfo, SMTPConfig } from '@/types';
import { familyConfig } from '@/family.config';
import { parseLocalDate, ageOnNextBirthday } from '@/lib/dates';

export const runtime = 'nodejs';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

// POST - Send birthday emails (Admin only)
export async function POST(request: NextRequest) {
  // Apply rate limiting (sensitive for email sending)
  const { response: rateLimitResponse } = await applyRateLimit(request, 'sensitive');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const body = await request.json();
    const { month } = body; // month is 0-11 (JavaScript month index)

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
      return new Response(
        JSON.stringify({ error: 'SMTP configuration is incomplete. Please check environment variables.' }),
        { status: 500, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Get all family members from Firestore
    const db = await getRequestDb();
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
      return new Response(
        JSON.stringify({ error: 'No birthdays found for this month.' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Get all users subscribed to mailing list
    const usersSnapshot = await db.collection('users').where('mailingList', '==', true).get();
    const recipients: User[] = usersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as User[];

    if (recipients.length === 0) {
      return new Response(
        JSON.stringify({ error: 'No users subscribed to the mailing list.' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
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
    const textContent = createBirthdayEmailText(birthdays, monthName);
    const subject = template.subject.replace('{month}', monthName);

    // Use Server-Sent Events for real-time progress
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        let sent = 0;
        let failed = 0;
        const errors: string[] = [];

        // Send initial status
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              total: recipients.length,
              sent: 0,
              failed: 0,
              current: 'Starting...',
              status: 'sending',
            })}\n\n`
          )
        );

        // Send emails one by one
        for (const recipient of recipients) {
          try {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  total: recipients.length,
                  sent,
                  failed,
                  current: `Sending to ${recipient.firstName} ${recipient.lastName} (${recipient.email})...`,
                  status: 'sending',
                })}\n\n`
              )
            );

            await sendEmail({
              to: recipient.email,
              subject,
              html: htmlContent,
              config: smtpConfig,
            });

            sent++;

            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  total: recipients.length,
                  sent,
                  failed,
                  current: `Sent to ${recipient.firstName} ${recipient.lastName}`,
                  status: 'sending',
                })}\n\n`
              )
            );
          } catch (error) {
            failed++;
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            errors.push(`Failed to send to ${recipient.email}: ${errorMessage}`);

            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  total: recipients.length,
                  sent,
                  failed,
                  current: `Failed to send to ${recipient.firstName} ${recipient.lastName}`,
                  status: 'sending',
                  errors,
                })}\n\n`
              )
            );
          }

          // Small delay to prevent rate limiting
          await new Promise(resolve => setTimeout(resolve, 500));
        }

        // Log the email send
        try {
          await db.collection('emailLogs').add({
            type: 'manual',
            subject,
            recipients: recipients.map(r => r.email),
            recipientCount: recipients.length,
            sentBy: auth?.userId || 'unknown',
            sentByEmail: auth?.email || 'unknown',
            sentAt: new Date().toISOString(),
            status: failed === 0 ? 'success' : (sent > 0 ? 'partial' : 'failed'),
            successCount: sent,
            failedCount: failed,
            errors: errors.length > 0 ? errors : undefined,
            month,
          });
        } catch (logError) {
          console.error('Failed to log email send:', logError);
        }

        // Send completion status
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              total: recipients.length,
              sent,
              failed,
              current: 'Completed',
              status: 'completed',
              errors,
            })}\n\n`
          )
        );

        controller.close();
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
