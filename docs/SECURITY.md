# Security Architecture & Rules Review Notes

## Core Controls Implemented (M3)
- **Deny-by-default Firestore Rules:** `match /{document=**} { allow read, write: if false; }` sits at the top of `firestore.rules`.
- **PII Isolation (Split Collection):** Email addresses live strictly under `/users/{userId}` (owner/admin `get` only; no player `list`). Public profiles under `/publicProfiles/{userId}` reject `email`, `phone`, and `address` via strict key allowlists.
- **No Self-Assigned Roles or XP:** `/users/{userId}` forbids `role`, `isAdmin`, `xp`, `level`, and unknown shadow fields. RBAC reads strictly from `/staffRoles/{userId}` or the verified bootstrapped owner email.
- **Verified Identity Requirement:** All standard writes and bootstrapped owner checks require `request.auth.token.email_verified == true`.
- **Trusted Achievements & Immutable Audit Logs:** `/users/{userId}/achievements/*` denies all client writes. `/auditLogs/*` is append-only (no updates or deletes).
- **Schema Synchronization:** `firebase-blueprint.json`, `src/lib/firebase/validation.ts` (Zod), and `firestore.rules` share matching patterns and size bounds.
- **Structured Error Handling:** Every Firestore call routes errors through `handleFirestoreError(error, operationType, path)` and is wrapped by a React `ErrorBoundary`.
- **Safe Redirects:** `/login` and `/register` sanitize `redirect` query parameters to same-origin relative paths only.
- **Static Rules Linting:** `@firebase/eslint-plugin-security-rules` checks `firestore.rules` cleanly with zero errors/warnings.

## Important Honest Limitations & Pre-Launch Review Reminder
- **Review and harden `firestore.rules` before sharing widely.** Generated security rules are a strong baseline, not a formal security guarantee or penetration test.
- **Emulator suite not run in hosted preview:** Java is unavailable in this sandbox container, so `firestore.rules.test.ts` has not yet executed against the live Firestore Emulator. Run it locally before production launch.
- **Favorites parent-game check:** During M3/M4, creating a favorite checks that `/users/{uid}` exists (`userDocExists`) but does not yet require `/games/{gameId}` to exist in Firestore because catalog records are still local until M8 seeding.
- **Client-side route guards are UX only:** `RequireAuth` and `RequireAdmin` improve navigation; actual data security is enforced strictly by `firestore.rules`.
- **App Check:** Consider enabling Firebase App Check before public release to reduce automated abuse.
