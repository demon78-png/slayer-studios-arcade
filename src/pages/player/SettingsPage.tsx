import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Download, Loader2, Save, Settings, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useTheme } from '../../app/providers/ThemeProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { AvatarImage } from '../../components/ui/AvatarImage';
import { useFavorites } from '../../hooks/useFavorites';
import { MAX_DISPLAY_NAME_LENGTH, userPrivateUpdateSchema } from '../../lib/firebase/validation';
import { updateUserPrivateSettings } from '../../services/player/playerService';
import type { ThemePreference } from '../../types/ui';

export function SettingsPage() {
  const { user, profile, updateProfileLocal } = useAuth();
  const { preference, setPreference } = useTheme();
  const { guestFavoriteIds, importGuestFavorites } = useFavorites();
  const { showToast } = useToast();

  const uid = user?.uid ?? null;

  const [displayName, setDisplayName] = useState(profile?.displayName ?? user?.displayName ?? '');
  const [themePreference, setThemePreference] = useState<ThemePreference>(
    profile?.themePreference ?? preference,
  );
  const [personalizationOptIn, setPersonalizationOptIn] = useState(
    profile?.personalizationOptIn ?? false,
  );
  const [locale, setLocale] = useState(profile?.locale ?? '');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!profile) return;
    setDisplayName(profile.displayName);
    setThemePreference(profile.themePreference);
    setPersonalizationOptIn(profile.personalizationOptIn);
    setLocale(profile.locale ?? '');
  }, [profile]);

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (!uid) return;
    setFormError(null);

    const candidate = {
      displayName: displayName.trim(),
      themePreference,
      personalizationOptIn,
      locale: locale.trim() || null,
    };

    const parsed = userPrivateUpdateSchema.safeParse(candidate);
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Please check your settings.');
      return;
    }

    setSaving(true);
    try {
      const updated = await updateUserPrivateSettings(uid, {
        displayName: parsed.data.displayName,
        themePreference: parsed.data.themePreference,
        personalizationOptIn: parsed.data.personalizationOptIn,
        locale: parsed.data.locale ?? null,
      });
      setPreference(parsed.data.themePreference);
      if (updated) {
        updateProfileLocal(updated);
      }
      showToast('Account settings saved.', 'success', 'Settings Saved');
    } catch {
      setFormError('Could not save settings. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      await importGuestFavorites();
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-2xl font-black text-[var(--text-main)] sm:text-3xl">
          <Settings className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />
          <span>Account Settings</span>
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Manage your private account preferences, appearance, and recommendation controls.
        </p>
      </div>

      <form onSubmit={handleSave} className="glass-panel space-y-5 rounded-3xl p-6 sm:p-8">
        {formError && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-sm text-red-200"
          >
            {formError}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] p-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <AvatarImage
              src={profile?.photoUrl ?? null}
              displayName={displayName || profile?.displayName || 'Player'}
              size="lg"
              variant="rounded"
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[var(--text-main)]">Profile Picture</p>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Synced across your private account, public profile, and leaderboards.
              </p>
            </div>
          </div>
          <Link
            to="/profile"
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--glass-border)] px-4 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
          >
            Manage in Profile
          </Link>
        </div>

        <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] p-4">
          <p className="text-xs font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
            Current Account (Private)
          </p>
          <p className="mt-1.5 text-sm font-semibold text-[var(--text-main)]">
            {profile?.displayName ?? user?.displayName ?? 'Slayer Player'}
          </p>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            {user?.email ?? 'Unavailable'}
          </p>
          <p className="mt-2 text-xs text-[var(--text-secondary)]/80">
            This browser may keep you signed in. Sign out when using a shared device.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div>
            <label htmlFor="settings-display-name" className="block text-sm font-semibold text-[var(--text-main)]">
              Account Display Name
            </label>
            <input
              id="settings-display-name"
              type="text"
              required
              maxLength={MAX_DISPLAY_NAME_LENGTH}
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              className="mt-1.5 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-sm text-[var(--text-main)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="settings-locale" className="block text-sm font-semibold text-[var(--text-main)]">
              Preferred Locale (optional)
            </label>
            <input
              id="settings-locale"
              type="text"
              maxLength={20}
              value={locale}
              onChange={(event) => setLocale(event.target.value)}
              placeholder="en-US"
              className="mt-1.5 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label htmlFor="settings-theme" className="block text-sm font-semibold text-[var(--text-main)]">
            Theme Preference
          </label>
          <select
            id="settings-theme"
            value={themePreference}
            onChange={(event) => setThemePreference(event.target.value as ThemePreference)}
            className="mt-1.5 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-sm text-[var(--text-main)] focus:border-[var(--accent)] focus:outline-none sm:max-w-xs"
          >
            <option value="dark">Dark</option>
            <option value="light">Light</option>
            <option value="system">System default</option>
          </select>
        </div>

        <div className="flex items-start justify-between gap-4 rounded-2xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] p-4">
          <div>
            <p className="text-sm font-semibold text-[var(--text-main)]">
              Personalized Recommendations
            </p>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              Allow Slayer Arcade to tailor dashboard picks deterministically from your favorites
              and recent play history. Off by default.
            </p>
          </div>
          <label className="relative inline-flex cursor-pointer items-center">
            <input
              type="checkbox"
              checked={personalizationOptIn}
              onChange={(event) => setPersonalizationOptIn(event.target.checked)}
              aria-label="Enable personalized recommendations"
              className="peer sr-only"
            />
            <span className="h-6 w-11 rounded-full bg-[var(--glass-border)] transition peer-checked:bg-[var(--accent)] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--accent)]" />
            <span className="pointer-events-none absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition peer-checked:translate-x-5" />
          </label>
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-[var(--glass-border)] pt-5">
          <p className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <span>Roles, XP, and achievements cannot be edited from the client.</span>
          </p>
          <button
            type="submit"
            disabled={saving}
            className="btn-gradient inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold disabled:opacity-60"
          >
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="h-4 w-4" aria-hidden="true" />
            )}
            Save Settings
          </button>
        </div>
      </form>

      {/* Explicit Guest Data Migration */}
      <section className="glass-panel rounded-3xl p-6 sm:p-8">
        <h2 className="text-lg font-bold text-[var(--text-main)]">Local Browser Data</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Guest favorites saved before signing in remain strictly local until you choose to import
          them.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] p-4">
          <p className="text-sm text-[var(--text-main)]">
            {guestFavoriteIds.length} local guest{' '}
            {guestFavoriteIds.length === 1 ? 'favorite' : 'favorites'} found in this browser.
          </p>
          <button
            type="button"
            disabled={importing || guestFavoriteIds.length === 0}
            onClick={handleImport}
            className="btn-gradient inline-flex items-center gap-2 rounded-full px-5 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45"
          >
            {importing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Import to Account
          </button>
        </div>
      </section>
    </div>
  );
}
