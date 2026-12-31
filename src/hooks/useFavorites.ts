import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../app/providers/AuthProvider';
import { useToast } from '../app/providers/ToastProvider';
import {
  addUserFavorite,
  fetchUserFavorites,
  importGuestFavoritesToAccount,
  removeUserFavorite,
} from '../services/player/playerService';
import {
  createFavoritesController,
  type FavoritesCloudState,
} from './favoritesController';
import { clearStoredGuestFavorites, useGuestFavorites } from './useGuestFavorites';

/**
 * Unified favorites hook:
 * - Signed-in verified players sync with Firestore (/users/{uid}/favorites).
 * - Guests stay strictly in localStorage (never silently uploaded on sign-in).
 * - Cloud favorite IDs are bound to the active UID and guarded against async races.
 */
export function useFavorites() {
  const { user, authReady } = useAuth();
  const { showToast } = useToast();
  const guest = useGuestFavorites();
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  const isSyncedMode = Boolean(authReady && user && user.emailVerified);
  const uid = user?.uid ?? null;

  const [cloudState, setCloudState] = useState<FavoritesCloudState>({
    uid: null,
    ids: [],
    loading: false,
  });

  const controllerRef = useRef<ReturnType<typeof createFavoritesController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createFavoritesController({
      fetchFavoriteIds: async (targetUid) => {
        const records = await fetchUserFavorites(targetUid);
        return records.map((r) => r.gameId);
      },
      addFavorite: addUserFavorite,
      removeFavorite: removeUserFavorite,
      onStateChange: (next) => {
        setCloudState(next);
      },
      onError: (kind) => {
        if (kind === 'load') {
          showToastRef.current('Could not load synced favorites from your account.', 'error');
        } else {
          showToastRef.current('Could not update favorite. Please try again.', 'error');
        }
      },
      onToggleSuccess: (exists, gameTitle) => {
        showToastRef.current(
          exists
            ? `Removed ${gameTitle} from your account favorites.`
            : `Saved ${gameTitle} to your account favorites.`,
          'success',
          exists ? 'Removed Favorite' : 'Favorite Saved',
        );
      },
    });
  }

  useEffect(() => {
    const controller = controllerRef.current!;
    controller.activate();
    return () => {
      controller.dispose();
    };
  }, []);

  useEffect(() => {
    const controller = controllerRef.current!;
    void controller.syncContext(isSyncedMode, uid);
  }, [isSyncedMode, uid]);

  const reloadCloudFavorites = useCallback(async () => {
    await controllerRef.current?.reload();
  }, []);

  const boundCloudIds = isSyncedMode && uid && cloudState.uid === uid ? cloudState.ids : [];
  const favoriteIds = isSyncedMode ? boundCloudIds : guest.favoriteIds;

  const isFavorite = useCallback(
    (gameId: string) => favoriteIds.includes(gameId),
    [favoriteIds],
  );

  const toggleFavorite = useCallback(
    (gameId: string, gameTitle: string) => {
      if (!isSyncedMode || !uid) {
        guest.toggleFavorite(gameId, gameTitle);
        return;
      }
      void controllerRef.current?.toggle(gameId, gameTitle);
    },
    [guest, isSyncedMode, uid],
  );

  const importGuestFavorites = useCallback(async (): Promise<number> => {
    const controller = controllerRef.current;
    const sessionToken = controller?.captureSession() ?? null;
    if (!controller || !isSyncedMode || !sessionToken || guest.favoriteIds.length === 0) {
      return 0;
    }
    const existingIds = cloudState.uid === sessionToken.uid ? cloudState.ids : [];
    const count = await importGuestFavoritesToAccount(
      sessionToken.uid,
      guest.favoriteIds,
      existingIds,
    );
    if (!controller.isSessionCurrent(sessionToken)) {
      return count;
    }
    clearStoredGuestFavorites();
    guest.clearFavorites();
    await reloadCloudFavorites();
    if (!controller.isSessionCurrent(sessionToken)) {
      return count;
    }
    if (count > 0) {
      showToast(
        `Imported ${count} local ${count === 1 ? 'favorite' : 'favorites'} to your account.`,
        'success',
        'Favorites Imported',
      );
    } else {
      showToast('All local favorites were already saved in your account.', 'info');
    }
    return count;
  }, [cloudState.ids, cloudState.uid, guest, isSyncedMode, reloadCloudFavorites, showToast]);

  return {
    favoriteIds,
    isFavorite,
    toggleFavorite,
    isSyncedMode,
    loading: isSyncedMode ? (cloudState.uid !== uid || cloudState.loading) : false,
    guestFavoriteIds: guest.favoriteIds,
    importGuestFavorites,
    reloadCloudFavorites,
  };
}
