import { Link } from 'react-router-dom';
import {
  Compass,
  FileText,
  Gamepad2,
  HelpCircle,
  Info,
  Mail,
  Shield,
  Trophy,
} from 'lucide-react';
import { PWAInstallButton } from '../ui/PWAInstallButton';

export function Footer() {
  return (
    <footer className="mt-16 border-t border-[var(--glass-border)] bg-[var(--footer-bg)] backdrop-blur-xl">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2">
            <Link to="/" className="inline-flex items-center gap-2.5 text-2xl font-black">
              <span className="btn-gradient flex h-9 w-9 items-center justify-center rounded-xl">
                <Gamepad2 className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className="gradient-text">SLAYER ARCADE</span>
            </Link>
            <p className="mt-3 max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
              Play. Compete. Conquer. The official online gaming platform of Slayer Studios — built
              for fast discovery, fair progression, and clean cross-device play.
            </p>
            <div className="mt-4">
              <PWAInstallButton compact />
            </div>
          </div>

          <div>
            <h2 className="text-sm font-semibold tracking-wider text-[var(--text-main)] uppercase">
              Platform
            </h2>
            <ul className="mt-4 space-y-2.5 text-sm">
              <li>
                <Link
                  to="/explore"
                  className="inline-flex items-center gap-2 text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                >
                  <Compass className="h-4 w-4" aria-hidden="true" />
                  Explore Games
                </Link>
              </li>
              <li>
                <Link
                  to="/leaderboards"
                  className="inline-flex items-center gap-2 text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                >
                  <Trophy className="h-4 w-4" aria-hidden="true" />
                  Leaderboards
                </Link>
              </li>
              <li>
                <Link
                  to="/about"
                  className="inline-flex items-center gap-2 text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                >
                  <Info className="h-4 w-4" aria-hidden="true" />
                  About Slayer Studios
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h2 className="text-sm font-semibold tracking-wider text-[var(--text-main)] uppercase">
              Support &amp; Legal
            </h2>
            <ul className="mt-4 space-y-2.5 text-sm">
              <li>
                <Link
                  to="/contact"
                  className="inline-flex items-center gap-2 text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                >
                  <Mail className="h-4 w-4" aria-hidden="true" />
                  Contact
                </Link>
              </li>
              <li>
                <Link
                  to="/faq"
                  className="inline-flex items-center gap-2 text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                >
                  <HelpCircle className="h-4 w-4" aria-hidden="true" />
                  FAQ
                </Link>
              </li>
              <li>
                <Link
                  to="/privacy"
                  className="inline-flex items-center gap-2 text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                >
                  <Shield className="h-4 w-4" aria-hidden="true" />
                  Privacy Policy (Draft)
                </Link>
              </li>
              <li>
                <Link
                  to="/terms"
                  className="inline-flex items-center gap-2 text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                >
                  <FileText className="h-4 w-4" aria-hidden="true" />
                  Terms of Service (Draft)
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-col items-center justify-between gap-3 border-t border-[var(--glass-border)] pt-6 text-center text-xs text-[var(--text-secondary)] sm:flex-row sm:text-left">
          <p>&copy; 2026 Slayer Studios. All rights reserved.</p>
          <p>UI foundation adapted from Okay Arcade (MIT License &copy; 2026 Andreas Agouridis).</p>
        </div>
      </div>
    </footer>
  );
}
