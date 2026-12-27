import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Heart, Loader2, Search } from 'lucide-react';
import { GameGrid } from '../../components/games/GameGrid';
import { SLAYER_CATALOG } from '../../data/catalog';
import { useFavorites } from '../../hooks/useFavorites';

export function FavoritesPage() {
  const {
    favoriteIds,
    isFavorite,
    toggleFavorite,
    loading,
    guestFavoriteIds,
    importGuestFavorites,
  } = useFavorites();

  const [search, setSearch] = useState('');
  const [importing, setImporting] = useState(false);

  const favoriteGames = useMemo(() => {
    const idSet = new Set(favoriteIds);
    const q = search.trim().toLowerCase();
    return SLAYER_CATALOG.filter((game) => {
      if (!idSet.has(game.id)) return false;
      if (!q) return true;
      return (
        game.title.toLowerCase().includes(q) ||
        game.categories.some((c) => c.toLowerCase().includes(q)) ||
        game.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [favoriteIds, search]);

  const handleImport = async () => {
    setImporting(true);
    try {
      await importGuestFavorites();
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-black text-[var(--text-main)] sm:text-3xl">
            <Heart className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />
            <span>Favorites</span>
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {favoriteIds.length} synced {favoriteIds.length === 1 ? 'title' : 'titles'} saved to your
            account.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <label htmlFor="favorites-search" className="sr-only">
            Filter favorites
          </label>
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]"
            aria-hidden="true"
          />
          <input
            id="favorites-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Filter favorites..."
            className="w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] py-2.5 pr-4 pl-10 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      </div>

      {guestFavoriteIds.length > 0 && (
        <div className="glass-panel flex flex-col items-start justify-between gap-4 rounded-2xl border border-[var(--accent)]/40 p-4 sm:flex-row sm:items-center">
          <div>
            <p className="text-sm font-semibold text-[var(--text-main)]">
              Local guest favorites detected ({guestFavoriteIds.length})
            </p>
            <p className="text-xs text-[var(--text-secondary)]">
              Guest favorites are never uploaded automatically. Click Import if you want to save them
              to your account.
            </p>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={handleImport}
            className="btn-gradient inline-flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold disabled:opacity-60"
          >
            {importing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Import to Account
          </button>
        </div>
      )}

      {loading ? (
        <div className="glass-panel flex items-center justify-center rounded-2xl p-12">
          <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" aria-label="Loading favorites" />
        </div>
      ) : favoriteGames.length > 0 ? (
        <GameGrid
          games={favoriteGames}
          viewMode="grid"
          isFavorite={isFavorite}
          onToggleFavorite={toggleFavorite}
          onResetFilters={() => setSearch('')}
        />
      ) : (
        <div className="glass-panel rounded-3xl p-10 text-center">
          <Heart className="mx-auto h-10 w-10 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="mt-3 text-lg font-bold text-[var(--text-main)]">
            {search.trim() ? 'No matching favorites' : 'No favorites saved yet'}
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-[var(--text-secondary)]">
            {search.trim()
              ? 'Try clearing your filter to view all saved games.'
              : 'Explore the Slayer Studios catalog and click the star icon on any title to keep it here.'}
          </p>
          <div className="mt-5 flex justify-center gap-3">
            {search.trim() ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="btn-gradient rounded-full px-5 py-2.5 text-sm font-semibold"
              >
                Clear Filter
              </button>
            ) : (
              <Link to="/explore" className="btn-gradient rounded-full px-5 py-2.5 text-sm font-semibold">
                Explore Games
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
