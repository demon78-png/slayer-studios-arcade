# Slayer Arcade — Progression & Exact-Once Award Architecture (M5)

## 1. Security Principle: Zero Client-Forged XP

All player progression records are **trusted, server/system-owned**:

| Collection | Client Read | Client Write | Purpose |
| --- | --- | --- | --- |
| `/achievements/{achievementId}` | Public when `active == true` (admin all) | Admin only | Official achievement definitions catalog |
| `/users/{userId}/progression/summary` | Owner or admin | **Denied (`false`)** | Verified `totalXp`, `level`, and `unlockedCount` summary |
| `/users/{userId}/achievements/{achievementId}` | Owner or admin | **Denied (`false`)** | Exact-once unlock document keyed by `achievementId` |
| `/users/{userId}/xpLedger/{eventId}` | Owner or admin | **Denied (`false`)** | Immutable idempotent XP award event log |

Client browsers **cannot** increment XP, raise levels, insert ledger events, or forge achievement unlocks. Until a trusted backend (such as Cloud Functions for Firebase using a transaction) issues real unlock events, players accurately see `0 XP`, `Level 1 (Rookie)`, and `0 unlocked`.

## 2. Level Curve & Rank Tiers

Implemented deterministically in `src/services/progression/progressionEngine.ts`:

- Level 1 starts at `0 XP`.
- XP required to advance from level `L` to `L + 1`: `100 + (L - 1) * 50`.
- Closed-form cumulative threshold: `100 * (L - 1) + 25 * (L - 1) * (L - 2)`.
- Maximum level: `100`.

| Level | Cumulative XP | Rank Title |
| ---: | ---: | --- |
| 1 | 0 | Rookie |
| 2 | 100 | Challenger |
| 5 | 700 | Contender |
| 10 | 2,700 | Veteran |
| 15 | 5,950 | Vanguard |
| 25 | 16,200 | Champion |
| 35 | 31,450 | Grandmaster |
| 50 | 63,700 | Slayer Legend |

## 3. Exact-Once Unlock Contract (Production Backend Blueprint)

To guarantee an achievement can never be awarded twice—even under retries, concurrent tabs, or webhook replays—the trusted backend writer must execute a single Firestore **transaction**:

1. Build deterministic keys:
   - Unlock doc path: `users/{uid}/achievements/{achievementId}`
   - Ledger event ID: `buildAchievementEventId(uid, achievementId)` -> `achiev_{uid}_{achievementId}` (truncated safely to `<= 128` chars matching `^[a-zA-Z0-9_-]+$`)
   - Ledger doc path: `users/{uid}/xpLedger/{eventId}`
   - Summary doc path: `users/{uid}/progression/summary`
2. Inside the transaction, read:
   - `achievements/{achievementId}` (must exist and have `active == true`)
   - `users/{uid}/achievements/{achievementId}` (must **not** exist)
   - `users/{uid}/xpLedger/{eventId}` (must **not** exist)
   - `users/{uid}/progression/summary` (may not exist yet)
3. Abort immediately (idempotent no-op) if either the unlock doc or the ledger event doc already exists.
4. Otherwise atomically write:
   - `users/{uid}/achievements/{achievementId}` with `{ userId, achievementId, gameId, unlockedAt: serverTimestamp }`
   - `users/{uid}/xpLedger/{eventId}` with `{ userId, eventId, source: 'achievement', amount: xpReward, referenceId: achievementId, createdAt: serverTimestamp }`
   - `users/{uid}/progression/summary` with recomputed `totalXp`, `level = computeLevelFromXp(totalXp).level`, `unlockedCount + 1`, `updatedAt: serverTimestamp`.

## 4. Public Profile Privacy

- Private XP totals, ledger history, and locked achievements are **never** stored on `/publicProfiles/{uid}`.
- Players may optionally pin up to **6** genuinely unlocked achievement IDs in `featuredAchievementIds`.
- `ProfilePage` filters pinned IDs through `filterFeaturedAchievements` so locked or duplicate IDs cannot be selected via the UI.
