import { Star, Tag, LayoutGrid } from 'lucide-react';

interface CategoryFilterBarProps {
  categories: readonly string[];
  selectedCategory: string;
  favoritesOnly: boolean;
  favoriteCount: number;
  onSelectCategory: (category: string) => void;
  onToggleFavoritesOnly: () => void;
}

export function CategoryFilterBar({
  categories,
  selectedCategory,
  favoritesOnly,
  favoriteCount,
  onSelectCategory,
  onToggleFavoritesOnly,
}: CategoryFilterBarProps) {
  return (
    <div
      role="group"
      aria-label="Filter games by category"
      className="mx-auto flex max-w-4xl flex-wrap items-center justify-center gap-2 sm:gap-2.5"
    >
      <button
        type="button"
        aria-pressed={selectedCategory === 'all' && !favoritesOnly}
        onClick={() => onSelectCategory('all')}
        className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-semibold transition sm:text-sm ${
          selectedCategory === 'all' && !favoritesOnly
            ? 'btn-gradient border-transparent'
            : 'glass-panel text-[var(--text-main)] hover:-translate-y-0.5 hover:border-[var(--accent)] hover:text-[var(--accent)]'
        }`}
      >
        <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
        All Games
      </button>

      <button
        type="button"
        aria-pressed={favoritesOnly}
        onClick={onToggleFavoritesOnly}
        className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-semibold transition sm:text-sm ${
          favoritesOnly
            ? 'btn-gradient border-transparent'
            : 'glass-panel text-[var(--text-main)] hover:-translate-y-0.5 hover:border-[var(--gold)] hover:text-[var(--gold)]'
        }`}
      >
        <Star
          className={`h-3.5 w-3.5 ${favoritesOnly ? 'fill-current' : ''}`}
          aria-hidden="true"
        />
        Favorites ({favoriteCount})
      </button>

      {categories.map((category) => {
        const active = selectedCategory === category && !favoritesOnly;
        return (
          <button
            key={category}
            type="button"
            aria-pressed={active}
            onClick={() => onSelectCategory(category)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-semibold transition sm:text-sm ${
              active
                ? 'btn-gradient border-transparent'
                : 'glass-panel text-[var(--text-main)] hover:-translate-y-0.5 hover:border-[var(--accent)] hover:text-[var(--accent)]'
            }`}
          >
            <Tag className="h-3.5 w-3.5" aria-hidden="true" />
            {category}
          </button>
        );
      })}
    </div>
  );
}
