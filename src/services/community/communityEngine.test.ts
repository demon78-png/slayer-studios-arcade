import { describe, expect, it } from 'vitest';
import {
  announcementSchema,
  gameReviewWriteSchema,
  moderationReportCreateSchema,
} from '../../lib/firebase/validation';
import type { GameReviewRecord } from '../../types/community';
import { computeRatingSummary, sortReviews } from './communityEngine';

function mockTs(ms: number) {
  return { toMillis: () => ms } as unknown as GameReviewRecord['createdAt'];
}

function makeReview(overrides: Partial<GameReviewRecord>): GameReviewRecord {
  return {
    userId: 'u1',
    gameId: 'snake-game',
    authorName: 'Player',
    rating: 5,
    title: null,
    body: 'Fun game!',
    status: 'published',
    createdAt: mockTs(1000),
    updatedAt: mockTs(1000),
    ...overrides,
  };
}

describe('Community Engine: reviews, ratings, and moderation validation', () => {
  it('returns null average and zero distribution when no published reviews exist', () => {
    const empty = computeRatingSummary([]);
    expect(empty.count).toBe(0);
    expect(empty.average).toBeNull();
    expect(empty.distribution).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
  });

  it('ignores hidden and removed reviews when aggregating ratings', () => {
    const summary = computeRatingSummary([
      makeReview({ userId: 'u1', rating: 5, status: 'published' }),
      makeReview({ userId: 'u2', rating: 4, status: 'published' }),
      makeReview({ userId: 'u3', rating: 1, status: 'hidden' }),
      makeReview({ userId: 'u4', rating: 1, status: 'removed' }),
    ]);

    expect(summary.count).toBe(2);
    expect(summary.average).toBe(4.5);
    expect(summary.distribution).toEqual({ 1: 0, 2: 0, 3: 0, 4: 1, 5: 1 });
  });

  it('sorts reviews by newest, highest, and lowest rating deterministically', () => {
    const items = [
      makeReview({ userId: 'u1', rating: 3, createdAt: mockTs(3000) }),
      makeReview({ userId: 'u2', rating: 5, createdAt: mockTs(1000) }),
      makeReview({ userId: 'u3', rating: 1, createdAt: mockTs(2000) }),
    ];

    expect(sortReviews(items, 'newest').map((r) => r.userId)).toEqual(['u1', 'u3', 'u2']);
    expect(sortReviews(items, 'highest').map((r) => r.userId)).toEqual(['u2', 'u1', 'u3']);
    expect(sortReviews(items, 'lowest').map((r) => r.userId)).toEqual(['u3', 'u1', 'u2']);
  });

  it('validates review, report, and announcement Zod schemas against blueprint rules', () => {
    expect(
      gameReviewWriteSchema.safeParse({
        userId: 'user_1',
        gameId: 'snake-game',
        authorName: 'Alex',
        rating: 5,
        title: 'Crisp controls',
        body: 'Runs smoothly on desktop and mobile.',
      }).success,
    ).toBe(true);

    // Out-of-range rating rejected
    expect(
      gameReviewWriteSchema.safeParse({
        userId: 'user_1',
        gameId: 'snake-game',
        authorName: 'Alex',
        rating: 6,
        body: 'Invalid star count.',
      }).success,
    ).toBe(false);

    // Report schema forces valid targetType and reason
    expect(
      moderationReportCreateSchema.safeParse({
        id: 'rep_12345',
        reporterId: 'user_1',
        targetType: 'game',
        targetId: 'snake-game',
        reason: 'broken_build',
        details: 'Frame failed to resize on mobile.',
      }).success,
    ).toBe(true);

    expect(
      moderationReportCreateSchema.safeParse({
        id: 'rep_12345',
        reporterId: 'user_1',
        targetType: 'game',
        targetId: 'snake-game',
        reason: 'broken_build',
        details: 'Trying to inject resolved status',
        status: 'resolved',
      }).success,
    ).toBe(false);

    expect(
      announcementSchema.safeParse({
        id: 'launch-note-1',
        title: 'Slayer Arcade Platform Update',
        body: 'Initial release notes.',
        status: 'published',
        authorId: 'admin_1',
      }).success,
    ).toBe(true);
  });
});
