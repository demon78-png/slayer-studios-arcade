import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from '../../app/providers/ThemeProvider';

export function ThemeToggle() {
  const { preference, cycleTheme } = useTheme();

  const label =
    preference === 'dark'
      ? 'Theme: Dark (click to switch to Light)'
      : preference === 'light'
        ? 'Theme: Light (click to switch to System)'
        : 'Theme: System (click to switch to Dark)';

  const Icon = preference === 'dark' ? Moon : preference === 'light' ? Sun : Monitor;

  return (
    <button
      type="button"
      onClick={cycleTheme}
      aria-label={label}
      title={label}
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-main)] transition hover:scale-105 hover:border-[var(--accent)] hover:text-[var(--accent)]"
    >
      <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
    </button>
  );
}
