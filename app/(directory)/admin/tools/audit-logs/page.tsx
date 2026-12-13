import type { Metadata } from 'next';
import AuditLogs from '@/components/admin/AuditLogs';

export const metadata: Metadata = { title: 'Audit Logs' };

export default function AuditLogsPage() {
  return <AuditLogs />;
}
