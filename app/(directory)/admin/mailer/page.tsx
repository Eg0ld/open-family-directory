import { notFound } from 'next/navigation';
import { isEnabled } from '@/family.config';
import type { Metadata } from 'next';
import BirthdayMailer from '@/components/admin/BirthdayMailer';

export const metadata: Metadata = { title: 'Monthly Email Management' };

export default function MonthlyEmailPage() {
  // Off for this deployment (family.config.ts): the address does not exist.
  if (!isEnabled('email')) notFound();
  return <BirthdayMailer />;
}
