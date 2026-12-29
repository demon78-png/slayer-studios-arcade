import { ShieldCheck } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import { ProfilePicturePicker } from '../../components/media/ProfilePicturePicker';
import { firebaseProjectId, firestoreDatabaseId } from '../../lib/firebase/app';
import {
  isAvatarConcurrencyConflictError,
  updatePlayerAvatarAtomic,
} from '../../services/player/playerService';

export function AdminSettingsPage() {
  const { user, profile, refreshProfile } = useAuth();
  const { showToast } = useToast();

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <AdminSectionHeader
        title="Platform Settings"
        description="Manage your admin profile picture and inspect read-only environment identifiers and security controls."
      />

      <ProfilePicturePicker
        uid={user?.uid ?? null}
        displayName={profile?.displayName ?? user?.displayName ?? 'Admin'}
        currentAvatarUrl={profile?.photoUrl ?? null}
        currentPublicId={profile?.profilePicturePublicId ?? null}
        title="Admin Profile Picture"
        commitAvatar={async (next) => {
          if (!user?.uid) {
            throw new Error('Not signed in.');
          }
          try {
            return await updatePlayerAvatarAtomic(user.uid, {
              ...next,
              expectedPreviousPublicId: profile?.profilePicturePublicId ?? null,
              expectedPreviousAvatarUrl: profile?.photoUrl ?? null,
            });
          } catch (error) {
            if (isAvatarConcurrencyConflictError(error)) {
              void refreshProfile();
            }
            throw error;
          }
        }}
        onAvatarChanged={async (next) => {
          await refreshProfile();
          showToast(
            next.avatarUrl ? 'Profile picture updated.' : 'Profile picture removed.',
            'success',
            'Avatar Saved',
          );
        }}
      />

      <div className="glass-panel rounded-2xl p-6">
        <h2 className="text-base font-bold text-[var(--text-main)]">Firebase Connection</h2>
        <dl className="mt-4 grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
              Project ID
            </dt>
            <dd className="mt-1 font-mono text-xs text-[var(--text-main)]">{firebaseProjectId}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
              Firestore Database ID
            </dt>
            <dd className="mt-1 break-all font-mono text-xs text-[var(--text-main)]">
              {firestoreDatabaseId}
            </dd>
          </div>
        </dl>
      </div>

      <div className="glass-panel rounded-2xl p-6">
        <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-main)]">
          <ShieldCheck className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          Security Controls Active
        </h2>
        <ul className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
          <li>Default-deny Firestore ruleset deployed with ESLint verification.</li>
          <li>Verified email required for admin access and community submissions.</li>
          <li>Client writes denied on XP, levels, achievements, XP ledger, challenge claims, leaderboard entries, and audit log updates/deletes.</li>
          <li>Sandboxed game iframe with strict HTTPS allowlist and validated v1 postMessage bridge.</li>
        </ul>
      </div>
    </div>
  );
}
