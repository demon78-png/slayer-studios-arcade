import { Link, NavLink, Outlet } from 'react-router-dom';
import {
  Award,
  Bell,
  Clock,
  Gamepad2,
  Heart,
  LayoutDashboard,
  Library,
  LogOut,
  Settings,
  ShieldCheck,
  Target,
  User,
} from 'lucide-react';
import { useAuth } from '../providers/AuthProvider';
import { useToast } from '../providers/ToastProvider';
import { ThemeToggle } from '../../components/ui/ThemeToggle';
import { AvatarImage } from '../../components/ui/AvatarImage';

const PLAYER_LINKS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/library', label: 'Library', icon: Library, end: false },
  { to: '/favorites', label: 'Favorites', icon: Heart, end: false },
  { to: '/recent', label: 'Recently Played', icon: Clock, end: false },
  { to: '/achievements', label: 'Achievements', icon: Award, end: false },
  { to: '/challenges', label: 'Challenges', icon: Target, end: false },
  { to: '/profile', label: 'Profile', icon: User, end: false },
  { to: '/notifications', label: 'Notifications', icon: Bell, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
] as const;

export function PlayerLayout() {
  const { user, profile, isAdmin, signOut } = useAuth();
  const { showToast } = useToast();

  const handleSignOut = async () => {
    try {
      await signOut();
      showToast('Signed out.', 'info');
    } catch {
      showToast('Could not sign out. Please retry.', 'error');
    }
  };

  const displayLabel = profile?.displayName ?? user?.displayName ?? 'Player';

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b border-[var(--glass-border)] bg-[var(--nav-bg)] backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link to="/" className="flex items-center gap-2 text-lg font-black">
            <span className="btn-gradient flex h-8 w-8 items-center justify-center rounded-lg">
              <Gamepad2 className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="gradient-text">Slayer Arcade</span>
          </Link>
          <div className="flex items-center gap-2.5">
            <Link
              to="/profile"
              aria-label="Player profile"
              className="inline-flex items-center gap-2 rounded-lg px-1.5 py-1 transition hover:bg-[var(--glass-bg)]"
            >
              <AvatarImage
                src={profile?.photoUrl ?? null}
                displayName={displayLabel}
                alt={`${displayLabel} avatar`}
                size="sm"
                variant="circle"
              />
              <span className="hidden max-w-[140px] truncate text-xs font-medium text-[var(--text-secondary)] md:inline">
                {displayLabel}
              </span>
            </Link>
            {isAdmin && (
              <Link
                to="/admin"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--glass-border)] px-3 py-1.5 text-xs font-semibold text-[var(--accent)] transition hover:border-[var(--accent)]"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Admin</span>
              </Link>
            )}
            <Link
              to="/explore"
              className="rounded-lg border border-[var(--glass-border)] px-3 py-1.5 text-xs font-medium text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              Browse Games
            </Link>
            <button
              type="button"
              onClick={handleSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--glass-border)] text-[var(--text-main)] transition hover:border-red-400 hover:text-red-400"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
            </button>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row lg:px-8">
        <aside className="w-full shrink-0 lg:w-60">
          <nav
            aria-label="Player account navigation"
            className="glass-panel flex gap-1 overflow-x-auto rounded-2xl p-2 lg:flex-col"
          >
            {PLAYER_LINKS.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `inline-flex shrink-0 items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                    isActive
                      ? 'bg-[var(--glass-bg-hover)] text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--glass-bg)] hover:text-[var(--text-main)]'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>
        </aside>
        <main className="min-w-0 flex-1">
          <Outlet key={user?.uid ?? 'anonymous'} />
        </main>
      </div>
    </div>
  );
}
