import { avatarAtomicUpdateSchema } from '../../lib/firebase/validation';

export interface AvatarSnapshotLike {
  exists(): boolean;
  data(): unknown;
}

export interface AvatarTransactionAdapter<TRef, TSnap extends AvatarSnapshotLike> {
  get(ref: TRef): Promise<TSnap>;
  update(ref: TRef, data: Record<string, unknown>): void;
}

export interface AvatarConflictState {
  currentPrivatePublicId: string | null;
  currentPublicPublicId: string | null;
  currentPrivateAvatarUrl: string | null;
  currentPublicAvatarUrl: string | null;
  activePublicIds: readonly string[];
}

export class AvatarConcurrencyConflictError extends Error {
  readonly code = 'avatar_conflict' as const;
  readonly currentPrivatePublicId: string | null;
  readonly currentPublicPublicId: string | null;
  readonly currentPrivateAvatarUrl: string | null;
  readonly currentPublicAvatarUrl: string | null;
  readonly activePublicIds: readonly string[];

  constructor(message: string, state: AvatarConflictState) {
    super(message);
    this.name = 'AvatarConcurrencyConflictError';
    this.currentPrivatePublicId = state.currentPrivatePublicId;
    this.currentPublicPublicId = state.currentPublicPublicId;
    this.currentPrivateAvatarUrl = state.currentPrivateAvatarUrl;
    this.currentPublicAvatarUrl = state.currentPublicAvatarUrl;
    this.activePublicIds = state.activePublicIds;
  }
}

export class AvatarUpdateNotFoundError extends Error {
  readonly code = 'avatar_profile_missing' as const;

  constructor(message = 'Your profile record could not be found. Please refresh the page and try again.') {
    super(message);
    this.name = 'AvatarUpdateNotFoundError';
  }
}

export function isAvatarConcurrencyConflictError(
  error: unknown,
): error is AvatarConcurrencyConflictError {
  if (error instanceof AvatarConcurrencyConflictError) {
    return true;
  }
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as { code?: unknown; activePublicIds?: unknown };
  return candidate.code === 'avatar_conflict' && Array.isArray(candidate.activePublicIds);
}

export interface ExecuteAvatarTransactionInput {
  avatarUrl: string | null;
  profilePicturePublicId?: string | null;
  expectedPreviousPublicId: string | null;
  expectedPreviousAvatarUrl?: string | null;
}

export interface ExecuteAvatarTransactionResult {
  avatarUrl: string | null;
  profilePicturePublicId: string | null;
  previousPublicId: string | null;
  previousAvatarUrl: string | null;
  changed: boolean;
}

function normalizeNullableString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function collectActivePublicIds(
  privatePublicId: string | null,
  publicPublicId: string | null,
): string[] {
  const ids = new Set<string>();
  if (privatePublicId) {
    ids.add(privatePublicId);
  }
  if (publicPublicId) {
    ids.add(publicPublicId);
  }
  return Array.from(ids);
}

/**
 * Pure Firestore transaction body for atomically updating private users/{uid}
 * and publicProfiles/{uid} avatar records with compare-and-swap protection.
 *
 * NOTE: This provides client-side optimistic concurrency protection across tabs
 * and devices via Firestore ACID transaction retries. It is NOT a server-enforced
 * security boundary against a modified client bypassing the UI.
 */
export async function executeAvatarUpdateInTransaction<
  TRef,
  TSnap extends AvatarSnapshotLike,
>(params: {
  transaction: AvatarTransactionAdapter<TRef, TSnap>;
  userRef: TRef;
  publicRef: TRef;
  input: ExecuteAvatarTransactionInput;
  makeServerTimestamp: () => unknown;
}): Promise<ExecuteAvatarTransactionResult> {
  const validated = avatarAtomicUpdateSchema.parse({
    avatarUrl: params.input.avatarUrl,
    profilePicturePublicId: params.input.profilePicturePublicId,
  });

  const expectedPreviousPublicId = normalizeNullableString(params.input.expectedPreviousPublicId);
  const expectedPreviousAvatarUrl =
    params.input.expectedPreviousAvatarUrl === undefined
      ? undefined
      : normalizeNullableString(params.input.expectedPreviousAvatarUrl);

  // Firestore transactions require all reads before any writes.
  const userSnap = await params.transaction.get(params.userRef);
  const publicSnap = await params.transaction.get(params.publicRef);

  if (!userSnap.exists() || !publicSnap.exists()) {
    throw new AvatarUpdateNotFoundError();
  }

  const rawUserData = userSnap.data();
  const rawPublicData = publicSnap.data();
  const userData =
    typeof rawUserData === 'object' && rawUserData !== null
      ? (rawUserData as Record<string, unknown>)
      : {};
  const publicData =
    typeof rawPublicData === 'object' && rawPublicData !== null
      ? (rawPublicData as Record<string, unknown>)
      : {};

  const currentPrivatePublicId = normalizeNullableString(userData.profilePicturePublicId);
  const currentPublicPublicId = normalizeNullableString(publicData.profilePicturePublicId);
  const currentPrivateAvatarUrl = normalizeNullableString(userData.photoUrl);
  const currentPublicAvatarUrl = normalizeNullableString(publicData.avatarUrl);

  const conflictState: AvatarConflictState = {
    currentPrivatePublicId,
    currentPublicPublicId,
    currentPrivateAvatarUrl,
    currentPublicAvatarUrl,
    activePublicIds: collectActivePublicIds(currentPrivatePublicId, currentPublicPublicId),
  };

  if (
    currentPrivatePublicId !== expectedPreviousPublicId ||
    currentPublicPublicId !== expectedPreviousPublicId
  ) {
    throw new AvatarConcurrencyConflictError(
      'Your profile picture was updated in another tab or device. Please review the latest picture and try again.',
      conflictState,
    );
  }

  if (
    expectedPreviousAvatarUrl !== undefined &&
    (currentPrivateAvatarUrl !== expectedPreviousAvatarUrl ||
      currentPublicAvatarUrl !== expectedPreviousAvatarUrl)
  ) {
    throw new AvatarConcurrencyConflictError(
      'Your profile picture was updated in another tab or device. Please review the latest picture and try again.',
      conflictState,
    );
  }

  const nextPublicId =
    validated.avatarUrl === null ? null : (validated.profilePicturePublicId ?? null);

  if (
    currentPrivateAvatarUrl === validated.avatarUrl &&
    currentPublicAvatarUrl === validated.avatarUrl &&
    currentPrivatePublicId === nextPublicId &&
    currentPublicPublicId === nextPublicId
  ) {
    return {
      avatarUrl: validated.avatarUrl,
      profilePicturePublicId: nextPublicId,
      previousPublicId: currentPrivatePublicId,
      previousAvatarUrl: currentPrivateAvatarUrl,
      changed: false,
    };
  }

  const updatedAtValue = params.makeServerTimestamp();
  const nextPictureUpdatedAt = validated.avatarUrl === null ? null : params.makeServerTimestamp();

  params.transaction.update(params.userRef, {
    photoUrl: validated.avatarUrl,
    profilePicturePublicId: nextPublicId,
    profilePictureUpdatedAt: nextPictureUpdatedAt,
    updatedAt: updatedAtValue,
  });
  params.transaction.update(params.publicRef, {
    avatarUrl: validated.avatarUrl,
    profilePicturePublicId: nextPublicId,
    profilePictureUpdatedAt: nextPictureUpdatedAt,
    updatedAt: updatedAtValue,
  });

  return {
    avatarUrl: validated.avatarUrl,
    profilePicturePublicId: nextPublicId,
    previousPublicId: currentPrivatePublicId,
    previousAvatarUrl: currentPrivateAvatarUrl,
    changed: true,
  };
}
