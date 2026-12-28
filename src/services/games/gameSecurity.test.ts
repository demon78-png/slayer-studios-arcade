import { describe, expect, it } from 'vitest';
import gamePlayerPageSource from '../../pages/GamePlayerPage.tsx?raw';
import { createSaveResponseMessage, validateInboundGameMessage } from './gameBridge';
import {
  buildGameIframeSandbox,
  DEFAULT_GAME_SANDBOX,
  RECOMMENDED_GAME_CSP,
  validateGameLaunchUrl,
} from './launchValidator';

describe('validateGameLaunchUrl', () => {
  const allowlist = ['https://games.slayerstudios.example'];

  it('rejects missing, empty, or malformed URLs', () => {
    expect(validateGameLaunchUrl(null, allowlist).allowed).toBe(false);
    expect(validateGameLaunchUrl('', allowlist).allowed).toBe(false);
    expect(validateGameLaunchUrl('not-a-url', allowlist).allowed).toBe(false);
  });

  it('rejects javascript:, data:, and external http: schemes', () => {
    expect(validateGameLaunchUrl('javascript:alert(1)', allowlist).allowed).toBe(false);
    expect(validateGameLaunchUrl('data:text/html,<script>alert(1)</script>', allowlist).allowed).toBe(false);
    expect(validateGameLaunchUrl('http://games.slayerstudios.example/snake', allowlist).allowed).toBe(false);
  });

  it('rejects unapproved HTTPS origins and embedded credentials', () => {
    expect(validateGameLaunchUrl('https://evil.example/game', allowlist).allowed).toBe(false);
    expect(
      validateGameLaunchUrl('https://user:pass@games.slayerstudios.example/snake', allowlist).allowed,
    ).toBe(false);
  });

  it('accepts exact approved HTTPS origin and optional localhost http dev mode', () => {
    const ok = validateGameLaunchUrl('https://games.slayerstudios.example/snake/', allowlist, {
      arcadeOrigin: 'https://demon78-png.github.io',
    });
    expect(ok).toEqual({ allowed: true, origin: 'https://games.slayerstudios.example' });

    expect(
      validateGameLaunchUrl('http://localhost:5173/snake', [], {
        allowLocalhostHttp: true,
        arcadeOrigin: 'http://localhost:3000',
      }).allowed,
    ).toBe(true);
    expect(validateGameLaunchUrl('http://localhost:5173/snake', []).allowed).toBe(false);
  });

  it('explicitly rejects the Arcade own origin even when allowlisted or in localhost dev mode', () => {
    const arcadeOrigin = 'https://demon78-png.github.io';
    expect(
      validateGameLaunchUrl(
        'https://demon78-png.github.io/slayer-studios-arcade/games/snake/',
        [arcadeOrigin],
        { arcadeOrigin },
      ).allowed,
    ).toBe(false);

    expect(
      validateGameLaunchUrl('http://localhost:3000/game/', ['http://localhost:3000'], {
        allowLocalhostHttp: true,
        arcadeOrigin: 'http://localhost:3000',
      }).allowed,
    ).toBe(false);
  });

  it('rejects wildcard allowlist entries, subdomains, port mismatches, and backslash URLs', () => {
    expect(
      validateGameLaunchUrl('https://evil.pages.dev/game', ['https://*.pages.dev'], {
        arcadeOrigin: 'https://demon78-png.github.io',
      }).allowed,
    ).toBe(false);

    expect(
      validateGameLaunchUrl('https://sub.games.slayerstudios.example/game', allowlist, {
        arcadeOrigin: 'https://demon78-png.github.io',
      }).allowed,
    ).toBe(false);

    expect(
      validateGameLaunchUrl('https://games.slayerstudios.example.evil.example/game', allowlist, {
        arcadeOrigin: 'https://demon78-png.github.io',
      }).allowed,
    ).toBe(false);

    expect(
      validateGameLaunchUrl('https://games.slayerstudios.example:8443/game', allowlist, {
        arcadeOrigin: 'https://demon78-png.github.io',
      }).allowed,
    ).toBe(false);

    expect(
      validateGameLaunchUrl('https://games.slayerstudios.example\\@evil.example/game', allowlist, {
        arcadeOrigin: 'https://demon78-png.github.io',
      }).allowed,
    ).toBe(false);

    expect(
      validateGameLaunchUrl('https://*.slayerstudios.example/game', allowlist, {
        arcadeOrigin: 'https://demon78-png.github.io',
      }).allowed,
    ).toBe(false);
  });

  it('defaults iframe sandbox to omit allow-same-origin and provides restrictive game CSP', () => {
    expect(buildGameIframeSandbox()).toBe(DEFAULT_GAME_SANDBOX);
    expect(buildGameIframeSandbox()).not.toContain('allow-same-origin');
    expect(buildGameIframeSandbox()).toContain('allow-scripts');
    expect(buildGameIframeSandbox({ allowSameOriginStorage: true })).toBe(
      'allow-scripts allow-same-origin allow-pointer-lock',
    );

    expect(RECOMMENDED_GAME_CSP).toContain("object-src 'none'");
    expect(RECOMMENDED_GAME_CSP).toContain("form-action 'none'");
    expect(RECOMMENDED_GAME_CSP).toContain('frame-ancestors https://demon78-png.github.io');
    expect(RECOMMENDED_GAME_CSP).not.toContain('frame-ancestors *');
  });

  it('wires buildGameIframeSandbox() into GamePlayerPage without hardcoded allow-same-origin', () => {
    expect(gamePlayerPageSource).toContain('buildGameIframeSandbox');
    expect(gamePlayerPageSource).toContain('sandbox={buildGameIframeSandbox()}');
    expect(gamePlayerPageSource).not.toContain('sandbox="allow-scripts allow-same-origin');
    expect(gamePlayerPageSource).toContain('validateGameLaunchUrl(game.launchUrl)');
    expect(gamePlayerPageSource).toContain('validateInboundGameMessage(');
  });
});

describe('validateInboundGameMessage', () => {
  const fakeWindow = {} as Window;
  const baseParams = {
    origin: 'https://games.slayerstudios.example',
    expectedOrigin: 'https://games.slayerstudios.example',
    source: fakeWindow,
    expectedWindow: fakeWindow,
    expectedGameId: 'snake-game',
  };

  it('accepts valid v1 GAME_READY message matching origin, source, and gameId', () => {
    const res = validateInboundGameMessage({
      ...baseParams,
      data: { type: 'GAME_READY', gameId: 'snake-game', version: 1, payload: { build: '1.0' } },
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.message.type).toBe('GAME_READY');
    }
  });

  it('rejects mismatched origin, source, gameId, or protocol version', () => {
    expect(
      validateInboundGameMessage({
        ...baseParams,
        origin: 'https://attacker.example',
        data: { type: 'GAME_READY', gameId: 'snake-game', version: 1 },
      }).ok,
    ).toBe(false);

    expect(
      validateInboundGameMessage({
        ...baseParams,
        source: {} as Window,
        data: { type: 'GAME_READY', gameId: 'snake-game', version: 1 },
      }).ok,
    ).toBe(false);

    expect(
      validateInboundGameMessage({
        ...baseParams,
        data: { type: 'GAME_READY', gameId: 'other-game', version: 1 },
      }).ok,
    ).toBe(false);

    expect(
      validateInboundGameMessage({
        ...baseParams,
        data: { type: 'GAME_READY', gameId: 'snake-game', version: 2 },
      }).ok,
    ).toBe(false);
  });

  it('enforces capability gates for save, achievement, and leaderboard events', () => {
    expect(
      validateInboundGameMessage({
        ...baseParams,
        data: { type: 'GAME_SAVE_REQUEST', gameId: 'snake-game', version: 1 },
        capabilities: { supportsCloudSave: false },
      }).ok,
    ).toBe(false);

    expect(
      validateInboundGameMessage({
        ...baseParams,
        data: { type: 'GAME_SAVE_REQUEST', gameId: 'snake-game', version: 1, payload: { level: 3 } },
        capabilities: { supportsCloudSave: true },
      }).ok,
    ).toBe(true);

    expect(
      validateInboundGameMessage({
        ...baseParams,
        data: { type: 'GAME_SCORE_SUBMITTED', gameId: 'snake-game', version: 1 },
        capabilities: { supportsLeaderboard: false },
      }).ok,
    ).toBe(false);
  });

  it('rejects oversized payloads and builds typed save response', () => {
    const huge = 'x'.repeat(20_000);
    expect(
      validateInboundGameMessage({
        ...baseParams,
        data: { type: 'GAME_SAVE_REQUEST', gameId: 'snake-game', version: 1, payload: { huge } },
        capabilities: { supportsCloudSave: true },
      }).ok,
    ).toBe(false);

    expect(
      createSaveResponseMessage({ gameId: 'snake-game', accepted: true, revision: 4 }),
    ).toEqual({
      type: 'GAME_SAVE_RESPONSE',
      gameId: 'snake-game',
      version: 1,
      payload: { accepted: true, revision: 4 },
    });
  });

  it('rejects postMessage from a redirected origin even if source window matches', () => {
    expect(
      validateInboundGameMessage({
        ...baseParams,
        origin: 'https://redirected-other-origin.pages.dev',
        data: { type: 'GAME_READY', gameId: 'snake-game', version: 1 },
      }).ok,
    ).toBe(false);
  });
});
