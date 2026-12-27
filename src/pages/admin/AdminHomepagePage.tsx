import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Star } from 'lucide-react';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import { fetchAdminGames } from '../../services/admin/adminService';
import type { GameRecord } from '../../types/game';

export function AdminHomepagePage() {
  const [games, setGames] = useState<GameRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setGames(await fetchAdminGames());
    } catch {
      setGames([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const featured = games.filter((g) => g.featured);
  const staffPicks = games.filter((g) => g.staffPick);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <AdminSectionHeader
        title="Homepage Curation"
        description="Preview which Firestore games are currently flagged as Featured or Staff Pick. Toggle flags from the Games manager."
        onRefresh={() => void load()}
        refreshing={loading}
        actions={
          <Link to="/admin/games" className="btn-gradient rounded-xl px-4 py-2 text-xs font-semibold">
            Manage Games
          </Link>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="glass-panel rounded-2xl p-5">
          <h2 className="flex items-center gap-2 text-sm font-bold text-[var(--text-main)]">
            <Star className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            Featured ({featured.length})
          </h2>
          {featured.length === 0 ? (
            <p className="mt-3 text-xs text-[var(--text-secondary)]">No games flagged as featured in Firestore.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {featured.map((g) => (
                <li key={g.id} className="rounded-xl border border-[var(--glass-border)] px-3 py-2">
                  {g.title} <span className="text-xs text-[var(--text-secondary)]">({g.status})</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="glass-panel rounded-2xl p-5">
          <h2 className="text-sm font-bold text-[var(--text-main)]">Staff Picks ({staffPicks.length})</h2>
          {staffPicks.length === 0 ? (
            <p className="mt-3 text-xs text-[var(--text-secondary)]">No games flagged as staff picks in Firestore.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {staffPicks.map((g) => (
                <li key={g.id} className="rounded-xl border border-[var(--glass-border)] px-3 py-2">
                  {g.title} <span className="text-xs text-[var(--text-secondary)]">({g.status})</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
