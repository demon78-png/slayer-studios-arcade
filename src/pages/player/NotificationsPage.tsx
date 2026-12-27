import { useEffect, useMemo, useState } from 'react';
import { Bell, CheckCheck, Loader2, Trash2 } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import {
  deleteUserNotification,
  fetchUserNotifications,
  markNotificationRead,
} from '../../services/player/playerService';
import type { NotificationRecord } from '../../types/auth';

type FilterMode = 'all' | 'unread';

function formatDate(record: NotificationRecord): string {
  const ts = record.createdAt;
  if (!ts || typeof ts.toDate !== 'function') return '';
  return ts.toDate().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function NotificationsPage() {
  const { user, authReady } = useAuth();
  const { showToast } = useToast();

  const uid = user?.uid ?? null;
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  useEffect(() => {
    if (!authReady || !uid) return;
    let active = true;
    setLoading(true);
    fetchUserNotifications(uid)
      .then((rows) => {
        if (active) setItems(rows);
      })
      .catch(() => {
        if (active) showToast('Could not load notifications.', 'error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authReady, showToast, uid]);

  const unreadCount = useMemo(() => items.filter((n) => !n.read).length, [items]);
  const visible = useMemo(
    () => (filter === 'unread' ? items.filter((n) => !n.read) : items),
    [filter, items],
  );

  const handleToggleRead = async (record: NotificationRecord) => {
    if (!uid) return;
    setBusyId(record.id);
    try {
      await markNotificationRead(uid, record.id, !record.read);
      setItems((prev) =>
        prev.map((item) => (item.id === record.id ? { ...item, read: !record.read } : item)),
      );
    } catch {
      showToast('Could not update notification.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    if (!uid || unreadCount === 0) return;
    setMarkingAll(true);
    const unread = items.filter((n) => !n.read);
    try {
      await Promise.all(unread.map((n) => markNotificationRead(uid, n.id, true)));
      setItems((prev) => prev.map((item) => ({ ...item, read: true })));
      showToast('All notifications marked as read.', 'success');
    } catch {
      showToast('Could not mark all notifications as read.', 'error');
    } finally {
      setMarkingAll(false);
    }
  };

  const handleDelete = async (record: NotificationRecord) => {
    if (!uid) return;
    setBusyId(record.id);
    try {
      await deleteUserNotification(uid, record.id);
      setItems((prev) => prev.filter((item) => item.id !== record.id));
      showToast('Notification deleted.', 'info');
    } catch {
      showToast('Could not delete notification.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-black text-[var(--text-main)] sm:text-3xl">
            <Bell className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />
            <span>Notifications</span>
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Official Slayer Studios alerts for releases, achievements, challenges, and moderation.
          </p>
        </div>

        {unreadCount > 0 && (
          <button
            type="button"
            disabled={markingAll}
            onClick={handleMarkAllRead}
            className="glass-panel inline-flex items-center gap-2 self-start rounded-full px-4 py-2 text-xs font-semibold text-[var(--text-main)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50 sm:self-auto"
          >
            <CheckCheck className="h-4 w-4" aria-hidden="true" />
            Mark all read ({unreadCount})
          </button>
        )}
      </div>

      <div className="flex gap-2">
        {(['all', 'unread'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            aria-pressed={filter === mode}
            onClick={() => setFilter(mode)}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold capitalize transition ${
              filter === mode
                ? 'btn-gradient'
                : 'border border-[var(--glass-border)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-main)]'
            }`}
          >
            {mode === 'unread' ? `Unread (${unreadCount})` : `All (${items.length})`}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="glass-panel flex items-center justify-center rounded-2xl p-12">
          <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" aria-label="Loading notifications" />
        </div>
      ) : visible.length > 0 ? (
        <div className="space-y-3">
          {visible.map((record) => (
            <article
              key={record.id}
              className={`glass-panel flex flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-start sm:justify-between ${
                record.read ? 'opacity-80' : 'border border-[var(--accent)]/40'
              }`}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {!record.read && (
                    <span
                      aria-label="Unread"
                      className="h-2 w-2 rounded-full bg-[var(--accent)]"
                    />
                  )}
                  <h2 className="text-sm font-bold text-[var(--text-main)]">{record.title}</h2>
                  <span className="rounded-md bg-[var(--glass-bg)] px-2 py-0.5 text-[10px] font-semibold tracking-wider text-[var(--accent)] uppercase">
                    {record.type}
                  </span>
                </div>
                <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{record.body}</p>
                {formatDate(record) && (
                  <p className="mt-2 text-xs text-[var(--text-secondary)]/80">{formatDate(record)}</p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={busyId === record.id}
                  onClick={() => handleToggleRead(record)}
                  className="rounded-xl border border-[var(--glass-border)] px-3 py-1.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50"
                >
                  {record.read ? 'Mark unread' : 'Mark read'}
                </button>
                <button
                  type="button"
                  disabled={busyId === record.id}
                  aria-label={`Delete notification ${record.title}`}
                  onClick={() => handleDelete(record)}
                  className="flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--glass-border)] text-[var(--text-secondary)] transition hover:border-red-400 hover:text-red-400 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="glass-panel rounded-3xl p-10 text-center">
          <Bell className="mx-auto h-10 w-10 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="mt-3 text-lg font-bold text-[var(--text-main)]">
            {filter === 'unread' ? 'All caught up' : 'No notifications yet'}
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-[var(--text-secondary)]">
            Notifications are issued only by Slayer Studios staff and verified platform events.
          </p>
        </div>
      )}
    </div>
  );
}
