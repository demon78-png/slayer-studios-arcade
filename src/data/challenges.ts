import type { ChallengeCadence, ChallengeCategory, ChallengeDefinition } from '../types/competition';

/**
 * Definition-only starter challenge templates for Slayer Arcade.
 * IMPORTANT: Contains zero fake completions, progress, or claimed XP.
 * Live progress is stored strictly in /users/{uid}/challengeProgress/{challengeId}
 * and written exclusively by a trusted backend.
 */
export const STARTER_CHALLENGES: readonly ChallengeDefinition[] = [
  {
    id: 'daily-first-run',
    title: 'Daily Warmup',
    description: 'Complete 1 verified session in any playable Slayer Studios title today.',
    cadence: 'daily',
    category: 'gameplay',
    xpReward: 75,
    targetCount: 1,
    gameId: null,
    active: true,
    order: 1,
    source: 'starter_catalog',
  },
  {
    id: 'daily-puzzle-focus',
    title: 'Puzzle Focus',
    description: 'Record 2 verified puzzle sessions in Color Sorting Game today.',
    cadence: 'daily',
    category: 'gameplay',
    xpReward: 100,
    targetCount: 2,
    gameId: 'color-sorting-game',
    active: true,
    order: 2,
    source: 'starter_catalog',
  },
  {
    id: 'weekly-arcade-variety',
    title: 'Catalog Sampler',
    description: 'Record verified play sessions in 2 distinct Slayer Studios titles this week.',
    cadence: 'weekly',
    category: 'collection',
    xpReward: 250,
    targetCount: 2,
    gameId: null,
    active: true,
    order: 3,
    source: 'starter_catalog',
  },
  {
    id: 'weekly-snake-streak',
    title: 'Snake Endurance',
    description: 'Complete 5 verified sessions in Snake Game this week.',
    cadence: 'weekly',
    category: 'streak',
    xpReward: 300,
    targetCount: 5,
    gameId: 'snake-game',
    active: true,
    order: 4,
    source: 'starter_catalog',
  },
  {
    id: 'seasonal-curator',
    title: 'Season Curator',
    description: 'Save 3 Slayer Studios titles to your Favorites collection this season.',
    cadence: 'seasonal',
    category: 'collection',
    xpReward: 350,
    targetCount: 3,
    gameId: null,
    active: true,
    order: 5,
    source: 'starter_catalog',
  },
  {
    id: 'event-launch-showcase',
    title: 'Launch Showcase',
    description: 'Participate in an official Slayer Arcade live launch event.',
    cadence: 'event',
    category: 'event',
    xpReward: 500,
    targetCount: 1,
    gameId: null,
    active: true,
    order: 6,
    source: 'starter_catalog',
  },
] as const;

export function getChallengeCadenceLabel(cadence: ChallengeCadence): string {
  switch (cadence) {
    case 'daily':
      return 'Daily';
    case 'weekly':
      return 'Weekly';
    case 'seasonal':
      return 'Seasonal';
    case 'event':
      return 'Event';
  }
}

export function getChallengeCategoryLabel(category: ChallengeCategory): string {
  switch (category) {
    case 'gameplay':
      return 'Gameplay';
    case 'collection':
      return 'Collection';
    case 'social':
      return 'Social';
    case 'streak':
      return 'Streak';
    case 'event':
      return 'Event';
  }
}
