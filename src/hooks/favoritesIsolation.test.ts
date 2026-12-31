import { describe, expect, it, vi } from 'vitest';
import { createFavoritesController, type FavoritesCloudState } from './favoritesController';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('favoritesController session isolation', () => {
  it('1. drops delayed Account A favorites after switching to Account B', async () => {
    const dA = createDeferred<string[]>();
    const dB = createDeferred<string[]>();
    const controller = createFavoritesController({
      fetchFavoriteIds: (uid) => (uid === 'uid_a' ? dA.promise : dB.promise),
      addFavorite: async () => {},
      removeFavorite: async () => {},
      onStateChange: () => {},
    });

    const pA = controller.syncContext(true, 'uid_a');
    const pB = controller.syncContext(true, 'uid_b');

    dB.resolve(['game-b1']);
    await pB;

    dA.resolve(['game-a1', 'game-a2']);
    await pA;

    expect(controller.getState()).toEqual({ uid: 'uid_b', ids: ['game-b1'], loading: false });
    expect(controller.selectVisibleIds(['guest-1'])).toEqual(['game-b1']);
  });

  it('2. clears cloud IDs and reports error when Account B favorites load fails', async () => {
    const onError = vi.fn();
    const controller = createFavoritesController({
      fetchFavoriteIds: async (uid) => {
        if (uid === 'uid_a') return ['game-a1'];
        throw new Error('permission-denied');
      },
      addFavorite: async () => {},
      removeFavorite: async () => {},
      onStateChange: () => {},
      onError,
    });

    await controller.syncContext(true, 'uid_a');
    expect(controller.selectVisibleIds([])).toEqual(['game-a1']);

    await controller.syncContext(true, 'uid_b');
    expect(controller.getState()).toEqual({ uid: 'uid_b', ids: [], loading: false });
    expect(controller.selectVisibleIds([])).toEqual([]);
    expect(onError).toHaveBeenCalledWith('load');
  });

  it('3. drops pending favorites request after sign-out', async () => {
    const dA = createDeferred<string[]>();
    const onError = vi.fn();
    const controller = createFavoritesController({
      fetchFavoriteIds: () => dA.promise,
      addFavorite: async () => {},
      removeFavorite: async () => {},
      onStateChange: () => {},
      onError,
    });

    const pA = controller.syncContext(true, 'uid_a');
    await controller.syncContext(false, null);

    dA.resolve(['game-a1']);
    await pA;

    expect(controller.getState()).toEqual({ uid: null, ids: [], loading: false });
    expect(controller.selectVisibleIds(['guest-1'])).toEqual(['guest-1']);
    expect(onError).not.toHaveBeenCalled();
  });

  it('4 & 5. keeps guest favorites isolated across guest -> authenticated -> guest transitions', async () => {
    const controller = createFavoritesController({
      fetchFavoriteIds: async () => ['cloud-1'],
      addFavorite: async () => {},
      removeFavorite: async () => {},
      onStateChange: () => {},
    });

    await controller.syncContext(false, null);
    expect(controller.selectVisibleIds(['guest-only'])).toEqual(['guest-only']);

    await controller.syncContext(true, 'uid_a');
    expect(controller.selectVisibleIds(['guest-only'])).toEqual(['cloud-1']);

    await controller.syncContext(false, null);
    expect(controller.selectVisibleIds(['guest-only'])).toEqual(['guest-only']);
    expect(controller.getState()).toEqual({ uid: null, ids: [], loading: false });
  });

  it('6. ignores pending responses after component unmount (dispose)', async () => {
    const dA = createDeferred<string[]>();
    const states: FavoritesCloudState[] = [];
    const controller = createFavoritesController({
      fetchFavoriteIds: () => dA.promise,
      addFavorite: async () => {},
      removeFavorite: async () => {},
      onStateChange: (s) => states.push(s),
    });

    const pA = controller.syncContext(true, 'uid_a');
    const countBefore = states.length;
    controller.dispose();

    dA.resolve(['game-a1']);
    await pA;

    expect(states.length).toBe(countBefore);
  });

  it('7. keeps only the latest result across overlapping reloads', async () => {
    const d1 = createDeferred<string[]>();
    const d2 = createDeferred<string[]>();
    let n = 0;
    const controller = createFavoritesController({
      fetchFavoriteIds: () => (++n === 1 ? d1.promise : d2.promise),
      addFavorite: async () => {},
      removeFavorite: async () => {},
      onStateChange: () => {},
    });

    const p1 = controller.syncContext(true, 'uid_a');
    const p2 = controller.reload();

    d2.resolve(['fresh']);
    await p2;

    d1.resolve(['stale']);
    await p1;

    expect(controller.selectVisibleIds([])).toEqual(['fresh']);
  });

  it('8. preserves optimistic add/remove and rollback while ignoring stale cross-UID rollbacks', async () => {
    const dMut = createDeferred<void>();
    const onError = vi.fn();
    const onToggleSuccess = vi.fn();
    const controller = createFavoritesController({
      fetchFavoriteIds: async (uid) => (uid === 'uid_a' ? ['existing-a'] : ['existing-b']),
      addFavorite: () => dMut.promise,
      removeFavorite: async () => {},
      onStateChange: () => {},
      onError,
      onToggleSuccess,
    });

    await controller.syncContext(true, 'uid_a');
    const addPromise = controller.toggle('new-game', 'New Game');
    expect(controller.selectVisibleIds([])).toEqual(['new-game', 'existing-a']);

    // Failure rolls back on same UID.
    dMut.reject(new Error('network'));
    await addPromise;
    expect(controller.selectVisibleIds([])).toEqual(['existing-a']);
    expect(onError).toHaveBeenCalledWith('toggle');

    // Cross-UID failure never mutates Account B.
    const dMut2 = createDeferred<void>();
    const controller2 = createFavoritesController({
      fetchFavoriteIds: async (uid) => (uid === 'uid_a' ? ['existing-a'] : ['existing-b']),
      addFavorite: () => dMut2.promise,
      removeFavorite: async () => {},
      onStateChange: () => {},
      onError,
      onToggleSuccess,
    });
    await controller2.syncContext(true, 'uid_a');
    const p2 = controller2.toggle('other-a', 'Other A');
    await controller2.syncContext(true, 'uid_b');
    dMut2.reject(new Error('late-fail'));
    await p2;
    expect(controller2.selectVisibleIds([])).toEqual(['existing-b']);
  });

  it('9. drops stale Account A toggle resolve and reject after A -> B -> A re-entry', async () => {
    const dAdd = createDeferred<void>();
    const onError = vi.fn();
    const onToggleSuccess = vi.fn();
    const controller = createFavoritesController({
      fetchFavoriteIds: async (uid) => (uid === 'uid_a' ? ['a-initial'] : ['b-initial']),
      addFavorite: () => dAdd.promise,
      removeFavorite: async () => {},
      onStateChange: () => {},
      onError,
      onToggleSuccess,
    });

    await controller.syncContext(true, 'uid_a');
    const staleToggle = controller.toggle('a-stale', 'A Stale');

    await controller.syncContext(true, 'uid_b');
    await controller.syncContext(true, 'uid_a');

    // Resolving the old A mutation after returning to A must not fire a success toast.
    dAdd.resolve();
    await staleToggle;
    expect(onToggleSuccess).not.toHaveBeenCalled();
    expect(controller.selectVisibleIds([])).toEqual(['a-initial']);

    // Same check for rejection rollback and error toast.
    const dAddFail = createDeferred<void>();
    const controllerFail = createFavoritesController({
      fetchFavoriteIds: async (uid) => (uid === 'uid_a' ? ['a-initial', 'a-kept'] : ['b-initial']),
      addFavorite: () => dAddFail.promise,
      removeFavorite: async () => {},
      onStateChange: () => {},
      onError,
      onToggleSuccess,
    });

    await controllerFail.syncContext(true, 'uid_a');
    const staleFailToggle = controllerFail.toggle('a-new', 'A New');

    await controllerFail.syncContext(true, 'uid_b');
    await controllerFail.syncContext(true, 'uid_a');

    dAddFail.reject(new Error('late-a-fail'));
    await staleFailToggle;
    expect(onError).not.toHaveBeenCalled();
    expect(controllerFail.selectVisibleIds([])).toEqual(['a-initial', 'a-kept']);
  });

  it('10. drops stale Account A reload after A -> B -> A re-entry', async () => {
    const dA1 = createDeferred<string[]>();
    const dB = createDeferred<string[]>();
    const dA2 = createDeferred<string[]>();
    let aCalls = 0;

    const controller = createFavoritesController({
      fetchFavoriteIds: (uid) => {
        if (uid === 'uid_b') return dB.promise;
        aCalls += 1;
        return aCalls === 1 ? dA1.promise : dA2.promise;
      },
      addFavorite: async () => {},
      removeFavorite: async () => {},
      onStateChange: () => {},
    });

    const pA1 = controller.syncContext(true, 'uid_a');
    const pB = controller.syncContext(true, 'uid_b');
    dB.resolve(['b-1']);
    await pB;

    const pA2 = controller.syncContext(true, 'uid_a');
    dA2.resolve(['a-fresh']);
    await pA2;

    dA1.resolve(['a-stale']);
    await pA1;

    expect(controller.getState()).toEqual({ uid: 'uid_a', ids: ['a-fresh'], loading: false });
    expect(controller.selectVisibleIds([])).toEqual(['a-fresh']);
  });

  it('11. invalidates captureSession tokens across A -> B -> A, sign-out, and dispose', async () => {
    const controller = createFavoritesController({
      fetchFavoriteIds: async () => [],
      addFavorite: async () => {},
      removeFavorite: async () => {},
      onStateChange: () => {},
    });

    // Guest mode returns null session token.
    await controller.syncContext(false, null);
    expect(controller.captureSession()).toBeNull();

    await controller.syncContext(true, 'uid_a');
    const tokenA1 = controller.captureSession();
    expect(tokenA1).not.toBeNull();
    expect(controller.isSessionCurrent(tokenA1!)).toBe(true);
    const genA1 = controller.getSessionGeneration();

    await controller.syncContext(true, 'uid_b');
    expect(controller.isSessionCurrent(tokenA1!)).toBe(false);
    expect(controller.getSessionGeneration()).toBeGreaterThan(genA1);

    await controller.syncContext(true, 'uid_a');
    expect(controller.isSessionCurrent(tokenA1!)).toBe(false);

    const tokenA2 = controller.captureSession();
    expect(tokenA2).not.toBeNull();
    expect(controller.isSessionCurrent(tokenA2!)).toBe(true);

    // Sign-out invalidates tokenA2.
    await controller.syncContext(false, null);
    expect(controller.isSessionCurrent(tokenA2!)).toBe(false);

    // Re-entering A and disposing invalidates tokenA3 even after activate().
    await controller.syncContext(true, 'uid_a');
    const tokenA3 = controller.captureSession();
    expect(tokenA3).not.toBeNull();
    controller.dispose();
    expect(controller.isSessionCurrent(tokenA3!)).toBe(false);
    controller.activate();
    expect(controller.isSessionCurrent(tokenA3!)).toBe(false);
  });
});
