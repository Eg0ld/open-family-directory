import { notFound } from 'next/navigation';
import { isEnabled } from '@/family.config';
import type { Metadata } from 'next';
import BiographyGenerator from '@/components/admin/BiographyGenerator';

export const metadata: Metadata = { title: 'Biography Generator' };

export default function BiographyGeneratorPage() {
  // Off for this deployment (family.config.ts): the address does not exist.
  if (!isEnabled('biographies')) notFound();
  return <BiographyGenerator />;
}
