import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { type BuildManifest } from '../tools/release/build';
import { runReleaseCut } from '../tools/release/cut';
import {
  MAX_RELEASE_NOTES_CHUNK_DIFFS,
  MAX_RELEASE_NOTES_GATES,
  NORMALIZED_RECEIPT_FILENAME,
  RELEASE_NOTES_FILENAME,
  SHA256SUMS_FILENAME,
  bundleReleaseArtifacts,
  formatBundleHumanReport,
  formatBundleUsage,
  formatBundleVerifyHumanReport,
  parseBundleCliArgs,
  renderReleaseNotesMarkdown,
  verifyReleaseBundle,
  verifySha256SumsManifest,
  type ReleaseBundleReport,
  type ReleaseBundleVerifyReport,
  type ReleaseNotesDiffSummary,
} from '../tools/release/bundle';
import { diffReleaseManifests } from '../tools/release/diff';
import {
  buildDeterministicTarGz,
  formatSha256FileLine,
  parseAndValidateDeterministicTarGz,
  verifyReleaseArchive,
  type TarInputEntry,
} from '../tools/release/pack';
import {
  auditOriginalityRedline,
  auditReleaseToolsCodeQuality,
  auditSimImportPurity,
} from '../tools/release/preflight';
import { verifyReleaseReceipt } from '../tools/release/verify-receipt';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const BUNDLE_CLI_PATH = path.join(REPO_ROOT, 'tools', 'release', 'bundle.ts');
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
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

function makeSyntheticPng(width: number, height: number, extraPayloadBytes: number = 64): Buffer {
  const buf = Buffer.alloc(33 + extraPayloadBytes, 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 4, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  buf[26] = 0;
  buf[27] = 0;
  buf[28] = 0;
  buf.writeUInt32BE(zlib.crc32(buf.subarray(12, 29)), 29);
  for (let i = 33; i < buf.byteLength; i += 1) {
    buf[i] = (i * 29 + 7) & 0xff;
  }
  return buf;
}

interface SyntheticArchiveFixture {
  readonly archivePath: string;
  readonly sha256FilePath: string;
  readonly archiveSha256: string;
  readonly aggregateSha256: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly fileCount: number;
  readonly archiveBytes: number;
}

function createSyntheticArchive(
  outDir: string,
  opts?: {
    readonly packageName?: string;
    readonly packageVersion?: string;
    readonly variantTag?: string;
  },
): SyntheticArchiveFixture {
  const packageName = opts?.packageName ?? 'nightcodex';
  const packageVersion = opts?.packageVersion ?? '0.1.0';
  const variantTag = opts?.variantTag ?? 'bundle-v1';

  const baseFiles = new Map<string, Buffer>();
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
    const body =
      prefix === 'vendor-phaser'
        ? `/* Phaser 3.90.0 banner https://phaser.io (${variantTag}) */\nexport const phaserCore = 1;\n`
        : `export const chunk_${prefix.replace(/-/g, '_')} = "${variantTag}";\n`;
    baseFiles.set(filePath, Buffer.from(body, 'utf8'));
    if (prefix !== 'index') {
      viteManifest[`_${prefix}`] = { file: filePath };
    }
  }

  baseFiles.set(
    'assets/index-CCC11111.css',
    Buffer.from(`body { background: #0B0F1A; color: #EDE6D6; /* ${variantTag} */ }\n`, 'utf8'),
  );
  baseFiles.set(
    '.vite/manifest.json',
    Buffer.from(`${JSON.stringify(viteManifest, null, 2)}\n`, 'utf8'),
  );
  baseFiles.set(
    '.vite/license.md',
    Buffer.from('# Licenses\n\n## phaser@3.90.0\nMIT License — Phaser\n', 'utf8'),
  );
  baseFiles.set(
    'index.html',
    Buffer.from(
      [
        '<!doctype html>',
        '<html lang="zh-CN">',
        '<head>',
        '  <meta charset="UTF-8" />',
        '  <link rel="stylesheet" href="./assets/index-CCC11111.css" />',
        '  <script type="module" src="./assets/index-AAA11111.js"></script>',
        '</head>',
        '<body><div id="app"></div></body>',
        '</html>',
        '',
      ].join('\n'),
      'utf8',
    ),
  );

  const sortedPaths = [...baseFiles.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const filesMeta = sortedPaths.map((relPath) => {
    const buf = baseFiles.get(relPath)!;
    const rawBytes = buf.byteLength;
    const gzipBytes = zlib.gzipSync(buf, { level: 9 }).byteLength;
    const kind =
      relPath === 'index.html'
        ? 'html'
        : relPath === '.vite/manifest.json'
          ? 'manifest'
          : relPath === '.vite/license.md'
            ? 'license'
            : relPath.endsWith('.js')
              ? 'js'
              : relPath.endsWith('.css')
                ? 'css'
                : 'other';
    return {
      path: relPath,
      kind: kind as BuildManifest['files'][number]['kind'],
      rawBytes,
      decimalKb: toDecimalKb(rawBytes),
      gzipBytes,
      gzipDecimalKb: toDecimalKb(gzipBytes),
      sha256: sha256Hex(buf),
    };
  });

  const aggregateHash = crypto.createHash('sha256');
  for (const f of filesMeta) {
    aggregateHash.update(`${f.path}\0${f.rawBytes}\0${f.sha256}\n`);
  }
  const aggregateSha256 = aggregateHash.digest('hex');

  const sumBy = (pred: (f: (typeof filesMeta)[number]) => boolean) => {
    let rawBytes = 0;
    let gzipBytes = 0;
    for (const f of filesMeta) {
      if (pred(f)) {
        rawBytes += f.rawBytes;
        gzipBytes += f.gzipBytes;
      }
    }
    return { rawBytes, gzipBytes };
  };
  const allTotals = sumBy(() => true);
  const jsTotals = sumBy((f) => f.kind === 'js');
  const cssTotals = sumBy((f) => f.kind === 'css');
  const htmlTotals = sumBy((f) => f.kind === 'html');

  const manifest: BuildManifest = {
    schemaVersion: 1,
    packageName,
    packageVersion,
    base: './',
    viteVersion: '8.4.0',
    phaserVersion: '3.90.0',
    entry: {
      html: 'index.html',
      scripts: ['./assets/index-AAA11111.js'],
      stylesheets: ['./assets/index-CCC11111.css'],
    },
    totals: {
      fileCount: filesMeta.length,
      rawBytes: allTotals.rawBytes,
      decimalKb: toDecimalKb(allTotals.rawBytes),
      gzipBytes: allTotals.gzipBytes,
      gzipDecimalKb: toDecimalKb(allTotals.gzipBytes),
      jsRawBytes: jsTotals.rawBytes,
      jsGzipBytes: jsTotals.gzipBytes,
      cssRawBytes: cssTotals.rawBytes,
      cssGzipBytes: cssTotals.gzipBytes,
      htmlRawBytes: htmlTotals.rawBytes,
      htmlGzipBytes: htmlTotals.gzipBytes,
    },
    aggregateSha256,
    files: filesMeta,
  };

  baseFiles.set('build-manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));
  const tarEntries: TarInputEntry[] = [...baseFiles.entries()].map(([p, content]) => ({
    path: p,
    content,
  }));

  fs.mkdirSync(outDir, { recursive: true });
  const filename = `${packageName}-${packageVersion}.tar.gz`;
  const archivePath = path.join(outDir, filename);
  const sha256FilePath = `${archivePath}.sha256`;

  const gzBuf = buildDeterministicTarGz(tarEntries);
  const archiveSha256 = sha256Hex(gzBuf);
  fs.writeFileSync(archivePath, gzBuf);
  fs.writeFileSync(sha256FilePath, formatSha256FileLine(archiveSha256, filename), 'utf8');

  const check = verifyReleaseArchive({ archivePath, sha256FilePath });
  if (!check.ok || !check.budgetsOk) {
    throw new Error(`Synthetic archive fixture is invalid: ${check.errors.join('; ')}`);
  }

  return {
    archivePath,
    sha256FilePath,
    archiveSha256,
    aggregateSha256,
    packageName,
    packageVersion,
    fileCount: check.fileCount,
    archiveBytes: check.archiveBytes,
  };
}

interface SyntheticScreenshotFixture {
  readonly outputDir: string;
  readonly files: ReadonlyArray<{
    readonly kind: 'explore' | 'battle' | 'final';
    readonly filename: string;
    readonly filePath: string;
    readonly sourceTag: string;
    readonly bytes: number;
  }>;
}

function createSyntheticScreenshots(
  screensDir: string,
  dims?: { readonly width: number; readonly height: number },
): SyntheticScreenshotFixture {
  fs.mkdirSync(screensDir, { recursive: true });
  const width = dims?.width ?? 1280;
  const height = dims?.height ?? 720;
  const specs: ReadonlyArray<{
    readonly kind: 'explore' | 'battle' | 'final';
    readonly filename: string;
    readonly extraBytes: number;
  }> = [
    { kind: 'explore', filename: 'nightcodex-explore.png', extraBytes: 120 },
    { kind: 'battle', filename: 'nightcodex-battle.png', extraBytes: 180 },
    { kind: 'final', filename: 'nightcodex-final.png', extraBytes: 240 },
  ];

  const files = specs.map((spec) => {
    const png = makeSyntheticPng(width, height, spec.extraBytes);
    const filePath = path.join(screensDir, spec.filename);
    fs.writeFileSync(filePath, png);
    return {
      kind: spec.kind,
      filename: spec.filename,
      filePath,
      sourceTag: `tag-${spec.kind}`,
      bytes: png.byteLength,
    };
  });

  return { outputDir: screensDir, files };
}

function buildValidReceiptObject(params: {
  readonly archive: SyntheticArchiveFixture;
  readonly mode?: 'fast' | 'full';
  readonly includeSmoke?: boolean;
  readonly includeDiff?: boolean;
  readonly screenshots?: SyntheticScreenshotFixture | null;
  readonly receiptPath?: string | null;
}): Record<string, unknown> {
  const mode = params.mode ?? 'full';
  const includeSmoke = params.includeSmoke ?? params.screenshots !== undefined;
  const includeDiff = params.includeDiff ?? false;
  const shots = params.screenshots ?? null;

  const steps: Record<string, unknown>[] = [
    {
      id: 'preflight',
      label: 'Release Preflight',
      status: 'passed',
      ok: true,
      durationMs: 120.5,
      summary: 'PASS (9/9 gates)',
      errors: [],
    },
    {
      id: 'pack',
      label: 'Deterministic Pack',
      status: 'passed',
      ok: true,
      durationMs: 35.2,
      summary: 'PASS',
      errors: [],
    },
    {
      id: 'verify-archive',
      label: 'Independent Archive Verify',
      status: 'passed',
      ok: true,
      durationMs: 28.4,
      summary: 'PASS',
      errors: [],
    },
    {
      id: 'diff',
      label: 'Cross-Release Diff',
      status: includeDiff ? 'passed' : 'skipped',
      ok: true,
      durationMs: includeDiff ? 18.0 : 0,
      summary: includeDiff ? 'PASS (JS raw +1.50 kB)' : 'SKIPPED (no --diff-base provided)',
      errors: [],
    },
    {
      id: 'smoke',
      label: 'Live Preview Smoke',
      status: includeSmoke ? 'passed' : 'skipped',
      ok: true,
      durationMs: includeSmoke ? 850.0 : 0,
      summary: includeSmoke ? 'PASS' : 'SKIPPED (--smoke not enabled)',
      errors: [],
    },
  ];

  const baseSha = sha256Hex('baseline-release-v0.0.9');

  return {
    ok: true,
    mode,
    repoRoot: REPO_ROOT,
    outDir: path.join(REPO_ROOT, 'dist'),
    releaseDir: path.dirname(params.archive.archivePath),
    outFile: null,
    reportOutPath: params.receiptPath ?? null,
    archivePath: params.archive.archivePath,
    sha256FilePath: params.archive.sha256FilePath,
    archiveSha256: params.archive.archiveSha256,
    aggregateSha256: params.archive.aggregateSha256,
    packageName: params.archive.packageName,
    packageVersion: params.archive.packageVersion,
    wallDurationMs: 1034.1,
    steps,
    preflight: {
      ok: true,
      mode,
      buildSummary: {
        ok: true,
        reproducible: true,
        budgetsOk: true,
        aggregateSha256: params.archive.aggregateSha256,
        manifestSha256: sha256Hex('manifest'),
      },
      failureReasons: [],
    },
    pack: {
      ok: true,
      mode: 'pack',
      archivePath: params.archive.archivePath,
      sha256FilePath: params.archive.sha256FilePath,
      packageName: params.archive.packageName,
      packageVersion: params.archive.packageVersion,
      fileCount: params.archive.fileCount,
      archiveBytes: params.archive.archiveBytes,
      archiveSha256: params.archive.archiveSha256,
      aggregateSha256: params.archive.aggregateSha256,
      errors: [],
    },
    verifyArchive: {
      ok: true,
      mode: 'verify',
      archivePath: params.archive.archivePath,
      sha256FilePath: params.archive.sha256FilePath,
      archiveBytes: params.archive.archiveBytes,
      archiveSha256: params.archive.archiveSha256,
      packageName: params.archive.packageName,
      packageVersion: params.archive.packageVersion,
      fileCount: params.archive.fileCount,
      aggregateSha256: params.archive.aggregateSha256,
      budgetsOk: true,
      errors: [],
    },
    diff: includeDiff
      ? {
          ok: true,
          base: {
            packageName: params.archive.packageName,
            packageVersion: '0.0.9',
            aggregateSha256: baseSha,
          },
          head: {
            packageName: params.archive.packageName,
            packageVersion: params.archive.packageVersion,
            aggregateSha256: params.archive.aggregateSha256,
          },
          summary: {
            addedChunks: 0,
            removedChunks: 0,
            regressedChunks: 1,
            improvedChunks: 2,
            unchangedChunks: 8,
            overBudgetChunks: 0,
          },
          totalsDiff: {
            jsRawBytes: {
              baseDecimalKb: 410.0,
              headDecimalKb: 411.5,
              deltaDecimalKb: 1.5,
            },
            jsGzipBytes: {
              baseDecimalKb: 120.0,
              headDecimalKb: 119.25,
              deltaDecimalKb: -0.75,
            },
          },
          headBudgets: { ok: true, evaluatedChunkCount: 11, violations: [] },
          gates: { ok: true, checks: [], failures: [] },
        }
      : null,
    smoke: includeSmoke
      ? {
          ok: true,
          archive: {
            archivePath: params.archive.archivePath,
            sha256FilePath: params.archive.sha256FilePath,
            archiveSha256: params.archive.archiveSha256,
            aggregateSha256: params.archive.aggregateSha256,
            fileCount: params.archive.fileCount,
          },
          rootPreview: {
            ok: true,
            screenshots:
              shots !== null
                ? {
                    passed: true,
                    timestamp: '2026-12-12T02:00:00.000Z',
                    outputDir: shots.outputDir,
                    files: shots.files,
                    errorCount: 0,
                    desyncErrorCount: 0,
                    failureReasons: [],
                  }
                : null,
          },
          subpath: { ok: true },
          devParitySkipped: true,
          devParity: null,
          failureReasons: [],
        }
      : null,
    failureReasons: [],
  };
}

function writeReceipt(filePath: string, obj: unknown): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  return filePath;
}

describe('parseBundleCliArgs', () => {
  it('parses positional receipt path, --out-dir, and all optional flags cleanly', () => {
    const cwd = os.tmpdir();
    const parsed = parseBundleCliArgs(
      [
        'rel/cut-report.json',
        '--out-dir',
        'rel/handoff',
        '--source-bundle-dir',
        'rel/src-bundle',
        '--screenshots-dir=rel/screens',
        '--require-full',
        '--require-smoke',
        '--require-screenshots',
        '--force',
        '--json',
      ],
      cwd,
    );
    expect(parsed).toEqual({
      mode: 'bundle',
      verifyBundleDir: null,
      receiptPath: path.resolve(cwd, 'rel/cut-report.json'),
      outDir: path.resolve(cwd, 'rel/handoff'),
      sourceBundleDir: path.resolve(cwd, 'rel/src-bundle'),
      screenshotsDir: path.resolve(cwd, 'rel/screens'),
      requireFull: true,
      requireSmoke: true,
      requireScreenshots: true,
      force: true,
      json: true,
      help: false,
    });
  });

  it('supports --receipt/--receipt=, --out-dir=, --source-bundle-dir=, and allows --help/-h without required paths', () => {
    const cwd = os.tmpdir();
    expect(
      parseBundleCliArgs(
        ['--receipt', 'a.json', '--out-dir=out/bundle', '--source-bundle-dir=src/b'],
        cwd,
      ),
    ).toMatchObject({
      receiptPath: path.resolve(cwd, 'a.json'),
      outDir: path.resolve(cwd, 'out/bundle'),
      sourceBundleDir: path.resolve(cwd, 'src/b'),
      help: false,
    });
    expect(parseBundleCliArgs(['--receipt=a.json', '--out-dir', 'out'], cwd)).toMatchObject({
      receiptPath: path.resolve(cwd, 'a.json'),
      outDir: path.resolve(cwd, 'out'),
    });
    expect(parseBundleCliArgs(['--help'], cwd)).toEqual({
      mode: 'bundle',
      verifyBundleDir: null,
      receiptPath: null,
      outDir: null,
      sourceBundleDir: null,
      screenshotsDir: null,
      requireFull: false,
      requireSmoke: false,
      requireScreenshots: false,
      force: false,
      json: false,
      help: true,
    });
    expect(parseBundleCliArgs(['-h'], cwd).help).toBe(true);
  });

  it('rejects missing required options, mutual exclusions, duplicates, unknown flags, control chars, bad paths, and Windows unsafe paths', () => {
    const cwd = os.tmpdir();
    expect(() => parseBundleCliArgs([], cwd)).toThrow(/Missing required receipt/i);
    expect(() => parseBundleCliArgs(['a.json'], cwd)).toThrow(/Missing required output directory/i);
    expect(() => parseBundleCliArgs(['--out-dir', 'out'], cwd)).toThrow(/Missing required receipt/i);
    expect(() =>
      parseBundleCliArgs(['--receipt', 'a.json', 'b.json', '--out-dir', 'out'], cwd),
    ).toThrow(/Cannot specify both --receipt and positional/i);
    expect(() => parseBundleCliArgs(['a.json', 'b.json', '--out-dir', 'out'], cwd)).toThrow(
      /Unexpected extra positional/i,
    );
    expect(() =>
      parseBundleCliArgs(['--receipt', 'a.json', '--receipt=b.json', '--out-dir', 'out'], cwd),
    ).toThrow(/Duplicate --receipt/i);
    expect(() =>
      parseBundleCliArgs(['a.json', '--out-dir', 'x', '--out-dir=y'], cwd),
    ).toThrow(/Duplicate --out-dir/i);
    expect(() =>
      parseBundleCliArgs(
        ['a.json', '--out-dir', 'o', '--source-bundle-dir', 'x', '--source-bundle-dir=y'],
        cwd,
      ),
    ).toThrow(/Duplicate --source-bundle-dir/i);
    expect(() =>
      parseBundleCliArgs(
        ['a.json', '--out-dir', 'o', '--screenshots-dir', 'x', '--screenshots-dir=y'],
        cwd,
      ),
    ).toThrow(/Duplicate --screenshots-dir/i);
    expect(() =>
      parseBundleCliArgs(['a.json', '--out-dir', 'o', '--force', '--force'], cwd),
    ).toThrow(/Duplicate --force/i);
    expect(() =>
      parseBundleCliArgs(['a.json', '--out-dir', 'o', '--require-full', '--require-full'], cwd),
    ).toThrow(/Duplicate --require-full/i);
    expect(() =>
      parseBundleCliArgs(['a.json', '--out-dir', 'o', '--require-smoke', '--require-smoke'], cwd),
    ).toThrow(/Duplicate --require-smoke/i);
    expect(() =>
      parseBundleCliArgs(
        ['a.json', '--out-dir', 'o', '--require-screenshots', '--require-screenshots'],
        cwd,
      ),
    ).toThrow(/Duplicate --require-screenshots/i);
    expect(() =>
      parseBundleCliArgs(['a.json', '--out-dir', 'o', '--json', '--json'], cwd),
    ).toThrow(/Duplicate --json/i);
    expect(() => parseBundleCliArgs(['--help', '-h'], cwd)).toThrow(/Duplicate --help/i);
    expect(() => parseBundleCliArgs(['a.json', '--out-dir', 'o', '--bogus'], cwd)).toThrow(
      /Unknown CLI flag/i,
    );
    expect(() => parseBundleCliArgs(['a\0.json', '--out-dir', 'o'], cwd)).toThrow(
      /control characters/i,
    );
    expect(() => parseBundleCliArgs(['a.json', '--out-dir', 'o\nbad'], cwd)).toThrow(
      /control characters/i,
    );
    expect(() => parseBundleCliArgs(['--receipt'], cwd)).toThrow(/--receipt requires/i);
    expect(() => parseBundleCliArgs(['--receipt', '--json'], cwd)).toThrow(/--receipt requires/i);
    expect(() => parseBundleCliArgs(['--receipt=', '--out-dir', 'o'], cwd)).toThrow(
      /--receipt requires/i,
    );
    expect(() => parseBundleCliArgs(['a.json', '--out-dir'], cwd)).toThrow(/--out-dir requires/i);
    expect(() => parseBundleCliArgs(['a.json', '--out-dir='], cwd)).toThrow(/--out-dir requires/i);
    expect(() => parseBundleCliArgs(['a.json', '--out-dir', '--force'], cwd)).toThrow(
      /--out-dir requires/i,
    );
    expect(() => parseBundleCliArgs(['--receipt', 'dir/', '--out-dir', 'o'], cwd)).toThrow(
      /not a directory/i,
    );

    if (process.platform === 'win32') {
      for (const badPath of [
        '\\\\attacker\\share\\out',
        '//attacker/share/out',
        '\\\\?\\D:\\out',
        '\\\\??\\D:\\out',
        'C:relative-out',
        'CON',
        'NUL\\sub',
        'COM1\\handoff',
        'bad-dot.\\handoff',
        'stream:ads\\handoff',
      ]) {
        expect(() => parseBundleCliArgs(['a.json', '--out-dir', badPath], 'D:\\work'), badPath).toThrow(
          /Refusing/i,
        );
      }
    }
  });
});

describe('bundleReleaseArtifacts — end-to-end portable handoff bundles', () => {
  it('bundles a full receipt + 3 PNG screenshots + diff summary, passes SHA256SUMS & verifyReleaseReceipt, and stays deterministic on re-bundle', () => {
    const tmp = makeTempDir('nc-bundle-full-');
    try {
      const sourceDir = path.join(tmp, 'source');
      const archive = createSyntheticArchive(sourceDir);
      const screens = createSyntheticScreenshots(path.join(sourceDir, 'raw-screens'));
      const sourceReceiptPath = writeReceipt(
        path.join(sourceDir, 'cut-report-v0.1.0.json'),
        buildValidReceiptObject({
          archive,
          mode: 'full',
          includeSmoke: true,
          includeDiff: true,
          screenshots: screens,
        }),
      );

      const outDir = path.join(tmp, 'handoff-v0.1.0');
      const report = bundleReleaseArtifacts({
        receiptPath: sourceReceiptPath,
        outDir,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });

      expect(report.ok).toBe(true);
      expect(report.errors).toEqual([]);
      expect(report.packageName).toBe('nightcodex');
      expect(report.packageVersion).toBe('0.1.0');
      expect(report.receiptMode).toBe('full');
      expect(report.archiveSha256).toBe(archive.archiveSha256);
      expect(report.aggregateSha256).toBe(archive.aggregateSha256);
      expect(report.archiveBytes).toBe(archive.archiveBytes);
      expect(report.archiveFileCount).toBe(archive.fileCount);
      expect(report.budgetsOk).toBe(true);
      expect(report.smokeIncluded).toBe(true);
      expect(report.screenshotCount).toBe(3);
      expect(report.screensDir).toBe(path.join(report.outDir, 'screens'));
      expect(report.artifacts).toHaveLength(7);

      // Byte-for-byte parity for copied archive, checksum, receipt (normalized to receipt.json), and 3 PNGs
      expect(fs.readFileSync(report.archivePath).equals(fs.readFileSync(archive.archivePath))).toBe(
        true,
      );
      expect(
        fs.readFileSync(report.sha256FilePath).equals(fs.readFileSync(archive.sha256FilePath)),
      ).toBe(true);
      expect(fs.readFileSync(report.receiptPath).equals(fs.readFileSync(sourceReceiptPath))).toBe(
        true,
      );
      expect(path.basename(report.receiptPath)).toBe(NORMALIZED_RECEIPT_FILENAME);
      for (const shot of screens.files) {
        const bundledShot = path.join(report.outDir, 'screens', shot.filename);
        expect(fs.readFileSync(bundledShot).equals(fs.readFileSync(shot.filePath))).toBe(true);
      }

      // Independent SHA256SUMS manifest verification
      const sumsCheck = verifySha256SumsManifest(report.outDir);
      expect(sumsCheck.ok, sumsCheck.errors.join('\n')).toBe(true);
      expect(sumsCheck.verifiedFileCount).toBe(7);
      const sumsText = fs.readFileSync(report.sha256SumsPath, 'utf8');
      expect(sumsText).not.toContain(`  ${SHA256SUMS_FILENAME}`);
      expect(sumsText).toContain(`  ${RELEASE_NOTES_FILENAME}\n`);
      expect(sumsText).toContain(`  ${NORMALIZED_RECEIPT_FILENAME}\n`);
      expect(sumsText).toContain('  screens/nightcodex-explore.png\n');
      expect(sumsText).toContain('  screens/nightcodex-battle.png\n');
      expect(sumsText).toContain('  screens/nightcodex-final.png\n');

      // RELEASE_NOTES.md content check
      const notesText = fs.readFileSync(report.releaseNotesPath, 'utf8');
      expect(notesText).toContain('nightcodex@0.1.0');
      expect(notesText).toContain('`full`');
      expect(notesText).toContain(archive.aggregateSha256);
      expect(notesText).toContain(archive.archiveSha256);
      expect(notesText).toContain(`${archive.archiveBytes} B`);
      expect(notesText).toContain(`\`${archive.fileCount}\` files`);
      expect(notesText).toContain('**Budgets**: `PASS`');
      expect(notesText).toContain('## Diff Summary');
      expect(notesText).toContain('+1.50 kB');
      expect(notesText).toContain('-0.75 kB');
      expect(notesText).toContain('## Smoke & Screenshots Summary');
      expect(notesText).toContain('screens/nightcodex-explore.png');
      expect(notesText).toContain('npm run bundle:release -- --verify <bundle-dir>');
      expect(notesText).toContain('npm run verify:receipt -- <bundle-dir>/receipt.json --bundle-dir <bundle-dir>');
      expect(notesText).not.toContain('npm run verify:receipt -- receipt.json --bundle-dir .');
      expect(notesText).toContain('sha256sum -c SHA256SUMS');

      // Independent offline verify:receipt against committed bundle directory
      const independentVerify = verifyReleaseReceipt({
        receiptPath: path.join(report.outDir, NORMALIZED_RECEIPT_FILENAME),
        bundleDir: report.outDir,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      expect(independentVerify.ok, independentVerify.errors.join('\n')).toBe(true);
      expect(independentVerify.resolutionMode).toBe('relocated');
      expect(independentVerify.screenshots.files).toHaveLength(3);

      // Determinism: re-bundling from the relocated bundle via sourceBundleDir yields byte-identical RELEASE_NOTES.md and SHA256SUMS
      const rebundleOutDir = path.join(tmp, 'rebundled-handoff');
      const rebundleReport = bundleReleaseArtifacts({
        receiptPath: path.join(report.outDir, NORMALIZED_RECEIPT_FILENAME),
        sourceBundleDir: report.outDir,
        outDir: rebundleOutDir,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      expect(rebundleReport.ok).toBe(true);
      expect(
        fs
          .readFileSync(rebundleReport.releaseNotesPath)
          .equals(fs.readFileSync(report.releaseNotesPath)),
      ).toBe(true);
      expect(
        fs
          .readFileSync(rebundleReport.sha256SumsPath)
          .equals(fs.readFileSync(report.sha256SumsPath)),
      ).toBe(true);
      expect(rebundleReport.sha256SumsSha256).toBe(report.sha256SumsSha256);

      // No stray temp stage or backup directories left in parent
      const parentEntries = fs.readdirSync(tmp);
      expect(parentEntries.some((name) => name.startsWith('.nightcodex-bundle-'))).toBe(false);

      // Human report formatting sanity check
      const humanText = formatBundleHumanReport(report);
      expect(humanText).toContain('Nightcodex Release Bundle — PASS');
      expect(humanText).toContain('nightcodex@0.1.0');
      expect(humanText).toContain('Bundled Artifacts (7):');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('bundles a minimal fast receipt without screenshots cleanly (no screens/ directory)', () => {
    const tmp = makeTempDir('nc-bundle-fast-');
    try {
      const sourceDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(sourceDir, { variantTag: 'fast-only' });
      const receiptPath = writeReceipt(
        path.join(sourceDir, 'receipt.json'),
        buildValidReceiptObject({
          archive,
          mode: 'fast',
          includeSmoke: false,
          includeDiff: false,
          screenshots: null,
        }),
      );

      const outDir = path.join(tmp, 'nested', 'dir', 'fast-bundle');
      const report = bundleReleaseArtifacts({
        receiptPath,
        outDir,
      });

      expect(report.ok).toBe(true);
      expect(report.receiptMode).toBe('fast');
      expect(report.smokeIncluded).toBe(false);
      expect(report.screenshotCount).toBe(0);
      expect(report.screensDir).toBeNull();
      expect(report.artifacts).toHaveLength(4);
      expect(fs.existsSync(path.join(report.outDir, 'screens'))).toBe(false);

      const sumsCheck = verifySha256SumsManifest(report.outDir);
      expect(sumsCheck.ok, sumsCheck.errors.join('\n')).toBe(true);
      expect(sumsCheck.verifiedFileCount).toBe(4);

      const notesText = fs.readFileSync(report.releaseNotesPath, 'utf8');
      expect(notesText).toContain('**Mode**: `fast`');
      expect(notesText).toContain('**Preview Smoke**: `NOT INCLUDED`');
      expect(notesText).not.toContain('## Diff Summary');
      expect(notesText).not.toContain('## Smoke & Screenshots Summary');

      const verifyRes = verifyReleaseReceipt({
        receiptPath: path.join(report.outDir, NORMALIZED_RECEIPT_FILENAME),
        bundleDir: report.outDir,
      });
      expect(verifyRes.ok, verifyRes.errors.join('\n')).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('bundles a real runReleaseCut --report-out receipt end-to-end and passes both SHA256SUMS and verify:receipt', async () => {
    const tmp = makeTempDir('nc-bundle-realcut-');
    try {
      const distDir = path.join(tmp, 'dist');
      const relDir = path.join(tmp, 'rel');
      const receiptPath = path.join(relDir, 'cut-receipt.json');
      const seedDir = path.join(tmp, 'seed');
      const fixture = createSyntheticArchive(seedDir, { variantTag: 'real-cut' });

      const parsedArchive = parseAndValidateDeterministicTarGz(fs.readFileSync(fixture.archivePath));
      for (const entry of parsedArchive.files) {
        const dest = path.join(distDir, ...entry.path.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, entry.content);
      }

      const cutReport = await runReleaseCut(
        {
          mode: 'fast',
          outDir: distDir,
          releaseDir: relDir,
          reportOut: receiptPath,
          runners: {
            runPreflight: async ({ outDir }) => ({
              ok: true,
              mode: 'fast',
              repoRoot: REPO_ROOT,
              outDir: outDir ?? distDir,
              wallDurationMs: 10,
              steps: [],
              buildSummary: {
                ok: true,
                reproducible: true,
                budgetsOk: true,
                aggregateSha256: fixture.aggregateSha256,
                manifestSha256: sha256Hex(fs.readFileSync(path.join(distDir, 'build-manifest.json'))),
              },
              failureReasons: [],
            }),
          },
        },
        REPO_ROOT,
      );
      expect(cutReport.ok, cutReport.failureReasons.join('\n')).toBe(true);

      const bundleDir = path.join(tmp, 'handoff');
      const bundleReport = bundleReleaseArtifacts({
        receiptPath,
        outDir: bundleDir,
      });
      expect(bundleReport.ok).toBe(true);
      expect(bundleReport.archiveSha256).toBe(cutReport.archiveSha256);
      expect(bundleReport.aggregateSha256).toBe(cutReport.aggregateSha256);
      expect(verifySha256SumsManifest(bundleDir).ok).toBe(true);
      expect(
        verifyReleaseReceipt({
          receiptPath: path.join(bundleDir, NORMALIZED_RECEIPT_FILENAME),
          bundleDir,
        }).ok,
      ).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('bundleReleaseArtifacts — fail-closed security, overlap, force-replace, and tamper guards', () => {
  it('leaves --out-dir untouched when source receipt is tampered or fails policy gates', () => {
    const tmp = makeTempDir('nc-bundle-failclosed-');
    try {
      const sourceDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(sourceDir);
      const tamperedObj = buildValidReceiptObject({
        archive,
        mode: 'fast',
        includeSmoke: false,
        screenshots: null,
      });
      tamperedObj['archiveSha256'] = '0'.repeat(64);
      const tamperedReceipt = writeReceipt(path.join(sourceDir, 'tampered.json'), tamperedObj);

      // 1. Non-existent --out-dir must NOT be created
      const freshOutDir = path.join(tmp, 'must-not-exist', 'nested-out');
      expect(() =>
        bundleReleaseArtifacts({ receiptPath: tamperedReceipt, outDir: freshOutDir }),
      ).toThrow(/Source release receipt verification failed/i);
      expect(fs.existsSync(path.join(tmp, 'must-not-exist'))).toBe(false);

      // 2. Existing --out-dir with sentinel file must remain untouched even with force=true
      const existingOutDir = path.join(tmp, 'existing-sentinel');
      fs.mkdirSync(existingOutDir, { recursive: true });
      const sentinelFile = path.join(existingOutDir, 'sentinel.txt');
      fs.writeFileSync(sentinelFile, 'keep-me-intact\n', 'utf8');

      expect(() =>
        bundleReleaseArtifacts({
          receiptPath: tamperedReceipt,
          outDir: existingOutDir,
          force: true,
        }),
      ).toThrow(/Source release receipt verification failed/i);
      expect(fs.readFileSync(sentinelFile, 'utf8')).toBe('keep-me-intact\n');

      // 3. Valid fast receipt fails --require-full gate without creating --out-dir
      const fastReceipt = writeReceipt(
        path.join(sourceDir, 'fast.json'),
        buildValidReceiptObject({
          archive,
          mode: 'fast',
          includeSmoke: false,
          screenshots: null,
        }),
      );
      const gatedOutDir = path.join(tmp, 'gated-out');
      expect(() =>
        bundleReleaseArtifacts({
          receiptPath: fastReceipt,
          outDir: gatedOutDir,
          requireFull: true,
        }),
      ).toThrow(/--require-full/i);
      expect(fs.existsSync(gatedOutDir)).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects --out-dir overlapping source receipt, archive, checksum, screenshots dir, or source-bundle-dir', () => {
    const tmp = makeTempDir('nc-bundle-overlap-');
    try {
      const archiveDir = path.join(tmp, 'archives');
      const receiptDir = path.join(tmp, 'receipts');
      const screensDir = path.join(tmp, 'screens');
      const archive = createSyntheticArchive(archiveDir);
      const screens = createSyntheticScreenshots(screensDir);
      const receiptPath = writeReceipt(
        path.join(receiptDir, 'receipt.json'),
        buildValidReceiptObject({
          archive,
          mode: 'full',
          includeSmoke: true,
          screenshots: screens,
        }),
      );

      // Overlaps source receipt parent dir
      expect(() =>
        bundleReleaseArtifacts({ receiptPath, outDir: receiptDir, force: true }),
      ).toThrow(/overlaps source receipt/i);

      // Overlaps source archive dir
      expect(() =>
        bundleReleaseArtifacts({ receiptPath, outDir: archiveDir, force: true }),
      ).toThrow(/overlaps source archive/i);

      // Overlaps source screenshots dir (exact and nested subpath)
      expect(() =>
        bundleReleaseArtifacts({ receiptPath, outDir: screensDir, force: true }),
      ).toThrow(/overlaps source screenshots directory/i);
      expect(() =>
        bundleReleaseArtifacts({
          receiptPath,
          outDir: path.join(screensDir, 'nested'),
          force: true,
        }),
      ).toThrow(/overlaps source screenshots directory/i);

      // Overlaps --source-bundle-dir
      expect(() =>
        bundleReleaseArtifacts({
          receiptPath,
          sourceBundleDir: archiveDir,
          outDir: path.join(archiveDir, 'child'),
          force: true,
        }),
      ).toThrow(/overlaps --source-bundle-dir/i);

      // All source artifacts must still exist intact
      expect(fs.existsSync(receiptPath)).toBe(true);
      expect(fs.existsSync(archive.archivePath)).toBe(true);
      expect(fs.existsSync(screens.files[0]!.filePath)).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects existing --out-dir without --force and atomically replaces it with --force', () => {
    const tmp = makeTempDir('nc-bundle-force-');
    try {
      const sourceDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(sourceDir);
      const receiptPath = writeReceipt(
        path.join(sourceDir, 'receipt.json'),
        buildValidReceiptObject({
          archive,
          mode: 'fast',
          includeSmoke: false,
          screenshots: null,
        }),
      );

      const outDir = path.join(tmp, 'target-handoff');
      fs.mkdirSync(outDir, { recursive: true });
      const oldMarker = path.join(outDir, 'stale-file.txt');
      fs.writeFileSync(oldMarker, 'old-content\n', 'utf8');

      // Without --force: rejected and existing marker preserved
      expect(() => bundleReleaseArtifacts({ receiptPath, outDir, force: false })).toThrow(
        /pass --force/i,
      );
      expect(fs.readFileSync(oldMarker, 'utf8')).toBe('old-content\n');

      // With --force: atomically replaced, old marker removed, bundle passes all verifications
      const report = bundleReleaseArtifacts({ receiptPath, outDir, force: true });
      expect(report.ok).toBe(true);
      expect(fs.existsSync(oldMarker)).toBe(false);
      expect(verifySha256SumsManifest(report.outDir).ok).toBe(true);
      expect(
        verifyReleaseReceipt({
          receiptPath: path.join(report.outDir, NORMALIZED_RECEIPT_FILENAME),
          bundleDir: report.outDir,
        }).ok,
      ).toBe(true);

      // No leftover backup/stage directories in parent
      expect(fs.readdirSync(tmp).some((n) => n.startsWith('.nightcodex-bundle-'))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects unsafe --out-dir targets (repo root, protected dirs, regular file, symlink/junction, Windows reserved/UNC)', () => {
    const tmp = makeTempDir('nc-bundle-unsafe-');
    try {
      const sourceDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(sourceDir);
      const receiptPath = writeReceipt(
        path.join(sourceDir, 'receipt.json'),
        buildValidReceiptObject({
          archive,
          mode: 'fast',
          includeSmoke: false,
          screenshots: null,
        }),
      );

      expect(() => bundleReleaseArtifacts({ receiptPath, outDir: REPO_ROOT })).toThrow(
        /Refusing unsafe outDir/i,
      );
      expect(() =>
        bundleReleaseArtifacts({ receiptPath, outDir: path.join(REPO_ROOT, 'src') }),
      ).toThrow(/protected repository entry/i);

      const regularFileOut = path.join(tmp, 'not-a-dir.txt');
      fs.writeFileSync(regularFileOut, 'file', 'utf8');
      expect(() =>
        bundleReleaseArtifacts({ receiptPath, outDir: regularFileOut, force: true }),
      ).toThrow(/not a directory/i);

      // Symlink/junction directory target & ancestor
      const realTarget = path.join(tmp, 'real-target');
      fs.mkdirSync(realTarget, { recursive: true });
      const linkTarget = path.join(tmp, 'link-target');
      fs.symlinkSync(realTarget, linkTarget, process.platform === 'win32' ? 'junction' : 'dir');
      expect(() =>
        bundleReleaseArtifacts({ receiptPath, outDir: linkTarget, force: true }),
      ).toThrow(/symbolic link/i);
      expect(() =>
        bundleReleaseArtifacts({
          receiptPath,
          outDir: path.join(linkTarget, 'sub-out'),
          force: true,
        }),
      ).toThrow(/symbolic link|junction/i);

      if (process.platform === 'win32') {
        expect(() =>
          bundleReleaseArtifacts({ receiptPath, outDir: '\\\\attacker\\share\\bundle' }),
        ).toThrow(/Refusing/i);
        expect(() => bundleReleaseArtifacts({ receiptPath, outDir: 'C:rel-bundle' })).toThrow(
          /Refusing/i,
        );
        expect(() =>
          bundleReleaseArtifacts({ receiptPath, outDir: path.join(tmp, 'CON') }),
        ).toThrow(/Refusing/i);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('verifySha256SumsManifest & renderReleaseNotesMarkdown unit checks', () => {
  it('detects tampered bytes, missing files, unexpected unlisted files, unsorted entries, self-reference, and symlinks', () => {
    const tmp = makeTempDir('nc-bundle-sums-');
    try {
      const sourceDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(sourceDir);
      const receiptPath = writeReceipt(
        path.join(sourceDir, 'receipt.json'),
        buildValidReceiptObject({
          archive,
          mode: 'fast',
          includeSmoke: false,
          screenshots: null,
        }),
      );

      const makeFreshBundle = (name: string): string => {
        const dest = path.join(tmp, name);
        bundleReleaseArtifacts({ receiptPath, outDir: dest });
        return dest;
      };

      // 1. Tampered file content
      const bTamper = makeFreshBundle('b-tamper');
      fs.appendFileSync(path.join(bTamper, RELEASE_NOTES_FILENAME), 'tamper\n', 'utf8');
      const tamperRes = verifySha256SumsManifest(bTamper);
      expect(tamperRes.ok).toBe(false);
      expect(tamperRes.errors.some((e) => /SHA-256 mismatch/i.test(e))).toBe(true);

      // 2. Unexpected extra file
      const bExtra = makeFreshBundle('b-extra');
      fs.writeFileSync(path.join(bExtra, 'rogue.txt'), 'unlisted', 'utf8');
      const extraRes = verifySha256SumsManifest(bExtra);
      expect(extraRes.ok).toBe(false);
      expect(extraRes.errors.some((e) => /unexpected file/i.test(e))).toBe(true);

      // 3. Missing listed file
      const bMissing = makeFreshBundle('b-missing');
      fs.rmSync(path.join(bMissing, RELEASE_NOTES_FILENAME));
      const missingRes = verifySha256SumsManifest(bMissing);
      expect(missingRes.ok).toBe(false);
      expect(missingRes.errors.some((e) => /missing/i.test(e))).toBe(true);

      // 4. Unsorted SHA256SUMS
      const bUnsorted = makeFreshBundle('b-unsorted');
      const lines = fs
        .readFileSync(path.join(bUnsorted, SHA256SUMS_FILENAME), 'utf8')
        .trimEnd()
        .split('\n');
      fs.writeFileSync(
        path.join(bUnsorted, SHA256SUMS_FILENAME),
        `${[...lines].reverse().join('\n')}\n`,
        'utf8',
      );
      const unsortedRes = verifySha256SumsManifest(bUnsorted);
      expect(unsortedRes.ok).toBe(false);
      expect(unsortedRes.errors.some((e) => /sort order/i.test(e))).toBe(true);

      // 5. Self-listing SHA256SUMS & traversal entry
      const bSelf = makeFreshBundle('b-self');
      fs.appendFileSync(
        path.join(bSelf, SHA256SUMS_FILENAME),
        `${'a'.repeat(64)}  ${SHA256SUMS_FILENAME}\n${'b'.repeat(64)}  ../escape.txt\n`,
        'utf8',
      );
      const selfRes = verifySha256SumsManifest(bSelf);
      expect(selfRes.ok).toBe(false);
      expect(selfRes.errors.some((e) => /must not list "SHA256SUMS"/i.test(e))).toBe(true);
      expect(selfRes.errors.some((e) => /invalid/i.test(e))).toBe(true);

      // 6. Symlink directory inside bundle
      const bSym = makeFreshBundle('b-sym');
      const outside = path.join(tmp, 'outside-dir');
      fs.mkdirSync(outside, { recursive: true });
      fs.symlinkSync(
        outside,
        path.join(bSym, 'linked-dir'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      const symRes = verifySha256SumsManifest(bSym);
      expect(symRes.ok).toBe(false);
      expect(symRes.errors.some((e) => /symbolic link|junction/i.test(e))).toBe(true);

      // 7. Invalid UTF-8 SHA256SUMS and missing trailing newline
      const bBadUtf8 = makeFreshBundle('b-bad-utf8');
      fs.writeFileSync(path.join(bBadUtf8, SHA256SUMS_FILENAME), Buffer.from([0xff, 0xfe, 0x0a]));
      const utf8Res = verifySha256SumsManifest(bBadUtf8);
      expect(utf8Res.ok).toBe(false);
      expect(utf8Res.errors.some((e) => /UTF-8/i.test(e))).toBe(true);

      const bNoNewline = makeFreshBundle('b-no-newline');
      const trimmed = fs.readFileSync(path.join(bNoNewline, SHA256SUMS_FILENAME), 'utf8').trimEnd();
      fs.writeFileSync(path.join(bNoNewline, SHA256SUMS_FILENAME), trimmed, 'utf8');
      const nlRes = verifySha256SumsManifest(bNoNewline);
      expect(nlRes.ok).toBe(false);
      expect(nlRes.errors.some((e) => /trailing newline/i.test(e))).toBe(true);

      // 8. Hostile untrusted { toString: null } in options must not throw TypeError
      const hostileRes = verifySha256SumsManifest(bNoNewline, {
        maxManifestBytes: { toString: null } as unknown as number,
      });
      expect(hostileRes.ok).toBe(false);
      expect(hostileRes.errors.some((e) => /\[Object\]/.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('renders deterministic RELEASE_NOTES.md with required verification commands and sanitized inline text', () => {
    const md = renderReleaseNotesMarkdown({
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      mode: 'full',
      aggregateSha256: 'a'.repeat(64),
      archiveSha256: 'b'.repeat(64),
      archiveFilename: 'nightcodex-0.1.0.tar.gz',
      sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
      archiveBytes: 24500,
      archiveFileCount: 16,
      budgetsOk: true,
      diff: null,
      smoke: null,
    });
    expect(md).toContain('# Release Handoff — `nightcodex@0.1.0`');
    expect(md).toContain('sha256sum -c SHA256SUMS');
    expect(md).toContain('npm run bundle:release -- --verify <bundle-dir>');
    expect(md).toContain('npm run verify:receipt -- <bundle-dir>/receipt.json --bundle-dir <bundle-dir>');
    expect(md).not.toContain('npm run verify:receipt -- receipt.json --bundle-dir .');
    expect(md.endsWith('\n')).toBe(true);
  });
});

describe('bundle CLI subprocess behavior & usage formatting', () => {
  it('supports --help, --json PASS, human PASS, and structured --json errors on invalid CLI/source', () => {
    const tmp = makeTempDir('nc-bundle-cli-');
    try {
      expect(formatBundleUsage()).toContain('--out-dir');
      expect(formatBundleUsage()).toContain('--force');
      expect(formatBundleUsage()).toContain('--verify');

      // --help
      const helpRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, BUNDLE_CLI_PATH, '--help'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(helpRun.status).toBe(0);
      expect(helpRun.stdout).toContain('Portable Release Handoff Bundle CLI');
      expect(stripNodeExperimentalWarnings(helpRun.stderr)).toBe('');

      const srcDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(srcDir);
      const screens = createSyntheticScreenshots(path.join(srcDir, 'screens'));
      const receiptPath = writeReceipt(
        path.join(srcDir, 'receipt.json'),
        buildValidReceiptObject({
          archive,
          mode: 'full',
          includeSmoke: true,
          screenshots: screens,
        }),
      );

      // --json PASS
      const jsonOutDir = path.join(tmp, 'cli-json-out');
      const passJsonRun = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          BUNDLE_CLI_PATH,
          receiptPath,
          '--out-dir',
          jsonOutDir,
          '--require-full',
          '--require-smoke',
          '--require-screenshots',
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(passJsonRun.status, passJsonRun.stderr).toBe(0);
      expect(stripNodeExperimentalWarnings(passJsonRun.stderr)).toBe('');
      const parsedPass = JSON.parse(passJsonRun.stdout) as ReleaseBundleReport;
      expect(parsedPass.ok).toBe(true);
      expect(parsedPass.artifacts).toHaveLength(7);
      expect(verifySha256SumsManifest(jsonOutDir).ok).toBe(true);

      // Human PASS with --force replacing existing outDir
      const passHumanRun = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          BUNDLE_CLI_PATH,
          '--receipt',
          receiptPath,
          '--out-dir',
          jsonOutDir,
          '--force',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(passHumanRun.status, passHumanRun.stderr).toBe(0);
      expect(passHumanRun.stdout).toContain('Nightcodex Release Bundle — PASS');
      expect(stripNodeExperimentalWarnings(passHumanRun.stderr)).toBe('');

      // --json structured error when --out-dir exists without --force
      const dupRun = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          BUNDLE_CLI_PATH,
          receiptPath,
          '--out-dir',
          jsonOutDir,
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(dupRun.status).toBe(1);
      expect(stripNodeExperimentalWarnings(dupRun.stderr)).toBe('');
      const parsedDupErr = JSON.parse(dupRun.stdout) as {
        readonly ok: boolean;
        readonly error: string;
        readonly errors: readonly string[];
      };
      expect(parsedDupErr.ok).toBe(false);
      expect(parsedDupErr.error).toMatch(/pass --force/i);
      expect(parsedDupErr.errors).toEqual([parsedDupErr.error]);

      // --json structured error on unknown flag
      const badFlagJsonRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, BUNDLE_CLI_PATH, '--unknown-flag', '--json'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(badFlagJsonRun.status).toBe(1);
      expect(stripNodeExperimentalWarnings(badFlagJsonRun.stderr)).toBe('');
      const parsedBadFlag = JSON.parse(badFlagJsonRun.stdout) as {
        readonly ok: boolean;
        readonly error: string;
        readonly errors: readonly string[];
      };
      expect(parsedBadFlag.ok).toBe(false);
      expect(parsedBadFlag.error).toMatch(/Unknown CLI flag/i);
      expect(parsedBadFlag.errors).toEqual([parsedBadFlag.error]);

      // Non-JSON error -> stderr Error:, exit 1
      const badFlagRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, BUNDLE_CLI_PATH, '--unknown-flag'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(badFlagRun.status).toBe(1);
      expect(stripNodeExperimentalWarnings(badFlagRun.stderr)).toContain(
        'Error: Unknown CLI flag',
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Release tool hygiene, sim import purity, and originality redline compliance', () => {
  it('passes auditReleaseToolsCodeQuality, auditSimImportPurity, and auditOriginalityRedline with zero violations', () => {
    const quality = auditReleaseToolsCodeQuality(REPO_ROOT);
    expect(quality.ok, quality.violations.join('\n')).toBe(true);
    expect(quality.violations).toEqual([]);

    const simPurity = auditSimImportPurity(REPO_ROOT);
    expect(simPurity.ok, simPurity.violations.join('\n')).toBe(true);
    expect(simPurity.violations).toEqual([]);

    const originality = auditOriginalityRedline(REPO_ROOT);
    expect(originality.ok, originality.violations.join('\n')).toBe(true);
    expect(originality.violations).toEqual([]);
  });

  it('Commit 15 Pre-Audit R1 (Findings #1-#9): fixes RELEASE_NOTES verify cmd & markdown/rounding, rejects CRLF & dir-prefix collisions, survives non-string manifest inputs, allows symlinked trusted roots, rolls back/cleans parents, blocks TOCTOU receipt swaps, covers --screenshots-dir/policies/streaming hash', () => {
    const tmp = makeTempDir('nc-bundle-r1-');
    try {
      // Finding #9: roundKb before sign formatting (-0.004 -> 0.00 kB, +0.004 -> 0.00 kB) & H1 inline-code escaping
      const edgeNotes = renderReleaseNotesMarkdown({
        packageName: 'nightcodex [x](https://evil.test)',
        packageVersion: '0.1.0',
        mode: 'full',
        aggregateSha256: 'a'.repeat(64),
        archiveSha256: 'b'.repeat(64),
        archiveFilename: 'nightcodex-0.1.0.tar.gz',
        sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
        archiveBytes: 24_500,
        archiveFileCount: 16,
        budgetsOk: true,
        diff: {
          basePackageName: 'nightcodex',
          basePackageVersion: '0.0.9',
          baseAggregateSha256: 'c'.repeat(64),
          headAggregateSha256: 'a'.repeat(64),
          jsRawBaseKb: -0.001,
          jsRawHeadKb: 0,
          jsRawDeltaKb: -0.004,
          jsGzipBaseKb: 10,
          jsGzipHeadKb: 10.004,
          jsGzipDeltaKb: 0.004,
          addedChunks: 0,
          removedChunks: 0,
          regressedChunks: 0,
          improvedChunks: 0,
          unchangedChunks: 12,
        },
        smoke: null,
      });
      expect(edgeNotes).toContain('# Release Handoff — `nightcodex [x](https://evil.test)@0.1.0`');
      expect(edgeNotes).not.toContain('-0.00 kB');
      expect(edgeNotes).not.toContain('+0.00 kB');
      expect(edgeNotes).toContain('(`0.00 kB`)');

      // Finding #3: hostile non-string bundleDir & manifestFilename must return { ok: false } without throwing TypeError
      const nonStrDir = verifySha256SumsManifest({ toString: null } as unknown as string);
      expect(nonStrDir.ok).toBe(false);
      expect(nonStrDir.errors.length).toBeGreaterThan(0);

      // Build a real valid source bundle fixture
      const srcDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(srcDir);
      const extShotsDir = path.join(tmp, 'external-shots');
      const shots = createSyntheticScreenshots(extShotsDir);
      const receiptPath = writeReceipt(
        path.join(srcDir, 'receipt.json'),
        buildValidReceiptObject({
          archive,
          mode: 'full',
          includeSmoke: true,
          screenshots: {
            ...shots,
            // Foreign path inside receipt so --screenshots-dir override MUST be used
            outputDir: '/foreign/ci/screens',
            files: shots.files.map((f) => ({ ...f, filePath: `/foreign/ci/screens/${f.filename}` })),
          },
        }),
      );

      // Finding #7: --screenshots-dir overlap rejected upfront + valid --screenshots-dir E2E
      expect(() =>
        bundleReleaseArtifacts({
          receiptPath,
          screenshotsDir: extShotsDir,
          outDir: path.join(extShotsDir, 'nested-out'),
        }),
      ).toThrow(/Refusing.*overlap.*--screenshots-dir/i);

      const handoffDir = path.join(tmp, 'handoff-reloc-shots');
      const relocRes = bundleReleaseArtifacts({
        receiptPath,
        screenshotsDir: extShotsDir,
        outDir: handoffDir,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      expect(relocRes.ok).toBe(true);
      expect(relocRes.screenshotCount).toBe(3);

      // Finding #3b: non-string manifestFilename on existing valid bundle dir
      const nonStrManifest = verifySha256SumsManifest(handoffDir, {
        manifestFilename: { toString: null } as unknown as string,
      });
      expect(nonStrManifest.ok).toBe(false);
      expect(nonStrManifest.errors.some((e) => /\[Object\]/.test(e))).toBe(true);

      // Finding #2: CRLF in SHA256SUMS MUST fail, and directory-prefix / file-vs-dir case collisions MUST fail
      const crlfDir = path.join(tmp, 'crlf-bundle');
      fs.cpSync(handoffDir, crlfDir, { recursive: true });
      const origSums = fs.readFileSync(path.join(crlfDir, SHA256SUMS_FILENAME), 'utf8');
      fs.writeFileSync(path.join(crlfDir, SHA256SUMS_FILENAME), origSums.replace(/\n/g, '\r\n'), 'utf8');
      const crlfRes = verifySha256SumsManifest(crlfDir);
      expect(crlfRes.ok).toBe(false);
      expect(crlfRes.errors.some((e) => /LF|CRLF/i.test(e))).toBe(true);

      const dirCollideDir = path.join(tmp, 'dir-collide-bundle');
      fs.mkdirSync(dirCollideDir, { recursive: true });
      fs.writeFileSync(
        path.join(dirCollideDir, SHA256SUMS_FILENAME),
        `${'a'.repeat(64)}  SCREENS/b.png\n${'b'.repeat(64)}  screens/a.png\n`,
        'utf8',
      );
      const dirCollideRes = verifySha256SumsManifest(dirCollideDir);
      expect(dirCollideRes.ok).toBe(false);
      expect(dirCollideRes.errors.some((e) => /directory.*collid|case-colliding/i.test(e))).toBe(true);

      // Finding #7: verifySha256SumsManifest negative cases (blank line, uppercase hex, backslash, symlink file, error cap on 100 bad lines)
      const edgeSumsDir = path.join(tmp, 'edge-sums');
      fs.mkdirSync(edgeSumsDir, { recursive: true });
      const badLines = [
        '',
        `${'A'.repeat(64)}  a.txt`,
        `${'a'.repeat(64)}  sub\\a.txt`,
        ...Array.from({ length: 100 }, (_, i) => `bad line ${i}`),
      ].join('\n') + '\n';
      fs.writeFileSync(path.join(edgeSumsDir, SHA256SUMS_FILENAME), badLines, 'utf8');
      const edgeSumsRes = verifySha256SumsManifest(edgeSumsDir);
      expect(edgeSumsRes.ok).toBe(false);
      expect(edgeSumsRes.errors.length).toBeLessThanOrEqual(100);
      expect(edgeSumsRes.errors.some((e) => /additional/i.test(e))).toBe(true);

      // Finding #8: directory walk error cap (80 symlinks/junctions -> errors capped)
      const capWalkDir = path.join(tmp, 'cap-walk');
      fs.mkdirSync(capWalkDir, { recursive: true });
      fs.writeFileSync(path.join(capWalkDir, 'ok.txt'), 'ok', 'utf8');
      fs.writeFileSync(
        path.join(capWalkDir, SHA256SUMS_FILENAME),
        `${crypto.createHash('sha256').update('ok').digest('hex')}  ok.txt\n`,
        'utf8',
      );
      const dummyTarget = path.join(tmp, 'dummy-junc-target');
      fs.mkdirSync(dummyTarget, { recursive: true });
      for (let i = 0; i < 80; i += 1) {
        fs.symlinkSync(
          dummyTarget,
          path.join(capWalkDir, `junc-${String(i).padStart(3, '0')}`),
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      }
      const capWalkRes = verifySha256SumsManifest(capWalkDir);
      expect(capWalkRes.ok).toBe(false);
      expect(capWalkRes.errors.length).toBeLessThanOrEqual(80);
      expect(capWalkRes.errors.some((e) => /additional/i.test(e))).toBe(true);

      // Finding #7: --require-smoke and --require-screenshots negative gates
      const noSmokeReceipt = writeReceipt(
        path.join(srcDir, 'nosmoke-receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false, screenshots: null }),
      );
      expect(() =>
        bundleReleaseArtifacts({
          receiptPath: noSmokeReceipt,
          outDir: path.join(tmp, 'should-not-exist-smoke'),
          requireSmoke: true,
        }),
      ).toThrow(/Policy gate --require-smoke failed/i);
      expect(fs.existsSync(path.join(tmp, 'should-not-exist-smoke'))).toBe(false);
      expect(() =>
        bundleReleaseArtifacts({
          receiptPath: noSmokeReceipt,
          outDir: path.join(tmp, 'should-not-exist-shots'),
          requireScreenshots: true,
        }),
      ).toThrow(/Policy gate --require-screenshots failed/i);
      expect(fs.existsSync(path.join(tmp, 'should-not-exist-shots'))).toBe(false);

      // Finding #4: non-existent direct-child --out-dir under a symlinked/junctioned trusted repoRoot MUST succeed
      const realRepo = path.join(tmp, 'real-repo-root');
      const linkedRepo = path.join(tmp, 'linked-repo-root');
      fs.mkdirSync(realRepo, { recursive: true });
      fs.symlinkSync(realRepo, linkedRepo, process.platform === 'win32' ? 'junction' : 'dir');
      const linkedOutDir = path.join(linkedRepo, 'handoff-direct-child');
      const linkedRes = bundleReleaseArtifacts({
        receiptPath: noSmokeReceipt,
        outDir: linkedOutDir,
        repoRoot: linkedRepo,
      });
      expect(linkedRes.ok).toBe(true);
      expect(fs.existsSync(path.join(realRepo, 'handoff-direct-child', SHA256SUMS_FILENAME))).toBe(true);

      // Finding #5a: partial mkdirSync failure cleans up outermost newly-created parent directory (zero orphan)
      const deepOuter = path.join(tmp, 'orphan-outer');
      const deepTarget = path.join(deepOuter, 'nested-parent', 'final-bundle');
      const origMkdirSync = fs.mkdirSync.bind(fs);
      let mkdirCalls = 0;
      const mkdirSpy = vi.spyOn(fs, 'mkdirSync').mockImplementation(((
        p: fs.PathLike,
        opts?: fs.MakeDirectoryOptions | fs.Mode | null,
      ) => {
        if (String(p).includes('orphan-outer')) {
          mkdirCalls += 1;
          if (mkdirCalls === 2) {
            throw Object.assign(new Error('simulated ENOSPC on nested parent'), { code: 'ENOSPC' });
          }
        }
        return origMkdirSync(p, opts as Parameters<typeof fs.mkdirSync>[1]);
      }) as typeof fs.mkdirSync);
      try {
        expect(() =>
          bundleReleaseArtifacts({
            receiptPath: noSmokeReceipt,
            outDir: deepTarget,
          }),
        ).toThrow(/ENOSPC/);
      } finally {
        mkdirSpy.mockRestore();
      }
      expect(fs.existsSync(deepOuter), 'outermost created parent must be cleaned up on partial mkdir failure').toBe(false);

      // Finding #5b: --force swap failure restores previous bundle on clean rollback AND explicitly reports backupDir when rollback also fails
      const forceTarget = path.join(tmp, 'force-rollback-target');
      fs.mkdirSync(forceTarget, { recursive: true });
      fs.writeFileSync(path.join(forceTarget, 'SENTINEL.txt'), 'original-v1', 'utf8');
      const origRenameSync = fs.renameSync.bind(fs);
      let renameCall = 0;
      const rollbackOkSpy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        renameCall += 1;
        if (renameCall === 2) {
          throw Object.assign(new Error('simulated EBUSY on stage->target'), { code: 'EBUSY' });
        }
        return origRenameSync(from, to);
      });
      try {
        expect(() =>
          bundleReleaseArtifacts({
            receiptPath: noSmokeReceipt,
            outDir: forceTarget,
            force: true,
          }),
        ).toThrow(/simulated EBUSY/);
      } finally {
        rollbackOkSpy.mockRestore();
      }
      expect(fs.readFileSync(path.join(forceTarget, 'SENTINEL.txt'), 'utf8')).toBe('original-v1');

      let doubleFailCall = 0;
      const doubleFailSpy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        doubleFailCall += 1;
        if (doubleFailCall === 2) {
          throw Object.assign(new Error('simulated EBUSY commit'), { code: 'EBUSY' });
        }
        if (doubleFailCall >= 3) {
          throw Object.assign(new Error('simulated EPERM rollback'), { code: 'EPERM' });
        }
        return origRenameSync(from, to);
      });
      try {
        expect(() =>
          bundleReleaseArtifacts({
            receiptPath: noSmokeReceipt,
            outDir: forceTarget,
            force: true,
          }),
        ).toThrow(/rollback failed[\s\S]*\.nightcodex-bundle-backup-/i);
      } finally {
        doubleFailSpy.mockRestore();
      }

      // Finding #6: TOCTOU receipt swap (full+smoke -> fast+no-smoke with same archiveSha256/aggregateSha256) between source verify and receipt read MUST fail closed
      const toctouDir = path.join(tmp, 'toctou');
      const toctouArchive = createSyntheticArchive(toctouDir);
      const fullNoShotReceipt = buildValidReceiptObject({
        archive: toctouArchive,
        mode: 'full',
        includeSmoke: true,
        screenshots: null,
      });
      const fastNoSmokeReceipt = buildValidReceiptObject({
        archive: toctouArchive,
        mode: 'fast',
        includeSmoke: false,
        screenshots: null,
      });
      const toctouReceiptPath = writeReceipt(path.join(toctouDir, 'receipt.json'), fullNoShotReceipt);
      const origOpenSync = fs.openSync.bind(fs);
      let receiptOpens = 0;
      const openSpy = vi.spyOn(fs, 'openSync').mockImplementation(((
        p: fs.PathLike,
        flags: fs.OpenMode,
        mode?: fs.Mode | null,
      ) => {
        if (typeof p === 'string' && path.resolve(p).toLowerCase() === path.resolve(toctouReceiptPath).toLowerCase()) {
          receiptOpens += 1;
          if (receiptOpens === 2) {
            fs.writeFileSync(toctouReceiptPath, `${JSON.stringify(fastNoSmokeReceipt, null, 2)}\n`, 'utf8');
          }
        }
        return origOpenSync(p, flags, mode as Parameters<typeof fs.openSync>[2]);
      }) as typeof fs.openSync);
      try {
        expect(() =>
          bundleReleaseArtifacts({
            receiptPath: toctouReceiptPath,
            outDir: path.join(tmp, 'toctou-out'),
          }),
        ).toThrow(/changed on disk|diverged/i);
      } finally {
        openSpy.mockRestore();
      }
      expect(fs.existsSync(path.join(tmp, 'toctou-out'))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Commit 16: bundle:release --verify <bundle-dir> & Post-C15 P2 hardening', () => {
  it('parses --verify / --verify= cleanly and rejects all 6 mutual exclusions, duplicates, control chars, and Windows unsafe paths', () => {
    const cwd = os.tmpdir();
    expect(
      parseBundleCliArgs(
        [
          '--verify',
          'rel/handoff/',
          '--require-full',
          '--require-smoke',
          '--require-screenshots',
          '--json',
        ],
        cwd,
      ),
    ).toEqual({
      mode: 'verify',
      verifyBundleDir: path.resolve(cwd, 'rel/handoff/'),
      receiptPath: null,
      outDir: null,
      sourceBundleDir: null,
      screenshotsDir: null,
      requireFull: true,
      requireSmoke: true,
      requireScreenshots: true,
      force: false,
      json: true,
      help: false,
    });
    expect(parseBundleCliArgs(['--verify=rel/handoff', '--help'], cwd)).toMatchObject({
      mode: 'verify',
      verifyBundleDir: path.resolve(cwd, 'rel/handoff'),
      help: true,
    });

    // All 6 mutual exclusions (including when combined with --help)
    expect(() => parseBundleCliArgs(['--verify', 'dir', 'a.json'], cwd)).toThrow(
      /cannot be combined.*positional/i,
    );
    expect(() => parseBundleCliArgs(['--verify', 'dir', '--receipt', 'a.json'], cwd)).toThrow(
      /cannot be combined.*--receipt/i,
    );
    expect(() => parseBundleCliArgs(['--verify', 'dir', '--out-dir', 'out'], cwd)).toThrow(
      /cannot be combined.*--out-dir/i,
    );
    expect(() =>
      parseBundleCliArgs(['--verify', 'dir', '--source-bundle-dir', 'src'], cwd),
    ).toThrow(/cannot be combined.*--source-bundle-dir/i);
    expect(() =>
      parseBundleCliArgs(['--verify', 'dir', '--screenshots-dir', 'scr'], cwd),
    ).toThrow(/cannot be combined.*--screenshots-dir/i);
    expect(() => parseBundleCliArgs(['--verify', 'dir', '--force'], cwd)).toThrow(
      /cannot be combined.*--force/i,
    );
    expect(() =>
      parseBundleCliArgs(['--verify', 'dir', '--out-dir', 'out', '--help'], cwd),
    ).toThrow(/cannot be combined.*--out-dir/i);

    // Duplicates & malformed values
    expect(() => parseBundleCliArgs(['--verify', 'a', '--verify=b'], cwd)).toThrow(
      /Duplicate --verify/i,
    );
    expect(() => parseBundleCliArgs(['--verify'], cwd)).toThrow(/--verify requires/i);
    expect(() => parseBundleCliArgs(['--verify='], cwd)).toThrow(/--verify requires/i);
    expect(() => parseBundleCliArgs(['--verify', '--json'], cwd)).toThrow(/--verify requires/i);
    expect(() => parseBundleCliArgs(['--verify', 'dir\0bad'], cwd)).toThrow(
      /control characters/i,
    );
    expect(() => parseBundleCliArgs(['--verify=dir\nbad'], cwd)).toThrow(/control characters/i);

    if (process.platform === 'win32') {
      for (const badWin of [
        '\\\\attacker\\share\\b',
        '//attacker/share/b',
        '\\\\?\\D:\\b',
        'C:rel',
        'CON',
        'bad.\\sub',
        'ads:stream',
      ]) {
        expect(() => parseBundleCliArgs(['--verify', badWin], cwd), badWin).toThrow(/Refusing/i);
      }
    }
  });

  it('verifies full+smoke+3-PNG, fast, and full+smoke-no-screenshots bundles and enforces policy gates cleanly', () => {
    const tmp = makeTempDir('nc-bundle-verify-happy-');
    try {
      const srcDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(srcDir);
      const screens = createSyntheticScreenshots(path.join(srcDir, 'screens'));

      // 1. Full + smoke + 3 PNGs
      const fullReceipt = writeReceipt(
        path.join(srcDir, 'full-receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: true, screenshots: screens }),
      );
      const fullBundleDir = path.join(tmp, 'handoff-full');
      const fullBundle = bundleReleaseArtifacts({
        receiptPath: fullReceipt,
        outDir: fullBundleDir,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });

      const fullVerify = verifyReleaseBundle({
        bundleDir: fullBundleDir,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      expect(fullVerify.ok, fullVerify.errors.join('\n')).toBe(true);
      expect(fullVerify.errors).toEqual([]);
      expect(fullVerify.verifiedFileCount).toBe(7);
      expect(fullVerify.screenshotCount).toBe(3);
      expect(fullVerify.packageName).toBe('nightcodex');
      expect(fullVerify.packageVersion).toBe('0.1.0');
      expect(fullVerify.receiptMode).toBe('full');
      expect(fullVerify.archiveSha256).toBe(fullBundle.archiveSha256);
      expect(fullVerify.aggregateSha256).toBe(fullBundle.aggregateSha256);
      expect(fullVerify.sha256SumsSha256).toBe(fullBundle.sha256SumsSha256);
      expect(fullVerify.manifestVerification?.ok).toBe(true);
      expect(fullVerify.receiptVerification?.ok).toBe(true);

      const humanPass = formatBundleVerifyHumanReport(fullVerify);
      expect(humanPass).toContain('Nightcodex Release Bundle Verify — PASS');
      expect(humanPass).toContain('[PASS] manifest');
      expect(humanPass).toContain('[PASS] inventory');
      expect(humanPass).toContain('3/3 canonical PNGs verified');

      // 2. Fast bundle (4 files, no smoke, no screenshots)
      const fastReceipt = writeReceipt(
        path.join(srcDir, 'fast-receipt.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );
      const fastBundleDir = path.join(tmp, 'handoff-fast');
      bundleReleaseArtifacts({ receiptPath: fastReceipt, outDir: fastBundleDir });

      const fastOk = verifyReleaseBundle({ bundleDir: fastBundleDir });
      expect(fastOk.ok, fastOk.errors.join('\n')).toBe(true);
      expect(fastOk.verifiedFileCount).toBe(4);
      expect(fastOk.screenshotCount).toBe(0);
      expect(fastOk.receiptMode).toBe('fast');

      const fastNeedFull = verifyReleaseBundle({ bundleDir: fastBundleDir, requireFull: true });
      expect(fastNeedFull.ok).toBe(false);
      expect(fastNeedFull.errors.some((e) => /--require-full|full/i.test(e))).toBe(true);

      const fastNeedSmoke = verifyReleaseBundle({ bundleDir: fastBundleDir, requireSmoke: true });
      expect(fastNeedSmoke.ok).toBe(false);
      expect(fastNeedSmoke.errors.some((e) => /--require-smoke|smoke/i.test(e))).toBe(true);

      const fastNeedShots = verifyReleaseBundle({
        bundleDir: fastBundleDir,
        requireScreenshots: true,
      });
      expect(fastNeedShots.ok).toBe(false);
      expect(fastNeedShots.errors.some((e) => /--require-screenshots|screenshot/i.test(e))).toBe(true);

      // 3. Full + smoke (0 screenshots)
      const smokeNoShotReceipt = writeReceipt(
        path.join(srcDir, 'smoke-noshot-receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: true, screenshots: null }),
      );
      const smokeNoShotDir = path.join(tmp, 'handoff-smoke-noshot');
      bundleReleaseArtifacts({
        receiptPath: smokeNoShotReceipt,
        outDir: smokeNoShotDir,
        requireFull: true,
        requireSmoke: true,
      });
      const smokeNoShotOk = verifyReleaseBundle({
        bundleDir: smokeNoShotDir,
        requireFull: true,
        requireSmoke: true,
      });
      expect(smokeNoShotOk.ok, smokeNoShotOk.errors.join('\n')).toBe(true);
      expect(smokeNoShotOk.verifiedFileCount).toBe(4);
      expect(smokeNoShotOk.screenshotCount).toBe(0);

      const smokeNeedShots = verifyReleaseBundle({
        bundleDir: smokeNoShotDir,
        requireScreenshots: true,
      });
      expect(smokeNeedShots.ok).toBe(false);
      expect(smokeNeedShots.errors.some((e) => /--require-screenshots|screenshot/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('catches tampered/empty/deleted RELEASE_NOTES.md, forged/stray files, empty/deep dirs, CRLF/missing SHA256SUMS, symlinks, TOCTOU swap, and hostile inputs', () => {
    const tmp = makeTempDir('nc-bundle-verify-neg-');
    try {
      const srcDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(srcDir);
      const fastReceipt = writeReceipt(
        path.join(srcDir, 'fast.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );
      const makeCleanBundle = (name: string): string => {
        const dir = path.join(tmp, name);
        bundleReleaseArtifacts({ receiptPath: fastReceipt, outDir: dir });
        return dir;
      };
      const rewriteManifest = (dir: string, relPaths: readonly string[]): void => {
        const lines = [...relPaths]
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
          .map((rel) => {
            const buf = fs.readFileSync(path.join(dir, ...rel.split('/')));
            const hash = crypto.createHash('sha256').update(buf).digest('hex');
            return `${hash}  ${rel}`;
          });
        fs.writeFileSync(path.join(dir, SHA256SUMS_FILENAME), `${lines.join('\n')}\n`, 'utf8');
      };

      // 1. Tampered RELEASE_NOTES.md
      const tamperNotesDir = makeCleanBundle('tamper-notes');
      fs.appendFileSync(path.join(tamperNotesDir, RELEASE_NOTES_FILENAME), 'x', 'utf8');
      const tamperNotesRes = verifyReleaseBundle({ bundleDir: tamperNotesDir });
      expect(tamperNotesRes.ok).toBe(false);
      expect(tamperNotesRes.manifestVerification?.ok).toBe(false);
      expect(tamperNotesRes.receiptVerification?.ok).toBe(true);
      expect(
        tamperNotesRes.errors.some((e) => /SHA-256 mismatch.*RELEASE_NOTES\.md/i.test(e)),
      ).toBe(true);

      // 2. Empty RELEASE_NOTES.md with recomputed SHA256SUMS
      const emptyNotesDir = makeCleanBundle('empty-notes');
      fs.writeFileSync(path.join(emptyNotesDir, RELEASE_NOTES_FILENAME), '', 'utf8');
      rewriteManifest(emptyNotesDir, [
        RELEASE_NOTES_FILENAME,
        path.basename(archive.archivePath),
        path.basename(archive.sha256FilePath),
        NORMALIZED_RECEIPT_FILENAME,
      ]);
      const emptyNotesRes = verifyReleaseBundle({ bundleDir: emptyNotesDir });
      expect(emptyNotesRes.manifestVerification?.ok).toBe(true);
      expect(emptyNotesRes.receiptVerification?.ok).toBe(true);
      expect(emptyNotesRes.ok).toBe(false);
      expect(emptyNotesRes.errors.some((e) => /RELEASE_NOTES\.md.*non-empty/i.test(e))).toBe(true);

      // 3. Deleted RELEASE_NOTES.md from BOTH disk and SHA256SUMS
      const deletedNotesDir = makeCleanBundle('deleted-notes');
      fs.rmSync(path.join(deletedNotesDir, RELEASE_NOTES_FILENAME));
      rewriteManifest(deletedNotesDir, [
        path.basename(archive.archivePath),
        path.basename(archive.sha256FilePath),
        NORMALIZED_RECEIPT_FILENAME,
      ]);
      const deletedNotesRes = verifyReleaseBundle({ bundleDir: deletedNotesDir });
      expect(deletedNotesRes.manifestVerification?.ok).toBe(true);
      expect(deletedNotesRes.receiptVerification?.ok).toBe(true);
      expect(deletedNotesRes.ok).toBe(false);
      expect(
        deletedNotesRes.errors.some((e) => /missing required bundle artifact.*RELEASE_NOTES\.md/i.test(e)),
      ).toBe(true);

      // 4. Stray unlisted file on disk
      const strayDiskDir = makeCleanBundle('stray-disk');
      fs.writeFileSync(path.join(strayDiskDir, 'rogue.txt'), 'stray', 'utf8');
      const strayDiskRes = verifyReleaseBundle({ bundleDir: strayDiskDir });
      expect(strayDiskRes.ok).toBe(false);
      expect(strayDiskRes.errors.some((e) => /unexpected file.*rogue\.txt/i.test(e))).toBe(true);
      expect(formatBundleVerifyHumanReport(strayDiskRes)).not.toContain('[PASS] inventory');

      // 5. Stray file injected into BOTH disk AND SHA256SUMS
      const forgedStrayDir = makeCleanBundle('forged-stray');
      fs.writeFileSync(path.join(forgedStrayDir, 'rogue.txt'), 'forged', 'utf8');
      rewriteManifest(forgedStrayDir, [
        RELEASE_NOTES_FILENAME,
        path.basename(archive.archivePath),
        path.basename(archive.sha256FilePath),
        NORMALIZED_RECEIPT_FILENAME,
        'rogue.txt',
      ]);
      const forgedStrayRes = verifyReleaseBundle({ bundleDir: forgedStrayDir });
      expect(forgedStrayRes.manifestVerification?.ok).toBe(true);
      expect(forgedStrayRes.receiptVerification?.ok).toBe(true);
      expect(forgedStrayRes.ok).toBe(false);
      expect(
        forgedStrayRes.errors.some((e) => /unexpected artifact.*rogue\.txt/i.test(e)),
      ).toBe(true);
      expect(formatBundleVerifyHumanReport(forgedStrayRes)).toContain('[FAIL] inventory');

      // 6. Post-C15 P2 #2 + Commit 16: Empty rogue subdir & empty screens/ rejected by BOTH verifySha256SumsManifest AND verifyReleaseBundle
      const emptyDirBundle = makeCleanBundle('empty-subdir');
      fs.mkdirSync(path.join(emptyDirBundle, 'rogue-empty-dir'));
      fs.mkdirSync(path.join(emptyDirBundle, 'screens'));
      const manifestEmptyDirRes = verifySha256SumsManifest(emptyDirBundle);
      expect(manifestEmptyDirRes.ok).toBe(false);
      expect(
        manifestEmptyDirRes.errors.some((e) => /unexpected directory.*rogue-empty-dir/i.test(e)),
      ).toBe(true);
      expect(
        manifestEmptyDirRes.errors.some((e) => /unexpected directory.*screens/i.test(e)),
      ).toBe(true);
      const bundleEmptyDirRes = verifyReleaseBundle({ bundleDir: emptyDirBundle });
      expect(bundleEmptyDirRes.ok).toBe(false);
      expect(bundleEmptyDirRes.errors.some((e) => /unexpected directory/i.test(e))).toBe(true);

      // 6b. Deeply nested (>32 segments) directory hits walk depth guard cleanly
      const deepDirBundle = makeCleanBundle('deep-subdir');
      let deepCursor = deepDirBundle;
      for (let d = 1; d <= 34; d += 1) {
        deepCursor = path.join(deepCursor, `d${d}`);
      }
      fs.mkdirSync(deepCursor, { recursive: true });
      const deepManifestRes = verifySha256SumsManifest(deepDirBundle);
      expect(deepManifestRes.ok).toBe(false);
      expect(deepManifestRes.errors.some((e) => /depth|exceeds maximum/i.test(e))).toBe(true);

      // 7. Missing SHA256SUMS (must NOT emit spurious per-artifact missing errors or [FAIL] inventory)
      const missingManifestDir = makeCleanBundle('missing-manifest');
      fs.rmSync(path.join(missingManifestDir, SHA256SUMS_FILENAME));
      const missingManifestRes = verifyReleaseBundle({ bundleDir: missingManifestDir });
      expect(missingManifestRes.ok).toBe(false);
      expect(missingManifestRes.sha256SumsSha256).toBeNull();
      expect(missingManifestRes.receiptVerification?.ok).toBe(true);
      expect(missingManifestRes.errors.some((e) => /SHA256SUMS.*missing/i.test(e))).toBe(true);
      expect(
        missingManifestRes.errors.some((e) => /missing required bundle artifact/i.test(e)),
      ).toBe(false);
      expect(formatBundleVerifyHumanReport(missingManifestRes)).toContain('[SKIP] inventory');

      // 7b. Missing screens/ dir on a valid 7-file bundle must NOT emit false "not declared by the verified release receipt" errors,
      // while still flagging non-screens rogue files/dirs.
      const shotSrcDir = path.join(tmp, 'src-shots-r1');
      const shotArchive = createSyntheticArchive(shotSrcDir);
      const shotFixtures = createSyntheticScreenshots(path.join(shotSrcDir, 'screens'));
      const shotReceipt = writeReceipt(
        path.join(shotSrcDir, 'receipt.json'),
        buildValidReceiptObject({
          archive: shotArchive,
          mode: 'full',
          includeSmoke: true,
          screenshots: shotFixtures,
        }),
      );
      const missingScreensDir = path.join(tmp, 'missing-screens-bundle');
      bundleReleaseArtifacts({
        receiptPath: shotReceipt,
        outDir: missingScreensDir,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      fs.rmSync(path.join(missingScreensDir, 'screens'), { recursive: true, force: true });
      const missingScreensRes = verifyReleaseBundle({ bundleDir: missingScreensDir });
      expect(missingScreensRes.ok).toBe(false);
      expect(
        missingScreensRes.errors.some((e) => /screens/i.test(e)),
        `Expected real missing-screens diagnostic:\n${missingScreensRes.errors.join('\n')}`,
      ).toBe(true);
      expect(
        missingScreensRes.errors.some((e) => /not declared by the verified release receipt/i.test(e)),
        `Must NOT emit false "not declared by the verified release receipt" errors:\n${missingScreensRes.errors.join('\n')}`,
      ).toBe(false);
      // Non-screens rogue dir must still be caught even when screens inventory is unresolved
      fs.mkdirSync(path.join(missingScreensDir, 'rogue-dir'));
      const missingScreensWithRogue = verifyReleaseBundle({ bundleDir: missingScreensDir });
      expect(missingScreensWithRogue.ok).toBe(false);
      expect(
        missingScreensWithRogue.errors.some((e) => /unexpected directory.*rogue-dir/i.test(e)),
      ).toBe(true);

      // 8. CRLF tamper on SHA256SUMS
      const crlfDir = makeCleanBundle('crlf-manifest');
      const rawSums = fs.readFileSync(path.join(crlfDir, SHA256SUMS_FILENAME), 'utf8');
      fs.writeFileSync(
        path.join(crlfDir, SHA256SUMS_FILENAME),
        rawSums.replace(/\n/g, '\r\n'),
        'utf8',
      );
      const crlfRes = verifyReleaseBundle({ bundleDir: crlfDir });
      expect(crlfRes.ok).toBe(false);
      expect(crlfRes.errors.some((e) => /LF|CRLF/i.test(e))).toBe(true);

      // 9. Symlink / Windows junction at bundleDir AND ancestor
      const realBundle = makeCleanBundle('real-for-symlink');
      const linkBundle = path.join(tmp, 'link-bundle');
      fs.symlinkSync(realBundle, linkBundle, process.platform === 'win32' ? 'junction' : 'dir');
      const linkTargetRes = verifyReleaseBundle({ bundleDir: linkBundle });
      expect(linkTargetRes.ok).toBe(false);
      expect(linkTargetRes.manifestVerification).toBeNull();
      expect(linkTargetRes.receiptVerification).toBeNull();
      expect(linkTargetRes.errors.some((e) => /symbolic link|junction/i.test(e))).toBe(true);

      const parentHolder = path.join(tmp, 'real-parent');
      fs.mkdirSync(parentHolder, { recursive: true });
      const nestedBundle = path.join(parentHolder, 'child-bundle');
      bundleReleaseArtifacts({ receiptPath: fastReceipt, outDir: nestedBundle });
      const linkParent = path.join(tmp, 'link-parent');
      fs.symlinkSync(parentHolder, linkParent, process.platform === 'win32' ? 'junction' : 'dir');
      const linkAncestorRes = verifyReleaseBundle({
        bundleDir: path.join(linkParent, 'child-bundle'),
      });
      expect(linkAncestorRes.ok).toBe(false);
      expect(linkAncestorRes.errors.some((e) => /ancestor/i.test(e))).toBe(true);

      // 10. Single-read TOCTOU immunity: receipt.json is opened strictly ONCE (no Step 2<->3 re-read window),
      // and replacing receipt.json on disk with an alternate valid receipt before that read still fails SHA256SUMS digest parity.
      const toctouBundle = makeCleanBundle('toctou-verify');
      const toctouReceiptPath = path.join(toctouBundle, NORMALIZED_RECEIPT_FILENAME);
      const altFullReceipt = buildValidReceiptObject({
        archive,
        mode: 'full',
        includeSmoke: false,
        screenshots: null,
      });
      const origOpenSync = fs.openSync.bind(fs);
      let receiptOpens = 0;
      const openSpy = vi.spyOn(fs, 'openSync').mockImplementation(((
        p: fs.PathLike,
        flags: fs.OpenMode,
        mode?: fs.Mode | null,
      ) => {
        if (
          typeof p === 'string' &&
          path.resolve(p).toLowerCase() === path.resolve(toctouReceiptPath).toLowerCase()
        ) {
          receiptOpens += 1;
          if (receiptOpens === 1) {
            fs.writeFileSync(
              toctouReceiptPath,
              `${JSON.stringify(altFullReceipt, null, 2)}\n`,
              'utf8',
            );
          }
        }
        return origOpenSync(p, flags, mode as Parameters<typeof fs.openSync>[2]);
      }) as typeof fs.openSync);
      try {
        const toctouRes = verifyReleaseBundle({ bundleDir: toctouBundle });
        expect(receiptOpens).toBe(1);
        expect(toctouRes.ok).toBe(false);
        expect(
          toctouRes.errors.some((e) => /SHA-256 mismatch for "receipt\.json"|does not match SHA256SUMS|size changed|replaced on disk/i.test(e)),
          toctouRes.errors.join('\n'),
        ).toBe(true);
      } finally {
        openSpy.mockRestore();
      }

      // 11. Hostile / invalid API inputs return { ok: false } with explicit diagnostics without throwing or UNC lstatSync
      const hostile = verifyReleaseBundle({
        bundleDir: Object.assign(Object.create(null), { toString: null }) as unknown as string,
      });
      expect(hostile.ok).toBe(false);
      expect(hostile.errors.some((e) => /Bundle directory.*non-empty/i.test(e)), hostile.errors.join('\n')).toBe(
        true,
      );

      for (const [label, opts, expectedRe] of [
        ['empty', { bundleDir: '' }, /Bundle directory.*non-empty/i],
        ['missing', { bundleDir: path.join(tmp, 'does-not-exist') }, /does not exist|cannot be inspected/i],
        ['file-not-dir', { bundleDir: fastReceipt }, /regular directory|must be a regular/i],
        ['maxManifestBytes=0', { bundleDir: realBundle, maxManifestBytes: 0 }, /Invalid maxManifestBytes/i],
        ['maxFileBytes=-1', { bundleDir: realBundle, maxFileBytes: -1 }, /Invalid maxFileBytes/i],
        ['maxReceiptBytes=NaN', { bundleDir: realBundle, maxReceiptBytes: Number.NaN }, /Invalid maxReceiptBytes/i],
        [
          'maxArchiveUncompressedBytes=0',
          { bundleDir: realBundle, maxArchiveUncompressedBytes: 0 },
          /Invalid maxArchiveUncompressedBytes/i,
        ],
      ] as const) {
        const res = verifyReleaseBundle(opts);
        expect(res.ok, label).toBe(false);
        expect(
          res.errors.some((e) => expectedRe.test(e)),
          `${label}: expected ${String(expectedRe)}, got:\n${res.errors.join('\n')}`,
        ).toBe(true);
      }
      if (process.platform === 'win32') {
        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          for (const [badWin, expectedRe] of [
            ['\\\\attacker\\share\\b', /UNC|device|forbidden/i],
            ['C:rel', /drive-relative/i],
            ['CON', /reserved device name/i],
          ] as const) {
            const res = verifyReleaseBundle({ bundleDir: badWin });
            expect(res.ok, badWin).toBe(false);
            expect(
              res.errors.some((e) => expectedRe.test(e)),
              `${badWin}: got ${res.errors.join('\n')}`,
            ).toBe(true);
          }
          expect(
            lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0]))),
            'verifyReleaseBundle must never lstatSync Windows UNC bundleDir',
          ).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('verifies relocated bundles strictly OUTSIDE both REPO_ROOT and os.tmpdir(), exercises CLI --verify PASS/FAIL/error modes, and resolves programmatic relative paths against repoRoot (Post-C15 P2 #1)', () => {
    const tmp = makeTempDir('nc-bundle-verify-cli-');
    try {
      const realBase = fs.realpathSync.native(tmp);
      const srcDir = path.join(realBase, 'src');
      const archive = createSyntheticArchive(srcDir);
      const screens = createSyntheticScreenshots(path.join(srcDir, 'screens'));
      const fullReceipt = writeReceipt(
        path.join(srcDir, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: true, screenshots: screens }),
      );

      // Post-C15 P2 #1: programmatic relative paths resolve against options.repoRoot (NOT process.cwd())
      const fakeRepo = path.join(realBase, 'fake-repo');
      const fakeSrc = path.join(fakeRepo, 'rel-src');
      const fakeScreens = createSyntheticScreenshots(path.join(fakeRepo, 'rel-screens'));
      const fakeArchive = createSyntheticArchive(fakeSrc);
      writeReceipt(
        path.join(fakeSrc, 'receipt.json'),
        buildValidReceiptObject({
          archive: fakeArchive,
          mode: 'full',
          includeSmoke: true,
          screenshots: fakeScreens,
        }),
      );
      const relBundleReport = bundleReleaseArtifacts({
        receiptPath: 'rel-src/receipt.json',
        sourceBundleDir: 'rel-src',
        screenshotsDir: 'rel-screens',
        outDir: 'handoff-rel',
        repoRoot: fakeRepo,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      expect(relBundleReport.ok).toBe(true);
      expect(relBundleReport.outDir).toBe(path.join(fakeRepo, 'handoff-rel'));
      expect(fs.existsSync(path.join(fakeRepo, 'handoff-rel', SHA256SUMS_FILENAME))).toBe(true);

      // Relocated path strictly outside BOTH REPO_ROOT and subprocess os.tmpdir() via TMPDIR/TEMP/TMP override
      const relocatedBundle = path.join(realBase, 'srv-handoff', 'v0.1.0');
      bundleReleaseArtifacts({
        receiptPath: fullReceipt,
        outDir: relocatedBundle,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      const isolatedTmp = path.join(realBase, 'isolated-tmp');
      fs.mkdirSync(isolatedTmp, { recursive: true });
      const isolatedEnv = {
        ...process.env,
        TMPDIR: isolatedTmp,
        TEMP: isolatedTmp,
        TMP: isolatedTmp,
      };

      const verifyExtJson = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          BUNDLE_CLI_PATH,
          '--verify',
          relocatedBundle,
          '--require-full',
          '--require-smoke',
          '--require-screenshots',
          '--json',
        ],
        { cwd: REPO_ROOT, env: isolatedEnv, encoding: 'utf8' },
      );
      expect(verifyExtJson.status, verifyExtJson.stderr).toBe(0);
      expect(stripNodeExperimentalWarnings(verifyExtJson.stderr)).toBe('');
      const extReport = JSON.parse(verifyExtJson.stdout) as ReleaseBundleVerifyReport;
      expect(extReport.ok).toBe(true);
      expect(extReport.verifiedFileCount).toBe(7);
      expect(extReport.screenshotCount).toBe(3);
      expect(extReport.bundleDir).toBe(relocatedBundle);

      // Negative control in same env: bundle mode refuses same parent as unsafe outDir (outside REPO_ROOT & isolatedTmp)
      const refuseOutRun = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          BUNDLE_CLI_PATH,
          fullReceipt,
          '--out-dir',
          path.join(realBase, 'should-refuse-out'),
          '--json',
        ],
        { cwd: REPO_ROOT, env: isolatedEnv, encoding: 'utf8' },
      );
      expect(refuseOutRun.status).toBe(1);
      const refuseJson = JSON.parse(refuseOutRun.stdout) as { ok: boolean; error: string };
      expect(refuseJson.ok).toBe(false);
      expect(refuseJson.error).toMatch(/Refusing unsafe outDir/i);

      // CLI --verify human PASS
      const humanPassRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, BUNDLE_CLI_PATH, '--verify', relocatedBundle],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(humanPassRun.status).toBe(0);
      expect(humanPassRun.stdout).toContain('Nightcodex Release Bundle Verify — PASS');
      expect(stripNodeExperimentalWarnings(humanPassRun.stderr)).toBe('');

      // Tamper RELEASE_NOTES.md -> CLI --verify JSON & human FAIL (exit 1)
      fs.appendFileSync(path.join(relocatedBundle, RELEASE_NOTES_FILENAME), 'tamper', 'utf8');
      const failJsonRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, BUNDLE_CLI_PATH, '--verify', relocatedBundle, '--json'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(failJsonRun.status).toBe(1);
      expect(stripNodeExperimentalWarnings(failJsonRun.stderr)).toBe('');
      const failJson = JSON.parse(failJsonRun.stdout) as ReleaseBundleVerifyReport;
      expect(failJson.ok).toBe(false);
      expect(failJson.errors.length).toBeGreaterThanOrEqual(1);

      const failHumanRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, BUNDLE_CLI_PATH, '--verify', relocatedBundle],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(failHumanRun.status).toBe(1);
      expect(failHumanRun.stdout).toContain('Nightcodex Release Bundle Verify — FAIL');
      expect(stripNodeExperimentalWarnings(failHumanRun.stderr)).toBe('');

      // Mutual-exclusion CLI errors (--json and stderr)
      const conflictJsonRun = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          BUNDLE_CLI_PATH,
          '--verify',
          relocatedBundle,
          '--out-dir',
          path.join(realBase, 'other'),
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(conflictJsonRun.status).toBe(1);
      const conflictJson = JSON.parse(conflictJsonRun.stdout) as { ok: boolean; error: string };
      expect(conflictJson.ok).toBe(false);
      expect(conflictJson.error).toMatch(/cannot be combined/i);

      const conflictStderrRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, BUNDLE_CLI_PATH, '--verify', relocatedBundle, '--force'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(conflictStderrRun.status).toBe(1);
      expect(conflictStderrRun.stderr).toContain(
        'Error: Option --verify cannot be combined with --force',
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 16c Spot-Check Audit (Findings #1, #2, #4): catches forged screens/* under --require-screenshots, reports [SKIP] inventory on missing screens/, rejects UTF-8 BOM SHA256SUMS, and validates repoRoot upfront', () => {
    const tmp = makeTempDir('nc-bundle-c16c-');
    try {
      const srcDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(srcDir);
      const fastReceipt = writeReceipt(
        path.join(srcDir, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );

      // Finding #1 Repro A: 4-file fast bundle (receipt has NO screenshots) + forged screens/rogue.bin & screens/rogue.png + recomputed SHA256SUMS + requireScreenshots=true
      const forgedFastDir = path.join(tmp, 'forged-fast-screens');
      bundleReleaseArtifacts({ receiptPath: fastReceipt, outDir: forgedFastDir });
      fs.mkdirSync(path.join(forgedFastDir, 'screens'), { recursive: true });
      const rogueBytes = Buffer.from('forged-non-png-payload\n', 'utf8');
      const roguePngBytes = makeSyntheticPng(320, 240);
      fs.writeFileSync(path.join(forgedFastDir, 'screens', 'rogue.bin'), rogueBytes);
      fs.writeFileSync(path.join(forgedFastDir, 'screens', 'rogue.png'), roguePngBytes);
      // Recompute SHA256SUMS so manifestVerification itself passes
      const origSumsLines = fs
        .readFileSync(path.join(forgedFastDir, SHA256SUMS_FILENAME), 'utf8')
        .trim()
        .split('\n');
      const forgedSumsLines = [
        ...origSumsLines,
        `${sha256Hex(rogueBytes)}  screens/rogue.bin`,
        `${sha256Hex(roguePngBytes)}  screens/rogue.png`,
      ].sort((a, b) => {
        const pa = a.slice(66);
        const pb = b.slice(66);
        return pa < pb ? -1 : pa > pb ? 1 : 0;
      });
      fs.writeFileSync(
        path.join(forgedFastDir, SHA256SUMS_FILENAME),
        `${forgedSumsLines.join('\n')}\n`,
        'utf8',
      );

      const forgedRes = verifyReleaseBundle({
        bundleDir: forgedFastDir,
        requireScreenshots: true,
      });
      expect(forgedRes.ok).toBe(false);
      expect(
        forgedRes.errors.some((e) => /unexpected artifact.*screens\/rogue\.bin/i.test(e)),
        `Forged screens/rogue.bin must be flagged:\n${forgedRes.errors.join('\n')}`,
      ).toBe(true);
      expect(
        forgedRes.errors.some((e) => /unexpected artifact.*screens\/rogue\.png/i.test(e)),
        `Forged screens/rogue.png must be flagged:\n${forgedRes.errors.join('\n')}`,
      ).toBe(true);
      expect(
        forgedRes.errors.some((e) => /unexpected directory.*"screens"/i.test(e)),
        `Unexpected screens directory must be flagged:\n${forgedRes.errors.join('\n')}`,
      ).toBe(true);
      const forgedHuman = formatBundleVerifyHumanReport(forgedRes);
      expect(forgedHuman).toContain('[FAIL] inventory');
      expect(forgedHuman).not.toContain('[PASS] inventory');

      // R1 Finding #1: Invalid 3-entry receipt screenshots list (non-.png filenames) + missing screens/ + forged screens/rogue.png in SHA256SUMS must NOT suppress forged PNG or print [SKIP] inventory
      const invalid3Dir = path.join(tmp, 'invalid-3-shots');
      bundleReleaseArtifacts({ receiptPath: fastReceipt, outDir: invalid3Dir });
      const invalid3ReceiptObj = buildValidReceiptObject({
        archive,
        mode: 'full',
        includeSmoke: true,
        screenshots: null,
      }) as Record<string, unknown>;
      const smokeObj = invalid3ReceiptObj['smoke'] as Record<string, unknown>;
      const rootPreviewObj = smokeObj['rootPreview'] as Record<string, unknown>;
      rootPreviewObj['screenshots'] = {
        passed: true,
        outputDir: 'screens',
        files: [
          { kind: 'explore', filename: 'bad1.txt', filePath: 'bad1.txt', sourceTag: 'a', bytes: 10 },
          { kind: 'battle', filename: 'bad2.txt', filePath: 'bad2.txt', sourceTag: 'b', bytes: 10 },
          { kind: 'final', filename: 'bad3.txt', filePath: 'bad3.txt', sourceTag: 'c', bytes: 10 },
        ],
      };
      const invalid3ReceiptBuf = Buffer.from(`${JSON.stringify(invalid3ReceiptObj, null, 2)}\n`, 'utf8');
      fs.writeFileSync(path.join(invalid3Dir, NORMALIZED_RECEIPT_FILENAME), invalid3ReceiptBuf);
      const invalid3SumsLines = fs
        .readFileSync(path.join(invalid3Dir, SHA256SUMS_FILENAME), 'utf8')
        .trim()
        .split('\n')
        .map((line) =>
          line.endsWith(`  ${NORMALIZED_RECEIPT_FILENAME}`)
            ? `${sha256Hex(invalid3ReceiptBuf)}  ${NORMALIZED_RECEIPT_FILENAME}`
            : line,
        );
      invalid3SumsLines.push(`${sha256Hex(roguePngBytes)}  screens/rogue.png`);
      invalid3SumsLines.sort((a, b) => {
        const pa = a.slice(66);
        const pb = b.slice(66);
        return pa < pb ? -1 : pa > pb ? 1 : 0;
      });
      fs.writeFileSync(
        path.join(invalid3Dir, SHA256SUMS_FILENAME),
        `${invalid3SumsLines.join('\n')}\n`,
        'utf8',
      );
      const invalid3Res = verifyReleaseBundle({ bundleDir: invalid3Dir });
      expect(invalid3Res.ok).toBe(false);
      expect(
        invalid3Res.errors.some((e) => /unexpected artifact.*screens\/rogue\.png/i.test(e)),
        `Invalid 3-entry screenshots receipt must NOT suppress forged screens/rogue.png:\n${invalid3Res.errors.join('\n')}`,
      ).toBe(true);
      const invalid3Human = formatBundleVerifyHumanReport(invalid3Res);
      expect(invalid3Human).toContain('[FAIL] inventory');
      expect(invalid3Human).not.toContain('[SKIP] inventory');

      // Finding #1 Repro B: 7-file bundle with deleted screens/ must emit [SKIP] inventory (NEVER [PASS] inventory)
      // AND still flag forged non-png or nested screens/sub/evil.png entries in SHA256SUMS
      const shotSrc = path.join(tmp, 'src-shots');
      const shotArchive = createSyntheticArchive(shotSrc);
      const shotFixtures = createSyntheticScreenshots(path.join(shotSrc, 'screens'));
      const shotReceipt = writeReceipt(
        path.join(shotSrc, 'receipt.json'),
        buildValidReceiptObject({
          archive: shotArchive,
          mode: 'full',
          includeSmoke: true,
          screenshots: shotFixtures,
        }),
      );
      const missingScreensDir = path.join(tmp, 'missing-screens');
      bundleReleaseArtifacts({
        receiptPath: shotReceipt,
        outDir: missingScreensDir,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      fs.rmSync(path.join(missingScreensDir, 'screens'), { recursive: true, force: true });
      const missingScreensRes = verifyReleaseBundle({ bundleDir: missingScreensDir });
      expect(missingScreensRes.ok).toBe(false);
      const missingScreensHuman = formatBundleVerifyHumanReport(missingScreensRes);
      expect(missingScreensHuman).toContain('[SKIP] inventory');
      expect(missingScreensHuman).not.toContain('[PASS] inventory');

      // Even when screens/ is genuinely missing, forged non-PNG or nested screens/sub/evil.png in SHA256SUMS must STILL be flagged!
      const missingSumsPath = path.join(missingScreensDir, SHA256SUMS_FILENAME);
      const missingOrigLines = fs.readFileSync(missingSumsPath, 'utf8').trim().split('\n');
      const rogueNestedSums = [
        ...missingOrigLines,
        `${sha256Hex('rogue')}  screens/rogue.bin`,
        `${sha256Hex('nested')}  screens/sub/evil.png`,
      ].sort((a, b) => {
        const pa = a.slice(66);
        const pb = b.slice(66);
        return pa < pb ? -1 : pa > pb ? 1 : 0;
      });
      fs.writeFileSync(missingSumsPath, `${rogueNestedSums.join('\n')}\n`, 'utf8');
      const missingRogueRes = verifyReleaseBundle({ bundleDir: missingScreensDir });
      expect(missingRogueRes.ok).toBe(false);
      expect(
        missingRogueRes.errors.some((e) => /unexpected artifact.*screens\/rogue\.bin/i.test(e)),
        missingRogueRes.errors.join('\n'),
      ).toBe(true);
      expect(
        missingRogueRes.errors.some((e) => /unexpected artifact.*screens\/sub\/evil\.png/i.test(e)),
        missingRogueRes.errors.join('\n'),
      ).toBe(true);

      // Finding #2: UTF-8 BOM on SHA256SUMS must fail BOTH verifySha256SumsManifest and verifyReleaseBundle
      const bomBundleDir = path.join(tmp, 'bom-sums-bundle');
      bundleReleaseArtifacts({ receiptPath: fastReceipt, outDir: bomBundleDir });
      const sumsPath = path.join(bomBundleDir, SHA256SUMS_FILENAME);
      fs.writeFileSync(sumsPath, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), fs.readFileSync(sumsPath)]));
      const bomManifestRes = verifySha256SumsManifest(bomBundleDir);
      expect(bomManifestRes.ok, 'BOM-prefixed SHA256SUMS must fail verifySha256SumsManifest').toBe(false);
      expect(
        bomManifestRes.errors.some((e) => /Manifest line 1 does not match/i.test(e)),
        bomManifestRes.errors.join('\n'),
      ).toBe(true);
      const bomVerifyRes = verifyReleaseBundle({ bundleDir: bomBundleDir });
      expect(bomVerifyRes.ok, 'BOM-prefixed SHA256SUMS must fail verifyReleaseBundle').toBe(false);
      expect(
        bomVerifyRes.errors.some((e) => /Manifest line 1 does not match/i.test(e)),
        bomVerifyRes.errors.join('\n'),
      ).toBe(true);

      // Finding #4 + R1 #2: bundleReleaseArtifacts validates options.repoRoot (including null!) BEFORE path.resolve & fs.lstatSync
      const hostileA = Object.create(null) as unknown as string;
      const hostileB = { toString: null } as unknown as string;
      for (const badRoot of ['', '   ', 'repo\nbad', null as unknown as string, hostileA, hostileB]) {
        expect(() =>
          bundleReleaseArtifacts({
            receiptPath: fastReceipt,
            outDir: path.join(tmp, 'bad-root-out'),
            repoRoot: badRoot,
          }),
        ).toThrow(/Invalid repoRoot/i);
      }
      if (process.platform === 'win32') {
        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          expect(() =>
            bundleReleaseArtifacts({
              receiptPath: fastReceipt,
              outDir: path.join(tmp, 'bad-win-root-out'),
              repoRoot: 'D:rel-repo',
            }),
          ).toThrow(/drive-relative/i);
          expect(() =>
            bundleReleaseArtifacts({
              receiptPath: fastReceipt,
              outDir: path.join(tmp, 'bad-unc-root-out'),
              repoRoot: '\\\\attacker\\share\\repo',
            }),
          ).toThrow(/UNC|device|forbidden/i);
          expect(lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0])))).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17b Retro Audit (Findings #2, #5, #6): rejects filesystem-root repoRoot, eliminates redundant realpath/ancestor lstat storms on SHA256SUMS, and walks symlink ancestors strictly top-down before leaf lstat', () => {
    const tmp = makeTempDir('nc-bundle-c17b-');
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
    try {
      const realBase = fs.realpathSync.native(tmp);
      const srcDir = path.join(realBase, 'src');
      const archive = createSyntheticArchive(srcDir);
      const fastReceipt = writeReceipt(
        path.join(srcDir, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );

      // Finding #2: filesystem root cannot be used as repoRoot
      const fsRoot = path.parse(realBase).root;
      expect(() =>
        bundleReleaseArtifacts({
          receiptPath: fastReceipt,
          outDir: path.join(realBase, 'out-from-root'),
          repoRoot: fsRoot,
        }),
      ).toThrow(/filesystem root/i);

      // Finding #5: cached base trusted roots + extraTrustedRoot=canonicalBundleDir avoids O(N*D) ancestor lstat & 2N realpathSync.native storms
      const perfParent = path.join(realBase, 'lvl1', 'lvl2', 'lvl3');
      const perfDir = path.join(perfParent, 'many-entries');
      fs.mkdirSync(perfDir, { recursive: true });
      const entryRecords: Array<{ readonly relativePath: string; readonly sha256: string }> = [];
      for (let i = 0; i < 25; i += 1) {
        const name = `file-${String(i).padStart(2, '0')}.txt`;
        const content = Buffer.from(`payload-${i}\n`, 'utf8');
        fs.writeFileSync(path.join(perfDir, name), content);
        entryRecords.push({ relativePath: name, sha256: sha256Hex(content) });
      }
      fs.writeFileSync(
        path.join(perfDir, SHA256SUMS_FILENAME),
        entryRecords.map((r) => `${r.sha256}  ${r.relativePath}\n`).join(''),
        'utf8',
      );
      // Warm module-level base trusted root cache once
      expect(verifySha256SumsManifest(perfDir).ok).toBe(true);

      const realpathNativeSpy = vi.spyOn(fs.realpathSync, 'native');
      const lstatPerfSpy = vi.spyOn(fs, 'lstatSync');
      try {
        const perfRes = verifySha256SumsManifest(perfDir);
        expect(perfRes.ok, perfRes.errors.join('\n')).toBe(true);
        expect(perfRes.verifiedFileCount).toBe(25);

        // Must NOT re-call realpathSync.native on os.tmpdir() or REPO_ROOT per entry!
        const tmpNorm = path.resolve(os.tmpdir()).toLowerCase();
        const repoNorm = path.resolve(REPO_ROOT).toLowerCase();
        const redundantRootRealpaths = realpathNativeSpy.mock.calls.filter((args) => {
          const p = path.resolve(String(args[0])).toLowerCase();
          return p === tmpNorm || p === repoNorm;
        });
        expect(
          redundantRootRealpaths.length,
          `Expected 0 redundant realpathSync.native calls on tmpdir/REPO_ROOT, got ${redundantRootRealpaths.length}`,
        ).toBe(0);

        // Ancestor lvl2 above perfDir should be lstatSync'd at most once (from validateRegularDirectory), NOT 1 + 25 times!
        const lvl2Norm = path.resolve(path.join(realBase, 'lvl1', 'lvl2')).toLowerCase();
        const lvl2Lstats = lstatPerfSpy.mock.calls.filter(
          (args) => path.resolve(String(args[0])).toLowerCase() === lvl2Norm,
        );
        expect(
          lvl2Lstats.length,
          `Expected <= 1 lstatSync call on ancestor above canonicalBundleDir, got ${lvl2Lstats.length}`,
        ).toBeLessThanOrEqual(1);
      } finally {
        realpathNativeSpy.mockRestore();
        lstatPerfSpy.mockRestore();
      }

      // Finding #6: dangling symlink/junction ancestor must be detected top-down BEFORE leaf fs.lstatSync
      const danglingLink = path.join(realBase, 'dangling-ancestor');
      fs.symlinkSync(path.join(realBase, 'nonexistent-target'), danglingLink, dirLinkType);
      const targetBehindDangling = path.join(danglingLink, 'handoff');
      const danglingLstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        const verifyRes = verifyReleaseBundle({ bundleDir: targetBehindDangling });
        expect(verifyRes.ok).toBe(false);
        expect(
          verifyRes.errors.some((e) => /traverses forbidden symbolic link\/junction ancestor/i.test(e)),
          `verifyReleaseBundle errors:\n${verifyRes.errors.join('\n')}`,
        ).toBe(true);

        const sumsRes = verifySha256SumsManifest(targetBehindDangling);
        expect(sumsRes.ok).toBe(false);
        expect(
          sumsRes.errors.some((e) => /traverses forbidden symbolic link\/junction ancestor/i.test(e)),
          `verifySha256SumsManifest errors:\n${sumsRes.errors.join('\n')}`,
        ).toBe(true);

        const leafNorm = path.resolve(targetBehindDangling).toLowerCase();
        const probedLeaf = danglingLstatSpy.mock.calls.some(
          (args) => path.resolve(String(args[0])).toLowerCase() === leafNorm,
        );
        expect(probedLeaf, 'Must NEVER lstatSync descendant behind dangling symlink/junction ancestor').toBe(
          false,
        );
      } finally {
        danglingLstatSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17c Deep Spot-Check (Findings #1, #2a, #2b, #3, #5): guards non-object options/cwd, catches forged screens/*.png & 0-byte RELEASE_NOTES & false [PASS] inventory, rejects CRLF .sha256, and avoids duplicate staged gzip9 sweeps', () => {
    const tmp = makeTempDir('nc-bundle-c17c-');
    try {
      const realBase = fs.realpathSync.native(tmp);
      const srcDir = path.join(realBase, 'src');
      const archive = createSyntheticArchive(srcDir);
      const shots = createSyntheticScreenshots(path.join(srcDir, 'screens'));
      const fullReceipt = writeReceipt(
        path.join(srcDir, 'receipt-full.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: true, screenshots: shots }),
      );
      const fastReceipt = writeReceipt(
        path.join(srcDir, 'receipt-fast.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );

      // Finding #1: verifyReleaseBundle returns { ok: false } without throwing TypeError on non-object options;
      // bundleReleaseArtifacts & parseBundleCliArgs throw Error (never TypeError) and reject unsafe cwd
      for (const badOpts of [null, undefined, 'bad', 123, []] as unknown[]) {
        const res = verifyReleaseBundle(badOpts as Parameters<typeof verifyReleaseBundle>[0]);
        expect(res.ok).toBe(false);
        expect(res.errors.length).toBeGreaterThan(0);

        expect(() => {
          try {
            bundleReleaseArtifacts(badOpts as Parameters<typeof bundleReleaseArtifacts>[0]);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/options/i);
      }

      const hostileNullProto = Object.create(null) as unknown as string;
      const hostileNullToString = { toString: null } as unknown as string;
      for (const badCwd of [
        null as unknown as string,
        hostileNullProto,
        hostileNullToString,
        '',
        '   ',
        'cwd\nbad',
        'cwd\x7fbad',
      ]) {
        expect(() => {
          try {
            parseBundleCliArgs(['--verify', 'handoff'], badCwd);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/cwd/i);
      }
      if (process.platform === 'win32') {
        expect(() => parseBundleCliArgs(['--verify', 'handoff'], '\\\\attacker\\share')).toThrow(
          /UNC|device|forbidden/i,
        );
        expect(() => parseBundleCliArgs(['--verify', 'handoff'], 'C:rel')).toThrow(
          /drive-relative/i,
        );
        expect(() => parseBundleCliArgs(['--verify', 'handoff'], 'D:\\bad*dir')).toThrow(
          /illegal Windows/i,
        );
      }

      // Finding #2(a): deleted screens/ + forged screens/forged-extra.png in SHA256SUMS MUST NOT be suppressed!
      const forgedPngBundle = path.join(realBase, 'forged-png-missing-screens');
      bundleReleaseArtifacts({
        receiptPath: fullReceipt,
        outDir: forgedPngBundle,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      fs.rmSync(path.join(forgedPngBundle, 'screens'), { recursive: true, force: true });
      const forgedSumsPath = path.join(forgedPngBundle, SHA256SUMS_FILENAME);
      const origSumsLines = fs.readFileSync(forgedSumsPath, 'utf8').trim().split('\n');
      const withForgedExtra = [
        ...origSumsLines,
        `${sha256Hex('forged-png')}  screens/forged-extra.png`,
      ].sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : a.slice(66) > b.slice(66) ? 1 : 0));
      fs.writeFileSync(forgedSumsPath, `${withForgedExtra.join('\n')}\n`, 'utf8');
      const forgedMissingRes = verifyReleaseBundle({ bundleDir: forgedPngBundle });
      expect(forgedMissingRes.ok).toBe(false);
      expect(
        forgedMissingRes.errors.some((e) =>
          /unexpected artifact.*screens\/forged-extra\.png/i.test(e),
        ),
        `Expected forged screens/forged-extra.png to be flagged, got:\n${forgedMissingRes.errors.join('\n')}`,
      ).toBe(true);

      // Finding #2(a) part 2: screenshots.passed === false + missing screens/ + forged screens/evil.png
      const failedShotBundle = path.join(realBase, 'failed-shot-missing-screens');
      fs.cpSync(forgedPngBundle, failedShotBundle, { recursive: true });
      const failedReceiptPath = path.join(failedShotBundle, NORMALIZED_RECEIPT_FILENAME);
      const parsedFailedReceipt = JSON.parse(fs.readFileSync(failedReceiptPath, 'utf8')) as Record<
        string,
        unknown
      >;
      const smokeObj = parsedFailedReceipt['smoke'] as Record<string, unknown>;
      const rootPreviewObj = smokeObj['rootPreview'] as Record<string, unknown>;
      const scObj = rootPreviewObj['screenshots'] as Record<string, unknown>;
      scObj['passed'] = false;
      fs.writeFileSync(failedReceiptPath, `${JSON.stringify(parsedFailedReceipt, null, 2)}\n`, 'utf8');
      const failedShotRes = verifyReleaseBundle({ bundleDir: failedShotBundle });
      expect(failedShotRes.ok).toBe(false);
      expect(
        failedShotRes.errors.some((e) =>
          /unexpected artifact.*screens\/forged-extra\.png/i.test(e),
        ),
        `Expected forged PNG flagged even with screenshots.passed=false:\n${failedShotRes.errors.join('\n')}`,
      ).toBe(true);

      // Finding #2(b): truncated 0-byte RELEASE_NOTES.md (without updating SHA256SUMS) must be flagged non-empty AND never print [PASS] inventory
      const truncNotesBundle = path.join(realBase, 'trunc-notes-bundle');
      bundleReleaseArtifacts({ receiptPath: fastReceipt, outDir: truncNotesBundle });
      fs.writeFileSync(path.join(truncNotesBundle, RELEASE_NOTES_FILENAME), '', 'utf8');
      const truncNotesRes = verifyReleaseBundle({ bundleDir: truncNotesBundle });
      expect(truncNotesRes.ok).toBe(false);
      expect(
        truncNotesRes.errors.some((e) => /RELEASE_NOTES\.md.*non-empty/i.test(e)),
        `Expected 0-byte RELEASE_NOTES.md diagnostic, got:\n${truncNotesRes.errors.join('\n')}`,
      ).toBe(true);
      expect(formatBundleVerifyHumanReport(truncNotesRes)).not.toContain('[PASS] inventory');

      // Finding #3: CRLF, blank lines, and missing trailing LF in .sha256 sidecar MUST fail bundleReleaseArtifacts
      for (const [label, transform] of [
        ['CRLF', (s: string) => s.replace(/\n/g, '\r\n')],
        ['blank-lines', (s: string) => `\n${s}\n`],
        ['missing-trailing-lf', (s: string) => s.replace(/\n$/, '')],
      ] as const) {
        const badShaSrc = path.join(realBase, `bad-sha-${label}`);
        const badArch = createSyntheticArchive(badShaSrc);
        const badRec = writeReceipt(
          path.join(badShaSrc, 'receipt.json'),
          buildValidReceiptObject({ archive: badArch, mode: 'fast', includeSmoke: false, screenshots: null }),
        );
        const origShaText = fs.readFileSync(badArch.sha256FilePath, 'utf8');
        fs.writeFileSync(badArch.sha256FilePath, transform(origShaText), 'utf8');
        expect(
          () =>
            bundleReleaseArtifacts({
              receiptPath: badRec,
              outDir: path.join(realBase, `bad-sha-out-${label}`),
            }),
          `bundleReleaseArtifacts must reject ${label} .sha256 sidecar`,
        ).toThrow(/Checksum file.*invalid format/i);
      }

      // Finding #5: bundleReleaseArtifacts reuses verified archive provenance for stagedVerification (1x gzip9 sweep, NOT 2x!)
      const parsedTar = parseAndValidateDeterministicTarGz(fs.readFileSync(archive.archivePath));
      const payloadFileCount = parsedTar.files.length - 1; // excluding build-manifest.json
      const gzipSpy = vi.spyOn(zlib, 'gzipSync');
      try {
        const perfBundleOut = path.join(realBase, 'perf-single-gzip-bundle');
        const perfRes = bundleReleaseArtifacts({
          receiptPath: fastReceipt,
          outDir: perfBundleOut,
        });
        expect(perfRes.ok).toBe(true);
        expect(perfRes.stagedVerification.ok).toBe(true);
        expect(
          gzipSpy.mock.calls.length,
          `Expected 1x payload gzip9 sweep (${payloadFileCount} calls), got ${gzipSpy.mock.calls.length}`,
        ).toBe(payloadFileCount);
      } finally {
        gzipSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17d Audit (F6): verifySha256SumsManifest fails closed on non-plain options', () => {
    const tmp = makeTempDir('nightcodex-bundle-c17d-');
    try {
      const realBase = fs.realpathSync(tmp);
      const srcDir = path.join(realBase, 'src');
      const archive = createSyntheticArchive(srcDir);
      const fastReceipt = writeReceipt(
        path.join(srcDir, 'receipt-fast.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );
      const validBundleDir = path.join(realBase, 'valid-bundle');
      const bundled = bundleReleaseArtifacts({ receiptPath: fastReceipt, outDir: validBundleDir });
      expect(bundled.ok).toBe(true);
      expect(verifySha256SumsManifest(validBundleDir).ok).toBe(true);

      for (const badOpts of [null, 'invalid', 123, []]) {
        const res = verifySha256SumsManifest(
          validBundleDir,
          badOpts as unknown as Parameters<typeof verifySha256SumsManifest>[1],
        );
        expect(res.ok, `verifySha256SumsManifest must fail closed on ${JSON.stringify(badOpts)}`).toBe(false);
        expect(
          res.errors.some((e) => /Invalid SHA256SUMS verify options/i.test(e)),
          res.errors.join('\n'),
        ).toBe(true);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17e Deep Spot-Check (F7): renderReleaseNotesMarkdown validates input shape, string fields, and numeric bounds without TypeError or NaN', () => {
    const validInput = {
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      mode: 'fast' as const,
      aggregateSha256: 'a'.repeat(64),
      archiveSha256: 'b'.repeat(64),
      archiveFilename: 'nightcodex-0.1.0.tar.gz',
      archiveBytes: 1024,
      archiveFileCount: 5,
      sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
      budgetsOk: true,
    };
    expect(renderReleaseNotesMarkdown(validInput)).toContain('nightcodex@0.1.0');

    for (const [label, badInput, expectedRe] of [
      ['null', null, /Invalid release notes input/i],
      ['array', [], /Invalid release notes input/i],
      ['hostile-pkg', { ...validInput, packageName: Object.create(null) }, /Invalid packageName/i],
      ['nan-bytes', { ...validInput, archiveBytes: Number.NaN }, /Invalid archiveBytes/i],
      ['neg-count', { ...validInput, archiveFileCount: -1 }, /Invalid archiveFileCount/i],
      ['bad-mode', { ...validInput, mode: 'invalid' }, /Invalid mode/i],
      ['bad-budgetsOk', { ...validInput, budgetsOk: 'yes' }, /Invalid budgetsOk/i],
      ['smoke-empty-obj', { ...validInput, smoke: {} }, /Invalid smoke/i],
      [
        'smoke-hostile-devParity',
        {
          ...validInput,
          smoke: {
            ok: true,
            rootPreviewOk: null,
            subpathOk: null,
            devParityStatus: Object.create(null),
            screenshots: [],
          },
        },
        /Invalid smoke\.devParityStatus/i,
      ],
      [
        'smoke-sparse-screenshots',
        {
          ...validInput,
          smoke: {
            ok: true,
            rootPreviewOk: true,
            subpathOk: true,
            devParityStatus: 'PASS',
            screenshots: new Array(1),
          },
        },
        /Invalid smoke\.screenshots/i,
      ],
      ['diff-empty-obj', { ...validInput, diff: {} }, /Invalid diff/i],
      [
        'diff-nan-kb',
        {
          ...validInput,
          diff: {
            basePackageName: null,
            basePackageVersion: null,
            baseAggregateSha256: null,
            headAggregateSha256: 'a'.repeat(64),
            jsRawBaseKb: Number.NaN,
            jsRawHeadKb: 100,
            jsRawDeltaKb: Number.NaN,
            jsGzipBaseKb: null,
            jsGzipHeadKb: null,
            jsGzipDeltaKb: null,
            addedChunks: null,
            removedChunks: null,
            regressedChunks: null,
            improvedChunks: null,
            unchangedChunks: null,
          },
        },
        /Invalid diff\.jsRawBaseKb/i,
      ],
    ] as const) {
      expect(() => {
        try {
          renderReleaseNotesMarkdown(
            badInput as unknown as Parameters<typeof renderReleaseNotesMarkdown>[0],
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }, label).toThrow(expectedRe);
    }
  });

  it('Commit 18b Recent Core Audit (F4): bundleReleaseArtifacts, verifyReleaseBundle, and verifyReleaseReceipt reject non-boolean policy/force flags without destructive overwrite', () => {
    const tmp = makeTempDir('nc-bundle-c18b-f4-');
    try {
      const srcDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(srcDir);
      const receiptPath = writeReceipt(
        path.join(srcDir, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false }),
      );

      // Existing target directory with sentinel file MUST NOT be clobbered when force: "false" (truthy string!)
      const existingOut = path.join(tmp, 'existing-handoff');
      fs.mkdirSync(existingOut, { recursive: true });
      const sentinelPath = path.join(existingOut, 'precious.txt');
      fs.writeFileSync(sentinelPath, 'keep-me', 'utf8');

      for (const [label, badOpts] of [
        ['force="false"', { receiptPath, outDir: existingOut, force: 'false' as unknown as boolean }],
        ['requireFull="false"', { receiptPath, outDir: path.join(tmp, 'out-rf'), requireFull: 'false' as unknown as boolean }],
        ['requireSmoke="false"', { receiptPath, outDir: path.join(tmp, 'out-rs'), requireSmoke: 'false' as unknown as boolean }],
        ['requireScreenshots="false"', { receiptPath, outDir: path.join(tmp, 'out-rss'), requireScreenshots: 'false' as unknown as boolean }],
      ] as const) {
        expect(() => {
          try {
            bundleReleaseArtifacts(badOpts);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }, label).toThrow(/expected boolean/i);
      }
      expect(fs.readFileSync(sentinelPath, 'utf8')).toBe('keep-me');

      // verifyReleaseBundle & verifyReleaseReceipt must also fail closed on non-boolean policy flags
      const validOut = path.join(tmp, 'valid-handoff');
      const okBundle = bundleReleaseArtifacts({ receiptPath, outDir: validOut });
      expect(okBundle.ok).toBe(true);

      for (const key of ['requireFull', 'requireSmoke', 'requireScreenshots'] as const) {
        const vb = verifyReleaseBundle({
          bundleDir: validOut,
          [key]: 'false' as unknown as boolean,
        });
        expect(vb.ok, `verifyReleaseBundle ${key}`).toBe(false);
        expect(vb.errors.some((e) => /expected boolean/i.test(e)), vb.errors.join('; ')).toBe(true);

        const vr = verifyReleaseReceipt({
          receiptPath: okBundle.receiptPath,
          bundleDir: validOut,
          [key]: 'false' as unknown as boolean,
        });
        expect(vr.ok, `verifyReleaseReceipt ${key}`).toBe(false);
        expect(vr.errors.some((e) => /expected boolean/i.test(e)), vr.errors.join('; ')).toBe(true);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Commit 19 — richer RELEASE_NOTES.md GFM breakdown tables', () => {
  it('preserves minimal legacy diff bullets verbatim (omitting empty ### subsections) and rejects malformed/sparse new diff fields without TypeError', () => {
    const baseInput = {
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      mode: 'full' as const,
      aggregateSha256: 'a'.repeat(64),
      archiveSha256: 'b'.repeat(64),
      archiveFilename: 'nightcodex-0.1.0.tar.gz',
      sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
      archiveBytes: 24_500,
      archiveFileCount: 16,
      budgetsOk: true,
      smoke: null,
    };
    const legacyDiff: ReleaseNotesDiffSummary = {
      basePackageName: 'nightcodex',
      basePackageVersion: '0.0.9',
      baseAggregateSha256: 'c'.repeat(64),
      headAggregateSha256: 'a'.repeat(64),
      jsRawBaseKb: 2800,
      jsRawHeadKb: 2808.38,
      jsRawDeltaKb: 8.38,
      jsGzipBaseKb: 750,
      jsGzipHeadKb: 751.48,
      jsGzipDeltaKb: 1.48,
      addedChunks: 0,
      removedChunks: 0,
      regressedChunks: 1,
      improvedChunks: 0,
      unchangedChunks: 11,
    };

    const legacyNotes = renderReleaseNotesMarkdown({ ...baseInput, diff: legacyDiff });
    expect(legacyNotes).toContain('## Diff Summary');
    expect(legacyNotes).toContain('- **JS Raw**: `2800.00 kB` -> `2808.38 kB` (`+8.38 kB`)');
    expect(legacyNotes).not.toContain('### Budget Headroom');
    expect(legacyNotes).not.toContain('### JS Chunk Breakdown');
    expect(legacyNotes).not.toContain('### Diff Gates');

    const sparseChunks: unknown[] = [];
    sparseChunks[1] = {
      chunkName: 'sim-core',
      status: 'unchanged',
      baseRawKb: 100,
      headRawKb: 100,
      deltaRawKb: 0,
      deltaGzipKb: 0,
      rawHeadroomKb: 50,
      gzipHeadroomKb: 20,
      overBudget: false,
    };
    const sparseGates: unknown[] = [];
    sparseGates[1] = { id: 'head-budget', ok: true, message: 'ok' };

    for (const badDiffOverride of [
      { overBudgetChunks: -1 },
      { totalRawBaseKb: Number.NaN },
      { budgets: 'bad' },
      { budgets: { jsRaw: null, jsGzip: null, cssRaw: null, cssGzip: null } },
      { chunkDiffs: 'bad' },
      { chunkDiffs: sparseChunks },
      { chunkDiffs: [{ chunkName: '', status: 'added', baseRawKb: 0, headRawKb: 1, deltaRawKb: 1, deltaGzipKb: 0.5, rawHeadroomKb: 10, gzipHeadroomKb: 5, overBudget: false }] },
      { chunkDiffs: [{ chunkName: 'sim-core', status: 'bogus', baseRawKb: 0, headRawKb: 1, deltaRawKb: 1, deltaGzipKb: 0.5, rawHeadroomKb: 10, gzipHeadroomKb: 5, overBudget: false }] },
      { truncatedChunkDiffCount: -1 },
      { gates: 'bad' },
      { gates: sparseGates },
      { gates: [{ id: 'head-budget', ok: 'true', message: 'ok' }] },
    ]) {
      expect(() => {
        try {
          renderReleaseNotesMarkdown({
            ...baseInput,
            diff: { ...legacyDiff, ...(badDiffOverride as Record<string, unknown>) } as unknown as ReleaseNotesDiffSummary,
          });
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid diff\./i);
    }
  });

  it('extracts Budget Headroom, JS Chunk Breakdown (from live baseRawBytes/headRawBytes), and Diff Gates from real ReleaseDiffReport, remains byte-identical across --source-bundle-dir, and passes verifyReleaseBundle', () => {
    const tmp = makeTempDir('nc-bundle-c19-rich-');
    try {
      const srcDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(srcDir);
      const parsedArch = parseAndValidateDeterministicTarGz(fs.readFileSync(archive.archivePath));
      const manifestEntry = parsedArch.files.find((f) => f.path === 'build-manifest.json');
      expect(manifestEntry).toBeDefined();
      const headManifest = JSON.parse(manifestEntry!.content.toString('utf8')) as BuildManifest;
      const baseManifest: BuildManifest = {
        ...headManifest,
        packageVersion: '0.0.9',
      };
      const realDiff = diffReleaseManifests(baseManifest, headManifest, {
        thresholds: { failOnBudget: true, maxJsRawDeltaKb: 25, maxJsGzipDeltaKb: 10 },
        baseMeta: { inputPath: '/machine-a/only/base-manifest.json', inputKind: 'manifest-file' },
        headMeta: { inputPath: '/machine-a/only/dist', inputKind: 'dist-dir' },
      });

      const receiptObj = buildValidReceiptObject({
        archive,
        mode: 'full',
        includeSmoke: false,
        includeDiff: true,
      });
      (receiptObj as Record<string, unknown>)['diff'] = realDiff;
      const receiptPath = writeReceipt(path.join(srcDir, 'receipt.json'), receiptObj);

      const outA = path.join(tmp, 'handoff-a');
      const reportA = bundleReleaseArtifacts({ receiptPath, outDir: outA });
      expect(reportA.ok).toBe(true);

      const notesA = fs.readFileSync(reportA.releaseNotesPath, 'utf8');
      expect(notesA).not.toContain('\r');
      expect(notesA).not.toContain('/machine-a/only/');
      expect(notesA).toContain('### Budget Headroom');
      expect(notesA).toContain('### JS Chunk Breakdown');
      expect(notesA).toContain('### Diff Gates');
      expect(notesA).toContain('`sim-core`');
      expect(notesA).toContain('`max-js-raw-delta-kb`');
      expect(notesA).toContain('| JS Raw |');
      expect(notesA).toContain('| CSS Gzip9 |');

      // Relocate via --source-bundle-dir to a completely different directory -> byte-identical RELEASE_NOTES.md & SHA256SUMS
      const outB = path.join(tmp, 'nested', 'handoff-b');
      const reportB = bundleReleaseArtifacts({
        receiptPath: reportA.receiptPath,
        sourceBundleDir: outA,
        outDir: outB,
      });
      expect(reportB.ok).toBe(true);
      expect(fs.readFileSync(reportB.releaseNotesPath).equals(fs.readFileSync(reportA.releaseNotesPath))).toBe(true);
      expect(fs.readFileSync(reportB.sha256SumsPath).equals(fs.readFileSync(reportA.sha256SumsPath))).toBe(true);

      const verifyRes = verifyReleaseBundle({ bundleDir: outB });
      expect(verifyRes.ok, verifyRes.errors.join('\n')).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('sorts & caps >64 chunks and >32 gates deterministically, sanitizes GFM/HTML/BiDi injections in new tables, and keeps bundle.ts acyclic (zero ./diff import)', () => {
    const tmp = makeTempDir('nc-bundle-c19-caps-');
    try {
      const srcDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(srcDir);
      const manyChunks = Array.from({ length: MAX_RELEASE_NOTES_CHUNK_DIFFS + 11 }, (_, idx) => {
        const revIdx = MAX_RELEASE_NOTES_CHUNK_DIFFS + 10 - idx;
        return {
          chunkName:
            revIdx === 0
              ? 'chunk-000|evil`<script>\u202e\r\n'
              : `chunk-${String(revIdx).padStart(3, '0')}`,
          status: 'regressed',
          baseRawBytes: 10_000,
          headRawBytes: 12_000,
          deltaRawDecimalKb: 2,
          deltaGzipDecimalKb: 0.5,
          rawHeadroomDecimalKb: 88,
          gzipHeadroomDecimalKb: 29.5,
          overBudget: false,
        };
      });
      const manyGates = Array.from({ length: MAX_RELEASE_NOTES_GATES + 8 }, (_, idx) => ({
        id: `gate-${String(idx).padStart(2, '0')}`,
        ok: true,
        message: idx === 0 ? 'msg | ` <script> \u202e\r\nnext' : `gate ${idx} ok`,
      }));
      const receiptObj = buildValidReceiptObject({
        archive,
        mode: 'full',
        includeSmoke: false,
        includeDiff: true,
      });
      (receiptObj as Record<string, unknown>)['diff'] = {
        ok: true,
        base: {
          packageName: 'nightcodex',
          packageVersion: '0.0.9',
          aggregateSha256: 'c'.repeat(64),
        },
        head: {
          packageName: 'nightcodex',
          packageVersion: '0.1.0',
          aggregateSha256: archive.aggregateSha256,
        },
        summary: {
          addedChunks: 0,
          removedChunks: 0,
          regressedChunks: manyChunks.length,
          improvedChunks: 0,
          unchangedChunks: 0,
          overBudgetChunks: 0,
        },
        totalsDiff: {
          jsRawBytes: { baseDecimalKb: 100, headDecimalKb: 120, deltaDecimalKb: 20 },
          jsGzipBytes: { baseDecimalKb: 30, headDecimalKb: 35, deltaDecimalKb: 5 },
        },
        chunkDiffs: manyChunks,
        headBudgets: { ok: true, evaluatedChunkCount: manyChunks.length, violations: [] },
        gates: { ok: true, checks: manyGates, failures: [] },
      };
      const receiptPath = writeReceipt(path.join(srcDir, 'receipt.json'), receiptObj);
      const outDir = path.join(tmp, 'handoff-caps');
      const report = bundleReleaseArtifacts({ receiptPath, outDir });
      expect(report.ok).toBe(true);

      const notes = fs.readFileSync(report.releaseNotesPath, 'utf8');
      expect(notes).not.toContain('\r');
      expect(notes).not.toContain('\u202e');
      expect(notes).not.toContain('<script>');
      expect(notes).toContain('\\|');
      // Deterministic ASCII sort before cap: chunk-000*..chunk-063 present, chunk-064..074 omitted (11 omitted)
      expect(notes).toContain('chunk-000');
      expect(notes).toContain('`chunk-063`');
      expect(notes).not.toContain('`chunk-064`');
      expect(notes).toContain('11 additional chunk(s) omitted');
      expect(notes).toContain('`gate-31`');
      expect(notes).not.toContain('`gate-32`');

      // Acyclic DAG check: bundle.ts MUST NOT import ./diff
      const bundleSrc = fs.readFileSync(path.join(REPO_ROOT, 'tools', 'release', 'bundle.ts'), 'utf8');
      expect(bundleSrc).not.toMatch(/from\s+['"]\.\/diff['"]/);

      // Commit 19 R1 (P1 #2 & P2 #3): backslash-escape neutralization & BiDi-only non-empty guard in renderReleaseNotesMarkdown
      const r1Notes = renderReleaseNotesMarkdown({
        packageName: 'nightcodex',
        packageVersion: '0.1.0',
        mode: 'full',
        aggregateSha256: 'a'.repeat(64),
        archiveSha256: 'b'.repeat(64),
        archiveFilename: 'nightcodex-0.1.0.tar.gz',
        sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
        archiveBytes: 24_500,
        archiveFileCount: 16,
        budgetsOk: true,
        smoke: null,
        diff: {
          basePackageName: 'nightcodex',
          basePackageVersion: '0.0.9',
          baseAggregateSha256: 'c'.repeat(64),
          headAggregateSha256: 'a'.repeat(64),
          jsRawBaseKb: 100,
          jsRawHeadKb: 100,
          jsRawDeltaKb: 0,
          jsGzipBaseKb: 30,
          jsGzipHeadKb: 30,
          jsGzipDeltaKb: 0,
          addedChunks: 0,
          removedChunks: 0,
          regressedChunks: 0,
          improvedChunks: 0,
          unchangedChunks: 2,
          chunkDiffs: [
            {
              chunkName: 'foo\\|bar',
              status: 'unchanged',
              baseRawKb: 10,
              headRawKb: 10,
              deltaRawKb: 0,
              deltaGzipKb: 0,
              rawHeadroomKb: 50,
              gzipHeadroomKb: 20,
              overBudget: false,
            },
            {
              chunkName: '\u202e',
              status: 'unchanged',
              baseRawKb: 10,
              headRawKb: 10,
              deltaRawKb: 0,
              deltaGzipKb: 0,
              rawHeadroomKb: 50,
              gzipHeadroomKb: 20,
              overBudget: false,
            },
          ],
          gates: [
            {
              id: 'gate\\|1',
              ok: false,
              message: 'click \\[here\\](https://evil.test) or \\`code\\` or a\\|b',
            },
            {
              id: '\u202e',
              ok: true,
              message: '\u202e',
            },
          ],
        },
      });
      const diffSection = r1Notes.slice(
        r1Notes.indexOf('## Diff Summary'),
        r1Notes.indexOf('## Bundle Contents'),
      );
      expect(diffSection).not.toContain('``');
      expect(diffSection).toContain('| `foo\\\\\\|bar` |');
      expect(diffSection).toContain('| n/a | unchanged |');
      expect(diffSection).toContain('| `gate\\\\\\|1` | FAIL | click \\\\\\[here\\\\\\](https://evil.test) or \\\\\\`code\\\\\\` or a\\\\\\|b |');
      expect(diffSection).toContain('| n/a | PASS | - |');

      // Commit 19 R2 (P1 #1): linear O(N) table code-cell pipe escaping (zero O(N^2) ReDoS on long backslash runs)
      const backslashRun = `${'\\'.repeat(40_000)}x`;
      const redosStart = performance.now();
      const linearNotes = renderReleaseNotesMarkdown({
        packageName: 'nightcodex',
        packageVersion: '0.1.0',
        mode: 'full',
        aggregateSha256: 'a'.repeat(64),
        archiveSha256: 'b'.repeat(64),
        archiveFilename: 'nightcodex-0.1.0.tar.gz',
        sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
        archiveBytes: 24_500,
        archiveFileCount: 16,
        budgetsOk: true,
        smoke: null,
        diff: {
          basePackageName: 'nightcodex',
          basePackageVersion: '0.0.9',
          baseAggregateSha256: 'c'.repeat(64),
          headAggregateSha256: 'a'.repeat(64),
          jsRawBaseKb: 100,
          jsRawHeadKb: 100,
          jsRawDeltaKb: 0,
          jsGzipBaseKb: 30,
          jsGzipHeadKb: 30,
          jsGzipDeltaKb: 0,
          addedChunks: 0,
          removedChunks: 0,
          regressedChunks: 0,
          improvedChunks: 0,
          unchangedChunks: 2,
          chunkDiffs: [
            {
              chunkName: backslashRun,
              status: 'unchanged',
              baseRawKb: 10,
              headRawKb: 10,
              deltaRawKb: 0,
              deltaGzipKb: 0,
              rawHeadroomKb: 50,
              gzipHeadroomKb: 20,
              overBudget: false,
            },
            {
              chunkName: 'a\\|b\\\\|c|d',
              status: 'unchanged',
              baseRawKb: 10,
              headRawKb: 10,
              deltaRawKb: 0,
              deltaGzipKb: 0,
              rawHeadroomKb: 50,
              gzipHeadroomKb: 20,
              overBudget: false,
            },
          ],
        },
      });
      const redosMs = performance.now() - redosStart;
      expect(redosMs, `renderReleaseNotesMarkdown must scale linearly (took ${redosMs.toFixed(1)}ms)`).toBeLessThan(150);
      expect(linearNotes).toContain(`| \`${backslashRun}\` |`);
      expect(linearNotes).toContain('| `a\\\\\\|b\\\\\\\\\\|c\\|d` |');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 19b (F2): parseBundleCliArgs rejects non-array, sparse, and non-string argv cleanly without TypeError', () => {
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
          parseBundleCliArgs(badArgv as unknown as readonly string[], REPO_ROOT);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid CLI argument/i);
    }
  });

  it('Commit 19d (F3): renderReleaseNotesMarkdown, verifyReleaseBundle, and bundleReleaseArtifacts snapshot inputs once without TypeError, policy downgrade, or GFM status flips', () => {
    // 3a. renderReleaseNotesMarkdown: flipping getters on archiveBytes, budgets, chunkDiffs.overBudget, gates.ok
    let archBytesReads = 0;
    let fileCountReads = 0;
    let modeReads = 0;
    let overBudgetReads = 0;
    let gateOkReads = 0;
    let chunksArrReads = 0;
    let gatesArrReads = 0;
    const notes = renderReleaseNotesMarkdown({
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      get mode(): 'fast' | 'full' {
        modeReads += 1;
        return modeReads === 1 ? 'full' : ('broken' as 'full');
      },
      aggregateSha256: 'a'.repeat(64),
      archiveSha256: 'b'.repeat(64),
      archiveFilename: 'nightcodex-0.1.0.tar.gz',
      sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
      get archiveBytes(): number {
        archBytesReads += 1;
        return archBytesReads === 1 ? 24_500 : (Symbol('x') as unknown as number);
      },
      get archiveFileCount(): number {
        fileCountReads += 1;
        return fileCountReads === 1 ? 16 : (Symbol('y') as unknown as number);
      },
      budgetsOk: true,
      smoke: null,
      diff: {
        basePackageName: 'nightcodex',
        basePackageVersion: '0.0.9',
        baseAggregateSha256: 'c'.repeat(64),
        headAggregateSha256: 'a'.repeat(64),
        jsRawBaseKb: 100,
        jsRawHeadKb: 105,
        jsRawDeltaKb: 5,
        jsGzipBaseKb: 30,
        jsGzipHeadKb: 31,
        jsGzipDeltaKb: 1,
        addedChunks: 0,
        removedChunks: 0,
        regressedChunks: 1,
        improvedChunks: 0,
        unchangedChunks: 0,
        get chunkDiffs() {
          chunksArrReads += 1;
          return chunksArrReads === 1
            ? [
                {
                  chunkName: 'sim-core',
                  status: 'regressed' as const,
                  baseRawKb: 100,
                  headRawKb: 105,
                  deltaRawKb: 5,
                  deltaGzipKb: 1,
                  rawHeadroomKb: 50,
                  gzipHeadroomKb: 20,
                  get overBudget(): boolean {
                    overBudgetReads += 1;
                    return overBudgetReads === 1 ? false : ('false' as unknown as boolean);
                  },
                },
              ]
            : null;
        },
        get gates() {
          gatesArrReads += 1;
          return gatesArrReads === 1
            ? [
                {
                  id: 'max-js-raw-delta-kb',
                  get ok(): boolean {
                    gateOkReads += 1;
                    return gateOkReads === 1 ? false : ('false' as unknown as boolean);
                  },
                  message: 'exceeded threshold',
                },
              ]
            : null;
        },
      },
    });
    expect(archBytesReads).toBe(1);
    expect(fileCountReads).toBe(1);
    expect(modeReads).toBe(1);
    expect(chunksArrReads).toBe(1);
    expect(gatesArrReads).toBe(1);
    expect(overBudgetReads).toBe(1);
    expect(gateOkReads).toBe(1);
    expect(notes).toContain('| `sim-core` | regressed | 100.00 | 105.00 | +5.00 | +1.00 | +50.00 | +20.00 | OK |');
    expect(notes).toContain('| `max-js-raw-delta-kb` | FAIL | exceeded threshold |');

    // 3b. verifyReleaseBundle: flipping bundleDir & requireFull getters must NEVER throw raw TypeError or silently downgrade policy
    let bDirReads = 0;
    const flipDirRes = verifyReleaseBundle({
      get bundleDir(): string {
        bDirReads += 1;
        return bDirReads === 1 ? path.join(os.tmpdir(), 'nonexistent-c19d-bundle') : (null as unknown as string);
      },
    });
    expect(bDirReads).toBe(1);
    expect(flipDirRes.ok).toBe(false);

    const throwingBundleRes = verifyReleaseBundle({
      get bundleDir(): string {
        throw new Error('bundleDir getter boom');
      },
    });
    expect(throwingBundleRes.ok).toBe(false);
    expect(throwingBundleRes.errors.some((e) => /bundleDir getter boom/i.test(e))).toBe(true);

    // 3c. verifyReleaseBundle policy-gate downgrade check on real fast bundle
    const tmp = makeTempDir('nightcodex-bundle-c19d-');
    try {
      const archive = createSyntheticArchive(tmp);
      const fastReceipt = writeReceipt(
        path.join(tmp, 'fast-receipt.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );
      const outBundleDir = path.join(tmp, 'handoff');
      const bundled = bundleReleaseArtifacts({
        receiptPath: fastReceipt,
        outDir: outBundleDir,
        repoRoot: tmp,
      });
      expect(bundled.ok, bundled.errors.join('\n')).toBe(true);

      let reqFullReads = 0;
      const policyRes = verifyReleaseBundle({
        bundleDir: outBundleDir,
        get requireFull(): boolean {
          reqFullReads += 1;
          return reqFullReads === 1 ? true : false;
        },
      });
      expect(reqFullReads).toBe(1);
      expect(policyRes.ok).toBe(false);
      expect(
        policyRes.errors.some((e) => /mode.*full|--require-full/i.test(e)),
        policyRes.errors.join('\n'),
      ).toBe(true);

      // 3d. bundleReleaseArtifacts: flipping outDir getter must be read once (zero raw TypeError)
      let outDirReads = 0;
      const singleOutDir = path.join(tmp, 'handoff-2');
      const bundled2 = bundleReleaseArtifacts({
        receiptPath: fastReceipt,
        repoRoot: tmp,
        get outDir(): string {
          outDirReads += 1;
          return outDirReads === 1 ? singleOutDir : (123 as unknown as string);
        },
      });
      expect(outDirReads).toBe(1);
      expect(bundled2.ok, bundled2.errors.join('\n')).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 19f (F2): verifySha256SumsManifest catches throwing option getters and returns structured ok=false without throwing', () => {
    const missingDir = path.join(os.tmpdir(), 'nonexistent-c19f-sums-bundle');

    const resFilename = verifySha256SumsManifest(missingDir, {
      get manifestFilename(): string {
        throw new Error('manifestFilename getter boom');
      },
    });
    expect(resFilename.ok).toBe(false);
    expect(resFilename.errors.some((e) => /manifestFilename getter boom/i.test(e))).toBe(true);

    const resMaxManifest = verifySha256SumsManifest(missingDir, {
      get maxManifestBytes(): number {
        throw new Error('maxManifestBytes getter boom');
      },
    });
    expect(resMaxManifest.ok).toBe(false);
    expect(resMaxManifest.errors.some((e) => /maxManifestBytes getter boom/i.test(e))).toBe(true);

    const resMaxFile = verifySha256SumsManifest(missingDir, {
      get maxFileBytes(): number {
        throw new Error('maxFileBytes getter boom');
      },
    });
    expect(resMaxFile.ok).toBe(false);
    expect(resMaxFile.errors.some((e) => /maxFileBytes getter boom/i.test(e))).toBe(true);
  });

  it('Commit 19g (F4/F5): value-aware wantsJson for --out-dir --json, BiDi/C1 stripping in inline RELEASE_NOTES fields, and hardened formatBundle*HumanReport', () => {
    // F4a: CLI --out-dir --json emits human stderr error, NOT JSON stdout
    const cliProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/bundle.ts', '--out-dir', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    );
    expect(cliProc.status).toBe(1);
    expect(cliProc.stdout.trim()).toBe('');
    expect(cliProc.stderr).toMatch(/Error:/);

    // F4b: sanitizeMarkdownInline strips BiDi overrides (\u202e, \u2066) and C1 controls (\u0085)
    const notes = renderReleaseNotesMarkdown({
      packageName: 'night\u202ecodex\u0085',
      packageVersion: '0.1.0\u2066',
      mode: 'full',
      archiveFilename: 'nightcodex\u202e-0.1.0.tar.gz',
      sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
      archiveSha256: 'a'.repeat(64),
      aggregateSha256: 'b'.repeat(64),
      archiveBytes: 1024,
      archiveFileCount: 16,
      budgetsOk: true,
      smoke: null,
      diff: null,
    });
    expect(notes).not.toMatch(/[\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/);

    // F5: formatBundleHumanReport & formatBundleVerifyHumanReport reject null/non-object cleanly (not raw TypeError)
    for (const bad of [null, undefined, 'bad', {}] as unknown[]) {
      expect(() => {
        try {
          formatBundleHumanReport(bad as ReleaseBundleReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release bundle report/i);
      expect(() => {
        try {
          formatBundleVerifyHumanReport(bad as ReleaseBundleVerifyReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release bundle verify report/i);
    }

    // R1 F1a: formatBundleVerifyHumanReport rejects malformed screenshots (missing files/errors) with Error, NOT TypeError
    for (const badShotsCase of [
      { screenshots: { checked: true, ok: false }, pattern: /receiptVerification\.screenshots\.files/i },
      { screenshots: { checked: true, ok: false, files: [] }, pattern: /receiptVerification\.screenshots\.errors/i },
    ]) {
      expect(() => {
        try {
          formatBundleVerifyHumanReport({
            ok: true,
            errors: [],
            manifestVerification: { ok: true, entries: [{}], errors: [] },
            receiptVerification: {
              smokeIncluded: false,
              archivePath: '/a',
              sha256FilePath: '/s',
              checks: [],
              errors: [],
              screenshots: badShotsCase.screenshots,
            },
          } as unknown as ReleaseBundleVerifyReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(badShotsCase.pattern);
    }

    // R1 F1b: formatBundleVerifyHumanReport snapshots manifestVerification/receiptVerification sub-properties once
    let mOkReads = 0;
    let mEntriesReads = 0;
    let mErrorsReads = 0;
    let rSmokeReads = 0;
    let rErrorsReads = 0;
    let rChecksReads = 0;
    let rShotsReads = 0;
    let rArchReads = 0;
    let rShaReads = 0;
    const formattedSnap = formatBundleVerifyHumanReport({
      ok: true,
      durationMs: 5,
      bundleDir: '/b',
      receiptPath: '/b/receipt.json',
      manifestPath: '/b/SHA256SUMS',
      releaseNotesPath: '/b/RELEASE_NOTES.md',
      verifiedFileCount: 1,
      errors: [],
      manifestVerification: {
        get ok() {
          mOkReads += 1;
          return mOkReads === 1 ? true : ('bad' as unknown as boolean);
        },
        get entries() {
          mEntriesReads += 1;
          return mEntriesReads === 1 ? [{ relativePath: 'receipt.json' }] : null;
        },
        get errors() {
          mErrorsReads += 1;
          return mErrorsReads === 1 ? [] : null;
        },
      },
      receiptVerification: {
        get smokeIncluded() {
          rSmokeReads += 1;
          return rSmokeReads === 1 ? false : ('bad' as unknown as boolean);
        },
        get archivePath() {
          rArchReads += 1;
          return rArchReads === 1 ? '/b/a.tar.gz' : null;
        },
        get sha256FilePath() {
          rShaReads += 1;
          return rShaReads === 1 ? '/b/a.tar.gz.sha256' : null;
        },
        get checks() {
          rChecksReads += 1;
          return rChecksReads === 1 ? [] : null;
        },
        get errors() {
          rErrorsReads += 1;
          return rErrorsReads === 1 ? [] : null;
        },
        get screenshots() {
          rShotsReads += 1;
          return rShotsReads === 1
            ? { checked: false, ok: true, resolvedDir: null, files: [], errors: [] }
            : null;
        },
      },
    } as unknown as ReleaseBundleVerifyReport);
    expect(mOkReads).toBe(1);
    expect(mEntriesReads).toBe(1);
    expect(mErrorsReads).toBe(1);
    expect(rSmokeReads).toBe(1);
    expect(rErrorsReads).toBe(1);
    expect(rChecksReads).toBe(1);
    expect(rShotsReads).toBe(1);
    expect(rArchReads).toBe(1);
    expect(rShaReads).toBe(1);
    expect(formattedSnap).toContain('[PASS] inventory');

    // R1 F2: verifySha256SumsManifest returns ok:false even when thrown Error has throwing .message getter
    const hostileErr = Object.defineProperty(new Error('x'), 'message', {
      get() {
        throw new Error('msg-getter-boom');
      },
    });
    const badMsgRes = verifySha256SumsManifest('/tmp/x', {
      get manifestFilename(): string {
        throw hostileErr;
      },
    });
    expect(badMsgRes.ok).toBe(false);
    expect(badMsgRes.errors.length).toBeGreaterThan(0);
  });

  it('Commit 19h (Retro F1 & F3): renders Total/CSS diff totals and overBudget chunk count in RELEASE_NOTES.md, and rejects explicit null caps/manifestFilename upfront before disk I/O', () => {
    // Retro F1 (P1): renderReleaseNotesMarkdown renders Total Raw/Gzip9, CSS Raw/Gzip9, and overBudget chunks
    const rn = renderReleaseNotesMarkdown({
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      mode: 'full',
      aggregateSha256: 'a'.repeat(64),
      archiveSha256: 'b'.repeat(64),
      archiveFilename: 'nightcodex-0.1.0.tar.gz',
      sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
      archiveBytes: 1000,
      archiveFileCount: 5,
      budgetsOk: true,
      smoke: null,
      diff: {
        basePackageName: 'nightcodex',
        basePackageVersion: '0.0.9',
        baseAggregateSha256: 'c'.repeat(64),
        headAggregateSha256: 'a'.repeat(64),
        jsRawBaseKb: 100,
        jsRawHeadKb: 110,
        jsRawDeltaKb: 10,
        jsGzipBaseKb: 30,
        jsGzipHeadKb: 33,
        jsGzipDeltaKb: 3,
        addedChunks: 0,
        removedChunks: 0,
        regressedChunks: 1,
        improvedChunks: 0,
        unchangedChunks: 2,
        overBudgetChunks: 7,
        totalRawBaseKb: 555.55,
        totalRawHeadKb: 666.66,
        totalRawDeltaKb: 111.11,
        totalGzipBaseKb: 222.22,
        totalGzipHeadKb: 233.33,
        totalGzipDeltaKb: 11.11,
        cssRawBaseKb: 12.34,
        cssRawHeadKb: 14.56,
        cssRawDeltaKb: 2.22,
        cssGzipBaseKb: 4.56,
        cssGzipHeadKb: 5.67,
        cssGzipDeltaKb: 1.11,
      },
    });
    expect(rn).toContain('- **Total Raw**: `555.55 kB` -> `666.66 kB` (`+111.11 kB`)');
    expect(rn).toContain('- **Total Gzip9**: `222.22 kB` -> `233.33 kB` (`+11.11 kB`)');
    expect(rn).toContain('- **CSS Raw**: `12.34 kB` -> `14.56 kB` (`+2.22 kB`)');
    expect(rn).toContain('- **CSS Gzip9**: `4.56 kB` -> `5.67 kB` (`+1.11 kB`)');
    expect(rn).toContain(
      '- **Chunks**: added=`0`, removed=`0`, regressed=`1`, improved=`0`, unchanged=`2`, overBudget=`7`',
    );

    // Retro F3 (P2): explicit null caps/manifestFilename rejected upfront BEFORE lstatSync
    const lstatSpy = vi.spyOn(fs, 'lstatSync');
    try {
      const sumsNullFilename = verifySha256SumsManifest('nonexistent-c19h-dir', {
        manifestFilename: null as unknown as string,
      });
      expect(sumsNullFilename.ok).toBe(false);
      expect(sumsNullFilename.errors[0]).toMatch(/Invalid manifest filename "null"/i);

      const sumsNullMaxManifest = verifySha256SumsManifest('nonexistent-c19h-dir', {
        maxManifestBytes: null as unknown as number,
      });
      expect(sumsNullMaxManifest.ok).toBe(false);
      expect(sumsNullMaxManifest.errors[0]).toMatch(/Invalid maxManifestBytes "null"/i);

      const sumsNullMaxFile = verifySha256SumsManifest('nonexistent-c19h-dir', {
        maxFileBytes: null as unknown as number,
      });
      expect(sumsNullMaxFile.ok).toBe(false);
      expect(sumsNullMaxFile.errors[0]).toMatch(/Invalid maxFileBytes "null"/i);

      const bundleNullCaps = verifyReleaseBundle({
        bundleDir: 'nonexistent-c19h-dir',
        maxManifestBytes: null as unknown as number,
        maxFileBytes: null as unknown as number,
        maxReceiptBytes: null as unknown as number,
      });
      expect(bundleNullCaps.ok).toBe(false);
      expect(bundleNullCaps.errors.some((e) => /Invalid maxManifestBytes "null"/i.test(e))).toBe(true);
      expect(bundleNullCaps.errors.some((e) => /Invalid maxFileBytes "null"/i.test(e))).toBe(true);
      expect(bundleNullCaps.errors.some((e) => /Invalid maxReceiptBytes "null"/i.test(e))).toBe(true);
      expect(lstatSpy).not.toHaveBeenCalled();
    } finally {
      lstatSpy.mockRestore();
    }
  });

  it('Commit 21b (F2): formatBundleHumanReport & formatBundleVerifyHumanReport reject non-boolean flags and null receiptVerification.screenshots', () => {
    const validBundleReport = {
      ok: true,
      outDir: '/b',
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      receiptMode: 'full',
      smokeIncluded: false,
      budgetsOk: true,
      archivePath: '/b/nightcodex-0.1.0.tar.gz',
      archiveBytes: 100,
      archiveFileCount: 2,
      archiveSha256: 'a'.repeat(64),
      aggregateSha256: 'b'.repeat(64),
      sha256SumsSha256: 'c'.repeat(64),
      screensDir: null,
      screenshotCount: 0,
      durationMs: 5,
      artifacts: [],
      errors: [],
    };
    for (const bad of [
      { report: { ...validBundleReport, smokeIncluded: 'true' }, pattern: /smokeIncluded.*boolean/i },
      { report: { ...validBundleReport, budgetsOk: 'true' }, pattern: /budgetsOk.*boolean/i },
    ]) {
      expect(() => {
        try {
          formatBundleHumanReport(bad.report as unknown as ReleaseBundleReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(bad.pattern);
    }

    const validVerifyReport = {
      ok: true,
      durationMs: 5,
      bundleDir: '/b',
      receiptPath: '/b/receipt.json',
      manifestPath: '/b/SHA256SUMS',
      releaseNotesPath: '/b/RELEASE_NOTES.md',
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      receiptMode: 'full',
      archiveSha256: 'a'.repeat(64),
      aggregateSha256: 'b'.repeat(64),
      sha256SumsSha256: 'c'.repeat(64),
      verifiedFileCount: 1,
      screenshotCount: 0,
      manifestVerification: { ok: true, entries: [{}], errors: [] },
      receiptVerification: {
        smokeIncluded: false,
        archivePath: '/b/a.tar.gz',
        sha256FilePath: '/b/a.tar.gz.sha256',
        checks: [],
        errors: [],
        screenshots: { checked: false, ok: true, resolvedDir: null, files: [], errors: [] },
      },
      errors: [],
    };
    const badVerifyCases = [
      {
        report: {
          ...validVerifyReport,
          manifestVerification: { ...validVerifyReport.manifestVerification, ok: 'true' },
        },
        pattern: /manifestVerification\.ok.*boolean/i,
      },
      {
        report: {
          ...validVerifyReport,
          receiptVerification: { ...validVerifyReport.receiptVerification, smokeIncluded: 'true' },
        },
        pattern: /receiptVerification\.smokeIncluded.*boolean/i,
      },
      {
        report: {
          ...validVerifyReport,
          receiptVerification: { ...validVerifyReport.receiptVerification, screenshots: null },
        },
        pattern: /receiptVerification\.screenshots.*plain object/i,
      },
      {
        report: {
          ...validVerifyReport,
          receiptVerification: { ...validVerifyReport.receiptVerification, screenshots: undefined },
        },
        pattern: /receiptVerification\.screenshots.*plain object/i,
      },
    ];
    for (const c of badVerifyCases) {
      expect(() => {
        try {
          formatBundleVerifyHumanReport(c.report as unknown as ReleaseBundleVerifyReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(c.pattern);
    }
  });

  it('Commit 21c (F1/F4): revoked Proxy returns ok=false in verifyReleaseBundle/verifySha256SumsManifest and bundleReleaseArtifacts rejects explicit null maxReceiptBytes', () => {
    const rev = Proxy.revocable({}, {});
    rev.revoke();

    const bundleRes = verifyReleaseBundle(
      rev.proxy as unknown as Parameters<typeof verifyReleaseBundle>[0],
    );
    expect(bundleRes.ok).toBe(false);
    expect(bundleRes.errors[0]).toMatch(/expected plain object/i);

    const sumsRes = verifySha256SumsManifest(
      'nonexistent-c21c-dir',
      rev.proxy as unknown as Parameters<typeof verifySha256SumsManifest>[1],
    );
    expect(sumsRes.ok).toBe(false);
    expect(sumsRes.errors[0]).toMatch(/expected plain object/i);

    const lstatSpy = vi.spyOn(fs, 'lstatSync');
    try {
      expect(() =>
        bundleReleaseArtifacts({
          receiptPath: 'nonexistent-c21c-receipt.json',
          outDir: 'nonexistent-c21c-out',
          maxReceiptBytes: null as unknown as number,
        }),
      ).toThrow(/Invalid maxReceiptBytes "null"/i);
      expect(lstatSpy).not.toHaveBeenCalled();
    } finally {
      lstatSpy.mockRestore();
    }
  });

  it('Commit 22b (Known #5 & #7 siblings): bounds Proxy arrays in renderReleaseNotesMarkdown & bundle human formatters and clamps -0.00', () => {
    const hasThrowingArr = new Proxy(['x'], {
      has() {
        throw new TypeError('bundle-has-boom');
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

    const validBundleRep: ReleaseBundleReport = {
      ok: true,
      outDir: '/tmp/out',
      sourceReceiptPath: '/tmp/src/receipt.json',
      receiptPath: '/tmp/out/receipt.json',
      releaseNotesPath: '/tmp/out/RELEASE_NOTES.md',
      sha256SumsPath: '/tmp/out/SHA256SUMS',
      sha256SumsSha256: 'a'.repeat(64),
      archivePath: '/tmp/out/nightcodex-0.1.0.tar.gz',
      sha256FilePath: '/tmp/out/nightcodex-0.1.0.tar.gz.sha256',
      screensDir: null,
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      receiptMode: 'full',
      archiveSha256: 'b'.repeat(64),
      archiveBytes: 100,
      archiveFileCount: 2,
      aggregateSha256: 'c'.repeat(64),
      budgetsOk: true,
      smokeIncluded: false,
      screenshotCount: 0,
      artifacts: [],
      sourceVerification: {} as ReleaseBundleReport['sourceVerification'],
      stagedVerification: {} as ReleaseBundleReport['stagedVerification'],
      manifestVerification: {
        ok: true,
        bundleDir: '/tmp/out',
        manifestPath: '/tmp/out/SHA256SUMS',
        entries: [],
        verifiedFileCount: 0,
        errors: [],
      },
      durationMs: -0.001,
      errors: [],
    };
    const validVerifyRep: ReleaseBundleVerifyReport = {
      ok: true,
      bundleDir: '/tmp/out',
      receiptPath: '/tmp/out/receipt.json',
      manifestPath: '/tmp/out/SHA256SUMS',
      releaseNotesPath: '/tmp/out/RELEASE_NOTES.md',
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      receiptMode: 'full',
      archiveSha256: 'b'.repeat(64),
      aggregateSha256: 'c'.repeat(64),
      sha256SumsSha256: 'a'.repeat(64),
      verifiedFileCount: 0,
      screenshotCount: 0,
      manifestVerification: {
        ok: true,
        bundleDir: '/tmp/out',
        manifestPath: '/tmp/out/SHA256SUMS',
        entries: [],
        verifiedFileCount: 0,
        errors: [],
      },
      receiptVerification: null,
      durationMs: -0.001,
      errors: [],
    };

    expect(formatBundleHumanReport(validBundleRep)).not.toContain('-0.00');
    expect(formatBundleVerifyHumanReport(validVerifyRep)).not.toContain('-0.00');

    for (const badArr of [hasThrowingArr, hugeLenArr]) {
      expect(() => {
        try {
          formatBundleHumanReport({
            ...validBundleRep,
            errors: badArr as unknown as readonly string[],
          });
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release bundle report\.errors/i);

      expect(() => {
        try {
          formatBundleVerifyHumanReport({
            ...validVerifyRep,
            errors: badArr as unknown as readonly string[],
          });
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release bundle verify report\.errors/i);

      expect(() => {
        try {
          renderReleaseNotesMarkdown({
            packageName: 'nightcodex',
            packageVersion: '0.1.0',
            mode: 'full',
            archiveFilename: 'nightcodex-0.1.0.tar.gz',
            sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
            archiveBytes: 100,
            archiveSha256: 'a'.repeat(64),
            aggregateSha256: 'b'.repeat(64),
            archiveFileCount: 2,
            budgetsOk: true,
            smoke: {
              ok: true,
              rootPreviewOk: true,
              subpathOk: true,
              devParityStatus: 'PASS',
              screenshots: badArr as unknown as readonly never[],
            },
            diff: null,
          });
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid smoke\.screenshots/i);
    }

    // R1-4 (P1): throwing TypeError getters on smokeIncluded / bundleDir MUST throw domain Error (NOT TypeError)
    const throwingBundle = Object.defineProperty({ ...validBundleRep }, 'smokeIncluded', {
      enumerable: true,
      get() {
        throw new TypeError('bundle-smoke-boom');
      },
    });
    expect(() => {
      try {
        formatBundleHumanReport(throwingBundle as unknown as ReleaseBundleReport);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid release bundle report/i);

    const throwingVerify = Object.defineProperty({ ...validVerifyRep }, 'bundleDir', {
      enumerable: true,
      get() {
        throw new TypeError('bundle-verify-dir-boom');
      },
    });
    expect(() => {
      try {
        formatBundleVerifyHumanReport(throwingVerify as unknown as ReleaseBundleVerifyReport);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid release bundle verify report/i);

    // NEW-5 minor polish: nested screens/sub/evil.png MUST NOT bypass tight caps as a top-level screens/*.png screenshot
    const tmpNested = makeTempDir('nc-bundle-c22b-nested-png-');
    try {
      const srcDir = path.join(tmpNested, 'src');
      const archive = createSyntheticArchive(srcDir);
      const receiptPath = writeReceipt(
        path.join(srcDir, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false }),
      );
      const outDir = path.join(tmpNested, 'handoff');
      const bun = bundleReleaseArtifacts({ receiptPath, outDir });
      expect(bun.ok, bun.errors.join('\n')).toBe(true);
      const nestedDir = path.join(outDir, 'screens', 'sub');
      fs.mkdirSync(nestedDir, { recursive: true });
      const evilPng = Buffer.alloc(10 * 1024, 0x41);
      fs.writeFileSync(path.join(nestedDir, 'evil.png'), evilPng);
      const evilSha = crypto.createHash('sha256').update(evilPng).digest('hex');
      const sumsLines = fs
        .readFileSync(bun.sha256SumsPath, 'utf8')
        .trimEnd()
        .split('\n');
      sumsLines.push(`${evilSha}  screens/sub/evil.png`);
      sumsLines.sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : a.slice(66) > b.slice(66) ? 1 : 0));
      fs.writeFileSync(bun.sha256SumsPath, `${sumsLines.join('\n')}\n`, 'utf8');
      const nestedRes = verifyReleaseBundle({
        bundleDir: outDir,
        maxReceiptBytes: 2048,
        maxArchiveUncompressedBytes: 2048,
      });
      expect(nestedRes.ok).toBe(false);
      expect(nestedRes.errors.join('\n')).toMatch(/screens\/sub\/evil\.png.*2048|size.*bounds|exceeds/i);

      // Commit 24b Retro P2 #9: renderReleaseNotesMarkdown must NOT overflow 1e308 * 100 to "Infinity"
      const extremeNotes = renderReleaseNotesMarkdown({
        packageName: 'nightcodex',
        packageVersion: '0.1.0',
        mode: 'full',
        archiveFilename: 'nightcodex-0.1.0.tar.gz',
        sha256Filename: 'nightcodex-0.1.0.tar.gz.sha256',
        archiveBytes: 1234,
        archiveFileCount: 10,
        archiveSha256: 'a'.repeat(64),
        aggregateSha256: 'b'.repeat(64),
        budgetsOk: true,
        diff: {
          basePackageName: 'nightcodex',
          basePackageVersion: '0.1.0',
          baseAggregateSha256: 'c'.repeat(64),
          headAggregateSha256: 'b'.repeat(64),
          jsRawBaseKb: 1e308,
          jsRawHeadKb: 1e308,
          jsRawDeltaKb: 1e308,
          jsGzipBaseKb: 100,
          jsGzipHeadKb: 100,
          jsGzipDeltaKb: 0,
          addedChunks: 0,
          removedChunks: 0,
          regressedChunks: 0,
          improvedChunks: 0,
          unchangedChunks: 1,
          budgets: {
            jsRaw: {
              headDecimalKb: 1e308,
              limitDecimalKb: 1e308,
              headroomDecimalKb: 1e308,
              utilizationPct: 1e308,
              overBudget: false,
            },
            jsGzip: {
              headDecimalKb: 100,
              limitDecimalKb: 200,
              headroomDecimalKb: 100,
              utilizationPct: 50,
              overBudget: false,
            },
            cssRaw: {
              headDecimalKb: 10,
              limitDecimalKb: 100,
              headroomDecimalKb: 90,
              utilizationPct: 10,
              overBudget: false,
            },
            cssGzip: {
              headDecimalKb: 5,
              limitDecimalKb: 50,
              headroomDecimalKb: 45,
              utilizationPct: 10,
              overBudget: false,
            },
          },
          chunkDiffs: [
            {
              chunkName: 'index',
              status: 'unchanged',
              baseRawKb: 1e308,
              headRawKb: 1e308,
              deltaRawKb: 1e308,
              deltaGzipKb: 0,
              rawHeadroomKb: 1e308,
              gzipHeadroomKb: 10,
              overBudget: false,
            },
          ],
        },
        smoke: null,
      });
      expect(extremeNotes).not.toContain('Infinity');

      // Commit 24c P1 #3: renderReleaseNotesMarkdown & bundleReleaseArtifacts guard throwing getters (zero raw TypeError)
      const throwingNotesInput = Object.defineProperty({}, 'packageName', {
        enumerable: true,
        get() {
          throw new TypeError('bundle-notes-pkg-boom');
        },
      });
      expect(() => {
        try {
          renderReleaseNotesMarkdown(throwingNotesInput as unknown as Parameters<typeof renderReleaseNotesMarkdown>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release notes/i);

      const throwingBundleOpts = Object.defineProperty({}, 'force', {
        enumerable: true,
        get() {
          throw new TypeError('bundle-opts-force-boom');
        },
      });
      expect(() => {
        try {
          bundleReleaseArtifacts(throwingBundleOpts as unknown as Parameters<typeof bundleReleaseArtifacts>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid bundle options/i);
    } finally {
      fs.rmSync(tmpNested, { recursive: true, force: true });
    }
  });

  it('Commit 25c (P1-1, P1-4, P2-7): enforces case-insensitive bundle entry byte caps, reads receipt/archive/sidecar 1x in verifyReleaseBundle, and prevents empty `` code spans in RELEASE_NOTES.md', () => {
    const tmp = makeTempDir('nc-bundle-c25c-');
    try {
      const srcDir = path.join(tmp, 'src');
      const archive = createSyntheticArchive(srcDir);
      const receiptPath = writeReceipt(
        path.join(srcDir, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false }),
      );
      const outDir = path.join(tmp, 'handoff');
      const bun = bundleReleaseArtifacts({ receiptPath, outDir });
      expect(bun.ok, bun.errors.join('\n')).toBe(true);

      // P1-4: verifyReleaseBundle reads receipt.json, .tar.gz, and .sha256 strictly 1x each (zero 3x/2x re-reads)
      const archiveBase = path.basename(bun.archivePath);
      const shaBase = path.basename(bun.sha256FilePath);
      const openCounts = new Map<string, number>();
      const realOpenSync = fs.openSync.bind(fs);
      const countSpy = vi.spyOn(fs, 'openSync').mockImplementation((filePath, ...rest) => {
        if (typeof filePath === 'string') {
          const base = path.basename(filePath);
          openCounts.set(base, (openCounts.get(base) ?? 0) + 1);
        }
        return realOpenSync(filePath, ...rest);
      });
      let verifyRes: ReleaseBundleVerifyReport;
      try {
        verifyRes = verifyReleaseBundle({ bundleDir: outDir });
      } finally {
        countSpy.mockRestore();
      }
      expect(verifyRes.ok, verifyRes.errors.join('\n')).toBe(true);
      expect(openCounts.get(NORMALIZED_RECEIPT_FILENAME)).toBe(1);
      expect(openCounts.get(archiveBase)).toBe(1);
      expect(openCounts.get(shaBase)).toBe(1);

      // P1-1: Uppercase .SHA256, .TAR.GZ, and screens/*.PNG must match the same entry caps as lowercase extensions
      const appendToSums = (bundleRoot: string, relPath: string, data: Buffer): void => {
        const abs = path.join(bundleRoot, ...relPath.split('/'));
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, data);
        const sha = crypto.createHash('sha256').update(data).digest('hex');
        const sumsFile = path.join(bundleRoot, SHA256SUMS_FILENAME);
        const lines = fs.readFileSync(sumsFile, 'utf8').trimEnd().split('\n');
        lines.push(`${sha}  ${relPath}`);
        lines.sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : a.slice(66) > b.slice(66) ? 1 : 0));
        fs.writeFileSync(sumsFile, `${lines.join('\n')}\n`, 'utf8');
      };

      const upperShaDir = path.join(tmp, 'upper-sha');
      fs.cpSync(outDir, upperShaDir, { recursive: true });
      appendToSums(upperShaDir, 'EVIL.SHA256', Buffer.alloc(10 * 1024, 0x61));
      const upperShaRes = verifyReleaseBundle({
        bundleDir: upperShaDir,
        maxReceiptBytes: 100 * 1024,
        maxArchiveUncompressedBytes: 100 * 1024,
      });
      expect(upperShaRes.ok).toBe(false);
      expect(
        upperShaRes.errors.some((e) => /EVIL\.SHA256/i.test(e) && /4096|bounds|exceeds/i.test(e)),
        upperShaRes.errors.join('\n'),
      ).toBe(true);

      const upperTarDir = path.join(tmp, 'upper-tar');
      fs.cpSync(outDir, upperTarDir, { recursive: true });
      appendToSums(upperTarDir, 'EVIL.TAR.GZ', Buffer.alloc(10 * 1024, 0x62));
      const upperTarRes = verifyReleaseBundle({
        bundleDir: upperTarDir,
        maxReceiptBytes: 100 * 1024,
        maxArchiveUncompressedBytes: 2048,
      });
      expect(upperTarRes.ok).toBe(false);
      expect(
        upperTarRes.errors.some((e) => /EVIL\.TAR\.GZ/i.test(e) && /2048|bounds|exceeds/i.test(e)),
        upperTarRes.errors.join('\n'),
      ).toBe(true);

      const upperPngDir = path.join(tmp, 'upper-png');
      fs.cpSync(outDir, upperPngDir, { recursive: true });
      appendToSums(upperPngDir, 'screens/SHOT.PNG', Buffer.alloc(10 * 1024, 0x63));
      const upperPngRes = verifyReleaseBundle({
        bundleDir: upperPngDir,
        maxReceiptBytes: 2048,
        maxArchiveUncompressedBytes: 2048,
      });
      expect(upperPngRes.ok).toBe(false);
      // Must NOT fail the 2048 B generic cap because screens/SHOT.PNG gets the screenshot cap (32 MiB)
      expect(
        upperPngRes.errors.some((e) => /screens\/SHOT\.PNG/i.test(e) && /2048/i.test(e)),
        upperPngRes.errors.join('\n'),
      ).toBe(false);

      // P2-7: Backtick/BiDi-only inline fields in renderReleaseNotesMarkdown MUST never emit empty `` code spans
      const sanitizedNotes = renderReleaseNotesMarkdown({
        packageName: '```',
        packageVersion: '\u202e',
        mode: 'full',
        archiveFilename: '```',
        sha256Filename: '\u200f',
        archiveBytes: 100,
        archiveFileCount: 5,
        archiveSha256: '```',
        aggregateSha256: '\u202a',
        budgetsOk: true,
        diff: {
          basePackageName: '```',
          basePackageVersion: '\u202e',
          baseAggregateSha256: '```',
          headAggregateSha256: '\u202e',
          jsRawBaseKb: 10,
          jsRawHeadKb: 10,
          jsRawDeltaKb: 0,
          jsGzipBaseKb: 5,
          jsGzipHeadKb: 5,
          jsGzipDeltaKb: 0,
          addedChunks: 0,
          removedChunks: 0,
          regressedChunks: 0,
          improvedChunks: 0,
          unchangedChunks: 1,
        },
        smoke: {
          ok: true,
          rootPreviewOk: true,
          subpathOk: true,
          devParityStatus: 'PASS',
          screenshots: [
            {
              kind: 'explore',
              relativePath: '```',
              bytes: 1000,
              width: 1280,
              height: 720,
              sha256: '\u202e',
            },
          ],
        },
      });
      expect(sanitizedNotes).not.toMatch(/(?<!`)``(?!`)/);
      expect(sanitizedNotes).toContain('- **Archive**: `n/a`');
      expect(sanitizedNotes).toContain('- **Checksum Sidecar**: `n/a`');
      expect(sanitizedNotes).toContain('- **BuildSHA**: `n/a`');
      expect(sanitizedNotes).toContain('- **ArchiveSHA**: `n/a`');
      expect(sanitizedNotes).toContain('sha256=`n/a`');

      // Post-C25c Audit F4 (P2): maxFileBytes < compressed archiveBytes (but > receipt.json bytes) rejects via lstat with
      // 0 archive openSync & 0 inflateRawSync, while maxFileBytes === compressed archiveBytes (< uncompressed tar) STILL PASSES!
      let incompressibleTag = '';
      for (let i = 0; i < 200; i += 1) {
        incompressibleTag += sha256Hex(`f4-block-${i}`);
      }
      const f4SrcDir = path.join(tmp, 'f4-src');
      const f4Archive = createSyntheticArchive(f4SrcDir, { variantTag: incompressibleTag });
      const f4ReceiptPath = writeReceipt(
        path.join(f4SrcDir, 'receipt.json'),
        buildValidReceiptObject({ archive: f4Archive, mode: 'full', includeSmoke: false }),
      );
      const f4BundleDir = path.join(tmp, 'f4-handoff');
      const f4Bun = bundleReleaseArtifacts({ receiptPath: f4ReceiptPath, outDir: f4BundleDir });
      expect(f4Bun.ok, f4Bun.errors.join('\n')).toBe(true);
      const f4ArchBase = path.basename(f4Bun.archivePath);
      const f4ArchBytes = fs.statSync(f4Bun.archivePath).size;
      const f4ReceiptBytes = fs.statSync(f4Bun.receiptPath).size;
      expect(f4ArchBytes).toBeGreaterThan(f4ReceiptBytes);

      const f4OpenCounts = new Map<string, number>();
      const f4OpenSpy = vi.spyOn(fs, 'openSync').mockImplementation((filePath, ...rest) => {
        if (typeof filePath === 'string') {
          const base = path.basename(filePath);
          f4OpenCounts.set(base, (f4OpenCounts.get(base) ?? 0) + 1);
        }
        return realOpenSync(filePath, ...rest);
      });
      const f4InflateSpy = vi.spyOn(zlib, 'inflateRawSync');
      let tightMaxFileRes: ReleaseBundleVerifyReport;
      try {
        tightMaxFileRes = verifyReleaseBundle({
          bundleDir: f4BundleDir,
          maxFileBytes: f4ArchBytes - 1,
        });
      } finally {
        f4OpenSpy.mockRestore();
        f4InflateSpy.mockRestore();
      }
      expect(tightMaxFileRes.ok).toBe(false);
      expect(f4OpenCounts.get(f4ArchBase) ?? 0).toBe(0);
      expect(f4InflateSpy).toHaveBeenCalledTimes(0);

      // Positive control: compressed size === maxFileBytes (even though uncompressed tar is much larger) MUST PASS
      const exactCompressedCapRes = verifyReleaseBundle({
        bundleDir: f4BundleDir,
        maxFileBytes: f4ArchBytes,
      });
      expect(exactCompressedCapRes.ok, exactCompressedCapRes.errors.join('\n')).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
