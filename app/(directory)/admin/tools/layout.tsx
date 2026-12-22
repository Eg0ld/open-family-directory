import DataTools from '@/components/admin/DataTools';

// The Data Tools sub-tab bar around every /admin/tools/<tool> address.
export default function DataToolsLayout({ children }: { children: React.ReactNode }) {
  return <DataTools>{children}</DataTools>;
}
