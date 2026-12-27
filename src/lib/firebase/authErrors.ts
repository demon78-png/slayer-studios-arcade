export function extractFirebaseAuthCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.startsWith('auth/')) {
      return code;
    }
  }

  const raw = error instanceof Error ? error.message : String(error);
  const match = raw.match(/\b(auth\/[a-z0-9-]+)\b/i);
  return match?.[1] ? match[1].toLowerCase() : null;
}

function getSafeHostname(hostname?: string): string {
  const candidate =
    hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '');
  const trimmed = candidate.trim();
  return trimmed || 'this domain';
}

export function mapFirebaseAuthError(error: unknown, hostname?: string): string {
  const code = extractFirebaseAuthCode(error);

  switch (code) {
    case 'auth/unauthorized-domain': {
      const host = getSafeHostname(hostname);
      return `Sign-in is blocked because "${host}" is not listed under Firebase Authentication → Settings → Authorized domains.`;
    }
    case 'auth/popup-closed-by-user':
      return 'Sign-in was canceled before completion.';
    case 'auth/cancelled-popup-request':
      return 'Another sign-in popup was already open. Please try again.';
    case 'auth/popup-blocked':
      return 'The sign-in popup was blocked by your browser. Allow popups for this site and try again (or open in your default browser if using an in-app browser).';
    case 'auth/network-request-failed':
      return 'Network error while contacting Firebase Authentication. Check your connection and try again.';
    case 'auth/operation-not-allowed':
      return 'Google Sign-In is currently disabled for this Firebase project. Enable it in Firebase Console → Authentication → Sign-in method.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Contact Slayer Studios support if you believe this is a mistake.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email using a different sign-in method.';
    case 'auth/too-many-requests':
      return 'Too many sign-in attempts. Please wait a moment and try again.';
    case 'auth/web-storage-unsupported':
      return 'Your browser is blocking storage required to keep you signed in. Enable cookies/storage or exit private browsing and try again.';
    case 'auth/invalid-api-key':
      return 'Firebase configuration error: the API key is invalid or restricted. Check your Firebase Console web app settings.';
    case 'auth/internal-error':
      return 'Firebase Authentication encountered a temporary internal error. Please try again in a moment.';
    default:
      break;
  }

  const raw = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw) as { error?: string };
    if (parsed && typeof parsed.error === 'string' && parsed.error.trim().length > 0) {
      return parsed.error;
    }
  } catch {
    // Non-JSON error message; fall through.
  }

  return raw.trim() || 'Unable to complete authentication.';
}
