import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

function parseFriendlyMessage(rawMessage: string): string {
  try {
    const parsed = JSON.parse(rawMessage) as { error?: string; operationType?: string };
    if (parsed && typeof parsed.error === 'string') {
      if (parsed.error.toLowerCase().includes('permission')) {
        return 'Your account does not have permission to access this resource.';
      }
      if (parsed.error.toLowerCase().includes('quota')) {
        return 'The database free daily quota has been reached. Quota resets at midnight Pacific.';
      }
      return parsed.error;
    }
  } catch {
    // Non-JSON error message; fall through.
  }
  return rawMessage || 'An unexpected error occurred.';
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: parseFriendlyMessage(error.message),
    };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Unhandled application error:', error.message, info.componentStack);
  }

  private handleReload = () => {
    this.setState({ hasError: false, message: '' });
    window.location.assign(import.meta.env.BASE_URL);
  };

  public override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] px-4 py-12 text-[var(--text-main)]">
        <div className="glass-panel max-w-md rounded-3xl p-8 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/15 text-red-400">
            <AlertTriangle className="h-7 w-7" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-bold">Something went wrong</h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">{this.state.message}</p>
          <button
            type="button"
            onClick={this.handleReload}
            className="btn-gradient mt-6 inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>Return Home</span>
          </button>
        </div>
      </div>
    );
  }
}
