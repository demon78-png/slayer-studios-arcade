import { Link } from 'react-router-dom';
import { Award, ShieldCheck, Sparkles, ArrowRight } from 'lucide-react';
import { computeLevelFromXp } from '../../services/progression/progressionEngine';
import type { PlayerProgressionSummary } from '../../types/progression';

interface XpProgressCardProps {
  progression: PlayerProgressionSummary | null;
  totalDefinitions?: number;
  loading?: boolean;
  showLink?: boolean;
}

export function XpProgressCard({
  progression,
  totalDefinitions,
  loading = false,
  showLink = false,
}: XpProgressCardProps) {
  const snapshot = computeLevelFromXp(progression?.totalXp ?? 0);
  const unlockedCount = progression?.unlockedCount ?? 0;

  return (
    <section
      aria-label="Player progression summary"
      className="glass-panel rounded-3xl p-5 sm:p-6"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent)]/15 text-[var(--accent)]">
            <span className="text-[10px] font-bold tracking-wider uppercase">LVL</span>
            <span className="text-xl leading-none font-black">
              {loading ? '—' : snapshot.level}
            </span>
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-black text-[var(--text-main)]">{snapshot.rankTitle}</h2>
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                <ShieldCheck className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                Verified Only
              </span>
            </div>
            <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
              {loading ? (
                'Loading progression…'
              ) : (
                <>
                  <strong className="font-bold text-[var(--text-main)]">
                    {snapshot.totalXp.toLocaleString()} XP
                  </strong>
                  {typeof totalDefinitions === 'number' && (
                    <>
                      {' '}
                      · {unlockedCount} of {totalDefinitions} achievements unlocked
                    </>
                  )}
                </>
              )}
            </p>
          </div>
        </div>

        {showLink && (
          <Link
            to="/achievements"
            className="glass-panel inline-flex items-center gap-2 self-start rounded-full px-4 py-2 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] sm:self-auto"
          >
            <Award className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
            <span>Achievements</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        )}
      </div>

      {/* Progress bar */}
      <div className="mt-5">
        <div className="mb-1.5 flex items-center justify-between text-xs text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-main)]">
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
            {snapshot.isMaxLevel
              ? 'Max Level Reached'
              : `Progress to Level ${snapshot.level + 1}`}
          </span>
          <span>
            {loading
              ? '—'
              : snapshot.isMaxLevel
                ? '100%'
                : `${snapshot.xpIntoLevel.toLocaleString()} / ${snapshot.xpNeededForLevel.toLocaleString()} XP (${snapshot.progressPct}%)`}
          </span>
        </div>

        <div
          role="progressbar"
          aria-label="XP progress to next level"
          aria-valuenow={loading ? 0 : snapshot.progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-elevated)]"
        >
          <div
            className="btn-gradient h-full rounded-full transition-[width] duration-500"
            style={{ width: `${loading ? 0 : snapshot.progressPct}%` }}
          />
        </div>

        <p className="mt-2.5 text-xs text-[var(--text-secondary)]">
          {snapshot.isMaxLevel
            ? 'You have reached the highest rank tier on Slayer Arcade.'
            : `${snapshot.xpToNextLevel.toLocaleString()} XP remaining to reach Level ${snapshot.level + 1}.`}
          {!loading && !progression?.persisted && (
            <>
              {' '}
              XP and unlocks are read-only on the client and awarded strictly once verified by the
              Slayer Studios backend.
            </>
          )}
        </p>
      </div>
    </section>
  );
}
