import { useState } from 'react';
import { User } from 'lucide-react';

export type AvatarVariant = 'circle' | 'rounded' | 'square';
export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';

const SIZE_CLASSES: Readonly<Record<AvatarSize, { container: string; text: string; icon: string }>> = {
  xs: { container: 'h-7 w-7', text: 'text-[10px]', icon: 'h-3.5 w-3.5' },
  sm: { container: 'h-8 w-8', text: 'text-xs', icon: 'h-4 w-4' },
  md: { container: 'h-10 w-10', text: 'text-sm', icon: 'h-5 w-5' },
  lg: { container: 'h-16 w-16', text: 'text-lg', icon: 'h-7 w-7' },
  xl: { container: 'h-20 w-20', text: 'text-2xl', icon: 'h-9 w-9' },
  '2xl': { container: 'h-28 w-28 sm:h-32 sm:w-32', text: 'text-3xl sm:text-4xl', icon: 'h-12 w-12' },
};

const VARIANT_CLASSES: Readonly<Record<AvatarVariant, string>> = {
  circle: 'rounded-full',
  rounded: 'rounded-2xl',
  square: 'rounded-lg',
};

/**
 * Extracts up to 2 uppercase initials from a display name, returning null when unavailable.
 */
export function getAvatarInitials(displayName?: string | null): string | null {
  if (!displayName) {
    return null;
  }
  const parts = displayName
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    return null;
  }
  const first = parts[0]?.[0];
  if (!first) {
    return null;
  }
  if (parts.length === 1) {
    return first.toUpperCase();
  }
  const last = parts[parts.length - 1]?.[0] ?? '';
  return `${first}${last}`.toUpperCase();
}

/**
 * Allows only https:// avatar URLs by default (preserving Google OAuth & Cloudinary URLs).
 * blob: preview URLs are permitted only when explicitly opted in by the local picker preview.
 */
export function isSafeAvatarSrc(
  src: string | null | undefined,
  allowBlobPreview = false,
): src is string {
  if (!src || typeof src !== 'string') {
    return false;
  }
  const trimmed = src.trim();
  if (!trimmed || /[\s<>"']/.test(trimmed)) {
    return false;
  }
  if (allowBlobPreview && trimmed.startsWith('blob:')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface AvatarImageProps {
  src?: string | null;
  displayName?: string | null;
  alt?: string;
  size?: AvatarSize;
  variant?: AvatarVariant;
  allowBlobPreview?: boolean;
  /** Optional simulated failure flag for tests or parent-controlled fallback state. */
  forceFallback?: boolean;
  className?: string;
  /** Optional callback notified once when an image URL fails to load. */
  onLoadError?: (failedUrl: string) => void;
}

export function AvatarImage({
  src,
  displayName,
  alt,
  size = 'md',
  variant = 'circle',
  allowBlobPreview = false,
  forceFallback = false,
  className = '',
  onLoadError,
}: AvatarImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const normalizedSrc = typeof src === 'string' ? src.trim() : null;
  const safeSrc =
    !forceFallback &&
    normalizedSrc &&
    normalizedSrc !== failedSrc &&
    isSafeAvatarSrc(normalizedSrc, allowBlobPreview)
      ? normalizedSrc
      : null;

  const initials = getAvatarInitials(displayName);
  const sizeToken = SIZE_CLASSES[size];
  const radiusClass = VARIANT_CLASSES[variant];
  const resolvedAlt = alt ?? (displayName?.trim() ? `${displayName.trim()} avatar` : 'User avatar');

  const handleError = () => {
    if (!safeSrc || failedSrc === safeSrc) {
      return;
    }
    setFailedSrc(safeSrc);
    onLoadError?.(safeSrc);
  };

  return (
    <span
      className={`relative inline-flex shrink-0 aspect-square items-center justify-center overflow-hidden border border-[var(--glass-border)] bg-[var(--surface-elevated)] font-black text-[var(--primary-light,#a29bfe)] select-none ${sizeToken.container} ${radiusClass} ${className}`}
      role={safeSrc ? undefined : 'img'}
      aria-label={safeSrc ? undefined : resolvedAlt}
    >
      {safeSrc ? (
        <img
          src={safeSrc}
          alt={resolvedAlt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={handleError}
          className="h-full w-full object-cover"
        />
      ) : initials ? (
        <span
          aria-hidden="true"
          className={`bg-gradient-to-br from-[#6c5ce7]/25 to-[#00cec9]/15 flex h-full w-full items-center justify-center tracking-wide text-[var(--secondary)] ${sizeToken.text}`}
        >
          {initials}
        </span>
      ) : (
        <User
          aria-hidden="true"
          className={`${sizeToken.icon} text-[var(--text-secondary)]`}
        />
      )}
    </span>
  );
}
