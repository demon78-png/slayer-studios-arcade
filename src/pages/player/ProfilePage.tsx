import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Award, ExternalLink, Globe, Loader2, Lock, Save, ShieldCheck, User } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { ProfilePicturePicker } from '../../components/media/ProfilePicturePicker';
import { AvatarImage } from '../../components/ui/AvatarImage';
import {
  httpsUrlSchema,
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_FEATURED_ACHIEVEMENTS,
  MAX_URL_LENGTH,
  publicProfileUpdateSchema,
} from '../../lib/firebase/validation';
import {
  fetchPublicProfile,
  isAvatarConcurrencyConflictError,
  updatePlayerAvatarAtomic,
  updatePublicProfile,
} from '../../services/player/playerService';
import { filterFeaturedAchievements } from '../../services/progression/progressionEngine';
import {
  fetchAchievementDefinitions,
  fetchUnlockedAchievements,
} from '../../services/progression/progressionService';
import type { AchievementDefinition, AchievementUnlockRecord } from '../../types/progression';

export function ProfilePage() {
  const { user, profile, authReady, refreshProfile } = useAuth();
  const { showToast } = useToast();

  const uid = user?.uid ?? null;

  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [avatarPublicId, setAvatarPublicId] = useState<string | null>(null);
  const [bannerUrl, setBannerUrl] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [featuredAchievementIds, setFeaturedAchievementIds] = useState<string[]>([]);
  const [unlockedAchievements, setUnlockedAchievements] = useState<AchievementUnlockRecord[]>([]);
  const [definitions, setDefinitions] = useState<AchievementDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!authReady || !uid) return;
    let active = true;
    setLoading(true);
    Promise.all([
      fetchPublicProfile(uid),
      fetchUnlockedAchievements(uid),
      fetchAchievementDefinitions(),
    ])
      .then(([pub, unlocks, defs]) => {
        if (!active) return;
        setDisplayName(pub?.displayName ?? profile?.displayName ?? user?.displayName ?? '');
        setBio(pub?.bio ?? '');
        setAvatarUrl(pub ? (pub.avatarUrl ?? null) : (profile?.photoUrl ?? null));
        setAvatarPublicId(
          pub ? (pub.profilePicturePublicId ?? null) : (profile?.profilePicturePublicId ?? null),
        );
        setBannerUrl(pub?.bannerUrl ?? '');
        setIsPublic(Boolean(pub?.isPublic));
        setUnlockedAchievements(unlocks);
        setDefinitions(defs);
        const unlockedSet = new Set(unlocks.map((u) => u.achievementId));
        setFeaturedAchievementIds(
          filterFeaturedAchievements(
            pub?.featuredAchievementIds ?? [],
            unlockedSet,
            MAX_FEATURED_ACHIEVEMENTS,
          ),
        );
      })
      .catch(() => {
        if (active) showToast('Could not load your public profile.', 'error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authReady, profile?.displayName, showToast, uid, user?.displayName]);

  const unlockedIdSet = new Set(unlockedAchievements.map((u) => u.achievementId));
  const defMap = new Map(definitions.map((d) => [d.id, d]));

  const toggleFeaturedAchievement = (achievementId: string) => {
    if (!unlockedIdSet.has(achievementId)) return;
    setFeaturedAchievementIds((prev) => {
      if (prev.includes(achievementId)) {
        return prev.filter((id) => id !== achievementId);
      }
      if (prev.length >= MAX_FEATURED_ACHIEVEMENTS) {
        return prev;
      }
      return [...prev, achievementId];
    });
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!uid) return;
    setFormError(null);

    const safeFeatured = filterFeaturedAchievements(
      featuredAchievementIds,
      unlockedIdSet,
      MAX_FEATURED_ACHIEVEMENTS,
    );

    const candidate = {
      displayName: displayName.trim(),
      bio: bio.trim() || null,
      bannerUrl: bannerUrl.trim() || null,
      isPublic,
      featuredAchievementIds: safeFeatured,
    };

    const parsed = publicProfileUpdateSchema.safeParse(candidate);
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Please check your profile fields.');
      return;
    }

    setSaving(true);
    try {
      await updatePublicProfile(uid, {
        displayName: parsed.data.displayName,
        bio: parsed.data.bio ?? null,
        bannerUrl: parsed.data.bannerUrl ?? null,
        isPublic: parsed.data.isPublic,
        featuredAchievementIds: parsed.data.featuredAchievementIds,
      });
      showToast('Public profile saved.', 'success', 'Profile Updated');
    } catch {
      setFormError('Could not save profile changes. Please verify your URLs use https:// and try again.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="glass-panel flex items-center justify-center rounded-3xl p-12">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" aria-label="Loading profile" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-black text-[var(--text-main)] sm:text-3xl">
            <User className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />
            <span>Public Profile</span>
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Customize what other players see. Your email address is isolated and never published.
          </p>
        </div>

        {uid && (
          <Link
            to={`/players/${uid}`}
            className="glass-panel inline-flex items-center gap-2 self-start rounded-full px-4 py-2 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] sm:self-auto"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            View Profile Page
          </Link>
        )}
      </div>

      {/* Live Preview Card */}
      <div className="glass-panel overflow-hidden rounded-3xl">
        <div className="relative h-28 w-full overflow-hidden bg-gradient-to-r from-[#6c5ce7] to-[#00cec9] sm:h-36">
          {httpsUrlSchema.safeParse(bannerUrl.trim()).success && (
            <img
              src={bannerUrl.trim()}
              alt="Profile banner preview"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          )}
          <div aria-hidden="true" className="absolute inset-0 bg-black/25" />
          <span className="absolute top-3 right-3 inline-flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1 text-xs font-semibold text-white backdrop-blur-sm">
            {isPublic ? (
              <>
                <Globe className="h-3.5 w-3.5 text-[#2ed573]" aria-hidden="true" />
                Public
              </>
            ) : (
              <>
                <Lock className="h-3.5 w-3.5 text-[var(--gold)]" aria-hidden="true" />
                Private
              </>
            )}
          </span>
        </div>
        <div className="flex items-start gap-4 p-5 sm:p-6">
          <AvatarImage
            src={avatarUrl}
            displayName={displayName.trim() || 'Player'}
            size="lg"
            variant="rounded"
          />
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold text-[var(--text-main)]">
              {displayName.trim() || 'Slayer Player'}
            </h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              {bio.trim() || 'No bio added yet.'}
            </p>
          </div>
        </div>
      </div>

      {/* Synchronized Avatar Picker */}
      <ProfilePicturePicker
        uid={uid}
        displayName={displayName.trim() || profile?.displayName || 'Player'}
        currentAvatarUrl={avatarUrl}
        currentPublicId={avatarPublicId}
        title="Profile Picture"
        commitAvatar={async (next) => {
          if (!uid) throw new Error('Not signed in.');
          try {
            return await updatePlayerAvatarAtomic(uid, {
              ...next,
              expectedPreviousPublicId: avatarPublicId ?? null,
              expectedPreviousAvatarUrl: avatarUrl ?? null,
            });
          } catch (error) {
            if (isAvatarConcurrencyConflictError(error)) {
              void Promise.all([fetchPublicProfile(uid), refreshProfile()]).then(([pub]) => {
                if (pub) {
                  setAvatarUrl(pub.avatarUrl ?? null);
                  setAvatarPublicId(pub.profilePicturePublicId ?? null);
                }
              });
            }
            throw error;
          }
        }}
        onAvatarChanged={async (next) => {
          setAvatarUrl(next.avatarUrl);
          setAvatarPublicId(next.profilePicturePublicId);
          await refreshProfile();
          showToast(
            next.avatarUrl ? 'Profile picture updated.' : 'Profile picture removed.',
            'success',
            'Avatar Saved',
          );
        }}
      />

      {/* Edit Form */}
      <form onSubmit={handleSubmit} className="glass-panel space-y-5 rounded-3xl p-6 sm:p-8">
        {formError && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-sm text-red-200"
          >
            {formError}
          </div>
        )}

        <div>
          <label htmlFor="profile-display-name" className="block text-sm font-semibold text-[var(--text-main)]">
            Display Name
          </label>
          <input
            id="profile-display-name"
            type="text"
            required
            maxLength={MAX_DISPLAY_NAME_LENGTH}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            className="mt-1.5 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-sm text-[var(--text-main)] focus:border-[var(--accent)] focus:outline-none"
          />
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {displayName.length}/{MAX_DISPLAY_NAME_LENGTH} characters
          </p>
        </div>

        <div>
          <label htmlFor="profile-bio" className="block text-sm font-semibold text-[var(--text-main)]">
            Bio
          </label>
          <textarea
            id="profile-bio"
            rows={3}
            maxLength={MAX_BIO_LENGTH}
            value={bio}
            onChange={(event) => setBio(event.target.value)}
            placeholder="Share your favorite genres or Slayer Studios titles..."
            className="mt-1.5 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
          />
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {bio.length}/{MAX_BIO_LENGTH} characters
          </p>
        </div>

        <div>
          <label htmlFor="profile-banner-url" className="block text-sm font-semibold text-[var(--text-main)]">
            Banner URL (HTTPS optional)
          </label>
          <input
            id="profile-banner-url"
            type="url"
            maxLength={MAX_URL_LENGTH}
            value={bannerUrl}
            onChange={(event) => setBannerUrl(event.target.value)}
            placeholder="https://..."
            className="mt-1.5 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-sm text-[var(--text-main)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        <div className="flex items-start justify-between gap-4 rounded-2xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] p-4">
          <div>
            <p className="text-sm font-semibold text-[var(--text-main)]">
              Make Profile Public
            </p>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              Off by default for your privacy. When enabled, other players can view your display
              name, bio, avatar, and banner at <code>/players/{uid}</code>.
            </p>
          </div>
          <label className="relative inline-flex cursor-pointer items-center">
            <input
              type="checkbox"
              checked={isPublic}
              onChange={(event) => setIsPublic(event.target.checked)}
              aria-label="Make profile public"
              className="peer sr-only"
            />
            <span className="h-6 w-11 rounded-full bg-[var(--glass-border)] transition peer-checked:bg-[var(--accent)] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--accent)]" />
            <span className="pointer-events-none absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition peer-checked:translate-x-5" />
          </label>
        </div>

        {/* Featured Achievements */}
        <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-main)]">
                <Award className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                <span>Featured Achievements</span>
              </p>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Pin up to {MAX_FEATURED_ACHIEVEMENTS} verified unlocked achievements to display on
                your public profile.
              </p>
            </div>
            <Link
              to="/achievements"
              className="text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              Browse achievements
            </Link>
          </div>

          {unlockedAchievements.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {unlockedAchievements.map((unlock) => {
                const def = defMap.get(unlock.achievementId);
                const label = def?.title ?? unlock.achievementId;
                const selected = featuredAchievementIds.includes(unlock.achievementId);
                const disabled = !selected && featuredAchievementIds.length >= MAX_FEATURED_ACHIEVEMENTS;
                return (
                  <button
                    key={unlock.achievementId}
                    type="button"
                    disabled={disabled}
                    aria-pressed={selected}
                    onClick={() => toggleFeaturedAchievement(unlock.achievementId)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--accent)]'
                        : 'border-[var(--glass-border)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-main)]'
                    } disabled:opacity-45`}
                  >
                    <Award className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="mt-3 text-xs text-[var(--text-secondary)]">
              No achievements unlocked yet. Only verified unlocked achievements can be pinned.
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-[var(--glass-border)] pt-5">
          <p className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <span>Email and account settings remain strictly private.</span>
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
            Save Profile
          </button>
        </div>
      </form>
    </div>
  );
}
