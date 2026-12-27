import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Flame,
  Loader2,
  ShieldCheck,
  Sparkles,
  Target,
} from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import {
  getChallengeCadenceLabel,
  getChallengeCategoryLabel,
} from '../../data/challenges';
import {
  computeChallengeProgressPct,
  getCurrentPeriodKeys,
} from '../../services/competition/competitionEngine';
import {
  fetchActiveChallenges,
  fetchUserChallengeProgress,
} from '../../services/competition/competitionService';
import type {
  ChallengeCadence,
  ChallengeDefinition,
  ChallengeProgressRecord,
} from '../../types/competition';

type CadenceFilter = 'all' | ChallengeCadence;

const CADENCE_STYLES: Record<ChallengeCadence, string> = {
  daily: 'border-cyan-500/35 bg-cyan-500/10 text-cyan-300',
  weekly: 'border-violet-500/35 bg-violet-500/10 text-violet-300',
  seasonal: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
  event: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
};

export function ChallengesPage() {
  const { user, authReady } = useAuth();
  const uid = user?.uid ?? null;

  const [challenges, setChallenges] = useState<ChallengeDefinition[]>([]);
  const [progressRows, setProgressRows] = useState<ChallengeProgressRecord[]>([]);
  const [cadenceFilter, setCadenceFilter] = useState<CadenceFilter>('all');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const periodKeys = useMemo(() => getCurrentPeriodKeys(), []);

  useEffect(() => {
    if (!authReady || !uid) return;
    let active = true;
    setLoading(true);
    setLoadError(null);

    Promise.all([fetchActiveChallenges(), fetchUserChallengeProgress(uid)])
      .then(([defRows, progRows]) => {
        if (!active) return;
        setChallenges(defRows);
        setProgressRows(progRows);
      })
      .catch(() => {
        if (!active) return;
        setLoadError('Some challenge data could not be loaded right now.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [authReady, uid]);

  const progressMap = useMemo(
    () => new Map(progressRows.map((row) => [row.challengeId, row])),
    [progressRows],
  );

  const filteredChallenges = useMemo(() => {
    if (cadenceFilter === 'all') return challenges;
    return challenges.filter((item) => item.cadence === cadenceFilter);
  }, [cadenceFilter, challenges]);

  const completedCount = useMemo(
    () => progressRows.filter((row) => row.status === 'completed' || row.status === 'claimed').length,
    [progressRows],
  );

  const claimedCount = useMemo(
    () => progressRows.filter((row) => row.status === 'claimed').length,
    [progressRows],
  );

  const availableXp = useMemo(
    () => challenges.reduce((sum, item) => sum + item.xpReward, 0),
    [challenges],
  );

  const hasStarterCatalogOnly = useMemo(
    () => challenges.length > 0 && challenges.every((c) => c.source === 'starter_catalog'),
    [challenges],
  );

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold tracking-[0.18em] text-[var(--accent)] uppercase">
            Competition
          </p>
          <h1 className="mt-1 flex items-center gap-2.5 text-2xl font-black text-[var(--text-main)] sm:text-3xl">
            <Flame className="h-7 w-7 text-[var(--accent)]" aria-hidden="true" />
            <span>Challenges</span>
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-[var(--text-secondary)]">
            Daily, weekly, seasonal, and event goals tracked against deterministic UTC periods.
            Rewards are verified and granted exact-once from the backend.
          </p>
        </div>

        <div className="glass-panel inline-flex items-center gap-2 self-start rounded-full px-3.5 py-2 text-xs text-[var(--text-secondary)] sm:self-auto">
          <Calendar className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
          <span>{periodKeys.daily} · {periodKeys.weekly}</span>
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

      {/* KPI Summary */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
        {[
          { label: 'Active Challenges', value: loading ? '—' : String(challenges.length), icon: Target },
          { label: 'Completed', value: loading ? '—' : String(completedCount), icon: CheckCircle2 },
          { label: 'Rewards Claimed', value: loading ? '—' : String(claimedCount), icon: ShieldCheck },
          { label: 'Available XP', value: loading ? '—' : availableXp.toLocaleString(), icon: Sparkles },
        ].map(({ label, value, icon: Icon }) => (
          <div
            key={label}
            className="glass-panel rounded-2xl p-4"
          >
            <Icon className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
            <p className="mt-3 text-2xl font-black text-[var(--text-main)]">{value}</p>
            <p className="text-xs text-[var(--text-secondary)]">{label}</p>
          </div>
        ))}
      </div>

      {!loading && hasStarterCatalogOnly && (
        <div className="glass-panel flex items-start gap-3 rounded-2xl border border-[var(--accent)]/25 p-4 text-xs text-[var(--text-secondary)]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <p>
            Showing official Slayer Studios starter challenge templates. Progress starts at{' '}
            <strong className="text-[var(--text-main)]">0%</strong> and cannot be forged from the
            browser; live completion tracking activates once playable game builds and trusted
            backend validation are connected.
          </p>
        </div>
      )}

      {/* Cadence Filter */}
      <div
        role="tablist"
        aria-label="Filter challenges by cadence"
        className="glass-panel flex flex-wrap gap-2 rounded-2xl p-4"
      >
        {(
          [
            { id: 'all', label: `All (${challenges.length})` },
            { id: 'daily', label: 'Daily' },
            { id: 'weekly', label: 'Weekly' },
            { id: 'seasonal', label: 'Seasonal' },
            { id: 'event', label: 'Event' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={cadenceFilter === tab.id}
            onClick={() => setCadenceFilter(tab.id)}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
              cadenceFilter === tab.id
                ? 'btn-gradient'
                : 'border border-[var(--glass-border)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-main)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Challenge Cards */}
      {loading ? (
        <div className="glass-panel flex items-center justify-center rounded-3xl p-12">
          <Loader2
            className="h-6 w-6 animate-spin text-[var(--accent)]"
            aria-label="Loading challenges"
          />
        </div>
      ) : filteredChallenges.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {filteredChallenges.map((def) => {
            const prog = progressMap.get(def.id);
            const currentCount = prog?.currentCount ?? 0;
            const targetCount = prog?.targetCount ?? def.targetCount;
            const pct = computeChallengeProgressPct(currentCount, targetCount);
            const status = prog?.status ?? 'in_progress';

            return (
              <article
                key={def.id}
                className="glass-panel flex flex-col justify-between rounded-2xl p-5"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${CADENCE_STYLES[def.cadence]}`}
                    >
                      {getChallengeCadenceLabel(def.cadence)}
                    </span>

                    <span className="text-xs font-bold text-[var(--accent)]">
                      +{def.xpReward} XP
                    </span>
                  </div>

                  <h2 className="mt-3 text-base font-bold text-[var(--text-main)]">{def.title}</h2>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {def.description}
                  </p>
                </div>

                <div className="mt-5">
                  <div className="mb-1.5 flex items-center justify-between text-xs text-[var(--text-secondary)]">
                    <span>{getChallengeCategoryLabel(def.category)}</span>
                    <span className="font-semibold text-[var(--text-main)]">
                      {currentCount} / {targetCount} ({pct}%)
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={`${def.title} progress`}
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-elevated)]"
                  >
                    <div
                      className="btn-gradient h-full rounded-full transition-[width] duration-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <p className="mt-2.5 text-[11px] text-[var(--text-secondary)]">
                    {status === 'claimed'
                      ? 'Verified and reward claimed exact-once.'
                      : status === 'completed'
                        ? 'Verified complete — awaiting backend reward claim.'
                        : 'Pending verified activity.'}
                  </p>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="glass-panel rounded-2xl p-8 text-center">
          <Target className="mx-auto h-9 w-9 text-[var(--text-secondary)]" aria-hidden="true" />
          <p className="mt-3 text-sm font-semibold text-[var(--text-main)]">
            No challenges in this cadence
          </p>
        </div>
      )}
    </div>
  );
}
