import { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import {
  ArrowLeft,
  Award,
  BarChart3,
  Calendar,
  FileText,
  FolderTree,
  Gamepad2,
  Home,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquareWarning,
  Settings,
  ShieldCheck,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../providers/AuthProvider';
import { useToast } from '../providers/ToastProvider';
import { ThemeToggle } from '../../components/ui/ThemeToggle';
import { AvatarImage } from '../../components/ui/AvatarImage';

const ADMIN_LINKS = [
  { to: '/admin', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/admin/games', label: 'Games', icon: Gamepad2, end: false },
  { to: '/admin/categories', label: 'Categories', icon: FolderTree, end: false },
  { to: '/admin/players', label: 'Players', icon: Users, end: false },
  { to: '/admin/reports', label: 'Reports & Reviews', icon: MessageSquareWarning, end: false },
  { to: '/admin/achievements', label: 'Achievements', icon: Award, end: false },
  { to: '/admin/leaderboards', label: 'Leaderboards', icon: Trophy, end: false },
  { to: '/admin/announcements', label: 'Announcements', icon: FileText, end: false },
  { to: '/admin/events', label: 'Events', icon: Calendar, end: false },
  { to: '/admin/homepage', label: 'Homepage', icon: Home, end: false },
  { to: '/admin/analytics', label: 'Analytics', icon: BarChart3, end: false },
  { to: '/admin/audit-logs', label: 'Audit Logs', icon: ShieldCheck, end: false },
  { to: '/admin/settings', label: 'Settings', icon: Settings, end: false },
] as const;

export function AdminLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { user, profile, signOut } = useAuth();
  const { showToast } = useToast();
  const displayLabel = profile?.displayName ?? user?.displayName ?? 'Admin';

  const handleSignOut = async () => {
    try {
      await signOut();
      showToast('Signed out.', 'info');
    } catch {
      showToast('Could not sign out. Please retry.', 'error');
    }
  };

  return (
    <div className="flex min-h-screen bg-[var(--bg)] text-[var(--text-main)]">
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-[var(--glass-border)] bg-[var(--surface)] transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-[var(--glass-border)] px-4">
          <Link to="/admin" className="flex items-center gap-2 font-black">
            <span className="btn-gradient flex h-8 w-8 items-center justify-center rounded-lg">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="gradient-text text-base">Slayer Admin</span>
          </Link>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close admin sidebar"
            className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--glass-bg)] lg:hidden"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <nav aria-label="Admin navigation" className="flex-1 space-y-1 overflow-y-auto p-3">
          {ADMIN_LINKS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={() => setSidebarOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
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

        <div className="border-t border-[var(--glass-border)] p-3">
          <Link
            to="/"
            className="flex items-center gap-2 rounded-xl px-3 py-2 text-sm text-[var(--text-secondary)] transition hover:bg-[var(--glass-bg)] hover:text-[var(--text-main)]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to Arcade
          </Link>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-[var(--glass-border)] bg-[var(--surface)]/90 px-4 backdrop-blur-xl sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open admin sidebar"
              className="rounded-lg border border-[var(--glass-border)] p-2 text-[var(--text-main)] lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <span className="text-sm font-medium text-[var(--text-secondary)]">
              Slayer Admin — Role-Verified Console
            </span>
          </div>
          <div className="flex items-center gap-2.5">
            <Link
              to="/admin/settings"
              aria-label="Admin profile and settings"
              className="inline-flex items-center gap-2 rounded-lg px-1.5 py-1 transition hover:bg-[var(--glass-bg)]"
            >
              <AvatarImage
                src={profile?.photoUrl ?? null}
                displayName={displayLabel}
                alt={`${displayLabel} avatar`}
                size="sm"
                variant="circle"
              />
              {user?.email && (
                <span className="hidden max-w-[180px] truncate text-xs text-[var(--text-secondary)] sm:inline">
                  {user.email}
                </span>
              )}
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
        </header>
        <main className="flex-1 p-4 sm:p-6 lg:p-8">
          <Outlet key={user?.uid ?? 'anonymous'} />
        </main>
      </div>
    </div>
  );
}
