import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_RELEASE_BUDGETS, type BuildManifest } from '../tools/release/build';
import {
  bundleReleaseArtifacts,
  verifyReleaseBundle,
  verifySha256SumsManifest,
  type ReleaseBundleReport,
} from '../tools/release/bundle';
import {
  DEFAULT_CUT_SMOKE_FLOORS,
  DEFAULT_CUT_SMOKE_PORT,
  DEFAULT_CUT_SMOKE_SEED,
  DEFAULT_CUT_SMOKE_SUBPATH,
  formatCutHumanReport,
  formatCutMarkdownReport,
  formatCutUsage,
  parseCutCliArgs,
  runReleaseCut,
  type FormatCutMarkdownOptions,
  type ReleaseCutReport,
  type ReleaseCutRunners,
  type RunReleaseCutOptions,
} from '../tools/release/cut';
import { diffReleaseManifests, runReleaseDiff, type ReleaseDiffReport } from '../tools/release/diff';
import { runReleaseDoctor } from '../tools/release/doctor';
import {
  auditOriginalityRedline,
  auditReleaseToolsCodeQuality,
  auditSimImportPurity,
  type ReleasePreflightReport,
} from '../tools/release/preflight';
import type { PreviewSmokeReport, PreviewSmokeRunOptions } from '../tools/release/preview-smoke';
import {
  verifyReleaseReceipt,
  type ReleaseReceiptVerifyReport,
} from '../tools/release/verify-receipt';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const CUT_CLI_PATH = path.join(REPO_ROOT, 'tools', 'release', 'cut.ts');
const TS_LOADER_SPEC = './tools/balance/ts-loader.mjs';

const REQUIRED_CHUNK_PREFIXES = [
  'index',
  'vendor-phaser',
  'data-codex',
  'sim-core',
  'save-meta',
  'audio-synth',
  'render-world',
  'render-fx',
  'ui-adapters',
  'ui-hud',
  'scenes-explore',
] as const;

function makeTempDir(prefix: string): string {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return typeof fs.realpathSync.native === 'function'
    ? fs.realpathSync.native(created)
    : fs.realpathSync(created);
}

function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toDecimalKb(bytes: number): number {
  return Math.round((bytes / 1000) * 100) / 100;
}

function stripNodeExperimentalWarnings(stderr: string): string {
  return stderr
    .split(/\r?\n/)
    .filter(
      (line) =>
        line.trim().length > 0 &&
        !/^\(node:\d+\) ExperimentalWarning:/.test(line) &&
        !/^\(Use `node --trace-warnings/.test(line),
    )
    .join('\n');
}

/**
 * Writes a 100% valid synthetic dist directory that satisfies verifyBuildOutput,
 * evaluateBuildBudgets, packReleaseArchive, verifyReleaseArchive, and runReleaseDiff.
 */
function writeSyntheticValidDist(
  distDir: string,
  options?: {
    readonly packageName?: string;
    readonly packageVersion?: string;
    readonly extraSimCoreBytes?: number;
  },
): { readonly manifest: BuildManifest; readonly manifestSha256: string } {
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(distDir, '.vite'), { recursive: true });

  const packageName = options?.packageName ?? 'nightcodex';
  const packageVersion = options?.packageVersion ?? '0.1.0';
  const extraSimCoreBytes = options?.extraSimCoreBytes ?? 0;

  const filesByRel = new Map<string, Buffer>();
  const viteManifest: Record<string, unknown> = {
    'index.html': {
      file: 'assets/index-AAA11111.js',
      src: 'index.html',
      isEntry: true,
      css: ['assets/index-CCC11111.css'],
      imports: REQUIRED_CHUNK_PREFIXES.filter((p) => p !== 'index').map((p) => `_${p}`),
    },
  };

  for (const prefix of REQUIRED_CHUNK_PREFIXES) {
    const filePath = `assets/${prefix}-AAA11111.js`;
    let body =
      prefix === 'vendor-phaser'
        ? '/* Phaser 3.90.0 banner https://phaser.io */\nexport const phaserCore = 1;\n'
        : `export const chunk_${prefix.replace(/-/g, '_')} = 1;\n`;
    if (prefix === 'sim-core' && extraSimCoreBytes > 0) {
      const paddingBlocks: string[] = [];
      let len = 0;
      let idx = 0;
      while (len < extraSimCoreBytes) {
        const token = sha256Hex(`pad:${idx}`);
        paddingBlocks.push(token);
        len += token.length;
        idx += 1;
      }
      body += `export const pad = "${paddingBlocks.join('').slice(0, extraSimCoreBytes)}";\n`;
    }
    filesByRel.set(filePath, Buffer.from(body, 'utf8'));
    if (prefix !== 'index') {
      viteManifest[`_${prefix}`] = { file: filePath };
    }
  }

  filesByRel.set(
    'assets/index-CCC11111.css',
    Buffer.from('body { background: #0B0F1A; color: #EDE6D6; }\n', 'utf8'),
  );
  filesByRel.set(
    '.vite/manifest.json',
    Buffer.from(`${JSON.stringify(viteManifest, null, 2)}\n`, 'utf8'),
  );
  filesByRel.set(
    '.vite/license.md',
    Buffer.from('# Licenses\n\n## phaser@3.90.0\nMIT License — Phaser\n', 'utf8'),
  );
  filesByRel.set(
    'index.html',
    Buffer.from(
      [
        '<!doctype html>',
        '<html lang="zh-CN">',
        '<head>',
        '  <meta charset="utf-8">',
        '  <link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E">',
        '  <link rel="stylesheet" href="./assets/index-CCC11111.css">',
        '  <script type="module" src="./assets/index-AAA11111.js"></script>',
        '</head>',
        '<body><div id="app"></div></body>',
        '</html>',
        '',
      ].join('\n'),
      'utf8',
    ),
  );

  const sortedPaths = Array.from(filesByRel.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const filesMeta: BuildManifest['files'][number][] = [];
  const aggregateLines: string[] = [];
  let totalRaw = 0;
  let totalGzip = 0;
  let jsRaw = 0;
  let jsGzip = 0;
  let cssRaw = 0;
  let cssGzip = 0;
  let htmlRaw = 0;
  let htmlGzip = 0;

  for (const rel of sortedPaths) {
    const buf = filesByRel.get(rel)!;
    const diskPath = path.join(distDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(diskPath), { recursive: true });
    fs.writeFileSync(diskPath, buf);

    const rawBytes = buf.byteLength;
    const gzipBytes = zlib.gzipSync(buf, { level: 9 }).byteLength;
    const sha256 = sha256Hex(buf);
    const kind =
      rel === 'index.html'
        ? 'html'
        : rel.endsWith('.js')
          ? 'js'
          : rel.endsWith('.css')
            ? 'css'
            : rel === '.vite/manifest.json'
              ? 'manifest'
              : rel === '.vite/license.md'
                ? 'license'
                : 'other';

    totalRaw += rawBytes;
    totalGzip += gzipBytes;
    if (kind === 'js') {
      jsRaw += rawBytes;
      jsGzip += gzipBytes;
    } else if (kind === 'css') {
      cssRaw += rawBytes;
      cssGzip += gzipBytes;
    } else if (kind === 'html') {
      htmlRaw += rawBytes;
      htmlGzip += gzipBytes;
    }

    filesMeta.push({
      path: rel,
      kind,
      rawBytes,
      decimalKb: toDecimalKb(rawBytes),
      gzipBytes,
      gzipDecimalKb: toDecimalKb(gzipBytes),
      sha256,
    });
    aggregateLines.push(`${rel}\0${rawBytes}\0${sha256}\n`);
  }

  const manifest: BuildManifest = {
    schemaVersion: 1,
    packageName,
    packageVersion,
    base: './',
    phaserVersion: '3.90.0',
    viteVersion: '8.4.0',
    entry: {
      html: 'index.html',
      scripts: ['./assets/index-AAA11111.js'],
      stylesheets: ['./assets/index-CCC11111.css'],
    },
    totals: {
      fileCount: filesMeta.length,
      rawBytes: totalRaw,
      decimalKb: toDecimalKb(totalRaw),
      gzipBytes: totalGzip,
      gzipDecimalKb: toDecimalKb(totalGzip),
      jsRawBytes: jsRaw,
      jsGzipBytes: jsGzip,
      cssRawBytes: cssRaw,
      cssGzipBytes: cssGzip,
      htmlRawBytes: htmlRaw,
      htmlGzipBytes: htmlGzip,
    },
    files: filesMeta,
    aggregateSha256: sha256Hex(aggregateLines.join('')),
  };

  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  fs.writeFileSync(path.join(distDir, 'build-manifest.json'), manifestText, 'utf8');
  return { manifest, manifestSha256: sha256Hex(manifestText) };
}

function makeStubPreflightReport(
  outDir: string,
  opts: {
    readonly ok: boolean;
    readonly mode?: 'fast' | 'full';
    readonly aggregateSha256?: string;
    readonly manifestSha256?: string;
    readonly failureReasons?: readonly string[];
  },
): ReleasePreflightReport {
  return {
    ok: opts.ok,
    mode: opts.mode ?? 'fast',
    repoRoot: REPO_ROOT,
    outDir,
    wallDurationMs: 12.5,
    steps: [
      {
        id: 'typecheck',
        label: 'TypeScript typecheck',
        ok: opts.ok,
        durationMs: 12.5,
        summary: opts.ok ? 'PASS' : 'FAIL',
        errors: opts.ok ? [] : [...(opts.failureReasons ?? ['typecheck failed'])],
      },
    ],
    buildSummary:
      opts.aggregateSha256 !== undefined
        ? {
            ok: opts.ok,
            reproducible: opts.ok,
            budgetsOk: opts.ok,
            aggregateSha256: opts.aggregateSha256,
            manifestSha256: opts.manifestSha256 ?? sha256Hex('manifest'),
          }
        : null,
    failureReasons: opts.ok ? [] : [...(opts.failureReasons ?? ['[typecheck] FAIL: typecheck failed'])],
  };
}

function makeStubSmokeReport(
  opts: PreviewSmokeRunOptions,
  passed: boolean,
  archiveMeta?: {
    readonly archiveSha256: string;
    readonly aggregateSha256: string;
    readonly fileCount?: number;
  },
): PreviewSmokeReport {
  const dummyDigest = {
    runLabel: `root-seed${opts.seed}`,
    url: `http://127.0.0.1:${opts.port}/`,
    seed: opts.seed,
    floors: opts.floors,
    outcome: 'victory' as const,
    finalPhase: 'victory',
    finalStateHash: 'deadbeef',
    browserDomDigest: 'cafebabe',
    floorReached: opts.floors,
    finalFloor: opts.floors,
    stepsTaken: 42,
    battlesWon: 5,
    pactsSucceeded: 2,
    relicsCollected: 3,
    emittedChunkUrls: [],
    emittedChunkCount: 11,
    httpErrors: [],
    loadingFailures: [],
    framePacing: {
      totalFrames: 120,
      medianMs: 16.6,
      effectiveHz: 60,
      maxFrameMs: 20.0,
      p95Ms: 17.0,
      p99Ms: 18.5,
      over20ms: 0,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 3.4,
      bootFrames: 10,
      bootMaxFrameMs: 22.0,
    },
    longTasks: {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    },
    perfBudgetNotes: [],
    errorCount: 0,
    desyncErrorCount: 0,
    errors: [],
    desyncErrors: [],
    passed,
  };
  return {
    ok: passed,
    environment: {
      gitSha: '90f2fd5a',
      chromeVersion: 'Chrome/130.0',
      gpuDisabled: false,
      rendererMode: 'hardware-gpu',
      viewport: '1280x720',
      devicePixelRatio: 1,
      measuredHz: 60,
    },
    options: {
      port: opts.port,
      seed: opts.seed,
      floors: opts.floors,
      subpath: opts.subpath,
      distDir: opts.distDir ?? path.join(REPO_ROOT, 'dist'),
      screenshotsDir: opts.screenshotsDir,
      skipDevParity: opts.skipDevParity,
      ...(opts.archivePath !== undefined && opts.archivePath !== null
        ? {
            archivePath: opts.archivePath,
            sha256FilePath: opts.sha256FilePath ?? `${opts.archivePath}.sha256`,
          }
        : {}),
    },
    ...(opts.archivePath !== undefined && opts.archivePath !== null
      ? {
          archive: {
            archivePath: opts.archivePath,
            sha256FilePath: opts.sha256FilePath ?? `${opts.archivePath}.sha256`,
            archiveSha256: archiveMeta?.archiveSha256 ?? 'a'.repeat(64),
            aggregateSha256: archiveMeta?.aggregateSha256 ?? 'b'.repeat(64),
            fileCount: archiveMeta?.fileCount ?? 16,
          },
        }
      : {}),
    rootPreview: {
      ok: passed,
      url: `http://127.0.0.1:${opts.port}/`,
      smoke: {
        ok: passed,
        url: `http://127.0.0.1:${opts.port}/`,
        canvasWidth: 1280,
        canvasHeight: 720,
        canvasNonBlank: passed,
        emittedChunkUrls: [],
        emittedChunkCount: 11,
        jsChunkCount: 11,
        cssChunkCount: 1,
        httpErrors: [],
        loadingFailures: [],
        resizeChecks: [],
        pagehideSave: {
          passed,
          actionKey: 'ArrowRight',
          rawPresent: true,
          status: 'ok',
          stateHash: 'deadbeef',
          expectedStateHash: 'deadbeef',
          hashMatched: true,
          stepsTaken: 1,
          expectedStepsTaken: 1,
        },
        unloadErrorCount: 0,
        errors: [],
        failureReasons: passed ? [] : ['Root preview canvas blank'],
      },
      playthrough: dummyDigest,
      screenshots: null,
      failureReasons: passed ? [] : ['Root preview canvas blank'],
    },
    subpath: {
      ok: passed,
      url: `http://127.0.0.1:${opts.port}${opts.subpath}`,
      subpathPrefix: opts.subpath,
      rootAsset404Verified: true,
      rootIndex404Verified: true,
      canvasNonBlank: passed,
      playthrough: dummyDigest,
      parityVsRootPreview: { passed: true, diffs: [] },
      failureReasons: [],
    },
    devParitySkipped: opts.skipDevParity,
    devParity: null,
    wallDurationMs: 25,
    failureReasons: passed ? [] : ['Root preview canvas blank'],
  };
}

describe('parseCutCliArgs', () => {
  it('returns documented defaults when no flags are provided', () => {
    expect(parseCutCliArgs([], REPO_ROOT)).toEqual({
      mode: 'full',
      doctor: false,
      requireCleanGit: false,
      maxBudgetPct: null,
      outDir: path.join(REPO_ROOT, 'dist'),
      releaseDir: path.join(REPO_ROOT, '.vite', 'release'),
      outFile: null,
      reportOut: null,
      summaryOut: null,
      verifyReceipt: false,
      bundleOut: null,
      bundleForce: false,
      testWorkers: 2,
      diffBase: null,
      failOnBudget: false,
      maxJsRawDeltaKb: null,
      maxJsGzipDeltaKb: null,
      smoke: false,
      smokePort: DEFAULT_CUT_SMOKE_PORT,
      smokeSeed: DEFAULT_CUT_SMOKE_SEED,
      smokeFloors: DEFAULT_CUT_SMOKE_FLOORS,
      smokeSubpath: DEFAULT_CUT_SMOKE_SUBPATH,
      smokeScreenshotsDir: null,
      skipDevParity: false,
      json: false,
      help: false,
    });
  });

  it('parses all flags in both space-separated and equals forms', () => {
    const tmpOut = path.join(os.tmpdir(), 'nc-cut-dist');
    const tmpRel = path.join(os.tmpdir(), 'nc-cut-rel');
    const tmpBase = path.join(os.tmpdir(), 'nc-cut-base.tar.gz');
    const tmpArchive = path.join(os.tmpdir(), 'nc-cut-out.tar.gz');
    const tmpReport = path.join(os.tmpdir(), 'nc-cut-receipt.json');
    const tmpSummary = path.join(os.tmpdir(), 'nc-cut-summary.md');
    const tmpBundle = path.join(os.tmpdir(), 'nc-cut-handoff');
    const tmpShots = path.join(os.tmpdir(), 'nc-cut-shots');

    expect(
      parseCutCliArgs(
        [
          '--fast',
          '--out-dir',
          tmpOut,
          '--release-dir',
          tmpRel,
          '--report-out',
          tmpReport,
          '--summary-out',
          tmpSummary,
          '--verify-receipt',
          '--bundle-out',
          tmpBundle,
          '--bundle-force',
          '--test-workers',
          '1',
          '--diff-base',
          tmpBase,
          '--fail-on-budget',
          '--max-js-raw-delta-kb',
          '12.5',
          '--max-js-gzip-delta-kb',
          '4',
          '--smoke',
          '--smoke-port',
          '16796',
          '--smoke-seed',
          '99',
          '--smoke-floors',
          '3',
          '--smoke-subpath',
          '/game/v2/',
          '--smoke-screenshots-dir',
          tmpShots,
          '--skip-dev-parity',
          '--json',
        ],
        REPO_ROOT,
      ),
    ).toEqual({
      mode: 'fast',
      doctor: false,
      requireCleanGit: false,
      maxBudgetPct: null,
      outDir: path.resolve(tmpOut),
      releaseDir: path.resolve(tmpRel),
      outFile: null,
      reportOut: path.resolve(tmpReport),
      summaryOut: path.resolve(tmpSummary),
      verifyReceipt: true,
      bundleOut: path.resolve(tmpBundle),
      bundleForce: true,
      testWorkers: 1,
      diffBase: path.resolve(tmpBase),
      failOnBudget: true,
      maxJsRawDeltaKb: 12.5,
      maxJsGzipDeltaKb: 4,
      smoke: true,
      smokePort: 16796,
      smokeSeed: 99,
      smokeFloors: 3,
      smokeSubpath: '/game/v2/',
      smokeScreenshotsDir: path.resolve(tmpShots),
      skipDevParity: true,
      json: true,
      help: false,
    });

    expect(
      parseCutCliArgs(
        [
          '--full',
          `--out-dir=${tmpOut}`,
          `--out=${tmpArchive}`,
          `--report-out=${tmpReport}`,
          `--summary-out=${tmpSummary}`,
          `--bundle-out=${tmpBundle}`,
          '--test-workers=2',
          `--diff-base=${tmpBase}`,
          '--max-js-raw-delta-kb=0',
          '--max-js-gzip-delta-kb=.5',
          '--smoke',
          '--smoke-port=16800',
          '--smoke-seed=0',
          '--smoke-floors=1',
          '--smoke-subpath=/sub/',
          `--smoke-screenshots-dir=${tmpShots}`,
          '-h',
        ],
        REPO_ROOT,
      ),
    ).toEqual({
      mode: 'full',
      doctor: false,
      requireCleanGit: false,
      maxBudgetPct: null,
      outDir: path.resolve(tmpOut),
      releaseDir: null,
      outFile: path.resolve(tmpArchive),
      reportOut: path.resolve(tmpReport),
      summaryOut: path.resolve(tmpSummary),
      verifyReceipt: false,
      bundleOut: path.resolve(tmpBundle),
      bundleForce: false,
      testWorkers: 2,
      diffBase: path.resolve(tmpBase),
      failOnBudget: false,
      maxJsRawDeltaKb: 0,
      maxJsGzipDeltaKb: 0.5,
      smoke: true,
      smokePort: 16800,
      smokeSeed: 0,
      smokeFloors: 1,
      smokeSubpath: '/sub/',
      smokeScreenshotsDir: path.resolve(tmpShots),
      skipDevParity: false,
      json: false,
      help: true,
    });
  });

  it('rejects mutual exclusions, duplicates, dependent flags without parent, invalid bounds, NUL bytes, unknown flags, and positionals', () => {
    const validBase = path.join(os.tmpdir(), 'base.tar.gz');

    // Mutual exclusions
    expect(() => parseCutCliArgs(['--fast', '--full'], REPO_ROOT)).toThrow(/mutually exclusive/i);
    expect(() =>
      parseCutCliArgs(['--release-dir', 'a', '--out', 'b.tar.gz'], REPO_ROOT),
    ).toThrow(/mutually exclusive/i);

    // Duplicates
    expect(() => parseCutCliArgs(['--out-dir', 'a', '--out-dir=b'], REPO_ROOT)).toThrow(/Duplicate --out-dir/i);
    expect(() => parseCutCliArgs(['--release-dir', 'a', '--release-dir=b'], REPO_ROOT)).toThrow(/Duplicate --release-dir/i);
    expect(() => parseCutCliArgs(['--out', 'a.tar.gz', '--out=b.tar.gz'], REPO_ROOT)).toThrow(/Duplicate --out/i);
    expect(() =>
      parseCutCliArgs(['--report-out', 'a.json', '--report-out=b.json'], REPO_ROOT),
    ).toThrow(/Duplicate --report-out/i);
    expect(() =>
      parseCutCliArgs(['--report-out=a.json', '--report-out', 'b.json'], REPO_ROOT),
    ).toThrow(/Duplicate --report-out/i);
    expect(() => parseCutCliArgs(['--test-workers', '1', '--test-workers=2'], REPO_ROOT)).toThrow(/Duplicate --test-workers/i);
    expect(() => parseCutCliArgs(['--diff-base', 'a', '--diff-base=b'], REPO_ROOT)).toThrow(/Duplicate --diff-base/i);
    expect(() =>
      parseCutCliArgs(['--diff-base', validBase, '--max-js-raw-delta-kb', '1', '--max-js-raw-delta-kb=2'], REPO_ROOT),
    ).toThrow(/Duplicate --max-js-raw-delta-kb/i);
    expect(() =>
      parseCutCliArgs(['--diff-base', validBase, '--max-js-gzip-delta-kb', '1', '--max-js-gzip-delta-kb=2'], REPO_ROOT),
    ).toThrow(/Duplicate --max-js-gzip-delta-kb/i);
    expect(() =>
      parseCutCliArgs(['--smoke', '--smoke-port', '16780', '--smoke-port=16781'], REPO_ROOT),
    ).toThrow(/Duplicate --smoke-port/i);
    expect(() =>
      parseCutCliArgs(['--smoke', '--smoke-seed', '1', '--smoke-seed=2'], REPO_ROOT),
    ).toThrow(/Duplicate --smoke-seed/i);
    expect(() =>
      parseCutCliArgs(['--smoke', '--smoke-floors', '1', '--smoke-floors=2'], REPO_ROOT),
    ).toThrow(/Duplicate --smoke-floors/i);
    expect(() =>
      parseCutCliArgs(['--smoke', '--smoke-subpath', '/a/', '--smoke-subpath=/b/'], REPO_ROOT),
    ).toThrow(/Duplicate --smoke-subpath/i);
    expect(() =>
      parseCutCliArgs(['--smoke', '--smoke-screenshots-dir', 'a', '--smoke-screenshots-dir=b'], REPO_ROOT),
    ).toThrow(/Duplicate --smoke-screenshots-dir/i);
    expect(() =>
      parseCutCliArgs(['--smoke', '--smoke-screenshots-dir=a', '--smoke-screenshots-dir', 'b'], REPO_ROOT),
    ).toThrow(/Duplicate --smoke-screenshots-dir/i);

    // Diff gates without --diff-base
    expect(() => parseCutCliArgs(['--fail-on-budget'], REPO_ROOT)).toThrow(/--fail-on-budget requires --diff-base/i);
    expect(() => parseCutCliArgs(['--max-js-raw-delta-kb', '10'], REPO_ROOT)).toThrow(
      /--max-js-raw-delta-kb requires --diff-base/i,
    );
    expect(() => parseCutCliArgs(['--max-js-gzip-delta-kb=5'], REPO_ROOT)).toThrow(
      /--max-js-gzip-delta-kb requires --diff-base/i,
    );

    // Smoke sub-flags without --smoke (even with default values!)
    expect(() => parseCutCliArgs(['--smoke-port', String(DEFAULT_CUT_SMOKE_PORT)], REPO_ROOT)).toThrow(
      /--smoke-port requires --smoke/i,
    );
    expect(() => parseCutCliArgs(['--smoke-seed', String(DEFAULT_CUT_SMOKE_SEED)], REPO_ROOT)).toThrow(
      /--smoke-seed requires --smoke/i,
    );
    expect(() => parseCutCliArgs(['--smoke-floors', String(DEFAULT_CUT_SMOKE_FLOORS)], REPO_ROOT)).toThrow(
      /--smoke-floors requires --smoke/i,
    );
    expect(() => parseCutCliArgs(['--smoke-subpath', DEFAULT_CUT_SMOKE_SUBPATH], REPO_ROOT)).toThrow(
      /--smoke-subpath requires --smoke/i,
    );
    expect(() => parseCutCliArgs(['--smoke-screenshots-dir', 'docs/screens'], REPO_ROOT)).toThrow(
      /--smoke-screenshots-dir requires --smoke/i,
    );
    expect(() => parseCutCliArgs(['--smoke-screenshots-dir=docs/screens'], REPO_ROOT)).toThrow(
      /--smoke-screenshots-dir requires --smoke/i,
    );
    expect(() => parseCutCliArgs(['--skip-dev-parity'], REPO_ROOT)).toThrow(
      /--skip-dev-parity requires --smoke/i,
    );

    // Invalid numbers & bounds
    expect(() => parseCutCliArgs(['--test-workers', '0'], REPO_ROOT)).toThrow(/--test-workers/i);
    expect(() => parseCutCliArgs(['--test-workers=3'], REPO_ROOT)).toThrow(/--test-workers/i);
    expect(() => parseCutCliArgs(['--diff-base', validBase, '--max-js-raw-delta-kb', '-1'], REPO_ROOT)).toThrow(
      /--max-js-raw-delta-kb/i,
    );
    expect(() => parseCutCliArgs(['--diff-base', validBase, '--max-js-raw-delta-kb=NaN'], REPO_ROOT)).toThrow(
      /--max-js-raw-delta-kb/i,
    );
    expect(() =>
      parseCutCliArgs(['--diff-base', validBase, '--max-js-gzip-delta-kb=Infinity'], REPO_ROOT),
    ).toThrow(/--max-js-gzip-delta-kb/i);
    expect(() => parseCutCliArgs(['--smoke', '--smoke-port', '1023'], REPO_ROOT)).toThrow(/--smoke-port/i);
    expect(() => parseCutCliArgs(['--smoke', '--smoke-port=65536'], REPO_ROOT)).toThrow(/--smoke-port/i);
    expect(() => parseCutCliArgs(['--smoke', '--smoke-seed', '-1'], REPO_ROOT)).toThrow(/--smoke-seed/i);
    expect(() => parseCutCliArgs(['--smoke', '--smoke-floors', '0'], REPO_ROOT)).toThrow(/--smoke-floors/i);
    expect(() => parseCutCliArgs(['--smoke', '--smoke-floors=6'], REPO_ROOT)).toThrow(/--smoke-floors/i);
    expect(() => parseCutCliArgs(['--smoke', '--smoke-subpath', '/'], REPO_ROOT)).toThrow(/--smoke-subpath/i);
    expect(() => parseCutCliArgs(['--smoke', '--smoke-subpath', '/a/../b/'], REPO_ROOT)).toThrow(
      /--smoke-subpath/i,
    );
    expect(() => parseCutCliArgs(['--smoke', '--smoke-subpath=/a/%2fb/'], REPO_ROOT)).toThrow(
      /--smoke-subpath/i,
    );

    // Missing/empty/NUL paths, unknown flags, positionals
    expect(() => parseCutCliArgs(['--out-dir'], REPO_ROOT)).toThrow(/--out-dir requires/i);
    expect(() => parseCutCliArgs(['--out-dir', '--json'], REPO_ROOT)).toThrow(/--out-dir requires/i);
    expect(() => parseCutCliArgs(['--out-dir='], REPO_ROOT)).toThrow(/--out-dir requires/i);
    expect(() => parseCutCliArgs(['--out-dir=bad\0path'], REPO_ROOT)).toThrow(/--out-dir requires/i);
    expect(() => parseCutCliArgs(['--release-dir=bad\0path'], REPO_ROOT)).toThrow(/--release-dir requires/i);
    expect(() => parseCutCliArgs(['--out=bad\0.tar.gz'], REPO_ROOT)).toThrow(/--out requires/i);
    expect(() => parseCutCliArgs(['--report-out'], REPO_ROOT)).toThrow(/--report-out requires/i);
    expect(() => parseCutCliArgs(['--report-out', ''], REPO_ROOT)).toThrow(/--report-out requires/i);
    expect(() => parseCutCliArgs(['--report-out', '   '], REPO_ROOT)).toThrow(/--report-out requires/i);
    expect(() => parseCutCliArgs(['--report-out', '--json'], REPO_ROOT)).toThrow(/--report-out requires/i);
    expect(() => parseCutCliArgs(['--report-out='], REPO_ROOT)).toThrow(/--report-out requires/i);
    expect(() => parseCutCliArgs(['--report-out=   '], REPO_ROOT)).toThrow(/--report-out requires/i);
    expect(() => parseCutCliArgs(['--report-out=--json'], REPO_ROOT)).toThrow(/--report-out requires/i);
    expect(() => parseCutCliArgs(['--report-out=bad\0.json'], REPO_ROOT)).toThrow(/--report-out requires/i);
    expect(() => parseCutCliArgs(['--smoke', '--smoke-screenshots-dir'], REPO_ROOT)).toThrow(
      /--smoke-screenshots-dir requires/i,
    );
    expect(() => parseCutCliArgs(['--smoke', '--smoke-screenshots-dir', ''], REPO_ROOT)).toThrow(
      /--smoke-screenshots-dir requires/i,
    );
    expect(() => parseCutCliArgs(['--smoke', '--smoke-screenshots-dir', '   '], REPO_ROOT)).toThrow(
      /--smoke-screenshots-dir requires/i,
    );
    expect(() => parseCutCliArgs(['--smoke', '--smoke-screenshots-dir', '--json'], REPO_ROOT)).toThrow(
      /--smoke-screenshots-dir requires/i,
    );
    expect(() => parseCutCliArgs(['--smoke', '--smoke-screenshots-dir='], REPO_ROOT)).toThrow(
      /--smoke-screenshots-dir requires/i,
    );
    expect(() => parseCutCliArgs(['--smoke', '--smoke-screenshots-dir=--json'], REPO_ROOT)).toThrow(
      /--smoke-screenshots-dir requires/i,
    );
    expect(() => parseCutCliArgs(['--smoke', '--smoke-screenshots-dir=bad\0dir'], REPO_ROOT)).toThrow(
      /--smoke-screenshots-dir requires/i,
    );
    expect(() => parseCutCliArgs(['--diff-base=bad\0.tar.gz'], REPO_ROOT)).toThrow(/--diff-base requires/i);
    expect(() => parseCutCliArgs(['--unknown-flag'], REPO_ROOT)).toThrow(/Unknown CLI flag/i);
    expect(() => parseCutCliArgs(['unexpected-positional'], REPO_ROOT)).toThrow(/Unexpected positional/i);
  });
});

describe('formatCutUsage & formatCutHumanReport', () => {
  it('renders complete usage help and PASS minimal, PASS full (diff + smoke), and FAIL human reports', () => {
    const usage = formatCutUsage();
    for (const token of [
      'tools/release/cut.ts',
      '--fast',
      '--full',
      '--out-dir',
      '--release-dir',
      '--out',
      '--report-out',
      '--summary-out',
      '--verify-receipt',
      '--bundle-out',
      '--bundle-force',
      '--test-workers',
      '--diff-base',
      '--fail-on-budget',
      '--max-js-raw-delta-kb',
      '--max-js-gzip-delta-kb',
      '--smoke',
      '--smoke-port',
      '--smoke-floors',
      '--smoke-subpath',
      '--smoke-screenshots-dir',
      '--skip-dev-parity',
      '--json',
    ]) {
      expect(usage).toContain(token);
    }

    const basePass: ReleaseCutReport = {
      ok: true,
      mode: 'fast',
      repoRoot: REPO_ROOT,
      outDir: path.join(REPO_ROOT, 'dist'),
      releaseDir: path.join(REPO_ROOT, '.vite', 'release'),
      outFile: null,
      reportOutPath: null,
      archivePath: path.join(REPO_ROOT, '.vite', 'release', 'nightcodex-0.1.0.tar.gz'),
      sha256FilePath: path.join(REPO_ROOT, '.vite', 'release', 'nightcodex-0.1.0.tar.gz.sha256'),
      archiveSha256: 'a'.repeat(64),
      aggregateSha256: 'b'.repeat(64),
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      wallDurationMs: 420.5,
      steps: [
        {
          id: 'preflight',
          label: 'Release preflight',
          status: 'passed',
          ok: true,
          durationMs: 300.1,
          summary: 'PASS (9/9 checks)',
          errors: [],
        },
        {
          id: 'pack',
          label: 'Pack',
          status: 'passed',
          ok: true,
          durationMs: 80.2,
          summary: 'PASS (nightcodex-0.1.0.tar.gz)',
          errors: [],
        },
        {
          id: 'verify-archive',
          label: 'Verify',
          status: 'passed',
          ok: true,
          durationMs: 40.2,
          summary: 'PASS (16 files)',
          errors: [],
        },
        {
          id: 'diff',
          label: 'Diff',
          status: 'skipped',
          ok: true,
          durationMs: 0,
          summary: 'SKIPPED (--diff-base not provided)',
          errors: [],
        },
        {
          id: 'smoke',
          label: 'Smoke',
          status: 'skipped',
          ok: true,
          durationMs: 0,
          summary: 'SKIPPED (--smoke not enabled)',
          errors: [],
        },
      ],
      preflight: null,
      pack: null,
      verifyArchive: null,
      diff: null,
      smoke: null,
      failureReasons: [],
    };

    const minimalText = formatCutHumanReport(basePass);
    expect(minimalText).toContain('Nightcodex Release Cut — PASS');
    expect(minimalText).toContain('Package    : nightcodex@0.1.0');
    expect(minimalText).toContain('[PASS] preflight');
    expect(minimalText).toContain('[SKIP] diff');
    expect(minimalText).toContain('[SKIP] smoke');
    expect(minimalText).not.toContain('Report     :');
    expect(minimalText).not.toContain('Failures (');

    const receiptPath = path.join(REPO_ROOT, '.vite', 'release', 'receipt.json');
    const shotsDir = path.join(REPO_ROOT, 'docs', 'screens');
    const withReceiptAndShots = formatCutHumanReport({
      ...basePass,
      reportOutPath: receiptPath,
      smoke: {
        ...makeStubSmokeReport(
          {
            port: 16796,
            seed: 42,
            floors: 5,
            subpath: '/nightcodex/v0.1.0/',
            screenshotsDir: shotsDir,
            skipDevParity: false,
            archivePath: basePass.archivePath,
            sha256FilePath: basePass.sha256FilePath,
          },
          true,
        ),
        rootPreview: {
          ...makeStubSmokeReport(
            {
              port: 16796,
              seed: 42,
              floors: 5,
              subpath: '/nightcodex/v0.1.0/',
              screenshotsDir: shotsDir,
              skipDevParity: false,
              archivePath: basePass.archivePath,
              sha256FilePath: basePass.sha256FilePath,
            },
            true,
          ).rootPreview,
          screenshots: {
            passed: true,
            timestamp: '20261211-000000',
            outputDir: shotsDir,
            files: [
              {
                kind: 'explore',
                filename: 'prod-explore-20261211-000000.png',
                filePath: path.join(shotsDir, 'prod-explore-20261211-000000.png'),
                sourceTag: 'explore',
                bytes: 25_000,
              },
              {
                kind: 'battle',
                filename: 'prod-battle-20261211-000000.png',
                filePath: path.join(shotsDir, 'prod-battle-20261211-000000.png'),
                sourceTag: 'battle',
                bytes: 28_000,
              },
              {
                kind: 'final',
                filename: 'prod-final-20261211-000000.png',
                filePath: path.join(shotsDir, 'prod-final-20261211-000000.png'),
                sourceTag: 'final',
                bytes: 31_000,
              },
            ],
            errorCount: 0,
            desyncErrorCount: 0,
            failureReasons: [],
          },
        },
      },
    });
    expect(withReceiptAndShots).toContain(`Report     : ${receiptPath}`);
    expect(withReceiptAndShots).toContain(`  Screenshots: PASS (3 file(s), dir=${shotsDir})`);

    const failText = formatCutHumanReport({
      ...basePass,
      ok: false,
      archivePath: null,
      sha256FilePath: null,
      archiveSha256: null,
      steps: [
        {
          id: 'preflight',
          label: 'Release preflight',
          status: 'failed',
          ok: false,
          durationMs: 120,
          summary: 'FAIL (1 failure(s))',
          errors: ['[typecheck] FAIL: TS2322'],
        },
        {
          id: 'pack',
          label: 'Pack',
          status: 'skipped',
          ok: true,
          durationMs: 0,
          summary: 'SKIPPED (fail-fast after preflight failure)',
          errors: [],
        },
      ],
      failureReasons: ['[preflight] FAIL (1 failure(s)): [typecheck] FAIL: TS2322'],
    });
    expect(failText).toContain('Nightcodex Release Cut — FAIL');
    expect(failText).toContain('[FAIL] preflight');
    expect(failText).toContain('-> [typecheck] FAIL: TS2322');
    expect(failText).toContain('Failures (1):');
  });
});

describe('runReleaseCut programmatic orchestration & real archive/diff round-trips', () => {
  it('rejects pre-aborted AbortSignal, unsafe paths, and --diff-base self-clobber BEFORE running preflight', async () => {
    const tmpRoot = makeTempDir('nightcodex-cut-guards-');
    const tmpDist = path.join(tmpRoot, 'dist');
    const tmpRel = path.join(tmpRoot, 'release');
    const spyPreflight = vi.fn();

    try {
      // Pre-aborted signal
      const ac = new AbortController();
      ac.abort();
      await expect(
        runReleaseCut(
          { mode: 'fast', outDir: tmpDist, releaseDir: tmpRel, runners: { runPreflight: spyPreflight } },
          REPO_ROOT,
          ac.signal,
        ),
      ).rejects.toThrow(/aborted/i);
      expect(spyPreflight).not.toHaveBeenCalled();

      // Unsafe outDir (protected repo dir)
      await expect(
        runReleaseCut(
          { mode: 'fast', outDir: path.join(REPO_ROOT, 'src'), releaseDir: tmpRel, runners: { runPreflight: spyPreflight } },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/Refusing unsafe outDir/i);

      // Archive output inside outDir
      await expect(
        runReleaseCut(
          { mode: 'fast', outDir: tmpDist, releaseDir: path.join(tmpDist, 'nested'), runners: { runPreflight: spyPreflight } },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/inside --out-dir/i);

      // Invalid archive filename via --out
      await expect(
        runReleaseCut(
          { mode: 'fast', outDir: tmpDist, outFile: path.join(tmpRel, 'bad.zip'), runners: { runPreflight: spyPreflight } },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/\.tar\.gz/i);

      // --diff-base inside --out-dir
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            diffBase: path.join(tmpDist, 'build-manifest.json'),
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/inside build --out-dir/i);

      // --diff-base colliding with --out
      const sameArchive = path.join(tmpRel, 'same.tar.gz');
      fs.mkdirSync(tmpRel, { recursive: true });
      fs.writeFileSync(sameArchive, 'dummy', 'utf8');
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            outFile: sameArchive,
            diffBase: sameArchive,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/collides with archive output --out/i);

      // --diff-base colliding with predicted default package archive inside --release-dir
      const predictedArchive = path.join(tmpRel, 'nightcodex-0.1.0.tar.gz');
      fs.writeFileSync(predictedArchive, 'dummy', 'utf8');
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            diffBase: predictedArchive,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/collides with expected archive output/i);

      // --diff-base directory containing --release-dir or --out must be rejected to prevent baseline pollution
      const baseDir = path.join(tmpRoot, 'baseline-dist');
      fs.mkdirSync(baseDir, { recursive: true });
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: path.join(baseDir, 'nested-rel'),
            diffBase: baseDir,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/inside or equal to the diff baseline/i);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            outFile: path.join(baseDir, 'head.tar.gz'),
            diffBase: baseDir,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/collides with archive output --out/i);

      // Non-existent --diff-base fails before preflight when using real diff runner
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            diffBase: path.join(tmpRoot, 'missing-baseline.tar.gz'),
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/cannot be inspected/i);

      expect(spyPreflight).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('fails fast when preflight fails and NEVER creates an archive or runs downstream stages', async () => {
    const tmpRoot = makeTempDir('nightcodex-cut-failfast-');
    const tmpDist = path.join(tmpRoot, 'dist');
    const tmpRel = path.join(tmpRoot, 'release');
    const spyPack = vi.fn();
    const spyVerify = vi.fn();
    const spyDiff = vi.fn();
    const spySmoke = vi.fn();

    try {
      const report = await runReleaseCut(
        {
          mode: 'fast',
          outDir: tmpDist,
          releaseDir: tmpRel,
          diffBase: path.join(tmpRoot, 'base.tar.gz'),
          smoke: true,
          runners: {
            runPreflight: async ({ outDir }) =>
              makeStubPreflightReport(outDir ?? tmpDist, {
                ok: false,
                failureReasons: ['[parity:strict] FAIL: seed 17 diverged'],
              }),
            packArchive: spyPack,
            verifyArchive: spyVerify,
            runDiff: spyDiff,
            runSmoke: spySmoke,
          },
        },
        REPO_ROOT,
      );

      expect(report.ok).toBe(false);
      expect(report.archivePath).toBeNull();
      expect(report.pack).toBeNull();
      expect(report.verifyArchive).toBeNull();
      expect(report.diff).toBeNull();
      expect(report.smoke).toBeNull();
      expect(fs.existsSync(tmpRel)).toBe(false);
      expect(spyPack).not.toHaveBeenCalled();
      expect(spyVerify).not.toHaveBeenCalled();
      expect(spyDiff).not.toHaveBeenCalled();
      expect(spySmoke).not.toHaveBeenCalled();

      expect(report.steps.map((s) => `${s.id}:${s.status}`)).toEqual([
        'preflight:failed',
        'pack:skipped',
        'verify-archive:skipped',
        'diff:skipped',
        'smoke:skipped',
      ]);
      expect(report.failureReasons[0]).toContain('[preflight]');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('runs real pack + verify-archive + diff round-trip (0-delta PASS, tight delta gate FAIL-FAST before smoke, and full 5-stage PASS with smoke)', async () => {
    const tmpRoot = makeTempDir('nightcodex-cut-roundtrip-');
    const distBase = path.join(tmpRoot, 'dist-base');
    const distHeadSame = path.join(tmpRoot, 'dist-head-same');
    const distHeadGrown = path.join(tmpRoot, 'dist-head-grown');
    const baseArchivePath = path.join(tmpRoot, 'archives', 'baseline.tar.gz');
    const sameArchivePath = path.join(tmpRoot, 'archives', 'head-same.tar.gz');
    const grownArchivePath = path.join(tmpRoot, 'archives', 'head-grown.tar.gz');

    try {
      // 1. Cut baseline archive (preflight stub writes real valid dist -> real pack -> real verify-archive)
      const baseCut = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distBase,
          outFile: baseArchivePath,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distBase);
              return makeStubPreflightReport(outDir ?? distBase, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
          },
        },
        REPO_ROOT,
      );

      expect(baseCut.ok, baseCut.failureReasons.join('\n')).toBe(true);
      expect(baseCut.archivePath).toBe(baseArchivePath);
      expect(baseCut.sha256FilePath).toBe(`${baseArchivePath}.sha256`);
      expect(fs.existsSync(baseArchivePath)).toBe(true);
      expect(fs.existsSync(`${baseArchivePath}.sha256`)).toBe(true);
      expect(baseCut.archiveSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(baseCut.verifyArchive?.ok).toBe(true);
      expect(baseCut.steps.map((s) => `${s.id}:${s.status}`)).toEqual([
        'preflight:passed',
        'pack:passed',
        'verify-archive:passed',
        'diff:skipped',
        'smoke:skipped',
      ]);

      // 2. Cut identical head archive with --diff-base=<baseline> + --fail-on-budget + 0 kB ceiling + --smoke
      let capturedSmokeOpts: PreviewSmokeRunOptions | null = null;
      const sameCut = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distHeadSame,
          outFile: sameArchivePath,
          diffBase: baseArchivePath,
          failOnBudget: true,
          maxJsRawDeltaKb: 0,
          maxJsGzipDeltaKb: 0,
          smoke: true,
          smokePort: 16796,
          smokeSeed: 77,
          smokeFloors: 2,
          smokeSubpath: '/nightcodex/test/',
          skipDevParity: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distHeadSame);
              return makeStubPreflightReport(outDir ?? distHeadSame, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
            runSmoke: async (smokeOpts) => {
              capturedSmokeOpts = smokeOpts;
              return makeStubSmokeReport(smokeOpts, true, {
                archiveSha256: baseCut.archiveSha256!,
                aggregateSha256: baseCut.aggregateSha256!,
              });
            },
          },
        },
        REPO_ROOT,
      );

      expect(sameCut.ok, sameCut.failureReasons.join('\n')).toBe(true);
      expect(sameCut.archiveSha256).toBe(baseCut.archiveSha256); // 100% bit-for-bit deterministic!
      expect(sameCut.diff?.ok).toBe(true);
      expect(sameCut.diff?.base.inputKind).toBe('tar-gz');
      expect(sameCut.diff?.head.inputKind).toBe('tar-gz');
      expect(sameCut.diff?.head.inputPath).toBe(sameArchivePath);
      expect(sameCut.diff?.totalsDiff.jsRawBytes.deltaBytes).toBe(0);
      expect(sameCut.diff?.totalsDiff.jsGzipBytes.deltaBytes).toBe(0);
      expect(sameCut.diff?.gates.checks.map((c) => c.id)).toEqual([
        'head-budget',
        'max-js-raw-delta-kb',
        'max-js-gzip-delta-kb',
      ]);
      expect(capturedSmokeOpts).toMatchObject({
        archivePath: sameArchivePath,
        sha256FilePath: `${sameArchivePath}.sha256`,
        port: 16796,
        seed: 77,
        floors: 2,
        subpath: '/nightcodex/test/',
        skipDevParity: true,
      });
      expect((capturedSmokeOpts as PreviewSmokeRunOptions | null)?.distDir).toBeUndefined();
      expect(sameCut.steps.map((s) => `${s.id}:${s.status}`)).toEqual([
        'preflight:passed',
        'pack:passed',
        'verify-archive:passed',
        'diff:passed',
        'smoke:passed',
      ]);

      const humanFull = formatCutHumanReport(sameCut);
      expect(humanFull).toContain('Nightcodex Release Cut — PASS');
      expect(humanFull).toContain('Diff Summary :');
      expect(humanFull).toContain('Smoke Summary: PASS');

      // 3. Cut grown head archive (+4,000 B in sim-core) with tight 1 kB JS raw delta gate -> diff FAIL & smoke SKIPPED!
      const spySmokeOnDiffFail = vi.fn();
      const grownCut = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distHeadGrown,
          outFile: grownArchivePath,
          diffBase: baseArchivePath,
          maxJsRawDeltaKb: 1,
          smoke: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distHeadGrown, {
                extraSimCoreBytes: 4000,
              });
              return makeStubPreflightReport(outDir ?? distHeadGrown, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
            runSmoke: spySmokeOnDiffFail,
          },
        },
        REPO_ROOT,
      );

      expect(grownCut.ok).toBe(false);
      expect(grownCut.diff?.ok).toBe(false);
      expect(grownCut.diff?.totalsDiff.jsRawBytes.deltaBytes).toBeGreaterThan(3500);
      expect(spySmokeOnDiffFail).not.toHaveBeenCalled();
      expect(grownCut.steps.map((s) => `${s.id}:${s.status}`)).toEqual([
        'preflight:passed',
        'pack:passed',
        'verify-archive:passed',
        'diff:failed',
        'smoke:skipped',
      ]);
      expect(grownCut.failureReasons[0]).toContain('[diff]');
      expect(grownCut.failureReasons[0]).toMatch(/exceeds --max-js-raw-delta-kb ceiling/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('halts cleanly on verify-archive mismatch and reports smoke failure accurately', async () => {
    const tmpRoot = makeTempDir('nightcodex-cut-stage-fails-');
    const distDir = path.join(tmpRoot, 'dist');
    const outArchive = path.join(tmpRoot, 'release', 'cut.tar.gz');

    try {
      // Verify-archive failure halts before smoke
      const spySmoke = vi.fn();
      const badVerifyReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          outFile: outArchive,
          smoke: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distDir);
              return makeStubPreflightReport(outDir ?? distDir, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
            verifyArchive: (opts) => ({
              ok: false,
              mode: 'verify',
              archivePath: opts.archivePath,
              sha256FilePath: opts.sha256FilePath ?? `${opts.archivePath}.sha256`,
              archiveBytes: 123,
              archiveSha256: '0'.repeat(64),
              packageName: 'nightcodex',
              packageVersion: '0.1.0',
              fileCount: 0,
              aggregateSha256: null,
              budgetsOk: false,
              durationMs: 1,
              errors: ['Archive SHA-256 mismatch: simulated tampering'],
            }),
            runSmoke: spySmoke,
          },
        },
        REPO_ROOT,
      );

      expect(badVerifyReport.ok).toBe(false);
      expect(spySmoke).not.toHaveBeenCalled();
      expect(badVerifyReport.steps.map((s) => `${s.id}:${s.status}`)).toEqual([
        'preflight:passed',
        'pack:passed',
        'verify-archive:failed',
        'diff:skipped',
        'smoke:skipped',
      ]);

      // Smoke failure sets report.ok=false while preserving verified archive receipt
      const badSmokeReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          outFile: outArchive,
          smoke: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distDir);
              return makeStubPreflightReport(outDir ?? distDir, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
            runSmoke: async (smokeOpts) => makeStubSmokeReport(smokeOpts, false),
          },
        },
        REPO_ROOT,
      );

      expect(badSmokeReport.ok).toBe(false);
      expect(badSmokeReport.archivePath).toBe(outArchive);
      expect(badSmokeReport.steps.map((s) => `${s.id}:${s.status}`)).toEqual([
        'preflight:passed',
        'pack:passed',
        'verify-archive:passed',
        'diff:skipped',
        'smoke:failed',
      ]);
      expect(badSmokeReport.failureReasons[0]).toContain('[smoke]');

      // Mid-flight AbortSignal during smoke rethrows cleanly instead of returning a non-aborted report
      const midAbort = new AbortController();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            outFile: outArchive,
            smoke: true,
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir ?? distDir);
                return makeStubPreflightReport(outDir ?? distDir, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                  manifestSha256: built.manifestSha256,
                });
              },
              runSmoke: async (smokeOpts) => {
                midAbort.abort();
                return makeStubSmokeReport(smokeOpts, true);
              },
            },
          },
          REPO_ROOT,
          midAbort.signal,
        ),
      ).rejects.toThrow(/aborted/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('Node v26 strip-only CLI, recursion guard, lazy smoke import & repo hygiene audits', () => {
  it('supports --help (exit 0) and emits structured --json error payloads with empty non-warning stderr on invalid flags', () => {
    const helpProc = spawnSync(
      process.execPath,
      ['--import', TS_LOADER_SPEC, CUT_CLI_PATH, '--help'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(helpProc.error).toBeUndefined();
    expect(helpProc.status).toBe(0);
    expect(stripNodeExperimentalWarnings(helpProc.stderr)).toBe('');
    expect(helpProc.stdout.trim()).toBe(formatCutUsage());

    const invalidFlagProc = spawnSync(
      process.execPath,
      ['--import', TS_LOADER_SPEC, CUT_CLI_PATH, '--unknown-cut-flag', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(invalidFlagProc.error).toBeUndefined();
    expect(invalidFlagProc.status).toBe(1);
    expect(stripNodeExperimentalWarnings(invalidFlagProc.stderr)).toBe('');
    const invalidPayload = JSON.parse(invalidFlagProc.stdout) as {
      ok: boolean;
      error: string;
      errors: string[];
    };
    expect(invalidPayload.ok).toBe(false);
    expect(invalidPayload.error).toMatch(/Unknown CLI flag/i);
    expect(invalidPayload.errors).toEqual([invalidPayload.error]);

    const depErrProc = spawnSync(
      process.execPath,
      ['--import', TS_LOADER_SPEC, CUT_CLI_PATH, '--max-js-raw-delta-kb', '10', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(depErrProc.error).toBeUndefined();
    expect(depErrProc.status).toBe(1);
    expect(stripNodeExperimentalWarnings(depErrProc.stderr)).toBe('');
    const depPayload = JSON.parse(depErrProc.stdout) as {
      ok: boolean;
      error: string;
      errors: string[];
    };
    expect(depPayload.ok).toBe(false);
    expect(depPayload.error).toMatch(/--max-js-raw-delta-kb requires --diff-base/i);
    expect(depPayload.errors).toEqual([depPayload.error]);
  });

  it('blocks recursive execution immediately when NIGHTCODEX_PREFLIGHT_INNER=1 (CLI + programmatic)', () => {
    const start = Date.now();
    const cliProc = spawnSync(
      process.execPath,
      ['--import', TS_LOADER_SPEC, CUT_CLI_PATH, '--fast', '--json'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 10_000,
        env: { ...process.env, NIGHTCODEX_PREFLIGHT_INNER: '1' },
      },
    );
    expect(cliProc.error).toBeUndefined();
    expect(cliProc.status).toBe(1);
    expect(Date.now() - start).toBeLessThan(8000);
    expect(stripNodeExperimentalWarnings(cliProc.stderr)).toBe('');
    const payload = JSON.parse(cliProc.stdout) as { ok: boolean; error: string; errors: string[] };
    expect(payload.ok).toBe(false);
    expect(payload.error).toMatch(/recursive|NIGHTCODEX_PREFLIGHT_INNER/i);
    expect(payload.errors).toEqual([payload.error]);

    const progProc = spawnSync(
      process.execPath,
      [
        '--import',
        TS_LOADER_SPEC,
        '--input-type=module',
        '-e',
        `import { runReleaseCut } from './tools/release/cut.ts'; try { await runReleaseCut({ mode: 'fast' }); console.log('ALLOWED'); } catch (e) { console.log('BLOCKED:' + (e instanceof Error ? e.message : String(e))); }`,
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 10_000,
        env: { ...process.env, NIGHTCODEX_PREFLIGHT_INNER: '1' },
      },
    );
    expect(progProc.error).toBeUndefined();
    expect(progProc.status).toBe(0);
    expect(progProc.stdout).toMatch(/BLOCKED:.*NIGHTCODEX_PREFLIGHT_INNER/i);
  });

  it('does NOT eagerly import preview-smoke or playtest modules when loading tools/release/cut.ts', async () => {
    const source = fs.readFileSync(CUT_CLI_PATH, 'utf8');
    // Parse with OXC AST so multi-line or commented static imports cannot bypass this check.
    const { parseSync } = await import('rolldown/experimental');
    const parsed = parseSync(CUT_CLI_PATH, source, { lang: 'ts', sourceType: 'module' });
    expect(parsed.errors).toEqual([]);
    let sawTypeOnlyPreviewSmokeImport = false;
    for (const stmt of parsed.program.body) {
      if (stmt.type !== 'ImportDeclaration') {
        continue;
      }
      const spec = stmt.source.value;
      if (!/(?:preview-smoke|playtest)/i.test(spec)) {
        continue;
      }
      const isTypeOnlyDecl =
        stmt.importKind === 'type' ||
        (stmt.specifiers.length > 0 &&
          stmt.specifiers.every((s) => s.type === 'ImportSpecifier' && s.importKind === 'type'));
      expect(isTypeOnlyDecl, `Eager runtime import of "${spec}" is forbidden in tools/release/cut.ts`).toBe(
        true,
      );
      if (spec === './preview-smoke') {
        sawTypeOnlyPreviewSmokeImport = true;
      }
    }
    expect(sawTypeOnlyPreviewSmokeImport).toBe(true);
    expect(source).toContain("import('./preview-smoke')");
  });

  it('passes OXC AST strip-only/type-safety, sim import purity, and originality redline audits across the repo', () => {
    const codeQuality = auditReleaseToolsCodeQuality(REPO_ROOT);
    expect(codeQuality.ok, codeQuality.violations.join('\n')).toBe(true);
    expect(codeQuality.scannedFiles).toBeGreaterThanOrEqual(6);
    expect(codeQuality.violations).toEqual([]);

    const simPurity = auditSimImportPurity(REPO_ROOT);
    expect(simPurity.ok, simPurity.violations.join('\n')).toBe(true);
    expect(simPurity.violations).toEqual([]);

    const originality = auditOriginalityRedline(REPO_ROOT);
    expect(originality.ok, originality.violations.join('\n')).toBe(true);
    expect(originality.violations).toEqual([]);
  });
});

describe('Commit 11 Pre-Audit R1 regressions (Findings 1-6 + archive-backed smoke wiring)', () => {
  it('Finding 1 & Finding 2: rejects --out-dir inside --diff-base, symlinked/dir --out & .sha256 targets, symlinked/dangling --diff-base, and Windows reserved --out basenames BEFORE preflight', async () => {
    const tmpRoot = makeTempDir('nightcodex-cut-preaudit-f12-');
    const tmpDist = path.join(tmpRoot, 'dist');
    const tmpRel = path.join(tmpRoot, 'release');
    const baseDir = path.join(tmpRoot, 'baseline-dist');
    const spyPreflight = vi.fn();

    try {
      fs.mkdirSync(tmpDist, { recursive: true });
      fs.mkdirSync(tmpRel, { recursive: true });
      writeSyntheticValidDist(baseDir);

      // Finding 1: --out-dir inside --diff-base must be rejected BEFORE preflight destroys baseline-dist
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: path.join(baseDir, 'assets'),
            releaseDir: tmpRel,
            diffBase: baseDir,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/overlaps build --out-dir/i);

      // Finding 2: existing directory at --out or .sha256 sidecar must be rejected BEFORE preflight
      const dirAsOut = path.join(tmpRel, 'dir-out.tar.gz');
      fs.mkdirSync(dirAsOut, { recursive: true });
      await expect(
        runReleaseCut(
          { mode: 'fast', outDir: tmpDist, outFile: dirAsOut, runners: { runPreflight: spyPreflight } },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/directory|regular file/i);
      fs.rmSync(dirAsOut, { recursive: true, force: true });

      const dirAsSha = path.join(tmpRel, 'ok-name.tar.gz.sha256');
      fs.mkdirSync(dirAsSha, { recursive: true });
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            outFile: path.join(tmpRel, 'ok-name.tar.gz'),
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/directory|regular file/i);
      fs.rmSync(dirAsSha, { recursive: true, force: true });

      // Finding 2: directory at predicted default archive / .sha256 in --release-dir
      const predictedShaDir = path.join(tmpRel, 'nightcodex-0.1.0.tar.gz.sha256');
      fs.mkdirSync(predictedShaDir, { recursive: true });
      await expect(
        runReleaseCut(
          { mode: 'fast', outDir: tmpDist, releaseDir: tmpRel, runners: { runPreflight: spyPreflight } },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/directory|regular file/i);
      fs.rmSync(predictedShaDir, { recursive: true, force: true });

      // Finding 2: symlink/junction guards (dangling symlink, symlinked diffBase, symlinked --out / .sha256)
      const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
      const linkedBaseDir = path.join(tmpRoot, 'baseline-link');
      fs.symlinkSync(baseDir, linkedBaseDir, dirLinkType);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            diffBase: linkedBaseDir,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/symbolic link/i);

      const danglingLink = path.join(tmpRoot, 'dangling-link');
      fs.symlinkSync(path.join(tmpRoot, 'missing-target'), danglingLink, dirLinkType);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            diffBase: danglingLink,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/Unresolvable symbolic link|symbolic link/i);

      // Junctioned --out pointing into distDir must be caught before preflight
      const junctionOut = path.join(tmpRel, 'evil-out.tar.gz');
      fs.symlinkSync(tmpDist, junctionOut, dirLinkType);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            outFile: junctionOut,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/symbolic link|inside --out-dir/i);
      fs.rmSync(junctionOut, { recursive: true, force: true });

      // Junctioned .sha256 sidecar pointing at diffBase must be caught before preflight
      const junctionSha = path.join(tmpRel, 'sidecar-clash.tar.gz.sha256');
      fs.symlinkSync(baseDir, junctionSha, dirLinkType);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            outFile: path.join(tmpRel, 'sidecar-clash.tar.gz'),
            diffBase: baseDir,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/symbolic link|collides/i);
      fs.rmSync(junctionSha, { recursive: true, force: true });

      // Windows reserved --out basenames (CON, NUL, COM0, COM¹, LPT0, CONIN$)
      for (const badName of [
        'CON.tar.gz',
        'NUL.tar.gz',
        'COM0.tar.gz',
        'COM\u00b9.tar.gz',
        'LPT0.tar.gz',
        'CONIN$.tar.gz',
      ]) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: tmpDist,
              outFile: path.join(tmpRel, badName),
              runners: { runPreflight: spyPreflight },
            },
            REPO_ROOT,
          ),
          badName,
        ).rejects.toThrow(/Invalid output archive filename/i);
      }

      // Programmatic invalid numeric thresholds (NaN, Infinity, -1) fail before preflight
      for (const badOpts of [
        { diffBase: baseDir, maxJsRawDeltaKb: Number.NaN },
        { diffBase: baseDir, maxJsRawDeltaKb: Number.POSITIVE_INFINITY },
        { diffBase: baseDir, maxJsRawDeltaKb: -1 },
        { diffBase: baseDir, maxJsGzipDeltaKb: Number.NaN },
        { diffBase: baseDir, maxJsGzipDeltaKb: -0.5 },
        { smoke: true, smokePort: 80 },
        { smoke: true, smokeSeed: -1 },
        { smoke: true, smokeFloors: 6 },
        { testWorkers: 3 },
      ]) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: tmpDist,
              releaseDir: tmpRel,
              ...badOpts,
              runners: { runPreflight: spyPreflight },
            },
            REPO_ROOT,
          ),
        ).rejects.toThrow(/Invalid/i);
      }

      // Finding 1 (R1 P2 #1): Bidirectional --out-dir vs --out / .sha256 / predictedDefaultArchive / .sha256 overlap BEFORE preflight
      for (const badOverlap of [
        {
          label: 'outDir inside --out',
          outDir: path.join(tmpRel, 'rc1.tar.gz', 'dist'),
          outFile: path.join(tmpRel, 'rc1.tar.gz'),
        },
        {
          label: 'outDir inside --out.sha256',
          outDir: path.join(tmpRel, 'rc1.tar.gz.sha256', 'dist'),
          outFile: path.join(tmpRel, 'rc1.tar.gz'),
        },
        {
          label: 'outDir equals predictedDefaultArchive',
          outDir: path.join(tmpRel, 'nightcodex-0.1.0.tar.gz'),
          releaseDir: tmpRel,
        },
        {
          label: 'outDir inside predictedDefaultArchive.sha256',
          outDir: path.join(tmpRel, 'nightcodex-0.1.0.tar.gz.sha256', 'dist'),
          releaseDir: tmpRel,
        },
      ]) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              ...badOverlap,
              runners: { runPreflight: spyPreflight },
            },
            REPO_ROOT,
          ),
          badOverlap.label,
        ).rejects.toThrow(/overlapping --out-dir|inside --out-dir/i);
      }

      expect(spyPreflight).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Finding 3 & Finding 5: fails fast on preflight-vs-pack aggregateSha256 mismatch and suppresses unverified/empty archive fields when pack fails', async () => {
    const tmpRoot = makeTempDir('nightcodex-cut-preaudit-f35-');
    const distDir = path.join(tmpRoot, 'dist');
    const outArchive = path.join(tmpRoot, 'release', 'cut.tar.gz');

    try {
      // R1 P2 #2: preflightReport.ok=true with missing or falsified buildSummary / aggregateSha256 must fail closed at Stage 1
      const badPreflightCases: ReadonlyArray<{
        readonly name: string;
        readonly buildSummary: ReleasePreflightReport['buildSummary'];
        readonly pattern: RegExp;
      }> = [
        {
          name: 'buildSummary=null',
          buildSummary: null,
          pattern: /without reporting required buildSummary provenance/i,
        },
        {
          name: 'buildSummary.ok=false',
          buildSummary: {
            ok: false,
            reproducible: true,
            budgetsOk: true,
            aggregateSha256: 'a'.repeat(64),
            manifestSha256: 'b'.repeat(64),
          },
          pattern: /buildSummary reported ok=false/i,
        },
        {
          name: 'buildSummary.reproducible=false',
          buildSummary: {
            ok: true,
            reproducible: false,
            budgetsOk: true,
            aggregateSha256: 'a'.repeat(64),
            manifestSha256: 'b'.repeat(64),
          },
          pattern: /buildSummary reported reproducible=false/i,
        },
        {
          name: 'buildSummary.budgetsOk=false',
          buildSummary: {
            ok: true,
            reproducible: true,
            budgetsOk: false,
            aggregateSha256: 'a'.repeat(64),
            manifestSha256: 'b'.repeat(64),
          },
          pattern: /buildSummary reported budgetsOk=false/i,
        },
        {
          name: 'buildSummary.aggregateSha256=null',
          buildSummary: {
            ok: true,
            reproducible: true,
            budgetsOk: true,
            aggregateSha256: null,
            manifestSha256: 'b'.repeat(64),
          },
          pattern: /omitted required aggregateSha256/i,
        },
        {
          name: 'buildSummary.aggregateSha256=""',
          buildSummary: {
            ok: true,
            reproducible: true,
            budgetsOk: true,
            aggregateSha256: '',
            manifestSha256: 'b'.repeat(64),
          },
          pattern: /omitted required aggregateSha256/i,
        },
      ];
      for (const tc of badPreflightCases) {
        const spyPackOnBadPreflight = vi.fn();
        const res = await runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            outFile: outArchive,
            runners: {
              runPreflight: async ({ outDir }) => {
                writeSyntheticValidDist(outDir ?? distDir);
                return {
                  ...makeStubPreflightReport(outDir ?? distDir, { ok: true }),
                  buildSummary: tc.buildSummary,
                };
              },
              packArchive: spyPackOnBadPreflight,
            },
          },
          REPO_ROOT,
        );
        expect(res.ok, tc.name).toBe(false);
        expect(spyPackOnBadPreflight, tc.name).not.toHaveBeenCalled();
        expect(res.steps.map((s) => `${s.id}:${s.status}`), tc.name).toEqual([
          'preflight:failed',
          'pack:skipped',
          'verify-archive:skipped',
          'diff:skipped',
          'smoke:skipped',
        ]);
        expect(res.failureReasons[0], tc.name).toMatch(tc.pattern);
      }

      // Finding 3 & Post-C11 P1 #3: preflight built aggregateSha256 'aaaa...', but distDir was replaced before pack ran
      // Case A: Fresh target — MUST NOT create stray unverified .tar.gz or .sha256 on disk
      const spyVerify = vi.fn();
      const mismatchReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          outFile: outArchive,
          runners: {
            runPreflight: async ({ outDir }) => {
              writeSyntheticValidDist(outDir ?? distDir);
              return makeStubPreflightReport(outDir ?? distDir, {
                ok: true,
                aggregateSha256: 'a'.repeat(64),
              });
            },
            verifyArchive: spyVerify,
          },
        },
        REPO_ROOT,
      );
      expect(mismatchReport.ok).toBe(false);
      expect(spyVerify).not.toHaveBeenCalled();
      expect(mismatchReport.steps.map((s) => `${s.id}:${s.status}`)).toEqual([
        'preflight:passed',
        'pack:failed',
        'verify-archive:skipped',
        'diff:skipped',
        'smoke:skipped',
      ]);
      expect(mismatchReport.failureReasons[0]).toMatch(/aggregateSha256 mismatch/i);
      expect(mismatchReport.archivePath).toBeNull();
      expect(mismatchReport.archiveSha256).toBeNull();
      expect(mismatchReport.aggregateSha256).toBe('a'.repeat(64));
      expect(fs.existsSync(outArchive)).toBe(false);
      expect(fs.existsSync(`${outArchive}.sha256`)).toBe(false);

      // Case B: Pre-existing verified archive — MUST NOT be overwritten when provenance mismatches
      const existingArchive = path.join(tmpRoot, 'release', 'existing-verified.tar.gz');
      const existingSha = `${existingArchive}.sha256`;
      fs.mkdirSync(path.dirname(existingArchive), { recursive: true });
      fs.writeFileSync(existingArchive, 'PRIOR-VERIFIED-ARCHIVE-SENTINEL', 'utf8');
      fs.writeFileSync(existingSha, 'PRIOR-SHA256-SENTINEL\n', 'utf8');
      const preserveReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          outFile: existingArchive,
          runners: {
            runPreflight: async ({ outDir }) => {
              writeSyntheticValidDist(outDir ?? distDir);
              return makeStubPreflightReport(outDir ?? distDir, {
                ok: true,
                aggregateSha256: 'a'.repeat(64),
              });
            },
            verifyArchive: spyVerify,
          },
        },
        REPO_ROOT,
      );
      expect(preserveReport.ok).toBe(false);
      expect(preserveReport.steps.find((s) => s.id === 'pack')?.status).toBe('failed');
      expect(fs.readFileSync(existingArchive, 'utf8')).toBe('PRIOR-VERIFIED-ARCHIVE-SENTINEL');
      expect(fs.readFileSync(existingSha, 'utf8')).toBe('PRIOR-SHA256-SENTINEL\n');

      // Finding 5: packArchive returns ok=false with empty strings -> report fields are null and human report never prints "Package    : @"
      const packFailReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          outFile: outArchive,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distDir);
              return makeStubPreflightReport(outDir ?? distDir, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            packArchive: () => ({
              ok: false,
              mode: 'pack',
              distDir,
              archivePath: '',
              sha256FilePath: '',
              archiveSha256: '',
              archiveBytes: 0,
              fileCount: 0,
              aggregateSha256: '',
              packageName: '',
              packageVersion: '',
              durationMs: 1,
              errors: ['pack failed intentionally'],
            }),
          },
        },
        REPO_ROOT,
      );
      expect(packFailReport.ok).toBe(false);
      expect(packFailReport.archivePath).toBeNull();
      expect(packFailReport.sha256FilePath).toBeNull();
      expect(packFailReport.archiveSha256).toBeNull();
      expect(packFailReport.packageName).toBeNull();
      expect(packFailReport.packageVersion).toBeNull();
      const human = formatCutHumanReport(packFailReport);
      expect(human).not.toContain('Package    : @');
      expect(human).not.toMatch(/^Archive\s+:\s*$/m);
      expect(human).not.toMatch(/^ArchiveSHA\s+:\s*$/m);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Finding 4: resolves programmatic relative outDir, releaseDir, outFile, and diffBase against repoRoot rather than process.cwd()', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-reporoot-');
    try {
      const baseDist = path.join(tmpRepo, 'baseline-dist');
      writeSyntheticValidDist(baseDist);

      const report = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          outFile: '.vite/release/rc-rel.tar.gz',
          diffBase: 'baseline-dist',
          runners: {
            runPreflight: async ({ outDir }) => {
              const target = outDir ?? path.join(tmpRepo, 'custom-dist');
              const built = writeSyntheticValidDist(target);
              return makeStubPreflightReport(target, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
          },
        },
        tmpRepo,
      );

      expect(report.ok, report.failureReasons.join('\n')).toBe(true);
      expect(report.outDir).toBe(path.join(tmpRepo, 'custom-dist'));
      expect(report.outFile).toBe(path.join(tmpRepo, '.vite', 'release', 'rc-rel.tar.gz'));
      expect(report.archivePath).toBe(path.join(tmpRepo, '.vite', 'release', 'rc-rel.tar.gz'));
      expect(fs.existsSync(path.join(tmpRepo, '.vite', 'release', 'rc-rel.tar.gz'))).toBe(true);
      expect(report.diff?.ok).toBe(true);
      expect(report.diff?.base.inputPath).toBe(baseDist);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Finding 6: exercises verifyReport.ok=true consistency mismatches, diff/smoke provenance mismatches, Stage 2 manifest self-clobber, and stage runner exceptions', async () => {
    const tmpRoot = makeTempDir('nightcodex-cut-preaudit-f6-');
    const distDir = path.join(tmpRoot, 'dist');
    const outArchive = path.join(tmpRoot, 'release', 'cut.tar.gz');
    const baseDist = path.join(tmpRoot, 'base-dist');

    try {
      writeSyntheticValidDist(baseDist);

      // 1. verifyReport.ok === true with each consistency mismatch independently
      const verifyMutations: ReadonlyArray<{
        readonly name: string;
        readonly mutate: (orig: ReturnType<typeof import('../tools/release/pack').verifyReleaseArchive>) => ReturnType<typeof import('../tools/release/pack').verifyReleaseArchive>;
        readonly pattern: RegExp;
      }> = [
        { name: 'archiveSha256', mutate: (r) => ({ ...r, archiveSha256: 'f'.repeat(64) }), pattern: /SHA-256 mismatch/i },
        { name: 'archiveBytes', mutate: (r) => ({ ...r, archiveBytes: r.archiveBytes + 1 }), pattern: /byte length mismatch/i },
        { name: 'fileCount', mutate: (r) => ({ ...r, fileCount: r.fileCount + 1 }), pattern: /file count mismatch/i },
        { name: 'aggregateSha256', mutate: (r) => ({ ...r, aggregateSha256: 'e'.repeat(64) }), pattern: /aggregateSha256 mismatch/i },
        { name: 'budgetsOk', mutate: (r) => ({ ...r, budgetsOk: false }), pattern: /budgetsOk=false/i },
      ];
      const { verifyReleaseArchive } = await import('../tools/release/pack');
      for (const tc of verifyMutations) {
        const res = await runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            outFile: outArchive,
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir ?? distDir);
                return makeStubPreflightReport(outDir ?? distDir, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                });
              },
              verifyArchive: (opts) => tc.mutate(verifyReleaseArchive(opts)),
            },
          },
          REPO_ROOT,
        );
        expect(res.ok, tc.name).toBe(false);
        expect(res.steps.find((s) => s.id === 'verify-archive')?.status, tc.name).toBe('failed');
        expect(res.failureReasons[0], tc.name).toMatch(tc.pattern);
      }

      // 2. diffReport.ok === true with mismatched head.aggregateSha256 halts at diff
      const { runReleaseDiff } = await import('../tools/release/diff');
      const diffMismatch = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          outFile: outArchive,
          diffBase: baseDist,
          smoke: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distDir);
              return makeStubPreflightReport(outDir ?? distDir, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            runDiff: (opts, root) => {
              const real = runReleaseDiff(opts, root);
              return { ...real, head: { ...real.head, aggregateSha256: 'd'.repeat(64) } };
            },
            runSmoke: vi.fn(),
          },
        },
        REPO_ROOT,
      );
      expect(diffMismatch.ok).toBe(false);
      expect(diffMismatch.steps.map((s) => `${s.id}:${s.status}`)).toEqual([
        'preflight:passed',
        'pack:passed',
        'verify-archive:passed',
        'diff:failed',
        'smoke:skipped',
      ]);
      expect(diffMismatch.failureReasons[0]).toMatch(/Diff head aggregateSha256 mismatch/i);

      // 3. R1 P2 #4: Independent Stage 5 smoke provenance tests (missing archive, archiveSha256-only mismatch, aggregateSha256-only mismatch)
      let latestBuiltAggSha = '';
      const smokeProvenanceCases: ReadonlyArray<{
        readonly name: string;
        readonly makeReport: (smokeOpts: PreviewSmokeRunOptions) => PreviewSmokeReport;
        readonly pattern: RegExp;
      }> = [
        {
          name: 'archive=undefined',
          makeReport: (smokeOpts) => {
            const base = makeStubSmokeReport(smokeOpts, true);
            const { archive: _omitted, ...withoutArchive } = base;
            return withoutArchive;
          },
          pattern: /without reporting verified archive provenance/i,
        },
        {
          name: 'archive=null',
          makeReport: (smokeOpts) => ({
            ...makeStubSmokeReport(smokeOpts, true),
            archive: null,
          }),
          pattern: /without reporting verified archive provenance/i,
        },
        {
          name: 'archiveSha256-only mismatch',
          makeReport: (smokeOpts) =>
            makeStubSmokeReport(smokeOpts, true, {
              archiveSha256: 'c'.repeat(64),
              aggregateSha256: latestBuiltAggSha,
            }),
          pattern: /Smoke archive SHA-256 mismatch/i,
        },
        {
          name: 'aggregateSha256-only mismatch',
          makeReport: (smokeOpts) =>
            makeStubSmokeReport(smokeOpts, true, {
              archiveSha256: sha256Hex(fs.readFileSync(smokeOpts.archivePath!)),
              aggregateSha256: 'b'.repeat(64),
            }),
          pattern: /Smoke archive aggregateSha256 mismatch/i,
        },
      ];
      for (const tc of smokeProvenanceCases) {
        const res = await runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            outFile: outArchive,
            smoke: true,
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir ?? distDir);
                latestBuiltAggSha = built.manifest.aggregateSha256;
                return makeStubPreflightReport(outDir ?? distDir, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                });
              },
              runSmoke: async (smokeOpts) => tc.makeReport(smokeOpts),
            },
          },
          REPO_ROOT,
        );
        expect(res.ok, tc.name).toBe(false);
        expect(res.steps.find((s) => s.id === 'smoke')?.status, tc.name).toBe('failed');
        expect(res.failureReasons[0], tc.name).toMatch(tc.pattern);
      }

      // 4. Stage 2 manifest self-clobber when repoRoot has no package.json matching dist/build-manifest.json
      const noPkgRepo = path.join(tmpRoot, 'no-pkg-repo');
      const noPkgRel = path.join(noPkgRepo, 'rel');
      fs.mkdirSync(noPkgRel, { recursive: true });
      const clobberArchive = path.join(noPkgRel, 'custompkg-9.9.9.tar.gz');
      fs.writeFileSync(clobberArchive, 'existing-baseline', 'utf8');
      const stage2Clobber = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'dist',
          releaseDir: 'rel',
          diffBase: clobberArchive,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!, {
                packageName: 'custompkg',
                packageVersion: '9.9.9',
              });
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
          },
        },
        noPkgRepo,
      );
      expect(stage2Clobber.ok).toBe(false);
      expect(stage2Clobber.steps.find((s) => s.id === 'pack')?.status).toBe('failed');
      expect(stage2Clobber.failureReasons[0]).toMatch(/Refusing to overwrite --diff-base/i);
      expect(fs.readFileSync(clobberArchive, 'utf8')).toBe('existing-baseline');

      // 5. Stage runner exceptions (stages 1..5 throwing) produce clean FAIL reports with downstream stages skipped
      const throwCases: ReadonlyArray<{ readonly stage: string; readonly runners: ReleaseCutRunners }> = [
        {
          stage: 'preflight',
          runners: {
            runPreflight: async () => {
              throw new Error('preflight boom');
            },
          },
        },
        {
          stage: 'pack',
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distDir);
              return makeStubPreflightReport(outDir ?? distDir, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            packArchive: () => {
              throw new Error('pack boom');
            },
          },
        },
        {
          stage: 'verify-archive',
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distDir);
              return makeStubPreflightReport(outDir ?? distDir, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            verifyArchive: () => {
              throw new Error('verify-archive boom');
            },
          },
        },
        {
          stage: 'diff',
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distDir);
              return makeStubPreflightReport(outDir ?? distDir, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            runDiff: () => {
              throw new Error('diff boom');
            },
          },
        },
        {
          stage: 'smoke',
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir ?? distDir);
              return makeStubPreflightReport(outDir ?? distDir, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            runSmoke: async () => {
              throw new Error('smoke boom');
            },
          },
        },
      ];
      for (const tc of throwCases) {
        const res = await runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            outFile: outArchive,
            diffBase: baseDist,
            smoke: true,
            runners: tc.runners,
          },
          REPO_ROOT,
        );
        expect(res.ok, tc.stage).toBe(false);
        expect(res.steps.find((s) => s.id === tc.stage)?.status, tc.stage).toBe('failed');
        expect(res.failureReasons[0], tc.stage).toContain(`${tc.stage} boom`);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('Commit 12: --report-out atomic receipt & --smoke-screenshots-dir', () => {
  it('resolves CLI relative --report-out & --smoke-screenshots-dir against process.cwd() and rejects invalid/reserved --report-out filenames and unsafe parents BEFORE Stage 1', async () => {
    const tmpRoot = makeTempDir('nightcodex-cut-c12-guards-');
    const tmpDist = path.join(tmpRoot, 'dist');
    const tmpRel = path.join(tmpRoot, 'release');
    const fakeRepo = path.join(tmpRoot, 'other-repo');
    const spyPreflight = vi.fn();

    try {
      // CLI relative paths resolve against process.cwd(), NOT repoRoot
      const parsedCli = parseCutCliArgs(
        [
          '--report-out',
          'rel-receipt.json',
          '--smoke',
          '--smoke-screenshots-dir=docs/screens',
        ],
        fakeRepo,
      );
      expect(parsedCli.reportOut).toBe(path.resolve(process.cwd(), 'rel-receipt.json'));
      expect(parsedCli.smokeScreenshotsDir).toBe(path.resolve(process.cwd(), 'docs/screens'));

      fs.mkdirSync(tmpDist, { recursive: true });
      fs.mkdirSync(tmpRel, { recursive: true });

      // Programmatic --smoke-screenshots-dir without --smoke fails fast before Stage 1
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: false,
            smokeScreenshotsDir: path.join(tmpRoot, 'shots'),
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/--smoke-screenshots-dir requires --smoke/i);

      // Invalid / empty / NUL / directory-like --report-out values (CLI + programmatic)
      expect(() => parseCutCliArgs(['--report-out', 'receipt.json/'], REPO_ROOT)).toThrow(
        /not a directory/i,
      );
      expect(() => parseCutCliArgs(['--report-out=receipt.json/.'], REPO_ROOT)).toThrow(
        /not a directory/i,
      );
      expect(() => parseCutCliArgs(['--report-out=receipt.json/sub/..'], REPO_ROOT)).toThrow(
        /not a directory/i,
      );
      for (const badPath of [
        '',
        '   ',
        path.join(tmpRel, 'bad\0receipt.json'),
        `${path.join(tmpRel, 'receipt.json')}/`,
        `${path.join(tmpRel, 'receipt.json')}\\`,
        `${path.join(tmpRel, 'receipt.json')}/.`,
        `${path.join(tmpRel, 'receipt.json')}/sub/..`,
      ]) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: tmpDist,
              releaseDir: tmpRel,
              reportOut: badPath,
              runners: { runPreflight: spyPreflight },
            },
            REPO_ROOT,
          ),
          JSON.stringify(badPath),
        ).rejects.toThrow(/--report-out|release report/i);
      }

      // Bad extensions, bare .json, invalid chars, whitespace, and Windows reserved DOS device names
      for (const badName of [
        '.json',
        'receipt.txt',
        'receipt.tar.gz',
        'receipt',
        'receipt.json.',
        'receipt.json ',
        ' receipt.json',
        'bad<name>.json',
        'bad:name.json',
        'bad?name.json',
        'bad*name.json',
        'bad|name.json',
        'bad"name.json',
        'bad\x07name.json',
        'CON.json',
        'con.json',
        'CON .json',
        'PRN.json',
        'AUX.json',
        'NUL.json',
        'COM0.json',
        'COM9.json',
        'COM\u00b9.json',
        'COM\u00b2.json',
        'COM\u00b3.json',
        'LPT0.json',
        'LPT\u00b9.json',
        'LPT\u00b2.json',
        'LPT\u00b3.json',
        'CONIN$.json',
        'CONOUT$.json',
      ]) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: tmpDist,
              releaseDir: tmpRel,
              reportOut: path.join(tmpRel, badName),
              runners: { runPreflight: spyPreflight },
            },
            REPO_ROOT,
          ),
          badName,
        ).rejects.toThrow(/Invalid release report filename/i);
      }

      // Unsafe parent dirs rejected via assertSafeOutDir (repo root, src/, docs/, .git/, os.tmpdir())
      for (const unsafeReport of [
        path.join(REPO_ROOT, 'receipt.json'),
        path.join(REPO_ROOT, 'src', 'receipt.json'),
        path.join(REPO_ROOT, 'docs', 'receipt.json'),
        path.join(REPO_ROOT, '.git', 'receipt.json'),
        path.join(os.tmpdir(), 'receipt.json'),
      ]) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: tmpDist,
              releaseDir: tmpRel,
              reportOut: unsafeReport,
              runners: { runPreflight: spyPreflight },
            },
            REPO_ROOT,
          ),
          unsafeReport,
        ).rejects.toThrow(/Refusing unsafe outDir/i);
      }

      // Existing directory at --report-out
      const dirAsReport = path.join(tmpRel, 'dir-receipt.json');
      fs.mkdirSync(dirAsReport, { recursive: true });
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            reportOut: dirAsReport,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/directory or non-regular file/i);
      fs.rmSync(dirAsReport, { recursive: true, force: true });

      // Symlink/junction at --report-out or its parent dir
      const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
      const linkTargetDir = path.join(tmpRoot, 'real-dir');
      fs.mkdirSync(linkTargetDir, { recursive: true });
      const junctionAsReport = path.join(tmpRel, 'link-receipt.json');
      fs.symlinkSync(linkTargetDir, junctionAsReport, dirLinkType);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            reportOut: junctionAsReport,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/symbolic link/i);
      fs.rmSync(junctionAsReport, { recursive: true, force: true });

      const junctionParent = path.join(tmpRoot, 'link-parent');
      fs.symlinkSync(linkTargetDir, junctionParent, dirLinkType);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            reportOut: path.join(junctionParent, 'receipt.json'),
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/symbolic link/i);

      // --smoke-screenshots-dir guards: protected repo paths, regular file, symlink/junction, dangling/non-dir ancestors
      for (const badShots of [
        REPO_ROOT,
        path.dirname(REPO_ROOT),
        path.join(REPO_ROOT, 'src'),
        path.join(REPO_ROOT, 'src', 'sim'),
        path.join(REPO_ROOT, '.git'),
        path.join(REPO_ROOT, '.git', 'hooks'),
        path.join(REPO_ROOT, 'tests'),
        path.join(REPO_ROOT, 'tools'),
        path.join(REPO_ROOT, 'node_modules'),
      ]) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: tmpDist,
              releaseDir: tmpRel,
              smoke: true,
              smokeScreenshotsDir: badShots,
              runners: { runPreflight: spyPreflight },
            },
            REPO_ROOT,
          ),
          badShots,
        ).rejects.toThrow(/Refusing --smoke-screenshots-dir/i);
      }

      // Also test a real .git directory inside a synthetic repo root (in git worktrees, REPO_ROOT/.git is a file)
      const gitDirRepo = path.join(tmpRoot, 'git-dir-repo');
      fs.mkdirSync(path.join(gitDirRepo, '.git', 'hooks'), { recursive: true });
      for (const gitShotPath of [
        path.join(gitDirRepo, '.git'),
        path.join(gitDirRepo, '.git', 'hooks'),
      ]) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: tmpDist,
              releaseDir: tmpRel,
              smoke: true,
              smokeScreenshotsDir: gitShotPath,
              runners: { runPreflight: spyPreflight },
            },
            gitDirRepo,
          ),
          gitShotPath,
        ).rejects.toThrow(/protected repository path/i);
      }

      const fileAsShots = path.join(tmpRoot, 'not-a-dir.txt');
      fs.writeFileSync(fileAsShots, 'file', 'utf8');
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: fileAsShots,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/not a regular directory/i);

      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: path.join(fileAsShots, 'nested'),
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/not a directory/i);

      const linkAsShots = path.join(tmpRoot, 'shots-link');
      fs.symlinkSync(linkTargetDir, linkAsShots, dirLinkType);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: linkAsShots,
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/symbolic link/i);

      const danglingAncestor = path.join(tmpRoot, 'dangling-shots');
      fs.symlinkSync(path.join(tmpRoot, 'does-not-exist-target'), danglingAncestor, dirLinkType);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: path.join(danglingAncestor, 'sub'),
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/Unresolvable symbolic link/i);

      const linkToSrc = path.join(tmpRoot, 'link-to-src');
      fs.symlinkSync(path.join(REPO_ROOT, 'src'), linkToSrc, dirLinkType);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: path.join(linkToSrc, 'nested-shots'),
            runners: { runPreflight: spyPreflight },
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/protected repository path/i);

      expect(spyPreflight).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('enforces bidirectional overlap guards across --report-out, --smoke-screenshots-dir, --out-dir, --out/.sha256, predictedDefaultArchive/.sha256, --diff-base, and Stage 2 expectedArchivePath', async () => {
    const tmpRoot = makeTempDir('nightcodex-cut-c12-overlaps-');
    const tmpDist = path.join(tmpRoot, 'dist');
    const tmpRel = path.join(tmpRoot, 'release');
    const baseDir = path.join(tmpRoot, 'baseline-dist');
    const spyPreflight = vi.fn();

    try {
      fs.mkdirSync(tmpDist, { recursive: true });
      fs.mkdirSync(tmpRel, { recursive: true });
      writeSyntheticValidDist(baseDir);

      const outArchive = path.join(tmpRel, 'rc1.tar.gz');
      const predictedArchive = path.join(tmpRel, 'nightcodex-0.1.0.tar.gz');
      const baseManifest = path.join(baseDir, 'build-manifest.json');

      const upfrontOverlapCases: ReadonlyArray<{
        readonly label: string;
        readonly opts: {
          readonly outDir?: string;
          readonly releaseDir?: string | null;
          readonly outFile?: string | null;
          readonly diffBase?: string | null;
          readonly reportOut?: string | null;
          readonly smoke?: boolean;
          readonly smokeScreenshotsDir?: string | null;
        };
      }> = [
        // --report-out <-> --out-dir
        {
          label: 'reportOut inside outDir',
          opts: { outDir: tmpDist, releaseDir: tmpRel, reportOut: path.join(tmpDist, 'receipt.json') },
        },
        {
          label: 'outDir inside reportOut',
          opts: {
            outDir: path.join(tmpRoot, 'receipt.json', 'dist'),
            releaseDir: tmpRel,
            reportOut: path.join(tmpRoot, 'receipt.json'),
          },
        },
        // --report-out <-> --out / --out.sha256
        {
          label: 'reportOut inside --out',
          opts: { outDir: tmpDist, outFile: outArchive, reportOut: path.join(outArchive, 'receipt.json') },
        },
        {
          label: 'reportOut inside --out.sha256',
          opts: {
            outDir: tmpDist,
            outFile: outArchive,
            reportOut: path.join(`${outArchive}.sha256`, 'receipt.json'),
          },
        },
        {
          label: '--out inside reportOut',
          opts: {
            outDir: tmpDist,
            outFile: path.join(tmpRel, 'receipt.json', 'rc1.tar.gz'),
            reportOut: path.join(tmpRel, 'receipt.json'),
          },
        },
        // --report-out <-> --release-dir / predictedDefaultArchive / .sha256
        {
          label: 'releaseDir equals reportOut',
          opts: {
            outDir: tmpDist,
            releaseDir: path.join(tmpRoot, 'rel.json'),
            reportOut: path.join(tmpRoot, 'rel.json'),
          },
        },
        {
          label: 'releaseDir inside reportOut',
          opts: {
            outDir: tmpDist,
            releaseDir: path.join(tmpRoot, 'rel.json', 'nested'),
            reportOut: path.join(tmpRoot, 'rel.json'),
          },
        },
        {
          label: 'reportOut inside predictedDefaultArchive',
          opts: {
            outDir: tmpDist,
            releaseDir: tmpRel,
            reportOut: path.join(predictedArchive, 'receipt.json'),
          },
        },
        {
          label: 'reportOut inside predictedDefaultArchive.sha256',
          opts: {
            outDir: tmpDist,
            releaseDir: tmpRel,
            reportOut: path.join(`${predictedArchive}.sha256`, 'receipt.json'),
          },
        },
        // --report-out <-> --diff-base
        {
          label: 'reportOut equals diffBase build-manifest.json',
          opts: { outDir: tmpDist, releaseDir: tmpRel, diffBase: baseManifest, reportOut: baseManifest },
        },
        {
          label: 'reportOut inside diffBase dir',
          opts: {
            outDir: tmpDist,
            releaseDir: tmpRel,
            diffBase: baseDir,
            reportOut: path.join(baseDir, 'receipt.json'),
          },
        },
        // --smoke-screenshots-dir <-> --out-dir
        {
          label: 'smokeScreenshotsDir equals outDir',
          opts: { outDir: tmpDist, releaseDir: tmpRel, smoke: true, smokeScreenshotsDir: tmpDist },
        },
        {
          label: 'smokeScreenshotsDir inside outDir',
          opts: {
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: path.join(tmpDist, 'screens'),
          },
        },
        {
          label: 'outDir inside smokeScreenshotsDir',
          opts: {
            outDir: path.join(tmpRoot, 'shots-parent', 'dist'),
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: path.join(tmpRoot, 'shots-parent'),
          },
        },
        // --smoke-screenshots-dir <-> --out / .sha256
        {
          label: 'smokeScreenshotsDir contains --out',
          opts: { outDir: tmpDist, outFile: outArchive, smoke: true, smokeScreenshotsDir: tmpRel },
        },
        {
          label: 'smokeScreenshotsDir inside --out',
          opts: {
            outDir: tmpDist,
            outFile: outArchive,
            smoke: true,
            smokeScreenshotsDir: path.join(outArchive, 'screens'),
          },
        },
        {
          label: 'smokeScreenshotsDir inside --out.sha256',
          opts: {
            outDir: tmpDist,
            outFile: outArchive,
            smoke: true,
            smokeScreenshotsDir: path.join(`${outArchive}.sha256`, 'screens'),
          },
        },
        // --smoke-screenshots-dir <-> --release-dir / predictedDefaultArchive / .sha256
        {
          label: 'smokeScreenshotsDir equals releaseDir',
          opts: { outDir: tmpDist, releaseDir: tmpRel, smoke: true, smokeScreenshotsDir: tmpRel },
        },
        {
          label: 'smokeScreenshotsDir inside predictedDefaultArchive',
          opts: {
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: path.join(predictedArchive, 'screens'),
          },
        },
        {
          label: 'smokeScreenshotsDir inside predictedDefaultArchive.sha256',
          opts: {
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: path.join(`${predictedArchive}.sha256`, 'screens'),
          },
        },
        // --smoke-screenshots-dir <-> --diff-base
        {
          label: 'smokeScreenshotsDir equals diffBase dir',
          opts: { outDir: tmpDist, releaseDir: tmpRel, diffBase: baseDir, smoke: true, smokeScreenshotsDir: baseDir },
        },
        {
          label: 'smokeScreenshotsDir inside diffBase dir',
          opts: {
            outDir: tmpDist,
            releaseDir: tmpRel,
            diffBase: baseDir,
            smoke: true,
            smokeScreenshotsDir: path.join(baseDir, 'screens'),
          },
        },
        {
          label: 'smokeScreenshotsDir contains diffBase file',
          opts: {
            outDir: tmpDist,
            releaseDir: tmpRel,
            diffBase: baseManifest,
            smoke: true,
            smokeScreenshotsDir: baseDir,
          },
        },
        // --report-out <-> --smoke-screenshots-dir
        {
          label: 'reportOut inside smokeScreenshotsDir',
          opts: {
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: path.join(tmpRoot, 'shots'),
            reportOut: path.join(tmpRoot, 'shots', 'receipt.json'),
          },
        },
        {
          label: 'smokeScreenshotsDir inside reportOut',
          opts: {
            outDir: tmpDist,
            releaseDir: tmpRel,
            smoke: true,
            smokeScreenshotsDir: path.join(tmpRoot, 'receipt.json', 'shots'),
            reportOut: path.join(tmpRoot, 'receipt.json'),
          },
        },
      ];

      for (const tc of upfrontOverlapCases) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              ...tc.opts,
              runners: { runPreflight: spyPreflight },
            },
            REPO_ROOT,
          ),
          tc.label,
        ).rejects.toThrow(/overlapping/i);
      }
      expect(spyPreflight).not.toHaveBeenCalled();

      // Stage 2 dynamic expectedArchivePath / .sha256 overlap checks (no package.json in repoRoot)
      const noPkgRepo = path.join(tmpRoot, 'no-pkg-repo');
      fs.mkdirSync(path.join(noPkgRepo, 'rel'), { recursive: true });
      const expectedStage2Archive = path.join(noPkgRepo, 'rel', 'dynpkg-2.0.0.tar.gz');

      const stage2Cases: ReadonlyArray<{
        readonly label: string;
        readonly reportOut?: string;
        readonly smoke?: boolean;
        readonly smokeScreenshotsDir?: string;
        readonly pattern: RegExp;
      }> = [
        {
          label: 'Stage 2 expectedArchivePath overlaps reportOut',
          reportOut: path.join(expectedStage2Archive, 'receipt.json'),
          pattern: /overlapping release report --report-out/i,
        },
        {
          label: 'Stage 2 expectedArchivePath.sha256 overlaps reportOut',
          reportOut: path.join(`${expectedStage2Archive}.sha256`, 'receipt.json'),
          pattern: /overlapping release report --report-out/i,
        },
        {
          label: 'Stage 2 expectedArchivePath overlaps smokeScreenshotsDir',
          smoke: true,
          smokeScreenshotsDir: path.join(expectedStage2Archive, 'screens'),
          pattern: /overlapping --smoke-screenshots-dir/i,
        },
        {
          label: 'Stage 2 expectedArchivePath.sha256 overlaps smokeScreenshotsDir',
          smoke: true,
          smokeScreenshotsDir: path.join(`${expectedStage2Archive}.sha256`, 'screens'),
          pattern: /overlapping --smoke-screenshots-dir/i,
        },
      ];

      for (const tc of stage2Cases) {
        const spyPack = vi.fn();
        const res = await runReleaseCut(
          {
            mode: 'fast',
            outDir: 'dist',
            releaseDir: 'rel',
            ...(tc.reportOut !== undefined ? { reportOut: tc.reportOut } : {}),
            ...(tc.smoke !== undefined ? { smoke: tc.smoke } : {}),
            ...(tc.smokeScreenshotsDir !== undefined
              ? { smokeScreenshotsDir: tc.smokeScreenshotsDir }
              : {}),
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir!, {
                  packageName: 'dynpkg',
                  packageVersion: '2.0.0',
                });
                return makeStubPreflightReport(outDir!, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                });
              },
              packArchive: spyPack,
            },
          },
          noPkgRepo,
        );
        expect(res.ok, tc.label).toBe(false);
        expect(spyPack, tc.label).not.toHaveBeenCalled();
        expect(res.steps.find((s) => s.id === 'pack')?.status, tc.label).toBe('failed');
        expect(res.failureReasons[0], tc.label).toMatch(tc.pattern);
        if (tc.reportOut !== undefined) {
          // Commit 12 Pre-Audit P1 #2: Stage 2 reportOut conflict must NOT create colliding archive/sha256 dir or write receipt
          expect(res.reportOutPath, tc.label).toBeNull();
          expect(fs.existsSync(tc.reportOut), tc.label).toBe(false);
          expect(fs.existsSync(path.dirname(tc.reportOut)), tc.label).toBe(false);
        }
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('writes atomic JSON receipt on PASS & FAIL, overwrites cleanly with zero temp leftovers, forwards --smoke-screenshots-dir (including docs/screens), resolves relative paths against repoRoot, and writes NOTHING on AbortSignal', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c12-atomic-');
    try {
      // 1. Single-command release bundle layout inside repoRoot:
      //    .vite/release/nightcodex-0.1.0.tar.gz + .sha256 + .vite/release/receipt.json + docs/screens/
      //    Using relative programmatic paths resolved against tmpRepo (NOT process.cwd()).
      let capturedSmokeOpts: PreviewSmokeRunOptions | null = null;
      const expectedReceiptPath = path.join(tmpRepo, '.vite', 'release', 'receipt.json');
      const expectedDocsScreens = path.join(tmpRepo, 'docs', 'screens');

      const passReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          reportOut: '.vite/release/receipt.json',
          smoke: true,
          smokeScreenshotsDir: 'docs/screens',
          skipDevParity: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
            runSmoke: async (smokeOpts) => {
              capturedSmokeOpts = smokeOpts;
              const stub = makeStubSmokeReport(smokeOpts, true, {
                archiveSha256: sha256Hex(fs.readFileSync(smokeOpts.archivePath!)),
                aggregateSha256: JSON.parse(
                  fs.readFileSync(path.join(tmpRepo, 'custom-dist', 'build-manifest.json'), 'utf8'),
                ).aggregateSha256 as string,
              });
              return {
                ...stub,
                rootPreview: {
                  ...stub.rootPreview,
                  screenshots: {
                    passed: true,
                    timestamp: '20261211-033500',
                    outputDir: smokeOpts.screenshotsDir!,
                    files: [
                      {
                        kind: 'explore',
                        filename: 'prod-explore-20261211-033500.png',
                        filePath: path.join(smokeOpts.screenshotsDir!, 'prod-explore-20261211-033500.png'),
                        sourceTag: 'explore',
                        bytes: 21_000,
                      },
                      {
                        kind: 'battle',
                        filename: 'prod-battle-20261211-033500.png',
                        filePath: path.join(smokeOpts.screenshotsDir!, 'prod-battle-20261211-033500.png'),
                        sourceTag: 'battle',
                        bytes: 24_000,
                      },
                      {
                        kind: 'final',
                        filename: 'prod-final-20261211-033500.png',
                        filePath: path.join(smokeOpts.screenshotsDir!, 'prod-final-20261211-033500.png'),
                        sourceTag: 'final',
                        bytes: 26_000,
                      },
                    ],
                    errorCount: 0,
                    desyncErrorCount: 0,
                    failureReasons: [],
                  },
                },
              };
            },
          },
        },
        tmpRepo,
      );

      expect(passReport.ok, passReport.failureReasons.join('\n')).toBe(true);
      expect(passReport.reportOutPath).toBe(expectedReceiptPath);
      expect(capturedSmokeOpts).not.toBeNull();
      expect((capturedSmokeOpts as PreviewSmokeRunOptions | null)?.screenshotsDir).toBe(
        expectedDocsScreens,
      );
      expect(fs.existsSync(expectedReceiptPath)).toBe(true);
      const rawReceipt = fs.readFileSync(expectedReceiptPath, 'utf8');
      expect(rawReceipt.endsWith('\n')).toBe(true);
      expect(JSON.parse(rawReceipt)).toEqual(passReport);

      // Zero leftover .tmp-cut-report-* files in release dir
      const releaseDirEntries = fs.readdirSync(path.join(tmpRepo, '.vite', 'release'));
      expect(releaseDirEntries.filter((f) => f.startsWith('.tmp-cut-report-'))).toEqual([]);

      // Human report displays Report path and Screenshots count & dir
      const human = formatCutHumanReport(passReport);
      expect(human).toContain(`Report     : ${expectedReceiptPath}`);
      expect(human).toContain(`  Screenshots: PASS (3 file(s), dir=${expectedDocsScreens})`);
      expect(passReport.steps.find((s) => s.id === 'smoke')?.summary).toContain('screenshots=3');

      // 2. Atomic overwrite of existing receipt on FAIL (Stage 1 preflight failure)
      const failReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          reportOut: '.vite/release/receipt.json',
          runners: {
            runPreflight: async ({ outDir }) =>
              makeStubPreflightReport(outDir!, {
                ok: false,
                failureReasons: ['[typecheck] FAIL: simulated TS error'],
              }),
          },
        },
        tmpRepo,
      );

      expect(failReport.ok).toBe(false);
      expect(failReport.reportOutPath).toBe(expectedReceiptPath);
      const overwrittenRaw = fs.readFileSync(expectedReceiptPath, 'utf8');
      expect(JSON.parse(overwrittenRaw)).toEqual(failReport);
      expect(
        fs
          .readdirSync(path.join(tmpRepo, '.vite', 'release'))
          .filter((f) => f.startsWith('.tmp-cut-report-')),
      ).toEqual([]);

      // 3. Stage 5 fails closed if smokeReport.ok=true yet rootPreview.screenshots.passed=false
      const badShotReceipt = path.join(tmpRepo, '.vite', 'receipts', 'bad-shot-receipt.json');
      const badShotReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          reportOut: badShotReceipt,
          smoke: true,
          smokeScreenshotsDir: '.vite/release/screens',
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            runSmoke: async (smokeOpts) => {
              const stub = makeStubSmokeReport(smokeOpts, true, {
                archiveSha256: sha256Hex(fs.readFileSync(smokeOpts.archivePath!)),
                aggregateSha256: JSON.parse(
                  fs.readFileSync(path.join(tmpRepo, 'custom-dist', 'build-manifest.json'), 'utf8'),
                ).aggregateSha256 as string,
              });
              return {
                ...stub,
                rootPreview: {
                  ...stub.rootPreview,
                  screenshots: {
                    passed: false,
                    timestamp: '20261211-033600',
                    outputDir: smokeOpts.screenshotsDir!,
                    files: [],
                    errorCount: 1,
                    desyncErrorCount: 0,
                    failureReasons: ['Missing battle screenshot'],
                  },
                },
              };
            },
          },
        },
        tmpRepo,
      );
      expect(badShotReport.ok).toBe(false);
      expect(badShotReport.steps.find((s) => s.id === 'smoke')?.status).toBe('failed');
      expect(badShotReport.failureReasons[0]).toMatch(/screenshots reporting passed=false/i);
      expect(JSON.parse(fs.readFileSync(badShotReceipt, 'utf8'))).toEqual(badShotReport);

      // 3b. Stage 5 also fails closed if smokeScreenshotsDir was requested yet smokeReport.rootPreview.screenshots is null
      const nullShotReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          smoke: true,
          smokeScreenshotsDir: '.vite/release/screens',
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            runSmoke: async (smokeOpts) =>
              makeStubSmokeReport(smokeOpts, true, {
                archiveSha256: sha256Hex(fs.readFileSync(smokeOpts.archivePath!)),
                aggregateSha256: JSON.parse(
                  fs.readFileSync(path.join(tmpRepo, 'custom-dist', 'build-manifest.json'), 'utf8'),
                ).aggregateSha256 as string,
              }),
          },
        },
        tmpRepo,
      );
      expect(nullShotReport.ok).toBe(false);
      expect(nullShotReport.steps.find((s) => s.id === 'smoke')?.status).toBe('failed');
      expect(nullShotReport.failureReasons[0]).toMatch(/without reporting required rootPreview\.screenshots/i);

      // 4. Pre-aborted AbortSignal writes NOTHING and creates NO parent dir
      const preAbortDir = path.join(tmpRepo, '.vite', 'never-created-pre');
      const preAbortReceipt = path.join(preAbortDir, 'receipt.json');
      const acPre = new AbortController();
      acPre.abort();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: 'custom-dist',
            releaseDir: '.vite/release',
            reportOut: preAbortReceipt,
            runners: { runPreflight: vi.fn() },
          },
          tmpRepo,
          acPre.signal,
        ),
      ).rejects.toThrow(/aborted/i);
      expect(fs.existsSync(preAbortReceipt)).toBe(false);
      expect(fs.existsSync(preAbortDir)).toBe(false);

      // 5. Mid-flight AbortSignal during Stage 1 or Stage 5 writes NOTHING
      const midAbortDir = path.join(tmpRepo, '.vite', 'never-created-mid');
      const midAbortReceipt = path.join(midAbortDir, 'receipt.json');
      const acMid = new AbortController();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: 'custom-dist',
            releaseDir: '.vite/release',
            reportOut: midAbortReceipt,
            smoke: true,
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir!);
                return makeStubPreflightReport(outDir!, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                });
              },
              runSmoke: async (smokeOpts) => {
                acMid.abort();
                return makeStubSmokeReport(smokeOpts, true);
              },
            },
          },
          tmpRepo,
          acMid.signal,
        ),
      ).rejects.toThrow(/aborted/i);
      expect(fs.existsSync(midAbortReceipt)).toBe(false);
      expect(fs.existsSync(midAbortDir)).toBe(false);

      // 6. Mid-flight TOCTOU swap of reportOut to a directory fails cleanly and leaves zero temp files
      const toctouDir = path.join(tmpRepo, '.vite', 'toctou-parent');
      const toctouReceipt = path.join(toctouDir, 'swap-receipt.json');
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: 'custom-dist',
            releaseDir: '.vite/release',
            reportOut: toctouReceipt,
            runners: {
              runPreflight: async ({ outDir }) => {
                fs.mkdirSync(toctouReceipt, { recursive: true });
                return makeStubPreflightReport(outDir!, { ok: false });
              },
            },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/directory or non-regular file/i);
      expect(
        fs.readdirSync(toctouDir).filter((f) => f.startsWith('.tmp-cut-report-')),
      ).toEqual([]);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('rejects --smoke-screenshots-dir without --smoke and invalid --report-out via Node v26 strip-only CLI with structured JSON errors', () => {
    const depProc = spawnSync(
      process.execPath,
      [
        '--import',
        TS_LOADER_SPEC,
        CUT_CLI_PATH,
        '--smoke-screenshots-dir',
        'docs/screens',
        '--json',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(depProc.error).toBeUndefined();
    expect(depProc.status).toBe(1);
    expect(stripNodeExperimentalWarnings(depProc.stderr)).toBe('');
    const depPayload = JSON.parse(depProc.stdout) as { ok: boolean; error: string; errors: string[] };
    expect(depPayload.ok).toBe(false);
    expect(depPayload.error).toMatch(/--smoke-screenshots-dir requires --smoke/i);
    expect(depPayload.errors).toEqual([depPayload.error]);

    const reservedProc = spawnSync(
      process.execPath,
      [
        '--import',
        TS_LOADER_SPEC,
        CUT_CLI_PATH,
        '--report-out',
        path.join(REPO_ROOT, '.vite', 'release', 'CON.json'),
        '--json',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(reservedProc.error).toBeUndefined();
    expect(reservedProc.status).toBe(1);
    expect(stripNodeExperimentalWarnings(reservedProc.stderr)).toBe('');
    const reservedPayload = JSON.parse(reservedProc.stdout) as {
      ok: boolean;
      error: string;
      errors: string[];
    };
    expect(reservedPayload.ok).toBe(false);
    expect(reservedPayload.error).toMatch(/Invalid release report filename/i);
    expect(reservedPayload.errors).toEqual([reservedPayload.error]);
  });

  it('Commit 12 Pre-Audit R1 (P1 #1-#3 & P2 #4-#6): closes ancestor-symlink TOCTOU, Stage 2/5 overlap & provenance gaps, Windows illegal segment chars, and abort/guard coverage', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c12-preaudit-');
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
    const distDir = path.join(tmpRepo, 'custom-dist');
    const relDir = path.join(tmpRepo, '.vite', 'release');
    const spyPreflight = vi.fn();

    try {
      fs.mkdirSync(distDir, { recursive: true });
      fs.mkdirSync(relDir, { recursive: true });
      fs.mkdirSync(path.join(tmpRepo, 'src'), { recursive: true });

      // 1. P1 #1: Mid-flight ancestor symlink swap on --report-out pointing to --out-dir must be rejected with 0 writes into distDir
      const swapReportPath = path.join(tmpRepo, '.vite', 'swap-parent', 'nested', 'receipt.json');
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            reportOut: swapReportPath,
            runners: {
              runPreflight: async ({ outDir }) => {
                fs.symlinkSync(distDir, path.join(tmpRepo, '.vite', 'swap-parent'), dirLinkType);
                return makeStubPreflightReport(outDir!, { ok: false });
              },
            },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/canonical parent directory/i);
      expect(fs.existsSync(path.join(distDir, 'nested'))).toBe(false);
      fs.rmSync(path.join(tmpRepo, '.vite', 'swap-parent'), { recursive: true, force: true });

      // 2. P1 #2 (post-pack custom packArchive overlap with --report-out must reject without overwriting the archive)
      const customArchive = path.join(tmpRepo, '.vite', 'custom-out', 'custom.tar.gz');
      const collidingReceipt = path.join(customArchive, 'receipt.json');
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            reportOut: collidingReceipt,
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir!);
                return makeStubPreflightReport(outDir!, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                });
              },
              packArchive: () => {
                fs.mkdirSync(path.dirname(customArchive), { recursive: true });
                fs.writeFileSync(customArchive, 'CUSTOM-ARCHIVE-BYTES', 'utf8');
                fs.writeFileSync(`${customArchive}.sha256`, `${'a'.repeat(64)}  custom.tar.gz\n`, 'utf8');
                const manifest = JSON.parse(
                  fs.readFileSync(path.join(distDir, 'build-manifest.json'), 'utf8'),
                ) as { aggregateSha256: string };
                return {
                  ok: true,
                  mode: 'pack',
                  distDir,
                  archivePath: customArchive,
                  sha256FilePath: `${customArchive}.sha256`,
                  archiveSha256: sha256Hex('CUSTOM-ARCHIVE-BYTES'),
                  archiveBytes: 20,
                  fileCount: 16,
                  aggregateSha256: manifest.aggregateSha256,
                  packageName: 'nightcodex',
                  packageVersion: '0.1.0',
                  durationMs: 1,
                  errors: [],
                };
              },
              verifyArchive: () => ({
                ok: true,
                mode: 'verify',
                archivePath: customArchive,
                sha256FilePath: `${customArchive}.sha256`,
                archiveSha256: sha256Hex('CUSTOM-ARCHIVE-BYTES'),
                archiveBytes: 20,
                fileCount: 16,
                aggregateSha256: (
                  JSON.parse(fs.readFileSync(path.join(distDir, 'build-manifest.json'), 'utf8')) as {
                    aggregateSha256: string;
                  }
                ).aggregateSha256,
                packageName: 'nightcodex',
                packageVersion: '0.1.0',
                budgetsOk: true,
                durationMs: 1,
                errors: [],
              }),
            },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/overlapping packed archive/i);
      expect(fs.readFileSync(customArchive, 'utf8')).toBe('CUSTOM-ARCHIVE-BYTES');
      fs.rmSync(path.join(tmpRepo, '.vite', 'custom-out'), { recursive: true, force: true });

      // 3. P1 #3: Stage 5 mid-flight TOCTOU swap of --smoke-screenshots-dir (target -> src/ AND ancestor -> custom-dist)
      const spySmokeToctou = vi.fn();
      const stage5ToctouTarget = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          smoke: true,
          smokeScreenshotsDir: 'docs/screens',
          runners: {
            runPreflight: async ({ outDir }) => {
              fs.mkdirSync(path.join(tmpRepo, 'docs'), { recursive: true });
              fs.symlinkSync(path.join(tmpRepo, 'src'), path.join(tmpRepo, 'docs', 'screens'), dirLinkType);
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            runSmoke: spySmokeToctou,
          },
        },
        tmpRepo,
      );
      expect(stage5ToctouTarget.ok).toBe(false);
      expect(spySmokeToctou).not.toHaveBeenCalled();
      expect(stage5ToctouTarget.steps.find((s) => s.id === 'smoke')?.status).toBe('failed');
      fs.rmSync(path.join(tmpRepo, 'docs'), { recursive: true, force: true });

      const stage5ToctouAncestor = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          smoke: true,
          smokeScreenshotsDir: 'docs/nested-screens/run1',
          runners: {
            runPreflight: async ({ outDir }) => {
              fs.mkdirSync(path.join(tmpRepo, 'docs'), { recursive: true });
              fs.symlinkSync(distDir, path.join(tmpRepo, 'docs', 'nested-screens'), dirLinkType);
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            runSmoke: spySmokeToctou,
          },
        },
        tmpRepo,
      );
      expect(stage5ToctouAncestor.ok).toBe(false);
      expect(spySmokeToctou).not.toHaveBeenCalled();
      expect(stage5ToctouAncestor.steps.find((s) => s.id === 'smoke')?.status).toBe('failed');
      fs.rmSync(path.join(tmpRepo, 'docs'), { recursive: true, force: true });

      // 4. P2 #4 & P2 #6: Control chars, programmatic invalid smokeScreenshotsDir, filesystem root, and Windows illegal segment chars
      for (const badOpts of [
        { smoke: true, smokeScreenshotsDir: '' },
        { smoke: true, smokeScreenshotsDir: '   ' },
        { smoke: true, smokeScreenshotsDir: 'bad\0dir' },
        { smoke: true, smokeScreenshotsDir: 'bad\x07dir' },
        { smoke: true, smokeScreenshotsDir: path.parse(os.tmpdir()).root },
        { reportOut: path.join(relDir, 'bad\x07dir', 'receipt.json') },
      ]) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: distDir,
              releaseDir: relDir,
              ...badOpts,
              runners: { runPreflight: spyPreflight },
            },
            tmpRepo,
          ),
        ).rejects.toThrow(/requires a non-empty valid path|filesystem root|Refusing/i);
      }

      if (process.platform === 'win32') {
        for (const badWinShotDir of [
          '\\\\?\\C:\\temp\\shots',
          '\\\\.\\C:\\temp\\shots',
          path.join(tmpRepo, 'docs', '   ', 'shots'),
          path.join(tmpRepo, 'docs', 'trailing.'),
          path.join(tmpRepo, 'docs', 'trailing '),
          path.join(tmpRepo, 'docs', 'ads:stream'),
          path.join(tmpRepo, 'docs', 'CON'),
          path.join(tmpRepo, 'docs', 'COM0'),
          path.join(tmpRepo, 'docs', 'COM\u00b9'),
          path.join(tmpRepo, 'docs', 'bad*shots'),
          path.join(tmpRepo, 'docs', 'bad?shots'),
          path.join(tmpRepo, 'docs', 'bad<shots>'),
          path.join(tmpRepo, 'docs', 'bad|shots'),
        ]) {
          await expect(
            runReleaseCut(
              {
                mode: 'fast',
                outDir: distDir,
                releaseDir: relDir,
                smoke: true,
                smokeScreenshotsDir: badWinShotDir,
                runners: { runPreflight: spyPreflight },
              },
              tmpRepo,
            ),
            badWinShotDir,
          ).rejects.toThrow(/Refusing --smoke-screenshots-dir/i);
        }

        for (const badWinReport of [
          path.join(relDir, 'bad*dir', 'receipt.json'),
          path.join(relDir, 'bad?dir', 'receipt.json'),
          path.join(relDir, 'bad|dir', 'receipt.json'),
        ]) {
          await expect(
            runReleaseCut(
              {
                mode: 'fast',
                outDir: distDir,
                releaseDir: relDir,
                reportOut: badWinReport,
                runners: { runPreflight: spyPreflight },
              },
              tmpRepo,
            ),
            badWinReport,
          ).rejects.toThrow(/Refusing --report-out/i);
        }
      }
      expect(spyPreflight).not.toHaveBeenCalled();

      // 5. P2 #5: Stage 5 screenshot provenance (wrong outputDir, empty/missing canonical frame, 0-byte file, escaping filePath)
      const shotsBase = path.join(tmpRepo, 'docs', 'screens');
      const makeValidShots = (dir: string) => ({
        passed: true,
        timestamp: '20261211-120000',
        outputDir: dir,
        files: [
          { kind: 'explore' as const, filename: 'e.png', filePath: path.join(dir, 'e.png'), sourceTag: 'explore', bytes: 15_000 },
          { kind: 'battle' as const, filename: 'b.png', filePath: path.join(dir, 'b.png'), sourceTag: 'battle', bytes: 16_000 },
          { kind: 'final' as const, filename: 'f.png', filePath: path.join(dir, 'f.png'), sourceTag: 'final', bytes: 17_000 },
        ],
        errorCount: 0,
        desyncErrorCount: 0,
        failureReasons: [],
      });
      const badShotProvenanceCases: ReadonlyArray<{
        readonly name: string;
        readonly screenshots: ReturnType<typeof makeValidShots>;
        readonly pattern: RegExp;
      }> = [
        {
          name: 'wrong outputDir',
          screenshots: makeValidShots(path.join(tmpRepo, 'wrong-dir')),
          pattern: /outputDir mismatch/i,
        },
        {
          name: 'missing final kind',
          screenshots: {
            ...makeValidShots(shotsBase),
            files: makeValidShots(shotsBase).files.slice(0, 2),
          },
          pattern: /missing required canonical screenshot/i,
        },
        {
          name: 'zero-byte file',
          screenshots: {
            ...makeValidShots(shotsBase),
            files: makeValidShots(shotsBase).files.map((f, idx) => (idx === 1 ? { ...f, bytes: 0 } : f)),
          },
          pattern: /invalid byte size/i,
        },
        {
          name: 'escaping filePath',
          screenshots: {
            ...makeValidShots(shotsBase),
            files: makeValidShots(shotsBase).files.map((f, idx) =>
              idx === 2 ? { ...f, filePath: path.join(tmpRepo, 'outside.png') } : f,
            ),
          },
          pattern: /escapes --smoke-screenshots-dir/i,
        },
      ];
      for (const tc of badShotProvenanceCases) {
        const res = await runReleaseCut(
          {
            mode: 'fast',
            outDir: 'custom-dist',
            releaseDir: '.vite/release',
            smoke: true,
            smokeScreenshotsDir: 'docs/screens',
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir!);
                return makeStubPreflightReport(outDir!, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                });
              },
              runSmoke: async (smokeOpts) => {
                const stub = makeStubSmokeReport(smokeOpts, true, {
                  archiveSha256: sha256Hex(fs.readFileSync(smokeOpts.archivePath!)),
                  aggregateSha256: (
                    JSON.parse(fs.readFileSync(path.join(distDir, 'build-manifest.json'), 'utf8')) as {
                      aggregateSha256: string;
                    }
                  ).aggregateSha256,
                });
                return {
                  ...stub,
                  rootPreview: {
                    ...stub.rootPreview,
                    screenshots: tc.screenshots,
                  },
                };
              },
            },
          },
          tmpRepo,
        );
        expect(res.ok, tc.name).toBe(false);
        expect(res.steps.find((s) => s.id === 'smoke')?.status, tc.name).toBe('failed');
        expect(res.failureReasons[0], tc.name).toMatch(tc.pattern);
      }

      // 6. P2 #6: Stage 5 custom packArchive returning archivePath overlapping smokeScreenshotsDir
      const overlapShotsDir = path.join(tmpRepo, 'docs', 'custom-pack-overlap');
      const spySmokeOverlap = vi.fn();
      const customPackOverlap = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          smoke: true,
          smokeScreenshotsDir: 'docs/custom-pack-overlap',
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            packArchive: () => {
              const badPath = path.join(overlapShotsDir, 'evil.tar.gz');
              const agg = (
                JSON.parse(fs.readFileSync(path.join(distDir, 'build-manifest.json'), 'utf8')) as {
                  aggregateSha256: string;
                }
              ).aggregateSha256;
              return {
                ok: true,
                mode: 'pack',
                distDir,
                archivePath: badPath,
                sha256FilePath: `${badPath}.sha256`,
                archiveSha256: 'a'.repeat(64),
                archiveBytes: 10,
                fileCount: 16,
                aggregateSha256: agg,
                packageName: 'nightcodex',
                packageVersion: '0.1.0',
                durationMs: 1,
                errors: [],
              };
            },
            verifyArchive: (opts) => ({
              ok: true,
              mode: 'verify',
              archivePath: opts.archivePath,
              sha256FilePath: opts.sha256FilePath ?? `${opts.archivePath}.sha256`,
              archiveSha256: 'a'.repeat(64),
              archiveBytes: 10,
              fileCount: 16,
              aggregateSha256: (
                JSON.parse(fs.readFileSync(path.join(distDir, 'build-manifest.json'), 'utf8')) as {
                  aggregateSha256: string;
                }
              ).aggregateSha256,
              packageName: 'nightcodex',
              packageVersion: '0.1.0',
              budgetsOk: true,
              durationMs: 1,
              errors: [],
            }),
            runSmoke: spySmokeOverlap,
          },
        },
        tmpRepo,
      );
      expect(customPackOverlap.ok).toBe(false);
      expect(spySmokeOverlap).not.toHaveBeenCalled();
      expect(customPackOverlap.steps.find((s) => s.id === 'smoke')?.status).toBe('failed');
      expect(customPackOverlap.failureReasons[0]).toMatch(/overlapping packed archive/i);

      // 7. P2 #6: Pre-existing receipt preserved on pre-abort AND Stage 1 mid-flight abort, plus symlink TOCTOU on reportOut target
      const existingReceipt = path.join(relDir, 'keep-existing-receipt.json');
      fs.writeFileSync(existingReceipt, '{"sentinel":"prior-receipt"}\n', 'utf8');
      const acStage1 = new AbortController();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            reportOut: existingReceipt,
            runners: {
              runPreflight: async ({ outDir }) => {
                acStage1.abort();
                return makeStubPreflightReport(outDir!, { ok: false });
              },
            },
          },
          tmpRepo,
          acStage1.signal,
        ),
      ).rejects.toThrow(/aborted/i);
      expect(fs.readFileSync(existingReceipt, 'utf8')).toBe('{"sentinel":"prior-receipt"}\n');

      const symlinkSwapReceipt = path.join(relDir, 'symlink-swap-receipt.json');
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            reportOut: symlinkSwapReceipt,
            runners: {
              runPreflight: async ({ outDir }) => {
                fs.symlinkSync(distDir, symlinkSwapReceipt, dirLinkType);
                return makeStubPreflightReport(outDir!, { ok: false });
              },
            },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/symbolic link/i);
      expect(
        fs.readdirSync(relDir).filter((f) => f.startsWith('.tmp-cut-report-')),
      ).toEqual([]);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 14: --verify-receipt requires --report-out, runs real post-write verifyReleaseReceipt on PASS, fails closed on verification mismatch/throw, and skips when cut fails', async () => {
    // 1. CLI & programmatic rejection of --verify-receipt without --report-out and duplicate --verify-receipt
    expect(() => parseCutCliArgs(['--verify-receipt'], REPO_ROOT)).toThrow(
      /--verify-receipt requires --report-out/i,
    );
    expect(() =>
      parseCutCliArgs(['--report-out', 'r.json', '--verify-receipt', '--verify-receipt'], REPO_ROOT),
    ).toThrow(/Duplicate --verify-receipt/i);
    expect(formatCutUsage()).toContain('--verify-receipt');

    const tmpRepo = makeTempDir('nightcodex-cut-c14-verify-receipt-');
    const spyPreflight = vi.fn();
    try {
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: 'custom-dist',
            releaseDir: '.vite/release',
            verifyReceipt: true,
            runners: { runPreflight: spyPreflight },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/--verify-receipt requires --report-out/i);
      expect(spyPreflight).not.toHaveBeenCalled();

      // 2. Real end-to-end PASS: writes receipt.json atomically and verifies it via real verifyReleaseReceipt
      const receiptPath = path.join(tmpRepo, '.vite', 'release', 'receipt.json');
      const passRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          reportOut: '.vite/release/receipt.json',
          verifyReceipt: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
          },
        },
        tmpRepo,
      );
      expect(passRes.ok, passRes.failureReasons.join('\n')).toBe(true);
      expect(passRes.reportOutPath).toBe(receiptPath);
      expect(passRes.receiptVerification?.ok).toBe(true);
      expect(passRes.receiptVerification?.archiveSha256).toBe(passRes.archiveSha256);
      expect(passRes.receiptVerification?.aggregateSha256).toBe(passRes.aggregateSha256);
      expect(formatCutHumanReport(passRes)).toContain('ReceiptVerify: PASS');

      // 3. Fail-closed when verifyReceipt reports ok=false (e.g. post-write tampering)
      const failVerifyRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          reportOut: '.vite/release/receipt-tamper.json',
          verifyReceipt: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
            verifyReceipt: (opts) => ({
              ok: false,
              resolutionMode: 'in-place',
              receiptPath: opts.receiptPath,
              bundleDir: null,
              receiptMode: 'fast',
              packageName: 'nightcodex',
              packageVersion: '0.1.0',
              archivePath: null,
              sha256FilePath: null,
              archiveSha256: null,
              aggregateSha256: null,
              smokeIncluded: false,
              archiveVerify: null,
              screenshots: {
                checked: false,
                ok: true,
                required: false,
                resolvedDir: null,
                files: [],
                errors: [],
              },
              checks: [],
              durationMs: 2.5,
              errors: ['Archive SHA-256 mismatch on post-write verify'],
            }),
          },
        },
        tmpRepo,
      );
      expect(failVerifyRes.ok).toBe(false);
      expect(failVerifyRes.receiptVerification?.ok).toBe(false);
      expect(failVerifyRes.failureReasons.some((r) => /\[verify-receipt\] FAIL/i.test(r))).toBe(true);
      expect(formatCutHumanReport(failVerifyRes)).toContain('ReceiptVerify: FAIL');
      const onDiskFailVerify = JSON.parse(
        fs.readFileSync(path.join(tmpRepo, '.vite', 'release', 'receipt-tamper.json'), 'utf8'),
      ) as ReleaseCutReport;
      expect(onDiskFailVerify.ok).toBe(false);
      expect(onDiskFailVerify.receiptVerification?.ok).toBe(false);
      expect(onDiskFailVerify.failureReasons.some((r) => /\[verify-receipt\] FAIL/i.test(r))).toBe(true);

      // 4. Fail-closed when verifyReceipt throws unexpectedly
      const throwVerifyRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          reportOut: '.vite/release/receipt-throw.json',
          verifyReceipt: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
            verifyReceipt: () => {
              throw new Error('simulated receipt I/O failure');
            },
          },
        },
        tmpRepo,
      );
      expect(throwVerifyRes.ok).toBe(false);
      expect(throwVerifyRes.failureReasons.some((r) => /simulated receipt I\/O failure/i.test(r))).toBe(true);

      // 5. When Stage 1 preflight fails, skip post-write verifyReceipt while keeping failed receipt on disk
      const spyVerifyOnFail = vi.fn();
      const failedCutReceipt = path.join(tmpRepo, '.vite', 'release', 'failed-cut.json');
      const failedCutRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          reportOut: failedCutReceipt,
          verifyReceipt: true,
          runners: {
            runPreflight: async ({ outDir }) =>
              makeStubPreflightReport(outDir!, { ok: false, failureReasons: ['[tests] FAIL'] }),
            verifyReceipt: spyVerifyOnFail,
          },
        },
        tmpRepo,
      );
      expect(failedCutRes.ok).toBe(false);
      expect(spyVerifyOnFail).not.toHaveBeenCalled();
      expect(failedCutRes.receiptVerification ?? null).toBeNull();
      expect(fs.existsSync(failedCutReceipt)).toBe(true);

      // 6. CLI structured --json error when --verify-receipt is passed without --report-out
      const cliErrProc = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, CUT_CLI_PATH, '--verify-receipt', '--json'],
        { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
      );
      expect(cliErrProc.status).toBe(1);
      expect(stripNodeExperimentalWarnings(cliErrProc.stderr)).toBe('');
      const cliErrPayload = JSON.parse(cliErrProc.stdout) as { ok: boolean; error: string; errors: string[] };
      expect(cliErrPayload.ok).toBe(false);
      expect(cliErrPayload.error).toMatch(/--verify-receipt requires --report-out/i);
      expect(cliErrPayload.errors).toEqual([cliErrPayload.error]);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 14 R1 Audit (Findings #1, #2 & #7): cross-checks verifyReceipt provenance, updates on-disk receipt on failure, forwards full/smoke/screenshots policies, honors AbortSignal, and rejects --verify-receipt=foo', async () => {
    // 1. CLI rejects --verify-receipt=true
    expect(() => parseCutCliArgs(['--report-out', 'r.json', '--verify-receipt=true'], REPO_ROOT)).toThrow(
      /Unknown CLI flag/i,
    );

    const tmpRepo = makeTempDir('nightcodex-cut-c14-r1-');
    try {
      const shotsDir = path.join(tmpRepo, 'docs', 'screens');
      const receiptPath = path.join(tmpRepo, '.vite', 'release', 'full-smoke-receipt.json');
      let capturedVerifyOpts: Parameters<NonNullable<ReleaseCutRunners['verifyReceipt']>>[0] | null = null;

      // 2. Policy forwarding for mode='full' + smoke=true + smokeScreenshotsDir
      const fullForwardRes = await runReleaseCut(
        {
          mode: 'full',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          reportOut: receiptPath,
          smoke: true,
          smokeScreenshotsDir: shotsDir,
          skipDevParity: true,
          verifyReceipt: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return {
                ...makeStubPreflightReport(outDir!, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                  manifestSha256: built.manifestSha256,
                }),
                mode: 'full',
              };
            },
            runSmoke: async (smokeOpts) => {
              const stub = makeStubSmokeReport(smokeOpts, true, {
                archiveSha256: sha256Hex(fs.readFileSync(smokeOpts.archivePath!)),
                aggregateSha256: (
                  JSON.parse(
                    fs.readFileSync(path.join(tmpRepo, 'custom-dist', 'build-manifest.json'), 'utf8'),
                  ) as { aggregateSha256: string }
                ).aggregateSha256,
              });
              return {
                ...stub,
                rootPreview: {
                  ...stub.rootPreview,
                  screenshots: {
                    passed: true,
                    timestamp: '20261212-040000',
                    outputDir: shotsDir,
                    files: [
                      { kind: 'explore', filename: 'e.png', filePath: path.join(shotsDir, 'e.png'), sourceTag: 'e', bytes: 12000 },
                      { kind: 'battle', filename: 'b.png', filePath: path.join(shotsDir, 'b.png'), sourceTag: 'b', bytes: 13000 },
                      { kind: 'final', filename: 'f.png', filePath: path.join(shotsDir, 'f.png'), sourceTag: 'f', bytes: 14000 },
                    ],
                    errorCount: 0,
                    desyncErrorCount: 0,
                    failureReasons: [],
                  },
                },
              };
            },
            verifyReceipt: (opts) => {
              capturedVerifyOpts = opts;
              const onDisk = JSON.parse(fs.readFileSync(opts.receiptPath, 'utf8')) as ReleaseCutReport;
              return {
                ok: true,
                resolutionMode: 'in-place',
                receiptPath: opts.receiptPath,
                bundleDir: null,
                receiptMode: 'full',
                packageName: onDisk.packageName,
                packageVersion: onDisk.packageVersion,
                archivePath: onDisk.archivePath,
                sha256FilePath: onDisk.sha256FilePath,
                archiveSha256: onDisk.archiveSha256,
                aggregateSha256: onDisk.aggregateSha256,
                smokeIncluded: true,
                archiveVerify: onDisk.verifyArchive,
                screenshots: {
                  checked: true,
                  ok: true,
                  required: true,
                  resolvedDir: shotsDir,
                  files: [
                    { kind: 'explore', filename: 'e.png', resolvedPath: path.join(shotsDir, 'e.png'), expectedBytes: 12000, actualBytes: 12000, width: 1280, height: 720, ok: true },
                    { kind: 'battle', filename: 'b.png', resolvedPath: path.join(shotsDir, 'b.png'), expectedBytes: 13000, actualBytes: 13000, width: 1280, height: 720, ok: true },
                    { kind: 'final', filename: 'f.png', resolvedPath: path.join(shotsDir, 'f.png'), expectedBytes: 14000, actualBytes: 14000, width: 1280, height: 720, ok: true },
                  ],
                  errors: [],
                },
                checks: [],
                durationMs: 3.1,
                errors: [],
              };
            },
          },
        },
        tmpRepo,
      );
      expect(fullForwardRes.ok, fullForwardRes.failureReasons.join('\n')).toBe(true);
      expect(capturedVerifyOpts).toEqual({
        receiptPath,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });

      // 3. Finding #1 & #2 (hardened in Commit 14c Finding #3): single-mutation provenance matrix (each guard verified independently + screenshot provenance negatives)
      const baselineReceiptPath = path.join(tmpRepo, '.vite', 'release', 'matrix-receipt.json');
      const makeValidVerifyReport = (
        opts: { readonly receiptPath: string },
        onDisk: ReleaseCutReport,
        withSmokeShots: boolean,
      ): ReleaseReceiptVerifyReport => ({
        ok: true,
        resolutionMode: 'in-place',
        receiptPath: opts.receiptPath,
        bundleDir: null,
        receiptMode: onDisk.mode,
        packageName: onDisk.packageName,
        packageVersion: onDisk.packageVersion,
        archivePath: onDisk.archivePath,
        sha256FilePath: onDisk.sha256FilePath,
        archiveSha256: onDisk.archiveSha256,
        aggregateSha256: onDisk.aggregateSha256,
        smokeIncluded: withSmokeShots,
        archiveVerify: onDisk.verifyArchive,
        screenshots: withSmokeShots
          ? {
              checked: true,
              ok: true,
              required: true,
              resolvedDir: shotsDir,
              files: [
                { kind: 'explore', filename: 'e.png', resolvedPath: path.join(shotsDir, 'e.png'), expectedBytes: 12000, actualBytes: 12000, width: 1280, height: 720, ok: true },
                { kind: 'battle', filename: 'b.png', resolvedPath: path.join(shotsDir, 'b.png'), expectedBytes: 13000, actualBytes: 13000, width: 1280, height: 720, ok: true },
                { kind: 'final', filename: 'f.png', resolvedPath: path.join(shotsDir, 'f.png'), expectedBytes: 14000, actualBytes: 14000, width: 1280, height: 720, ok: true },
              ],
              errors: [],
            }
          : {
              checked: false,
              ok: true,
              required: false,
              resolvedDir: null,
              files: [],
              errors: [],
            },
        checks: [],
        durationMs: 1.5,
        errors: [],
      });

      const provenanceMutations: ReadonlyArray<{
        readonly label: string;
        readonly withSmokeShots: boolean;
        readonly expectedErrRe: RegExp;
        readonly mutate: (base: ReleaseReceiptVerifyReport) => ReleaseReceiptVerifyReport;
      }> = [
        {
          label: 'stale-errors',
          withSmokeShots: false,
          expectedErrRe: /ok=true with 1 error/i,
          mutate: (b) => ({ ...b, errors: ['stale-error'] }),
        },
        {
          label: 'resolutionMode',
          withSmokeShots: false,
          expectedErrRe: /resolutionMode mismatch/i,
          mutate: (b) => ({ ...b, resolutionMode: 'relocated' }),
        },
        {
          label: 'bundleDir',
          withSmokeShots: false,
          expectedErrRe: /unexpected bundleDir/i,
          mutate: (b) => ({ ...b, bundleDir: tmpRepo }),
        },
        {
          label: 'receiptPath',
          withSmokeShots: false,
          expectedErrRe: /receiptPath mismatch/i,
          mutate: (b) => ({ ...b, receiptPath: path.join(tmpRepo, 'other.json') }),
        },
        {
          label: 'receiptMode',
          withSmokeShots: false,
          expectedErrRe: /receiptMode mismatch/i,
          mutate: (b) => ({ ...b, receiptMode: 'fast' }),
        },
        {
          label: 'packageName',
          withSmokeShots: false,
          expectedErrRe: /package identity mismatch/i,
          mutate: (b) => ({ ...b, packageName: 'wrong-pkg' }),
        },
        {
          label: 'packageVersion',
          withSmokeShots: false,
          expectedErrRe: /package identity mismatch/i,
          mutate: (b) => ({ ...b, packageVersion: '9.9.9' }),
        },
        {
          label: 'archiveSha256',
          withSmokeShots: false,
          expectedErrRe: /archiveSha256 mismatch/i,
          mutate: (b) => ({ ...b, archiveSha256: '0'.repeat(64) }),
        },
        {
          label: 'aggregateSha256',
          withSmokeShots: false,
          expectedErrRe: /aggregateSha256 mismatch/i,
          mutate: (b) => ({ ...b, aggregateSha256: 'f'.repeat(64) }),
        },
        {
          label: 'archivePath',
          withSmokeShots: false,
          expectedErrRe: /archivePath mismatch/i,
          mutate: (b) => ({ ...b, archivePath: path.join(tmpRepo, 'wrong.tar.gz') }),
        },
        {
          label: 'sha256FilePath',
          withSmokeShots: false,
          expectedErrRe: /sha256FilePath mismatch/i,
          mutate: (b) => ({ ...b, sha256FilePath: path.join(tmpRepo, 'wrong.tar.gz.sha256') }),
        },
        {
          label: 'archiveVerify-null',
          withSmokeShots: false,
          expectedErrRe: /archiveVerify summary missing/i,
          mutate: (b) => ({ ...b, archiveVerify: null }),
        },
        {
          label: 'smokeIncluded',
          withSmokeShots: false,
          expectedErrRe: /smokeIncluded mismatch/i,
          mutate: (b) => ({ ...b, smokeIncluded: true }),
        },
        {
          label: 'shots-ok-false',
          withSmokeShots: true,
          expectedErrRe: /screenshots reported ok=false/i,
          mutate: (b) => ({ ...b, screenshots: { ...b.screenshots, ok: false } }),
        },
        {
          label: 'shots-errors-nonempty',
          withSmokeShots: true,
          expectedErrRe: /screenshots reported ok=true with 1 error/i,
          mutate: (b) => ({ ...b, screenshots: { ...b.screenshots, errors: ['bad shot'] } }),
        },
        {
          label: 'shots-unchecked',
          withSmokeShots: true,
          expectedErrRe: /screenshots provenance mismatch/i,
          mutate: (b) => ({ ...b, screenshots: { ...b.screenshots, checked: false } }),
        },
        {
          label: 'shots-not-required',
          withSmokeShots: true,
          expectedErrRe: /screenshots provenance mismatch/i,
          mutate: (b) => ({ ...b, screenshots: { ...b.screenshots, required: false } }),
        },
        {
          label: 'shots-dup-kind',
          withSmokeShots: true,
          expectedErrRe: /screenshots provenance mismatch/i,
          mutate: (b) => ({
            ...b,
            screenshots: {
              ...b.screenshots,
              files: [b.screenshots.files[0]!, b.screenshots.files[0]!, b.screenshots.files[2]!],
            },
          }),
        },
        {
          label: 'shots-wrong-dir',
          withSmokeShots: true,
          expectedErrRe: /screenshots provenance mismatch/i,
          mutate: (b) => ({
            ...b,
            screenshots: { ...b.screenshots, resolvedDir: path.join(tmpRepo, 'other-screens') },
          }),
        },
      ];

      for (const tc of provenanceMutations) {
        const res = await runReleaseCut(
          {
            mode: 'full',
            outDir: 'custom-dist',
            releaseDir: '.vite/release',
            reportOut: baselineReceiptPath,
            smoke: tc.withSmokeShots,
            smokeScreenshotsDir: tc.withSmokeShots ? shotsDir : null,
            skipDevParity: tc.withSmokeShots,
            verifyReceipt: true,
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir!);
                return {
                  ...makeStubPreflightReport(outDir!, {
                    ok: true,
                    aggregateSha256: built.manifest.aggregateSha256,
                    manifestSha256: built.manifestSha256,
                  }),
                  mode: 'full',
                };
              },
              ...(tc.withSmokeShots
                ? {
                    runSmoke: async (smokeOpts) => {
                      const stub = makeStubSmokeReport(smokeOpts, true, {
                        archiveSha256: sha256Hex(fs.readFileSync(smokeOpts.archivePath!)),
                        aggregateSha256: (
                          JSON.parse(
                            fs.readFileSync(path.join(tmpRepo, 'custom-dist', 'build-manifest.json'), 'utf8'),
                          ) as { aggregateSha256: string }
                        ).aggregateSha256,
                      });
                      return {
                        ...stub,
                        rootPreview: {
                          ...stub.rootPreview,
                          screenshots: {
                            passed: true,
                            timestamp: '20261212-040000',
                            outputDir: shotsDir,
                            files: [
                              { kind: 'explore', filename: 'e.png', filePath: path.join(shotsDir, 'e.png'), sourceTag: 'e', bytes: 12000 },
                              { kind: 'battle', filename: 'b.png', filePath: path.join(shotsDir, 'b.png'), sourceTag: 'b', bytes: 13000 },
                              { kind: 'final', filename: 'f.png', filePath: path.join(shotsDir, 'f.png'), sourceTag: 'f', bytes: 14000 },
                            ],
                            errorCount: 0,
                            desyncErrorCount: 0,
                            failureReasons: [],
                          },
                        },
                      };
                    },
                  }
                : {}),
              verifyReceipt: (opts) => {
                const onDisk = JSON.parse(fs.readFileSync(opts.receiptPath, 'utf8')) as ReleaseCutReport;
                return tc.mutate(makeValidVerifyReport(opts, onDisk, tc.withSmokeShots));
              },
            },
          },
          tmpRepo,
        );
        expect(res.ok, tc.label).toBe(false);
        expect(res.receiptVerification?.ok, tc.label).toBe(false);
        expect(
          res.receiptVerification?.errors.some((e) => tc.expectedErrRe.test(e)),
          `${tc.label}: expected ${tc.expectedErrRe.toString()}, got:\n${res.receiptVerification?.errors.join('\n')}`,
        ).toBe(true);
        expect(res.failureReasons.some((r) => /\[verify-receipt\] FAIL/i.test(r)), tc.label).toBe(true);
        expect(formatCutHumanReport(res), tc.label).toContain('ReceiptVerify: FAIL');
        const onDisk = JSON.parse(fs.readFileSync(baselineReceiptPath, 'utf8')) as ReleaseCutReport;
        expect(onDisk.ok, `${tc.label} on-disk`).toBe(false);
        expect(onDisk.failureReasons.some((r) => /\[verify-receipt\] FAIL/i.test(r)), `${tc.label} on-disk`).toBe(true);
      }

      // 4. Finding #2: Thrown error in verifyReceipt also updates receipt.json on disk to ok=false
      const throwReceiptPath = path.join(tmpRepo, '.vite', 'release', 'throw-on-disk.json');
      const throwRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          reportOut: throwReceiptPath,
          verifyReceipt: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
                manifestSha256: built.manifestSha256,
              });
            },
            verifyReceipt: () => {
              throw new Error('disk verify crash');
            },
          },
        },
        tmpRepo,
      );
      expect(throwRes.ok).toBe(false);
      const onDiskThrow = JSON.parse(fs.readFileSync(throwReceiptPath, 'utf8')) as ReleaseCutReport;
      expect(onDiskThrow.ok).toBe(false);
      expect(onDiskThrow.failureReasons.some((r) => /disk verify crash/i.test(r))).toBe(true);

      // 5. Finding #7: AbortSignal firing during verifyReceipt rethrows cleanly without rewriting receipt as non-aborted failure
      const abortReceiptPath = path.join(tmpRepo, '.vite', 'release', 'abort-verify.json');
      const ac = new AbortController();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: 'custom-dist',
            releaseDir: '.vite/release',
            reportOut: abortReceiptPath,
            verifyReceipt: true,
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir!);
                return makeStubPreflightReport(outDir!, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                  manifestSha256: built.manifestSha256,
                });
              },
              verifyReceipt: () => {
                ac.abort();
                throw new Error('aborted during verify');
              },
            },
          },
          tmpRepo,
          ac.signal,
        ),
      ).rejects.toThrow(/aborted/i);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 14c Retro Audit (Findings #1, #5, #6, #10, #11): blocks Windows UNC/drive-relative paths, enforces Stage 1/5 invariants, rejects dir-like/control --out & --release-dir, safely formats null-proto errors, and avoids Math.max spread overflow', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c14c-');
    try {
      const spyPreflight = vi.fn();

      // 1. Finding #1: Windows UNC & drive-relative paths must be rejected upfront before fs.lstatSync / Stage 1
      if (process.platform === 'win32') {
        for (const [label, badPath, expectedRe] of [
          ['unc-loopback-src', '\\\\127.0.0.1\\d$\\learn-data\\nightcodex-rel\\src', /Refusing .*UNC/i],
          ['unc-backslash', '\\\\attacker\\share\\shots', /Refusing .*UNC/i],
          ['unc-forwardslash', '//attacker/share/shots', /Refusing .*UNC/i],
          ['drive-relative', 'C:shots', /Refusing .*drive-relative/i],
        ] as const) {
          const lstatSpy = vi.spyOn(fs, 'lstatSync');
          try {
            await expect(
              runReleaseCut(
                {
                  mode: 'fast',
                  outDir: 'custom-dist',
                  releaseDir: '.vite/release',
                  smoke: true,
                  smokeScreenshotsDir: badPath,
                  runners: { runPreflight: spyPreflight },
                },
                tmpRepo,
              ),
              `smokeScreenshotsDir:${label}`,
            ).rejects.toThrow(expectedRe);
            const touchedUnc = lstatSpy.mock.calls.some((args) => /attacker|127\.0\.0\.1/i.test(String(args[0])));
            expect(touchedUnc, `${label} must never reach fs.lstatSync`).toBe(false);
          } finally {
            lstatSpy.mockRestore();
          }
        }
        for (const [label, badReport] of [
          ['unc-report', '\\\\attacker\\share\\receipt.json'],
          ['drive-rel-report', 'C:receipt.json'],
        ] as const) {
          await expect(
            runReleaseCut(
              {
                mode: 'fast',
                outDir: 'custom-dist',
                releaseDir: '.vite/release',
                reportOut: badReport,
                runners: { runPreflight: spyPreflight },
              },
              tmpRepo,
            ),
            label,
          ).rejects.toThrow(/Refusing .*(?:UNC|drive-relative)/i);
        }
        expect(spyPreflight).not.toHaveBeenCalled();
      }

      // 2. Finding #6 + R2 P1 #1 / P2 #3: CLI path resolution against process.cwd(), reserved basename contract, Windows CLI drive-rel/UNC guards, dir-like --out, control chars
      const fakeRepo = path.join(tmpRepo, 'other-repo');
      const cliRel = parseCutCliArgs(['--release-dir', 'rel-sub', '--out-dir', 'dist-sub'], fakeRepo);
      expect(cliRel.releaseDir).toBe(path.resolve(process.cwd(), 'rel-sub'));
      expect(cliRel.outDir).toBe(path.resolve(process.cwd(), 'dist-sub'));
      const cliOut = parseCutCliArgs(['--out', 'rc1.tar.gz'], fakeRepo);
      expect(cliOut.outFile).toBe(path.resolve(process.cwd(), 'rc1.tar.gz'));
      if (process.platform === 'win32') {
        expect(() => parseCutCliArgs(['--out', '.vite/release/CON.tar.gz'], REPO_ROOT)).toThrow(
          /Invalid output archive filename/i,
        );
        expect(() =>
          parseCutCliArgs(['--smoke', '--smoke-screenshots-dir', 'C:shots'], REPO_ROOT),
        ).toThrow(/Refusing .*drive-relative/i);
        expect(() =>
          parseCutCliArgs(['--smoke', '--smoke-screenshots-dir=D:shots'], REPO_ROOT),
        ).toThrow(/Refusing .*drive-relative/i);
        expect(() => parseCutCliArgs(['--report-out', 'C:receipt.json'], REPO_ROOT)).toThrow(
          /Refusing .*drive-relative/i,
        );
        expect(() => parseCutCliArgs(['--report-out=D:receipt.json'], REPO_ROOT)).toThrow(
          /Refusing .*drive-relative/i,
        );
        expect(() =>
          parseCutCliArgs(['--smoke', '--smoke-screenshots-dir', '\\\\attacker\\share\\shots'], REPO_ROOT),
        ).toThrow(/Refusing .*UNC/i);
        expect(() =>
          parseCutCliArgs(['--report-out', '\\\\attacker\\share\\receipt.json'], REPO_ROOT),
        ).toThrow(/Refusing .*UNC/i);
      }

      for (const badOut of ['.vite/release/rc1.tar.gz/', '.vite/release/rc1.tar.gz/.', '.vite/release/rc1.tar.gz/..']) {
        expect(() => parseCutCliArgs(['--out', badOut], tmpRepo), badOut).toThrow(/directory|--out/i);
        await expect(
          runReleaseCut(
            { mode: 'fast', outDir: 'custom-dist', outFile: badOut, runners: { runPreflight: spyPreflight } },
            tmpRepo,
          ),
          badOut,
        ).rejects.toThrow(/directory|--out/i);
      }
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: 'custom-dist',
            outFile: '.vite/bad\x07dir/rc1.tar.gz',
            runners: { runPreflight: spyPreflight },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/valid path|control/i);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: 'custom-dist',
            releaseDir: '.vite/bad\x07dir',
            runners: { runPreflight: spyPreflight },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/valid path|control/i);
      if (process.platform === 'win32') {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: 'custom-dist',
              outFile: '.vite/bad*dir/rc1.tar.gz',
              runners: { runPreflight: spyPreflight },
            },
            tmpRepo,
          ),
        ).rejects.toThrow(/Refusing|illegal Windows/i);
      }
      expect(spyPreflight).not.toHaveBeenCalled();

      // 3. Finding #5: Stage 1 preflight invariants (mode mismatch, non-empty failureReasons, non-64-hex SHA)
      const stage1BadCases: ReadonlyArray<readonly [string, (r: ReturnType<typeof makeStubPreflightReport>) => ReturnType<typeof makeStubPreflightReport>, RegExp]> = [
        ['mode-mismatch', (r) => ({ ...r, mode: 'fast' }), /mode mismatch/i],
        ['nonempty-failureReasons', (r) => ({ ...r, failureReasons: ['hidden err'] }), /failureReasons/i],
        [
          'bad-hex-sha',
          (r) => ({
            ...r,
            buildSummary: { ...r.buildSummary!, aggregateSha256: 'not-a-64-hex-sha' },
          }),
          /64-character lowercase hex|aggregateSha256/i,
        ],
      ];
      for (const [label, mutatePre, errRe] of stage1BadCases) {
        const res = await runReleaseCut(
          {
            mode: 'full',
            outDir: 'custom-dist',
            releaseDir: '.vite/release',
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir!);
                return mutatePre({
                  ...makeStubPreflightReport(outDir!, {
                    ok: true,
                    aggregateSha256: built.manifest.aggregateSha256,
                    manifestSha256: built.manifestSha256,
                  }),
                  mode: 'full',
                });
              },
            },
          },
          tmpRepo,
        );
        expect(res.ok, label).toBe(false);
        expect(res.steps[0]?.errors.some((e) => errRe.test(e)), `${label}: ${res.steps[0]?.errors.join('\n')}`).toBe(true);
      }

      // 4. Finding #5: Stage 5 screenshot invariants (exact 3 files, unique kinds, direct .png child matching filename, non-symlink)
      const shotsDir = path.join(tmpRepo, 'docs', 'screens');
      const stage5BadCases: ReadonlyArray<
        readonly [
          string,
          Array<{ kind: 'explore' | 'battle' | 'final'; filename: string; filePath: string; sourceTag: string; bytes: number }>,
          RegExp,
        ]
      > = [
        [
          'four-files-dup-kind',
          [
            { kind: 'explore', filename: 'e1.png', filePath: path.join(shotsDir, 'e1.png'), sourceTag: 'e', bytes: 12000 },
            { kind: 'explore', filename: 'e2.png', filePath: path.join(shotsDir, 'e2.png'), sourceTag: 'e', bytes: 12000 },
            { kind: 'battle', filename: 'b.png', filePath: path.join(shotsDir, 'b.png'), sourceTag: 'b', bytes: 13000 },
            { kind: 'final', filename: 'f.png', filePath: path.join(shotsDir, 'f.png'), sourceTag: 'f', bytes: 14000 },
          ],
          /duplicate|exactly 3/i,
        ],
        [
          'nested-subdir-shot',
          [
            { kind: 'explore', filename: 'e.png', filePath: path.join(shotsDir, 'nested', 'e.png'), sourceTag: 'e', bytes: 12000 },
            { kind: 'battle', filename: 'b.png', filePath: path.join(shotsDir, 'b.png'), sourceTag: 'b', bytes: 13000 },
            { kind: 'final', filename: 'f.png', filePath: path.join(shotsDir, 'f.png'), sourceTag: 'f', bytes: 14000 },
          ],
          /direct child|escapes/i,
        ],
        [
          'filename-mismatch',
          [
            { kind: 'explore', filename: 'wrong.png', filePath: path.join(shotsDir, 'e.png'), sourceTag: 'e', bytes: 12000 },
            { kind: 'battle', filename: 'b.png', filePath: path.join(shotsDir, 'b.png'), sourceTag: 'b', bytes: 13000 },
            { kind: 'final', filename: 'f.png', filePath: path.join(shotsDir, 'f.png'), sourceTag: 'f', bytes: 14000 },
          ],
          /filename.*does not match|clean "\.png"/i,
        ],
      ];
      for (const [label, files, errRe] of stage5BadCases) {
        const res = await runReleaseCut(
          {
            mode: 'fast',
            outDir: 'custom-dist',
            releaseDir: '.vite/release',
            smoke: true,
            smokeScreenshotsDir: shotsDir,
            skipDevParity: true,
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir!);
                return makeStubPreflightReport(outDir!, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                  manifestSha256: built.manifestSha256,
                });
              },
              runSmoke: async (smokeOpts) => {
                const stub = makeStubSmokeReport(smokeOpts, true, {
                  archiveSha256: sha256Hex(fs.readFileSync(smokeOpts.archivePath!)),
                  aggregateSha256: (
                    JSON.parse(
                      fs.readFileSync(path.join(tmpRepo, 'custom-dist', 'build-manifest.json'), 'utf8'),
                    ) as { aggregateSha256: string }
                  ).aggregateSha256,
                });
                return {
                  ...stub,
                  rootPreview: {
                    ...stub.rootPreview,
                    screenshots: {
                      passed: true,
                      timestamp: '20261212-090000',
                      outputDir: shotsDir,
                      files,
                      errorCount: 0,
                      desyncErrorCount: 0,
                      failureReasons: [],
                    },
                  },
                };
              },
            },
          },
          tmpRepo,
        );
        expect(res.ok, label).toBe(false);
        const smokeStep = res.steps.find((s) => s.id === 'smoke');
        expect(smokeStep?.errors.some((e) => errRe.test(e)), `${label}: ${smokeStep?.errors.join('\n')}`).toBe(true);
      }

      // 5. Finding #10: null-prototype / { toString: null } in invalid options or thrown runner errors must NOT throw TypeError
      await expect(
        runReleaseCut({ mode: Object.create(null) as unknown as 'fast' }, tmpRepo),
      ).rejects.toThrow(/Invalid cut mode "\[Object\]"/);
      const nullThrowRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          runners: {
            runPreflight: async () => {
              throw Object.create(null);
            },
          },
        },
        tmpRepo,
      );
      expect(nullThrowRes.ok).toBe(false);
      expect(nullThrowRes.failureReasons.some((r) => /\[Object\]/.test(r))).toBe(true);

      // 6. Finding #11: formatCutHumanReport handles 200,000 steps without RangeError
      const hugeSteps = Array.from({ length: 200_000 }, () => ({
        id: 'preflight' as const,
        label: 'P',
        status: 'passed' as const,
        ok: true,
        durationMs: 0,
        summary: 'PASS',
        errors: [],
      }));
      const hugeHuman = formatCutHumanReport({
        ok: true,
        mode: 'fast',
        repoRoot: tmpRepo,
        outDir: path.join(tmpRepo, 'dist'),
        releaseDir: null,
        outFile: null,
        reportOutPath: null,
        archivePath: null,
        sha256FilePath: null,
        archiveSha256: null,
        aggregateSha256: null,
        packageName: null,
        packageVersion: null,
        wallDurationMs: 1,
        steps: hugeSteps,
        preflight: null,
        pack: null,
        verifyArchive: null,
        diff: null,
        smoke: null,
        failureReasons: [],
      });
      expect(hugeHuman).toContain('Nightcodex Release Cut — PASS');
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 15b C14-Series Audit (Finding 1): rejects control chars, Windows UNC, and drive-relative paths on programmatic options.outDir and options.diffBase before fs.lstatSync', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c15b-');
    try {
      await expect(
        runReleaseCut(
          { mode: 'fast', outDir: 'dist\nbad', releaseDir: '.vite/release' },
          tmpRepo,
        ),
      ).rejects.toThrow(/non-empty valid path|control/i);
      await expect(
        runReleaseCut(
          { mode: 'fast', outDir: 'dist-ok', releaseDir: '.vite/release', diffBase: 'base\tbad.tar.gz' },
          tmpRepo,
        ),
      ).rejects.toThrow(/non-empty valid path|control/i);

      if (process.platform === 'win32') {
        const cases: ReadonlyArray<readonly [string, string, RegExp]> = [
          ['unc-backslash', '\\\\attacker\\share\\target', /UNC|forbidden/i],
          ['unc-slash', '//attacker/share/target', /UNC|forbidden/i],
          ['unc-loopback', '\\\\127.0.0.1\\d$\\tmp\\dist\\build-manifest.json', /UNC|forbidden/i],
          ['drive-relative', 'C:relative-target', /drive-relative|forbidden/i],
        ];
        for (const [label, badPath, expectedRe] of cases) {
          const lstatSpy = vi.spyOn(fs, 'lstatSync');
          try {
            await expect(
              runReleaseCut(
                { mode: 'fast', outDir: badPath, releaseDir: '.vite/release' },
                tmpRepo,
              ),
              `options.outDir:${label}`,
            ).rejects.toThrow(expectedRe);
            const outDirTouchedUnc = lstatSpy.mock.calls.some((args) =>
              /attacker|127\.0\.0\.1/i.test(String(args[0])),
            );
            expect(outDirTouchedUnc, `options.outDir:${label} must never reach fs.lstatSync`).toBe(false);
          } finally {
            lstatSpy.mockRestore();
          }

          const diffSpy = vi.spyOn(fs, 'lstatSync');
          try {
            await expect(
              runReleaseCut(
                { mode: 'fast', outDir: 'custom-dist', releaseDir: '.vite/release', diffBase: badPath },
                tmpRepo,
              ),
              `options.diffBase:${label}`,
            ).rejects.toThrow(expectedRe);
            const diffTouchedUnc = diffSpy.mock.calls.some((args) =>
              /attacker|127\.0\.0\.1/i.test(String(args[0])),
            );
            expect(diffTouchedUnc, `options.diffBase:${label} must never reach fs.lstatSync`).toBe(false);
          } finally {
            diffSpy.mockRestore();
          }
        }
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 16b Audit (F1): parseCutCliArgs rejects non-NUL control chars and Windows illegal/reserved/trailing-dot segments before path.resolve on --out-dir, --diff-base, --smoke-screenshots-dir, and --report-out', () => {
    for (const [args, expectedRe] of [
      [['--out-dir', 'dist\nbad'], /--out-dir requires/i],
      [['--out-dir=dist\tbad'], /--out-dir requires/i],
      [['--diff-base', 'base\x07.tar.gz'], /--diff-base requires/i],
      [['--diff-base=base\r.tar.gz'], /--diff-base requires/i],
      [['--report-out', 'receipt\n.json'], /--report-out requires/i],
      [['--report-out=receipt\x7f.json'], /--report-out requires/i],
      [['--smoke', '--smoke-screenshots-dir', 'shots\ndir'], /--smoke-screenshots-dir requires/i],
      [['--smoke', '--smoke-screenshots-dir=shots\tdir'], /--smoke-screenshots-dir requires/i],
    ] as const) {
      expect(() => parseCutCliArgs(args, REPO_ROOT), args.join(' ')).toThrow(expectedRe);
    }

    if (process.platform === 'win32') {
      for (const badSeg of ['bad*dir\\sub', 'bad?dir\\sub', 'CON\\..\\sub', 'trail.\\..\\sub', 'ads:stream\\sub']) {
        expect(() => parseCutCliArgs(['--out-dir', badSeg], REPO_ROOT), `out-dir:${badSeg}`).toThrow(/Refusing/i);
        expect(() => parseCutCliArgs([`--out-dir=${badSeg}`], REPO_ROOT), `out-dir=:${badSeg}`).toThrow(/Refusing/i);
        expect(() => parseCutCliArgs(['--diff-base', badSeg], REPO_ROOT), `diff-base:${badSeg}`).toThrow(/Refusing/i);
        expect(() => parseCutCliArgs([`--diff-base=${badSeg}`], REPO_ROOT), `diff-base=:${badSeg}`).toThrow(/Refusing/i);
        expect(() => parseCutCliArgs(['--report-out', `${badSeg}.json`], REPO_ROOT), `report:${badSeg}`).toThrow(
          /Refusing/i,
        );
        expect(() => parseCutCliArgs([`--report-out=${badSeg}.json`], REPO_ROOT), `report=:${badSeg}`).toThrow(
          /Refusing/i,
        );
        expect(
          () => parseCutCliArgs(['--smoke', '--smoke-screenshots-dir', badSeg], REPO_ROOT),
          `shots:${badSeg}`,
        ).toThrow(/Refusing/i);
        expect(
          () => parseCutCliArgs(['--smoke', `--smoke-screenshots-dir=${badSeg}`], REPO_ROOT),
          `shots=:${badSeg}`,
        ).toThrow(/Refusing/i);
      }
    }
  });
});

function makeMinimalValidPng(width: number, height: number, seedTag: string): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.byteLength, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(zlib.crc32(crcInput) >>> 0, 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(Buffer.from(`nightcodex-png:${seedTag}`, 'utf8'));
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('Commit 17: --bundle-out & --bundle-force portable handoff integration', () => {
  it('Block 1: parses --bundle-out / --bundle-force CLI flags, enforces cwd vs repoRoot semantics, blocks Windows/control paths, and emits structured JSON CLI errors', () => {
    // Dependency & duplicates & unknown = form
    expect(() => parseCutCliArgs(['--bundle-force'], REPO_ROOT)).toThrow(
      /--bundle-force requires --bundle-out/i,
    );
    expect(() =>
      parseCutCliArgs(['--bundle-out', 'a', '--bundle-out=b'], REPO_ROOT),
    ).toThrow(/Duplicate --bundle-out/i);
    expect(() =>
      parseCutCliArgs(['--bundle-out', 'a', '--bundle-force', '--bundle-force'], REPO_ROOT),
    ).toThrow(/Duplicate --bundle-force/i);
    expect(() =>
      parseCutCliArgs(['--bundle-out', 'a', '--bundle-force=true'], REPO_ROOT),
    ).toThrow(/Unknown CLI flag/i);

    // Missing / empty / leading-dash / control-char values
    for (const badArgs of [
      ['--bundle-out'],
      ['--bundle-out', ''],
      ['--bundle-out', '   '],
      ['--bundle-out', '--json'],
      ['--bundle-out', ' --json'],
      ['--bundle-out='],
      ['--bundle-out=--json'],
      ['--bundle-out= --json'],
      ['--bundle-out', 'handoff\0bad'],
      ['--bundle-out', 'handoff\nbad'],
      ['--bundle-out=handoff\tbad'],
      ['--bundle-out=handoff\x7fbad'],
    ]) {
      expect(() => parseCutCliArgs(badArgs, REPO_ROOT), badArgs.join(' ')).toThrow(
        /--bundle-out requires/i,
      );
    }

    // CLI relative --bundle-out resolves against process.cwd(), NOT custom repoRoot
    const fakeRepo = path.join(os.tmpdir(), 'nc-c17-fake-repo');
    const parsedRel = parseCutCliArgs(['--bundle-out', '.vite/handoff-cli'], fakeRepo);
    expect(parsedRel.bundleOut).toBe(path.resolve(process.cwd(), '.vite/handoff-cli'));

    if (process.platform === 'win32') {
      for (const badWin of [
        '\\\\attacker\\share\\handoff',
        '//attacker/share/handoff',
        '\\\\?\\C:\\handoff',
        'C:rel-handoff',
        'handoff:ads',
        'bad*handoff',
        'handoff.',
        'CON',
        'COM\u00b9',
      ]) {
        expect(() => parseCutCliArgs(['--bundle-out', badWin], REPO_ROOT), `space:${badWin}`).toThrow(
          /Refusing/i,
        );
        expect(() => parseCutCliArgs([`--bundle-out=${badWin}`], REPO_ROOT), `eq:${badWin}`).toThrow(
          /Refusing/i,
        );
      }
    }

    // Node v26 strip-only CLI subprocess structured JSON errors
    const forceNoOut = spawnSync(
      process.execPath,
      ['--import', TS_LOADER_SPEC, CUT_CLI_PATH, '--bundle-force', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(forceNoOut.error).toBeUndefined();
    expect(forceNoOut.status).toBe(1);
    expect(stripNodeExperimentalWarnings(forceNoOut.stderr)).toBe('');
    const forcePayload = JSON.parse(forceNoOut.stdout) as {
      ok: boolean;
      error: string;
      errors: string[];
    };
    expect(forcePayload.ok).toBe(false);
    expect(forcePayload.error).toMatch(/--bundle-force requires --bundle-out/i);
    expect(forcePayload.errors).toEqual([forcePayload.error]);

    const emptyOut = spawnSync(
      process.execPath,
      ['--import', TS_LOADER_SPEC, CUT_CLI_PATH, '--bundle-out', '', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(emptyOut.error).toBeUndefined();
    expect(emptyOut.status).toBe(1);
    expect(stripNodeExperimentalWarnings(emptyOut.stderr)).toBe('');
    const emptyPayload = JSON.parse(emptyOut.stdout) as { ok: boolean; error: string };
    expect(emptyPayload.ok).toBe(false);
    expect(emptyPayload.error).toMatch(/--bundle-out requires/i);
  });

  it('Block 2: enforces upfront safety, top-down symlink/junction ancestor, non-force overwrite, hostile boolean, and full bidirectional overlap guards BEFORE Stage 1 preflight', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c17-guards-');
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
    const spyPreflight = vi.fn();

    try {
      const distDir = path.join(tmpRepo, 'custom-dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const diffBase = path.join(tmpRepo, 'baseline.tar.gz');
      const reportOut = path.join(tmpRepo, '.vite', 'reports', 'receipt.json');
      const shotsDir = path.join(tmpRepo, '.vite', 'shots');
      fs.mkdirSync(distDir, { recursive: true });
      fs.mkdirSync(relDir, { recursive: true });
      fs.mkdirSync(path.join(tmpRepo, 'src'), { recursive: true });
      fs.mkdirSync(path.join(tmpRepo, 'docs'), { recursive: true });
      fs.writeFileSync(diffBase, 'dummy', 'utf8');

      // 1. Unsafe outDir targets + hostile bundleForce (including null!)
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            bundleForce: true,
            runners: { runPreflight: spyPreflight },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/--bundle-force requires --bundle-out/i);

      for (const badForce of [null, 'true', 1, Object.create(null), { toString: null }]) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: distDir,
              releaseDir: relDir,
              bundleOut: path.join(tmpRepo, '.vite', 'handoff'),
              bundleForce: badForce as unknown as boolean,
              runners: { runPreflight: spyPreflight },
            },
            tmpRepo,
          ),
        ).rejects.toThrow(/Invalid --bundle-force/i);
      }

      const regularFileTarget = path.join(tmpRepo, '.vite', 'file-target');
      fs.writeFileSync(regularFileTarget, 'x', 'utf8');
      const realLinkTarget = path.join(tmpRepo, '.vite', 'real-link-target');
      fs.mkdirSync(realLinkTarget, { recursive: true });
      const symlinkTarget = path.join(tmpRepo, '.vite', 'sym-target');
      fs.symlinkSync(realLinkTarget, symlinkTarget, dirLinkType);

      const unsafeTargetCases: ReadonlyArray<readonly [string, boolean, RegExp]> = [
        [tmpRepo, false, /Refusing unsafe outDir/i],
        [path.join(tmpRepo, 'src'), false, /protected repository entry/i],
        [path.join(tmpRepo, 'docs'), false, /protected repository entry/i],
        [os.tmpdir(), false, /Refusing unsafe outDir/i],
        [path.parse(tmpRepo).root, false, /filesystem root/i],
        [regularFileTarget, true, /existing target is not a directory/i],
        [symlinkTarget, true, /must not be a symbolic link/i],
      ];
      for (const [unsafeTarget, bundleForce, expectedRe] of unsafeTargetCases) {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: distDir,
              releaseDir: relDir,
              bundleOut: unsafeTarget,
              bundleForce,
              runners: { runPreflight: spyPreflight },
            },
            tmpRepo,
          ),
          `unsafe:${unsafeTarget} (force=${String(bundleForce)})`,
        ).rejects.toThrow(expectedRe);
      }

      // 2. Symlink/junction ancestor (including DANGLING junction) rejected top-down BEFORE preflight & WITHOUT traversing descendant
      const linkedParent = path.join(tmpRepo, '.vite', 'linked-parent');
      fs.symlinkSync(realLinkTarget, linkedParent, dirLinkType);
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            bundleOut: path.join(linkedParent, 'handoff'),
            runners: { runPreflight: spyPreflight },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/symbolic link|junction/i);

      const danglingParent = path.join(tmpRepo, '.vite', 'dangling-parent');
      fs.symlinkSync(path.join(tmpRepo, '.vite', 'nonexistent-target'), danglingParent, dirLinkType);
      const danglingBundleOut = path.join(danglingParent, 'handoff');
      const lstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: distDir,
              releaseDir: relDir,
              bundleOut: danglingBundleOut,
              runners: { runPreflight: spyPreflight },
            },
            tmpRepo,
          ),
        ).rejects.toThrow(/symbolic link|junction/i);
        expect(
          lstatSpy.mock.calls.some(
            (args) => String(args[0]).toLowerCase() === danglingBundleOut.toLowerCase(),
          ),
        ).toBe(false);
      } finally {
        lstatSpy.mockRestore();
      }

      // 3. Existing directory without --bundle-force rejected upfront and sentinel preserved
      const existingBundleDir = path.join(tmpRepo, '.vite', 'existing-handoff');
      fs.mkdirSync(existingBundleDir, { recursive: true });
      const sentinelFile = path.join(existingBundleDir, 'keep.txt');
      fs.writeFileSync(sentinelFile, 'do-not-touch', 'utf8');
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            bundleOut: existingBundleDir,
            runners: { runPreflight: spyPreflight },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/Refusing to overwrite existing --bundle-out/i);
      expect(fs.readFileSync(sentinelFile, 'utf8')).toBe('do-not-touch');

      // 4. Full bidirectional overlap matrix against all 6 paths (exact per-flag regexes!)
      const explicitOutFile = path.join(tmpRepo, '.vite', 'explicit-out', 'pkg.tar.gz');
      const nestedDiffBase = path.join(tmpRepo, '.vite', 'base-dir', 'old.tar.gz');
      const diffBaseDir = path.join(tmpRepo, '.vite', 'diff-base-dir');
      fs.mkdirSync(path.dirname(nestedDiffBase), { recursive: true });
      fs.writeFileSync(nestedDiffBase, 'dummy', 'utf8');
      fs.mkdirSync(diffBaseDir, { recursive: true });
      const overlapCases: ReadonlyArray<{
        readonly label: string;
        readonly opts: Parameters<typeof runReleaseCut>[0];
        readonly expectRe: RegExp;
      }> = [
        { label: 'same as outDir', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, bundleOut: distDir, bundleForce: true }, expectRe: /overlapping build --out-dir/i },
        { label: 'inside outDir', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, bundleOut: path.join(distDir, 'handoff') }, expectRe: /overlapping build --out-dir/i },
        { label: 'parent of outDir', opts: { mode: 'fast', outDir: path.join(tmpRepo, '.vite', 'wrap', 'dist'), releaseDir: relDir, bundleOut: path.join(tmpRepo, '.vite', 'wrap') }, expectRe: /overlapping build --out-dir/i },
        { label: 'same as releaseDir', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, bundleOut: relDir, bundleForce: true }, expectRe: /overlapping archive output --release-dir/i },
        { label: 'inside releaseDir', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, bundleOut: path.join(relDir, 'handoff') }, expectRe: /overlapping archive output --release-dir/i },
        { label: 'parent of releaseDir', opts: { mode: 'fast', outDir: distDir, releaseDir: path.join(tmpRepo, '.vite', 'rel-wrap', 'sub'), bundleOut: path.join(tmpRepo, '.vite', 'rel-wrap') }, expectRe: /overlapping archive output --release-dir/i },
        { label: 'contains --out', opts: { mode: 'fast', outDir: distDir, outFile: explicitOutFile, bundleOut: path.dirname(explicitOutFile) }, expectRe: /overlapping archive output --out/i },
        { label: 'inside --out', opts: { mode: 'fast', outDir: distDir, outFile: explicitOutFile, bundleOut: path.join(explicitOutFile, 'sub') }, expectRe: /overlapping archive output --out/i },
        { label: 'inside --out.sha256', opts: { mode: 'fast', outDir: distDir, outFile: explicitOutFile, bundleOut: path.join(`${explicitOutFile}.sha256`, 'sub') }, expectRe: /overlapping archive output --out/i },
        { label: 'same as existing diffBase file', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, diffBase, bundleOut: diffBase }, expectRe: /existing target is not a directory/i },
        { label: 'same as diffBaseDir (bundleForce: true)', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, diffBase: diffBaseDir, bundleOut: diffBaseDir, bundleForce: true }, expectRe: /overlapping --diff-base/i },
        { label: 'same as diffBaseDir (bundleForce: false)', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, diffBase: diffBaseDir, bundleOut: diffBaseDir }, expectRe: /overlapping --diff-base/i },
        { label: 'inside diffBaseDir', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, diffBase: diffBaseDir, bundleOut: path.join(diffBaseDir, 'handoff') }, expectRe: /overlapping --diff-base/i },
        { label: 'parent of diffBase (bundleForce: true)', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, diffBase: nestedDiffBase, bundleOut: path.dirname(nestedDiffBase), bundleForce: true }, expectRe: /overlapping --diff-base/i },
        { label: 'parent of diffBase (bundleForce: false)', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, diffBase: nestedDiffBase, bundleOut: path.dirname(nestedDiffBase) }, expectRe: /overlapping --diff-base/i },
        { label: 'same as reportOut', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, reportOut, bundleOut: reportOut }, expectRe: /overlapping release report --report-out/i },
        { label: 'inside reportOut', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, reportOut, bundleOut: path.join(reportOut, 'sub') }, expectRe: /overlapping release report --report-out/i },
        { label: 'parent of reportOut', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, reportOut, bundleOut: path.dirname(reportOut) }, expectRe: /overlapping release report --report-out/i },
        { label: 'same as smokeScreenshotsDir', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, smoke: true, smokeScreenshotsDir: shotsDir, bundleOut: shotsDir }, expectRe: /overlapping --smoke-screenshots-dir/i },
        { label: 'inside smokeScreenshotsDir', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, smoke: true, smokeScreenshotsDir: shotsDir, bundleOut: path.join(shotsDir, 'sub') }, expectRe: /overlapping --smoke-screenshots-dir/i },
        { label: 'parent of smokeScreenshotsDir', opts: { mode: 'fast', outDir: distDir, releaseDir: relDir, smoke: true, smokeScreenshotsDir: path.join(tmpRepo, '.vite', 'shots-wrap', 'inner'), bundleOut: path.join(tmpRepo, '.vite', 'shots-wrap') }, expectRe: /overlapping --smoke-screenshots-dir/i },
      ];
      for (const tc of overlapCases) {
        await expect(
          runReleaseCut({ ...tc.opts, runners: { runPreflight: spyPreflight } }, tmpRepo),
          tc.label,
        ).rejects.toThrow(tc.expectRe);
      }

      expect(spyPreflight).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Block 3: runs real end-to-end round-trips (standalone without --report-out, full + --verify-receipt + 3 real PNGs, --bundle-force atomic replace, and Commit 16 verifyReleaseBundle parity)', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c17-e2e-');
    try {
      const distDir = path.join(tmpRepo, 'custom-dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const { manifest } = writeSyntheticValidDist(distDir);
      const manifestSha = sha256Hex(fs.readFileSync(path.join(distDir, 'build-manifest.json')));

      // 1. Standalone --bundle-out WITHOUT --report-out (programmatic relative bundleOut resolves against repoRoot!)
      let capturedTempReceiptPath: string | null = null;
      const standaloneRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'custom-dist',
          releaseDir: '.vite/release',
          bundleOut: '.vite/handoff-fast',
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            bundleArtifacts: (opts) => {
              capturedTempReceiptPath = opts.receiptPath;
              return bundleReleaseArtifacts(opts);
            },
          },
        },
        tmpRepo,
      );

      const expectedFastBundleDir = path.join(tmpRepo, '.vite', 'handoff-fast');
      expect(standaloneRes.ok, standaloneRes.failureReasons.join('\n')).toBe(true);
      expect(standaloneRes.reportOutPath).toBeNull();
      expect(standaloneRes.bundleOut).toBe(expectedFastBundleDir);
      expect(standaloneRes.bundle?.ok).toBe(true);
      expect(standaloneRes.bundle?.artifactCount).toBe(4);
      expect(standaloneRes.bundle?.verifiedManifestFileCount).toBe(4);
      expect(standaloneRes.bundle?.screenshotCount).toBe(0);
      expect(standaloneRes.bundle?.screensDir).toBeNull();
      // Ephemeral receipt directory MUST be cleaned up in finally
      expect(capturedTempReceiptPath).not.toBeNull();
      expect(fs.existsSync(path.dirname(capturedTempReceiptPath ?? ''))).toBe(false);

      // Verify Commit 13 verifyReleaseReceipt + Commit 15 verifySha256SumsManifest + Commit 16 verifyReleaseBundle ALL PASS!
      const fastReceiptCheck = verifyReleaseReceipt({
        receiptPath: standaloneRes.bundle?.receiptPath ?? '',
        bundleDir: expectedFastBundleDir,
        requireFull: false,
      });
      expect(fastReceiptCheck.ok, fastReceiptCheck.errors.join('\n')).toBe(true);
      const fastSumsCheck = verifySha256SumsManifest(expectedFastBundleDir);
      expect(fastSumsCheck.ok, fastSumsCheck.errors.join('\n')).toBe(true);
      expect(fastSumsCheck.verifiedFileCount).toBe(4);
      const fastBundleVerify = verifyReleaseBundle({
        bundleDir: expectedFastBundleDir,
        requireFull: false,
      });
      expect(fastBundleVerify.ok, fastBundleVerify.errors.join('\n')).toBe(true);

      const fastHuman = formatCutHumanReport(standaloneRes);
      expect(fastHuman).toContain(`Bundle Out : ${expectedFastBundleDir}`);
      expect(fastHuman).toContain('Bundle       : PASS');

      // 2. Full pipeline: --full + --report-out + --verify-receipt + --smoke + 3 real PNGs + --bundle-out
      const fullReportOut = path.join(tmpRepo, '.vite', 'release', 'receipt-full.json');
      const fullShotsDir = path.join(tmpRepo, '.vite', 'smoke-shots');
      const fullBundleDir = path.join(tmpRepo, '.vite', 'handoff-full');

      const makeSmokeWithRealPngs = async (opts: PreviewSmokeRunOptions): Promise<PreviewSmokeReport> => {
        const shotsOut = opts.screenshotsDir ?? fullShotsDir;
        fs.mkdirSync(shotsOut, { recursive: true });
        const specs = [
          { kind: 'explore' as const, filename: 'nightcodex-explore.png', tag: 'explore' },
          { kind: 'battle' as const, filename: 'nightcodex-battle.png', tag: 'battle' },
          { kind: 'final' as const, filename: 'nightcodex-final.png', tag: 'final' },
        ];
        const writtenFiles = specs.map((s) => {
          const buf = makeMinimalValidPng(1280, 720, s.tag);
          const abs = path.join(shotsOut, s.filename);
          fs.writeFileSync(abs, buf);
          return {
            kind: s.kind,
            filename: s.filename,
            filePath: abs,
            sourceTag: `tag-${s.tag}`,
            bytes: buf.byteLength,
          };
        });
        const archiveBytes = fs.readFileSync(opts.archivePath ?? '');
        const baseSmoke = makeStubSmokeReport(opts, true, {
          archiveSha256: sha256Hex(archiveBytes),
          aggregateSha256: manifest.aggregateSha256,
          fileCount: manifest.files.length + 1,
        });
        return {
          ...baseSmoke,
          rootPreview: {
            ...baseSmoke.rootPreview,
            screenshots: {
              passed: true,
              timestamp: '2026-12-13T00:00:00.000Z',
              outputDir: shotsOut,
              files: writtenFiles,
              errorCount: 0,
              desyncErrorCount: 0,
              failureReasons: [],
            },
          },
        };
      };

      let capturedFullPolicy: Parameters<typeof bundleReleaseArtifacts>[0] | null = null;
      const fullRes = await runReleaseCut(
        {
          mode: 'full',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: fullReportOut,
          verifyReceipt: true,
          smoke: true,
          smokeScreenshotsDir: fullShotsDir,
          bundleOut: fullBundleDir,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            runSmoke: makeSmokeWithRealPngs,
            bundleArtifacts: (opts) => {
              capturedFullPolicy = opts;
              return bundleReleaseArtifacts(opts);
            },
          },
        },
        tmpRepo,
      );

      expect(fullRes.ok, fullRes.failureReasons.join('\n')).toBe(true);
      expect(capturedFullPolicy).toMatchObject({
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
        force: false,
        repoRoot: tmpRepo,
      });
      expect(fullRes.receiptVerification?.ok).toBe(true);
      expect(fullRes.bundle?.ok).toBe(true);
      expect(fullRes.bundle?.artifactCount).toBe(7);
      expect(fullRes.bundle?.verifiedManifestFileCount).toBe(7);
      expect(fullRes.bundle?.screenshotCount).toBe(3);
      expect(fullRes.bundle?.screensDir).toBe(path.join(fullBundleDir, 'screens'));

      // On-disk --report-out MUST remain 100% byte-for-byte identical to <bundle-dir>/receipt.json
      expect(
        fs.readFileSync(fullReportOut).equals(fs.readFileSync(path.join(fullBundleDir, 'receipt.json'))),
      ).toBe(true);

      // End-to-end Commit 16 verifyReleaseBundle with full+smoke+screenshots policy gates!
      const fullBundleVerify = verifyReleaseBundle({
        bundleDir: fullBundleDir,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      expect(fullBundleVerify.ok, fullBundleVerify.errors.join('\n')).toBe(true);
      expect(fullBundleVerify.verifiedFileCount).toBe(7);

      // 3. Re-run with --bundle-force atomically replaces existing bundle & eliminates stale files
      const staleFile = path.join(fullBundleDir, 'stale-leftover.txt');
      fs.writeFileSync(staleFile, 'old', 'utf8');
      let capturedForcePolicy: Parameters<typeof bundleReleaseArtifacts>[0] | null = null;
      const forceRes = await runReleaseCut(
        {
          mode: 'full',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: fullReportOut,
          verifyReceipt: true,
          smoke: true,
          smokeScreenshotsDir: fullShotsDir,
          bundleOut: fullBundleDir,
          bundleForce: true,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            runSmoke: makeSmokeWithRealPngs,
            bundleArtifacts: (opts) => {
              capturedForcePolicy = opts;
              return bundleReleaseArtifacts(opts);
            },
          },
        },
        tmpRepo,
      );
      expect(forceRes.ok, forceRes.failureReasons.join('\n')).toBe(true);
      expect(capturedForcePolicy).toMatchObject({
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
        force: true,
        repoRoot: tmpRepo,
      });
      expect(fs.existsSync(staleFile)).toBe(false);
      expect(
        verifyReleaseBundle({
          bundleDir: fullBundleDir,
          requireFull: true,
          requireSmoke: true,
          requireScreenshots: true,
        }).ok,
      ).toBe(true);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Block 4: enforces fail-closed gating, zero stale ok:true receipts, TOCTOU guards, policy propagation, provenance mutation matrix, and AbortSignal cleanup', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c17-failclosed-');
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
    try {
      const distDir = path.join(tmpRepo, 'custom-dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const { manifest } = writeSyntheticValidDist(distDir);
      const manifestSha = sha256Hex(fs.readFileSync(path.join(distDir, 'build-manifest.json')));

      // 1. Failing Stage 1 preflight skips bundleArtifacts and leaves pre-existing --bundle-out untouched even with --bundle-force
      const keepBundleDir = path.join(tmpRepo, '.vite', 'keep-bundle');
      fs.mkdirSync(keepBundleDir, { recursive: true });
      const sentinel = path.join(keepBundleDir, 'sentinel.txt');
      fs.writeFileSync(sentinel, 'intact', 'utf8');
      const failReportOut = path.join(tmpRepo, '.vite', 'release', 'fail-receipt.json');
      const spyBundle = vi.fn();

      const preflightFailRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: failReportOut,
          bundleOut: keepBundleDir,
          bundleForce: true,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: false,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            bundleArtifacts: spyBundle,
          },
        },
        tmpRepo,
      );
      expect(preflightFailRes.ok).toBe(false);
      expect(preflightFailRes.bundle).toBeNull();
      expect(spyBundle).not.toHaveBeenCalled();
      expect(fs.readFileSync(sentinel, 'utf8')).toBe('intact');
      const diskFailReceipt = JSON.parse(fs.readFileSync(failReportOut, 'utf8')) as ReleaseCutReport;
      expect(diskFailReceipt.ok).toBe(false);
      expect(diskFailReceipt.bundle).toBeNull();

      // 2. Failing --verify-receipt skips bundleArtifacts and rewrites --report-out on disk to ok: false with bundle: null
      const vrFailBundleDir = path.join(tmpRepo, '.vite', 'vr-fail-handoff');
      const vrFailReportOut = path.join(tmpRepo, '.vite', 'release', 'vr-fail-receipt.json');
      const vrFailRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: vrFailReportOut,
          verifyReceipt: true,
          bundleOut: vrFailBundleDir,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            verifyReceipt: () => {
              throw new Error('simulated receipt check failure');
            },
            bundleArtifacts: spyBundle,
          },
        },
        tmpRepo,
      );
      expect(vrFailRes.ok).toBe(false);
      expect(vrFailRes.bundle).toBeNull();
      expect(spyBundle).not.toHaveBeenCalled();
      expect(fs.existsSync(vrFailBundleDir)).toBe(false);
      const diskVrFail = JSON.parse(fs.readFileSync(vrFailReportOut, 'utf8')) as ReleaseCutReport;
      expect(diskVrFail.ok).toBe(false);
      expect(diskVrFail.bundle).toBeNull();

      // 3. Throwing bundleArtifacts atomically rewrites --report-out to ok: false AND cleans up ephemeral temp dir when --report-out is omitted
      const throwReportOut = path.join(tmpRepo, '.vite', 'release', 'bundle-throw-receipt.json');
      const throwBundleDir = path.join(tmpRepo, '.vite', 'throw-handoff');
      const throwRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: throwReportOut,
          bundleOut: throwBundleDir,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            bundleArtifacts: () => {
              throw new Error('disk full during bundle');
            },
          },
        },
        tmpRepo,
      );
      expect(throwRes.ok).toBe(false);
      expect(throwRes.bundle).toBeNull();
      expect(throwRes.failureReasons.some((r) => /\[bundle\] FAIL.*disk full/i.test(r))).toBe(true);
      const diskThrow = JSON.parse(fs.readFileSync(throwReportOut, 'utf8')) as ReleaseCutReport;
      expect(diskThrow.ok).toBe(false);

      let thrownTempReceipt: string | null = null;
      const throwNoReportRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          bundleOut: throwBundleDir,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            bundleArtifacts: (opts) => {
              thrownTempReceipt = opts.receiptPath;
              throw new Error('ephemeral bundle boom');
            },
          },
        },
        tmpRepo,
      );
      expect(throwNoReportRes.ok).toBe(false);
      expect(thrownTempReceipt).not.toBeNull();
      expect(fs.existsSync(path.dirname(thrownTempReceipt ?? ''))).toBe(false);

      // 4. Mid-flight TOCTOU: (a) ancestor symlink swap & (b) directory created mid-flight without --bundle-force
      const toctouSwapParent = path.join(tmpRepo, '.vite', 'toctou-swap');
      const toctouRealAlt = path.join(tmpRepo, '.vite', 'toctou-real-alt');
      fs.mkdirSync(toctouRealAlt, { recursive: true });
      const toctouTarget = path.join(toctouSwapParent, 'handoff');
      const toctouReport = path.join(tmpRepo, '.vite', 'release', 'toctou-receipt.json');
      const toctouSwapRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: toctouReport,
          bundleOut: toctouTarget,
          runners: {
            runPreflight: async (opts) => {
              fs.symlinkSync(toctouRealAlt, toctouSwapParent, dirLinkType);
              return makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              });
            },
            bundleArtifacts: spyBundle,
          },
        },
        tmpRepo,
      );
      expect(toctouSwapRes.ok).toBe(false);
      expect(spyBundle).not.toHaveBeenCalled();
      expect((JSON.parse(fs.readFileSync(toctouReport, 'utf8')) as ReleaseCutReport).ok).toBe(false);

      const midFlightDir = path.join(tmpRepo, '.vite', 'mid-created-handoff');
      const midReport = path.join(tmpRepo, '.vite', 'release', 'mid-receipt.json');
      const midFlightRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: midReport,
          bundleOut: midFlightDir,
          runners: {
            runPreflight: async (opts) => {
              fs.mkdirSync(midFlightDir, { recursive: true });
              fs.writeFileSync(path.join(midFlightDir, 'keep.txt'), 'precious', 'utf8');
              return makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              });
            },
            bundleArtifacts: spyBundle,
          },
        },
        tmpRepo,
      );
      expect(midFlightRes.ok).toBe(false);
      expect(spyBundle).not.toHaveBeenCalled();
      expect(fs.readFileSync(path.join(midFlightDir, 'keep.txt'), 'utf8')).toBe('precious');
      expect((JSON.parse(fs.readFileSync(midReport, 'utf8')) as ReleaseCutReport).ok).toBe(false);

      // 5. Policy propagation & single-mutation provenance cross-check matrix
      const mutBundleDir = path.join(tmpRepo, '.vite', 'mut-handoff');
      const mutReportOut = path.join(tmpRepo, '.vite', 'release', 'mut-receipt.json');
      let capturedPolicy: Parameters<typeof bundleReleaseArtifacts>[0] | null = null;
      let realBundleBaseline: ReleaseBundleReport | null = null;
      const baseOkRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: mutReportOut,
          bundleOut: mutBundleDir,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            bundleArtifacts: (opts) => {
              capturedPolicy = opts;
              const rep = bundleReleaseArtifacts(opts);
              realBundleBaseline = rep;
              return rep;
            },
          },
        },
        tmpRepo,
      );
      expect(baseOkRes.ok).toBe(true);
      expect(capturedPolicy).toMatchObject({
        requireFull: false,
        requireSmoke: false,
        requireScreenshots: false,
        force: false,
        repoRoot: tmpRepo,
      });
      expect(realBundleBaseline).not.toBeNull();
      const baseRep = realBundleBaseline as unknown as ReleaseBundleReport;

      const mutations: ReadonlyArray<{
        readonly name: string;
        readonly mutate: (b: ReleaseBundleReport) => ReleaseBundleReport;
        readonly expectRe: RegExp;
      }> = [
        { name: 'non-empty errors', mutate: (b) => ({ ...b, errors: ['stale'] }), expectRe: /ok=true with 1 error/i },
        { name: 'outDir mismatch', mutate: (b) => ({ ...b, outDir: path.join(tmpRepo, '.vite', 'other') }), expectRe: /outDir mismatch/i },
        { name: 'sourceReceiptPath mismatch', mutate: (b) => ({ ...b, sourceReceiptPath: path.join(tmpRepo, 'other.json') }), expectRe: /sourceReceiptPath mismatch/i },
        { name: 'nested receiptPath', mutate: (b) => ({ ...b, receiptPath: path.join(b.outDir, 'sub', 'receipt.json') }), expectRe: /receiptPath.*does not match/i },
        { name: 'receiptMode mismatch', mutate: (b) => ({ ...b, receiptMode: 'full' }), expectRe: /receiptMode mismatch/i },
        { name: 'packageName mismatch', mutate: (b) => ({ ...b, packageName: 'wrongpkg' }), expectRe: /package identity mismatch/i },
        { name: 'archiveSha256 mismatch', mutate: (b) => ({ ...b, archiveSha256: '0'.repeat(64) }), expectRe: /archiveSha256 mismatch/i },
        { name: 'aggregateSha256 mismatch', mutate: (b) => ({ ...b, aggregateSha256: '1'.repeat(64) }), expectRe: /aggregateSha256 mismatch/i },
        { name: 'archiveBytes mismatch', mutate: (b) => ({ ...b, archiveBytes: b.archiveBytes + 1 }), expectRe: /archiveBytes mismatch/i },
        { name: 'archiveFileCount mismatch', mutate: (b) => ({ ...b, archiveFileCount: b.archiveFileCount + 1 }), expectRe: /archiveFileCount mismatch/i },
        { name: 'budgetsOk false', mutate: (b) => ({ ...b, budgetsOk: false }), expectRe: /budgetsOk=false/i },
        { name: 'smokeIncluded mismatch', mutate: (b) => ({ ...b, smokeIncluded: true }), expectRe: /smokeIncluded mismatch/i },
        { name: 'screenshotCount mismatch', mutate: (b) => ({ ...b, screenshotCount: 3 }), expectRe: /screenshotCount mismatch/i },
        { name: 'unexpected screensDir', mutate: (b) => ({ ...b, screensDir: path.join(b.outDir, 'screens') }), expectRe: /unexpected screensDir/i },
        { name: 'bad sha256SumsSha256', mutate: (b) => ({ ...b, sha256SumsSha256: 'NOT_HEX' }), expectRe: /sha256SumsSha256/i },
        { name: 'manifestVerification failed', mutate: (b) => ({ ...b, manifestVerification: { ...b.manifestVerification, ok: false } }), expectRe: /manifestVerification/i },
        { name: 'manifestVerification empty entries', mutate: (b) => ({ ...b, manifestVerification: { ...b.manifestVerification, entries: [] } }), expectRe: /manifestVerification/i },
        {
          name: 'manifestVerification sha256 mismatch',
          mutate: (b) => ({
            ...b,
            manifestVerification: {
              ...b.manifestVerification,
              entries: b.manifestVerification.entries.map((e, idx) =>
                idx === 0 ? { ...e, sha256: 'f'.repeat(64) } : e,
              ),
            },
          }),
          expectRe: /manifestVerification/i,
        },
        {
          name: 'manifestVerification duplicate entry',
          mutate: (b) => {
            const first = b.manifestVerification.entries[0];
            return {
              ...b,
              manifestVerification: {
                ...b.manifestVerification,
                entries: first !== undefined ? b.manifestVerification.entries.map(() => first) : [],
              },
            };
          },
          expectRe: /manifestVerification/i,
        },
        { name: 'sourceVerification failed', mutate: (b) => ({ ...b, sourceVerification: { ...b.sourceVerification, ok: false } }), expectRe: /sourceVerification/i },
        { name: 'sourceVerification relocated mode', mutate: (b) => ({ ...b, sourceVerification: { ...b.sourceVerification, resolutionMode: 'relocated' } }), expectRe: /sourceVerification/i },
        { name: 'sourceVerification unexpected bundleDir', mutate: (b) => ({ ...b, sourceVerification: { ...b.sourceVerification, bundleDir: b.outDir } }), expectRe: /sourceVerification/i },
        { name: 'sourceVerification receiptPath mismatch', mutate: (b) => ({ ...b, sourceVerification: { ...b.sourceVerification, receiptPath: path.join(tmpRepo, 'other-src.json') } }), expectRe: /sourceVerification/i },
        { name: 'sourceVerification receiptMode mismatch', mutate: (b) => ({ ...b, sourceVerification: { ...b.sourceVerification, receiptMode: 'full' } }), expectRe: /sourceVerification/i },
        { name: 'sourceVerification packageName mismatch', mutate: (b) => ({ ...b, sourceVerification: { ...b.sourceVerification, packageName: 'forged-src' } }), expectRe: /sourceVerification/i },
        { name: 'sourceVerification archiveSha256 mismatch', mutate: (b) => ({ ...b, sourceVerification: { ...b.sourceVerification, archiveSha256: '0'.repeat(64) } }), expectRe: /sourceVerification/i },
        { name: 'sourceVerification aggregateSha256 mismatch', mutate: (b) => ({ ...b, sourceVerification: { ...b.sourceVerification, aggregateSha256: '2'.repeat(64) } }), expectRe: /sourceVerification/i },
        { name: 'sourceVerification smokeIncluded mismatch', mutate: (b) => ({ ...b, sourceVerification: { ...b.sourceVerification, smokeIncluded: true } }), expectRe: /sourceVerification/i },
        {
          name: 'sourceVerification archiveVerify hash mismatch',
          mutate: (b) => ({
            ...b,
            sourceVerification: {
              ...b.sourceVerification,
              archiveVerify:
                b.sourceVerification.archiveVerify !== null
                  ? { ...b.sourceVerification.archiveVerify, archiveSha256: '3'.repeat(64) }
                  : null,
            },
          }),
          expectRe: /sourceVerification/i,
        },
        {
          name: 'sourceVerification archiveVerify bytes mismatch',
          mutate: (b) => ({
            ...b,
            sourceVerification: {
              ...b.sourceVerification,
              archiveVerify:
                b.sourceVerification.archiveVerify !== null
                  ? { ...b.sourceVerification.archiveVerify, archiveBytes: 1 }
                  : null,
            },
          }),
          expectRe: /sourceVerification/i,
        },
        {
          name: 'sourceVerification screenshots unexpectedly checked',
          mutate: (b) => ({
            ...b,
            sourceVerification: {
              ...b.sourceVerification,
              screenshots: { ...b.sourceVerification.screenshots, checked: true },
            },
          }),
          expectRe: /sourceVerification screenshots/i,
        },
        { name: 'stagedVerification in-place', mutate: (b) => ({ ...b, stagedVerification: { ...b.stagedVerification, resolutionMode: 'in-place' } }), expectRe: /stagedVerification/i },
        { name: 'stagedVerification packageName', mutate: (b) => ({ ...b, stagedVerification: { ...b.stagedVerification, packageName: 'forged' } }), expectRe: /stagedVerification/i },
        {
          name: 'stagedVerification archiveVerify archiveSha256 mismatch',
          mutate: (b) => ({
            ...b,
            stagedVerification: {
              ...b.stagedVerification,
              archiveVerify:
                b.stagedVerification.archiveVerify !== null
                  ? { ...b.stagedVerification.archiveVerify, archiveSha256: '4'.repeat(64) }
                  : null,
            },
          }),
          expectRe: /stagedVerification/i,
        },
        {
          name: 'stagedVerification archiveVerify aggregateSha256 mismatch',
          mutate: (b) => ({
            ...b,
            stagedVerification: {
              ...b.stagedVerification,
              archiveVerify:
                b.stagedVerification.archiveVerify !== null
                  ? { ...b.stagedVerification.archiveVerify, aggregateSha256: '5'.repeat(64) }
                  : null,
            },
          }),
          expectRe: /stagedVerification/i,
        },
        {
          name: 'stagedVerification archiveVerify archiveBytes mismatch',
          mutate: (b) => ({
            ...b,
            stagedVerification: {
              ...b.stagedVerification,
              archiveVerify:
                b.stagedVerification.archiveVerify !== null
                  ? { ...b.stagedVerification.archiveVerify, archiveBytes: 1 }
                  : null,
            },
          }),
          expectRe: /stagedVerification/i,
        },
        {
          name: 'stagedVerification archiveVerify fileCount mismatch',
          mutate: (b) => ({
            ...b,
            stagedVerification: {
              ...b.stagedVerification,
              archiveVerify:
                b.stagedVerification.archiveVerify !== null
                  ? { ...b.stagedVerification.archiveVerify, fileCount: 999 }
                  : null,
            },
          }),
          expectRe: /stagedVerification/i,
        },
      ];

      for (const m of mutations) {
        const mutRes = await runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            reportOut: mutReportOut,
            bundleOut: mutBundleDir,
            bundleForce: true,
            runners: {
              runPreflight: async (opts) =>
                makeStubPreflightReport(opts.outDir ?? distDir, {
                  ok: true,
                  mode: opts.mode,
                  aggregateSha256: manifest.aggregateSha256,
                  manifestSha256: manifestSha,
                }),
              bundleArtifacts: () => m.mutate(baseRep),
            },
          },
          tmpRepo,
        );
        expect(mutRes.ok, `mutation ${m.name} must fail`).toBe(false);
        expect(mutRes.bundle?.ok, `mutation ${m.name} bundle.ok must be false`).toBe(false);
        expect(
          mutRes.failureReasons.some((r) => m.expectRe.test(r)),
          `mutation ${m.name} expected ${String(m.expectRe)}, got: ${mutRes.failureReasons.join('; ')}`,
        ).toBe(true);
        const diskMut = JSON.parse(fs.readFileSync(mutReportOut, 'utf8')) as ReleaseCutReport;
        expect(diskMut.ok, `mutation ${m.name} must overwrite disk receipt to ok:false`).toBe(false);
      }

      // 5b. Non-throwing bundleReport.ok === false must fail closed and rewrite disk receipt to ok:false
      const nonThrowReportOut = path.join(tmpRepo, '.vite', 'bundle-nonthrow-receipt.json');
      const nonThrowRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: nonThrowReportOut,
          bundleOut: mutBundleDir,
          bundleForce: true,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            bundleArtifacts: () => ({
              ...baseRep,
              ok: false,
              errors: ['synthetic bundle write failed'],
            }),
          },
        },
        tmpRepo,
      );
      expect(nonThrowRes.ok).toBe(false);
      expect(nonThrowRes.bundle?.ok).toBe(false);
      expect(nonThrowRes.bundle?.errors).toContain('synthetic bundle write failed');
      expect(
        nonThrowRes.failureReasons.some((r) => /synthetic bundle write failed/i.test(r)),
      ).toBe(true);
      const nonThrowDisk = JSON.parse(
        fs.readFileSync(nonThrowReportOut, 'utf8'),
      ) as ReleaseCutReport;
      expect(nonThrowDisk.ok).toBe(false);

      // 5c. 3-screenshot smoke provenance mutations (screenshot artifacts + staged/source screenshot parity)
      const shotMutReportOut = path.join(tmpRepo, '.vite', 'shot-mut-receipt.json');
      const shotMutShotsDir = path.join(tmpRepo, '.vite', 'shot-mut-screens');
      const shotMutBundleDir = path.join(tmpRepo, '.vite', 'shot-mut-handoff');
      const makeRealShotSmoke = async (opts: PreviewSmokeRunOptions): Promise<PreviewSmokeReport> => {
        const shotsOut = opts.screenshotsDir ?? shotMutShotsDir;
        fs.mkdirSync(shotsOut, { recursive: true });
        const defs = [
          { kind: 'explore' as const, filename: 'nightcodex-explore.png', tag: 'explore' },
          { kind: 'battle' as const, filename: 'nightcodex-battle.png', tag: 'battle' },
          { kind: 'final' as const, filename: 'nightcodex-final.png', tag: 'final' },
        ];
        const writtenFiles = defs.map((d) => {
          const pngBuf = makeMinimalValidPng(1280, 720, d.tag);
          const fp = path.join(shotsOut, d.filename);
          fs.writeFileSync(fp, pngBuf);
          return {
            kind: d.kind,
            filename: d.filename,
            filePath: fp,
            sourceTag: `tag-${d.tag}`,
            bytes: pngBuf.byteLength,
          };
        });
        const archiveBytes = fs.readFileSync(opts.archivePath ?? '');
        const baseSmoke = makeStubSmokeReport(opts, true, {
          archiveSha256: sha256Hex(archiveBytes),
          aggregateSha256: manifest.aggregateSha256,
          fileCount: manifest.files.length + 1,
        });
        return {
          ...baseSmoke,
          rootPreview: {
            ...baseSmoke.rootPreview,
            screenshots: {
              passed: true,
              timestamp: '2026-12-13T00:00:00.000Z',
              outputDir: shotsOut,
              files: writtenFiles,
              errorCount: 0,
              desyncErrorCount: 0,
              failureReasons: [],
            },
          },
        };
      };
      let realShotBundleBaseline: ReleaseBundleReport | null = null;
      const shotBaseRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: shotMutReportOut,
          smoke: true,
          smokeScreenshotsDir: shotMutShotsDir,
          bundleOut: shotMutBundleDir,
          bundleForce: true,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            runSmoke: makeRealShotSmoke,
            bundleArtifacts: (opts) => {
              const rep = bundleReleaseArtifacts(opts);
              realShotBundleBaseline = rep;
              return rep;
            },
          },
        },
        tmpRepo,
      );
      expect(shotBaseRes.ok, shotBaseRes.failureReasons.join('\n')).toBe(true);
      expect(realShotBundleBaseline).not.toBeNull();
      const shotBaseRep = realShotBundleBaseline as unknown as ReleaseBundleReport;

      const withReplacedShotArtifacts = (
        b: ReleaseBundleReport,
        replacements: ReadonlyArray<{ readonly relativePath: string; readonly bytes: number; readonly sha256: string }>,
      ): ReleaseBundleReport => {
        const nonShots = b.artifacts.filter((a) => a.kind !== 'screenshot');
        const newArtifacts = [
          ...nonShots,
          ...replacements.map((r) => ({ kind: 'screenshot' as const, ...r })),
        ];
        return {
          ...b,
          artifacts: newArtifacts,
          manifestVerification: {
            ...b.manifestVerification,
            entries: newArtifacts.map((a) => ({ relativePath: a.relativePath, sha256: a.sha256 })),
          },
        };
      };

      const shotMutations: ReadonlyArray<{
        readonly name: string;
        readonly mutate: (b: ReleaseBundleReport) => ReleaseBundleReport;
        readonly expectRe: RegExp;
      }> = [
        {
          name: 'screenshot artifacts traversal screens/.. x3',
          mutate: (b) =>
            withReplacedShotArtifacts(b, [
              { relativePath: 'screens/..', bytes: 1, sha256: 'a'.repeat(64) },
              { relativePath: 'screens/..', bytes: 1, sha256: 'a'.repeat(64) },
              { relativePath: 'screens/..', bytes: 1, sha256: 'a'.repeat(64) },
            ]),
          expectRe: /artifact inventory/i,
        },
        {
          name: 'screenshot artifacts duplicate valid PNG x3',
          mutate: (b) => {
            const firstShot = b.artifacts.find((a) => a.kind === 'screenshot');
            const sample = firstShot ?? { relativePath: 'screens/nightcodex-explore.png', bytes: 100, sha256: 'b'.repeat(64) };
            return withReplacedShotArtifacts(b, [
              { relativePath: sample.relativePath, bytes: sample.bytes, sha256: sample.sha256 },
              { relativePath: sample.relativePath, bytes: sample.bytes, sha256: sample.sha256 },
              { relativePath: sample.relativePath, bytes: sample.bytes, sha256: sample.sha256 },
            ]);
          },
          expectRe: /artifact inventory/i,
        },
        {
          name: 'screenshot artifacts non-PNG / reserved / backslash names',
          mutate: (b) =>
            withReplacedShotArtifacts(b, [
              { relativePath: 'screens/CON.png', bytes: 100, sha256: 'a'.repeat(64) },
              { relativePath: 'screens/foo.txt', bytes: 100, sha256: 'b'.repeat(64) },
              { relativePath: 'screens/a\\b.png', bytes: 100, sha256: 'c'.repeat(64) },
            ]),
          expectRe: /artifact inventory/i,
        },
        {
          name: 'screenshot artifacts byte size mismatch vs smokeReport',
          mutate: (b) => {
            const shots = b.artifacts.filter((a) => a.kind === 'screenshot');
            return withReplacedShotArtifacts(
              b,
              shots.map((s, idx) => ({
                relativePath: s.relativePath,
                bytes: idx === 0 ? s.bytes + 1 : s.bytes,
                sha256: s.sha256,
              })),
            );
          },
          expectRe: /artifact inventory/i,
        },
        {
          name: 'stagedVerification screenshot filename mismatch vs smokeReport',
          mutate: (b) => ({
            ...b,
            stagedVerification: {
              ...b.stagedVerification,
              screenshots: {
                ...b.stagedVerification.screenshots,
                files: b.stagedVerification.screenshots.files.map((f, idx) =>
                  idx === 0 ? { ...f, filename: '99-forged.png' } : f,
                ),
              },
            },
          }),
          expectRe: /stagedVerification screenshots/i,
        },
        {
          name: 'stagedVerification screenshot actualBytes mismatch vs smokeReport',
          mutate: (b) => ({
            ...b,
            stagedVerification: {
              ...b.stagedVerification,
              screenshots: {
                ...b.stagedVerification.screenshots,
                files: b.stagedVerification.screenshots.files.map((f, idx) =>
                  idx === 0 ? { ...f, actualBytes: f.actualBytes + 1 } : f,
                ),
              },
            },
          }),
          expectRe: /stagedVerification screenshots/i,
        },
        {
          name: 'sourceVerification screenshot actualBytes mismatch vs smokeReport',
          mutate: (b) => ({
            ...b,
            sourceVerification: {
              ...b.sourceVerification,
              screenshots: {
                ...b.sourceVerification.screenshots,
                files: b.sourceVerification.screenshots.files.map((f, idx) =>
                  idx === 0 ? { ...f, actualBytes: f.actualBytes + 1 } : f,
                ),
              },
            },
          }),
          expectRe: /sourceVerification screenshots/i,
        },
      ];

      for (const sm of shotMutations) {
        const smRes = await runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            reportOut: shotMutReportOut,
            smoke: true,
            smokeScreenshotsDir: shotMutShotsDir,
            bundleOut: shotMutBundleDir,
            bundleForce: true,
            runners: {
              runPreflight: async (opts) =>
                makeStubPreflightReport(opts.outDir ?? distDir, {
                  ok: true,
                  mode: opts.mode,
                  aggregateSha256: manifest.aggregateSha256,
                  manifestSha256: manifestSha,
                }),
              runSmoke: makeRealShotSmoke,
              bundleArtifacts: () => sm.mutate(shotBaseRep),
            },
          },
          tmpRepo,
        );
        expect(smRes.ok, `shot mutation ${sm.name} must fail`).toBe(false);
        expect(smRes.bundle?.ok, `shot mutation ${sm.name} bundle.ok must be false`).toBe(false);
        expect(
          smRes.failureReasons.some((r) => sm.expectRe.test(r)),
          `shot mutation ${sm.name} expected ${String(sm.expectRe)}, got: ${smRes.failureReasons.join('; ')}`,
        ).toBe(true);
        const diskSm = JSON.parse(fs.readFileSync(shotMutReportOut, 'utf8')) as ReleaseCutReport;
        expect(diskSm.ok, `shot mutation ${sm.name} must overwrite disk receipt to ok:false`).toBe(false);
      }

      // 5d. Pre-bundle live artifact overlap (custom packArchive / runSmoke outputs overlapping --bundle-out)
      const liveOverlapBundle = path.join(tmpRepo, '.vite', 'live-overlap-handoff');
      const livePackReportOut = path.join(tmpRepo, '.vite', 'live-pack-overlap-receipt.json');
      const spyBundleOnLivePack = vi.fn();
      const livePackOverlapRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: livePackReportOut,
          bundleOut: liveOverlapBundle,
          bundleForce: true,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            packArchive: () => ({
              ok: true,
              mode: 'pack',
              distDir,
              archivePath: path.join(liveOverlapBundle, 'nightcodex-0.1.0.tar.gz'),
              sha256FilePath: path.join(relDir, 'nightcodex-0.1.0.tar.gz.sha256'),
              archiveBytes: 1234,
              archiveSha256: 'a'.repeat(64),
              aggregateSha256: manifest.aggregateSha256,
              packageName: manifest.packageName,
              packageVersion: manifest.packageVersion,
              fileCount: manifest.files.length + 1,
              durationMs: 1,
              errors: [],
            }),
            verifyArchive: () => ({
              ok: true,
              mode: 'verify',
              archivePath: path.join(liveOverlapBundle, 'nightcodex-0.1.0.tar.gz'),
              sha256FilePath: path.join(relDir, 'nightcodex-0.1.0.tar.gz.sha256'),
              archiveBytes: 1234,
              archiveSha256: 'a'.repeat(64),
              aggregateSha256: manifest.aggregateSha256,
              packageName: manifest.packageName,
              packageVersion: manifest.packageVersion,
              fileCount: manifest.files.length + 1,
              budgetsOk: true,
              durationMs: 1,
              errors: [],
            }),
            bundleArtifacts: spyBundleOnLivePack,
          },
        },
        tmpRepo,
      );
      expect(livePackOverlapRes.ok).toBe(false);
      expect(livePackOverlapRes.bundle).toBeNull();
      expect(spyBundleOnLivePack).not.toHaveBeenCalled();
      expect(
        livePackOverlapRes.failureReasons.some((r) => /overlapping packed archive/i.test(r)),
      ).toBe(true);
      const livePackDisk = JSON.parse(fs.readFileSync(livePackReportOut, 'utf8')) as ReleaseCutReport;
      expect(livePackDisk.ok).toBe(false);

      const liveSmokeReportOut = path.join(tmpRepo, '.vite', 'live-smoke-overlap-receipt.json');
      const spyBundleOnLiveSmoke = vi.fn();
      const liveSmokeOverlapRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: liveSmokeReportOut,
          smoke: true,
          bundleOut: liveOverlapBundle,
          bundleForce: true,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            runSmoke: async (opts) => {
              const overlapShotsOut = path.join(liveOverlapBundle, 'screens');
              fs.mkdirSync(overlapShotsOut, { recursive: true });
              const defs = [
                { kind: 'explore' as const, filename: 'nightcodex-explore.png', tag: 'explore' },
                { kind: 'battle' as const, filename: 'nightcodex-battle.png', tag: 'battle' },
                { kind: 'final' as const, filename: 'nightcodex-final.png', tag: 'final' },
              ];
              const files = defs.map((d) => {
                const buf = makeMinimalValidPng(1280, 720, d.tag);
                const fp = path.join(overlapShotsOut, d.filename);
                fs.writeFileSync(fp, buf);
                return {
                  kind: d.kind,
                  filename: d.filename,
                  filePath: fp,
                  sourceTag: `tag-${d.tag}`,
                  bytes: buf.byteLength,
                };
              });
              const archiveBytes = fs.readFileSync(opts.archivePath ?? '');
              const baseSmoke = makeStubSmokeReport(opts, true, {
                archiveSha256: sha256Hex(archiveBytes),
                aggregateSha256: manifest.aggregateSha256,
                fileCount: manifest.files.length + 1,
              });
              return {
                ...baseSmoke,
                rootPreview: {
                  ...baseSmoke.rootPreview,
                  screenshots: {
                    passed: true,
                    timestamp: '2026-12-13T00:00:00.000Z',
                    outputDir: overlapShotsOut,
                    files,
                    errorCount: 0,
                    desyncErrorCount: 0,
                    failureReasons: [],
                  },
                },
              };
            },
            bundleArtifacts: spyBundleOnLiveSmoke,
          },
        },
        tmpRepo,
      );
      expect(liveSmokeOverlapRes.ok).toBe(false);
      expect(liveSmokeOverlapRes.bundle).toBeNull();
      expect(spyBundleOnLiveSmoke).not.toHaveBeenCalled();
      expect(
        liveSmokeOverlapRes.failureReasons.some((r) => /overlapping smoke screenshots/i.test(r)),
      ).toBe(true);
      const liveSmokeDisk = JSON.parse(fs.readFileSync(liveSmokeReportOut, 'utf8')) as ReleaseCutReport;
      expect(liveSmokeDisk.ok).toBe(false);

      // 6. AbortSignal inside bundleArtifacts cleans up ephemeral temp receipt dir and rethrows
      const abortCtrl = new AbortController();
      let abortedTempReceipt: string | null = null;
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            bundleOut: path.join(tmpRepo, '.vite', 'abort-handoff'),
            runners: {
              runPreflight: async (opts) =>
                makeStubPreflightReport(opts.outDir ?? distDir, {
                  ok: true,
                  mode: opts.mode,
                  aggregateSha256: manifest.aggregateSha256,
                  manifestSha256: manifestSha,
                }),
              bundleArtifacts: (opts) => {
                abortedTempReceipt = opts.receiptPath;
                abortCtrl.abort();
                return baseRep;
              },
            },
          },
          tmpRepo,
          abortCtrl.signal,
        ),
      ).rejects.toThrow(/aborted/i);
      expect(abortedTempReceipt).not.toBeNull();
      expect(fs.existsSync(path.dirname(abortedTempReceipt ?? ''))).toBe(false);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 17b Retro Audit (Findings #2 & #4 sibling parity): validates repoRoot in parseCutCliArgs and runReleaseCut against null, hostile objects, control chars, filesystem root, and unsafe Windows paths', async () => {
    const fsRoot = path.parse(process.cwd()).root;
    const hostileA = Object.create(null) as unknown as string;
    const hostileB = { toString: null } as unknown as string;

    for (const badRoot of [
      null as unknown as string,
      hostileA,
      hostileB,
      '',
      '   ',
      'repo\nbad',
      'repo\x7fbad',
    ]) {
      expect(() => {
        try {
          parseCutCliArgs([], badRoot);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/repoRoot/i);
      await expect(runReleaseCut({ mode: 'fast' }, badRoot)).rejects.toThrow(/repoRoot/i);
    }

    expect(() => parseCutCliArgs([], fsRoot)).toThrow(/filesystem root/i);
    await expect(runReleaseCut({ mode: 'fast' }, fsRoot)).rejects.toThrow(/filesystem root/i);

    if (process.platform === 'win32') {
      for (const [badWin, expectedRe] of [
        ['\\\\attacker\\share\\repo', /UNC|device|forbidden/i],
        ['C:rel-repo', /drive-relative/i],
        ['bad*repo', /illegal Windows/i],
      ] as const) {
        expect(() => parseCutCliArgs([], badWin), `cli:${badWin}`).toThrow(expectedRe);
        await expect(runReleaseCut({ mode: 'fast' }, badWin), `run:${badWin}`).rejects.toThrow(
          expectedRe,
        );
      }
    }
  });

  it('Commit 17c Deep Spot-Check (Findings #1, #5, #6): guards non-object options in runReleaseCut, avoids 4x redundant archive gzip9 sweeps across Stages 3/6/7, includes Stages 6-7 in wallDurationMs, and validates resolved --release-dir on Windows', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c17c-');
    try {
      // Finding #1: runReleaseCut rejects non-object options with Error (never TypeError)
      for (const badOpts of [null, 'bad', 123, []] as unknown[]) {
        try {
          await runReleaseCut(badOpts as Parameters<typeof runReleaseCut>[0], tmpRepo);
          expect.unreachable('runReleaseCut should reject non-object options');
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          expect((err as Error).message).toMatch(/options/i);
        }
      }

      // Finding #6: wallDurationMs must include Stage 6 (--verify-receipt) and Stage 7 (--bundle-out)
      const distDir = path.join(tmpRepo, 'custom-dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const reportOut = path.join(tmpRepo, '.vite', 'release', 'receipt.json');
      const bundleDir = path.join(tmpRepo, '.vite', 'handoff-c17c');
      const { manifest } = writeSyntheticValidDist(distDir);
      const manifestSha = sha256Hex(fs.readFileSync(path.join(distDir, 'build-manifest.json')));

      // Finding #5: With real default pack/verifyArchive/verifyReceipt/bundleArtifacts, gzip9 verification runs once in Stage 3 (NOT 4x!)
      const gzipSpy = vi.spyOn(zlib, 'gzipSync');
      let cutRes: ReleaseCutReport;
      try {
        cutRes = await runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            reportOut,
            verifyReceipt: true,
            bundleOut: bundleDir,
            runners: {
              runPreflight: async (opts) =>
                makeStubPreflightReport(opts.outDir ?? distDir, {
                  ok: true,
                  mode: opts.mode,
                  aggregateSha256: manifest.aggregateSha256,
                  manifestSha256: manifestSha,
                }),
            },
          },
          tmpRepo,
        );
      } finally {
        gzipSpy.mockRestore();
      }
      expect(cutRes.ok, cutRes.failureReasons.join('\n')).toBe(true);
      expect(cutRes.receiptVerification?.ok).toBe(true);
      expect(cutRes.bundle?.ok).toBe(true);

      // pack runs 1x per payload file + 1x full archive gzip; Stage 3 verify runs 1x per payload file;
      // Stages 6, 7a, 7b reuse Stage 3 verified archive provenance -> total gzipSync calls = 2 * payloadFiles + 1 (NOT 5 * payloadFiles + 1!)
      const payloadFiles = manifest.files.length;
      expect(
        gzipSpy.mock.calls.length,
        `Expected at most ${2 * payloadFiles + 2} gzipSync calls (pack + 1x Stage 3 verify), got ${gzipSpy.mock.calls.length}`,
      ).toBeLessThanOrEqual(2 * payloadFiles + 2);

      // wallDurationMs must cover Stages 6 + 7! Verify explicitly with a 25ms busy-wait inside bundleArtifacts
      const timedBundleDir = path.join(tmpRepo, '.vite', 'handoff-c17c-timed');
      const timedReportOut = path.join(tmpRepo, '.vite', 'release', 'receipt-timed.json');
      const timedRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: timedReportOut,
          verifyReceipt: true,
          bundleOut: timedBundleDir,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
            bundleArtifacts: (opts) => {
              const waitUntil = performance.now() + 25;
              while (performance.now() < waitUntil) {
                // deterministic >=25ms Stage 7 duration
              }
              return bundleReleaseArtifacts(opts);
            },
          },
        },
        tmpRepo,
      );
      expect(timedRes.ok, timedRes.failureReasons.join('\n')).toBe(true);
      expect(timedRes.bundle).not.toBeNull();
      expect(timedRes.wallDurationMs).toBeGreaterThanOrEqual(
        (timedRes.receiptVerification?.durationMs ?? 0) + (timedRes.bundle?.durationMs ?? 0),
      );

      // Finding #6 (R1 P2): parseCutCliArgs validates post-resolve --release-dir / --release-dir= on Windows
      if (process.platform === 'win32') {
        const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue('\\\\attacker\\share');
        try {
          expect(() => parseCutCliArgs(['--release-dir', 'rel'], tmpRepo)).toThrow(
            /Refusing --release-dir.*UNC|device|forbidden/i,
          );
          expect(() => parseCutCliArgs(['--release-dir=rel'], tmpRepo)).toThrow(
            /Refusing --release-dir.*UNC|device|forbidden/i,
          );
        } finally {
          cwdSpy.mockRestore();
        }
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 17d Audit (F4): runReleaseCut rejects non-plain options.runners without TypeError', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c17d-');
    try {
      for (const badRunners of [null, 'bad', 123, []]) {
        await expect(
          (async () => {
            try {
              await runReleaseCut(
                {
                  mode: 'fast',
                  runners: badRunners as unknown as ReleaseCutRunners,
                },
                tmpRepo,
              );
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid runners option/i);
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 18: runReleaseCut supports direct handoff bundle-dir as --diff-base (even nested inside --release-dir), enforces symmetric overlap guards before Stage 1, and updates formatCutUsage', async () => {
    expect(formatCutUsage()).toMatch(/--diff-base.*handoff bundle dir/i);

    const tmpRepo = makeTempDir('nightcodex-cut-c18-');
    try {
      const distDir = path.join(tmpRepo, 'custom-dist');
      const relDirV1 = path.join(tmpRepo, '.vite', 'release-v1');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const handoffV1 = path.join(relDir, 'handoff-v0.1.0');
      const { manifest } = writeSyntheticValidDist(distDir);
      const manifestSha = sha256Hex(fs.readFileSync(path.join(distDir, 'build-manifest.json')));

      // Cut #1: create a real portable handoff bundle located inside Cut #2's relDir
      const cut1 = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDirV1,
          bundleOut: handoffV1,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
          },
        },
        tmpRepo,
      );
      expect(cut1.ok, cut1.failureReasons.join('\n')).toBe(true);
      expect(verifyReleaseBundle({ bundleDir: handoffV1 }).ok).toBe(true);

      // Cut #2: use handoffV1 (inside relDir!) directly as --diff-base and emit a new handoffV2
      const handoffV2 = path.join(tmpRepo, '.vite', 'handoff-v0.1.0-next');
      const cut2 = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          diffBase: handoffV1,
          failOnBudget: true,
          maxJsRawDeltaKb: 0,
          maxJsGzipDeltaKb: 0,
          bundleOut: handoffV2,
          runners: {
            runPreflight: async (opts) =>
              makeStubPreflightReport(opts.outDir ?? distDir, {
                ok: true,
                mode: opts.mode,
                aggregateSha256: manifest.aggregateSha256,
                manifestSha256: manifestSha,
              }),
          },
        },
        tmpRepo,
      );
      expect(cut2.ok, cut2.failureReasons.join('\n')).toBe(true);
      expect(cut2.diff).not.toBeNull();
      expect(cut2.diff?.base.inputKind).toBe('bundle-dir');
      expect(cut2.diff?.head.inputKind).toBe('tar-gz');
      expect(cut2.diff?.totalsDiff.jsRawBytes.deltaBytes).toBe(0);
      expect(verifySha256SumsManifest(handoffV1).ok).toBe(true);
      expect(verifyReleaseBundle({ bundleDir: handoffV2 }).ok).toBe(true);

      // Symmetric overlap guards BEFORE Stage 1 preflight:
      const preflightSpy = vi.fn(async (opts: { readonly outDir?: string; readonly mode: 'fast' | 'full' }) =>
        makeStubPreflightReport(opts.outDir ?? distDir, {
          ok: true,
          mode: opts.mode,
          aggregateSha256: manifest.aggregateSha256,
          manifestSha256: manifestSha,
        }),
      );
      for (const [label, overlapOpts, expectedRe] of [
        [
          'diffBase === releaseDir',
          { mode: 'fast' as const, outDir: distDir, releaseDir: handoffV1, diffBase: handoffV1 },
          /Refusing --diff-base.*--release-dir/i,
        ],
        [
          'out inside diffBase',
          {
            mode: 'fast' as const,
            outDir: distDir,
            outFile: path.join(handoffV1, 'head.tar.gz'),
            diffBase: handoffV1,
          },
          /Refusing --diff-base.*--out/i,
        ],
        [
          'reportOut inside diffBase',
          {
            mode: 'fast' as const,
            outDir: distDir,
            releaseDir: path.join(tmpRepo, '.vite', 'rel-alt'),
            reportOut: path.join(handoffV1, 'receipt.json'),
            diffBase: handoffV1,
          },
          /Refusing .*--report-out.*--diff-base/i,
        ],
        [
          'smokeScreenshotsDir inside diffBase',
          {
            mode: 'fast' as const,
            outDir: distDir,
            releaseDir: path.join(tmpRepo, '.vite', 'rel-alt'),
            smoke: true,
            smokeScreenshotsDir: path.join(handoffV1, 'screens'),
            diffBase: handoffV1,
          },
          /Refusing --smoke-screenshots-dir.*--diff-base/i,
        ],
        [
          'bundleOut overlaps diffBase',
          {
            mode: 'fast' as const,
            outDir: distDir,
            releaseDir: path.join(tmpRepo, '.vite', 'rel-alt'),
            bundleOut: handoffV1,
            diffBase: handoffV1,
          },
          /Refusing --bundle-out.*overlapping --diff-base/i,
        ],
      ] as const) {
        preflightSpy.mockClear();
        await expect(
          runReleaseCut({ ...overlapOpts, runners: { runPreflight: preflightSpy } }, tmpRepo),
          label,
        ).rejects.toThrow(expectedRe);
        expect(preflightSpy, `${label} must fail BEFORE Stage 1 preflight`).not.toHaveBeenCalled();
      }

      // Commit 18 R1 Audit (P2 #4): Stage 0 predicted-archive symmetric pathsOverlap (regular file & nested subpath under predictedDefaultArchive)
      const pkgRepo = path.join(tmpRepo, 'pkg-repo');
      const pkgRelDir = path.join(pkgRepo, '.vite', 'release');
      fs.mkdirSync(pkgRelDir, { recursive: true });
      fs.writeFileSync(
        path.join(pkgRepo, 'package.json'),
        `${JSON.stringify({ name: 'nightcodex', version: '0.1.0' }, null, 2)}\n`,
        'utf8',
      );
      const predictedArchivePath = path.join(pkgRelDir, 'nightcodex-0.1.0.tar.gz');
      const nestedUnderPredicted = path.join(predictedArchivePath, 'nested-base');
      preflightSpy.mockClear();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: 'dist',
            releaseDir: pkgRelDir,
            diffBase: nestedUnderPredicted,
            runners: {
              runPreflight: preflightSpy,
              runDiff: () => {
                throw new Error('should not reach diff');
              },
            },
          },
          pkgRepo,
        ),
        'Stage 0 diffBase nested inside predictedDefaultArchive',
      ).rejects.toThrow(/Refusing --diff-base.*expected archive output/i);
      expect(preflightSpy, 'Stage 0 predicted-archive overlap must fail BEFORE Stage 1 preflight').not.toHaveBeenCalled();

      // Commit 18 R1 Audit (P2 #4): Stage 2 post-preflight expected-archive symmetric pathsOverlap (no package.json in repoRoot)
      const noPkgRepo = path.join(tmpRepo, 'no-pkg-stage2');
      const noPkgRelDir = path.join(noPkgRepo, '.vite', 'release');
      fs.mkdirSync(noPkgRelDir, { recursive: true });
      const nestedUnderExpected = path.join(noPkgRelDir, 'custompkg-9.9.9.tar.gz', 'nested-base');
      const stage2Overlap = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'dist',
          releaseDir: noPkgRelDir,
          diffBase: nestedUnderExpected,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!, {
                packageName: 'custompkg',
                packageVersion: '9.9.9',
              });
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            runDiff: () => {
              throw new Error('should not reach diff');
            },
          },
        },
        noPkgRepo,
      );
      expect(stage2Overlap.ok).toBe(false);
      expect(stage2Overlap.steps.find((s) => s.id === 'pack')?.status).toBe('failed');
      expect(stage2Overlap.failureReasons[0]).toMatch(/Refusing to overwrite --diff-base/i);
      expect(fs.existsSync(path.join(noPkgRelDir, 'custompkg-9.9.9.tar.gz'))).toBe(false);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 18b Recent Core Audit (F4): runReleaseCut rejects non-boolean flags and symlink-ancestor --diff-base upfront BEFORE Stage 1 preflight', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c18b-f4-');
    try {
      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const baseManifest = path.join(tmpRepo, 'base-manifest.json');
      fs.mkdirSync(tmpRepo, { recursive: true });
      fs.writeFileSync(baseManifest, '{}\n', 'utf8');

      const preflightSpy = vi.fn(async (opts: { readonly outDir?: string; readonly mode: 'fast' | 'full' }) =>
        makeStubPreflightReport(opts.outDir ?? distDir, { ok: true, mode: opts.mode }),
      );

      // 1. Non-boolean flags must fail closed BEFORE Stage 1 preflight (never coerced via truthiness!)
      for (const [label, badOpts, expectedRe] of [
        [
          'failOnBudget="false"',
          { mode: 'fast' as const, outDir: distDir, releaseDir: relDir, diffBase: baseManifest, failOnBudget: 'false' as unknown as boolean },
          /Invalid --fail-on-budget.*expected boolean/i,
        ],
        [
          'smoke="false"',
          { mode: 'fast' as const, outDir: distDir, releaseDir: relDir, smoke: 'false' as unknown as boolean },
          /Invalid --smoke.*expected boolean/i,
        ],
        [
          'skipDevParity="false"',
          { mode: 'fast' as const, outDir: distDir, releaseDir: relDir, smoke: true, skipDevParity: 'false' as unknown as boolean },
          /Invalid --skip-dev-parity.*expected boolean/i,
        ],
        [
          'verifyReceipt="false"',
          { mode: 'fast' as const, outDir: distDir, releaseDir: relDir, reportOut: path.join(relDir, 'receipt.json'), verifyReceipt: 'false' as unknown as boolean },
          /Invalid --verify-receipt.*expected boolean/i,
        ],
      ] as const) {
        preflightSpy.mockClear();
        await expect(
          (async () => {
            try {
              await runReleaseCut({ ...badOpts, runners: { runPreflight: preflightSpy } }, tmpRepo);
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
          label,
        ).rejects.toThrow(expectedRe);
        expect(preflightSpy, `${label} must fail BEFORE Stage 1 preflight`).not.toHaveBeenCalled();
      }

      // 2. --diff-base behind live or dangling symlink/junction ancestor must fail BEFORE Stage 1 preflight without lstatSync on descendants
      const realHost = path.join(tmpRepo, 'real-base-host');
      fs.mkdirSync(realHost, { recursive: true });
      fs.writeFileSync(path.join(realHost, 'base.json'), '{}\n', 'utf8');
      const linkedHost = path.join(tmpRepo, 'linked-base-host');
      fs.symlinkSync(realHost, linkedHost, dirLinkType);

      preflightSpy.mockClear();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            diffBase: path.join(linkedHost, 'base.json'),
            runners: { runPreflight: preflightSpy },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/forbidden symbolic link\/junction ancestor|forbidden symlink ancestor/i);
      expect(preflightSpy, 'live symlink-ancestor diffBase must fail BEFORE Stage 1 preflight').not.toHaveBeenCalled();

      const victim = path.join(tmpRepo, 'dangling-victim');
      fs.mkdirSync(victim, { recursive: true });
      const danglingHost = path.join(tmpRepo, 'dangling-base-host');
      fs.symlinkSync(victim, danglingHost, dirLinkType);
      fs.rmSync(victim, { recursive: true, force: true });

      const lstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        preflightSpy.mockClear();
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: distDir,
              releaseDir: relDir,
              diffBase: path.join(danglingHost, 'nested-dir', 'base.json'),
              runners: { runPreflight: preflightSpy },
            },
            tmpRepo,
          ),
        ).rejects.toThrow(/forbidden symbolic link\/junction ancestor|forbidden symlink ancestor/i);
        expect(preflightSpy).not.toHaveBeenCalled();
        expect(lstatSpy.mock.calls.some((args) => String(args[0]).includes('nested-dir'))).toBe(false);
      } finally {
        lstatSpy.mockRestore();
      }

      // Commit 18c Post-C18b Audit (F4): symlink-ancestor --diff-base MUST also be rejected upfront even when runners.runDiff wrapper is injected!
      const injectedDiffSpy = vi.fn(() => {
        throw new Error('should not run diff');
      });
      const lstatSpyWrapped = vi.spyOn(fs, 'lstatSync');
      try {
        preflightSpy.mockClear();
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: distDir,
              releaseDir: relDir,
              diffBase: path.join(danglingHost, 'wrapped-nested-dir', 'base.json'),
              runners: { runPreflight: preflightSpy, runDiff: injectedDiffSpy },
            },
            tmpRepo,
          ),
        ).rejects.toThrow(/forbidden symbolic link\/junction ancestor|forbidden symlink ancestor/i);
        expect(preflightSpy).not.toHaveBeenCalled();
        expect(injectedDiffSpy).not.toHaveBeenCalled();
        expect(lstatSpyWrapped.mock.calls.some((args) => String(args[0]).includes('wrapped-nested-dir'))).toBe(false);
      } finally {
        lstatSpyWrapped.mockRestore();
      }

      preflightSpy.mockClear();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            diffBase: path.join(linkedHost, 'base.json'),
            runners: { runPreflight: preflightSpy, runDiff: injectedDiffSpy },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/forbidden symbolic link\/junction ancestor|forbidden symlink ancestor/i);
      expect(preflightSpy).not.toHaveBeenCalled();
      expect(injectedDiffSpy).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 18d Fresh Seams Audit (F3): runReleaseCut rejects malformed AbortSignal upfront before Stage 1 preflight', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c18d-');
    try {
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, 'release');
      const preflightSpy = vi.fn(() => {
        throw new Error('preflight must not run on invalid signal');
      });
      const badSignals: unknown[] = [
        null,
        {},
        'bad',
        { aborted: false },
        { aborted: false, addEventListener() {} },
        { aborted: 'false', addEventListener() {}, removeEventListener() {} },
      ];
      for (const badSig of badSignals) {
        preflightSpy.mockClear();
        await expect(
          (async () => {
            try {
              await runReleaseCut(
                {
                  mode: 'fast',
                  outDir: distDir,
                  releaseDir: relDir,
                  runners: { runPreflight: preflightSpy },
                },
                tmpRepo,
                badSig as unknown as AbortSignal,
              );
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid signal.*AbortSignal/i);
        expect(preflightSpy).not.toHaveBeenCalled();
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 19b (F2/F3): parseCutCliArgs validates argv strictly and deriveExpectedArchivePathFromJsonMeta avoids raw fs.readFileSync', async () => {
    // F2: malformed argv must throw clean Error (never silently return defaults or throw TypeError)
    const sparse: unknown[] = new Array(2);
    sparse[1] = '--json';
    const badArgvs: unknown[] = [
      {},
      null,
      undefined,
      '--json',
      [123],
      [null],
      [{ toString: null }],
      sparse,
    ];
    for (const badArgv of badArgvs) {
      expect(() => {
        try {
          parseCutCliArgs(badArgv as unknown as readonly string[], REPO_ROOT);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid CLI argument/i);
    }

    // F3: deriveExpectedArchivePathFromPackageJson in runReleaseCut must use O_NOFOLLOW bounded openSync (zero raw fs.readFileSync on package.json)
    const tmpRepo = makeTempDir('nightcodex-cut-c19b-');
    try {
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, 'release');
      const pkgPath = path.join(tmpRepo, 'package.json');
      fs.writeFileSync(
        pkgPath,
        JSON.stringify({ name: 'nightcodex-c19b', version: '0.2.0' }),
        'utf8',
      );
      const readFileSpy = vi.spyOn(fs, 'readFileSync');
      try {
        // Predicted default archive is <relDir>/nightcodex-c19b-0.2.0.tar.gz; passing it as diffBase
        // proves deriveExpectedArchivePathFromPackageJson parsed package.json via O_NOFOLLOW openSync
        // (zero raw fs.readFileSync) AND detected the self-clobber collision upfront!
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: distDir,
              releaseDir: relDir,
              diffBase: path.join(relDir, 'nightcodex-c19b-0.2.0.tar.gz'),
              runners: {
                runPreflight: () => {
                  throw new Error('preflight should not run when diffBase collides with predicted archive');
                },
              },
            },
            tmpRepo,
          ),
        ).rejects.toThrow(/predicted|diff-base|clobber|overlap|collide/i);
        expect(readFileSpy).not.toHaveBeenCalled();
      } finally {
        readFileSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 19e (F2): runReleaseCut snapshots options & runners once (zero TypeError, zero policy downgrade, zero preVerifiedArchive stub trust)', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c19e-');
    try {
      // F2a: flipping options.outDir & options.runners & options.verifyReceipt must be read once upfront (zero raw TypeError, zero policy downgrade)
      let outDirReads = 0;
      let runnersReads = 0;
      let verifyReceiptReads = 0;
      await expect(
        (async () => {
          try {
            await runReleaseCut(
              {
                mode: 'fast',
                get outDir(): string {
                  outDirReads += 1;
                  return outDirReads === 1 ? 'dist-ok' : (123 as unknown as string);
                },
                get runners(): ReleaseCutRunners {
                  runnersReads += 1;
                  return runnersReads === 1 ? {} : (null as unknown as ReleaseCutRunners);
                },
                get verifyReceipt(): boolean {
                  verifyReceiptReads += 1;
                  return verifyReceiptReads === 1 ? true : false;
                },
              },
              tmpRepo,
            );
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        })(),
      ).rejects.toThrow(/--verify-receipt requires --report-out/i);
      expect(outDirReads).toBe(1);
      expect(runnersReads).toBe(1);
      expect(verifyReceiptReads).toBe(1);

      // F2b: flipping runners.verifyArchive getter (stub on read 1, undefined on read 2) must be snapshotted once so stub never promotes into preVerifiedArchive!
      // Omit runners.verifyReceipt so real verifyReleaseReceipt executes against the bogus archive on disk (proving stub is NOT trusted via preVerifiedArchive).
      let verifyArchGetterReads = 0;
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, 'release');
      const reportOut = path.join(tmpRepo, 'reports', 'receipt.json');
      const bogusArchivePayload = 'not-a-real-archive';
      const actualBogusSha = crypto.createHash('sha256').update(bogusArchivePayload, 'utf8').digest('hex');
      const validAggSha = 'b'.repeat(64);
      const fakeArchivePath = path.join(relDir, 'nightcodex-0.1.0.tar.gz');
      const fakeShaPath = `${fakeArchivePath}.sha256`;
      fs.mkdirSync(relDir, { recursive: true });
      fs.writeFileSync(fakeArchivePath, bogusArchivePayload, 'utf8');
      fs.writeFileSync(fakeShaPath, `${actualBogusSha}  nightcodex-0.1.0.tar.gz\n`, 'utf8');

      const runnersWithFlippingVerify: ReleaseCutRunners = {
        runPreflight: async () => ({
          ok: true,
          mode: 'fast',
          repoRoot: tmpRepo,
          outDir: distDir,
          wallDurationMs: 1,
          steps: [],
          buildSummary: {
            ok: true,
            reproducible: true,
            budgetsOk: true,
            aggregateSha256: validAggSha,
            manifestSha256: validAggSha,
          },
          failureReasons: [],
        }),
        packArchive: () => ({
          ok: true,
          mode: 'pack',
          distDir,
          archivePath: fakeArchivePath,
          sha256FilePath: fakeShaPath,
          packageName: 'nightcodex',
          packageVersion: '0.1.0',
          fileCount: 16,
          archiveBytes: bogusArchivePayload.length,
          archiveSha256: actualBogusSha,
          aggregateSha256: validAggSha,
          durationMs: 1,
          errors: [],
        }),
        get verifyArchive() {
          verifyArchGetterReads += 1;
          if (verifyArchGetterReads === 1) {
            return () => ({
              ok: true,
              mode: 'verify' as const,
              archivePath: fakeArchivePath,
              sha256FilePath: fakeShaPath,
              archiveBytes: bogusArchivePayload.length,
              archiveSha256: actualBogusSha,
              packageName: 'nightcodex',
              packageVersion: '0.1.0',
              fileCount: 16,
              aggregateSha256: validAggSha,
              budgetsOk: true,
              durationMs: 1,
              errors: [],
            });
          }
          return undefined;
        },
      };

      const res = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut,
          verifyReceipt: true,
          runners: runnersWithFlippingVerify,
        },
        tmpRepo,
      );
      expect(res.ok).toBe(false);
      expect(verifyArchGetterReads).toBe(1);
      expect(res.receiptVerification).not.toBeNull();
      expect(res.receiptVerification?.ok).toBe(false);
      expect(
        res.receiptVerification?.errors.some((e) => /gzip|archive|decompress|magic|header|tar/i.test(e)),
        res.receiptVerification?.errors.join('\n'),
      ).toBe(true);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 19g (F4/F5): value-aware wantsJson for --diff-base --json and hardened formatCutHumanReport', () => {
    const cliProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/cut.ts', '--diff-base', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    );
    expect(cliProc.status).toBe(1);
    expect(cliProc.stdout.trim()).toBe('');
    expect(cliProc.stderr).toMatch(/Error:/);

    for (const bad of [null, undefined, 'bad', {}] as unknown[]) {
      expect(() => {
        try {
          formatCutHumanReport(bad as ReleaseCutReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release cut report/i);
    }
  });

  it('Commit 21b (F2): formatCutHumanReport strictly validates nested smoke, receiptVerification, and bundle boolean fields', () => {
    const validBase = {
      ok: true,
      mode: 'full',
      wallDurationMs: 10,
      outDir: '/dist',
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      archivePath: null,
      sha256FilePath: null,
      archiveSha256: null,
      aggregateSha256: null,
      reportOutPath: null,
      bundleOut: null,
      steps: [],
      diff: null,
      smoke: {
        ok: true,
        devParitySkipped: false,
        devParity: { ok: true },
        options: { port: 16796, floors: 1, subpath: '/s/', screenshotsDir: null },
        rootPreview: { screenshots: { passed: true, files: [], outputDir: '/s' } },
      },
      receiptVerification: {
        ok: true,
        durationMs: 2,
        resolutionMode: 'in-place',
        screenshots: { checked: true, ok: true, files: [] },
      },
      bundle: {
        ok: true,
        durationMs: 3,
        artifactCount: 4,
        screenshotCount: 0,
        sha256SumsSha256: 'a'.repeat(64),
        outDir: '/b',
      },
      failureReasons: [],
    };
    const badCases = [
      { report: { ...validBase, smoke: { ...validBase.smoke, ok: 'true' } }, pattern: /smoke\.ok.*boolean/i },
      {
        report: { ...validBase, smoke: { ...validBase.smoke, devParitySkipped: 'false' } },
        pattern: /smoke\.devParitySkipped.*boolean/i,
      },
      {
        report: { ...validBase, smoke: { ...validBase.smoke, devParity: { ok: 'true' } } },
        pattern: /smoke\.devParity\.ok.*boolean/i,
      },
      {
        report: {
          ...validBase,
          smoke: {
            ...validBase.smoke,
            rootPreview: { screenshots: { passed: 'true', files: [], outputDir: '/s' } },
          },
        },
        pattern: /smoke\.rootPreview\.screenshots\.passed.*boolean/i,
      },
      {
        report: {
          ...validBase,
          receiptVerification: { ...validBase.receiptVerification, ok: 'true' },
        },
        pattern: /receiptVerification\.ok.*boolean/i,
      },
      {
        report: {
          ...validBase,
          receiptVerification: {
            ...validBase.receiptVerification,
            screenshots: { checked: 'true', ok: true, files: [] },
          },
        },
        pattern: /receiptVerification\.screenshots\.checked.*boolean/i,
      },
      {
        report: {
          ...validBase,
          receiptVerification: {
            ...validBase.receiptVerification,
            screenshots: { checked: true, ok: 'true', files: [] },
          },
        },
        pattern: /receiptVerification\.screenshots\.ok.*boolean/i,
      },
      {
        report: { ...validBase, bundle: { ...validBase.bundle, ok: 'true' } },
        pattern: /bundle\.ok.*boolean/i,
      },
    ];
    for (const c of badCases) {
      expect(() => {
        try {
          formatCutHumanReport(c.report as unknown as ReleaseCutReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(c.pattern);
    }
  });

  it('Commit 21c (F1/F4): runReleaseCut rejects explicit null mode/testWorkers/smoke options upfront and survives revoked Proxy without TypeError', async () => {
    const ac = new AbortController();
    ac.abort();
    for (const tc of [
      { opts: { mode: null }, pattern: /Invalid cut mode "null"/i },
      { opts: { testWorkers: null }, pattern: /Invalid testWorkers "null"/i },
      { opts: { smokePort: null }, pattern: /Invalid --smoke-port="null"/i },
      { opts: { smokeSeed: null }, pattern: /Invalid --smoke-seed="null"/i },
      { opts: { smokeFloors: null }, pattern: /Invalid --smoke-floors="null"/i },
      { opts: { smokeSubpath: null }, pattern: /Invalid --smoke-subpath="null"/i },
    ]) {
      await expect(
        runReleaseCut(
          tc.opts as unknown as Parameters<typeof runReleaseCut>[0],
          REPO_ROOT,
          ac.signal,
        ),
      ).rejects.toThrow(tc.pattern);
    }

    const rev = Proxy.revocable({}, {});
    rev.revoke();
    await expect(
      runReleaseCut(rev.proxy as unknown as Parameters<typeof runReleaseCut>[0], REPO_ROOT),
    ).rejects.toThrow(/Invalid cut options.*expected plain object/i);
  });
});

describe('Commit 20: --summary-out & formatCutMarkdownReport', () => {
  const makeMinimalCutReport = (
    overrides?: Partial<ReleaseCutReport>,
  ): ReleaseCutReport => ({
    ok: true,
    mode: 'fast',
    repoRoot: '/secret/host/repo',
    outDir: '/secret/host/repo/dist',
    releaseDir: '/secret/host/repo/.vite/release',
    outFile: null,
    reportOutPath: '/secret/host/repo/.vite/release/receipt.json',
    summaryOutPath: '/secret/host/repo/.vite/release/cut-summary.md',
    bundleOut: '/secret/host/repo/.vite/release/handoff',
    archivePath: '/secret/host/repo/.vite/release/nightcodex-0.1.0.tar.gz',
    sha256FilePath: '/secret/host/repo/.vite/release/nightcodex-0.1.0.tar.gz.sha256',
    archiveSha256: 'a'.repeat(64),
    aggregateSha256: 'b'.repeat(64),
    packageName: 'nightcodex',
    packageVersion: '0.1.0',
    wallDurationMs: 420.5,
    steps: [
      {
        id: 'preflight',
        label: 'Release preflight',
        status: 'passed',
        ok: true,
        durationMs: 300.1,
        summary: 'PASS (9/9 checks)',
        errors: [],
      },
      {
        id: 'pack',
        label: 'Pack',
        status: 'passed',
        ok: true,
        durationMs: 80.2,
        summary: 'PASS (nightcodex-0.1.0.tar.gz)',
        errors: [],
      },
      {
        id: 'verify-archive',
        label: 'Verify',
        status: 'passed',
        ok: true,
        durationMs: 40.2,
        summary: 'PASS (16 files)',
        errors: [],
      },
      {
        id: 'diff',
        label: 'Diff',
        status: 'skipped',
        ok: true,
        durationMs: 0,
        summary: 'SKIPPED (--diff-base not provided)',
        errors: [],
      },
      {
        id: 'smoke',
        label: 'Smoke',
        status: 'skipped',
        ok: true,
        durationMs: 0,
        summary: 'SKIPPED (--smoke not enabled)',
        errors: [],
      },
    ],
    preflight: null,
    pack: null,
    verifyArchive: null,
    diff: null,
    smoke: null,
    receiptVerification: null,
    bundle: null,
    failureReasons: [],
    ...overrides,
  });

  // Test 1: CLI parsing for --summary-out / --summary-out= (positive + exhaustive negative matrix)
  it('1. parseCutCliArgs parses standalone --summary-out / --summary-out= and rejects duplicates, dir paths, non-.md, reserved names, controls, and Windows prefixes', () => {
    // Standalone relative path resolves against process.cwd()
    const parsedSpace = parseCutCliArgs(['--summary-out', 'reports/cut-summary.md'], REPO_ROOT);
    expect(parsedSpace.summaryOut).toBe(path.resolve(process.cwd(), 'reports/cut-summary.md'));
    expect(parsedSpace.reportOut).toBeNull();

    const parsedEq = parseCutCliArgs(['--summary-out=reports/CUT.MD'], REPO_ROOT);
    expect(parsedEq.summaryOut).toBe(path.resolve(process.cwd(), 'reports/CUT.MD'));

    // Duplicates (both orderings)
    expect(() =>
      parseCutCliArgs(['--summary-out', 'a.md', '--summary-out=b.md'], REPO_ROOT),
    ).toThrow(/Duplicate --summary-out/i);
    expect(() =>
      parseCutCliArgs(['--summary-out=a.md', '--summary-out', 'b.md'], REPO_ROOT),
    ).toThrow(/Duplicate --summary-out/i);

    // Missing / empty / whitespace / leading dash / ASCII control chars
    for (const badArgs of [
      ['--summary-out'],
      ['--summary-out', ''],
      ['--summary-out', '   '],
      ['--summary-out', '--json'],
      ['--summary-out', ' --json'],
      ['--summary-out='],
      ['--summary-out=   '],
      ['--summary-out=--json'],
      ['--summary-out= --json'],
      ['--summary-out', 'bad\0.md'],
      ['--summary-out=bad\n.md'],
      ['--summary-out=bad\x7f.md'],
    ]) {
      expect(() => parseCutCliArgs(badArgs, REPO_ROOT), badArgs.join(' ')).toThrow(
        /Option --summary-out requires a non-empty valid path/i,
      );
    }

    // Directory-like raw paths
    for (const dirPath of ['out/', 'out\\', '.', '..', 'out/.', 'out/..', 'out/   ']) {
      expect(() => parseCutCliArgs(['--summary-out', dirPath], REPO_ROOT), dirPath).toThrow(
        /must target a "\.md" file, not a directory/i,
      );
      expect(() => parseCutCliArgs([`--summary-out=${dirPath}`], REPO_ROOT), `=${dirPath}`).toThrow(
        /must target a "\.md" file, not a directory/i,
      );
    }

    // Non-.md, empty stem, trailing dot, illegal chars, Windows reserved basenames (all platforms!)
    for (const badName of [
      'summary.txt',
      'summary.json',
      '.md',
      '   .md',
      'summary.md.',
      'summary.md ',
      'bad|name.md',
      'bad:name.md',
      'bad*name.md',
      'CON.md',
      'NUL.md',
      'PRN.md',
      'AUX.md',
      'COM\u00b9.md',
      'LPT\u00b2.md',
      'CON .md',
      'CONIN$.md',
      'CONOUT$.md',
    ]) {
      expect(() => parseCutCliArgs(['--summary-out', badName], REPO_ROOT), badName).toThrow(
        /Invalid release summary filename/i,
      );
    }

    // Windows UNC/device/drive-relative prefix MUST fail BEFORE filename check
    if (process.platform === 'win32') {
      expect(() =>
        parseCutCliArgs(['--summary-out', '\\\\attacker\\share\\not-markdown.txt'], REPO_ROOT),
      ).toThrow(/Windows device, NT, extended-length, and UNC/i);
      expect(() =>
        parseCutCliArgs(['--summary-out=//attacker/share/not-markdown.txt'], REPO_ROOT),
      ).toThrow(/Windows device, NT, extended-length, and UNC/i);
      expect(() => parseCutCliArgs(['--summary-out=\\\\?\\C:\\summary.md'], REPO_ROOT)).toThrow(
        /Windows device, NT, extended-length, and UNC/i,
      );
      expect(() => parseCutCliArgs(['--summary-out', 'C:not-markdown.txt'], REPO_ROOT)).toThrow(
        /Windows drive-relative paths are forbidden/i,
      );
      expect(() => parseCutCliArgs(['--summary-out=CON\\summary.md'], REPO_ROOT)).toThrow(
        /Windows reserved device name/i,
      );
    }
  });

  // Test 2: formatCutUsage & formatCutHumanReport with/without summaryOutPath
  it('2. formatCutUsage documents --summary-out and formatCutHumanReport renders Summary line only when non-nullish', () => {
    const usage = formatCutUsage();
    expect(usage).toContain('--summary-out <file.md>');

    const withoutSummary = makeMinimalCutReport();
    const { summaryOutPath: _omitted, ...noSummaryKey } = withoutSummary;
    void _omitted;
    expect(formatCutHumanReport(noSummaryKey)).not.toContain('Summary    :');
    expect(formatCutHumanReport({ ...noSummaryKey, summaryOutPath: null })).not.toContain(
      'Summary    :',
    );

    const withSummary = formatCutHumanReport(withoutSummary);
    expect(withSummary).toContain('Summary    : /secret/host/repo/.vite/release/cut-summary.md');

    // Hostile non-string summaryOutPath never throws TypeError
    const hostileSummary = formatCutHumanReport({
      ...noSummaryKey,
      summaryOutPath: Object.create(null) as unknown as string,
    });
    expect(hostileSummary).toContain('Summary    : [Object]');
  });

  // Test 3: formatCutMarkdownReport PASS minimal + full (diff + smoke + verifyReceipt + bundle), path redaction, heading demotion
  it('3. formatCutMarkdownReport produces deterministic LF-only GFM, redacts host paths by default, and demotes embedded diff headings to ###..######', () => {
    const tmpRoot = makeTempDir('nightcodex-cut-c20-md-');
    try {
      const baseDist = path.join(tmpRoot, 'base-dist');
      const headDist = path.join(tmpRoot, 'head-dist');
      const baseBuild = writeSyntheticValidDist(baseDist, { packageVersion: '0.1.0' });
      const headBuild = writeSyntheticValidDist(headDist, {
        packageVersion: '0.2.0',
        extraSimCoreBytes: 4096,
      });
      const diffReport: ReleaseDiffReport = diffReleaseManifests(
        baseBuild.manifest,
        headBuild.manifest,
        {
          thresholds: { failOnBudget: true, maxJsRawDeltaKb: 20, maxJsGzipDeltaKb: 10 },
          baseMeta: { inputPath: '/secret/base/archive.tar.gz', inputKind: 'tar-gz' },
          headMeta: { inputPath: '/secret/head/archive.tar.gz', inputKind: 'tar-gz' },
        },
      );

      const smoke = makeStubSmokeReport(
        {
          port: 16796,
          seed: 42,
          floors: 5,
          subpath: '/nightcodex/v0.2.0/',
          screenshotsDir: '/secret/host/screens',
          skipDevParity: false,
          archivePath: '/secret/host/repo/.vite/release/nightcodex-0.2.0.tar.gz',
          sha256FilePath: '/secret/host/repo/.vite/release/nightcodex-0.2.0.tar.gz.sha256',
        },
        true,
      );
      const smokeWithShots: PreviewSmokeReport = {
        ...smoke,
        devParity: {
          ok: true,
          url: 'http://127.0.0.1:16796/',
          playthrough: smoke.rootPreview.playthrough,
          parityVsRootPreview: { passed: true, diffs: [] },
          parityVsSubpath: { passed: true, diffs: [] },
          destroyLifecycle: {
            passed: true,
            url: 'http://127.0.0.1:16796/',
            mounted: true,
            canvasNonBlankBeforeDestroy: true,
            stageShellPresentAfterDestroy: false,
            canvasCountAfterDestroy: 0,
            testRootChildCountAfterDestroy: 0,
            errors: [],
            failureReasons: [],
          },
          failureReasons: [],
        },
        rootPreview: {
          ...smoke.rootPreview,
          screenshots: {
            passed: true,
            timestamp: '20261220-000000',
            outputDir: '/secret/host/screens',
            files: [
              {
                kind: 'explore',
                filename: 'prod-explore-20261220-000000.png',
                filePath: '/secret/host/screens/prod-explore-20261220-000000.png',
                sourceTag: 'explore',
                bytes: 25_000,
              },
              {
                kind: 'battle',
                filename: 'prod-battle-20261220-000000.png',
                filePath: '/secret/host/screens/prod-battle-20261220-000000.png',
                sourceTag: 'battle',
                bytes: 28_000,
              },
              {
                kind: 'final',
                filename: 'prod-final-20261220-000000.png',
                filePath: '/secret/host/screens/prod-final-20261220-000000.png',
                sourceTag: 'final',
                bytes: 31_000,
              },
            ],
            errorCount: 0,
            desyncErrorCount: 0,
            failureReasons: [],
          },
        },
      };

      const fullReport = makeMinimalCutReport({
        packageVersion: '0.2.0',
        diff: diffReport,
        smoke: smokeWithShots,
        receiptVerification: {
          ok: true,
          resolutionMode: 'in-place',
          receiptPath: '/secret/host/repo/.vite/release/receipt.json',
          bundleDir: null,
          receiptMode: 'fast',
          packageName: 'nightcodex',
          packageVersion: '0.2.0',
          archivePath: '/secret/host/repo/.vite/release/nightcodex-0.2.0.tar.gz',
          sha256FilePath: '/secret/host/repo/.vite/release/nightcodex-0.2.0.tar.gz.sha256',
          archiveSha256: 'a'.repeat(64),
          aggregateSha256: 'b'.repeat(64),
          archiveVerify: null,
          smokeIncluded: true,
          screenshots: {
            checked: true,
            required: true,
            ok: true,
            resolvedDir: '/secret/host/screens',
            files: [],
            errors: [],
          },
          checks: [],
          durationMs: 11.25,
          errors: [],
        },
        bundle: {
          ok: true,
          outDir: '/secret/host/repo/.vite/release/handoff',
          receiptPath: '/secret/host/repo/.vite/release/handoff/receipt.json',
          archivePath: '/secret/host/repo/.vite/release/handoff/nightcodex-0.2.0.tar.gz',
          sha256FilePath: '/secret/host/repo/.vite/release/handoff/nightcodex-0.2.0.tar.gz.sha256',
          releaseNotesPath: '/secret/host/repo/.vite/release/handoff/RELEASE_NOTES.md',
          sha256SumsPath: '/secret/host/repo/.vite/release/handoff/SHA256SUMS',
          screensDir: '/secret/host/repo/.vite/release/handoff/screens',
          packageName: 'nightcodex',
          packageVersion: '0.2.0',
          receiptMode: 'fast',
          archiveSha256: 'a'.repeat(64),
          aggregateSha256: 'b'.repeat(64),
          archiveBytes: 123_456,
          archiveFileCount: 16,
          budgetsOk: true,
          smokeIncluded: true,
          screenshotCount: 3,
          sha256SumsSha256: 'c'.repeat(64),
          artifactCount: 7,
          verifiedManifestFileCount: 7,
          artifacts: [],
          durationMs: 34.5,
          errors: [],
        },
      });

      const md1 = formatCutMarkdownReport(fullReport);
      const md2 = formatCutMarkdownReport(fullReport);
      expect(md1).toBe(md2);
      expect(md1).not.toContain('\r');

      // Default includePaths=false MUST NOT leak ANY host path
      expect(md1).not.toContain('/secret/host/');
      expect(md1).not.toContain('/secret/base/');
      expect(md1).not.toContain('/secret/head/');

      // Top-level structure + sections
      expect(md1).toContain('# Nightcodex Release Cut — PASS');
      expect(md1).toContain('## Pipeline Stages');
      expect(md1).toContain('## Size & Budget Diff');
      expect(md1).toContain('## Live Preview Smoke');
      expect(md1).toContain('## Receipt Verification');
      expect(md1).toContain('## Release Handoff Bundle');
      expect(md1).not.toContain('## Failures');

      // Embedded diff headings MUST be demoted to ###..###### (ZERO # or ## inside diff section!)
      const diffStart = md1.indexOf('## Size & Budget Diff');
      const smokeStart = md1.indexOf('## Live Preview Smoke');
      expect(diffStart).toBeGreaterThan(0);
      expect(smokeStart).toBeGreaterThan(diffStart);
      const diffSlice = md1.slice(diffStart + '## Size & Budget Diff'.length, smokeStart);
      expect(diffSlice).toContain('### Nightcodex Release Size & Budget Diff — PASS');
      expect(diffSlice).toContain('#### Totals & Budget Headroom');
      expect(diffSlice).toContain('#### JS Chunks');
      expect(diffSlice).toContain('#### Head Budgets & Gates');
      const diffHeadings = diffSlice
        .split('\n')
        .filter((line) => /^#{1,6}[ \t]+/.test(line));
      expect(diffHeadings.length).toBeGreaterThanOrEqual(4);
      for (const h of diffHeadings) {
        expect(h, `Embedded diff heading must be ###..######: ${h}`).toMatch(/^#{3,6}[ \t]+/);
      }

      // Default includeUnchangedDiffChunks=false omits unchanged chunks (e.g. vendor-phaser), keeps sim-core
      expect(diffSlice).toContain('`sim-core`');
      expect(diffSlice).not.toContain('`vendor-phaser`');
      expect(diffSlice).toMatch(/unchanged chunk\(s\) omitted/i);

      // includePaths=true reveals host paths cleanly
      const mdWithPaths = formatCutMarkdownReport(fullReport, { includePaths: true });
      expect(mdWithPaths).toContain('/secret/host/repo/dist');
      expect(mdWithPaths).toContain('/secret/host/repo/.vite/release/receipt.json');
      expect(mdWithPaths).toContain('/secret/host/repo/.vite/release/cut-summary.md');
      expect(mdWithPaths).toContain('/secret/host/screens');
      expect(mdWithPaths).toContain('/secret/host/repo/.vite/release/handoff');
      expect(mdWithPaths).toContain('/secret/base/archive.tar.gz');
      expect(mdWithPaths).toContain('/secret/head/archive.tar.gz');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  // Test 4: formatCutMarkdownReport option toggles + invalid options rejection
  it('4. formatCutMarkdownReport enforces includeUnchangedDiffChunks, includeNonJsDiff, maxErrorItems bounds, and rejects invalid options cleanly', () => {
    const tmpRoot = makeTempDir('nightcodex-cut-c20-opts-');
    try {
      const baseDist = path.join(tmpRoot, 'b');
      const headDist = path.join(tmpRoot, 'h');
      const baseBuild = writeSyntheticValidDist(baseDist, { packageVersion: '0.1.0' });
      const headBuild = writeSyntheticValidDist(headDist, {
        packageVersion: '0.1.1',
        extraSimCoreBytes: 2048,
      });
      const diffReport = diffReleaseManifests(baseBuild.manifest, headBuild.manifest);

      const failReport = makeMinimalCutReport({
        ok: false,
        diff: diffReport,
        steps: [
          {
            id: 'preflight',
            label: 'Preflight',
            status: 'failed',
            ok: false,
            durationMs: 12.3,
            summary: 'FAIL (5 failure(s))',
            errors: ['err-1', 'err-2', 'err-3', 'err-4', 'err-5'],
          },
        ],
        failureReasons: ['f-1', 'f-2', 'f-3', 'f-4'],
      });

      const md = formatCutMarkdownReport(failReport, {
        includeUnchangedDiffChunks: true,
        includeNonJsDiff: false,
        maxErrorItems: 2,
      });
      expect(md).toContain('`vendor-phaser`');
      expect(md).not.toContain('#### Non-JS Artifacts');
      expect(md).toContain('err-1');
      expect(md).toContain('err-2');
      expect(md).not.toContain('err-3');
      expect(md).toContain('+3 more error(s) omitted');
      expect(md).toContain('f-1');
      expect(md).toContain('f-2');
      expect(md).not.toContain('f-3');
      expect(md).toContain('+2 more failure(s) omitted');

      // Invalid options must throw clean Error (zero TypeError)
      for (const [badOpts, pattern] of [
        [null, /Invalid formatCutMarkdownReport options/i],
        ['bad', /Invalid formatCutMarkdownReport options/i],
        [[], /Invalid formatCutMarkdownReport options/i],
        [{ includePaths: 'true' }, /Invalid includePaths.*expected boolean/i],
        [{ includeUnchangedDiffChunks: 1 }, /Invalid includeUnchangedDiffChunks.*expected boolean/i],
        [{ includeNonJsDiff: 'false' }, /Invalid includeNonJsDiff.*expected boolean/i],
        [{ maxErrorItems: 0 }, /Invalid maxErrorItems.*\[1, 1000\]/i],
        [{ maxErrorItems: -5 }, /Invalid maxErrorItems.*\[1, 1000\]/i],
        [{ maxErrorItems: 1001 }, /Invalid maxErrorItems.*\[1, 1000\]/i],
        [{ maxErrorItems: 2.5 }, /Invalid maxErrorItems.*\[1, 1000\]/i],
        [{ maxErrorItems: Number.NaN }, /Invalid maxErrorItems.*\[1, 1000\]/i],
        [{ maxErrorItems: '20' }, /Invalid maxErrorItems.*\[1, 1000\]/i],
        [{ maxErrorItems: Object.create(null) }, /Invalid maxErrorItems.*\[1, 1000\]/i],
        [{ maxErrorItems: { toString: null } }, /Invalid maxErrorItems.*\[1, 1000\]/i],
      ] as const) {
        expect(() => {
          try {
            formatCutMarkdownReport(failReport, badOpts as unknown as FormatCutMarkdownOptions);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(pattern);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  // Test 5: GFM/HTML/BiDi/C1 escaping, zero empty `` spans, -0/NaN/Infinity, linear O(N) ReDoS safety
  it('5. formatCutMarkdownReport escapes GFM/HTML/BiDi/C1 cleanly, prevents backslash-pipe bypasses, avoids -0.00 and empty ``, and scales linearly on 40k backslashes', () => {
    const backslashRun = `${'\\'.repeat(40_000)}x`;
    const hostileReport = makeMinimalCutReport({
      ok: false,
      packageName: 'evil|pkg`name<script>\u202e\u0085\r\n',
      packageVersion: '1.0\u2066',
      archiveSha256: '\u202e',
      aggregateSha256: '\u009b',
      wallDurationMs: -0.004,
      steps: [
        {
          id: 'a\\|b\\\\|c|d' as unknown as ReleaseCutReport['steps'][number]['id'],
          label: 'Evil',
          status: 'failed',
          ok: false,
          durationMs: -0.04,
          summary: 'click \\[here\\](https://evil.test) | `code` <img onerror=1>\u202e\r\nline2',
          errors: ['err <script>alert(1)</script> \\| pipe \u061c\u200f\nnext'],
        },
        {
          id: '\u202e' as unknown as ReleaseCutReport['steps'][number]['id'],
          label: 'BiDiOnly',
          status: 'passed',
          ok: true,
          durationMs: Number.NaN,
          summary: '\u202e',
          errors: [],
        },
        {
          id: backslashRun as unknown as ReleaseCutReport['steps'][number]['id'],
          label: 'ReDoS',
          status: 'passed',
          ok: true,
          durationMs: Number.POSITIVE_INFINITY,
          summary: 'ok',
          errors: [],
        },
      ],
      failureReasons: ['[x](https://evil.test) | `tick` <svg/onload=1> \u202e\r\ninjected'],
    });

    const start = performance.now();
    const md = formatCutMarkdownReport(hostileReport);
    const elapsedMs = performance.now() - start;

    expect(
      elapsedMs,
      `formatCutMarkdownReport took ${elapsedMs.toFixed(1)}ms (expected <150ms)`,
    ).toBeLessThan(150);
    expect(md).not.toContain('\r');
    expect(md).not.toContain('\u202e');
    expect(md).not.toContain('\u2066');
    expect(md).not.toContain('\u061c');
    expect(md).not.toContain('\u200f');
    expect(md).not.toContain('\u0085');
    expect(md).not.toContain('\u009b');
    expect(md).not.toContain('<script>');
    expect(md).not.toContain('<img ');
    expect(md).not.toContain('<svg');
    expect(md).not.toContain('-0.00');
    expect(md).not.toContain('-0.0 ms');
    expect(md).not.toContain('``');
    expect(md).toContain('`0.00 ms`');
    expect(md).toContain('| `a\\\\\\|b\\\\\\\\\\|c\\|d` | FAIL | 0.0 ms |');
    expect(md).toContain(`| \`${backslashRun}\` | PASS | n/a |`);
    expect(md).toContain('| n/a | PASS | n/a | - |');
    expect(md).toContain('click \\\\\\[here\\\\\\](https://evil.test)');
  });

  // Test 6: Single-read getter snapshots, strict booleans, dense arrays, hostile objects, and 200k-step iterative stress
  it('6. formatCutMarkdownReport enforces single-read getter snapshots, strict booleans, dense arrays, hostile inputs, and 200k iterative steps without RangeError', () => {
    const stubSmoke = makeStubSmokeReport(
      {
        port: 16796,
        seed: 42,
        floors: 1,
        subpath: '/s/',
        screenshotsDir: null,
        skipDevParity: false,
      },
      true,
    );
    const base = makeMinimalCutReport({
      smoke: {
        ...stubSmoke,
        devParity: {
          ok: true,
          url: 'http://127.0.0.1:16796/',
          playthrough: stubSmoke.rootPreview.playthrough,
          parityVsRootPreview: { passed: true, diffs: [] },
          parityVsSubpath: { passed: true, diffs: [] },
          destroyLifecycle: {
            passed: true,
            url: 'http://127.0.0.1:16796/',
            mounted: true,
            canvasNonBlankBeforeDestroy: true,
            stageShellPresentAfterDestroy: false,
            canvasCountAfterDestroy: 0,
            testRootChildCountAfterDestroy: 0,
            errors: [],
            failureReasons: [],
          },
          failureReasons: [],
        },
        rootPreview: {
          ...stubSmoke.rootPreview,
          screenshots: {
            passed: true,
            timestamp: '20261220-000000',
            outputDir: '/s',
            files: [],
            errorCount: 0,
            desyncErrorCount: 0,
            failureReasons: [],
          },
        },
      },
      receiptVerification: {
        ok: true,
        resolutionMode: 'in-place',
        receiptPath: '/r.json',
        bundleDir: null,
        receiptMode: 'fast',
        packageName: 'nightcodex',
        packageVersion: '0.1.0',
        archivePath: null,
        sha256FilePath: null,
        archiveSha256: null,
        aggregateSha256: null,
        archiveVerify: null,
        smokeIncluded: true,
        screenshots: {
          checked: true,
          required: false,
          ok: true,
          resolvedDir: null,
          files: [],
          errors: [],
        },
        checks: [],
        durationMs: 2,
        errors: [],
      },
      bundle: {
        ok: true,
        outDir: '/b',
        receiptPath: '/b/receipt.json',
        archivePath: '/b/a.tar.gz',
        sha256FilePath: '/b/a.tar.gz.sha256',
        releaseNotesPath: '/b/RELEASE_NOTES.md',
        sha256SumsPath: '/b/SHA256SUMS',
        screensDir: null,
        packageName: 'nightcodex',
        packageVersion: '0.1.0',
        receiptMode: 'fast',
        archiveSha256: 'a'.repeat(64),
        aggregateSha256: 'b'.repeat(64),
        archiveBytes: 100,
        archiveFileCount: 16,
        budgetsOk: true,
        smokeIncluded: true,
        screenshotCount: 0,
        sha256SumsSha256: 'c'.repeat(64),
        artifactCount: 4,
        verifiedManifestFileCount: 4,
        artifacts: [],
        durationMs: 3,
        errors: [],
      },
    });

    // 6a. Flipping getters read strictly once
    const once = <T>(val: T): PropertyDescriptor => {
      let reads = 0;
      return {
        enumerable: true,
        configurable: true,
        get(): unknown {
          reads += 1;
          return reads === 1 ? val : null;
        },
      };
    };
    const flippingReport: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(base)) {
      Object.defineProperty(flippingReport, k, once(v));
    }
    const flippingOpts: Record<string, unknown> = {};
    Object.defineProperty(flippingOpts, 'includePaths', once(false));
    Object.defineProperty(flippingOpts, 'includeUnchangedDiffChunks', once(false));
    Object.defineProperty(flippingOpts, 'includeNonJsDiff', once(true));
    Object.defineProperty(flippingOpts, 'maxErrorItems', once(20));

    expect(
      formatCutMarkdownReport(
        flippingReport as unknown as ReleaseCutReport,
        flippingOpts as unknown as FormatCutMarkdownOptions,
      ),
    ).toBe(formatCutMarkdownReport(base));

    // 6b. Non-plain report / hostile objects / non-boolean fields / sparse holes -> clean Error (never TypeError)
    const sparseSteps: unknown[] = new Array(2);
    sparseSteps[1] = base.steps[0];
    const sparseFailures: unknown[] = new Array(2);
    sparseFailures[1] = 'boom';

    for (const [bad, pattern] of [
      [null, /Invalid release cut report/i],
      [undefined, /Invalid release cut report/i],
      ['bad', /Invalid release cut report/i],
      [[], /Invalid release cut report/i],
      [Object.create(null), /Invalid release cut report\.ok/i],
      [{ toString: null }, /Invalid release cut report\.ok/i],
      [{ ...base, ok: 'true' }, /report\.ok.*expected boolean/i],
      [{ ...base, steps: sparseSteps }, /steps\[0\].*sparse array hole/i],
      [{ ...base, steps: [{ ...base.steps[0]!, ok: 'true' }] }, /steps\[0\]\.ok.*expected boolean/i],
      [{ ...base, failureReasons: sparseFailures }, /failureReasons\[0\].*sparse array hole/i],
      [{ ...base, smoke: { ...base.smoke!, ok: 'true' } }, /smoke\.ok.*expected boolean/i],
      [
        { ...base, smoke: { ...base.smoke!, devParitySkipped: 'false' } },
        /smoke\.devParitySkipped.*expected boolean/i,
      ],
      [
        {
          ...base,
          smoke: { ...base.smoke!, devParity: { ...base.smoke!.devParity!, ok: 'true' } },
        },
        /smoke\.devParity\.ok.*expected boolean/i,
      ],
      [
        {
          ...base,
          smoke: {
            ...base.smoke!,
            rootPreview: {
              ...base.smoke!.rootPreview,
              screenshots: { ...base.smoke!.rootPreview.screenshots!, passed: 'true' },
            },
          },
        },
        /smoke\.rootPreview\.screenshots\.passed.*expected boolean/i,
      ],
      [
        { ...base, receiptVerification: { ...base.receiptVerification!, ok: 'true' } },
        /receiptVerification\.ok.*expected boolean/i,
      ],
      [
        {
          ...base,
          receiptVerification: {
            ...base.receiptVerification!,
            screenshots: { ...base.receiptVerification!.screenshots, checked: 'true' },
          },
        },
        /receiptVerification\.screenshots\.checked.*expected boolean/i,
      ],
      [
        {
          ...base,
          receiptVerification: {
            ...base.receiptVerification!,
            screenshots: { ...base.receiptVerification!.screenshots, ok: 'true' },
          },
        },
        /receiptVerification\.screenshots\.ok.*expected boolean/i,
      ],
      [{ ...base, bundle: { ...base.bundle!, ok: 'true' } }, /bundle\.ok.*expected boolean/i],
      [
        { ...base, bundle: { ...base.bundle!, budgetsOk: 'true' } },
        /bundle\.budgetsOk.*expected boolean/i,
      ],
      [
        { ...base, bundle: { ...base.bundle!, smokeIncluded: 'false' } },
        /bundle\.smokeIncluded.*expected boolean/i,
      ],
    ] as const) {
      expect(() => {
        try {
          formatCutMarkdownReport(bad as unknown as ReleaseCutReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(pattern);
    }

    // 6c. 200,000 steps iterative stress test (zero RangeError!)
    const stepTemplate = base.steps[0]!;
    const hugeSteps = new Array<ReleaseCutReport['steps'][number]>(200_000);
    for (let i = 0; i < 200_000; i += 1) {
      hugeSteps[i] = stepTemplate;
    }
    const hugeMd = formatCutMarkdownReport({ ...base, steps: hugeSteps });
    expect(hugeMd).toContain('# Nightcodex Release Cut — PASS');
    expect(hugeMd.split('\n').length).toBeGreaterThan(200_000);
  });

  // Test 7: runReleaseCut backward-compatibility (omits summaryOutPath when unused) + PASS standalone + sibling inside releaseDir
  it('7. runReleaseCut omits summaryOutPath when unused, resolves relative summaryOut against repoRoot, allows sibling in --release-dir, and leaves zero temp files', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c20-pass-');
    try {
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const receiptPath = path.join(relDir, 'receipt.json');

      const runners: ReleaseCutRunners = {
        runPreflight: async ({ outDir }) => {
          const built = writeSyntheticValidDist(outDir!);
          return makeStubPreflightReport(outDir!, {
            ok: true,
            aggregateSha256: built.manifest.aggregateSha256,
          });
        },
      };

      // 7a. Without summaryOut: key MUST be omitted (byte-identical JSON receipt)
      const noSummaryReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: receiptPath,
          runners,
        },
        tmpRepo,
      );
      expect(noSummaryReport.ok).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(noSummaryReport, 'summaryOutPath')).toBe(false);
      const parsedNoSummary = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<
        string,
        unknown
      >;
      expect(Object.prototype.hasOwnProperty.call(parsedNoSummary, 'summaryOutPath')).toBe(false);

      // 7b. With relative programmatic summaryOut inside --release-dir (sibling to archive): resolves against tmpRepo!
      const withSummaryReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          summaryOut: '.vite/release/cut-summary.md',
          runners,
        },
        tmpRepo,
      );
      expect(withSummaryReport.ok).toBe(true);
      const expectedSummary = path.join(relDir, 'cut-summary.md');
      expect(withSummaryReport.summaryOutPath?.toLowerCase()).toBe(expectedSummary.toLowerCase());
      const stat = fs.lstatSync(expectedSummary);
      expect(stat.isSymbolicLink()).toBe(false);
      expect(stat.isFile()).toBe(true);
      const mdOnDisk = fs.readFileSync(expectedSummary, 'utf8');
      expect(mdOnDisk).toContain('# Nightcodex Release Cut — PASS');
      expect(mdOnDisk).toContain('`nightcodex@0.1.0`');
      expect(mdOnDisk.endsWith('\n')).toBe(true);
      expect(mdOnDisk).not.toContain('\r');
      expect(mdOnDisk).not.toContain(tmpRepo);

      // Zero leaked temp files
      const leftoverTemps = fs
        .readdirSync(relDir)
        .filter((name) => name.startsWith('.tmp-cut-summary-'));
      expect(leftoverTemps).toEqual([]);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  // Test 8: Stage 8 unconditional write on ALL FAIL paths (preflight FAIL, verify-receipt FAIL, bundle FAIL)
  it('8. runReleaseCut writes --summary-out unconditionally on preflight FAIL, verify-receipt FAIL, and bundle FAIL', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c20-fail-');
    try {
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');

      // 8a. Stage 1 preflight FAIL
      const summaryPreflightFail = path.join(tmpRepo, 'summaries', 'preflight-fail.md');
      const resPreflight = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          summaryOut: summaryPreflightFail,
          runners: {
            runPreflight: async ({ outDir }) =>
              makeStubPreflightReport(outDir!, {
                ok: false,
                failureReasons: ['[typecheck] FAIL: TS2322'],
              }),
          },
        },
        tmpRepo,
      );
      expect(resPreflight.ok).toBe(false);
      expect(resPreflight.summaryOutPath?.toLowerCase()).toBe(summaryPreflightFail.toLowerCase());
      const mdPreflight = fs.readFileSync(summaryPreflightFail, 'utf8');
      expect(mdPreflight).toContain('# Nightcodex Release Cut — FAIL');
      expect(mdPreflight).toContain('| `preflight` | FAIL |');
      expect(mdPreflight).toContain('## Failures');
      expect(mdPreflight).toContain('TS2322');

      // 8b. Stage 6b verify-receipt FAIL
      const summaryRvFail = path.join(tmpRepo, 'summaries', 'rv-fail.md');
      const receiptPath = path.join(tmpRepo, 'reports', 'rv-receipt.json');
      const resRv = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: receiptPath,
          verifyReceipt: true,
          summaryOut: summaryRvFail,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            verifyReceipt: () => ({
              ok: false,
              resolutionMode: 'in-place',
              receiptPath,
              bundleDir: null,
              receiptMode: 'fast',
              packageName: 'nightcodex',
              packageVersion: '0.1.0',
              archivePath: null,
              sha256FilePath: null,
              archiveSha256: null,
              aggregateSha256: null,
              archiveVerify: null,
              smokeIncluded: false,
              screenshots: {
                checked: false,
                required: false,
                ok: true,
                resolvedDir: null,
                files: [],
                errors: [],
              },
              checks: [],
              durationMs: 4.5,
              errors: ['Simulated receipt tamper detected'],
            }),
          },
        },
        tmpRepo,
      );
      expect(resRv.ok).toBe(false);
      expect(resRv.summaryOutPath?.toLowerCase()).toBe(summaryRvFail.toLowerCase());
      const mdRv = fs.readFileSync(summaryRvFail, 'utf8');
      expect(mdRv).toContain('# Nightcodex Release Cut — FAIL');
      expect(mdRv).toContain('## Receipt Verification');
      expect(mdRv).toContain('Simulated receipt tamper detected');

      // 8c. Stage 7 bundle FAIL
      const summaryBundleFail = path.join(tmpRepo, 'summaries', 'bundle-fail.md');
      const bundleDir = path.join(tmpRepo, 'handoff-fail');
      const resBundle = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          bundleOut: bundleDir,
          summaryOut: summaryBundleFail,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            bundleArtifacts: () => {
              throw new Error('Simulated bundle staging error');
            },
          },
        },
        tmpRepo,
      );
      expect(resBundle.ok).toBe(false);
      expect(resBundle.summaryOutPath?.toLowerCase()).toBe(summaryBundleFail.toLowerCase());
      const mdBundle = fs.readFileSync(summaryBundleFail, 'utf8');
      expect(mdBundle).toContain('# Nightcodex Release Cut — FAIL');
      expect(mdBundle).toContain('Simulated bundle staging error');
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  // Test 9: Stage 0 security guards (protected dirs, symlink/dir targets, top-down live & dangling symlink ancestors, single-read getter)
  it('9. runReleaseCut rejects unsafe --summary-out targets and top-down live/dangling symlink ancestors upfront BEFORE Stage 1 preflight', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c20-sec-');
    try {
      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const preflightSpy = vi.fn(async () => makeStubPreflightReport(distDir, { ok: true }));

      // 9a. Invalid types, protected repo paths, non-.md, reserved names
      for (const [label, badSummary, pattern] of [
        ['non-string', 123 as unknown as string, /Option --summary-out requires/i],
        ['empty', '   ', /Option --summary-out requires/i],
        ['control char', 'reports/bad\n.md', /Option --summary-out requires/i],
        ['dir path', 'reports/', /must target a "\.md" file/i],
        ['non-.md', 'reports/cut.txt', /Invalid release summary filename/i],
        ['reserved CON.md', 'reports/CON.md', /Invalid release summary filename/i],
        ['protected src/', 'src/summary.md', /Refusing unsafe outDir/i],
        ['protected tests/', 'tests/summary.md', /Refusing unsafe outDir/i],
        ['protected docs/', 'docs/summary.md', /Refusing unsafe outDir/i],
        ['protected .git/', '.git/summary.md', /Refusing unsafe outDir/i],
      ] as const) {
        preflightSpy.mockClear();
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: distDir,
              releaseDir: relDir,
              summaryOut: badSummary,
              runners: { runPreflight: preflightSpy },
            },
            tmpRepo,
          ),
          label,
        ).rejects.toThrow(pattern);
        expect(preflightSpy, `${label} must reject before Stage 1`).not.toHaveBeenCalled();
      }

      // 9b. Existing directory named summary.md -> rejected upfront
      const existingDirTarget = path.join(tmpRepo, 'reports', 'summary.md');
      fs.mkdirSync(existingDirTarget, { recursive: true });
      preflightSpy.mockClear();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            summaryOut: existingDirTarget,
            runners: { runPreflight: preflightSpy },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/directory or non-regular file/i);
      expect(preflightSpy).not.toHaveBeenCalled();

      // 9c. Live & dangling symlink/junction ancestors -> rejected strictly top-down without lstatSync on descendants!
      const realHost = path.join(tmpRepo, 'real-summary-host');
      fs.mkdirSync(realHost, { recursive: true });
      const liveLink = path.join(tmpRepo, 'linked-summary-host');
      fs.symlinkSync(realHost, liveLink, dirLinkType);

      preflightSpy.mockClear();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            summaryOut: path.join(liveLink, 'cut.md'),
            runners: { runPreflight: preflightSpy },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/forbidden symbolic link\/junction ancestor/i);
      expect(preflightSpy).not.toHaveBeenCalled();

      const victim = path.join(tmpRepo, 'dangling-summary-victim');
      fs.mkdirSync(victim, { recursive: true });
      const danglingLink = path.join(tmpRepo, 'dangling-summary-host');
      fs.symlinkSync(victim, danglingLink, dirLinkType);
      fs.rmSync(victim, { recursive: true, force: true });

      const lstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        preflightSpy.mockClear();
        await expect(
          runReleaseCut(
            {
              mode: 'fast',
              outDir: distDir,
              releaseDir: relDir,
              summaryOut: path.join(danglingLink, 'nested-hidden-dir', 'cut.md'),
              runners: { runPreflight: preflightSpy },
            },
            tmpRepo,
          ),
        ).rejects.toThrow(/forbidden symbolic link\/junction ancestor/i);
        expect(preflightSpy).not.toHaveBeenCalled();
        expect(
          lstatSpy.mock.calls.some((args) => String(args[0]).includes('nested-hidden-dir')),
          'top-down check must never lstatSync descendants behind a symlink ancestor',
        ).toBe(false);
      } finally {
        lstatSpy.mockRestore();
      }

      // 9d. Flipping options.summaryOut getter read strictly once
      let summaryOutReads = 0;
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            get summaryOut(): string {
              summaryOutReads += 1;
              return summaryOutReads === 1 ? 'reports/invalid.txt' : 'reports/valid.md';
            },
            runners: { runPreflight: preflightSpy },
          },
          tmpRepo,
        ),
      ).rejects.toThrow(/Invalid release summary filename/i);
      expect(summaryOutReads).toBe(1);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  // Test 10: Stage 0 full bidirectional overlap matrix across all 8 other paths
  it('10. runReleaseCut rejects all bidirectional --summary-out path overlaps upfront BEFORE Stage 1 preflight', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c20-overlap-');
    try {
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const diffBaseDir = path.join(tmpRepo, 'baseline');
      const shotsDir = path.join(tmpRepo, 'screens');
      const reportPath = path.join(tmpRepo, 'reports', 'receipt.json');
      const bundleDir = path.join(tmpRepo, 'handoff');
      const outArchive = path.join(tmpRepo, 'explicit', 'app.tar.gz');
      // Parent directory (`summaries/`) is inside tmpRepo & non-protected, so assertSafeOutDir passes
      // and the bidirectional overlap matrix is exercised directly!
      const summarySub = path.join(tmpRepo, 'summaries', 's.md');

      fs.writeFileSync(
        path.join(tmpRepo, 'package.json'),
        `${JSON.stringify({ name: 'nightcodex', version: '0.1.0' }, null, 2)}\n`,
        'utf8',
      );
      fs.mkdirSync(diffBaseDir, { recursive: true });
      const predictedArchive = path.join(relDir, 'nightcodex-0.1.0.tar.gz');

      const preflightSpy = vi.fn(async () => makeStubPreflightReport(distDir, { ok: true }));
      const stubRunDiff = (): ReleaseDiffReport => {
        throw new Error('diff must not run on Stage 0 overlap');
      };

      const cases: readonly (readonly [string, Parameters<typeof runReleaseCut>[0], RegExp])[] = [
        [
          'summaryOut inside outDir',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, summaryOut: path.join(distDir, 's.md') },
          /Refusing release summary --summary-out.*overlapping build --out-dir/i,
        ],
        [
          'outDir inside summaryOut',
          { mode: 'fast', outDir: path.join(summarySub, 'dist'), releaseDir: relDir, summaryOut: summarySub },
          /Refusing release summary --summary-out.*overlapping build --out-dir/i,
        ],
        [
          'summaryOut inside outFile',
          { mode: 'fast', outDir: distDir, outFile: outArchive, summaryOut: path.join(outArchive, 's.md') },
          /Refusing release summary --summary-out.*overlapping archive output --out/i,
        ],
        [
          'summaryOut inside outFile.sha256',
          { mode: 'fast', outDir: distDir, outFile: outArchive, summaryOut: path.join(`${outArchive}.sha256`, 's.md') },
          /Refusing release summary --summary-out.*overlapping archive output --out/i,
        ],
        [
          'outFile inside summaryOut',
          { mode: 'fast', outDir: distDir, outFile: path.join(summarySub, 'app.tar.gz'), summaryOut: summarySub },
          /Refusing release summary --summary-out.*overlapping archive output --out/i,
        ],
        [
          'releaseDir inside summaryOut',
          { mode: 'fast', outDir: distDir, releaseDir: path.join(summarySub, 'rel'), summaryOut: summarySub },
          /Refusing release summary --summary-out.*overlapping archive output --release-dir/i,
        ],
        [
          'summaryOut inside predictedDefaultArchive',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, summaryOut: path.join(predictedArchive, 's.md') },
          /Refusing release summary --summary-out.*overlapping expected archive output/i,
        ],
        [
          'summaryOut inside predictedDefaultArchive.sha256',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, summaryOut: path.join(`${predictedArchive}.sha256`, 's.md') },
          /Refusing release summary --summary-out.*overlapping expected archive output/i,
        ],
        [
          'summaryOut inside diffBase',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, diffBase: diffBaseDir, summaryOut: path.join(diffBaseDir, 's.md') },
          /Refusing release summary --summary-out.*overlapping --diff-base/i,
        ],
        [
          'diffBase inside summaryOut',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, diffBase: path.join(summarySub, 'base'), summaryOut: summarySub },
          /Refusing release summary --summary-out.*overlapping --diff-base/i,
        ],
        [
          'summaryOut inside smokeScreenshotsDir',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, smoke: true, smokeScreenshotsDir: shotsDir, summaryOut: path.join(shotsDir, 's.md') },
          /Refusing release summary --summary-out.*overlapping --smoke-screenshots-dir/i,
        ],
        [
          'smokeScreenshotsDir inside summaryOut',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, smoke: true, smokeScreenshotsDir: path.join(summarySub, 'screens'), summaryOut: summarySub },
          /Refusing release summary --summary-out.*overlapping --smoke-screenshots-dir/i,
        ],
        [
          'summaryOut inside reportOut',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, reportOut: reportPath, summaryOut: path.join(reportPath, 's.md') },
          /Refusing release summary --summary-out.*overlapping release report --report-out/i,
        ],
        [
          'reportOut inside summaryOut',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, reportOut: path.join(summarySub, 'receipt.json'), summaryOut: summarySub },
          /Refusing release summary --summary-out.*overlapping release report --report-out/i,
        ],
        [
          'summaryOut inside bundleOut',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, bundleOut: bundleDir, summaryOut: path.join(bundleDir, 's.md') },
          /Refusing release summary --summary-out.*overlapping --bundle-out/i,
        ],
        [
          'bundleOut inside summaryOut',
          { mode: 'fast', outDir: distDir, releaseDir: relDir, bundleOut: path.join(summarySub, 'handoff'), summaryOut: summarySub },
          /Refusing release summary --summary-out.*overlapping --bundle-out/i,
        ],
      ];

      for (const [label, opts, pattern] of cases) {
        preflightSpy.mockClear();
        await expect(
          runReleaseCut(
            { ...opts, runners: { runPreflight: preflightSpy, runDiff: stubRunDiff } },
            tmpRepo,
          ),
          label,
        ).rejects.toThrow(pattern);
        expect(preflightSpy, `${label} must fail before Stage 1 preflight`).not.toHaveBeenCalled();
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  // Test 11: Stage 2 dynamic archive conflict sets summaryOutConflictBlocked=true and writes nothing
  it('11. runReleaseCut Stage 2 dynamic archive conflict blocks summary write (summaryOutPath=null, no archive or summary created)', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c20-stage2-');
    try {
      // No package.json in tmpRepo -> predictedDefaultArchive is null in Stage 0!
      const relDir = path.join(tmpRepo, '.vite', 'release');
      fs.mkdirSync(relDir, { recursive: true });
      const conflictingSummary = path.join(relDir, 'dynpkg-9.9.9.tar.gz', 'summary.md');

      const res = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'dist',
          releaseDir: relDir,
          summaryOut: conflictingSummary,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!, {
                packageName: 'dynpkg',
                packageVersion: '9.9.9',
              });
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
          },
        },
        tmpRepo,
      );

      expect(res.ok).toBe(false);
      expect(res.summaryOutPath).toBeNull();
      expect(res.steps.find((s) => s.id === 'pack')?.status).toBe('failed');
      expect(res.failureReasons[0]).toMatch(/overlapping release summary --summary-out/i);
      expect(fs.existsSync(path.join(relDir, 'dynpkg-9.9.9.tar.gz'))).toBe(false);
      expect(fs.existsSync(conflictingSummary)).toBe(false);

      // 11b. R1 P1 regression: pre-existing directory at expectedArchivePath (or .sha256)
      // MUST still set summaryOutConflictBlocked & reportOutConflictBlocked BEFORE assertSafeArchiveTargetFile throws,
      // so Stage 6a and Stage 8 NEVER write receipt.json or summary.md inside the conflicting directory!
      const preExistingArchiveDir = path.join(relDir, 'dynpkg-9.9.9.tar.gz');
      fs.mkdirSync(preExistingArchiveDir, { recursive: true });
      const nestedReport = path.join(preExistingArchiveDir, 'receipt.json');
      const nestedSummary = path.join(preExistingArchiveDir, 'summary.md');

      const resPreDir = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'dist',
          releaseDir: relDir,
          reportOut: nestedReport,
          summaryOut: nestedSummary,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!, {
                packageName: 'dynpkg',
                packageVersion: '9.9.9',
              });
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
          },
        },
        tmpRepo,
      );

      expect(resPreDir.ok).toBe(false);
      expect(resPreDir.reportOutPath).toBeNull();
      expect(resPreDir.summaryOutPath).toBeNull();
      expect(resPreDir.steps.find((s) => s.id === 'pack')?.status).toBe('failed');
      expect(fs.existsSync(nestedReport)).toBe(false);
      expect(fs.existsSync(nestedSummary)).toBe(false);

      // Same check when the pre-existing directory is at `${expectedArchivePath}.sha256`
      fs.rmSync(preExistingArchiveDir, { recursive: true, force: true });
      const preExistingShaDir = path.join(relDir, 'dynpkg-9.9.9.tar.gz.sha256');
      fs.mkdirSync(preExistingShaDir, { recursive: true });
      const nestedShaReport = path.join(preExistingShaDir, 'receipt.json');
      const nestedShaSummary = path.join(preExistingShaDir, 'summary.md');

      const resPreShaDir = await runReleaseCut(
        {
          mode: 'fast',
          outDir: 'dist',
          releaseDir: relDir,
          reportOut: nestedShaReport,
          summaryOut: nestedShaSummary,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!, {
                packageName: 'dynpkg',
                packageVersion: '9.9.9',
              });
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
          },
        },
        tmpRepo,
      );

      expect(resPreShaDir.ok).toBe(false);
      expect(resPreShaDir.reportOutPath).toBeNull();
      expect(resPreShaDir.summaryOutPath).toBeNull();
      expect(resPreShaDir.steps.find((s) => s.id === 'pack')?.status).toBe('failed');
      expect(fs.existsSync(nestedShaReport)).toBe(false);
      expect(fs.existsSync(nestedShaSummary)).toBe(false);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  // Test 12: Stage 8 live post-Stage-1..7 overlap detection + rollback syncing --report-out to ok: false
  it('12. runReleaseCut Stage 8 detects live smoke/pack overlap with --summary-out, marks ok=false, and syncs --report-out on disk to ok: false', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c20-stage8-overlap-');
    try {
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const reportPath = path.join(tmpRepo, 'reports', 'receipt.json');
      const summaryPath = path.join(tmpRepo, 'summaries', 'cut-summary.md');
      let builtAggSha = '';

      const res = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: reportPath,
          summaryOut: summaryPath,
          smoke: true,
          skipDevParity: true,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              builtAggSha = built.manifest.aggregateSha256;
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: builtAggSha,
              });
            },
            runSmoke: async (opts) => {
              // Stub smoke unexpectedly reports screenshots.outputDir overlapping summaryPath's parent!
              const shaFile = `${opts.archivePath!}.sha256`;
              const archiveSha = fs.readFileSync(shaFile, 'utf8').trim().split(/\s+/)[0]!;
              const baseSmoke = makeStubSmokeReport(opts, true, {
                archiveSha256: archiveSha,
                aggregateSha256: builtAggSha,
              });
              return {
                ...baseSmoke,
                rootPreview: {
                  ...baseSmoke.rootPreview,
                  screenshots: {
                    passed: true,
                    timestamp: '20261220-000000',
                    outputDir: path.dirname(summaryPath),
                    files: [],
                    errorCount: 0,
                    desyncErrorCount: 0,
                    failureReasons: [],
                  },
                },
              };
            },
          },
        },
        tmpRepo,
      );

      expect(res.ok).toBe(false);
      expect(res.summaryOutPath).toBeNull();
      expect(
        res.failureReasons.some((r) => /\[summary-out\] FAIL:.*overlapping smoke screenshots/i.test(r)),
      ).toBe(true);
      expect(fs.existsSync(summaryPath)).toBe(false);

      // Rollback invariant: --report-out MUST NOT stay ok: true on disk!
      const persisted = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as ReleaseCutReport;
      expect(persisted.ok).toBe(false);
      expect(persisted.summaryOutPath).toBeNull();
      expect(persisted.failureReasons.some((r) => /\[summary-out\] FAIL:/i.test(r))).toBe(true);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  // Test 13: Stage 8 mid-flight TOCTOU target/parent swap + rollback syncing --report-out + zero leaked temp files
  it('13. runReleaseCut Stage 8 catches mid-flight target replacement with a directory, syncs --report-out to ok: false, and leaves zero temp files', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c20-toctou-');
    try {
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const reportPath = path.join(tmpRepo, 'reports', 'receipt.json');
      const summaryDir = path.join(tmpRepo, 'summaries');
      const summaryPath = path.join(summaryDir, 'cut-summary.md');

      const res = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: reportPath,
          summaryOut: summaryPath,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              // Mid-flight race: replace summaryPath with a directory AFTER Stage 0 validation!
              fs.mkdirSync(summaryPath, { recursive: true });
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
          },
        },
        tmpRepo,
      );

      expect(res.ok).toBe(false);
      expect(res.summaryOutPath).toBeNull();
      expect(
        res.failureReasons.some((r) => /\[summary-out\] FAIL:.*directory or non-regular/i.test(r)),
      ).toBe(true);

      const persisted = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as ReleaseCutReport;
      expect(persisted.ok).toBe(false);
      expect(persisted.summaryOutPath).toBeNull();
      expect(persisted.failureReasons.some((r) => /\[summary-out\] FAIL:/i.test(r))).toBe(true);

      // Zero leaked .tmp-cut-summary-*.md files
      const leaked = fs
        .readdirSync(summaryDir)
        .filter((name) => name.startsWith('.tmp-cut-summary-'));
      expect(leaked).toEqual([]);

      // 13b. Post-C20 Audit Finding 1 (pre-Stage-7 mid-flight swap + --bundle-out + --bundle-force):
      // MUST NOT publish --bundle-out or destroy prior bundle when Stage 8 preflight fails!
      const priorBundleDir = path.join(tmpRepo, 'prior-handoff');
      fs.mkdirSync(priorBundleDir, { recursive: true });
      const sentinelFile = path.join(priorBundleDir, 'SENTINEL.txt');
      fs.writeFileSync(sentinelFile, 'prior-valid-bundle\n', 'utf8');
      const reportPath13b = path.join(tmpRepo, 'reports', 'receipt-13b.json');
      const summaryPath13b = path.join(tmpRepo, 'summaries', 'cut-summary-13b.md');

      const res13b = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: reportPath13b,
          bundleOut: priorBundleDir,
          bundleForce: true,
          summaryOut: summaryPath13b,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              fs.mkdirSync(summaryPath13b, { recursive: true });
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
          },
        },
        tmpRepo,
      );

      expect(res13b.ok).toBe(false);
      expect(res13b.summaryOutPath).toBeNull();
      expect(res13b.bundle).toBeNull();
      expect(
        res13b.failureReasons.some((r) => /\[summary-out\] FAIL:.*directory or non-regular/i.test(r)),
      ).toBe(true);
      expect(fs.readFileSync(sentinelFile, 'utf8')).toBe('prior-valid-bundle\n');
      expect(fs.existsSync(path.join(priorBundleDir, 'receipt.json'))).toBe(false);
      expect(fs.existsSync(path.join(priorBundleDir, 'SHA256SUMS'))).toBe(false);
      const persisted13b = JSON.parse(fs.readFileSync(reportPath13b, 'utf8')) as ReleaseCutReport;
      expect(persisted13b.ok).toBe(false);
      expect(persisted13b.summaryOutPath).toBeNull();
      expect(persisted13b.bundle).toBeNull();

      // 13c. Post-C20 Audit Finding 1 (in-Stage-7 TOCTOU swap: summaryPath replaced AFTER Stage 7 commits):
      // Fresh --bundle-out MUST be rolled back (removed) and --bundle-force MUST restore prior bundle!
      const freshBundleDir = path.join(tmpRepo, 'fresh-handoff-13c');
      const reportPath13cFresh = path.join(tmpRepo, 'reports', 'receipt-13c-fresh.json');
      const summaryPath13cFresh = path.join(tmpRepo, 'summaries', 'cut-summary-13c-fresh.md');

      const res13cFresh = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: reportPath13cFresh,
          bundleOut: freshBundleDir,
          summaryOut: summaryPath13cFresh,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            bundleArtifacts: (opts) => {
              const bundled = bundleReleaseArtifacts(opts);
              // Simulate a concurrent swap occurring during Stage 7 right before Stage 8 runs!
              fs.mkdirSync(summaryPath13cFresh, { recursive: true });
              return bundled;
            },
          },
        },
        tmpRepo,
      );

      expect(res13cFresh.ok).toBe(false);
      expect(res13cFresh.summaryOutPath).toBeNull();
      expect(res13cFresh.bundle).toBeNull();
      expect(fs.existsSync(freshBundleDir)).toBe(false);
      const persisted13cFresh = JSON.parse(
        fs.readFileSync(reportPath13cFresh, 'utf8'),
      ) as ReleaseCutReport;
      expect(persisted13cFresh.ok).toBe(false);
      expect(persisted13cFresh.bundle).toBeNull();

      const forceBundleDir = path.join(tmpRepo, 'force-handoff-13c');
      fs.mkdirSync(forceBundleDir, { recursive: true });
      const forceSentinel = path.join(forceBundleDir, 'PRIOR.txt');
      fs.writeFileSync(forceSentinel, 'restore-me-on-stage8-fail\n', 'utf8');
      const reportPath13cForce = path.join(tmpRepo, 'reports', 'receipt-13c-force.json');
      const summaryPath13cForce = path.join(tmpRepo, 'summaries', 'cut-summary-13c-force.md');

      const res13cForce = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: reportPath13cForce,
          bundleOut: forceBundleDir,
          bundleForce: true,
          summaryOut: summaryPath13cForce,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            bundleArtifacts: (opts) => {
              const bundled = bundleReleaseArtifacts(opts);
              fs.mkdirSync(summaryPath13cForce, { recursive: true });
              return bundled;
            },
          },
        },
        tmpRepo,
      );

      expect(res13cForce.ok).toBe(false);
      expect(res13cForce.summaryOutPath).toBeNull();
      expect(res13cForce.bundle).toBeNull();
      expect(fs.readFileSync(forceSentinel, 'utf8')).toBe('restore-me-on-stage8-fail\n');
      expect(fs.existsSync(path.join(forceBundleDir, 'receipt.json'))).toBe(false);
      expect(
        fs.readdirSync(tmpRepo).filter((n) => n.startsWith('.tmp-cut-bundle-prev-')),
      ).toEqual([]);
      const persisted13cForce = JSON.parse(
        fs.readFileSync(reportPath13cForce, 'utf8'),
      ) as ReleaseCutReport;
      expect(persisted13cForce.ok).toBe(false);
      expect(persisted13cForce.bundle).toBeNull();
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  // Test 14: AbortSignal writes nothing, creates no dirs, leaves existing summary intact
  it('14. runReleaseCut AbortSignal creates no directories, writes nothing, and leaves existing --summary-out intact', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c20-abort-');
    try {
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');

      // 14a. Pre-aborted signal -> creates neither parent dir nor file
      const missingDir = path.join(tmpRepo, 'never-created');
      const missingSummary = path.join(missingDir, 'summary.md');
      const preAborted = new AbortController();
      preAborted.abort();

      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            summaryOut: missingSummary,
            runners: {
              runPreflight: async () => {
                throw new Error('preflight must not run when aborted');
              },
            },
          },
          tmpRepo,
          preAborted.signal,
        ),
      ).rejects.toThrow(/aborted by signal/i);
      expect(fs.existsSync(missingDir)).toBe(false);
      expect(fs.existsSync(missingSummary)).toBe(false);

      // 14b. Mid-cut abort right before finalizeReport -> existing summary remains byte-identical
      const existingDir = path.join(tmpRepo, 'existing-summary-dir');
      fs.mkdirSync(existingDir, { recursive: true });
      const existingSummary = path.join(existingDir, 'summary.md');
      const sentinel = '# Previous Summary Sentinel\n';
      fs.writeFileSync(existingSummary, sentinel, 'utf8');

      const midAbort = new AbortController();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            summaryOut: existingSummary,
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir!);
                midAbort.abort();
                return makeStubPreflightReport(outDir!, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                });
              },
            },
          },
          tmpRepo,
          midAbort.signal,
        ),
      ).rejects.toThrow(/aborted by signal/i);
      expect(fs.readFileSync(existingSummary, 'utf8')).toBe(sentinel);
      expect(
        fs.readdirSync(existingDir).filter((n) => n.startsWith('.tmp-cut-summary-')),
      ).toEqual([]);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  // Test 15: Node v26 Strip-Only CLI subprocess checks (VALUE_TAKING_CUT_FLAGS for --summary-out --json, --help, --json error)
  it('15. CLI subprocess treats --summary-out as value-taking for wantsJson and emits structured JSON on --summary-out invalid filename with --json', () => {
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv['NIGHTCODEX_PREFLIGHT_INNER'];
    const runCutCli = (args: readonly string[]) =>
      spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, CUT_CLI_PATH, ...args],
        { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', timeout: 10_000, windowsHide: true },
      );

    // `--summary-out --json` MUST NOT emit JSON error payload to stdout (treats `--json` as value to `--summary-out`)
    const flagAsValue = runCutCli(['--summary-out', '--json']);
    expect(flagAsValue.error).toBeUndefined();
    expect(flagAsValue.status).toBe(1);
    expect(flagAsValue.stdout.trim()).toBe('');
    expect(stripNodeExperimentalWarnings(flagAsValue.stderr)).toMatch(
      /^Error: Option --summary-out requires a non-empty valid path/i,
    );

    // `--summary-out bad.txt --json` emits structured JSON error to stdout with clean stderr
    const badExtJson = runCutCli(['--summary-out', 'bad.txt', '--json']);
    expect(badExtJson.error).toBeUndefined();
    expect(badExtJson.status).toBe(1);
    expect(stripNodeExperimentalWarnings(badExtJson.stderr)).toBe('');
    const parsedErr = JSON.parse(badExtJson.stdout) as {
      readonly ok: boolean;
      readonly error: string;
      readonly errors: readonly string[];
    };
    expect(parsedErr.ok).toBe(false);
    expect(parsedErr.error).toMatch(/Invalid release summary filename/i);
    expect(parsedErr.errors).toEqual([parsedErr.error]);

    // `--help` mentions `--summary-out`
    const helpRes = runCutCli(['--help']);
    expect(helpRes.error).toBeUndefined();
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain('--summary-out <file.md>');
    expect(stripNodeExperimentalWarnings(helpRes.stderr)).toBe('');
  });

  // Test 16: Acyclic DAG & static audit verification (imports formatDiffMarkdownReport from ./diff, preview-smoke stays type-only + lazy)
  it('16. tools/release/cut.ts preserves acyclic DAG (lazy preview-smoke) and passes all OXC AST & originality audits', async () => {
    const source = fs.readFileSync(CUT_CLI_PATH, 'utf8');
    const { parseSync } = await import('rolldown/experimental');
    const parsed = parseSync(CUT_CLI_PATH, source, { lang: 'ts', sourceType: 'module' });
    expect(parsed.errors).toEqual([]);

    let importedFormatDiffMd = false;
    for (const stmt of parsed.program.body) {
      if (stmt.type !== 'ImportDeclaration') {
        continue;
      }
      if (stmt.source.value === './diff') {
        for (const spec of stmt.specifiers) {
          if (
            spec.type === 'ImportSpecifier' &&
            spec.imported.type === 'Identifier' &&
            spec.imported.name === 'formatDiffMarkdownReport'
          ) {
            importedFormatDiffMd = true;
          }
        }
      }
    }
    expect(importedFormatDiffMd).toBe(true);

    const codeQuality = auditReleaseToolsCodeQuality(REPO_ROOT);
    expect(codeQuality.ok, codeQuality.violations.join('\n')).toBe(true);
    const simPurity = auditSimImportPurity(REPO_ROOT);
    expect(simPurity.ok, simPurity.violations.join('\n')).toBe(true);
    const originality = auditOriginalityRedline(REPO_ROOT);
    expect(originality.ok, originality.violations.join('\n')).toBe(true);
  });

  it('17. Commit 22b (Known #1, #2, #5, #7): transactional Stage 7/8 backup preservation & fresh cleanup, Markdown path redaction, Proxy/array bounds, and zero -0.00', async () => {
    const tmpRepo = makeTempDir('nightcodex-cut-c22b-');
    try {
      const distDir = path.join(tmpRepo, 'dist');
      const relDir = path.join(tmpRepo, '.vite', 'release');
      const parentOfBundle = path.join(tmpRepo, '.vite', 'bundles');
      fs.mkdirSync(parentOfBundle, { recursive: true });

      // 17a. Known #1 (P0): --bundle-out <existing> --bundle-force --summary-out where bundleArtifacts leaves
      // a symlink/junction blocker at opts.outDir and throws -> rollback cannot overwrite the junction/symlink,
      // so prior backup MUST NOT be deleted by Stage 8, and failureReasons MUST report the rollback failure!
      const priorBundleDir = path.join(parentOfBundle, 'existing-handoff');
      const blockerTargetDir = path.join(parentOfBundle, 'blocker-target');
      fs.mkdirSync(priorBundleDir, { recursive: true });
      fs.mkdirSync(blockerTargetDir, { recursive: true });
      fs.writeFileSync(path.join(priorBundleDir, 'SENTINEL.txt'), 'PRIOR_BUNDLE_MUST_SURVIVE\n', 'utf8');
      const summaryOutA = path.join(tmpRepo, 'summaries', 'cut-a.md');

      const resBlockedRestore = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          bundleOut: priorBundleDir,
          bundleForce: true,
          summaryOut: summaryOutA,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            bundleArtifacts: (opts) => {
              // Create a junction/symlink blocker at opts.outDir so rollback refuses rmSync and renameSync(backup, canonicalBundleOut) fails on Windows & POSIX!
              fs.symlinkSync(
                blockerTargetDir,
                opts.outDir,
                process.platform === 'win32' ? 'junction' : 'dir',
              );
              throw new Error('simulated-bundle-crash');
            },
          },
        },
        tmpRepo,
      );
      expect(resBlockedRestore.ok).toBe(false);
      expect(resBlockedRestore.failureReasons.join('\n')).toMatch(/bundle rollback failed/i);
      const survivingBackups = fs
        .readdirSync(parentOfBundle)
        .filter((name) => name.startsWith('.tmp-cut-bundle-prev-'));
      expect(survivingBackups.length).toBe(1);
      expect(
        fs.readFileSync(path.join(parentOfBundle, survivingBackups[0]!, 'SENTINEL.txt'), 'utf8'),
      ).toBe('PRIOR_BUNDLE_MUST_SURVIVE\n');

      // 17b. Known #1 (P0): fresh --bundle-out where bundleArtifacts writes files and returns mutated archiveSha256
      // -> provenance fails and freshDir MUST be removed on disk!
      const freshProvDir = path.join(parentOfBundle, 'fresh-provenance-fail');
      const resFreshProv = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          bundleOut: freshProvDir,
          runners: {
            runPreflight: async ({ outDir }) => {
              const built = writeSyntheticValidDist(outDir!);
              return makeStubPreflightReport(outDir!, {
                ok: true,
                aggregateSha256: built.manifest.aggregateSha256,
              });
            },
            bundleArtifacts: (opts) => {
              const realRep = bundleReleaseArtifacts(opts);
              return { ...realRep, archiveSha256: 'f'.repeat(64) };
            },
          },
        },
        tmpRepo,
      );
      expect(resFreshProv.ok).toBe(false);
      expect(fs.existsSync(freshProvDir)).toBe(false);

      // 17c. Known #1 Sibling (P0): fresh --bundle-out where AbortSignal fires during bundleArtifacts
      // -> checkAborted() triggers catch -> rollback MUST remove the newly created freshDir!
      const freshAbortDir = path.join(parentOfBundle, 'fresh-abort-fail');
      const abortAc = new AbortController();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: distDir,
            releaseDir: relDir,
            bundleOut: freshAbortDir,
            runners: {
              runPreflight: async ({ outDir }) => {
                const built = writeSyntheticValidDist(outDir!);
                return makeStubPreflightReport(outDir!, {
                  ok: true,
                  aggregateSha256: built.manifest.aggregateSha256,
                });
              },
              bundleArtifacts: (opts) => {
                const realRep = bundleReleaseArtifacts(opts);
                abortAc.abort();
                return realRep;
              },
            },
          },
          tmpRepo,
          abortAc.signal,
        ),
      ).rejects.toThrow(/aborted by signal/i);
      expect(fs.existsSync(freshAbortDir)).toBe(false);

      // 17d. Known #2 (P1): formatCutMarkdownReport default (includePaths=false) MUST redact host paths in
      // steps[].summary, steps[].errors, receiptVerification.errors, bundle.errors, and failureReasons
      // while preserving web/relative/protocol-relative URLs; includePaths=true preserves them.
      const secretHostRoot = 'C:\\Users\\secret-ci-host\\repo-cut';
      const secretOutDir = `${secretHostRoot}\\dist`;
      const secretArchive = `${secretHostRoot}\\.vite\\release\\nightcodex-0.1.0.tar.gz`;
      const secretBundle = `${secretHostRoot}\\.vite\\handoff`;
      const syntheticFailCut: ReleaseCutReport = {
        ...resFreshProv,
        ok: false,
        wallDurationMs: -0.001,
        repoRoot: secretHostRoot,
        outDir: secretOutDir,
        releaseDir: `${secretHostRoot}\\.vite\\release`,
        archivePath: secretArchive,
        sha256FilePath: `${secretArchive}.sha256`,
        reportOutPath: `${secretHostRoot}\\.vite\\release\\receipt.json`,
        summaryOutPath: `${secretHostRoot}\\.vite\\release\\summary.md`,
        bundleOut: secretBundle,
        steps: [
          {
            id: 'preflight',
            label: 'Preflight',
            status: 'failed',
            ok: false,
            durationMs: -0.01,
            summary: `FAIL in "${secretOutDir}" (checked "/assets/index-aaaaaaaa.js" and "//cdn.evil.test/app.js")`,
            errors: [
              `Preflight failed at "${secretOutDir}\\index.html" with external "//cdn.evil.test/app.js"`,
              'Unrelated host error at "/Users/other-host/tmp/leak.json"',
            ],
          },
        ],
        receiptVerification: {
          ok: false,
          receiptPath: `${secretHostRoot}\\.vite\\release\\receipt.json`,
          bundleDir: null,
          resolutionMode: 'in-place',
          packageName: 'nightcodex',
          packageVersion: '0.1.0',
          receiptMode: 'fast',
          archivePath: secretArchive,
          sha256FilePath: `${secretArchive}.sha256`,
          archiveSha256: 'a'.repeat(64),
          aggregateSha256: 'b'.repeat(64),
          smokeIncluded: false,
          archiveVerify: null,
          screenshots: {
            required: false,
            checked: false,
            ok: true,
            resolvedDir: null,
            files: [],
            errors: [],
          },
          checks: [],
          durationMs: -0.001,
          errors: [`Receipt archive missing at "${secretArchive}"`],
        },
        bundle: {
          ok: false,
          outDir: secretBundle,
          receiptPath: `${secretBundle}\\receipt.json`,
          releaseNotesPath: `${secretBundle}\\RELEASE_NOTES.md`,
          sha256SumsPath: `${secretBundle}\\SHA256SUMS`,
          sha256SumsSha256: 'a'.repeat(64),
          archivePath: `${secretBundle}\\nightcodex-0.1.0.tar.gz`,
          sha256FilePath: `${secretBundle}\\nightcodex-0.1.0.tar.gz.sha256`,
          screensDir: null,
          packageName: 'nightcodex',
          packageVersion: '0.1.0',
          receiptMode: 'fast',
          archiveSha256: 'a'.repeat(64),
          aggregateSha256: 'b'.repeat(64),
          archiveBytes: 100,
          archiveFileCount: 2,
          artifactCount: 0,
          screenshotCount: 0,
          verifiedManifestFileCount: 0,
          artifacts: [],
          budgetsOk: false,
          smokeIncluded: false,
          durationMs: -0.001,
          errors: [`Bundle staging failed at "${secretBundle}\\SHA256SUMS"`],
        },
        failureReasons: [
          `[preflight] FAIL in "${secretOutDir}"`,
          `[bundle] FAIL at "${secretBundle}"`,
        ],
      };

      const redactedMd = formatCutMarkdownReport(syntheticFailCut);
      expect(redactedMd).not.toContain('secret-ci-host');
      expect(redactedMd).not.toContain('/Users/other-host');
      expect(redactedMd).toContain('/assets/index-aaaaaaaa.js');
      expect(redactedMd).toContain('//cdn.evil.test/app.js');
      // Known #7 (P2): zero -0.00 or -0.0 in both Markdown and Human reports
      expect(redactedMd).not.toContain('-0.00');
      expect(redactedMd).not.toContain('-0.0 ms');

      const withPathsMd = formatCutMarkdownReport(syntheticFailCut, { includePaths: true });
      expect(withPathsMd).toContain('secret-ci-host');

      const humanNeg = formatCutHumanReport(syntheticFailCut);
      expect(humanNeg).not.toContain('-0.00');
      expect(humanNeg).not.toContain('-0.0 ms');

      // 17e. Known #5 (P1): Proxy array traps (has/length throwing + MAX_SAFE_INTEGER) in parseCutCliArgs,
      // formatCutHumanReport, and formatCutMarkdownReport throw domain Error (NEVER TypeError or hang!)
      const hasThrowingArr = new Proxy(['--fast'], {
        has() {
          throw new TypeError('proxy-has-boom');
        },
      });
      const hugeLenArr = new Proxy([], {
        get(target, prop) {
          if (prop === 'length') {
            return Number.MAX_SAFE_INTEGER;
          }
          return Reflect.get(target, prop);
        },
      });
      for (const badArgv of [hasThrowingArr, hugeLenArr]) {
        expect(() => {
          try {
            parseCutCliArgs(badArgv as unknown as readonly string[], tmpRepo);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid CLI argument/i);
      }
      for (const badArr of [hasThrowingArr, hugeLenArr]) {
        for (const fn of [formatCutHumanReport, formatCutMarkdownReport]) {
          expect(() => {
            try {
              fn({ ...syntheticFailCut, steps: badArr as unknown as ReleaseCutReport['steps'] });
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          }).toThrow(/Invalid release cut report\.steps/i);
        }
      }

      // 17f. R1-2 (P1): formatCutMarkdownReport MUST collect bundle.outDir, bundle.screensDir, and
      // receiptVerification.* host paths BEFORE redacting receiptVerification.errors / steps / failureReasons!
      const customMountCut: ReleaseCutReport = {
        ...syntheticFailCut,
        bundleOut: null,
        receiptVerification: {
          ...syntheticFailCut.receiptVerification!,
          receiptPath: '/ci-builds/secret-tenant/release/receipt.json',
          bundleDir: '/ci-builds/secret-tenant/bundle-dir',
          archivePath: '/ci-builds/secret-tenant/release/nightcodex-0.1.0.tar.gz',
          sha256FilePath: '/ci-builds/secret-tenant/release/nightcodex-0.1.0.tar.gz.sha256',
          screenshots: {
            ...syntheticFailCut.receiptVerification!.screenshots,
            resolvedDir: '/artifacts/secret-tenant/screens',
          },
          errors: [
            'Failed comparing "/ci-builds/secret-tenant/handoff" with "/artifacts/secret-tenant/screens/a.png" and "/ci-builds/secret-tenant/handoff/screens"',
          ],
        },
        bundle: {
          ...syntheticFailCut.bundle!,
          outDir: '/ci-builds/secret-tenant/handoff',
          screensDir: '/ci-builds/secret-tenant/handoff/screens',
        },
      };
      const customMountMd = formatCutMarkdownReport(customMountCut);
      expect(customMountMd).not.toContain('secret-tenant');
      expect(customMountMd).not.toContain('/ci-builds/');
      expect(customMountMd).not.toContain('/artifacts/');

      // 17g. R1-3 (P2): formatCutHumanReport signed diff kB MUST NOT emit -0.00 or +0.00
      const tinyDiffCut = {
        ...syntheticFailCut,
        diff: {
          base: { packageName: 'nightcodex', packageVersion: '0.1.0', aggregateSha256: 'a'.repeat(64) },
          head: { packageName: 'nightcodex', packageVersion: '0.1.0', aggregateSha256: 'b'.repeat(64) },
          totalsDiff: {
            jsRawBytes: { baseDecimalKb: 10, headDecimalKb: 10, deltaDecimalKb: -0.001 },
            jsGzipBytes: { baseDecimalKb: 5, headDecimalKb: 5, deltaDecimalKb: 0.001 },
          },
        },
      } as unknown as ReleaseCutReport;
      const tinyDiffHuman = formatCutHumanReport(tinyDiffCut);
      expect(tinyDiffHuman).not.toContain('-0.00');
      expect(tinyDiffHuman).not.toContain('+0.00');

      // 17h. R1-4 (P1): throwing TypeError getters on formatCutHumanReport properties MUST throw domain Error (NOT TypeError)
      const throwingDiffCut = Object.defineProperty(
        { ok: true, steps: [], failureReasons: [] },
        'diff',
        {
          enumerable: true,
          get() {
            throw new TypeError('cut-diff-getter-boom');
          },
        },
      );
      const throwingFailuresCut = Object.defineProperty(
        { ok: true, steps: [], diff: null, smoke: null, receiptVerification: null, bundle: null },
        'failureReasons',
        {
          enumerable: true,
          get() {
            throw new TypeError('cut-failures-getter-boom');
          },
        },
      );
      for (const badCut of [throwingDiffCut, throwingFailuresCut]) {
        expect(() => {
          try {
            formatCutHumanReport(badCut as unknown as ReleaseCutReport);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid release cut report/i);
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 24: --doctor, --require-clean-git, and --max-budget-pct CLI/API parsing, fail-fast Stage 0b & Stage 3, receipt/summary/verify-receipt, and legacy compatibility', async () => {
    // 1. CLI parsing & validation
    const parsedDefault = parseCutCliArgs([], REPO_ROOT) as unknown as Record<string, unknown>;
    expect(parsedDefault['doctor']).toBe(false);
    expect(parsedDefault['requireCleanGit']).toBe(false);
    expect(parsedDefault['maxBudgetPct']).toBeNull();

    const parsedEnabled = parseCutCliArgs(
      ['--fast', '--doctor', '--require-clean-git', '--max-budget-pct', '95'],
      REPO_ROOT,
    ) as unknown as Record<string, unknown>;
    expect(parsedEnabled['doctor']).toBe(true);
    expect(parsedEnabled['requireCleanGit']).toBe(true);
    expect(parsedEnabled['maxBudgetPct']).toBe(95);

    const parsedEq = parseCutCliArgs(['--max-budget-pct=87.5'], REPO_ROOT) as unknown as Record<
      string,
      unknown
    >;
    expect(parsedEq['maxBudgetPct']).toBe(87.5);

    for (const [args, pattern] of [
      [['--require-clean-git'], /--require-clean-git requires --doctor/i],
      [['--doctor', '--doctor'], /Duplicate --doctor/i],
      [['--doctor', '--require-clean-git', '--require-clean-git'], /Duplicate --require-clean-git/i],
      [['--max-budget-pct', '90', '--max-budget-pct=95'], /Duplicate --max-budget-pct/i],
      [['--max-budget-pct', '0'], /Invalid --max-budget-pct/i],
      [['--max-budget-pct', '101'], /Invalid --max-budget-pct/i],
      [['--max-budget-pct', 'NaN'], /Invalid --max-budget-pct/i],
      [['--max-budget-pct'], /Option --max-budget-pct requires/i],
    ] as const) {
      expect(() => parseCutCliArgs(args, REPO_ROOT), args.join(' ')).toThrow(pattern);
    }

    // API rejects --require-clean-git without --doctor and non-boolean/invalid maxBudgetPct
    await expect(
      runReleaseCut({ requireCleanGit: true } as unknown as RunReleaseCutOptions, REPO_ROOT),
    ).rejects.toThrow(/--require-clean-git requires --doctor/i);
    await expect(
      runReleaseCut({ doctor: 'yes' } as unknown as RunReleaseCutOptions, REPO_ROOT),
    ).rejects.toThrow(/Invalid doctor/i);
    await expect(
      runReleaseCut({ maxBudgetPct: 0 } as unknown as RunReleaseCutOptions, REPO_ROOT),
    ).rejects.toThrow(/Invalid --max-budget-pct/i);

    // 2. Stage 0b doctor FAIL halts BEFORE preflight (<100ms), skips Stages 1–5, and persists report + summary (ok: false)
    const tmp = makeTempDir('nc-cut-c24-');
    try {
      const distDir = path.join(tmp, 'dist');
      const releaseDir = path.join(tmp, 'release');
      const reportOut = path.join(releaseDir, 'doctor-fail-receipt.json');
      const summaryOut = path.join(releaseDir, 'doctor-fail-summary.md');
      let preflightCalled = false;
      const docFailReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir,
          reportOut,
          summaryOut,
          doctor: true,
          requireCleanGit: true,
          runners: {
            runDoctor: async () => ({
              ok: false,
              repoRoot: tmp,
              nodeVersion: process.versions.node,
              platform: process.platform,
              requireCleanGit: true,
              checkSmoke: false,
              smokePort: null,
              chromePath: null,
              wallDurationMs: 12.3,
              passedCount: 4,
              warnedCount: 0,
              failedCount: 1,
              skippedCount: 1,
              checks: [
                {
                  id: 'git-worktree',
                  label: 'Git worktree cleanliness',
                  status: 'failed',
                  ok: false,
                  durationMs: 5,
                  summary: 'FAIL (2 dirty entries)',
                  details: [`Dirty file in ${tmp}`],
                  remediation: ['Commit or stash changes.'],
                },
              ],
              failureReasons: ['[git-worktree] FAIL (2 dirty entries)'],
              warnings: [],
            }),
            runPreflight: async () => {
              preflightCalled = true;
              throw new Error('preflight should not run when doctor fails');
            },
          },
        } as unknown as RunReleaseCutOptions,
        tmp,
      );
      expect(preflightCalled).toBe(false);
      expect(docFailReport.ok).toBe(false);
      expect(docFailReport.steps[0]?.id).toBe('doctor');
      expect(docFailReport.steps[0]?.status).toBe('failed');
      expect(docFailReport.steps.find((s) => s.id === 'preflight')?.status).toBe('skipped');
      expect(fs.existsSync(reportOut)).toBe(true);
      expect(fs.existsSync(summaryOut)).toBe(true);
      const summaryText = fs.readFileSync(summaryOut, 'utf8');
      expect(summaryText).toContain('## Environment Doctor');
      expect(summaryText).not.toContain(tmp); // zero host-path leakage!

      // 3. Stage 0b provenance mismatch (doctor claims ok:true with wrong requireCleanGit) -> FAIL
      const docMismatchReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir,
          doctor: true,
          requireCleanGit: true,
          runners: {
            runDoctor: async () => ({
              ok: true,
              repoRoot: tmp,
              nodeVersion: process.versions.node,
              platform: process.platform,
              requireCleanGit: false, // tampered!
              checkSmoke: false,
              smokePort: null,
              chromePath: null,
              wallDurationMs: 10,
              passedCount: 1,
              warnedCount: 0,
              failedCount: 0,
              skippedCount: 0,
              checks: [
                {
                  id: 'git-worktree',
                  label: 'Git worktree',
                  status: 'passed',
                  ok: true,
                  durationMs: 2,
                  summary: 'PASS',
                  details: [],
                  remediation: [],
                },
              ],
              failureReasons: [],
              warnings: [],
            }),
            runPreflight: async () => {
              throw new Error('preflight must not run on doctor provenance mismatch');
            },
          },
        } as unknown as RunReleaseCutOptions,
        tmp,
      );
      expect(docMismatchReport.ok).toBe(false);
      expect(docMismatchReport.failureReasons.join('\n')).toMatch(/requireCleanGit/i);

      // 4. Real Stage 3 single-pass --max-budget-pct FAIL (without --diff-base!) halts before smoke, and PASS with --doctor + --verify-receipt + --summary-out!
      const { runReleaseBuild } = await import('../tools/release/build');
      const liveReleaseDir = path.join(tmp, 'live-release');
      const liveDist = path.join(tmp, 'live-dist');
      const buildRes = await runReleaseBuild(
        {
          outDir: liveDist,
          verifyReproducible: false,
          json: false,
          help: false,
        },
        REPO_ROOT,
      );
      expect(buildRes.ok).toBe(true);
      const builtAggSha = buildRes.pass1.manifest.aggregateSha256;
      const makeStubPreflight = (): ReleasePreflightReport => ({
        ok: true,
        mode: 'fast',
        repoRoot: REPO_ROOT,
        outDir: liveDist,
        wallDurationMs: 10,
        steps: [
          { id: 'build:release', label: 'build', ok: true, durationMs: 10, summary: 'PASS', errors: [] },
        ],
        buildSummary: {
          ok: true,
          reproducible: true,
          budgetsOk: true,
          aggregateSha256: builtAggSha,
          manifestSha256: buildRes.pass1.manifestSha256,
        },
        failureReasons: [],
      });

      // Legacy run without --doctor / --max-budget-pct omits those keys cleanly
      const legacyRep = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'legacy.tar.gz'),
          runners: { runPreflight: async () => makeStubPreflight() },
        },
        REPO_ROOT,
      );
      expect(legacyRep.ok, legacyRep.failureReasons.join('\n')).toBe(true);
      expect('doctor' in legacyRep).toBe(false);
      expect('maxBudgetPct' in legacyRep).toBe(false);
      expect('budgetCeiling' in legacyRep).toBe(false);
      expect(legacyRep.steps.some((s) => s.id === 'doctor')).toBe(false);

      // Tight --max-budget-pct (50%) fails at Stage 3 BEFORE smoke (current JS gzip9 is ~91.6%)
      let smokeCalled = false;
      const ceilingFailRep = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'tight.tar.gz'),
          summaryOut: path.join(liveReleaseDir, 'tight-summary.md'),
          maxBudgetPct: 50,
          smoke: true,
          runners: {
            runPreflight: async () => makeStubPreflight(),
            runSmoke: async () => {
              smokeCalled = true;
              throw new Error('smoke must not run after Stage 3 budget ceiling failure');
            },
          },
        } as unknown as RunReleaseCutOptions,
        REPO_ROOT,
      );
      expect(smokeCalled).toBe(false);
      expect(ceilingFailRep.ok).toBe(false);
      expect(ceilingFailRep.steps.find((s) => s.id === 'verify-archive')?.status).toBe('failed');
      expect(ceilingFailRep.steps.find((s) => s.id === 'smoke')?.status).toBe('skipped');
      expect(fs.readFileSync(path.join(liveReleaseDir, 'tight-summary.md'), 'utf8')).toContain(
        '## Budget Utilization Ceiling',
      );

      // Passing --doctor + --max-budget-pct 99 + --report-out + --verify-receipt + --summary-out end-to-end
      const passReceiptPath = path.join(liveReleaseDir, 'pass-c24-receipt.json');
      const passSummaryPath = path.join(liveReleaseDir, 'pass-c24-summary.md');
      const passRep = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'pass-c24.tar.gz'),
          reportOut: passReceiptPath,
          summaryOut: passSummaryPath,
          verifyReceipt: true,
          doctor: true,
          maxBudgetPct: 99,
          runners: {
            runDoctor: (docOpts: Parameters<typeof runReleaseDoctor>[0]) =>
              runReleaseDoctor({
                ...docOpts,
                env: { ...process.env, NIGHTCODEX_PREFLIGHT_INNER: undefined },
              }),
            runPreflight: async () => makeStubPreflight(),
          },
        } as unknown as RunReleaseCutOptions,
        REPO_ROOT,
      );
      expect(passRep.ok, passRep.failureReasons.join('\n')).toBe(true);
      expect(passRep.steps[0]?.id).toBe('doctor');
      expect(passRep.steps[0]?.status).toBe('passed');
      expect((passRep as unknown as Record<string, unknown>)['maxBudgetPct']).toBe(99);
      expect(passRep.receiptVerification?.ok).toBe(true);
      const passHuman = formatCutHumanReport(passRep);
      expect(passHuman).toContain('Doctor');
      expect(passHuman).toContain('Ceiling');
      const passMd = fs.readFileSync(passSummaryPath, 'utf8');
      expect(passMd).toContain('## Environment Doctor');
      expect(passMd).toContain('## Budget Utilization Ceiling');
      expect(passMd).not.toContain(REPO_ROOT);

      // Value-taking CLI check: --max-budget-pct --json must NOT trigger JSON output
      const cliBadPct = spawnSync(
        process.execPath,
        ['--import', './tools/balance/ts-loader.mjs', 'tools/release/cut.ts', '--max-budget-pct', '--json'],
        { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
      );
      expect(cliBadPct.status).toBe(1);
      expect(cliBadPct.stdout.trim()).toBe('');
      expect(cliBadPct.stderr).toMatch(/Invalid --max-budget-pct/i);

      // Commit 24 R1 P1-4, P2-1 & P2-2:
      // (a) --doctor --smoke wires checkSmoke:true & smokePort AND redacts custom doctor.chromePath in Markdown!
      const chromeFailSummary = path.join(liveReleaseDir, 'chrome-fail-summary.md');
      let seenDoctorCheckSmoke = false;
      let seenDoctorSmokePort: number | undefined;
      const chromeFailRep = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'chrome-fail.tar.gz'),
          summaryOut: chromeFailSummary,
          doctor: true,
          smoke: true,
          smokePort: 16899,
          runners: {
            runDoctor: async (opts) => {
              seenDoctorCheckSmoke = opts?.checkSmoke === true;
              seenDoctorSmokePort = opts?.smokePort;
              return {
                ok: false,
                repoRoot: REPO_ROOT,
                nodeVersion: process.versions.node,
                platform: process.platform,
                requireCleanGit: false,
                checkSmoke: true,
                smokePort: 16899,
                chromePath: '/ci-tools/secret-chrome/bin/chrome',
                wallDurationMs: 11.2,
                passedCount: 4,
                warnedCount: 0,
                failedCount: 1,
                skippedCount: 0,
                checks: [
                  {
                    id: 'smoke-readiness',
                    label: 'Preview smoke readiness',
                    status: 'failed',
                    ok: false,
                    durationMs: 4,
                    summary: 'FAIL (Chrome missing)',
                    details: ['Missing Chrome at "/ci-tools/secret-chrome/bin/chrome"'],
                    remediation: ['Fix /ci-tools/secret-chrome/bin/chrome'],
                  },
                ],
                failureReasons: ['[smoke-readiness] FAIL: Missing /ci-tools/secret-chrome/bin/chrome'],
                warnings: [],
              };
            },
            runPreflight: async () => {
              throw new Error('preflight must not run on doctor chrome failure');
            },
          },
        },
        REPO_ROOT,
      );
      expect(chromeFailRep.ok).toBe(false);
      expect(seenDoctorCheckSmoke).toBe(true);
      expect(seenDoctorSmokePort).toBe(16899);
      const chromeFailMd = fs.readFileSync(chromeFailSummary, 'utf8');
      expect(chromeFailMd).not.toContain('secret-chrome');
      expect(chromeFailMd).not.toContain('/ci-tools/');

      // (b) Single-read snapshot on doctor.repoRoot (flipping getter) + hostile budgetCeiling.maxBudgetPct string must NOT leak!
      let docRootReads = 0;
      const flippingDoctor = { ...passRep.doctor! };
      Object.defineProperty(flippingDoctor, 'repoRoot', {
        enumerable: true,
        get() {
          docRootReads += 1;
          if (docRootReads > 1) {
            throw new TypeError('double-read-doctor-repoRoot-boom');
          }
          return REPO_ROOT;
        },
      });
      const hostileCeilingCut = {
        ...passRep,
        doctor: flippingDoctor,
        budgetCeiling: {
          ok: false,
          maxBudgetPct: 'C:\\secret\\host\\pct-leak' as unknown as number,
          evaluatedEntryCount: 10,
          peakUtilizationPct: Number.NaN,
          violations: [],
        },
      };
      const hostileMd = formatCutMarkdownReport(hostileCeilingCut as unknown as ReleaseCutReport);
      expect(docRootReads).toBe(1);
      expect(hostileMd).not.toContain('pct-leak');
      expect(hostileMd).toContain('ceiling=n/a');
      const hostileHuman = formatCutHumanReport(hostileCeilingCut as unknown as ReleaseCutReport);
      expect(hostileHuman).not.toContain('pct-leak');
      expect(hostileHuman).toContain('<= n/a');

      // (c) P2-1: Invalid doctorReport returned by runner STILL persists --summary-out cleanly!
      const badDocSummary = path.join(liveReleaseDir, 'bad-doc-summary.md');
      const badDocRep = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'bad-doc.tar.gz'),
          summaryOut: badDocSummary,
          doctor: true,
          runners: {
            runDoctor: async () =>
              ({ ok: true, broken: true }) as unknown as Awaited<ReturnType<typeof runReleaseDoctor>>,
            runPreflight: async () => {
              throw new Error('preflight must not run');
            },
          },
        },
        REPO_ROOT,
      );
      expect(badDocRep.ok).toBe(false);
      expect(badDocRep.summaryOutPath).toBe(badDocSummary);
      expect(fs.existsSync(badDocSummary)).toBe(true);

      // (d) P2-2: --doctor + --max-budget-pct + --bundle-out + verifyReleaseBundle passes end-to-end,
      // and Stage 3 ceiling failure halts BEFORE Stage 4 diff, and AbortSignal aborts Stage 0b cleanly!
      const c24BundleDir = path.join(liveReleaseDir, 'c24-handoff');
      const bundleCutRep = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'c24-bundle.tar.gz'),
          bundleOut: c24BundleDir,
          doctor: true,
          maxBudgetPct: 99,
          runners: {
            runDoctor: (docOpts: Parameters<typeof runReleaseDoctor>[0]) =>
              runReleaseDoctor({
                ...docOpts,
                env: { ...process.env, NIGHTCODEX_PREFLIGHT_INNER: undefined },
              }),
            runPreflight: async () => makeStubPreflight(),
          },
        },
        REPO_ROOT,
      );
      expect(bundleCutRep.ok, bundleCutRep.failureReasons.join('\n')).toBe(true);
      const bundleVerifyRes = verifyReleaseBundle({ bundleDir: c24BundleDir });
      expect(bundleVerifyRes.ok, bundleVerifyRes.errors.join('\n')).toBe(true);

      let diffCalledAfterCeilingFail = false;
      const ceilingBeforeDiffRep = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'ceiling-before-diff.tar.gz'),
          diffBase: c24BundleDir,
          maxBudgetPct: 50,
          runners: {
            runPreflight: async () => makeStubPreflight(),
            runDiff: () => {
              diffCalledAfterCeilingFail = true;
              throw new Error('diff must not run after Stage 3 ceiling failure');
            },
          },
        },
        REPO_ROOT,
      );
      expect(diffCalledAfterCeilingFail).toBe(false);
      expect(ceilingBeforeDiffRep.steps.find((s) => s.id === 'diff')?.status).toBe('skipped');

      const acStage0b = new AbortController();
      await expect(
        runReleaseCut(
          {
            mode: 'fast',
            outDir: liveDist,
            outFile: path.join(liveReleaseDir, 'abort-doc.tar.gz'),
            doctor: true,
            runners: {
              runDoctor: async () => {
                acStage0b.abort();
                throw new Error('doctor aborted');
              },
              runPreflight: async () => makeStubPreflight(),
            },
          },
          REPO_ROOT,
          acStage0b.signal,
        ),
      ).rejects.toThrow(/aborted/i);

      // Commit 24b Retro P0 #1: concurrent/pre-existing directory appearing BEFORE bundleReleaseArtifacts (force=false) MUST NOT be deleted by Stage 7 rollback!
      const raceBundleDir = path.join(liveReleaseDir, 'race-existing-bundle');
      const raceSentinel = path.join(raceBundleDir, 'SENTINEL.txt');
      const raceRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'race-bundle.tar.gz'),
          bundleOut: raceBundleDir,
          bundleForce: false,
          runners: {
            runPreflight: async () => makeStubPreflight(),
            bundleArtifacts: (opts) => {
              // Simulate a concurrent process creating raceBundleDir right before bundleReleaseArtifacts runs
              fs.mkdirSync(raceBundleDir, { recursive: true });
              fs.writeFileSync(raceSentinel, 'DO_NOT_DELETE_ME', 'utf8');
              return bundleReleaseArtifacts(opts);
            },
          },
        },
        REPO_ROOT,
      );
      expect(raceRes.ok).toBe(false);
      expect(fs.existsSync(raceSentinel)).toBe(true);
      expect(fs.readFileSync(raceSentinel, 'utf8')).toBe('DO_NOT_DELETE_ME');

      // Commit 24b Retro P1 #2: --bundle-out <existing> --bundle-force WITHOUT --summary-out MUST restore prior bundle on Stage 7 provenance failure!
      const priorBundleDir = path.join(liveReleaseDir, 'prior-force-no-summary');
      fs.mkdirSync(priorBundleDir, { recursive: true });
      const priorMarker = path.join(priorBundleDir, 'PRIOR_V1.txt');
      fs.writeFileSync(priorMarker, 'PRIOR_VALID_BUNDLE', 'utf8');
      const forceFailNoSummary = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'force-fail-no-summary.tar.gz'),
          bundleOut: priorBundleDir,
          bundleForce: true,
          runners: {
            runPreflight: async () => makeStubPreflight(),
            bundleArtifacts: (opts) => {
              const realBun = bundleReleaseArtifacts(opts);
              return { ...realBun, archiveSha256: '0'.repeat(64) }; // force Stage 7 provenance mismatch!
            },
          },
        },
        REPO_ROOT,
      );
      expect(forceFailNoSummary.ok).toBe(false);
      expect(fs.existsSync(priorMarker)).toBe(true);
      expect(fs.readFileSync(priorMarker, 'utf8')).toBe('PRIOR_VALID_BUNDLE');

      // Commit 24c P1 #1: release:cut --max-budget-pct --report-out --verify-receipt --bundle-out runs
      // zlib.inflateRawSync strictly ONCE across Stages 3 + 6 + 7 (NOT 4x!)
      const c24cArchivePath = path.join(liveReleaseDir, 'c24c-single-inflate.tar.gz');
      const c24cReceiptPath = path.join(liveReleaseDir, 'c24c-single-inflate-receipt.json');
      const c24cBundleDir = path.join(liveReleaseDir, 'c24c-single-inflate-bundle');
      const inflateSpy = vi.spyOn(zlib, 'inflateRawSync');
      try {
        const singleInflateCut = await runReleaseCut(
          {
            mode: 'fast',
            outDir: liveDist,
            outFile: c24cArchivePath,
            maxBudgetPct: 95,
            reportOut: c24cReceiptPath,
            verifyReceipt: true,
            bundleOut: c24cBundleDir,
            runners: {
              runPreflight: async () => makeStubPreflight(),
            },
          },
          REPO_ROOT,
        );
        expect(singleInflateCut.ok, singleInflateCut.failureReasons.join('\n')).toBe(true);
        expect(singleInflateCut.budgetCeiling?.ok).toBe(true);
        // 1x in Stage 2 pack pre-write check + 1x in Stage 3 verify-archive; 0x in Stages 6, 7a, 7b (was 5x!)
        expect(inflateSpy).toHaveBeenCalledTimes(2);
      } finally {
        inflateSpy.mockRestore();
      }

      // Commit 24c P1 #2: Stage 0b rejects doctor ok=true with failed check, and snapshots doctor fields once so Stage 8 --summary-out never crashes
      const failedCheckDoctorRes = await runReleaseCut(
        {
          mode: 'fast',
          doctor: true,
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'c24c-doc-failed-check.tar.gz'),
          runners: {
            runDoctor: async () => ({
              ok: true,
              repoRoot: REPO_ROOT,
              nodeVersion: process.version,
              platform: process.platform,
              requireCleanGit: false,
              checkSmoke: false,
              smokePort: null,
              chromePath: null,
              wallDurationMs: 5,
              passedCount: 4,
              warnedCount: 0,
              failedCount: 0,
              skippedCount: 0,
              checks: [
                {
                  id: 'git-worktree',
                  label: 'Git',
                  status: 'failed',
                  ok: false,
                  durationMs: 2,
                  summary: 'FAIL',
                  details: ['dirty'],
                  remediation: [],
                },
              ],
              failureReasons: [],
              warnings: [],
            }),
            runPreflight: async () => makeStubPreflight(),
          },
        },
        REPO_ROOT,
      );
      expect(failedCheckDoctorRes.ok).toBe(false);
      expect(failedCheckDoctorRes.failureReasons.join('\n')).toMatch(/doctor|git-worktree/i);

      const hostileCheckSummaryPath = path.join(liveReleaseDir, 'c24c-hostile-doc-summary.md');
      let repoRootReads = 0;
      const hostileDocObj = {
        ok: true,
        get repoRoot(): string {
          repoRootReads += 1;
          if (repoRootReads > 1) {
            throw new TypeError('doc-repoRoot-second-read-boom');
          }
          return REPO_ROOT;
        },
        nodeVersion: process.version,
        platform: process.platform,
        requireCleanGit: false,
        checkSmoke: false,
        smokePort: null,
        chromePath: null,
        wallDurationMs: 5,
        passedCount: 1,
        warnedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        checks: [
          Object.defineProperty(
            {
              label: 'Node',
              status: 'passed',
              ok: true,
              durationMs: 1,
              summary: 'PASS',
              details: [],
              remediation: [],
            },
            'id',
            {
              enumerable: true,
              get() {
                throw new TypeError('doc-check-id-boom');
              },
            },
          ),
        ],
        failureReasons: [],
        warnings: [],
      };
      const hostileCheckDocRes = await runReleaseCut(
        {
          mode: 'fast',
          doctor: true,
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'c24c-hostile-doc.tar.gz'),
          summaryOut: hostileCheckSummaryPath,
          runners: {
            runDoctor: async () => hostileDocObj as unknown as Awaited<ReturnType<typeof runReleaseDoctor>>,
            runPreflight: async () => makeStubPreflight(),
          },
        },
        REPO_ROOT,
      );
      expect(hostileCheckDocRes.ok).toBe(false);
      expect(hostileCheckDocRes.doctor).toBeNull();
      expect(fs.existsSync(hostileCheckSummaryPath)).toBe(true);

      // Commit 24c P1 #3: runReleaseCut with throwing getters / has() Proxy traps throws domain Error, never TypeError
      const throwingRunnersCutOpts = Object.defineProperty({}, 'runners', {
        enumerable: true,
        get() {
          throw new TypeError('cut-runners-boom');
        },
      });
      await expect(
        (async () => {
          try {
            await runReleaseCut(
              throwingRunnersCutOpts as unknown as RunReleaseCutOptions,
              REPO_ROOT,
            );
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        })(),
      ).rejects.toThrow(/Invalid cut options/i);

      // Commit 24c P2 #5: Stage 3 --max-budget-pct fallback MUST fail closed when manifestSha256 is malformed non-hex!
      const badShaFallbackRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'c24c-bad-manifest-sha.tar.gz'),
          maxBudgetPct: 95,
          runners: {
            runPreflight: async () => {
              const stub = makeStubPreflight();
              return {
                ...stub,
                buildSummary: {
                  ...stub.buildSummary!,
                  manifestSha256: 'tampered-not-hex',
                },
              };
            },
            verifyArchive: (opts) => ({
              ok: true,
              mode: 'verify',
              archivePath: opts.archivePath,
              sha256FilePath: opts.sha256FilePath ?? `${opts.archivePath}.sha256`,
              archiveBytes: fs.statSync(opts.archivePath).size,
              archiveSha256: crypto.createHash('sha256').update(fs.readFileSync(opts.archivePath)).digest('hex'),
              packageName: buildRes.pass1.manifest.packageName,
              packageVersion: buildRes.pass1.manifest.packageVersion,
              fileCount: buildRes.pass1.manifest.totals.fileCount + 1,
              aggregateSha256: buildRes.pass1.manifest.aggregateSha256,
              budgetsOk: true,
              durationMs: 1,
              errors: [],
            }),
          },
        },
        REPO_ROOT,
      );
      expect(badShaFallbackRes.ok).toBe(false);
      expect(badShaFallbackRes.failureReasons.join('\n')).toMatch(/max-budget-pct|manifest/i);

      // Post-C24c Audit Finding #4 (P2): empty string "" or non-string manifestSha256 MUST fail closed (NOT skip check!)
      for (const badManifestSha of ['', 123 as unknown as string]) {
        const badEmptyShaRes = await runReleaseCut(
          {
            mode: 'fast',
            outDir: liveDist,
            outFile: path.join(liveReleaseDir, `c24c-empty-sha-${typeof badManifestSha}.tar.gz`),
            maxBudgetPct: 95,
            runners: {
              runPreflight: async () => {
                const stub = makeStubPreflight();
                return {
                  ...stub,
                  buildSummary: {
                    ...stub.buildSummary!,
                    manifestSha256: badManifestSha,
                  },
                };
              },
              verifyArchive: (opts) => ({
                ok: true,
                mode: 'verify',
                archivePath: opts.archivePath,
                sha256FilePath: opts.sha256FilePath ?? `${opts.archivePath}.sha256`,
                archiveBytes: fs.statSync(opts.archivePath).size,
                archiveSha256: crypto.createHash('sha256').update(fs.readFileSync(opts.archivePath)).digest('hex'),
                packageName: buildRes.pass1.manifest.packageName,
                packageVersion: buildRes.pass1.manifest.packageVersion,
                fileCount: buildRes.pass1.manifest.totals.fileCount + 1,
                aggregateSha256: buildRes.pass1.manifest.aggregateSha256,
                budgetsOk: true,
                durationMs: 1,
                errors: [],
              }),
            },
          },
          REPO_ROOT,
        );
        expect(badEmptyShaRes.ok).toBe(false);
        expect(badEmptyShaRes.failureReasons.join('\n')).toMatch(/max-budget-pct|manifest/i);
      }

      // Post-C25 Audit P1-1: Stage 3 custom runners.verifyArchive fallback MUST fail closed when
      // preflightReport.buildSummary.manifestSha256 is null (cannot accept forged minimal dist/build-manifest.json)
      const p11Dist = path.join(tmp, 'p11-forged-dist');
      fs.cpSync(liveDist, p11Dist, { recursive: true });
      const p11ArchivePath = path.join(liveReleaseDir, 'p11-forged-manifest.tar.gz');
      const p11Res = await runReleaseCut(
        {
          mode: 'fast',
          outDir: p11Dist,
          outFile: p11ArchivePath,
          maxBudgetPct: 50,
          runners: {
            runPreflight: async () => {
              const stub = makeStubPreflight();
              return {
                ...stub,
                outDir: p11Dist,
                buildSummary: {
                  ...stub.buildSummary!,
                  manifestSha256: null,
                },
              };
            },
            verifyArchive: (opts) => {
              // Simulate a tampered dist/build-manifest.json with valid aggregateSha256 but empty files[] & zeroed totals
              fs.writeFileSync(
                path.join(p11Dist, 'build-manifest.json'),
                JSON.stringify({
                  aggregateSha256: buildRes.pass1.manifest.aggregateSha256,
                  files: [],
                  totals: { jsRawBytes: 0, jsGzipBytes: 0, cssRawBytes: 0, cssGzipBytes: 0 },
                }),
                'utf8',
              );
              return {
                ok: true,
                mode: 'verify',
                archivePath: opts.archivePath,
                sha256FilePath: opts.sha256FilePath ?? `${opts.archivePath}.sha256`,
                archiveBytes: fs.statSync(opts.archivePath).size,
                archiveSha256: crypto.createHash('sha256').update(fs.readFileSync(opts.archivePath)).digest('hex'),
                packageName: buildRes.pass1.manifest.packageName,
                packageVersion: buildRes.pass1.manifest.packageVersion,
                fileCount: buildRes.pass1.manifest.totals.fileCount + 1,
                aggregateSha256: buildRes.pass1.manifest.aggregateSha256,
                budgetsOk: true,
                durationMs: 1,
                errors: [],
              };
            },
          },
        },
        REPO_ROOT,
      );
      expect(p11Res.ok).toBe(false);
      expect(p11Res.budgetCeiling).toBeNull();
      expect(p11Res.failureReasons.join('\n')).toMatch(/max-budget-pct|manifest/i);

      // Post-C25 Audit P2-2: Stage 0b MUST reject ok=true with empty checks[] or count mismatch, and reject non-finite smokePort
      const emptyChecksDocRes = await runReleaseCut(
        {
          mode: 'fast',
          doctor: true,
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'p22-empty-checks.tar.gz'),
          runners: {
            runDoctor: async () => ({
              ok: true,
              repoRoot: REPO_ROOT,
              nodeVersion: process.version,
              platform: process.platform,
              requireCleanGit: false,
              checkSmoke: false,
              smokePort: null,
              chromePath: null,
              wallDurationMs: 5,
              passedCount: 5,
              warnedCount: 0,
              failedCount: 0,
              skippedCount: 0,
              checks: [],
              failureReasons: [],
              warnings: [],
            }),
            runPreflight: async () => makeStubPreflight(),
          },
        },
        REPO_ROOT,
      );
      expect(emptyChecksDocRes.ok).toBe(false);
      expect(emptyChecksDocRes.failureReasons.join('\n')).toMatch(/checks/i);

      const nanPortDocRes = await runReleaseCut(
        {
          mode: 'fast',
          doctor: true,
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'p22-nan-port.tar.gz'),
          runners: {
            runDoctor: async () => ({
              ok: false,
              repoRoot: REPO_ROOT,
              nodeVersion: process.version,
              platform: process.platform,
              requireCleanGit: false,
              checkSmoke: true,
              smokePort: Number.NaN,
              chromePath: null,
              wallDurationMs: 5,
              passedCount: 4,
              warnedCount: 0,
              failedCount: 1,
              skippedCount: 0,
              checks: [],
              failureReasons: ['bad port'],
              warnings: [],
            }),
            runPreflight: async () => makeStubPreflight(),
          },
        },
        REPO_ROOT,
      );
      expect(nanPortDocRes.ok).toBe(false);
      expect(nanPortDocRes.doctor).toBeNull();

      // Post-C25 Audit P2-3: Stage 4 diff summary MUST NOT emit "+n/a kB" or "n/a kB" on non-finite deltaDecimalKb
      const realDiffForP23 = runReleaseDiff({ basePath: c24BundleDir, headPath: liveDist }, REPO_ROOT);
      const nonFiniteDiffRes = await runReleaseCut(
        {
          mode: 'fast',
          outDir: liveDist,
          outFile: path.join(liveReleaseDir, 'p23-nonfinite-diff.tar.gz'),
          diffBase: c24BundleDir,
          runners: {
            runPreflight: async () => makeStubPreflight(),
            runDiff: () => ({
              ...realDiffForP23,
              head: {
                ...realDiffForP23.head,
                aggregateSha256: buildRes.pass1.manifest.aggregateSha256,
              },
              totalsDiff: {
                ...realDiffForP23.totalsDiff,
                jsRawBytes: {
                  ...realDiffForP23.totalsDiff.jsRawBytes,
                  deltaDecimalKb: Number.POSITIVE_INFINITY,
                },
                jsGzipBytes: {
                  ...realDiffForP23.totalsDiff.jsGzipBytes,
                  deltaDecimalKb: Number.NaN,
                },
              },
            }),
          },
        },
        REPO_ROOT,
      );
      const diffStepSummary = nonFiniteDiffRes.steps.find((s) => s.id === 'diff')?.summary ?? '';
      expect(diffStepSummary).not.toContain('+n/a');
      expect(diffStepSummary).not.toContain('n/a kB');
      expect(diffStepSummary).toContain('jsRaw=n/a');
      expect(diffStepSummary).toContain('jsGzip=n/a');

      // R4 #5 (P2): release:cut --diff-base --max-budget-pct --report-out --verify-receipt --bundle-out
      // MUST NOT re-inflate the already-verified head archive in Stage 4 diff (still strictly 2x inflate total!)
      const r4DiffBaseDist = path.join(tmp, 'r4-diff-base-dist');
      fs.cpSync(liveDist, r4DiffBaseDist, { recursive: true });
      const r4InflateSpy = vi.spyOn(zlib, 'inflateRawSync');
      try {
        const r4DiffCut = await runReleaseCut(
          {
            mode: 'fast',
            outDir: liveDist,
            outFile: path.join(liveReleaseDir, 'r4-zero-extra-inflate.tar.gz'),
            diffBase: r4DiffBaseDist,
            maxBudgetPct: 95,
            reportOut: path.join(liveReleaseDir, 'r4-zero-extra-inflate-receipt.json'),
            verifyReceipt: true,
            bundleOut: path.join(liveReleaseDir, 'r4-zero-extra-inflate-bundle'),
            runners: {
              runPreflight: async () => makeStubPreflight(),
            },
          },
          REPO_ROOT,
        );
        expect(r4DiffCut.ok, r4DiffCut.failureReasons.join('\n')).toBe(true);
        expect(r4DiffCut.diff?.ok).toBe(true);
        expect(r4DiffCut.diff?.head.inputKind).toBe('tar-gz');
        expect(r4DiffCut.diff?.head.aggregateSha256).toBe(buildRes.pass1.manifest.aggregateSha256);
        // 1x Stage 2 pack pre-write check + 1x Stage 3 verify-archive; 0x in Stage 4 diff, Stage 6, Stage 7a/7b!
        expect(r4InflateSpy).toHaveBeenCalledTimes(2);
      } finally {
        r4InflateSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 25d (Retro F3b): Stage 3 summary, formatCutHumanReport & formatCutMarkdownReport preserve high-precision peakUtilizationPct and avoid n/a ms', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-cut-c25d-'));
    try {
      const distDir = path.join(tmp, 'dist');
      const releaseDir = path.join(tmp, 'release');
      fs.mkdirSync(distDir, { recursive: true });
      fs.mkdirSync(releaseDir, { recursive: true });

      const baseCutRep: ReleaseCutReport = {
        ok: false,
        mode: 'fast',
        repoRoot: REPO_ROOT,
        outDir: distDir,
        releaseDir,
        outFile: null,
        reportOutPath: null,
        summaryOutPath: null,
        bundleOut: null,
        archivePath: null,
        sha256FilePath: null,
        archiveSha256: null,
        aggregateSha256: null,
        packageName: 'nightcodex',
        packageVersion: '0.1.0',
        maxBudgetPct: 80,
        budgetCeiling: {
          ok: false,
          maxBudgetPct: 80,
          evaluatedEntryCount: 1,
          peakUtilizationPct: 80.0004,
          violations: [
            {
              scope: 'total',
              target: 'JS',
              metric: 'raw',
              actualBytes: 800_004,
              limitBytes: 1_000_000,
              utilizationPct: 80.0004,
              message:
                'Total JS raw utilization 80.0004% (800.004 / 1000.00 kB) exceeds --max-budget-pct 80%.',
            },
          ],
        },
        wallDurationMs: Number.NaN,
        steps: [
          {
            id: 'preflight',
            label: 'Preflight',
            status: 'passed',
            ok: true,
            durationMs: Number.NaN,
            summary: 'PASS',
            errors: [],
          },
        ],
        doctor: null,
        preflight: null,
        pack: null,
        verifyArchive: null,
        diff: null,
        smoke: null,
        receiptVerification: null,
        bundle: null,
        failureReasons: ['Total JS raw utilization 80.0004% exceeds --max-budget-pct 80%.'],
      };
      const failHuman = formatCutHumanReport(baseCutRep);
      const failMd = formatCutMarkdownReport(baseCutRep);
      expect(failHuman).toContain('peak=80.0004%');
      expect(failHuman).not.toContain('peak=80.00%');
      expect(failHuman).not.toContain('n/a ms');
      expect(failMd).toContain('peak=`80.0004%`');
      expect(failMd).not.toContain('peak=`80.00%`');
      expect(failMd).not.toContain('n/a ms');

      const passHighPrecRep: ReleaseCutReport = {
        ...baseCutRep,
        ok: true,
        wallDurationMs: 10,
        maxBudgetPct: 80.007,
        budgetCeiling: {
          ok: true,
          maxBudgetPct: 80.007,
          evaluatedEntryCount: 1,
          peakUtilizationPct: 80.006,
          violations: [],
        },
        failureReasons: [],
      };
      expect(formatCutHumanReport(passHighPrecRep)).toContain('peak=80.006%');
      expect(formatCutMarkdownReport(passHighPrecRep)).toContain('peak=`80.006%`');

      // Stage 3 verify-archive summary: index chunk at 20_002 / 25_000 = 80.008% vs maxBudgetPct = 80.009%
      const chunkFiles = DEFAULT_RELEASE_BUDGETS.requiredChunks
        .map((chunkName, idx) => {
          const rawBytes = chunkName === 'index' ? 20_002 : 100;
          const gzipBytes = 50;
          const sha256 = crypto
            .createHash('sha256')
            .update(`${chunkName}-${idx}`)
            .digest('hex');
          return {
            path: `assets/${chunkName}-12345678.js`,
            kind: 'js' as const,
            rawBytes,
            decimalKb: Math.round((rawBytes / 1000) * 100) / 100,
            gzipBytes,
            gzipDecimalKb: Math.round((gzipBytes / 1000) * 100) / 100,
            sha256,
          };
        })
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const totalJsRaw = chunkFiles.reduce((acc, f) => acc + f.rawBytes, 0);
      const totalJsGzip = chunkFiles.reduce((acc, f) => acc + f.gzipBytes, 0);
      const aggHash = crypto.createHash('sha256');
      for (const f of chunkFiles) {
        aggHash.update(`${f.path}\x00${f.rawBytes}\x00${f.sha256}\n`, 'utf8');
      }
      const aggregateSha256 = aggHash.digest('hex');
      const syntheticManifest: BuildManifest = {
        schemaVersion: 1,
        packageName: 'nightcodex',
        packageVersion: '0.1.0',
        base: './',
        phaserVersion: '3.90.0',
        viteVersion: '8.4.0',
        entry: {
          html: 'index.html',
          scripts: ['./assets/index-12345678.js'],
          stylesheets: [],
        },
        totals: {
          fileCount: chunkFiles.length,
          rawBytes: totalJsRaw,
          decimalKb: Math.round((totalJsRaw / 1000) * 100) / 100,
          gzipBytes: totalJsGzip,
          gzipDecimalKb: Math.round((totalJsGzip / 1000) * 100) / 100,
          jsRawBytes: totalJsRaw,
          jsGzipBytes: totalJsGzip,
          cssRawBytes: 0,
          cssGzipBytes: 0,
          htmlRawBytes: 0,
          htmlGzipBytes: 0,
        },
        files: chunkFiles,
        aggregateSha256,
      };
      const manifestRaw = JSON.stringify(syntheticManifest, null, 2);
      fs.writeFileSync(path.join(distDir, 'build-manifest.json'), manifestRaw, 'utf8');
      const manifestSha256 = crypto.createHash('sha256').update(manifestRaw, 'utf8').digest('hex');
      const outArchivePath = path.join(releaseDir, 'c25d-f3b.tar.gz');
      const outShaPath = `${outArchivePath}.sha256`;
      const archiveSha = 'a'.repeat(64);

      const stage3Cut = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          outFile: outArchivePath,
          maxBudgetPct: 80.009,
          runners: {
            runPreflight: async () => ({
              ok: true,
              mode: 'fast',
              repoRoot: REPO_ROOT,
              outDir: distDir,
              wallDurationMs: 1,
              steps: [],
              buildSummary: {
                ok: true,
                reproducible: true,
                budgetsOk: true,
                aggregateSha256,
                manifestSha256,
              },
              failureReasons: [],
            }),
            packArchive: () => ({
              ok: true,
              mode: 'pack' as const,
              distDir,
              archivePath: outArchivePath,
              sha256FilePath: outShaPath,
              archiveSha256: archiveSha,
              archiveBytes: 1024,
              fileCount: chunkFiles.length + 1,
              packageName: 'nightcodex',
              packageVersion: '0.1.0',
              aggregateSha256,
              durationMs: 1,
              errors: [],
            }),
            verifyArchive: () => ({
              ok: true,
              mode: 'verify' as const,
              archivePath: outArchivePath,
              sha256FilePath: outShaPath,
              archiveSha256: archiveSha,
              archiveBytes: 1024,
              fileCount: chunkFiles.length + 1,
              packageName: 'nightcodex',
              packageVersion: '0.1.0',
              aggregateSha256,
              budgetsOk: true,
              durationMs: 1,
              errors: [],
            }),
          },
        },
        REPO_ROOT,
      );
      expect(stage3Cut.ok, stage3Cut.failureReasons.join('\n')).toBe(true);
      expect(stage3Cut.budgetCeiling?.peakUtilizationPct).toBe(80.008);
      const stage3Summary = stage3Cut.steps.find((s) => s.id === 'verify-archive')?.summary ?? '';
      expect(stage3Summary).toContain('ceiling<=80.009% (peak=80.008%)');
      expect(stage3Summary).not.toContain('peak=80.01%');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
