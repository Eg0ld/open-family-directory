import type { Metadata } from 'next';
import FamilyMemberManagement from '@/components/admin/FamilyMemberManagement';

export const metadata: Metadata = { title: 'Family Tree Info' };

export default function FamilyTreeInfoPage() {
  return <FamilyMemberManagement />;
}
