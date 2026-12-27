import { Gamepad2, RotateCcw } from 'lucide-react';
import type { GameRecord, GameViewMode } from '../../types/game';
import { GameCard } from './GameCard';
import { GameCardSkeleton } from './GameCardSkeleton';

interface GameGridProps {
  games: readonly GameRecord[];
  viewMode: GameViewMode;
  loading?: boolean;
  isFavorite: (gameId: string) => boolean;
  onToggleFavorite: (gameId: string, title: string) => void;
  onResetFilters: () => void;
}

const GRID_CLASSES: Record<GameViewMode, string> = {
  grid: 'grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
  large: 'grid grid-cols-1 gap-7 md:grid-cols-2',
  small: 'grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
  list: 'flex flex-col gap-4',
};

export function GameGrid({
  games,
  viewMode,
  loading = false,
  isFavorite,
  onToggleFavorite,
  onResetFilters,
}: GameGridProps) {
  if (loading) {
    return (
      <div className={GRID_CLASSES[viewMode]} aria-busy="true" aria-label="Loading games">
        {Array.from({ length: 4 }, (_, index) => (
          <GameCardSkeleton key={index} />
        ))}
      </div>
    );
  }

  if (games.length === 0) {
    return (
      <div className="glass-panel rounded-3xl px-6 py-16 text-center">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--surface-elevated)]">
          <Gamepad2 className="h-8 w-8 text-[var(--accent)]" aria-hidden="true" />
        </div>
        <h3 className="text-xl font-bold text-[var(--text-main)]">No matching games</h3>
        <p className="mx-auto mt-2 max-w-md text-sm text-[var(--text-secondary)]">
          Try clearing your search or choosing another category to see all approved Slayer Studios
          entries.
        </p>
        <button
          type="button"
          onClick={onResetFilters}
          className="btn-gradient mt-6 inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold transition hover:-translate-y-0.5"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          Show All Games
        </button>
      </div>
    );
  }

  return (
    <div className={GRID_CLASSES[viewMode]}>
      {games.map((game) => (
        <GameCard
          key={game.id}
          game={game}
          isFavorite={isFavorite(game.id)}
          viewMode={viewMode}
          onToggleFavorite={onToggleFavorite}
        />
      ))}
    </div>
  );
}
