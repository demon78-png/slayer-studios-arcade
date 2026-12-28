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
