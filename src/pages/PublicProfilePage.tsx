import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Award, Globe, Loader2, Lock, User } from 'lucide-react';
import { useAuth } from '../app/providers/AuthProvider';
import { STARTER_ACHIEVEMENTS } from '../data/achievements';
import { fetchPublicProfile } from '../services/player/playerService';
import type { PublicPlayerProfile } from '../types/auth';

export function PublicProfilePage() {
  const { uid = '' } = useParams<{ uid: string }>();
  const { user, authReady } = useAuth();

  const [profile, setProfile] = useState<PublicPlayerProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  const isSelf = Boolean(user && user.uid === uid);

  useEffect(() => {
    if (!authReady || !uid) return;
    let active = true;
    setLoading(true);
    setUnavailable(false);

    fetchPublicProfile(uid)
      .then((data) => {
        if (!active) return;
        if (!data) {
          setUnavailable(true);
        } else {
          setProfile(data);
        }
      })
      .catch(() => {
        if (active) setUnavailable(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [authReady, uid]);

  if (loading) {
    return (
      <div className="flex min-h-[55vh] items-center justify-center">
        <Loader2 className="h-7 w-7 animate-spin text-[var(--accent)]" aria-label="Loading player profile" />
      </div>
    );
  }

  if (unavailable || !profile) {
    return (
      <section className="mx-auto max-w-xl px-4 py-20 text-center">
        <div className="glass-panel rounded-3xl p-10">
          <Lock className="mx-auto h-10 w-10 text-[var(--accent)]" aria-hidden="true" />
          <h1 className="mt-4 text-2xl font-black text-[var(--text-main)]">Profile Unavailable</h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            This player profile is private or does not exist.
          </p>
          <Link
            to="/explore"
            className="btn-gradient mt-6 inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Explore Games
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <Link
        to="/explore"
        className="mb-5 inline-flex items-center gap-2 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--accent)]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to Explore
      </Link>

      <div className="glass-panel overflow-hidden rounded-3xl">
        <div
          className="relative h-36 w-full bg-gradient-to-r from-[#6c5ce7] to-[#00cec9] sm:h-48"
          style={
            profile.bannerUrl
              ? {
                  backgroundImage: `url(${profile.bannerUrl})`,
                  backgroundSize: 'cover',
                  backgroundPosition: 'center',
                }
              : undefined
          }
        >
          <div aria-hidden="true" className="absolute inset-0 bg-black/25" />
          <span className="absolute top-4 right-4 inline-flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1 text-xs font-semibold text-white backdrop-blur-sm">
            {profile.isPublic ? (
              <>
                <Globe className="h-3.5 w-3.5 text-[#2ed573]" aria-hidden="true" />
                Public Profile
              </>
            ) : (
              <>
                <Lock className="h-3.5 w-3.5 text-[var(--gold)]" aria-hidden="true" />
                Private (Only You)
              </>
            )}
          </span>
        </div>

        <div className="flex flex-col gap-5 p-6 sm:flex-row sm:items-start sm:justify-between sm:p-8">
          <div className="flex items-start gap-4">
            <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[var(--glass-border)] bg-[var(--surface-elevated)] text-2xl font-black text-[var(--accent)]">
              {profile.avatarUrl ? (
                <img
                  src={profile.avatarUrl}
                  alt={`${profile.displayName} avatar`}
                  className="h-full w-full object-cover"
                />
              ) : (
                <User className="h-9 w-9" aria-hidden="true" />
              )}
            </div>
            <div>
              <h1 className="text-2xl font-black text-[var(--text-main)]">{profile.displayName}</h1>
              <p className="mt-2 max-w-lg text-sm leading-relaxed text-[var(--text-secondary)]">
                {profile.bio ?? 'This player has not added a bio yet.'}
              </p>
            </div>
          </div>

          {isSelf && (
            <Link
              to="/profile"
              className="btn-gradient inline-flex shrink-0 items-center justify-center rounded-full px-5 py-2 text-xs font-semibold"
            >
              Edit Profile
            </Link>
          )}
        </div>

        {profile.featuredAchievementIds && profile.featuredAchievementIds.length > 0 && (
          <div className="border-t border-[var(--glass-border)] px-6 py-5 sm:px-8">
            <h2 className="flex items-center gap-2 text-xs font-bold tracking-[0.14em] text-[var(--text-secondary)] uppercase">
              <Award className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              <span>Featured Achievements</span>
            </h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {profile.featuredAchievementIds.map((achievementId) => {
                const def = STARTER_ACHIEVEMENTS.find((item) => item.id === achievementId);
                return (
                  <span
                    key={achievementId}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/35 bg-[var(--accent)]/10 px-3 py-1 text-xs font-semibold text-[var(--text-main)]"
                  >
                    <Award className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                    <span>{def?.title ?? achievementId}</span>
                  </span>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
