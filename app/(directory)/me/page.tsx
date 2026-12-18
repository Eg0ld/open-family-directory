import MyDetails from '@/components/ui/MyDetails';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'My details' };

// The signed-in member's own family record and account (components/ui/MyDetails.tsx).
export default function MyDetailsPage() {
  return <MyDetails />;
}
