import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Award,
  Calendar,
  FileText,
  FolderTree,
  Gamepad2,
  MessageSquareWarning,
  ShieldCheck,
  Trophy,
  Users,
} from 'lucide-react';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import type { AdminOverviewStats } from '../../services/admin/adminMetrics';
import { fetchAdminOverviewStats } from '../../services/admin/adminService';

export function AdminOverviewPage() {
  const [stats, setStats] = useState<AdminOverviewStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAdminOverviewStats();
      setStats(data);
    } catch {
      setError('Could not load Firestore overview counts. Confirm your account has admin access.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const cards = stats
    ? [
        {
          label: 'Games in Firestore',
          value: stats.gamesTotal,
          sub: `${stats.gamesPublished} published · ${stats.gamesAwaitingUrl} awaiting URL`,
          to: '/admin/games',
          icon: Gamepad2,
        },
        {
          label: 'Categories',
          value: stats.categoriesTotal,
          sub: 'Managed taxonomy records',
          to: '/admin/categories',
          icon: FolderTree,
        },
        {
          label: 'Registered Players',
          value: stats.playersTotal,
          sub: 'Bounded count (first 50)',
          to: '/admin/players',
          icon: Users,
        },
        {
          label: 'Open Reports',
          value: stats.openReports,
          sub: `${stats.reportsTotal} total moderation reports`,
          to: '/admin/reports',
          icon: MessageSquareWarning,
        },
        {
          label: 'Achievements',
          value: stats.achievementsTotal,
          sub: 'Firestore achievement definitions',
          to: '/admin/achievements',
          icon: Award,
        },
        {
          label: 'Leaderboards',
          value: stats.leaderboardsTotal,
          sub: 'Configured ranking boards',
          to: '/admin/leaderboards',
          icon: Trophy,
        },
        {
          label: 'Announcements',
          value: stats.announcementsTotal,
          sub: `${stats.announcementsPublished} published`,
          to: '/admin/announcements',
          icon: FileText,
        },
        {
          label: 'Studio Events',
          value: stats.eventsTotal,
          sub: `${stats.eventsLive} live`,
          to: '/admin/events',
          icon: Calendar,
        },
        {
          label: 'Audit Log Entries',
          value: stats.auditLogsTotal,
          sub: 'Append-only admin history',
          to: '/admin/audit-logs',
          icon: ShieldCheck,
        },
      ]
    : [];

  return (
    <div className="mx-auto max-w-6xl">
      <AdminSectionHeader
        title="Admin Overview"
        description="Real-time bounded counts from Cloud Firestore. No synthetic telemetry or placeholder metrics are shown."
        onRefresh={() => void load()}
        refreshing={loading}
      />

      {error && (
        <div
          role="alert"
          className="mb-6 rounded-2xl border border-red-400/40 bg-red-500/10 p-4 text-sm text-red-200"
        >
          {error}
        </div>
      )}

      {loading && !stats ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="glass-panel h-32 animate-pulse rounded-2xl border border-[var(--glass-border)]"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map(({ label, value, sub, to, icon: Icon }) => (
            <Link
              key={label}
              to={to}
              className="glass-panel group flex flex-col justify-between rounded-2xl p-5 transition hover:-translate-y-0.5 hover:border-[var(--accent)]"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="text-xs font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
                  {label}
                </span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--accent)]">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
              </div>
              <div className="mt-4">
                <p className="text-3xl font-extrabold text-[var(--text-main)]">{value}</p>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">{sub}</p>
              </div>
            </Link>
          ))}
        </div>
      )}

      <div className="glass-panel mt-8 rounded-2xl p-6">
        <h2 className="text-base font-bold text-[var(--text-main)]">Launch &amp; Governance Notes</h2>
        <ul className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
          <li>Every create, update, and delete action in this console appends an immutable record to <code>/auditLogs</code>.</li>
          <li>Trusted XP, levels, unlocked achievements, challenge claims, and leaderboard entries remain server-managed (client writes denied).</li>
          <li>Overview counts are capped at 50 documents per collection to respect Firestore quota efficiency.</li>
        </ul>
      </div>
    </div>
  );
}
