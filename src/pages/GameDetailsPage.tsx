import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Clock,
  Gamepad2,
  Monitor,
  Play,
  Smartphone,
  Sparkles,
  Star,
  Tag,
} from 'lucide-react';
import { GameReviewsSection } from '../components/community/GameReviewsSection';
import { GameCard } from '../components/games/GameCard';
import { getGameBySlug, getRelatedGames, getStatusLabel, SLAYER_CATALOG } from '../data/catalog';
import { useFavorites } from '../hooks/useFavorites';

export function GameDetailsPage() {
  const { slug = '' } = useParams<{ slug: string }>();
  const [imageError, setImageError] = useState(false);
  const { isFavorite, toggleFavorite } = useFavorites();

  const game = getGameBySlug(slug, SLAYER_CATALOG);

  if (!game) {
    return (
      <section className="mx-auto max-w-2xl px-4 py-20 text-center sm:px-6">
        <div className="glass-panel rounded-3xl p-10">
          <Gamepad2 className="mx-auto h-12 w-12 text-[var(--accent)]" aria-hidden="true" />
          <h1 className="mt-4 text-2xl font-black text-[var(--text-main)]">Game Not Found</h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            No approved Slayer Studios catalog record matches &ldquo;{slug}&rdquo;.
          </p>
          <Link
            to="/explore"
            className="btn-gradient mt-6 inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to Explore
          </Link>
        </div>
      </section>
    );
  }

  const favorite = isFavorite(game.id);
  const isPlayable = game.status === 'published' && Boolean(game.launchUrl);
  const related = getRelatedGames(game, SLAYER_CATALOG, 3);
  const showImage = Boolean(game.coverUrl) && !imageError;

  return (
    <article className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
      <Link
        to="/explore"
        className="mb-6 inline-flex items-center gap-2 text-sm font-medium text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to Explore
      </Link>

      {/* Hero Banner */}
      <div className="glass-panel overflow-hidden rounded-3xl">
        <div
          className="relative flex min-h-[240px] flex-col justify-end p-6 sm:min-h-[300px] sm:p-10"
          style={{ background: game.accentGradient }}
        >
          {showImage && (
            <img
              src={game.coverUrl ?? undefined}
              alt={`${game.title} banner`}
              onError={() => setImageError(true)}
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/45 to-black/15"
          />

          <div className="relative z-10 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-white/30 bg-black/50 px-3 py-1 text-xs font-semibold text-white backdrop-blur-sm">
              {game.status !== 'published' && <Clock className="h-3.5 w-3.5" aria-hidden="true" />}
              {getStatusLabel(game.status)}
            </span>
            {game.featured && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--gold)]/90 px-3 py-1 text-xs font-bold text-[#0b0b12]">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Featured
              </span>
            )}
            {game.isNew && (
              <span className="rounded-full bg-[var(--pink)] px-3 py-1 text-xs font-bold text-white">
                New
              </span>
            )}
          </div>

          <h1 className="relative z-10 mt-3 text-3xl font-black text-white sm:text-5xl">
            {game.title}
          </h1>
          <p className="relative z-10 mt-2 max-w-2xl text-sm leading-relaxed text-white/90 sm:text-base">
            {game.shortDescription}
          </p>

          <div className="relative z-10 mt-6 flex flex-wrap items-center gap-3">
            {isPlayable ? (
              <Link
                to={`/play/${game.slug}`}
                className="btn-gradient inline-flex items-center gap-2 rounded-full px-7 py-3 text-sm font-semibold transition hover:-translate-y-0.5"
              >
                <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                Play Now
              </Link>
            ) : (
              <span className="inline-flex items-center gap-2 rounded-full border border-white/30 bg-black/55 px-6 py-3 text-sm font-semibold text-white backdrop-blur-sm">
                <Clock className="h-4 w-4 text-[var(--gold)]" aria-hidden="true" />
                {game.status === 'draft'
                  ? 'In Draft — Build Not Published'
                  : 'Awaiting Approved Build URL (M2)'}
              </span>
            )}

            <button
              type="button"
              aria-pressed={favorite}
              onClick={() => toggleFavorite(game.id, game.title)}
              className={`inline-flex items-center gap-2 rounded-full border px-5 py-3 text-sm font-semibold backdrop-blur-sm transition ${
                favorite
                  ? 'border-[var(--gold)] bg-black/70 text-[var(--gold)]'
                  : 'border-white/35 bg-black/45 text-white hover:border-[var(--gold)] hover:text-[var(--gold)]'
              }`}
            >
              <Star className={`h-4 w-4 ${favorite ? 'fill-current' : ''}`} aria-hidden="true" />
              {favorite ? 'Favorited' : 'Add to Favorites'}
            </button>
          </div>
        </div>

        {/* Metadata & Description Body */}
        <div className="grid grid-cols-1 gap-8 p-6 sm:p-8 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <section>
              <h2 className="border-b border-[var(--glass-border)] pb-2 text-lg font-bold text-[var(--accent)]">
                About This Game
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)] sm:text-base">
                {game.description}
              </p>
            </section>

            <section>
              <h2 className="border-b border-[var(--glass-border)] pb-2 text-lg font-bold text-[var(--accent)]">
                Build Integration Status
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">
                Only verified features from the approved Slayer Studios game build will be listed
                here (controls, instructions, achievements, cloud saves, and leaderboards). No
                unverified capabilities or placeholder screenshots are displayed.
              </p>
            </section>
          </div>

          <aside className="space-y-5">
            <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] p-5">
              <h2 className="text-sm font-bold tracking-wider text-[var(--text-main)] uppercase">
                Details
              </h2>
              <dl className="mt-4 space-y-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--text-secondary)]">Status</dt>
                  <dd className="font-semibold text-[var(--text-main)]">
                    {getStatusLabel(game.status)}
                  </dd>
                </div>
                {game.version && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[var(--text-secondary)]">Version</dt>
                    <dd className="font-semibold text-[var(--text-main)]">{game.version}</dd>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--text-secondary)]">Platforms</dt>
                  <dd className="flex items-center gap-2 font-medium text-[var(--text-main)]">
                    {game.supportsDesktop && (
                      <span className="inline-flex items-center gap-1 text-xs">
                        <Monitor className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                        Desktop
                      </span>
                    )}
                    {game.supportsMobile && (
                      <span className="inline-flex items-center gap-1 text-xs">
                        <Smartphone className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                        Mobile
                      </span>
                    )}
                  </dd>
                </div>
                {typeof game.rating === 'number' && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[var(--text-secondary)]">Rating</dt>
                    <dd className="inline-flex items-center gap-1 font-semibold text-[var(--gold)]">
                      <Star className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      {game.rating.toFixed(1)}
                    </dd>
                  </div>
                )}
              </dl>
            </div>

            <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] p-5">
              <h2 className="text-sm font-bold tracking-wider text-[var(--text-main)] uppercase">
                Categories
              </h2>
              <div className="mt-3 flex flex-wrap gap-2">
                {game.categories.map((category) => (
                  <Link
                    key={category}
                    to={`/explore?cat=${encodeURIComponent(category)}`}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 py-1 text-xs font-medium text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                  >
                    <Tag className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                    {category}
                  </Link>
                ))}
              </div>

              <h3 className="mt-5 text-xs font-bold tracking-wider text-[var(--text-secondary)] uppercase">
                Tags
              </h3>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {game.tags.map((tag) => (
                  <Link
                    key={tag}
                    to={`/explore?q=${encodeURIComponent(tag)}`}
                    className="rounded-lg bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                  >
                    #{tag}
                  </Link>
                ))}
              </div>
            </div>
          </aside>
        </div>
      </div>

      {/* Verified Player Ratings & Reviews */}
      <GameReviewsSection gameId={game.id} gameTitle={game.title} />

      {/* Related Games */}
      {related.length > 0 && (
        <section className="mt-12">
          <h2 className="mb-5 text-2xl font-bold text-[var(--text-main)]">Related Titles</h2>
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {related.map((item) => (
              <GameCard
                key={item.id}
                game={item}
                isFavorite={isFavorite(item.id)}
                viewMode="grid"
                onToggleFavorite={toggleFavorite}
              />
            ))}
          </div>
        </section>
      )}
    </article>
  );
}
