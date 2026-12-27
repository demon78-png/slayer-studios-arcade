import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import { slugifyIdentifier } from '../../services/admin/adminMetrics';
import {
  deleteAdminCategory,
  fetchAdminCategories,
  saveAdminCategory,
  type AdminCategoryRecord,
} from '../../services/admin/adminService';

export function AdminCategoriesPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [items, setItems] = useState<AdminCategoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [order, setOrder] = useState(0);
  const [active, setActive] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await fetchAdminCategories());
    } catch {
      setError('Could not load categories.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditingId(null);
    setName('');
    setSlug('');
    setDescription('');
    setOrder(items.length);
    setActive(true);
    setFormOpen(true);
  };

  const openEdit = (item: AdminCategoryRecord) => {
    setEditingId(item.id);
    setName(item.name);
    setSlug(item.slug);
    setDescription(item.description);
    setOrder(item.order);
    setActive(item.active);
    setFormOpen(true);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!user) return;
    setSaving(true);
    setError(null);
    const safeSlug = slugifyIdentifier(slug || name, 60);
    const safeId = editingId ?? safeSlug;
    try {
      await saveAdminCategory(
        user.uid,
        {
          id: safeId,
          slug: safeSlug,
          name: name.trim(),
          description: description.trim(),
          order: Math.max(0, Math.min(1000, Number(order) || 0)),
          active,
        },
        editingId !== null,
      );
      showToast(editingId ? 'Category updated.' : 'Category created.', 'success');
      setFormOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save category.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: AdminCategoryRecord) => {
    if (!user) return;
    try {
      await deleteAdminCategory(user.uid, item.id, item.name);
      showToast(`Deleted "${item.name}".`, 'info');
      setConfirmDeleteId(null);
      await load();
    } catch {
      setError('Could not delete category.');
    }
  };

  return (
    <div className="mx-auto max-w-5xl">
      <AdminSectionHeader
        title="Categories"
        description="Manage genre and discovery categories in Firestore /categories."
        onRefresh={() => void load()}
        refreshing={loading}
        actions={
          <button
            type="button"
            onClick={openCreate}
            className="btn-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add Category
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
            <h2 className="text-lg font-bold">{editingId ? 'Edit Category' : 'New Category'}</h2>
            <button type="button" onClick={() => setFormOpen(false)} aria-label="Close form">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Name
              <input
                required
                maxLength={50}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Slug
              <input
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="auto-from-name"
                disabled={editingId !== null}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)] disabled:opacity-60"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Order
              <input
                type="number"
                min={0}
                max={1000}
                value={order}
                onChange={(e) => setOrder(Number(e.target.value))}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)] sm:col-span-3">
              Description
              <input
                maxLength={240}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-[var(--text-main)]">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Active (visible publicly)
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setFormOpen(false)} className="rounded-xl border border-[var(--glass-border)] px-4 py-2 text-xs font-semibold">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn-gradient rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-60">
              {saving ? 'Saving...' : 'Save Category'}
            </button>
          </div>
        </form>
      )}

      {items.length === 0 && !loading ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-sm text-[var(--text-secondary)]">
          No categories stored in Firestore yet.
        </div>
      ) : (
        <div className="glass-panel overflow-x-auto rounded-2xl">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="border-b border-[var(--glass-border)] text-xs tracking-wider text-[var(--text-secondary)] uppercase">
              <tr>
                <th className="px-4 py-3">Order</th>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Slug</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--glass-border)]">
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">{item.order}</td>
                  <td className="px-4 py-3 font-semibold text-[var(--text-main)]">{item.name}</td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">{item.slug}</td>
                  <td className="px-4 py-3 text-xs">{item.active ? 'Active' : 'Hidden'}</td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openEdit(item)}
                        aria-label={`Edit ${item.name}`}
                        className="rounded-lg border border-[var(--glass-border)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--accent)]"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      {confirmDeleteId === item.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button type="button" onClick={() => void handleDelete(item)} className="rounded-lg bg-red-600 px-2 py-1 text-xs font-semibold text-white">
                            Confirm
                          </button>
                          <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded-lg border border-[var(--glass-border)] px-2 py-1 text-xs">
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(item.id)}
                          aria-label={`Delete ${item.name}`}
                          className="rounded-lg border border-[var(--glass-border)] p-1.5 text-[var(--text-secondary)] hover:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
