export interface LaunchValidationResult {
  allowed: boolean;
  origin: string | null;
  reason?: string;
}

/**
 * Explicit allowlist of approved Slayer Studios game hosting origins.
 * Keep empty until real Slayer Studios game URLs are approved and supplied.
 * Never add arbitrary third-party aggregator domains.
 */
export const APPROVED_GAME_ORIGINS: readonly string[] = [];

const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1']);

export function validateGameLaunchUrl(
  rawUrl: string | null | undefined,
  allowlist: readonly string[] = APPROVED_GAME_ORIGINS,
  options: { allowLocalhostHttp?: boolean } = {},
): LaunchValidationResult {
  if (!rawUrl || !rawUrl.trim()) {
    return { allowed: false, origin: null, reason: 'No approved game URL is configured.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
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

  const normalizedAllowlist = new Set(
    allowlist.map((entry) => {
      try {
        return new URL(entry).origin;
      } catch {
        return '';
      }
    }),
  );

  if (!normalizedAllowlist.has(parsed.origin) && !isLocalDev) {
    return {
      allowed: false,
      origin: parsed.origin,
      reason: `Origin ${parsed.origin} is not on the approved Slayer Studios allowlist.`,
    };
  }

  return { allowed: true, origin: parsed.origin };
}
