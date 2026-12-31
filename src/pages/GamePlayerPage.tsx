import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Clock,
  Flag,
  Gamepad2,
  Info,
  Loader2,
  Maximize,
  Minimize,
  RotateCw,
  ShieldCheck,
  Smartphone,
  Star,
  X,
} from 'lucide-react';
import { useAuth } from '../app/providers/AuthProvider';
import { useToast } from '../app/providers/ToastProvider';
import { getGameBySlug, getStatusLabel, SLAYER_CATALOG } from '../data/catalog';
import { useFavorites } from '../hooks/useFavorites';
import { createAccountOperationGuard } from '../lib/auth/accountOperationGuard';
import { submitModerationReport } from '../services/community/communityService';
import { validateInboundGameMessage } from '../services/games/gameBridge';
import { buildGameIframeSandbox, validateGameLaunchUrl } from '../services/games/launchValidator';
import { recordGamePlay } from '../services/player/playerService';
import type { ReportReason } from '../types/community';

const LOAD_TIMEOUT_MS = 15_000;

export function GamePlayerPage() {
  const { slug = '' } = useParams<{ slug: string }>();
  const { user, authReady } = useAuth();
  const { isFavorite, toggleFavorite } = useFavorites();
  const { showToast } = useToast();

  const containerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [iframeKey, setIframeKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<'idle' | 'ready' | 'error'>('idle');
  const [showInfo, setShowInfo] = useState(false);
  const uid = user?.uid ?? null;
  const reportScopeKey = `${slug}:${uid ?? 'anonymous'}`;

  const [reportScope, setReportScope] = useState(reportScopeKey);
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportReason, setReportReason] = useState<ReportReason>('broken_build');
  const [reportText, setReportText] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);

  const reportGuardRef = useRef<ReturnType<typeof createAccountOperationGuard> | null>(null);
  if (!reportGuardRef.current) {
    reportGuardRef.current = createAccountOperationGuard(reportScopeKey);
  }

  useEffect(() => {
    const guard = reportGuardRef.current!;
    guard.activate();
    return () => {
      guard.dispose();
    };
  }, []);

  useEffect(() => {
    const guard = reportGuardRef.current!;
    guard.activate();
    if (guard.setScope(reportScopeKey) || reportScope !== reportScopeKey) {
      setReportScope(reportScopeKey);
      setShowReportModal(false);
      setReportReason('broken_build');
      setReportText('');
      setSubmittingReport(false);
    }
  }, [reportScope, reportScopeKey]);

  const isReportScopeSynced = reportScope === reportScopeKey;
  const visibleShowReportModal = isReportScopeSynced && showReportModal;
  const visibleReportReason: ReportReason = isReportScopeSynced ? reportReason : 'broken_build';
  const visibleReportText = isReportScopeSynced ? reportText : '';
  const visibleSubmittingReport = isReportScopeSynced ? submittingReport : false;

  const game = getGameBySlug(slug, SLAYER_CATALOG);
  const launchCheck = game
    ? validateGameLaunchUrl(game.launchUrl)
    : { allowed: false, origin: null, reason: 'Game not found.' };
  const canEmbed = Boolean(game && game.status === 'published' && launchCheck.allowed);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!canEmbed) {
      return undefined;
    }
    setLoading(true);
    setLoadTimedOut(false);
    setBridgeStatus('idle');
    const timer = window.setTimeout(() => {
      setLoadTimedOut(true);
      setLoading(false);
    }, LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [canEmbed, iframeKey, slug]);

  useEffect(() => {
    if (!canEmbed || !game || !launchCheck.origin) {
      return undefined;
    }
    const expectedOrigin = launchCheck.origin;
    const handleMessage = (event: MessageEvent) => {
      const result = validateInboundGameMessage({
        origin: event.origin,
        expectedOrigin,
        source: event.source,
        expectedWindow: iframeRef.current?.contentWindow ?? null,
        expectedGameId: game.id,
        data: event.data,
        capabilities: {},
      });
      if (!result.ok) {
        return;
      }
      if (result.message.type === 'GAME_READY') {
        setBridgeStatus('ready');
        setLoading(false);
        setLoadTimedOut(false);
      } else if (result.message.type === 'GAME_ERROR') {
        setBridgeStatus('error');
        showToast('The embedded game reported an error.', 'error', 'Game Error');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [canEmbed, game, launchCheck.origin, showToast]);

  useEffect(() => {
    if (!visibleShowReportModal) {
      return undefined;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowReportModal(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visibleShowReportModal]);

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      showToast('Fullscreen is not supported in this browser context.', 'info');
    }
  };

  const handleRetry = () => {
    setIframeKey((k) => k + 1);
  };

  const handleSubmitReport = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!game || !isReportScopeSynced || !visibleReportText.trim()) {
      return;
    }
    if (!uid) {
      showToast('Please sign in to submit an issue report.', 'info', 'Sign In Required');
      return;
    }
    const guard = reportGuardRef.current!;
    const opToken = guard.capture();
    const submittedReason = visibleReportReason;
    const submittedText = visibleReportText.trim();
    setSubmittingReport(true);
    try {
      await submitModerationReport({
        reporterId: uid,
        targetType: 'game',
        targetId: game.id,
        reason: submittedReason,
        details: submittedText,
      });
      if (!guard.isCurrent(opToken)) {
        return;
      }
      setReportText('');
      setReportReason('broken_build');
      setShowReportModal(false);
      showToast(
        'Your report has been queued for Slayer Studios moderation.',
        'success',
        'Report Submitted',
      );
    } catch {
      if (!guard.isCurrent(opToken)) {
        return;
      }
      showToast('Could not submit your report right now. Please try again.', 'error');
    } finally {
      if (guard.isCurrent(opToken)) {
        setSubmittingReport(false);
      }
    }
  };

  if (!game) {
    return (
      <section className="mx-auto max-w-2xl px-4 py-20 text-center sm:px-6">
        <div className="glass-panel rounded-3xl p-10">
          <Gamepad2 className="mx-auto h-12 w-12 text-[var(--accent)]" aria-hidden="true" />
          <h1 className="mt-4 text-2xl font-black text-[var(--text-main)]">Game Not Found</h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            No approved Slayer Studios game matches &ldquo;{slug}&rdquo;.
          </p>
          <Link
            to="/explore"
            className="btn-gradient mt-6 inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to Explore
          </Link>
        </div>
      </section>
    );
  }

  const favorite = isFavorite(game.id);

  return (
    <section className="mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-6 lg:px-8">
      <div
        ref={containerRef}
        className={`glass-panel flex flex-col overflow-hidden rounded-3xl shadow-[var(--shadow-lg)] ${
          isFullscreen ? 'h-screen w-screen rounded-none' : 'min-h-[72vh]'
        }`}
      >
        {/* Player Top Toolbar */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--glass-border)] bg-[var(--surface)]/95 px-4 py-3 backdrop-blur-xl sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              to={`/games/${game.slug}`}
              aria-label={`Back to ${game.title} details`}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </Link>
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold text-[var(--text-main)] sm:text-lg">
                {game.title}
              </h1>
              <p className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                <span>{game.categories[0] ?? 'Game'}</span>
                <span>&middot;</span>
                <span>{getStatusLabel(game.status)}</span>
                {bridgeStatus === 'ready' && (
                  <>
                    <span>&middot;</span>
                    <span className="text-[#2ed573]">Bridge Ready</span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              aria-pressed={favorite}
              aria-label={favorite ? 'Remove from favorites' : 'Add to favorites'}
              title={favorite ? 'Remove from favorites' : 'Add to favorites'}
              onClick={() => toggleFavorite(game.id, game.title)}
              className={`flex h-9 w-9 items-center justify-center rounded-xl border transition ${
                favorite
                  ? 'border-[var(--gold)] bg-[var(--gold)]/15 text-[var(--gold)]'
                  : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-main)] hover:border-[var(--gold)] hover:text-[var(--gold)]'
              }`}
            >
              <Star className={`h-4 w-4 ${favorite ? 'fill-current' : ''}`} aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-pressed={showInfo}
              aria-label="Toggle game information"
              title="Game info"
              onClick={() => setShowInfo((prev) => !prev)}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <Info className="h-4 w-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-label="Report an issue"
              title="Report an issue"
              onClick={() => setShowReportModal(true)}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-main)] transition hover:border-[var(--pink)] hover:text-[var(--pink)]"
            >
              <Flag className="h-4 w-4" aria-hidden="true" />
            </button>

            {canEmbed && (
              <>
                <button
                  type="button"
                  aria-label="Reload game"
                  title="Reload game"
                  onClick={handleRetry}
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  <RotateCw className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                  title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                  onClick={handleToggleFullscreen}
                  className="btn-gradient flex h-9 w-9 items-center justify-center rounded-xl transition"
                >
                  {isFullscreen ? (
                    <Minimize className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Maximize className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </>
            )}
          </div>
        </header>

        {/* Mobile Orientation Guidance */}
        <div className="flex items-center gap-2 border-b border-[var(--glass-border)] bg-[var(--surface-elevated)] px-4 py-2 text-xs text-[var(--text-secondary)] sm:hidden">
          <Smartphone className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span>Tip: rotate your device to landscape or use fullscreen for wider controls.</span>
        </div>

        {/* Main Viewport */}
        <div className="relative flex flex-1 flex-col bg-[var(--bg)]">
          {canEmbed && game.launchUrl ? (
            <>
              {loading && (
                <div
                  role="status"
                  aria-live="polite"
                  className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[var(--bg)]/90 p-6 text-center"
                >
                  <Loader2 className="h-9 w-9 animate-spin text-[var(--accent)]" aria-hidden="true" />
                  <p className="text-sm font-medium text-[var(--text-main)]">
                    Loading {game.title}&hellip;
                  </p>
                </div>
              )}

              {loadTimedOut && (
                <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-[var(--bg)]/95 p-6 text-center">
                  <AlertTriangle className="h-10 w-10 text-[var(--gold)]" aria-hidden="true" />
                  <h2 className="text-lg font-bold text-[var(--text-main)]">
                    Taking longer than expected
                  </h2>
                  <p className="max-w-md text-sm text-[var(--text-secondary)]">
                    Check your connection or retry loading the approved game frame.
                  </p>
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="btn-gradient inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold"
                  >
                    <RotateCw className="h-4 w-4" aria-hidden="true" />
                    Retry
                  </button>
                </div>
              )}

              {/* Omit allow-same-origin by default. Future isolated cross-origin games requiring
                  origin-scoped localStorage/IndexedDB must opt in explicitly after review.
                  Note: client-side launch URL validation cannot prevent HTTP server redirects;
                  game origins must enforce strict _headers/CSP server-side. */}
              <iframe
                key={iframeKey}
                ref={iframeRef}
                src={game.launchUrl}
                title={`${game.title} game player`}
                sandbox={buildGameIframeSandbox()}
                referrerPolicy="no-referrer"
                allow="fullscreen"
                onLoad={() => {
                  setLoading(false);
                  setLoadTimedOut(false);
                  if (authReady && user?.emailVerified) {
                    void recordGamePlay(user.uid, game.id).catch(() => {
                      // Non-blocking history recording; gameplay stays uninterrupted.
                    });
                  }
                }}
                onError={() => {
                  setLoading(false);
                  setLoadTimedOut(true);
                }}
                className="h-full min-h-[58vh] w-full flex-1 border-0"
              />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center sm:p-12">
              <div
                className="mb-6 flex h-20 w-20 items-center justify-center rounded-3xl text-white shadow-[var(--shadow)]"
                style={{ background: game.accentGradient }}
              >
                <Clock className="h-9 w-9" aria-hidden="true" />
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/15 px-3.5 py-1 text-xs font-semibold text-[var(--accent)]">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Allowlist Protected Player
              </span>
              <h2 className="mt-4 text-2xl font-black text-[var(--text-main)]">
                Build Not Connected Yet
              </h2>
              <p className="mt-2 max-w-lg text-sm leading-relaxed text-[var(--text-secondary)]">
                {launchCheck.reason ??
                  'This title is awaiting an approved Slayer Studios HTTPS build URL.'}{' '}
                For your security, Slayer Arcade never embeds unapproved third-party URLs.
              </p>
              <div className="mt-7 flex flex-wrap justify-center gap-3">
                <Link
                  to={`/games/${game.slug}`}
                  className="btn-gradient inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  Back to Game Details
                </Link>
                <Link
                  to="/explore"
                  className="glass-panel inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)]"
                >
                  Explore Catalog
                </Link>
              </div>
            </div>
          )}

          {/* Optional Slide-Down Info Panel */}
          {showInfo && (
            <div className="border-t border-[var(--glass-border)] bg-[var(--surface)]/95 p-5 text-sm backdrop-blur-xl">
              <div className="flex items-start justify-between gap-4">
                <div className="max-w-3xl">
                  <h2 className="font-bold text-[var(--text-main)]">About {game.title}</h2>
                  <p className="mt-1.5 text-[var(--text-secondary)]">{game.description}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowInfo(false)}
                  aria-label="Close game info"
                  className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-main)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Report Issue Modal */}
      {visibleShowReportModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="report-issue-heading"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setShowReportModal(false);
            }
          }}
        >
          <div className="glass-panel w-full max-w-md rounded-3xl bg-[var(--surface)] p-6 shadow-[var(--shadow-lg)]">
            <div className="flex items-center justify-between">
              <h2 id="report-issue-heading" className="text-lg font-bold text-[var(--text-main)]">
                Report an Issue
              </h2>
              <button
                type="button"
                onClick={() => setShowReportModal(false)}
                aria-label="Close report dialog"
                className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-main)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-2 text-xs text-[var(--text-secondary)]">
              {user
                ? <>Describe what went wrong with <strong>{game.title}</strong>. Reports are sent to Slayer Studios moderation.</>
                : 'Sign in with Google to submit a verified issue report.'}
            </p>
            <form onSubmit={handleSubmitReport} className="mt-4 space-y-4">
              <div>
                <label htmlFor="report-reason" className="block text-xs font-semibold text-[var(--text-main)]">
                  Reason
                </label>
                <select
                  id="report-reason"
                  value={visibleReportReason}
                  onChange={(event) => setReportReason(event.target.value as ReportReason)}
                  className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-3 py-2 text-sm text-[var(--text-main)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="broken_build">Broken build or bug</option>
                  <option value="inappropriate">Inappropriate content</option>
                  <option value="cheating">Cheating or exploit</option>
                  <option value="spam">Spam or misleading</option>
                  <option value="other">Other issue</option>
                </select>
              </div>
              <div>
                <label htmlFor="report-details" className="sr-only">
                  Issue details
                </label>
                <textarea
                  id="report-details"
                  rows={4}
                  required
                  maxLength={1000}
                  value={visibleReportText}
                  onChange={(event) => setReportText(event.target.value)}
                  placeholder="Example: controls unresponsive on mobile landscape..."
                  className="w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] p-3 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowReportModal(false)}
                  className="rounded-xl border border-[var(--glass-border)] px-4 py-2 text-sm font-medium text-[var(--text-main)] hover:bg-[var(--glass-bg)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={visibleSubmittingReport || !uid}
                  className="btn-gradient inline-flex items-center gap-2 rounded-xl px-5 py-2 text-sm font-semibold disabled:opacity-60"
                >
                  {visibleSubmittingReport && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  Submit Report
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
