import type {
  LeaderboardEntryRecord,
  LeaderboardScope,
  LeaderboardSortDirection,
  RankedLeaderboardEntry,
  StudioEventRecord,
  StudioEventStatus,
} from '../../types/competition';

export interface PeriodKeys {
  daily: string;
  weekly: string;
  monthly: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Returns deterministic UTC period keys (daily_YYYY-MM-DD, weekly_YYYY-Www, monthly_YYYY-MM)
 * so global leaderboards and rotating challenges stay consistent across timezones.
 */
export function getCurrentPeriodKeys(date: Date = new Date()): PeriodKeys {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();

  // ISO-8601 week calculation in UTC
  const utcDate = new Date(Date.UTC(year, date.getUTCMonth(), day));
  const isoDay = utcDate.getUTCDay() || 7;
  utcDate.setUTCDate(utcDate.getUTCDate() + 4 - isoDay);
  const weekYear = utcDate.getUTCFullYear();
  const yearStart = new Date(Date.UTC(weekYear, 0, 1));
  const weekNum = Math.ceil((((utcDate.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);

  return {
    daily: `daily_${year}-${pad2(month)}-${pad2(day)}`,
    weekly: `weekly_${weekYear}-W${pad2(weekNum)}`,
    monthly: `monthly_${year}-${pad2(month)}`,
  };
}

function timestampMs(entry: LeaderboardEntryRecord): number {
  if (!entry.achievedAt || typeof entry.achievedAt.toMillis !== 'function') {
    return Number.MAX_SAFE_INTEGER;
  }
  return entry.achievedAt.toMillis();
}

/**
 * Deterministically ranks verified leaderboard entries using standard competition
 * ranking (1, 1, 3 on tied scores). Earlier timestamp breaks ties first, then userId.
 */
export function rankLeaderboardEntries(
  entries: readonly LeaderboardEntryRecord[],
  sortDirection: LeaderboardSortDirection = 'desc',
): RankedLeaderboardEntry[] {
  const verifiedOnly = entries.filter(
    (entry) => entry.verified && Number.isFinite(entry.score),
  );

  const sorted = [...verifiedOnly].sort((a, b) => {
    if (a.score !== b.score) {
      return sortDirection === 'desc' ? b.score - a.score : a.score - b.score;
    }
    const timeDiff = timestampMs(a) - timestampMs(b);
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return a.userId.localeCompare(b.userId);
  });

  const ranked: RankedLeaderboardEntry[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const current = sorted[i];
    if (!current) continue;
    const previousRanked = i > 0 ? ranked[i - 1] : undefined;
    const rank =
      previousRanked && previousRanked.score === current.score
        ? previousRanked.rank
        : i + 1;
    ranked.push({ ...current, rank });
  }
  return ranked;
}

export function isValidScoreCandidate(params: {
  score: number;
  minScore?: number;
  maxScore?: number;
}): boolean {
  const { score, minScore = 0, maxScore = 1_000_000_000 } = params;
  return Number.isFinite(score) && score >= minScore && score <= maxScore;
}

export function computeChallengeProgressPct(currentCount: number, targetCount: number): number {
  if (!Number.isFinite(targetCount) || targetCount <= 0) {
    return 0;
  }
  if (!Number.isFinite(currentCount) || currentCount <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round((currentCount / targetCount) * 100)));
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!cleaned) {
    throw new Error('Segment must contain at least one valid character.');
  }
  return cleaned;
}

/**
 * Deterministic exact-once ID for claiming a challenge reward in a specific period.
 * Fits Firestore ID rules (<= 128 chars, ^[a-zA-Z0-9_-]+$).
 */
export function buildChallengeClaimEventId(
  userId: string,
  challengeId: string,
  periodKey: string,
): string {
  const uidPart = sanitizeSegment(userId).slice(0, 36);
  const chalPart = sanitizeSegment(challengeId).slice(0, 48);
  const periodPart = sanitizeSegment(periodKey).slice(0, 32);
  return `chal_${uidPart}_${chalPart}_${periodPart}`.slice(0, 128);
}

export function getLeaderboardScopeLabel(scope: LeaderboardScope): string {
  switch (scope) {
    case 'global':
      return 'Global';
    case 'game':
      return 'Per Game';
    case 'weekly':
      return 'Weekly';
    case 'monthly':
      return 'Monthly';
    case 'event':
      return 'Event';
  }
}

export function getEventStatusLabel(status: StudioEventStatus): string {
  switch (status) {
    case 'scheduled':
      return 'Scheduled';
    case 'live':
      return 'Live Now';
    case 'ended':
      return 'Ended';
    case 'archived':
      return 'Archived';
  }
}

export function filterEventsByStatus(
  events: readonly StudioEventRecord[],
  filter: 'all' | 'live' | 'scheduled' | 'ended',
): StudioEventRecord[] {
  const visible = events.filter((event) => event.status !== 'archived');
  if (filter === 'all') {
    return visible;
  }
  return visible.filter((event) => event.status === filter);
}
