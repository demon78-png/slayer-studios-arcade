import { ShieldCheck } from 'lucide-react';
import { AdminSectionHeader } from '../../components/admin/AdminSectionHeader';
import { firebaseProjectId, firestoreDatabaseId } from '../../lib/firebase/app';

export function AdminSettingsPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <AdminSectionHeader
        title="Platform Settings"
        description="Read-only environment identifiers and security posture summary. Sensitive keys and rules are never editable from client UI."
      />

      <div className="glass-panel rounded-2xl p-6">
        <h2 className="text-base font-bold text-[var(--text-main)]">Firebase Connection</h2>
        <dl className="mt-4 grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
              Project ID
            </dt>
            <dd className="mt-1 font-mono text-xs text-[var(--text-main)]">{firebaseProjectId}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
              Firestore Database ID
            </dt>
            <dd className="mt-1 break-all font-mono text-xs text-[var(--text-main)]">
              {firestoreDatabaseId}
            </dd>
          </div>
        </dl>
      </div>

      <div className="glass-panel rounded-2xl p-6">
        <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-main)]">
          <ShieldCheck className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          Security Controls Active
        </h2>
        <ul className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
          <li>Default-deny Firestore ruleset deployed with ESLint verification.</li>
          <li>Verified email required for admin access and community submissions.</li>
          <li>Client writes denied on XP, levels, achievements, XP ledger, challenge claims, leaderboard entries, and audit log updates/deletes.</li>
          <li>Sandboxed game iframe with strict HTTPS allowlist and validated v1 postMessage bridge.</li>
        </ul>
      </div>
    </div>
  );
}
