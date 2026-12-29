import { describe, expect, it } from 'vitest';
import {
  AvatarConcurrencyConflictError,
  AvatarUpdateNotFoundError,
  executeAvatarUpdateInTransaction,
  isAvatarConcurrencyConflictError,
  type AvatarSnapshotLike,
  type AvatarTransactionAdapter,
} from './avatarTransaction';

const UID = 'user_alpha';
const USER_REF = `users/${UID}`;
const PUBLIC_REF = `publicProfiles/${UID}`;
const URL_OLD = 'https://res.cloudinary.com/slayer-test/image/upload/v1/old.png';
const URL_A = 'https://res.cloudinary.com/slayer-test/image/upload/v1/tab_a.png';
const URL_B = 'https://res.cloudinary.com/slayer-test/image/upload/v1/tab_b.png';
const URL_GOOGLE = 'https://lh3.googleusercontent.com/a/example-photo';
const ID_OLD = `slayer-arcade/avatars/${UID}/old_1`;
const ID_A = `slayer-arcade/avatars/${UID}/tab_a_1`;
const ID_B = `slayer-arcade/avatars/${UID}/tab_b_1`;

class FakeFirestoreStore {
  docs = new Map<string, Record<string, unknown>>();
  events: string[] = [];
  private tsCounter = 0;

  seed(path: string, data: Record<string, unknown>) {
    this.docs.set(path, { ...data });
  }

  makeServerTimestamp = () => {
    this.tsCounter += 1;
    return `SERVER_TS_${this.tsCounter}`;
  };

  async runTransaction<T>(
    fn: (tx: AvatarTransactionAdapter<string, AvatarSnapshotLike>) => Promise<T>,
  ): Promise<T> {
    const stagedWrites = new Map<string, Record<string, unknown>>();
    const tx: AvatarTransactionAdapter<string, AvatarSnapshotLike> = {
      get: async (ref) => {
        this.events.push(`get:${ref}`);
        const current = this.docs.get(ref);
        return {
          exists: () => current !== undefined,
          data: () => (current ? { ...current } : undefined),
        };
      },
      update: (ref, patch) => {
        this.events.push(`update:${ref}`);
        const base = stagedWrites.get(ref) ?? this.docs.get(ref);
        if (!base) {
          throw new Error(`Cannot update missing document ${ref}`);
        }
        stagedWrites.set(ref, { ...base, ...patch });
      },
    };

    const result = await fn(tx);
    for (const [ref, nextData] of stagedWrites.entries()) {
      this.docs.set(ref, nextData);
    }
    return result;
  }
}

function seedSyncedProfile(
  store: FakeFirestoreStore,
  avatarUrl: string | null,
  publicId: string | null,
) {
  store.seed(USER_REF, {
    uid: UID,
    displayName: 'Slayer Player',
    photoUrl: avatarUrl,
    profilePicturePublicId: publicId,
    themePreference: 'dark',
  });
  store.seed(PUBLIC_REF, {
    uid: UID,
    displayName: 'Slayer Player',
    avatarUrl,
    profilePicturePublicId: publicId,
    isPublic: true,
    bio: 'Original bio',
  });
}

describe('executeAvatarUpdateInTransaction', () => {
  it('reads both docs before writing and atomically updates private and public records', async () => {
    const store = new FakeFirestoreStore();
    seedSyncedProfile(store, URL_OLD, ID_OLD);

    const result = await store.runTransaction((transaction) =>
      executeAvatarUpdateInTransaction({
        transaction,
        userRef: USER_REF,
        publicRef: PUBLIC_REF,
        input: {
          avatarUrl: URL_A,
          profilePicturePublicId: ID_A,
          expectedPreviousPublicId: ID_OLD,
          expectedPreviousAvatarUrl: URL_OLD,
        },
        makeServerTimestamp: store.makeServerTimestamp,
      }),
    );

    expect(store.events).toEqual([
      `get:${USER_REF}`,
      `get:${PUBLIC_REF}`,
      `update:${USER_REF}`,
      `update:${PUBLIC_REF}`,
    ]);
    expect(result).toEqual({
      avatarUrl: URL_A,
      profilePicturePublicId: ID_A,
      previousPublicId: ID_OLD,
      previousAvatarUrl: URL_OLD,
      changed: true,
    });
    expect(store.docs.get(USER_REF)).toMatchObject({
      photoUrl: URL_A,
      profilePicturePublicId: ID_A,
      themePreference: 'dark',
    });
    expect(store.docs.get(PUBLIC_REF)).toMatchObject({
      avatarUrl: URL_A,
      profilePicturePublicId: ID_A,
      bio: 'Original bio',
    });
  });

  it('rejects cross-tab avatar replacement conflict and preserves the winning tab avatar', async () => {
    const store = new FakeFirestoreStore();
    seedSyncedProfile(store, URL_OLD, ID_OLD);

    // Tab A commits first
    await store.runTransaction((transaction) =>
      executeAvatarUpdateInTransaction({
        transaction,
        userRef: USER_REF,
        publicRef: PUBLIC_REF,
        input: {
          avatarUrl: URL_A,
          profilePicturePublicId: ID_A,
          expectedPreviousPublicId: ID_OLD,
          expectedPreviousAvatarUrl: URL_OLD,
        },
        makeServerTimestamp: store.makeServerTimestamp,
      }),
    );

    // Tab B tries to commit using stale expectedPreviousPublicId = ID_OLD
    let caught: unknown;
    try {
      await store.runTransaction((transaction) =>
        executeAvatarUpdateInTransaction({
          transaction,
          userRef: USER_REF,
          publicRef: PUBLIC_REF,
          input: {
            avatarUrl: URL_B,
            profilePicturePublicId: ID_B,
            expectedPreviousPublicId: ID_OLD,
            expectedPreviousAvatarUrl: URL_OLD,
          },
          makeServerTimestamp: store.makeServerTimestamp,
        }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AvatarConcurrencyConflictError);
    expect(isAvatarConcurrencyConflictError(caught)).toBe(true);
    expect((caught as AvatarConcurrencyConflictError).activePublicIds).toEqual([ID_A]);
    expect(store.docs.get(USER_REF)?.profilePicturePublicId).toBe(ID_A);
    expect(store.docs.get(PUBLIC_REF)?.profilePicturePublicId).toBe(ID_A);
  });

  it('blocks concurrent replacement and removal in both orders', async () => {
    // Order 1: Tab A replaces -> Tab B tries to remove stale avatar
    const store1 = new FakeFirestoreStore();
    seedSyncedProfile(store1, URL_OLD, ID_OLD);
    await store1.runTransaction((transaction) =>
      executeAvatarUpdateInTransaction({
        transaction,
        userRef: USER_REF,
        publicRef: PUBLIC_REF,
        input: {
          avatarUrl: URL_A,
          profilePicturePublicId: ID_A,
          expectedPreviousPublicId: ID_OLD,
        },
        makeServerTimestamp: store1.makeServerTimestamp,
      }),
    );
    await expect(
      store1.runTransaction((transaction) =>
        executeAvatarUpdateInTransaction({
          transaction,
          userRef: USER_REF,
          publicRef: PUBLIC_REF,
          input: {
            avatarUrl: null,
            profilePicturePublicId: null,
            expectedPreviousPublicId: ID_OLD,
          },
          makeServerTimestamp: store1.makeServerTimestamp,
        }),
      ),
    ).rejects.toMatchObject({
      code: 'avatar_conflict',
      activePublicIds: [ID_A],
    });
    expect(store1.docs.get(PUBLIC_REF)?.avatarUrl).toBe(URL_A);

    // Order 2: Tab A removes -> Tab B tries to replace stale avatar
    const store2 = new FakeFirestoreStore();
    seedSyncedProfile(store2, URL_OLD, ID_OLD);
    await store2.runTransaction((transaction) =>
      executeAvatarUpdateInTransaction({
        transaction,
        userRef: USER_REF,
        publicRef: PUBLIC_REF,
        input: {
          avatarUrl: null,
          profilePicturePublicId: null,
          expectedPreviousPublicId: ID_OLD,
        },
        makeServerTimestamp: store2.makeServerTimestamp,
      }),
    );
    expect(store2.docs.get(USER_REF)).toMatchObject({
      photoUrl: null,
      profilePicturePublicId: null,
      profilePictureUpdatedAt: null,
    });
    await expect(
      store2.runTransaction((transaction) =>
        executeAvatarUpdateInTransaction({
          transaction,
          userRef: USER_REF,
          publicRef: PUBLIC_REF,
          input: {
            avatarUrl: URL_B,
            profilePicturePublicId: ID_B,
            expectedPreviousPublicId: ID_OLD,
          },
          makeServerTimestamp: store2.makeServerTimestamp,
        }),
      ),
    ).rejects.toMatchObject({
      code: 'avatar_conflict',
      activePublicIds: [],
    });
    expect(store2.docs.get(USER_REF)?.photoUrl).toBeNull();
  });

  it('detects concurrent external Google OAuth avatar removal via expectedPreviousAvatarUrl', async () => {
    const store = new FakeFirestoreStore();
    seedSyncedProfile(store, null, null);

    await expect(
      store.runTransaction((transaction) =>
        executeAvatarUpdateInTransaction({
          transaction,
          userRef: USER_REF,
          publicRef: PUBLIC_REF,
          input: {
            avatarUrl: null,
            profilePicturePublicId: null,
            expectedPreviousPublicId: null,
            expectedPreviousAvatarUrl: URL_GOOGLE,
          },
          makeServerTimestamp: store.makeServerTimestamp,
        }),
      ),
    ).rejects.toBeInstanceOf(AvatarConcurrencyConflictError);
  });

  it('protects both public IDs when private and public documents have drifted', async () => {
    const store = new FakeFirestoreStore();
    store.seed(USER_REF, { photoUrl: URL_A, profilePicturePublicId: ID_A });
    store.seed(PUBLIC_REF, { avatarUrl: URL_B, profilePicturePublicId: ID_B });

    let caught: unknown;
    try {
      await store.runTransaction((transaction) =>
        executeAvatarUpdateInTransaction({
          transaction,
          userRef: USER_REF,
          publicRef: PUBLIC_REF,
          input: {
            avatarUrl: URL_OLD,
            profilePicturePublicId: ID_OLD,
            expectedPreviousPublicId: ID_A,
          },
          makeServerTimestamp: store.makeServerTimestamp,
        }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AvatarConcurrencyConflictError);
    expect([...(caught as AvatarConcurrencyConflictError).activePublicIds].sort()).toEqual(
      [ID_A, ID_B].sort(),
    );
    expect(store.docs.get(USER_REF)?.profilePicturePublicId).toBe(ID_A);
    expect(store.docs.get(PUBLIC_REF)?.profilePicturePublicId).toBe(ID_B);
  });

  it('throws AvatarUpdateNotFoundError when private or public profile document is missing', async () => {
    const store = new FakeFirestoreStore();
    store.seed(USER_REF, { photoUrl: URL_OLD, profilePicturePublicId: ID_OLD });

    await expect(
      store.runTransaction((transaction) =>
        executeAvatarUpdateInTransaction({
          transaction,
          userRef: USER_REF,
          publicRef: PUBLIC_REF,
          input: {
            avatarUrl: URL_A,
            profilePicturePublicId: ID_A,
            expectedPreviousPublicId: ID_OLD,
          },
          makeServerTimestamp: store.makeServerTimestamp,
        }),
      ),
    ).rejects.toBeInstanceOf(AvatarUpdateNotFoundError);
    expect(store.events).toEqual([`get:${USER_REF}`, `get:${PUBLIC_REF}`]);
  });

  it('skips redundant writes when both documents already match the requested avatar', async () => {
    const store = new FakeFirestoreStore();
    seedSyncedProfile(store, URL_A, ID_A);

    const result = await store.runTransaction((transaction) =>
      executeAvatarUpdateInTransaction({
        transaction,
        userRef: USER_REF,
        publicRef: PUBLIC_REF,
        input: {
          avatarUrl: URL_A,
          profilePicturePublicId: ID_A,
          expectedPreviousPublicId: ID_A,
          expectedPreviousAvatarUrl: URL_A,
        },
        makeServerTimestamp: store.makeServerTimestamp,
      }),
    );

    expect(result.changed).toBe(false);
    expect(store.events).toEqual([`get:${USER_REF}`, `get:${PUBLIC_REF}`]);
  });

  it('propagates Firestore transaction errors cleanly without mutating documents', async () => {
    const store = new FakeFirestoreStore();
    seedSyncedProfile(store, URL_OLD, ID_OLD);

    const failingTx: AvatarTransactionAdapter<string, AvatarSnapshotLike> = {
      get: async () => {
        throw new Error('simulated Firestore transaction abort');
      },
      update: () => {
        throw new Error('update should never be called');
      },
    };

    await expect(
      executeAvatarUpdateInTransaction({
        transaction: failingTx,
        userRef: USER_REF,
        publicRef: PUBLIC_REF,
        input: {
          avatarUrl: URL_A,
          profilePicturePublicId: ID_A,
          expectedPreviousPublicId: ID_OLD,
        },
        makeServerTimestamp: store.makeServerTimestamp,
      }),
    ).rejects.toThrow('simulated Firestore transaction abort');
    expect(store.docs.get(USER_REF)?.profilePicturePublicId).toBe(ID_OLD);
    expect(store.docs.get(PUBLIC_REF)?.profilePicturePublicId).toBe(ID_OLD);
  });
});
