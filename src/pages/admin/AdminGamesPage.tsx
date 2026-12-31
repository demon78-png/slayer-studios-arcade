import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import { parseCsvTags, slugifyIdentifier } from '../../services/admin/adminMetrics';
import {
  deleteAdminGame,
  fetchAdminGames,
  saveAdminGame,
} from '../../services/admin/adminService';
import type { GameRecord, GameStatus } from '../../types/game';

interface GameFormState {
  id: string;
  slug: string;
  title: string;
  shortDescription: string;
  description: string;
  categoriesCsv: string;
  tagsCsv: string;
  coverUrl: string;
  launchUrl: string;
  status: GameStatus;
  featured: boolean;
  staffPick: boolean;
  isNew: boolean;
  supportsMobile: boolean;
  supportsDesktop: boolean;
  accentGradient: string;
  version: string;
}

const DEFAULT_FORM: GameFormState = {
  id: '',
  slug: '',
  title: '',
  shortDescription: '',
  description: '',
  categoriesCsv: 'arcade',
  tagsCsv: '',
  coverUrl: '',
  launchUrl: '',
  status: 'awaiting_url',
  featured: false,
  staffPick: false,
  isNew: true,
  supportsMobile: true,
  supportsDesktop: true,
  accentGradient: 'from-violet-600 via-indigo-600 to-cyan-500',
  version: '',
};

export function AdminGamesPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [games, setGames] = useState<GameRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [form, setForm] = useState<GameFormState>(DEFAULT_FORM);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setGames(await fetchAdminGames());
    } catch {
      setError('Could not load Firestore games collection.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditingId(null);
    setForm(DEFAULT_FORM);
    setFormOpen(true);
  };

  const openEdit = (game: GameRecord) => {
    setEditingId(game.id);
    setForm({
      id: game.id,
      slug: game.slug,
      title: game.title,
      shortDescription: game.shortDescription,
      description: game.description,
      categoriesCsv: game.categories.join(', '),
      tagsCsv: game.tags.join(', '),
      coverUrl: game.coverUrl ?? '',
      launchUrl: game.launchUrl ?? '',
      status: game.status,
      featured: game.featured,
      staffPick: game.staffPick,
      isNew: game.isNew,
      supportsMobile: game.supportsMobile,
      supportsDesktop: game.supportsDesktop,
      accentGradient: game.accentGradient,
      version: game.version ?? '',
    });
    setFormOpen(true);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!user) return;
    setSaving(true);
    setError(null);
    const derivedSlug = slugifyIdentifier(form.slug || form.title);
    const derivedId = slugifyIdentifier(form.id || derivedSlug, 128);
    try {
      await saveAdminGame(
        user.uid,
        {
          id: derivedId,
          slug: derivedSlug,
          title: form.title.trim(),
          shortDescription: form.shortDescription.trim(),
          description: form.description.trim(),
          categories: parseCsvTags(form.categoriesCsv, 5),
          tags: parseCsvTags(form.tagsCsv, 12),
          coverUrl: form.coverUrl.trim() || null,
          launchUrl: form.launchUrl.trim() || null,
          status: form.status,
          featured: form.featured,
          staffPick: form.staffPick,
          isNew: form.isNew,
          supportsMobile: form.supportsMobile,
          supportsDesktop: form.supportsDesktop,
          accentGradient: form.accentGradient.trim() || DEFAULT_FORM.accentGradient,
          version: form.version.trim() || null,
        },
        editingId !== null,
      );
      showToast(editingId ? 'Game updated.' : 'Game created.', 'success');
      setFormOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save game.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (game: GameRecord) => {
    if (!user) return;
    try {
      await deleteAdminGame(user.uid, game.id, game.title);
      showToast(`Deleted "${game.title}".`, 'info');
      setConfirmDeleteId(null);
      await load();
    } catch {
      setError('Could not delete game.');
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      <AdminSectionHeader
        title="Games"
        description="Create, edit, publish, or remove official Slayer Studios games stored in /games. Only HTTPS launch URLs are accepted."
        onRefresh={() => void load()}
        refreshing={loading}
        actions={
          <button
            type="button"
            onClick={openCreate}
            className="btn-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add Game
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
            <h2 className="text-lg font-bold">{editingId ? 'Edit Game' : 'New Game'}</h2>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              aria-label="Close form"
              className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--glass-bg)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Title
              <input
                required
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Slug (kebab-case)
              <input
                value={form.slug}
                onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
                placeholder="auto-from-title"
                disabled={editingId !== null}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)] disabled:opacity-60"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)] sm:col-span-2">
              Short Description
              <input
                required
                maxLength={200}
                value={form.shortDescription}
                onChange={(e) => setForm((f) => ({ ...f, shortDescription: e.target.value }))}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)] sm:col-span-2">
              Full Description
              <textarea
                required
                rows={3}
                maxLength={2000}
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Categories (comma separated, max 5)
              <input
                value={form.categoriesCsv}
                onChange={(e) => setForm((f) => ({ ...f, categoriesCsv: e.target.value }))}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Tags (comma separated, max 12)
              <input
                value={form.tagsCsv}
                onChange={(e) => setForm((f) => ({ ...f, tagsCsv: e.target.value }))}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Launch URL (HTTPS only)
              <input
                type="url"
                value={form.launchUrl}
                onChange={(e) => setForm((f) => ({ ...f, launchUrl: e.target.value }))}
                placeholder="https://..."
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Cover Image URL (HTTPS only)
              <input
                type="url"
                value={form.coverUrl}
                onChange={(e) => setForm((f) => ({ ...f, coverUrl: e.target.value }))}
                placeholder="https://..."
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Status
              <select
                value={form.status}
                onChange={(e) => setForm((f) => ({ ...f, status: e.target.value as GameStatus }))}
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              >
                <option value="awaiting_url">awaiting_url</option>
                <option value="draft">draft</option>
                <option value="unpublished">unpublished</option>
                <option value="published">published</option>
                <option value="archived">archived</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-[var(--text-secondary)]">
              Version
              <input
                value={form.version}
                onChange={(e) => setForm((f) => ({ ...f, version: e.target.value }))}
                placeholder="1.0.0"
                className="mt-1 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-main)]"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-[var(--text-main)]">
            {([
              ['featured', 'Featured'],
              ['staffPick', 'Staff Pick'],
              ['isNew', 'New'],
              ['supportsMobile', 'Mobile'],
              ['supportsDesktop', 'Desktop'],
            ] as const).map(([key, label]) => (
              <label key={key} className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form[key]}
                  onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.checked }))}
                />
                {label}
              </label>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="rounded-xl border border-[var(--glass-border)] px-4 py-2 text-xs font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="btn-gradient rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-60"
            >
              {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Game'}
            </button>
          </div>
        </form>
      )}

      {games.length === 0 && !loading ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-sm text-[var(--text-secondary)]">
          No games stored in Firestore <code>/games</code> yet. Click &ldquo;Add Game&rdquo; to publish your first official title.
        </div>
      ) : (
        <div className="glass-panel overflow-x-auto rounded-2xl">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="border-b border-[var(--glass-border)] text-xs tracking-wider text-[var(--text-secondary)] uppercase">
              <tr>
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Categories</th>
                <th className="px-4 py-3">Flags</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--glass-border)]">
              {games.map((game) => (
                <tr key={game.id}>
                  <td className="px-4 py-3">
                    <p className="font-semibold text-[var(--text-main)]">{game.title}</p>
                    <p className="text-xs text-[var(--text-secondary)]">/{game.slug}</p>
                  </td>
                  <td className="px-4 py-3">
                    <span className="rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2 py-0.5 text-xs">
                      {game.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                    {game.categories.join(', ') || '—'}
                  </td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                    {[
                      game.featured ? 'Featured' : null,
                      game.staffPick ? 'Staff Pick' : null,
                      game.isNew ? 'New' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openEdit(game)}
                        aria-label={`Edit ${game.title}`}
                        className="rounded-lg border border-[var(--glass-border)] p-1.5 text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      {confirmDeleteId === game.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleDelete(game)}
                            className="rounded-lg bg-red-600 px-2 py-1 text-xs font-semibold text-white"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-lg border border-[var(--glass-border)] px-2 py-1 text-xs"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(game.id)}
                          aria-label={`Delete ${game.title}`}
                          className="rounded-lg border border-[var(--glass-border)] p-1.5 text-[var(--text-secondary)] hover:border-red-400 hover:text-red-400"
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
