# Slayer Arcade Architecture

Slayer Arcade is the official online gaming platform of Slayer Studios (*Play. Compete. Conquer.*), migrated incrementally from the Okay Arcade Main Edition template (MIT License © 2026 Andreas Agouridis).

## Current State (M1 Phase 1)

- **Frontend:** React 19, TypeScript (strict), Vite 8, Tailwind CSS v4, React Router 7, Lucide React.
- **Preserved Template:** Original standalone `index.html` and `README.md` are archived verbatim under `reference/okay-arcade-original/` alongside the root `LICENSE`.
- **Design Tokens:** Preserves Okay Arcade's purple/turquoise gradient identity (`#6c5ce7`, `#00cec9`, `#1e1e2e`) paired with Slayer Studios semantic variables (`#0b0b12`, `#151522`, `#1d1d2e`, `#8b5cf6`, `#22d3ee`, `#ec4899`, `#fbbf24`) and full dark/light/system theme coverage.
- **Layouts & Providers:** `ThemeProvider` (dark default, light, system), `ToastProvider`, `OnlineStatusProvider`, `PublicLayout`, `PlayerLayout`, and `AdminLayout`.
- **Catalog Hygiene:** All 21 third-party game entries from the original template are excluded from the active application. Zero fake ratings or player counts are displayed.

## Planned Architecture (M2–M10)

- **M2:** Typed game catalog, sandboxed `GamePlayer` iframe shell, HTTPS URL allowlist, and optional validated `postMessage` bridge.
- **M3:** Firebase modular Web SDK (Auth + Cloud Firestore + deny-by-default `firestore.rules` + Emulator Suite). No Supabase, no separate SQL backend.
- **M4–M7:** Player dashboard, synced favorites, profile customization, deterministic recommendations, progression/XP/achievements, verified leaderboards, challenges/events, reviews, and studio announcements.
- **M8:** Role-guarded Admin Dashboard (`player`, `moderator`, `admin`, `owner`) backed by `staffRoles` and append-only `auditLogs`.
- **M9–M10:** PWA manifest/icons/safe service worker, SEO, WCAG 2.2 AA polish, rules audit, and deployment checklist.
