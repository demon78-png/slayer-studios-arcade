import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { db } from '../../lib/firebase/app';
import { handleFirestoreError, OperationType } from '../../lib/firebase/errors';
import {
  gameReviewWriteSchema,
  idSchema,
  moderationReportCreateSchema,
} from '../../lib/firebase/validation';
import type {
  AnnouncementRecord,
  GameReviewRecord,
  ReportReason,
  ReportTargetType,
} from '../../types/community';

const QUERY_LIMIT = 50;

function timestampMillis(value: Timestamp | null | undefined): number {
  if (!value || typeof value.toMillis !== 'function') return 0;
  return value.toMillis();
}

export async function fetchPublishedAnnouncements(): Promise<AnnouncementRecord[]> {
  const path = 'announcements';
  try {
    const q = query(
      collection(db, path),
      where('status', '==', 'published'),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({
        ...(d.data() as Omit<AnnouncementRecord, 'id'>),
        id: d.id,
      }))
      .sort(
        (a, b) =>
          timestampMillis(b.publishedAt ?? b.createdAt) -
          timestampMillis(a.publishedAt ?? a.createdAt),
      );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchGameReviews(gameId: string): Promise<GameReviewRecord[]> {
  const safeGameId = idSchema.parse(gameId);
  const path = `games/${safeGameId}/reviews`;
  try {
    const q = query(
      collection(db, path),
      where('status', '==', 'published'),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as GameReviewRecord)
      .sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchMyGameReview(
  gameId: string,
  userId: string,
): Promise<GameReviewRecord | null> {
  const safeGameId = idSchema.parse(gameId);
  const safeUid = idSchema.parse(userId);
  const path = `games/${safeGameId}/reviews/${safeUid}`;
  try {
    const snap = await getDoc(doc(db, 'games', safeGameId, 'reviews', safeUid));
    return snap.exists() ? (snap.data() as GameReviewRecord) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export interface SaveGameReviewInput {
  gameId: string;
  userId: string;
  authorName: string;
  rating: number;
  title?: string | null;
  body: string;
  isUpdate: boolean;
}

export async function saveGameReview(input: SaveGameReviewInput): Promise<void> {
  const validated = gameReviewWriteSchema.parse({
    userId: input.userId,
    gameId: input.gameId,
    authorName: input.authorName,
    rating: input.rating,
    title: input.title?.trim() || null,
    body: input.body,
  });

  const path = `games/${validated.gameId}/reviews/${validated.userId}`;
  const ref = doc(db, 'games', validated.gameId, 'reviews', validated.userId);

  try {
    if (input.isUpdate) {
      await updateDoc(ref, {
        authorName: validated.authorName,
        rating: validated.rating,
        title: validated.title ?? null,
        body: validated.body,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        userId: validated.userId,
        gameId: validated.gameId,
        authorName: validated.authorName,
        rating: validated.rating,
        title: validated.title ?? null,
        body: validated.body,
        status: 'published',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, input.isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteGameReview(gameId: string, userId: string): Promise<void> {
  const safeGameId = idSchema.parse(gameId);
  const safeUid = idSchema.parse(userId);
  const path = `games/${safeGameId}/reviews/${safeUid}`;
  try {
    await deleteDoc(doc(db, 'games', safeGameId, 'reviews', safeUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export interface SubmitReportInput {
  reporterId: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  details: string;
}

export async function submitModerationReport(input: SubmitReportInput): Promise<string> {
  const reportRef = doc(collection(db, 'reports'));
  const validated = moderationReportCreateSchema.parse({
    id: reportRef.id,
    reporterId: input.reporterId,
    targetType: input.targetType,
    targetId: input.targetId,
    reason: input.reason,
    details: input.details,
  });

  const path = `reports/${validated.id}`;
  try {
    await setDoc(reportRef, {
      id: validated.id,
      reporterId: validated.reporterId,
      targetType: validated.targetType,
      targetId: validated.targetId,
      reason: validated.reason,
      details: validated.details,
      status: 'open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return validated.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}
