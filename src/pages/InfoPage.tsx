import { Link } from 'react-router-dom';
import { ArrowLeft, AlertTriangle } from 'lucide-react';

interface InfoSection {
  heading: string;
  body: string;
}

interface InfoPageProps {
  title: string;
  subtitle: string;
  isDraftLegal?: boolean;
  sections: readonly InfoSection[];
}

export function InfoPage({ title, subtitle, isDraftLegal = false, sections }: InfoPageProps) {
  return (
    <article className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
      <Link
        to="/"
        className="mb-6 inline-flex items-center gap-2 text-sm font-medium text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to Home
      </Link>

      <div className="glass-panel rounded-3xl p-7 sm:p-10">
        <h1 className="gradient-text text-3xl font-black sm:text-4xl">{title}</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">{subtitle}</p>

        {isDraftLegal && (
          <div className="mt-6 flex items-start gap-3 rounded-2xl border border-[var(--gold)]/50 bg-[var(--gold)]/10 p-4 text-sm text-[var(--text-main)]">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-[var(--gold)]"
              aria-hidden="true"
            />
            <p>
              <strong>Draft Notice:</strong> This legal document is a starter placeholder and must
              be reviewed and approved before production publication.
            </p>
          </div>
        )}

        <div className="mt-8 space-y-6">
          {sections.map((section) => (
            <section key={section.heading}>
              <h2 className="border-b border-[var(--glass-border)] pb-2 text-lg font-bold text-[var(--accent)]">
                {section.heading}
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">
                {section.body}
              </p>
            </section>
          ))}
        </div>
      </div>
    </article>
  );
}
