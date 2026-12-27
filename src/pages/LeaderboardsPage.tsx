import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Award,
  Calendar,
  Compass,
  Loader2,
  ShieldCheck,
  Trophy,
  User,
} from 'lucide-react';
import { SLAYER_CATALOG } from '../data/catalog';
import {
  getCurrentPeriodKeys,
  getLeaderboardScopeLabel,
  rankLeaderboardEntries,
} from '../services/competition/competitionEngine';
import {
  fetchActiveLeaderboards,
  fetchVerifiedLeaderboardEntries,
} from '../services/competition/competitionService';
import type {
  LeaderboardDefinition,
  LeaderboardScope,
  RankedLeaderboardEntry,
} from '../types/competition';

const SCOPES: readonly LeaderboardScope[] = ['global', 'game', 'weekly', 'monthly', 'event'];

function formatDate(ts: { toDate?: () => Date } | null | undefined): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Verified';
  try {
    return ts.toDate().toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return 'Verified';
  }
}

export function LeaderboardsPage() {
  const [scope, setScope] = useState<LeaderboardScope>('global');
  const [selectedGameId, setSelectedGameId] = useState<string>(SLAYER_CATALOG[0]?.id ?? '');
  const [boards, setBoards] = useState<LeaderboardDefinition[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  const [entries, setEntries] = useState<RankedLeaderboardEntry[]>([]);
  const [loadingBoards, setLoadingBoards] = useState(true);
  const [loadingEntries, setLoadingEntries] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const periodKeys = useMemo(() => getCurrentPeriodKeys(), []);

  useEffect(() => {
    let active = true;
    setLoadingBoards(true);
    setLoadError(null);

    fetchActiveLeaderboards()
      .then((rows) => {
        if (!active) return;
        setBoards(rows);
      })
      .catch(() => {
        if (!active) return;
        setLoadError('Leaderboards could not be loaded right now.');
      })
      .finally(() => {
        if (active) setLoadingBoards(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const scopedBoards = useMemo(() => {
    return boards.filter((board) => {
      if (board.scope !== scope) return false;
      if (scope === 'game' && selectedGameId && board.gameId !== selectedGameId) return false;
      return true;
    });
  }, [boards, scope, selectedGameId]);

  const activeBoard = useMemo(() => {
    if (selectedBoardId) {
      const match = scopedBoards.find((b) => b.id === selectedBoardId);
      if (match) return match;
    }
    return scopedBoards[0] ?? null;
  }, [scopedBoards, selectedBoardId]);

  useEffect(() => {
    if (!activeBoard) {
      setEntries([]);
      setLoadingEntries(false);
      return;
    }

    let active = true;
    setLoadingEntries(true);
    fetchVerifiedLeaderboardEntries(activeBoard.id)
      .then((rows) => {
        if (!active) return;
        setEntries(rankLeaderboardEntries(rows, activeBoard.sortDirection));
      })
      .catch(() => {
        if (!active) return;
        setEntries([]);
        setLoadError('Verified scores for this board could not be loaded right now.');
      })
      .finally(() => {
        if (active) setLoadingEntries(false);
      });

    return () => {
      active = false;
    };
  }, [activeBoard]);

  const activePeriodLabel =
    scope === 'weekly'
      ? `Current UTC Week: ${periodKeys.weekly}`
      : scope === 'monthly'
        ? `Current UTC Month: ${periodKeys.monthly}`
        : null;

  return (
    <section className="mx-auto max-w-6xl space-y-8 px-4 py-10 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold tracking-[0.18em] text-[var(--accent)] uppercase">
            Competition
          </p>
          <h1 className="mt-1 flex items-center gap-2.5 text-3xl font-black text-[var(--text-main)] sm:text-4xl">
            <Trophy className="h-8 w-8 text-[var(--accent)]" aria-hidden="true" />
            <span>Leaderboards</span>
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-[var(--text-secondary)]">
            Global, per-game, weekly, monthly, and event rankings. Only verified scores accepted by
            a trusted backend are displayed here.
          </p>
        </div>

        <div className="glass-panel inline-flex items-center gap-2 self-start rounded-full px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] sm:self-auto">
          <ShieldCheck className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <span>Client score writes blocked</span>
        </div>
      </header>

      {/* Scope Tabs */}
      <div className="glass-panel flex flex-col gap-4 rounded-2xl p-4 sm:flex-row sm:items-center sm:justify-between">
        <div role="tablist" aria-label="Leaderboard scope" className="flex flex-wrap gap-2">
          {SCOPES.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={scope === item}
              onClick={() => {
                setScope(item);
                setSelectedBoardId(null);
              }}
              className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                scope === item
                  ? 'btn-gradient'
                  : 'border border-[var(--glass-border)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-main)]'
              }`}
            >
              {getLeaderboardScopeLabel(item)}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {scope === 'game' && (
            <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
              <span>Game</span>
              <select
                value={selectedGameId}
                onChange={(event) => {
                  setSelectedGameId(event.target.value);
                  setSelectedBoardId(null);
                }}
                className="rounded-lg border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-main)] focus:border-[var(--accent)] focus:outline-none"
              >
                {SLAYER_CATALOG.map((game) => (
                  <option key={game.id} value={game.id}>
                    {game.title}
                  </option>
                ))}
              </select>
            </label>
          )}

          {scopedBoards.length > 1 && (
            <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
              <span>Board</span>
              <select
                value={activeBoard?.id ?? ''}
                onChange={(event) => setSelectedBoardId(event.target.value)}
                className="rounded-lg border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-main)] focus:border-[var(--accent)] focus:outline-none"
              >
                {scopedBoards.map((board) => (
                  <option key={board.id} value={board.id}>
                    {board.title}
                  </option>
                ))}
              </select>
            </label>
          )}

          {activePeriodLabel && (
            <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
              <Calendar className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
              <span>{activePeriodLabel}</span>
            </span>
          )}
        </div>
      </div>

      {loadError && (
        <p
          role="status"
          className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
        >
          {loadError}
        </p>
      )}

      {/* Results Area */}
      {loadingBoards || loadingEntries ? (
        <div className="glass-panel flex items-center justify-center rounded-3xl p-16">
          <Loader2
            className="h-7 w-7 animate-spin text-[var(--accent)]"
            aria-label="Loading leaderboards"
          />
        </div>
      ) : activeBoard && entries.length > 0 ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xl font-bold text-[var(--text-main)]">{activeBoard.title}</h2>
              <p className="text-xs text-[var(--text-secondary)]">{activeBoard.description}</p>
            </div>
            <span className="text-xs font-semibold text-[var(--text-secondary)]">
              {entries.length} verified {entries.length === 1 ? 'entry' : 'entries'}
            </span>
          </div>

          <div className="glass-panel overflow-x-auto rounded-2xl">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead className="border-b border-[var(--glass-border)] text-xs tracking-wider text-[var(--text-secondary)] uppercase">
                <tr>
                  <th className="px-5 py-3.5">Rank</th>
                  <th className="px-5 py-3.5">Player</th>
                  <th className="px-5 py-3.5">Score</th>
                  <th className="px-5 py-3.5">Recorded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--glass-border)]">
                {entries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-[var(--surface-elevated)]/60">
                    <td className="px-5 py-3.5 font-black text-[var(--accent)]">#{entry.rank}</td>
                    <td className="px-5 py-3.5">
                      <Link
                        to={`/players/${entry.userId}`}
                        className="inline-flex items-center gap-2.5 font-semibold text-[var(--text-main)] hover:text-[var(--accent)]"
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--glass-border)] bg-[var(--surface-elevated)]">
                          {entry.avatarUrl ? (
                            <img
                              src={entry.avatarUrl}
                              alt={`${entry.displayName} avatar`}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <User className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
                          )}
                        </span>
                        <span>{entry.displayName}</span>
                      </Link>
                    </td>
                    <td className="px-5 py-3.5 font-bold text-[var(--text-main)]">
                      {entry.score.toLocaleString()}
                    </td>
                    <td className="px-5 py-3.5 text-xs text-[var(--text-secondary)]">
                      {formatDate(entry.achievedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="glass-panel rounded-3xl p-10 text-center sm:p-12">
          <Trophy className="mx-auto h-11 w-11 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="mt-4 text-xl font-black text-[var(--text-main)]">
            No verified {getLeaderboardScopeLabel(scope).toLowerCase()} scores yet
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm text-[var(--text-secondary)]">
            Slayer Arcade never displays fabricated players or unverified client scores. Rankings
            will populate automatically once playable Slayer Studios builds are connected and
            verified scores are published by the backend.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              to="/explore"
              className="btn-gradient inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold"
            >
              <Compass className="h-4 w-4" aria-hidden="true" />
              Explore Catalog
            </Link>
            <Link
              to="/achievements"
              className="glass-panel inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold text-[var(--text-main)] hover:border-[var(--accent)]"
            >
              <Award className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              View Achievements
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}
