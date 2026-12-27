import { useCallback, useState } from 'react';
import { useToast } from '../app/providers/ToastProvider';

const STORAGE_KEY = 'slayer_guest_favorites';

export function readStoredFavorites(): string[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
    return [];
  } catch {
    return [];
  }
}

export function clearStoredGuestFavorites(): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable.
  }
}

export function useGuestFavorites() {
  const [favoriteIds, setFavoriteIds] = useState<string[]>(readStoredFavorites);
  const { showToast } = useToast();

  const toggleFavorite = useCallback(
    (gameId: string, gameTitle: string) => {
      setFavoriteIds((prev) => {
        const exists = prev.includes(gameId);
        const next = exists ? prev.filter((id) => id !== gameId) : [...prev, gameId];
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Storage unavailable; keep in-memory state responsive
        }
        showToast(
          exists
            ? `Removed ${gameTitle} from local favorites.`
            : `Saved ${gameTitle} to local favorites.`,
          'success',
          exists ? 'Removed Favorite' : 'Favorite Saved',
        );
        return next;
      });
    },
    [showToast],
  );

  const clearFavorites = useCallback(() => {
    clearStoredGuestFavorites();
    setFavoriteIds([]);
  }, []);

  const isFavorite = useCallback((gameId: string) => favoriteIds.includes(gameId), [favoriteIds]);

  return { favoriteIds, isFavorite, toggleFavorite, clearFavorites };
}
