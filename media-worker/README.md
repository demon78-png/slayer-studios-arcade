# Slayer Arcade Media Worker (M11.2 Scaffold — Not Yet Deployed)

Zero-budget Cloudflare Workers Free + D1 Free backend scaffold for signed Cloudinary Free uploads and ownership-checked deletions.

## Status
- Local code and unit tests only.
- **No Cloudflare Worker, D1 database, or Cloudinary account has been created or deployed yet.**
- `UPLOADS_ENABLED` defaults to `"false"` so misconfigured deployments fail closed (`503`) while existing images continue serving normally.

## Security Model
- **Zero IAM / No Service Account:** Verifies Firebase Auth ID tokens (`slayer-studio-arcade`) via Web Crypto RS256 against Google's public JWKs, and checks `staffRoles/{uid}` via Firestore REST using the caller's own Bearer token (matching `firestore.rules`).
- **No Blind Signing:** Generates `public_id` server-side (`slayer-arcade/avatars/{uid}/{nonce}`, `slayer-arcade/banner/{nonce}`, `slayer-arcade/games/{gameId}/...`) and signs only allowlisted parameters (`allowed_formats=png,jpg,jpeg,webp`, `overwrite=false`, `public_id`, `timestamp`, `type=upload`). Rejects extra client keys.
- **Enforced by Cloudinary vs. Worker:**
  - *Cloudinary-enforced:* `public_id`, `allowed_formats` (blocks SVG XSS), `overwrite=false`, `timestamp`, `type=upload`, 10 MB Free-plan hard limit.
  - *Client + Worker-enforced:* 5 MiB application size cap (`MAX_IMAGE_BYTES`). `POST /media/verify-upload` queries Cloudinary metadata and automatically destroys any asset exceeding 5 MiB, using a disallowed format, or pointing off `res.cloudinary.com/<cloudName>/image/upload/`.
- **Persistent Zero-Budget Quotas & Replay Guard (Cloudflare D1 Free):** Uses `migrations/0001_media_guard.sql` (`upload_quotas`, `upload_nonces`, `media_audit`) — never in-memory Worker counters.
- **Safe Asset Lifecycle (for M11.3 client wiring):**
  1. Call `POST /media/sign-upload`
  2. Upload replacement directly to Cloudinary
  3. Call `POST /media/verify-upload` (single-use nonce consumed)
  4. Commit Firestore update (atomic batch for avatars)
  5. Only after Firestore commit succeeds, call `POST /media/delete` on the previous owned `publicId`.
