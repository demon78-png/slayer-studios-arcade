import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar,
  Compass,
  Loader2,
  Sparkles,
  Trophy,
} from 'lucide-react';
import {
  filterEventsByStatus,
  getEventStatusLabel,
} from '../services/competition/competitionEngine';
import { fetchPublicEvents } from '../services/competition/competitionService';
import type { StudioEventRecord, StudioEventStatus } from '../types/competition';

type EventFilter = 'all' | 'live' | 'scheduled' | 'ended';

const STATUS_BADGE_STYLES: Record<StudioEventStatus, string> = {
  live: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  scheduled: 'border-cyan-500/35 bg-cyan-500/10 text-cyan-300',
  ended: 'border-slate-500/30 bg-slate-500/10 text-slate-300',
  archived: 'border-slate-500/30 bg-slate-500/10 text-slate-400',
};

function formatDate(ts: { toDate?: () => Date } | null | undefined): string | null {
  if (!ts || typeof ts.toDate !== 'function') return null;
  try {
    return ts.toDate().toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return null;
  }
}

export function EventsPage() {
  const [events, setEvents] = useState<StudioEventRecord[]>([]);
  const [filter, setFilter] = useState<EventFilter>('all');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);

    fetchPublicEvents()
      .then((rows) => {
        if (!active) return;
        setEvents(rows);
      })
      .catch(() => {
        if (!active) return;
        setLoadError('Studio events could not be loaded right now.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const filteredEvents = useMemo(() => filterEventsByStatus(events, filter), [events, filter]);

  return (
    <section className="mx-auto max-w-6xl space-y-8 px-4 py-10 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold tracking-[0.18em] text-[var(--accent)] uppercase">
            Slayer Studios
          </p>
          <h1 className="mt-1 flex items-center gap-2.5 text-3xl font-black text-[var(--text-main)] sm:text-4xl">
            <Calendar className="h-8 w-8 text-[var(--accent)]" aria-hidden="true" />
            <span>Events</span>
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-[var(--text-secondary)]">
            Official game launches, seasonal tournaments, and bonus-XP weekends managed by Slayer
            Studios.
          </p>
        </div>

        <Link
          to="/leaderboards"
          className="glass-panel inline-flex items-center gap-2 self-start rounded-full px-4 py-2 text-xs font-semibold text-[var(--text-main)] hover:border-[var(--accent)] sm:self-auto"
        >
          <Trophy className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
          <span>View Leaderboards</span>
        </Link>
      </header>

      {/* Filter Tabs */}
      <div className="glass-panel flex flex-wrap gap-2 rounded-2xl p-4" role="tablist" aria-label="Filter events by status">
        {(
          [
            { id: 'all', label: 'All Events' },
            { id: 'live', label: 'Live Now' },
            { id: 'scheduled', label: 'Scheduled' },
            { id: 'ended', label: 'Past Events' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={filter === tab.id}
            onClick={() => setFilter(tab.id)}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
              filter === tab.id
                ? 'btn-gradient'
                : 'border border-[var(--glass-border)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-main)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loadError && (
        <p
          role="status"
          className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
        >
          {loadError}
        </p>
      )}

      {loading ? (
        <div className="glass-panel flex items-center justify-center rounded-3xl p-16">
          <Loader2 className="h-7 w-7 animate-spin text-[var(--accent)]" aria-label="Loading events" />
        </div>
      ) : filteredEvents.length > 0 ? (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {filteredEvents.map((event) => {
            const startLabel = formatDate(event.startsAt);
            const endLabel = formatDate(event.endsAt);
            return (
              <article
                key={event.id}
                className="glass-panel flex flex-col justify-between rounded-2xl p-6 transition hover:border-[var(--accent)]/50"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${STATUS_BADGE_STYLES[event.status]}`}
                    >
                      {getEventStatusLabel(event.status)}
                    </span>

                    {event.xpBonusLabel && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/35 bg-[var(--accent)]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                        <Sparkles className="h-3 w-3" aria-hidden="true" />
                        <span>{event.xpBonusLabel}</span>
                      </span>
                    )}
                  </div>

                  <h2 className="mt-4 text-xl font-bold text-[var(--text-main)]">{event.title}</h2>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                    {event.shortDescription}
                  </p>
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--glass-border)] pt-4 text-xs text-[var(--text-secondary)]">
                  <span>
                    {startLabel && endLabel
                      ? `${startLabel} – ${endLabel}`
                      : startLabel
                        ? `Starts ${startLabel}`
                        : 'Dates to be announced'}
                  </span>
                  {event.gameId && (
                    <Link
                      to={`/games/${event.gameId}`}
                      className="font-semibold text-[var(--accent)] hover:underline"
                    >
                      View Game
                    </Link>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="glass-panel rounded-3xl p-10 text-center sm:p-12">
          <Calendar className="mx-auto h-11 w-11 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="mt-4 text-xl font-black text-[var(--text-main)]">
            No {filter === 'all' ? 'published' : filter} events right now
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm text-[var(--text-secondary)]">
            Official launch showcases and seasonal challenges will appear here as soon as Slayer
            Studios schedules them. No placeholder dates or fabricated events are shown.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              to="/explore"
              className="btn-gradient inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold"
            >
              <Compass className="h-4 w-4" aria-hidden="true" />
              Explore Games
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}
