import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Flag,
  Loader2,
  MessageSquare,
  Star,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { gameReviewWriteSchema } from '../../lib/firebase/validation';
import {
  computeRatingSummary,
  sortReviews,
  type ReviewSortMode,
} from '../../services/community/communityEngine';
import {
  deleteGameReview,
  fetchGameReviews,
  fetchMyGameReview,
  saveGameReview,
  submitModerationReport,
} from '../../services/community/communityService';
import type { GameReviewRecord } from '../../types/community';

interface GameReviewsSectionProps {
  gameId: string;
  gameTitle: string;
}

function formatDate(ts: { toDate?: () => Date } | null | undefined): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Recent';
  try {
    return ts.toDate().toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return 'Recent';
  }
}

export function GameReviewsSection({ gameId, gameTitle }: GameReviewsSectionProps) {
  const { user, profile, authReady } = useAuth();
  const { showToast } = useToast();
  const location = useLocation();
  const uid = user?.uid ?? null;

  const [reviews, setReviews] = useState<GameReviewRecord[]>([]);
  const [myReview, setMyReview] = useState<GameReviewRecord | null>(null);
  const [sortMode, setSortMode] = useState<ReviewSortMode>('newest');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [rating, setRating] = useState(5);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [reportingUserId, setReportingUserId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);

    const loads: Promise<unknown>[] = [fetchGameReviews(gameId)];
    if (authReady && uid) {
      loads.push(fetchMyGameReview(gameId, uid));
    }

    Promise.all(loads)
      .then((results) => {
        if (!active) return;
        const publicRows = results[0] as GameReviewRecord[];
        setReviews(publicRows);
        const own = (results[1] as GameReviewRecord | null | undefined) ?? null;
        setMyReview(own);
        if (own) {
          setRating(own.rating);
          setTitle(own.title ?? '');
          setBody(own.body);
        } else {
          setRating(5);
          setTitle('');
          setBody('');
        }
      })
      .catch(() => {
        if (!active) return;
        setLoadError('Reviews could not be loaded right now.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [authReady, gameId, uid]);

  const summary = useMemo(() => computeRatingSummary(reviews), [reviews]);
  const sortedReviews = useMemo(() => sortReviews(reviews, sortMode), [reviews, sortMode]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!uid) return;
    setFormError(null);

    const authorName =
      profile?.displayName ?? user?.displayName ?? user?.email?.split('@')[0] ?? 'Slayer Player';

    const parsed = gameReviewWriteSchema.safeParse({
      userId: uid,
      gameId,
      authorName,
      rating,
      title: title.trim() || null,
      body: body.trim(),
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Please check your review fields.');
      return;
    }

    setSaving(true);
    try {
      await saveGameReview({
        gameId,
        userId: uid,
        authorName,
        rating: parsed.data.rating,
        title: parsed.data.title ?? null,
        body: parsed.data.body,
        isUpdate: Boolean(myReview),
      });
      const [freshPublic, freshOwn] = await Promise.all([
        fetchGameReviews(gameId),
        fetchMyGameReview(gameId, uid),
      ]);
      setReviews(freshPublic);
      setMyReview(freshOwn);
      showToast(
        myReview ? 'Your review has been updated.' : 'Thanks for sharing your review!',
        'success',
        myReview ? 'Review Updated' : 'Review Published',
      );
    } catch {
      setFormError('Could not save your review right now. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!uid || !myReview) return;
    setDeleting(true);
    try {
      await deleteGameReview(gameId, uid);
      const freshPublic = await fetchGameReviews(gameId);
      setReviews(freshPublic);
      setMyReview(null);
      setRating(5);
      setTitle('');
      setBody('');
      showToast('Your review was deleted.', 'info', 'Review Deleted');
    } catch {
      showToast('Could not delete your review.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleReportReview = async (reviewAuthorId: string) => {
    if (!uid) {
      showToast('Please sign in to report a review.', 'info');
      return;
    }
    setReportingUserId(reviewAuthorId);
    try {
      await submitModerationReport({
        reporterId: uid,
        targetType: 'review',
        targetId: `${gameId}_${reviewAuthorId}`.slice(0, 128),
        reason: 'inappropriate',
        details: `Flagged review on ${gameTitle} by user ${reviewAuthorId}.`,
      });
      showToast('Review reported for moderation.', 'success', 'Report Submitted');
    } catch {
      showToast('Could not submit report right now.', 'error');
    } finally {
      setReportingUserId(null);
    }
  };

  const ownModerated = Boolean(myReview && myReview.status !== 'published');

  return (
    <section aria-label="Player reviews and ratings" className="mt-12 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-2xl font-bold text-[var(--text-main)]">
            <MessageSquare className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />
            <span>Ratings &amp; Reviews</span>
          </h2>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            One verified account review per title. Only real published reviews are counted.
          </p>
        </div>

        {sortedReviews.length > 1 && (
          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <span>Sort</span>
            <select
              value={sortMode}
              onChange={(event) => setSortMode(event.target.value as ReviewSortMode)}
              className="rounded-lg border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-main)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="newest">Newest</option>
              <option value="highest">Highest Rated</option>
              <option value="lowest">Lowest Rated</option>
            </select>
          </label>
        )}
      </div>

      {loadError && (
        <p
          role="status"
          className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
        >
          {loadError}
        </p>
      )}

      {/* Rating Summary + Review Form */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="glass-panel rounded-3xl p-6">
          <p className="text-xs font-bold tracking-wider text-[var(--text-secondary)] uppercase">
            Community Rating
          </p>
          {summary.average !== null ? (
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-4xl font-black text-[var(--text-main)]">
                {summary.average.toFixed(1)}
              </span>
              <span className="inline-flex items-center gap-1 text-sm font-semibold text-[var(--gold)]">
                <Star className="h-4 w-4 fill-current" aria-hidden="true" />
                / 5
              </span>
            </div>
          ) : (
            <p className="mt-3 text-lg font-bold text-[var(--text-main)]">No ratings yet</p>
          )}
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {summary.count} {summary.count === 1 ? 'published review' : 'published reviews'}
          </p>

          <div className="mt-5 space-y-2">
            {([5, 4, 3, 2, 1] as const).map((star) => {
              const count = summary.distribution[star];
              const pct = summary.count > 0 ? Math.round((count / summary.count) * 100) : 0;
              return (
                <div key={star} className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <span className="w-6 text-right font-semibold">{star}★</span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--surface-elevated)]">
                    <div
                      className="h-full rounded-full bg-[var(--gold)] transition-[width] duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="w-6 text-right">{count}</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="glass-panel rounded-3xl p-6 lg:col-span-2">
          {!uid ? (
            <div className="flex h-full flex-col items-start justify-center gap-3 py-4">
              <h3 className="text-lg font-bold text-[var(--text-main)]">Share your review</h3>
              <p className="text-sm text-[var(--text-secondary)]">
                Sign in with your Google account to rate <strong>{gameTitle}</strong> and help
                other players discover what stands out.
              </p>
              <Link
                to={`/login?redirect=${encodeURIComponent(`${location.pathname}${location.search}`)}`}
                className="btn-gradient rounded-full px-5 py-2.5 text-sm font-semibold"
              >
                Sign In to Review
              </Link>
            </div>
          ) : ownModerated ? (
            <div className="space-y-2 py-4">
              <h3 className="text-lg font-bold text-[var(--text-main)]">Review Under Moderation</h3>
              <p className="text-sm text-[var(--text-secondary)]">
                Your previous review for {gameTitle} was marked{' '}
                <strong>{myReview?.status}</strong> by a moderator and cannot be republished from
                the client.
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-bold text-[var(--text-main)]">
                  {myReview ? 'Edit Your Review' : `Rate ${gameTitle}`}
                </h3>
                <div className="flex items-center gap-1" role="radiogroup" aria-label="Star rating">
                  {[1, 2, 3, 4, 5].map((value) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={rating === value}
                      aria-label={`${value} star${value === 1 ? '' : 's'}`}
                      onClick={() => setRating(value)}
                      className="rounded-lg p-1 transition hover:scale-110"
                    >
                      <Star
                        className={`h-5 w-5 ${
                          value <= rating
                            ? 'fill-[var(--gold)] text-[var(--gold)]'
                            : 'text-[var(--text-secondary)]'
                        }`}
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                </div>
              </div>

              {formError && (
                <p
                  role="alert"
                  className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs text-red-200"
                >
                  {formError}
                </p>
              )}

              <div>
                <label htmlFor="review-title" className="block text-xs font-semibold text-[var(--text-main)]">
                  Headline (optional)
                </label>
                <input
                  id="review-title"
                  type="text"
                  maxLength={80}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Short summary of your experience"
                  className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-3.5 py-2 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="review-body" className="block text-xs font-semibold text-[var(--text-main)]">
                  Review
                </label>
                <textarea
                  id="review-body"
                  rows={3}
                  required
                  maxLength={1000}
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder="Share honest feedback about gameplay, controls, or performance..."
                  className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-3.5 py-2 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                {myReview ? (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={handleDelete}
                    className="inline-flex items-center gap-1.5 rounded-full border border-red-500/35 px-4 py-2 text-xs font-semibold text-red-300 transition hover:bg-red-500/10 disabled:opacity-50"
                  >
                    {deleting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    Delete Review
                  </button>
                ) : (
                  <span className="text-xs text-[var(--text-secondary)]">{body.length}/1000</span>
                )}

                <button
                  type="submit"
                  disabled={saving}
                  className="btn-gradient inline-flex items-center gap-2 rounded-full px-5 py-2 text-xs font-semibold disabled:opacity-60"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  {myReview ? 'Update Review' : 'Publish Review'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Review List */}
      {loading ? (
        <div className="glass-panel flex items-center justify-center rounded-2xl p-10">
          <Loader2
            className="h-6 w-6 animate-spin text-[var(--accent)]"
            aria-label="Loading reviews"
          />
        </div>
      ) : sortedReviews.length > 0 ? (
        <div className="space-y-4">
          {sortedReviews.map((review) => (
            <article key={review.userId} className="glass-panel rounded-2xl p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-[var(--text-main)]">
                      {review.authorName}
                    </span>
                    <span
                      className="inline-flex items-center gap-0.5 text-xs font-semibold text-[var(--gold)]"
                      aria-label={`${review.rating} out of 5 stars`}
                    >
                      <Star className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      {review.rating}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">
                    {formatDate(review.createdAt)}
                  </p>
                </div>

                {uid && uid !== review.userId && (
                  <button
                    type="button"
                    disabled={reportingUserId === review.userId}
                    onClick={() => handleReportReview(review.userId)}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--glass-border)] px-3 py-1 text-xs text-[var(--text-secondary)] transition hover:border-amber-500/40 hover:text-amber-300 disabled:opacity-50"
                  >
                    <Flag className="h-3 w-3" aria-hidden="true" />
                    Report
                  </button>
                )}
              </div>

              {review.title && (
                <h3 className="mt-3 text-sm font-bold text-[var(--text-main)]">{review.title}</h3>
              )}
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
                {review.body}
              </p>
            </article>
          ))}
        </div>
      ) : (
        <div className="glass-panel rounded-2xl p-6 text-sm text-[var(--text-secondary)]">
          No published reviews yet for {gameTitle}. Be the first player to leave honest feedback
          once signed in.
        </div>
      )}
    </section>
  );
}
