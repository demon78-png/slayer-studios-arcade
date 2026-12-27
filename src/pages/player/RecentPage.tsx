import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, Loader2, Play, Trash2 } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { getStatusLabel, SLAYER_CATALOG } from '../../data/catalog';
import {
  fetchUserPlayHistory,
  removeUserHistoryEntry,
} from '../../services/player/playerService';
import type { PlayHistoryRecord } from '../../types/auth';

function formatTimestamp(record: PlayHistoryRecord): string {
  const ts = record.lastPlayedAt;
  if (!ts || typeof ts.toDate !== 'function') {
    return 'Just now';
  }
  return ts.toDate().toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function RecentPage() {
  const { user, authReady } = useAuth();
  const { showToast } = useToast();

  const [history, setHistory] = useState<PlayHistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const uid = user?.uid ?? null;

  useEffect(() => {
    if (!authReady || !uid) return;
    let active = true;
    setLoading(true);
    fetchUserPlayHistory(uid)
      .then((rows) => {
        if (active) setHistory(rows);
      })
      .catch(() => {
        if (active) showToast('Could not load play history.', 'error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authReady, showToast, uid]);

  const gameMap = useMemo(
    () => new Map(SLAYER_CATALOG.map((game) => [game.id, game])),
    [],
  );

  const rows = useMemo(
    () =>
      history
        .map((record) => ({ record, game: gameMap.get(record.gameId) }))
        .filter((item): item is { record: PlayHistoryRecord; game: NonNullable<typeof item.game> } =>
          Boolean(item.game),
        ),
    [gameMap, history],
  );

  const handleRemove = async (gameId: string, title: string) => {
    if (!uid) return;
    setRemovingId(gameId);
    try {
      await removeUserHistoryEntry(uid, gameId);
      setHistory((prev) => prev.filter((item) => item.gameId !== gameId));
      showToast(`Removed ${title} from your play history.`, 'info');
    } catch {
      showToast('Could not remove history entry.', 'error');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-2xl font-black text-[var(--text-main)] sm:text-3xl">
          <Clock className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />
          <span>Recently Played</span>
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Session-deduplicated play history for titles you have opened while signed in.
        </p>
      </div>

      {loading ? (
        <div className="glass-panel flex items-center justify-center rounded-2xl p-12">
          <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" aria-label="Loading history" />
        </div>
      ) : rows.length > 0 ? (
        <div className="space-y-3">
          {rows.map(({ record, game }) => {
            const playable = game.status === 'published' && Boolean(game.launchUrl);
            return (
              <div
                key={game.id}
                className="glass-panel flex flex-col gap-4 rounded-2xl p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/games/${game.slug}`}
                      className="text-base font-bold text-[var(--text-main)] hover:text-[var(--accent)]"
                    >
                      {game.title}
                    </Link>
                    <span className="rounded-lg bg-[var(--glass-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                      {getStatusLabel(game.status)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    Last played: {formatTimestamp(record)} &middot; {record.playCount}{' '}
                    {record.playCount === 1 ? 'session' : 'sessions'}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Link
                    to={playable ? `/play/${game.slug}` : `/games/${game.slug}`}
                    className="btn-gradient inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    {playable ? 'Play Again' : 'View Details'}
                  </Link>
                  <button
                    type="button"
                    disabled={removingId === game.id}
                    aria-label={`Remove ${game.title} from history`}
                    onClick={() => handleRemove(game.id, game.title)}
                    className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--glass-border)] text-[var(--text-secondary)] transition hover:border-red-400 hover:text-red-400 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="glass-panel rounded-3xl p-10 text-center">
          <Clock className="mx-auto h-10 w-10 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="mt-3 text-lg font-bold text-[var(--text-main)]">No play history yet</h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-[var(--text-secondary)]">
            History entries are recorded automatically when you launch an approved playable build.
          </p>
          <Link
            to="/explore"
            className="btn-gradient mt-5 inline-flex items-center rounded-full px-5 py-2.5 text-sm font-semibold"
          >
            Browse Catalog
          </Link>
        </div>
      )}
    </div>
  );
}
