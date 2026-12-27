import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import { slugifyIdentifier } from '../../services/admin/adminMetrics';
import {
  deleteAdminAchievement,
  fetchAdminAchievements,
  saveAdminAchievement,
} from '../../services/admin/adminService';
import type {
  AchievementCategory,
  AchievementDefinition,
  AchievementRarity,
} from '../../types/progression';

export function AdminAchievementsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [items, setItems] = useState<AchievementDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<AchievementCategory>('platform');
  const [rarity, setRarity] = useState<AchievementRarity>('common');
  const [xpReward, setXpReward] = useState(100);
  const [gameId, setGameId] = useState('');
  const [order, setOrder] = useState(0);
  const [active, setActive] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await fetchAdminAchievements());
    } catch {
      setError('Could not load achievement definitions.');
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
    setDescription('');
    setCategory('platform');
    setRarity('common');
    setXpReward(100);
    setGameId('');
    setOrder(items.length);
    setActive(true);
    setFormOpen(true);
  };

  const openEdit = (item: AchievementDefinition) => {
    setEditingId(item.id);
    setTitle(item.title);
    setDescription(item.description);
    setCategory(item.category);
    setRarity(item.rarity);
    setXpReward(item.xpReward);
    setGameId(item.gameId ?? '');
    setOrder(item.order);
    setActive(item.active);
    setFormOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSaving(true);
    setError(null);
    const id = editingId ?? slugifyIdentifier(title, 80);
    try {
      await saveAdminAchievement(
        user.uid,
        {
          id,
          title: title.trim(),
          description: description.trim(),
          category,
          rarity,
          xpReward: Math.max(1, Math.min(10000, Math.round(xpReward))),
          gameId: gameId.trim() || null,
          active,
          order: Math.max(0, Math.min(10000, Math.round(order))),
        },
        editingId !== null,
      );
      showToast(editingId ? 'Achievement updated.' : 'Achievement created.', 'success');
      setFormOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save achievement.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: AchievementDefinition) => {
    if (!user) return;
    try {
      await deleteAdminAchievement(user.uid, item.id, item.title);
      showToast(`Deleted "${item.title}".`, 'info');
      setConfirmDeleteId(null);
      await load();
    } catch {
      setError('Could not delete achievement.');
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      <AdminSectionHeader
        title="Achievements"
        description="Manage definition-only achievements in /achievements. Player unlocks remain server-trusted (client writes denied)."
        onRefresh={() => void load()}
        refreshing={loading}
        actions={
          <button
            type="button"
            onClick={openCreate}
            className="btn-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add Achievement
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
            <h2 className="text-lg font-bold">{editingId ? 'Edit Achievement' : 'New Achievement'}</h2>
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
              XP Reward (1–10000)
              <input type="number" min={1} max={10000} value={xpReward} onChange={(e) => setXpReward(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)] sm:col-span-2">
              Description
              <input required maxLength={240} value={description} onChange={(e) => setDescription(e.target.value)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Category
              <select value={category} onChange={(e) => setCategory(e.target.value as AchievementCategory)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]">
                <option value="platform">platform</option>
                <option value="gameplay">gameplay</option>
                <option value="social">social</option>
                <option value="collection">collection</option>
                <option value="event">event</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Rarity
              <select value={rarity} onChange={(e) => setRarity(e.target.value as AchievementRarity)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]">
                <option value="common">common</option>
                <option value="rare">rare</option>
                <option value="epic">epic</option>
                <option value="legendary">legendary</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Optional Game ID
              <input value={gameId} onChange={(e) => setGameId(e.target.value)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Order
              <input type="number" min={0} max={10000} value={order} onChange={(e) => setOrder(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-[var(--text-main)]">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Active
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setFormOpen(false)} className="rounded-xl border border-[var(--glass-border)] px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" disabled={saving} className="btn-gradient rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-60">{saving ? 'Saving...' : 'Save Achievement'}</button>
          </div>
        </form>
      )}

      {items.length === 0 && !loading ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-sm text-[var(--text-secondary)]">
          No custom achievements in Firestore yet (starter catalog definitions are still displayed read-only on /achievements).
        </div>
      ) : (
        <div className="glass-panel overflow-x-auto rounded-2xl">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="border-b border-[var(--glass-border)] text-xs tracking-wider text-[var(--text-secondary)] uppercase">
              <tr>
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Rarity</th>
                <th className="px-4 py-3">XP</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--glass-border)]">
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="px-4 py-3">
                    <p className="font-semibold">{item.title}</p>
                    <p className="text-xs text-[var(--text-secondary)]">{item.category}</p>
                  </td>
                  <td className="px-4 py-3 text-xs capitalize">{item.rarity}</td>
                  <td className="px-4 py-3 text-xs font-semibold text-[var(--accent)]">+{item.xpReward} XP</td>
                  <td className="px-4 py-3 text-xs">{item.active ? 'Active' : 'Hidden'}</td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-2">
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
