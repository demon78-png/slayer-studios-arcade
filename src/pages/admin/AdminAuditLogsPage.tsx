import { useCallback, useEffect, useState } from 'react';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import {
  fetchAdminAuditLogs,
  type AdminAuditLogRecord,
} from '../../services/admin/adminService';

export function AdminAuditLogsPage() {
  const [logs, setLogs] = useState<AdminAuditLogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setLogs(await fetchAdminAuditLogs());
    } catch {
      setError('Could not load audit logs.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="mx-auto max-w-6xl">
      <AdminSectionHeader
        title="Audit Logs"
        description="Immutable, append-only record of administrative actions in /auditLogs. Updates and deletes are blocked by Firestore Security Rules."
        onRefresh={() => void load()}
        refreshing={loading}
      />

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-red-400/40 bg-red-500/10 p-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {logs.length === 0 && !loading ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-sm text-[var(--text-secondary)]">
          No audit log entries recorded yet.
        </div>
      ) : (
        <div className="glass-panel overflow-x-auto rounded-2xl">
          <table className="w-full min-w-[680px] text-left text-sm">
            <thead className="border-b border-[var(--glass-border)] text-xs tracking-wider text-[var(--text-secondary)] uppercase">
              <tr>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Target</th>
                <th className="px-4 py-3">Summary</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--glass-border)]">
              {logs.map((log) => (
                <tr key={log.id}>
                  <td className="px-4 py-3 font-mono text-xs text-[var(--accent)]">{log.action}</td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                    {log.targetType}/{log.targetId}
                  </td>
                  <td className="px-4 py-3 text-xs text-[var(--text-main)]">{log.summary}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-[var(--text-secondary)]">
                    {log.actorId.slice(0, 10)}…
                  </td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                    {log.createdAt && typeof log.createdAt.toDate === 'function'
                      ? log.createdAt.toDate().toLocaleString()
                      : 'Pending'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
