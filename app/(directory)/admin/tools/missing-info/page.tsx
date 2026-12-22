import type { Metadata } from 'next';
import MissingInfoMembers from '@/components/admin/MissingInfoMembers';

export const metadata: Metadata = { title: 'Missing Info' };

export default function MissingInfoPage() {
  return <MissingInfoMembers />;
}
