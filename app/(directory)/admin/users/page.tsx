import type { Metadata } from 'next';
import UserManagement from '@/components/admin/UserManagement';

export const metadata: Metadata = { title: 'Directory Users' };

export default function DirectoryUsersPage() {
  return <UserManagement />;
}
