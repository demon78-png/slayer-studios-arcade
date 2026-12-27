import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  Filter,
  Monitor,
  RotateCcw,
  Search,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { CategoryFilterBar } from '../components/categories/CategoryFilterBar';
import { GameGrid } from '../components/games/GameGrid';
import { ViewSortControls } from '../components/games/ViewSortControls';
import {
  filterAndSortGames,
  getCatalogCategories,
  paginateItems,
  SLAYER_CATALOG,
} from '../data/catalog';
import { useFavorites } from '../hooks/useFavorites';
import type { GameSortMode, GameStatus, GameViewMode } from '../types/game';

const PAGE_SIZE = 12;

const VALID_SORTS: readonly GameSortMode[] = ['name-asc', 'name-desc', 'category', 'status'];
const VALID_VIEWS: readonly GameViewMode[] = ['grid', 'large', 'small', 'list'];
const VALID_STATUSES: readonly (GameStatus | 'all')[] = [
  'all',
  'published',
  'awaiting_url',
  'draft',
];

function parseSort(raw: string | null): GameSortMode {
  return VALID_SORTS.includes(raw as GameSortMode) ? (raw as GameSortMode) : 'status';
}

function parseView(raw: string | null): GameViewMode {
  return VALID_VIEWS.includes(raw as GameViewMode) ? (raw as GameViewMode) : 'grid';
}

function parseStatus(raw: string | null): GameStatus | 'all' {
  return VALID_STATUSES.includes(raw as GameStatus | 'all')
    ? (raw as GameStatus | 'all')
    : 'all';
}

export function ExplorePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { favoriteIds, isFavorite, toggleFavorite } = useFavorites();

  const categories = useMemo(() => getCatalogCategories(SLAYER_CATALOG), []);

  const search = searchParams.get('q') ?? '';
  const selectedCategory = searchParams.get('cat') ?? 'all';
  const sortMode = parseSort(searchParams.get('sort'));
  const viewMode = parseView(searchParams.get('view'));
  const statusFilter = parseStatus(searchParams.get('status'));
  const favoritesOnly = searchParams.get('fav') === '1';
  const featuredOnly = searchParams.get('featured') === '1';
  const newOnly = searchParams.get('new') === '1';
  const mobileOnly = searchParams.get('mobile') === '1';
  const desktopOnly = searchParams.get('desktop') === '1';
  const requestedPage = Number(searchParams.get('page') ?? '1');

  const updateParams = (patch: Record<string, string | null>, resetPage = true) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(patch)) {
          if (value === null || value === '' || value === 'all' || value === '0') {
            next.delete(key);
          } else {
            next.set(key, value);
          }
        }
        if (resetPage) {
          next.delete('page');
        }
        return next;
      },
      { replace: true },
    );
  };

  const filteredGames = useMemo(
    () =>
      filterAndSortGames(SLAYER_CATALOG, {
        search,
        category: selectedCategory,
        sort: sortMode,
        status: statusFilter,
        favoritesOnly,
        favoriteIds,
        featuredOnly,
        newOnly,
        mobileOnly,
        desktopOnly,
      }),
    [
      search,
      selectedCategory,
      sortMode,
      statusFilter,
      favoritesOnly,
      favoriteIds,
      featuredOnly,
      newOnly,
      mobileOnly,
      desktopOnly,
    ],
  );

  const pageData = useMemo(
    () => paginateItems(filteredGames, requestedPage, PAGE_SIZE),
    [filteredGames, requestedPage],
  );

  const hasActiveFilters =
    Boolean(search.trim()) ||
    selectedCategory !== 'all' ||
    statusFilter !== 'all' ||
    favoritesOnly ||
    featuredOnly ||
    newOnly ||
    mobileOnly ||
    desktopOnly;

  const handleResetAll = () => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams();
        const currentView = prev.get('view');
        if (currentView && currentView !== 'grid') {
          next.set('view', currentView);
        }
        return next;
      },
      { replace: true },
    );
  };

  const toggleChips = [
    { key: 'featured', label: 'Featured', active: featuredOnly, icon: Sparkles },
    { key: 'new', label: 'New Releases', active: newOnly, icon: Sparkles },
    { key: 'mobile', label: 'Mobile Ready', active: mobileOnly, icon: Smartphone },
    { key: 'desktop', label: 'Desktop Ready', active: desktopOnly, icon: Monitor },
  ] as const;

  return (
    <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-12 lg:px-8">
      <div className="mb-8">
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--accent)]/50 bg-[var(--accent)]/15 px-3.5 py-1 text-xs font-semibold text-[var(--accent)]">
          <Compass className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Catalog Explorer</span>
        </div>
        <h1 className="mt-3 text-3xl font-black tracking-tight text-[var(--text-main)] sm:text-4xl">
          Explore <span className="gradient-text">Slayer Studios Games</span>
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-[var(--text-secondary)]">
          Filter by category, status, device support, or tags. All active filters sync directly to
          the URL so you can bookmark or share any view.
        </p>
      </div>

      {/* Filter Control Panel */}
      <div className="glass-panel mb-8 space-y-5 rounded-3xl p-4 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1">
            <label htmlFor="explore-search-input" className="sr-only">
              Search catalog by title, category, or tag
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]"
              aria-hidden="true"
            />
            <input
              id="explore-search-input"
              type="search"
              value={search}
              onChange={(event) => updateParams({ q: event.target.value || null })}
              placeholder="Search titles, categories, or tags..."
              className="w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] py-3 pr-11 pl-11 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => updateParams({ q: null })}
                aria-label="Clear search"
                className="absolute top-1/2 right-3 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-main)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <ViewSortControls
            viewMode={viewMode}
            sortMode={sortMode}
            onViewChange={(mode) => updateParams({ view: mode === 'grid' ? null : mode }, false)}
            onSortChange={(mode) => updateParams({ sort: mode === 'status' ? null : mode }, false)}
          />
        </div>

        {/* Category Pills */}
        <CategoryFilterBar
          categories={categories}
          selectedCategory={selectedCategory}
          favoritesOnly={favoritesOnly}
          favoriteCount={favoriteIds.length}
          onSelectCategory={(cat) => updateParams({ cat, fav: null })}
          onToggleFavoritesOnly={() => updateParams({ fav: favoritesOnly ? null : '1', cat: null })}
        />

        {/* Secondary Attribute & Status Filters */}
        <div className="flex flex-col gap-3 border-t border-[var(--glass-border)] pt-4 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] uppercase">
              <Filter className="h-3.5 w-3.5" aria-hidden="true" />
              Filters:
            </span>
            {toggleChips.map(({ key, label, active, icon: Icon }) => (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => updateParams({ [key]: active ? null : '1' })}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent)]/20 text-[var(--accent)]'
                    : 'border-[var(--glass-border)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--text-main)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {label}
              </button>
            ))}

            <label className="sr-only" htmlFor="explore-status-select">
              Filter by release status
            </label>
            <select
              id="explore-status-select"
              value={statusFilter}
              onChange={(event) => updateParams({ status: event.target.value })}
              className="rounded-full border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-main)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="all">All statuses</option>
              <option value="published">Playable</option>
              <option value="awaiting_url">Awaiting Build</option>
              <option value="draft">Draft</option>
            </select>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleResetAll}
              className="inline-flex items-center justify-center gap-1.5 self-start rounded-full border border-[var(--glass-border)] px-3.5 py-1.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--pink)] hover:text-[var(--pink)] md:self-auto"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Clear Filters
            </button>
          )}
        </div>
      </div>

      {/* Live Result Summary */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--text-secondary)]">
        <p aria-live="polite">
          Showing <strong className="text-[var(--text-main)]">{pageData.items.length}</strong> of{' '}
          <strong className="text-[var(--text-main)]">{pageData.totalItems}</strong> matching titles
        </p>
        <p className="text-xs">
          Page {pageData.page} of {pageData.totalPages}
        </p>
      </div>

      {/* Results Grid */}
      <GameGrid
        games={pageData.items}
        viewMode={viewMode}
        isFavorite={isFavorite}
        onToggleFavorite={toggleFavorite}
        onResetFilters={handleResetAll}
      />

      {/* Pagination Controls */}
      {pageData.totalPages > 1 && (
        <nav
          aria-label="Catalog pagination"
          className="mt-10 flex items-center justify-center gap-3"
        >
          <button
            type="button"
            disabled={pageData.page <= 1}
            onClick={() => updateParams({ page: String(pageData.page - 1) }, false)}
            className="glass-panel inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-medium text-[var(--text-main)] transition hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Previous
          </button>
          <span className="text-sm text-[var(--text-secondary)]">
            {pageData.page} / {pageData.totalPages}
          </span>
          <button
            type="button"
            disabled={pageData.page >= pageData.totalPages}
            onClick={() => updateParams({ page: String(pageData.page + 1) }, false)}
            className="glass-panel inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-medium text-[var(--text-main)] transition hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            Next
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </nav>
      )}
    </section>
  );
}
