import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Bell,
  Clock,
  Compass,
  Gamepad2,
  Heart,
  Loader2,
  Settings,
  Sparkles,
  User,
} from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { GameCard } from '../../components/games/GameCard';
import { XpProgressCard } from '../../components/progression/XpProgressCard';
import { STARTER_ACHIEVEMENTS } from '../../data/achievements';
import { getStatusLabel, SLAYER_CATALOG } from '../../data/catalog';
import { useFavorites } from '../../hooks/useFavorites';
import {
  fetchUserNotifications,
  fetchUserPlayHistory,
} from '../../services/player/playerService';
import { buildRecommendations } from '../../services/player/recommendations';
import { fetchPlayerProgression } from '../../services/progression/progressionService';
import type { NotificationRecord, PlayHistoryRecord } from '../../types/auth';
import type { PlayerProgressionSummary } from '../../types/progression';

export function DashboardPage() {
  const { user, profile, authReady } = useAuth();
  const { favoriteIds, isFavorite, toggleFavorite, loading: favLoading } = useFavorites();

  const [history, setHistory] = useState<PlayHistoryRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [progression, setProgression] = useState<PlayerProgressionSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const uid = user?.uid ?? null;
  const displayName = profile?.displayName ?? user?.displayName ?? 'Player';
  const personalizationOptIn = profile?.personalizationOptIn ?? false;

  useEffect(() => {
    if (!authReady || !uid) {
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(null);

    Promise.all([
      fetchUserPlayHistory(uid),
      fetchUserNotifications(uid),
      fetchPlayerProgression(uid),
    ])
      .then(([historyRows, notificationRows, progSummary]) => {
        if (!active) return;
        setHistory(historyRows);
        setNotifications(notificationRows);
        setProgression(progSummary);
      })
      .catch(() => {
        if (!active) return;
        setLoadError('Some account activity could not be loaded right now.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [authReady, uid]);

  const gameMap = useMemo(
    () => new Map(SLAYER_CATALOG.map((game) => [game.id, game])),
    [],
  );

  const favoriteGames = useMemo(
    () =>
      favoriteIds
        .map((id) => gameMap.get(id))
        .filter((game): game is NonNullable<typeof game> => Boolean(game))
        .slice(0, 3),
    [favoriteIds, gameMap],
  );

  const recentGames = useMemo(
    () =>
      history
        .map((entry) => ({
          record: entry,
          game: gameMap.get(entry.gameId),
        }))
        .filter((item): item is { record: PlayHistoryRecord; game: NonNullable<typeof item.game> } =>
          Boolean(item.game),
        )
        .slice(0, 3),
    [gameMap, history],
  );

  const recommendations = useMemo(
    () =>
      buildRecommendations({
        catalog: SLAYER_CATALOG,
        favoriteIds,
        recentGameIds: history.map((h) => h.gameId),
        personalizationOptIn,
        limit: 3,
      }),
    [favoriteIds, history, personalizationOptIn],
  );

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications],
  );

  const stats = [
    { label: 'Saved Favorites', value: favLoading ? '—' : String(favoriteIds.length), icon: Heart, to: '/favorites' },
    { label: 'Played Titles', value: loading ? '—' : String(history.length), icon: Clock, to: '/recent' },
    { label: 'Unread Alerts', value: loading ? '—' : String(unreadCount), icon: Bell, to: '/notifications' },
    { label: 'Catalog Titles', value: String(SLAYER_CATALOG.length), icon: Gamepad2, to: '/explore' },
  ] as const;

  return (
    <div className="space-y-8">
      {/* Welcome Banner */}
      <section className="glass-panel rounded-3xl p-6 sm:p-8">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-bold tracking-[0.18em] text-[var(--accent)] uppercase">
              Player Dashboard
            </p>
            <h1 className="mt-1.5 text-2xl font-black tracking-tight text-[var(--text-main)] sm:text-3xl">
              Welcome back, <span className="gradient-text">{displayName}</span>
            </h1>
            <p className="mt-2 max-w-xl text-sm text-[var(--text-secondary)]">
              Track your saved titles, play history, verified XP, achievements, and studio
              notifications in one place.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <Link
              to="/explore"
              className="btn-gradient inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold"
            >
              <Compass className="h-4 w-4" aria-hidden="true" />
              Explore Games
            </Link>
            <Link
              to="/profile"
              className="glass-panel inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold text-[var(--text-main)] hover:border-[var(--accent)]"
            >
              <User className="h-4 w-4" aria-hidden="true" />
              Edit Profile
            </Link>
          </div>
        </div>

        {loadError && (
          <p
            role="status"
            className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
          >
            {loadError}
          </p>
        )}

        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
          {stats.map(({ label, value, icon: Icon, to }) => (
            <Link
              key={label}
              to={to}
              className="rounded-2xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] p-4 transition hover:border-[var(--accent)]"
            >
              <Icon className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
              <p className="mt-3 text-2xl font-black text-[var(--text-main)]">{value}</p>
              <p className="text-xs text-[var(--text-secondary)]">{label}</p>
            </Link>
          ))}
        </div>
      </section>

      {/* Verified Progression Summary */}
      <XpProgressCard
        progression={progression}
        totalDefinitions={STARTER_ACHIEVEMENTS.length}
        loading={loading}
        showLink
      />

      {/* Continue Playing */}
      <section>
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-xl font-bold text-[var(--text-main)]">
            <Clock className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
            <span>Continue Playing</span>
          </h2>
          <Link
            to="/recent"
            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
          >
            View all
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>

        {loading ? (
          <div className="glass-panel flex items-center justify-center rounded-2xl p-10">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" aria-label="Loading play history" />
          </div>
        ) : recentGames.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {recentGames.map(({ record, game }) => (
              <Link
                key={game.id}
                to={game.status === 'published' && game.launchUrl ? `/play/${game.slug}` : `/games/${game.slug}`}
                className="glass-panel flex flex-col justify-between rounded-2xl p-4 transition hover:border-[var(--accent)]"
              >
                <div>
                  <span className="text-xs font-semibold text-[var(--accent)]">
                    {getStatusLabel(game.status)}
                  </span>
                  <h3 className="mt-1 text-base font-bold text-[var(--text-main)]">{game.title}</h3>
                  <p className="mt-1 line-clamp-2 text-xs text-[var(--text-secondary)]">
                    {game.shortDescription}
                  </p>
                </div>
                <p className="mt-4 text-xs text-[var(--text-secondary)]">
                  {record.playCount} recorded {record.playCount === 1 ? 'session' : 'sessions'}
                </p>
              </Link>
            ))}
          </div>
        ) : (
          <div className="glass-panel rounded-2xl p-6 text-sm text-[var(--text-secondary)]">
            No recorded game sessions yet. When approved Slayer Studios builds are connected, every
            session you open will appear here automatically.
          </div>
        )}
      </section>

      {/* Saved Favorites */}
      <section>
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-xl font-bold text-[var(--text-main)]">
            <Heart className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
            <span>Your Favorites</span>
          </h2>
          <Link
            to="/favorites"
            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
          >
            Manage favorites
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>

        {favoriteGames.length > 0 ? (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {favoriteGames.map((game) => (
              <GameCard
                key={game.id}
                game={game}
                viewMode="grid"
                isFavorite={isFavorite(game.id)}
                onToggleFavorite={toggleFavorite}
              />
            ))}
          </div>
        ) : (
          <div className="glass-panel flex flex-col items-start justify-between gap-4 rounded-2xl p-6 sm:flex-row sm:items-center">
            <p className="text-sm text-[var(--text-secondary)]">
              You have not favorited any titles yet. Star a game anywhere in the catalog to save it
              to your account.
            </p>
            <Link
              to="/explore"
              className="rounded-full border border-[var(--glass-border)] px-4 py-2 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              Browse Catalog
            </Link>
          </div>
        )}
      </section>

      {/* Deterministic Recommendations */}
      <section>
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-xl font-bold text-[var(--text-main)]">
              <Sparkles className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
              <span>{personalizationOptIn ? 'Recommended for You' : 'Studio Spotlight'}</span>
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {personalizationOptIn
                ? 'Deterministic picks matched to your favorites and recent sessions.'
                : 'Personalization is currently turned off. Showing non-personalized catalog picks.'}
            </p>
          </div>
          <Link
            to="/settings"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)] hover:underline"
          >
            <Settings className="h-3.5 w-3.5" aria-hidden="true" />
            {personalizationOptIn ? 'Manage preferences' : 'Enable personalization'}
          </Link>
        </div>

        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {recommendations.map(({ game, reason }) => (
            <div key={game.id} className="space-y-2">
              <p className="text-xs font-semibold text-[var(--accent)]">{reason}</p>
              <GameCard
                game={game}
                viewMode="grid"
                isFavorite={isFavorite(game.id)}
                onToggleFavorite={toggleFavorite}
              />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
