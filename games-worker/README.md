# Slayer Arcade Games Worker (M12 Phase 2A.1 — Local Private-Storage Pilot)

Dedicated, isolated Cloudflare Worker foundation for administrator-managed game builds stored strictly in **private** R2 buckets with **dedicated** D1 state tracking.

## Status
- **Local implementation and tests only.**
- **No R2 buckets, D1 databases, billing, secrets, custom domains, or Worker deployments have been provisioned or activated.**
- **`GAME_UPLOADS_ENABLED` defaults to `"false"`** across top-level, staging, and production configs (`503` fail-closed on upload, preview, publication, and delivery routes).
- Completely isolated from `media-worker/` (zero Cloudinary secrets or dependencies).
- No public R2 buckets, no `promote`, and no `purge-public` endpoints (deferred to a future scaling proposal).

## Verification Commands
Run from the **repository root** (no `games-worker/package.json`):

```bash
npm run test:games-worker
npm run typecheck:games-worker
```

## Provisional Limits (Proposals Pending Sign-Off)
- Max ZIP size: `50 MiB` (`MAX_ZIP_BYTES`)
- Max extracted size: `100 MiB` (`MAX_EXTRACTED_BYTES`)
- Max single file: `15 MiB` (`MAX_FILE_BYTES`)
- Max file count: `500` (`MAX_FILE_COUNT`)
- Max compression ratio: `100:1` (`MAX_COMPRESSION_RATIO`)
- Publish lock TTL: `5 minutes` (`LOCK_TTL_SECONDS`)
- Upload session expiry: `1 hour` (`UPLOAD_EXPIRY_SECONDS`)
- Preview token TTL: `15 minutes` (`PREVIEW_TOKEN_TTL_SECONDS`)
- Daily quotas: Staging `5` builds / `200 MiB`, Production `20` builds / `1 GiB`
- `.svg` / `.svgz` / `image/svg+xml` strictly blocked by default.

## Architecture & Safety Guarantees
- **Authentication:** Web Crypto RS256 verification of Firebase ID tokens (`slayer-studio-arcade`) against Google's public JWKs (cached, negative-cached, 30s refresh cooldown, 4s timeout). Zero service-account private keys and zero hardcoded personal emails. Primary authorization checks `staffRoles/{uid}` (`role in ['owner', 'admin']`) via Firestore REST using the caller's original Bearer JWT. An optional `BOOTSTRAP_OWNER_EMAIL` env var may be set explicitly if needed (unset by default; requires verified email).
- **D1 Fencing & Schema (`migrations/0001_initial.sql`):**
  - Per-game monotonic fencing tokens persisted in `game_publish_state.last_fencing_token` (never globally unique).
  - `game_publish_locks` enforces one active lock per game plus `UNIQUE(game_id, fencing_token)`.
  - `game_publish_operations` retains immutable history `PRIMARY KEY (game_id, fencing_token)` across rollbacks (e.g. `b1[1] -> b2[2] -> b1[3]`).
  - `game_builds.publish_fencing_token` is intentionally non-unique (latest stamp pointer only).
  - Expired locks are **never** silently replaced — callers must call `POST /api/games/:gameId/reconcile` to read authoritative Firestore state and either complete or safely abort before any newer write proceeds.
- **Private R2 Integrity (`src/r2Store.ts`):**
  - Immutable object keys (`games/{gameId}/{buildId}/{path}`).
  - Path normalization, traversal/encoded-traversal rejection, duplicate-path detection, MIME allowlist, and `.svg` block.
  - Pre-write 64-byte magic-byte check before piping into R2.
  - `FixedLengthStream` exact byte-length enforcement (uses Cloudflare global `FixedLengthStream` in `workerd`/Miniflare).
  - R2 `sha256` checksum check + conditional `onlyIf: { etagDoesNotMatch: '*' }`.
  - Explicit handling when conditional writes return `null` (`409 Conflict`).
  - Failed uploads **never** delete pre-existing objects.
- **Worker-Controlled Delivery:**
  - `GET /preview/:token/*` verifies short-lived HMAC-SHA256 token (constant-time compare) and returns `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow, noarchive`, `X-Content-Type-Options: nosniff`, and strict CSP.
  - `GET /g/:gameId/:buildId/*` serves strictly when `GAME_UPLOADS_ENABLED === "true"`, D1 `game_publish_state.status === "published"`, `active_build_id === buildId`, `game_builds.status === "published"`, and path exists with `uploaded_at IS NOT NULL`.
  - Unresolved ambiguous unpublication pauses delivery (`status = 'reconciling'`) to fail closed.
  - **Iframe isolation:** Do not add `allow-same-origin` to the Arcade application iframe.

## Verified vs. Unverified Assumptions & Remaining Phase 2B Dependencies
- **Firestore REST `:commit` + Bearer ID token:** Documented by Firebase to evaluate Security Rules and `currentDocument.updateTime`, but **UNVERIFIED** against Slayer Arcade's exact `games/{gameId}` rules until Phase 2B adds build fields to `firestore.rules`, `firebase-blueprint.json`, and `src/lib/firebase/validation.ts` and runs Java-backed Firebase Emulator integration tests.
- **Memory Usage:** Peak isolate memory under concurrent `15 MiB` uploads is **UNMEASURED**. Do not assume a `< 2 MiB` ceiling until profiled in `workerd`/staging.
- **`workerd`/Miniflare Runtime Tests:** `gamesWorker.runtime.test.ts` requires Miniflare/`workerd` (and Wrangler CLI) to verify native `FixedLengthStream`, real R2 `sha256` error types, conditional writes returning `null`, and D1 batch locking under `workerd`.
- **Engine Compatibility (Unresolved):** Godot, Unity WebGL, and multi-threaded WASM builds may require `'wasm-unsafe-eval'`, `Cross-Origin-Opener-Policy: same-origin`, or `Cross-Origin-Embedder-Policy: require-corp` headers. Finalize headers only after target engines are confirmed.
- **Integrated Publication Readiness:** Local unit tests do **not** establish integrated publication readiness. Phase 2B frontend + Firestore schema/rules + Emulator tests are still required.
