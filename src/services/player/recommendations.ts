import type { GameRecord } from '../../types/game';

export interface RecommendationInput {
  catalog: readonly GameRecord[];
  favoriteIds: readonly string[];
  recentGameIds: readonly string[];
  personalizationOptIn: boolean;
  limit?: number;
}

export interface RecommendedGame {
  game: GameRecord;
  reason: string;
  score: number;
  personalized: boolean;
}

/**
 * Pure deterministic recommender.
 * Never fabricates ratings, play counts, or AI claims.
 * When personalizationOptIn is false, returns a transparent non-personalized studio spotlight.
 */
export function buildRecommendations(input: RecommendationInput): RecommendedGame[] {
  const { catalog, favoriteIds, recentGameIds, personalizationOptIn, limit = 3 } = input;
  const maxItems = Math.max(1, limit);

  if (!personalizationOptIn) {
    return [...catalog]
      .sort((a, b) => {
        const aRank = (a.featured ? 2 : 0) + (a.staffPick ? 1 : 0);
        const bRank = (b.featured ? 2 : 0) + (b.staffPick ? 1 : 0);
        return bRank - aRank || a.title.localeCompare(b.title);
      })
      .slice(0, maxItems)
      .map((game) => ({
        game,
        reason: game.featured ? 'Studio featured title' : 'Slayer Studios catalog',
        score: (game.featured ? 2 : 0) + (game.staffPick ? 1 : 0),
        personalized: false,
      }));
  }

  const favSet = new Set(favoriteIds);
  const recentSet = new Set(recentGameIds);
  const categoryWeights = new Map<string, number>();
  const tagWeights = new Map<string, number>();

  for (const game of catalog) {
    const isFav = favSet.has(game.id);
    const isRecent = recentSet.has(game.id);
    const weight = (isFav ? 3 : 0) + (isRecent ? 2 : 0);
    if (weight === 0) {
      continue;
    }
    for (const cat of game.categories) {
      categoryWeights.set(cat, (categoryWeights.get(cat) ?? 0) + weight);
    }
    for (const tag of game.tags) {
      tagWeights.set(tag, (tagWeights.get(tag) ?? 0) + weight);
    }
  }

  const hasSignals = categoryWeights.size > 0 || tagWeights.size > 0;
  const candidates = catalog.filter((game) => !favSet.has(game.id));
  const pool = candidates.length > 0 ? candidates : [...catalog];

  return pool
    .map((game) => {
      let score = 0;
      let bestCategory: string | null = null;
      let bestCategoryWeight = 0;

      if (hasSignals) {
        for (const cat of game.categories) {
          const w = categoryWeights.get(cat) ?? 0;
          score += w * 2;
          if (w > bestCategoryWeight) {
            bestCategoryWeight = w;
            bestCategory = cat;
          }
        }
        for (const tag of game.tags) {
          score += tagWeights.get(tag) ?? 0;
        }
      }

      if (game.featured) score += 2;
      if (game.staffPick) score += 1;
      if (game.isNew) score += 1;

      const reason = bestCategory
        ? `Matches ${bestCategory}`
        : game.featured
          ? 'Featured by Slayer Studios'
          : game.staffPick
            ? 'Studio pick'
            : 'Explore this genre';

      return { game, reason, score, personalized: hasSignals };
    })
    .sort((a, b) => b.score - a.score || a.game.title.localeCompare(b.game.title))
    .slice(0, maxItems);
}

/**
 * Pure session-deduplication check for play history increments.
 */
export function shouldRecordPlayInSession(
  recordedKeys: ReadonlySet<string>,
  uid: string,
  gameId: string,
): boolean {
  return !recordedKeys.has(`${uid}:${gameId}`);
}
