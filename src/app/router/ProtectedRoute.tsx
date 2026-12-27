import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { Loader2, ShieldAlert } from 'lucide-react';
import { useAuth } from '../providers/AuthProvider';

export function RequireAuth() {
  const { user, authReady } = useAuth();
  const location = useLocation();

  if (!authReady) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-7 w-7 animate-spin text-[var(--accent)]" aria-label="Loading account" />
      </div>
    );
  }

  if (!user) {
    const returnTo = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?redirect=${encodeURIComponent(returnTo)}`} replace />;
  }

  return <Outlet />;
}

export function RequireAdmin() {
  const { user, isAdmin, authReady } = useAuth();
  const location = useLocation();

  if (!authReady) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-7 w-7 animate-spin text-[var(--accent)]" aria-label="Checking permissions" />
      </div>
    );
  }

  if (!user) {
    const returnTo = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?redirect=${encodeURIComponent(returnTo)}`} replace />;
  }

  // Note: UX gate only. Real data access is strictly enforced by firestore.rules.
  if (!isAdmin) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-lg items-center justify-center px-4 py-12">
        <div className="glass-panel rounded-3xl p-8 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
            <ShieldAlert className="h-7 w-7" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-bold">Admin Access Required</h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            This area is restricted to verified Slayer Studios administrators. Firestore Security
            Rules independently block unauthorized reads and writes.
          </p>
          <Link
            to="/dashboard"
            className="btn-gradient mt-6 inline-flex items-center justify-center rounded-full px-6 py-2.5 text-sm font-semibold"
          >
            Go to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  return <Outlet />;
}
