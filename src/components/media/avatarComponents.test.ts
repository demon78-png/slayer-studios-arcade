import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AvatarImage,
  getAvatarInitials,
  isSafeAvatarSrc,
} from '../ui/AvatarImage';
import {
  buildAvatarStatusText,
  canClearSelectionOnEscape,
  formatByteSize,
  isPickerBusyStage,
  PICKER_STAGE_LABELS,
  ProfilePicturePicker,
  type MediaUploadClientSubset,
  type PickerStage,
} from './ProfilePicturePicker';

function makeMockUploadClient(configured: boolean): MediaUploadClientSubset {
  return {
    isConfigured: () => configured,
    getConfig: () =>
      configured
        ? { configured: true, baseUrl: 'https://worker.example.workers.dev' }
        : { configured: false, reason: 'Image uploads are not enabled yet in this environment.' },
    replaceAvatarAsset: async () => {
      throw new Error('Should not be called in static render test');
    },
    removeAvatarAsset: async () => {
      throw new Error('Should not be called in static render test');
    },
  };
}

describe('AvatarImage', () => {
  it('computes initials cleanly and rejects unsafe URLs', () => {
    expect(getAvatarInitials('Slayer Admin')).toBe('SA');
    expect(getAvatarInitials('Danny')).toBe('D');
    expect(getAvatarInitials('  ')).toBeNull();
    expect(getAvatarInitials(null)).toBeNull();

    expect(isSafeAvatarSrc('https://lh3.googleusercontent.com/a/avatar')).toBe(true);
    expect(isSafeAvatarSrc('http://insecure.example/a.png')).toBe(false);
    expect(isSafeAvatarSrc('javascript:alert(1)')).toBe(false);
    expect(isSafeAvatarSrc('data:image/png;base64,abc')).toBe(false);
    expect(isSafeAvatarSrc('blob:https://example.com/123', false)).toBe(false);
    expect(isSafeAvatarSrc('blob:https://example.com/123', true)).toBe(true);
  });

  it('renders HTTPS/Google OAuth avatars with safe image attributes and variants', () => {
    const html = renderToStaticMarkup(
      createElement(AvatarImage, {
        src: 'https://lh3.googleusercontent.com/a/test-photo',
        displayName: 'Slayer Admin',
        size: 'lg',
        variant: 'circle',
      }),
    );
    expect(html).toContain('<img');
    expect(html).toContain('src="https://lh3.googleusercontent.com/a/test-photo"');
    expect(html).toContain('alt="Slayer Admin avatar"');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('rounded-full');
    expect(html).toContain('h-16 w-16');

    const squareHtml = renderToStaticMarkup(
      createElement(AvatarImage, {
        src: 'https://res.cloudinary.com/demo/image/upload/v1/a.webp',
        displayName: 'Player',
        variant: 'square',
        size: '2xl',
      }),
    );
    expect(squareHtml).toContain('rounded-lg');
    expect(squareHtml).toContain('h-28 w-28');
  });

  it('falls back to initials or generic icon on missing, unsafe, or failed images', () => {
    const initialsHtml = renderToStaticMarkup(
      createElement(AvatarImage, {
        src: null,
        displayName: 'Slayer Player',
      }),
    );
    expect(initialsHtml).not.toContain('<img');
    expect(initialsHtml).toContain('SP');
    expect(initialsHtml).toContain('role="img"');

    const brokenHtml = renderToStaticMarkup(
      createElement(AvatarImage, {
        src: 'https://broken.example/404.png',
        displayName: 'Alex Carter',
        forceFallback: true,
      }),
    );
    expect(brokenHtml).not.toContain('<img');
    expect(brokenHtml).toContain('AC');

    const iconHtml = renderToStaticMarkup(
      createElement(AvatarImage, {
        src: 'javascript:alert(1)',
      }),
    );
    expect(iconHtml).not.toContain('<img');
    expect(iconHtml).toContain('<svg');
  });
});

describe('ProfilePicturePicker', () => {
  it('defines labels and busy states for all 10 lifecycle stages', () => {
    const allStages: PickerStage[] = [
      'idle',
      'validating',
      'ready',
      'signing',
      'uploading',
      'verifying',
      'saving',
      'cleaning_up',
      'success',
      'error',
    ];
    for (const stage of allStages) {
      expect(PICKER_STAGE_LABELS[stage].length).toBeGreaterThan(0);
    }
    expect(isPickerBusyStage('idle')).toBe(false);
    expect(isPickerBusyStage('ready')).toBe(false);
    expect(isPickerBusyStage('success')).toBe(false);
    expect(isPickerBusyStage('error')).toBe(false);
    expect(isPickerBusyStage('validating')).toBe(true);
    expect(isPickerBusyStage('signing')).toBe(true);
    expect(isPickerBusyStage('uploading')).toBe(true);
    expect(isPickerBusyStage('verifying')).toBe(true);
    expect(isPickerBusyStage('saving')).toBe(true);
    expect(isPickerBusyStage('cleaning_up')).toBe(true);
    expect(buildAvatarStatusText('error', 'Custom failure')).toBe('Custom failure');
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2 KB');
    expect(formatByteSize(2 * 1024 * 1024)).toBe('2.00 MB');
  });

  it('guards Escape handling across busy, confirmation, pending preview, and idle states', () => {
    expect(
      canClearSelectionOnEscape({
        stage: 'uploading',
        confirmingRemove: false,
        hasPendingFile: true,
      }),
    ).toBe('none');
    expect(
      canClearSelectionOnEscape({
        stage: 'ready',
        confirmingRemove: true,
        hasPendingFile: true,
      }),
    ).toBe('cancel_remove');
    expect(
      canClearSelectionOnEscape({
        stage: 'ready',
        confirmingRemove: false,
        hasPendingFile: true,
      }),
    ).toBe('clear_selection');
    expect(
      canClearSelectionOnEscape({
        stage: 'idle',
        confirmingRemove: false,
        hasPendingFile: false,
      }),
    ).toBe('dismiss');
  });

  it('renders accessible empty state, responsive classes, and 44px touch targets', () => {
    const html = renderToStaticMarkup(
      createElement(ProfilePicturePicker, {
        uid: 'admin_1',
        displayName: 'Slayer Admin',
        currentAvatarUrl: null,
        currentPublicId: null,
        uploadClient: makeMockUploadClient(true),
        commitAvatar: async () => {},
      }),
    );
    expect(html).toContain('aria-busy="false"');
    expect(html).toContain('accept="image/png,image/jpeg,image/webp"');
    expect(html).toContain('min-h-[44px]');
    expect(html).toContain('flex-col gap-5 sm:flex-row');
    expect(html).toContain('Choose Picture');
    expect(html).toContain('512×512 px');
    expect(html).not.toContain('Confirm Remove');
  });

  it('preserves existing Google OAuth avatar and disables uploads cleanly when Worker is unconfigured', () => {
    const html = renderToStaticMarkup(
      createElement(ProfilePicturePicker, {
        uid: 'admin_1',
        displayName: 'Slayer Admin',
        currentAvatarUrl: 'https://lh3.googleusercontent.com/a/oauth-pic',
        currentPublicId: null,
        uploadClient: makeMockUploadClient(false),
        commitAvatar: async () => {},
      }),
    );
    expect(html).toContain('src="https://lh3.googleusercontent.com/a/oauth-pic"');
    expect(html).toContain('Linked account avatar');
    expect(html).toContain('Image uploads are not enabled yet in this environment.');
    expect(html).toContain('Replace Picture');
    expect(html).toContain('Remove');
    expect(html).toContain('disabled=""');
  });

  it('labels owned Cloudinary avatars and disables controls when signed out', () => {
    const ownedHtml = renderToStaticMarkup(
      createElement(ProfilePicturePicker, {
        uid: 'admin_1',
        displayName: 'Slayer Admin',
        currentAvatarUrl: 'https://res.cloudinary.com/demo/image/upload/v1/avatar.webp',
        currentPublicId: 'slayer-arcade/avatars/admin_1/abc123',
        uploadClient: makeMockUploadClient(true),
        commitAvatar: async () => {},
      }),
    );
    expect(ownedHtml).toContain('Uploaded avatar');

    const signedOutHtml = renderToStaticMarkup(
      createElement(ProfilePicturePicker, {
        uid: null,
        displayName: null,
        currentAvatarUrl: null,
        currentPublicId: null,
        uploadClient: makeMockUploadClient(true),
        commitAvatar: async () => {},
      }),
    );
    expect(signedOutHtml).toContain('disabled=""');
    expect(signedOutHtml).toContain('Default fallback');
  });
});
