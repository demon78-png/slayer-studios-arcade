import { describe, expect, it } from 'vitest';
import { buildFirestoreErrorInfo, OperationType } from './errors';

const SYNTHETIC_USER = {
  uid: 'uid_secret_123',
  email: 'player@example.test',
  emailVerified: true,
  isAnonymous: false,
  tenantId: 'tenant-1',
  providerData: [
    {
      providerId: 'google.com',
      email: 'provider-email@example.test',
    },
  ],
} as unknown as Parameters<typeof buildFirestoreErrorInfo>[3] extends { currentUser?: infer U }
  ? U
  : never;

describe('buildFirestoreErrorInfo privacy safeguards', () => {
  it('omits raw emails, provider emails, UID, tenantId, and tokens in production output', () => {
    const info = buildFirestoreErrorInfo(
      new Error('Missing or insufficient permissions.'),
      OperationType.GET,
      'users/u1',
      { isDev: false, currentUser: SYNTHETIC_USER },
    );

    const serialized = JSON.stringify(info);
    expect(serialized).not.toContain('player@example.test');
    expect(serialized).not.toContain('provider-email@example.test');
    expect(serialized).not.toContain('uid_secret_123');
    expect(serialized).not.toContain('tenant-1');
    expect(serialized).not.toContain('token');

    expect(info.error).toContain('Missing or insufficient permissions.');
    expect(info.operationType).toBe(OperationType.GET);
    expect(info.path).toBe('users/u1');
    expect(info.authInfo).toEqual({
      authenticated: true,
      emailVerified: true,
      isAnonymous: false,
    });
  });

  it('keeps dev-only diagnostics free of raw emails and tokens', () => {
    const info = buildFirestoreErrorInfo(
      new Error('Permission denied'),
      OperationType.UPDATE,
      'games/g1',
      { isDev: true, currentUser: SYNTHETIC_USER },
    );

    const serialized = JSON.stringify(info);
    expect(serialized).not.toContain('player@example.test');
    expect(serialized).not.toContain('provider-email@example.test');
    expect(serialized).not.toContain('token');
    expect(info.authInfo.userId).toBe('uid_secret_123');
    expect(info.authInfo.providerIds).toEqual(['google.com']);
  });

  it('handles unauthenticated errors cleanly', () => {
    const info = buildFirestoreErrorInfo(
      new Error('Denied'),
      OperationType.LIST,
      'users',
      { isDev: false, currentUser: null },
    );

    expect(info.authInfo).toEqual({
      authenticated: false,
      emailVerified: null,
      isAnonymous: null,
    });
  });
});
