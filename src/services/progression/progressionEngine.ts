import type {
  AchievementDefinition,
  LevelProgressSnapshot,
  XpLedgerSource,
} from '../../types/progression';

export const MAX_LEVEL = 100;
export const BASE_XP_STEP = 100;
export const XP_STEP_GROWTH = 50;

/**
 * Cumulative XP required to reach a given level (Level 1 starts at 0 XP).
 * Step cost from level L -> L+1 is: 100 + (L - 1) * 50.
 *   L1: 0 XP
 *   L2: 100 XP (cost 100)
 *   L3: 250 XP (cost 150)
 *   L4: 450 XP (cost 200)
 *   L5: 700 XP (cost 250)
 */
export function xpRequiredForLevel(level: number): number {
  const clamped = Math.min(MAX_LEVEL, Math.max(1, Math.floor(level) || 1));
  const steps = clamped - 1;
  // Sum_{k=0}^{steps-1} (100 + 50k) = 100*steps + 25*steps*(steps-1)
  return BASE_XP_STEP * steps + (XP_STEP_GROWTH / 2) * steps * (steps - 1);
}

export function getRankTitleForLevel(level: number): string {
  const safeLevel = Math.max(1, Math.floor(level) || 1);
  if (safeLevel >= 50) return 'Slayer Legend';
  if (safeLevel >= 35) return 'Grandmaster';
  if (safeLevel >= 25) return 'Champion';
  if (safeLevel >= 15) return 'Vanguard';
  if (safeLevel >= 10) return 'Veteran';
  if (safeLevel >= 5) return 'Contender';
  if (safeLevel >= 2) return 'Challenger';
  return 'Rookie';
}

export function computeLevelFromXp(rawXp: number): LevelProgressSnapshot {
  const totalXp = Number.isFinite(rawXp) ? Math.max(0, Math.floor(rawXp)) : 0;

  let level = 1;
  while (level < MAX_LEVEL && totalXp >= xpRequiredForLevel(level + 1)) {
    level += 1;
  }

  const isMaxLevel = level >= MAX_LEVEL;
  const levelStartXp = xpRequiredForLevel(level);
  const nextLevelXp = isMaxLevel ? levelStartXp : xpRequiredForLevel(level + 1);
  const xpNeededForLevel = isMaxLevel ? 0 : nextLevelXp - levelStartXp;
  const xpIntoLevel = isMaxLevel ? 0 : totalXp - levelStartXp;
  const xpToNextLevel = isMaxLevel ? 0 : Math.max(0, nextLevelXp - totalXp);
  const progressPct = isMaxLevel
    ? 100
    : xpNeededForLevel > 0
      ? Math.min(100, Math.max(0, Math.round((xpIntoLevel / xpNeededForLevel) * 100)))
      : 0;

  return {
    totalXp,
    level,
    rankTitle: getRankTitleForLevel(level),
    levelStartXp,
    nextLevelXp,
    xpIntoLevel,
    xpNeededForLevel,
    xpToNextLevel,
    progressPct,
    isMaxLevel,
  };
}

function sanitizeEventSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!cleaned) {
    throw new Error('Event ID segment must contain at least one valid character.');
  }
  return cleaned;
}

/**
 * Builds a deterministic, Firestore-safe event ID (<= 128 chars, ^[a-zA-Z0-9_-]+$)
 * so trusted server-side transactions guarantee exact-once XP and unlock awards.
 */
export function buildXpEventId(
  source: XpLedgerSource,
  userId: string,
  referenceId: string,
): string {
  const prefix = source.slice(0, 6);
  const uidPart = sanitizeEventSegment(userId).slice(0, 48);
  const refPart = sanitizeEventSegment(referenceId).slice(0, 68);
  return `${prefix}_${uidPart}_${refPart}`.slice(0, 128);
}

export function buildAchievementEventId(userId: string, achievementId: string): string {
  return buildXpEventId('achievement', userId, achievementId);
}

export interface AchievementUnlockCandidate {
  achievement: AchievementDefinition;
  eventId: string;
  xpReward: number;
}

/**
 * Pure exact-once unlock evaluator. Filters out inactive definitions, already-unlocked
 * achievement IDs, and duplicate candidate IDs so each achievement can only ever
 * produce one ledger event.
 */
export function evaluateNewAchievementUnlocks(params: {
  userId: string;
  definitions: readonly AchievementDefinition[];
  existingUnlockedIds: ReadonlySet<string>;
  eligibleIds: readonly string[];
}): AchievementUnlockCandidate[] {
  const { userId, definitions, existingUnlockedIds, eligibleIds } = params;
  const defMap = new Map(definitions.map((def) => [def.id, def]));
  const seen = new Set<string>();
  const results: AchievementUnlockCandidate[] = [];

  for (const achievementId of eligibleIds) {
    if (seen.has(achievementId) || existingUnlockedIds.has(achievementId)) {
      continue;
    }
    const def = defMap.get(achievementId);
    if (!def || !def.active) {
      continue;
    }
    seen.add(achievementId);
    results.push({
      achievement: def,
      eventId: buildAchievementEventId(userId, def.id),
      xpReward: def.xpReward,
    });
  }

  return results;
}

export function filterFeaturedAchievements(
  candidateIds: readonly string[],
  unlockedIds: ReadonlySet<string>,
  maxCount = 6,
): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of candidateIds) {
    if (unique.length >= maxCount) break;
    if (seen.has(id) || !unlockedIds.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return unique;
}
