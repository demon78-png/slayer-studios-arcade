import type { ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';

interface AdminSectionHeaderProps {
  title: string;
  description: string;
  onRefresh?: () => void;
  refreshing?: boolean;
  actions?: ReactNode;
}

export function AdminSectionHeader({
  title,
  description,
  onRefresh,
  refreshing = false,
  actions,
}: AdminSectionHeaderProps) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="gradient-text text-2xl font-extrabold tracking-tight sm:text-3xl">
          {title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm text-[var(--text-secondary)]">{description}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)] disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        )}
        {actions}
      </div>
    </div>
  );
}
