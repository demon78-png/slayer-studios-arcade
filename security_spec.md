# Slayer Arcade — Firestore Security Specification (Phase 0 TDD)

## 1. Relationship Map (Master Sources of Truth)
- **`/users/{userId}`**: Private account root owning PII (`email`) and preferences. Master gate for all `/users/{userId}/*` subcollections.
- **`/publicProfiles/{userId}`**: Split PII-free public profile (`isPublic` controlled by owner).
- **`/staffRoles/{userId}`**: Trusted RBAC role assignment document (`owner`, `admin`, `moderator`, `content_editor`). Only the verified bootstrapped owner (`danny2010qwert@gmail.com` with `email_verified == true`) may write staff role assignments.
- **`/games/{gameId}`**, **`/categories/{categoryId}`**, **`/announcements/{announcementId}`**: Studio-managed catalog/content; public read restricted to `published` / `active` records.
- **`/achievements/{achievementId}`**: Studio-managed public achievement definitions (`active == true` for public read; admin write).
- **`/users/{userId}/achievements/{achievementId}`**: Trusted system-issued records; all client writes strictly denied.
- **`/users/{userId}/progression/{docId}`**: Trusted system-computed XP, level, and unlocked count summary; all client writes strictly denied.
- **`/users/{userId}/xpLedger/{eventId}`**: Immutable idempotent XP award event ledger; all client writes strictly denied.
- **`/leaderboards/{boardId}`**, **`/challenges/{challengeId}`**, **`/events/{eventId}`**: Public competition config/catalog; admin write only.
- **`/leaderboards/{boardId}/entries/{entryId}`**: Trusted verified leaderboard scores; public read when `verified == true`, all client writes strictly denied.
- **`/users/{userId}/challengeProgress/{challengeId}`**: Trusted player challenge progress and exact-once claim state; all client writes strictly denied.
- **`/games/{gameId}/reviews/{userId}`**: One verified player review per game (doc ID == `userId`); public read when `status == 'published'`, owner edit while published, admin moderate.
- **`/reports/{reportId}`**: Verified user issue/abuse report queue; reporter/admin read, admin resolve/delete.
- **`/auditLogs/{logId}`**: Append-only admin trail; updates and deletes strictly denied.
- **`/test/connection`**: Single-doc sentinel for startup connectivity verification only.

## 2. Core Data Invariants
1. **No Self-Assigned Roles or XP:** `/users/{userId}` rejects any `role`, `isAdmin`, `xp`, `level`, or unknown ghost fields.
2. **Verified Identity:** Standard authenticated writes require `request.auth.token.email_verified == true`.
3. **Email Spoofing Resistance:** Bootstrapped owner checks always require `request.auth.token.email_verified == true`.
4. **PII Isolation:** `email` lives strictly inside `/users/{userId}` (owner/admin `get` only; no player `list`). `/publicProfiles/{userId}` never accepts `email`, `phone`, or `address`.
5. **Orphan Prevention (Master Gate):** Creating `/users/{userId}/favorites/*`, `/history/*`, or `/saves/*` requires `/users/{userId}` to exist.
6. **Immutability & Server Timestamps:** `uid`, `userId`, `gameId`, `email`, `createdAt`, `actorId` cannot mutate after creation; timestamps must equal `request.time`.
7. **Strict Validation on Create & Update:** Every `create` and `update` passes its `isValid[Entity]()` helper; every `update` uses `affectedKeys().hasOnly(...)` action branches.
8. **Path Poisoning Defense:** Single-document rules validate `isValidId()` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars); `list` rules never call `isValidId()` and always enforce `resource.data` predicates.
9. **Terminal State Locking:** Archived games and archived announcements cannot be modified by non-admin rules; audit logs are permanently immutable.
10. **Compact Bounded Arrays & Maps:** Arrays enforce `.size() <= MAX` and check element 0 type; game saves enforce map size `<= 50`.

## 3. The "Dirty Dozen" Adversarial Payloads (Must Return `PERMISSION_DENIED`)

1. **Privilege Escalation on Signup (Shadow Field):**
   - Path: `/users/attacker_1` (`create` as `attacker_1`)
   - Payload: `{"uid":"attacker_1","email":"a@example.com","displayName":"Attacker","themePreference":"dark","personalizationOptIn":true,"role":"admin","isAdmin":true,"createdAt":"<SERVER_TIME>","updatedAt":"<SERVER_TIME>"}`
   - Blocked by: `hasOnly` allowlist in `isValidUserPrivate`.

2. **Self-Assigned Staff Role:**
   - Path: `/staffRoles/attacker_1` (`create` as `attacker_1`)
   - Payload: `{"uid":"attacker_1","role":"owner","assignedBy":"attacker_1","createdAt":"<SERVER_TIME>","updatedAt":"<SERVER_TIME>"}`
   - Blocked by: `isBootstrappedOwner()` requirement on `/staffRoles`.

3. **Spoofed Admin Email (Unverified Token):**
   - Path: `/games/hacked-game` (`create` with `token.email == "danny2010qwert@gmail.com"`, `token.email_verified == false`)
   - Payload: valid `Game` object
   - Blocked by: `isVerifiedUser()` check inside `isBootstrappedOwner()` and `isAdmin()`.

4. **PII Leak (Cross-User Read):**
   - Path: `/users/victim_1` (`get` as `attacker_1`)
   - Blocked by: `isOwner(userId) || isAdmin()`.

5. **PII Injection into Public Profile:**
   - Path: `/publicProfiles/attacker_1` (`create` as `attacker_1`)
   - Payload: `{"uid":"attacker_1","displayName":"A","isPublic":true,"email":"leak@example.com","createdAt":"<SERVER_TIME>","updatedAt":"<SERVER_TIME>"}`
   - Blocked by: `hasOnly` allowlist in `isValidPublicProfile`.

6. **Cross-User Subcollection Spoof (Identity Poisoning):**
   - Path: `/users/victim_1/favorites/snake-game` (`create` as `attacker_1`)
   - Payload: `{"userId":"victim_1","gameId":"snake-game","createdAt":"<SERVER_TIME>"}`
   - Blocked by: `isVerifiedOwner(userId)` and `data.userId == userId`.

7. **Orphaned Favorite (Missing Parent User Doc):**
   - Path: `/users/ghost_1/favorites/snake-game` (`create` as `ghost_1` before `/users/ghost_1` exists)
   - Payload: `{"userId":"ghost_1","gameId":"snake-game","createdAt":"<SERVER_TIME>"}`
   - Blocked by: `exists(/databases/$(database)/documents/users/$(userId))`.

8. **Forged Achievement Unlock:**
   - Path: `/users/attacker_1/achievements/first-win` (`create` as `attacker_1`)
   - Payload: `{"userId":"attacker_1","achievementId":"first-win","unlockedAt":"<SERVER_TIME>"}`
   - Blocked by: `allow create, update, delete: if false;`.

9. **Forged Play History Jump & Client Timestamp:**
   - Path: `/users/attacker_1/history/snake-game` (`update` from `playCount: 1` to `playCount: 99999`)
   - Payload: `{"playCount":99999,"lastPlayedAt":"2020-01-01T00:00:00Z","updatedAt":"2020-01-01T00:00:00Z"}`
   - Blocked by: `incoming().playCount == existing().playCount + 1` and `== request.time`.

10. **Ghost Field / Value Poisoning on Notification Mark-Read:**
    - Path: `/users/attacker_1/notifications/n1` (`update` as `attacker_1`)
    - Payload: `{"read":true,"title":"Fake Admin Notice","updatedAt":"<SERVER_TIME>"}`
    - Blocked by: `affectedKeys().hasOnly(['read', 'updatedAt'])`.

11. **Path Variable Poisoning (Oversized / Invalid ID):**
    - Path: `/users/attacker_1/favorites/` + `'a'.repeat(200)` (`create` as `attacker_1`)
    - Blocked by: `isValidId(gameId)` regex + `<= 128` limit.

12. **Blanket List Scraping of Draft Games / Private Profiles:**
    - Operation: unfiltered `list` on `/games` (or `/users`) as anonymous/non-admin user
    - Blocked by: `resource.data.status == 'published'` on `/games` and `isAdmin()` on `/users`.

### M5 Progression Adversarial Payloads (Must Return `PERMISSION_DENIED`)

13. **Forged Player XP / Level Summary:**
    - Path: `/users/attacker_1/progression/summary` (`create` or `update` as `attacker_1`)
    - Payload: `{"userId":"attacker_1","totalXp":999999,"level":50,"unlockedCount":10,"updatedAt":"<SERVER_TIME>"}`
    - Blocked by: `allow create, update, delete: if false;`.

14. **Forged XP Ledger Award Event:**
    - Path: `/users/attacker_1/xpLedger/ach_attacker_1_first-play` (`create` as `attacker_1`)
    - Payload: `{"userId":"attacker_1","eventId":"ach_attacker_1_first-play","source":"achievement","amount":10000,"referenceId":"first-play","createdAt":"<SERVER_TIME>"}`
    - Blocked by: `allow create, update, delete: if false;`.

15. **Unauthorized Achievement Definition Injection:**
    - Path: `/achievements/fake-xp` (`create` as non-admin player)
    - Payload: `{"id":"fake-xp","title":"Free XP","description":"Exploit","category":"platform","rarity":"legendary","xpReward":10000,"active":true,"order":0,"createdAt":"<SERVER_TIME>","updatedAt":"<SERVER_TIME>"}`
    - Blocked by: `isAdmin()` guard on `/achievements`.

16. **Blanket List Scraping of Inactive Achievement Definitions:**
    - Operation: unfiltered `list` on `/achievements` as anonymous/non-admin user
    - Blocked by: `resource.data.active == true || isAdmin()`.

### M6 Competition Adversarial Payloads (Must Return `PERMISSION_DENIED`)

17. **Forged Leaderboard High Score Submission:**
    - Path: `/leaderboards/global-all-time/entries/attacker_1` (`create` or `update` as `attacker_1`)
    - Payload: `{"boardId":"global-all-time","userId":"attacker_1","displayName":"Cheater","score":999999999,"verified":true,"achievedAt":"<SERVER_TIME>","updatedAt":"<SERVER_TIME>"}`
    - Blocked by: `allow create, update, delete: if false;`.

18. **Forged Challenge Completion / Double-Claim:**
    - Path: `/users/attacker_1/challengeProgress/daily-play-1` (`create` or `update` as `attacker_1`)
    - Payload: `{"userId":"attacker_1","challengeId":"daily-play-1","periodKey":"daily_2026-12-27","currentCount":1,"targetCount":1,"status":"claimed","updatedAt":"<SERVER_TIME>"}`
    - Blocked by: `allow create, update, delete: if false;`.

19. **Unauthorized Studio Event Injection:**
    - Path: `/events/fake-bonus-weekend` (`create` as non-admin player)
    - Blocked by: `isAdmin()` guard on `/events`.

20. **Blanket List Scraping of Unverified Leaderboard Entries or Archived Events:**
    - Operation: unfiltered `list` on `/leaderboards/{boardId}/entries` or `/events` as anonymous/non-admin user
    - Blocked by: `resource.data.verified == true` and `resource.data.status in ['scheduled', 'live', 'ended']`.

### M7 Reviews & Moderation Adversarial Payloads (Must Return `PERMISSION_DENIED`)

21. **Self-Restoring a Moderated Review:**
    - Path: `/games/snake-game/reviews/attacker_1` (`update` from `status: 'hidden'` to `'published'` as `attacker_1`)
    - Blocked by: `existing().status == 'published' && incoming().status == 'published'` owner branch.

22. **Duplicate Review Spoofing Under Another User's ID:**
    - Path: `/games/snake-game/reviews/victim_1` (`create` as `attacker_1`)
    - Blocked by: `isVerifiedOwner(userId)` and `data.userId == userId`.

23. **Forged Moderation Report Resolution:**
    - Path: `/reports/rep_1` (`update` setting `status: 'resolved'` as reporter)
    - Blocked by: `isAdmin()` requirement on `/reports` updates.

24. **Cross-User Report Scraping:**
    - Operation: `list` `/reports` without `reporterId == auth.uid` as non-admin
    - Blocked by: `(isSignedIn() && resource.data.reporterId == request.auth.uid) || isAdmin()`.
