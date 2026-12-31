import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Clock,
  Gamepad2,
  Info,
  Monitor,
  Play,
  Smartphone,
  Sparkles,
  Star,
  Tag,
} from 'lucide-react';
import { getStatusLabel } from '../../data/catalog';
import type { GameRecord, GameViewMode } from '../../types/game';

interface GameCardProps {
  game: GameRecord;
  isFavorite: boolean;
  viewMode: GameViewMode;
  onToggleFavorite: (gameId: string, title: string) => void;
}

export function GameCard({ game, isFavorite, viewMode, onToggleFavorite }: GameCardProps) {
  const [imageError, setImageError] = useState(false);
  const showImage = Boolean(game.coverUrl) && !imageError;
  const isPlayable = game.status === 'published' && Boolean(game.launchUrl);
  const isList = viewMode === 'list';
  const primaryCategory = game.categories[0] ?? 'Game';

  const statusClasses =
    game.status === 'published'
      ? 'border-[#2ed573]/50 bg-[#2ed573]/15 text-[#2ed573]'
      : game.status === 'awaiting_url'
        ? 'border-[var(--accent)]/50 bg-[var(--accent)]/15 text-[var(--accent)]'
        : 'border-[var(--gold)]/50 bg-[var(--gold)]/15 text-[var(--gold)]';

  return (
    <article
      className={`glass-panel game-card-glow group relative overflow-hidden rounded-[20px] will-change-transform ${
        isFavorite ? 'game-card-glow--favorite' : ''
      } ${
        isList
          ? 'flex flex-col hover:-translate-y-0.5 hover:scale-[1.01] sm:flex-row'
          : 'flex flex-col hover:-translate-y-1.5 hover:scale-[1.03]'
      }`}
    >
      {/* Artwork / Fallback Container (3:2 Okay Arcade ratio in grid modes) */}
      <div
        className={`relative overflow-hidden ${
          isList ? 'aspect-[16/9] shrink-0 sm:aspect-[3/2] sm:w-56' : 'aspect-[3/2] w-full'
        }`}
        style={{ background: game.accentGradient }}
      >
        {showImage ? (
          <img
            src={game.coverUrl ?? undefined}
            alt={`${game.title} cover artwork`}
            loading="lazy"
            onError={() => setImageError(true)}
            className="h-full w-full object-cover transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center p-4 text-center text-white">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-black/25 backdrop-blur-sm transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-110">
              <Gamepad2 className="h-7 w-7" aria-hidden="true" />
            </div>
            <span className="mt-2.5 text-xs font-semibold tracking-wider text-white/90 uppercase">
              {primaryCategory}
            </span>
          </div>
        )}

        {/* Top-left badges */}
        <div className="absolute top-3 left-3 flex flex-wrap gap-1.5">
          {game.featured && (
            <span className="inline-flex items-center gap-1 rounded-full bg-black/60 px-2.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm">
              <Sparkles className="h-3 w-3 text-[var(--gold)]" aria-hidden="true" />
              Featured
            </span>
          )}
          {game.isNew && (
            <span className="rounded-full bg-[var(--pink)] px-2.5 py-0.5 text-[11px] font-semibold text-white">
              New
            </span>
          )}
        </div>

        {/* Always-accessible Favorite button (no hover-only essential action & no collision!) */}
        <button
          type="button"
          onClick={() => onToggleFavorite(game.id, game.title)}
          aria-pressed={isFavorite}
          aria-label={
            isFavorite ? `Remove ${game.title} from favorites` : `Add ${game.title} to favorites`
          }
          className={`absolute top-3 right-3 flex h-9 w-9 items-center justify-center rounded-full border transition hover:scale-110 ${
            isFavorite
              ? 'border-[var(--gold)] bg-black/75 text-[var(--gold)]'
              : 'border-white/25 bg-black/55 text-white hover:border-[var(--gold)] hover:text-[var(--gold)]'
          }`}
        >
          <Star className={`h-4 w-4 ${isFavorite ? 'fill-current' : ''}`} aria-hidden="true" />
        </button>
      </div>

      {/* Content */}
      <div className="flex flex-1 flex-col justify-between p-4 sm:p-5">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)]">
              <Tag className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
              {primaryCategory}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusClasses}`}
            >
              {game.status !== 'published' && <Clock className="h-3 w-3" aria-hidden="true" />}
              {getStatusLabel(game.status)}
            </span>
          </div>

          <h3 className="mt-2.5 line-clamp-1 text-lg font-bold text-[var(--text-main)]">
            {game.title}
          </h3>
          <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)] sm:text-sm">
            {game.shortDescription}
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)]">
            {game.supportsDesktop && (
              <span className="inline-flex items-center gap-1">
                <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                Desktop
              </span>
            )}
            {game.supportsMobile && (
              <span className="inline-flex items-center gap-1">
                <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                Mobile
              </span>
            )}
            {typeof game.rating === 'number' && (
              <span className="inline-flex items-center gap-1 text-[var(--gold)]">
                <Star className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                {game.rating.toFixed(1)}
              </span>
            )}
          </div>
        </div>

        {/* Always-visible actions (keyboard & mobile accessible) */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--glass-border)] pt-3.5">
          {isPlayable ? (
            <Link
              to={`/play/${game.slug}`}
              className="btn-gradient inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold transition hover:-translate-y-0.5 sm:text-sm"
            >
              <Play className="h-4 w-4 fill-current" aria-hidden="true" />
              Play Now
            </Link>
          ) : (
            <Link
              to={`/games/${game.slug}`}
              className="btn-gradient inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold transition hover:-translate-y-0.5 sm:text-sm"
            >
              <Info className="h-4 w-4" aria-hidden="true" />
              View Details
            </Link>
          )}
          {isPlayable && (
            <Link
              to={`/games/${game.slug}`}
              className="glass-panel inline-flex items-center justify-center rounded-xl px-3.5 py-2.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] sm:text-sm"
            >
              Details
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}
