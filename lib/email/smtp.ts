import nodemailer from 'nodemailer';
import type { SMTPConfig } from '@/types';

// Create reusable transporter
export function createTransporter(config: SMTPConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465, // true for 465, false for other ports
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
  const transporter = createTransporter(config);

  const mailOptions: any = {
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

  const info = await transporter.sendMail(mailOptions);

  return info;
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
