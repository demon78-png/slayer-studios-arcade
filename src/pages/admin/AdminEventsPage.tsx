import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import { slugifyIdentifier } from '../../services/admin/adminMetrics';
import {
  deleteAdminEvent,
  fetchAdminEvents,
  saveAdminEvent,
} from '../../services/admin/adminService';
import type { StudioEventRecord, StudioEventStatus } from '../../types/competition';

export function AdminEventsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [items, setItems] = useState<StudioEventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [shortDescription, setShortDescription] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<StudioEventStatus>('scheduled');
  const [xpBonusLabel, setXpBonusLabel] = useState('');
  const [featured, setFeatured] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await fetchAdminEvents());
    } catch {
      setError('Could not load events.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditingId(null);
    setTitle('');
    setSlug('');
    setShortDescription('');
    setDescription('');
    setStatus('scheduled');
    setXpBonusLabel('');
    setFeatured(false);
    setFormOpen(true);
  };

  const openEdit = (item: StudioEventRecord) => {
    setEditingId(item.id);
    setTitle(item.title);
    setSlug(item.slug);
    setShortDescription(item.shortDescription);
    setDescription(item.description);
    setStatus(item.status);
    setXpBonusLabel(item.xpBonusLabel ?? '');
    setFeatured(item.featured);
    setFormOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSaving(true);
    setError(null);
    const safeSlug = slugifyIdentifier(slug || title, 80);
    const id = editingId ?? safeSlug;
    try {
      await saveAdminEvent(
        user.uid,
        {
          id,
          slug: safeSlug,
          title: title.trim(),
          shortDescription: shortDescription.trim(),
          description: description.trim(),
          status,
          gameId: null,
          xpBonusLabel: xpBonusLabel.trim() || null,
          featured,
        },
        editingId !== null,
      );
      showToast(editingId ? 'Event updated.' : 'Event created.', 'success');
      setFormOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save event.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: StudioEventRecord) => {
    if (!user) return;
    try {
      await deleteAdminEvent(user.uid, item.id, item.title);
      showToast(`Deleted "${item.title}".`, 'info');
      setConfirmDeleteId(null);
      await load();
    } catch {
      setError('Could not delete event.');
    }
  };

  return (
    <div className="mx-auto max-w-5xl">
      <AdminSectionHeader
        title="Studio Events"
        description="Schedule, launch, or archive limited-time Slayer Studios events displayed on /events."
        onRefresh={() => void load()}
        refreshing={loading}
        actions={
          <button
            type="button"
            onClick={openCreate}
            className="btn-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add Event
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
            <h2 className="text-lg font-bold">{editingId ? 'Edit Event' : 'New Event'}</h2>
            <button type="button" onClick={() => setFormOpen(false)} aria-label="Close form">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Title
              <input required maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Slug
              <input value={slug} onChange={(e) => setSlug(e.target.value)} disabled={editingId !== null} placeholder="auto-from-title" className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)] disabled:opacity-60" />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)] sm:col-span-2">
              Short Description
              <input required maxLength={200} value={shortDescription} onChange={(e) => setShortDescription(e.target.value)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)] sm:col-span-2">
              Description
              <textarea required rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Status
              <select value={status} onChange={(e) => setStatus(e.target.value as StudioEventStatus)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]">
                <option value="scheduled">scheduled</option>
                <option value="live">live</option>
                <option value="ended">ended</option>
                <option value="archived">archived</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              XP Bonus Label (optional)
              <input maxLength={40} value={xpBonusLabel} onChange={(e) => setXpBonusLabel(e.target.value)} placeholder="e.g. 2x XP Weekend" className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-[var(--text-main)]">
            <input type="checkbox" checked={featured} onChange={(e) => setFeatured(e.target.checked)} />
            Featured event
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setFormOpen(false)} className="rounded-xl border border-[var(--glass-border)] px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" disabled={saving} className="btn-gradient rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-60">{saving ? 'Saving...' : 'Save Event'}</button>
          </div>
        </form>
      )}

      {items.length === 0 && !loading ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-sm text-[var(--text-secondary)]">
          No studio events scheduled yet.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div key={item.id} className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl p-4">
              <div>
                <p className="font-semibold text-[var(--text-main)]">{item.title}</p>
                <p className="text-xs text-[var(--text-secondary)]">{item.status}{item.featured ? ' · Featured' : ''}{item.xpBonusLabel ? ` · ${item.xpBonusLabel}` : ''}</p>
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
