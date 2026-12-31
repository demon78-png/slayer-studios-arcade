import { describe, expect, it } from 'vitest';
import blueprint from '../../../firebase-blueprint.json';
import rulesSource from '../../../firestore.rules?raw';
import {
  avatarAtomicUpdateSchema,
  CLOUDINARY_PUBLIC_ID_PATTERN,
  cloudinaryPublicIdSchema,
  gameSchema,
  idSchema,
  MAX_SCREENSHOTS,
  publicProfileCreateSchema,
  publicProfileUpdateSchema,
  sanitizeDisplayName,
  sanitizeOptionalHttpsUrl,
  studioAppearanceSchema,
  userPrivateCreateSchema,
  userPrivateUpdateSchema,
} from './validation';
import { buildFirestoreErrorInfo, OperationType } from './errors';

describe('Firebase blueprint, rules, and Zod validation sync', () => {
  it('defines a match block in firestore.rules for every collection path in firebase-blueprint.json', () => {
    for (const pathKey of Object.keys(blueprint.firestore)) {
      const normalized = pathKey.replace(/^\//, '');
      const segments = normalized.split('/');
      const lastCollection = segments[segments.length - 2];
      expect(lastCollection).toBeTruthy();
      expect(rulesSource).toContain(`match /${lastCollection}/`);
    }
  });

  it('rejects shadow fields (role/isAdmin/xp) on userPrivateCreateSchema', () => {
    const result = userPrivateCreateSchema.safeParse({
      uid: 'user_123',
      email: 'player@example.com',
      displayName: 'Player One',
      themePreference: 'dark',
      personalizationOptIn: false,
      role: 'admin',
      isAdmin: true,
    });
    expect(result.success).toBe(false);
  });

  it('rejects PII email injection into publicProfileCreateSchema', () => {
    const result = publicProfileCreateSchema.safeParse({
      uid: 'user_123',
      displayName: 'Player One',
      isPublic: true,
      email: 'leak@example.com',
    });
    expect(result.success).toBe(false);
  });

  it('rejects invalid or oversized document IDs', () => {
    expect(idSchema.safeParse('valid_id-123').success).toBe(true);
    expect(idSchema.safeParse('bad/slash').success).toBe(false);
    expect(idSchema.safeParse('a'.repeat(129)).success).toBe(false);
  });

  it('enforces https-only URLs and rejects javascript:/data:/http:', () => {
    expect(sanitizeOptionalHttpsUrl('https://slayerstudios.example/avatar.png')).toBe(
      'https://slayerstudios.example/avatar.png',
    );
    expect(sanitizeOptionalHttpsUrl('http://insecure.example/a.png')).toBeNull();
    expect(sanitizeOptionalHttpsUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeOptionalHttpsUrl('data:text/html,hi')).toBeNull();
  });

  it('validates game records with blueprint constraints', () => {
    expect(
      gameSchema.safeParse({
        id: 'snake-game',
        slug: 'snake-game',
        title: 'Snake Game',
        shortDescription: 'Classic arcade snake.',
        description: 'Steer the snake, eat fruit, and beat your high score.',
        categories: ['Arcade'],
        tags: ['snake', 'retro'],
        coverUrl: null,
        launchUrl: null,
        status: 'awaiting_url',
        featured: true,
        staffPick: false,
        isNew: true,
        supportsMobile: true,
        supportsDesktop: true,
        accentGradient: 'from-emerald-500 to-cyan-500',
        version: '1.0.0',
      }).success,
    ).toBe(true);

    expect(
      gameSchema.safeParse({
        id: 'bad-cats',
        slug: 'bad-cats',
        title: 'Too Many Categories',
        shortDescription: 'Invalid',
        description: 'Invalid',
        categories: ['a', 'b', 'c', 'd', 'e', 'f'],
        tags: [],
        status: 'draft',
        featured: false,
        staffPick: false,
        isNew: false,
        supportsMobile: true,
        supportsDesktop: true,
        accentGradient: 'from-violet-500 to-cyan-500',
      }).success,
    ).toBe(false);
  });

  it('sanitizes display names safely to <= 60 characters', () => {
    expect(sanitizeDisplayName('  ' + 'X'.repeat(90), 'x@example.com').length).toBe(60);
    expect(sanitizeDisplayName('', 'alex@example.com')).toBe('alex');
    expect(sanitizeDisplayName(null, null)).toBe('Slayer Player');
  });

  it('builds structured FirestoreErrorInfo payloads with required keys', () => {
    const info = buildFirestoreErrorInfo(new Error('Missing or insufficient permissions'), OperationType.GET, 'users/u1');
    expect(info.error).toContain('Missing or insufficient permissions');
    expect(info.operationType).toBe(OperationType.GET);
    expect(info.path).toBe('users/u1');
    expect(info.authInfo).toBeDefined();
  });

  it('includes default-deny safety net and verified email guard in firestore.rules', () => {
    expect(rulesSource).toContain('match /{document=**}');
    expect(rulesSource).toContain('request.auth.token.email_verified == true');
    expect(rulesSource).toContain("rules_version = '2';");
  });

  it('validates Cloudinary public IDs and rejects traversal, slashes, dots, and oversize IDs', () => {
    expect(cloudinaryPublicIdSchema.safeParse('slayer-arcade/avatars/user_123').success).toBe(true);
    expect(cloudinaryPublicIdSchema.safeParse('banner-hero-2026').success).toBe(true);
    expect(cloudinaryPublicIdSchema.safeParse('../secret').success).toBe(false);
    expect(cloudinaryPublicIdSchema.safeParse('slayer/../admin').success).toBe(false);
    expect(cloudinaryPublicIdSchema.safeParse('/leading-slash').success).toBe(false);
    expect(cloudinaryPublicIdSchema.safeParse('trailing-slash/').success).toBe(false);
    expect(cloudinaryPublicIdSchema.safeParse('double//slash').success).toBe(false);
    expect(cloudinaryPublicIdSchema.safeParse('has spaces/img').success).toBe(false);
    expect(cloudinaryPublicIdSchema.safeParse('has.ext').success).toBe(false);
    expect(cloudinaryPublicIdSchema.safeParse('a'.repeat(201)).success).toBe(false);
  });

  it('keeps Cloudinary public ID pattern synchronized across blueprint, rules, and Zod', () => {
    const blueprintPattern = blueprint.entities.StudioAppearance.properties.bannerPublicId.pattern;
    expect(new RegExp(blueprintPattern).source.replace(/\\-/g, '-')).toBe(
      CLOUDINARY_PUBLIC_ID_PATTERN.source,
    );
    expect(rulesSource).toContain(`id.matches('${blueprintPattern.replace(/\\/g, '\\\\')}')`);
  });

  it('validates studioSettings/appearance schema and firestore.rules lockdown', () => {
    expect(
      studioAppearanceSchema.safeParse({
        bannerImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/banner.webp',
        bannerPublicId: 'slayer-arcade/banner',
        updatedBy: 'admin_uid_1',
      }).success,
    ).toBe(true);

    expect(
      studioAppearanceSchema.safeParse({
        bannerImageUrl: 'http://insecure.example/banner.png',
        updatedBy: 'admin_uid_1',
      }).success,
    ).toBe(false);

    expect(
      studioAppearanceSchema.safeParse({
        bannerImageUrl: null,
        bannerPublicId: null,
        updatedBy: 'admin_uid_1',
        extraField: 'shadow',
      }).success,
    ).toBe(false);

    expect(rulesSource).toContain('match /studioSettings/{docId}');
    expect(rulesSource).toContain("allow get: if docId == 'appearance';");
    expect(rulesSource).toContain('allow list, delete: if false;');
    expect(rulesSource).toContain('isValidStudioAppearance(incoming())');
  });

  it('supports optional media fields while preserving legacy HTTPS URL compatibility', () => {
    const legacyPrivate = userPrivateCreateSchema.safeParse({
      uid: 'user_123',
      email: 'player@example.com',
      displayName: 'Legacy Player',
      photoUrl: 'https://lh3.googleusercontent.com/a/legacy-avatar',
      themePreference: 'dark',
      personalizationOptIn: false,
    });
    expect(legacyPrivate.success).toBe(true);

    const mediaPrivate = userPrivateUpdateSchema.safeParse({
      displayName: 'Media Player',
      photoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/avatars/u1.webp',
      profilePicturePublicId: 'slayer-arcade/avatars/u1',
      themePreference: 'system',
      personalizationOptIn: true,
    });
    expect(mediaPrivate.success).toBe(true);

    const mediaPublic = publicProfileUpdateSchema.safeParse({
      displayName: 'Media Player',
      avatarUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/avatars/u1.webp',
      profilePicturePublicId: 'slayer-arcade/avatars/u1',
      bannerUrl: null,
      isPublic: true,
    });
    expect(mediaPublic.success).toBe(true);

    expect(
      avatarAtomicUpdateSchema.safeParse({
        avatarUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/avatars/u1.webp',
        profilePicturePublicId: 'slayer-arcade/avatars/u1',
      }).success,
    ).toBe(true);
    expect(avatarAtomicUpdateSchema.safeParse({ avatarUrl: null, profilePicturePublicId: null }).success).toBe(true);
    expect(
      avatarAtomicUpdateSchema.safeParse({
        avatarUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/avatars/u1.webp',
        profilePicturePublicId: '../evil',
      }).success,
    ).toBe(false);
    expect(
      avatarAtomicUpdateSchema.safeParse({
        avatarUrl: 'https://res.cloudinary.com/demo/image/upload/v1/a.webp',
        role: 'admin',
      }).success,
    ).toBe(false);
  });

  it('validates game coverPublicId and enforces MAX_SCREENSHOTS = 6', () => {
    const validShots = Array.from({ length: MAX_SCREENSHOTS }, (_, i) =>
      `https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/games/s${i}.webp`,
    );
    const validShotIds = Array.from({ length: MAX_SCREENSHOTS }, (_, i) =>
      `slayer-arcade/games/s${i}`,
    );

    const ok = gameSchema.safeParse({
      id: 'snake-game',
      slug: 'snake-game',
      title: 'Snake Game',
      shortDescription: 'Classic arcade snake.',
      description: 'Steer the snake, eat fruit, and beat your high score.',
      categories: ['Arcade'],
      tags: ['snake'],
      coverUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/games/cover.webp',
      coverPublicId: 'slayer-arcade/games/cover',
      screenshots: validShots,
      screenshotPublicIds: validShotIds,
      launchUrl: null,
      status: 'awaiting_url',
      featured: true,
      staffPick: false,
      isNew: true,
      supportsMobile: true,
      supportsDesktop: true,
      accentGradient: 'from-emerald-500 to-cyan-500',
    });
    expect(ok.success).toBe(true);

    const tooMany = gameSchema.safeParse({
      id: 'snake-game',
      slug: 'snake-game',
      title: 'Snake Game',
      shortDescription: 'Classic arcade snake.',
      description: 'Steer the snake, eat fruit, and beat your high score.',
      categories: ['Arcade'],
      tags: ['snake'],
      screenshots: [...validShots, 'https://res.cloudinary.com/demo/image/upload/v1/extra.webp'],
      status: 'awaiting_url',
      featured: true,
      staffPick: false,
      isNew: true,
      supportsMobile: true,
      supportsDesktop: true,
      accentGradient: 'from-emerald-500 to-cyan-500',
    });
    expect(tooMany.success).toBe(false);
  });

  it('keeps affectedKeys allowlists in firestore.rules synchronized with M11.1 fields', () => {
    expect(rulesSource).toContain("'coverPublicId'");
    expect(rulesSource).toContain("'screenshots'");
    expect(rulesSource).toContain("'screenshotPublicIds'");
    expect(rulesSource).toContain("'profilePicturePublicId'");
    expect(rulesSource).toContain("'profilePictureUpdatedAt'");
  });

  it('validates all six screenshot array indexes (0-5) explicitly in firestore.rules', () => {
    expect(rulesSource).toContain('function isValidScreenshotUrlList(value)');
    expect(rulesSource).toContain('function isValidScreenshotPublicIdList(value)');
    for (let i = 0; i < 6; i++) {
      expect(rulesSource).toContain(`(value.size() < ${i + 1} || isValidHttpsUrl(value[${i}]))`);
      expect(rulesSource).toContain(
        `(value.size() < ${i + 1} || isValidCloudinaryPublicId(value[${i}]))`,
      );
    }
    expect(rulesSource).not.toContain('function isBoundedHttpsUrlList(');
    expect(rulesSource).not.toContain('function isBoundedPublicIdList(');
  });

  it('synchronizes unpublished status and optional publish metadata while blocking storagePrefix and entryPoint', () => {
    expect(blueprint.entities.Game.properties.status.enum).toContain('unpublished');
    expect(rulesSource).toContain("['published', 'awaiting_url', 'draft', 'unpublished', 'archived']");

    // Private storage internals must stay out of public Firestore schema and rules.
    expect('storagePrefix' in blueprint.entities.Game.properties).toBe(false);
    expect('entryPoint' in blueprint.entities.Game.properties).toBe(false);
    expect(rulesSource).not.toContain("'storagePrefix'");
    expect(rulesSource).not.toContain("'entryPoint'");

    const baseGame = {
      id: 'phase-2b-game',
      slug: 'phase-2b-game',
      title: 'Phase 2B Test Game',
      shortDescription: 'Legacy compatible game record.',
      description: 'Verifies optional publish metadata and unpublished status.',
      categories: ['Arcade'],
      tags: ['test'],
      coverUrl: null,
      launchUrl: null,
      status: 'unpublished' as const,
      featured: false,
      staffPick: false,
      isNew: false,
      supportsMobile: true,
      supportsDesktop: true,
      accentGradient: 'from-violet-500 to-cyan-500',
    };

    expect(gameSchema.safeParse(baseGame).success).toBe(true);
    expect(
      gameSchema.safeParse({
        ...baseGame,
        status: 'published',
        activeBuildId: 'bld_abc123',
        buildSizeBytes: 2048,
        buildFileCount: 3,
        publishOperationId: 'idem-publish-0001',
        publishFencingToken: 1,
      }).success,
    ).toBe(true);
    expect(gameSchema.safeParse({ ...baseGame, storagePrefix: 'games/x/y/' }).success).toBe(false);
    expect(gameSchema.safeParse({ ...baseGame, entryPoint: 'index.html' }).success).toBe(false);
    expect(gameSchema.safeParse({ ...baseGame, publishOperationId: 'bad@example.test' }).success).toBe(false);

    for (const field of [
      'activeBuildId',
      'buildSizeBytes',
      'buildFileCount',
      'publishedAt',
      'publishOperationId',
      'publishFencingToken',
    ]) {
      expect(field in blueprint.entities.Game.properties).toBe(true);
      expect(rulesSource).toContain(`'${field}'`);
    }
  });
});
