import { useEffect, useMemo, useRef } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Gamepad2, Loader2, LogIn, ShieldCheck } from 'lucide-react';
import { useAuth } from '../app/providers/AuthProvider';
import { useToast } from '../app/providers/ToastProvider';

interface AuthPageProps {
  mode: 'login' | 'register';
}

function getSafeRedirect(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) {
    return '/dashboard';
  }
  return raw;
}

export function AuthPage({ mode }: AuthPageProps) {
  const { user, authReady, authBusy, authError, signInWithGoogle, clearAuthError } = useAuth();
  const { showToast } = useToast();
  const [searchParams] = useSearchParams();
  const pendingSignInToastRef = useRef(false);

  const redirectTo = useMemo(
    () => getSafeRedirect(searchParams.get('redirect')),
    [searchParams],
  );

  useEffect(() => {
    if (authReady && user && pendingSignInToastRef.current) {
      pendingSignInToastRef.current = false;
      showToast('Signed in to Slayer Arcade.', 'success');
    }
  }, [authReady, showToast, user]);

  if (authReady && user) {
    return <Navigate to={redirectTo} replace />;
  }

  const isRegister = mode === 'register';

  const handleGoogleSignIn = async () => {
    clearAuthError();
    pendingSignInToastRef.current = true;
    try {
      await signInWithGoogle();
    } catch {
      pendingSignInToastRef.current = false;
      // Friendly error state is rendered inline via authError.
    }
  };

  return (
    <section className="mx-auto flex min-h-[70vh] max-w-lg items-center justify-center px-4 py-12 sm:px-6">
      <div className="glass-panel w-full rounded-3xl p-7 sm:p-10">
        <div className="mb-6 flex flex-col items-center text-center">
          <span className="btn-gradient mb-4 flex h-12 w-12 items-center justify-center rounded-2xl">
            <Gamepad2 className="h-6 w-6" aria-hidden="true" />
          </span>
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">
            {isRegister ? 'Create Your Slayer Account' : 'Sign In to Slayer Arcade'}
          </h1>
          <p className="mt-2 max-w-sm text-sm text-[var(--text-secondary)]">
            {isRegister
              ? 'Save favorites, track progress, and unlock your player dashboard. Guest play always stays free.'
              : 'Continue with your Google account to access your dashboard, synced profile, and saved preferences.'}
          </p>
        </div>

        {authError && (
          <div
            role="alert"
            className="mb-5 flex items-start gap-2.5 rounded-2xl border border-red-500/30 bg-red-500/10 p-3.5 text-sm text-red-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
            <span>{authError}</span>
          </div>
        )}

        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={!authReady || authBusy}
          className="btn-gradient flex w-full items-center justify-center gap-2.5 rounded-full px-5 py-3.5 text-sm font-semibold transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {authBusy || !authReady ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <LogIn className="h-4 w-4" aria-hidden="true" />
          )}
          <span>{isRegister ? 'Continue with Google' : 'Sign in with Google'}</span>
        </button>

        <div className="mt-6 space-y-2.5 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4 text-xs text-[var(--text-secondary)]">
          <div className="flex items-start gap-2">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <p>
              New accounts start with a standard player profile and private visibility by default.
              Local guest favorites are never uploaded silently.
            </p>
          </div>
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <p>
              This browser may keep you signed in. Sign out when using a shared device.
            </p>
          </div>
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <p>
              By continuing, you acknowledge the draft{' '}
              <Link to="/terms" className="text-[var(--accent)] underline hover:opacity-80">
                Terms of Service
              </Link>{' '}
              and{' '}
              <Link to="/privacy" className="text-[var(--accent)] underline hover:opacity-80">
                Privacy Policy
              </Link>
              .
            </p>
          </div>
        </div>

        <p className="mt-5 text-center text-xs text-[var(--text-secondary)]">
          {isRegister ? 'Already have an account?' : 'New to Slayer Arcade?'}{' '}
          <Link
            to={
              isRegister
                ? `/login${redirectTo !== '/dashboard' ? `?redirect=${encodeURIComponent(redirectTo)}` : ''}`
                : `/register${redirectTo !== '/dashboard' ? `?redirect=${encodeURIComponent(redirectTo)}` : ''}`
            }
            className="font-semibold text-[var(--accent)] hover:underline"
          >
            {isRegister ? 'Sign in' : 'Create account'}
          </Link>
        </p>

        <p className="mt-3 text-center text-[11px] text-[var(--text-secondary)]/80">
          Google Sign-In is currently enabled for this Firebase project. Email/Password can be
          enabled later in the Firebase Console if needed.
        </p>
      </div>
    </section>
  );
}
