import nodemailer, { type SendMailOptions } from 'nodemailer';
import type { SMTPConfig } from '@/types';
import { isVercelPreview, PREVIEW_SEND_REFUSED } from '../vercel-preview.ts';
import { sendAsRole } from './sesRole.ts';

// Create reusable transporter
export function createTransporter(config: SMTPConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465, // true for 465, false for other ports
    // On any other port the connection starts in plain text and upgrades with
    // STARTTLS. Without requireTLS nodemailer carries on in plain text when
    // the server (or anyone in between) does not offer STARTTLS, and sends
    // the SMTP password that way. With it, the send fails instead.
    requireTLS: config.port !== 465,
    auth: {
      user: config.user,
      pass: config.password,
    },
  });
}

// Send email function
export async function sendEmail({
  to,
  subject,
  html,
  config,
}: {
  to: string;
  subject: string;
  html: string;
  config: SMTPConfig;
}) {
  // A preview deployment usually holds production's SMTP settings; it never
  // sends (lib/vercel-preview.ts). Checked before any connection is made.
  if (isVercelPreview()) throw new Error(PREVIEW_SEND_REFUSED);

  const mailOptions: SendMailOptions = {
    from: `"${config.fromName}" <${config.fromEmail}>`,
    to,
    subject,
    html,
  };

  // Add reply-to if configured
  if (config.replyToEmail) {
    mailOptions.replyTo = config.replyToName
      ? `"${config.replyToName}" <${config.replyToEmail}>`
      : config.replyToEmail;
  }

  if (config.sesRole) {
    // nodemailer builds the message either way, so it reads the same however it leaves.
    const built = await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' }).sendMail(mailOptions);
    return sendAsRole(config.sesRole, { from: `${mailOptions.from}`, to: built.envelope.to, raw: built.message as Buffer });
  }

  return createTransporter(config).sendMail(mailOptions);
}

// Verify SMTP configuration
export async function verifyConnection(config: SMTPConfig): Promise<boolean> {
  try {
    const transporter = createTransporter(config);
    await transporter.verify();
    return true;
  } catch (error) {
    console.error('SMTP connection verification failed:', error);
    return false;
  }
}
