import { describe, expect, it } from 'vitest';
import { extractFirebaseAuthCode, mapFirebaseAuthError } from './authErrors';

describe('extractFirebaseAuthCode', () => {
  it('reads auth/ codes from FirebaseError-shaped objects', () => {
    expect(extractFirebaseAuthCode({ code: 'auth/unauthorized-domain', message: 'blocked' })).toBe(
      'auth/unauthorized-domain',
    );
  });

  it('extracts auth/ codes from raw Error messages as a fallback', () => {
    expect(
      extractFirebaseAuthCode(new Error('Firebase: Error (auth/popup-blocked).')),
    ).toBe('auth/popup-blocked');
  });

  it('returns null for non-auth errors', () => {
    expect(extractFirebaseAuthCode(new Error('Something else failed'))).toBeNull();
    expect(extractFirebaseAuthCode({ code: 'permission-denied' })).toBeNull();
  });
});

describe('mapFirebaseAuthError', () => {
  it('includes the actual hostname for auth/unauthorized-domain without saying preview domain', () => {
    const msg = mapFirebaseAuthError(
      { code: 'auth/unauthorized-domain', message: 'unauthorized' },
      'demon78-png.github.io',
    );
    expect(msg).toContain('demon78-png.github.io');
    expect(msg).toContain('Authorized domains');
    expect(msg.toLowerCase()).not.toContain('preview domain');
  });

  it('maps common popup, network, storage, and config error codes cleanly', () => {
    expect(mapFirebaseAuthError({ code: 'auth/popup-closed-by-user' })).toMatch(/canceled/i);
    expect(mapFirebaseAuthError({ code: 'auth/cancelled-popup-request' })).toMatch(/already open/i);
    expect(mapFirebaseAuthError({ code: 'auth/popup-blocked' })).toMatch(/popup was blocked/i);
    expect(mapFirebaseAuthError({ code: 'auth/network-request-failed' })).toMatch(/Network error/i);
    expect(mapFirebaseAuthError({ code: 'auth/operation-not-allowed' })).toMatch(/disabled/i);
    expect(mapFirebaseAuthError({ code: 'auth/user-disabled' })).toMatch(/account has been disabled/i);
    expect(
      mapFirebaseAuthError({ code: 'auth/account-exists-with-different-credential' }),
    ).toMatch(/different sign-in method/i);
    expect(mapFirebaseAuthError({ code: 'auth/too-many-requests' })).toMatch(/Too many/i);
    expect(mapFirebaseAuthError({ code: 'auth/web-storage-unsupported' })).toMatch(/blocking storage/i);
    expect(mapFirebaseAuthError({ code: 'auth/invalid-api-key' })).toMatch(/API key/i);
    expect(mapFirebaseAuthError({ code: 'auth/internal-error' })).toMatch(/internal error/i);
  });

  it('passes through structured JSON Firestore error messages', () => {
    const payload = JSON.stringify({ error: 'Missing or insufficient permissions.' });
    expect(mapFirebaseAuthError(new Error(payload))).toBe('Missing or insufficient permissions.');
  });

  it('falls back safely on empty or unknown errors', () => {
    expect(mapFirebaseAuthError(new Error('Unexpected failure'))).toBe('Unexpected failure');
    expect(mapFirebaseAuthError(new Error('   '))).toBe('Unable to complete authentication.');
  });
});
