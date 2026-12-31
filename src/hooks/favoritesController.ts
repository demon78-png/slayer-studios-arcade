export interface FavoritesCloudState {
  uid: string | null;
  ids: string[];
  loading: boolean;
}

export interface FavoritesControllerOptions {
  fetchFavoriteIds: (uid: string) => Promise<string[]>;
  addFavorite: (uid: string, gameId: string) => Promise<void>;
  removeFavorite: (uid: string, gameId: string) => Promise<void>;
  onStateChange: (state: FavoritesCloudState) => void;
  onError?: (kind: 'load' | 'toggle') => void;
  onToggleSuccess?: (exists: boolean, gameTitle: string) => void;
}

export interface FavoritesSessionToken {
  readonly uid: string;
  readonly sessionGeneration: number;
}

/**
 * Generation-protected cloud favorites state machine.
 *
 * Guarantees:
 * - Stored cloud IDs are bound to their owning UID (`cloudState.uid`).
 * - Account switches (including A -> B -> A), auth<->guest transitions, overlapping
 *   reloads, and unmount invalidate in-flight requests and mutations so stale results
 *   or rollbacks can never overwrite current state.
 * - Reload failures clear cloud IDs for the active UID instead of keeping old-account IDs.
 * - Optimistic toggle updates and rollbacks apply only if the originating session generation
 *   is still active.
 */
export function createFavoritesController(options: FavoritesControllerOptions) {
  let active = true;
  let requestSeq = 0;
  let sessionGeneration = 0;
  let activeUid: string | null = null;
  let isSyncedMode = false;
  let state: FavoritesCloudState = { uid: null, ids: [], loading: false };

  function emit(next: FavoritesCloudState): void {
    state = next;
    options.onStateChange(state);
  }

  function isReloadCurrent(seq: number, expectedGen: number, expectedUid: string): boolean {
    return (
      active &&
      isSyncedMode &&
      activeUid === expectedUid &&
      sessionGeneration === expectedGen &&
      requestSeq === seq
    );
  }

  function isMutationCurrent(expectedGen: number, expectedUid: string): boolean {
    return (
      active &&
      isSyncedMode &&
      activeUid === expectedUid &&
      sessionGeneration === expectedGen
    );
  }

  return {
    getState(): FavoritesCloudState {
      return state;
    },

    getSessionGeneration(): number {
      return sessionGeneration;
    },

    captureSession(): FavoritesSessionToken | null {
      if (!active || !isSyncedMode || !activeUid) {
        return null;
      }
      return { uid: activeUid, sessionGeneration };
    },

    isSessionCurrent(token: FavoritesSessionToken): boolean {
      return isMutationCurrent(token.sessionGeneration, token.uid);
    },

    activate(): void {
      active = true;
    },

    dispose(): void {
      active = false;
      requestSeq += 1;
      sessionGeneration += 1;
    },

    async syncContext(nextSyncedMode: boolean, nextUid: string | null): Promise<void> {
      const normalizedUid = nextSyncedMode && nextUid ? nextUid : null;
      const contextChanged = isSyncedMode !== nextSyncedMode || activeUid !== normalizedUid;

      isSyncedMode = nextSyncedMode;
      activeUid = normalizedUid;

      if (contextChanged) {
        sessionGeneration += 1;
        requestSeq += 1;
      }

      if (!normalizedUid) {
        requestSeq += 1;
        if (state.uid !== null || state.ids.length > 0 || state.loading) {
          emit({ uid: null, ids: [], loading: false });
        }
        return;
      }

      if (contextChanged) {
        emit({ uid: normalizedUid, ids: [], loading: true });
      }

      await this.reload();
    },

    async reload(): Promise<void> {
      if (!active || !isSyncedMode || !activeUid) {
        requestSeq += 1;
        emit({ uid: null, ids: [], loading: false });
        return;
      }

      const targetUid = activeUid;
      const expectedGen = sessionGeneration;
      requestSeq += 1;
      const seq = requestSeq;

      emit({
        uid: targetUid,
        ids: state.uid === targetUid ? state.ids : [],
        loading: true,
      });

      try {
        const ids = await options.fetchFavoriteIds(targetUid);
        if (!isReloadCurrent(seq, expectedGen, targetUid)) {
          return;
        }
        emit({ uid: targetUid, ids, loading: false });
      } catch {
        if (!isReloadCurrent(seq, expectedGen, targetUid)) {
          return;
        }
        emit({ uid: targetUid, ids: [], loading: false });
        options.onError?.('load');
      }
    },

    toggle(gameId: string, gameTitle: string): Promise<void> {
      if (!active || !isSyncedMode || !activeUid) {
        return Promise.resolve();
      }
      const targetUid = activeUid;
      const expectedGen = sessionGeneration;
      const currentIds = state.uid === targetUid ? state.ids : [];
      const exists = currentIds.includes(gameId);
      const nextIds = exists
        ? currentIds.filter((id) => id !== gameId)
        : [gameId, ...currentIds];

      emit({ uid: targetUid, ids: nextIds, loading: state.loading });

      const op = exists
        ? options.removeFavorite(targetUid, gameId)
        : options.addFavorite(targetUid, gameId);

      return op
        .then(() => {
          if (!isMutationCurrent(expectedGen, targetUid)) {
            return;
          }
          options.onToggleSuccess?.(exists, gameTitle);
        })
        .catch(() => {
          if (!isMutationCurrent(expectedGen, targetUid) || state.uid !== targetUid) {
            return;
          }
          const rolledBack = exists
            ? (state.ids.includes(gameId) ? state.ids : [gameId, ...state.ids])
            : state.ids.filter((id) => id !== gameId);
          emit({ uid: targetUid, ids: rolledBack, loading: state.loading });
          options.onError?.('toggle');
        });
    },

    selectVisibleIds(guestIds: string[]): string[] {
      if (!isSyncedMode || !activeUid) {
        return guestIds;
      }
      return state.uid === activeUid ? state.ids : [];
    },
  };
}
