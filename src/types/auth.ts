import type { Timestamp } from 'firebase/firestore';
import type { ThemePreference } from './ui';

export type StaffRoleName = 'owner' | 'admin' | 'moderator' | 'content_editor';

export interface UserPrivateProfile {
  uid: string;
  email: string;
  displayName: string;
  photoUrl?: string | null;
  profilePicturePublicId?: string | null;
  profilePictureUpdatedAt?: Timestamp | null;
  themePreference: ThemePreference;
  personalizationOptIn: boolean;
  locale?: string | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface PublicPlayerProfile {
  uid: string;
  displayName: string;
  bio?: string | null;
  avatarUrl?: string | null;
  profilePicturePublicId?: string | null;
  profilePictureUpdatedAt?: Timestamp | null;
  bannerUrl?: string | null;
  isPublic: boolean;
  featuredAchievementIds?: string[];
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface StudioAppearanceSettings {
  bannerImageUrl?: string | null;
  bannerPublicId?: string | null;
  updatedAt: Timestamp;
  updatedBy: string;
}

export interface StaffRoleRecord {
  uid: string;
  role: StaffRoleName;
  assignedBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface FavoriteRecord {
  userId: string;
  gameId: string;
  createdAt: Timestamp;
}

export interface PlayHistoryRecord {
  userId: string;
  gameId: string;
  playCount: number;
  lastPlayedAt: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export type NotificationType = 'release' | 'achievement' | 'challenge' | 'moderation' | 'system';

export interface NotificationRecord {
  id: string;
  userId: string;
  title: string;
  body: string;
  type: NotificationType;
  read: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

