import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import { slugifyIdentifier } from '../../services/admin/adminMetrics';
import {
  deleteAdminAnnouncement,
  fetchAdminAnnouncements,
  saveAdminAnnouncement,
} from '../../services/admin/adminService';
import type { AnnouncementRecord, AnnouncementStatus } from '../../types/community';

export function AdminAnnouncementsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [items, setItems] = useState<AnnouncementRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<AnnouncementRecord | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [status, setStatus] = useState<AnnouncementStatus>('draft');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await fetchAdminAnnouncements());
    } catch {
      setError('Could not load announcements.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditingItem(null);
    setTitle('');
    setBody('');
    setStatus('draft');
    setFormOpen(true);
  };

  const openEdit = (item: AnnouncementRecord) => {
    setEditingItem(item);
    setTitle(item.title);
    setBody(item.body);
    setStatus(item.status);
    setFormOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSaving(true);
    setError(null);
    const id = editingItem?.id ?? `${slugifyIdentifier(title, 60) || 'post'}-${Date.now().toString(36)}`;
    try {
      await saveAdminAnnouncement(
        user.uid,
        {
          id,
          title: title.trim(),
          body: body.trim(),
          status,
          authorId: editingItem?.authorId ?? user.uid,
        },
        editingItem !== null,
      );
      showToast(editingItem ? 'Announcement updated.' : 'Announcement created.', 'success');
      setFormOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save announcement.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: AnnouncementRecord) => {
    if (!user) return;
    try {
      await deleteAdminAnnouncement(user.uid, item.id, item.title);
      showToast(`Deleted "${item.title}".`, 'info');
      setConfirmDeleteId(null);
      await load();
    } catch {
      setError('Could not delete announcement.');
    }
  };

  return (
    <div className="mx-auto max-w-5xl">
      <AdminSectionHeader
        title="Announcements"
        description="Draft, publish, or archive official Slayer Studios posts visible on /announcements."
        onRefresh={() => void load()}
        refreshing={loading}
        actions={
          <button
            type="button"
            onClick={openCreate}
            className="btn-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New Post
          </button>
        }
      />

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-red-400/40 bg-red-500/10 p-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {formOpen && (
        <form onSubmit={(e) => void handleSubmit(e)} className="glass-panel mb-6 space-y-4 rounded-2xl p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold">{editingItem ? 'Edit Announcement' : 'New Announcement'}</h2>
            <button type="button" onClick={() => setFormOpen(false)} aria-label="Close form">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <label className="block text-xs font-semibold text-[var(--text-secondary)]">
            Title
            <input required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
          </label>
          <label className="block text-xs font-semibold text-[var(--text-secondary)]">
            Body
            <textarea required rows={5} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
          </label>
          <label className="block max-w-xs text-xs font-semibold text-[var(--text-secondary)]">
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value as AnnouncementStatus)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]">
              <option value="draft">draft</option>
              <option value="published">published</option>
              <option value="archived">archived</option>
            </select>
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setFormOpen(false)} className="rounded-xl border border-[var(--glass-border)] px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" disabled={saving} className="btn-gradient rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-60">{saving ? 'Saving...' : 'Save Post'}</button>
          </div>
        </form>
      )}

      {items.length === 0 && !loading ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-sm text-[var(--text-secondary)]">
          No announcements in Firestore yet.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div key={item.id} className="glass-panel flex flex-wrap items-start justify-between gap-4 rounded-2xl p-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-semibold text-[var(--text-main)]">{item.title}</h3>
                  <span className="rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2 py-0.5 text-[11px]">
                    {item.status}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-sm text-[var(--text-secondary)]">{item.body}</p>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => openEdit(item)} aria-label={`Edit ${item.title}`} className="rounded-lg border border-[var(--glass-border)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--accent)]">
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {confirmDeleteId === item.id ? (
                  <div className="inline-flex gap-1">
                    <button type="button" onClick={() => void handleDelete(item)} className="rounded-lg bg-red-600 px-2 py-1 text-xs font-semibold text-white">Confirm</button>
                    <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded-lg border border-[var(--glass-border)] px-2 py-1 text-xs">Cancel</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirmDeleteId(item.id)} aria-label={`Delete ${item.title}`} className="rounded-lg border border-[var(--glass-border)] p-1.5 text-[var(--text-secondary)] hover:text-red-400">
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
