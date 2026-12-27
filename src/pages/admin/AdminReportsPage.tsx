import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import {
  deleteAdminReport,
  fetchAdminGameReviews,
  fetchAdminGames,
  fetchAdminReports,
  updateAdminReportStatus,
  updateAdminReviewStatus,
} from '../../services/admin/adminService';
import type {
  GameReviewRecord,
  ModerationReportRecord,
  ReportStatus,
  ReviewStatus,
} from '../../types/community';
import type { GameRecord } from '../../types/game';

export function AdminReportsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [reports, setReports] = useState<ModerationReportRecord[]>([]);
  const [games, setGames] = useState<GameRecord[]>([]);
  const [selectedGameId, setSelectedGameId] = useState('');
  const [reviews, setReviews] = useState<GameReviewRecord[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [repRows, gameRows] = await Promise.all([fetchAdminReports(), fetchAdminGames()]);
      setReports(repRows);
      setGames(gameRows);
      if (gameRows[0] && !selectedGameId) {
        setSelectedGameId(gameRows[0].id);
      }
    } catch {
      setError('Could not load moderation queue.');
    } finally {
      setLoading(false);
    }
  }, [selectedGameId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selectedGameId) {
      setReviews([]);
      return;
    }
    let active = true;
    void fetchAdminGameReviews(selectedGameId)
      .then((rows) => {
        if (active) setReviews(rows);
      })
      .catch(() => {
        if (active) setReviews([]);
      });
    return () => {
      active = false;
    };
  }, [selectedGameId]);

  const handleReportStatus = async (report: ModerationReportRecord, status: ReportStatus) => {
    if (!user) return;
    try {
      await updateAdminReportStatus(user.uid, report.id, status, notes[report.id] ?? report.resolutionNote ?? null);
      showToast(`Report marked ${status}.`, 'success');
      await load();
    } catch {
      setError('Could not update report status.');
    }
  };

  const handleDeleteReport = async (reportId: string) => {
    if (!user) return;
    try {
      await deleteAdminReport(user.uid, reportId);
      showToast('Report deleted.', 'info');
      setConfirmDeleteId(null);
      await load();
    } catch {
      setError('Could not delete report.');
    }
  };

  const handleReviewStatus = async (review: GameReviewRecord, status: ReviewStatus) => {
    if (!user) return;
    try {
      await updateAdminReviewStatus(user.uid, review.gameId, review.userId, status);
      showToast(`Review set to ${status}.`, 'success');
      setReviews(await fetchAdminGameReviews(review.gameId));
    } catch {
      setError('Could not update review status.');
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      <div>
        <AdminSectionHeader
          title="Reports & Reviews"
          description="Resolve player-submitted moderation reports and moderate game review visibility. All actions are audit-logged."
          onRefresh={() => void load()}
          refreshing={loading}
        />

        {error && (
          <div role="alert" className="mb-4 rounded-xl border border-red-400/40 bg-red-500/10 p-3 text-sm text-red-200">
            {error}
          </div>
        )}

        <h2 className="mb-3 text-base font-bold text-[var(--text-main)]">Moderation Reports ({reports.length})</h2>
        {reports.length === 0 && !loading ? (
          <div className="glass-panel rounded-2xl p-6 text-sm text-[var(--text-secondary)]">
            No moderation reports submitted yet.
          </div>
        ) : (
          <div className="space-y-3">
            {reports.map((report) => (
              <div key={report.id} className="glass-panel rounded-2xl p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2 py-0.5 font-semibold">
                        {report.status}
                      </span>
                      <span className="text-[var(--text-secondary)]">
                        {report.targetType}: <code>{report.targetId}</code> · {report.reason}
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-[var(--text-main)]">{report.details}</p>
                    <p className="mt-1 font-mono text-[11px] text-[var(--text-secondary)]">
                      Reporter: {report.reporterId}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {confirmDeleteId === report.id ? (
                      <>
                        <button type="button" onClick={() => void handleDeleteReport(report.id)} className="rounded-lg bg-red-600 px-2 py-1 text-xs font-semibold text-white">
                          Confirm
                        </button>
                        <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded-lg border border-[var(--glass-border)] px-2 py-1 text-xs">
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(report.id)}
                        aria-label={`Delete report ${report.id}`}
                        className="rounded-lg border border-[var(--glass-border)] p-1.5 text-[var(--text-secondary)] hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    value={notes[report.id] ?? report.resolutionNote ?? ''}
                    onChange={(e) => setNotes((prev) => ({ ...prev, [report.id]: e.target.value }))}
                    placeholder="Optional resolution note..."
                    className="flex-1 rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--text-main)]"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {(['open', 'reviewing', 'resolved', 'dismissed'] as const).map((status) => (
                      <button
                        key={status}
                        type="button"
                        onClick={() => void handleReportStatus(report, status)}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${
                          report.status === status
                            ? 'border-[var(--accent)] bg-[var(--glass-bg-hover)] text-[var(--accent)]'
                            : 'border-[var(--glass-border)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                        }`}
                      >
                        {status}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-[var(--text-main)]">Game Review Moderation</h2>
          <select
            value={selectedGameId}
            onChange={(e) => setSelectedGameId(e.target.value)}
            aria-label="Select game to moderate reviews"
            className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--text-main)]"
          >
            {games.length === 0 && <option value="">No games in Firestore</option>}
            {games.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title}
              </option>
            ))}
          </select>
        </div>
        {reviews.length === 0 ? (
          <div className="glass-panel rounded-2xl p-6 text-sm text-[var(--text-secondary)]">
            No reviews found for the selected game.
          </div>
        ) : (
          <div className="space-y-3">
            {reviews.map((review) => (
              <div key={review.userId} className="glass-panel flex flex-wrap items-start justify-between gap-4 rounded-2xl p-4">
                <div>
                  <p className="text-sm font-semibold text-[var(--text-main)]">
                    {review.authorName} · {review.rating}/5 ·{' '}
                    <span className="text-xs text-[var(--accent)]">{review.status}</span>
                  </p>
                  {review.title && <p className="mt-1 text-xs font-semibold">{review.title}</p>}
                  <p className="mt-1 text-sm text-[var(--text-secondary)]">{review.body}</p>
                </div>
                <div className="flex gap-1.5">
                  {(['published', 'hidden', 'removed'] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      onClick={() => void handleReviewStatus(review, status)}
                      className={`rounded-lg border px-2.5 py-1 text-xs ${
                        review.status === status
                          ? 'border-[var(--accent)] text-[var(--accent)]'
                          : 'border-[var(--glass-border)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {status}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
