import { describe, expect, it } from 'vitest';
import { STARTER_CHALLENGES } from '../../data/challenges';
import {
  challengeDefinitionSchema,
  challengeProgressSchema,
  idSchema,
  leaderboardEntrySchema,
  leaderboardSchema,
  studioEventSchema,
} from '../../lib/firebase/validation';
import type { LeaderboardEntryRecord } from '../../types/competition';
import {
  buildChallengeClaimEventId,
  computeChallengeProgressPct,
  filterEventsByStatus,
  getCurrentPeriodKeys,
  isValidScoreCandidate,
  rankLeaderboardEntries,
} from './competitionEngine';

function mockTimestamp(ms: number) {
  return {
    toMillis: () => ms,
  } as unknown as LeaderboardEntryRecord['achievedAt'];
}

describe('Competition Engine & validated leaderboard/challenge logic', () => {
  it('computes deterministic UTC period keys including ISO week boundaries', () => {
    const keys = getCurrentPeriodKeys(new Date('2026-12-27T14:00:00Z'));
    expect(keys.daily).toBe('daily_2026-12-27');
    expect(keys.monthly).toBe('monthly_2026-12');
    expect(keys.weekly).toMatch(/^weekly_\d{4}-W\d{2}$/);
  });

  it('ranks verified entries with tie-aware standard competition ranking and filters unverified rows', () => {
    const entries: LeaderboardEntryRecord[] = [
      {
        id: 'u1',
        boardId: 'global',
        userId: 'u1',
        displayName: 'Alpha',
        score: 500,
        verified: true,
        achievedAt: mockTimestamp(2000),
        updatedAt: mockTimestamp(2000),
      },
      {
        id: 'u2',
        boardId: 'global',
        userId: 'u2',
        displayName: 'Beta',
        score: 500,
        verified: true,
        achievedAt: mockTimestamp(1000),
        updatedAt: mockTimestamp(1000),
      },
      {
        id: 'u3',
        boardId: 'global',
        userId: 'u3',
        displayName: 'Gamma',
        score: 300,
        verified: true,
        achievedAt: mockTimestamp(1500),
        updatedAt: mockTimestamp(1500),
      },
      {
        id: 'fake',
        boardId: 'global',
        userId: 'cheater',
        displayName: 'Fake Score',
        score: 999999,
        verified: false,
        achievedAt: mockTimestamp(500),
        updatedAt: mockTimestamp(500),
      },
    ];

    const desc = rankLeaderboardEntries(entries, 'desc');
    expect(desc.map((e) => [e.userId, e.rank, e.score])).toEqual([
      ['u2', 1, 500], // earlier timestamp wins tie-break ordering
      ['u1', 1, 500],
      ['u3', 3, 300],
    ]);

    const asc = rankLeaderboardEntries(entries, 'asc');
    expect(asc.map((e) => [e.userId, e.rank])).toEqual([
      ['u3', 1],
      ['u2', 2],
      ['u1', 2],
    ]);
  });

  it('rejects non-finite, negative, and out-of-range score candidates', () => {
    expect(isValidScoreCandidate({ score: 1200 })).toBe(true);
    expect(isValidScoreCandidate({ score: 0 })).toBe(true);
    expect(isValidScoreCandidate({ score: -5 })).toBe(false);
    expect(isValidScoreCandidate({ score: Number.NaN })).toBe(false);
    expect(isValidScoreCandidate({ score: Number.POSITIVE_INFINITY })).toBe(false);
    expect(isValidScoreCandidate({ score: 100, maxScore: 50 })).toBe(false);
  });

  it('clamps challenge progress percentages safely between 0 and 100', () => {
    expect(computeChallengeProgressPct(0, 5)).toBe(0);
    expect(computeChallengeProgressPct(2, 5)).toBe(40);
    expect(computeChallengeProgressPct(10, 5)).toBe(100);
    expect(computeChallengeProgressPct(-2, 5)).toBe(0);
    expect(computeChallengeProgressPct(2, 0)).toBe(0);
  });

  it('builds deterministic Firestore-safe exact-once challenge claim event IDs', () => {
    const a = buildChallengeClaimEventId('user_1', 'daily-first-run', 'daily_2026-12-27');
    const b = buildChallengeClaimEventId('user_1', 'daily-first-run', 'daily_2026-12-27');
    const nextDay = buildChallengeClaimEventId('user_1', 'daily-first-run', 'daily_2026-12-28');

    expect(a).toBe(b);
    expect(a).not.toBe(nextDay);
    expect(idSchema.safeParse(a).success).toBe(true);

    const long = buildChallengeClaimEventId('u'.repeat(120), 'c'.repeat(120), 'p'.repeat(120));
    expect(long.length).toBeLessThanOrEqual(128);
    expect(idSchema.safeParse(long).success).toBe(true);
  });

  it('filters archived events out of public event listings', () => {
    const events = [
      { id: '1', slug: 'a', title: 'A', shortDescription: 's', description: 'd', status: 'live' as const, featured: true },
      { id: '2', slug: 'b', title: 'B', shortDescription: 's', description: 'd', status: 'scheduled' as const, featured: false },
      { id: '3', slug: 'c', title: 'C', shortDescription: 's', description: 'd', status: 'archived' as const, featured: false },
    ];
    expect(filterEventsByStatus(events, 'all').map((e) => e.id)).toEqual(['1', '2']);
    expect(filterEventsByStatus(events, 'live').map((e) => e.id)).toEqual(['1']);
    expect(filterEventsByStatus(events, 'ended')).toEqual([]);
  });

  it('validates starter challenges and M6 schemas against blueprint constraints', () => {
    for (const def of STARTER_CHALLENGES) {
      expect(
        challengeDefinitionSchema.safeParse({
          id: def.id,
          title: def.title,
          description: def.description,
          cadence: def.cadence,
          category: def.category,
          xpReward: def.xpReward,
          targetCount: def.targetCount,
          gameId: def.gameId ?? null,
          active: def.active,
          order: def.order,
        }).success,
      ).toBe(true);
    }

    expect(
      leaderboardSchema.safeParse({
        id: 'global-all-time',
        title: 'Global High Scores',
        description: 'Top verified scores across Slayer Arcade.',
        scope: 'global',
        sortDirection: 'desc',
        active: true,
        order: 1,
      }).success,
    ).toBe(true);

    expect(
      leaderboardEntrySchema.safeParse({
        boardId: 'global-all-time',
        userId: 'user_1',
        displayName: 'Player One',
        score: 1200,
        verified: true,
      }).success,
    ).toBe(true);

    expect(
      challengeProgressSchema.safeParse({
        userId: 'user_1',
        challengeId: 'daily-first-run',
        periodKey: 'daily_2026-12-27',
        currentCount: 1,
        targetCount: 1,
        status: 'claimed',
        claimEventId: buildChallengeClaimEventId('user_1', 'daily-first-run', 'daily_2026-12-27'),
      }).success,
    ).toBe(true);

    expect(
      studioEventSchema.safeParse({
        id: 'launch-event',
        slug: 'launch-event',
        title: 'Launch Weekend',
        shortDescription: 'Official kickoff event.',
        description: 'Details for launch weekend.',
        status: 'scheduled',
        featured: true,
      }).success,
    ).toBe(true);
  });
});
