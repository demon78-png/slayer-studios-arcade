# Slayer Arcade Deployment & Operations Guide

## 1. Environment & Project Identifiers
- **Firebase Project ID:** `business-empire-c7e4b`
- **Firestore Database ID (Enterprise Edition):** `ai-studio-slayerstudiosarc-711f42e6-b5e6-4e21-8247-e3273d1193df`
- **Bootstrapped Verified Owner Email:** `danny2010qwert@gmail.com`
- **Config File:** `firebase-applet-config.json` (platform-managed — do not hand-edit)
- **HTML Entry Point:** `index.html` (OpenGraph, Twitter cards, JSON-LD `WebApplication`, iOS PWA tags)
- **Manifest & Service Worker:** Generated automatically by `vite-plugin-pwa` on build (`dist/manifest.webmanifest`, `dist/sw.js`)

## 2. Production Build & Start
```bash
npm install
npm test
npx eslint firestore.rules
npm run lint
npm run build
npm start
```
The production Express server (`server.js`) serves the compiled SPA from `dist/` and falls back cleanly for client-side routes.

## 3. Deploying Firestore Security Rules
Always lint before deploying:
```bash
npx eslint firestore.rules
```
In AI Studio, rules are deployed via the Firebase integration `DeployRules` RPC action. Verify that every path in `firebase-blueprint.json` has a corresponding explicit `match` block in `firestore.rules` (enforced automatically by `src/lib/firebase/validation.test.ts`).

## 4. Enterprise Firestore Quota & Security Checklist
- Every collection read in the client (`communityService`, `progressionService`, `competitionService`, `adminService`) uses explicit `limit(50)` bounds.
- Global default-deny rule (`match /{document=**} { allow read, write: if false; }`) is active.
- Client writes are strictly denied on trusted server collections:
  - `/users/{uid}/progression/{docId}`
  - `/users/{uid}/xpLedger/{eventId}`
  - `/users/{uid}/achievements/{achievementId}`
  - `/users/{uid}/challengeProgress/{challengeId}`
  - `/leaderboards/{boardId}/entries/{entryId}`
- Audit logs (`/auditLogs/{logId}`) are append-only (`update, delete: if false`).
- Before opening to the general public, review and re-audit `firestore.rules` and run `firestore.rules.test.ts` on a machine with Java installed (Firestore Emulator requirement).

## 5. Rollback Checklist
1. **Frontend rollback:** Redeploy the previous known-good container/artifact built from source control.
2. **Rules rollback:** Re-lint and re-deploy the previous `firestore.rules` revision.
3. **Catalog safety:** Flip a faulty game's `status` to `draft` or `awaiting_url` inside `/admin/games` (this immediately hides it from public catalog reads and logs the action in `/auditLogs`).

## 6. Pending External Inputs Before Public Launch
- Confirm which catalog title belongs to `https://ais-pre-42wc2yhjec7us65brqvzfd-974395331959.europe-west2.run.app/` and ensure it is publicly embeddable without auth/cookie walls (unauthenticated fetch currently returns `<title>Cookie check</title>`).
- Supply approved HTTPS embeddable URLs for: **Color Sorting Game**, **Snake Game**, **Candy-themed Puzzle Game**, and **Business Empire**.
- Review draft legal pages (`/privacy`, `/terms`) and wire a verified Slayer Studios support contact email on `/contact`.
- Run `firestore.rules.test.ts` against the Firebase Local Emulator Suite in a Java-enabled CI/local environment.
