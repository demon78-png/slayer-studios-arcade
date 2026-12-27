import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import { slugifyIdentifier } from '../../services/admin/adminMetrics';
import {
  deleteAdminLeaderboard,
  fetchAdminLeaderboards,
  saveAdminLeaderboard,
} from '../../services/admin/adminService';
import type {
  LeaderboardDefinition,
  LeaderboardScope,
  LeaderboardSortDirection,
} from '../../types/competition';

export function AdminLeaderboardsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [items, setItems] = useState<LeaderboardDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [scope, setScope] = useState<LeaderboardScope>('global');
  const [sortDirection, setSortDirection] = useState<LeaderboardSortDirection>('desc');
  const [gameId, setGameId] = useState('');
  const [periodKey, setPeriodKey] = useState('');
  const [order, setOrder] = useState(0);
  const [active, setActive] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await fetchAdminLeaderboards());
    } catch {
      setError('Could not load leaderboards.');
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
    setScope('global');
    setSortDirection('desc');
    setGameId('');
    setPeriodKey('');
    setOrder(items.length);
    setActive(true);
    setFormOpen(true);
  };

  const openEdit = (item: LeaderboardDefinition) => {
    setEditingId(item.id);
    setTitle(item.title);
    setDescription(item.description);
    setScope(item.scope);
    setSortDirection(item.sortDirection);
    setGameId(item.gameId ?? '');
    setPeriodKey(item.periodKey ?? '');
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
      await saveAdminLeaderboard(
        user.uid,
        {
          id,
          title: title.trim(),
          description: description.trim(),
          scope,
          sortDirection,
          gameId: gameId.trim() || null,
          periodKey: periodKey.trim() || null,
          active,
          order: Math.max(0, Math.min(10000, Math.round(order))),
        },
        editingId !== null,
      );
      showToast(editingId ? 'Leaderboard updated.' : 'Leaderboard created.', 'success');
      setFormOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save leaderboard.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: LeaderboardDefinition) => {
    if (!user) return;
    try {
      await deleteAdminLeaderboard(user.uid, item.id, item.title);
      showToast(`Deleted "${item.title}".`, 'info');
      setConfirmDeleteId(null);
      await load();
    } catch {
      setError('Could not delete leaderboard.');
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      <AdminSectionHeader
        title="Leaderboards"
        description="Configure leaderboard boards in /leaderboards. Verified player score entries remain strictly server-written."
        onRefresh={() => void load()}
        refreshing={loading}
        actions={
          <button
            type="button"
            onClick={openCreate}
            className="btn-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add Board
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
            <h2 className="text-lg font-bold">{editingId ? 'Edit Leaderboard' : 'New Leaderboard'}</h2>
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
              Scope
              <select value={scope} onChange={(e) => setScope(e.target.value as LeaderboardScope)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]">
                <option value="global">global</option>
                <option value="game">game</option>
                <option value="weekly">weekly</option>
                <option value="monthly">monthly</option>
                <option value="event">event</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)] sm:col-span-2">
              Description
              <input required maxLength={240} value={description} onChange={(e) => setDescription(e.target.value)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Sort Direction
              <select value={sortDirection} onChange={(e) => setSortDirection(e.target.value as LeaderboardSortDirection)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]">
                <option value="desc">desc (highest score wins)</option>
                <option value="asc">asc (fastest time wins)</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Order
              <input type="number" min={0} max={10000} value={order} onChange={(e) => setOrder(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Optional Game ID
              <input value={gameId} onChange={(e) => setGameId(e.target.value)} className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Optional Period Key
              <input value={periodKey} onChange={(e) => setPeriodKey(e.target.value)} placeholder="2026-W52" className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]" />
            </label>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-[var(--text-main)]">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Active
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setFormOpen(false)} className="rounded-xl border border-[var(--glass-border)] px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" disabled={saving} className="btn-gradient rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-60">{saving ? 'Saving...' : 'Save Board'}</button>
          </div>
        </form>
      )}

      {items.length === 0 && !loading ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-sm text-[var(--text-secondary)]">
          No leaderboards configured in Firestore yet.
        </div>
      ) : (
        <div className="glass-panel overflow-x-auto rounded-2xl">
          <table className="w-full min-w-[600px] text-left text-sm">
            <thead className="border-b border-[var(--glass-border)] text-xs tracking-wider text-[var(--text-secondary)] uppercase">
              <tr>
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Scope</th>
                <th className="px-4 py-3">Sort</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--glass-border)]">
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="px-4 py-3 font-semibold">{item.title}</td>
                  <td className="px-4 py-3 text-xs capitalize">{item.scope}</td>
                  <td className="px-4 py-3 text-xs">{item.sortDirection}</td>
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
