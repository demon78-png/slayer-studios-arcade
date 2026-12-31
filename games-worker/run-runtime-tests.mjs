import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Fail-closed runner for Games Worker native workerd / Miniflare runtime tests.
 *
 * Guarantees the release gate NEVER reports green when:
 *   - `miniflare` / `workerd` is missing
 *   - Vitest exits non-zero
 *   - Zero tests executed
 *   - Any test failed, was skipped, or was left as TODO
 */
const require = createRequire(import.meta.url);

for (const pkg of ['miniflare', 'workerd']) {
  try {
    const pkgPath = require.resolve(`${pkg}/package.json`);
    const meta = JSON.parse(readFileSync(pkgPath, 'utf8'));
    console.log(`[runtime-gate] Found ${pkg}@${meta.version}`);
  } catch {
    console.error(`[runtime-gate] BLOCKED: Required dev dependency "${pkg}" is not installed.`);
    console.error('[runtime-gate] Refusing to report a passing runtime verification gate.');
    process.exit(1);
  }
}

const tempDir = mkdtempSync(join(tmpdir(), 'slayer-games-rt-'));
const reportPath = join(tempDir, 'vitest-runtime-report.json');
let exitCode = 0;

try {
  const result = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    [
      'vitest',
      'run',
      'games-worker/gamesWorker.runtime.test.ts',
      '--reporter=verbose',
      '--reporter=json',
      `--outputFile=${reportPath}`,
    ],
    {
      stdio: 'inherit',
      env: process.env,
    },
  );

  if (result.error) {
    console.error(`[runtime-gate] FAILED to spawn Vitest: ${result.error.message}`);
    exitCode = 1;
  } else {
    let report;
    try {
      report = JSON.parse(readFileSync(reportPath, 'utf8'));
    } catch (err) {
      console.error(`[runtime-gate] FAILED to read Vitest JSON report: ${err instanceof Error ? err.message : String(err)}`);
      exitCode = 1;
    }

    if (exitCode === 0 && report) {
      const total = Number(report.numTotalTests ?? 0);
      const passed = Number(report.numPassedTests ?? 0);
      const failed = Number(report.numFailedTests ?? 0);
      const skipped = Number(report.numPendingTests ?? 0);
      const todo = Number(report.numTodoTests ?? 0);

      console.log(
        `[runtime-gate] Summary: total=${total} passed=${passed} failed=${failed} skipped=${skipped} todo=${todo}`,
      );

      if (result.status !== 0) {
        console.error(`[runtime-gate] FAILED: Vitest exited with status ${result.status}.`);
        exitCode = result.status ?? 1;
      } else if (total === 0) {
        console.error('[runtime-gate] FAILED: Zero runtime tests were executed.');
        exitCode = 1;
      } else if (failed > 0 || skipped > 0 || todo > 0 || passed !== total) {
        console.error(
          `[runtime-gate] FAILED: Release gate requires 100% passed tests with zero skipped/todo (failed=${failed}, skipped=${skipped}, todo=${todo}).`,
        );
        exitCode = 1;
      } else {
        console.log(`[runtime-gate] PASS: All ${passed}/${total} native runtime tests passed with zero skips.`);
      }
    }
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

if (exitCode !== 0) {
  process.exit(exitCode);
}
