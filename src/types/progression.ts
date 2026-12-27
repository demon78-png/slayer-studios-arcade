import type { Timestamp } from 'firebase/firestore';

export type AchievementCategory = 'platform' | 'gameplay' | 'social' | 'collection' | 'event';

export type AchievementRarity = 'common' | 'rare' | 'epic' | 'legendary';

export type XpLedgerSource = 'achievement' | 'challenge' | 'event' | 'session' | 'adjustment';

export interface AchievementDefinition {
  id: string;
  title: string;
  description: string;
  category: AchievementCategory;
  rarity: AchievementRarity;
  xpReward: number;
  gameId?: string | null;
  active: boolean;
  order: number;
  source?: 'firestore' | 'starter_catalog';
}

export interface AchievementUnlockRecord {
  userId: string;
  achievementId: string;
  gameId?: string | null;
  unlockedAt: Timestamp;
}

export interface PlayerProgressionSummary {
  userId: string;
  totalXp: number;
  level: number;
  unlockedCount: number;
  updatedAt: Timestamp | null;
  persisted: boolean;
}

export interface XpLedgerEntry {
  userId: string;
  eventId: string;
  source: XpLedgerSource;
  amount: number;
  referenceId: string;
  createdAt: Timestamp;
}

export interface LevelProgressSnapshot {
  totalXp: number;
  level: number;
  rankTitle: string;
  levelStartXp: number;
  nextLevelXp: number;
  xpIntoLevel: number;
  xpNeededForLevel: number;
  xpToNextLevel: number;
  progressPct: number;
  isMaxLevel: boolean;
}
