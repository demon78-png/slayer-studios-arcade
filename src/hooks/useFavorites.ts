import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../app/providers/AuthProvider';
import { useToast } from '../app/providers/ToastProvider';
import {
  addUserFavorite,
  fetchUserFavorites,
  importGuestFavoritesToAccount,
  removeUserFavorite,
} from '../services/player/playerService';
import { clearStoredGuestFavorites, useGuestFavorites } from './useGuestFavorites';

/**
 * Unified favorites hook:
 * - Signed-in verified players sync with Firestore (/users/{uid}/favorites).
 * - Guests stay strictly in localStorage (never silently uploaded on sign-in).
 */
export function useFavorites() {
  const { user, authReady } = useAuth();
  const { showToast } = useToast();
  const guest = useGuestFavorites();

  const isSyncedMode = Boolean(authReady && user && user.emailVerified);
  const uid = user?.uid ?? null;

  const [cloudIds, setCloudIds] = useState<string[]>([]);
  const [loadingCloud, setLoadingCloud] = useState(false);

  const reloadCloudFavorites = useCallback(async () => {
    if (!isSyncedMode || !uid) {
      setCloudIds([]);
      return;
    }
    setLoadingCloud(true);
    try {
      const records = await fetchUserFavorites(uid);
      setCloudIds(records.map((r) => r.gameId));
    } catch {
      showToast('Could not load synced favorites from your account.', 'error');
    } finally {
      setLoadingCloud(false);
    }
  }, [isSyncedMode, showToast, uid]);

  useEffect(() => {
    if (!isSyncedMode || !uid) {
      setCloudIds([]);
      return;
    }
    void reloadCloudFavorites();
  }, [isSyncedMode, reloadCloudFavorites, uid]);

  const favoriteIds = isSyncedMode ? cloudIds : guest.favoriteIds;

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

      const exists = cloudIds.includes(gameId);
      setCloudIds((prev) =>
        exists ? prev.filter((id) => id !== gameId) : [gameId, ...prev],
      );

      const op = exists
        ? removeUserFavorite(uid, gameId)
        : addUserFavorite(uid, gameId);

      void op
        .then(() => {
          showToast(
            exists
              ? `Removed ${gameTitle} from your account favorites.`
              : `Saved ${gameTitle} to your account favorites.`,
            'success',
            exists ? 'Removed Favorite' : 'Favorite Saved',
          );
        })
        .catch(() => {
          // Roll back optimistic update on failure.
          setCloudIds((prev) =>
            exists ? [gameId, ...prev] : prev.filter((id) => id !== gameId),
          );
          showToast('Could not update favorite. Please try again.', 'error');
        });
    },
    [cloudIds, guest, isSyncedMode, showToast, uid],
  );

  const importGuestFavorites = useCallback(async (): Promise<number> => {
    if (!isSyncedMode || !uid || guest.favoriteIds.length === 0) {
      return 0;
    }
    const count = await importGuestFavoritesToAccount(uid, guest.favoriteIds, cloudIds);
    clearStoredGuestFavorites();
    guest.clearFavorites();
    await reloadCloudFavorites();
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
  }, [cloudIds, guest, isSyncedMode, reloadCloudFavorites, showToast, uid]);

  return {
    favoriteIds,
    isFavorite,
    toggleFavorite,
    isSyncedMode,
    loading: isSyncedMode ? loadingCloud : false,
    guestFavoriteIds: guest.favoriteIds,
    importGuestFavorites,
    reloadCloudFavorites,
  };
}
