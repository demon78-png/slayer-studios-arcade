import { ArrowUpDown, Grid2x2, LayoutGrid, List, Maximize2 } from 'lucide-react';
import type { GameSortMode, GameViewMode } from '../../types/game';

interface ViewSortControlsProps {
  viewMode: GameViewMode;
  sortMode: GameSortMode;
  onViewChange: (mode: GameViewMode) => void;
  onSortChange: (mode: GameSortMode) => void;
}

const VIEW_OPTIONS: readonly { mode: GameViewMode; label: string; icon: typeof LayoutGrid }[] = [
  { mode: 'grid', label: 'Grid view', icon: LayoutGrid },
  { mode: 'large', label: 'Large cards', icon: Maximize2 },
  { mode: 'small', label: 'Compact grid', icon: Grid2x2 },
  { mode: 'list', label: 'List view', icon: List },
];

const SORT_LABELS: Record<GameSortMode, string> = {
  'name-asc': 'A–Z',
  'name-desc': 'Z–A',
  category: 'Category',
  status: 'Status',
};

const SORT_ORDER: readonly GameSortMode[] = ['name-asc', 'name-desc', 'category', 'status'];

export function ViewSortControls({
  viewMode,
  sortMode,
  onViewChange,
  onSortChange,
}: ViewSortControlsProps) {
  const handleCycleSort = () => {
    const nextIdx = (SORT_ORDER.indexOf(sortMode) + 1) % SORT_ORDER.length;
    const nextSort = SORT_ORDER[nextIdx] ?? 'name-asc';
    onSortChange(nextSort);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="group"
        aria-label="Card layout view"
        className="flex items-center gap-1 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-1"
      >
        {VIEW_OPTIONS.map(({ mode, label, icon: Icon }) => {
          const isActive = viewMode === mode;
          return (
            <button
              key={mode}
              type="button"
              aria-label={label}
              aria-pressed={isActive}
              title={label}
              onClick={() => onViewChange(mode)}
              className={`flex h-9 w-9 items-center justify-center rounded-lg transition ${
                isActive
                  ? 'btn-gradient'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-main)]'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={handleCycleSort}
        aria-label={`Sort games (current: ${SORT_LABELS[sortMode]}). Click to change.`}
        className="glass-panel inline-flex h-[46px] items-center gap-2 rounded-xl px-3.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] sm:text-sm"
      >
        <ArrowUpDown className="h-4 w-4" aria-hidden="true" />
        <span>Sort: {SORT_LABELS[sortMode]}</span>
      </button>
    </div>
  );
}
