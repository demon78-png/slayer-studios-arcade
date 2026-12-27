import type { Timestamp } from 'firebase/firestore';

export type ReviewStatus = 'published' | 'hidden' | 'removed';

export interface GameReviewRecord {
  userId: string;
  gameId: string;
  authorName: string;
  rating: number;
  title?: string | null;
  body: string;
  status: ReviewStatus;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export type ReportTargetType = 'game' | 'review' | 'player' | 'bug';

export type ReportReason = 'broken_build' | 'inappropriate' | 'cheating' | 'spam' | 'other';

export type ReportStatus = 'open' | 'reviewing' | 'resolved' | 'dismissed';

export interface ModerationReportRecord {
  id: string;
  reporterId: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  details: string;
  status: ReportStatus;
  resolutionNote?: string | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export type AnnouncementStatus = 'draft' | 'published' | 'archived';

export interface AnnouncementRecord {
  id: string;
  title: string;
  body: string;
  status: AnnouncementStatus;
  authorId: string;
  publishedAt?: Timestamp | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface RatingSummary {
  count: number;
  average: number | null;
  distribution: Record<1 | 2 | 3 | 4 | 5, number>;
}
