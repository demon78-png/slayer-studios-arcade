import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { useToast } from './ToastProvider';

interface OnlineContextValue {
  isOnline: boolean;
  checking: boolean;
  retryConnection: () => void;
}

const OnlineContext = createContext<OnlineContextValue | null>(null);

export function OnlineStatusProvider({ children }: { children: ReactNode }) {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [checking, setChecking] = useState(false);
  const { showToast } = useToast();

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      showToast("You're back online.", 'success', 'Connected');
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [showToast]);

  const retryConnection = useCallback(() => {
    setChecking(true);
    window.setTimeout(() => {
      const onlineNow = navigator.onLine;
      setIsOnline(onlineNow);
      setChecking(false);
      if (onlineNow) {
        showToast('Connection restored.', 'success', 'Connected');
      }
    }, 600);
  }, [showToast]);

  const value = useMemo<OnlineContextValue>(
    () => ({ isOnline, checking, retryConnection }),
    [isOnline, checking, retryConnection],
  );

  return (
    <OnlineContext.Provider value={value}>
      {children}
      {!isOnline && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="offline-heading"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--bg)]/95 p-6 backdrop-blur-xl"
        >
          <div className="glass-panel max-w-md rounded-3xl p-8 text-center shadow-[var(--shadow-lg)]">
            <div className="mx-auto mb-5 flex h-20 w-20 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--surface-elevated)]">
              <WifiOff className="h-9 w-9 text-[var(--accent)]" aria-hidden="true" />
            </div>
            <h2 id="offline-heading" className="gradient-text text-2xl font-extrabold">
              You&apos;re Offline
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">
              No internet connection detected. Check your Wi-Fi or mobile data and try again. Local
              preferences remain saved on this device.
            </p>
            <button
              type="button"
              onClick={retryConnection}
              disabled={checking}
              className="btn-gradient mt-6 inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold transition disabled:opacity-60"
            >
              <RefreshCw
                className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {checking ? 'Checking...' : 'Retry Connection'}
            </button>
          </div>
        </div>
      )}
    </OnlineContext.Provider>
  );
}

export function useOnlineStatus(): OnlineContextValue {
  const context = useContext(OnlineContext);
  if (!context) {
    throw new Error('useOnlineStatus must be used inside OnlineStatusProvider');
  }
  return context;
}
