# Slayer Arcade Media Worker (M11.4 Phase 3.1 — Hardened, Not Yet Deployed)

Zero-budget Cloudflare Workers Free + D1 Free backend for signed Cloudinary Free uploads, post-upload verification, active-reference deletion protection, and ownership-checked deletions.

## Status
- Local hardened code and unit tests only.
- **No Cloudflare Worker, D1 database, or live secrets have been provisioned or deployed yet.**
- `UPLOADS_ENABLED` defaults to `"false"` across top-level, staging, and production configs so fresh/misconfigured deploys fail closed (`503`).
- `AVATAR_UPLOAD_POLICY` defaults to `"admins_only"` so initial pilot avatar signing and verification require admin authorization.
- `VITE_MEDIA_WORKER_URL` remains unset in the frontend.

## Verification
There is intentionally **no** `media-worker/package.json`. Running `npm test` inside `media-worker/` walks up to the root `package.json` and executes the main app suite (`vitest run src/`), **not** the Worker tests.

Always run Worker checks from the **repository root** (and CI uses the same scripts):

```bash
npm run test:worker
npm run typecheck:worker
```

- `npm run test:worker` runs `vitest run media-worker/` (`media-worker/mediaWorker.test.ts`, 23 tests).
- `npm run typecheck:worker` runs strict standalone `tsc` across all `media-worker/src/*.ts` files and `media-worker/mediaWorker.test.ts` (root `npm run typecheck` only covers `src/`).

## Environment Isolation (`wrangler.toml`)
- **`[env.staging]`**: Worker `slayer-arcade-media-worker-staging`, placeholder D1 `slayer-arcade-media-guard-staging`, quotas `20/5` uploads/day and `30/10` deletes/day, `UPLOADS_ENABLED = "false"`, `AVATAR_UPLOAD_POLICY = "admins_only"`.
- **`[env.production]`**: Worker `slayer-arcade-media-worker-prod`, placeholder D1 `slayer-arcade-media-guard-prod`, quotas `100/10` uploads/day and `150/20` deletes/day, `UPLOADS_ENABLED = "false"`, `AVATAR_UPLOAD_POLICY = "admins_only"`.
- Set secrets independently per environment (`wrangler secret put <NAME> --env staging|production`). Never share D1 `database_id` values across environments.
- **Shared dependencies:** Both staging and production currently reference the same Firebase project (`slayer-studio-arcade`, database `(default)`) and GitHub Pages origin (`https://demon78-png.github.io`) unless separate Firebase/frontend origins are provisioned later.

## Security Model
- **Zero IAM / No Service Account:** Verifies Firebase Auth ID tokens (`slayer-studio-arcade`) via Web Crypto RS256 against Google's public JWKs, and checks `staffRoles/{uid}` and active Firestore media references via Firestore REST using the caller's own Bearer token (matching `firestore.rules`).
- **Config Validation (`src/config.ts`):** Mutating routes fail closed (`503`) on missing/invalid `FIREBASE_PROJECT_ID`, empty or wildcard-only `ALLOWED_ORIGINS`, unrecognized `AVATAR_UPLOAD_POLICY`, invalid/missing Cloudinary config, missing `MEDIA_DB` binding, or non-integer/unsafe/inverted quota bounds. `GET /health` never exposes secrets or config details.
- **Pilot Policy (`AVATAR_UPLOAD_POLICY`):**
  - Missing/empty defaults strictly to `"admins_only"`. Any invalid non-empty value fails closed (`503`).
  - Under `"admins_only"`, `POST /media/sign-upload` and `POST /media/verify-upload` for `purpose: "avatar"` require verified email + authoritative admin authorization (`403` for non-admins, `503` if Firestore auth lookup fails/times out).
  - `POST /media/delete` preserves legitimate owner cleanup of their own **inactive** avatar assets (and never lets admins delete another user's avatar).
  - Banner, game cover, and game screenshot uploads/deletions remain admin-only.
- **No Blind Signing:** Generates `public_id` server-side (`slayer-arcade/avatars/{uid}/{nonce}`, `slayer-arcade/banner/{nonce}`, `slayer-arcade/games/{gameId}/...`) and signs only allowlisted parameters (`allowed_formats=png,jpg,jpeg,webp`, `overwrite=false`, `public_id`, `timestamp`, `type=upload`). Rejects extra client keys.
- **Active-Reference Protection (`src/firestoreRefs.ts`):**
  - Before consuming delete quotas or destroying an asset on `POST /media/delete`, queries Firestore REST:
    - Avatars: **both** `users/{uid}` (`photoUrl`, `profilePicturePublicId`) and `publicProfiles/{uid}` (`avatarUrl`, `profilePicturePublicId`).
    - Banner: `studioSettings/appearance` (`bannerImageUrl`, `bannerPublicId`).
    - Game media: `games/{gameId}` (`coverUrl`, `coverPublicId`, `screenshots[]`, `screenshotPublicIds[]`).
  - Matches exact `publicId` fields **and** safely parsed `https://res.cloudinary.com/<cloudName>/image/upload/...` URLs (handling transformations, versions, single image extensions, and rejecting prefix collisions/malformed URLs).
  - Active reference → `409 Conflict`. Firestore `403`, `429`, `5xx`, malformed JSON, network error, or timeout → fail closed `503` with **zero** Cloudinary destroy calls. Missing document (`404`) carries no active reference.
- **Residual Race Conditions (TOCTOU):**
  - A Firestore REST pre-check prevents deletion of already-active and drifted references, but does **not** eliminate the narrow TOCTOU window between the Firestore read and Cloudinary `image/destroy` finishing if a concurrent commit writes that exact `publicId` in between.
  - Normal client flows minimize this by generating unique UUID nonces per upload and deleting `previousPublicId` only *after* Firestore `runTransaction` confirms replacement/removal.
  - Delayed soft-delete tombstones / scheduled sweeps are deferred to a future milestone.
  - Historical `leaderboardEntries.avatarUrl` snapshots are not checked; removed avatars fall back to initials/icons in the UI.
- **Bounded Outbound Timeouts:**
  - Google public JWK fetch: `4,000 ms`
  - Firestore REST (`staffRoles` & active-reference checks): `4,000 ms`
  - Cloudinary Admin metadata lookup: `5,000 ms` (timeout releases nonce claim for safe retry)
  - Cloudinary `image/destroy`: `6,000 ms` (never auto-retried on timeout/network failure)
- **D1 Fail-Closed Handling:**
  - Failures in required D1 operations (quota reservation, nonce lookup/reserve/claim, `sign_upload` audit write) fail closed with sanitized `503` responses—never bypassing quotas or replay protection.
  - Rollback and post-action audit failures emit safe structured diagnostics (`{ event, operation, code }`, zero secrets/PII).
- **Enforced by Cloudinary vs. Worker:**
  - *Cloudinary-enforced:* `public_id`, `allowed_formats` (blocks SVG XSS), `overwrite=false`, `timestamp`, `type=upload`, 10 MB Free-plan hard limit.
  - *Client + Worker-enforced:* 5 MiB application size cap (`MAX_IMAGE_BYTES`). `POST /media/verify-upload` queries Cloudinary metadata and destroys non-compliant assets (`422`).
- **Persistent Zero-Budget Quotas & Replay Guard (Cloudflare D1 Free):** Uses `migrations/0001_media_guard.sql` (`upload_quotas`, `upload_nonces`, `media_audit`) — never in-memory Worker counters.
- **Safe Asset Lifecycle:**
  1. `POST /media/sign-upload`
  2. Upload directly to Cloudinary
  3. `POST /media/verify-upload` (single-use nonce consumed)
  4. Commit Firestore update atomically (`runTransaction` for avatars)
  5. Only after Firestore commit succeeds, call `POST /media/delete` on the previous owned `publicId`.
