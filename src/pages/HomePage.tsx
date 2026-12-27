import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Compass, Gamepad2, Shuffle, ShieldCheck } from 'lucide-react';
import { useToast } from '../app/providers/ToastProvider';
import { GameGrid } from '../components/games/GameGrid';
import { ViewSortControls } from '../components/games/ViewSortControls';
import { HeroSection } from '../components/hero/HeroSection';
import { filterAndSortGames, getCatalogCategories, SLAYER_CATALOG } from '../data/catalog';
import { useFavorites } from '../hooks/useFavorites';
import type { GameSortMode, GameViewMode } from '../types/game';

export function HomePage() {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [viewMode, setViewMode] = useState<GameViewMode>('grid');
  const [sortMode, setSortMode] = useState<GameSortMode>('status');

  const { favoriteIds, isFavorite, toggleFavorite } = useFavorites();
  const { showToast } = useToast();

  const categories = useMemo(() => getCatalogCategories(SLAYER_CATALOG), []);

  const visibleGames = useMemo(
    () =>
      filterAndSortGames(SLAYER_CATALOG, {
        search,
        category: selectedCategory,
        sort: sortMode,
        favoritesOnly,
        favoriteIds,
      }),
    [search, selectedCategory, sortMode, favoritesOnly, favoriteIds],
  );

  const handleSelectCategory = (category: string) => {
    setFavoritesOnly(false);
    setSelectedCategory(category);
  };

  const handleToggleFavoritesOnly = () => {
    setFavoritesOnly((prev) => {
      const next = !prev;
      if (next) {
        setSelectedCategory('all');
      }
      return next;
    });
  };

  const handleResetFilters = () => {
    setSearch('');
    setSelectedCategory('all');
    setFavoritesOnly(false);
  };

  const handlePickRandom = () => {
    const pool = visibleGames.length > 0 ? visibleGames : SLAYER_CATALOG;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (!pick) {
      return;
    }
    showToast(
      pick.status === 'published'
        ? `Ready to play: ${pick.title}`
        : `${pick.title} is currently ${pick.status === 'draft' ? 'in draft' : 'awaiting its approved build URL'}.`,
      'info',
      'Random Spotlight',
    );
  };

  const activeHeading = favoritesOnly
    ? 'Your Favorites'
    : selectedCategory !== 'all'
      ? `${selectedCategory} Games`
      : 'Slayer Studios Catalog';

  return (
    <>
      <HeroSection
        games={SLAYER_CATALOG}
        categories={categories}
        search={search}
        selectedCategory={selectedCategory}
        favoritesOnly={favoritesOnly}
        favoriteCount={favoriteIds.length}
        onSearchChange={setSearch}
        onSelectCategory={handleSelectCategory}
        onToggleFavoritesOnly={handleToggleFavoritesOnly}
      />

      <section className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2.5 text-2xl font-bold text-[var(--text-main)] sm:text-3xl">
              <Gamepad2 className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />
              <span>{activeHeading}</span>
            </h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)]" aria-live="polite">
              Showing {visibleGames.length} of {SLAYER_CATALOG.length} Slayer Studios titles
              {search.trim() ? ` matching “${search.trim()}”` : ''}.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePickRandom}
              className="glass-panel inline-flex h-[46px] items-center gap-2 rounded-xl px-3.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] sm:text-sm"
            >
              <Shuffle className="h-4 w-4" aria-hidden="true" />
              <span>Random</span>
            </button>
            <ViewSortControls
              viewMode={viewMode}
              sortMode={sortMode}
              onViewChange={setViewMode}
              onSortChange={setSortMode}
            />
          </div>
        </div>

        <GameGrid
          games={visibleGames}
          viewMode={viewMode}
          isFavorite={isFavorite}
          onToggleFavorite={toggleFavorite}
          onResetFilters={handleResetFilters}
        />
      </section>

      <section className="mx-auto max-w-7xl px-4 pb-8 sm:px-6 lg:px-8">
        <div className="glass-panel flex flex-col items-start justify-between gap-6 rounded-3xl p-6 sm:flex-row sm:items-center sm:p-8">
          <div className="max-w-2xl">
            <p className="text-xs font-bold tracking-[0.2em] text-[var(--accent)] uppercase">
              Slayer Studios
            </p>
            <h2 className="mt-1.5 text-xl font-bold text-[var(--text-main)] sm:text-2xl">
              Original browser games, built for every screen
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
              Every card displays real studio metadata with zero fabricated ratings or play counts.
              Sign in anytime to sync favorites, play history, profile settings, and personalized
              picks.
            </p>
          </div>
          <div className="flex w-full shrink-0 flex-col gap-2.5 sm:w-auto sm:flex-row">
            <Link
              to="/explore"
              className="btn-gradient inline-flex items-center justify-center gap-2 rounded-full px-5 py-3 text-sm font-semibold transition hover:-translate-y-0.5"
            >
              <Compass className="h-4 w-4" aria-hidden="true" />
              Explore
            </Link>
            <Link
              to="/about"
              className="glass-panel inline-flex items-center justify-center gap-2 rounded-full px-5 py-3 text-sm font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              About &amp; License
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
