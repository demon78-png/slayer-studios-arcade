import { describe, expect, it } from 'vitest';
import { STARTER_ACHIEVEMENTS } from '../../data/achievements';
import {
  achievementDefinitionSchema,
  idSchema,
  playerProgressionSchema,
  xpLedgerEntrySchema,
} from '../../lib/firebase/validation';
import {
  buildAchievementEventId,
  computeLevelFromXp,
  evaluateNewAchievementUnlocks,
  filterFeaturedAchievements,
  getRankTitleForLevel,
  MAX_LEVEL,
  xpRequiredForLevel,
} from './progressionEngine';

describe('Progression Engine & exact-once unlock architecture', () => {
  it('computes monotonically increasing level XP thresholds', () => {
    expect(xpRequiredForLevel(1)).toBe(0);
    expect(xpRequiredForLevel(2)).toBe(100);
    expect(xpRequiredForLevel(3)).toBe(250);
    expect(xpRequiredForLevel(4)).toBe(450);
    expect(xpRequiredForLevel(5)).toBe(700);
    for (let lvl = 1; lvl < MAX_LEVEL; lvl += 1) {
      expect(xpRequiredForLevel(lvl + 1)).toBeGreaterThan(xpRequiredForLevel(lvl));
    }
  });

  it('handles edge cases safely in computeLevelFromXp', () => {
    expect(computeLevelFromXp(0)).toMatchObject({
      totalXp: 0,
      level: 1,
      rankTitle: 'Rookie',
      xpIntoLevel: 0,
      xpToNextLevel: 100,
      progressPct: 0,
      isMaxLevel: false,
    });

    expect(computeLevelFromXp(-500)).toMatchObject({ totalXp: 0, level: 1, progressPct: 0 });
    expect(computeLevelFromXp(Number.NaN)).toMatchObject({ totalXp: 0, level: 1 });

    // Exact level boundary lands cleanly at 0% into next level
    expect(computeLevelFromXp(100)).toMatchObject({
      level: 2,
      rankTitle: 'Challenger',
      xpIntoLevel: 0,
      xpToNextLevel: 150,
      progressPct: 0,
    });

    // Mid-level progress
    expect(computeLevelFromXp(175)).toMatchObject({
      level: 2,
      xpIntoLevel: 75,
      xpNeededForLevel: 150,
      xpToNextLevel: 75,
      progressPct: 50,
    });

    // Max level clamps cleanly
    const maxXp = xpRequiredForLevel(MAX_LEVEL) + 99999;
    expect(computeLevelFromXp(maxXp)).toMatchObject({
      level: MAX_LEVEL,
      rankTitle: 'Slayer Legend',
      isMaxLevel: true,
      progressPct: 100,
      xpToNextLevel: 0,
    });
  });

  it('maps rank titles across progression tiers', () => {
    expect(getRankTitleForLevel(1)).toBe('Rookie');
    expect(getRankTitleForLevel(5)).toBe('Contender');
    expect(getRankTitleForLevel(10)).toBe('Veteran');
    expect(getRankTitleForLevel(25)).toBe('Champion');
    expect(getRankTitleForLevel(50)).toBe('Slayer Legend');
  });

  it('generates deterministic Firestore-safe exact-once event IDs', () => {
    const first = buildAchievementEventId('user_abc-123', 'first-session');
    const second = buildAchievementEventId('user_abc-123', 'first-session');
    const otherUser = buildAchievementEventId('user_xyz-999', 'first-session');

    expect(first).toBe(second);
    expect(first).not.toBe(otherUser);
    expect(idSchema.safeParse(first).success).toBe(true);

    // Oversized segments still stay <= 128 chars and valid
    const longId = buildAchievementEventId('u'.repeat(200), 'a'.repeat(200));
    expect(longId.length).toBeLessThanOrEqual(128);
    expect(idSchema.safeParse(longId).success).toBe(true);
  });

  it('rejects duplicate, already-unlocked, and inactive achievements', () => {
    const defs = [
      ...STARTER_ACHIEVEMENTS,
      {
        id: 'retired-badge',
        title: 'Retired',
        description: 'No longer active',
        category: 'event' as const,
        rarity: 'rare' as const,
        xpReward: 500,
        active: false,
        order: 99,
      },
    ];
    const unlocked = new Set(['welcome-challenger']);
    const candidates = evaluateNewAchievementUnlocks({
      userId: 'player_1',
      definitions: defs,
      existingUnlockedIds: unlocked,
      eligibleIds: [
        'welcome-challenger', // already unlocked
        'first-session',
        'first-session', // duplicate in same batch
        'retired-badge', // inactive
        'non-existent', // unknown
      ],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.achievement.id).toBe('first-session');
    expect(candidates[0]?.eventId).toBe(buildAchievementEventId('player_1', 'first-session'));
  });

  it('restricts featured achievement pins to unique unlocked IDs up to max 6', () => {
    const unlocked = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(
      filterFeaturedAchievements(['a', 'locked', 'a', 'b', 'c', 'd', 'e', 'f', 'g'], unlocked),
    ).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('validates all starter achievement definitions and progression schemas against blueprint rules', () => {
    for (const def of STARTER_ACHIEVEMENTS) {
      const parsed = achievementDefinitionSchema.safeParse({
        id: def.id,
        title: def.title,
        description: def.description,
        category: def.category,
        rarity: def.rarity,
        xpReward: def.xpReward,
        gameId: def.gameId ?? null,
        active: def.active,
        order: def.order,
      });
      expect(parsed.success).toBe(true);
    }

    expect(
      playerProgressionSchema.safeParse({
        userId: 'user_1',
        totalXp: 250,
        level: 3,
        unlockedCount: 2,
      }).success,
    ).toBe(true);

    expect(
      playerProgressionSchema.safeParse({
        userId: 'user_1',
        totalXp: -10,
        level: 1,
        unlockedCount: 0,
      }).success,
    ).toBe(false);

    expect(
      xpLedgerEntrySchema.safeParse({
        userId: 'user_1',
        eventId: buildAchievementEventId('user_1', 'first-session'),
        source: 'achievement',
        amount: 150,
        referenceId: 'first-session',
      }).success,
    ).toBe(true);
  });
});
