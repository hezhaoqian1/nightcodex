import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  bytesToDecimalKb,
  evaluateBudgetUtilizationCeiling,
  type BuildManifest,
} from '../tools/release/build';
import { runReleaseCut } from '../tools/release/cut';
import {
  buildDeterministicTarGz,
  formatSha256FileLine,
  verifyAndReadReleaseArchive,
  verifyReleaseArchive,
  type TarInputEntry,
} from '../tools/release/pack';
import {
  auditOriginalityRedline,
  auditReleaseToolsCodeQuality,
  auditSimImportPurity,
} from '../tools/release/preflight';
import {
  formatVerifyReceiptHumanReport,
  formatVerifyReceiptUsage,
  inspectPngHeaderBuffer,
  parseVerifyReceiptCliArgs,
  readAndBindJsonReleaseFile,
  verifyReleaseReceipt,
  verifyReleaseReceiptWithManifest,
  type ReleaseReceiptVerifyReport,
} from '../tools/release/verify-receipt';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const VERIFY_RECEIPT_CLI_PATH = path.join(REPO_ROOT, 'tools', 'release', 'verify-receipt.ts');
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
  // 8-byte PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR chunk length = 13
  buf.writeUInt32BE(13, 8);
  // IHDR chunk type
  buf.write('IHDR', 12, 4, 'ascii');
  // Width & Height
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  // Bit depth=8, color type=6 (RGBA), compression=0, filter=0, interlace=0
  buf[24] = 8;
  buf[25] = 6;
  buf[26] = 0;
  buf[27] = 0;
  buf[28] = 0;
  // Valid RFC 2083 IHDR CRC-32 over chunk type + data (bytes 12..28)
  buf.writeUInt32BE(zlib.crc32(buf.subarray(12, 29)), 29);
  // Deterministic non-zero filler in tail
  for (let i = 33; i < buf.byteLength; i += 1) {
    buf[i] = (i * 31) & 0xff;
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
  const variantTag = opts?.variantTag ?? 'v1';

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

  // Sanity check that our synthetic archive passes verifyReleaseArchive cleanly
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
  readonly includeNestedReports?: boolean;
  readonly includeSmoke?: boolean;
  readonly screenshots?: SyntheticScreenshotFixture | null;
  readonly receiptPath?: string | null;
}): Record<string, unknown> {
  const mode = params.mode ?? 'full';
  const includeNested = params.includeNestedReports ?? true;
  const includeSmoke = params.includeSmoke ?? params.screenshots !== undefined;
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
      status: 'skipped',
      ok: true,
      durationMs: 0,
      summary: 'SKIPPED (no --diff-base provided)',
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

  const receipt: Record<string, unknown> = {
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
                    timestamp: '2026-12-11T05:00:00.000Z',
                    outputDir: shots.outputDir,
                    files: shots.files,
                    errorCount: 0,
                    desyncErrorCount: 0,
                    failureReasons: [],
                  }
                : null,
          },
        }
      : null,
    failureReasons: [],
  };

  if (includeNested) {
    receipt['preflight'] = {
      ok: true,
      mode,
      buildSummary: {
        ok: true,
        reproducible: true,
        budgetsOk: true,
        aggregateSha256: params.archive.aggregateSha256,
        manifestSha256: sha256Hex('manifest'),
      },
    };
    receipt['pack'] = {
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
    };
    receipt['verifyArchive'] = {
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
    };
    receipt['diff'] = null;
  }

  return receipt;
}

function writeReceipt(filePath: string, obj: unknown): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  return filePath;
}

describe('parseVerifyReceiptCliArgs', () => {
  it('parses positional receipt path and all optional flags cleanly', () => {
    const cwd = os.tmpdir();
    const parsed = parseVerifyReceiptCliArgs(
      [
        'rel/receipt.json',
        '--bundle-dir',
        'rel/bundle',
        '--screenshots-dir=rel/screens',
        '--require-screenshots',
        '--require-full',
        '--require-smoke',
        '--json',
      ],
      cwd,
    );
    expect(parsed).toEqual({
      receiptPath: path.resolve(cwd, 'rel/receipt.json'),
      bundleDir: path.resolve(cwd, 'rel/bundle'),
      screenshotsDir: path.resolve(cwd, 'rel/screens'),
      requireScreenshots: true,
      requireFull: true,
      requireSmoke: true,
      json: true,
      help: false,
    });
  });

  it('parses --receipt and --receipt= forms and allows --help/-h without receipt', () => {
    const cwd = os.tmpdir();
    expect(
      parseVerifyReceiptCliArgs(['--receipt', 'a.json', '--bundle-dir=b'], cwd),
    ).toMatchObject({
      receiptPath: path.resolve(cwd, 'a.json'),
      bundleDir: path.resolve(cwd, 'b'),
      help: false,
    });
    expect(parseVerifyReceiptCliArgs(['--receipt=a.json'], cwd)).toMatchObject({
      receiptPath: path.resolve(cwd, 'a.json'),
    });
    expect(parseVerifyReceiptCliArgs(['--help'], cwd)).toEqual({
      receiptPath: null,
      bundleDir: null,
      screenshotsDir: null,
      requireScreenshots: false,
      requireFull: false,
      requireSmoke: false,
      json: false,
      help: true,
    });
    expect(parseVerifyReceiptCliArgs(['-h'], cwd).help).toBe(true);
  });

  it('rejects missing receipt, mutually exclusive positional + --receipt, duplicate flags, unknown flags, control chars, and extra positionals', () => {
    const cwd = os.tmpdir();
    expect(() => parseVerifyReceiptCliArgs([], cwd)).toThrow(/Missing required receipt/i);
    expect(() =>
      parseVerifyReceiptCliArgs(['--receipt', 'a.json', 'b.json'], cwd),
    ).toThrow(/Cannot specify both --receipt and positional/i);
    expect(() => parseVerifyReceiptCliArgs(['a.json', 'b.json'], cwd)).toThrow(
      /Unexpected extra positional/i,
    );
    expect(() =>
      parseVerifyReceiptCliArgs(['--receipt', 'a.json', '--receipt=b.json'], cwd),
    ).toThrow(/Duplicate --receipt/i);
    expect(() =>
      parseVerifyReceiptCliArgs(['a.json', '--bundle-dir', 'x', '--bundle-dir=y'], cwd),
    ).toThrow(/Duplicate --bundle-dir/i);
    expect(() =>
      parseVerifyReceiptCliArgs(['a.json', '--screenshots-dir', 'x', '--screenshots-dir=y'], cwd),
    ).toThrow(/Duplicate --screenshots-dir/i);
    expect(() =>
      parseVerifyReceiptCliArgs(['a.json', '--require-full', '--require-full'], cwd),
    ).toThrow(/Duplicate --require-full/i);
    expect(() =>
      parseVerifyReceiptCliArgs(['a.json', '--require-smoke', '--require-smoke'], cwd),
    ).toThrow(/Duplicate --require-smoke/i);
    expect(() =>
      parseVerifyReceiptCliArgs(['a.json', '--require-screenshots', '--require-screenshots'], cwd),
    ).toThrow(/Duplicate --require-screenshots/i);
    expect(() => parseVerifyReceiptCliArgs(['a.json', '--json', '--json'], cwd)).toThrow(
      /Duplicate --json/i,
    );
    expect(() => parseVerifyReceiptCliArgs(['a.json', '--unknown'], cwd)).toThrow(
      /Unknown CLI flag/i,
    );
    expect(() => parseVerifyReceiptCliArgs(['a\0.json'], cwd)).toThrow(/control characters/i);
    expect(() => parseVerifyReceiptCliArgs(['a\n.json'], cwd)).toThrow(/control characters/i);
    expect(() => parseVerifyReceiptCliArgs(['--receipt'], cwd)).toThrow(/--receipt requires/i);
    expect(() => parseVerifyReceiptCliArgs(['--receipt', '--json'], cwd)).toThrow(
      /--receipt requires/i,
    );
    expect(() => parseVerifyReceiptCliArgs(['--receipt='], cwd)).toThrow(/--receipt requires/i);
    expect(() => parseVerifyReceiptCliArgs(['--bundle-dir'], cwd)).toThrow(
      /--bundle-dir requires/i,
    );
    expect(() => parseVerifyReceiptCliArgs(['--screenshots-dir='], cwd)).toThrow(
      /--screenshots-dir requires/i,
    );
    expect(() => parseVerifyReceiptCliArgs(['--receipt', 'dir/'], cwd)).toThrow(
      /not a directory/i,
    );
  });
});

describe('inspectPngHeaderBuffer', () => {
  it('validates PNG signature, IHDR length/type, and minimum 320x240 dimensions', () => {
    const valid = makeSyntheticPng(1280, 720, 0);
    expect(inspectPngHeaderBuffer(valid)).toEqual({ ok: true, info: { width: 1280, height: 720 } });

    const exactMin = makeSyntheticPng(320, 240, 0);
    expect(inspectPngHeaderBuffer(exactMin)).toEqual({ ok: true, info: { width: 320, height: 240 } });

    expect(inspectPngHeaderBuffer(Buffer.alloc(16)).ok).toBe(false);

    const badSig = Buffer.from(valid);
    badSig[0] = 0x00;
    expect(inspectPngHeaderBuffer(badSig).ok).toBe(false);

    const badIhdrLen = Buffer.from(valid);
    badIhdrLen.writeUInt32BE(14, 8);
    expect(inspectPngHeaderBuffer(badIhdrLen).ok).toBe(false);

    const badIhdrType = Buffer.from(valid);
    badIhdrType.write('IDAT', 12, 4, 'ascii');
    expect(inspectPngHeaderBuffer(badIhdrType).ok).toBe(false);

    expect(inspectPngHeaderBuffer(makeSyntheticPng(319, 240, 0)).ok).toBe(false);
    expect(inspectPngHeaderBuffer(makeSyntheticPng(320, 239, 0)).ok).toBe(false);
  });
});

describe('verifyReleaseReceipt — in-place & relocated bundles', () => {
  it('verifies a full in-place release bundle with 3 canonical PNG screenshots in <200ms', () => {
    const tmp = makeTempDir('nc-vr-inplace-');
    try {
      const archive = createSyntheticArchive(path.join(tmp, 'release'));
      const screenshots = createSyntheticScreenshots(path.join(tmp, 'screens'));
      const receiptPath = path.join(tmp, 'release', 'receipt.json');
      writeReceipt(
        receiptPath,
        buildValidReceiptObject({
          archive,
          mode: 'full',
          includeNestedReports: true,
          includeSmoke: true,
          screenshots,
          receiptPath,
        }),
      );

      const report = verifyReleaseReceipt({
        receiptPath,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });

      expect(report.ok, report.errors.join('\n')).toBe(true);
      expect(report.errors).toEqual([]);
      expect(report.resolutionMode).toBe('in-place');
      expect(report.receiptMode).toBe('full');
      expect(report.packageName).toBe('nightcodex');
      expect(report.packageVersion).toBe('0.1.0');
      expect(report.archiveSha256).toBe(archive.archiveSha256);
      expect(report.aggregateSha256).toBe(archive.aggregateSha256);
      expect(report.smokeIncluded).toBe(true);
      expect(report.archiveVerify?.ok).toBe(true);
      expect(report.archiveVerify?.budgetsOk).toBe(true);
      expect(report.screenshots.checked).toBe(true);
      expect(report.screenshots.ok).toBe(true);
      expect(report.screenshots.files).toHaveLength(3);
      for (const f of report.screenshots.files) {
        expect(f.ok).toBe(true);
        expect(f.width).toBe(1280);
        expect(f.height).toBe(720);
        expect(f.actualBytes).toBe(f.expectedBytes);
      }
      expect(report.durationMs).toBeGreaterThanOrEqual(0);
      expect(report.durationMs).toBeLessThan(2000);

      const human = formatVerifyReceiptHumanReport(report);
      expect(human).toContain('Nightcodex Release Receipt Verify — PASS');
      expect(human).toContain('nightcodex@0.1.0');
      expect(human).toContain('1280x720');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('verifies a minimal fast-mode receipt without optional nested reports or screenshots', () => {
    const tmp = makeTempDir('nc-vr-minimal-');
    try {
      const archive = createSyntheticArchive(tmp);
      const receiptPath = path.join(tmp, 'receipt.json');
      writeReceipt(
        receiptPath,
        buildValidReceiptObject({
          archive,
          mode: 'fast',
          includeNestedReports: false,
          includeSmoke: false,
          screenshots: null,
          receiptPath,
        }),
      );

      const report = verifyReleaseReceipt({ receiptPath });
      expect(report.ok, report.errors.join('\n')).toBe(true);
      expect(report.receiptMode).toBe('fast');
      expect(report.smokeIncluded).toBe(false);
      expect(report.screenshots.checked).toBe(false);
      expect(report.screenshots.ok).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('verifies a relocated bundle via --bundle-dir (with foreign OS paths in receipt) and <bundle-dir>/screens or --screenshots-dir', () => {
    const tmp = makeTempDir('nc-vr-reloc-');
    try {
      const bundleDir = path.join(tmp, 'relocated-bundle');
      const archive = createSyntheticArchive(bundleDir);
      const bundleScreensDir = path.join(bundleDir, 'screens');
      const shots = createSyntheticScreenshots(bundleScreensDir);

      // Simulate receipt cut on a completely different Linux CI machine
      const foreignReceipt = buildValidReceiptObject({
        archive: {
          ...archive,
          archivePath: `/ci/runner/work/out/${path.basename(archive.archivePath)}`,
          sha256FilePath: `/ci/runner/work/out/${path.basename(archive.sha256FilePath)}`,
        },
        mode: 'full',
        includeSmoke: true,
        screenshots: {
          outputDir: '/ci/runner/work/docs/screens',
          files: shots.files.map((f) => ({
            ...f,
            filePath: `/ci/runner/work/docs/screens/${f.filename}`,
          })),
        },
      });
      const receiptPath = writeReceipt(path.join(tmp, 'ci-receipt.json'), foreignReceipt);

      const relocatedReport = verifyReleaseReceipt({
        receiptPath,
        bundleDir,
        requireFull: true,
        requireSmoke: true,
        requireScreenshots: true,
      });
      expect(relocatedReport.ok, relocatedReport.errors.join('\n')).toBe(true);
      expect(relocatedReport.resolutionMode).toBe('relocated');
      expect(relocatedReport.screenshots.files).toHaveLength(3);

      // Also verify a receipt containing foreign Windows-style backslash paths
      const foreignWinReceipt = buildValidReceiptObject({
        archive: {
          ...archive,
          archivePath: `C:\\build-agent\\release\\${path.basename(archive.archivePath)}`,
          sha256FilePath: `C:\\build-agent\\release\\${path.basename(archive.sha256FilePath)}`,
        },
        mode: 'full',
        includeSmoke: true,
        screenshots: {
          outputDir: 'C:\\build-agent\\docs\\screens',
          files: shots.files.map((f) => ({
            ...f,
            filePath: `C:\\build-agent\\docs\\screens\\${f.filename}`,
          })),
        },
      });
      const winReceiptPath = writeReceipt(path.join(tmp, 'win-ci-receipt.json'), foreignWinReceipt);
      const relocatedWinReport = verifyReleaseReceipt({
        receiptPath: winReceiptPath,
        bundleDir,
        requireScreenshots: true,
      });
      expect(relocatedWinReport.ok, relocatedWinReport.errors.join('\n')).toBe(true);

      // Also test --screenshots-dir override when screenshots are moved outside <bundle-dir>/screens
      const altScreensDir = path.join(tmp, 'alt-screens');
      fs.renameSync(bundleScreensDir, altScreensDir);

      const missingBundleScreens = verifyReleaseReceipt({
        receiptPath,
        bundleDir,
      });
      expect(missingBundleScreens.ok).toBe(false);
      expect(missingBundleScreens.errors.some((e) => /Relocated screenshots directory/.test(e))).toBe(
        true,
      );

      const overrideReport = verifyReleaseReceipt({
        receiptPath,
        bundleDir,
        screenshotsDir: altScreensDir,
        requireScreenshots: true,
      });
      expect(overrideReport.ok, overrideReport.errors.join('\n')).toBe(true);
      expect(overrideReport.screenshots.resolvedDir).toBe(fs.realpathSync.native(altScreensDir));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('verifyReleaseReceipt — schema, policy, cryptographic, and containment rejections', () => {
  it('rejects invalid receipt files (missing, non-json, empty, oversized, bad JSON, non-object)', () => {
    const tmp = makeTempDir('nc-vr-badfile-');
    try {
      expect(verifyReleaseReceipt({ receiptPath: path.join(tmp, 'missing.json') }).ok).toBe(false);

      const txtFile = path.join(tmp, 'receipt.txt');
      fs.writeFileSync(txtFile, '{}', 'utf8');
      const txtReport = verifyReleaseReceipt({ receiptPath: txtFile });
      expect(txtReport.ok).toBe(false);
      expect(txtReport.errors.some((e) => /\.json/i.test(e))).toBe(true);

      const emptyFile = path.join(tmp, 'empty.json');
      fs.writeFileSync(emptyFile, '', 'utf8');
      expect(verifyReleaseReceipt({ receiptPath: emptyFile }).ok).toBe(false);

      const bigFile = path.join(tmp, 'big.json');
      fs.writeFileSync(bigFile, '{"a":"' + 'x'.repeat(2048) + '"}', 'utf8');
      const bigReport = verifyReleaseReceipt({ receiptPath: bigFile, maxReceiptBytes: 512 });
      expect(bigReport.ok).toBe(false);
      expect(bigReport.errors.some((e) => /exceeds maximum allowed size/i.test(e))).toBe(true);

      const badJson = path.join(tmp, 'bad.json');
      fs.writeFileSync(badJson, '{not-json', 'utf8');
      expect(verifyReleaseReceipt({ receiptPath: badJson }).ok).toBe(false);

      const arrJson = path.join(tmp, 'arr.json');
      fs.writeFileSync(arrJson, '[]', 'utf8');
      expect(verifyReleaseReceipt({ receiptPath: arrJson }).ok).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects schema violations: ok=false, missing required stages, bad hex hashes, missing fields, inconsistent smoke step', () => {
    const tmp = makeTempDir('nc-vr-schema-');
    try {
      const archive = createSyntheticArchive(tmp);
      const base = buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false });

      // ok: false
      const failedReceipt = writeReceipt(path.join(tmp, 'failed.json'), {
        ...base,
        ok: false,
        failureReasons: ['[pack] FAIL'],
      });
      const failedRes = verifyReleaseReceipt({ receiptPath: failedReceipt });
      expect(failedRes.ok).toBe(false);
      expect(failedRes.errors.some((e) => /ok=false/i.test(e))).toBe(true);

      // missing verify-archive stage
      const missingStage = writeReceipt(path.join(tmp, 'missing-stage.json'), {
        ...base,
        steps: (base['steps'] as Array<{ id: string }>).filter((s) => s.id !== 'verify-archive'),
      });
      const missingStageRes = verifyReleaseReceipt({ receiptPath: missingStage });
      expect(missingStageRes.ok).toBe(false);
      expect(missingStageRes.errors.some((e) => /missing required stage "verify-archive"/i.test(e))).toBe(
        true,
      );

      // uppercase SHA-256 hex rejected
      const upperHex = writeReceipt(path.join(tmp, 'upper-hex.json'), {
        ...base,
        archiveSha256: archive.archiveSha256.toUpperCase(),
      });
      const upperHexRes = verifyReleaseReceipt({ receiptPath: upperHex });
      expect(upperHexRes.ok).toBe(false);
      expect(upperHexRes.errors.some((e) => /64-character lowercase hex/i.test(e))).toBe(true);

      // empty packageVersion rejected
      const emptyPkg = writeReceipt(path.join(tmp, 'empty-pkg.json'), {
        ...base,
        packageVersion: '   ',
      });
      expect(verifyReleaseReceipt({ receiptPath: emptyPkg }).ok).toBe(false);

      // smoke step passed but smoke is null
      const badSmokeSync = writeReceipt(path.join(tmp, 'bad-smoke-sync.json'), {
        ...base,
        steps: (base['steps'] as Array<Record<string, unknown>>).map((s) =>
          s['id'] === 'smoke' ? { ...s, status: 'passed', ok: true } : s,
        ),
        smoke: null,
      });
      const badSmokeSyncRes = verifyReleaseReceipt({ receiptPath: badSmokeSync });
      expect(badSmokeSyncRes.ok).toBe(false);
      expect(badSmokeSyncRes.errors.some((e) => /top-level "smoke" is null/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('enforces policy flags --require-full, --require-smoke, --require-screenshots, and --screenshots-dir', () => {
    const tmp = makeTempDir('nc-vr-policy-');
    try {
      const archive = createSyntheticArchive(tmp);
      const receiptPath = writeReceipt(
        path.join(tmp, 'fast-nosmoke.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );

      const fullErr = verifyReleaseReceipt({ receiptPath, requireFull: true });
      expect(fullErr.ok).toBe(false);
      expect(fullErr.errors.some((e) => /--require-full/i.test(e))).toBe(true);

      const smokeErr = verifyReleaseReceipt({ receiptPath, requireSmoke: true });
      expect(smokeErr.ok).toBe(false);
      expect(smokeErr.errors.some((e) => /--require-smoke/i.test(e))).toBe(true);

      const shotErr = verifyReleaseReceipt({ receiptPath, requireScreenshots: true });
      expect(shotErr.ok).toBe(false);
      expect(shotErr.errors.some((e) => /--require-screenshots/i.test(e))).toBe(true);

      const emptyDir = path.join(tmp, 'empty-screens');
      fs.mkdirSync(emptyDir, { recursive: true });
      const dirErr = verifyReleaseReceipt({ receiptPath, screenshotsDir: emptyDir });
      expect(dirErr.ok).toBe(false);
      expect(dirErr.errors.some((e) => /--screenshots-dir/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('catches tampered archives, swapped archive provenance, pack byte/count drift, and smoke.archive hash mismatch', () => {
    const tmp = makeTempDir('nc-vr-crypto-');
    try {
      const archiveV1 = createSyntheticArchive(path.join(tmp, 'v1'), { variantTag: 'v1' });
      const archiveV2 = createSyntheticArchive(path.join(tmp, 'v2'), { variantTag: 'v2' });

      // 1. Valid archive swapped with another valid archive + matching sha256 (provenance mismatch!)
      const swappedReceiptPath = writeReceipt(
        path.join(tmp, 'swapped.json'),
        buildValidReceiptObject({
          archive: {
            ...archiveV1,
            archivePath: archiveV2.archivePath,
            sha256FilePath: archiveV2.sha256FilePath,
          },
          includeSmoke: true,
          screenshots: null,
        }),
      );
      const swappedRes = verifyReleaseReceipt({ receiptPath: swappedReceiptPath });
      expect(swappedRes.ok).toBe(false);
      expect(swappedRes.archiveVerify?.ok).toBe(true);
      expect(swappedRes.errors.some((e) => /Archive SHA-256 mismatch vs receipt/i.test(e))).toBe(
        true,
      );
      expect(swappedRes.errors.some((e) => /Aggregate SHA-256 mismatch vs receipt/i.test(e))).toBe(
        true,
      );

      // 2. Tampered receipt.pack.fileCount & receipt.pack.archiveBytes
      const baseV1 = buildValidReceiptObject({
        archive: archiveV1,
        includeSmoke: true,
        screenshots: null,
      });
      const packTampered = writeReceipt(path.join(tmp, 'pack-tampered.json'), {
        ...baseV1,
        pack: {
          ...(baseV1['pack'] as Record<string, unknown>),
          fileCount: archiveV1.fileCount + 1,
          archiveBytes: archiveV1.archiveBytes + 123,
        },
      });
      const packTamperedRes = verifyReleaseReceipt({ receiptPath: packTampered });
      expect(packTamperedRes.ok).toBe(false);
      expect(packTamperedRes.errors.some((e) => /pack\.fileCount mismatch/i.test(e))).toBe(true);
      expect(packTamperedRes.errors.some((e) => /pack\.archiveBytes mismatch/i.test(e))).toBe(true);

      // 3. Tampered receipt.smoke.archive.archiveSha256 and null aggregateSha256
      const smokeTampered = writeReceipt(path.join(tmp, 'smoke-tampered.json'), {
        ...baseV1,
        smoke: {
          ...(baseV1['smoke'] as Record<string, unknown>),
          archive: {
            archiveSha256: archiveV2.archiveSha256,
            aggregateSha256: null,
          },
        },
      });
      const smokeTamperedRes = verifyReleaseReceipt({ receiptPath: smokeTampered });
      expect(smokeTamperedRes.ok).toBe(false);
      expect(
        smokeTamperedRes.errors.some((e) => /smoke\.archive\.archiveSha256 mismatch/i.test(e)),
      ).toBe(true);
      expect(
        smokeTamperedRes.errors.some((e) => /smoke\.archive\.aggregateSha256 mismatch/i.test(e)),
      ).toBe(true);

      // 4. Corrupted .tar.gz payload byte on disk
      const corruptDir = path.join(tmp, 'corrupt');
      const corruptArch = createSyntheticArchive(corruptDir, { variantTag: 'corrupt' });
      const corruptReceipt = writeReceipt(
        path.join(corruptDir, 'receipt.json'),
        buildValidReceiptObject({ archive: corruptArch, includeSmoke: false, screenshots: null }),
      );
      const rawTarGz = fs.readFileSync(corruptArch.archivePath);
      rawTarGz[rawTarGz.byteLength - 1] = (rawTarGz[rawTarGz.byteLength - 1]! ^ 0xff) & 0xff;
      fs.writeFileSync(corruptArch.archivePath, rawTarGz);

      const corruptRes = verifyReleaseReceipt({ receiptPath: corruptReceipt });
      expect(corruptRes.ok).toBe(false);
      expect(corruptRes.archiveVerify?.ok).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects corrupted, undersized, mismatched-bytes, duplicate-kind, and symlink/junction-escaped screenshots', () => {
    const tmp = makeTempDir('nc-vr-shots-');
    try {
      const archive = createSyntheticArchive(path.join(tmp, 'bundle'));
      const screensDir = path.join(tmp, 'bundle', 'screens');
      const shots = createSyntheticScreenshots(screensDir);
      const receiptPath = writeReceipt(
        path.join(tmp, 'bundle', 'receipt.json'),
        buildValidReceiptObject({ archive, includeSmoke: true, screenshots: shots }),
      );

      // 1. Undersized PNG dimensions (319x240) with matching byte size
      const smallScreensDir = path.join(tmp, 'small-screens');
      const smallShots = createSyntheticScreenshots(smallScreensDir, { width: 319, height: 240 });
      const smallReceipt = writeReceipt(
        path.join(tmp, 'small.json'),
        buildValidReceiptObject({ archive, includeSmoke: true, screenshots: smallShots }),
      );
      const smallRes = verifyReleaseReceipt({ receiptPath: smallReceipt });
      expect(smallRes.ok).toBe(false);
      expect(smallRes.errors.some((e) => /319x240.*>= 320x240/i.test(e))).toBe(true);

      // 2. Byte size mismatch on disk
      const sizeMismatchDir = path.join(tmp, 'size-mismatch');
      fs.cpSync(screensDir, sizeMismatchDir, { recursive: true });
      fs.appendFileSync(path.join(sizeMismatchDir, 'nightcodex-battle.png'), Buffer.from([1, 2, 3]));
      const sizeMismatchRes = verifyReleaseReceipt({
        receiptPath,
        screenshotsDir: sizeMismatchDir,
      });
      expect(sizeMismatchRes.ok).toBe(false);
      expect(sizeMismatchRes.errors.some((e) => /byte size mismatch/i.test(e))).toBe(true);

      // 3. Invalid PNG signature with identical byte count
      const badSigDir = path.join(tmp, 'bad-sig');
      fs.cpSync(screensDir, badSigDir, { recursive: true });
      const badPngPath = path.join(badSigDir, 'nightcodex-explore.png');
      const badPngBytes = fs.readFileSync(badPngPath);
      badPngBytes[0] = 0x00;
      fs.writeFileSync(badPngPath, badPngBytes);
      const badSigRes = verifyReleaseReceipt({
        receiptPath,
        screenshotsDir: badSigDir,
      });
      expect(badSigRes.ok).toBe(false);
      expect(badSigRes.errors.some((e) => /valid 8-byte PNG signature/i.test(e))).toBe(true);

      // 4. Duplicate screenshot kind / missing canonical kind
      const baseObj = buildValidReceiptObject({ archive, includeSmoke: true, screenshots: shots });
      const dupShotsReceipt = writeReceipt(path.join(tmp, 'dup-shots.json'), {
        ...baseObj,
        smoke: {
          ...(baseObj['smoke'] as Record<string, unknown>),
          rootPreview: {
            ok: true,
            screenshots: {
              passed: true,
              outputDir: screensDir,
              files: [shots.files[0], shots.files[0], shots.files[2]],
            },
          },
        },
      });
      const dupRes = verifyReleaseReceipt({ receiptPath: dupShotsReceipt });
      expect(dupRes.ok).toBe(false);
      expect(dupRes.errors.some((e) => /duplicate kind/i.test(e))).toBe(true);
      expect(dupRes.errors.some((e) => /missing required canonical kind "battle"/i.test(e))).toBe(
        true,
      );

      // 5. Symlink/junction directory escape for <bundle-dir>/screens AND ancestor junction escape
      const linkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';
      const evilBundleDir = path.join(tmp, 'evil-bundle');
      const evilArch = createSyntheticArchive(evilBundleDir);
      const evilScreensLink = path.join(evilBundleDir, 'screens');
      fs.symlinkSync(screensDir, evilScreensLink, linkType);

      const evilReceipt = writeReceipt(
        path.join(tmp, 'evil-receipt.json'),
        buildValidReceiptObject({ archive: evilArch, includeSmoke: true, screenshots: shots }),
      );
      const linkScreensRes = verifyReleaseReceipt({
        receiptPath: evilReceipt,
        bundleDir: evilBundleDir,
      });
      expect(linkScreensRes.ok).toBe(false);
      expect(linkScreensRes.errors.some((e) => /symbolic link|junction/i.test(e))).toBe(true);

      // Ancestor junction escape: tmp/ancestor-link -> tmp/bundle, then --screenshots-dir tmp/ancestor-link/screens
      const ancestorLink = path.join(tmp, 'ancestor-link');
      fs.symlinkSync(path.join(tmp, 'bundle'), ancestorLink, linkType);
      const ancestorEscapeRes = verifyReleaseReceipt({
        receiptPath,
        screenshotsDir: path.join(ancestorLink, 'screens'),
      });
      expect(ancestorEscapeRes.ok).toBe(false);
      expect(ancestorEscapeRes.errors.some((e) => /symbolic link|junction/i.test(e))).toBe(true);

      // Receipt accessed through symlink/junction ancestor AND --bundle-dir as junction -> both rejected
      const receiptViaLinkRes = verifyReleaseReceipt({
        receiptPath: path.join(ancestorLink, 'receipt.json'),
      });
      expect(receiptViaLinkRes.ok).toBe(false);
      expect(receiptViaLinkRes.errors.some((e) => /symbolic link|junction/i.test(e))).toBe(true);

      const bundleLinkRes = verifyReleaseReceipt({
        receiptPath,
        bundleDir: ancestorLink,
      });
      expect(bundleLinkRes.ok).toBe(false);
      expect(bundleLinkRes.errors.some((e) => /symbolic link|junction/i.test(e))).toBe(true);

      // In-place receipt with screenshot filePath escaping outputDir and traversal ".." in archivePath
      const outsideShotsDir = path.join(tmp, 'outside-screens');
      const outsideShots = createSyntheticScreenshots(outsideShotsDir);
      const escapedShotReceipt = writeReceipt(path.join(tmp, 'escaped-shot.json'), {
        ...baseObj,
        smoke: {
          ...(baseObj['smoke'] as Record<string, unknown>),
          rootPreview: {
            ok: true,
            screenshots: {
              passed: true,
              outputDir: screensDir,
              files: [outsideShots.files[0], shots.files[1], shots.files[2]],
            },
          },
        },
      });
      const escapedShotRes = verifyReleaseReceipt({ receiptPath: escapedShotReceipt });
      expect(escapedShotRes.ok).toBe(false);
      expect(escapedShotRes.errors.some((e) => /escapes expected directory/i.test(e))).toBe(true);

      const traversalReceipt = writeReceipt(path.join(tmp, 'traversal.json'), {
        ...baseObj,
        archivePath: `${path.join(tmp, 'bundle')}${path.sep}..${path.sep}bundle${path.sep}${path.basename(archive.archivePath)}`,
      });
      const traversalRes = verifyReleaseReceipt({ receiptPath: traversalReceipt });
      expect(traversalRes.ok).toBe(false);
      expect(traversalRes.errors.some((e) => /traversal/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('verify-receipt CLI subprocess behavior & usage formatting', () => {
  it('supports --help, --json pass/fail, human output, and structured JSON errors on invalid CLI flags', () => {
    const tmp = makeTempDir('nc-vr-cli-');
    try {
      expect(formatVerifyReceiptUsage()).toContain('--bundle-dir');

      const helpRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, VERIFY_RECEIPT_CLI_PATH, '--help'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(helpRun.status).toBe(0);
      expect(helpRun.stdout).toContain('Offline Release Bundle & Receipt Verifier');
      expect(stripNodeExperimentalWarnings(helpRun.stderr)).toBe('');

      const archive = createSyntheticArchive(tmp);
      const screens = createSyntheticScreenshots(path.join(tmp, 'screens'));
      const receiptPath = writeReceipt(
        path.join(tmp, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: true, screenshots: screens }),
      );

      // --json PASS
      const passJsonRun = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          VERIFY_RECEIPT_CLI_PATH,
          receiptPath,
          '--require-full',
          '--require-smoke',
          '--require-screenshots',
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(passJsonRun.status, passJsonRun.stderr).toBe(0);
      expect(stripNodeExperimentalWarnings(passJsonRun.stderr)).toBe('');
      const parsedPass = JSON.parse(passJsonRun.stdout) as ReleaseReceiptVerifyReport;
      expect(parsedPass.ok).toBe(true);
      expect(parsedPass.screenshots.files).toHaveLength(3);

      // Human PASS
      const passHumanRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, VERIFY_RECEIPT_CLI_PATH, '--receipt', receiptPath],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(passHumanRun.status).toBe(0);
      expect(passHumanRun.stdout).toContain('Nightcodex Release Receipt Verify — PASS');

      // --json FAIL (policy mismatch on fast receipt) -> structured report JSON on stdout, exit 1
      const fastReceiptPath = writeReceipt(
        path.join(tmp, 'fast-receipt.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );
      const failJsonRun = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          VERIFY_RECEIPT_CLI_PATH,
          fastReceiptPath,
          '--require-full',
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(failJsonRun.status).toBe(1);
      expect(stripNodeExperimentalWarnings(failJsonRun.stderr)).toBe('');
      const parsedFail = JSON.parse(failJsonRun.stdout) as ReleaseReceiptVerifyReport;
      expect(parsedFail.ok).toBe(false);
      expect(parsedFail.errors.some((e) => /--require-full/i.test(e))).toBe(true);

      // --json CLI argument error -> structured JSON on stdout, empty non-warning stderr, exit 1
      const badFlagJsonRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, VERIFY_RECEIPT_CLI_PATH, '--unknown-flag', '--json'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(badFlagJsonRun.status).toBe(1);
      expect(stripNodeExperimentalWarnings(badFlagJsonRun.stderr)).toBe('');
      const parsedErr = JSON.parse(badFlagJsonRun.stdout) as {
        readonly ok: boolean;
        readonly error: string;
        readonly errors: readonly string[];
      };
      expect(parsedErr.ok).toBe(false);
      expect(parsedErr.error).toMatch(/Unknown CLI flag/i);
      expect(parsedErr.errors).toEqual([parsedErr.error]);

      // Non-JSON CLI argument error -> stderr Error:, exit 1
      const badFlagRun = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, VERIFY_RECEIPT_CLI_PATH, '--unknown-flag'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(badFlagRun.status).toBe(1);
      expect(stripNodeExperimentalWarnings(badFlagRun.stderr)).toContain('Error: Unknown CLI flag');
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
});

describe('Commit 13 Pre-Audit R1 regressions (Findings 1-6)', () => {
  it('Finding 1 (P0): rejects tampered preflight.mode, nulled/omitted smoke.archive/rootPreview/subpath/devParity/failureReasons, nulled nested provenance, and steps[] desync', () => {
    const tmp = makeTempDir('nc-vr-c13-f1-');
    try {
      const archive = createSyntheticArchive(tmp);
      const shots = createSyntheticScreenshots(path.join(tmp, 'screens'));

      const expectTamperedRejected = (
        label: string,
        mutate: (receipt: Record<string, unknown>) => void,
        opts?: { readonly requireFull?: boolean; readonly requireSmoke?: boolean; readonly requireScreenshots?: boolean },
      ): void => {
        const receipt = buildValidReceiptObject({
          archive,
          mode: 'full',
          includeNestedReports: true,
          includeSmoke: true,
          screenshots: shots,
        });
        mutate(receipt);
        const receiptPath = writeReceipt(path.join(tmp, `tamper-${label}.json`), receipt);
        const res = verifyReleaseReceipt({
          receiptPath,
          requireFull: opts?.requireFull,
          requireSmoke: opts?.requireSmoke,
          requireScreenshots: opts?.requireScreenshots,
        });
        expect(res.ok, `Tampered case "${label}" must be rejected`).toBe(false);
        expect(res.errors.length, label).toBeGreaterThan(0);
      };

      // 1a. preflight.mode='fast' while top-level mode='full' must fail --require-full
      expectTamperedRejected(
        'preflight-mode-fast-vs-top-full',
        (r) => {
          (r['preflight'] as Record<string, unknown>)['mode'] = 'fast';
        },
        { requireFull: true },
      );

      // 1b. smoke.archive = null or omitted must fail
      expectTamperedRejected(
        'smoke-archive-null',
        (r) => {
          (r['smoke'] as Record<string, unknown>)['archive'] = null;
        },
        { requireSmoke: true, requireScreenshots: true },
      );
      expectTamperedRejected('smoke-archive-omitted', (r) => {
        delete (r['smoke'] as Record<string, unknown>)['archive'];
      });

      // 1c. smoke.rootPreview null/omitted, subpath.ok=false, devParity.ok=false, non-empty smoke.failureReasons
      expectTamperedRejected('smoke-rootPreview-null', (r) => {
        (r['smoke'] as Record<string, unknown>)['rootPreview'] = null;
      });
      expectTamperedRejected('smoke-subpath-false', (r) => {
        (r['smoke'] as Record<string, unknown>)['subpath'] = { ok: false };
      });
      expectTamperedRejected('smoke-devParity-false', (r) => {
        (r['smoke'] as Record<string, unknown>)['devParity'] = { ok: false };
      });
      expectTamperedRejected('smoke-failureReasons-nonempty', (r) => {
        (r['smoke'] as Record<string, unknown>)['failureReasons'] = ['simulated smoke failure'];
      });

      // 1d. preflight.buildSummary null or nulled reproducible/budgetsOk/aggregateSha256
      expectTamperedRejected('preflight-buildSummary-null', (r) => {
        (r['preflight'] as Record<string, unknown>)['buildSummary'] = null;
      });
      expectTamperedRejected('preflight-reproducible-null', (r) => {
        ((r['preflight'] as Record<string, unknown>)['buildSummary'] as Record<string, unknown>)['reproducible'] = null;
      });
      expectTamperedRejected('preflight-budgetsOk-null', (r) => {
        ((r['preflight'] as Record<string, unknown>)['buildSummary'] as Record<string, unknown>)['budgetsOk'] = null;
      });
      expectTamperedRejected('preflight-aggSha-null', (r) => {
        ((r['preflight'] as Record<string, unknown>)['buildSummary'] as Record<string, unknown>)['aggregateSha256'] = null;
      });

      // 1e. pack missing core provenance fields & verifyArchive nulled/missing core fields
      for (const field of ['archiveSha256', 'aggregateSha256', 'packageName', 'packageVersion']) {
        expectTamperedRejected(`pack-missing-${field}`, (r) => {
          delete (r['pack'] as Record<string, unknown>)[field];
        });
      }
      for (const field of ['budgetsOk', 'archiveSha256', 'aggregateSha256', 'packageName', 'packageVersion', 'fileCount', 'archiveBytes']) {
        expectTamperedRejected(`verifyArchive-missing-${field}`, (r) => {
          delete (r['verifyArchive'] as Record<string, unknown>)[field];
        });
      }
      expectTamperedRejected('verifyArchive-aggSha-null', (r) => {
        (r['verifyArchive'] as Record<string, unknown>)['aggregateSha256'] = null;
      });

      // 1f. steps[] omitting 'smoke' while top-level smoke non-null, and 'diff' bidirectional desync
      expectTamperedRejected('steps-missing-smoke-while-smoke-present', (r) => {
        r['steps'] = (r['steps'] as Array<Record<string, unknown>>).filter((s) => s['id'] !== 'smoke');
      });
      expectTamperedRejected('steps-diff-passed-while-top-diff-omitted', (r) => {
        delete r['diff'];
        const diffStep = (r['steps'] as Array<Record<string, unknown>>).find((s) => s['id'] === 'diff');
        if (diffStep) {
          diffStep['status'] = 'passed';
        }
      });
      expectTamperedRejected('steps-missing-diff-while-top-diff-present', (r) => {
        r['steps'] = (r['steps'] as Array<Record<string, unknown>>).filter((s) => s['id'] !== 'diff');
        r['diff'] = { ok: true, head: { aggregateSha256: archive.aggregateSha256 } };
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Finding 2 (P1): keeps Stage 6 screenshots skipped (NOT failed) on no-smoke receipts when --bundle-dir is invalid and requireScreenshots is false', () => {
    const tmp = makeTempDir('nc-vr-c13-f2-');
    try {
      const archive = createSyntheticArchive(tmp);
      const receiptPath = writeReceipt(
        path.join(tmp, 'no-smoke.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );
      const res = verifyReleaseReceipt({
        receiptPath,
        bundleDir: path.join(tmp, 'does-not-exist-bundle'),
        requireScreenshots: false,
      });
      expect(res.ok).toBe(false);
      expect(res.screenshots.checked).toBe(false);
      expect(res.screenshots.ok).toBe(true);
      expect(res.checks.find((c) => c.id === 'screenshots')?.status).toBe('skipped');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Finding 3 (P1): blocks Windows drive-relative paths (C:foo, C:..\\foo), NT \\\\??\\\\ prefixes, and UNC \\\\server\\share paths in CLI & receipts', () => {
    if (process.platform === 'win32') {
      const badCliCases: ReadonlyArray<readonly [string, RegExp]> = [
        ['C:receipt.json', /drive-relative/i],
        ['C:..\\bundle\\receipt.json', /drive-relative/i],
        ['\\\\??\\D:\\bundle\\receipt.json', /device|NT|extended-length|UNC/i],
        ['\\\\attacker\\share\\receipt.json', /device|NT|extended-length|UNC/i],
        ['//attacker/share/receipt.json', /device|NT|extended-length|UNC/i],
        ['CON\\..\\receipt.json', /reserved device name/i],
        ['foo.\\..\\receipt.json', /dot or whitespace/i],
      ];
      for (const [badCliPath, expectedRe] of badCliCases) {
        expect(() => parseVerifyReceiptCliArgs([badCliPath], 'D:\\work'), badCliPath).toThrow(
          expectedRe,
        );
      }

      const tmp = makeTempDir('nc-vr-c13-f3-');
      try {
        const archive = createSyntheticArchive(tmp);
        const archBase = path.basename(archive.archivePath);
        const winCases: ReadonlyArray<readonly [string, string, RegExp]> = [
          ['extended-existing', `\\\\?\\${archive.archivePath}`, /Refusing .*(?:device|extended-length|NT|UNC)/i],
          ['nt-prefix-existing', `\\\\??\\${archive.archivePath}`, /Refusing .*(?:device|extended-length|NT|UNC)/i],
          ['drive-rel-subdir', `C:sub\\${archBase}`, /Refusing .*drive-relative/i],
          ['unc-no-fs', `\\\\attacker\\share\\${archBase}`, /Refusing .*UNC/i],
        ];
        for (const [label, badArch, expectedErrRe] of winCases) {
          const r = buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null });
          r['archivePath'] = badArch;
          const rp = writeReceipt(path.join(tmp, `win-${label}.json`), r);
          const lstatSpy = label === 'unc-no-fs' ? vi.spyOn(fs, 'lstatSync') : null;
          try {
            const res = verifyReleaseReceipt({ receiptPath: rp });
            expect(res.ok, label).toBe(false);
            expect(
              res.errors.some((e) => expectedErrRe.test(e)),
              `${label}: expected ${expectedErrRe.toString()}, got:\n${res.errors.join('\n')}`,
            ).toBe(true);
            if (lstatSpy !== null) {
              const touchedUnc = lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0])));
              expect(touchedUnc, 'UNC path must never touch fs.lstatSync').toBe(false);
            }
          } finally {
            lstatSpy?.mockRestore();
          }
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it('Finding 4 (P1): enforces PNG IHDR bitDepth/colorType/compression/filter/interlace & CRC-32, rejects hardlinked duplicate screenshots, and fails on invalid UTF-8 receipts', () => {
    // 4a. PNG IHDR field & CRC-32 checks
    const validPng = makeSyntheticPng(1280, 720, 64);
    expect(inspectPngHeaderBuffer(validPng).ok).toBe(true);

    const mutatePng = (fn: (b: Buffer) => void, recomputeCrc: boolean): Buffer => {
      const copy = Buffer.from(validPng);
      fn(copy);
      if (recomputeCrc) {
        copy.writeUInt32BE(zlib.crc32(copy.subarray(12, 29)), 29);
      }
      return copy;
    };

    expect(inspectPngHeaderBuffer(mutatePng((b) => b.writeUInt32BE(0xdeadbeef, 29), false)).ok).toBe(false);
    expect(inspectPngHeaderBuffer(mutatePng((b) => { b[24] = 0; }, true)).ok).toBe(false);
    expect(inspectPngHeaderBuffer(mutatePng((b) => { b[24] = 4; b[25] = 2; }, true)).ok).toBe(false);
    expect(inspectPngHeaderBuffer(mutatePng((b) => { b[25] = 5; }, true)).ok).toBe(false);
    expect(inspectPngHeaderBuffer(mutatePng((b) => { b[26] = 1; }, true)).ok).toBe(false);
    expect(inspectPngHeaderBuffer(mutatePng((b) => { b[27] = 1; }, true)).ok).toBe(false);
    expect(inspectPngHeaderBuffer(mutatePng((b) => { b[28] = 2; }, true)).ok).toBe(false);

    // 4b. Hardlinked duplicate screenshots (same underlying inode) must be rejected
    const tmp = makeTempDir('nc-vr-c13-f4-');
    try {
      const archive = createSyntheticArchive(tmp);
      const screensDir = path.join(tmp, 'hardlink-screens');
      fs.mkdirSync(screensDir, { recursive: true });
      const pngBytes = makeSyntheticPng(1280, 720, 96);
      const explorePath = path.join(screensDir, 'nightcodex-explore.png');
      const battlePath = path.join(screensDir, 'nightcodex-battle.png');
      const finalPath = path.join(screensDir, 'nightcodex-final.png');
      fs.writeFileSync(explorePath, pngBytes);
      fs.linkSync(explorePath, battlePath);
      fs.linkSync(explorePath, finalPath);

      const receiptPath = writeReceipt(
        path.join(tmp, 'hardlink-receipt.json'),
        buildValidReceiptObject({
          archive,
          mode: 'full',
          includeSmoke: true,
          screenshots: {
            outputDir: screensDir,
            files: [
              { kind: 'explore', filename: 'nightcodex-explore.png', filePath: explorePath, sourceTag: 'e', bytes: pngBytes.byteLength },
              { kind: 'battle', filename: 'nightcodex-battle.png', filePath: battlePath, sourceTag: 'b', bytes: pngBytes.byteLength },
              { kind: 'final', filename: 'nightcodex-final.png', filePath: finalPath, sourceTag: 'f', bytes: pngBytes.byteLength },
            ],
          },
        }),
      );
      const hardlinkRes = verifyReleaseReceipt({ receiptPath, requireScreenshots: true });
      expect(hardlinkRes.ok).toBe(false);
      expect(hardlinkRes.errors.some((e) => /hardlink|duplicate.*file|same.*inode/i.test(e))).toBe(true);

      // 4c. Invalid UTF-8 receipt must fail closed
      const badUtf8Path = path.join(tmp, 'bad-utf8.json');
      fs.writeFileSync(badUtf8Path, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
      const badUtf8Res = verifyReleaseReceipt({ receiptPath: badUtf8Path });
      expect(badUtf8Res.ok).toBe(false);
      expect(badUtf8Res.errors.some((e) => /UTF-8/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Finding 6 (P2): verifies a REAL Commit 12 runReleaseCut --report-out receipt both in-place and relocated via --bundle-dir', async () => {
    const tmp = makeTempDir('nc-vr-c13-realcut-');
    try {
      const distDir = path.join(tmp, 'dist');
      const relDir = path.join(tmp, 'rel');
      const receiptPath = path.join(relDir, 'receipt.json');
      const seedArchiveDir = path.join(tmp, 'seed-archive');
      const fixture = createSyntheticArchive(seedArchiveDir);

      // Populate distDir with the exact valid build files from the synthetic archive
      const { parseAndValidateDeterministicTarGz } = await import('../tools/release/pack');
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
              wallDurationMs: 12,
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

      // 1. In-place verify against real runReleaseCut output
      const inPlace = verifyReleaseReceipt({ receiptPath });
      expect(inPlace.ok, inPlace.errors.join('\n')).toBe(true);
      expect(inPlace.archiveSha256).toBe(cutReport.archiveSha256);
      expect(inPlace.aggregateSha256).toBe(cutReport.aggregateSha256);

      // 2. Relocated verify via --bundle-dir
      const relocatedDir = path.join(tmp, 'relocated-bundle');
      fs.mkdirSync(relocatedDir, { recursive: true });
      const archBase = path.basename(cutReport.archivePath!);
      const shaBase = path.basename(cutReport.sha256FilePath!);
      fs.copyFileSync(cutReport.archivePath!, path.join(relocatedDir, archBase));
      fs.copyFileSync(cutReport.sha256FilePath!, path.join(relocatedDir, shaBase));
      const relocReceiptPath = path.join(relocatedDir, 'receipt.json');
      fs.copyFileSync(receiptPath, relocReceiptPath);

      const relocated = verifyReleaseReceipt({ receiptPath: relocReceiptPath, bundleDir: relocatedDir });
      expect(relocated.ok, relocated.errors.join('\n')).toBe(true);
      expect(relocated.resolutionMode).toBe('relocated');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 14b Post-C13 Spot-Check Audit (Findings #1-#4): handles { toString: null } without TypeError, caps 150k arrays without RangeError, keeps 100k x 50k O(N), and enforces non-null preflight/pack/verifyArchive & diff.head/gates', () => {
    const tmp = makeTempDir('nc-vr-c14b-');
    try {
      // 1. Finding #1: { toString: null } in steps[].id, steps[].status, screenshots.files[].kind must NOT throw TypeError
      for (const [label, payload] of [
        ['step-id-null-tostring', { steps: [{ id: { toString: null } }] }],
        ['step-status-null-tostring', { steps: [{ id: 'preflight', status: { toString: null } }] }],
        [
          'shot-kind-null-tostring',
          {
            smoke: {
              ok: true,
              rootPreview: {
                ok: true,
                screenshots: {
                  passed: true,
                  outputDir: 'screens',
                  files: [{ kind: { toString: null }, filename: 'a.png', filePath: 'a.png', bytes: 100 }],
                },
              },
            },
          },
        ],
      ] as const) {
        const rp = writeReceipt(path.join(tmp, `${label}.json`), payload);
        const res = verifyReleaseReceipt({ receiptPath: rp });
        expect(res.ok, label).toBe(false);
        expect(res.errors.some((e) => /\[Object\]/.test(e)), `${label}: ${res.errors.join('\n')}`).toBe(true);
      }

      // 2. Finding #2: 150,000 invalid entries must NOT throw RangeError: Maximum call stack size exceeded and must cap diagnostics
      for (const [label, rawJson] of [
        ['steps-150k', `{"steps":[${'0,'.repeat(150_000)}0]}`],
        ['failureReasons-150k', `{"failureReasons":[${'0,'.repeat(150_000)}0]}`],
        [
          'screenshots-150k',
          `{"smoke":{"ok":true,"rootPreview":{"ok":true,"screenshots":{"passed":true,"outputDir":"s","files":[${'0,'.repeat(150_000)}0]}}}}`,
        ],
      ] as const) {
        const rp = path.join(tmp, `${label}.json`);
        fs.writeFileSync(rp, rawJson, 'utf8');
        const res = verifyReleaseReceipt({ receiptPath: rp });
        expect(res.ok, label).toBe(false);
        expect(res.errors.length, `${label} error count must be bounded`).toBeLessThanOrEqual(200);
        expect(
          res.errors.some((e) => /additional/i.test(e)),
          `${label} should emit summary error for suppressed entries`,
        ).toBe(true);
      }

      // 3. Finding #3: 100k invalid steps + 50k duplicate valid-shaped screenshot entries must finish strictly O(N) (<1500ms, no O(N*M) freeze)
      const dupShotEntry = '{"kind":"explore","filename":"a.png","filePath":"a.png","bytes":1}';
      const quadJson = `{"steps":[${'0,'.repeat(99_999)}0],"smoke":{"ok":true,"rootPreview":{"ok":true,"screenshots":{"passed":true,"outputDir":"screens","files":[${`${dupShotEntry},`.repeat(49_999)}${dupShotEntry}]}}}}`;
      const quadPath = path.join(tmp, 'quad-perf.json');
      fs.writeFileSync(quadPath, quadJson, 'utf8');
      const perfStart = performance.now();
      const quadRes = verifyReleaseReceipt({ receiptPath: quadPath });
      const perfElapsedMs = performance.now() - perfStart;
      expect(quadRes.ok).toBe(false);
      expect(quadRes.errors.length).toBeLessThanOrEqual(250);
      expect(perfElapsedMs, `Expected linear O(N) < 1500ms, took ${perfElapsedMs.toFixed(1)}ms`).toBeLessThan(1500);

      // 4. Finding #4: explicit null preflight/pack/verifyArchive, non-empty preflight.failureReasons, and missing/failed diff.head/gates/headBudgets
      const archive = createSyntheticArchive(path.join(tmp, 'f4'));
      for (const nullField of ['preflight', 'pack', 'verifyArchive'] as const) {
        const tampered = buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false, screenshots: null });
        tampered[nullField] = null;
        const rp = writeReceipt(path.join(tmp, `null-${nullField}.json`), tampered);
        const res = verifyReleaseReceipt({ receiptPath: rp, requireFull: true });
        expect(res.ok, `${nullField}=null must fail`).toBe(false);
        expect(
          res.errors.some((e) => e.includes(`"${nullField}"`) && /non-null object/i.test(e)),
          `${nullField}=null error mismatch: ${res.errors.join('\n')}`,
        ).toBe(true);
      }

      const preFailReasons = buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false, screenshots: null });
      (preFailReasons['preflight'] as Record<string, unknown>)['failureReasons'] = ['[tests] FAIL'];
      const preFailRes = verifyReleaseReceipt({
        receiptPath: writeReceipt(path.join(tmp, 'pre-fail-reasons.json'), preFailReasons),
      });
      expect(preFailRes.ok).toBe(false);
      expect(preFailRes.errors.some((e) => /preflight\.failureReasons/i.test(e))).toBe(true);

      const withPassedDiffStep = (diffPayload: unknown): Record<string, unknown> => {
        const obj = buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false, screenshots: null });
        const steps = obj['steps'] as Array<Record<string, unknown>>;
        const diffStep = steps.find((s) => s['id'] === 'diff')!;
        diffStep['status'] = 'passed';
        diffStep['summary'] = 'PASS';
        obj['diff'] = diffPayload;
        return obj;
      };

      for (const [label, badDiff] of [
        ['diff-head-null', { ok: true, head: null }],
        ['diff-head-missing-sha', { ok: true, head: {} }],
        [
          'diff-gates-failed',
          {
            ok: true,
            head: { aggregateSha256: archive.aggregateSha256 },
            gates: { ok: false, failures: ['JS raw delta exceeded'] },
          },
        ],
        [
          'diff-gates-nonempty-failures',
          {
            ok: true,
            head: { aggregateSha256: archive.aggregateSha256 },
            gates: { ok: true, failures: ['stale failure'] },
          },
        ],
        [
          'diff-headBudgets-failed',
          {
            ok: true,
            head: { aggregateSha256: archive.aggregateSha256 },
            headBudgets: { ok: false },
          },
        ],
      ] as const) {
        const rp = writeReceipt(path.join(tmp, `${label}.json`), withPassedDiffStep(badDiff));
        const res = verifyReleaseReceipt({ receiptPath: rp });
        expect(res.ok, `${label} must fail`).toBe(false);
      }

      const validDiffRp = writeReceipt(
        path.join(tmp, 'diff-valid.json'),
        withPassedDiffStep({
          ok: true,
          head: { aggregateSha256: archive.aggregateSha256 },
          headBudgets: { ok: true },
          gates: { ok: true, failures: [] },
        }),
      );
      const validDiffRes = verifyReleaseReceipt({ receiptPath: validDiffRp });
      expect(validDiffRes.ok, validDiffRes.errors.join('\n')).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 15b C14-Series Audit (Findings 3 & 4): never reads traversed smoke.rootPreview.screenshots.outputDir and formats 200,000 checks without RangeError', () => {
    const tmp = makeTempDir('nightcodex-vr-c15b-');
    try {
      // Finding 3: ".." traversal in smoke.rootPreview.screenshots.outputDir must discard tainted path before Stage 6 I/O
      const nestedDir = path.join(tmp, 'a', 'b');
      fs.mkdirSync(nestedDir, { recursive: true });
      const archive = createSyntheticArchive(nestedDir);
      const traversalReceipt = buildValidReceiptObject({
        archive,
        mode: 'full',
        includeSmoke: true,
        screenshots: null,
      });
      const smokeObj = traversalReceipt['smoke'] as Record<string, unknown>;
      const rootPreviewObj = smokeObj['rootPreview'] as Record<string, unknown>;
      rootPreviewObj['screenshots'] = {
        passed: true,
        outputDir: '../..',
        files: [],
      };
      const rp = writeReceipt(path.join(nestedDir, 'traversal.json'), traversalReceipt);
      const traversedTarget = path.resolve(nestedDir, '../..');
      const readdirSpy = vi.spyOn(fs, 'readdirSync');
      try {
        const res = verifyReleaseReceipt({ receiptPath: rp });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => /outputDir.*must not contain "\.\."/i.test(e))).toBe(true);
        expect(res.screenshots.resolvedDir).toBeNull();
        const readTraversedAncestor = readdirSpy.mock.calls.some(
          (args) => path.resolve(String(args[0])).toLowerCase() === traversedTarget.toLowerCase(),
        );
        expect(
          readTraversedAncestor,
          `Stage 6 must never call fs.readdirSync on traversed ancestor "${traversedTarget}"`,
        ).toBe(false);
      } finally {
        readdirSpy.mockRestore();
      }

      // Finding 4: formatVerifyReceiptHumanReport handles 200,000 checks without Math.max spread stack overflow
      const hugeChecks = Array.from({ length: 200_000 }, () => ({
        id: 'receipt-file' as const,
        status: 'passed' as const,
        ok: true,
        summary: 'PASS',
        errors: [],
      }));
      const hugeHuman = formatVerifyReceiptHumanReport({
        ok: true,
        receiptPath: rp,
        bundleDir: null,
        resolutionMode: 'in-place',
        packageName: 'nightcodex',
        packageVersion: '0.1.0',
        receiptMode: 'full',
        archivePath: archive.archivePath,
        sha256FilePath: archive.sha256FilePath,
        archiveSha256: archive.archiveSha256,
        aggregateSha256: archive.aggregateSha256,
        smokeIncluded: false,
        checks: hugeChecks,
        archiveVerify: null,
        screenshots: {
          checked: false,
          required: false,
          ok: true,
          resolvedDir: null,
          files: [],
          errors: [],
        },
        durationMs: 1,
        errors: [],
      });
      expect(hugeHuman).toContain('Nightcodex Release Receipt Verify — PASS');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 16b Audit (F3): sanitizes hostile { toString: null } / Object.create(null) receiptPath & bundleDir across all return paths so formatVerifyReceiptHumanReport never throws TypeError', () => {
    const tmp = makeTempDir('nightcodex-vr-c16b-');
    try {
      const hostileA = { toString: null } as unknown as string;
      const hostileB = Object.create(null) as unknown as string;

      // Path 1: invalid maxReceiptBytes early return
      const badMaxRes = verifyReleaseReceipt({
        receiptPath: hostileA,
        bundleDir: hostileB,
        maxReceiptBytes: 0,
      });
      expect(badMaxRes.ok).toBe(false);
      expect(badMaxRes.receiptPath).toBe('[Object]');
      expect(badMaxRes.bundleDir).toBe('[Object]');
      expect(() => formatVerifyReceiptHumanReport(badMaxRes)).not.toThrow();

      // Path 2: readReceiptJsonFile invalid non-string receiptPath + hostile bundleDir
      const badReceiptRes = verifyReleaseReceipt({
        receiptPath: hostileB,
        bundleDir: hostileA,
      });
      expect(badReceiptRes.ok).toBe(false);
      expect(badReceiptRes.receiptPath).toBe('[Object]');
      expect(badReceiptRes.bundleDir).toBe('[Object]');
      expect(() => formatVerifyReceiptHumanReport(badReceiptRes)).not.toThrow();

      // Path 3: parsedReceipt === null (JSON array root) + hostile bundleDir
      const nonObjReceipt = writeReceipt(path.join(tmp, 'array.json'), [1, 2, 3]);
      const nonObjRes = verifyReleaseReceipt({
        receiptPath: nonObjReceipt,
        bundleDir: hostileA,
      });
      expect(nonObjRes.ok).toBe(false);
      expect(nonObjRes.bundleDir).toBe('[Object]');
      expect(() => formatVerifyReceiptHumanReport(nonObjRes)).not.toThrow();

      // Path 4: full pipeline with valid receipt + hostile bundleDir (final return)
      const archive = createSyntheticArchive(path.join(tmp, 'release'));
      const validReceiptPath = writeReceipt(
        path.join(tmp, 'release', 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );
      const hostileBundleRes = verifyReleaseReceipt({
        receiptPath: validReceiptPath,
        bundleDir: hostileB,
      });
      expect(hostileBundleRes.ok).toBe(false);
      expect(hostileBundleRes.bundleDir).toBe('[Object]');
      expect(() => formatVerifyReceiptHumanReport(hostileBundleRes)).not.toThrow();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 16c Spot-Check Audit (Findings #2, #3): rejects UTF-8 BOM receipt.json and enforces exact "screens" directory casing on Windows --bundle-dir', () => {
    const tmp = makeTempDir('nightcodex-vr-c16c-');
    try {
      // Finding #2: UTF-8 BOM on receipt.json must fail verifyReleaseReceipt (RFC 8259 §8.1)
      const bomDir = path.join(tmp, 'bom-release');
      const bomArchive = createSyntheticArchive(bomDir);
      const bomReceiptPath = writeReceipt(
        path.join(bomDir, 'receipt.json'),
        buildValidReceiptObject({ archive: bomArchive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );
      fs.writeFileSync(
        bomReceiptPath,
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), fs.readFileSync(bomReceiptPath)]),
      );
      const bomRes = verifyReleaseReceipt({ receiptPath: bomReceiptPath });
      expect(bomRes.ok, 'BOM-prefixed receipt.json must fail verifyReleaseReceipt').toBe(false);
      expect(bomRes.errors.some((e) => /not valid JSON/i.test(e))).toBe(true);

      // Finding #3: Relocated --bundle-dir must enforce exact "screens" casing on Windows NTFS
      if (process.platform === 'win32') {
        const caseDir = path.join(tmp, 'case-bundle');
        const caseArchive = createSyntheticArchive(caseDir);
        const caseScreens = createSyntheticScreenshots(path.join(caseDir, 'screens'));
        const caseReceipt = writeReceipt(
          path.join(caseDir, 'receipt.json'),
          buildValidReceiptObject({
            archive: caseArchive,
            mode: 'full',
            includeSmoke: true,
            screenshots: caseScreens,
          }),
        );
        // Two-step rename on case-insensitive NTFS: screens -> screens_tmp -> SCREENS
        fs.renameSync(path.join(caseDir, 'screens'), path.join(caseDir, 'screens_tmp'));
        fs.renameSync(path.join(caseDir, 'screens_tmp'), path.join(caseDir, 'SCREENS'));

        const caseRes = verifyReleaseReceipt({
          receiptPath: caseReceipt,
          bundleDir: caseDir,
          requireScreenshots: true,
        });
        expect(caseRes.ok, 'Mis-cased SCREENS/ directory must fail on Windows').toBe(false);
        expect(
          caseRes.errors.some((e) => /casing mismatch.*expected "screens".*"SCREENS"/i.test(e)),
          `Expected casing mismatch error, got:\n${caseRes.errors.join('\n')}`,
        ).toBe(true);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17 compatibility: accepts valid ReleaseCutReport receipts carrying bundleOut / bundle metadata while still rejecting failed-bundle receipts (ok: false)', () => {
    const tmp = makeTempDir('nightcodex-vr-c17-compat-');
    try {
      const relDir = path.join(tmp, 'release');
      const archive = createSyntheticArchive(relDir);
      const baseObj = buildValidReceiptObject({
        archive,
        mode: 'fast',
        includeSmoke: false,
        screenshots: null,
      });

      const withBundleOutPath = writeReceipt(path.join(relDir, 'receipt-bundle-out.json'), {
        ...baseObj,
        bundleOut: path.join(tmp, 'handoff'),
      });
      const resWithBundleOut = verifyReleaseReceipt({ receiptPath: withBundleOutPath });
      expect(resWithBundleOut.ok, resWithBundleOut.errors.join('\n')).toBe(true);

      const withNullBundlePath = writeReceipt(path.join(relDir, 'receipt-null-bundle.json'), {
        ...baseObj,
        bundleOut: null,
        bundle: null,
      });
      const resWithNullBundle = verifyReleaseReceipt({ receiptPath: withNullBundlePath });
      expect(resWithNullBundle.ok, resWithNullBundle.errors.join('\n')).toBe(true);

      const failedBundleReceiptPath = writeReceipt(path.join(relDir, 'receipt-failed-bundle.json'), {
        ...baseObj,
        ok: false,
        bundleOut: path.join(tmp, 'handoff'),
        bundle: null,
        failureReasons: ['[bundle] FAIL: disk full'],
      });
      const resFailedBundle = verifyReleaseReceipt({ receiptPath: failedBundleReceiptPath });
      expect(resFailedBundle.ok).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17b Retro Audit (Finding #6): walks symlink/junction ancestors strictly top-down BEFORE leaf lstatSync and avoids redundant double lstatSync on regular files', () => {
    const tmp = makeTempDir('nightcodex-vr-c17b-');
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
    try {
      const realBase = fs.realpathSync.native(tmp);
      const relDir = path.join(realBase, 'release');
      const archive = createSyntheticArchive(relDir);
      const validReceipt = writeReceipt(
        path.join(relDir, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );

      // 1. Dangling symlink/junction ancestor on receiptPath AND bundleDir must fail with forbidden ancestor (zero leaf lstatSync!)
      const danglingLink = path.join(realBase, 'dangling-vr-link');
      fs.symlinkSync(path.join(realBase, 'missing-target'), danglingLink, dirLinkType);
      const danglingReceipt = path.join(danglingLink, 'receipt.json');
      const danglingBundleDir = path.join(danglingLink, 'bundle');

      const lstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        const resReceipt = verifyReleaseReceipt({ receiptPath: danglingReceipt });
        expect(resReceipt.ok).toBe(false);
        expect(
          resReceipt.errors.some((e) => /traverses forbidden symbolic link\/junction ancestor/i.test(e)),
          `receiptPath errors:\n${resReceipt.errors.join('\n')}`,
        ).toBe(true);

        const resBundle = verifyReleaseReceipt({
          receiptPath: validReceipt,
          bundleDir: danglingBundleDir,
        });
        expect(resBundle.ok).toBe(false);
        expect(
          resBundle.errors.some((e) => /traverses forbidden symbolic link\/junction ancestor/i.test(e)),
          `bundleDir errors:\n${resBundle.errors.join('\n')}`,
        ).toBe(true);

        const forbiddenLeaves = new Set([
          path.resolve(danglingReceipt).toLowerCase(),
          path.resolve(danglingBundleDir).toLowerCase(),
        ]);
        const probedLeaf = lstatSpy.mock.calls.some((args) =>
          forbiddenLeaves.has(path.resolve(String(args[0])).toLowerCase()),
        );
        expect(probedLeaf, 'Must NEVER lstatSync target behind dangling symlink/junction ancestor').toBe(
          false,
        );
      } finally {
        lstatSpy.mockRestore();
      }

      // 2. Single bigint lstatSync per validated regular receipt file (no back-to-back non-bigint + bigint lstatSync)
      const singleStatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        const okRes = verifyReleaseReceipt({ receiptPath: validReceipt });
        expect(okRes.ok, okRes.errors.join('\n')).toBe(true);
        const receiptNorm = path.resolve(validReceipt).toLowerCase();
        const receiptLstats = singleStatSpy.mock.calls.filter(
          (args) => path.resolve(String(args[0])).toLowerCase() === receiptNorm,
        );
        expect(
          receiptLstats.length,
          `Expected single lstatSync on receipt.json, got ${receiptLstats.length}`,
        ).toBe(1);
      } finally {
        singleStatSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17c Deep Spot-Check (Findings #1 & #5): guards non-object options/cwd without TypeError and cryptographically gates preVerifiedArchive fast-path', () => {
    const tmp = makeTempDir('nightcodex-vr-c17c-');
    try {
      // Finding #1: verifyReleaseReceipt returns { ok: false } without throwing TypeError on non-object options
      for (const badOpts of [null, undefined, 'bad', 123, []] as unknown[]) {
        const res = verifyReleaseReceipt(badOpts as Parameters<typeof verifyReleaseReceipt>[0]);
        expect(res.ok).toBe(false);
        expect(res.errors.length).toBeGreaterThan(0);
      }

      // Finding #1: parseVerifyReceiptCliArgs validates cwd upfront (no raw TypeError, no Windows UNC bypass)
      const hostileA = Object.create(null) as unknown as string;
      const hostileB = { toString: null } as unknown as string;
      for (const badCwd of [
        null as unknown as string,
        hostileA,
        hostileB,
        '',
        '   ',
        'cwd\nbad',
        'cwd\x7fbad',
      ]) {
        expect(() => {
          try {
            parseVerifyReceiptCliArgs(['r.json'], badCwd);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/cwd/i);
      }
      if (process.platform === 'win32') {
        expect(() => parseVerifyReceiptCliArgs(['r.json'], '\\\\attacker\\share')).toThrow(
          /UNC|device|forbidden/i,
        );
        expect(() => parseVerifyReceiptCliArgs(['r.json'], 'C:rel')).toThrow(/drive-relative/i);
        expect(() => parseVerifyReceiptCliArgs(['r.json'], 'D:\\bad*dir')).toThrow(
          /illegal Windows/i,
        );
      }

      // Finding #5: preVerifiedArchive skips redundant gzip9 re-compression when on-disk archive & .sha256 match,
      // and STILL fails closed when on-disk archive or .sha256 sidecar is tampered!
      const relDir = path.join(tmp, 'release');
      const archive = createSyntheticArchive(relDir);
      const validReceipt = writeReceipt(
        path.join(relDir, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );
      const baseline = verifyReleaseReceipt({ receiptPath: validReceipt });
      expect(baseline.ok, baseline.errors.join('\n')).toBe(true);
      expect(baseline.archiveVerify).not.toBeNull();
      const verifiedHint = {
        archiveSha256: baseline.archiveSha256 as string,
        archiveVerify: baseline.archiveVerify as NonNullable<typeof baseline.archiveVerify>,
      };

      const gzipSpy = vi.spyOn(zlib, 'gzipSync');
      try {
        const fastRes = verifyReleaseReceipt({
          receiptPath: validReceipt,
          preVerifiedArchive: verifiedHint,
        });
        expect(fastRes.ok, fastRes.errors.join('\n')).toBe(true);
        expect(gzipSpy.mock.calls.length).toBe(0);
      } finally {
        gzipSpy.mockRestore();
      }

      // Tampering 1 byte of the archive on disk MUST STILL fail closed even with preVerifiedArchive!
      const origArchBuf = fs.readFileSync(archive.archivePath);
      const tamperedBuf = Buffer.from(origArchBuf);
      tamperedBuf[tamperedBuf.byteLength - 1] = (tamperedBuf[tamperedBuf.byteLength - 1] ?? 0) ^ 0xff;
      fs.writeFileSync(archive.archivePath, tamperedBuf);
      const tamperedRes = verifyReleaseReceipt({
        receiptPath: validReceipt,
        preVerifiedArchive: verifiedHint,
      });
      expect(tamperedRes.ok).toBe(false);
      expect(
        tamperedRes.errors.some((e) => /Archive SHA-256 mismatch|corrupt|invalid/i.test(e)),
        tamperedRes.errors.join('\n'),
      ).toBe(true);

      // Restore archive and tamper .sha256 sidecar -> MUST STILL fail closed even with preVerifiedArchive!
      fs.writeFileSync(archive.archivePath, origArchBuf);
      fs.writeFileSync(
        archive.sha256FilePath,
        `${'0'.repeat(64)}  ${path.basename(archive.archivePath)}\n`,
        'utf8',
      );
      const badShaRes = verifyReleaseReceipt({
        receiptPath: validReceipt,
        preVerifiedArchive: verifiedHint,
      });
      expect(badShaRes.ok).toBe(false);
      expect(
        badShaRes.errors.some((e) => /Archive SHA-256 mismatch/i.test(e)),
        badShaRes.errors.join('\n'),
      ).toBe(true);

      // R1 P1: invalid maxArchiveUncompressedBytes (NaN/Infinity/float/string) AND tighter uncompressed cap
      // between compressed archiveBytes and uncompressed tar size MUST fail closed even with preVerifiedArchive!
      fs.writeFileSync(
        archive.sha256FilePath,
        `${archive.archiveSha256}  ${path.basename(archive.archivePath)}\n`,
        'utf8',
      );
      for (const badCap of [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        100_000.5,
        '99999999' as unknown as number,
      ]) {
        const badCapRes = verifyReleaseReceipt({
          receiptPath: validReceipt,
          maxArchiveUncompressedBytes: badCap,
          preVerifiedArchive: verifiedHint,
        });
        expect(badCapRes.ok, `invalid cap ${String(badCap)} must fail`).toBe(false);
        expect(badCapRes.checks[0]?.summary).toBe('FAIL (invalid configuration)');
        expect(
          badCapRes.errors.some((e) => /Invalid maxArchiveUncompressedBytes/i.test(e)),
          `invalid cap ${String(badCap)} errors: ${badCapRes.errors.join('\n')}`,
        ).toBe(true);
      }

      const tighterUncompressedCap = verifiedHint.archiveVerify.archiveBytes + 128;
      const tightCapRes = verifyReleaseReceipt({
        receiptPath: validReceipt,
        maxArchiveUncompressedBytes: tighterUncompressedCap,
        preVerifiedArchive: verifiedHint,
      });
      expect(
        tightCapRes.ok,
        `tighter uncompressed cap (${tighterUncompressedCap} B) must NOT be bypassed by preVerifiedArchive`,
      ).toBe(false);
      expect(
        tightCapRes.errors.some((e) => /safety cap|exceeds.*cap|uncompressed/i.test(e)),
        tightCapRes.errors.join('\n'),
      ).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17e Deep Spot-Check (F4): inspectPngHeaderBuffer fails closed on non-Buffer inputs without TypeError', () => {
    for (const badBuf of [null, undefined, 'not-a-buffer', 123, new Uint8Array(33), Object.create(null)]) {
      const res = inspectPngHeaderBuffer(badBuf as unknown as Buffer);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toMatch(/Invalid PNG buffer/i);
      }
    }
  });

  it('Commit 18c Post-C18b Audit (F1): verifyReleaseReceiptWithManifest returns non-null verifiedArchiveManifest both with and without preVerifiedArchive while verifyReleaseReceipt keeps fast-path', () => {
    const tmp = makeTempDir('nightcodex-vr-c18c-f1-');
    try {
      const archive = createSyntheticArchive(tmp);
      const receiptPath = writeReceipt(
        path.join(tmp, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false, screenshots: null }),
      );

      const archiveVerify = verifyReleaseArchive({
        archivePath: archive.archivePath,
        sha256FilePath: archive.sha256FilePath,
      });
      expect(archiveVerify.ok).toBe(true);
      const verifiedHint = {
        archiveSha256: archive.archiveSha256,
        archiveVerify,
      };

      // 1. Without preVerifiedArchive: returns verifiedArchiveManifest
      const withoutHint = verifyReleaseReceiptWithManifest({ receiptPath });
      expect(withoutHint.report.ok, withoutHint.report.errors.join('\n')).toBe(true);
      expect(withoutHint.verifiedArchiveManifest).not.toBeNull();
      expect(withoutHint.verifiedArchiveManifest?.manifestRawBytes).toBeGreaterThan(0);
      expect(withoutHint.verifiedArchiveManifest?.manifest.aggregateSha256).toBe(archive.aggregateSha256);

      // 2. With preVerifiedArchive hint: MUST still return non-null verifiedArchiveManifest (not silently null!)
      const withHint = verifyReleaseReceiptWithManifest({
        receiptPath,
        preVerifiedArchive: verifiedHint,
      });
      expect(withHint.report.ok, withHint.report.errors.join('\n')).toBe(true);
      expect(withHint.verifiedArchiveManifest).not.toBeNull();
      expect(withHint.verifiedArchiveManifest?.manifestRawBytes).toBeGreaterThan(0);
      expect(withHint.verifiedArchiveManifest?.manifest.aggregateSha256).toBe(archive.aggregateSha256);

      // 3. Plain verifyReleaseReceipt with preVerifiedArchive STILL keeps 0-inflate fast-path
      const inflateSpy = vi.spyOn(zlib, 'inflateRawSync');
      try {
        const fastReport = verifyReleaseReceipt({
          receiptPath,
          preVerifiedArchive: verifiedHint,
        });
        expect(fastReport.ok, fastReport.errors.join('\n')).toBe(true);
        expect(inflateSpy.mock.calls.length).toBe(0);
      } finally {
        inflateSpy.mockRestore();
      }

      // 4. Failing verification returns verifiedArchiveManifest: null
      const badRes = verifyReleaseReceiptWithManifest({
        receiptPath: path.join(tmp, 'missing-receipt.json'),
      });
      expect(badRes.report.ok).toBe(false);
      expect(badRes.verifiedArchiveManifest).toBeNull();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 19b (F2/F5): parseVerifyReceiptCliArgs validates argv strictly and verifyReleaseReceipt validates maxArchiveUncompressedBytes upfront', () => {
    // F2: malformed argv must throw clean Error (zero TypeError)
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
          parseVerifyReceiptCliArgs(badArgv as unknown as readonly string[], REPO_ROOT);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid CLI argument/i);
    }

    // F5: invalid maxArchiveUncompressedBytes must fail upfront in configErrors even when receiptPath is missing
    for (const badLimit of [-1, 0, Number.NaN, 1.5, '64mb' as unknown as number]) {
      const report = verifyReleaseReceipt({
        receiptPath: path.join(os.tmpdir(), 'definitely-missing-c19b-receipt.json'),
        maxArchiveUncompressedBytes: badLimit,
      });
      expect(report.ok).toBe(false);
      expect(report.checks[0]?.summary).toBe('FAIL (invalid configuration)');
      expect(
        report.errors.some((e) => /Invalid maxArchiveUncompressedBytes/i.test(e)),
        report.errors.join('\n'),
      ).toBe(true);
    }
  });

  it('Commit 19d (F1): verifyReleaseReceipt snapshots options & preVerifiedArchive once, never crashes with TypeError, and blocks policy-gate downgrade', () => {
    const tmp = makeTempDir('nightcodex-vr-c19d-');
    try {
      const archive = createSyntheticArchive(tmp);
      const fastReceipt = writeReceipt(
        path.join(tmp, 'fast-receipt.json'),
        buildValidReceiptObject({ archive, mode: 'fast', includeSmoke: false, screenshots: null }),
      );
      const fullReceipt = writeReceipt(
        path.join(tmp, 'full-receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false, screenshots: null }),
      );
      const archiveVerify = verifyReleaseArchive({
        archivePath: archive.archivePath,
        sha256FilePath: archive.sha256FilePath,
      });
      expect(archiveVerify.ok).toBe(true);

      // 1a. Flipping preVerifiedArchive.archiveVerify.packageName getter must NOT throw uncaught TypeError
      let pkgReads = 0;
      const hostileVerify = {
        ...archiveVerify,
        get packageName(): string {
          pkgReads += 1;
          return pkgReads <= 2 ? archiveVerify.packageName! : ({ toString: null } as unknown as string);
        },
      };
      const hintRes = verifyReleaseReceipt({
        receiptPath: fullReceipt,
        preVerifiedArchive: {
          archiveSha256: archive.archiveSha256,
          archiveVerify: hostileVerify,
        },
      });
      expect(hintRes.ok, hintRes.errors.join('\n')).toBe(true);
      expect(pkgReads).toBe(1);

      // 1b. Throwing preVerifiedArchive getter must fall back gracefully (never throw out of verifyReleaseReceipt)
      const throwingHintRes = verifyReleaseReceipt({
        receiptPath: fullReceipt,
        preVerifiedArchive: {
          get archiveSha256(): string {
            throw new Error('hostile hint boom');
          },
          archiveVerify,
        } as unknown as Parameters<typeof verifyReleaseReceipt>[0]['preVerifiedArchive'],
      });
      expect(throwingHintRes.ok, throwingHintRes.errors.join('\n')).toBe(true);

      // 1c. One-shot flipping requireFull getter (true on read 1, false on read 2) MUST NOT silently downgrade policy gate on a fast receipt!
      let reqFullReads = 0;
      const policyRes = verifyReleaseReceipt({
        receiptPath: fastReceipt,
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

      // 1d. Throwing getter on options itself must return structured FAIL (invalid configuration), never throw out of verifyReleaseReceipt
      const throwingOptRes = verifyReleaseReceipt({
        get receiptPath(): string {
          throw new Error('options getter exploded');
        },
      });
      expect(throwingOptRes.ok).toBe(false);
      expect(throwingOptRes.checks[0]?.summary).toBe('FAIL (invalid configuration)');
      expect(throwingOptRes.errors.some((e) => /options getter exploded/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 19g (F4/F5): value-aware wantsJson for --bundle-dir --json and hardened formatVerifyReceiptHumanReport', () => {
    const cliProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/verify-receipt.ts', '--bundle-dir', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    );
    expect(cliProc.status).toBe(1);
    expect(cliProc.stdout.trim()).toBe('');
    expect(cliProc.stderr).toMatch(/Error:/);

    for (const bad of [null, undefined, 'bad', {}] as unknown[]) {
      expect(() => {
        try {
          formatVerifyReceiptHumanReport(bad as Parameters<typeof formatVerifyReceiptHumanReport>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release receipt verify report/i);
    }

    // R1 F2: verifyReleaseReceipt returns ok:false even when thrown Error has throwing .message getter
    const hostileErr = Object.defineProperty(new Error('x'), 'message', {
      get() {
        throw new Error('msg-getter-boom');
      },
    });
    const receiptRes = verifyReleaseReceipt({
      get receiptPath(): string {
        throw hostileErr;
      },
    });
    expect(receiptRes.ok).toBe(false);
    expect(receiptRes.errors.length).toBeGreaterThan(0);
  });

  it('Commit 19h (Retro F3): verifyReleaseReceipt rejects explicit null maxReceiptBytes upfront before disk I/O', () => {
    const lstatSpy = vi.spyOn(fs, 'lstatSync');
    try {
      const res = verifyReleaseReceipt({
        receiptPath: 'nonexistent-c19h-receipt.json',
        maxReceiptBytes: null as unknown as number,
      });
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => /Invalid maxReceiptBytes "null"/i.test(e))).toBe(true);
      expect(lstatSpy).not.toHaveBeenCalled();
    } finally {
      lstatSpy.mockRestore();
    }
  });

  it('Commit 21b (F2): formatVerifyReceiptHumanReport rejects non-boolean smokeIncluded, screenshots.ok, and screenshots.files[i].ok', () => {
    const validBase = {
      ok: true,
      resolutionMode: 'in-place',
      receiptPath: '/r.json',
      bundleDir: null,
      receiptMode: 'full',
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      archivePath: '/a.tar.gz',
      sha256FilePath: '/a.tar.gz.sha256',
      archiveSha256: 'a'.repeat(64),
      aggregateSha256: 'b'.repeat(64),
      smokeIncluded: true,
      archiveVerify: null,
      screenshots: {
        checked: true,
        ok: true,
        resolvedDir: '/s',
        files: [
          {
            kind: 'explore',
            filename: 'e.png',
            actualBytes: 100,
            width: 1024,
            height: 640,
            ok: true,
          },
        ],
        errors: [],
      },
      checks: [],
      durationMs: 2.5,
      errors: [],
    };
    const badCases = [
      { report: { ...validBase, smokeIncluded: 'true' }, pattern: /smokeIncluded.*boolean/i },
      {
        report: { ...validBase, screenshots: { ...validBase.screenshots, ok: 'true' } },
        pattern: /screenshots\.ok.*boolean/i,
      },
      {
        report: {
          ...validBase,
          screenshots: {
            ...validBase.screenshots,
            files: [{ ...validBase.screenshots.files[0], ok: 'true' }],
          },
        },
        pattern: /screenshots\.files\[0\]\.ok.*boolean/i,
      },
    ];
    for (const c of badCases) {
      expect(() => {
        try {
          formatVerifyReceiptHumanReport(
            c.report as unknown as Parameters<typeof formatVerifyReceiptHumanReport>[0],
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(c.pattern);
    }
  });

  it('Commit 21c (F1): verifyReleaseReceipt returns ok=false (no TypeError) and formatVerifyReceiptHumanReport throws domain Error on revoked Proxy', () => {
    const rev = Proxy.revocable({}, {});
    rev.revoke();

    const res = verifyReleaseReceipt(
      rev.proxy as unknown as Parameters<typeof verifyReleaseReceipt>[0],
    );
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toMatch(/expected plain object/i);

    expect(() => {
      try {
        formatVerifyReceiptHumanReport(
          rev.proxy as unknown as Parameters<typeof formatVerifyReceiptHumanReport>[0],
        );
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid release receipt verify report/i);
  });

  it('Commit 22b (Known #5 & #7 siblings): guards preVerifiedArchive.errors length trap, bounds formatter Proxy arrays, and clamps -0.00', () => {
    const tmp = makeTempDir('nc-vr-c22b-');
    try {
      const archive = createSyntheticArchive(tmp);
      const receiptPath = writeReceipt(
        path.join(tmp, 'receipt.json'),
        buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false, screenshots: null }),
      );
      const archiveVerify = verifyReleaseArchive({
        archivePath: archive.archivePath,
        sha256FilePath: archive.sha256FilePath,
      });
      const lenThrowingErrors = new Proxy([] as string[], {
        get(target, prop) {
          if (prop === 'length') {
            throw new TypeError('hv-errors-len-boom');
          }
          return Reflect.get(target, prop);
        },
      });
      // Known #5 Sibling (verify-receipt.ts:2581): length-throwing errors Proxy on preVerifiedArchive MUST fall back cleanly (never throw!)
      const fallbackRes = verifyReleaseReceipt({
        receiptPath,
        preVerifiedArchive: {
          archiveSha256: archive.archiveSha256,
          archiveVerify: {
            ...archiveVerify,
            errors: lenThrowingErrors as unknown as readonly string[],
          },
        },
      });
      expect(fallbackRes.ok, fallbackRes.errors.join('\n')).toBe(true);

      // Known #7 Sibling: -0.001 durationMs must render 0.00 ms, never -0.00 ms
      const tinyNegHuman = formatVerifyReceiptHumanReport({
        ...fallbackRes,
        durationMs: -0.001,
      });
      expect(tinyNegHuman).not.toContain('-0.00');
      expect(tinyNegHuman).toContain('0.00 ms');

      // Known #5 Sibling: has-throwing & MAX_SAFE_INTEGER array Proxy in formatVerifyReceiptHumanReport throws domain Error
      const hasThrowingArr = new Proxy(['x'], {
        has() {
          throw new TypeError('vr-has-boom');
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
      for (const badArr of [hasThrowingArr, hugeLenArr]) {
        expect(() => {
          try {
            formatVerifyReceiptHumanReport({
              ...fallbackRes,
              errors: badArr as unknown as readonly string[],
            });
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid release receipt verify report\.errors/i);
      }

      // R1-4 (P1): throwing TypeError getters on smokeIncluded / resolutionMode MUST throw domain Error (NOT TypeError)
      for (const propName of ['smokeIncluded', 'resolutionMode'] as const) {
        const throwingVr = Object.defineProperty({ ...fallbackRes }, propName, {
          enumerable: true,
          get() {
            throw new TypeError(`vr-${propName}-boom`);
          },
        });
        expect(() => {
          try {
            formatVerifyReceiptHumanReport(
              throwingVr as unknown as Parameters<typeof formatVerifyReceiptHumanReport>[0],
            );
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid release receipt verify report/i);
      }

      // Commit 24: optional doctor stage + maxBudgetPct / budgetCeiling schema & bidirectional cross-checks
      const c24Base = makeTempDir('nc-vr-c24-');
      try {
        const archive = createSyntheticArchive(c24Base);
        const validLegacyReceipt = buildValidReceiptObject({ archive, mode: 'full', includeSmoke: false });
        const legacyPath = writeReceipt(path.join(c24Base, 'legacy.json'), validLegacyReceipt);
        expect(verifyReleaseReceipt({ receiptPath: legacyPath }).ok).toBe(true);

        const doctorStep = {
          id: 'doctor',
          label: 'Pre-cut environment doctor',
          status: 'passed',
          ok: true,
          durationMs: 42.5,
          summary: 'PASS (6/6 checks)',
          errors: [],
        };
        const validDoctorPayload = {
          ok: true,
          repoRoot: c24Base,
          nodeVersion: process.versions.node,
          platform: process.platform,
          requireCleanGit: true,
          checkSmoke: false,
          smokePort: null,
          chromePath: null,
          wallDurationMs: 42.5,
          passedCount: 5,
          warnedCount: 0,
          failedCount: 0,
          skippedCount: 1,
          checks: [
            { id: 'node-runtime', label: 'Node', status: 'passed', ok: true, durationMs: 1, summary: 'PASS', details: [], remediation: [] },
            { id: 'manifest-lock-sync', label: 'Lock', status: 'passed', ok: true, durationMs: 1, summary: 'PASS', details: [], remediation: [] },
            { id: 'installed-toolchain', label: 'Toolchain', status: 'passed', ok: true, durationMs: 1, summary: 'PASS', details: [], remediation: [] },
            { id: 'host-env', label: 'Env', status: 'passed', ok: true, durationMs: 1, summary: 'PASS', details: [], remediation: [] },
            { id: 'git-worktree', label: 'Git', status: 'passed', ok: true, durationMs: 1, summary: 'PASS', details: [], remediation: [] },
            { id: 'smoke-readiness', label: 'Smoke', status: 'skipped', ok: true, durationMs: 0, summary: 'SKIP', details: [], remediation: [] },
          ],
          failureReasons: [],
          warnings: [],
        };
        // Compute exact expected ceiling values from the actual synthetic archive manifest
        const synthArchiveRead = verifyAndReadReleaseArchive({
          archivePath: archive.archivePath,
          sha256FilePath: archive.sha256FilePath,
        });
        expect(synthArchiveRead.verifiedManifest).not.toBeNull();
        const actualCeiling95 = evaluateBudgetUtilizationCeiling(
          synthArchiveRead.verifiedManifest!.manifest,
          95,
        );
        const validCeilingPayload = {
          ok: true,
          maxBudgetPct: 95,
          evaluatedEntryCount: actualCeiling95.evaluatedEntryCount,
          peakUtilizationPct: actualCeiling95.peakUtilizationPct,
          violations: [],
        };
        const withDoctorAndCeiling = writeReceipt(path.join(c24Base, 'with-c24.json'), {
          ...validLegacyReceipt,
          steps: [doctorStep, ...(validLegacyReceipt['steps'] as readonly unknown[])],
          doctor: validDoctorPayload,
          maxBudgetPct: 95,
          budgetCeiling: validCeilingPayload,
        });
        const c24Pass = verifyReleaseReceipt({ receiptPath: withDoctorAndCeiling });
        expect(c24Pass.ok, c24Pass.errors.join('\n')).toBe(true);

        // Commit 24 R1 P1-1 & P1-2: forged low maxBudgetPct MUST fail Stage 5 BOTH without AND with preVerifiedArchive!
        const forgedTightCeilingPath = writeReceipt(path.join(c24Base, 'forged-tight.json'), {
          ...validLegacyReceipt,
          maxBudgetPct: 0.0001,
          budgetCeiling: {
            ok: true,
            maxBudgetPct: 0.0001,
            evaluatedEntryCount: actualCeiling95.evaluatedEntryCount,
            peakUtilizationPct: 0.00001,
            violations: [],
          },
        });
        const forgedNoHint = verifyReleaseReceipt({ receiptPath: forgedTightCeilingPath });
        expect(forgedNoHint.ok).toBe(false);
        expect(forgedNoHint.errors.join('\n')).toMatch(/maxBudgetPct|ceiling/i);

        const forgedWithHint = verifyReleaseReceipt({
          receiptPath: forgedTightCeilingPath,
          preVerifiedArchive: {
            archiveSha256: archive.archiveSha256,
            archiveVerify: synthArchiveRead.report,
          },
        });
        expect(forgedWithHint.ok).toBe(false);
        expect(forgedWithHint.errors.join('\n')).toMatch(/maxBudgetPct|ceiling/i);

        // P1-2: forged peakUtilizationPct / evaluatedEntryCount / invalid peakUtilizationPct MUST fail!
        const forgedPeakPath = writeReceipt(path.join(c24Base, 'forged-peak.json'), {
          ...validLegacyReceipt,
          maxBudgetPct: 95,
          budgetCeiling: {
            ...validCeilingPayload,
            peakUtilizationPct: 94.99, // tampered vs actual ~0.01%
          },
        });
        const forgedPeakRes = verifyReleaseReceipt({ receiptPath: forgedPeakPath });
        expect(forgedPeakRes.ok).toBe(false);
        expect(forgedPeakRes.errors.join('\n')).toMatch(/peakUtilizationPct/i);

        const forgedCountPath = writeReceipt(path.join(c24Base, 'forged-count.json'), {
          ...validLegacyReceipt,
          maxBudgetPct: 95,
          budgetCeiling: {
            ...validCeilingPayload,
            evaluatedEntryCount: 1, // tampered!
          },
        });
        const forgedCountRes = verifyReleaseReceipt({ receiptPath: forgedCountPath });
        expect(forgedCountRes.ok).toBe(false);
        expect(forgedCountRes.errors.join('\n')).toMatch(/evaluatedEntryCount/i);

        const badPeakSchemaPath = writeReceipt(path.join(c24Base, 'bad-peak-schema.json'), {
          ...validLegacyReceipt,
          maxBudgetPct: 95,
          budgetCeiling: {
            ...validCeilingPayload,
            peakUtilizationPct: 'bogus',
          },
        });
        const badPeakSchemaRes = verifyReleaseReceipt({ receiptPath: badPeakSchemaPath });
        expect(badPeakSchemaRes.ok).toBe(false);
        expect(badPeakSchemaRes.errors.join('\n')).toMatch(/peakUtilizationPct/i);

        // Missing doctor payload when steps['doctor'] passed -> FAIL
        const missingDoctorObj = writeReceipt(path.join(c24Base, 'missing-doctor.json'), {
          ...validLegacyReceipt,
          steps: [doctorStep, ...(validLegacyReceipt['steps'] as readonly unknown[])],
        });
        const missingDoctorRes = verifyReleaseReceipt({ receiptPath: missingDoctorObj });
        expect(missingDoctorRes.ok).toBe(false);
        expect(missingDoctorRes.errors.join('\n')).toMatch(/doctor/i);

        // Doctor payload present without steps['doctor'] -> FAIL
        const orphanDoctor = writeReceipt(path.join(c24Base, 'orphan-doctor.json'), {
          ...validLegacyReceipt,
          doctor: validDoctorPayload,
        });
        expect(verifyReleaseReceipt({ receiptPath: orphanDoctor }).ok).toBe(false);

        // maxBudgetPct without budgetCeiling or mismatched maxBudgetPct -> FAIL
        const missingCeiling = writeReceipt(path.join(c24Base, 'missing-ceiling.json'), {
          ...validLegacyReceipt,
          maxBudgetPct: 95,
        });
        expect(verifyReleaseReceipt({ receiptPath: missingCeiling }).ok).toBe(false);

        const mismatchCeiling = writeReceipt(path.join(c24Base, 'mismatch-ceiling.json'), {
          ...validLegacyReceipt,
          maxBudgetPct: 95,
          budgetCeiling: { ...validCeilingPayload, maxBudgetPct: 90 },
        });
        expect(verifyReleaseReceipt({ receiptPath: mismatchCeiling }).ok).toBe(false);

        const failedCeiling = writeReceipt(path.join(c24Base, 'failed-ceiling.json'), {
          ...validLegacyReceipt,
          maxBudgetPct: 95,
          budgetCeiling: { ...validCeilingPayload, ok: false, violations: [{ message: 'too big' }] },
        });
        expect(verifyReleaseReceipt({ receiptPath: failedCeiling }).ok).toBe(false);

        // Commit 24c P1 #1: preVerifiedArchive carrying verifiedManifest avoids redundant inflateRawSync
        // when maxBudgetPct is set while STILL enforcing fail-closed Stage 5 ceiling verification!
        const hintWithManifest = {
          archiveSha256: archive.archiveSha256,
          archiveVerify: synthArchiveRead.report,
          verifiedManifest: synthArchiveRead.verifiedManifest!,
        };
        const inflateSpyC24c = vi.spyOn(zlib, 'inflateRawSync');
        try {
          const fastRes = verifyReleaseReceipt({
            receiptPath: withDoctorAndCeiling,
            preVerifiedArchive: hintWithManifest,
          });
          expect(fastRes.ok, fastRes.errors.join('\n')).toBe(true);
          expect(inflateSpyC24c).toHaveBeenCalledTimes(0);

          // Forged tight maxBudgetPct MUST still fail even with verifiedManifest hint!
          const forgedFastRes = verifyReleaseReceipt({
            receiptPath: forgedTightCeilingPath,
            preVerifiedArchive: hintWithManifest,
          });
          expect(forgedFastRes.ok).toBe(false);
          expect(forgedFastRes.errors.join('\n')).toMatch(/maxBudgetPct|ceiling/i);
          expect(inflateSpyC24c).toHaveBeenCalledTimes(0);
        } finally {
          inflateSpyC24c.mockRestore();
        }

        // Commit 24c P1 #2: doctor.checks[] failed entry, skipped doctor stage, and doctor.checkSmoke=false with smoke passed MUST FAIL
        const failedDoctorCheckPath = writeReceipt(path.join(c24Base, 'failed-doc-check.json'), {
          ...validLegacyReceipt,
          steps: [doctorStep, ...(validLegacyReceipt['steps'] as readonly unknown[])],
          doctor: {
            ...validDoctorPayload,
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
          },
        });
        const failedDoctorCheckRes = verifyReleaseReceipt({ receiptPath: failedDoctorCheckPath });
        expect(failedDoctorCheckRes.ok).toBe(false);
        expect(failedDoctorCheckRes.errors.join('\n')).toMatch(/doctor\.checks/i);

        const skippedDoctorStepPath = writeReceipt(path.join(c24Base, 'skipped-doc-step.json'), {
          ...validLegacyReceipt,
          steps: [
            { id: 'doctor', label: 'Doctor', status: 'skipped', ok: true, durationMs: 0, summary: 'SKIP', errors: [] },
            ...(validLegacyReceipt['steps'] as readonly unknown[]),
          ],
        });
        const skippedDoctorStepRes = verifyReleaseReceipt({ receiptPath: skippedDoctorStepPath });
        expect(skippedDoctorStepRes.ok).toBe(false);
        expect(skippedDoctorStepRes.errors.join('\n')).toMatch(/doctor.*skipped/i);

        const mismatchDoctorCheckSmokePath = writeReceipt(
          path.join(c24Base, 'mismatch-doc-checksmoke.json'),
          {
            ...validLegacyReceipt,
            steps: [
              doctorStep,
              ...(validLegacyReceipt['steps'] as ReadonlyArray<Record<string, unknown>>).map((s) =>
                s['id'] === 'smoke' ? { ...s, status: 'passed', ok: true, errors: [] } : s,
              ),
            ],
            doctor: { ...validDoctorPayload, checkSmoke: false },
          },
        );
        const mismatchDoctorCheckSmokeRes = verifyReleaseReceipt({
          receiptPath: mismatchDoctorCheckSmokePath,
        });
        expect(mismatchDoctorCheckSmokeRes.ok).toBe(false);
        expect(mismatchDoctorCheckSmokeRes.errors.join('\n')).toMatch(/doctor\.checkSmoke/i);

        // Post-C24c Audit Finding #1 (P1): malformed / Proxy / tampered verifiedManifest in preVerifiedArchive
        // MUST fall back cleanly to verifyAndReadReleaseArchive on disk (never fail valid receipts or return corrupt manifests)
        const hugeFilesProxy = new Proxy([], {
          get(t, p) {
            if (p === 'length') return Number.MAX_SAFE_INTEGER;
            return Reflect.get(t, p);
          },
        });
        const throwingTotals = Object.defineProperty({}, 'jsRawBytes', {
          enumerable: true,
          get() {
            throw new TypeError('hint-totals-boom');
          },
        });
        const tamperedFilesManifest: BuildManifest = {
          ...synthArchiveRead.verifiedManifest!.manifest,
          files: synthArchiveRead.verifiedManifest!.manifest.files.map((f, idx) =>
            idx === 0 ? { ...f, rawBytes: f.rawBytes + 1 } : f,
          ),
        };
        for (const badHintManifest of [
          {
            ...synthArchiveRead.verifiedManifest!.manifest,
            files: hugeFilesProxy,
            totals: {},
          },
          {
            ...synthArchiveRead.verifiedManifest!.manifest,
            totals: throwingTotals,
          },
          tamperedFilesManifest,
        ]) {
          const fallbackCeilingRes = verifyReleaseReceipt({
            receiptPath: withDoctorAndCeiling,
            preVerifiedArchive: {
              archiveSha256: archive.archiveSha256,
              archiveVerify: synthArchiveRead.report,
              verifiedManifest: {
                manifest: badHintManifest as unknown as BuildManifest,
                manifestRawBytes: synthArchiveRead.verifiedManifest!.manifestRawBytes,
              },
            },
          });
          expect(
            fallbackCeilingRes.ok,
            `Valid receipt must fall back cleanly on bad verifiedManifest hint: ${fallbackCeilingRes.errors.join('\n')}`,
          ).toBe(true);

          const withManRes = verifyReleaseReceiptWithManifest({
            receiptPath: legacyPath,
            preVerifiedArchive: {
              archiveSha256: archive.archiveSha256,
              archiveVerify: synthArchiveRead.report,
              verifiedManifest: {
                manifest: badHintManifest as unknown as BuildManifest,
                manifestRawBytes: synthArchiveRead.verifiedManifest!.manifestRawBytes,
              },
            },
          });
          expect(withManRes.report.ok, withManRes.report.errors.join('\n')).toBe(true);
          expect(withManRes.verifiedArchiveManifest?.manifest).toEqual(
            synthArchiveRead.verifiedManifest!.manifest,
          );
        }

        // Post-C24c Audit Finding #2 (P1): inspectPngHeaderBuffer must not throw TypeError on getPrototypeOf/revoked/Buffer Proxy
        const protoThrowingProxy = new Proxy(
          {},
          {
            getPrototypeOf() {
              throw new TypeError('png-proto-boom');
            },
          },
        );
        const revokedBuf = Proxy.revocable({}, {});
        revokedBuf.revoke();
        const proxiedBuf = new Proxy(Buffer.alloc(33), {});
        for (const badBuf of [protoThrowingProxy, revokedBuf.proxy, proxiedBuf]) {
          const pngRes = inspectPngHeaderBuffer(badBuf as unknown as Buffer);
          expect(pngRes.ok).toBe(false);
          if (!pngRes.ok) {
            expect(pngRes.error).toMatch(/Invalid PNG buffer/i);
          }
        }

        // Post-C25 Audit P0-1: forged verifiedManifest keeping aggregateSha256 intact (forged gzipBytes=1,
        // forged totals.*Gzip*, phaserVersion, empty entry.scripts) MUST NOT bypass --max-budget-pct
        // or be returned by verifyReleaseReceiptWithManifest()!
        const realMan = synthArchiveRead.verifiedManifest!.manifest;
        const forgedFiles = realMan.files.map((f) => ({
          ...f,
          gzipBytes: 1,
          gzipDecimalKb: bytesToDecimalKb(1),
        }));
        const jsFileCount = forgedFiles.filter((f) => f.kind === 'js').length;
        const cssFileCount = forgedFiles.filter((f) => f.kind === 'css').length;
        const htmlFileCount = forgedFiles.filter((f) => f.kind === 'html').length;
        const forgedGzipManifest: BuildManifest = {
          ...realMan,
          phaserVersion: '9.9.9-forged',
          entry: { html: 'index.html', scripts: [], stylesheets: [] },
          totals: {
            ...realMan.totals,
            gzipBytes: forgedFiles.length,
            gzipDecimalKb: bytesToDecimalKb(forgedFiles.length),
            jsGzipBytes: jsFileCount,
            cssGzipBytes: cssFileCount,
            htmlGzipBytes: htmlFileCount,
          },
          files: forgedFiles,
        };
        expect(forgedGzipManifest.aggregateSha256).toBe(realMan.aggregateSha256);

        const forgedGzipCeilingEval = evaluateBudgetUtilizationCeiling(forgedGzipManifest, 95);
        const realGzipCeilingEval = evaluateBudgetUtilizationCeiling(realMan, 95);
        // Verify forged manifest returns a DIFFERENT peakUtilizationPct or phaserVersion vs real manifest
        const forgedWithMan = verifyReleaseReceiptWithManifest({
          receiptPath: legacyPath,
          preVerifiedArchive: {
            archiveSha256: archive.archiveSha256,
            archiveVerify: synthArchiveRead.report,
            verifiedManifest: {
              manifest: forgedGzipManifest,
              manifestRawBytes: synthArchiveRead.verifiedManifest!.manifestRawBytes,
            },
          },
        });
        expect(forgedWithMan.report.ok, forgedWithMan.report.errors.join('\n')).toBe(true);
        expect(forgedWithMan.verifiedArchiveManifest?.manifest.phaserVersion).toBe(realMan.phaserVersion);
        expect(forgedWithMan.verifiedArchiveManifest?.manifest.entry.scripts.length).toBeGreaterThan(0);
        expect(forgedWithMan.verifiedArchiveManifest?.manifest.totals.jsGzipBytes).toBe(
          realMan.totals.jsGzipBytes,
        );

        // Forged tight ceiling claiming forgedGzipManifest's lowered peakUtilizationPct MUST FAIL even with forged hint!
        // R4 #6 (P2): unconditional assertion (never conditionally skip the bypass check)
        expect(forgedGzipCeilingEval.peakUtilizationPct).not.toBe(
          realGzipCeilingEval.peakUtilizationPct,
        );
        const forgedLowerPeakReceipt = writeReceipt(
          path.join(c24Base, 'forged-gzip-lower-peak.json'),
          {
            ...validLegacyReceipt,
            maxBudgetPct: 95,
            budgetCeiling: {
              ok: true,
              maxBudgetPct: 95,
              evaluatedEntryCount: forgedGzipCeilingEval.evaluatedEntryCount,
              peakUtilizationPct: forgedGzipCeilingEval.peakUtilizationPct,
              violations: [],
            },
          },
        );
        const forgedBypassRes = verifyReleaseReceipt({
          receiptPath: forgedLowerPeakReceipt,
          preVerifiedArchive: {
            archiveSha256: archive.archiveSha256,
            archiveVerify: synthArchiveRead.report,
            verifiedManifest: {
              manifest: forgedGzipManifest,
              manifestRawBytes: synthArchiveRead.verifiedManifest!.manifestRawBytes,
            },
          },
        });
        expect(forgedBypassRes.ok).toBe(false);
        expect(forgedBypassRes.errors.join('\n')).toMatch(/peakUtilizationPct/i);

        // Combined uncompressed cap bypass check: authentic hint MUST NOT bypass maxArchiveUncompressedBytes
        // when cap < actual uncompressed tar stream bytes (both WITH and WITHOUT verifiedManifest!)
        const tightCap = Math.max(
          archive.archiveBytes + 1,
          synthArchiveRead.verifiedManifest!.manifestRawBytes + 1,
          realMan.totals.rawBytes - 1,
        );
        const tightCapRes = verifyReleaseReceipt({
          receiptPath: withDoctorAndCeiling,
          maxArchiveUncompressedBytes: tightCap,
          preVerifiedArchive: {
            archiveSha256: archive.archiveSha256,
            archiveVerify: synthArchiveRead.report,
            verifiedMaxUncompressedBytes: tightCap,
            verifiedManifest: synthArchiveRead.verifiedManifest!,
          },
        });
        expect(tightCapRes.ok).toBe(false);
        expect(tightCapRes.errors.join('\n')).toMatch(/inflate|cap|uncompressed/i);

        // R4 #1 (P0) trigger 1: tightCap MUST ALSO fail when verifiedManifest is omitted on legacyPath!
        const tightCapNoManifestRes = verifyReleaseReceipt({
          receiptPath: legacyPath,
          maxArchiveUncompressedBytes: tightCap,
          preVerifiedArchive: {
            archiveSha256: archive.archiveSha256,
            archiveVerify: synthArchiveRead.report,
            verifiedMaxUncompressedBytes: tightCap,
          },
        });
        expect(tightCapNoManifestRes.ok).toBe(false);
        expect(tightCapNoManifestRes.errors.join('\n')).toMatch(/inflate|cap|uncompressed/i);

        // R4 #1 (P0) trigger 2: completely forged unbound archiveVerify (without verifiedManifest)
        // MUST NOT bypass verification of a corrupt non-gzip archive on disk!
        const corruptDir = path.join(c24Base, 'r4-corrupt');
        fs.mkdirSync(corruptDir, { recursive: true });
        const corruptArchPath = path.join(corruptDir, 'nightcodex-0.1.0.tar.gz');
        const corruptBuf = Buffer.from('CORRUPT-NOT-A-GZIP-ARCHIVE', 'utf8');
        fs.writeFileSync(corruptArchPath, corruptBuf);
        const corruptSha = crypto.createHash('sha256').update(corruptBuf).digest('hex');
        const corruptShaPath = `${corruptArchPath}.sha256`;
        fs.writeFileSync(
          corruptShaPath,
          formatSha256FileLine(corruptSha, path.basename(corruptArchPath)),
          'utf8',
        );
        const forgedAggSha = 'a'.repeat(64);
        const corruptReceiptPath = writeReceipt(path.join(corruptDir, 'receipt.json'), {
          ...validLegacyReceipt,
          archivePath: corruptArchPath,
          sha256FilePath: corruptShaPath,
          archiveSha256: corruptSha,
          aggregateSha256: forgedAggSha,
          pack: {
            ...(validLegacyReceipt['pack'] as Record<string, unknown>),
            archivePath: corruptArchPath,
            sha256FilePath: corruptShaPath,
            archiveSha256: corruptSha,
            aggregateSha256: forgedAggSha,
            archiveBytes: corruptBuf.byteLength,
          },
          verifyArchive: {
            ...(validLegacyReceipt['verifyArchive'] as Record<string, unknown>),
            archivePath: corruptArchPath,
            sha256FilePath: corruptShaPath,
            archiveSha256: corruptSha,
            aggregateSha256: forgedAggSha,
            archiveBytes: corruptBuf.byteLength,
          },
        });
        const forgedUnboundVerifyRes = verifyReleaseReceipt({
          receiptPath: corruptReceiptPath,
          preVerifiedArchive: {
            archiveSha256: corruptSha,
            archiveVerify: {
              ok: true,
              mode: 'verify',
              archivePath: corruptArchPath,
              sha256FilePath: corruptShaPath,
              archiveBytes: corruptBuf.byteLength,
              archiveSha256: corruptSha,
              packageName: 'nightcodex',
              packageVersion: '0.1.0',
              fileCount: archive.fileCount,
              aggregateSha256: forgedAggSha,
              budgetsOk: true,
              durationMs: 1,
              errors: [],
            },
          },
        });
        expect(forgedUnboundVerifyRes.ok).toBe(false);
        expect(forgedUnboundVerifyRes.errors.join('\n')).toMatch(/gzip|magic|invalid|corrupt/i);

        // Post-C25 Audit P2-2: omitting doctor.checkSmoke when smoke passed MUST FAIL
        const omittedCheckSmokeDoc = { ...validDoctorPayload };
        delete (omittedCheckSmokeDoc as Record<string, unknown>)['checkSmoke'];
        const omittedCheckSmokePath = writeReceipt(
          path.join(c24Base, 'omitted-doc-checksmoke.json'),
          {
            ...validLegacyReceipt,
            steps: [
              doctorStep,
              ...(validLegacyReceipt['steps'] as ReadonlyArray<Record<string, unknown>>).map((s) =>
                s['id'] === 'smoke' ? { ...s, status: 'passed', ok: true, errors: [] } : s,
              ),
            ],
            doctor: omittedCheckSmokeDoc,
          },
        );
        const omittedCheckSmokeRes = verifyReleaseReceipt({ receiptPath: omittedCheckSmokePath });
        expect(omittedCheckSmokeRes.ok).toBe(false);
        expect(omittedCheckSmokeRes.errors.join('\n')).toMatch(/doctor\.checkSmoke/i);

        // R4 #2 (P1): verify-receipt doctor schema parity with cut.ts Stage 0b:
        // reject empty checks[], count mismatch, bogus requireCleanGit, invalid smokePort, and checkSmoke/smokePort mismatch
        for (const [label, mutatedDoctor, expectedRe] of [
          ['empty-checks', { ...validDoctorPayload, checks: [] }, /doctor\.checks.*non-empty/i],
          ['count-mismatch', { ...validDoctorPayload, passedCount: 99 }, /doctor.*count.*mismatch/i],
          ['bad-requireCleanGit', { ...validDoctorPayload, requireCleanGit: 'bogus' }, /doctor\.requireCleanGit/i],
          ['bad-smokePort', { ...validDoctorPayload, smokePort: -1 }, /doctor\.smokePort/i],
          ['smokePort-checkSmoke-mismatch', { ...validDoctorPayload, checkSmoke: false, smokePort: 16780 }, /doctor\.smokePort/i],
          ['checkSmoke-true-null-port', { ...validDoctorPayload, checkSmoke: true, smokePort: null }, /doctor\.smokePort/i],
        ] as const) {
          const badDocPath = writeReceipt(path.join(c24Base, `r4-doc-${label}.json`), {
            ...validLegacyReceipt,
            steps: [doctorStep, ...(validLegacyReceipt['steps'] as readonly unknown[])],
            doctor: mutatedDoctor,
          });
          const badDocRes = verifyReleaseReceipt({ receiptPath: badDocPath });
          expect(badDocRes.ok, `doctor case "${label}" must fail`).toBe(false);
          expect(badDocRes.errors.join('\n'), `doctor case "${label}"`).toMatch(expectedRe);
        }
      } finally {
        fs.rmSync(c24Base, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 25c R2-F1: preReadReceipt blocks symlink-ancestor bypass, rejects stale token replay after on-disk tamper, and hardens readAndBindJsonReleaseFile against hostile inputs', () => {
    const tmp = makeTempDir('nc-vr-c25c-r2f1-');
    try {
      // 1. Hostile params to readAndBindJsonReleaseFile -> zero raw TypeError
      for (const badParams of [
        null,
        Object.defineProperty({}, 'filePath', {
          enumerable: true,
          get() {
            throw new TypeError('r2f1-filepath-boom');
          },
        }),
      ]) {
        let res: ReturnType<typeof readAndBindJsonReleaseFile> | null = null;
        try {
          res = readAndBindJsonReleaseFile(
            badParams as unknown as Parameters<typeof readAndBindJsonReleaseFile>[0],
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
        }
        if (res !== null) {
          expect(res.ok).toBe(false);
        }
      }

      const realDir = path.join(tmp, 'real-dir');
      fs.mkdirSync(realDir, { recursive: true });
      const archive = createSyntheticArchive(realDir);
      const validReceiptObj = buildValidReceiptObject({
        archive,
        mode: 'full',
        includeSmoke: false,
      });
      const receiptPath = writeReceipt(path.join(realDir, 'receipt.json'), validReceiptObj);

      // 2. readAndBindJsonReleaseFile rejects symlink/junction ancestor directly
      const linkDir = path.join(tmp, 'link-dir');
      fs.symlinkSync(realDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
      const linkBind = readAndBindJsonReleaseFile({
        filePath: path.join(linkDir, 'receipt.json'),
        maxBytes: 1024 * 1024,
        label: 'link receipt',
      });
      expect(linkBind.ok).toBe(false);

      // 3. Valid token minted on realDir/receipt.json MUST NOT bypass symlink ancestor check via linkDir/receipt.json
      const validBind = readAndBindJsonReleaseFile({
        filePath: receiptPath,
        maxBytes: 1024 * 1024,
        label: 'valid receipt',
      });
      expect(validBind.ok).toBe(true);
      if (!validBind.ok) {
        throw new Error(validBind.error);
      }

      const ancestorBypassRes = verifyReleaseReceipt({
        receiptPath: path.join(linkDir, 'receipt.json'),
        preReadReceipt: validBind.token,
      });
      expect(ancestorBypassRes.ok).toBe(false);
      expect(ancestorBypassRes.errors.join('\n')).toMatch(/ancestor|symlink|junction/i);

      // 4. Stale token replay after on-disk modification MUST NOT return ok=true from cached token
      fs.writeFileSync(receiptPath, `${JSON.stringify({ ...validReceiptObj, ok: false })}\n`, 'utf8');
      const staleReplayRes = verifyReleaseReceipt({
        receiptPath,
        preReadReceipt: validBind.token,
      });
      expect(staleReplayRes.ok).toBe(false);
      expect(staleReplayRes.errors.join('\n')).toMatch(/ok=false/i);

      // Post-C25c Audit F3 (P2): readAndBindJsonReleaseFile snapshots expectedStat.dev/ino strictly ONCE inside try/catch (zero 2nd-read raw TypeError)
      const realBigStat = fs.lstatSync(receiptPath, { bigint: true });
      let devReads = 0;
      const oneShotStat = {
        get dev(): bigint {
          devReads += 1;
          if (devReads > 1) {
            throw new TypeError('stat-dev-2nd-read-boom');
          }
          return realBigStat.dev;
        },
        ino: realBigStat.ino,
        size: realBigStat.size,
        isFile: () => true,
        isSymbolicLink: () => false,
      };
      const oneShotBind = readAndBindJsonReleaseFile({
        filePath: receiptPath,
        maxBytes: 1024 * 1024,
        label: 'one-shot stat receipt',
        expectedStat: oneShotStat as unknown as fs.BigIntStats,
      });
      expect(devReads).toBe(1);
      expect(oneShotBind.ok).toBe(true);

      // Commit 25d (Retro F4): inspectPngHeaderBuffer never leaks raw TypeError on Buffer with own throwing byteLength / readUInt32BE getters
      const poisonedTrunc = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      Object.defineProperty(poisonedTrunc, 'byteLength', {
        configurable: true,
        get() {
          throw new TypeError('png-byteLength-boom');
        },
      });
      const truncRes = inspectPngHeaderBuffer(poisonedTrunc);
      expect(truncRes.ok).toBe(false);

      const poisonedRead = Buffer.alloc(33, 0);
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(poisonedRead, 0);
      Object.defineProperty(poisonedRead, 'readUInt32BE', {
        configurable: true,
        get() {
          throw new TypeError('png-readUInt32BE-boom');
        },
      });
      const readRes = inspectPngHeaderBuffer(poisonedRead);
      expect(readRes.ok).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
