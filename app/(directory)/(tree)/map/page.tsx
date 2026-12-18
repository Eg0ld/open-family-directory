import { notFound } from 'next/navigation';
import { isEnabled } from '@/family.config';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Family Map' };

// The family map: drawn by ../layout.tsx, which /map shares with /.
export default function MapPage() {
  // Off for this deployment (family.config.ts): the address does not exist.
  if (!isEnabled('map')) notFound();
  return null;
}
