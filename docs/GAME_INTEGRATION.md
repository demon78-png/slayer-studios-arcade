# Slayer Arcade Game Integration Guide

Slayer Arcade loads approved HTML5 games inside a strictly sandboxed iframe hosted on dedicated HTTPS origins (separate from the main platform origin when practical).

## 1. Origin Allowlist & Launch Rules

- All game URLs are validated by `validateGameLaunchUrl()` in `src/services/games/launchValidator.ts`.
- Only `https://` origins explicitly listed in `APPROVED_GAME_ORIGINS` may be embedded (`http://localhost` / `127.0.0.1` allowed strictly when opted in for local development).
- Embedded credentials (`https://user:pass@...`), `javascript:`, `data:`, and unapproved third-party hosts are rejected.
- Never pass Firebase API secrets, user emails, or ID tokens in query strings or `postMessage` payloads.

## 2. Iframe Sandbox Policy

```html
sandbox="allow-scripts allow-same-origin allow-pointer-lock"
referrerpolicy="no-referrer"
allow="fullscreen"
```

Every embedded game receives an explicit accessible `title`, loading indicator, timeout fallback, retry control, and fullscreen toggle.

## 3. Optional Typed `postMessage` Bridge (v1)

Games remain fully playable without implementing the bridge. When integrated, messages must match:

```json
{
  "type": "GAME_READY",
  "gameId": "color-sorting-game",
  "version": 1,
  "payload": {}
}
```

Supported inbound events (`src/services/games/gameBridge.ts`):
- `GAME_READY`, `GAME_STARTED`, `GAME_PAUSED`, `GAME_RESUMED`, `GAME_FINISHED`, `GAME_ERROR`
- Capability-gated: `GAME_SAVE_REQUEST` (`supportsCloudSave`), `GAME_ACHIEVEMENT` (`supportsAchievements`), `GAME_SCORE_SUBMITTED` (`supportsLeaderboard`)

Outbound event:
- `GAME_SAVE_RESPONSE` (`{ accepted, revision?, reason? }`)

**Important:** Competitive scores submitted from client code are NOT trusted directly; authoritative server validation is required before enabling competitive leaderboards (M6).
