import { z } from 'zod';

/**
 * Constants synchronized verbatim with firebase-blueprint.json and firestore.rules.
 */
export const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const HTTPS_URL_PATTERN = /^https:\/\/[^\s<>"']+$/;
export const CLOUDINARY_PUBLIC_ID_PATTERN = /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/;
export const PUBLISH_OPERATION_ID_PATTERN = /^[a-zA-Z0-9._-]+$/;

export const MAX_ID_LENGTH = 128;
export const MAX_SLUG_LENGTH = 80;
export const MAX_DISPLAY_NAME_LENGTH = 60;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_URL_LENGTH = 500;
export const MAX_CLOUDINARY_PUBLIC_ID_LENGTH = 200;
export const MAX_BIO_LENGTH = 280;
export const MAX_TITLE_LENGTH = 80;
export const MAX_SHORT_DESC_LENGTH = 200;
export const MAX_DESC_LENGTH = 2000;
export const MAX_CATEGORIES = 5;
export const MAX_TAGS = 12;
export const MAX_SCREENSHOTS = 6;
export const MAX_FEATURED_ACHIEVEMENTS = 6;
export const MAX_SAVE_KEYS = 50;
export const MIN_PUBLISH_OP_ID_LENGTH = 8;
export const MAX_BUILD_SIZE_BYTES = 524_288_000;
export const MAX_BUILD_FILE_COUNT = 2000;
export const MAX_PUBLISH_FENCING_TOKEN = 1_000_000_000;

export const idSchema = z
  .string()
  .min(1)
  .max(MAX_ID_LENGTH)
  .regex(ID_PATTERN, 'ID may contain only letters, numbers, underscores, and hyphens.');

export const slugSchema = z
  .string()
  .min(1)
  .max(MAX_SLUG_LENGTH)
  .regex(SLUG_PATTERN, 'Slug must be lowercase kebab-case.');

export const httpsUrlSchema = z
  .string()
  .min(8)
  .max(MAX_URL_LENGTH)
  .regex(HTTPS_URL_PATTERN, 'URL must use https:// with no whitespace or HTML characters.');

export const cloudinaryPublicIdSchema = z
  .string()
  .min(1)
  .max(MAX_CLOUDINARY_PUBLIC_ID_LENGTH)
  .regex(
    CLOUDINARY_PUBLIC_ID_PATTERN,
    'Public ID may contain only letters, numbers, underscores, hyphens, and single forward slashes with no path traversal.',
  );

export const themePreferenceSchema = z.enum(['dark', 'light', 'system']);

export const userPrivateCreateSchema = z
  .object({
    uid: idSchema,
    email: z.string().email().min(3).max(MAX_EMAIL_LENGTH),
    displayName: z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH),
    photoUrl: httpsUrlSchema.nullable().optional(),
    profilePicturePublicId: cloudinaryPublicIdSchema.nullable().optional(),
    themePreference: themePreferenceSchema,
    personalizationOptIn: z.boolean(),
    locale: z.string().min(2).max(20).nullable().optional(),
  })
  .strict();

export const publicProfileCreateSchema = z
  .object({
    uid: idSchema,
    displayName: z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH),
    bio: z.string().max(MAX_BIO_LENGTH).nullable().optional(),
    avatarUrl: httpsUrlSchema.nullable().optional(),
    profilePicturePublicId: cloudinaryPublicIdSchema.nullable().optional(),
    bannerUrl: httpsUrlSchema.nullable().optional(),
    isPublic: z.boolean(),
    featuredAchievementIds: z.array(idSchema).max(MAX_FEATURED_ACHIEVEMENTS).optional(),
  })
  .strict();

export const userPrivateUpdateSchema = z
  .object({
    displayName: z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH),
    photoUrl: httpsUrlSchema.nullable().optional(),
    profilePicturePublicId: cloudinaryPublicIdSchema.nullable().optional(),
    themePreference: themePreferenceSchema,
    personalizationOptIn: z.boolean(),
    locale: z.string().trim().min(2).max(20).nullable().optional(),
  })
  .strict();

export const publicProfileUpdateSchema = z
  .object({
    displayName: z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH),
    bio: z.string().max(MAX_BIO_LENGTH).nullable().optional(),
    avatarUrl: httpsUrlSchema.nullable().optional(),
    profilePicturePublicId: cloudinaryPublicIdSchema.nullable().optional(),
    bannerUrl: httpsUrlSchema.nullable().optional(),
    isPublic: z.boolean(),
    featuredAchievementIds: z.array(idSchema).max(MAX_FEATURED_ACHIEVEMENTS).optional(),
  })
  .strict();

export const avatarAtomicUpdateSchema = z
  .object({
    avatarUrl: httpsUrlSchema.nullable(),
    profilePicturePublicId: cloudinaryPublicIdSchema.nullable().optional(),
  })
  .strict();

export const studioAppearanceSchema = z
  .object({
    bannerImageUrl: httpsUrlSchema.nullable().optional(),
    bannerPublicId: cloudinaryPublicIdSchema.nullable().optional(),
    updatedBy: idSchema,
  })
  .strict();

export const favoriteCreateSchema = z
  .object({
    userId: idSchema,
    gameId: idSchema,
  })
  .strict();

export const historyCreateSchema = z
  .object({
    userId: idSchema,
    gameId: idSchema,
    playCount: z.literal(1),
  })
  .strict();

export const gameSchema = z
  .object({
    id: idSchema,
    slug: slugSchema,
    title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    shortDescription: z.string().trim().min(1).max(MAX_SHORT_DESC_LENGTH),
    description: z.string().trim().min(1).max(MAX_DESC_LENGTH),
    categories: z.array(z.string().min(1).max(60)).max(MAX_CATEGORIES),
    tags: z.array(z.string().min(1).max(60)).max(MAX_TAGS),
    coverUrl: httpsUrlSchema.nullable().optional(),
    coverPublicId: cloudinaryPublicIdSchema.nullable().optional(),
    screenshots: z.array(httpsUrlSchema).max(MAX_SCREENSHOTS).optional(),
    screenshotPublicIds: z.array(cloudinaryPublicIdSchema).max(MAX_SCREENSHOTS).optional(),
    launchUrl: httpsUrlSchema.nullable().optional(),
    status: z.enum(['published', 'awaiting_url', 'draft', 'unpublished', 'archived']),
    featured: z.boolean(),
    staffPick: z.boolean(),
    isNew: z.boolean(),
    supportsMobile: z.boolean(),
    supportsDesktop: z.boolean(),
    accentGradient: z.string().min(1).max(120),
    version: z.string().min(1).max(40).nullable().optional(),
    activeBuildId: idSchema.nullable().optional(),
    buildSizeBytes: z.number().int().min(0).max(MAX_BUILD_SIZE_BYTES).nullable().optional(),
    buildFileCount: z.number().int().min(0).max(MAX_BUILD_FILE_COUNT).nullable().optional(),
    publishOperationId: z
      .string()
      .min(MIN_PUBLISH_OP_ID_LENGTH)
      .max(MAX_ID_LENGTH)
      .regex(
        PUBLISH_OPERATION_ID_PATTERN,
        'Publish operation ID must be an opaque key containing only letters, numbers, dots, underscores, and hyphens.',
      )
      .nullable()
      .optional(),
    publishFencingToken: z
      .number()
      .int()
      .min(1)
      .max(MAX_PUBLISH_FENCING_TOKEN)
      .nullable()
      .optional(),
  })
  .strict();

export const achievementCategorySchema = z.enum([
  'platform',
  'gameplay',
  'social',
  'collection',
  'event',
]);

export const achievementRaritySchema = z.enum(['common', 'rare', 'epic', 'legendary']);

export const xpLedgerSourceSchema = z.enum([
  'achievement',
  'challenge',
  'event',
  'session',
  'adjustment',
]);

export const achievementDefinitionSchema = z
  .object({
    id: idSchema,
    title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    description: z.string().trim().min(1).max(240),
    category: achievementCategorySchema,
    rarity: achievementRaritySchema,
    xpReward: z.number().int().min(1).max(10000),
    gameId: idSchema.nullable().optional(),
    active: z.boolean(),
    order: z.number().int().min(0).max(10000),
  })
  .strict();

export const playerProgressionSchema = z
  .object({
    userId: idSchema,
    totalXp: z.number().int().min(0),
    level: z.number().int().min(1),
    unlockedCount: z.number().int().min(0),
  })
  .strict();

export const xpLedgerEntrySchema = z
  .object({
    userId: idSchema,
    eventId: idSchema,
    source: xpLedgerSourceSchema,
    amount: z.number().int(),
    referenceId: idSchema,
  })
  .strict();

export const periodKeySchema = z
  .string()
  .min(1)
  .max(40)
  .regex(ID_PATTERN, 'Period key may contain only letters, numbers, underscores, and hyphens.');

export const leaderboardSchema = z
  .object({
    id: idSchema,
    title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    description: z.string().trim().min(1).max(240),
    scope: z.enum(['global', 'game', 'weekly', 'monthly', 'event']),
    gameId: idSchema.nullable().optional(),
    periodKey: periodKeySchema.nullable().optional(),
    sortDirection: z.enum(['desc', 'asc']),
    active: z.boolean(),
    order: z.number().int().min(0).max(10000),
  })
  .strict();

export const leaderboardEntrySchema = z
  .object({
    boardId: idSchema,
    userId: idSchema,
    displayName: z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH),
    avatarUrl: httpsUrlSchema.nullable().optional(),
    score: z.number().finite(),
    gameId: idSchema.nullable().optional(),
    periodKey: periodKeySchema.nullable().optional(),
    verified: z.boolean(),
  })
  .strict();

export const challengeDefinitionSchema = z
  .object({
    id: idSchema,
    title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    description: z.string().trim().min(1).max(240),
    cadence: z.enum(['daily', 'weekly', 'seasonal', 'event']),
    category: z.enum(['gameplay', 'collection', 'social', 'streak', 'event']),
    xpReward: z.number().int().min(1).max(10000),
    targetCount: z.number().int().min(1).max(100000),
    gameId: idSchema.nullable().optional(),
    active: z.boolean(),
    order: z.number().int().min(0).max(10000),
  })
  .strict();

export const challengeProgressSchema = z
  .object({
    userId: idSchema,
    challengeId: idSchema,
    periodKey: periodKeySchema,
    currentCount: z.number().int().min(0),
    targetCount: z.number().int().min(1),
    status: z.enum(['in_progress', 'completed', 'claimed']),
    claimEventId: idSchema.nullable().optional(),
  })
  .strict();

export const studioEventSchema = z
  .object({
    id: idSchema,
    slug: slugSchema,
    title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    shortDescription: z.string().trim().min(1).max(MAX_SHORT_DESC_LENGTH),
    description: z.string().trim().min(1).max(MAX_DESC_LENGTH),
    status: z.enum(['scheduled', 'live', 'ended', 'archived']),
    gameId: idSchema.nullable().optional(),
    xpBonusLabel: z.string().trim().min(1).max(40).nullable().optional(),
    featured: z.boolean(),
  })
  .strict();

export const gameReviewWriteSchema = z
  .object({
    userId: idSchema,
    gameId: idSchema,
    authorName: z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH),
    rating: z.number().int().min(1).max(5),
    title: z.string().trim().max(80).nullable().optional(),
    body: z.string().trim().min(1).max(1000),
  })
  .strict();

export const moderationReportCreateSchema = z
  .object({
    id: idSchema,
    reporterId: idSchema,
    targetType: z.enum(['game', 'review', 'player', 'bug']),
    targetId: idSchema,
    reason: z.enum(['broken_build', 'inappropriate', 'cheating', 'spam', 'other']),
    details: z.string().trim().min(1).max(1000),
  })
  .strict();

export const announcementSchema = z
  .object({
    id: idSchema,
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(4000),
    status: z.enum(['draft', 'published', 'archived']),
    authorId: idSchema,
  })
  .strict();

export function sanitizeDisplayName(rawName: string | null | undefined, email: string | null | undefined): string {
  const fromProfile = rawName?.trim() ?? '';
  if (fromProfile.length > 0) {
    return fromProfile.slice(0, MAX_DISPLAY_NAME_LENGTH);
  }
  const fromEmail = email?.split('@')[0]?.trim() ?? '';
  if (fromEmail.length > 0) {
    return fromEmail.slice(0, MAX_DISPLAY_NAME_LENGTH);
  }
  return 'Slayer Player';
}

export function sanitizeOptionalHttpsUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  const parsed = httpsUrlSchema.safeParse(trimmed);
  return parsed.success ? parsed.data : null;
}
