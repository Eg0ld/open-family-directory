import type { Metadata } from 'next';
import ThemeSettings from '@/components/admin/ThemeSettings';

export const metadata: Metadata = { title: 'Theme & Design Settings' };

export default function ThemeSettingsPage() {
  return <ThemeSettings />;
}
