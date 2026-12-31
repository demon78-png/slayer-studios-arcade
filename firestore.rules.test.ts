/**
 * Firestore Security Rules Emulator Test Suite
 *
 * Uses an offline-only `demo-` project ID so tests can never touch production Firebase.
 * Run via:
 *   npx firebase-tools@16.0.1 emulators:exec --project demo-slayer-arcade-rules --only firestore "npx vitest run firestore.rules.test.ts"
 *
 * Requires Java 25 (per firebase-tools v16) and @firebase/rules-unit-testing.
 * Excluded from default `npm test` (`vitest run src/`) because Java is not installed
 * in the hosted preview container; runs automatically in GitHub Actions
 * (`.github/workflows/firestore-emulator.yml`).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

const DEMO_PROJECT_ID = 'demo-slayer-arcade-rules';
const BOOTSTRAPPED_OWNER_EMAIL = 'danny2010qwert@gmail.com';
const VALID_GAME_ID = 'snake-game';

function validGamePayload(overrides: Record<string, unknown> = {}) {
  return {
    id: VALID_GAME_ID,
    slug: 'snake-game',
    title: 'Snake Game',
    shortDescription: 'Classic arcade snake.',
    description: 'Steer the snake, eat fruit, and beat your high score.',
    categories: ['Arcade'],
    tags: ['snake', 'retro'],
    coverUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/games/cover.webp',
    launchUrl: null,
    status: 'published',
    featured: true,
    staffPick: false,
    isNew: true,
    supportsMobile: true,
    supportsDesktop: true,
    accentGradient: 'from-emerald-500 to-cyan-500',
    version: '1.0.0',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function sixValidScreenshotUrls(): string[] {
  return Array.from(
    { length: 6 },
    (_, i) => `https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/games/shot-${i}.webp`,
  );
}

function sixValidScreenshotPublicIds(): string[] {
  return Array.from({ length: 6 }, (_, i) => `slayer-arcade/games/shot-${i}`);
}

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: DEMO_PROJECT_ID,
    firestore: {
      rules: readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8'),
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

afterAll(async () => {
  await testEnv.cleanup();
});

describe('Slayer Arcade Firestore Rules — Core Security & RBAC', () => {
  it('denies privilege escalation shadow fields on /users/{uid}', async () => {
    const db = testEnv
      .authenticatedContext('attacker_1', { email: 'a@example.com', email_verified: true })
      .firestore();
    await assertFails(
      setDoc(doc(db, 'users', 'attacker_1'), {
        uid: 'attacker_1',
        email: 'a@example.com',
        displayName: 'Attacker',
        themePreference: 'dark',
        personalizationOptIn: true,
        role: 'admin',
        isAdmin: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('denies self-assigned /staffRoles/{uid}', async () => {
    const db = testEnv
      .authenticatedContext('attacker_1', { email: 'a@example.com', email_verified: true })
      .firestore();
    await assertFails(
      setDoc(doc(db, 'staffRoles', 'attacker_1'), {
        uid: 'attacker_1',
        role: 'owner',
        assignedBy: 'attacker_1',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('denies spoofed admin email when email_verified is false', async () => {
    const db = testEnv
      .authenticatedContext('spoof_1', {
        email: BOOTSTRAPPED_OWNER_EMAIL,
        email_verified: false,
      })
      .firestore();
    await assertFails(setDoc(doc(db, 'games', 'hacked-game'), validGamePayload({ id: 'hacked-game' })));
  });

  it('denies unverified user profile create/update and allows verified owner', async () => {
    const unverifiedDb = testEnv
      .authenticatedContext('player_unv', { email: 'u@example.com', email_verified: false })
      .firestore();
    await assertFails(
      setDoc(doc(unverifiedDb, 'users', 'player_unv'), {
        uid: 'player_unv',
        email: 'u@example.com',
        displayName: 'Unverified',
        themePreference: 'dark',
        personalizationOptIn: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );

    const verifiedDb = testEnv
      .authenticatedContext('player_1', { email: 'p1@example.com', email_verified: true })
      .firestore();
    await assertSucceeds(
      setDoc(doc(verifiedDb, 'users', 'player_1'), {
        uid: 'player_1',
        email: 'p1@example.com',
        displayName: 'Player One',
        themePreference: 'dark',
        personalizationOptIn: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('denies cross-user PII read, profile modification, and email injection into publicProfiles', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'users', 'victim_1'), {
        uid: 'victim_1',
        email: 'victim@example.com',
        displayName: 'Victim',
        themePreference: 'dark',
        personalizationOptIn: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await setDoc(doc(db, 'publicProfiles', 'victim_1'), {
        uid: 'victim_1',
        displayName: 'Victim',
        isPublic: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });

    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonDb, 'users', 'victim_1')));
    await assertSucceeds(getDoc(doc(anonDb, 'publicProfiles', 'victim_1')));

    const attackerDb = testEnv
      .authenticatedContext('attacker_1', { email: 'a@example.com', email_verified: true })
      .firestore();
    await assertFails(getDoc(doc(attackerDb, 'users', 'victim_1')));
    await assertFails(
      updateDoc(doc(attackerDb, 'users', 'victim_1'), {
        displayName: 'Hacked',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(attackerDb, 'publicProfiles', 'victim_1'), {
        displayName: 'Hacked',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      setDoc(doc(attackerDb, 'publicProfiles', 'attacker_1'), {
        uid: 'attacker_1',
        displayName: 'Attacker',
        isPublic: true,
        email: 'leak@example.com',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('denies forged achievements and playHistory count jumps', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', 'player_1', 'history', VALID_GAME_ID), {
        userId: 'player_1',
        gameId: VALID_GAME_ID,
        playCount: 1,
        lastPlayedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });
    const db = testEnv
      .authenticatedContext('player_1', { email: 'p1@example.com', email_verified: true })
      .firestore();
    await assertFails(
      setDoc(doc(db, 'users', 'player_1', 'achievements', 'first-win'), {
        userId: 'player_1',
        achievementId: 'first-win',
        unlockedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(db, 'users', 'player_1', 'history', VALID_GAME_ID), {
        playCount: 9999,
        lastPlayedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('allows anonymous read of published games only and denies draft/admin writes', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'games', 'pub-game'), validGamePayload({ id: 'pub-game', slug: 'pub-game', status: 'published' }));
      await setDoc(doc(db, 'games', 'draft-game'), validGamePayload({ id: 'draft-game', slug: 'draft-game', status: 'draft' }));
    });
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anonDb, 'games', 'pub-game')));
    await assertFails(getDoc(doc(anonDb, 'games', 'draft-game')));
    await assertSucceeds(getDocs(query(collection(anonDb, 'games'), where('status', '==', 'published'))));
    await assertFails(getDocs(collection(anonDb, 'games')));
    await assertFails(setDoc(doc(anonDb, 'games', 'anon-game'), validGamePayload({ id: 'anon-game' })));
  });

  it('allows verified staff admin and bootstrapped owner to manage games, denies non-admin & unverified staff', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'staffRoles', 'staff_admin'), {
        uid: 'staff_admin',
        role: 'admin',
        assignedBy: 'owner_1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });

    const ownerDb = testEnv
      .authenticatedContext('owner_1', { email: BOOTSTRAPPED_OWNER_EMAIL, email_verified: true })
      .firestore();
    await assertSucceeds(setDoc(doc(ownerDb, 'games', 'owner-game'), validGamePayload({ id: 'owner-game', slug: 'owner-game' })));

    const staffDb = testEnv
      .authenticatedContext('staff_admin', { email: 'staff@example.com', email_verified: true })
      .firestore();
    await assertSucceeds(setDoc(doc(staffDb, 'games', 'staff-game'), validGamePayload({ id: 'staff-game', slug: 'staff-game' })));

    const unverifiedStaffDb = testEnv
      .authenticatedContext('staff_admin', { email: 'staff@example.com', email_verified: false })
      .firestore();
    await assertFails(setDoc(doc(unverifiedStaffDb, 'games', 'bad-staff-game'), validGamePayload({ id: 'bad-staff-game', slug: 'bad-staff-game' })));

    const playerDb = testEnv
      .authenticatedContext('player_1', { email: 'p1@example.com', email_verified: true })
      .firestore();
    await assertFails(setDoc(doc(playerDb, 'games', 'player-game'), validGamePayload({ id: 'player-game', slug: 'player-game' })));
  });
});

describe('Slayer Arcade Firestore Rules — Studio Appearance', () => {
  it('enforces get/list/create/update/delete permissions and payload validation', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    const playerDb = testEnv
      .authenticatedContext('player_1', { email: 'p1@example.com', email_verified: true })
      .firestore();
    const ownerDb = testEnv
      .authenticatedContext('owner_1', { email: BOOTSTRAPPED_OWNER_EMAIL, email_verified: true })
      .firestore();

    // Non-appearance doc get denied, list denied even for admin.
    await assertFails(getDoc(doc(anonDb, 'studioSettings', 'other')));
    await assertFails(getDocs(collection(ownerDb, 'studioSettings')));

    // Player cannot create appearance.
    await assertFails(
      setDoc(doc(playerDb, 'studioSettings', 'appearance'), {
        bannerImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/banner.webp',
        bannerPublicId: 'slayer-arcade/banner',
        updatedBy: 'player_1',
        updatedAt: serverTimestamp(),
      }),
    );

    // Invalid payloads rejected even for admin.
    await assertFails(
      setDoc(doc(ownerDb, 'studioSettings', 'appearance'), {
        bannerImageUrl: 'http://insecure.example/banner.png',
        bannerPublicId: 'slayer-arcade/banner',
        updatedBy: 'owner_1',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      setDoc(doc(ownerDb, 'studioSettings', 'appearance'), {
        bannerImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/banner.webp',
        bannerPublicId: '../traversal',
        updatedBy: 'owner_1',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      setDoc(doc(ownerDb, 'studioSettings', 'appearance'), {
        bannerImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/banner.webp',
        bannerPublicId: 'slayer-arcade/banner',
        updatedBy: 'someone_else',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      setDoc(doc(ownerDb, 'studioSettings', 'appearance'), {
        bannerImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/banner.webp',
        bannerPublicId: 'slayer-arcade/banner',
        updatedBy: 'owner_1',
        updatedAt: serverTimestamp(),
        shadowField: true,
      }),
    );

    // Valid admin create succeeds; public single-doc get succeeds.
    await assertSucceeds(
      setDoc(doc(ownerDb, 'studioSettings', 'appearance'), {
        bannerImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/banner.webp',
        bannerPublicId: 'slayer-arcade/banner',
        updatedBy: 'owner_1',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(getDoc(doc(anonDb, 'studioSettings', 'appearance')));

    // Valid admin update succeeds; delete denied even for admin.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'studioSettings', 'appearance'), {
        bannerImageUrl: 'https://res.cloudinary.com/demo/image/upload/v2/slayer-arcade/banner-v2.webp',
        bannerPublicId: 'slayer-arcade/banner-v2',
        updatedBy: 'owner_1',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(deleteDoc(doc(ownerDb, 'studioSettings', 'appearance')));
  });
});

describe('Slayer Arcade Firestore Rules — Screenshot Arrays (Indexes 0–5)', () => {
  it('accepts valid 0-element and 6-element screenshot arrays and rejects 7 elements', async () => {
    const ownerDb = testEnv
      .authenticatedContext('owner_1', { email: BOOTSTRAPPED_OWNER_EMAIL, email_verified: true })
      .firestore();

    await assertSucceeds(
      setDoc(
        doc(ownerDb, 'games', 'empty-shots'),
        validGamePayload({ id: 'empty-shots', slug: 'empty-shots', screenshots: [], screenshotPublicIds: [] }),
      ),
    );

    await assertSucceeds(
      setDoc(
        doc(ownerDb, 'games', 'six-shots'),
        validGamePayload({
          id: 'six-shots',
          slug: 'six-shots',
          screenshots: sixValidScreenshotUrls(),
          screenshotPublicIds: sixValidScreenshotPublicIds(),
        }),
      ),
    );

    await assertFails(
      setDoc(
        doc(ownerDb, 'games', 'seven-urls'),
        validGamePayload({
          id: 'seven-urls',
          slug: 'seven-urls',
          screenshots: [...sixValidScreenshotUrls(), 'https://res.cloudinary.com/demo/extra.webp'],
        }),
      ),
    );

    await assertFails(
      setDoc(
        doc(ownerDb, 'games', 'seven-ids'),
        validGamePayload({
          id: 'seven-ids',
          slug: 'seven-ids',
          screenshotPublicIds: [...sixValidScreenshotPublicIds(), 'slayer-arcade/games/extra'],
        }),
      ),
    );
  });

  for (let idx = 0; idx < 6; idx++) {
    it(`rejects invalid screenshot URLs at index ${idx} (http, >500 chars, non-string, javascript:)`, async () => {
      const ownerDb = testEnv
        .authenticatedContext('owner_1', { email: BOOTSTRAPPED_OWNER_EMAIL, email_verified: true })
        .firestore();

      const badValues: unknown[] = [
        'http://insecure.example/shot.png',
        `https://res.cloudinary.com/demo/${'a'.repeat(480)}.webp`,
        12345,
        'javascript:alert(1)',
      ];

      for (let v = 0; v < badValues.length; v++) {
        const shots: unknown[] = sixValidScreenshotUrls();
        shots[idx] = badValues[v];
        const gameId = `bad-url-${idx}-${v}`;
        await assertFails(
          setDoc(
            doc(ownerDb, 'games', gameId),
            validGamePayload({ id: gameId, slug: gameId, screenshots: shots }),
          ),
        );
      }
    });

    it(`rejects invalid Cloudinary screenshotPublicIds at index ${idx} (traversal, >200 chars, non-string, double slash)`, async () => {
      const ownerDb = testEnv
        .authenticatedContext('owner_1', { email: BOOTSTRAPPED_OWNER_EMAIL, email_verified: true })
        .firestore();

      const badIds: unknown[] = [
        '../secret/path',
        'a'.repeat(201),
        999,
        'slayer-arcade//double',
      ];

      for (let v = 0; v < badIds.length; v++) {
        const ids: unknown[] = sixValidScreenshotPublicIds();
        ids[idx] = badIds[v];
        const gameId = `bad-id-${idx}-${v}`;
        await assertFails(
          setDoc(
            doc(ownerDb, 'games', gameId),
            validGamePayload({ id: gameId, slug: gameId, screenshotPublicIds: ids }),
          ),
        );
      }
    });
  }

  it('rejects shadow fields and invalid coverPublicId on games', async () => {
    const ownerDb = testEnv
      .authenticatedContext('owner_1', { email: BOOTSTRAPPED_OWNER_EMAIL, email_verified: true })
      .firestore();

    await assertFails(
      setDoc(
        doc(ownerDb, 'games', 'bad-cover-id'),
        validGamePayload({ id: 'bad-cover-id', slug: 'bad-cover-id', coverPublicId: '/leading-slash' }),
      ),
    );
    await assertFails(
      setDoc(
        doc(ownerDb, 'games', 'shadow-game'),
        validGamePayload({ id: 'shadow-game', slug: 'shadow-game', extraShadow: true }),
      ),
    );
  });
});

describe('Slayer Arcade Firestore Rules — Legacy Compatibility & Atomic Avatar Batch', () => {
  it('preserves compatibility with legacy game and profile records missing M11.1 fields', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'games', 'legacy-game'), {
        id: 'legacy-game',
        slug: 'legacy-game',
        title: 'Legacy Game',
        shortDescription: 'Legacy short description.',
        description: 'Legacy full description.',
        categories: ['Arcade'],
        tags: ['classic'],
        coverUrl: 'https://example.com/legacy-cover.png',
        launchUrl: null,
        status: 'published',
        featured: false,
        staffPick: false,
        isNew: false,
        supportsMobile: true,
        supportsDesktop: true,
        accentGradient: 'from-violet-500 to-cyan-500',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await setDoc(doc(db, 'users', 'legacy_user'), {
        uid: 'legacy_user',
        email: 'legacy@example.com',
        displayName: 'Legacy Player',
        photoUrl: 'https://lh3.googleusercontent.com/a/legacy',
        themePreference: 'dark',
        personalizationOptIn: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await setDoc(doc(db, 'publicProfiles', 'legacy_user'), {
        uid: 'legacy_user',
        displayName: 'Legacy Player',
        avatarUrl: 'https://lh3.googleusercontent.com/a/legacy',
        isPublic: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });

    const ownerDb = testEnv
      .authenticatedContext('owner_1', { email: BOOTSTRAPPED_OWNER_EMAIL, email_verified: true })
      .firestore();
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'legacy-game'), {
        title: 'Legacy Game Updated',
        updatedAt: serverTimestamp(),
      }),
    );

    const legacyDb = testEnv
      .authenticatedContext('legacy_user', { email: 'legacy@example.com', email_verified: true })
      .firestore();
    await assertSucceeds(
      updateDoc(doc(legacyDb, 'users', 'legacy_user'), {
        displayName: 'Legacy Renamed',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(legacyDb, 'publicProfiles', 'legacy_user'), {
        displayName: 'Legacy Renamed',
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('allows atomic writeBatch avatar update and removal, and rejects invalid IDs, backdated timestamps, or shadow fields', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'users', 'player_1'), {
        uid: 'player_1',
        email: 'p1@example.com',
        displayName: 'Player One',
        themePreference: 'dark',
        personalizationOptIn: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await setDoc(doc(db, 'publicProfiles', 'player_1'), {
        uid: 'player_1',
        displayName: 'Player One',
        isPublic: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });

    const db = testEnv
      .authenticatedContext('player_1', { email: 'p1@example.com', email_verified: true })
      .firestore();

    // Valid atomic avatar set
    const setBatch = writeBatch(db);
    setBatch.update(doc(db, 'users', 'player_1'), {
      photoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/avatars/player_1.webp',
      profilePicturePublicId: 'slayer-arcade/avatars/player_1',
      profilePictureUpdatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    setBatch.update(doc(db, 'publicProfiles', 'player_1'), {
      avatarUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/avatars/player_1.webp',
      profilePicturePublicId: 'slayer-arcade/avatars/player_1',
      profilePictureUpdatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(setBatch.commit());

    // Valid atomic avatar clear
    const clearBatch = writeBatch(db);
    clearBatch.update(doc(db, 'users', 'player_1'), {
      photoUrl: null,
      profilePicturePublicId: null,
      profilePictureUpdatedAt: null,
      updatedAt: serverTimestamp(),
    });
    clearBatch.update(doc(db, 'publicProfiles', 'player_1'), {
      avatarUrl: null,
      profilePicturePublicId: null,
      profilePictureUpdatedAt: null,
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(clearBatch.commit());

    // Invalid Cloudinary public ID rejected
    await assertFails(
      updateDoc(doc(db, 'users', 'player_1'), {
        profilePicturePublicId: '../evil',
        updatedAt: serverTimestamp(),
      }),
    );

    // Backdated client timestamp rejected
    await assertFails(
      updateDoc(doc(db, 'users', 'player_1'), {
        profilePictureUpdatedAt: new Date('2020-01-01T00:00:00Z'),
        updatedAt: serverTimestamp(),
      }),
    );

    // Shadow field rejected on publicProfiles update
    await assertFails(
      updateDoc(doc(db, 'publicProfiles', 'player_1'), {
        avatarUrl: 'https://res.cloudinary.com/demo/image/upload/v1/slayer-arcade/avatars/p1.webp',
        role: 'admin',
        updatedAt: serverTimestamp(),
      }),
    );
  });
});

describe('Slayer Arcade Firestore Rules — M12 Phase 2B.1.2 Publication Hardening', () => {
  const OWNER_CTX = { email: BOOTSTRAPPED_OWNER_EMAIL, email_verified: true };
  const PLAYER_CTX = { email: 'p1@example.com', email_verified: true };
  const BUILD_URL = 'https://games.workers.dev/g/pub-sec/bld_1/index.html';
  const BUILD_URL_2 = 'https://games.workers.dev/g/pub-sec/bld_2/index.html';

  async function seedLegacyGame(gameId: string, overrides: Record<string, unknown> = {}) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'games', gameId), {
        id: gameId,
        slug: gameId,
        title: 'Legacy Title',
        shortDescription: 'Legacy short description.',
        description: 'Legacy full description.',
        categories: ['Arcade'],
        tags: ['retro'],
        coverUrl: 'https://example.com/cover.webp',
        launchUrl: null,
        status: 'draft',
        featured: false,
        staffPick: false,
        isNew: false,
        supportsMobile: true,
        supportsDesktop: true,
        accentGradient: 'from-violet-500 to-cyan-500',
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
        ...overrides,
      });
    });
  }

  it('restricts unpublished games to authorized admins only', async () => {
    await seedLegacyGame('unpub-game', { status: 'unpublished', launchUrl: null });
    await seedLegacyGame('live-game', { status: 'published', launchUrl: 'https://example.com/play' });

    const anonDb = testEnv.unauthenticatedContext().firestore();
    const playerDb = testEnv.authenticatedContext('player_1', PLAYER_CTX).firestore();
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();

    await assertFails(getDoc(doc(anonDb, 'games', 'unpub-game')));
    await assertFails(getDocs(query(collection(anonDb, 'games'), where('status', '==', 'unpublished'))));
    await assertFails(getDoc(doc(playerDb, 'games', 'unpub-game')));
    await assertFails(getDocs(query(collection(playerDb, 'games'), where('status', '==', 'unpublished'))));

    await assertSucceeds(getDoc(doc(anonDb, 'games', 'live-game')));
    await assertSucceeds(getDoc(doc(ownerDb, 'games', 'unpub-game')));
    await assertSucceeds(getDocs(query(collection(ownerDb, 'games'), where('status', '==', 'unpublished'))));
  });

  it('requires new game documents to start without publication metadata or incoherent unpublished launchUrl', async () => {
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();

    const forbiddenInitialFields: Array<[string, Record<string, unknown>]> = [
      ['create-token', { publishFencingToken: 1 }],
      ['create-opid', { publishOperationId: 'idem_create_01' }],
      ['create-build', { activeBuildId: 'bld_1' }],
      ['create-size', { buildSizeBytes: 100 }],
      ['create-count', { buildFileCount: 2 }],
      ['create-pub-at', { publishedAt: serverTimestamp() }],
      ['create-unpub-url', { status: 'unpublished', launchUrl: 'https://example.com/stale' }],
    ];

    for (const [gameId, extra] of forbiddenInitialFields) {
      await assertFails(
        setDoc(doc(ownerDb, 'games', gameId), validGamePayload({ id: gameId, slug: gameId, ...extra })),
      );
    }

    // Valid new doc with omitted or null publication metadata succeeds.
    await assertSucceeds(
      setDoc(
        doc(ownerDb, 'games', 'fresh-draft'),
        validGamePayload({
          id: 'fresh-draft',
          slug: 'fresh-draft',
          status: 'draft',
          activeBuildId: null,
          buildSizeBytes: null,
          buildFileCount: null,
          publishedAt: null,
          publishOperationId: null,
          publishFencingToken: null,
        }),
      ),
    );
  });

  it('rejects storagePrefix, entryPoint, invalid publishOperationId, and out-of-bounds metadata', async () => {
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();
    await seedLegacyGame('bad-meta-target');

    for (const extra of [
      { storagePrefix: 'games/bad/bld_1/' },
      { entryPoint: 'index.html' },
    ]) {
      await assertFails(
        setDoc(
          doc(ownerDb, 'games', 'private-field-create'),
          validGamePayload({ id: 'private-field-create', slug: 'private-field-create', ...extra }),
        ),
      );
      await assertFails(
        updateDoc(doc(ownerDb, 'games', 'bad-meta-target'), {
          ...extra,
          updatedAt: serverTimestamp(),
        }),
      );
    }

    const basePublish = {
      status: 'published',
      activeBuildId: 'bld_1',
      launchUrl: 'https://games.workers.dev/g/bad-meta-target/bld_1/index.html',
      buildSizeBytes: 512,
      buildFileCount: 3,
      publishedAt: serverTimestamp(),
      publishOperationId: 'idem_valid_001',
      publishFencingToken: 1,
      updatedAt: serverTimestamp(),
    };

    const invalidCommits: Array<Record<string, unknown>> = [
      { publishOperationId: 'short' },
      { publishOperationId: 'a'.repeat(129) },
      { publishOperationId: 'admin@example.test' },
      { publishOperationId: 'has spaces' },
      { publishOperationId: 'has/slash' },
      { buildSizeBytes: -1 },
      { buildSizeBytes: 524_288_001 },
      { buildSizeBytes: 12.5 },
      { buildFileCount: -1 },
      { buildFileCount: 2001 },
      { buildFileCount: 1.5 },
      { publishFencingToken: 0 },
      { publishFencingToken: 1_000_000_001 },
      { publishFencingToken: 1.5 },
      { activeBuildId: '../traversal' },
    ];

    for (const override of invalidCommits) {
      await assertFails(updateDoc(doc(ownerDb, 'games', 'bad-meta-target'), { ...basePublish, ...override }));
    }
  });

  it('preserves legacy unfenced game compatibility and blocks mixing metadata with publication updates', async () => {
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();
    await seedLegacyGame('legacy-compat');

    // Legacy unfenced metadata + manual status/external URL edit succeeds.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'legacy-compat'), {
        title: 'Legacy Renamed',
        status: 'published',
        launchUrl: 'https://example.com/legacy-external',
        updatedAt: serverTimestamp(),
      }),
    );

    // Legacy unfenced game cannot switch to unpublished while keeping a non-null launchUrl.
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'legacy-compat'), {
        status: 'unpublished',
        updatedAt: serverTimestamp(),
      }),
    );

    // Legacy unfenced game can switch to unpublished when clearing launchUrl.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'legacy-compat'), {
        status: 'unpublished',
        launchUrl: null,
        updatedAt: serverTimestamp(),
      }),
    );

    // Transition to fenced published build succeeds via atomic publication branch.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'legacy-compat'), {
        status: 'published',
        activeBuildId: 'bld_legacy_1',
        launchUrl: 'https://games.workers.dev/g/legacy-compat/bld_legacy_1/index.html',
        buildSizeBytes: 1024,
        buildFileCount: 4,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_legacy_pub_1',
        publishFencingToken: 1,
        updatedAt: serverTimestamp(),
      }),
    );

    // Ordinary metadata-only update still succeeds on fenced game without altering publish fields.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'legacy-compat'), {
        title: 'Fenced Metadata Edit',
        updatedAt: serverTimestamp(),
      }),
    );

    // Mixing ordinary metadata (title) with publication fields or status/launchUrl is denied.
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'legacy-compat'), {
        title: 'Mixed Edit Blocked',
        status: 'unpublished',
        activeBuildId: null,
        launchUrl: null,
        buildSizeBytes: null,
        buildFileCount: null,
        publishedAt: null,
        publishOperationId: 'idem_legacy_mix_2',
        publishFencingToken: 2,
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'legacy-compat'), {
        status: 'draft',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'legacy-compat'), {
        launchUrl: 'https://example.com/override',
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('enforces bounded monotonic fencing tokens and rejects removal, nulling, reuse, lowering, and jumps', async () => {
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();
    await seedLegacyGame('pub-sec');

    // Initial jump > 10 rejected.
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'pub-sec'), {
        status: 'published',
        activeBuildId: 'bld_1',
        launchUrl: BUILD_URL,
        buildSizeBytes: 100,
        buildFileCount: 1,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_jump_init',
        publishFencingToken: 50,
        updatedAt: serverTimestamp(),
      }),
    );

    // Initial publish with token 1 succeeds.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'pub-sec'), {
        status: 'published',
        activeBuildId: 'bld_1',
        launchUrl: BUILD_URL,
        buildSizeBytes: 100,
        buildFileCount: 1,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_pub_001',
        publishFencingToken: 1,
        updatedAt: serverTimestamp(),
      }),
    );

    // Normal increment 1 -> 2 succeeds.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'pub-sec'), {
        status: 'published',
        activeBuildId: 'bld_2',
        launchUrl: BUILD_URL_2,
        buildSizeBytes: 200,
        buildFileCount: 2,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_pub_002',
        publishFencingToken: 2,
        updatedAt: serverTimestamp(),
      }),
    );

    // Bounded D1 abort-skip 2 -> 4 succeeds.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'pub-sec'), {
        status: 'published',
        activeBuildId: 'bld_2',
        launchUrl: BUILD_URL_2,
        buildSizeBytes: 200,
        buildFileCount: 2,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_pub_004',
        publishFencingToken: 4,
        updatedAt: serverTimestamp(),
      }),
    );

    // Reuse token (4 -> 4), lower token (4 -> 3), reuse publishOperationId, and large jumps rejected.
    for (const bad of [
      { publishFencingToken: 4, publishOperationId: 'idem_reuse_tok' },
      { publishFencingToken: 3, publishOperationId: 'idem_lower_tok' },
      { publishFencingToken: 5, publishOperationId: 'idem_pub_004' },
      { publishFencingToken: 15, publishOperationId: 'idem_jump_small' },
      { publishFencingToken: 1_000_000_000, publishOperationId: 'idem_jump_max' },
    ]) {
      await assertFails(
        updateDoc(doc(ownerDb, 'games', 'pub-sec'), {
          status: 'published',
          activeBuildId: 'bld_2',
          launchUrl: BUILD_URL_2,
          buildSizeBytes: 200,
          buildFileCount: 2,
          publishedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          ...bad,
        }),
      );
    }

    // Nulling or deleting publishFencingToken rejected.
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'pub-sec'), {
        publishFencingToken: null,
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'pub-sec'), {
        publishFencingToken: deleteField(),
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('enforces REQUEST_TIME publishedAt timestamps and unpublished-state coherence', async () => {
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();
    await seedLegacyGame('coherent-game');

    // Backdated / client-supplied publishedAt rejected.
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'coherent-game'), {
        status: 'published',
        activeBuildId: 'bld_1',
        launchUrl: 'https://games.workers.dev/g/coherent-game/bld_1/index.html',
        buildSizeBytes: 100,
        buildFileCount: 1,
        publishedAt: new Date('2020-01-01T00:00:00Z'),
        publishOperationId: 'idem_backdated_1',
        publishFencingToken: 1,
        updatedAt: serverTimestamp(),
      }),
    );

    // Published without activeBuildId or launchUrl rejected.
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'coherent-game'), {
        status: 'published',
        activeBuildId: null,
        launchUrl: 'https://games.workers.dev/g/coherent-game/bld_1/index.html',
        buildSizeBytes: 100,
        buildFileCount: 1,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_no_bld_1',
        publishFencingToken: 1,
        updatedAt: serverTimestamp(),
      }),
    );

    // Valid serverTimestamp() publish succeeds.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'coherent-game'), {
        status: 'published',
        activeBuildId: 'bld_1',
        launchUrl: 'https://games.workers.dev/g/coherent-game/bld_1/index.html',
        buildSizeBytes: 100,
        buildFileCount: 1,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_coh_pub_1',
        publishFencingToken: 1,
        updatedAt: serverTimestamp(),
      }),
    );

    // Unpublished leaving any active build field non-null is rejected.
    for (const staleField of [
      { activeBuildId: 'bld_1' },
      { launchUrl: 'https://games.workers.dev/g/coherent-game/bld_1/index.html' },
      { buildSizeBytes: 100 },
      { buildFileCount: 1 },
      { publishedAt: serverTimestamp() },
    ]) {
      await assertFails(
        updateDoc(doc(ownerDb, 'games', 'coherent-game'), {
          status: 'unpublished',
          activeBuildId: null,
          launchUrl: null,
          buildSizeBytes: null,
          buildFileCount: null,
          publishedAt: null,
          publishOperationId: 'idem_coh_bad_unpub',
          publishFencingToken: 2,
          updatedAt: serverTimestamp(),
          ...staleField,
        }),
      );
    }

    // Valid coherent unpublish clearing publishedAt and all build fields succeeds.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'coherent-game'), {
        status: 'unpublished',
        activeBuildId: null,
        launchUrl: null,
        buildSizeBytes: null,
        buildFileCount: null,
        publishedAt: null,
        publishOperationId: 'idem_coh_unpub_2',
        publishFencingToken: 2,
        updatedAt: serverTimestamp(),
      }),
    );
  });
});

describe('Slayer Arcade Firestore Rules — M12 Phase 2B.2 Extended Security Verification', () => {
  const OWNER_CTX = { email: BOOTSTRAPPED_OWNER_EMAIL, email_verified: true };
  const STAFF_ADMIN_CTX = { email: 'staff-admin@example.com', email_verified: true };
  const MOD_CTX = { email: 'mod@example.com', email_verified: true };
  const EDITOR_CTX = { email: 'editor@example.com', email_verified: true };
  const PLAYER_CTX = { email: 'player@example.com', email_verified: true };

  async function seedStaffRoles() {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      const now = new Date('2026-01-01T00:00:00Z');
      for (const [uid, role] of [
        ['staff_admin_1', 'admin'],
        ['mod_1', 'moderator'],
        ['editor_1', 'content_editor'],
      ] as const) {
        await setDoc(doc(db, 'staffRoles', uid), {
          uid,
          role,
          assignedBy: 'owner_1',
          createdAt: now,
          updatedAt: now,
        });
      }
    });
  }

  async function seedBaseGame(gameId: string, overrides: Record<string, unknown> = {}) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'games', gameId), {
        id: gameId,
        slug: gameId,
        title: 'Base Game',
        shortDescription: 'Short description.',
        description: 'Full description.',
        categories: ['Arcade'],
        tags: ['action'],
        coverUrl: 'https://example.com/cover.webp',
        launchUrl: null,
        status: 'draft',
        featured: false,
        staffPick: false,
        isNew: false,
        supportsMobile: true,
        supportsDesktop: true,
        accentGradient: 'from-violet-500 to-cyan-500',
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
        ...overrides,
      });
    });
  }

  it('4A: denies moderator, content_editor, unverified admin, player, and anon from publication operations; allows verified staff admin', async () => {
    await seedStaffRoles();
    await seedBaseGame('rbac-game', { status: 'unpublished', launchUrl: null });

    const anonDb = testEnv.unauthenticatedContext().firestore();
    const playerDb = testEnv.authenticatedContext('player_1', PLAYER_CTX).firestore();
    const modDb = testEnv.authenticatedContext('mod_1', MOD_CTX).firestore();
    const editorDb = testEnv.authenticatedContext('editor_1', EDITOR_CTX).firestore();
    const unverifiedAdminDb = testEnv
      .authenticatedContext('staff_admin_1', { email: 'staff-admin@example.com', email_verified: false })
      .firestore();
    const staffAdminDb = testEnv.authenticatedContext('staff_admin_1', STAFF_ADMIN_CTX).firestore();

    const publishUpdate = {
      status: 'published',
      activeBuildId: 'bld_rbac_1',
      launchUrl: 'https://games.workers.dev/g/rbac-game/bld_rbac_1/index.html',
      buildSizeBytes: 256,
      buildFileCount: 2,
      publishedAt: serverTimestamp(),
      publishOperationId: 'idem_rbac_pub_1',
      publishFencingToken: 1,
      updatedAt: serverTimestamp(),
    };

    for (const deniedDb of [anonDb, playerDb, modDb, editorDb, unverifiedAdminDb]) {
      await assertFails(getDoc(doc(deniedDb, 'games', 'rbac-game')));
      await assertFails(
        setDoc(doc(deniedDb, 'games', 'rbac-created'), validGamePayload({ id: 'rbac-created', slug: 'rbac-created' })),
      );
      await assertFails(
        updateDoc(doc(deniedDb, 'games', 'rbac-game'), {
          title: 'Unauthorized Edit',
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(updateDoc(doc(deniedDb, 'games', 'rbac-game'), publishUpdate));
      await assertFails(deleteDoc(doc(deniedDb, 'games', 'rbac-game')));
    }

    // Verified staff admin can read unpublished, publish, edit metadata, and unpublish.
    await assertSucceeds(getDoc(doc(staffAdminDb, 'games', 'rbac-game')));
    await assertSucceeds(updateDoc(doc(staffAdminDb, 'games', 'rbac-game'), publishUpdate));
    await assertSucceeds(
      updateDoc(doc(staffAdminDb, 'games', 'rbac-game'), {
        title: 'Admin Metadata Update',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(staffAdminDb, 'games', 'rbac-game'), {
        status: 'unpublished',
        activeBuildId: null,
        launchUrl: null,
        buildSizeBytes: null,
        buildFileCount: null,
        publishedAt: null,
        publishOperationId: 'idem_rbac_unpub_2',
        publishFencingToken: 2,
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('4B/4E: rejects private storage keys, secret fields, and alternate/shadow publication field names on create/update and keeps public reads clean', async () => {
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await seedBaseGame('exposure-target');

    const forbiddenFields: Array<Record<string, unknown>> = [
      { storagePrefix: 'games/exposure/bld_1/' },
      { entryPoint: 'index.html' },
      { r2ObjectKey: 'games/exposure/bld_1/index.html' },
      { objectKey: 'private/key' },
      { uploadSessionSecret: 'secret-value' },
      { previewTokenSecret: 'preview-secret' },
      { activeBuildSizeBytes: 1234 },
      { publicationFenceToken: 1 },
    ];

    for (let i = 0; i < forbiddenFields.length; i++) {
      const extra = forbiddenFields[i]!;
      const gameId = `forbidden-create-${i}`;
      await assertFails(
        setDoc(doc(ownerDb, 'games', gameId), validGamePayload({ id: gameId, slug: gameId, ...extra })),
      );
      await assertFails(
        updateDoc(doc(ownerDb, 'games', 'exposure-target'), {
          ...extra,
          updatedAt: serverTimestamp(),
        }),
      );
    }

    // Malformed create states rejected.
    await assertFails(
      setDoc(
        doc(ownerDb, 'games', 'bad-create-unpub-http'),
        validGamePayload({
          id: 'bad-create-unpub-http',
          slug: 'bad-create-unpub-http',
          status: 'unpublished',
          launchUrl: 'http://insecure.example/index.html',
        }),
      ),
    );
    await assertFails(
      setDoc(
        doc(ownerDb, 'games', 'bad-create-pub-bld'),
        validGamePayload({
          id: 'bad-create-pub-bld',
          slug: 'bad-create-pub-bld',
          status: 'published',
          activeBuildId: 'bld_1',
        }),
      ),
    );

    // Valid published game read publicly contains none of the private/secret keys.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'exposure-target'), {
        status: 'published',
        activeBuildId: 'bld_exp_1',
        launchUrl: 'https://games.workers.dev/g/exposure-target/bld_exp_1/index.html',
        buildSizeBytes: 2048,
        buildFileCount: 5,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_exp_pub_1',
        publishFencingToken: 1,
        updatedAt: serverTimestamp(),
      }),
    );
    const snap = await assertSucceeds(getDoc(doc(anonDb, 'games', 'exposure-target')));
    const data = snap.data() ?? {};
    for (const key of [
      'storagePrefix',
      'entryPoint',
      'r2ObjectKey',
      'objectKey',
      'uploadSessionSecret',
      'previewTokenSecret',
      'activeBuildSizeBytes',
      'publicationFenceToken',
    ]) {
      if (key in data) {
        throw new Error(`Unexpected private/shadow field exposed in public game doc: ${key}`);
      }
    }
  });

  it('4C: enforces exact +10 fencing step boundary and rejects non-publish/non-unpublish status on publication commits', async () => {
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();
    await seedBaseGame('boundary-game');

    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'boundary-game'), {
        status: 'published',
        activeBuildId: 'bld_b_1',
        launchUrl: 'https://games.workers.dev/g/boundary-game/bld_b_1/index.html',
        buildSizeBytes: 100,
        buildFileCount: 1,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_bnd_001',
        publishFencingToken: 1,
        updatedAt: serverTimestamp(),
      }),
    );

    // Exact max +10 jump (1 -> 11) succeeds (preserves D1 abort-skip semantics).
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'boundary-game'), {
        status: 'published',
        activeBuildId: 'bld_b_2',
        launchUrl: 'https://games.workers.dev/g/boundary-game/bld_b_2/index.html',
        buildSizeBytes: 120,
        buildFileCount: 2,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_bnd_011',
        publishFencingToken: 11,
        updatedAt: serverTimestamp(),
      }),
    );

    // +11 jump (11 -> 22) rejected.
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'boundary-game'), {
        status: 'published',
        activeBuildId: 'bld_b_3',
        launchUrl: 'https://games.workers.dev/g/boundary-game/bld_b_3/index.html',
        buildSizeBytes: 130,
        buildFileCount: 2,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_bnd_022',
        publishFencingToken: 22,
        updatedAt: serverTimestamp(),
      }),
    );

    // Mixed/invalid status inside a publication commit rejected.
    for (const badStatus of ['draft', 'awaiting_url', 'archived']) {
      await assertFails(
        updateDoc(doc(ownerDb, 'games', 'boundary-game'), {
          status: badStatus,
          activeBuildId: 'bld_b_2',
          launchUrl: 'https://games.workers.dev/g/boundary-game/bld_b_2/index.html',
          buildSizeBytes: 120,
          buildFileCount: 2,
          publishedAt: serverTimestamp(),
          publishOperationId: `idem_bad_${badStatus}`,
          publishFencingToken: 12,
          updatedAt: serverTimestamp(),
        }),
      );
    }
  });

  it('4D: rejects published builds missing HTTPS launchUrl, missing build metrics, or using future publishedAt', async () => {
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();
    await seedBaseGame('coh-ext-game');

    const basePublish = {
      status: 'published',
      activeBuildId: 'bld_c_1',
      launchUrl: 'https://games.workers.dev/g/coh-ext-game/bld_c_1/index.html',
      buildSizeBytes: 500,
      buildFileCount: 3,
      publishedAt: serverTimestamp(),
      publishOperationId: 'idem_coh_ext_1',
      publishFencingToken: 1,
      updatedAt: serverTimestamp(),
    };

    const invalidPayloads: Array<Record<string, unknown>> = [
      { launchUrl: null },
      { launchUrl: 'http://games.workers.dev/g/coh-ext-game/bld_c_1/index.html' },
      { buildSizeBytes: null },
      { buildFileCount: null },
      { publishedAt: new Date(Date.now() + 86_400_000) },
      { publishedAt: null },
    ];

    for (const override of invalidPayloads) {
      await assertFails(updateDoc(doc(ownerDb, 'games', 'coh-ext-game'), { ...basePublish, ...override }));
    }
  });

  it('4F: keeps legacy unfenced published games publicly readable and enforces HTTPS on manual launchUrl updates', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();
    await seedBaseGame('legacy-ext', {
      status: 'published',
      launchUrl: 'https://example.com/legacy-game',
    });

    await assertSucceeds(getDoc(doc(anonDb, 'games', 'legacy-ext')));
    await assertFails(
      updateDoc(doc(ownerDb, 'games', 'legacy-ext'), {
        launchUrl: 'http://insecure.example/legacy-game',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'legacy-ext'), {
        title: 'Legacy External Updated',
        launchUrl: 'https://example.com/legacy-game-v2',
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('4G: handles publish, metadata edit, +10/+11 fencing, and unpublish on a 6-screenshot game for verified staff admin and owner', async () => {
    await seedStaffRoles();
    const ownerDb = testEnv.authenticatedContext('owner_1', OWNER_CTX).firestore();
    const staffAdminDb = testEnv.authenticatedContext('staff_admin_1', STAFF_ADMIN_CTX).firestore();
    await seedBaseGame('six-shot-pub', {
      status: 'unpublished',
      launchUrl: null,
      screenshots: sixValidScreenshotUrls(),
      screenshotPublicIds: sixValidScreenshotPublicIds(),
    });

    // Verified staff admin publishes a game that already holds 6 screenshots + 6 publicIds.
    await assertSucceeds(
      updateDoc(doc(staffAdminDb, 'games', 'six-shot-pub'), {
        status: 'published',
        activeBuildId: 'bld_ss_1',
        launchUrl: 'https://games.workers.dev/g/six-shot-pub/bld_ss_1/index.html',
        buildSizeBytes: 1024,
        buildFileCount: 4,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_ss_pub_001',
        publishFencingToken: 1,
        updatedAt: serverTimestamp(),
      }),
    );

    // Owner updates ordinary metadata on the fenced 6-screenshot game without touching pub fields.
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'games', 'six-shot-pub'), {
        title: 'Six Shot Updated',
        updatedAt: serverTimestamp(),
      }),
    );

    // Branch B still rejects insecure launchUrl, missing metrics, and shadow keys on 6-screenshot games.
    await assertFails(
      updateDoc(doc(staffAdminDb, 'games', 'six-shot-pub'), {
        status: 'published',
        activeBuildId: 'bld_ss_bad_http',
        launchUrl: 'http://games.workers.dev/g/six-shot-pub/bld_ss_bad_http/index.html',
        buildSizeBytes: 1024,
        buildFileCount: 4,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_ss_bad_http',
        publishFencingToken: 2,
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(staffAdminDb, 'games', 'six-shot-pub'), {
        status: 'published',
        activeBuildId: 'bld_ss_bad_metrics',
        launchUrl: 'https://games.workers.dev/g/six-shot-pub/bld_ss_bad_metrics/index.html',
        buildSizeBytes: null,
        buildFileCount: 4,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_ss_bad_metrics',
        publishFencingToken: 2,
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(staffAdminDb, 'games', 'six-shot-pub'), {
        status: 'published',
        activeBuildId: 'bld_ss_bad_shadow',
        launchUrl: 'https://games.workers.dev/g/six-shot-pub/bld_ss_bad_shadow/index.html',
        buildSizeBytes: 1024,
        buildFileCount: 4,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_ss_bad_shadow',
        publishFencingToken: 2,
        storagePrefix: 'games/six-shot-pub/bld_ss_bad_shadow/',
        updatedAt: serverTimestamp(),
      }),
    );

    // Exact +10 step (1 -> 11) succeeds for verified staff admin; +11 (11 -> 22) fails.
    await assertSucceeds(
      updateDoc(doc(staffAdminDb, 'games', 'six-shot-pub'), {
        status: 'published',
        activeBuildId: 'bld_ss_11',
        launchUrl: 'https://games.workers.dev/g/six-shot-pub/bld_ss_11/index.html',
        buildSizeBytes: 2048,
        buildFileCount: 6,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_ss_pub_011',
        publishFencingToken: 11,
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(staffAdminDb, 'games', 'six-shot-pub'), {
        status: 'published',
        activeBuildId: 'bld_ss_22',
        launchUrl: 'https://games.workers.dev/g/six-shot-pub/bld_ss_22/index.html',
        buildSizeBytes: 2048,
        buildFileCount: 6,
        publishedAt: serverTimestamp(),
        publishOperationId: 'idem_ss_pub_022',
        publishFencingToken: 22,
        updatedAt: serverTimestamp(),
      }),
    );

    // Verified staff admin cleanly unpublishes the 6-screenshot game.
    await assertSucceeds(
      updateDoc(doc(staffAdminDb, 'games', 'six-shot-pub'), {
        status: 'unpublished',
        activeBuildId: null,
        launchUrl: null,
        buildSizeBytes: null,
        buildFileCount: null,
        publishedAt: null,
        publishOperationId: 'idem_ss_unpub_012',
        publishFencingToken: 12,
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('4H: blocks publishing malformed legacy games (invalid slug, HTTP coverUrl, non-timestamp createdAt) while allowing valid and 6-screenshot publish/unpublish', async () => {
    await seedStaffRoles();
    const staffAdminDb = testEnv.authenticatedContext('staff_admin_1', STAFF_ADMIN_CTX).firestore();

    await seedBaseGame('valid-branch-b', {
      status: 'unpublished',
      launchUrl: null,
    });
    await seedBaseGame('malformed-slug', {
      status: 'unpublished',
      launchUrl: null,
      slug: 'BAD SLUG!',
    });
    await seedBaseGame('malformed-cover', {
      status: 'unpublished',
      launchUrl: null,
      coverUrl: 'http://insecure.example/cover.webp',
    });
    await seedBaseGame('malformed-created', {
      status: 'unpublished',
      launchUrl: null,
      createdAt: '2026-01-01T00:00:00Z',
    });
    await seedBaseGame('valid-six-shot-b', {
      status: 'unpublished',
      launchUrl: null,
      screenshots: sixValidScreenshotUrls(),
      screenshotPublicIds: sixValidScreenshotPublicIds(),
    });

    const buildPublishPayload = (gameId: string, suffix: string) => ({
      status: 'published',
      activeBuildId: `bld_h_${suffix}`,
      launchUrl: `https://games.workers.dev/g/${gameId}/bld_h_${suffix}/index.html`,
      buildSizeBytes: 512,
      buildFileCount: 2,
      publishedAt: serverTimestamp(),
      publishOperationId: `idem_h_${suffix}_001`,
      publishFencingToken: 1,
      updatedAt: serverTimestamp(),
    });

    // Valid game can still be published via Branch B.
    await assertSucceeds(
      updateDoc(doc(staffAdminDb, 'games', 'valid-branch-b'), buildPublishPayload('valid-branch-b', 'ok')),
    );

    // Malformed legacy documents seeded outside rules cannot be promoted to published.
    await assertFails(
      updateDoc(doc(staffAdminDb, 'games', 'malformed-slug'), buildPublishPayload('malformed-slug', 'slug')),
    );
    await assertFails(
      updateDoc(doc(staffAdminDb, 'games', 'malformed-cover'), buildPublishPayload('malformed-cover', 'cover')),
    );
    await assertFails(
      updateDoc(doc(staffAdminDb, 'games', 'malformed-created'), buildPublishPayload('malformed-created', 'created')),
    );

    // Valid 6-screenshot game can still be published and unpublished via Branch B.
    await assertSucceeds(
      updateDoc(doc(staffAdminDb, 'games', 'valid-six-shot-b'), buildPublishPayload('valid-six-shot-b', 'six')),
    );
    await assertSucceeds(
      updateDoc(doc(staffAdminDb, 'games', 'valid-six-shot-b'), {
        status: 'unpublished',
        activeBuildId: null,
        launchUrl: null,
        buildSizeBytes: null,
        buildFileCount: null,
        publishedAt: null,
        publishOperationId: 'idem_h_six_unpub_002',
        publishFencingToken: 2,
        updatedAt: serverTimestamp(),
      }),
    );
  });
});

