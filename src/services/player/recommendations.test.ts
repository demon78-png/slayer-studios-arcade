import { describe, expect, it } from 'vitest';
import { SLAYER_CATALOG } from '../../data/catalog';
import {
  publicProfileUpdateSchema,
  userPrivateUpdateSchema,
} from '../../lib/firebase/validation';
import { buildRecommendations, shouldRecordPlayInSession } from './recommendations';

describe('M4 deterministic recommendations & validation', () => {
  it('returns non-personalized studio spotlight when personalizationOptIn is false', () => {
    const recs = buildRecommendations({
      catalog: SLAYER_CATALOG,
      favoriteIds: ['snake-game'],
      recentGameIds: ['candy-puzzle-game'],
      personalizationOptIn: false,
      limit: 3,
    });
    expect(recs.length).toBe(3);
    expect(recs.every((entry) => entry.personalized === false)).toBe(true);
    expect(recs[0]?.game.featured).toBe(true);
  });

  it('prioritizes matching categories when personalized and excludes already-favorited games', () => {
    const recs = buildRecommendations({
      catalog: SLAYER_CATALOG,
      favoriteIds: ['color-sorting-game'],
      recentGameIds: [],
      personalizationOptIn: true,
      limit: 3,
    });
    expect(recs.some((entry) => entry.game.id === 'color-sorting-game')).toBe(false);
    expect(recs[0]?.game.categories.some((c) => c === 'Puzzle' || c === 'Casual')).toBe(true);
    expect(recs[0]?.personalized).toBe(true);
  });

  it('deduplicates play history records per uid and gameId within a session', () => {
    const recorded = new Set<string>(['u1:snake-game']);
    expect(shouldRecordPlayInSession(recorded, 'u1', 'snake-game')).toBe(false);
    expect(shouldRecordPlayInSession(recorded, 'u1', 'color-sorting-game')).toBe(true);
    expect(shouldRecordPlayInSession(recorded, 'u2', 'snake-game')).toBe(true);
  });

  it('rejects shadow fields (role/xp) on userPrivateUpdateSchema', () => {
    expect(
      userPrivateUpdateSchema.safeParse({
        displayName: 'Slayer',
        themePreference: 'dark',
        personalizationOptIn: true,
        role: 'admin',
      }).success,
    ).toBe(false);
  });

  it('rejects email injection and non-HTTPS URLs on publicProfileUpdateSchema', () => {
    expect(
      publicProfileUpdateSchema.safeParse({
        displayName: 'Slayer',
        isPublic: true,
        email: 'leak@example.com',
      }).success,
    ).toBe(false);
    expect(
      publicProfileUpdateSchema.safeParse({
        displayName: 'Slayer',
        isPublic: true,
        avatarUrl: 'javascript:alert(1)',
      }).success,
    ).toBe(false);
  });

  it('accepts valid public profile update with nullable optional fields', () => {
    expect(
      publicProfileUpdateSchema.safeParse({
        displayName: 'Slayer Champion',
        bio: 'Puzzle and classic arcade fan.',
        avatarUrl: null,
        bannerUrl: 'https://slayerstudios.example/banner.png',
        isPublic: true,
        featuredAchievementIds: [],
      }).success,
    ).toBe(true);
  });
});
