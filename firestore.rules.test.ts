/**
 * Firestore Security Rules Emulator Test Suite (Phase 0 TDD)
 *
 * NOTE: Requires Java + Firebase Firestore Emulator (`@firebase/rules-unit-testing`).
 * Run locally via:
 *   npm i -D @firebase/rules-unit-testing
 *   firebase emulators:exec --only firestore "npx vitest run firestore.rules.test.ts"
 *
 * This file is excluded from default `npm test` (see vite.config.ts) because Java
 * is not installed in the hosted preview container.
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
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'slayer-arcade-rules-test',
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

describe('Slayer Arcade Firestore Rules — Dirty Dozen', () => {
  it('1. denies privilege escalation shadow fields on /users/{uid}', async () => {
    const db = testEnv.authenticatedContext('attacker_1', {
      email: 'a@example.com',
      email_verified: true,
    }).firestore();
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

  it('2. denies self-assigned /staffRoles/{uid}', async () => {
    const db = testEnv.authenticatedContext('attacker_1', {
      email: 'a@example.com',
      email_verified: true,
    }).firestore();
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

  it('3. denies spoofed admin email when email_verified is false', async () => {
    const db = testEnv.authenticatedContext('spoof_1', {
      email: 'danny2010qwert@gmail.com',
      email_verified: false,
    }).firestore();
    await assertFails(
      setDoc(doc(db, 'games', 'hacked-game'), {
        id: 'hacked-game',
        slug: 'hacked-game',
        title: 'Hacked',
        shortDescription: 'Bad',
        description: 'Bad',
        categories: ['Arcade'],
        tags: [],
        status: 'published',
        featured: false,
        staffPick: false,
        isNew: false,
        supportsMobile: true,
        supportsDesktop: true,
        accentGradient: 'from-red-500 to-black',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('4. denies cross-user PII read on /users/{victim}', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', 'victim_1'), {
        uid: 'victim_1',
        email: 'victim@example.com',
        displayName: 'Victim',
        themePreference: 'dark',
        personalizationOptIn: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });
    const attackerDb = testEnv.authenticatedContext('attacker_1', {
      email: 'a@example.com',
      email_verified: true,
    }).firestore();
    await assertFails(getDoc(doc(attackerDb, 'users', 'victim_1')));
  });

  it('5. denies email PII injection into /publicProfiles/{uid}', async () => {
    const db = testEnv.authenticatedContext('attacker_1', {
      email: 'a@example.com',
      email_verified: true,
    }).firestore();
    await assertFails(
      setDoc(doc(db, 'publicProfiles', 'attacker_1'), {
        uid: 'attacker_1',
        displayName: 'Attacker',
        isPublic: true,
        email: 'leak@example.com',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('6. allows valid verified owner profile read/write and denies forged achievements', async () => {
    const db = testEnv.authenticatedContext('player_1', {
      email: 'p1@example.com',
      email_verified: true,
    }).firestore();
    await assertSucceeds(
      setDoc(doc(db, 'users', 'player_1'), {
        uid: 'player_1',
        email: 'p1@example.com',
        displayName: 'Player One',
        themePreference: 'dark',
        personalizationOptIn: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      setDoc(doc(db, 'users', 'player_1', 'achievements', 'first-win'), {
        userId: 'player_1',
        achievementId: 'first-win',
        unlockedAt: serverTimestamp(),
      }),
    );
  });

  it('7. denies client jump on playHistory playCount', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', 'player_1', 'history', 'snake-game'), {
        userId: 'player_1',
        gameId: 'snake-game',
        playCount: 1,
        lastPlayedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });
    const db = testEnv.authenticatedContext('player_1', {
      email: 'p1@example.com',
      email_verified: true,
    }).firestore();
    await assertFails(
      updateDoc(doc(db, 'users', 'player_1', 'history', 'snake-game'), {
        playCount: 9999,
        lastPlayedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
  });
});
