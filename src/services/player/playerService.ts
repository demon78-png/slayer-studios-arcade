import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import { db } from '../../lib/firebase/app';
import { handleFirestoreError, OperationType } from '../../lib/firebase/errors';
import {
  avatarAtomicUpdateSchema,
  favoriteCreateSchema,
  historyCreateSchema,
  idSchema,
  publicProfileUpdateSchema,
  userPrivateUpdateSchema,
} from '../../lib/firebase/validation';
import {
  AvatarConcurrencyConflictError,
  AvatarUpdateNotFoundError,
  executeAvatarUpdateInTransaction,
  isAvatarConcurrencyConflictError,
  type ExecuteAvatarTransactionResult,
} from './avatarTransaction';
import type {
  FavoriteRecord,
  NotificationRecord,
  PlayHistoryRecord,
  PublicPlayerProfile,
  UserPrivateProfile,
} from '../../types/auth';
import type { ThemePreference } from '../../types/ui';
import { shouldRecordPlayInSession } from './recommendations';

const QUERY_LIMIT = 50;
const SESSION_PLAYS_KEY = 'slayer_session_recorded_plays';

function timestampMillis(value: Timestamp | undefined): number {
  if (!value || typeof value.toMillis !== 'function') {
    return 0;
  }
  return value.toMillis();
}

function readSessionRecordedPlays(): Set<string> {
  if (typeof window === 'undefined') {
    return new Set();
  }
  try {
    const raw = window.sessionStorage.getItem(SESSION_PLAYS_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === 'string'));
    }
  } catch {
    // Ignore storage issues.
  }
  return new Set();
}

function markSessionPlayRecorded(uid: string, gameId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const next = readSessionRecordedPlays();
    next.add(`${uid}:${gameId}`);
    window.sessionStorage.setItem(SESSION_PLAYS_KEY, JSON.stringify(Array.from(next)));
  } catch {
    // Ignore storage issues.
  }
}

export async function fetchUserFavorites(uid: string): Promise<FavoriteRecord[]> {
  const path = `users/${uid}/favorites`;
  try {
    const q = query(
      collection(db, path),
      where('userId', '==', uid),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as FavoriteRecord)
      .sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addUserFavorite(uid: string, gameId: string): Promise<void> {
  const validated = favoriteCreateSchema.parse({ userId: uid, gameId });
  const path = `users/${validated.userId}/favorites/${validated.gameId}`;
  try {
    await setDoc(doc(db, 'users', validated.userId, 'favorites', validated.gameId), {
      userId: validated.userId,
      gameId: validated.gameId,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeUserFavorite(uid: string, gameId: string): Promise<void> {
  const safeUid = idSchema.parse(uid);
  const safeGameId = idSchema.parse(gameId);
  const path = `users/${safeUid}/favorites/${safeGameId}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'favorites', safeGameId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function importGuestFavoritesToAccount(
  uid: string,
  gameIds: readonly string[],
  existingFavoriteIds: readonly string[],
): Promise<number> {
  const safeUid = idSchema.parse(uid);
  const existingSet = new Set(existingFavoriteIds);
  const toImport = Array.from(new Set(gameIds))
    .filter((id) => !existingSet.has(id) && idSchema.safeParse(id).success)
    .slice(0, 20);

  if (toImport.length === 0) {
    return 0;
  }

  const batch = writeBatch(db);
  for (const gameId of toImport) {
    batch.set(doc(db, 'users', safeUid, 'favorites', gameId), {
      userId: safeUid,
      gameId,
      createdAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
    return toImport.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${safeUid}/favorites`);
  }
}

export async function fetchUserPlayHistory(uid: string): Promise<PlayHistoryRecord[]> {
  const path = `users/${uid}/history`;
  try {
    const q = query(
      collection(db, path),
      where('userId', '==', uid),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as PlayHistoryRecord)
      .sort((a, b) => timestampMillis(b.lastPlayedAt) - timestampMillis(a.lastPlayedAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function recordGamePlay(uid: string, gameId: string): Promise<boolean> {
  const safeUid = idSchema.parse(uid);
  const safeGameId = idSchema.parse(gameId);
  const recorded = readSessionRecordedPlays();
  if (!shouldRecordPlayInSession(recorded, safeUid, safeGameId)) {
    return false;
  }

  const path = `users/${safeUid}/history/${safeGameId}`;
  const ref = doc(db, 'users', safeUid, 'history', safeGameId);

  let existingSnap;
  try {
    existingSnap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  try {
    if (existingSnap.exists()) {
      const current = existingSnap.data() as PlayHistoryRecord;
      await updateDoc(ref, {
        playCount: current.playCount + 1,
        lastPlayedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const validated = historyCreateSchema.parse({
        userId: safeUid,
        gameId: safeGameId,
        playCount: 1,
      });
      await setDoc(ref, {
        userId: validated.userId,
        gameId: validated.gameId,
        playCount: validated.playCount,
        lastPlayedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    markSessionPlayRecorded(safeUid, safeGameId);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeUserHistoryEntry(uid: string, gameId: string): Promise<void> {
  const safeUid = idSchema.parse(uid);
  const safeGameId = idSchema.parse(gameId);
  const path = `users/${safeUid}/history/${safeGameId}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'history', safeGameId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchUserNotifications(uid: string): Promise<NotificationRecord[]> {
  const path = `users/${uid}/notifications`;
  try {
    const q = query(
      collection(db, path),
      where('userId', '==', uid),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({
        id: d.id,
        ...(d.data() as Omit<NotificationRecord, 'id'>),
      }))
      .sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function markNotificationRead(uid: string, notificationId: string, read = true): Promise<void> {
  const safeUid = idSchema.parse(uid);
  const safeId = idSchema.parse(notificationId);
  const path = `users/${safeUid}/notifications/${safeId}`;
  try {
    await updateDoc(doc(db, 'users', safeUid, 'notifications', safeId), {
      read,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteUserNotification(uid: string, notificationId: string): Promise<void> {
  const safeUid = idSchema.parse(uid);
  const safeId = idSchema.parse(notificationId);
  const path = `users/${safeUid}/notifications/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'notifications', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchPublicProfile(uid: string): Promise<PublicPlayerProfile | null> {
  const safeUid = idSchema.parse(uid);
  const path = `publicProfiles/${safeUid}`;
  try {
    const snap = await getDoc(doc(db, 'publicProfiles', safeUid));
    return snap.exists() ? (snap.data() as PublicPlayerProfile) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export interface UpdatePlayerSettingsInput {
  displayName: string;
  photoUrl?: string | null;
  themePreference: ThemePreference;
  personalizationOptIn: boolean;
  locale: string | null;
}

export async function updateUserPrivateSettings(
  uid: string,
  input: UpdatePlayerSettingsInput,
): Promise<UserPrivateProfile | null> {
  const safeUid = idSchema.parse(uid);
  const validated = userPrivateUpdateSchema.parse(input);
  const path = `users/${safeUid}`;
  const ref = doc(db, 'users', safeUid);
  const payload: Record<string, unknown> = {
    displayName: validated.displayName,
    themePreference: validated.themePreference,
    personalizationOptIn: validated.personalizationOptIn,
    locale: validated.locale ?? null,
    updatedAt: serverTimestamp(),
  };
  if (input.photoUrl !== undefined) {
    payload.photoUrl = validated.photoUrl ?? null;
  }
  try {
    await updateDoc(ref, payload);
    const updated = await getDoc(ref);
    return updated.exists() ? (updated.data() as UserPrivateProfile) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface UpdatePublicProfileInput {
  displayName: string;
  bio: string | null;
  avatarUrl?: string | null;
  bannerUrl: string | null;
  isPublic: boolean;
  featuredAchievementIds?: string[];
}

export async function updatePublicProfile(
  uid: string,
  input: UpdatePublicProfileInput,
): Promise<PublicPlayerProfile | null> {
  const safeUid = idSchema.parse(uid);
  const validated = publicProfileUpdateSchema.parse(input);
  const path = `publicProfiles/${safeUid}`;
  const ref = doc(db, 'publicProfiles', safeUid);
  const payload: Record<string, unknown> = {
    displayName: validated.displayName,
    bio: validated.bio ?? null,
    bannerUrl: validated.bannerUrl ?? null,
    isPublic: validated.isPublic,
    featuredAchievementIds: validated.featuredAchievementIds ?? [],
    updatedAt: serverTimestamp(),
  };
  if (input.avatarUrl !== undefined) {
    payload.avatarUrl = validated.avatarUrl ?? null;
  }
  try {
    await updateDoc(ref, payload);
    const updated = await getDoc(ref);
    return updated.exists() ? (updated.data() as PublicPlayerProfile) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export {
  AvatarConcurrencyConflictError,
  AvatarUpdateNotFoundError,
  isAvatarConcurrencyConflictError,
  type ExecuteAvatarTransactionResult,
};

export interface UpdatePlayerAvatarAtomicInput {
  avatarUrl: string | null;
  profilePicturePublicId?: string | null;
  expectedPreviousPublicId: string | null;
  expectedPreviousAvatarUrl?: string | null;
}

/**
 * Atomically updates both private users/{uid} and publicProfiles/{uid} avatar fields
 * using a Firestore runTransaction with compare-and-swap validation on
 * expectedPreviousPublicId (and optional expectedPreviousAvatarUrl).
 *
 * NOTE: This provides client-side optimistic concurrency protection across tabs and
 * devices; it is NOT a server-enforced rule against a modified client.
 */
export async function updatePlayerAvatarAtomic(
  uid: string,
  input: UpdatePlayerAvatarAtomicInput,
): Promise<ExecuteAvatarTransactionResult> {
  const safeUid = idSchema.parse(uid);
  const validated = avatarAtomicUpdateSchema.parse({
    avatarUrl: input.avatarUrl,
    profilePicturePublicId: input.profilePicturePublicId,
  });

  const userRef = doc(db, 'users', safeUid);
  const publicRef = doc(db, 'publicProfiles', safeUid);

  try {
    return await runTransaction(db, (transaction) =>
      executeAvatarUpdateInTransaction({
        transaction,
        userRef,
        publicRef,
        input: {
          avatarUrl: validated.avatarUrl,
          profilePicturePublicId: validated.profilePicturePublicId,
          expectedPreviousPublicId: input.expectedPreviousPublicId,
          expectedPreviousAvatarUrl: input.expectedPreviousAvatarUrl,
        },
        makeServerTimestamp: () => serverTimestamp(),
      }),
    );
  } catch (error) {
    if (
      error instanceof AvatarConcurrencyConflictError ||
      error instanceof AvatarUpdateNotFoundError
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `users/${safeUid}+publicProfiles/${safeUid}`);
  }
}
