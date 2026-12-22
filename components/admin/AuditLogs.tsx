'use client';

import { useState, useEffect, useCallback } from 'react';
import { authFetch } from '@/lib/api-client';
import { mailingAuditLabel } from '@/lib/users/mailing-change';

interface AuditLogEntry {
  id?: string;
  action: string;
  userId: string;
  userEmail?: string;
  targetId?: string;
  targetType?: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
  timestamp: string;
  success: boolean;
  errorMessage?: string;
}

const ACTION_LABELS: Record<string, string> = {
  'user.create': 'User Created',
  'user.update': 'User Updated',
  'user.delete': 'User Deleted',
  'user.bulk_import': 'Bulk Import',
  'member.create': 'Member Created',
  'member.update': 'Member Updated',
  'member.delete': 'Member Deleted',
  'member.bulk_update': 'Members Bulk Updated',
  'theme.update': 'Theme Updated',
  'theme.reset': 'Theme Reset',
  'auth.login': 'Sign In',
  'auth.logout': 'Sign Out',
  'auth.failed_login': 'Failed Login',
  'data.export': 'Data Export',
  'data.import': 'Data Import',
  'biography.generate': 'Biographies Generated',
  'relationship.fix': 'Relationships Fixed',
  'user.role_change': 'Role Changed',
  'user.mailing_change': "Member's Monthly Email",
  'user.sessions_revoked': 'Sessions Revoked',
  'user.unlink_account': 'Sign-in Unlinked',
  'user.relink_account': 'Sign-in Relinked',
  'member.merge': 'Members Merged',
  'data.pdf': 'PDF Downloaded',
  'data.repair': 'Data Repaired',
  'email.send': 'Monthly Email Sent',
  'email.test': 'Test Email Sent',
  'email.template_update': 'Email Template Updated',
  'email.logs_clear': 'Email Logs Cleared',
  'email.mailer_switch': 'Monthly Email Switched',
};

const ACTION_COLORS: Record<string, string> = {
  'user.delete': 'text-red-600',
  'member.delete': 'text-red-600',
  'auth.failed_login': 'text-red-600',
  'user.create': 'text-green-600',
  'member.create': 'text-green-600',
  'user.bulk_import': 'text-blue-600',
  'data.import': 'text-blue-600',
  'data.export': 'text-blue-600',
  'theme.update': 'text-purple-600',
  'theme.reset': 'text-purple-600',
};

function formatTimestamp(ts: string): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return ts;
  }
}

export default function AuditLogs() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(50);
  const [filterAction, setFilterAction] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(`/api/admin/audit-logs?limit=${limit}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load audit logs');
      setLogs(data.logs || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load audit logs');
    } finally {
      setLoading(false);
    }
  }, [limit]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const filtered = filterAction
    ? logs.filter(l => l.action === filterAction)
    : logs;

  const uniqueActions = [...new Set(logs.map(l => l.action))].sort();

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <select
            value={filterAction}
            onChange={e => setFilterAction(e.target.value)}
            className="input py-1.5 text-sm"
          >
            <option value="">All actions</option>
            {uniqueActions.map(a => (
              <option key={a} value={a}>{ACTION_LABELS[a] || a}</option>
            ))}
          </select>
          <select
            value={limit}
            onChange={e => setLimit(Number(e.target.value))}
            className="input py-1.5 text-sm"
          >
            <option value={25}>Last 25</option>
            <option value={50}>Last 50</option>
            <option value={100}>Last 100</option>
          </select>
        </div>
        <button
          onClick={loadLogs}
          disabled={loading}
          className="btn-outline py-1.5 text-sm disabled:opacity-50"
        >
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded text-sm text-red-700">{error}</div>
      )}

      {loading && !logs.length ? (
        <div className="text-center py-10 text-text/50">Loading audit logs…</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-10 text-text/50">No audit log entries found.</div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-100">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-100 text-left">
                <th className="px-4 py-3 font-semibold text-text/70">Timestamp</th>
                <th className="px-4 py-3 font-semibold text-text/70">Action</th>
                <th className="px-4 py-3 font-semibold text-text/70">User</th>
                <th className="px-4 py-3 font-semibold text-text/70">Target</th>
                <th className="px-4 py-3 font-semibold text-text/70">Status</th>
                <th className="px-4 py-3 font-semibold text-text/70"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {filtered.map((log, i) => {
                const rowId = log.id || String(i);
                const isExpanded = expandedId === rowId;
                const hasDetails = !!(log.details && Object.keys(log.details).length > 0) || !!log.errorMessage || !!log.ipAddress;
                return (
                  <>
                    <tr key={rowId} className="bg-white hover:bg-gray-50/50 transition-colors">
                      <td className="px-4 py-3 text-text/60 whitespace-nowrap">
                        {formatTimestamp(log.timestamp)}
                      </td>
                      <td className="px-4 py-3 font-medium whitespace-nowrap">
                        <span className={ACTION_COLORS[log.action] || 'text-text'}>
                          {(log.action === 'user.mailing_change' && mailingAuditLabel(log.details)) || ACTION_LABELS[log.action] || log.action}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-text/70 max-w-[180px] truncate">
                        {log.userEmail || log.userId}
                      </td>
                      <td className="px-4 py-3 text-text/60 max-w-[140px] truncate">
                        {log.targetType && log.targetId
                          ? `${log.targetType}: ${log.targetId.slice(0, 8)}…`
                          : log.targetType || log.targetId || '—'}
                      </td>
                      <td className="px-4 py-3">
                        {log.success ? (
                          <span className="inline-flex items-center gap-1 text-green-600 text-xs font-medium">
                            <span className="w-1.5 h-1.5 rounded-full bg-green-500"></span>OK
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-red-600 text-xs font-medium">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>Failed
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {hasDetails && (
                          <button
                            onClick={() => setExpandedId(isExpanded ? null : rowId)}
                            className="text-xs text-primary hover:underline"
                          >
                            {isExpanded ? 'Hide' : 'Details'}
                          </button>
                        )}
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr key={`${rowId}-details`} className="bg-gray-50">
                        <td colSpan={6} className="px-4 py-3">
                          <div className="text-xs space-y-1 text-text/70">
                            {log.ipAddress && <div><span className="font-semibold">IP:</span> {log.ipAddress}</div>}
                            {log.errorMessage && (
                              <div><span className="font-semibold text-red-600">Error:</span> {log.errorMessage}</div>
                            )}
                            {log.details && Object.keys(log.details).length > 0 && (
                              <pre className="mt-1 p-2 bg-white border border-gray-200 rounded overflow-x-auto text-xs font-mono">
                                {JSON.stringify(log.details, null, 2)}
                              </pre>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-text/40 text-right">
        Showing {filtered.length} of {logs.length} entries
      </p>
    </div>
  );
}
