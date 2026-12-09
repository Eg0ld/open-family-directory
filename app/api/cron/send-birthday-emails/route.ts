import { NextRequest } from 'next/server';
import { createHash, timingSafeEqual } from 'node:crypto';
// Cron is a system-triggered job with no request tenant, so it uses the
// default database directly. In managed mode the cron logic needs to loop
// over the tenants/* collection and run for each tenant's database — see
// the project plan for the Phase 3 follow-up.
import { adminDb } from '@/lib/firebase/admin';
import { sendEmail } from '@/lib/email/smtp';
import { createBirthdayEmailHTML, createBirthdayEmailText } from '@/lib/email/templates';
import { updateAllBiographies } from '@/lib/biography-generator';
import type { FamilyMember, User, BirthdayInfo, SMTPConfig } from '@/types';
import { familyConfig } from '@/family.config';
import { parseLocalDate, ageOnNextBirthday } from '@/lib/dates';

export const runtime = 'nodejs';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

// Constant-time secret comparison. Hashing first normalizes length so the
// comparison itself never short-circuits on a length mismatch.
function secretsMatch(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

// This endpoint is called by Vercel Cron
export async function GET(request: NextRequest) {
  try {
    // Verify the request is from Vercel Cron
    const authHeader = request.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;

    if (!cronSecret || !authHeader || !secretsMatch(authHeader, `Bearer ${cronSecret}`)) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Check cron settings — admin can disable or change send day without redeploying
    const cronDoc = await adminDb.collection('settings').doc('cron').get();
    const cronSettings = cronDoc.exists ? cronDoc.data() : { enabled: true, dayOfMonth: 28 };

    if (!cronSettings?.enabled) {
      return Response.json({ success: true, message: 'Birthday emails are disabled', sent: 0 });
    }

    const todayUTC = new Date().getUTCDate();
    if (todayUTC !== (cronSettings.dayOfMonth ?? 28)) {
      return Response.json({
        success: true,
        message: `Not send day (configured: ${cronSettings.dayOfMonth}, today: ${todayUTC})`,
        sent: 0,
      });
    }

    // Update all biographies first (runs monthly to keep them current)
    console.log('Updating biographies...');
    const bioResult = await updateAllBiographies(adminDb, 'system-cron');
    console.log(`Biographies updated: ${bioResult.updated}, errors: ${bioResult.errors.length}`);

    // Get NEXT month (if December, wrap to January)
    // The cron runs on the 1st of each month, so we send reminders for the upcoming month
    const currentMonth = new Date().getMonth();
    const nextMonth = (currentMonth + 1) % 12;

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
      console.error('SMTP configuration is incomplete');
      return Response.json({ error: 'SMTP configuration is incomplete' }, { status: 500 });
    }

    // Get all family members from Firestore
    const membersSnapshot = await adminDb.collection('familyMembers').get();
    const members: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Get birthdays for the upcoming month
    // Excludes members with placeholder dates (January 1st) indicating unknown exact birthday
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

    // Get all users subscribed to mailing list
    const usersSnapshot = await adminDb.collection('users').where('mailingList', '==', true).get();
    const recipients: User[] = usersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as User[];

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
      const templateDoc = await adminDb.collection('settings').doc('emailTemplate').get();
      if (templateDoc.exists) {
        template = templateDoc.data();
      }
    } catch (error) {
    }

    // Create email content
    const htmlContent = createBirthdayEmailHTML(birthdays, monthName, template);
    const textContent = createBirthdayEmailText(birthdays, monthName);
    const subject = template.subject.replace('{month}', monthName);

    // Send emails
    let sent = 0;
    let failed = 0;
    const errors: string[] = [];

    for (const recipient of recipients) {
      try {
        await sendEmail({
          to: recipient.email,
          subject,
          html: htmlContent,
          config: smtpConfig,
        });
        sent++;
        console.log(`Sent birthday email to ${recipient.email}`);

        // Small delay to prevent rate limiting
        await new Promise(resolve => setTimeout(resolve, 500));
      } catch (error) {
        failed++;
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        errors.push(`Failed to send to ${recipient.email}: ${errorMessage}`);
        console.error(`Failed to send to ${recipient.email}:`, error);
      }
    }

    return Response.json({
      success: true,
      message: `Birthday emails sent for ${monthName}`,
      month: monthName,
      birthdays: birthdays.length,
      recipients: recipients.length,
      sent,
      failed,
      errors,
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
