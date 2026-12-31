import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  abortPublishOperation,
  acquirePublishLock,
  confirmPublishOperation,
  createBuildSession,
  finalizeBuild,
  getActivePublishedBuildFile,
  getBuild,
  getPublishLock,
  getPublishState,
  listPublishOperations,
  markBuildFileUploaded,
  markOperationAmbiguous,
} from './src/d1Store';
import { signPreviewToken } from './src/previewToken';
import { putImmutableVerifiedObject } from './src/r2Store';
import type { D1DatabaseLike, R2BucketLike } from './src/types';

/**
 * M12 Phase 2A.1.2 — Native workerd / Miniflare Runtime Integration Tests
 *
 * Executes REAL Cloudflare Workers primitives inside `workerd` via Miniflare:
 *   - Native globalThis.FixedLengthStream (exact, underflow, overflow, abort)
 *   - Bundled Games Worker running inside workerd (health, kill-switch, delivery, preview headers)
 *   - Real local Miniflare R2 bucket (SHA-256, conditional duplicates, concurrent writes,
 *     object preservation, metadata, early-completion non-hang)
 *   - Real local Miniflare D1 SQLite database (actual 0001_initial.sql schema, db.batch()
 *     atomicity/rollback, 20x repeated same-game lock contention, per-game fencing,
 *     stale-token rejection, cross-build/op checks, history preservation, reconcile)
 *
 * Fails loudly when run without Miniflare (never silently skips).
 */

const TEST_ORIGIN = 'https://demon78-png.github.io';
const TEST_PROJECT = 'slayer-studio-arcade';
const TEST_PREVIEW_SECRET = 'runtime-test-preview-secret-at-least-32-chars!';
const TEST_TIMEOUT_MS = 15_000;
const D1_CONTENTION_ITERATIONS = 20;

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_HTML = new TextEncoder().encode('<!doctype html><html><body>Runtime Game</body></html>');
const SVG_PAYLOAD = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = new Uint8Array(bytes.byteLength);
  buf.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function streamFromBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function erroringStream(firstChunk: Uint8Array, msg: string): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(firstChunk);
        return;
      }
      controller.error(new Error(msg));
    },
  });
}

interface MiniflareInstance {
  dispatchFetch(input: string, init?: RequestInit): Promise<Response>;
  getD1Database(
    bindingName: string,
    workerName?: string,
  ): Promise<D1DatabaseLike & { exec(sql: string): Promise<unknown> }>;
  getR2Bucket(bindingName: string, workerName?: string): Promise<R2BucketLike>;
  dispose(): Promise<void>;
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inLineComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        current += '\n';
      }
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'") {
        if (next === "'") {
          current += next;
          i++;
        } else {
          inSingleQuote = false;
        }
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }

    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        statements.push(trimmed);
      }
      current = '';
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail.length > 0) {
    statements.push(tail);
  }
  return statements;
}

describe('games-worker native workerd / Miniflare runtime verification', () => {
  let mf: MiniflareInstance;
  let mfDisabled: MiniflareInstance;
  let db: D1DatabaseLike & { exec(sql: string): Promise<unknown> };
  let bucket: R2BucketLike;
  let tempDir: string;
  const unhandledRejections: unknown[] = [];

  const onUnhandledRejection = (reason: unknown) => {
    unhandledRejections.push(reason);
  };

  beforeAll(async () => {
    process.on('unhandledRejection', onUnhandledRejection);

    const here = dirname(fileURLToPath(import.meta.url));
    const migrationSql = readFileSync(join(here, 'migrations', '0001_initial.sql'), 'utf8');
    tempDir = mkdtempSync(join(tmpdir(), 'slayer-games-mf-'));

    // Bundle the real Games Worker + inline workerd self-test routes using esbuild
    // (installed transitively by wrangler). This executes native FixedLengthStream,
    // real workerd R2, and real workerd D1 INSIDE workerd itself.
    const esbuildSpec = 'esbuild';
    const miniflareSpec = 'miniflare';
    const esbuild = (await import(esbuildSpec)) as {
      build(opts: Record<string, unknown>): Promise<unknown>;
    };
    const { Miniflare } = (await import(miniflareSpec)) as {
      Miniflare: new (opts: Record<string, unknown>) => MiniflareInstance;
    };

    const harnessEntry = join(tempDir, 'workerd-harness.ts');
    const harnessBundle = join(tempDir, 'workerd-harness.mjs');
    const routerPath = join(here, 'src', 'router.ts').replace(/\\/g, '/');
    const r2StorePath = join(here, 'src', 'r2Store.ts').replace(/\\/g, '/');

    const { writeFileSync } = await import('node:fs');
    writeFileSync(
      harnessEntry,
      `
import { handleGamesWorkerRequest } from ${JSON.stringify(routerPath)};
import { putImmutableVerifiedObject } from ${JSON.stringify(r2StorePath)};

export default {
  async fetch(request: Request, env: Record<string, unknown>): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/__rt/fls') {
      const mode = url.searchParams.get('mode') ?? 'exact';
      const hasNative = typeof (globalThis as { FixedLengthStream?: unknown }).FixedLengthStream === 'function';
      if (!hasNative) {
        return Response.json({ ok: false, error: 'FixedLengthStream missing in workerd' }, { status: 500 });
      }
      const Fls = (globalThis as unknown as {
        FixedLengthStream: new (n: number) => { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
      }).FixedLengthStream;

      try {
        if (mode === 'exact') {
          const s = new Fls(4);
          const writer = s.writable.getWriter();
          const readAll = new Response(s.readable).arrayBuffer();
          await writer.write(new Uint8Array([1, 2, 3, 4]));
          await writer.close();
          const buf = await readAll;
          return Response.json({ ok: true, hasNative, byteLength: buf.byteLength });
        }
        if (mode === 'underflow') {
          const s = new Fls(8);
          const writer = s.writable.getWriter();
          const readAll = new Response(s.readable).arrayBuffer().catch((e: unknown) => ({ err: String(e) }));
          await writer.write(new Uint8Array([1, 2, 3, 4]));
          let closeErr: string | null = null;
          try { await writer.close(); } catch (e) { closeErr = String(e); }
          const res = await readAll;
          return Response.json({ ok: Boolean(closeErr || ('err' in res)), hasNative, closeErr, readErr: 'err' in res ? res.err : null });
        }
        if (mode === 'overflow') {
          const s = new Fls(4);
          const writer = s.writable.getWriter();
          const readAll = new Response(s.readable).arrayBuffer().catch((e: unknown) => ({ err: String(e) }));
          let writeErr: string | null = null;
          try { await writer.write(new Uint8Array([1, 2, 3, 4, 5])); } catch (e) { writeErr = String(e); }
          try { await writer.abort('overflow'); } catch { /* ignore */ }
          const res = await readAll;
          return Response.json({ ok: Boolean(writeErr || ('err' in res)), hasNative, writeErr, readErr: 'err' in res ? res.err : null });
        }
        if (mode === 'abort') {
          const s = new Fls(4);
          const writer = s.writable.getWriter();
          const readAll = new Response(s.readable).arrayBuffer().catch((e: unknown) => ({ err: String(e) }));
          await writer.write(new Uint8Array([1, 2]));
          await writer.abort(new Error('client_aborted'));
          const res = await readAll;
          return Response.json({ ok: 'err' in res, hasNative, readErr: 'err' in res ? res.err : null });
        }
        return Response.json({ ok: false, error: 'unknown mode' }, { status: 400 });
      } catch (e) {
        return Response.json({ ok: false, error: String(e) }, { status: 500 });
      }
    }

    if (url.pathname === '/__rt/r2-put' && request.method === 'POST') {
      const key = url.searchParams.get('key') ?? '';
      const sha = url.searchParams.get('sha256') ?? '';
      const expectedSize = Number(url.searchParams.get('size') ?? '0');
      const contentType = url.searchParams.get('contentType') ?? 'image/png';
      const extension = url.searchParams.get('ext') ?? '.png';
      const putRes = await putImmutableVerifiedObject({
        bucket: env.GAMES_BUCKET as Parameters<typeof putImmutableVerifiedObject>[0]['bucket'],
        objectKey: key,
        body: request.body ?? new ReadableStream({ start(c) { c.close(); } }),
        expectedSizeBytes: expectedSize,
        expectedSha256Hex: sha,
        contentType,
        extension,
      });
      return Response.json(putRes, { status: putRes.ok ? 200 : putRes.status });
    }

    return handleGamesWorkerRequest(request, env);
  },
};
`,
      'utf8',
    );

    await esbuild.build({
      entryPoints: [harnessEntry],
      outfile: harnessBundle,
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
    });

    const bundledScript = readFileSync(harnessBundle, 'utf8');

    const makeWorkerOptions = (name: string, uploadsEnabled: 'true' | 'false', dbId: string, bucketName: string) => ({
      resourcePersistencePath: join(tempDir, `persist-${name}`),
      workers: [
        {
          config: {
            name,
            compatibilityDate: '2026-12-01',
            manifest: {
              mainModule: 'index.mjs',
              modules: {
                'index.mjs': { type: 'esm', contents: bundledScript },
              },
            },
            env: {
              FIREBASE_PROJECT_ID: { type: 'text', value: TEST_PROJECT },
              ALLOWED_ORIGINS: { type: 'text', value: TEST_ORIGIN },
              GAME_UPLOADS_ENABLED: { type: 'text', value: uploadsEnabled },
              PREVIEW_TOKEN_SECRET: { type: 'text', value: TEST_PREVIEW_SECRET },
              GAMES_DB: { type: 'd1', id: dbId },
              GAMES_BUCKET: { type: 'r2', name: bucketName },
            },
          },
        },
      ],
    });

    mf = new Miniflare(
      makeWorkerOptions('games-rt-enabled', 'true', 'games-rt-enabled-db', 'games-rt-enabled-bucket'),
    );
    mfDisabled = new Miniflare(
      makeWorkerOptions('games-rt-disabled', 'false', 'games-rt-disabled-db', 'games-rt-disabled-bucket'),
    );

    db = await mf.getD1Database('GAMES_DB', 'games-rt-enabled');
    bucket = await mf.getR2Bucket('GAMES_BUCKET', 'games-rt-enabled');
    const migrationStatements = splitSqlStatements(migrationSql);
    if (migrationStatements.length !== 10) {
      throw new Error(
        `Expected exactly 10 SQL statements from games-worker/migrations/0001_initial.sql, got ${migrationStatements.length}`,
      );
    }
    await db.batch(migrationStatements.map((stmt) => db.prepare(stmt)));
  }, 30_000);

  afterAll(async () => {
    process.off('unhandledRejection', onUnhandledRejection);
    try {
      await Promise.allSettled([mf?.dispose(), mfDisabled?.dispose()]);
    } finally {
      if (tempDir) {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }
    expect(unhandledRejections).toEqual([]);
  }, 30_000);

  // ---------------------------------------------------------------------------
  // 1. Native FixedLengthStream inside real workerd
  // ---------------------------------------------------------------------------
  it(
    'native FixedLengthStream accepts exact-length body inside workerd',
    async () => {
      const res = await mf.dispatchFetch('https://games.workers.dev/__rt/fls?mode=exact');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, hasNative: true, byteLength: 4 });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'native FixedLengthStream rejects underflow inside workerd without hanging',
    async () => {
      const res = await mf.dispatchFetch('https://games.workers.dev/__rt/fls?mode=underflow');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; hasNative: boolean };
      expect(body.hasNative).toBe(true);
      expect(body.ok).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'native FixedLengthStream rejects overflow inside workerd without hanging',
    async () => {
      const res = await mf.dispatchFetch('https://games.workers.dev/__rt/fls?mode=overflow');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; hasNative: boolean };
      expect(body.hasNative).toBe(true);
      expect(body.ok).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'native FixedLengthStream propagates abort inside workerd cleanly',
    async () => {
      const res = await mf.dispatchFetch('https://games.workers.dev/__rt/fls?mode=abort');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; hasNative: boolean };
      expect(body.hasNative).toBe(true);
      expect(body.ok).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  // ---------------------------------------------------------------------------
  // 2. Real R2 object integrity & conditional writes inside workerd
  // ---------------------------------------------------------------------------
  it(
    'accepts valid SHA-256 and rejects invalid SHA-256 via native workerd R2 + FixedLengthStream',
    async () => {
      const goodHash = await sha256Hex(VALID_PNG);
      const okRes = await mf.dispatchFetch(
        `https://games.workers.dev/__rt/r2-put?key=${encodeURIComponent('games/rt-r2/bld_1/good.png')}&sha256=${goodHash}&size=${VALID_PNG.byteLength}&contentType=${encodeURIComponent('image/png')}&ext=.png`,
        { method: 'POST', body: VALID_PNG },
      );
      expect(okRes.status).toBe(200);
      const head = await bucket.head('games/rt-r2/bld_1/good.png');
      expect(head?.size).toBe(VALID_PNG.byteLength);
      expect(head?.httpMetadata?.contentType).toBe('image/png');

      const badRes = await mf.dispatchFetch(
        `https://games.workers.dev/__rt/r2-put?key=${encodeURIComponent('games/rt-r2/bld_1/bad.png')}&sha256=${'0'.repeat(64)}&size=${VALID_PNG.byteLength}&contentType=${encodeURIComponent('image/png')}&ext=.png`,
        { method: 'POST', body: VALID_PNG },
      );
      expect(badRes.status).toBe(422);
      expect(await bucket.head('games/rt-r2/bld_1/bad.png')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'rejects invalid magic bytes inside workerd before any R2 write occurs',
    async () => {
      const key = 'games/rt-r2/bld_1/svg-as-png.png';
      const svgHash = await sha256Hex(SVG_PAYLOAD);
      const res = await mf.dispatchFetch(
        `https://games.workers.dev/__rt/r2-put?key=${encodeURIComponent(key)}&sha256=${svgHash}&size=${SVG_PAYLOAD.byteLength}&contentType=${encodeURIComponent('image/png')}&ext=.png`,
        { method: 'POST', body: SVG_PAYLOAD },
      );
      expect(res.status).toBe(422);
      expect(await bucket.head(key)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'handles conditional duplicate R2 writes concurrently (1 winner, 3 conflicts) and preserves object',
    async () => {
      const key = 'games/rt-r2/bld_1/concurrent.png';
      const hash = await sha256Hex(VALID_PNG);
      const url = `https://games.workers.dev/__rt/r2-put?key=${encodeURIComponent(key)}&sha256=${hash}&size=${VALID_PNG.byteLength}&contentType=${encodeURIComponent('image/png')}&ext=.png`;

      const responses = await Promise.all([
        mf.dispatchFetch(url, { method: 'POST', body: VALID_PNG }),
        mf.dispatchFetch(url, { method: 'POST', body: VALID_PNG }),
        mf.dispatchFetch(url, { method: 'POST', body: VALID_PNG }),
        mf.dispatchFetch(url, { method: 'POST', body: VALID_PNG }),
      ]);

      const okCount = responses.filter((r) => r.status === 200).length;
      const conflictCount = responses.filter((r) => r.status === 409).length;
      expect(okCount).toBe(1);
      expect(conflictCount).toBe(3);
      expect((await bucket.head(key))?.size).toBe(VALID_PNG.byteLength);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'never hangs on early R2 conditional null return and preserves existing object',
    async () => {
      const key = 'games/rt-r2/bld_1/preserve.png';
      const existing = new Uint8Array([...VALID_PNG, 0xaa, 0xbb]);
      await bucket.put(key, existing, { httpMetadata: { contentType: 'image/png' } });

      const hash = await sha256Hex(VALID_PNG);
      const res = await mf.dispatchFetch(
        `https://games.workers.dev/__rt/r2-put?key=${encodeURIComponent(key)}&sha256=${hash}&size=${VALID_PNG.byteLength}&contentType=${encodeURIComponent('image/png')}&ext=.png`,
        { method: 'POST', body: VALID_PNG },
      );
      expect(res.status).toBe(409);
      const head = await bucket.head(key);
      expect(head?.size).toBe(existing.byteLength);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'never marks D1 file uploaded when stream aborts or size mismatches',
    async () => {
      const nowIso = '2026-12-30T12:00:00.000Z';
      const hash = await sha256Hex(VALID_PNG);
      await createBuildSession({
        db,
        gameId: 'rt-fail-stream',
        buildId: 'bld_fs1',
        storagePrefix: 'games/rt-fail-stream/bld_fs1/',
        entryPoint: 'index.html',
        files: [
          {
            path: 'assets/a.png',
            contentType: 'image/png',
            sizeBytes: VALID_PNG.byteLength + 16,
            sha256Hex: hash,
          },
        ],
        createdBy: 'u1',
        nowIso,
        expiresAtIso: '2026-12-30T13:00:00.000Z',
      });

      const aborted = await putImmutableVerifiedObject({
        bucket,
        objectKey: 'games/rt-fail-stream/bld_fs1/assets/a.png',
        body: erroringStream(VALID_PNG, 'network_reset'),
        expectedSizeBytes: VALID_PNG.byteLength + 16,
        expectedSha256Hex: hash,
        contentType: 'image/png',
        extension: '.png',
      });
      expect(aborted.ok).toBe(false);
      expect(await bucket.head('games/rt-fail-stream/bld_fs1/assets/a.png')).toBeNull();

      const earlyMismatchBucket: R2BucketLike = {
        put: async (k, _v, o) => ({ key: k, size: 1, etag: 'bad', httpMetadata: o?.httpMetadata }),
        get: async () => null,
        head: async () => null,
        delete: async () => {
          throw new Error('must never delete');
        },
      };
      const mismatch = await putImmutableVerifiedObject({
        bucket: earlyMismatchBucket,
        objectKey: 'games/rt-fail-stream/bld_fs1/assets/a.png',
        body: streamFromBytes(VALID_PNG),
        expectedSizeBytes: VALID_PNG.byteLength,
        expectedSha256Hex: hash,
        contentType: 'image/png',
        extension: '.png',
      });
      expect(mismatch.ok).toBe(false);
      if (!mismatch.ok) expect(mismatch.reason).toBe('uploaded_size_mismatch');

      const fin = await finalizeBuild({ db, gameId: 'rt-fail-stream', buildId: 'bld_fs1', nowIso });
      expect(fin).toEqual({ ok: false, reason: 'incomplete_upload' });
    },
    TEST_TIMEOUT_MS,
  );

  // ---------------------------------------------------------------------------
  // 3. Real local D1 SQLite transactions & repeated contention
  // ---------------------------------------------------------------------------
  it(
    'rolls back D1 db.batch() atomically when a statement violates CHECK constraint',
    async () => {
      const nowIso = '2026-12-30T12:00:00.000Z';
      let threw = false;
      try {
        await db.batch([
          db
            .prepare(
              "INSERT INTO game_publish_state (game_id, last_fencing_token, active_build_id, status, updated_at) VALUES ('rt-rb-ok', 0, NULL, 'draft', ?)",
            )
            .bind(nowIso),
          db
            .prepare(
              "INSERT INTO game_publish_state (game_id, last_fencing_token, active_build_id, status, updated_at) VALUES ('rt-rb-bad', -1, NULL, 'draft', ?)",
            )
            .bind(nowIso),
        ]);
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      expect(await getPublishState(db, 'rt-rb-ok')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    `enforces same-game lock contention across ${D1_CONTENTION_ITERATIONS} concurrent iterations`,
    async () => {
      const nowIso = '2026-12-30T12:00:00.000Z';
      const expIso = '2026-12-30T12:05:00.000Z';

      for (let i = 0; i < D1_CONTENTION_ITERATIONS; i++) {
        const gameId = `rt-contend-${i}`;
        const [r1, r2] = await Promise.all([
          acquirePublishLock({
            db,
            gameId,
            idempotencyKey: `rt-c-${i}-a`,
            operationType: 'publish',
            targetBuildId: 'bld_1',
            actorUid: 'u1',
            nowIso,
            lockExpiresAtIso: expIso,
          }),
          acquirePublishLock({
            db,
            gameId,
            idempotencyKey: `rt-c-${i}-b`,
            operationType: 'publish',
            targetBuildId: 'bld_2',
            actorUid: 'u1',
            nowIso,
            lockExpiresAtIso: expIso,
          }),
        ]);
        const winners = [r1, r2].filter((r) => r.ok);
        const losers = [r1, r2].filter((r) => !r.ok);
        expect(winners).toHaveLength(1);
        expect(losers).toHaveLength(1);
        if (winners[0]?.ok) {
          expect(winners[0].fencingToken).toBe(1);
        }
        if (losers[0] && !losers[0].ok) {
          expect(losers[0].reason).toBe('lock_held');
        }
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'preserves per-game monotonic fencing, snapshot consistency, stale-token rejection, and rollback history in real D1',
    async () => {
      const nowIso = '2026-12-30T12:00:00.000Z';
      const expIso = '2026-12-30T12:05:00.000Z';
      const htmlHash = await sha256Hex(VALID_HTML);

      for (const bId of ['bld_d1_1', 'bld_d1_2']) {
        await createBuildSession({
          db,
          gameId: 'rt-hist',
          buildId: bId,
          storagePrefix: `games/rt-hist/${bId}/`,
          entryPoint: 'index.html',
          files: [
            { path: 'index.html', contentType: 'text/html', sizeBytes: VALID_HTML.byteLength, sha256Hex: htmlHash },
          ],
          createdBy: 'u1',
          nowIso,
          expiresAtIso: '2026-12-30T13:00:00.000Z',
        });
        await markBuildFileUploaded({ db, buildId: bId, normalizedPath: 'index.html', sizeBytes: VALID_HTML.byteLength, etag: `e_${bId}`, nowIso });
        expect((await finalizeBuild({ db, gameId: 'rt-hist', buildId: bId, nowIso })).ok).toBe(true);
      }

      // Independent game allocates token 1 simultaneously
      const [lA, lOther] = await Promise.all([
        acquirePublishLock({ db, gameId: 'rt-hist', idempotencyKey: 'rt-h-1', operationType: 'publish', targetBuildId: 'bld_d1_1', actorUid: 'u1', nowIso, lockExpiresAtIso: expIso }),
        acquirePublishLock({ db, gameId: 'rt-indep', idempotencyKey: 'rt-i-1', operationType: 'publish', targetBuildId: 'bld_x', actorUid: 'u1', nowIso, lockExpiresAtIso: expIso }),
      ]);
      expect(lA.ok && lA.fencingToken).toBe(1);
      expect(lOther.ok && lOther.fencingToken).toBe(1);

      // Stale token rejected
      const stale = await confirmPublishOperation({
        db,
        gameId: 'rt-hist',
        fencingToken: 99,
        idempotencyKey: 'rt-h-1',
        targetBuildId: 'bld_d1_1',
        previousBuildId: null,
        firestoreUpdateTime: nowIso,
        outcome: 'committed',
        responseStatus: 200,
        responseJson: '{}',
        nowIso,
      });
      expect(stale).toEqual({ ok: false, reason: 'stale_fencing_token' });

      // Publish b1 (token 1)
      expect(
        (await confirmPublishOperation({
          db,
          gameId: 'rt-hist',
          fencingToken: 1,
          idempotencyKey: 'rt-h-1',
          targetBuildId: 'bld_d1_1',
          previousBuildId: null,
          firestoreUpdateTime: nowIso,
          outcome: 'committed',
          responseStatus: 200,
          responseJson: '{}',
          nowIso,
        })).ok,
      ).toBe(true);

      // Publish b2 (token 2) — verify atomic snapshot captured previous_build_id = bld_d1_1 & status = published
      const l2 = await acquirePublishLock({ db, gameId: 'rt-hist', idempotencyKey: 'rt-h-2', operationType: 'publish', targetBuildId: 'bld_d1_2', actorUid: 'u1', nowIso, lockExpiresAtIso: expIso });
      expect(l2.ok && l2.fencingToken).toBe(2);
      if (l2.ok) {
        expect(l2.lock.previous_build_id).toBe('bld_d1_1');
        expect(l2.lock.previous_status).toBe('published');
      }
      expect(
        (await confirmPublishOperation({
          db,
          gameId: 'rt-hist',
          fencingToken: 2,
          idempotencyKey: 'rt-h-2',
          targetBuildId: 'bld_d1_2',
          previousBuildId: 'bld_d1_1',
          firestoreUpdateTime: nowIso,
          outcome: 'committed',
          responseStatus: 200,
          responseJson: '{}',
          nowIso,
        })).ok,
      ).toBe(true);
      expect((await getBuild(db, 'rt-hist', 'bld_d1_1'))?.status).toBe('archived');

      // Rollback to b1 (token 3)
      const l3 = await acquirePublishLock({ db, gameId: 'rt-hist', idempotencyKey: 'rt-h-3', operationType: 'rollback', targetBuildId: 'bld_d1_1', actorUid: 'u1', nowIso, lockExpiresAtIso: expIso });
      expect(l3.ok && l3.fencingToken).toBe(3);
      expect(
        (await confirmPublishOperation({
          db,
          gameId: 'rt-hist',
          fencingToken: 3,
          idempotencyKey: 'rt-h-3',
          targetBuildId: 'bld_d1_1',
          previousBuildId: 'bld_d1_2',
          firestoreUpdateTime: nowIso,
          outcome: 'committed',
          responseStatus: 200,
          responseJson: '{}',
          nowIso,
        })).ok,
      ).toBe(true);

      const ops = await listPublishOperations(db, 'rt-hist');
      expect(ops.map((o) => [o.fencing_token, o.build_id, o.operation_type])).toEqual([
        [1, 'bld_d1_1', 'publish'],
        [2, 'bld_d1_2', 'publish'],
        [3, 'bld_d1_1', 'rollback'],
      ]);
      expect(await getPublishLock(db, 'rt-hist')).toBeNull();

      // Ambiguous pause + abort restores previous_status ('published') in real D1
      const l4 = await acquirePublishLock({ db, gameId: 'rt-hist', idempotencyKey: 'rt-h-4', operationType: 'unpublish', targetBuildId: null, actorUid: 'u1', nowIso, lockExpiresAtIso: expIso });
      expect(l4.ok && l4.fencingToken).toBe(4);
      expect(
        (await markOperationAmbiguous({ db, gameId: 'rt-hist', fencingToken: 4, idempotencyKey: 'rt-h-4', pauseDelivery: true, reason: 'timeout', nowIso })).ok,
      ).toBe(true);
      expect((await getPublishState(db, 'rt-hist'))?.status).toBe('reconciling');
      expect(await getActivePublishedBuildFile(db, 'rt-hist', 'bld_d1_1', 'index.html')).toBeNull();
      expect(
        (await abortPublishOperation({ db, gameId: 'rt-hist', fencingToken: 4, idempotencyKey: 'rt-h-4', outcome: 'aborted_not_committed', reason: 'reconciled', restoreStatus: 'published', responseStatus: 409, responseJson: '{}', nowIso })).ok,
      ).toBe(true);
      expect((await getPublishState(db, 'rt-hist'))?.status).toBe('published');
    },
    TEST_TIMEOUT_MS,
  );

  // ---------------------------------------------------------------------------
  // 4. End-to-end delivery & auth inside workerd
  // ---------------------------------------------------------------------------
  it(
    'enforces health zero-secrets, kill-switch 503, admin fail-closed 401, delivery gates, and security headers inside workerd',
    async () => {
      // /health exposes zero secrets even when disabled
      const health = await mfDisabled.dispatchFetch('https://games.workers.dev/health');
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true, service: 'slayer-arcade-games-worker' });

      // Kill-switch returns 503 on upload and delivery routes
      expect((await mfDisabled.dispatchFetch('https://games.workers.dev/api/games/g1/uploads', { method: 'POST' })).status).toBe(503);
      expect((await mfDisabled.dispatchFetch('https://games.workers.dev/g/g1/bld_1/index.html')).status).toBe(503);

      // Admin route fails closed without Bearer JWT
      expect((await mf.dispatchFetch('https://games.workers.dev/api/games/g1/uploads', { method: 'POST' })).status).toBe(401);

      // Upload + publish a real build in Miniflare R2 + D1
      const nowIso = new Date().toISOString();
      const htmlHash = await sha256Hex(VALID_HTML);
      await createBuildSession({
        db,
        gameId: 'rt-deliv',
        buildId: 'bld_pub',
        storagePrefix: 'games/rt-deliv/bld_pub/',
        entryPoint: 'index.html',
        files: [{ path: 'index.html', contentType: 'text/html', sizeBytes: VALID_HTML.byteLength, sha256Hex: htmlHash }],
        createdBy: 'u1',
        nowIso,
        expiresAtIso: new Date(Date.now() + 3600_000).toISOString(),
      });
      await bucket.put('games/rt-deliv/bld_pub/index.html', VALID_HTML, { httpMetadata: { contentType: 'text/html' } });
      await markBuildFileUploaded({ db, buildId: 'bld_pub', normalizedPath: 'index.html', sizeBytes: VALID_HTML.byteLength, etag: 'etag_pub', nowIso });
      await finalizeBuild({ db, gameId: 'rt-deliv', buildId: 'bld_pub', nowIso });

      // Unpublished build returns 404
      expect((await mf.dispatchFetch('https://games.workers.dev/g/rt-deliv/bld_pub/index.html')).status).toBe(404);

      // Valid preview token returns 200 with no-store + noindex + nosniff + CSP
      const nowSec = Math.floor(Date.now() / 1000);
      const preview = await signPreviewToken({ secret: TEST_PREVIEW_SECRET, gameId: 'rt-deliv', buildId: 'bld_pub', ttlSeconds: 300, nowSeconds: nowSec });
      const prevRes = await mf.dispatchFetch(`https://games.workers.dev/preview/${preview.token}/index.html`);
      expect(prevRes.status).toBe(200);
      expect(prevRes.headers.get('cache-control')).toContain('no-store');
      expect(prevRes.headers.get('x-robots-tag')).toContain('noindex');
      expect(prevRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(prevRes.headers.get('content-security-policy')).toContain(`frame-ancestors ${TEST_ORIGIN}`);

      // Tampered & expired preview tokens rejected
      expect((await mf.dispatchFetch(`https://games.workers.dev/preview/${preview.token}x/index.html`)).status).toBe(401);
      const expired = await signPreviewToken({ secret: TEST_PREVIEW_SECRET, gameId: 'rt-deliv', buildId: 'bld_pub', ttlSeconds: 1, nowSeconds: nowSec - 10 });
      expect((await mf.dispatchFetch(`https://games.workers.dev/preview/${expired.token}/index.html`)).status).toBe(403);

      // Publish via D1
      await acquirePublishLock({ db, gameId: 'rt-deliv', idempotencyKey: 'rt-deliv-1', operationType: 'publish', targetBuildId: 'bld_pub', actorUid: 'u1', nowIso, lockExpiresAtIso: new Date(Date.now() + 300_000).toISOString() });
      await confirmPublishOperation({ db, gameId: 'rt-deliv', fencingToken: 1, idempotencyKey: 'rt-deliv-1', targetBuildId: 'bld_pub', previousBuildId: null, firestoreUpdateTime: nowIso, outcome: 'committed', responseStatus: 200, responseJson: '{}', nowIso });

      // Active published build returns 200 with safe headers
      const pubRes = await mf.dispatchFetch('https://games.workers.dev/g/rt-deliv/bld_pub/index.html');
      expect(pubRes.status).toBe(200);
      expect(pubRes.headers.get('content-type')).toBe('text/html');
      expect(pubRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(pubRes.headers.get('content-security-policy')).toContain(`frame-ancestors ${TEST_ORIGIN}`);

      // Traversal & unknown paths blocked
      expect((await mf.dispatchFetch('https://games.workers.dev/g/rt-deliv/bld_pub/assets/..%2fsecret.html')).status).toBe(400);
      expect((await mf.dispatchFetch('https://games.workers.dev/g/rt-deliv/bld_pub/missing.js')).status).toBe(404);
    },
    TEST_TIMEOUT_MS,
  );

  // ---------------------------------------------------------------------------
  // 5. D1 migration schema & constraint integrity regression test
  // ---------------------------------------------------------------------------
  it(
    'applies complete 0001_initial.sql atomically with all tables, indexes, and constraints',
    async () => {
      const tableRes = await db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name")
        .all<{ name: string }>();
      expect((tableRes.results ?? []).map((r) => r.name)).toEqual([
        'game_build_files',
        'game_builds',
        'game_idempotency_keys',
        'game_publish_locks',
        'game_publish_operations',
        'game_publish_state',
        'game_quotas',
      ]);

      const indexRes = await db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name")
        .all<{ name: string }>();
      expect((indexRes.results ?? []).map((r) => r.name)).toEqual([
        'idx_game_builds_game_status',
        'idx_game_publish_locks_expires',
        'idx_game_publish_ops_game_created',
      ]);

      // Confirm line-71 comment semicolon did not truncate game_builds DDL
      const colsRes = await db
        .prepare('PRAGMA table_info(game_builds)')
        .all<{ name: string }>();
      const colNames = (colsRes.results ?? []).map((c) => c.name);
      expect(colNames).toContain('publish_fencing_token');
      expect(colNames).toContain('published_at');

      // CHECK constraint rejects invalid game_publish_state.status
      await expect(
        db
          .prepare("INSERT INTO game_publish_state (game_id, last_fencing_token, status, updated_at) VALUES ('chk-bad', 0, 'invalid', '2026-01-01T00:00:00Z')")
          .run(),
      ).rejects.toThrow(/CHECK constraint failed/i);

      // FOREIGN KEY constraint rejects orphan game_publish_locks row
      await expect(
        db
          .prepare(
            "INSERT INTO game_publish_locks (game_id, fencing_token, idempotency_key, operation_type, locked_by, lock_acquired_at, lock_expires_at) VALUES ('missing-game', 1, 'idem-fk-fail', 'publish', 'u1', '2026-01-01T00:00:00Z', '2026-01-01T00:05:00Z')",
          )
          .run(),
      ).rejects.toThrow(/FOREIGN KEY constraint failed/i);

      // UNIQUE constraint rejects duplicate idempotency_key across games
      const nowIso = '2026-01-01T00:00:00Z';
      await db.batch([
        db
          .prepare("INSERT INTO game_publish_state (game_id, last_fencing_token, status, updated_at) VALUES ('uniq-a', 1, 'draft', ?)")
          .bind(nowIso),
        db
          .prepare("INSERT INTO game_publish_state (game_id, last_fencing_token, status, updated_at) VALUES ('uniq-b', 1, 'draft', ?)")
          .bind(nowIso),
        db
          .prepare(
            "INSERT INTO game_publish_locks (game_id, fencing_token, idempotency_key, operation_type, locked_by, lock_acquired_at, lock_expires_at) VALUES ('uniq-a', 1, 'idem-dup-check', 'publish', 'u1', ?, ?)",
          )
          .bind(nowIso, nowIso),
      ]);
      await expect(
        db
          .prepare(
            "INSERT INTO game_publish_locks (game_id, fencing_token, idempotency_key, operation_type, locked_by, lock_acquired_at, lock_expires_at) VALUES ('uniq-b', 1, 'idem-dup-check', 'publish', 'u1', ?, ?)",
          )
          .bind(nowIso, nowIso),
      ).rejects.toThrow(/UNIQUE constraint failed/i);

      // Clean up test rows
      await db.batch([
        db.prepare("DELETE FROM game_publish_locks WHERE game_id IN ('uniq-a', 'uniq-b')"),
        db.prepare("DELETE FROM game_publish_state WHERE game_id IN ('uniq-a', 'uniq-b')"),
      ]);
    },
    TEST_TIMEOUT_MS,
  );
});
