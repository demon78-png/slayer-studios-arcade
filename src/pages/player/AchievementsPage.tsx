import { useEffect, useMemo, useState } from 'react';
import {
  Award,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  Search,
  ShieldCheck,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { XpProgressCard } from '../../components/progression/XpProgressCard';
import {
  getAchievementCategoryLabel,
  getAchievementRarityLabel,
} from '../../data/achievements';
import {
  fetchAchievementDefinitions,
  fetchPlayerProgression,
  fetchUnlockedAchievements,
  fetchXpLedger,
} from '../../services/progression/progressionService';
import type {
  AchievementCategory,
  AchievementDefinition,
  AchievementRarity,
  AchievementUnlockRecord,
  PlayerProgressionSummary,
  XpLedgerEntry,
} from '../../types/progression';

type StatusFilter = 'all' | 'unlocked' | 'locked';

const RARITY_STYLES: Record<AchievementRarity, string> = {
  common: 'border-slate-500/30 bg-slate-500/10 text-slate-300',
  rare: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300',
  epic: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
  legendary: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
};

function formatTimestamp(ts: { toDate?: () => Date } | null | undefined): string {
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

export function AchievementsPage() {
  const { user, authReady } = useAuth();
  const uid = user?.uid ?? null;

  const [definitions, setDefinitions] = useState<AchievementDefinition[]>([]);
  const [unlocks, setUnlocks] = useState<AchievementUnlockRecord[]>([]);
  const [progression, setProgression] = useState<PlayerProgressionSummary | null>(null);
  const [ledger, setLedger] = useState<XpLedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | AchievementCategory>('all');
  const [rarityFilter, setRarityFilter] = useState<'all' | AchievementRarity>('all');
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (!authReady || !uid) return;
    let active = true;
    setLoading(true);
    setLoadError(null);

    Promise.all([
      fetchAchievementDefinitions(),
      fetchPlayerProgression(uid),
      fetchUnlockedAchievements(uid),
      fetchXpLedger(uid),
    ])
      .then(([defRows, progSummary, unlockRows, ledgerRows]) => {
        if (!active) return;
        setDefinitions(defRows);
        setProgression(progSummary);
        setUnlocks(unlockRows);
        setLedger(ledgerRows);
      })
      .catch(() => {
        if (!active) return;
        setLoadError('Some progression records could not be loaded right now.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [authReady, uid]);

  const unlockMap = useMemo(
    () => new Map(unlocks.map((item) => [item.achievementId, item])),
    [unlocks],
  );

  const filteredDefinitions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return definitions.filter((def) => {
      const unlocked = unlockMap.has(def.id);
      if (statusFilter === 'unlocked' && !unlocked) return false;
      if (statusFilter === 'locked' && unlocked) return false;
      if (categoryFilter !== 'all' && def.category !== categoryFilter) return false;
      if (rarityFilter !== 'all' && def.rarity !== rarityFilter) return false;
      if (q) {
        const hay = `${def.title} ${def.description} ${def.category} ${def.rarity}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [categoryFilter, definitions, rarityFilter, search, statusFilter, unlockMap]);

  const totalPossibleXp = useMemo(
    () => definitions.reduce((sum, def) => sum + def.xpReward, 0),
    [definitions],
  );

  const hasStarterCatalogOnly = useMemo(
    () => definitions.length > 0 && definitions.every((d) => d.source === 'starter_catalog'),
    [definitions],
  );

  const hasActiveFilters =
    statusFilter !== 'all' ||
    categoryFilter !== 'all' ||
    rarityFilter !== 'all' ||
    search.trim().length > 0;

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold tracking-[0.18em] text-[var(--accent)] uppercase">
            Progression
          </p>
          <h1 className="mt-1 flex items-center gap-2.5 text-2xl font-black text-[var(--text-main)] sm:text-3xl">
            <Award className="h-7 w-7 text-[var(--accent)]" aria-hidden="true" />
            <span>Achievements &amp; XP</span>
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-[var(--text-secondary)]">
            Every achievement unlocks at most once through a deterministic event key and is logged
            in your immutable XP history.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 text-xs text-[var(--text-secondary)]">
          <span className="glass-panel inline-flex items-center gap-1.5 rounded-full px-3 py-1.5">
            <Trophy className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
            <span>
              {loading ? '—' : unlocks.length} / {definitions.length} Unlocked
            </span>
          </span>
          <span className="glass-panel inline-flex items-center gap-1.5 rounded-full px-3 py-1.5">
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
            <span>{totalPossibleXp.toLocaleString()} XP Available</span>
          </span>
        </div>
      </header>

      {loadError && (
        <p
          role="status"
          className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
        >
          {loadError}
        </p>
      )}

      <XpProgressCard
        progression={progression}
        totalDefinitions={definitions.length}
        loading={loading}
      />

      {!loading && hasStarterCatalogOnly && (
        <div className="glass-panel flex items-start gap-3 rounded-2xl border border-[var(--accent)]/25 p-4 text-xs text-[var(--text-secondary)]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <p>
            Showing official Slayer Studios starter achievement definitions. All entries start
            locked with <strong className="text-[var(--text-main)]">0 XP</strong> until verified
            server-side unlock events are issued — client browsers cannot self-award XP or unlocks.
          </p>
        </div>
      )}

      {/* Filters */}
      <section aria-label="Achievement filters" className="glass-panel space-y-4 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div role="tablist" aria-label="Achievement status" className="flex flex-wrap gap-2">
            {(
              [
                { id: 'all', label: `All (${definitions.length})` },
                { id: 'unlocked', label: `Unlocked (${unlocks.length})` },
                { id: 'locked', label: `Locked (${Math.max(0, definitions.length - unlocks.length)})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={statusFilter === tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                  statusFilter === tab.id
                    ? 'btn-gradient'
                    : 'border border-[var(--glass-border)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-main)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:max-w-xs">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 z-10 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search achievements..."
              aria-label="Search achievements"
              className="w-full rounded-full border border-[var(--glass-border)] bg-[var(--surface-elevated)] py-2 pr-9 pl-9 text-xs text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear achievement search"
                className="absolute top-1/2 right-2.5 z-10 -translate-y-1/2 rounded-full p-1 text-[var(--text-secondary)] hover:text-[var(--text-main)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <span>Category</span>
            <select
              value={categoryFilter}
              onChange={(event) =>
                setCategoryFilter(event.target.value as 'all' | AchievementCategory)
              }
              className="rounded-lg border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-main)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="all">All Categories</option>
              <option value="platform">Platform</option>
              <option value="gameplay">Gameplay</option>
              <option value="collection">Collection</option>
              <option value="social">Social</option>
              <option value="event">Event</option>
            </select>
          </label>

          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <span>Rarity</span>
            <select
              value={rarityFilter}
              onChange={(event) => setRarityFilter(event.target.value as 'all' | AchievementRarity)}
              className="rounded-lg border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-main)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="all">All Rarities</option>
              <option value="common">Common</option>
              <option value="rare">Rare</option>
              <option value="epic">Epic</option>
              <option value="legendary">Legendary</option>
            </select>
          </label>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter('all');
                setCategoryFilter('all');
                setRarityFilter('all');
                setSearch('');
              }}
              className="text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              Reset filters
            </button>
          )}
        </div>
      </section>

      {/* Achievement Grid */}
      {loading ? (
        <div className="glass-panel flex items-center justify-center rounded-3xl p-12">
          <Loader2
            className="h-6 w-6 animate-spin text-[var(--accent)]"
            aria-label="Loading achievements"
          />
        </div>
      ) : filteredDefinitions.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredDefinitions.map((def) => {
            const unlock = unlockMap.get(def.id);
            const isUnlocked = Boolean(unlock);
            return (
              <article
                key={def.id}
                className={`glass-panel flex flex-col justify-between rounded-2xl p-5 transition ${
                  isUnlocked
                    ? 'border-[var(--accent)]/45'
                    : 'opacity-90 hover:border-[var(--glass-border)]'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
                        isUnlocked
                          ? 'border-[var(--accent)]/50 bg-[var(--accent)]/15 text-[var(--accent)]'
                          : 'border-[var(--glass-border)] bg-[var(--surface-elevated)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {isUnlocked ? (
                        <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                      ) : (
                        <Lock className="h-5 w-5" aria-hidden="true" />
                      )}
                    </div>

                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${RARITY_STYLES[def.rarity]}`}
                    >
                      {getAchievementRarityLabel(def.rarity)}
                    </span>
                  </div>

                  <h2 className="mt-4 text-base font-bold text-[var(--text-main)]">{def.title}</h2>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {def.description}
                  </p>
                </div>

                <div className="mt-5 flex items-center justify-between border-t border-[var(--glass-border)] pt-3 text-xs">
                  <span className="font-semibold text-[var(--text-secondary)]">
                    {getAchievementCategoryLabel(def.category)}
                  </span>

                  <div className="flex items-center gap-3">
                    <span className="font-bold text-[var(--accent)]">+{def.xpReward} XP</span>
                    <span className="text-[var(--text-secondary)]">
                      {isUnlocked ? formatTimestamp(unlock?.unlockedAt) : 'Locked'}
                    </span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="glass-panel rounded-2xl p-8 text-center">
          <Award className="mx-auto h-9 w-9 text-[var(--text-secondary)]" aria-hidden="true" />
          <p className="mt-3 text-sm font-semibold text-[var(--text-main)]">
            No achievements match these filters
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Try resetting your search or category filter to view all definitions.
          </p>
        </div>
      )}

      {/* Trusted XP Ledger */}
      <section aria-label="XP history">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-xl font-bold text-[var(--text-main)]">
            <Clock className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
            <span>XP History</span>
          </h2>
          <span className="text-xs text-[var(--text-secondary)]">Immutable Ledger</span>
        </div>

        {loading ? (
          <div className="glass-panel flex items-center justify-center rounded-2xl p-8">
            <Loader2
              className="h-5 w-5 animate-spin text-[var(--accent)]"
              aria-label="Loading XP history"
            />
          </div>
        ) : ledger.length > 0 ? (
          <div className="glass-panel divide-y divide-[var(--glass-border)] overflow-hidden rounded-2xl">
            {ledger.map((entry) => (
              <div
                key={entry.eventId}
                className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-sm"
              >
                <div>
                  <p className="font-semibold text-[var(--text-main)] capitalize">
                    {entry.source} · {entry.referenceId}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    {formatTimestamp(entry.createdAt)} · Event ID: {entry.eventId}
                  </p>
                </div>
                <span
                  className={`font-black ${
                    entry.amount >= 0 ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {entry.amount >= 0 ? `+${entry.amount}` : entry.amount} XP
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="glass-panel rounded-2xl p-6 text-sm text-[var(--text-secondary)]">
            No verified XP ledger entries recorded yet. When achievements, challenges, or launch
            events grant XP from the backend, each immutable event will appear here with its
            unique exact-once ID.
          </div>
        )}
      </section>
    </div>
  );
}
