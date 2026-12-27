import { getGameBySlug, SLAYER_CATALOG } from '../../data/catalog';
import type { GameRecord } from '../../types/game';

/**
 * Catalog service boundary.
 * Backed by approved local Slayer Studios records in M1/M2 so M3 can introduce
 * Firestore queries cleanly without rewriting UI components.
 */
export const catalogService = {
  async listGames(): Promise<readonly GameRecord[]> {
    return SLAYER_CATALOG;
  },

  async getBySlug(slug: string): Promise<GameRecord | undefined> {
    return getGameBySlug(slug, SLAYER_CATALOG);
  },
};
