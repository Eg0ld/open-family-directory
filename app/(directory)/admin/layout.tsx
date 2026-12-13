import AdminSection from '@/components/admin/AdminSection';

// The admin tab bar around every /admin/<tab> address. Non-admins get the
// family tree here instead, and the tab below is never mounted.
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminSection>{children}</AdminSection>;
}
