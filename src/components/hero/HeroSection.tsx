import { Search, Sparkles, X } from 'lucide-react';
import type { GameRecord } from '../../types/game';
import { CategoryFilterBar } from '../categories/CategoryFilterBar';
import { StatsGrid } from '../games/StatsGrid';

interface HeroSectionProps {
  games: readonly GameRecord[];
  categories: readonly string[];
  search: string;
  selectedCategory: string;
  favoritesOnly: boolean;
  favoriteCount: number;
  onSearchChange: (value: string) => void;
  onSelectCategory: (category: string) => void;
  onToggleFavoritesOnly: () => void;
}

export function HeroSection({
  games,
  categories,
  search,
  selectedCategory,
  favoritesOnly,
  favoriteCount,
  onSearchChange,
  onSelectCategory,
  onToggleFavoritesOnly,
}: HeroSectionProps) {
  return (
    <section className="relative overflow-hidden border-b border-[var(--glass-border)] bg-[var(--hero-overlay)] px-4 pt-12 pb-12 text-center sm:px-6 sm:pt-16 sm:pb-14 lg:px-8">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="ambient-shape top-[-6%] left-[-4%] h-72 w-72 bg-[var(--primary)] opacity-20 blur-3xl" />
        <div className="ambient-shape top-[42%] right-[-6%] h-80 w-80 bg-[var(--accent)] opacity-18 blur-3xl [animation-direction:reverse]" />
        <div className="ambient-shape bottom-[-10%] left-[22%] h-64 w-64 bg-[var(--secondary)] opacity-15 blur-3xl" />
        <div className="ambient-shape top-[18%] right-[20%] h-64 w-64 bg-[var(--pink)] opacity-12 blur-3xl" />
      </div>

      <div className="relative z-10 mx-auto max-w-5xl">
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--accent)]/60 bg-[var(--accent)]/15 px-4 py-1.5 text-xs font-semibold tracking-wide text-[var(--accent)] sm:text-sm">
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          <span>Slayer Studios Official Arcade</span>
        </div>

        <h1 className="hero-float mt-5 text-4xl font-black tracking-tight uppercase sm:text-5xl lg:text-6xl">
          <span className="gradient-text">Slayer Arcade</span>
        </h1>
        <p className="mt-2.5 text-sm font-semibold tracking-[0.22em] text-[var(--accent)] uppercase sm:text-base">
          Play. Compete. Conquer.
        </p>
        <p className="mx-auto mt-4 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)] sm:text-base">
          Discover official Slayer Studios games built for fast browser play. No third-party embeds,
          no clutter — just clean design and responsive performance.
        </p>

        {/* Centered Pill Search Bar (Okay Arcade signature) */}
        <div className="mx-auto mt-8 max-w-xl">
          <label htmlFor="arcade-search-input" className="sr-only">
            Search Slayer Arcade games
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-5 z-10 h-5 w-5 -translate-y-1/2 text-[var(--text-secondary)]"
              aria-hidden="true"
            />
            <input
              id="arcade-search-input"
              type="search"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Search games, categories, or tags..."
              className="glass-panel w-full rounded-full py-3.5 pr-12 pl-13 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] transition focus:border-[var(--accent)] focus:shadow-[0_0_24px_rgba(0,206,201,0.22)] focus:outline-none sm:text-base"
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                className="absolute top-1/2 right-4 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-main)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <div className="mt-6">
          <CategoryFilterBar
            categories={categories}
            selectedCategory={selectedCategory}
            favoritesOnly={favoritesOnly}
            favoriteCount={favoriteCount}
            onSelectCategory={onSelectCategory}
            onToggleFavoritesOnly={onToggleFavoritesOnly}
          />
        </div>

        <StatsGrid
          games={games}
          categoryCount={categories.length}
          favoriteCount={favoriteCount}
        />
      </div>
    </section>
  );
}
