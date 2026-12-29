import { useEffect, useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import {
  Calendar,
  Compass,
  Gamepad2,
  Home,
  LogIn,
  LogOut,
  Megaphone,
  Menu,
  ShieldCheck,
  Trophy,
  X,
} from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useToast } from '../../app/providers/ToastProvider';
import { PWAInstallButton } from '../ui/PWAInstallButton';
import { ThemeToggle } from '../ui/ThemeToggle';
import { AvatarImage } from '../ui/AvatarImage';

const NAV_ITEMS = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/explore', label: 'Explore', icon: Compass, end: false },
  { to: '/leaderboards', label: 'Leaderboards', icon: Trophy, end: false },
  { to: '/events', label: 'Events', icon: Calendar, end: false },
  { to: '/announcements', label: 'News', icon: Megaphone, end: false },
] as const;

export function Navbar() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { user, profile, isAdmin, signOut } = useAuth();
  const { showToast } = useToast();

  useEffect(() => {
    if (!mobileOpen) {
      return undefined;
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [mobileOpen]);

  const handleSignOut = async () => {
    setMobileOpen(false);
    try {
      await signOut();
      showToast('Signed out.', 'info');
    } catch {
      showToast('Could not sign out. Please retry.', 'error');
    }
  };

  const displayLabel = profile?.displayName ?? user?.displayName ?? 'Player';

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--glass-border)] bg-[var(--nav-bg)] backdrop-blur-xl">
      <nav
        aria-label="Primary navigation"
        className="mx-auto flex h-[72px] max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8"
      >
        <Link
          to="/"
          className="flex shrink-0 items-center gap-2.5 text-xl font-black tracking-tight sm:text-2xl"
        >
          <span className="btn-gradient flex h-9 w-9 items-center justify-center rounded-xl">
            <Gamepad2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="gradient-text">Slayer Arcade</span>
        </Link>

        <div className="hidden items-center gap-1 lg:flex">
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition ${
                  isActive
                    ? 'bg-[var(--glass-bg-hover)] text-[var(--accent)]'
                    : 'text-[var(--text-main)] hover:bg-[var(--glass-bg)] hover:text-[var(--accent)]'
                }`
              }
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </div>

        <div className="flex items-center gap-2.5">
          {user ? (
            <div className="hidden items-center gap-2 sm:flex">
              {isAdmin && (
                <Link
                  to="/admin"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 py-2 text-xs font-semibold text-[var(--accent)] transition hover:border-[var(--accent)]"
                >
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Admin</span>
                </Link>
              )}
              <Link
                to="/dashboard"
                className="inline-flex items-center gap-2 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] py-1.5 pr-3.5 pl-1.5 text-sm font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                <AvatarImage
                  src={profile?.photoUrl ?? null}
                  displayName={displayLabel}
                  alt={`${displayLabel} avatar`}
                  size="xs"
                  variant="circle"
                />
                <span className="max-w-[120px] truncate">{displayLabel}</span>
              </Link>
              <button
                type="button"
                onClick={handleSignOut}
                aria-label="Sign out"
                title="Sign out"
                className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-main)] transition hover:border-red-400 hover:text-red-400"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <Link
              to="/login"
              className="btn-gradient hidden items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition hover:-translate-y-0.5 sm:inline-flex"
            >
              <LogIn className="h-4 w-4" aria-hidden="true" />
              <span>Sign In</span>
            </Link>
          )}
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setMobileOpen((open) => !open)}
            aria-expanded={mobileOpen}
            aria-controls="mobile-nav-drawer"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] lg:hidden"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </nav>

      {mobileOpen && (
        <div
          id="mobile-nav-drawer"
          className="border-t border-[var(--glass-border)] bg-[var(--surface)]/95 px-4 py-4 backdrop-blur-xl lg:hidden"
        >
          <div className="flex flex-col gap-1.5">
            {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                onClick={() => setMobileOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-xl px-4 py-3 text-sm font-medium transition ${
                    isActive
                      ? 'bg-[var(--glass-bg-hover)] text-[var(--accent)]'
                      : 'text-[var(--text-main)] hover:bg-[var(--glass-bg)]'
                  }`
                }
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{label}</span>
              </NavLink>
            ))}
            <div className="mt-2 flex flex-col gap-2 border-t border-[var(--glass-border)] pt-3">
              {user ? (
                <>
                  <Link
                    to="/dashboard"
                    onClick={() => setMobileOpen(false)}
                    className="btn-gradient flex w-full items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold"
                  >
                    <AvatarImage
                      src={profile?.photoUrl ?? null}
                      displayName={displayLabel}
                      alt={`${displayLabel} avatar`}
                      size="xs"
                      variant="circle"
                    />
                    <span className="truncate">Dashboard ({displayLabel})</span>
                  </Link>
                  {isAdmin && (
                    <Link
                      to="/admin"
                      onClick={() => setMobileOpen(false)}
                      className="flex w-full items-center justify-center gap-2 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--accent)]"
                    >
                      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                      <span>Admin Console</span>
                    </Link>
                  )}
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="flex w-full items-center justify-center gap-2 rounded-full border border-[var(--glass-border)] px-4 py-2.5 text-sm font-medium text-[var(--text-main)]"
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                </>
              ) : (
                <Link
                  to="/login"
                  onClick={() => setMobileOpen(false)}
                  className="btn-gradient flex w-full items-center justify-center gap-2 rounded-full px-4 py-3 text-sm font-semibold"
                >
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                  <span>Sign In</span>
                </Link>
              )}
              <div className="flex justify-center pt-1">
                <PWAInstallButton compact />
              </div>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
