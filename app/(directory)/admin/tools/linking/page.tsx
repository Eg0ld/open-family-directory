import type { Metadata } from 'next';
import UserMemberLinker from '@/components/admin/UserMemberLinker';

export const metadata: Metadata = { title: 'User-Family Linking' };

export default function UserFamilyLinkingPage() {
  return <UserMemberLinker />;
}
