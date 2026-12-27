import type { AchievementDefinition } from '../types/progression';

/**
 * Definition-only starter achievement catalog for Slayer Arcade.
 * IMPORTANT: Contains zero fake unlocks or player XP grants. Actual player unlocks
 * live exclusively in Firestore under /users/{uid}/achievements/{achievementId}
 * and are issued by a trusted server-side process.
 */
export const STARTER_ACHIEVEMENTS: readonly AchievementDefinition[] = [
  {
    id: 'welcome-challenger',
    title: 'Welcome Challenger',
    description: 'Create and verify your official Slayer Arcade account.',
    category: 'platform',
    rarity: 'common',
    xpReward: 100,
    gameId: null,
    active: true,
    order: 1,
    source: 'starter_catalog',
  },
  {
    id: 'first-session',
    title: 'First Session',
    description: 'Launch and play your first approved Slayer Studios title.',
    category: 'gameplay',
    rarity: 'common',
    xpReward: 150,
    gameId: null,
    active: true,
    order: 2,
    source: 'starter_catalog',
  },
  {
    id: 'curator-rookie',
    title: 'Curator Rookie',
    description: 'Save 3 Slayer Studios titles to your Favorites collection.',
    category: 'collection',
    rarity: 'common',
    xpReward: 150,
    gameId: null,
    active: true,
    order: 3,
    source: 'starter_catalog',
  },
  {
    id: 'public-identity',
    title: 'Public Identity',
    description: 'Customize your public player card with a bio and make it visible.',
    category: 'social',
    rarity: 'common',
    xpReward: 120,
    gameId: null,
    active: true,
    order: 4,
    source: 'starter_catalog',
  },
  {
    id: 'color-sort-initiate',
    title: 'Order Out of Chaos',
    description: 'Complete a verified session in Color Sorting Game.',
    category: 'gameplay',
    rarity: 'rare',
    xpReward: 250,
    gameId: 'color-sorting-game',
    active: true,
    order: 5,
    source: 'starter_catalog',
  },
  {
    id: 'snake-reflex-initiate',
    title: 'Arcade Reflexes',
    description: 'Complete a verified session in Snake Game.',
    category: 'gameplay',
    rarity: 'rare',
    xpReward: 250,
    gameId: 'snake-game',
    active: true,
    order: 6,
    source: 'starter_catalog',
  },
  {
    id: 'studio-explorer',
    title: 'Studio Explorer',
    description: 'Record verified play sessions across 2 distinct Slayer Studios titles.',
    category: 'collection',
    rarity: 'rare',
    xpReward: 300,
    gameId: null,
    active: true,
    order: 7,
    source: 'starter_catalog',
  },
  {
    id: 'dedicated-regular',
    title: 'Arcade Regular',
    description: 'Complete 10 verified play sessions across Slayer Arcade.',
    category: 'gameplay',
    rarity: 'epic',
    xpReward: 500,
    gameId: null,
    active: true,
    order: 8,
    source: 'starter_catalog',
  },
  {
    id: 'founder-season',
    title: 'Founding Challenger',
    description: 'Participate in an official Slayer Arcade launch event.',
    category: 'event',
    rarity: 'legendary',
    xpReward: 1000,
    gameId: null,
    active: true,
    order: 9,
    source: 'starter_catalog',
  },
] as const;

export function getAchievementCategoryLabel(category: AchievementDefinition['category']): string {
  switch (category) {
    case 'platform':
      return 'Platform';
    case 'gameplay':
      return 'Gameplay';
    case 'social':
      return 'Social';
    case 'collection':
      return 'Collection';
    case 'event':
      return 'Event';
  }
}

export function getAchievementRarityLabel(rarity: AchievementDefinition['rarity']): string {
  switch (rarity) {
    case 'common':
      return 'Common';
    case 'rare':
      return 'Rare';
    case 'epic':
      return 'Epic';
    case 'legendary':
      return 'Legendary';
  }
}
