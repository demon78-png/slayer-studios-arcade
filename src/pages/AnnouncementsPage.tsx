import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar,
  Compass,
  Loader2,
  Megaphone,
  Search,
  X,
} from 'lucide-react';
import { fetchPublishedAnnouncements } from '../services/community/communityService';
import type { AnnouncementRecord } from '../types/community';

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

export function AnnouncementsPage() {
  const [announcements, setAnnouncements] = useState<AnnouncementRecord[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);

    fetchPublishedAnnouncements()
      .then((rows) => {
        if (!active) return;
        setAnnouncements(rows);
      })
      .catch(() => {
        if (!active) return;
        setLoadError('Studio announcements could not be loaded right now.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return announcements;
    return announcements.filter((item) =>
      `${item.title} ${item.body}`.toLowerCase().includes(q),
    );
  }, [announcements, search]);

  return (
    <section className="mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold tracking-[0.18em] text-[var(--accent)] uppercase">
            Slayer Studios
          </p>
          <h1 className="mt-1 flex items-center gap-2.5 text-3xl font-black text-[var(--text-main)] sm:text-4xl">
            <Megaphone className="h-8 w-8 text-[var(--accent)]" aria-hidden="true" />
            <span>News &amp; Announcements</span>
          </h1>
          <p className="mt-2 max-w-xl text-sm text-[var(--text-secondary)]">
            Official release notes, platform updates, and studio announcements published by Slayer
            Studios.
          </p>
        </div>

        <Link
          to="/events"
          className="glass-panel inline-flex items-center gap-2 self-start rounded-full px-4 py-2 text-xs font-semibold text-[var(--text-main)] hover:border-[var(--accent)] sm:self-auto"
        >
          <Calendar className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
          <span>View Events</span>
        </Link>
      </header>

      {/* Search Bar */}
      <div className="relative max-w-md">
        <Search
          className="pointer-events-none absolute top-1/2 left-3.5 z-10 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]"
          aria-hidden="true"
        />
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search announcements..."
          aria-label="Search announcements"
          className="glass-panel w-full rounded-full py-2.5 pr-10 pl-10 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch('')}
            aria-label="Clear announcement search"
            className="absolute top-1/2 right-3 z-10 -translate-y-1/2 rounded-full p-1 text-[var(--text-secondary)] hover:text-[var(--text-main)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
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
          <Loader2
            className="h-7 w-7 animate-spin text-[var(--accent)]"
            aria-label="Loading announcements"
          />
        </div>
      ) : filtered.length > 0 ? (
        <div className="space-y-5">
          {filtered.map((item) => {
            const dateLabel = formatDate(item.publishedAt ?? item.createdAt);
            return (
              <article key={item.id} className="glass-panel rounded-3xl p-6 sm:p-8">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                  <span className="font-semibold text-[var(--accent)] uppercase tracking-wider">
                    Official Update
                  </span>
                  {dateLabel && <span>{dateLabel}</span>}
                </div>
                <h2 className="mt-2 text-xl font-black text-[var(--text-main)] sm:text-2xl">
                  {item.title}
                </h2>
                <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-[var(--text-secondary)]">
                  {item.body}
                </p>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="glass-panel rounded-3xl p-10 text-center sm:p-12">
          <Megaphone className="mx-auto h-11 w-11 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="mt-4 text-xl font-black text-[var(--text-main)]">
            {search.trim() ? 'No matching announcements' : 'No published announcements yet'}
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm text-[var(--text-secondary)]">
            {search.trim()
              ? 'Try clearing your search to view all studio updates.'
              : 'Real Slayer Studios patch notes, release updates, and platform news will appear here once published from Firestore. No placeholder news posts are shown.'}
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            {search.trim() ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="btn-gradient rounded-full px-5 py-2.5 text-sm font-semibold"
              >
                Clear Search
              </button>
            ) : (
              <Link
                to="/explore"
                className="btn-gradient inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold"
              >
                <Compass className="h-4 w-4" aria-hidden="true" />
                Explore Games
              </Link>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
