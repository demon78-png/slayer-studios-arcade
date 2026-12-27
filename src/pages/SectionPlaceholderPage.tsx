import { Link } from 'react-router-dom';
import { ArrowLeft, Layers } from 'lucide-react';

interface SectionPlaceholderPageProps {
  title: string;
  phase: string;
  description: string;
  backTo?: string;
  backLabel?: string;
}

export function SectionPlaceholderPage({
  title,
  phase,
  description,
  backTo = '/',
  backLabel = 'Back to Home',
}: SectionPlaceholderPageProps) {
  return (
    <section className="mx-auto max-w-4xl px-4 py-14 sm:px-6 lg:px-8">
      <div className="glass-panel rounded-3xl p-8 sm:p-10">
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--primary)]/50 bg-[var(--primary)]/15 px-3.5 py-1 text-xs font-semibold text-[var(--secondary)]">
          <Layers className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Scheduled for {phase}</span>
        </div>
        <h1 className="mt-4 text-3xl font-extrabold text-[var(--text-main)]">{title}</h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">
          {description}
        </p>
        <Link
          to={backTo}
          className="mt-6 inline-flex items-center gap-2 rounded-full border border-[var(--glass-border)] bg-[var(--surface-elevated)] px-5 py-2.5 text-sm font-medium text-[var(--text-main)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {backLabel}
        </Link>
      </div>
    </section>
  );
}
