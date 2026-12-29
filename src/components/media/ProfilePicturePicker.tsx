import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ImagePlus,
  Loader2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  mediaUploadClient,
  MediaUploadError,
  type AvatarCommitInput,
  type AvatarCommitOutcome,
  type AvatarLifecycleStage,
  type createMediaUploadClient,
} from '../../services/media/mediaUploadService';
import { isAvatarConcurrencyConflictError } from '../../services/player/avatarTransaction';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  createTrackedObjectUrl,
  isOwnedAvatarPublicId,
  MAX_IMAGE_BYTES,
  MIN_AVATAR_PX,
  RECOMMENDED_AVATAR_PX,
  validateAvatarFile,
  type ImageDimensions,
  type TrackedObjectUrl,
} from '../../services/media/mediaValidation';
import { AvatarImage, type AvatarVariant } from '../ui/AvatarImage';

export type PickerStage = 'idle' | 'ready' | 'success' | 'error' | AvatarLifecycleStage;

export const PICKER_STAGE_LABELS: Readonly<Record<PickerStage, string>> = {
  idle: 'No pending changes',
  validating: 'Checking image file…',
  ready: 'Preview ready — save to apply',
  signing: 'Preparing secure upload…',
  uploading: 'Uploading image…',
  verifying: 'Verifying uploaded image…',
  saving: 'Saving profile picture…',
  cleaning_up: 'Cleaning up previous image…',
  success: 'Profile picture updated',
  error: 'Could not update profile picture',
};

const BUSY_STAGES: ReadonlySet<PickerStage> = new Set([
  'validating',
  'signing',
  'uploading',
  'verifying',
  'saving',
  'cleaning_up',
]);

export function isPickerBusyStage(stage: PickerStage): boolean {
  return BUSY_STAGES.has(stage);
}

export function canClearSelectionOnEscape(params: {
  stage: PickerStage;
  confirmingRemove: boolean;
  hasPendingFile: boolean;
}): 'cancel_remove' | 'clear_selection' | 'dismiss' | 'none' {
  if (isPickerBusyStage(params.stage)) {
    return 'none';
  }
  if (params.confirmingRemove) {
    return 'cancel_remove';
  }
  if (params.hasPendingFile) {
    return 'clear_selection';
  }
  return 'dismiss';
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildAvatarStatusText(stage: PickerStage, customError: string | null): string {
  if (stage === 'error' && customError) {
    return customError;
  }
  return PICKER_STAGE_LABELS[stage];
}

export type MediaUploadClientSubset = Pick<
  ReturnType<typeof createMediaUploadClient>,
  'isConfigured' | 'getConfig' | 'replaceAvatarAsset' | 'removeAvatarAsset'
>;

export interface ProfilePicturePickerProps {
  uid: string | null;
  displayName?: string | null;
  currentAvatarUrl?: string | null;
  currentPublicId?: string | null;
  avatarVariant?: AvatarVariant;
  title?: string;
  description?: string;
  uploadClient?: MediaUploadClientSubset;
  commitAvatar: (next: AvatarCommitInput) => Promise<void | AvatarCommitOutcome>;
  onAvatarChanged?: (next: AvatarCommitInput) => Promise<void> | void;
  onDismiss?: () => void;
  disabled?: boolean;
  className?: string;
}

export function ProfilePicturePicker({
  uid,
  displayName,
  currentAvatarUrl,
  currentPublicId,
  avatarVariant = 'rounded',
  title = 'Profile Picture',
  description = `PNG, JPEG, or WebP up to ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MiB. Square ${RECOMMENDED_AVATAR_PX}×${RECOMMENDED_AVATAR_PX} px recommended.`,
  uploadClient = mediaUploadClient,
  commitAvatar,
  onAvatarChanged,
  onDismiss,
  disabled = false,
  className = '',
}: ProfilePicturePickerProps) {
  const inputId = useId();
  const helpId = useId();
  const titleId = useId();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const trackedPreviewRef = useRef<TrackedObjectUrl | null>(null);
  const isMountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const activeUidRef = useRef<string | null>(uid);

  const [stage, setStage] = useState<PickerStage>('idle');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<ImageDimensions | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [cleanupWarning, setCleanupWarning] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  const workerConfig = uploadClient.getConfig();
  const uploadsConfigured = uploadClient.isConfigured();
  const isBusy = isPickerBusyStage(stage);
  const hasCurrentAvatar = Boolean(currentAvatarUrl && currentAvatarUrl.trim().length > 0);
  const isOwnedCloudinaryAvatar = Boolean(
    uid && currentPublicId && isOwnedAvatarPublicId(currentPublicId, uid),
  );
  const controlsDisabled = disabled || !uid || isBusy;

  const revokeTrackedPreview = useCallback(() => {
    if (trackedPreviewRef.current) {
      trackedPreviewRef.current.revoke();
      trackedPreviewRef.current = null;
    }
  }, []);

  const resetPendingSelection = useCallback(() => {
    revokeTrackedPreview();
    setSelectedFile(null);
    setPreviewUrl(null);
    setDimensions(null);
    setWarnings([]);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [revokeTrackedPreview]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      revokeTrackedPreview();
    };
  }, [revokeTrackedPreview]);

  // Reset staged state and revoke preview if the authenticated user changes or signs out.
  useEffect(() => {
    if (activeUidRef.current !== uid) {
      activeUidRef.current = uid;
      inFlightRef.current = false;
      resetPendingSelection();
      setConfirmingRemove(false);
      setErrorMessage(null);
      setCleanupWarning(null);
      setStage('idle');
    }
  }, [resetPendingSelection, uid]);

  const handleOpenFilePicker = () => {
    if (controlsDisabled || !uploadsConfigured) {
      return;
    }
    setConfirmingRemove(false);
    setCleanupWarning(null);
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset input value immediately so selecting the same file again still triggers onChange.
    event.target.value = '';

    if (!file || !uid || inFlightRef.current) {
      return;
    }

    const startedUid = uid;
    setConfirmingRemove(false);
    setErrorMessage(null);
    setCleanupWarning(null);
    setWarnings([]);
    setStage('validating');

    const result = await validateAvatarFile(file);
    if (!isMountedRef.current || activeUidRef.current !== startedUid) {
      return;
    }

    if (!result.ok) {
      resetPendingSelection();
      setErrorMessage(result.message);
      setStage('error');
      return;
    }

    revokeTrackedPreview();
    const nextTracked = createTrackedObjectUrl(file);
    trackedPreviewRef.current = nextTracked;

    setSelectedFile(file);
    setPreviewUrl(nextTracked.url);
    setDimensions(result.dimensions);
    setWarnings(result.warnings);
    setStage('ready');
  };

  const handleCancelSelection = () => {
    if (isBusy) {
      return;
    }
    resetPendingSelection();
    setConfirmingRemove(false);
    setErrorMessage(null);
    setCleanupWarning(null);
    setStage('idle');
  };

  const handleUploadConfirm = async () => {
    if (!uid || !selectedFile || !uploadsConfigured || inFlightRef.current || isBusy) {
      return;
    }

    const startedUid = uid;
    const fileToUpload = selectedFile;
    inFlightRef.current = true;
    setErrorMessage(null);
    setCleanupWarning(null);
    setConfirmingRemove(false);
    setStage('signing');

    try {
      const result = await uploadClient.replaceAvatarAsset({
        uid: startedUid,
        file: fileToUpload,
        previousPublicId: currentPublicId ?? null,
        commitFirestore: async (next) => {
          if (activeUidRef.current !== startedUid) {
            throw new MediaUploadError(
              'unauthenticated',
              'Account changed during upload. Please try again.',
            );
          }
          return commitAvatar(next);
        },
        onStage: (nextStage) => {
          if (isMountedRef.current && activeUidRef.current === startedUid) {
            setStage(nextStage);
          }
        },
        onOrphanCleanupWarning: (warning) => {
          if (isMountedRef.current && activeUidRef.current === startedUid) {
            setCleanupWarning(warning);
          }
        },
      });

      if (!isMountedRef.current || activeUidRef.current !== startedUid) {
        return;
      }

      await onAvatarChanged?.({
        avatarUrl: result.avatarUrl,
        profilePicturePublicId: result.profilePicturePublicId,
      });

      if (!isMountedRef.current || activeUidRef.current !== startedUid) {
        return;
      }

      resetPendingSelection();
      setCleanupWarning(result.cleanupWarning);
      setWarnings(result.warnings);
      setStage('success');
    } catch (error) {
      if (!isMountedRef.current || activeUidRef.current !== startedUid) {
        return;
      }
      const message =
        error instanceof MediaUploadError || isAvatarConcurrencyConflictError(error)
          ? error.message
          : 'Could not save your new profile picture. Your existing image is unchanged.';
      if (error instanceof MediaUploadError && error.orphanCleanupWarning) {
        setCleanupWarning(error.orphanCleanupWarning);
      }
      setErrorMessage(message);
      setStage('error');
    } finally {
      if (activeUidRef.current === startedUid) {
        inFlightRef.current = false;
      }
    }
  };

  const handleConfirmRemove = async () => {
    if (!uid || !hasCurrentAvatar || inFlightRef.current || isBusy) {
      return;
    }

    const startedUid = uid;
    inFlightRef.current = true;
    setConfirmingRemove(false);
    setErrorMessage(null);
    setCleanupWarning(null);
    setStage('saving');

    try {
      const result = await uploadClient.removeAvatarAsset({
        uid: startedUid,
        previousPublicId: currentPublicId ?? null,
        commitFirestore: async (next) => {
          if (activeUidRef.current !== startedUid) {
            throw new MediaUploadError(
              'unauthenticated',
              'Account changed while removing your avatar. Please try again.',
            );
          }
          return commitAvatar(next);
        },
        onStage: (nextStage) => {
          if (isMountedRef.current && activeUidRef.current === startedUid) {
            setStage(nextStage);
          }
        },
      });

      if (!isMountedRef.current || activeUidRef.current !== startedUid) {
        return;
      }

      await onAvatarChanged?.({ avatarUrl: null, profilePicturePublicId: null });

      if (!isMountedRef.current || activeUidRef.current !== startedUid) {
        return;
      }

      resetPendingSelection();
      setCleanupWarning(result.cleanupWarning);
      setStage('success');
    } catch (error) {
      if (!isMountedRef.current || activeUidRef.current !== startedUid) {
        return;
      }
      const message =
        error instanceof MediaUploadError || isAvatarConcurrencyConflictError(error)
          ? error.message
          : 'Could not remove your profile picture. Please try again.';
      setErrorMessage(message);
      setStage('error');
    } finally {
      if (activeUidRef.current === startedUid) {
        inFlightRef.current = false;
      }
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') {
      return;
    }
    const action = canClearSelectionOnEscape({
      stage,
      confirmingRemove,
      hasPendingFile: Boolean(selectedFile),
    });
    if (action === 'cancel_remove') {
      event.stopPropagation();
      setConfirmingRemove(false);
    } else if (action === 'clear_selection') {
      event.stopPropagation();
      handleCancelSelection();
    } else if (action === 'dismiss' && onDismiss) {
      event.stopPropagation();
      onDismiss();
    }
  };

  const shownSrc = previewUrl ?? currentAvatarUrl ?? null;
  const statusText = buildAvatarStatusText(stage, errorMessage);
  const acceptAttr = ALLOWED_IMAGE_MIME_TYPES.join(',');

  return (
    <section
      aria-labelledby={titleId}
      aria-busy={isBusy}
      onKeyDown={handleKeyDown}
      className={`glass-panel rounded-2xl p-5 sm:p-6 ${className}`}
    >
      <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
        {/* Large Avatar Preview */}
        <div className="flex flex-col items-center gap-2 sm:items-start">
          <div className="relative">
            <AvatarImage
              src={shownSrc}
              displayName={displayName}
              alt={
                previewUrl
                  ? 'Selected profile picture preview (not saved yet)'
                  : displayName?.trim()
                    ? `${displayName.trim()} profile picture`
                    : 'Current profile picture'
              }
              size="2xl"
              variant={avatarVariant}
              allowBlobPreview={Boolean(previewUrl)}
              className={
                previewUrl
                  ? 'ring-2 ring-[var(--primary)] ring-offset-2 ring-offset-[var(--surface)]'
                  : 'ring-1 ring-[var(--glass-border)]'
              }
            />
            {isBusy && (
              <div
                aria-hidden="true"
                className={`absolute inset-0 flex items-center justify-center bg-black/55 backdrop-blur-[2px] ${
                  avatarVariant === 'circle'
                    ? 'rounded-full'
                    : avatarVariant === 'square'
                      ? 'rounded-lg'
                      : 'rounded-2xl'
                }`}
              >
                <Loader2 className="h-7 w-7 animate-spin text-[var(--secondary)]" />
              </div>
            )}
          </div>

          {previewUrl ? (
            <span className="text-[11px] font-semibold tracking-wide text-[var(--secondary)] uppercase">
              Preview — Not saved
            </span>
          ) : hasCurrentAvatar ? (
            <span className="text-[11px] text-[var(--text-secondary)]">
              {isOwnedCloudinaryAvatar ? 'Uploaded avatar' : 'Linked account avatar'}
            </span>
          ) : (
            <span className="text-[11px] text-[var(--text-secondary)]">Default fallback</span>
          )}
        </div>

        {/* Details & Controls */}
        <div className="min-w-0 flex-1 space-y-4">
          <div>
            <h2 id={titleId} className="text-base font-bold text-[var(--text-main)]">
              {title}
            </h2>
            <p id={helpId} className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              {description} Minimum {MIN_AVATAR_PX}×{MIN_AVATAR_PX} px suggested for crisp display.
            </p>
          </div>

          <input
            ref={fileInputRef}
            id={inputId}
            type="file"
            accept={acceptAttr}
            disabled={controlsDisabled || !uploadsConfigured}
            onChange={handleFileChange}
            aria-describedby={helpId}
            className="sr-only"
          />

          {/* Selected file summary */}
          {selectedFile && (
            <div className="rounded-xl border border-[var(--primary)]/35 bg-[var(--primary)]/10 px-3.5 py-2.5 text-xs text-[var(--text-main)]">
              <p className="truncate font-semibold">{selectedFile.name}</p>
              <p className="mt-0.5 text-[var(--text-secondary)]">
                {formatByteSize(selectedFile.size)}
                {dimensions ? ` · ${dimensions.width}×${dimensions.height} px` : ''}
              </p>
            </div>
          )}

          {/* Soft dimension / aspect warnings */}
          {warnings.length > 0 && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-start gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--gold)]" aria-hidden="true" />
              <ul className="space-y-1">
                {warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Unavailable backend notice */}
          {!workerConfig.configured && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-start gap-2 rounded-xl border border-[var(--primary)]/30 bg-[var(--surface-elevated)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--secondary)]" aria-hidden="true" />
              <span>
                {workerConfig.reason} Your existing profile picture remains safe and active.
              </span>
            </div>
          )}

          {/* Inline remove confirmation (never uses window.confirm) */}
          {confirmingRemove && (
            <div
              role="region"
              aria-label="Confirm profile picture removal"
              className="space-y-3 rounded-xl border border-red-500/35 bg-red-500/10 p-3.5"
            >
              <p className="text-xs font-medium text-red-100">
                Remove your current profile picture and revert to initials?
                {!isOwnedCloudinaryAvatar &&
                  hasCurrentAvatar &&
                  ' Your external Google account photo will not be deleted.'}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  disabled={controlsDisabled}
                  onClick={handleConfirmRemove}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[var(--danger)] px-4 text-xs font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span>Confirm Remove</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setConfirmingRemove(false)}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-4 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] disabled:opacity-50"
                >
                  <span>Cancel</span>
                </button>
              </div>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap">
            {selectedFile ? (
              <>
                <button
                  type="button"
                  disabled={controlsDisabled || !uploadsConfigured}
                  onClick={handleUploadConfirm}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-5 text-sm font-semibold text-white shadow-[0_0_20px_rgba(108,92,231,0.35)] transition hover:bg-[var(--primary-dark)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>{isBusy ? PICKER_STAGE_LABELS[stage] : 'Save Picture'}</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleCancelSelection}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-4 text-sm font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  <span>Cancel</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={controlsDisabled || !uploadsConfigured}
                onClick={handleOpenFilePicker}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-5 text-sm font-semibold text-white shadow-[0_0_20px_rgba(108,92,231,0.35)] transition hover:bg-[var(--primary-dark)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ImagePlus className="h-4 w-4" aria-hidden="true" />
                <span>{hasCurrentAvatar ? 'Replace Picture' : 'Choose Picture'}</span>
              </button>
            )}

            {hasCurrentAvatar && !confirmingRemove && !selectedFile && (
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => {
                  setErrorMessage(null);
                  setCleanupWarning(null);
                  setConfirmingRemove(true);
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-4 text-sm font-semibold text-[var(--text-secondary)] transition hover:border-red-400/60 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                <span>Remove</span>
              </button>
            )}
          </div>

          {/* Accessible status / error feedback */}
          {stage !== 'idle' && (
            <div
              role={stage === 'error' ? 'alert' : 'status'}
              aria-live={stage === 'error' ? 'assertive' : 'polite'}
              className={`flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-xs ${
                stage === 'error'
                  ? 'border border-red-500/35 bg-red-500/10 text-red-200'
                  : stage === 'success'
                    ? 'border border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                    : 'border border-[var(--glass-border)] bg-[var(--surface-elevated)] text-[var(--text-main)]'
              }`}
            >
              {stage === 'error' ? (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]" aria-hidden="true" />
              ) : stage === 'success' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--success)]" aria-hidden="true" />
              ) : stage === 'ready' ? (
                <ImagePlus className="mt-0.5 h-4 w-4 shrink-0 text-[var(--secondary)]" aria-hidden="true" />
              ) : (
                <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[var(--secondary)]" aria-hidden="true" />
              )}
              <span>{statusText}</span>
            </div>
          )}

          {cleanupWarning && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--gold)]" aria-hidden="true" />
              <span>{cleanupWarning}</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
