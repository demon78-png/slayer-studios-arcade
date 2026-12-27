import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { STARTER_ACHIEVEMENTS } from '../../data/achievements';
import { db } from '../../lib/firebase/app';
import { handleFirestoreError, OperationType } from '../../lib/firebase/errors';
import { idSchema } from '../../lib/firebase/validation';
import type {
  AchievementDefinition,
  AchievementUnlockRecord,
  PlayerProgressionSummary,
  XpLedgerEntry,
} from '../../types/progression';

const QUERY_LIMIT = 50;

function timestampMillis(value: Timestamp | null | undefined): number {
  if (!value || typeof value.toMillis !== 'function') {
    return 0;
  }
  return value.toMillis();
}

export function createEmptyProgressionSummary(userId: string): PlayerProgressionSummary {
  return {
    userId,
    totalXp: 0,
    level: 1,
    unlockedCount: 0,
    updatedAt: null,
    persisted: false,
  };
}

/**
 * Fetches active achievement definitions from Firestore.
 * Falls back cleanly to the read-only STARTER_ACHIEVEMENTS catalog if no
 * definitions have been published to Firestore yet (never writes from client).
 */
export async function fetchAchievementDefinitions(): Promise<AchievementDefinition[]> {
  const path = 'achievements';
  try {
    const q = query(
      collection(db, path),
      where('active', '==', true),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    if (snap.empty) {
      return [...STARTER_ACHIEVEMENTS].sort((a, b) => a.order - b.order);
    }
    return snap.docs
      .map((d) => ({
        ...(d.data() as Omit<AchievementDefinition, 'id' | 'source'>),
        id: d.id,
        source: 'firestore' as const,
      }))
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Reads the trusted server-owned progression summary at /users/{uid}/progression/summary.
 * Returns an honest 0 XP / Level 1 default when no server doc exists yet.
 */
export async function fetchPlayerProgression(uid: string): Promise<PlayerProgressionSummary> {
  const safeUid = idSchema.parse(uid);
  const path = `users/${safeUid}/progression/summary`;
  try {
    const snap = await getDoc(doc(db, 'users', safeUid, 'progression', 'summary'));
    if (!snap.exists()) {
      return createEmptyProgressionSummary(safeUid);
    }
    const data = snap.data() as Omit<PlayerProgressionSummary, 'persisted'>;
    return {
      userId: data.userId,
      totalXp: typeof data.totalXp === 'number' && data.totalXp >= 0 ? Math.floor(data.totalXp) : 0,
      level: typeof data.level === 'number' && data.level >= 1 ? Math.floor(data.level) : 1,
      unlockedCount:
        typeof data.unlockedCount === 'number' && data.unlockedCount >= 0
          ? Math.floor(data.unlockedCount)
          : 0,
      updatedAt: data.updatedAt ?? null,
      persisted: true,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Reads trusted achievement unlock records scoped to the owner.
 * Bounded to QUERY_LIMIT and filtered by userId for Pillar 8 compliance.
 */
export async function fetchUnlockedAchievements(uid: string): Promise<AchievementUnlockRecord[]> {
  const safeUid = idSchema.parse(uid);
  const path = `users/${safeUid}/achievements`;
  try {
    const q = query(
      collection(db, path),
      where('userId', '==', safeUid),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as AchievementUnlockRecord)
      .sort((a, b) => timestampMillis(b.unlockedAt) - timestampMillis(a.unlockedAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Reads immutable trusted XP ledger entries scoped to the owner.
 */
export async function fetchXpLedger(uid: string): Promise<XpLedgerEntry[]> {
  const safeUid = idSchema.parse(uid);
  const path = `users/${safeUid}/xpLedger`;
  try {
    const q = query(
      collection(db, path),
      where('userId', '==', safeUid),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as XpLedgerEntry)
      .sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
