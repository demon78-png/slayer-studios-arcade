import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Timestamp,
} from 'firebase/firestore';
import { z } from 'zod';
import { db } from '../../lib/firebase/app';
import { handleFirestoreError, OperationType } from '../../lib/firebase/errors';
import {
  achievementDefinitionSchema,
  announcementSchema,
  challengeDefinitionSchema,
  gameSchema,
  idSchema,
  leaderboardSchema,
  studioEventSchema,
} from '../../lib/firebase/validation';
import type { StaffRoleName, UserPrivateProfile } from '../../types/auth';
import type {
  AnnouncementRecord,
  GameReviewRecord,
  ModerationReportRecord,
  ReportStatus,
  ReviewStatus,
} from '../../types/community';
import type {
  ChallengeDefinition,
  LeaderboardDefinition,
  StudioEventRecord,
} from '../../types/competition';
import type { GameRecord } from '../../types/game';
import type { AchievementDefinition } from '../../types/progression';
import {
  computeAnnouncementStatusBreakdown,
  computeEventStatusBreakdown,
  computeGameStatusBreakdown,
  computeReportStatusBreakdown,
  truncateAuditSummary,
  type AdminOverviewStats,
} from './adminMetrics';

const ADMIN_LIST_LIMIT = 50;

export interface AdminCategoryRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  order: number;
  active: boolean;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface AdminStaffRoleRecord {
  uid: string;
  role: StaffRoleName;
  assignedBy: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface AdminAuditLogRecord {
  id: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  createdAt: Timestamp | null;
}

export interface AdminPlayerRow {
  uid: string;
  displayName: string;
  email: string;
  themePreference: string;
  personalizationOptIn: boolean;
  role: StaffRoleName | 'player';
  createdAt: Timestamp | null;
}

const categoryInputSchema = z
  .object({
    id: idSchema,
    slug: z
      .string()
      .min(1)
      .max(60)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case.'),
    name: z.string().trim().min(1).max(50),
    description: z.string().trim().max(240),
    order: z.number().int().min(0).max(1000),
    active: z.boolean(),
  })
  .strict();

function timestampMillis(value: Timestamp | null | undefined): number {
  if (!value || typeof value.toMillis !== 'function') return 0;
  return value.toMillis();
}

export async function writeAuditLog(input: {
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
}): Promise<void> {
  const actorId = idSchema.parse(input.actorId);
  const targetId = idSchema.parse(input.targetId);
  const ref = doc(collection(db, 'auditLogs'));
  try {
    await setDoc(ref, {
      actorId,
      action: input.action.trim().slice(0, 80),
      targetType: input.targetType.trim().slice(0, 60),
      targetId,
      summary: truncateAuditSummary(input.summary, 500),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `auditLogs/${ref.id}`);
  }
}

async function listCollection<T>(collectionName: string): Promise<(T & { id: string })[]> {
  try {
    const snap = await getDocs(query(collection(db, collectionName), limit(ADMIN_LIST_LIMIT)));
    return snap.docs.map((d) => ({ ...(d.data() as T), id: d.id }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, collectionName);
  }
}

export async function fetchAdminOverviewStats(): Promise<AdminOverviewStats> {
  const [
    games,
    categories,
    users,
    reports,
    achievements,
    leaderboards,
    announcements,
    events,
    auditLogs,
  ] = await Promise.all([
    listCollection<GameRecord>('games'),
    listCollection<AdminCategoryRecord>('categories'),
    listCollection<UserPrivateProfile>('users'),
    listCollection<ModerationReportRecord>('reports'),
    listCollection<AchievementDefinition>('achievements'),
    listCollection<LeaderboardDefinition>('leaderboards'),
    listCollection<AnnouncementRecord>('announcements'),
    listCollection<StudioEventRecord>('events'),
    listCollection<Omit<AdminAuditLogRecord, 'id'>>('auditLogs'),
  ]);

  const gameBreakdown = computeGameStatusBreakdown(games);
  const reportBreakdown = computeReportStatusBreakdown(reports);
  const announcementBreakdown = computeAnnouncementStatusBreakdown(announcements);
  const eventBreakdown = computeEventStatusBreakdown(events);

  return {
    gamesTotal: gameBreakdown.total,
    gamesPublished: gameBreakdown.byStatus.published,
    gamesAwaitingUrl: gameBreakdown.byStatus.awaiting_url,
    categoriesTotal: categories.length,
    playersTotal: users.length,
    openReports: reportBreakdown.byStatus.open,
    reportsTotal: reportBreakdown.total,
    achievementsTotal: achievements.length,
    leaderboardsTotal: leaderboards.length,
    announcementsTotal: announcementBreakdown.total,
    announcementsPublished: announcementBreakdown.byStatus.published,
    eventsTotal: eventBreakdown.total,
    eventsLive: eventBreakdown.byStatus.live,
    auditLogsTotal: auditLogs.length,
  };
}

// Games ----------------------------------------------------------------------
export async function fetchAdminGames(): Promise<GameRecord[]> {
  const rows = await listCollection<GameRecord>('games');
  return rows.sort((a, b) => a.title.localeCompare(b.title));
}

export async function saveAdminGame(
  actorId: string,
  payload: z.infer<typeof gameSchema>,
  isUpdate: boolean,
): Promise<void> {
  const validated = gameSchema.parse(payload);
  const ref = doc(db, 'games', validated.id);
  const path = `games/${validated.id}`;
  try {
    if (isUpdate) {
      await updateDoc(ref, {
        slug: validated.slug,
        title: validated.title,
        shortDescription: validated.shortDescription,
        description: validated.description,
        categories: validated.categories,
        tags: validated.tags,
        coverUrl: validated.coverUrl ?? null,
        launchUrl: validated.launchUrl ?? null,
        status: validated.status,
        featured: validated.featured,
        staffPick: validated.staffPick,
        isNew: validated.isNew,
        supportsMobile: validated.supportsMobile,
        supportsDesktop: validated.supportsDesktop,
        accentGradient: validated.accentGradient,
        version: validated.version ?? null,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...validated,
        coverUrl: validated.coverUrl ?? null,
        launchUrl: validated.launchUrl ?? null,
        version: validated.version ?? null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
  await writeAuditLog({
    actorId,
    action: isUpdate ? 'game.update' : 'game.create',
    targetType: 'game',
    targetId: validated.id,
    summary: `${isUpdate ? 'Updated' : 'Created'} game "${validated.title}" (${validated.status}).`,
  });
}

export async function deleteAdminGame(actorId: string, gameId: string, title: string): Promise<void> {
  const safeId = idSchema.parse(gameId);
  try {
    await deleteDoc(doc(db, 'games', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `games/${safeId}`);
  }
  await writeAuditLog({
    actorId,
    action: 'game.delete',
    targetType: 'game',
    targetId: safeId,
    summary: `Deleted game "${title}".`,
  });
}

// Categories -----------------------------------------------------------------
export async function fetchAdminCategories(): Promise<AdminCategoryRecord[]> {
  const rows = await listCollection<AdminCategoryRecord>('categories');
  return rows.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

export async function saveAdminCategory(
  actorId: string,
  payload: z.infer<typeof categoryInputSchema>,
  isUpdate: boolean,
): Promise<void> {
  const validated = categoryInputSchema.parse(payload);
  const ref = doc(db, 'categories', validated.id);
  const path = `categories/${validated.id}`;
  try {
    if (isUpdate) {
      await updateDoc(ref, {
        slug: validated.slug,
        name: validated.name,
        description: validated.description,
        order: validated.order,
        active: validated.active,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...validated,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
  await writeAuditLog({
    actorId,
    action: isUpdate ? 'category.update' : 'category.create',
    targetType: 'category',
    targetId: validated.id,
    summary: `${isUpdate ? 'Updated' : 'Created'} category "${validated.name}".`,
  });
}

export async function deleteAdminCategory(
  actorId: string,
  categoryId: string,
  name: string,
): Promise<void> {
  const safeId = idSchema.parse(categoryId);
  try {
    await deleteDoc(doc(db, 'categories', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `categories/${safeId}`);
  }
  await writeAuditLog({
    actorId,
    action: 'category.delete',
    targetType: 'category',
    targetId: safeId,
    summary: `Deleted category "${name}".`,
  });
}

// Players --------------------------------------------------------------------
export async function fetchAdminPlayers(): Promise<AdminPlayerRow[]> {
  const [users, roles] = await Promise.all([
    listCollection<UserPrivateProfile>('users'),
    listCollection<AdminStaffRoleRecord>('staffRoles'),
  ]);
  const roleMap = new Map<string, StaffRoleName>();
  for (const r of roles) {
    roleMap.set(r.uid, r.role);
  }
  return users
    .map((u) => ({
      uid: u.uid,
      displayName: u.displayName,
      email: u.email,
      themePreference: u.themePreference,
      personalizationOptIn: u.personalizationOptIn,
      role: (roleMap.get(u.uid) ?? 'player') as StaffRoleName | 'player',
      createdAt: u.createdAt ?? null,
    }))
    .sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
}

// Reports & Reviews ----------------------------------------------------------
export async function fetchAdminReports(): Promise<ModerationReportRecord[]> {
  const rows = await listCollection<ModerationReportRecord>('reports');
  return rows.sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
}

export async function updateAdminReportStatus(
  actorId: string,
  reportId: string,
  status: ReportStatus,
  resolutionNote: string | null,
): Promise<void> {
  const safeId = idSchema.parse(reportId);
  const note = resolutionNote?.trim().slice(0, 500) || null;
  try {
    await updateDoc(doc(db, 'reports', safeId), {
      status,
      resolutionNote: note,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `reports/${safeId}`);
  }
  await writeAuditLog({
    actorId,
    action: 'report.status',
    targetType: 'report',
    targetId: safeId,
    summary: `Marked report ${safeId} as "${status}"${note ? `: ${note}` : '.'}`,
  });
}

export async function deleteAdminReport(actorId: string, reportId: string): Promise<void> {
  const safeId = idSchema.parse(reportId);
  try {
    await deleteDoc(doc(db, 'reports', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `reports/${safeId}`);
  }
  await writeAuditLog({
    actorId,
    action: 'report.delete',
    targetType: 'report',
    targetId: safeId,
    summary: `Deleted moderation report ${safeId}.`,
  });
}

export async function fetchAdminGameReviews(gameId: string): Promise<GameReviewRecord[]> {
  const safeGameId = idSchema.parse(gameId);
  const path = `games/${safeGameId}/reviews`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(ADMIN_LIST_LIMIT)));
    return snap.docs
      .map((d) => d.data() as GameReviewRecord)
      .sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateAdminReviewStatus(
  actorId: string,
  gameId: string,
  userId: string,
  status: ReviewStatus,
): Promise<void> {
  const safeGameId = idSchema.parse(gameId);
  const safeUserId = idSchema.parse(userId);
  const path = `games/${safeGameId}/reviews/${safeUserId}`;
  try {
    await updateDoc(doc(db, 'games', safeGameId, 'reviews', safeUserId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
  await writeAuditLog({
    actorId,
    action: 'review.moderate',
    targetType: 'review',
    targetId: safeUserId,
    summary: `Set review status to "${status}" on game ${safeGameId}.`,
  });
}

// Achievements ---------------------------------------------------------------
export async function fetchAdminAchievements(): Promise<AchievementDefinition[]> {
  const rows = await listCollection<AchievementDefinition>('achievements');
  return rows.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

export async function saveAdminAchievement(
  actorId: string,
  payload: z.infer<typeof achievementDefinitionSchema>,
  isUpdate: boolean,
): Promise<void> {
  const validated = achievementDefinitionSchema.parse(payload);
  const ref = doc(db, 'achievements', validated.id);
  const path = `achievements/${validated.id}`;
  try {
    if (isUpdate) {
      await updateDoc(ref, {
        title: validated.title,
        description: validated.description,
        category: validated.category,
        rarity: validated.rarity,
        xpReward: validated.xpReward,
        gameId: validated.gameId ?? null,
        active: validated.active,
        order: validated.order,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...validated,
        gameId: validated.gameId ?? null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
  await writeAuditLog({
    actorId,
    action: isUpdate ? 'achievement.update' : 'achievement.create',
    targetType: 'achievement',
    targetId: validated.id,
    summary: `${isUpdate ? 'Updated' : 'Created'} achievement "${validated.title}" (+${validated.xpReward} XP).`,
  });
}

export async function deleteAdminAchievement(
  actorId: string,
  achievementId: string,
  title: string,
): Promise<void> {
  const safeId = idSchema.parse(achievementId);
  try {
    await deleteDoc(doc(db, 'achievements', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `achievements/${safeId}`);
  }
  await writeAuditLog({
    actorId,
    action: 'achievement.delete',
    targetType: 'achievement',
    targetId: safeId,
    summary: `Deleted achievement "${title}".`,
  });
}

// Leaderboards & Challenges --------------------------------------------------
export async function fetchAdminLeaderboards(): Promise<LeaderboardDefinition[]> {
  const rows = await listCollection<LeaderboardDefinition>('leaderboards');
  return rows.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

export async function saveAdminLeaderboard(
  actorId: string,
  payload: z.infer<typeof leaderboardSchema>,
  isUpdate: boolean,
): Promise<void> {
  const validated = leaderboardSchema.parse(payload);
  const ref = doc(db, 'leaderboards', validated.id);
  const path = `leaderboards/${validated.id}`;
  try {
    if (isUpdate) {
      await updateDoc(ref, {
        title: validated.title,
        description: validated.description,
        scope: validated.scope,
        gameId: validated.gameId ?? null,
        periodKey: validated.periodKey ?? null,
        sortDirection: validated.sortDirection,
        active: validated.active,
        order: validated.order,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...validated,
        gameId: validated.gameId ?? null,
        periodKey: validated.periodKey ?? null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
  await writeAuditLog({
    actorId,
    action: isUpdate ? 'leaderboard.update' : 'leaderboard.create',
    targetType: 'leaderboard',
    targetId: validated.id,
    summary: `${isUpdate ? 'Updated' : 'Created'} leaderboard "${validated.title}".`,
  });
}

export async function deleteAdminLeaderboard(
  actorId: string,
  boardId: string,
  title: string,
): Promise<void> {
  const safeId = idSchema.parse(boardId);
  try {
    await deleteDoc(doc(db, 'leaderboards', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `leaderboards/${safeId}`);
  }
  await writeAuditLog({
    actorId,
    action: 'leaderboard.delete',
    targetType: 'leaderboard',
    targetId: safeId,
    summary: `Deleted leaderboard "${title}".`,
  });
}

export async function fetchAdminChallenges(): Promise<ChallengeDefinition[]> {
  const rows = await listCollection<ChallengeDefinition>('challenges');
  return rows.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

export async function saveAdminChallenge(
  actorId: string,
  payload: z.infer<typeof challengeDefinitionSchema>,
  isUpdate: boolean,
): Promise<void> {
  const validated = challengeDefinitionSchema.parse(payload);
  const ref = doc(db, 'challenges', validated.id);
  const path = `challenges/${validated.id}`;
  try {
    if (isUpdate) {
      await updateDoc(ref, {
        title: validated.title,
        description: validated.description,
        cadence: validated.cadence,
        category: validated.category,
        xpReward: validated.xpReward,
        targetCount: validated.targetCount,
        gameId: validated.gameId ?? null,
        active: validated.active,
        order: validated.order,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...validated,
        gameId: validated.gameId ?? null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
  await writeAuditLog({
    actorId,
    action: isUpdate ? 'challenge.update' : 'challenge.create',
    targetType: 'challenge',
    targetId: validated.id,
    summary: `${isUpdate ? 'Updated' : 'Created'} challenge "${validated.title}".`,
  });
}

// Announcements --------------------------------------------------------------
export async function fetchAdminAnnouncements(): Promise<AnnouncementRecord[]> {
  const rows = await listCollection<AnnouncementRecord>('announcements');
  return rows.sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
}

export async function saveAdminAnnouncement(
  actorId: string,
  payload: z.infer<typeof announcementSchema>,
  isUpdate: boolean,
): Promise<void> {
  const validated = announcementSchema.parse(payload);
  const ref = doc(db, 'announcements', validated.id);
  const path = `announcements/${validated.id}`;
  const publishedField =
    validated.status === 'published' ? { publishedAt: serverTimestamp() } : { publishedAt: null };
  try {
    if (isUpdate) {
      await updateDoc(ref, {
        title: validated.title,
        body: validated.body,
        status: validated.status,
        ...publishedField,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...validated,
        ...publishedField,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
  await writeAuditLog({
    actorId,
    action: isUpdate ? 'announcement.update' : 'announcement.create',
    targetType: 'announcement',
    targetId: validated.id,
    summary: `${isUpdate ? 'Updated' : 'Created'} announcement "${validated.title}" (${validated.status}).`,
  });
}

export async function deleteAdminAnnouncement(
  actorId: string,
  announcementId: string,
  title: string,
): Promise<void> {
  const safeId = idSchema.parse(announcementId);
  try {
    await deleteDoc(doc(db, 'announcements', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `announcements/${safeId}`);
  }
  await writeAuditLog({
    actorId,
    action: 'announcement.delete',
    targetType: 'announcement',
    targetId: safeId,
    summary: `Deleted announcement "${title}".`,
  });
}

// Events ---------------------------------------------------------------------
export async function fetchAdminEvents(): Promise<StudioEventRecord[]> {
  const rows = await listCollection<StudioEventRecord>('events');
  return rows.sort((a, b) => a.title.localeCompare(b.title));
}

export async function saveAdminEvent(
  actorId: string,
  payload: z.infer<typeof studioEventSchema>,
  isUpdate: boolean,
): Promise<void> {
  const validated = studioEventSchema.parse(payload);
  const ref = doc(db, 'events', validated.id);
  const path = `events/${validated.id}`;
  try {
    if (isUpdate) {
      await updateDoc(ref, {
        slug: validated.slug,
        title: validated.title,
        shortDescription: validated.shortDescription,
        description: validated.description,
        status: validated.status,
        gameId: validated.gameId ?? null,
        xpBonusLabel: validated.xpBonusLabel ?? null,
        featured: validated.featured,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...validated,
        gameId: validated.gameId ?? null,
        xpBonusLabel: validated.xpBonusLabel ?? null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
  await writeAuditLog({
    actorId,
    action: isUpdate ? 'event.update' : 'event.create',
    targetType: 'event',
    targetId: validated.id,
    summary: `${isUpdate ? 'Updated' : 'Created'} event "${validated.title}" (${validated.status}).`,
  });
}

export async function deleteAdminEvent(
  actorId: string,
  eventId: string,
  title: string,
): Promise<void> {
  const safeId = idSchema.parse(eventId);
  try {
    await deleteDoc(doc(db, 'events', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `events/${safeId}`);
  }
  await writeAuditLog({
    actorId,
    action: 'event.delete',
    targetType: 'event',
    targetId: safeId,
    summary: `Deleted event "${title}".`,
  });
}

// Audit Logs -----------------------------------------------------------------
export async function fetchAdminAuditLogs(): Promise<AdminAuditLogRecord[]> {
  const rows = await listCollection<Omit<AdminAuditLogRecord, 'id'>>('auditLogs');
  return rows.sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
}
