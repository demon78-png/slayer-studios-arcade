export interface LaunchValidationResult {
  allowed: boolean;
  origin: string | null;
  reason?: string;
}

export interface LaunchValidationOptions {
  allowLocalhostHttp?: boolean;
  /** Override detected host origin (defaults to window.location.origin in browsers). */
  arcadeOrigin?: string | null;
}

/**
 * Explicit allowlist of approved Slayer Studios game hosting origins.
 * Keep empty until real isolated Slayer Studios game origins (e.g. Cloudflare Pages) are approved.
 * Never add arbitrary third-party aggregator domains, wildcard patterns, or the Arcade's own origin.
 */
export const APPROVED_GAME_ORIGINS: readonly string[] = [];

/**
 * Default restrictive sandbox omitting allow-same-origin so embedded games
 * cannot access same-origin storage or weaken isolation by default.
 */
export const DEFAULT_GAME_SANDBOX = 'allow-scripts allow-pointer-lock';

/**
 * Recommended Content-Security-Policy header value for isolated game deployments
 * hosted on Cloudflare Pages Free (_headers).
 */
export const RECOMMENDED_GAME_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  'frame-ancestors https://demon78-png.github.io',
].join('; ');

const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1']);

function hasUnsafeUrlChars(value: string): boolean {
  return value.includes('*') || value.includes('\\') || /[\u0000-\u001f\u007f\s]/.test(value);
}

function normalizeExactOrigin(raw: string | null | undefined, allowLocalhostHttp = false): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || hasUnsafeUrlChars(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  const isLocalHttp =
    allowLocalhostHttp && parsed.protocol === 'http:' && LOCAL_DEV_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    return null;
  }
  return parsed.origin;
}

function resolveArcadeOrigin(override?: string | null): string | null {
  if (override !== undefined) {
    return normalizeExactOrigin(override, true);
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return normalizeExactOrigin(window.location.origin, true);
  }
  return null;
}

/**
 * Returns the iframe sandbox attribute value for a game player frame.
 * Omits allow-same-origin unless explicitly opted in for an isolated cross-origin game
 * that requires browser storage on its own origin.
 */
export function buildGameIframeSandbox(options: { allowSameOriginStorage?: boolean } = {}): string {
  if (options.allowSameOriginStorage) {
    return 'allow-scripts allow-same-origin allow-pointer-lock';
  }
  return DEFAULT_GAME_SANDBOX;
}

export function validateGameLaunchUrl(
  rawUrl: string | null | undefined,
  allowlist: readonly string[] = APPROVED_GAME_ORIGINS,
  options: LaunchValidationOptions = {},
): LaunchValidationResult {
  if (!rawUrl || !rawUrl.trim()) {
    return { allowed: false, origin: null, reason: 'No approved game URL is configured.' };
  }

  const trimmed = rawUrl.trim();
  if (hasUnsafeUrlChars(trimmed)) {
    return { allowed: false, origin: null, reason: 'Invalid game URL format.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { allowed: false, origin: null, reason: 'Invalid game URL format.' };
  }

  const isLocalDev =
    Boolean(options.allowLocalhostHttp) &&
    parsed.protocol === 'http:' &&
    LOCAL_DEV_HOSTS.has(parsed.hostname);

  if (parsed.protocol !== 'https:' && !isLocalDev) {
    return {
      allowed: false,
      origin: null,
      reason: 'Only HTTPS game origins are permitted.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      origin: null,
      reason: 'Embedded credentials in game URLs are not allowed.',
    };
  }

  const arcadeOrigin = resolveArcadeOrigin(options.arcadeOrigin);
  if (arcadeOrigin && parsed.origin === arcadeOrigin) {
    return {
      allowed: false,
      origin: parsed.origin,
      reason: 'Games cannot be embedded from the Arcade origin itself.',
    };
  }

  const normalizedAllowlist = new Set<string>();
  for (const entry of allowlist) {
    const normalized = normalizeExactOrigin(entry, Boolean(options.allowLocalhostHttp));
    if (normalized && normalized !== arcadeOrigin) {
      normalizedAllowlist.add(normalized);
    }
  }

  if (!normalizedAllowlist.has(parsed.origin) && !isLocalDev) {
    return {
      allowed: false,
      origin: parsed.origin,
      reason: `Origin ${parsed.origin} is not on the approved Slayer Studios allowlist.`,
    };
  }

  return { allowed: true, origin: parsed.origin };
}
