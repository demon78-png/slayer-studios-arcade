import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, Search } from 'lucide-react';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import { fetchAdminPlayers, type AdminPlayerRow } from '../../services/admin/adminService';

export function AdminPlayersPage() {
  const [players, setPlayers] = useState<AdminPlayerRow[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setPlayers(await fetchAdminPlayers());
    } catch {
      setError('Could not load player records.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const query = search.trim().toLowerCase();
  const filtered = query
    ? players.filter(
        (p) =>
          p.displayName.toLowerCase().includes(query) ||
          p.email.toLowerCase().includes(query) ||
          p.uid.toLowerCase().includes(query) ||
          p.role.toLowerCase().includes(query),
      )
    : players;

  return (
    <div className="mx-auto max-w-6xl">
      <AdminSectionHeader
        title="Players"
        description="Read-only view of registered accounts (/users joined with /staffRoles, bounded to 50 records). Role assignments remain restricted to the bootstrapped owner."
        onRefresh={() => void load()}
        refreshing={loading}
      />

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-red-400/40 bg-red-500/10 p-3 text-sm text-red-200">
          {error}
        </div>
      )}

      <div className="relative mb-5 max-w-sm">
        <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]" aria-hidden="true" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by name, email, or role..."
          aria-label="Filter players"
          className="w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] py-2 pr-3 pl-9 text-sm text-[var(--text-main)]"
        />
      </div>

      {filtered.length === 0 && !loading ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-sm text-[var(--text-secondary)]">
          No matching player records found.
        </div>
      ) : (
        <div className="glass-panel overflow-x-auto rounded-2xl">
          <table className="w-full min-w-[680px] text-left text-sm">
            <thead className="border-b border-[var(--glass-border)] text-xs tracking-wider text-[var(--text-secondary)] uppercase">
              <tr>
                <th className="px-4 py-3">Player</th>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Prefs</th>
                <th className="px-4 py-3 text-right">Public Profile</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--glass-border)]">
              {filtered.map((p) => (
                <tr key={p.uid}>
                  <td className="px-4 py-3">
                    <p className="font-semibold text-[var(--text-main)]">{p.displayName}</p>
                    <p className="font-mono text-[11px] text-[var(--text-secondary)]">{p.uid.slice(0, 12)}…</p>
                  </td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">{p.email}</td>
                  <td className="px-4 py-3">
                    <span className="rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2 py-0.5 text-xs font-medium">
                      {p.role}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                    {p.themePreference} · {p.personalizationOptIn ? 'Recs On' : 'Recs Off'}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Link
                      to={`/players/${p.uid}`}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
                    >
                      View
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </Link>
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
