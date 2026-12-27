import type { Timestamp } from 'firebase/firestore';

export type LeaderboardScope = 'global' | 'game' | 'weekly' | 'monthly' | 'event';

export type LeaderboardSortDirection = 'desc' | 'asc';

export interface LeaderboardDefinition {
  id: string;
  title: string;
  description: string;
  scope: LeaderboardScope;
  gameId?: string | null;
  periodKey?: string | null;
  sortDirection: LeaderboardSortDirection;
  active: boolean;
  order: number;
}

export interface LeaderboardEntryRecord {
  id: string;
  boardId: string;
  userId: string;
  displayName: string;
  avatarUrl?: string | null;
  score: number;
  gameId?: string | null;
  periodKey?: string | null;
  verified: boolean;
  achievedAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface RankedLeaderboardEntry extends LeaderboardEntryRecord {
  rank: number;
}

export type ChallengeCadence = 'daily' | 'weekly' | 'seasonal' | 'event';

export type ChallengeCategory = 'gameplay' | 'collection' | 'social' | 'streak' | 'event';

export type ChallengeProgressStatus = 'in_progress' | 'completed' | 'claimed';

export interface ChallengeDefinition {
  id: string;
  title: string;
  description: string;
  cadence: ChallengeCadence;
  category: ChallengeCategory;
  xpReward: number;
  targetCount: number;
  gameId?: string | null;
  startsAt?: Timestamp | null;
  endsAt?: Timestamp | null;
  active: boolean;
  order: number;
  source?: 'firestore' | 'starter_catalog';
}

export interface ChallengeProgressRecord {
  userId: string;
  challengeId: string;
  periodKey: string;
  currentCount: number;
  targetCount: number;
  status: ChallengeProgressStatus;
  claimEventId?: string | null;
  completedAt?: Timestamp | null;
  claimedAt?: Timestamp | null;
  updatedAt: Timestamp | null;
}

export type StudioEventStatus = 'scheduled' | 'live' | 'ended' | 'archived';

export interface StudioEventRecord {
  id: string;
  slug: string;
  title: string;
  shortDescription: string;
  description: string;
  status: StudioEventStatus;
  gameId?: string | null;
  startsAt?: Timestamp | null;
  endsAt?: Timestamp | null;
  xpBonusLabel?: string | null;
  featured: boolean;
}
