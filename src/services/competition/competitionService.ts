import {
  collection,
  getDocs,
  limit,
  query,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { STARTER_CHALLENGES } from '../../data/challenges';
import { db } from '../../lib/firebase/app';
import { handleFirestoreError, OperationType } from '../../lib/firebase/errors';
import { idSchema } from '../../lib/firebase/validation';
import type {
  ChallengeDefinition,
  ChallengeProgressRecord,
  LeaderboardDefinition,
  LeaderboardEntryRecord,
  StudioEventRecord,
} from '../../types/competition';

const QUERY_LIMIT = 50;

function timestampMillis(value: Timestamp | null | undefined): number {
  if (!value || typeof value.toMillis !== 'function') {
    return 0;
  }
  return value.toMillis();
}

/**
 * Fetches active leaderboard configurations from Firestore.
 * Bounded to QUERY_LIMIT and filtered by active == true for Pillar 8 compliance.
 */
export async function fetchActiveLeaderboards(): Promise<LeaderboardDefinition[]> {
  const path = 'leaderboards';
  try {
    const q = query(
      collection(db, path),
      where('active', '==', true),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({
        ...(d.data() as Omit<LeaderboardDefinition, 'id'>),
        id: d.id,
      }))
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Fetches strictly verified entries for a given leaderboard.
 * Read-only on client; client score submissions are denied by firestore.rules.
 */
export async function fetchVerifiedLeaderboardEntries(
  boardId: string,
): Promise<LeaderboardEntryRecord[]> {
  const safeBoardId = idSchema.parse(boardId);
  const path = `leaderboards/${safeBoardId}/entries`;
  try {
    const q = query(
      collection(db, path),
      where('verified', '==', true),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      ...(d.data() as Omit<LeaderboardEntryRecord, 'id'>),
      id: d.id,
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Fetches active challenge definitions from Firestore.
 * Falls back cleanly to definition-only STARTER_CHALLENGES when empty (never writes).
 */
export async function fetchActiveChallenges(): Promise<ChallengeDefinition[]> {
  const path = 'challenges';
  try {
    const q = query(
      collection(db, path),
      where('active', '==', true),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    if (snap.empty) {
      return [...STARTER_CHALLENGES].sort((a, b) => a.order - b.order);
    }
    return snap.docs
      .map((d) => ({
        ...(d.data() as Omit<ChallengeDefinition, 'id' | 'source'>),
        id: d.id,
        source: 'firestore' as const,
      }))
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Fetches trusted read-only challenge progress for the signed-in owner.
 */
export async function fetchUserChallengeProgress(
  uid: string,
): Promise<ChallengeProgressRecord[]> {
  const safeUid = idSchema.parse(uid);
  const path = `users/${safeUid}/challengeProgress`;
  try {
    const q = query(
      collection(db, path),
      where('userId', '==', safeUid),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as ChallengeProgressRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Fetches publicly visible studio events (scheduled, live, or ended).
 * Never exposes archived or draft entries.
 */
export async function fetchPublicEvents(): Promise<StudioEventRecord[]> {
  const path = 'events';
  try {
    const q = query(
      collection(db, path),
      where('status', 'in', ['scheduled', 'live', 'ended']),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({
        ...(d.data() as Omit<StudioEventRecord, 'id'>),
        id: d.id,
      }))
      .sort((a, b) => {
        const order = { live: 0, scheduled: 1, ended: 2, archived: 3 } as const;
        const statusDiff = order[a.status] - order[b.status];
        if (statusDiff !== 0) return statusDiff;
        return timestampMillis(b.startsAt) - timestampMillis(a.startsAt);
      });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
