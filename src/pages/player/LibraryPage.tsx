import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Library, Loader2, Search } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { GameGrid } from '../../components/games/GameGrid';
import { SLAYER_CATALOG } from '../../data/catalog';
import { useFavorites } from '../../hooks/useFavorites';
import { fetchUserPlayHistory } from '../../services/player/playerService';
import type { PlayHistoryRecord } from '../../types/auth';

type LibraryTab = 'all' | 'favorites' | 'played';

export function LibraryPage() {
  const { user, authReady } = useAuth();
  const { favoriteIds, isFavorite, toggleFavorite, loading: favLoading } = useFavorites();

  const [history, setHistory] = useState<PlayHistoryRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [tab, setTab] = useState<LibraryTab>('all');
  const [search, setSearch] = useState('');

  const uid = user?.uid ?? null;

  useEffect(() => {
    if (!authReady || !uid) return;
    let active = true;
    setHistoryLoading(true);
    fetchUserPlayHistory(uid)
      .then((rows) => {
        if (active) setHistory(rows);
      })
      .catch(() => {
        // Non-blocking fallback to favorites only.
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authReady, uid]);

  const playedIds = useMemo(() => new Set(history.map((h) => h.gameId)), [history]);
  const favSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);

  const libraryGames = useMemo(() => {
    const q = search.trim().toLowerCase();
    return SLAYER_CATALOG.filter((game) => {
      const inFav = favSet.has(game.id);
      const inPlayed = playedIds.has(game.id);
      if (tab === 'favorites' && !inFav) return false;
      if (tab === 'played' && !inPlayed) return false;
      if (tab === 'all' && !inFav && !inPlayed) return false;
      if (!q) return true;
      return (
        game.title.toLowerCase().includes(q) ||
        game.categories.some((c) => c.toLowerCase().includes(q)) ||
        game.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [favSet, playedIds, search, tab]);

  const loading = favLoading || historyLoading;

  const tabs: { id: LibraryTab; label: string }[] = [
    { id: 'all', label: 'All Saved & Played' },
    { id: 'favorites', label: `Favorites (${favoriteIds.length})` },
    { id: 'played', label: `Played (${history.length})` },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-2xl font-black text-[var(--text-main)] sm:text-3xl">
          <Library className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />
          <span>Game Library</span>
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          All Slayer Studios titles you have favorited or played in one place.
        </p>
      </div>

      <div className="glass-panel flex flex-col gap-4 rounded-2xl p-4 sm:flex-row sm:items-center sm:justify-between">
        <div role="tablist" aria-label="Library view" className="flex flex-wrap gap-2">
          {tabs.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'btn-gradient'
                    : 'border border-[var(--glass-border)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-main)]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-64">
          <label htmlFor="library-search" className="sr-only">
            Filter library
          </label>
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]"
            aria-hidden="true"
          />
          <input
            id="library-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Filter library..."
            className="w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] py-2 pr-3 pl-10 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      </div>

      {loading ? (
        <div className="glass-panel flex items-center justify-center rounded-2xl p-12">
          <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" aria-label="Loading library" />
        </div>
      ) : libraryGames.length > 0 ? (
        <GameGrid
          games={libraryGames}
          viewMode="grid"
          isFavorite={isFavorite}
          onToggleFavorite={toggleFavorite}
          onResetFilters={() => {
            setSearch('');
            setTab('all');
          }}
        />
      ) : (
        <div className="glass-panel rounded-3xl p-10 text-center">
          <Library className="mx-auto h-10 w-10 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="mt-3 text-lg font-bold text-[var(--text-main)]">Your library is empty</h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-[var(--text-secondary)]">
            Star your favorite Slayer Studios titles or open a playable game to build your personal
            collection.
          </p>
          <Link
            to="/explore"
            className="btn-gradient mt-5 inline-flex items-center rounded-full px-5 py-2.5 text-sm font-semibold"
          >
            Explore Catalog
          </Link>
        </div>
      )}
    </div>
  );
}
