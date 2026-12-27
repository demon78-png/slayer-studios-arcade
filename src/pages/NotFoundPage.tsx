import { Link } from 'react-router-dom';
import { Compass, Gamepad2 } from 'lucide-react';

export function NotFoundPage() {
  return (
    <section className="mx-auto flex max-w-2xl flex-col items-center justify-center px-4 py-20 text-center sm:px-6">
      <div className="glass-panel mb-6 flex h-20 w-20 items-center justify-center rounded-3xl">
        <Gamepad2 className="h-10 w-10 text-[var(--accent)]" aria-hidden="true" />
      </div>
      <p className="text-sm font-bold tracking-[0.2em] text-[var(--pink)] uppercase">Error 404</p>
      <h1 className="mt-2 text-3xl font-black text-[var(--text-main)] sm:text-4xl">
        Page Not Found
      </h1>
      <p className="mt-3 max-w-md text-sm text-[var(--text-secondary)]">
        The route you requested does not exist on Slayer Arcade. Return to the homepage or explore
        the catalog shell.
      </p>
      <div className="mt-7 flex flex-wrap justify-center gap-3">
        <Link
          to="/"
          className="btn-gradient inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold"
        >
          Back to Home
        </Link>
        <Link
          to="/explore"
          className="glass-panel inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold text-[var(--text-main)] transition hover:border-[var(--accent)]"
        >
          <Compass className="h-4 w-4" aria-hidden="true" />
          Explore
        </Link>
      </div>
    </section>
  );
}
