import type { CatalogFilterOptions, GameRecord } from '../types/game';

/**
 * Approved Slayer Studios starter catalog.
 * Note: All 21 third-party embeds from Okay Arcade are intentionally excluded.
 * No game URLs or copyrighted artwork are invented; games await approved build URLs in M2.
 */
export const SLAYER_CATALOG: readonly GameRecord[] = [
  {
    id: 'color-sorting-game',
    slug: 'color-sorting-game',
    title: 'Color Sorting Game',
    shortDescription:
      'Relaxing logic sorting puzzle designed for quick sessions and progressive challenge.',
    description:
      'Official Slayer Studios puzzle entry. Planned modes and capabilities (such as water sort, ball sort, level progression, daily challenges, and offline play) will be surfaced strictly as verified in the approved build.',
    categories: ['Puzzle', 'Casual', 'Logic'],
    tags: ['puzzle', 'sorting', 'logic', 'casual'],
    coverUrl: null,
    launchUrl: null,
    status: 'awaiting_url',
    featured: true,
    staffPick: true,
    isNew: true,
    supportsMobile: true,
    supportsDesktop: true,
    accentGradient: 'linear-gradient(135deg, #6c5ce7 0%, #00cec9 100%)',
    version: null,
  },
  {
    id: 'snake-game',
    slug: 'snake-game',
    title: 'Snake Game',
    shortDescription:
      'Classic arcade reflexes reimagined by Slayer Studios with crisp responsive controls.',
    description:
      'Official Slayer Studios arcade classic. Score tracking, cosmetics, challenges, and leaderboards will be enabled strictly after verified build integration in M2–M6.',
    categories: ['Arcade', 'Classic', 'Casual'],
    tags: ['arcade', 'classic', 'snake', 'reflex'],
    coverUrl: null,
    launchUrl: null,
    status: 'awaiting_url',
    featured: false,
    staffPick: true,
    isNew: true,
    supportsMobile: true,
    supportsDesktop: true,
    accentGradient: 'linear-gradient(135deg, #00cec9 0%, #22d3ee 50%, #6c5ce7 100%)',
    version: null,
  },
  {
    id: 'candy-puzzle-game',
    slug: 'candy-puzzle-game',
    title: 'Candy-themed Puzzle Game',
    shortDescription: 'Sweet match-style puzzle project currently in draft development.',
    description:
      'Held in draft status until the official Slayer Studios build and artwork are approved for review.',
    categories: ['Puzzle'],
    tags: ['puzzle', 'candy', 'draft'],
    coverUrl: null,
    launchUrl: null,
    status: 'draft',
    featured: false,
    staffPick: false,
    isNew: false,
    supportsMobile: true,
    supportsDesktop: true,
    accentGradient: 'linear-gradient(135deg, #ec4899 0%, #8b5cf6 100%)',
    version: null,
  },
  {
    id: 'business-empire',
    slug: 'business-empire',
    title: 'Business Empire',
    shortDescription: 'Strategy and incremental simulation experience currently in draft.',
    description:
      'Held in draft status until ready for review and approved deployment URL assignment.',
    categories: ['Strategy', 'Simulation', 'Incremental'],
    tags: ['strategy', 'simulation', 'incremental', 'draft'],
    coverUrl: null,
    launchUrl: null,
    status: 'draft',
    featured: false,
    staffPick: false,
    isNew: false,
    supportsMobile: true,
    supportsDesktop: true,
    accentGradient: 'linear-gradient(135deg, #fbbf24 0%, #8b5cf6 100%)',
    version: null,
  },
] as const;

export function getCatalogCategories(games: readonly GameRecord[] = SLAYER_CATALOG): string[] {
  const unique = new Set<string>();
  for (const game of games) {
    for (const cat of game.categories) {
      unique.add(cat);
    }
  }
  return Array.from(unique).sort((a, b) => a.localeCompare(b));
}

const STATUS_RANK: Record<GameRecord['status'], number> = {
  published: 0,
  awaiting_url: 1,
  draft: 2,
  unpublished: 3,
  archived: 4,
};

export function filterAndSortGames(
  games: readonly GameRecord[],
  options: CatalogFilterOptions,
): GameRecord[] {
  const query = options.search.trim().toLowerCase();
  const favSet = new Set(options.favoriteIds ?? []);

  const filtered = games.filter((game) => {
    if (options.favoritesOnly && !favSet.has(game.id)) {
      return false;
    }
    if (options.featuredOnly && !game.featured) {
      return false;
    }
    if (options.newOnly && !game.isNew) {
      return false;
    }
    if (options.mobileOnly && !game.supportsMobile) {
      return false;
    }
    if (options.desktopOnly && !game.supportsDesktop) {
      return false;
    }
    if (options.status && options.status !== 'all' && game.status !== options.status) {
      return false;
    }
    if (options.category !== 'all' && !game.categories.includes(options.category)) {
      return false;
    }
    if (query) {
      const haystack = [
        game.title,
        game.shortDescription,
        game.description,
        ...game.categories,
        ...game.tags,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) {
        return false;
      }
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (options.sort) {
      case 'name-asc':
        return a.title.localeCompare(b.title);
      case 'name-desc':
        return b.title.localeCompare(a.title);
      case 'category': {
        const catA = a.categories[0] ?? '';
        const catB = b.categories[0] ?? '';
        return catA.localeCompare(catB) || a.title.localeCompare(b.title);
      }
      case 'status':
        return STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.title.localeCompare(b.title);
    }
  });
}

export function getGameBySlug(
  slug: string,
  games: readonly GameRecord[] = SLAYER_CATALOG,
): GameRecord | undefined {
  return games.find((game) => game.slug === slug);
}

export function getRelatedGames(
  target: GameRecord,
  games: readonly GameRecord[] = SLAYER_CATALOG,
  limit = 3,
): GameRecord[] {
  const targetCategories = new Set(target.categories);
  const targetTags = new Set(target.tags);

  return games
    .filter((game) => game.id !== target.id)
    .map((game) => {
      const sharedCats = game.categories.filter((cat) => targetCategories.has(cat)).length;
      const sharedTags = game.tags.filter((tag) => targetTags.has(tag)).length;
      return { game, score: sharedCats * 2 + sharedTags };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.game.title.localeCompare(b.game.title))
    .slice(0, limit)
    .map((entry) => entry.game);
}

export function paginateItems<T>(
  items: readonly T[],
  requestedPage: number,
  pageSize: number,
): {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
} {
  const safePageSize = Math.max(1, pageSize);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const page = Math.min(Math.max(1, Math.floor(requestedPage) || 1), totalPages);
  const start = (page - 1) * safePageSize;
  return {
    items: items.slice(start, start + safePageSize),
    page,
    pageSize: safePageSize,
    totalItems,
    totalPages,
  };
}

export function getStatusLabel(status: GameRecord['status']): string {
  switch (status) {
    case 'published':
      return 'Playable';
    case 'awaiting_url':
      return 'Awaiting Build';
    case 'draft':
      return 'Draft';
    case 'unpublished':
      return 'Unpublished';
    case 'archived':
      return 'Archived';
  }
}
