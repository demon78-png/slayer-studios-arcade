# Slayer Arcade — Reviews, Reports & Studio Content (M7)

## 1. Firestore Security & Moderation Model

| Collection | Client Read | Client Write | Purpose |
| --- | --- | --- | --- |
| `/games/{gameId}/reviews/{userId}` | Public when `status == 'published'` (owner/admin all) | Verified owner create/edit/delete **while `status == 'published'`**; admin moderates `status` | One verified review & 1–5 star rating per player per game |
| `/reports/{reportId}` | Reporter or admin only | Verified user create (`status == 'open'`); **admin only** resolve/update/delete | Issue, bug, review, and abuse moderation queue |
| `/announcements/{announcementId}` | Public when `status == 'published'` (admin all) | Admin only | Official Slayer Studios news and patch notes |

## 2. Anti-Abuse Guarantees

- **One review per user per game:** Document ID is `userId`, eliminating duplicate review flooding.
- **No self-unhiding moderated content:** Rules verify `existing().status == 'published' && incoming().status == 'published'` on owner updates.
- **Real rating math only:** `computeRatingSummary` excludes `hidden` and `removed` reviews and returns `average: null` when zero published reviews exist.
- **Private report queue:** Reporters can only read their own reports (`reporterId == auth.uid`) and cannot mark them `resolved` or add `resolutionNote`.
