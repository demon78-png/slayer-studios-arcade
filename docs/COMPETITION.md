# Slayer Arcade — Leaderboards, Challenges & Events (M6)

## 1. Security Model: Zero Client-Forged Scores or Claims

| Collection | Client Read | Client Write | Purpose |
| --- | --- | --- | --- |
| `/leaderboards/{boardId}` | Public when `active == true` (admin all) | Admin only | Board configuration (`global`, `game`, `weekly`, `monthly`, `event`) |
| `/leaderboards/{boardId}/entries/{entryId}` | Public when `verified == true` (owner/admin all) | **Denied (`false`)** | Verified score entries |
| `/challenges/{challengeId}` | Public when `active == true` (admin all) | Admin only | Daily, weekly, seasonal, and event challenge definitions |
| `/users/{userId}/challengeProgress/{challengeId}` | Owner or admin | **Denied (`false`)** | Verified progress and exact-once reward claim state |
| `/events/{eventId}` | Public when `status in ['scheduled','live','ended']` | Admin only | Official Slayer Studios events |

Players can never directly write scores, alter rankings, mark challenges complete, or claim XP rewards from the browser.

## 2. Deterministic UTC Period Keys

Implemented in `src/services/competition/competitionEngine.ts`:

- Daily: `daily_YYYY-MM-DD`
- Weekly (ISO-8601 UTC week): `weekly_YYYY-Www`
- Monthly: `monthly_YYYY-MM`

All rotating leaderboards and challenges reference UTC period keys so resets occur simultaneously for every player worldwide.

## 3. Ranking & Tie-Breaking Contract

`rankLeaderboardEntries(entries, sortDirection)`:

1. Excludes any entry where `verified !== true` or `!Number.isFinite(score)`.
2. Sorts by `score` (`desc` for high scores, `asc` for fastest times).
3. Breaks ties by earliest `achievedAt` timestamp, then lexicographical `userId`.
4. Assigns standard competition ranks (`1, 1, 3` on tied scores).

## 4. Exact-Once Challenge Claim Transaction (Backend Blueprint)

1. Compute deterministic event key via `buildChallengeClaimEventId(uid, challengeId, periodKey)`:
   - Format: `chal_{uid}_{challengeId}_{periodKey}` (`<= 128` chars, `^[a-zA-Z0-9_-]+$`).
2. Inside a single Firestore transaction, verify:
   - `challenges/{challengeId}` exists and `active == true`.
   - `users/{uid}/challengeProgress/{challengeId}` has `currentCount >= targetCount` and `status == 'completed'`.
   - `users/{uid}/xpLedger/{eventId}` does **not** already exist.
3. Atomically write the immutable XP ledger entry, update `users/{uid}/progression/summary`, and transition `challengeProgress` to `status: 'claimed'` with `claimEventId` and `claimedAt: serverTimestamp`.
