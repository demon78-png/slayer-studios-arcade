import type {
  GameReviewRecord,
  RatingSummary,
  ReportReason,
  ReportStatus,
} from '../../types/community';

export type ReviewSortMode = 'newest' | 'highest' | 'lowest';

function timestampMs(ts: { toMillis?: () => number } | null | undefined): number {
  if (!ts || typeof ts.toMillis !== 'function') return 0;
  return ts.toMillis();
}

/**
 * Computes real aggregate rating stats strictly from published reviews.
 * Returns average: null when there are 0 published reviews so no fake stars ever appear.
 */
export function computeRatingSummary(reviews: readonly GameReviewRecord[]): RatingSummary {
  const distribution: Record<1 | 2 | 3 | 4 | 5, number> = {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0,
  };

  let count = 0;
  let sum = 0;

  for (const review of reviews) {
    if (review.status !== 'published') continue;
    const rounded = Math.round(review.rating);
    if (rounded < 1 || rounded > 5) continue;
    const key = rounded as 1 | 2 | 3 | 4 | 5;
    distribution[key] += 1;
    count += 1;
    sum += rounded;
  }

  return {
    count,
    average: count > 0 ? Math.round((sum / count) * 10) / 10 : null,
    distribution,
  };
}

export function sortReviews(
  reviews: readonly GameReviewRecord[],
  mode: ReviewSortMode = 'newest',
): GameReviewRecord[] {
  return [...reviews].sort((a, b) => {
    if (mode === 'highest') {
      return b.rating - a.rating || timestampMs(b.createdAt) - timestampMs(a.createdAt);
    }
    if (mode === 'lowest') {
      return a.rating - b.rating || timestampMs(b.createdAt) - timestampMs(a.createdAt);
    }
    return timestampMs(b.createdAt) - timestampMs(a.createdAt);
  });
}

export function getReportReasonLabel(reason: ReportReason): string {
  switch (reason) {
    case 'broken_build':
      return 'Broken build or bug';
    case 'inappropriate':
      return 'Inappropriate content';
    case 'cheating':
      return 'Cheating or exploit';
    case 'spam':
      return 'Spam or misleading';
    case 'other':
      return 'Other issue';
  }
}

export function getReportStatusLabel(status: ReportStatus): string {
  switch (status) {
    case 'open':
      return 'Open';
    case 'reviewing':
      return 'In Review';
    case 'resolved':
      return 'Resolved';
    case 'dismissed':
      return 'Dismissed';
  }
}
