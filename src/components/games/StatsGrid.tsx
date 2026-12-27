import { FolderKanban, Gamepad2, Rocket, Star } from 'lucide-react';
import type { GameRecord } from '../../types/game';

interface StatsGridProps {
  games: readonly GameRecord[];
  categoryCount: number;
  favoriteCount: number;
}

export function StatsGrid({ games, categoryCount, favoriteCount }: StatsGridProps) {
  const playableCount = games.filter((game) => game.status === 'published' && game.launchUrl).length;

  const stats = [
    { label: 'Catalog Titles', value: games.length, icon: Gamepad2 },
    { label: 'Playable Builds', value: playableCount, icon: Rocket },
    { label: 'Categories', value: categoryCount, icon: FolderKanban },
    { label: 'Your Favorites', value: favoriteCount, icon: Star },
  ] as const;

  return (
    <dl
      aria-label="Catalog summary"
      className="mx-auto mt-8 grid max-w-4xl grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4"
    >
      {stats.map(({ label, value, icon: Icon }) => (
        <div
          key={label}
          className="glass-panel group rounded-2xl px-4 py-5 text-center transition duration-300 hover:-translate-y-1 hover:border-[var(--accent)]/60"
        >
          <Icon
            className="mx-auto mb-2 h-6 w-6 text-[var(--accent)] transition group-hover:scale-110"
            aria-hidden="true"
          />
          <dd className="text-2xl font-black text-[var(--text-main)] sm:text-3xl">{value}</dd>
          <dt className="mt-1 text-[11px] font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
            {label}
          </dt>
        </div>
      ))}
    </dl>
  );
}
