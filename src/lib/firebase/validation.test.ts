import { describe, expect, it } from 'vitest';
import blueprint from '../../../firebase-blueprint.json';
import rulesSource from '../../../firestore.rules?raw';
import {
  gameSchema,
  idSchema,
  publicProfileCreateSchema,
  sanitizeDisplayName,
  sanitizeOptionalHttpsUrl,
  userPrivateCreateSchema,
} from './validation';
import { buildFirestoreErrorInfo, OperationType } from './errors';

describe('Firebase blueprint, rules, and Zod validation sync', () => {
  it('defines a match block in firestore.rules for every collection path in firebase-blueprint.json', () => {
    for (const pathKey of Object.keys(blueprint.firestore)) {
      const normalized = pathKey.replace(/^\//, '');
      const segments = normalized.split('/');
      const lastCollection = segments[segments.length - 2];
      expect(lastCollection).toBeTruthy();
      expect(rulesSource).toContain(`match /${lastCollection}/`);
    }
  });

  it('rejects shadow fields (role/isAdmin/xp) on userPrivateCreateSchema', () => {
    const result = userPrivateCreateSchema.safeParse({
      uid: 'user_123',
      email: 'player@example.com',
      displayName: 'Player One',
      themePreference: 'dark',
      personalizationOptIn: false,
      role: 'admin',
      isAdmin: true,
    });
    expect(result.success).toBe(false);
  });

  it('rejects PII email injection into publicProfileCreateSchema', () => {
    const result = publicProfileCreateSchema.safeParse({
      uid: 'user_123',
      displayName: 'Player One',
      isPublic: true,
      email: 'leak@example.com',
    });
    expect(result.success).toBe(false);
  });

  it('rejects invalid or oversized document IDs', () => {
    expect(idSchema.safeParse('valid_id-123').success).toBe(true);
    expect(idSchema.safeParse('bad/slash').success).toBe(false);
    expect(idSchema.safeParse('a'.repeat(129)).success).toBe(false);
  });

  it('enforces https-only URLs and rejects javascript:/data:/http:', () => {
    expect(sanitizeOptionalHttpsUrl('https://slayerstudios.example/avatar.png')).toBe(
      'https://slayerstudios.example/avatar.png',
    );
    expect(sanitizeOptionalHttpsUrl('http://insecure.example/a.png')).toBeNull();
    expect(sanitizeOptionalHttpsUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeOptionalHttpsUrl('data:text/html,hi')).toBeNull();
  });

  it('validates game records with blueprint constraints', () => {
    expect(
      gameSchema.safeParse({
        id: 'snake-game',
        slug: 'snake-game',
        title: 'Snake Game',
        shortDescription: 'Classic arcade snake.',
        description: 'Steer the snake, eat fruit, and beat your high score.',
        categories: ['Arcade'],
        tags: ['snake', 'retro'],
        coverUrl: null,
        launchUrl: null,
        status: 'awaiting_url',
        featured: true,
        staffPick: false,
        isNew: true,
        supportsMobile: true,
        supportsDesktop: true,
        accentGradient: 'from-emerald-500 to-cyan-500',
        version: '1.0.0',
      }).success,
    ).toBe(true);

    expect(
      gameSchema.safeParse({
        id: 'bad-cats',
        slug: 'bad-cats',
        title: 'Too Many Categories',
        shortDescription: 'Invalid',
        description: 'Invalid',
        categories: ['a', 'b', 'c', 'd', 'e', 'f'],
        tags: [],
        status: 'draft',
        featured: false,
        staffPick: false,
        isNew: false,
        supportsMobile: true,
        supportsDesktop: true,
        accentGradient: 'from-violet-500 to-cyan-500',
      }).success,
    ).toBe(false);
  });

  it('sanitizes display names safely to <= 60 characters', () => {
    expect(sanitizeDisplayName('  ' + 'X'.repeat(90), 'x@example.com').length).toBe(60);
    expect(sanitizeDisplayName('', 'alex@example.com')).toBe('alex');
    expect(sanitizeDisplayName(null, null)).toBe('Slayer Player');
  });

  it('builds structured FirestoreErrorInfo payloads with required keys', () => {
    const info = buildFirestoreErrorInfo(new Error('Missing or insufficient permissions'), OperationType.GET, 'users/u1');
    expect(info.error).toContain('Missing or insufficient permissions');
    expect(info.operationType).toBe(OperationType.GET);
    expect(info.path).toBe('users/u1');
    expect(info.authInfo).toBeDefined();
  });

  it('includes default-deny safety net and verified email guard in firestore.rules', () => {
    expect(rulesSource).toContain('match /{document=**}');
    expect(rulesSource).toContain('request.auth.token.email_verified == true');
    expect(rulesSource).toContain("rules_version = '2';");
  });
});
