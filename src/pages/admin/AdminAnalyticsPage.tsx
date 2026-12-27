import { useCallback, useEffect, useState } from 'react';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import type { AdminOverviewStats } from '../../services/admin/adminMetrics';
import { fetchAdminOverviewStats } from '../../services/admin/adminService';

export function AdminAnalyticsPage() {
  const [stats, setStats] = useState<AdminOverviewStats | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setStats(await fetchAdminOverviewStats());
    } catch {
      setStats(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const bars = stats
    ? [
        { label: 'Games', count: stats.gamesTotal },
        { label: 'Categories', count: stats.categoriesTotal },
        { label: 'Players', count: stats.playersTotal },
        { label: 'Reports', count: stats.reportsTotal },
        { label: 'Achievements', count: stats.achievementsTotal },
        { label: 'Leaderboards', count: stats.leaderboardsTotal },
        { label: 'Announcements', count: stats.announcementsTotal },
        { label: 'Events', count: stats.eventsTotal },
        { label: 'Audit Logs', count: stats.auditLogsTotal },
      ]
    : [];

  const maxCount = Math.max(1, ...bars.map((b) => b.count));

  return (
    <div className="mx-auto max-w-5xl">
      <AdminSectionHeader
        title="Analytics"
        description="Real bounded Firestore document counts per collection (max 50 sampled per query). External analytics SDKs are not enabled."
        onRefresh={() => void load()}
        refreshing={loading}
      />

      <div className="glass-panel rounded-2xl p-6">
        <div className="space-y-4">
          {bars.map(({ label, count }) => (
            <div key={label}>
              <div className="mb-1 flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--text-main)]">{label}</span>
                <span className="text-[var(--text-secondary)]">{count}</span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--glass-bg)]">
                <div
                  className="btn-gradient h-full rounded-full transition-all"
                  style={{ width: `${Math.round((count / maxCount) * 100)}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
