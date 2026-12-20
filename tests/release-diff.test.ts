import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_RELEASE_BUDGETS, classifyArtifactKind } from '../tools/release/build';
import type {
  ArtifactFileEntry,
  ArtifactKind,
  BuildManifest,
  ReleaseBudgetConfig,
} from '../tools/release/build';
import {
  RELEASE_NOTES_FILENAME,
  SHA256SUMS_FILENAME,
  bundleReleaseArtifacts,
  verifySha256SumsManifest,
} from '../tools/release/bundle';
import {
  MAX_MANIFEST_FILE_BYTES,
  computeDeltaPct,
  diffReleaseManifests,
  formatDiffHumanReport,
  formatDiffMarkdownReport,
  formatDiffUsage,
  loadManifestFromReleaseInput,
  parseDiffCliArgs,
  runReleaseDiff,
  toDecimalKb,
  validateBuildManifest,
  wantsJsonOutputFromRawArgs,
  type FormatDiffMarkdownOptions,
} from '../tools/release/diff';
import type { ReleaseDiffReport } from '../tools/release/diff';
import {
  buildDeterministicTarGz,
  formatSha256FileLine,
  verifyReleaseArchive,
} from '../tools/release/pack';
import type { TarInputEntry } from '../tools/release/pack';
import {
  auditOriginalityRedline,
  auditReleaseToolsCodeQuality,
  auditSimImportPurity,
} from '../tools/release/preflight';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const DIFF_CLI_PATH = path.join(REPO_ROOT, 'tools', 'release', 'diff.ts');
const TS_LOADER_SPEC = './tools/balance/ts-loader.mjs';

const REQUIRED_CHUNKS = [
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

function sha256Hex(content: Buffer | string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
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

interface SyntheticFileSpec {
  readonly path: string;
  readonly kind: ArtifactKind;
  readonly rawBytes: number;
  readonly gzipBytes: number;
}

function makeManifest(options?: {
  readonly packageName?: string;
  readonly packageVersion?: string;
  readonly hashTag?: string;
  readonly chunkSizes?: Readonly<Record<string, { readonly rawBytes: number; readonly gzipBytes: number }>>;
  readonly omitChunks?: readonly string[];
  readonly cssFile?: { readonly path: string; readonly rawBytes: number; readonly gzipBytes: number } | null;
  readonly htmlSize?: { readonly rawBytes: number; readonly gzipBytes: number };
  readonly extraFiles?: readonly SyntheticFileSpec[];
}): BuildManifest {
  const hashTag = options?.hashTag ?? 'AAA11111';
  const omitted = new Set<string>(options?.omitChunks ?? []);
  const specs: SyntheticFileSpec[] = [];

  for (const chunkName of REQUIRED_CHUNKS) {
    if (omitted.has(chunkName)) {
      continue;
    }
    const override = options?.chunkSizes?.[chunkName];
    const rawBytes = override?.rawBytes ?? (chunkName === 'index' ? 5_000 : 20_000);
    const gzipBytes = override?.gzipBytes ?? (chunkName === 'index' ? 2_000 : 6_000);
    specs.push({
      path: `assets/${chunkName}-${hashTag}.js`,
      kind: 'js',
      rawBytes,
      gzipBytes,
    });
  }

  const cssSpec =
    options?.cssFile === undefined
      ? { path: `assets/index-${hashTag}.css`, rawBytes: 12_000, gzipBytes: 3_000 }
      : options.cssFile;
  if (cssSpec !== null) {
    specs.push({
      path: cssSpec.path,
      kind: 'css',
      rawBytes: cssSpec.rawBytes,
      gzipBytes: cssSpec.gzipBytes,
    });
  }

  specs.push({
    path: 'index.html',
    kind: 'html',
    rawBytes: options?.htmlSize?.rawBytes ?? 800,
    gzipBytes: options?.htmlSize?.gzipBytes ?? 400,
  });
  specs.push({
    path: '.vite/manifest.json',
    kind: 'manifest',
    rawBytes: 1_500,
    gzipBytes: 500,
  });
  specs.push({
    path: '.vite/license.md',
    kind: 'license',
    rawBytes: 2_000,
    gzipBytes: 900,
  });

  for (const extra of options?.extraFiles ?? []) {
    specs.push(extra);
  }

  specs.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  let totalRaw = 0;
  let totalGzip = 0;
  let jsRaw = 0;
  let jsGzip = 0;
  let cssRaw = 0;
  let cssGzip = 0;
  let htmlRaw = 0;
  let htmlGzip = 0;

  const files: ArtifactFileEntry[] = [];
  const aggregateLines: string[] = [];

  for (const spec of specs) {
    const fileSha = sha256Hex(`${spec.path}:${spec.rawBytes}:${spec.gzipBytes}`);
    totalRaw += spec.rawBytes;
    totalGzip += spec.gzipBytes;
    if (spec.kind === 'js') {
      jsRaw += spec.rawBytes;
      jsGzip += spec.gzipBytes;
    } else if (spec.kind === 'css') {
      cssRaw += spec.rawBytes;
      cssGzip += spec.gzipBytes;
    } else if (spec.kind === 'html') {
      htmlRaw += spec.rawBytes;
      htmlGzip += spec.gzipBytes;
    }

    files.push({
      path: spec.path,
      kind: spec.kind,
      rawBytes: spec.rawBytes,
      decimalKb: toDecimalKb(spec.rawBytes),
      gzipBytes: spec.gzipBytes,
      gzipDecimalKb: toDecimalKb(spec.gzipBytes),
      sha256: fileSha,
    });
    aggregateLines.push(`${spec.path}\0${spec.rawBytes}\0${fileSha}\n`);
  }

  return {
    schemaVersion: 1,
    packageName: options?.packageName ?? 'nightcodex',
    packageVersion: options?.packageVersion ?? '0.1.0',
    base: './',
    phaserVersion: '3.90.0',
    viteVersion: '8.4.0',
    entry: {
      html: 'index.html',
      scripts: [`./assets/index-${hashTag}.js`],
      stylesheets: cssSpec !== null ? [`./${cssSpec.path}`] : [],
    },
    totals: {
      fileCount: files.length,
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
    files,
    aggregateSha256: sha256Hex(aggregateLines.join('')),
  };
}

interface SyntheticReleaseBundle {
  readonly manifest: BuildManifest;
  readonly entries: readonly TarInputEntry[];
}

function buildPayloadOfExactSize(seedLabel: string, rawBytes: number): Buffer {
  const header = `/* ${seedLabel} */\n`;
  if (rawBytes <= header.length) {
    return Buffer.from(header.slice(0, rawBytes), 'utf8');
  }
  const buf = Buffer.alloc(rawBytes, 0x20);
  buf.write(header, 0, 'utf8');
  // Mix deterministic pseudo-random bytes using sha256 blocks so gzip compression ratio is realistic & repeatable
  let offset = header.length;
  let blockIdx = 0;
  while (offset < rawBytes) {
    const digestHex = crypto
      .createHash('sha256')
      .update(`${seedLabel}:${blockIdx}`)
      .digest('hex');
    const chunk = Buffer.from(digestHex, 'ascii');
    const copyLen = Math.min(chunk.byteLength, rawBytes - offset);
    chunk.copy(buf, offset, 0, copyLen);
    offset += copyLen;
    blockIdx += 1;
  }
  return buf;
}

function makeConsistentReleaseBundle(options?: {
  readonly packageName?: string;
  readonly packageVersion?: string;
  readonly hashTag?: string;
  readonly chunkRawBytes?: Readonly<Record<string, number>>;
  readonly omitChunks?: readonly string[];
  readonly cssFile?: { readonly path: string; readonly rawBytes: number } | null;
  readonly htmlRawBytes?: number;
  readonly extraEntries?: readonly TarInputEntry[];
}): SyntheticReleaseBundle {
  const hashTag = options?.hashTag ?? 'AAA11111';
  const omitted = new Set<string>(options?.omitChunks ?? []);
  const fileMap = new Map<string, Buffer>();

  for (const chunkName of REQUIRED_CHUNKS) {
    if (omitted.has(chunkName)) {
      continue;
    }
    const rawBytes = options?.chunkRawBytes?.[chunkName] ?? (chunkName === 'index' ? 5_000 : 20_000);
    const filePath = `assets/${chunkName}-${hashTag}.js`;
    fileMap.set(filePath, buildPayloadOfExactSize(filePath, rawBytes));
  }

  const cssSpec =
    options?.cssFile === undefined
      ? { path: `assets/index-${hashTag}.css`, rawBytes: 4_000 }
      : options.cssFile;
  if (cssSpec !== null) {
    fileMap.set(cssSpec.path, buildPayloadOfExactSize(cssSpec.path, cssSpec.rawBytes));
  }

  fileMap.set('index.html', buildPayloadOfExactSize('index.html', options?.htmlRawBytes ?? 400));
  fileMap.set('.vite/manifest.json', Buffer.from('{"index.html":{"isEntry":true}}\n', 'utf8'));
  fileMap.set('.vite/license.md', Buffer.from('# Licenses\nPhaser MIT\n', 'utf8'));

  for (const extra of options?.extraEntries ?? []) {
    fileMap.set(extra.path, extra.content);
  }

  const sortedPaths = Array.from(fileMap.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let totalRaw = 0;
  let totalGzip = 0;
  let jsRaw = 0;
  let jsGzip = 0;
  let cssRaw = 0;
  let cssGzip = 0;
  let htmlRaw = 0;
  let htmlGzip = 0;

  const files: ArtifactFileEntry[] = [];
  const aggregateLines: string[] = [];
  const entries: TarInputEntry[] = [];

  for (const filePath of sortedPaths) {
    const content = fileMap.get(filePath)!;
    const kind = classifyArtifactKind(filePath);
    const rawBytes = content.byteLength;
    const gzipBytes = zlib.gzipSync(content, { level: 9 }).byteLength;
    const fileSha = sha256Hex(content);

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

    files.push({
      path: filePath,
      kind,
      rawBytes,
      decimalKb: toDecimalKb(rawBytes),
      gzipBytes,
      gzipDecimalKb: toDecimalKb(gzipBytes),
      sha256: fileSha,
    });
    aggregateLines.push(`${filePath}\0${rawBytes}\0${fileSha}\n`);
    entries.push({ path: filePath, content });
  }

  const manifest: BuildManifest = {
    schemaVersion: 1,
    packageName: options?.packageName ?? 'nightcodex',
    packageVersion: options?.packageVersion ?? '0.1.0',
    base: './',
    phaserVersion: '3.90.0',
    viteVersion: '8.4.0',
    entry: {
      html: 'index.html',
      scripts: [`./assets/index-${hashTag}.js`],
      stylesheets: cssSpec !== null ? [`./${cssSpec.path}`] : [],
    },
    totals: {
      fileCount: files.length,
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
    files,
    aggregateSha256: sha256Hex(aggregateLines.join('')),
  };

  entries.push({
    path: 'build-manifest.json',
    content: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
  });
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return { manifest, entries };
}

function writeReleaseEntriesToDir(dir: string, entries: readonly TarInputEntry[]): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const entry of entries) {
    const target = path.join(dir, ...entry.path.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.content);
  }
}

function makeArchiveFromBundle(
  bundle: SyntheticReleaseBundle,
  extraEntries?: readonly TarInputEntry[],
): Buffer {
  return buildDeterministicTarGz([...bundle.entries, ...(extraEntries ?? [])]);
}

describe('loadManifestFromReleaseInput & schema validation', () => {
  it('loads valid manifests from regular JSON file, dist directory, and deterministic .tar.gz archive', () => {
    const tmpRoot = makeTempDir('nightcodex-diff-inputs-');
    try {
      const baseBundle = makeConsistentReleaseBundle({ packageVersion: '0.1.0', hashTag: 'AAA11111' });
      const headBundle = makeConsistentReleaseBundle({
        packageVersion: '0.2.0',
        hashTag: 'BBB22222',
        chunkRawBytes: {
          'sim-core': 25_000,
        },
      });
      const baseManifest = baseBundle.manifest;
      const headManifest = headBundle.manifest;
      const expectedJsRawDelta = headManifest.totals.jsRawBytes - baseManifest.totals.jsRawBytes;
      const expectedJsGzipDelta = headManifest.totals.jsGzipBytes - baseManifest.totals.jsGzipBytes;

      const jsonPath = path.join(tmpRoot, 'baseline-manifest.json');
      fs.writeFileSync(jsonPath, `${JSON.stringify(baseManifest, null, 2)}\n`, 'utf8');

      const distDir = path.join(tmpRoot, 'dist-head');
      writeReleaseEntriesToDir(distDir, headBundle.entries);

      const archivePath = path.join(tmpRoot, 'nightcodex-0.2.0.tar.gz');
      fs.writeFileSync(archivePath, makeArchiveFromBundle(headBundle));

      const upperArchivePath = path.join(tmpRoot, 'NIGHTCODEX-0.2.0.TAR.GZ');
      fs.writeFileSync(upperArchivePath, makeArchiveFromBundle(headBundle));

      const loadedJson = loadManifestFromReleaseInput(jsonPath);
      expect(loadedJson.inputKind).toBe('manifest-file');
      expect(loadedJson.manifest).toEqual(baseManifest);

      const loadedDir = loadManifestFromReleaseInput(distDir);
      expect(loadedDir.inputKind).toBe('dist-dir');
      expect(loadedDir.manifest).toEqual(headManifest);

      const loadedTar = loadManifestFromReleaseInput(archivePath);
      expect(loadedTar.inputKind).toBe('tar-gz');
      expect(loadedTar.manifest).toEqual(headManifest);

      const loadedUpperTar = loadManifestFromReleaseInput(upperArchivePath);
      expect(loadedUpperTar.inputKind).toBe('tar-gz');
      expect(loadedUpperTar.manifest).toEqual(headManifest);

      // Cross-format diffs produce identical chunk & totals diffs
      const diffJsonVsDir = runReleaseDiff({ basePath: jsonPath, headPath: distDir });
      const diffJsonVsTar = runReleaseDiff({ basePath: jsonPath, headPath: archivePath });
      expect(diffJsonVsDir.ok).toBe(true);
      expect(diffJsonVsDir.base.inputKind).toBe('manifest-file');
      expect(diffJsonVsDir.head.inputKind).toBe('dist-dir');
      expect(diffJsonVsTar.head.inputKind).toBe('tar-gz');
      expect(diffJsonVsDir.chunkDiffs).toEqual(diffJsonVsTar.chunkDiffs);
      expect(diffJsonVsDir.totalsDiff).toEqual(diffJsonVsTar.totalsDiff);
      expect(diffJsonVsDir.totalsDiff.jsRawBytes.deltaBytes).toBe(expectedJsRawDelta);
      expect(diffJsonVsDir.totalsDiff.jsGzipBytes.deltaBytes).toBe(expectedJsGzipDelta);

      // runReleaseDiff without headPath defaults to <repoRoot>/dist
      const fakeRepo = path.join(tmpRoot, 'fake-repo');
      const fakeDist = path.join(fakeRepo, 'dist');
      writeReleaseEntriesToDir(fakeDist, headBundle.entries);
      const defaultHeadDiff = runReleaseDiff({ basePath: jsonPath }, fakeRepo);
      expect(defaultHeadDiff.ok).toBe(true);
      expect(defaultHeadDiff.head.inputKind).toBe('dist-dir');
      expect(defaultHeadDiff.head.inputPath).toBe(path.resolve(fakeDist));
      expect(defaultHeadDiff.totalsDiff).toEqual(diffJsonVsDir.totalsDiff);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('rejects missing paths, missing build-manifest.json, corrupt/tampered archives, stale dist, zip-bombs, oversized/invalid options, and symlinks', () => {
    const tmpRoot = makeTempDir('nightcodex-diff-guards-');
    try {
      const validBundle = makeConsistentReleaseBundle();
      const validManifest = validBundle.manifest;
      const validJsonPath = path.join(tmpRoot, 'valid.json');
      fs.writeFileSync(validJsonPath, JSON.stringify(validManifest), 'utf8');

      // Missing path & empty path & NUL byte & invalid maxManifestBytes / maxArchiveBytes
      expect(() => loadManifestFromReleaseInput(path.join(tmpRoot, 'does-not-exist.json'))).toThrow(
        /does not exist/i,
      );
      expect(() => loadManifestFromReleaseInput('')).toThrow(/non-empty valid path/i);
      expect(() => loadManifestFromReleaseInput('bad\0path.json')).toThrow(/non-empty valid path/i);
      for (const badLimit of [0, -1, Number.NaN, 1.5]) {
        expect(() => loadManifestFromReleaseInput(validJsonPath, { maxManifestBytes: badLimit })).toThrow(
          /maxManifestBytes/i,
        );
        expect(() => loadManifestFromReleaseInput(validJsonPath, { maxArchiveBytes: badLimit })).toThrow(
          /maxArchiveBytes/i,
        );
      }

      // Empty directory without build-manifest.json
      const emptyDir = path.join(tmpRoot, 'empty-dist');
      fs.mkdirSync(emptyDir, { recursive: true });
      expect(() => loadManifestFromReleaseInput(emptyDir)).toThrow(/missing required "build-manifest\.json"/i);

      // Archive without build-manifest.json
      const noManifestTar = path.join(tmpRoot, 'no-manifest.tar.gz');
      fs.writeFileSync(
        noManifestTar,
        buildDeterministicTarGz([{ path: 'index.html', content: Buffer.from('<html></html>', 'utf8') }]),
      );
      expect(() => loadManifestFromReleaseInput(noManifestTar)).toThrow(
        /missing required "build-manifest\.json"/i,
      );

      // Corrupt .tar.gz
      const corruptTar = path.join(tmpRoot, 'corrupt.tar.gz');
      fs.writeFileSync(corruptTar, Buffer.from('not-a-gzip-stream', 'utf8'));
      expect(() => loadManifestFromReleaseInput(corruptTar)).toThrow(/not a valid gzip stream/i);

      // Empty 0-byte manifest JSON
      const emptyJson = path.join(tmpRoot, 'empty.json');
      fs.writeFileSync(emptyJson, '', 'utf8');
      expect(() => loadManifestFromReleaseInput(emptyJson)).toThrow(/outside allowed bounds/i);

      // Oversized manifest JSON exceeding default 4 MiB cap
      const oversizedJson = path.join(tmpRoot, 'oversized.json');
      fs.writeFileSync(oversizedJson, Buffer.alloc(MAX_MANIFEST_FILE_BYTES + 1, 0x20));
      expect(() => loadManifestFromReleaseInput(oversizedJson)).toThrow(/outside allowed bounds/i);

      // Oversized manifest inside dist dir (custom cap)
      const cappedDir = path.join(tmpRoot, 'capped-dist');
      writeReleaseEntriesToDir(cappedDir, validBundle.entries);
      expect(() => loadManifestFromReleaseInput(cappedDir, { maxManifestBytes: 64 })).toThrow(
        /outside allowed bounds/i,
      );

      // Oversized archive (custom maxArchiveBytes cap) & oversized archived manifest (custom maxManifestBytes cap)
      const validTar = path.join(tmpRoot, 'valid.tar.gz');
      fs.writeFileSync(validTar, makeArchiveFromBundle(validBundle));
      expect(() => loadManifestFromReleaseInput(validTar, { maxArchiveBytes: 32 })).toThrow(
        /outside allowed bounds/i,
      );
      expect(() => loadManifestFromReleaseInput(validTar, { maxManifestBytes: 64 })).toThrow(
        /outside allowed bounds/i,
      );

      // Zip-bomb test: compressed .tar.gz is tiny (<2 KiB), but inflated tar exceeds maxArchiveBytes (16 KiB)
      const zipBombTar = path.join(tmpRoot, 'zipbomb.tar.gz');
      const zipBombGz = buildDeterministicTarGz([
        { path: 'assets/bomb.txt', content: Buffer.alloc(256 * 1024, 0x41) },
        { path: 'build-manifest.json', content: Buffer.from(JSON.stringify(validManifest), 'utf8') },
      ]);
      expect(zipBombGz.byteLength).toBeLessThan(16 * 1024);
      fs.writeFileSync(zipBombTar, zipBombGz);
      expect(() => loadManifestFromReleaseInput(zipBombTar, { maxArchiveBytes: 16 * 1024 })).toThrow(
        /exceeds|limit|cap/i,
      );

      // R1 P1 #2: tampered .tar.gz (forged smaller manifest vs bloated payload or untracked file) must FAIL
      const tamperedTar = path.join(tmpRoot, 'tampered.tar.gz');
      fs.writeFileSync(
        tamperedTar,
        makeArchiveFromBundle(validBundle, [
          { path: 'assets/hidden-bloat-BBB22222.js', content: Buffer.alloc(10_000, 0x61) },
        ]),
      );
      expect(() => loadManifestFromReleaseInput(tamperedTar)).toThrow(/untracked file/i);

      const forgedPayloadTar = path.join(tmpRoot, 'forged-payload.tar.gz');
      const mutatedEntries = validBundle.entries.map((e) =>
        e.path.startsWith('assets/sim-core-')
          ? { path: e.path, content: Buffer.alloc(e.content.byteLength + 1000, 0x78) }
          : e,
      );
      fs.writeFileSync(forgedPayloadTar, buildDeterministicTarGz(mutatedEntries));
      expect(() => loadManifestFromReleaseInput(forgedPayloadTar)).toThrow(/raw byte size mismatch/i);

      // R1 P1 #2: stale dist/ (modified file, untracked file, missing file, mis-cased BUILD-MANIFEST.JSON, inner symlink)
      const staleDist = path.join(tmpRoot, 'stale-dist');
      writeReleaseEntriesToDir(staleDist, validBundle.entries);
      fs.writeFileSync(path.join(staleDist, 'assets', 'untracked.js'), 'export const x = 1;\n', 'utf8');
      expect(() => loadManifestFromReleaseInput(staleDist)).toThrow(/untracked file/i);
      fs.rmSync(path.join(staleDist, 'assets', 'untracked.js'));

      const simFile = validBundle.entries.find((e) => e.path.startsWith('assets/sim-core-'))!;
      const simDiskPath = path.join(staleDist, ...simFile.path.split('/'));
      const origSimBuf = fs.readFileSync(simDiskPath);
      fs.writeFileSync(simDiskPath, Buffer.alloc(origSimBuf.byteLength, 0x7a)); // same size, different sha256!
      expect(() => loadManifestFromReleaseInput(staleDist)).toThrow(/SHA-256 mismatch/i);
      fs.writeFileSync(simDiskPath, origSimBuf);

      // R2 P2 #3: missing declared payload file must fail
      fs.rmSync(simDiskPath);
      expect(() => loadManifestFromReleaseInput(staleDist)).toThrow(/missing from payload/i);
      fs.writeFileSync(simDiskPath, origSimBuf);

      // R2 P2 #3: dist-dir cumulative payload cap (maxArchiveBytes) must fail before reading huge trees
      expect(() => loadManifestFromReleaseInput(cappedDir, { maxArchiveBytes: 1024 })).toThrow(
        /exceeds safety cap/i,
      );

      // R2 P2 #3: forged gzipBytes inside dist/ (valid rawBytes, sha256 & aggregateSha256, consistent totals) must fail
      const forgedGzipDist = path.join(tmpRoot, 'forged-gzip-dist');
      const forgedGzipFiles = validBundle.manifest.files.map((f) =>
        f.path === simFile.path
          ? { ...f, gzipBytes: Math.max(1, f.gzipBytes - 10), gzipDecimalKb: toDecimalKb(Math.max(1, f.gzipBytes - 10)) }
          : f,
      );
      const forgedGzipTotal = forgedGzipFiles.reduce((acc, f) => acc + f.gzipBytes, 0);
      const forgedJsGzipTotal = forgedGzipFiles
        .filter((f) => f.kind === 'js')
        .reduce((acc, f) => acc + f.gzipBytes, 0);
      const forgedGzipManifest: BuildManifest = {
        ...validBundle.manifest,
        files: forgedGzipFiles,
        totals: {
          ...validBundle.manifest.totals,
          gzipBytes: forgedGzipTotal,
          gzipDecimalKb: toDecimalKb(forgedGzipTotal),
          jsGzipBytes: forgedJsGzipTotal,
        },
      };
      writeReleaseEntriesToDir(
        forgedGzipDist,
        validBundle.entries.map((e) =>
          e.path === 'build-manifest.json'
            ? { path: 'build-manifest.json', content: Buffer.from(JSON.stringify(forgedGzipManifest), 'utf8') }
            : e,
        ),
      );
      expect(() => loadManifestFromReleaseInput(forgedGzipDist)).toThrow(/gzip9 byte size mismatch/i);

      // R2 P2 #3: unsorted files[] inside dist/ (even with matching aggregateSha256) must fail
      const unsortedDist = path.join(tmpRoot, 'unsorted-dist');
      const reversedFiles = [...validBundle.manifest.files].reverse();
      const reversedAgg = sha256Hex(
        reversedFiles.map((f) => `${f.path}\0${f.rawBytes}\0${f.sha256}\n`).join(''),
      );
      const unsortedManifest: BuildManifest = {
        ...validBundle.manifest,
        files: reversedFiles,
        aggregateSha256: reversedAgg,
      };
      writeReleaseEntriesToDir(
        unsortedDist,
        validBundle.entries.map((e) =>
          e.path === 'build-manifest.json'
            ? { path: 'build-manifest.json', content: Buffer.from(JSON.stringify(unsortedManifest), 'utf8') }
            : e,
        ),
      );
      expect(() => loadManifestFromReleaseInput(unsortedDist)).toThrow(/not strictly ASCII-sorted/i);

      // R2 P2 #1: non-canonical ./-prefixed files[].path inside dist/ & .tar.gz must be rejected (matching pack:release --verify)
      const dotSlashDist = path.join(tmpRoot, 'dotslash-dist');
      const simEntryOrig = validBundle.manifest.files.find((f) => f.path === simFile.path)!;
      const otherEntries = validBundle.manifest.files.filter((f) => f.path !== simFile.path);
      const dotSlashFiles = [{ ...simEntryOrig, path: `./${simEntryOrig.path}` }, ...otherEntries];
      const dotSlashAgg = sha256Hex(
        dotSlashFiles.map((f) => `${f.path}\0${f.rawBytes}\0${f.sha256}\n`).join(''),
      );
      const dotSlashManifest: BuildManifest = {
        ...validBundle.manifest,
        files: dotSlashFiles,
        aggregateSha256: dotSlashAgg,
      };
      const dotSlashEntries = validBundle.entries.map((e) =>
        e.path === 'build-manifest.json'
          ? { path: 'build-manifest.json', content: Buffer.from(JSON.stringify(dotSlashManifest), 'utf8') }
          : e,
      );
      writeReleaseEntriesToDir(dotSlashDist, dotSlashEntries);
      expect(() => loadManifestFromReleaseInput(dotSlashDist)).toThrow(/must be canonical without leading/i);
      const dotSlashTar = path.join(tmpRoot, 'dotslash.tar.gz');
      fs.writeFileSync(dotSlashTar, buildDeterministicTarGz(dotSlashEntries));
      expect(() => loadManifestFromReleaseInput(dotSlashTar)).toThrow(/must be canonical without leading/i);

      // Mis-cased BUILD-MANIFEST.JSON inside dist/ must be rejected even on case-insensitive Windows NTFS
      const miscasedDist = path.join(tmpRoot, 'miscased-dist');
      writeReleaseEntriesToDir(
        miscasedDist,
        validBundle.entries.map((e) =>
          e.path === 'build-manifest.json' ? { path: 'BUILD-MANIFEST.JSON', content: e.content } : e,
        ),
      );
      expect(() => loadManifestFromReleaseInput(miscasedDist)).toThrow(/mis-cased|missing required/i);

      // Symlinked dist directory & inner directory symlink (junction on Windows always works without elevation)
      const linkedDir = path.join(tmpRoot, 'linked-dist');
      let dirSymlinkSupported = true;
      try {
        fs.symlinkSync(cappedDir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        dirSymlinkSupported = false;
      }
      expect(dirSymlinkSupported).toBe(true);
      expect(() => loadManifestFromReleaseInput(linkedDir)).toThrow(/symbolic link/i);

      const distWithInnerSym = path.join(tmpRoot, 'dist-inner-sym');
      writeReleaseEntriesToDir(distWithInnerSym, validBundle.entries);
      fs.symlinkSync(
        emptyDir,
        path.join(distWithInnerSym, 'linked-subdir'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      expect(() => loadManifestFromReleaseInput(distWithInnerSym)).toThrow(/Symbolic link is forbidden/i);

      // Symlinked JSON file, symlinked .tar.gz, and symlinked build-manifest.json inside real dir
      const linkedJson = path.join(tmpRoot, 'linked.json');
      let fileSymlinkSupported = true;
      try {
        fs.symlinkSync(validJsonPath, linkedJson, 'file');
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
          fileSymlinkSupported = false;
        } else {
          throw err;
        }
      }
      if (fileSymlinkSupported) {
        expect(() => loadManifestFromReleaseInput(linkedJson)).toThrow(/symbolic link/i);

        const linkedTar = path.join(tmpRoot, 'linked.tar.gz');
        fs.symlinkSync(validTar, linkedTar, 'file');
        expect(() => loadManifestFromReleaseInput(linkedTar)).toThrow(/symbolic link/i);

        const dirWithLinkedManifest = path.join(tmpRoot, 'dir-linked-manifest');
        fs.mkdirSync(dirWithLinkedManifest, { recursive: true });
        fs.symlinkSync(validJsonPath, path.join(dirWithLinkedManifest, 'build-manifest.json'), 'file');
        expect(() => loadManifestFromReleaseInput(dirWithLinkedManifest)).toThrow(/symlinks are forbidden/i);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('strictly validates BuildManifest schema so malformed JSON never crashes or produces NaN', () => {
    const base = makeManifest();

    // Non-object roots
    for (const badRoot of [null, [], 'manifest', 42, true]) {
      expect(() => validateBuildManifest(badRoot)).toThrow(/plain JSON object/i);
    }

    // Wrong schemaVersion
    expect(() => validateBuildManifest({ ...base, schemaVersion: 2 })).toThrow(/schemaVersion/i);
    expect(() => validateBuildManifest({ ...base, schemaVersion: '1' })).toThrow(/schemaVersion/i);

    // Empty packageName / packageVersion
    expect(() => validateBuildManifest({ ...base, packageName: '   ' })).toThrow(/packageName/i);
    expect(() => validateBuildManifest({ ...base, packageVersion: '' })).toThrow(/packageVersion/i);

    // Bad aggregateSha256
    expect(() => validateBuildManifest({ ...base, aggregateSha256: 'XYZ' })).toThrow(/aggregateSha256/i);

    // Bad totals
    expect(() => validateBuildManifest({ ...base, totals: null })).toThrow(/totals/i);
    expect(() =>
      validateBuildManifest({ ...base, totals: { ...base.totals, rawBytes: -1 } }),
    ).toThrow(/totals\.rawBytes/i);
    expect(() =>
      validateBuildManifest({ ...base, totals: { ...base.totals, jsRawBytes: 12.5 } }),
    ).toThrow(/totals\.jsRawBytes/i);
    expect(() =>
      validateBuildManifest({ ...base, totals: { ...base.totals, decimalKb: Number.NaN } }),
    ).toThrow(/totals\.decimalKb/i);
    expect(() =>
      validateBuildManifest({ ...base, totals: { ...base.totals, gzipDecimalKb: Number.POSITIVE_INFINITY } }),
    ).toThrow(/totals\.gzipDecimalKb/i);

    // Bad files[]
    expect(() => validateBuildManifest({ ...base, files: [] })).toThrow(/non-empty files/i);
    expect(() => validateBuildManifest({ ...base, files: ['bad'] })).toThrow(/files\[0\]/i);

    const firstFile = base.files[0]!;
    expect(() =>
      validateBuildManifest({ ...base, files: [{ ...firstFile, path: 'bad\\path.js' }] }),
    ).toThrow(/files\[0\]\.path/i);
    expect(() =>
      validateBuildManifest({ ...base, files: [{ ...firstFile, path: ' assets/index.js ' }] }),
    ).toThrow(/files\[0\]\.path/i);
    expect(() =>
      validateBuildManifest({ ...base, files: [{ ...firstFile, kind: 'wasm' }] }),
    ).toThrow(/files\[0\]\.kind/i);
    expect(() =>
      validateBuildManifest({ ...base, files: [{ ...firstFile, rawBytes: -5 }] }),
    ).toThrow(/files\[0\]\.rawBytes/i);
    expect(() =>
      validateBuildManifest({ ...base, files: [{ ...firstFile, gzipBytes: 1.25 }] }),
    ).toThrow(/files\[0\]\.gzipBytes/i);
    expect(() =>
      validateBuildManifest({ ...base, files: [{ ...firstFile, decimalKb: -0.1 }] }),
    ).toThrow(/files\[0\]\.decimalKb/i);
    expect(() =>
      validateBuildManifest({ ...base, files: [{ ...firstFile, gzipDecimalKb: Number.NaN }] }),
    ).toThrow(/files\[0\]\.gzipDecimalKb/i);
    expect(() =>
      validateBuildManifest({ ...base, files: [{ ...firstFile, sha256: 'A'.repeat(64) }] }),
    ).toThrow(/files\[0\]\.sha256/i);

    // R1 P1 #1: forged totals, forged kind, forged decimalKb/gzipDecimalKb, and forged aggregateSha256 must fail
    expect(() =>
      validateBuildManifest({
        ...base,
        totals: { ...base.totals, jsRawBytes: 1 },
      }),
    ).toThrow(/totals\.jsRawBytes mismatch/i);
    expect(() =>
      validateBuildManifest({
        ...base,
        aggregateSha256: '0'.repeat(64),
      }),
    ).toThrow(/aggregateSha256 mismatch/i);
    const jsIdx = base.files.findIndex((f) => f.kind === 'js');
    const jsEntry = base.files[jsIdx]!;
    expect(() =>
      validateBuildManifest({
        ...base,
        files: base.files.map((f, idx) => (idx === jsIdx ? { ...f, kind: 'other' } : f)),
      }),
    ).toThrow(/kind mismatch/i);
    expect(() =>
      validateBuildManifest({
        ...base,
        files: base.files.map((f, idx) => (idx === jsIdx ? { ...f, decimalKb: 0 } : f)),
      }),
    ).toThrow(/decimalKb mismatch/i);
    expect(() =>
      validateBuildManifest({
        ...base,
        files: base.files.map((f, idx) => (idx === jsIdx ? { ...f, gzipDecimalKb: 0 } : f)),
      }),
    ).toThrow(/gzipDecimalKb mismatch/i);

    // R1 P1 #3: duplicate normalized paths, case-insensitive duplicates, traversal/empty paths, and build-manifest.json
    expect(() =>
      validateBuildManifest({
        ...base,
        files: [...base.files, { ...jsEntry, path: `./${jsEntry.path}` }],
      }),
    ).toThrow(/duplicates normalized path/i);
    expect(() =>
      validateBuildManifest({
        ...base,
        files: [...base.files, { ...jsEntry, path: jsEntry.path.toUpperCase() }],
      }),
    ).toThrow(/case-insensitive duplicate/i);
    for (const badPath of [
      './',
      '././',
      '../escape.js',
      '/abs/file.js',
      'C:/abs/file.js',
      'assets//a.js',
      'assets/dir/',
      'assets/../assets/sim-core-AAA11111.js',
      'build-manifest.json',
      'BUILD-MANIFEST.JSON',
    ]) {
      expect(
        () => validateBuildManifest({ ...base, files: [{ ...firstFile, path: badPath }] }),
        badPath,
      ).toThrow(/files\[0\]\.path/i);
    }

    // Invalid entry object
    expect(() => validateBuildManifest({ ...base, entry: null })).toThrow(/entry object/i);
    expect(() =>
      validateBuildManifest({ ...base, entry: { ...base.entry, html: 'other.html' } }),
    ).toThrow(/entry\.html/i);

    // Invalid JSON file syntax
    const tmpRoot = makeTempDir('nightcodex-diff-badjson-');
    try {
      const badJsonPath = path.join(tmpRoot, 'broken.json');
      fs.writeFileSync(badJsonPath, '{ invalid json', 'utf8');
      expect(() => loadManifestFromReleaseInput(badJsonPath)).toThrow(/not valid JSON/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('diffReleaseManifests — chunk grouping, statuses, non-JS diffs, and headroom', () => {
  it('computes deterministic decimal kB and delta percentages without -0 or NaN', () => {
    expect(toDecimalKb(0)).toBe(0);
    expect(Object.is(toDecimalKb(-1), -0)).toBe(false);
    expect(toDecimalKb(-1)).toBe(0);
    expect(toDecimalKb(1234)).toBe(1.23);
    expect(toDecimalKb(1235)).toBe(1.24);
    expect(toDecimalKb(-1234)).toBe(-1.23);

    expect(computeDeltaPct(0, 500)).toBeNull();
    expect(computeDeltaPct(0, 0)).toBeNull();
    expect(computeDeltaPct(1000, 0)).toBe(0);
    expect(computeDeltaPct(1000, 250)).toBe(25);
    expect(computeDeltaPct(300, 100)).toBe(33.33);
    expect(Object.is(computeDeltaPct(1_000_000, -1), -0)).toBe(false);
  });

  it('classifies added, removed, regressed, improved, unchanged chunks, aggregates duplicate logical chunks, and falls back for non-assets JS', () => {
    const baseManifest = makeManifest({
      hashTag: 'AAA11111',
      chunkSizes: {
        'sim-core': { rawBytes: 100_000, gzipBytes: 30_000 },
        'ui-hud': { rawBytes: 80_000, gzipBytes: 24_000 },
        'audio-synth': { rawBytes: 40_000, gzipBytes: 12_000 },
        'render-fx': { rawBytes: 50_000, gzipBytes: 15_000 },
      },
      extraFiles: [
        // Removed chunk in head
        { path: 'assets/legacy-extra-AAA11111.js', kind: 'js', rawBytes: 10_000, gzipBytes: 3_000 },
        // Duplicate logical chunk for sim-core in base (100k + 20k = 120k raw, 30k + 5k = 35k gzip)
        { path: 'assets/sim-core-ALT22222.js', kind: 'js', rawBytes: 20_000, gzipBytes: 5_000 },
        // Non-assets JS & nested-assets JS fallback
        { path: './worker/sw.js', kind: 'js', rawBytes: 8_000, gzipBytes: 2_500 },
        { path: 'assets/nested/helper.js', kind: 'js', rawBytes: 6_000, gzipBytes: 2_000 },
        // Non-JS extra artifact
        { path: 'assets/icon.svg', kind: 'other', rawBytes: 1_200, gzipBytes: 600 },
      ],
    });

    const headManifest = makeManifest({
      hashTag: 'BBB22222',
      chunkSizes: {
        // sim-core: 120k -> 110k (improved)
        'sim-core': { rawBytes: 110_000, gzipBytes: 32_000 },
        // ui-hud: 80k -> 95k (regressed)
        'ui-hud': { rawBytes: 95_000, gzipBytes: 28_500 },
        // audio-synth: 40k -> 40k raw, 12k -> 12.2k gzip (gzip-only regression -> regressed)
        'audio-synth': { rawBytes: 40_000, gzipBytes: 12_200 },
        // render-fx: unchanged size even though hash changed AAA11111 -> BBB22222
        'render-fx': { rawBytes: 50_000, gzipBytes: 15_000 },
      },
      cssFile: { path: 'assets/index-BBB22222.css', rawBytes: 14_000, gzipBytes: 3_500 },
      htmlSize: { rawBytes: 850, gzipBytes: 420 },
      extraFiles: [
        // Added unknown chunk
        { path: 'assets/new-feature-BBB22222.js', kind: 'js', rawBytes: 30_000, gzipBytes: 9_000 },
        // Non-assets JS matched via normalized path (without leading ./)
        { path: 'worker/sw.js', kind: 'js', rawBytes: 9_000, gzipBytes: 2_800 },
        // Nested-assets JS unchanged
        { path: 'assets/nested/helper.js', kind: 'js', rawBytes: 6_000, gzipBytes: 2_000 },
        // Non-JS extra artifact improved
        { path: 'assets/icon.svg', kind: 'other', rawBytes: 1_000, gzipBytes: 500 },
      ],
    });

    const report = diffReleaseManifests(baseManifest, headManifest);
    expect(report.ok).toBe(true);
    expect(report.headBudgets.ok).toBe(true);

    // Verify strict ASCII ordering of chunkDiffs and nonJsFileDiffs
    const chunkNames = report.chunkDiffs.map((c) => c.chunkName);
    const sortedChunkNames = [...chunkNames].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(chunkNames).toEqual(sortedChunkNames);

    const nonJsPaths = report.nonJsFileDiffs.map((f) => f.path);
    const sortedNonJsPaths = [...nonJsPaths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(nonJsPaths).toEqual(sortedNonJsPaths);

    const byChunk = new Map(report.chunkDiffs.map((c) => [c.chunkName, c]));

    // Duplicate logical chunk aggregation (sim-core: 120k -> 110k)
    const simCore = byChunk.get('sim-core')!;
    expect(simCore.status).toBe('improved');
    expect(simCore.basePaths).toEqual([
      'assets/sim-core-AAA11111.js',
      'assets/sim-core-ALT22222.js',
    ]);
    expect(simCore.headPaths).toEqual(['assets/sim-core-BBB22222.js']);
    expect(simCore.baseRawBytes).toBe(120_000);
    expect(simCore.headRawBytes).toBe(110_000);
    expect(simCore.deltaRawBytes).toBe(-10_000);
    expect(simCore.deltaRawDecimalKb).toBe(-10);
    expect(simCore.deltaRawPct).toBe(-8.33);
    expect(simCore.baseGzipBytes).toBe(35_000);
    expect(simCore.headGzipBytes).toBe(32_000);
    expect(simCore.deltaGzipBytes).toBe(-3_000);
    expect(simCore.isKnownBudget).toBe(true);
    expect(simCore.rawBudgetBytes).toBe(DEFAULT_RELEASE_BUDGETS.chunkBudgets['sim-core']!.maxRawBytes);
    expect(simCore.rawHeadroomBytes).toBe(460_000 - 110_000);
    expect(simCore.gzipHeadroomBytes).toBe(130_000 - 32_000);
    expect(simCore.overBudget).toBe(false);

    // Regressed chunk
    const uiHud = byChunk.get('ui-hud')!;
    expect(uiHud.status).toBe('regressed');
    expect(uiHud.deltaRawBytes).toBe(15_000);
    expect(uiHud.deltaRawPct).toBe(18.75);

    // Gzip-only regression still marked regressed
    const audioSynth = byChunk.get('audio-synth')!;
    expect(audioSynth.status).toBe('regressed');
    expect(audioSynth.deltaRawBytes).toBe(0);
    expect(audioSynth.deltaGzipBytes).toBe(200);

    // Unchanged chunk despite hash change
    const renderFx = byChunk.get('render-fx')!;
    expect(renderFx.status).toBe('unchanged');
    expect(renderFx.deltaRawBytes).toBe(0);
    expect(renderFx.deltaGzipBytes).toBe(0);

    // Added unknown chunk uses unknown chunk ceiling
    const newFeat = byChunk.get('new-feature')!;
    expect(newFeat.status).toBe('added');
    expect(newFeat.baseRawBytes).toBe(0);
    expect(newFeat.headRawBytes).toBe(30_000);
    expect(newFeat.deltaRawPct).toBeNull();
    expect(newFeat.deltaGzipPct).toBeNull();
    expect(newFeat.isKnownBudget).toBe(false);
    expect(newFeat.rawBudgetBytes).toBe(DEFAULT_RELEASE_BUDGETS.maxUnknownJsChunkRawBytes);
    expect(newFeat.gzipBudgetBytes).toBe(DEFAULT_RELEASE_BUDGETS.maxUnknownJsChunkGzipBytes);
    expect(newFeat.rawHeadroomBytes).toBe(270_000);
    expect(newFeat.gzipHeadroomBytes).toBe(81_000);
    expect(newFeat.overBudget).toBe(false);

    // Removed chunk
    const legacy = byChunk.get('legacy-extra')!;
    expect(legacy.status).toBe('removed');
    expect(legacy.headRawBytes).toBe(0);
    expect(legacy.deltaRawBytes).toBe(-10_000);
    expect(legacy.deltaRawPct).toBe(-100);
    expect(legacy.rawHeadroomBytes).toBe(DEFAULT_RELEASE_BUDGETS.maxUnknownJsChunkRawBytes);
    expect(legacy.overBudget).toBe(false);

    // Non-assets & nested-assets JS fallback
    const sw = byChunk.get('worker/sw.js')!;
    expect(sw.status).toBe('regressed');
    expect(sw.isKnownBudget).toBe(false);
    expect(sw.deltaRawBytes).toBe(1_000);
    expect(sw.rawBudgetBytes).toBe(DEFAULT_RELEASE_BUDGETS.maxUnknownJsChunkRawBytes);

    const nested = byChunk.get('assets/nested/helper.js')!;
    expect(nested.status).toBe('unchanged');
    expect(nested.isKnownBudget).toBe(false);

    // Non-JS file diffs
    const byNonJs = new Map(report.nonJsFileDiffs.map((f) => [f.path, f]));
    expect(byNonJs.get('assets/index-AAA11111.css')?.status).toBe('removed');
    expect(byNonJs.get('assets/index-BBB22222.css')?.status).toBe('added');
    expect(byNonJs.get('index.html')?.status).toBe('regressed');
    expect(byNonJs.get('index.html')?.deltaRawBytes).toBe(50);
    expect(byNonJs.get('assets/icon.svg')?.status).toBe('improved');
    expect(byNonJs.get('.vite/license.md')?.status).toBe('unchanged');
    expect(byNonJs.get('.vite/manifest.json')?.status).toBe('unchanged');

    // Summary counts
    expect(report.summary).toEqual({
      addedChunks: 1,
      removedChunks: 1,
      regressedChunks: 3, // audio-synth, ui-hud, worker/sw.js
      improvedChunks: 1, // sim-core
      unchangedChunks: 9, // 8 other required chunks + assets/nested/helper.js
      overBudgetChunks: 0,
    });

    // Totals diff
    expect(report.totalsDiff.cssRawBytes.deltaBytes).toBe(2_000);
    expect(report.totalsDiff.cssGzipBytes.deltaBytes).toBe(500);
    expect(report.totalsDiff.htmlRawBytes.deltaBytes).toBe(50);
    expect(report.totalsDiff.htmlGzipBytes.deltaBytes).toBe(20);
  });

  it('computes exact budget headroom for known chunks, unknown chunks, duplicate aggregated chunks, and total JS/CSS ceilings', () => {
    const base = makeManifest();

    // Test exact boundary (head === limit -> headroom === 0, overBudget === false)
    const exactBoundaryHead = makeManifest({
      chunkSizes: {
        index: { rawBytes: 25_000, gzipBytes: 10_000 },
        'sim-core': { rawBytes: 460_000, gzipBytes: 130_000 },
      },
      cssFile: { path: 'assets/index-AAA11111.css', rawBytes: 240_000, gzipBytes: 35_000 },
      extraFiles: [
        { path: 'assets/unknown-edge-AAA11111.js', kind: 'js', rawBytes: 300_000, gzipBytes: 90_000 },
      ],
    });

    const boundaryDiff = diffReleaseManifests(base, exactBoundaryHead);
    expect(boundaryDiff.headBudgets.ok).toBe(true);
    const byChunkBoundary = new Map(boundaryDiff.chunkDiffs.map((c) => [c.chunkName, c]));
    expect(byChunkBoundary.get('index')?.rawHeadroomBytes).toBe(0);
    expect(byChunkBoundary.get('index')?.gzipHeadroomBytes).toBe(0);
    expect(byChunkBoundary.get('index')?.overBudget).toBe(false);
    expect(byChunkBoundary.get('unknown-edge')?.rawHeadroomBytes).toBe(0);
    expect(byChunkBoundary.get('unknown-edge')?.gzipHeadroomBytes).toBe(0);
    expect(byChunkBoundary.get('unknown-edge')?.overBudget).toBe(false);
    expect(boundaryDiff.totalsDiff.budgets.cssRaw.headroomBytes).toBe(0);
    expect(boundaryDiff.totalsDiff.budgets.cssRaw.overBudget).toBe(false);
    expect(boundaryDiff.totalsDiff.budgets.cssRaw.utilizationPct).toBe(100);
    expect(boundaryDiff.totalsDiff.budgets.cssGzip.headroomBytes).toBe(0);
    expect(boundaryDiff.totalsDiff.budgets.cssGzip.overBudget).toBe(false);

    // Test over-budget via duplicate logical chunk sum + total JS/CSS exceedance
    const overHead = makeManifest({
      chunkSizes: {
        'sim-core': { rawBytes: 250_000, gzipBytes: 70_000 },
      },
      cssFile: { path: 'assets/index-AAA11111.css', rawBytes: 240_001, gzipBytes: 35_001 },
      extraFiles: [
        // Second sim-core chunk pushes aggregate to 500_000 > 460_000 raw, 140_000 > 130_000 gzip
        { path: 'assets/sim-core-ZZZ99999.js', kind: 'js', rawBytes: 250_000, gzipBytes: 70_000 },
        // Unknown chunk 1 byte over raw ceiling
        { path: 'assets/unknown-big-AAA11111.js', kind: 'js', rawBytes: 300_001, gzipBytes: 50_000 },
      ],
    });

    const overDiff = diffReleaseManifests(base, overHead);
    expect(overDiff.headBudgets.ok).toBe(false);
    // Without --fail-on-budget, report.ok remains true (informational diff)
    expect(overDiff.ok).toBe(true);
    expect(overDiff.summary.overBudgetChunks).toBe(2);

    const byChunkOver = new Map(overDiff.chunkDiffs.map((c) => [c.chunkName, c]));
    expect(byChunkOver.get('sim-core')?.rawHeadroomBytes).toBe(-40_000);
    expect(byChunkOver.get('sim-core')?.gzipHeadroomBytes).toBe(-10_000);
    expect(byChunkOver.get('sim-core')?.overBudget).toBe(true);
    expect(byChunkOver.get('unknown-big')?.rawHeadroomBytes).toBe(-1);
    expect(byChunkOver.get('unknown-big')?.overBudget).toBe(true);
    expect(overDiff.totalsDiff.budgets.cssRaw.headroomBytes).toBe(-1);
    expect(overDiff.totalsDiff.budgets.cssRaw.overBudget).toBe(true);
    expect(overDiff.totalsDiff.budgets.cssGzip.headroomBytes).toBe(-1);
    expect(overDiff.totalsDiff.budgets.cssGzip.overBudget).toBe(true);

    // Custom ReleaseBudgetConfig ceiling test (including 0-byte ceiling -> utilizationPct: null, rendered "n/a OVER")
    const tightBudgets: ReleaseBudgetConfig = {
      ...DEFAULT_RELEASE_BUDGETS,
      maxTotalJsRawBytes: 100_000,
      maxTotalJsGzipBytes: 30_000,
      maxTotalCssRawBytes: 0,
    };
    const tightDiff = diffReleaseManifests(base, base, {
      budgets: tightBudgets,
      thresholds: { failOnBudget: true },
    });
    expect(tightDiff.ok).toBe(false);
    expect(tightDiff.totalsDiff.budgets.jsRaw.overBudget).toBe(true);
    expect(tightDiff.totalsDiff.budgets.jsRaw.limitBytes).toBe(100_000);
    expect(tightDiff.totalsDiff.budgets.jsGzip.overBudget).toBe(true);
    expect(tightDiff.totalsDiff.budgets.cssRaw.overBudget).toBe(true);
    expect(tightDiff.totalsDiff.budgets.cssRaw.utilizationPct).toBeNull();
    expect(formatDiffHumanReport(tightDiff)).toContain('n/a OVER');

    // 0-byte ceiling with 0 actual bytes -> utilizationPct: 0, overBudget: false
    const noCssManifest = makeManifest({ cssFile: null });
    const zeroZeroDiff = diffReleaseManifests(noCssManifest, noCssManifest, {
      budgets: { ...DEFAULT_RELEASE_BUDGETS, maxTotalCssRawBytes: 0 },
    });
    expect(zeroZeroDiff.totalsDiff.budgets.cssRaw.overBudget).toBe(false);
    expect(zeroZeroDiff.totalsDiff.budgets.cssRaw.utilizationPct).toBe(0);

    // Prototype property names as chunk names must safely use unknown chunk ceiling (no Object.prototype leak)
    const protoHead = makeManifest({
      extraFiles: [
        { path: 'assets/constructor-AAA11111.js', kind: 'js', rawBytes: 10_000, gzipBytes: 3_000 },
        { path: 'assets/__proto__-AAA11111.js', kind: 'js', rawBytes: 12_000, gzipBytes: 4_000 },
      ],
    });
    const protoDiff = diffReleaseManifests(base, protoHead);
    const byProto = new Map(protoDiff.chunkDiffs.map((c) => [c.chunkName, c]));
    expect(byProto.get('constructor')?.isKnownBudget).toBe(false);
    expect(byProto.get('constructor')?.rawBudgetBytes).toBe(
      DEFAULT_RELEASE_BUDGETS.maxUnknownJsChunkRawBytes,
    );
    expect(byProto.get('__proto__')?.isKnownBudget).toBe(false);
    expect(byProto.get('__proto__')?.rawHeadroomBytes).toBe(
      DEFAULT_RELEASE_BUDGETS.maxUnknownJsChunkRawBytes - 12_000,
    );

    // Zero-JS-chunk manifests format cleanly without throwing
    const noJsManifest = makeManifest({ omitChunks: [...REQUIRED_CHUNKS] });
    const noJsDiff = diffReleaseManifests(noJsManifest, noJsManifest);
    expect(noJsDiff.chunkDiffs).toEqual([]);
    expect(formatDiffHumanReport(noJsDiff)).toContain('Summary: 0 added, 0 removed');

    // R2 P2 #2: extracted assets/ chunk ("assets/sw.js-AAA11111.js" -> "sw.js") must NOT merge with non-assets JS ("sw.js")
    const collisionHead = makeManifest({
      extraFiles: [
        { path: 'assets/sw.js-AAA11111.js', kind: 'js', rawBytes: 200_000, gzipBytes: 50_000 },
        { path: 'sw.js', kind: 'js', rawBytes: 200_000, gzipBytes: 50_000 },
      ],
    });
    const collisionDiff = diffReleaseManifests(base, collisionHead);
    expect(collisionDiff.headBudgets.ok).toBe(true);
    expect(collisionDiff.summary.overBudgetChunks).toBe(0);
    const swDiffs = collisionDiff.chunkDiffs.filter((c) => c.chunkName === 'sw.js');
    expect(swDiffs).toHaveLength(2);
    expect(swDiffs.every((c) => c.headRawBytes === 200_000 && !c.overBudget)).toBe(true);
    expect(swDiffs.map((c) => c.headPaths)).toEqual([['assets/sw.js-AAA11111.js'], ['sw.js']]);

    // Custom chunkBudget for extracted "sw.js" (500 kB) must NOT mask an over-budget fallback root "sw.js" (350 kB > 300 kB)
    const customCollisionHead = makeManifest({
      extraFiles: [
        { path: 'assets/sw.js-AAA11111.js', kind: 'js', rawBytes: 100_000, gzipBytes: 25_000 },
        { path: 'sw.js', kind: 'js', rawBytes: 350_000, gzipBytes: 60_000 },
      ],
    });
    const customSwBudgets: ReleaseBudgetConfig = {
      ...DEFAULT_RELEASE_BUDGETS,
      chunkBudgets: {
        ...DEFAULT_RELEASE_BUDGETS.chunkBudgets,
        'sw.js': { maxRawBytes: 500_000, maxGzipBytes: 150_000 },
      },
    };
    const customCollisionDiff = diffReleaseManifests(base, customCollisionHead, {
      budgets: customSwBudgets,
      thresholds: { failOnBudget: true },
    });
    expect(customCollisionDiff.ok).toBe(false);
    expect(customCollisionDiff.headBudgets.ok).toBe(false);
    expect(customCollisionDiff.summary.overBudgetChunks).toBe(1);
    const customSwDiffs = customCollisionDiff.chunkDiffs.filter((c) => c.chunkName === 'sw.js');
    expect(customSwDiffs).toHaveLength(2);
    expect(customSwDiffs[0]?.isKnownBudget).toBe(true);
    expect(customSwDiffs[0]?.overBudget).toBe(false);
    expect(customSwDiffs[1]?.isKnownBudget).toBe(false);
    expect(customSwDiffs[1]?.overBudget).toBe(true);
  });
});

describe('Threshold gates at exact boundaries', () => {
  it('enforces --fail-on-budget, --max-js-raw-delta-kb, and --max-js-gzip-delta-kb accurately at exact byte boundaries', () => {
    const base = makeManifest({
      chunkSizes: { 'sim-core': { rawBytes: 20_000, gzipBytes: 6_000 } },
    });

    // +1000 B raw (+1.0 kB), +500 B gzip (+0.5 kB)
    const headExact = makeManifest({
      chunkSizes: { 'sim-core': { rawBytes: 21_000, gzipBytes: 6_500 } },
    });
    // +1001 B raw (+1.001 kB), +501 B gzip (+0.501 kB)
    const headOneByteOver = makeManifest({
      chunkSizes: { 'sim-core': { rawBytes: 21_001, gzipBytes: 6_501 } },
    });

    // Exact boundary passes
    const exactPass = diffReleaseManifests(base, headExact, {
      thresholds: { failOnBudget: true, maxJsRawDeltaKb: 1, maxJsGzipDeltaKb: 0.5 },
    });
    expect(exactPass.ok).toBe(true);
    expect(exactPass.gates.ok).toBe(true);
    expect(exactPass.gates.checks).toHaveLength(3);
    expect(exactPass.gates.failures).toEqual([]);

    // 1 byte over fails BOTH delta gates even though decimalKb rounds 1001 B -> 1.00 kB
    const oneByteFail = diffReleaseManifests(base, headOneByteOver, {
      thresholds: { failOnBudget: true, maxJsRawDeltaKb: 1, maxJsGzipDeltaKb: 0.5 },
    });
    expect(oneByteFail.ok).toBe(false);
    expect(oneByteFail.gates.ok).toBe(false);
    expect(oneByteFail.gates.checks.find((c) => c.id === 'head-budget')?.ok).toBe(true);
    expect(oneByteFail.gates.checks.find((c) => c.id === 'max-js-raw-delta-kb')?.ok).toBe(false);
    expect(oneByteFail.gates.checks.find((c) => c.id === 'max-js-raw-delta-kb')?.actual).toBe(1.001);
    expect(oneByteFail.gates.checks.find((c) => c.id === 'max-js-gzip-delta-kb')?.ok).toBe(false);
    expect(oneByteFail.gates.checks.find((c) => c.id === 'max-js-gzip-delta-kb')?.actual).toBe(0.501);
    expect(oneByteFail.gates.failures).toHaveLength(2);

    // IEEE-754 tricky decimal 0.29 kB (0.29 * 1000 === 289.99999999999994 in float arithmetic)
    const head290 = makeManifest({
      chunkSizes: { 'sim-core': { rawBytes: 20_290, gzipBytes: 6_000 } },
    });
    const head291 = makeManifest({
      chunkSizes: { 'sim-core': { rawBytes: 20_291, gzipBytes: 6_000 } },
    });
    expect(
      diffReleaseManifests(base, head290, { thresholds: { maxJsRawDeltaKb: 0.29 } }).ok,
    ).toBe(true);
    expect(
      diffReleaseManifests(base, head291, { thresholds: { maxJsRawDeltaKb: 0.29 } }).ok,
    ).toBe(false);

    // Zero ceiling (0 kB): negative & 0 pass, +1 byte fails
    const headShrank = makeManifest({
      chunkSizes: { 'sim-core': { rawBytes: 19_500, gzipBytes: 5_900 } },
    });
    const headPlus1 = makeManifest({
      chunkSizes: { 'sim-core': { rawBytes: 20_001, gzipBytes: 6_001 } },
    });
    expect(
      diffReleaseManifests(base, base, {
        thresholds: { maxJsRawDeltaKb: 0, maxJsGzipDeltaKb: 0 },
      }).ok,
    ).toBe(true);
    expect(
      diffReleaseManifests(base, headShrank, {
        thresholds: { maxJsRawDeltaKb: 0, maxJsGzipDeltaKb: 0 },
      }).ok,
    ).toBe(true);
    expect(
      diffReleaseManifests(base, headPlus1, {
        thresholds: { maxJsRawDeltaKb: 0, maxJsGzipDeltaKb: 0 },
      }).ok,
    ).toBe(false);

    // --fail-on-budget catches missing required chunk
    const missingRequiredHead = makeManifest({ omitChunks: ['scenes-explore'] });
    const missingBudgetFail = diffReleaseManifests(base, missingRequiredHead, {
      thresholds: { failOnBudget: true },
    });
    expect(missingBudgetFail.ok).toBe(false);
    expect(missingBudgetFail.headBudgets.ok).toBe(false);
    expect(missingBudgetFail.gates.failures[0]).toMatch(/scenes-explore/);

    // Invalid programmatic thresholds throw cleanly
    expect(() =>
      diffReleaseManifests(base, base, { thresholds: { maxJsRawDeltaKb: -0.1 } }),
    ).toThrow(/Invalid maxJsRawDeltaKb/i);
    expect(() =>
      diffReleaseManifests(base, base, { thresholds: { maxJsGzipDeltaKb: Number.NaN } }),
    ).toThrow(/Invalid maxJsGzipDeltaKb/i);
    expect(() =>
      diffReleaseManifests(base, base, { thresholds: { maxJsRawDeltaKb: Number.POSITIVE_INFINITY } }),
    ).toThrow(/Invalid maxJsRawDeltaKb/i);
  });
});

describe('parseDiffCliArgs, formatting & CLI subprocess behavior', () => {
  it('parses flags, positional arguments, defaults, and rejects invalid CLI arguments', () => {
    const fakeRepo = path.join(os.tmpdir(), 'nightcodex-diff-fake-repo');

    // --help alone does not require --base
    expect(parseDiffCliArgs(['--help'], fakeRepo)).toEqual({
      basePath: null,
      headPath: path.join(path.resolve(fakeRepo), 'dist'),
      failOnBudget: false,
      maxJsRawDeltaKb: null,
      maxJsGzipDeltaKb: null,
      format: 'human',
      json: false,
      help: true,
    });
    expect(parseDiffCliArgs(['-h'], fakeRepo).help).toBe(true);

    // --base without --head defaults headPath to <repoRoot>/dist
    const baseOnly = parseDiffCliArgs(['--base', 'base.json'], fakeRepo);
    expect(baseOnly.basePath).toBe(path.resolve(process.cwd(), 'base.json'));
    expect(baseOnly.headPath).toBe(path.join(path.resolve(fakeRepo), 'dist'));

    // Positional #1 only defaults headPath to <repoRoot>/dist
    const posOne = parseDiffCliArgs(['base.tar.gz'], fakeRepo);
    expect(posOne.basePath).toBe(path.resolve(process.cwd(), 'base.tar.gz'));
    expect(posOne.headPath).toBe(path.join(path.resolve(fakeRepo), 'dist'));

    // Positional #1 + Positional #2
    const posTwo = parseDiffCliArgs(['base.tar.gz', 'head-dir'], fakeRepo);
    expect(posTwo.basePath).toBe(path.resolve(process.cwd(), 'base.tar.gz'));
    expect(posTwo.headPath).toBe(path.resolve(process.cwd(), 'head-dir'));

    // Positional #1 + --head + all flags
    const full = parseDiffCliArgs(
      [
        'base.json',
        '--head=head.tar.gz',
        '--fail-on-budget',
        '--max-js-raw-delta-kb',
        '12.5',
        '--max-js-gzip-delta-kb=0',
        '--json',
      ],
      fakeRepo,
    );
    expect(full).toEqual({
      basePath: path.resolve(process.cwd(), 'base.json'),
      headPath: path.resolve(process.cwd(), 'head.tar.gz'),
      failOnBudget: true,
      maxJsRawDeltaKb: 12.5,
      maxJsGzipDeltaKb: 0,
      format: 'json',
      json: true,
      help: false,
    });

    // Reject invalid CLI invocations
    expect(() => parseDiffCliArgs([], fakeRepo)).toThrow(/Missing required base/i);
    expect(() => parseDiffCliArgs(['--head', 'dist'], fakeRepo)).toThrow(/Missing required base/i);
    expect(() => parseDiffCliArgs(['--base', 'a.json', 'b.json'], fakeRepo)).toThrow(/Cannot specify both --base/i);
    expect(() => parseDiffCliArgs(['a.json', 'b.json', '--head', 'c.json'], fakeRepo)).toThrow(
      /Cannot specify both --head/i,
    );
    expect(() => parseDiffCliArgs(['a.json', 'b.json', 'c.json'], fakeRepo)).toThrow(/Unexpected positional/i);
    expect(() => parseDiffCliArgs(['--base', 'a.json', '--base', 'b.json'], fakeRepo)).toThrow(/Duplicate --base/i);
    expect(() => parseDiffCliArgs(['--base', 'a.json', '--head', 'b', '--head', 'c'], fakeRepo)).toThrow(
      /Duplicate --head/i,
    );
    expect(() => parseDiffCliArgs(['--base'], fakeRepo)).toThrow(/--base requires/i);
    expect(() => parseDiffCliArgs(['--base', '--json'], fakeRepo)).toThrow(/--base requires/i);
    expect(() => parseDiffCliArgs(['--base='], fakeRepo)).toThrow(/--base requires/i);
    expect(() => parseDiffCliArgs(['--head='], fakeRepo)).toThrow(/--head requires/i);
    expect(() => parseDiffCliArgs(['--base=a\0b'], fakeRepo)).toThrow(/--base requires/i);
    expect(() => parseDiffCliArgs(['--base', 'a.json', '--unknown-flag'], fakeRepo)).toThrow(/Unknown CLI flag/i);
    expect(() =>
      parseDiffCliArgs(['--base', 'a.json', '--max-js-raw-delta-kb', '-1'], fakeRepo),
    ).toThrow(/Invalid --max-js-raw-delta-kb/i);
    expect(() =>
      parseDiffCliArgs(['--base', 'a.json', '--max-js-raw-delta-kb=NaN'], fakeRepo),
    ).toThrow(/Invalid --max-js-raw-delta-kb/i);
    expect(() =>
      parseDiffCliArgs(['--base', 'a.json', '--max-js-gzip-delta-kb=Infinity'], fakeRepo),
    ).toThrow(/Invalid --max-js-gzip-delta-kb/i);
    expect(() =>
      parseDiffCliArgs(['--base', 'a.json', '--max-js-gzip-delta-kb', '10kb'], fakeRepo),
    ).toThrow(/Invalid --max-js-gzip-delta-kb/i);
    expect(() =>
      parseDiffCliArgs(['--base', 'a.json', '--max-js-raw-delta-kb'], fakeRepo),
    ).toThrow(/requires a finite number/i);
    expect(() =>
      parseDiffCliArgs(
        ['--base', 'a.json', '--max-js-raw-delta-kb', '1', '--max-js-raw-delta-kb=2'],
        fakeRepo,
      ),
    ).toThrow(/Duplicate --max-js-raw-delta-kb/i);

    // Usage text mentions all supported flags
    const usage = formatDiffUsage();
    expect(usage).toContain('--base');
    expect(usage).toContain('--head');
    expect(usage).toContain('--fail-on-budget');
    expect(usage).toContain('--max-js-raw-delta-kb');
    expect(usage).toContain('--max-js-gzip-delta-kb');
    expect(usage).toContain('--json');
  });

  it('runs CLI subprocess cleanly for --help, human PASS, --json PASS, gate FAIL, and --json/stderr errors', () => {
    // 1. --help exits 0 with clean stderr
    const helpRes = spawnSync(
      process.execPath,
      ['--import', TS_LOADER_SPEC, DIFF_CLI_PATH, '--help'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain('Usage:');
    expect(stripNodeExperimentalWarnings(helpRes.stderr)).toBe('');

    const tmpRoot = makeTempDir('nightcodex-diff-cli-');
    try {
      const baseBundle = makeConsistentReleaseBundle({
        packageVersion: '0.1.0',
        hashTag: 'AAA11111',
        chunkRawBytes: { 'sim-core': 20_000 },
      });
      const headBundle = makeConsistentReleaseBundle({
        packageVersion: '0.2.0',
        hashTag: 'BBB22222',
        chunkRawBytes: { 'sim-core': 24_000 },
      });
      const overBudgetManifest = makeManifest({
        packageVersion: '0.3.0',
        hashTag: 'CCC33333',
        chunkSizes: { index: { rawBytes: 30_000, gzipBytes: 12_000 } },
      });
      const expectedJsRawDelta =
        headBundle.manifest.totals.jsRawBytes - baseBundle.manifest.totals.jsRawBytes;
      const expectedJsGzipDelta =
        headBundle.manifest.totals.jsGzipBytes - baseBundle.manifest.totals.jsGzipBytes;
      const maxGzipAllowedKb = Math.ceil((expectedJsGzipDelta / 1000) * 100) / 100;
      const maxGzipTooTightKb = Math.max(0, Math.floor(((expectedJsGzipDelta - 10) / 1000) * 100) / 100);

      const baseTarPath = path.join(tmpRoot, 'nightcodex-0.1.0.tar.gz');
      fs.writeFileSync(baseTarPath, makeArchiveFromBundle(baseBundle));

      const headDistDir = path.join(tmpRoot, 'dist');
      writeReleaseEntriesToDir(headDistDir, headBundle.entries);

      const overJsonPath = path.join(tmpRoot, 'over-manifest.json');
      fs.writeFileSync(overJsonPath, `${JSON.stringify(overBudgetManifest, null, 2)}\n`, 'utf8');

      // 2. Human report PASS (.tar.gz base vs dist dir head)
      const humanPass = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          DIFF_CLI_PATH,
          '--base',
          baseTarPath,
          '--head',
          headDistDir,
          '--fail-on-budget',
          '--max-js-raw-delta-kb',
          String(expectedJsRawDelta / 1000),
          '--max-js-gzip-delta-kb',
          String(maxGzipAllowedKb),
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(humanPass.status, humanPass.stderr).toBe(0);
      expect(stripNodeExperimentalWarnings(humanPass.stderr)).toBe('');
      expect(humanPass.stdout).toContain('Nightcodex Release Size & Budget Diff — PASS');
      expect(humanPass.stdout).toContain('sim-core');
      expect(humanPass.stdout).toContain('Head Budgets : PASS');
      expect(humanPass.stdout).toContain('Gates        : PASS');

      // 3. --json PASS
      const jsonPass = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, DIFF_CLI_PATH, baseTarPath, headDistDir, '--json'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(jsonPass.status, jsonPass.stderr).toBe(0);
      expect(stripNodeExperimentalWarnings(jsonPass.stderr)).toBe('');
      const parsedPass = JSON.parse(jsonPass.stdout) as ReleaseDiffReport;
      expect(parsedPass.ok).toBe(true);
      expect(parsedPass.base.inputKind).toBe('tar-gz');
      expect(parsedPass.head.inputKind).toBe('dist-dir');
      expect(parsedPass.totalsDiff.jsRawBytes.deltaBytes).toBe(expectedJsRawDelta);
      expect(parsedPass.totalsDiff.jsGzipBytes.deltaBytes).toBe(expectedJsGzipDelta);
      expect(formatDiffHumanReport(parsedPass)).toContain('PASS');

      // 4. --json threshold gate FAIL (both raw & gzip ceilings) -> exit 1 with structured ReleaseDiffReport & clean stderr
      const jsonGateFail = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          DIFF_CLI_PATH,
          '--base',
          baseTarPath,
          '--head',
          headDistDir,
          '--max-js-raw-delta-kb',
          '3.99',
          '--max-js-gzip-delta-kb',
          String(maxGzipTooTightKb),
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(jsonGateFail.status).toBe(1);
      expect(stripNodeExperimentalWarnings(jsonGateFail.stderr)).toBe('');
      const parsedGateFail = JSON.parse(jsonGateFail.stdout) as ReleaseDiffReport;
      expect(parsedGateFail.ok).toBe(false);
      expect(parsedGateFail.gates.ok).toBe(false);
      expect(parsedGateFail.gates.failures.some((f) => /--max-js-raw-delta-kb/.test(f))).toBe(true);
      expect(parsedGateFail.gates.failures.some((f) => /--max-js-gzip-delta-kb/.test(f))).toBe(true);

      // 5. Human & --json --fail-on-budget FAIL -> exit 1
      const budgetFail = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          DIFF_CLI_PATH,
          '--base',
          baseTarPath,
          '--head',
          overJsonPath,
          '--fail-on-budget',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(budgetFail.status).toBe(1);
      expect(stripNodeExperimentalWarnings(budgetFail.stderr)).toBe('');
      expect(budgetFail.stdout).toContain('Nightcodex Release Size & Budget Diff — FAIL');
      expect(budgetFail.stdout).toContain('Head Budgets : FAIL');
      expect(budgetFail.stdout).toContain('OVER');

      const budgetFailJson = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          DIFF_CLI_PATH,
          '--base',
          baseTarPath,
          '--head',
          overJsonPath,
          '--fail-on-budget',
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(budgetFailJson.status).toBe(1);
      expect(stripNodeExperimentalWarnings(budgetFailJson.stderr)).toBe('');
      const parsedBudgetFail = JSON.parse(budgetFailJson.stdout) as ReleaseDiffReport;
      expect(parsedBudgetFail.ok).toBe(false);
      expect(parsedBudgetFail.headBudgets.ok).toBe(false);
      expect(parsedBudgetFail.gates.checks.find((c) => c.id === 'head-budget')?.ok).toBe(false);

      // 6. --json CLI argument error -> structured JSON on stdout, clean stderr, exit 1
      const jsonArgErr = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, DIFF_CLI_PATH, '--unknown-flag', '--json'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(jsonArgErr.status).toBe(1);
      expect(stripNodeExperimentalWarnings(jsonArgErr.stderr)).toBe('');
      const parsedArgErr = JSON.parse(jsonArgErr.stdout) as {
        readonly ok: boolean;
        readonly error: string;
        readonly errors: readonly string[];
      };
      expect(parsedArgErr.ok).toBe(false);
      expect(parsedArgErr.error).toMatch(/Unknown CLI flag/i);
      expect(parsedArgErr.errors).toEqual([parsedArgErr.error]);

      // 7. --json missing input file error -> structured JSON on stdout, clean stderr, exit 1
      const jsonMissingErr = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          DIFF_CLI_PATH,
          '--base',
          path.join(tmpRoot, 'missing.json'),
          '--head',
          headDistDir,
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(jsonMissingErr.status).toBe(1);
      expect(stripNodeExperimentalWarnings(jsonMissingErr.stderr)).toBe('');
      const parsedMissingErr = JSON.parse(jsonMissingErr.stdout) as {
        readonly ok: boolean;
        readonly error: string;
        readonly errors: readonly string[];
      };
      expect(parsedMissingErr.ok).toBe(false);
      expect(parsedMissingErr.error).toMatch(/does not exist/i);
      expect(parsedMissingErr.errors).toEqual([parsedMissingErr.error]);

      // 8. Non-JSON error writes cleanly to stderr and exits 1
      const stderrErr = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, DIFF_CLI_PATH, '--unknown-flag'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(stderrErr.status).toBe(1);
      expect(stderrErr.stdout).toBe('');
      expect(stripNodeExperimentalWarnings(stderrErr.stderr)).toMatch(/^Error: Unknown CLI flag/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('OXC AST & release hygiene audits', () => {
  it('passes auditReleaseToolsCodeQuality, auditSimImportPurity, and auditOriginalityRedline cleanly', () => {
    const codeQuality = auditReleaseToolsCodeQuality(REPO_ROOT);
    expect(codeQuality.ok, codeQuality.violations.join('\n')).toBe(true);
    expect(codeQuality.scannedFiles).toBeGreaterThanOrEqual(5);
    expect(codeQuality.violations).toEqual([]);

    const simPurity = auditSimImportPurity(REPO_ROOT);
    expect(simPurity.ok, simPurity.violations.join('\n')).toBe(true);
    expect(simPurity.violations).toEqual([]);

    const originality = auditOriginalityRedline(REPO_ROOT);
    expect(originality.ok, originality.violations.join('\n')).toBe(true);
    expect(originality.violations).toEqual([]);
  });

  it('Spot-Check Audit P2 #6: diffReleaseManifests avoids O(F * K log K) per-file knownChunkNames re-sorting under custom budgets', () => {
    const jsFiles: SyntheticFileSpec[] = [];
    for (let i = 0; i < 30; i += 1) {
      jsFiles.push({
        path: `assets/chunk-a-${String(i).padStart(4, '0')}AAAA.js`,
        kind: 'js',
        rawBytes: 1000 + i,
        gzipBytes: 400 + i,
      });
    }
    const base = makeManifest({ omitChunks: [...REQUIRED_CHUNKS], extraFiles: jsFiles });
    const head = makeManifest({ omitChunks: [...REQUIRED_CHUNKS], extraFiles: jsFiles });
    const customBudgets: ReleaseBudgetConfig = {
      ...DEFAULT_RELEASE_BUDGETS,
      requiredChunks: ['chunk-a'],
      chunkBudgets: {
        'chunk-a': { maxRawBytes: 500_000, maxGzipBytes: 250_000 },
      },
    };
    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    try {
      sortSpy.mockClear();
      const report = diffReleaseManifests(base, head, { budgets: customBudgets });
      expect(report.ok).toBe(true);
      // Without per-file re-sorting, 30+30 files in 1 chunk should sort <= 15 times (vs >= 70 before fix).
      expect(sortSpy.mock.calls.length).toBeLessThanOrEqual(15);
    } finally {
      sortSpy.mockRestore();
    }
  });

  it('Post-C9b Audit P2 #4: loadManifestFromReleaseInput validates build-manifest.json before reading dist-dir asset payloads', () => {
    const tmpRoot = makeTempDir('nightcodex-postc9b-p24-diff-');
    try {
      const badDist = path.join(tmpRoot, 'bad-dist');
      fs.mkdirSync(path.join(badDist, 'assets'), { recursive: true });
      const bigAssetPath = path.join(badDist, 'assets', 'heavy-chunk.js');
      fs.writeFileSync(bigAssetPath, 'x'.repeat(32_768), 'utf8');
      fs.writeFileSync(path.join(badDist, 'build-manifest.json'), '{ invalid json', 'utf8');

      const openSpy = vi.spyOn(fs, 'openSync');
      const readSpy = vi.spyOn(fs, 'readFileSync');
      try {
        expect(() => loadManifestFromReleaseInput(badDist)).toThrow(/not valid JSON/i);
        const openAssetCalls = openSpy.mock.calls.filter((call) =>
          String(call[0]).includes('heavy-chunk.js'),
        );
        const readAssetCalls = readSpy.mock.calls.filter((call) =>
          String(call[0]).includes('heavy-chunk.js'),
        );
        expect(openAssetCalls).toEqual([]);
        expect(readAssetCalls).toEqual([]);
      } finally {
        openSpy.mockRestore();
        readSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 14c Retro Audit (Findings #8, #9, #10): rejects invalid UTF-8 manifests across all 3 loaders, normalizes -0 safe ints, and formats null-proto thresholds safely', () => {
    const tmpRoot = makeTempDir('nightcodex-c14c-diff-');
    try {
      // 1. Finding #8: invalid UTF-8 bytes in build-manifest.json must fail closed across manifest-file, dist-dir, and tar-gz loaders
      const validManifest = makeManifest();
      const validJsonBuf = Buffer.from(`${JSON.stringify(validManifest, null, 2)}\n`, 'utf8');
      const nameIdx = validJsonBuf.indexOf(Buffer.from('nightcodex', 'utf8'));
      expect(nameIdx).toBeGreaterThan(0);
      const corruptUtf8Buf = Buffer.from(validJsonBuf);
      corruptUtf8Buf[nameIdx] = 0xff;
      corruptUtf8Buf[nameIdx + 1] = 0xfe;

      const badManifestFile = path.join(tmpRoot, 'corrupt-utf8-manifest.json');
      fs.writeFileSync(badManifestFile, corruptUtf8Buf);
      expect(() => loadManifestFromReleaseInput(badManifestFile)).toThrow(/not valid UTF-8/i);

      const badDistDir = path.join(tmpRoot, 'corrupt-utf8-dist');
      fs.mkdirSync(badDistDir, { recursive: true });
      fs.writeFileSync(path.join(badDistDir, 'build-manifest.json'), corruptUtf8Buf);
      expect(() => loadManifestFromReleaseInput(badDistDir)).toThrow(/not valid UTF-8/i);

      const badTarPath = path.join(tmpRoot, 'corrupt-utf8.tar.gz');
      fs.writeFileSync(
        badTarPath,
        buildDeterministicTarGz([{ path: 'build-manifest.json', content: corruptUtf8Buf }]),
      );
      expect(() => loadManifestFromReleaseInput(badTarPath)).toThrow(/not valid UTF-8/i);

      // 2. Finding #9: -0 safe ints in JSON manifest totals must be normalized to +0 (never leaking -0 into headBytes/deltaBytes)
      const zeroCssManifest = makeManifest({ cssFile: null });
      const negZeroJson = JSON.stringify(zeroCssManifest, null, 2)
        .replace('"cssRawBytes": 0', '"cssRawBytes": -0')
        .replace('"cssGzipBytes": 0', '"cssGzipBytes": -0');
      const negZeroPath = path.join(tmpRoot, 'neg-zero-manifest.json');
      fs.writeFileSync(negZeroPath, negZeroJson, 'utf8');
      const loadedHead = loadManifestFromReleaseInput(negZeroPath);
      const diffRes = diffReleaseManifests(makeManifest({ cssFile: null }), loadedHead.manifest);
      expect(Object.is(diffRes.totalsDiff.cssRawBytes.headBytes, -0)).toBe(false);
      expect(Object.is(diffRes.totalsDiff.cssRawBytes.deltaBytes, -0)).toBe(false);
      expect(Object.is(diffRes.totalsDiff.cssGzipBytes.headBytes, -0)).toBe(false);
      expect(Object.is(diffRes.totalsDiff.cssGzipBytes.deltaBytes, -0)).toBe(false);

      // 3. Finding #10: Object.create(null) / { toString: null } in thresholds must NOT throw TypeError
      expect(() =>
        diffReleaseManifests(validManifest, validManifest, {
          thresholds: { maxJsRawDeltaKb: Object.create(null) as unknown as number },
        }),
      ).toThrow(/Invalid maxJsRawDeltaKb "\[Object\]"/);
      expect(() =>
        diffReleaseManifests(validManifest, validManifest, {
          thresholds: { maxJsGzipDeltaKb: { toString: null } as unknown as number },
        }),
      ).toThrow(/Invalid maxJsGzipDeltaKb "\[Object\]"/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 16b Audit (D1-D4): enforces diff.ts control/Windows/dash path guards, programmatic repoRoot/hostile-input safety, symlink/junction ancestor blocking, and finite/-0 budget math', () => {
    // D1: parseDiffCliArgs rejects leading '-' (including after spaces & '=' form) and ASCII control chars
    for (const [badArgs, expectedRe] of [
      [['--base=--json'], /Option --base requires a non-empty valid path/i],
      [['--base= --json'], /Option --base requires a non-empty valid path/i],
      [['--base', ' --json'], /Option --base requires a non-empty path/i],
      [['--base', 'ok.json', '--head=--json'], /Option --head requires a non-empty valid path/i],
      [['--base', 'ok.json', '--head= --json'], /Option --head requires a non-empty valid path/i],
      [['--base', 'ok.json', '--head', ' --json'], /Option --head requires a non-empty path/i],
      [['--base', 'base\n.json'], /Option --base requires a non-empty path/i],
      [['--base=base\t.json'], /Option --base requires a non-empty valid path/i],
      [['--base', 'ok.json', '--head', 'head\x07.json'], /Option --head requires a non-empty path/i],
      [['--base', 'ok.json', '--head=head\x7f.json'], /Option --head requires a non-empty valid path/i],
      [['base\r.json'], /Positional path argument must be a non-empty valid path/i],
      [['ok.json', 'head\n.json'], /Positional path argument must be a non-empty valid path/i],
    ] as const) {
      expect(() => {
        try {
          parseDiffCliArgs(badArgs, REPO_ROOT);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }, badArgs.join(' ')).toThrow(expectedRe);
    }

    // D1: loadManifestFromReleaseInput rejects ASCII control chars before fs.lstatSync
    expect(() => loadManifestFromReleaseInput('base\n.json')).toThrow(/Release input path/i);
    expect(() => loadManifestFromReleaseInput('base\x7f.json')).toThrow(/Release input path/i);

    const tmpRoot = makeTempDir('nightcodex-diff-c16b-');
    try {
      const baseBundle = makeConsistentReleaseBundle({ packageVersion: '0.1.0', hashTag: 'AAA11111' });
      const headBundle = makeConsistentReleaseBundle({ packageVersion: '0.2.0', hashTag: 'BBB22222' });

      if (process.platform === 'win32') {
        const winBadCases = [
          '\\\\attacker\\share\\rel.tar.gz',
          '//attacker/share/rel.tar.gz',
          '\\\\?\\C:\\rel.tar.gz',
          'C:rel.tar.gz',
          'dir:ads\\base.json',
          'bad*dir\\base.json',
          'bad?dir\\base.json',
          'CON\\base.json',
          'rel.tar.gz.',
          'rel.tar.gz ',
        ] as const;

        for (const badWin of winBadCases) {
          expect(() => parseDiffCliArgs(['--base', badWin], REPO_ROOT), `cli --base:${badWin}`).toThrow(
            /Refusing/i,
          );
          expect(() => parseDiffCliArgs([`--base=${badWin}`], REPO_ROOT), `cli --base=:${badWin}`).toThrow(
            /Refusing/i,
          );
          expect(
            () => parseDiffCliArgs(['--base', 'ok.json', '--head', badWin], REPO_ROOT),
            `cli --head:${badWin}`,
          ).toThrow(/Refusing/i);
          expect(
            () => parseDiffCliArgs(['--base', 'ok.json', `--head=${badWin}`], REPO_ROOT),
            `cli --head=:${badWin}`,
          ).toThrow(/Refusing/i);
          expect(() => parseDiffCliArgs([badWin], REPO_ROOT), `cli pos:${badWin}`).toThrow(/Refusing/i);

          const lstatSpy = vi.spyOn(fs, 'lstatSync');
          try {
            expect(() => loadManifestFromReleaseInput(badWin), `load:${badWin}`).toThrow(/Refusing/i);
            const touchedUnc = lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0])));
            expect(touchedUnc, `UNC path "${badWin}" must never reach fs.lstatSync`).toBe(false);
          } finally {
            lstatSpy.mockRestore();
          }
        }

        // Trailing dot on an existing .tar.gz archive must be rejected before Windows strips '.' & misclassifies as JSON
        const realTarPath = path.join(tmpRoot, 'real-release.tar.gz');
        fs.writeFileSync(realTarPath, makeArchiveFromBundle(baseBundle));
        expect(() => loadManifestFromReleaseInput(`${realTarPath}.`)).toThrow(/Refusing.*dot or whitespace/i);
      }

      // D2: runReleaseDiff rejects non-object options & hostile values cleanly (no raw TypeError), and resolves relative programmatic paths against repoRoot
      const hostileNullProto = Object.create(null) as unknown as string;
      const hostileNullToString = { toString: null } as unknown as string;
      for (const [badOpts, expectedRe] of [
        [undefined, /Release diff options must be a plain object/i],
        [null, /Release diff options must be a plain object/i],
        ['not-an-object', /Release diff options must be a plain object/i],
        [[], /Release diff options must be a plain object/i],
        [{ basePath: hostileNullProto }, /Invalid basePath/i],
        [{ basePath: hostileNullToString }, /Invalid basePath/i],
        [{ basePath: 123 }, /Invalid basePath/i],
        [{ basePath: 'base.json', headPath: hostileNullProto }, /Invalid headPath/i],
        [{ basePath: 'base.json', headPath: hostileNullToString }, /Invalid headPath/i],
        [{ basePath: 'base.json', headPath: 456 }, /Invalid headPath/i],
        [{ basePath: 'base\n.json' }, /Invalid basePath/i],
        [{ basePath: 'base.json', headPath: 'head\t.json' }, /Invalid headPath/i],
      ] as const) {
        expect(() => {
          try {
            runReleaseDiff(badOpts as unknown as Parameters<typeof runReleaseDiff>[0], tmpRoot);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(expectedRe);
      }
      for (const badRoot of [hostileNullProto, hostileNullToString, '', '   ', 'repo\nbad']) {
        expect(() => {
          try {
            runReleaseDiff({ basePath: 'base.json' }, badRoot);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid repoRoot/i);
      }

      // D2: Relative basePath & headPath in programmatic runReleaseDiff resolve against repoRoot (outside process.cwd())
      const customRepo = path.join(tmpRoot, 'custom-repo');
      const relBaseDir = path.join(customRepo, 'rel-base');
      const relHeadDir = path.join(customRepo, 'rel-head');
      fs.mkdirSync(relBaseDir, { recursive: true });
      fs.writeFileSync(
        path.join(relBaseDir, 'build-manifest.json'),
        `${JSON.stringify(baseBundle.manifest, null, 2)}\n`,
        'utf8',
      );
      writeReleaseEntriesToDir(relHeadDir, headBundle.entries);

      const relReport = runReleaseDiff(
        { basePath: 'rel-base/build-manifest.json', headPath: 'rel-head' },
        customRepo,
      );
      expect(relReport.ok).toBe(true);
      expect(relReport.base.inputKind).toBe('manifest-file');
      expect(relReport.head.inputKind).toBe('dist-dir');
      expect(relReport.base.inputPath?.toLowerCase()).toBe(
        path.resolve(customRepo, 'rel-base', 'build-manifest.json').toLowerCase(),
      );
      expect(relReport.head.inputPath?.toLowerCase()).toBe(
        path.resolve(customRepo, 'rel-head').toLowerCase(),
      );

      // D3: loadManifestFromReleaseInput rejects symlink/junction ancestors across manifest-file, dist-dir, and tar-gz
      const realParent = path.join(tmpRoot, 'real-parent');
      const realManifest = path.join(realParent, 'base-manifest.json');
      const realDist = path.join(realParent, 'dist');
      const realArchive = path.join(realParent, 'rel.tar.gz');
      fs.mkdirSync(realParent, { recursive: true });
      fs.writeFileSync(realManifest, `${JSON.stringify(baseBundle.manifest, null, 2)}\n`, 'utf8');
      writeReleaseEntriesToDir(realDist, headBundle.entries);
      fs.writeFileSync(realArchive, makeArchiveFromBundle(baseBundle));

      const linkedParent = path.join(tmpRoot, 'linked-parent');
      fs.symlinkSync(realParent, linkedParent, process.platform === 'win32' ? 'junction' : 'dir');

      expect(() => loadManifestFromReleaseInput(path.join(linkedParent, 'base-manifest.json'))).toThrow(
        /symbolic link|junction/i,
      );
      expect(() => loadManifestFromReleaseInput(path.join(linkedParent, 'dist'))).toThrow(
        /symbolic link|junction/i,
      );
      expect(() => loadManifestFromReleaseInput(path.join(linkedParent, 'rel.tar.gz'))).toThrow(
        /symbolic link|junction/i,
      );

      // R1 #1: Dangling symlink/junction ancestor must be rejected top-down WITHOUT ever calling lstatSync on descendant paths
      const danglingParent = path.join(tmpRoot, 'dangling-parent');
      fs.symlinkSync(
        path.join(tmpRoot, 'does-not-exist-target'),
        danglingParent,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      const danglingTarget = path.join(danglingParent, 'base.json');
      const lstatDanglingSpy = vi.spyOn(fs, 'lstatSync');
      try {
        expect(() => loadManifestFromReleaseInput(danglingTarget)).toThrow(/symbolic link|junction/i);
        const traversedDescendant = lstatDanglingSpy.mock.calls.some(
          (args) => String(args[0]).toLowerCase() === danglingTarget.toLowerCase(),
        );
        expect(traversedDescendant, 'must never lstatSync a path behind a forbidden symlink/junction ancestor').toBe(
          false,
        );
      } finally {
        lstatDanglingSpy.mockRestore();
      }

      // Direct non-symlinked inputs still succeed (and leaf path is lstatSync'd at most once, not twice)
      const leafSpy = vi.spyOn(fs, 'lstatSync');
      try {
        expect(loadManifestFromReleaseInput(realManifest).inputKind).toBe('manifest-file');
        const leafCalls = leafSpy.mock.calls.filter(
          (args) => String(args[0]).toLowerCase() === path.resolve(realManifest).toLowerCase(),
        );
        expect(leafCalls.length).toBe(1);
      } finally {
        leafSpy.mockRestore();
      }
      expect(loadManifestFromReleaseInput(realDist).inputKind).toBe('dist-dir');
      expect(loadManifestFromReleaseInput(realArchive).inputKind).toBe('tar-gz');

      // D4: computeUtilizationPct never returns Infinity on tiny positive limit, and chunkDiffs never leaks -0
      const baseWithRemoved = makeManifest({
        extraFiles: [{ path: 'assets/ephemeral-AAA11111.js', kind: 'js', rawBytes: 1000, gzipBytes: 400 }],
      });
      const headWithoutRemoved = makeManifest();
      const edgeBudgets: ReleaseBudgetConfig = {
        ...DEFAULT_RELEASE_BUDGETS,
        maxTotalJsRawBytes: 1e-306,
        maxTotalJsGzipBytes: 1e-306,
        maxUnknownJsChunkRawBytes: -0,
        maxUnknownJsChunkGzipBytes: -0,
        chunkBudgets: {
          ...DEFAULT_RELEASE_BUDGETS.chunkBudgets,
          ephemeral: { maxRawBytes: -0, maxGzipBytes: -0 },
        },
      };
      const edgeDiff = diffReleaseManifests(baseWithRemoved, headWithoutRemoved, { budgets: edgeBudgets });
      expect(edgeDiff.totalsDiff.budgets.jsRaw.utilizationPct).toBeNull();
      expect(edgeDiff.totalsDiff.budgets.jsGzip.utilizationPct).toBeNull();
      const ephemeralDiff = edgeDiff.chunkDiffs.find((c) => c.chunkName === 'ephemeral');
      expect(ephemeralDiff).toBeDefined();
      expect(Object.is(ephemeralDiff?.rawBudgetBytes, -0)).toBe(false);
      expect(Object.is(ephemeralDiff?.gzipBudgetBytes, -0)).toBe(false);
      expect(Object.is(ephemeralDiff?.rawHeadroomBytes, -0)).toBe(false);
      expect(Object.is(ephemeralDiff?.gzipHeadroomBytes, -0)).toBe(false);
      expect(computeDeltaPct(1e-306, 1000)).toBeNull();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 17b Retro Audit (Findings #2, #4, #7): validates repoRoot in parseDiffCliArgs & runReleaseDiff (including filesystem root) and rejects UTF-8 BOM across all 3 loaders', () => {
    const tmpRoot = makeTempDir('nightcodex-diff-c17b-');
    try {
      const fsRoot = path.parse(tmpRoot).root;
      const hostileA = Object.create(null) as unknown as string;
      const hostileB = { toString: null } as unknown as string;

      // Finding #4 + #2: parseDiffCliArgs & runReleaseDiff repoRoot guards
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
            parseDiffCliArgs(['--help'], badRoot);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/repoRoot/i);
        expect(() => runReleaseDiff({ basePath: null }, badRoot)).toThrow(/repoRoot/i);
      }

      expect(() => parseDiffCliArgs(['--help'], fsRoot)).toThrow(/filesystem root/i);
      expect(() => runReleaseDiff({ basePath: null }, fsRoot)).toThrow(/filesystem root/i);

      if (process.platform === 'win32') {
        for (const [badWin, expectedRe] of [
          ['\\\\attacker\\share\\repo', /UNC|device|forbidden/i],
          ['C:rel-repo', /drive-relative/i],
          ['bad*repo', /illegal Windows/i],
        ] as const) {
          expect(() => parseDiffCliArgs(['--help'], badWin), `cli:${badWin}`).toThrow(expectedRe);
          expect(() => runReleaseDiff({ basePath: null }, badWin), `run:${badWin}`).toThrow(expectedRe);
        }
      }

      // Finding #7: UTF-8 BOM in build-manifest.json must fail across manifest-file, dist-dir, and tar-gz loaders
      const validManifest = makeManifest();
      const bomManifestBuf = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from(`${JSON.stringify(validManifest, null, 2)}\n`, 'utf8'),
      ]);

      const bomFile = path.join(tmpRoot, 'bom-manifest.json');
      fs.writeFileSync(bomFile, bomManifestBuf);
      expect(() => loadManifestFromReleaseInput(bomFile)).toThrow(/not valid JSON/i);

      const bomDist = path.join(tmpRoot, 'bom-dist');
      fs.mkdirSync(bomDist, { recursive: true });
      fs.writeFileSync(path.join(bomDist, 'build-manifest.json'), bomManifestBuf);
      expect(() => loadManifestFromReleaseInput(bomDist)).toThrow(/not valid JSON/i);

      const bomTar = path.join(tmpRoot, 'bom.tar.gz');
      fs.writeFileSync(
        bomTar,
        buildDeterministicTarGz([{ path: 'build-manifest.json', content: bomManifestBuf }]),
      );
      expect(() => loadManifestFromReleaseInput(bomTar)).toThrow(/not valid JSON/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 17e Deep Spot-Check (F7): loadManifestFromReleaseInput, diffReleaseManifests, and runReleaseDiff fail closed on non-plain options and explicit null/non-plain budgets', () => {
    const tmpRoot = makeTempDir('nightcodex-diff-c17e-');
    try {
      const validManifest = makeManifest();
      const validFile = path.join(tmpRoot, 'build-manifest.json');
      fs.writeFileSync(validFile, `${JSON.stringify(validManifest, null, 2)}\n`, 'utf8');

      for (const badOpts of [null, 'bad', 123, []]) {
        expect(() =>
          loadManifestFromReleaseInput(
            validFile,
            badOpts as unknown as Parameters<typeof loadManifestFromReleaseInput>[1],
          ),
        ).toThrow(/Invalid load options/i);

        expect(() =>
          diffReleaseManifests(
            validManifest,
            validManifest,
            badOpts as unknown as Parameters<typeof diffReleaseManifests>[2],
          ),
        ).toThrow(/Invalid diff options/i);
      }

      for (const badBudgets of [null, 'bad', 42, []]) {
        expect(() =>
          diffReleaseManifests(validManifest, validManifest, {
            budgets: badBudgets as unknown as Parameters<typeof diffReleaseManifests>[2] extends infer O
              ? O extends { readonly budgets?: infer B }
                ? B
                : never
              : never,
          }),
        ).toThrow(/Invalid budgets option/i);

        expect(() =>
          runReleaseDiff(
            {
              basePath: validFile,
              headPath: validFile,
              budgets: badBudgets as unknown as NonNullable<
                Parameters<typeof diffReleaseManifests>[2]
              >['budgets'],
            },
            tmpRoot,
          ),
        ).toThrow(/Invalid budgets option/i);
      }

      for (const badSub of [null, 'bad', 123, []]) {
        expect(() =>
          diffReleaseManifests(validManifest, validManifest, {
            thresholds: badSub as unknown as NonNullable<
              Parameters<typeof diffReleaseManifests>[2]
            >['thresholds'],
          }),
        ).toThrow(/Invalid thresholds option/i);
      }

      // R1 P2 #5: non-boolean failOnBudget and invalid/hostile baseMeta/headMeta fields must fail closed
      for (const badFailOnBudget of ['true', 'yes', 1, null]) {
        expect(() =>
          diffReleaseManifests(validManifest, validManifest, {
            thresholds: { failOnBudget: badFailOnBudget as unknown as boolean },
          }),
        ).toThrow(/Invalid failOnBudget/i);

        expect(() =>
          runReleaseDiff(
            {
              basePath: validFile,
              headPath: validFile,
              failOnBudget: badFailOnBudget as unknown as boolean,
            },
            tmpRoot,
          ),
        ).toThrow(/Invalid failOnBudget/i);
      }

      for (const badMeta of [
        { inputPath: Object.create(null), inputKind: 'dist-dir' },
        { inputPath: '', inputKind: 'dist-dir' },
        { inputPath: 'dist\nbad', inputKind: 'dist-dir' },
        { inputPath: 'dist', inputKind: 'invalid-kind' },
        { inputPath: 'dist', inputKind: Object.create(null) },
      ]) {
        expect(() =>
          diffReleaseManifests(validManifest, validManifest, {
            baseMeta: badMeta as unknown as NonNullable<
              Parameters<typeof diffReleaseManifests>[2]
            >['baseMeta'],
          }),
        ).toThrow(/Invalid baseMeta/i);

        expect(() =>
          diffReleaseManifests(validManifest, validManifest, {
            headMeta: badMeta as unknown as NonNullable<
              Parameters<typeof diffReleaseManifests>[2]
            >['headMeta'],
          }),
        ).toThrow(/Invalid headMeta/i);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

function makeSyntheticBundlePng(width: number, height: number, extraPayloadBytes: number = 96): Buffer {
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
    buf[i] = (i * 31 + 11) & 0xff;
  }
  return buf;
}

interface SyntheticHandoffFixture {
  readonly bundleDir: string;
  readonly archivePath: string;
  readonly sha256FilePath: string;
  readonly receiptPath: string;
  readonly packageVersion: string;
  readonly aggregateSha256: string;
  readonly archiveSha256: string;
  readonly entries: readonly TarInputEntry[];
}

function createSyntheticVerifiedArchiveFixture(
  outDir: string,
  opts?: {
    readonly packageVersion?: string;
    readonly variantTag?: string;
    readonly extraSimCoreBytes?: number;
  },
): {
  readonly archivePath: string;
  readonly sha256FilePath: string;
  readonly archiveSha256: string;
  readonly aggregateSha256: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly fileCount: number;
  readonly archiveBytes: number;
  readonly entries: readonly TarInputEntry[];
} {
  const packageName = 'nightcodex';
  const packageVersion = opts?.packageVersion ?? '0.1.0';
  const variantTag = opts?.variantTag ?? 'c18-v1';
  const extraSimCoreBytes = opts?.extraSimCoreBytes ?? 0;

  const baseFiles = new Map<string, Buffer>();
  const viteManifest: Record<string, unknown> = {
    'index.html': {
      file: 'assets/index-AAA11111.js',
      src: 'index.html',
      isEntry: true,
      css: ['assets/index-CCC11111.css'],
      imports: REQUIRED_CHUNKS.filter((p) => p !== 'index').map((p) => `_${p}`),
    },
  };

  for (const prefix of REQUIRED_CHUNKS) {
    const filePath = `assets/${prefix}-AAA11111.js`;
    const padding = prefix === 'sim-core' && extraSimCoreBytes > 0 ? 'x'.repeat(extraSimCoreBytes) : '';
    const body =
      prefix === 'vendor-phaser'
        ? `/* Phaser 3.90.0 banner https://phaser.io (${variantTag}) */\nexport const phaserCore = 1;\n`
        : `export const chunk_${prefix.replace(/-/g, '_')} = "${variantTag}${padding}";\n`;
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
  const filesMeta: ArtifactFileEntry[] = sortedPaths.map((relPath) => {
    const buf = baseFiles.get(relPath);
    if (buf === undefined) {
      throw new Error(`Missing synthetic buffer for ${relPath}`);
    }
    const rawBytes = buf.byteLength;
    const gzipBytes = zlib.gzipSync(buf, { level: 9 }).byteLength;
    const kind = classifyArtifactKind(relPath);
    return {
      path: relPath,
      kind,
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

  const sumBy = (pred: (f: ArtifactFileEntry) => boolean) => {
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
  const entries: TarInputEntry[] = [...baseFiles.entries()].map(([p, content]) => ({
    path: p,
    content,
  }));

  fs.mkdirSync(outDir, { recursive: true });
  const filename = `${packageName}-${packageVersion}.tar.gz`;
  const archivePath = path.join(outDir, filename);
  const sha256FilePath = `${archivePath}.sha256`;
  const gzBuf = buildDeterministicTarGz(entries);
  const archiveSha256 = sha256Hex(gzBuf);
  fs.writeFileSync(archivePath, gzBuf);
  fs.writeFileSync(sha256FilePath, formatSha256FileLine(archiveSha256, filename), 'utf8');

  const check = verifyReleaseArchive({ archivePath, sha256FilePath });
  if (!check.ok || !check.budgetsOk) {
    throw new Error(`Synthetic verified archive invalid: ${check.errors.join('; ')}`);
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
    entries,
  };
}

function buildSyntheticReceiptJson(params: {
  readonly archive: ReturnType<typeof createSyntheticVerifiedArchiveFixture>;
  readonly archivePathOverride?: string;
  readonly sha256PathOverride?: string;
  readonly screenshotsDir?: string | null;
}): Record<string, unknown> {
  const archPath = params.archivePathOverride ?? params.archive.archivePath;
  const shaPath = params.sha256PathOverride ?? params.archive.sha256FilePath;
  let shotsObj: Record<string, unknown> | null = null;
  if (params.screenshotsDir !== undefined && params.screenshotsDir !== null) {
    fs.mkdirSync(params.screenshotsDir, { recursive: true });
    const specs: ReadonlyArray<{ readonly kind: 'explore' | 'battle' | 'final'; readonly filename: string; readonly extra: number }> = [
      { kind: 'explore', filename: 'nightcodex-explore.png', extra: 120 },
      { kind: 'battle', filename: 'nightcodex-battle.png', extra: 180 },
      { kind: 'final', filename: 'nightcodex-final.png', extra: 240 },
    ];
    const shotFiles = specs.map((spec) => {
      const png = makeSyntheticBundlePng(1280, 720, spec.extra);
      const fp = path.join(params.screenshotsDir as string, spec.filename);
      fs.writeFileSync(fp, png);
      return {
        kind: spec.kind,
        filename: spec.filename,
        filePath: fp,
        sourceTag: `tag-${spec.kind}`,
        bytes: png.byteLength,
      };
    });
    shotsObj = {
      passed: true,
      timestamp: '2026-12-13T12:00:00.000Z',
      outputDir: params.screenshotsDir,
      files: shotFiles,
      errorCount: 0,
      desyncErrorCount: 0,
      failureReasons: [],
    };
  }
  const includeSmoke = shotsObj !== null;
  return {
    ok: true,
    mode: 'full',
    repoRoot: REPO_ROOT,
    outDir: path.join(REPO_ROOT, 'dist'),
    releaseDir: path.dirname(archPath),
    outFile: null,
    reportOutPath: null,
    archivePath: archPath,
    sha256FilePath: shaPath,
    archiveSha256: params.archive.archiveSha256,
    aggregateSha256: params.archive.aggregateSha256,
    packageName: params.archive.packageName,
    packageVersion: params.archive.packageVersion,
    wallDurationMs: 420.5,
    steps: [
      { id: 'preflight', label: 'Release Preflight', status: 'passed', ok: true, durationMs: 100, summary: 'PASS', errors: [] },
      { id: 'pack', label: 'Deterministic Pack', status: 'passed', ok: true, durationMs: 40, summary: 'PASS', errors: [] },
      { id: 'verify-archive', label: 'Independent Archive Verify', status: 'passed', ok: true, durationMs: 30, summary: 'PASS', errors: [] },
      { id: 'diff', label: 'Cross-Release Diff', status: 'skipped', ok: true, durationMs: 0, summary: 'SKIPPED', errors: [] },
      { id: 'smoke', label: 'Live Preview Smoke', status: includeSmoke ? 'passed' : 'skipped', ok: true, durationMs: includeSmoke ? 250 : 0, summary: includeSmoke ? 'PASS' : 'SKIPPED', errors: [] },
    ],
    preflight: {
      ok: true,
      mode: 'full',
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
      archivePath: archPath,
      sha256FilePath: shaPath,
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
      archivePath: archPath,
      sha256FilePath: shaPath,
      archiveBytes: params.archive.archiveBytes,
      archiveSha256: params.archive.archiveSha256,
      packageName: params.archive.packageName,
      packageVersion: params.archive.packageVersion,
      fileCount: params.archive.fileCount,
      aggregateSha256: params.archive.aggregateSha256,
      budgetsOk: true,
      errors: [],
    },
    diff: null,
    smoke: includeSmoke
      ? {
          ok: true,
          archive: {
            archivePath: archPath,
            sha256FilePath: shaPath,
            archiveSha256: params.archive.archiveSha256,
            aggregateSha256: params.archive.aggregateSha256,
            fileCount: params.archive.fileCount,
          },
          rootPreview: {
            ok: true,
            screenshots: shotsObj,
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

function createSyntheticHandoffBundle(
  workRoot: string,
  bundleName: string,
  opts?: {
    readonly packageVersion?: string;
    readonly variantTag?: string;
    readonly extraSimCoreBytes?: number;
    readonly withScreenshots?: boolean;
  },
): SyntheticHandoffFixture {
  const srcDir = path.join(workRoot, `src-${bundleName}`);
  const archive = createSyntheticVerifiedArchiveFixture(srcDir, opts);
  const shotsDir = opts?.withScreenshots ? path.join(srcDir, 'screens') : null;
  const srcReceiptPath = path.join(srcDir, 'receipt.json');
  const receiptObj = buildSyntheticReceiptJson({ archive, screenshotsDir: shotsDir });
  fs.writeFileSync(srcReceiptPath, `${JSON.stringify(receiptObj, null, 2)}\n`, 'utf8');

  const bundleDir = path.join(workRoot, bundleName);
  const bundled = bundleReleaseArtifacts({
    receiptPath: srcReceiptPath,
    outDir: bundleDir,
  });
  if (!bundled.ok) {
    throw new Error(`Failed to build synthetic handoff bundle: ${bundled.errors.join('; ')}`);
  }
  return {
    bundleDir,
    archivePath: bundled.archivePath,
    sha256FilePath: bundled.sha256FilePath,
    receiptPath: bundled.receiptPath,
    packageVersion: archive.packageVersion,
    aggregateSha256: archive.aggregateSha256,
    archiveSha256: archive.archiveSha256,
    entries: archive.entries,
  };
}

function createMinimalRelocatedBundle(
  bundleDir: string,
  opts?: {
    readonly packageVersion?: string;
    readonly variantTag?: string;
    readonly extraSimCoreBytes?: number;
    readonly withScreenshots?: boolean;
  },
): SyntheticHandoffFixture {
  const archive = createSyntheticVerifiedArchiveFixture(bundleDir, opts);
  const filename = path.basename(archive.archivePath);
  const shotsDir = opts?.withScreenshots ? path.join(bundleDir, 'screens') : null;
  const receiptObj = buildSyntheticReceiptJson({
    archive,
    archivePathOverride: `/ci-runner/old/${filename}`,
    sha256PathOverride: `/ci-runner/old/${filename}.sha256`,
    screenshotsDir: shotsDir,
  });
  const receiptPath = path.join(bundleDir, 'receipt.json');
  fs.writeFileSync(receiptPath, `${JSON.stringify(receiptObj, null, 2)}\n`, 'utf8');
  return {
    bundleDir,
    archivePath: archive.archivePath,
    sha256FilePath: archive.sha256FilePath,
    receiptPath,
    packageVersion: archive.packageVersion,
    aggregateSha256: archive.aggregateSha256,
    archiveSha256: archive.archiveSha256,
    entries: archive.entries,
  };
}

describe('Commit 18 — direct handoff bundle directory support (bundle-dir)', () => {
  it('loads full bundle:release handoff dirs (with/without screenshots) & minimal relocated bundles, matches direct tar.gz diffs identically, supports repoRoot-relative bundle-dir, and passes CLI subprocess E2E', () => {
    const tmpRoot = makeTempDir('nightcodex-diff-c18-happy-');
    try {
      const realBase = fs.realpathSync(tmpRoot);
      const handoffV1 = createSyntheticHandoffBundle(realBase, 'handoff-v1', {
        packageVersion: '0.1.0',
        variantTag: 'v1',
      });
      const handoffV2 = createSyntheticHandoffBundle(realBase, 'handoff-v2-screens', {
        packageVersion: '0.2.0',
        variantTag: 'v2',
        extraSimCoreBytes: 12_000,
        withScreenshots: true,
      });
      const relocatedMin = createMinimalRelocatedBundle(path.join(realBase, 'relocated-min'), {
        packageVersion: '0.1.0',
        variantTag: 'v1',
      });
      const distV2 = path.join(realBase, 'dist-v2');
      writeReleaseEntriesToDir(distV2, handoffV2.entries);

      // 1. Direct loader equivalence across bundle-dir, bundle-dir+screens, relocated-min, and nested .tar.gz
      const loadedV1 = loadManifestFromReleaseInput(handoffV1.bundleDir);
      const loadedV1Tar = loadManifestFromReleaseInput(handoffV1.archivePath);
      expect(loadedV1.inputKind).toBe('bundle-dir');
      expect(loadedV1.resolvedPath).toBe(path.resolve(handoffV1.bundleDir));
      expect(loadedV1.manifest).toEqual(loadedV1Tar.manifest);

      const loadedV2 = loadManifestFromReleaseInput(handoffV2.bundleDir);
      const loadedV2Tar = loadManifestFromReleaseInput(handoffV2.archivePath);
      expect(loadedV2.inputKind).toBe('bundle-dir');
      expect(loadedV2.manifest).toEqual(loadedV2Tar.manifest);

      const loadedMin = loadManifestFromReleaseInput(relocatedMin.bundleDir);
      expect(loadedMin.inputKind).toBe('bundle-dir');
      expect(loadedMin.manifest).toEqual(loadedV1Tar.manifest);

      // 2. Cross-format diffs: bundle-dir vs dist-dir, tar-gz vs bundle-dir, bundle-dir vs bundle-dir
      const diffBundleVsDist = runReleaseDiff({ basePath: handoffV1.bundleDir, headPath: distV2 });
      const diffTarVsBundle = runReleaseDiff({ basePath: handoffV1.archivePath, headPath: handoffV2.bundleDir });
      const diffBundleVsBundle = runReleaseDiff({
        basePath: handoffV1.bundleDir,
        headPath: handoffV2.bundleDir,
      });
      const diffTarVsTar = runReleaseDiff({
        basePath: handoffV1.archivePath,
        headPath: handoffV2.archivePath,
      });

      expect(diffBundleVsDist.base.inputKind).toBe('bundle-dir');
      expect(diffBundleVsDist.head.inputKind).toBe('dist-dir');
      expect(diffTarVsBundle.base.inputKind).toBe('tar-gz');
      expect(diffTarVsBundle.head.inputKind).toBe('bundle-dir');
      expect(diffBundleVsBundle.base.inputKind).toBe('bundle-dir');
      expect(diffBundleVsBundle.head.inputKind).toBe('bundle-dir');

      for (const candidate of [diffBundleVsDist, diffTarVsBundle, diffBundleVsBundle]) {
        expect(candidate.chunkDiffs).toEqual(diffTarVsTar.chunkDiffs);
        expect(candidate.nonJsFileDiffs).toEqual(diffTarVsTar.nonJsFileDiffs);
        expect(candidate.totalsDiff).toEqual(diffTarVsTar.totalsDiff);
        expect(candidate.summary).toEqual(diffTarVsTar.summary);
        expect(candidate.headBudgets).toEqual(diffTarVsTar.headBudgets);
        expect(candidate.gates).toEqual(diffTarVsTar.gates);
      }

      // 3. Programmatic repoRoot-relative bundle-dir in runReleaseDiff (Reconciliation §2 P2)
      const relReport = runReleaseDiff(
        { basePath: 'handoff-v1', headPath: 'handoff-v2-screens' },
        realBase,
      );
      expect(relReport.ok).toBe(true);
      expect(relReport.base.inputKind).toBe('bundle-dir');
      expect(relReport.head.inputKind).toBe('bundle-dir');
      expect(relReport.totalsDiff).toEqual(diffTarVsTar.totalsDiff);

      // 4. Human report & usage wording
      const human = formatDiffHumanReport(diffBundleVsBundle);
      expect(human).toContain('(bundle-dir:');
      const usage = formatDiffUsage();
      expect(usage).toMatch(/receipt\.json/i);
      expect(usage).toMatch(/handoff bundle/i);

      // 5. CLI subprocess E2E: positional bundle-dir vs dist-dir (PASS) & tight gate (FAIL/PASS)
      const cliPass = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          DIFF_CLI_PATH,
          handoffV1.bundleDir,
          distV2,
          '--fail-on-budget',
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(cliPass.error).toBeUndefined();
      expect(cliPass.status, `stderr=${cliPass.stderr}\nstdout=${cliPass.stdout}`).toBe(0);
      expect(stripNodeExperimentalWarnings(cliPass.stderr)).toBe('');
      const parsedCliPass = JSON.parse(cliPass.stdout) as ReleaseDiffReport;
      expect(parsedCliPass.ok).toBe(true);
      expect(parsedCliPass.base.inputKind).toBe('bundle-dir');
      expect(parsedCliPass.head.inputKind).toBe('dist-dir');

      const cliTightFail = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          DIFF_CLI_PATH,
          handoffV1.bundleDir,
          handoffV2.bundleDir,
          '--max-js-raw-delta-kb',
          '1',
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(cliTightFail.status).toBe(1);
      const parsedTightFail = JSON.parse(cliTightFail.stdout) as ReleaseDiffReport;
      expect(parsedTightFail.ok).toBe(false);
      expect(parsedTightFail.gates.failures.some((f) => /max-js-raw-delta-kb/i.test(f))).toBe(true);

      const cliLoosePass = spawnSync(
        process.execPath,
        [
          '--import',
          TS_LOADER_SPEC,
          DIFF_CLI_PATH,
          handoffV1.bundleDir,
          handoffV2.bundleDir,
          '--max-js-raw-delta-kb',
          '50',
          '--json',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(cliLoosePass.status).toBe(0);
      expect(verifySha256SumsManifest(handoffV1.bundleDir).ok).toBe(true);
      expect(verifySha256SumsManifest(handoffV2.bundleDir).ok).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('enforces zero-ambiguity directory detection, exact filename/screens casing, cryptographic tampering/SHA256SUMS/inventory parity, symlink/junction guards, and maxReceiptBytes/maxArchiveBytes/maxManifestBytes caps', () => {
    const tmpRoot = makeTempDir('nightcodex-diff-c18-sec-');
    try {
      const realBase = fs.realpathSync(tmpRoot);
      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';

      const validHandoff = createSyntheticHandoffBundle(realBase, 'valid-handoff', {
        packageVersion: '0.1.0',
        variantTag: 'sec-v1',
        withScreenshots: true,
      });
      const validV2Archive = createSyntheticVerifiedArchiveFixture(path.join(realBase, 'v2-src'), {
        packageVersion: '0.2.0',
        variantTag: 'sec-v2',
      });

      // 1. Ambiguous directory (both build-manifest.json and receipt.json / RECEIPT.JSON) -> zero silent precedence
      const ambigExact = path.join(realBase, 'ambig-exact');
      fs.cpSync(validHandoff.bundleDir, ambigExact, { recursive: true });
      fs.writeFileSync(path.join(ambigExact, 'build-manifest.json'), '{}', 'utf8');
      expect(() => loadManifestFromReleaseInput(ambigExact)).toThrow(/ambiguous/i);

      const ambigMiscased = path.join(realBase, 'ambig-miscased');
      fs.mkdirSync(ambigMiscased, { recursive: true });
      fs.writeFileSync(path.join(ambigMiscased, 'build-manifest.json'), '{}', 'utf8');
      fs.writeFileSync(path.join(ambigMiscased, 'RECEIPT.JSON'), '{}', 'utf8');
      expect(() => loadManifestFromReleaseInput(ambigMiscased)).toThrow(/ambiguous/i);

      // 2. Mis-cased RECEIPT.JSON (no build-manifest.json) & mis-cased sha256sums
      const miscasedReceiptDir = path.join(realBase, 'miscased-receipt');
      fs.cpSync(validHandoff.bundleDir, miscasedReceiptDir, { recursive: true });
      fs.renameSync(path.join(miscasedReceiptDir, 'receipt.json'), path.join(miscasedReceiptDir, 'tmp-r.json'));
      fs.renameSync(path.join(miscasedReceiptDir, 'tmp-r.json'), path.join(miscasedReceiptDir, 'RECEIPT.JSON'));
      expect(() => loadManifestFromReleaseInput(miscasedReceiptDir)).toThrow(/mis-cased/i);

      const miscasedSumsDir = path.join(realBase, 'miscased-sums');
      fs.cpSync(validHandoff.bundleDir, miscasedSumsDir, { recursive: true });
      fs.renameSync(
        path.join(miscasedSumsDir, SHA256SUMS_FILENAME),
        path.join(miscasedSumsDir, 'tmp-sums'),
      );
      fs.renameSync(path.join(miscasedSumsDir, 'tmp-sums'), path.join(miscasedSumsDir, 'sha256sums'));
      expect(() => loadManifestFromReleaseInput(miscasedSumsDir)).toThrow(/mis-cased.*SHA256SUMS/i);

      // 3. Mis-cased archive & mis-cased screens/ directory
      const miscasedArchDir = path.join(realBase, 'miscased-arch');
      fs.cpSync(validHandoff.bundleDir, miscasedArchDir, { recursive: true });
      const archBase = path.basename(validHandoff.archivePath);
      fs.renameSync(path.join(miscasedArchDir, archBase), path.join(miscasedArchDir, 'tmp.tar.gz'));
      fs.renameSync(path.join(miscasedArchDir, 'tmp.tar.gz'), path.join(miscasedArchDir, archBase.toUpperCase()));
      expect(() => loadManifestFromReleaseInput(miscasedArchDir)).toThrow(
        /casing|missing|unexpected file/i,
      );

      const miscasedScreensDir = path.join(realBase, 'miscased-screens');
      fs.cpSync(validHandoff.bundleDir, miscasedScreensDir, { recursive: true });
      fs.renameSync(path.join(miscasedScreensDir, 'screens'), path.join(miscasedScreensDir, 'tmp-screens'));
      fs.renameSync(path.join(miscasedScreensDir, 'tmp-screens'), path.join(miscasedScreensDir, 'SCREENS'));
      expect(() => loadManifestFromReleaseInput(miscasedScreensDir)).toThrow(
        /casing|containment|missing|unexpected/i,
      );

      // 4. Tampered .tar.gz (1 byte flipped)
      const tamperedTarDir = path.join(realBase, 'tampered-tar');
      fs.cpSync(validHandoff.bundleDir, tamperedTarDir, { recursive: true });
      const tArchPath = path.join(tamperedTarDir, archBase);
      const tBuf = fs.readFileSync(tArchPath);
      tBuf[tBuf.byteLength - 1] = (tBuf[tBuf.byteLength - 1] ?? 0) ^ 0xff;
      fs.writeFileSync(tArchPath, tBuf);
      expect(() => loadManifestFromReleaseInput(tamperedTarDir)).toThrow(/SHA-256 mismatch/i);

      // 5. Swapped valid v0.2.0 .tar.gz + v0.2.0 .sha256 inside v0.1.0 minimal relocated bundle (no SHA256SUMS)
      const swappedMinDir = path.join(realBase, 'swapped-min');
      const minBundle = createMinimalRelocatedBundle(swappedMinDir, { packageVersion: '0.1.0', variantTag: 'orig' });
      fs.copyFileSync(validV2Archive.archivePath, minBundle.archivePath);
      fs.writeFileSync(
        minBundle.sha256FilePath,
        formatSha256FileLine(validV2Archive.archiveSha256, path.basename(minBundle.archivePath)),
        'utf8',
      );
      expect(() => loadManifestFromReleaseInput(swappedMinDir)).toThrow(
        /archiveSha256 mismatch|mismatch/i,
      );

      // 6. Forged receipt with ok:false, missing .sha256, tampered RELEASE_NOTES.md, stray file, corrupt PNG
      const forgedFailDir = path.join(realBase, 'forged-ok-false');
      const forgedMin = createMinimalRelocatedBundle(forgedFailDir);
      const forgedObj = JSON.parse(fs.readFileSync(forgedMin.receiptPath, 'utf8')) as Record<string, unknown>;
      forgedObj['ok'] = false;
      fs.writeFileSync(forgedMin.receiptPath, `${JSON.stringify(forgedObj, null, 2)}\n`, 'utf8');
      expect(() => loadManifestFromReleaseInput(forgedFailDir)).toThrow(/Receipt reports ok=false/i);

      const missingShaDir = path.join(realBase, 'missing-sha');
      fs.cpSync(validHandoff.bundleDir, missingShaDir, { recursive: true });
      fs.rmSync(path.join(missingShaDir, path.basename(validHandoff.sha256FilePath)));
      expect(() => loadManifestFromReleaseInput(missingShaDir)).toThrow(
        /\.sha256.*missing|checksum.*missing|cannot be inspected|does not exist/i,
      );

      const tamperedNotesDir = path.join(realBase, 'tampered-notes');
      fs.cpSync(validHandoff.bundleDir, tamperedNotesDir, { recursive: true });
      fs.appendFileSync(path.join(tamperedNotesDir, RELEASE_NOTES_FILENAME), '\ntampered\n', 'utf8');
      expect(() => loadManifestFromReleaseInput(tamperedNotesDir)).toThrow(
        /SHA-256 mismatch.*RELEASE_NOTES\.md|RELEASE_NOTES\.md.*SHA-256 mismatch/i,
      );

      const strayFileDir = path.join(realBase, 'stray-file');
      fs.cpSync(validHandoff.bundleDir, strayFileDir, { recursive: true });
      fs.writeFileSync(path.join(strayFileDir, 'extra.txt'), 'unlisted\n', 'utf8');
      expect(() => loadManifestFromReleaseInput(strayFileDir)).toThrow(
        /unexpected file.*extra\.txt|extra\.txt.*unexpected/i,
      );

      const corruptPngDir = path.join(realBase, 'corrupt-png');
      createMinimalRelocatedBundle(corruptPngDir, { withScreenshots: true });
      fs.writeFileSync(path.join(corruptPngDir, 'screens', 'nightcodex-explore.png'), 'not-a-png', 'utf8');
      expect(() => loadManifestFromReleaseInput(corruptPngDir)).toThrow(/PNG|signature|truncated/i);

      // 7. Symlink/junction guards & directory-type receipt.json & inner junction
      const linkToBundle = path.join(realBase, 'link-to-bundle');
      fs.symlinkSync(validHandoff.bundleDir, linkToBundle, dirLinkType);
      expect(() => loadManifestFromReleaseInput(linkToBundle)).toThrow(/symbolic link/i);

      const parentHost = path.join(realBase, 'parent-host');
      fs.mkdirSync(parentHost, { recursive: true });
      fs.cpSync(validHandoff.bundleDir, path.join(parentHost, 'nested-bundle'), { recursive: true });
      const linkParent = path.join(realBase, 'link-parent');
      fs.symlinkSync(parentHost, linkParent, dirLinkType);
      expect(() => loadManifestFromReleaseInput(path.join(linkParent, 'nested-bundle'))).toThrow(
        /symbolic link\/junction ancestor/i,
      );

      const dirReceiptBundle = path.join(realBase, 'dir-receipt-bundle');
      fs.mkdirSync(path.join(dirReceiptBundle, 'receipt.json'), { recursive: true });
      expect(() => loadManifestFromReleaseInput(dirReceiptBundle)).toThrow(/regular file/i);

      const innerJunctionDir = path.join(realBase, 'inner-junction');
      fs.cpSync(validHandoff.bundleDir, innerJunctionDir, { recursive: true });
      const outsideTarget = path.join(realBase, 'outside-target');
      fs.mkdirSync(outsideTarget, { recursive: true });
      fs.symlinkSync(outsideTarget, path.join(innerJunctionDir, 'evil-link'), dirLinkType);
      expect(() => loadManifestFromReleaseInput(innerJunctionDir)).toThrow(
        /symbolic link.*evil-link|evil-link.*symbolic link/i,
      );

      // 8. maxReceiptBytes / maxArchiveBytes / maxManifestBytes cap validation & enforcement
      for (const badCap of [0, -1, Number.NaN, 1.5]) {
        expect(() =>
          loadManifestFromReleaseInput(validHandoff.bundleDir, { maxReceiptBytes: badCap }),
        ).toThrow(/maxReceiptBytes must be a positive safe integer/i);
      }
      expect(() =>
        loadManifestFromReleaseInput(validHandoff.bundleDir, { maxReceiptBytes: 64 }),
      ).toThrow(/exceeds maximum allowed size|size.*outside allowed bounds/i);
      expect(() =>
        loadManifestFromReleaseInput(validHandoff.bundleDir, { maxArchiveBytes: 64 }),
      ).toThrow(/exceeds safety cap|exceeds.*cap|size.*outside allowed bounds/i);
      expect(() =>
        loadManifestFromReleaseInput(validHandoff.bundleDir, { maxManifestBytes: 64 }),
      ).toThrow(/build-manifest\.json.*size|bounds/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 18 R1 Audit (P2 #2, #3, #4): allows screenshots larger than lowered archive/receipt caps, avoids duplicate level-9 gzip recompression on bundle-dir, forwards maxReceiptBytes in runReleaseDiff, and accepts bundle-dir meta in diffReleaseManifests', () => {
    const tmpRoot = makeTempDir('nightcodex-diff-c18-r1-');
    try {
      const realBase = fs.realpathSync(tmpRoot);

      // P2 #2: Valid handoff bundle with a 96 KiB PNG must succeed even when caller lowers maxArchiveBytes & maxReceiptBytes to 32 KiB
      const largeShotSrc = path.join(realBase, 'src-large-shot');
      const largeShotArchive = createSyntheticVerifiedArchiveFixture(largeShotSrc, {
        packageVersion: '0.1.0',
        variantTag: 'large-shot',
      });
      const largeShotsDir = path.join(largeShotSrc, 'screens');
      fs.mkdirSync(largeShotsDir, { recursive: true });
      const shotSpecs: ReadonlyArray<{ readonly kind: 'explore' | 'battle' | 'final'; readonly filename: string; readonly extra: number }> = [
        { kind: 'explore', filename: 'nightcodex-explore.png', extra: 96 * 1024 },
        { kind: 'battle', filename: 'nightcodex-battle.png', extra: 1024 },
        { kind: 'final', filename: 'nightcodex-final.png', extra: 1024 },
      ];
      const shotEntries = shotSpecs.map((spec) => {
        const png = makeSyntheticBundlePng(1280, 720, spec.extra);
        const fp = path.join(largeShotsDir, spec.filename);
        fs.writeFileSync(fp, png);
        return {
          kind: spec.kind,
          filename: spec.filename,
          filePath: fp,
          sourceTag: `tag-${spec.kind}`,
          bytes: png.byteLength,
        };
      });
      const receiptObj = buildSyntheticReceiptJson({ archive: largeShotArchive });
      const receiptWithLargeShots: Record<string, unknown> = {
        ...receiptObj,
        steps: [
          { id: 'preflight', label: 'Release Preflight', status: 'passed', ok: true, durationMs: 100, summary: 'PASS', errors: [] },
          { id: 'pack', label: 'Deterministic Pack', status: 'passed', ok: true, durationMs: 40, summary: 'PASS', errors: [] },
          { id: 'verify-archive', label: 'Independent Archive Verify', status: 'passed', ok: true, durationMs: 30, summary: 'PASS', errors: [] },
          { id: 'diff', label: 'Cross-Release Diff', status: 'skipped', ok: true, durationMs: 0, summary: 'SKIPPED', errors: [] },
          { id: 'smoke', label: 'Live Preview Smoke', status: 'passed', ok: true, durationMs: 250, summary: 'PASS', errors: [] },
        ],
        smoke: {
          ok: true,
          archive: {
            archivePath: largeShotArchive.archivePath,
            sha256FilePath: largeShotArchive.sha256FilePath,
            archiveSha256: largeShotArchive.archiveSha256,
            aggregateSha256: largeShotArchive.aggregateSha256,
            fileCount: largeShotArchive.fileCount,
          },
          rootPreview: {
            ok: true,
            screenshots: {
              passed: true,
              timestamp: '2026-12-13T12:00:00.000Z',
              outputDir: largeShotsDir,
              files: shotEntries,
              errorCount: 0,
              desyncErrorCount: 0,
              failureReasons: [],
            },
          },
          subpath: { ok: true },
          devParitySkipped: true,
          devParity: null,
          failureReasons: [],
        },
      };
      const srcReceiptPath = path.join(largeShotSrc, 'receipt.json');
      fs.writeFileSync(srcReceiptPath, `${JSON.stringify(receiptWithLargeShots, null, 2)}\n`, 'utf8');
      const largeShotBundleDir = path.join(realBase, 'large-shot-handoff');
      const bundled = bundleReleaseArtifacts({ receiptPath: srcReceiptPath, outDir: largeShotBundleDir });
      expect(bundled.ok, bundled.errors.join('; ')).toBe(true);

      const loadedTightCaps = loadManifestFromReleaseInput(largeShotBundleDir, {
        maxArchiveBytes: 32 * 1024,
        maxReceiptBytes: 32 * 1024,
      });
      expect(loadedTightCaps.inputKind).toBe('bundle-dir');
      expect(loadedTightCaps.manifest.aggregateSha256).toBe(largeShotArchive.aggregateSha256);

      // P2 #3: Loading a verified bundle-dir must NOT run a redundant 2nd level-9 zlib.gzipSync pass on every file
      const gzipSpy = vi.spyOn(zlib, 'gzipSync');
      try {
        const loadedOnce = loadManifestFromReleaseInput(largeShotBundleDir);
        expect(loadedOnce.inputKind).toBe('bundle-dir');
        expect(gzipSpy.mock.calls.length).toBe(loadedOnce.manifest.files.length);
      } finally {
        gzipSpy.mockRestore();
      }

      // P2 #4: runReleaseDiff maxReceiptBytes forwarding & validation + diffReleaseManifests bundle-dir meta
      expect(() =>
        runReleaseDiff({
          basePath: largeShotBundleDir,
          headPath: largeShotBundleDir,
          maxReceiptBytes: 64,
        }),
      ).toThrow(/exceeds maximum allowed size|size.*outside allowed bounds/i);

      for (const badMaxReceipt of [-1, 0, Number.NaN, Object.create(null) as unknown as number]) {
        expect(() => {
          try {
            runReleaseDiff({
              basePath: largeShotBundleDir,
              headPath: largeShotBundleDir,
              maxReceiptBytes: badMaxReceipt,
            });
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/maxReceiptBytes must be a positive safe integer/i);
      }

      const metaDiff = diffReleaseManifests(loadedTightCaps.manifest, loadedTightCaps.manifest, {
        baseMeta: { inputPath: largeShotBundleDir, inputKind: 'bundle-dir' },
        headMeta: { inputPath: largeShotBundleDir, inputKind: 'bundle-dir' },
      });
      expect(metaDiff.ok).toBe(true);
      expect(metaDiff.base.inputKind).toBe('bundle-dir');
      expect(metaDiff.head.inputKind).toBe('bundle-dir');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 18b Recent Core Audit (F2): loadManifestFromBundleDir inflates archive exactly ONCE (single gunzipSync) and eliminates redundant 3rd disk read/re-parse', () => {
    const tmpRoot = makeTempDir('nightcodex-diff-c18b-f2-');
    try {
      const realBase = fs.realpathSync(tmpRoot);
      const handoff = createSyntheticHandoffBundle(realBase, 'handoff-single-pass', {
        packageVersion: '0.1.0',
        variantTag: 'single-pass',
      });
      const minimalDir = path.join(realBase, 'minimal-single-pass');
      const minimal = createMinimalRelocatedBundle(minimalDir, {
        packageVersion: '0.1.0',
        variantTag: 'single-pass-min',
      });

      // Full bundle:release handoff dir (with SHA256SUMS): exactly 1 inflateRawSync, 1x per-file gzipSync, and at most 2 opens on .tar.gz
      const inflateSpy1 = vi.spyOn(zlib, 'inflateRawSync');
      const gzipSpy1 = vi.spyOn(zlib, 'gzipSync');
      const openSpy1 = vi.spyOn(fs, 'openSync');
      try {
        const loaded = loadManifestFromReleaseInput(handoff.bundleDir);
        expect(loaded.inputKind).toBe('bundle-dir');
        expect(loaded.manifest.aggregateSha256).toBe(handoff.aggregateSha256);
        expect(inflateSpy1.mock.calls.length, 'must inflate .tar.gz exactly once per bundle-dir').toBe(1);
        expect(gzipSpy1.mock.calls.length).toBe(loaded.manifest.files.length);
        const tarOpens = openSpy1.mock.calls.filter(
          (args) => path.basename(String(args[0])) === path.basename(handoff.archivePath),
        );
        // 1 open in SHA256SUMS streaming hash + 1 open in O_NOFOLLOW verifyAndReadReleaseArchive (never 3!)
        expect(tarOpens.length, 'archive must be opened at most twice (SHA256SUMS + verify), never 3x').toBeLessThanOrEqual(2);
      } finally {
        inflateSpy1.mockRestore();
        gzipSpy1.mockRestore();
        openSpy1.mockRestore();
      }

      // Minimal relocated bundle (without SHA256SUMS): exactly 1 inflateRawSync and 1 openSync on .tar.gz
      const inflateSpy2 = vi.spyOn(zlib, 'inflateRawSync');
      const openSpy2 = vi.spyOn(fs, 'openSync');
      try {
        const loadedMin = loadManifestFromReleaseInput(minimal.bundleDir);
        expect(loadedMin.inputKind).toBe('bundle-dir');
        expect(loadedMin.manifest.aggregateSha256).toBe(minimal.aggregateSha256);
        expect(inflateSpy2.mock.calls.length, 'minimal relocated bundle must inflate .tar.gz once').toBe(1);
        const tarOpensMin = openSpy2.mock.calls.filter(
          (args) => path.basename(String(args[0])) === path.basename(minimal.archivePath),
        );
        expect(tarOpensMin.length, 'minimal relocated bundle must open .tar.gz exactly once').toBe(1);
      } finally {
        inflateSpy2.mockRestore();
        openSpy2.mockRestore();
      }

      // maxManifestBytes enforcement must still fail closed on the verified manifest!
      expect(() =>
        loadManifestFromReleaseInput(handoff.bundleDir, { maxManifestBytes: 64 }),
      ).toThrow(/build-manifest\.json.*outside allowed bounds/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 18d Fresh Seams Audit (F4): loadManifestFromReleaseInput uses O_NOFOLLOW + fstatSync + bounded readSync across dist-dir, tar-gz, and manifest-file', () => {
    const tmpRoot = makeTempDir('nightcodex-diff-c18d-');
    try {
      const distDir = path.join(tmpRoot, 'dist');
      const bundle = makeConsistentReleaseBundle();
      writeReleaseEntriesToDir(distDir, bundle.entries);
      const standaloneManifest = path.join(tmpRoot, 'standalone-manifest.json');
      fs.writeFileSync(standaloneManifest, `${JSON.stringify(bundle.manifest, null, 2)}\n`, 'utf8');
      const archivePath = path.join(tmpRoot, 'app.tar.gz');
      fs.writeFileSync(archivePath, makeArchiveFromBundle(bundle));

      const openSpy = vi.spyOn(fs, 'openSync');
      const readFileSpy = vi.spyOn(fs, 'readFileSync');
      try {
        expect(loadManifestFromReleaseInput(standaloneManifest).inputKind).toBe('manifest-file');
        expect(loadManifestFromReleaseInput(distDir).inputKind).toBe('dist-dir');
        expect(loadManifestFromReleaseInput(archivePath).inputKind).toBe('tar-gz');

        const trackedOpens = openSpy.mock.calls.filter((args) =>
          String(args[0]).toLowerCase().startsWith(tmpRoot.toLowerCase()),
        );
        // 1 (standalone) + 1 (dist manifest) + 2 (dist payloads) + 1 (tar-gz) = 5 opens
        expect(trackedOpens.length).toBeGreaterThanOrEqual(5);
        if (typeof fs.constants.O_NOFOLLOW === 'number' && fs.constants.O_NOFOLLOW !== 0) {
          for (const call of trackedOpens) {
            expect((Number(call[1]) & fs.constants.O_NOFOLLOW) !== 0).toBe(true);
          }
        }
        const trackedUnboundedReads = readFileSpy.mock.calls.filter((args) =>
          String(args[0]).toLowerCase().startsWith(tmpRoot.toLowerCase()),
        );
        expect(trackedUnboundedReads).toEqual([]);
      } finally {
        openSpy.mockRestore();
        readFileSpy.mockRestore();
      }

      // Simulated TOCTOU fstatSync inode swap must fail closed across all 3 direct loaders
      const realFstatSync = fs.fstatSync.bind(fs);
      const swapSpy = vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, opts?: unknown) => {
        const st = realFstatSync(fd, opts as Parameters<typeof fs.fstatSync>[1]);
        if (typeof st.ino === 'bigint') {
          return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
            ino: st.ino + 88n,
          });
        }
        return st;
      }) as typeof fs.fstatSync);
      try {
        expect(() => loadManifestFromReleaseInput(standaloneManifest)).toThrow(/replaced on disk/i);
        expect(() => loadManifestFromReleaseInput(distDir)).toThrow(/replaced on disk/i);
        expect(() => loadManifestFromReleaseInput(archivePath)).toThrow(/replaced on disk/i);
      } finally {
        swapSpy.mockRestore();
      }

      // Simulated readSync mid-read growth must fail closed on dist-dir payload read
      const realReadSync = fs.readSync.bind(fs);
      const growSpy = vi.spyOn(fs, 'readSync').mockImplementation(((
        fd: number,
        buffer: NodeJS.ArrayBufferView,
        offset: number,
        length: number,
        position: number | null,
      ) => {
        const n = realReadSync(fd, buffer, offset, length, position);
        if (n > 0 && offset === 0 && length > n) {
          return n + 1;
        }
        return n;
      }) as typeof fs.readSync);
      try {
        expect(() => loadManifestFromReleaseInput(standaloneManifest)).toThrow(
          /size changed during read|grew past safety size cap/i,
        );
      } finally {
        growSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('Commit 19 — diff:release --format markdown & wantsJsonOutputFromRawArgs', () => {
  it('parses --format human|json|markdown, rejects invalid/duplicate/conflicting --json combinations, guards hostile argv, and detects JSON intent accurately', () => {
    const fakeRepo = path.join(os.tmpdir(), 'nightcodex-diff-c19-cli');

    const mdSpace = parseDiffCliArgs(['base.json', '--format', 'markdown'], fakeRepo);
    expect(mdSpace.format).toBe('markdown');
    expect(mdSpace.json).toBe(false);

    const mdEq = parseDiffCliArgs(['base.json', '--format=markdown'], fakeRepo);
    expect(mdEq.format).toBe('markdown');
    expect(mdEq.json).toBe(false);

    const jsonFmt = parseDiffCliArgs(['base.json', '--format', 'json'], fakeRepo);
    expect(jsonFmt.format).toBe('json');
    expect(jsonFmt.json).toBe(true);

    const humanFmt = parseDiffCliArgs(['base.json', '--format=human'], fakeRepo);
    expect(humanFmt.format).toBe('human');
    expect(humanFmt.json).toBe(false);

    expect(formatDiffUsage()).toContain('--format');
    expect(formatDiffUsage()).toContain('markdown');

    // Mutual exclusion & validation errors
    expect(() => parseDiffCliArgs(['base.json', '--json', '--format', 'json'], fakeRepo)).toThrow(
      /mutually exclusive/i,
    );
    expect(() => parseDiffCliArgs(['base.json', '--format=markdown', '--json'], fakeRepo)).toThrow(
      /mutually exclusive/i,
    );
    expect(() =>
      parseDiffCliArgs(['base.json', '--format', 'human', '--format=markdown'], fakeRepo),
    ).toThrow(/Duplicate --format/i);
    for (const badArgs of [
      ['base.json', '--format'],
      ['base.json', '--format', ''],
      ['base.json', '--format', 'JSON'],
      ['base.json', '--format=md'],
      ['base.json', '--format=--json'],
      ['base.json', '--format=markdown\n'],
    ]) {
      expect(() => parseDiffCliArgs(badArgs, fakeRepo)).toThrow(/Invalid --format|Option --format/i);
    }

    // Hostile argv must throw Error (never TypeError)
    const sparseArgv: unknown[] = [];
    sparseArgv[1] = '--help';
    for (const badArgv of [null, '--help', [null], [{ toString: null }], sparseArgv]) {
      expect(() => {
        try {
          parseDiffCliArgs(badArgv as unknown as readonly string[], fakeRepo);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid CLI argument/i);
    }

    // wantsJsonOutputFromRawArgs must skip values of value-taking flags
    expect(wantsJsonOutputFromRawArgs(['--json'])).toBe(true);
    expect(wantsJsonOutputFromRawArgs(['--format', 'json', '--unknown'])).toBe(true);
    expect(wantsJsonOutputFromRawArgs(['--format=json', '--unknown'])).toBe(true);
    expect(wantsJsonOutputFromRawArgs(['--format', 'markdown', '--unknown'])).toBe(false);
    expect(wantsJsonOutputFromRawArgs(['--base', '--json', '--unknown'])).toBe(false);
    expect(wantsJsonOutputFromRawArgs(['--head', '--format=json', '--unknown'])).toBe(false);
    expect(wantsJsonOutputFromRawArgs(null as unknown as readonly string[])).toBe(false);
  });

  it('formats deterministic LF-only GFM reports with inputKind parity, option toggles, safe numeric edge cases, GFM/HTML/BiDi escaping, and hostile input guards', () => {
    const baseManifest = makeManifest({
      packageVersion: '0.1.0',
      chunkSizes: {
        'sim-core': { rawBytes: 200_000, gzipBytes: 60_000 },
        'ui-hud': { rawBytes: 80_000, gzipBytes: 25_000 },
      },
    });
    const headManifest = makeManifest({
      packageVersion: '0.2.0',
      chunkSizes: {
        'sim-core': { rawBytes: 205_000, gzipBytes: 61_500 },
        'ui-hud': { rawBytes: 78_000, gzipBytes: 24_200 },
      },
    });

    const report = diffReleaseManifests(baseManifest, headManifest, {
      thresholds: { failOnBudget: true, maxJsRawDeltaKb: 10, maxJsGzipDeltaKb: 5 },
      baseMeta: { inputPath: '/secret/base/handoff-v0.1.0', inputKind: 'bundle-dir' },
      headMeta: { inputPath: '/secret/head/dist', inputKind: 'dist-dir' },
    });

    const mdDefault = formatDiffMarkdownReport(report);
    expect(mdDefault).not.toContain('\r');
    expect(mdDefault).toContain('# Nightcodex Release Size & Budget Diff — PASS');
    expect(mdDefault).toContain('`bundle-dir`');
    expect(mdDefault).toContain('`dist-dir`');
    expect(mdDefault).not.toContain('/secret/base/handoff-v0.1.0');
    expect(mdDefault).not.toContain('/secret/head/dist');
    expect(mdDefault).toContain('## Totals & Budget Headroom');
    expect(mdDefault).toContain('## JS Chunks');
    expect(mdDefault).toContain('## Non-JS Artifacts');
    expect(mdDefault).toContain('## Head Budgets & Gates');
    expect(mdDefault).toContain('`sim-core`');
    expect(mdDefault).toContain('`ui-hud`');
    expect(mdDefault).toContain('`vendor-phaser`');
    expect(mdDefault).toContain('`max-js-raw-delta-kb`');

    const mdWithPathsAndFiltered = formatDiffMarkdownReport(report, {
      includeInputPaths: true,
      includeUnchangedChunks: false,
      includeNonJs: false,
    });
    expect(mdWithPathsAndFiltered).toContain('/secret/base/handoff-v0.1.0');
    expect(mdWithPathsAndFiltered).toContain('/secret/head/dist');
    expect(mdWithPathsAndFiltered).not.toContain('`vendor-phaser`');
    expect(mdWithPathsAndFiltered).toMatch(/unchanged chunk\(s\) omitted/i);
    expect(mdWithPathsAndFiltered).not.toContain('## Non-JS Artifacts');

    // Adversarial injection, BiDi, CRLF, -0, NaN, Infinity
    const hostileReport: ReleaseDiffReport = {
      ...report,
      ok: false,
      base: {
        ...report.base,
        inputKind: null,
        inputPath: null,
        packageName: 'evil|pkg`name<script>\u202e\r\n[x](https://evil.test)',
      },
      chunkDiffs: [
        {
          ...report.chunkDiffs[0]!,
          chunkName: 'bad|chunk`name<img onerror=1>\u2066\r\n',
          deltaRawDecimalKb: -0.004,
          deltaGzipDecimalKb: -0,
          deltaRawPct: Number.NaN,
          rawHeadroomDecimalKb: Number.POSITIVE_INFINITY,
        },
      ],
      gates: {
        ok: false,
        checks: [
          {
            id: 'max-js-raw-delta-kb',
            ok: false,
            actual: Number.NaN,
            limit: 10,
            unit: 'kB',
            message: 'pipe | backtick ` <script> \u202e\nline2',
          },
        ],
        failures: ['failed'],
      },
    };
    const mdHostile = formatDiffMarkdownReport(hostileReport);
    expect(mdHostile).not.toContain('\r');
    expect(mdHostile).not.toContain('\u202e');
    expect(mdHostile).not.toContain('\u2066');
    expect(mdHostile).not.toContain('<script>');
    expect(mdHostile).not.toContain('<img ');
    expect(mdHostile).not.toContain('-0.00');
    expect(mdHostile).toContain('`manifest`');
    expect(mdHostile).toContain('n/a');
    expect(mdHostile).toContain('\\|');
    expect(mdHostile).toContain('# Nightcodex Release Size & Budget Diff — FAIL');

    // Commit 19 R1 (P1 #1, P1 #2, P2 #3): non-numeric baseRawBytes/headRawBytes (zero TypeError & no 0.00 coercion),
    // backslash-escape bypass prevention in plain/table/code cells, and zero empty `` code-span delimiters on BiDi-only strings
    const r1EdgeReport: ReleaseDiffReport = {
      ...report,
      base: {
        ...report.base,
        inputPath: '\u202e',
        aggregateSha256: '\u202e',
      },
      chunkDiffs: [
        {
          ...report.chunkDiffs[0]!,
          chunkName: 'foo\\|bar',
          baseRawBytes: { toString: null } as unknown as number,
          headRawBytes: 1000n as unknown as number,
        },
        {
          ...report.chunkDiffs[0]!,
          chunkName: '\u202e',
          baseRawBytes: null as unknown as number,
          headRawBytes: '' as unknown as number,
        },
      ],
      nonJsFileDiffs: [
        {
          ...report.nonJsFileDiffs[0]!,
          path: 'dir\\|file.css',
          baseRawBytes: Symbol('x') as unknown as number,
          headRawBytes: false as unknown as number,
        },
      ],
      gates: {
        ok: false,
        checks: [
          {
            id: 'gate\\|1' as unknown as ReleaseDiffReport['gates']['checks'][number]['id'],
            ok: false,
            actual: 1,
            limit: 0,
            unit: 'kB',
            message: 'click \\[here\\](https://evil.test) or \\`code\\` or a\\|b',
          },
          {
            id: '\u202e' as unknown as ReleaseDiffReport['gates']['checks'][number]['id'],
            ok: true,
            actual: 0,
            limit: 0,
            unit: 'kB',
            message: '\u202e',
          },
        ],
        failures: ['failed'],
      },
    };
    const mdR1 = formatDiffMarkdownReport(r1EdgeReport, { includeInputPaths: true });
    expect(mdR1).not.toContain('``');
    // P1 #1: non-numeric bytes must render 'n/a', never throw TypeError or coerce to 0.00
    expect(mdR1).toContain('| `foo\\\\\\|bar` |');
    expect(mdR1).toMatch(/\| `foo\\\\\\\|bar` \| [^|]+ \| n\/a \| n\/a \|/);
    expect(mdR1).toMatch(/\| n\/a \| [^|]+ \| n\/a \| n\/a \|/);
    expect(mdR1).toMatch(/\| `dir\\\\\\\|file\.css` \| [^|]+ \| [^|]+ \| n\/a \| n\/a \|/);
    // P1 #2: odd backslash counts before [, ], `, and | prevent link/code/table-split bypasses
    expect(mdR1).toContain('click \\\\\\[here\\\\\\](https://evil.test) or \\\\\\`code\\\\\\` or a\\\\\\|b');
    expect(mdR1).toContain('| `gate\\\\\\|1` |');
    // P2 #3: BiDi-only inputPath must not append `, n/a` or `, `` `
    expect(mdR1).toContain('- **Base**: `nightcodex@0.1.0` (`bundle-dir`) [n/a]');

    // Commit 19 R2 (P1 #1): linear O(N) table code-cell pipe escaping (zero O(N^2) ReDoS on long backslash runs)
    const backslashRun = `${'\\'.repeat(40_000)}x`;
    const redosStart = performance.now();
    const mdLinear = formatDiffMarkdownReport({
      ...report,
      chunkDiffs: [
        { ...report.chunkDiffs[0]!, chunkName: backslashRun },
        { ...report.chunkDiffs[0]!, chunkName: 'a\\|b\\\\|c|d' },
      ],
    });
    const redosMs = performance.now() - redosStart;
    expect(redosMs, `formatDiffMarkdownReport must scale linearly (took ${redosMs.toFixed(1)}ms)`).toBeLessThan(150);
    expect(mdLinear).toContain(`| \`${backslashRun}\` |`);
    expect(mdLinear).toContain('| `a\\\\\\|b\\\\\\\\\\|c\\|d` |');

    // Hostile report/options must throw Error (zero TypeError)
    for (const bad of [null, undefined, 'bad', [], Object.create(null), { toString: null }]) {
      expect(() => {
        try {
          formatDiffMarkdownReport(bad as unknown as ReleaseDiffReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid/i);
    }
    for (const badOpts of [
      null,
      'bad',
      { includeInputPaths: 'true' },
      { includeUnchangedChunks: 1 },
      { includeNonJs: 'false' },
    ]) {
      expect(() => {
        try {
          formatDiffMarkdownReport(report, badOpts as unknown as Parameters<typeof formatDiffMarkdownReport>[1]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid/i);
    }
  });

  it('runs Node v26 strip-only CLI subprocess for --format markdown (PASS & gate FAIL), --format=json, and structured JSON errors on --format json + bad flag', () => {
    const tmpRoot = makeTempDir('nightcodex-diff-c19-subproc-');
    try {
      const baseManifest = makeManifest({ packageVersion: '0.1.0' });
      const headManifest = makeManifest({
        packageVersion: '0.1.1',
        chunkSizes: {
          'sim-core': { rawBytes: 260_000, gzipBytes: 75_000 },
        },
      });
      const baseFile = path.join(tmpRoot, 'base-manifest.json');
      const headFile = path.join(tmpRoot, 'head-manifest.json');
      fs.writeFileSync(baseFile, `${JSON.stringify(baseManifest, null, 2)}\n`, 'utf8');
      fs.writeFileSync(headFile, `${JSON.stringify(headManifest, null, 2)}\n`, 'utf8');

      const runCli = (args: readonly string[]) =>
        spawnSync(process.execPath, ['--import', './tools/balance/ts-loader.mjs', 'tools/release/diff.ts', ...args], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          windowsHide: true,
        });

      const mdPass = runCli([baseFile, headFile, '--format', 'markdown']);
      expect(mdPass.status, mdPass.stderr).toBe(0);
      expect(stripNodeExperimentalWarnings(mdPass.stderr)).toBe('');
      expect(mdPass.stdout).toContain('# Nightcodex Release Size & Budget Diff — PASS');
      expect(mdPass.stdout).toContain('## Totals & Budget Headroom');
      expect(mdPass.stdout).not.toContain('\r');

      const mdFail = runCli([baseFile, headFile, '--format=markdown', '--max-js-raw-delta-kb', '1']);
      expect(mdFail.status).toBe(1);
      expect(stripNodeExperimentalWarnings(mdFail.stderr)).toBe('');
      expect(mdFail.stdout).toContain('# Nightcodex Release Size & Budget Diff — FAIL');
      expect(mdFail.stdout).toContain('`max-js-raw-delta-kb`');

      const jsonPass = runCli([baseFile, headFile, '--format=json']);
      expect(jsonPass.status, jsonPass.stderr).toBe(0);
      const parsedPass = JSON.parse(jsonPass.stdout) as ReleaseDiffReport;
      expect(parsedPass.ok).toBe(true);

      const jsonErr = runCli(['--format', 'json', '--no-such-flag']);
      expect(jsonErr.status).toBe(1);
      expect(stripNodeExperimentalWarnings(jsonErr.stderr)).toBe('');
      const parsedErr = JSON.parse(jsonErr.stdout) as { ok: boolean; error: string; errors: string[] };
      expect(parsedErr.ok).toBe(false);
      expect(parsedErr.error).toMatch(/Unknown CLI flag/i);

      const conflictErr = runCli([baseFile, headFile, '--json', '--format', 'json']);
      expect(conflictErr.status).toBe(1);
      expect(stripNodeExperimentalWarnings(conflictErr.stderr)).toBe('');
      const parsedConflict = JSON.parse(conflictErr.stdout) as { ok: boolean; error: string };
      expect(parsedConflict.ok).toBe(false);
      expect(parsedConflict.error).toMatch(/mutually exclusive/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 19c (Retro P2 #1): formatDiffMarkdownReport snapshots validated report fields and options once so flipping getters never cause TypeError', () => {
    const baseManifest = makeManifest({ packageVersion: '0.1.0' });
    const headManifest = makeManifest({
      packageVersion: '0.2.0',
      chunkSizes: { 'sim-core': { rawBytes: 240_000, gzipBytes: 60_000 } },
    });
    const realReport = diffReleaseManifests(baseManifest, headManifest, {
      thresholds: {
        failOnBudget: true,
        maxJsRawDeltaKb: 500,
      },
    });
    expect(realReport.gates.checks.length).toBeGreaterThan(0);

    const onceGetter = <T>(value: T): PropertyDescriptor => {
      let reads = 0;
      return {
        enumerable: true,
        configurable: true,
        get(): unknown {
          reads += 1;
          return reads === 1 ? value : null;
        },
      };
    };

    const flippingReport: Record<string, unknown> = {};
    const flippingTotalsDiff: Record<string, unknown> = {};
    const flippingBudgets: Record<string, unknown> = {};
    for (const k of ['jsRaw', 'jsGzip', 'cssRaw', 'cssGzip'] as const) {
      Object.defineProperty(flippingBudgets, k, onceGetter(realReport.totalsDiff.budgets[k]));
    }
    for (const k of [
      'fileCount',
      'rawBytes',
      'gzipBytes',
      'jsRawBytes',
      'jsGzipBytes',
      'cssRawBytes',
      'cssGzipBytes',
      'htmlRawBytes',
      'htmlGzipBytes',
    ] as const) {
      Object.defineProperty(flippingTotalsDiff, k, onceGetter(realReport.totalsDiff[k]));
    }
    Object.defineProperty(flippingTotalsDiff, 'budgets', onceGetter(flippingBudgets));

    const flippingHeadBudgets: Record<string, unknown> = {
      ok: realReport.headBudgets.ok,
      evaluatedChunkCount: realReport.headBudgets.evaluatedChunkCount,
    };
    Object.defineProperty(flippingHeadBudgets, 'violations', onceGetter(realReport.headBudgets.violations));

    const flippingGates: Record<string, unknown> = {
      ok: realReport.gates.ok,
      failures: realReport.gates.failures,
    };
    Object.defineProperty(flippingGates, 'checks', onceGetter(realReport.gates.checks));

    Object.defineProperty(flippingReport, 'ok', onceGetter(realReport.ok));
    Object.defineProperty(flippingReport, 'base', onceGetter(realReport.base));
    Object.defineProperty(flippingReport, 'head', onceGetter(realReport.head));
    Object.defineProperty(flippingReport, 'summary', onceGetter(realReport.summary));
    Object.defineProperty(flippingReport, 'totalsDiff', onceGetter(flippingTotalsDiff));
    Object.defineProperty(flippingReport, 'chunkDiffs', onceGetter(realReport.chunkDiffs));
    Object.defineProperty(flippingReport, 'nonJsFileDiffs', onceGetter(realReport.nonJsFileDiffs));
    Object.defineProperty(flippingReport, 'headBudgets', onceGetter(flippingHeadBudgets));
    Object.defineProperty(flippingReport, 'gates', onceGetter(flippingGates));

    const flippingOpts: Record<string, unknown> = {};
    Object.defineProperty(flippingOpts, 'includeInputPaths', onceGetter(false));
    Object.defineProperty(flippingOpts, 'includeUnchangedChunks', onceGetter(false));
    Object.defineProperty(flippingOpts, 'includeNonJs', onceGetter(true));

    const expected = formatDiffMarkdownReport(realReport, {
      includeInputPaths: false,
      includeUnchangedChunks: false,
      includeNonJs: true,
    });
    const actual = formatDiffMarkdownReport(
      flippingReport as unknown as ReleaseDiffReport,
      flippingOpts as unknown as FormatDiffMarkdownOptions,
    );
    expect(actual).toBe(expected);
  });

  it('Commit 19d (F7): formatDiffMarkdownReport rejects non-boolean headBudgets.ok & gates.ok and snapshots chunk.status once', () => {
    const baseManifest = makeManifest({ packageVersion: '0.1.0' });
    const headManifest = makeManifest({
      packageVersion: '0.2.0',
      chunkSizes: { 'sim-core': { rawBytes: 240_000, gzipBytes: 60_000 } },
    });
    const realReport = diffReleaseManifests(baseManifest, headManifest, {
      thresholds: { failOnBudget: true, maxJsRawDeltaKb: 500 },
    });

    // Non-boolean headBudgets.ok ('false') must throw clean Error (NOT render PASS and hide violations!)
    expect(() =>
      formatDiffMarkdownReport({
        ...realReport,
        headBudgets: {
          ...realReport.headBudgets,
          ok: 'false' as unknown as boolean,
        },
      }),
    ).toThrow(/Invalid release diff report\.headBudgets\.ok/i);

    // Non-boolean gates.ok ('false') must throw clean Error (NOT render PASS!)
    expect(() =>
      formatDiffMarkdownReport({
        ...realReport,
        gates: {
          ...realReport.gates,
          ok: 'false' as unknown as boolean,
        },
      }),
    ).toThrow(/Invalid release diff report\.gates\.ok/i);

    // Flipping chunk.status getter ('regressed' on read 1, 'unchanged' on read 2) must snapshot once
    let statusReads = 0;
    const simChunk = realReport.chunkDiffs.find((c) => c.chunkName === 'sim-core')!;
    const flippingChunk = {
      ...simChunk,
      get status(): typeof simChunk.status {
        statusReads += 1;
        return statusReads === 1 ? 'regressed' : 'unchanged';
      },
    };
    const md = formatDiffMarkdownReport(
      { ...realReport, chunkDiffs: [flippingChunk] },
      { includeUnchangedChunks: false },
    );
    expect(statusReads).toBe(1);
    expect(md).toContain('| `sim-core` | regressed |');
    expect(md).not.toContain('| `sim-core` | unchanged |');
  });

  it('Commit 19e (F5): formatDiffMarkdownReport enforces strict booleans on gates.checks[].ok, totalsDiff.budgets.*.overBudget, and chunkDiffs[].overBudget', () => {
    const baseManifest = makeManifest({ packageVersion: '0.1.0' });
    const headManifest = makeManifest({
      packageVersion: '0.2.0',
      chunkSizes: { 'sim-core': { rawBytes: 240_000, gzipBytes: 60_000 } },
    });
    const realReport = diffReleaseManifests(baseManifest, headManifest, {
      thresholds: { failOnBudget: true, maxJsRawDeltaKb: 500 },
    });

    // Non-boolean gates.checks[0].ok ('false') must throw clean Error (NOT render PASS!)
    expect(() =>
      formatDiffMarkdownReport({
        ...realReport,
        gates: {
          ...realReport.gates,
          checks: [{ ...realReport.gates.checks[0]!, ok: 'false' as unknown as boolean }],
        },
      }),
    ).toThrow(/Invalid release diff report\.gates\.checks\[0\]\.ok/i);

    // Non-boolean totalsDiff.budgets.jsRaw.overBudget ('false') must throw clean Error (NOT render OVER!)
    expect(() =>
      formatDiffMarkdownReport({
        ...realReport,
        totalsDiff: {
          ...realReport.totalsDiff,
          budgets: {
            ...realReport.totalsDiff.budgets,
            jsRaw: {
              ...realReport.totalsDiff.budgets.jsRaw,
              overBudget: 'false' as unknown as boolean,
            },
          },
        },
      }),
    ).toThrow(/Invalid release diff report\.totalsDiff\.budgets\.jsRaw\.overBudget/i);

    // Non-boolean chunkDiffs[0].overBudget ('false') must throw clean Error (NOT render OVER!)
    expect(() =>
      formatDiffMarkdownReport({
        ...realReport,
        chunkDiffs: [{ ...realReport.chunkDiffs[0]!, overBudget: 'false' as unknown as boolean }],
      }),
    ).toThrow(/Invalid release diff report\.chunkDiffs\[0\]\.overBudget/i);
  });

  it('Commit 19f (F1): diffReleaseManifests, validateThresholds, and runReleaseDiff snapshot options.thresholds, thresholds.failOnBudget, options.failOnBudget, and options.budgets once', () => {
    const baseManifest = makeManifest({ packageVersion: '0.1.0' });
    const headManifest = makeManifest({
      packageVersion: '0.2.0',
      chunkSizes: { 'sim-core': { rawBytes: 240_000, gzipBytes: 60_000 } },
    });
    const tightBudgets: ReleaseBudgetConfig = {
      ...DEFAULT_RELEASE_BUDGETS,
      chunkBudgets: {
        ...DEFAULT_RELEASE_BUDGETS.chunkBudgets,
        'sim-core': { maxRawBytes: 100_000, maxGzipBytes: 40_000 },
      },
    };

    // 1a. diffReleaseManifests: flipping thresholds (valid -> null), failOnBudget (true -> false), budgets (tight -> undefined)
    let thresholdsReads = 0;
    let failOnBudgetReads = 0;
    let budgetsReads = 0;
    const flippingThresholds = {
      get failOnBudget(): boolean {
        failOnBudgetReads += 1;
        return failOnBudgetReads === 1 ? true : false;
      },
    };
    const manifestReport = diffReleaseManifests(baseManifest, headManifest, {
      get thresholds() {
        thresholdsReads += 1;
        return thresholdsReads === 1
          ? flippingThresholds
          : (null as unknown as typeof flippingThresholds);
      },
      get budgets() {
        budgetsReads += 1;
        return budgetsReads === 1 ? tightBudgets : undefined;
      },
    });
    expect(thresholdsReads).toBe(1);
    expect(failOnBudgetReads).toBe(1);
    expect(budgetsReads).toBe(1);
    expect(manifestReport.headBudgets.ok).toBe(false);
    expect(manifestReport.gates.ok).toBe(false);
    expect(manifestReport.ok).toBe(false);

    // 1b. runReleaseDiff: flipping failOnBudget (true -> false) and budgets (tight -> undefined)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightcodex-diff-c19f-'));
    try {
      const basePath = path.join(tmpDir, 'base-manifest.json');
      const headPath = path.join(tmpDir, 'head-manifest.json');
      fs.writeFileSync(basePath, `${JSON.stringify(baseManifest, null, 2)}\n`, 'utf8');
      fs.writeFileSync(headPath, `${JSON.stringify(headManifest, null, 2)}\n`, 'utf8');

      let runFailOnBudgetReads = 0;
      let runBudgetsReads = 0;
      const runReport = runReleaseDiff(
        {
          basePath,
          headPath,
          get failOnBudget(): boolean {
            runFailOnBudgetReads += 1;
            return runFailOnBudgetReads === 1 ? true : false;
          },
          get budgets() {
            runBudgetsReads += 1;
            return runBudgetsReads === 1 ? tightBudgets : undefined;
          },
        },
        tmpDir,
      );
      expect(runFailOnBudgetReads).toBe(1);
      expect(runBudgetsReads).toBe(1);
      expect(runReport.headBudgets.ok).toBe(false);
      expect(runReport.gates.ok).toBe(false);
      expect(runReport.ok).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Commit 19g (F2c/F3a/F5): deep-snapshots budgets in diffReleaseManifests, snapshots size caps once in loadManifestFromReleaseInput, and hardens formatDiffHumanReport', () => {
    const baseManifest = makeManifest({ packageVersion: '0.1.0' });
    const headManifest = makeManifest({
      packageVersion: '0.2.0',
      chunkSizes: { 'sim-core': { rawBytes: 240_000, gzipBytes: 60_000 } },
    });

    // F2c: flipping budgets.maxTotalJsRawBytes (1000 -> 99_999_999) must be read strictly once -> consistent headBudgets & totalsDiff.budgets
    let maxJsReads = 0;
    const flippingBudgets: ReleaseBudgetConfig = {
      ...DEFAULT_RELEASE_BUDGETS,
      get maxTotalJsRawBytes(): number {
        maxJsReads += 1;
        return maxJsReads === 1 ? 1000 : 99_999_999;
      },
    };
    const diffReport = diffReleaseManifests(baseManifest, headManifest, {
      budgets: flippingBudgets,
      thresholds: { failOnBudget: true },
    });
    expect(maxJsReads).toBe(1);
    expect(diffReport.headBudgets.ok).toBe(false);
    expect(diffReport.totalsDiff.budgets.jsRaw.overBudget).toBe(true);
    expect(diffReport.totalsDiff.budgets.jsRaw.limitBytes).toBe(1000);

    // F3a: loadManifestFromReleaseInput snapshots maxManifestBytes once (100 -> 99_999_999 must enforce 100-byte cap!)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightcodex-diff-c19g-'));
    try {
      const mPath = path.join(tmpDir, 'manifest.json');
      fs.writeFileSync(mPath, `${JSON.stringify(headManifest, null, 2)}\n`, 'utf8');
      let capReads = 0;
      expect(() =>
        loadManifestFromReleaseInput(mPath, {
          get maxManifestBytes(): number {
            capReads += 1;
            return capReads === 1 ? 100 : 99_999_999;
          },
        }),
      ).toThrow(/exceeds safety cap|maxBytes|100/i);
      expect(capReads).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // F5: formatDiffHumanReport rejects null/non-object cleanly (not raw TypeError)
    for (const bad of [null, undefined, 'bad', {}] as unknown[]) {
      expect(() => {
        try {
          formatDiffHumanReport(bad as Parameters<typeof formatDiffHumanReport>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release diff report/i);
    }

    // R1 F4: formatDiffHumanReport rejects non-boolean overBudget / headBudgets.ok / gates.ok / gates.checks[0].ok
    const validDiff = diffReleaseManifests(baseManifest, headManifest, {
      thresholds: { failOnBudget: true },
    });
    expect(() =>
      formatDiffHumanReport({
        ...validDiff,
        totalsDiff: {
          ...validDiff.totalsDiff,
          budgets: {
            ...validDiff.totalsDiff.budgets,
            jsRaw: {
              ...validDiff.totalsDiff.budgets.jsRaw,
              overBudget: 'true' as unknown as boolean,
            },
          },
        },
      }),
    ).toThrow(/Invalid release diff report\.totalsDiff\.budgets\.jsRaw\.overBudget/i);
    expect(() =>
      formatDiffHumanReport({
        ...validDiff,
        chunkDiffs: [{ ...validDiff.chunkDiffs[0]!, overBudget: 'true' as unknown as boolean }],
      }),
    ).toThrow(/Invalid release diff report\.chunkDiffs\[0\]\.overBudget/i);
    expect(() =>
      formatDiffHumanReport({
        ...validDiff,
        headBudgets: { ...validDiff.headBudgets, ok: 'false' as unknown as boolean },
      }),
    ).toThrow(/Invalid release diff report\.headBudgets\.ok/i);
    expect(() =>
      formatDiffHumanReport({
        ...validDiff,
        gates: { ...validDiff.gates, ok: 'false' as unknown as boolean },
      }),
    ).toThrow(/Invalid release diff report\.gates\.ok/i);
    expect(() =>
      formatDiffHumanReport({
        ...validDiff,
        gates: {
          ...validDiff.gates,
          checks: [{ ...validDiff.gates.checks[0]!, ok: 'false' as unknown as boolean }],
        },
      }),
    ).toThrow(/Invalid release diff report\.gates\.checks\[0\]\.ok/i);
  });

  it('Commit 21c (F1): wantsJsonOutputFromRawArgs and formatDiffHumanReport survive revoked Proxy without TypeError', () => {
    const rev = Proxy.revocable({}, {});
    rev.revoke();

    expect(wantsJsonOutputFromRawArgs(rev.proxy as unknown as readonly string[])).toBe(false);

    // Commit 20b (Finding 6): non-revoked array Proxy with throwing get/has traps & throwing element getter MUST return false (never TypeError)
    const hostileGetArray = new Proxy(['--json'], {
      get() {
        throw new TypeError('proxy-get-boom');
      },
    });
    const hostileHasArray = new Proxy(['--json'], {
      has() {
        throw new TypeError('proxy-has-boom');
      },
    });
    const throwingElemArray: string[] = [];
    Object.defineProperty(throwingElemArray, 0, {
      enumerable: true,
      get() {
        throw new TypeError('elem-boom');
      },
    });
    expect(wantsJsonOutputFromRawArgs(hostileGetArray as unknown as readonly string[])).toBe(false);
    expect(wantsJsonOutputFromRawArgs(hostileHasArray as unknown as readonly string[])).toBe(false);
    expect(wantsJsonOutputFromRawArgs(throwingElemArray)).toBe(false);

    expect(() => {
      try {
        formatDiffHumanReport(rev.proxy as unknown as Parameters<typeof formatDiffHumanReport>[0]);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid release diff report/i);
  });

  it('Commit 22b (Known #5, #7 & NEW-5): bounds Proxy arrays, clamps -0.00 in human report, and enforces tight maxReceiptBytes cap on bundled RELEASE_NOTES.md', () => {
    const infLenProxy = new Proxy(['--json'], {
      get(target, prop) {
        if (prop === 'length') {
          return Number.POSITIVE_INFINITY;
        }
        return Reflect.get(target, prop);
      },
    });
    const hugeLenProxy = new Proxy([], {
      get(target, prop) {
        if (prop === 'length') {
          return Number.MAX_SAFE_INTEGER;
        }
        return Reflect.get(target, prop);
      },
    });
    const hasThrowingProxy = new Proxy(['x'], {
      has() {
        throw new TypeError('proxy-has-boom');
      },
    });

    expect(wantsJsonOutputFromRawArgs(infLenProxy as unknown as readonly string[])).toBe(false);
    expect(wantsJsonOutputFromRawArgs(hugeLenProxy as unknown as readonly string[])).toBe(false);

    const baseManifest = makeManifest({ packageVersion: '0.1.0' });
    const headManifest = makeManifest({ packageVersion: '0.1.0' });
    const validDiff = diffReleaseManifests(baseManifest, headManifest);

    // Known #7 (P2) & R1-3 (P2): -0.001 / +0.001 across all human report metrics must not emit -0.00 or +0.00
    const tinyNegHuman = formatDiffHumanReport({
      ...validDiff,
      totalsDiff: {
        ...validDiff.totalsDiff,
        rawBytes: {
          ...validDiff.totalsDiff.rawBytes,
          baseDecimalKb: -0.001,
          headDecimalKb: -0.001,
          deltaDecimalKb: -0.001,
          deltaPct: -0.001,
        },
        gzipBytes: {
          ...validDiff.totalsDiff.gzipBytes,
          deltaDecimalKb: 0.001,
          deltaPct: 0.001,
        },
        budgets: {
          ...validDiff.totalsDiff.budgets,
          jsRaw: {
            ...validDiff.totalsDiff.budgets.jsRaw,
            headroomDecimalKb: -0.001,
            utilizationPct: -0.001,
          },
          jsGzip: {
            ...validDiff.totalsDiff.budgets.jsGzip,
            headroomDecimalKb: 0.001,
          },
        },
      },
    });
    expect(tinyNegHuman).not.toContain('-0.00');
    expect(tinyNegHuman).not.toContain('+0.00');

    // Commit 24b Retro P2 #9: extreme finite 1e308 must NOT overflow * 100 to "Infinity" in Markdown formatter
    const extremeMd = formatDiffMarkdownReport({
      ...validDiff,
      totalsDiff: {
        ...validDiff.totalsDiff,
        rawBytes: {
          ...validDiff.totalsDiff.rawBytes,
          baseDecimalKb: 1e308,
          deltaDecimalKb: 1e308,
          deltaPct: 1e308,
        },
        budgets: {
          ...validDiff.totalsDiff.budgets,
          jsRaw: {
            ...validDiff.totalsDiff.budgets.jsRaw,
            utilizationPct: 1e308,
          },
        },
      },
    });
    expect(extremeMd).not.toContain('Infinity');

    // R1-4 (P1): throwing TypeError getters on formatDiffMarkdownReport & formatDiffHumanReport throw domain Error (NOT TypeError)
    const throwingBaseDiff = Object.defineProperty({ ok: true }, 'base', {
      enumerable: true,
      get() {
        throw new TypeError('diff-base-getter-boom');
      },
    });
    const throwingChunksDiff = Object.defineProperty({ ...validDiff }, 'chunkDiffs', {
      enumerable: true,
      get() {
        throw new TypeError('diff-chunks-getter-boom');
      },
    });
    for (const badReport of [throwingBaseDiff, throwingChunksDiff]) {
      for (const fn of [formatDiffHumanReport, formatDiffMarkdownReport]) {
        expect(() => {
          try {
            fn(badReport as unknown as typeof validDiff);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid release diff report/i);
      }
    }

    // Known #5 (P1): Proxy array traps in formatDiffHumanReport & formatDiffMarkdownReport throw domain Error (no TypeError / no hang)
    for (const badArr of [hasThrowingProxy, hugeLenProxy]) {
      for (const fn of [formatDiffHumanReport, formatDiffMarkdownReport]) {
        expect(() => {
          try {
            fn({
              ...validDiff,
              chunkDiffs: badArr as unknown as typeof validDiff.chunkDiffs,
            });
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid (?:release diff )?report\.chunkDiffs/i);
      }
    }

    // NEW-5 (P2): tight maxArchiveBytes/maxReceiptBytes cap rejects 10 KiB RELEASE_NOTES.md during bundle-dir SHA256SUMS verification
    const tmpRoot = makeTempDir('nightcodex-diff-c22b-tightcap-');
    try {
      const realBase = fs.realpathSync(tmpRoot);
      const validHandoff = createSyntheticHandoffBundle(realBase, 'tightcap-handoff', {
        packageVersion: '0.1.0',
        variantTag: 'c22b-cap',
        withScreenshots: false,
      });
      const notesPath = path.join(validHandoff.bundleDir, 'RELEASE_NOTES.md');
      const bloatedNotes = Buffer.from(`# Release Notes\n${'B'.repeat(10 * 1024)}\n`, 'utf8');
      fs.writeFileSync(notesPath, bloatedNotes);
      const notesSha = crypto.createHash('sha256').update(bloatedNotes).digest('hex');
      const sumsPath = path.join(validHandoff.bundleDir, 'SHA256SUMS');
      const oldSums = fs.readFileSync(sumsPath, 'utf8');
      fs.writeFileSync(
        sumsPath,
        oldSums.replace(/^[0-9a-f]{64}  RELEASE_NOTES\.md$/m, `${notesSha}  RELEASE_NOTES.md`),
        'utf8',
      );
      expect(() =>
        loadManifestFromReleaseInput(validHandoff.bundleDir, {
          maxArchiveBytes: 2048,
          maxReceiptBytes: 2048,
        }),
      ).toThrow(/RELEASE_NOTES\.md.*2048|size.*bounds|exceeds/i);

      // Commit 24c P1 #3: validateBuildManifest, diffReleaseManifests, and runReleaseDiff guard MAX_SAFE_INTEGER Proxies & throwing getters/has() traps
      const hugeLenProxy24c = new Proxy([], {
        has(t, p) {
          if (p === '0') return true;
          return Reflect.has(t, p);
        },
        get(t, p) {
          if (p === 'length') return Number.MAX_SAFE_INTEGER;
          if (p === '0') throw new TypeError('diff-elem-read-before-length-bound');
          return Reflect.get(t, p);
        },
      });
      const validManifest24c = loadManifestFromReleaseInput(validHandoff.bundleDir).manifest;
      for (const badManifest of [
        { ...validManifest24c, files: hugeLenProxy24c },
        { ...validManifest24c, entry: { ...validManifest24c.entry, scripts: hugeLenProxy24c } },
        Object.defineProperty({ ...validManifest24c }, 'schemaVersion', {
          enumerable: true,
          get() {
            throw new TypeError('diff-manifest-getter-boom');
          },
        }),
      ]) {
        expect(() => {
          try {
            validateBuildManifest(badManifest);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid|build-manifest/i);
      }

      const throwingDiffOpts = new Proxy(
        {},
        {
          has() {
            throw new TypeError('diff-opts-has-boom');
          },
          get() {
            throw new TypeError('diff-opts-get-boom');
          },
        },
      );
      expect(() => {
        try {
          diffReleaseManifests(
            validManifest24c,
            validManifest24c,
            throwingDiffOpts as unknown as Parameters<typeof diffReleaseManifests>[2],
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid diff options/i);

      expect(() => {
        try {
          runReleaseDiff(throwingDiffOpts as unknown as Parameters<typeof runReleaseDiff>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release diff options/i);

      // Post-C24c Audit Finding #5 (P2): loadManifestFromReleaseInput guards throwing option getters
      const throwingLoadOpts = Object.defineProperty({}, 'maxManifestBytes', {
        enumerable: true,
        get() {
          throw new TypeError('load-opts-boom');
        },
      });
      expect(() => {
        try {
          loadManifestFromReleaseInput(
            validHandoff.bundleDir,
            throwingLoadOpts as unknown as Parameters<typeof loadManifestFromReleaseInput>[1],
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid load options/i);

      // Post-C25 Audit P2-3: formatDiffHumanReport must never emit "+n/a" or "n/a%" on non-finite metrics
      const validDiffRep = runReleaseDiff({ basePath: validHandoff.bundleDir, headPath: validHandoff.bundleDir });
      const nonFiniteDiffHuman = formatDiffHumanReport({
        ...validDiffRep,
        totalsDiff: {
          ...validDiffRep.totalsDiff,
          jsRawBytes: {
            ...validDiffRep.totalsDiff.jsRawBytes,
            deltaDecimalKb: Number.POSITIVE_INFINITY,
            deltaPct: Number.POSITIVE_INFINITY,
          },
          budgets: {
            ...validDiffRep.totalsDiff.budgets,
            jsRaw: {
              ...validDiffRep.totalsDiff.budgets.jsRaw,
              utilizationPct: Number.NaN,
            },
          },
        },
      });
      expect(nonFiniteDiffHuman).not.toContain('+n/a');
      expect(nonFiniteDiffHuman).not.toContain('n/a%');

      // R4 #5 (P2): forged/unbound preVerifiedHeadArchive MUST fall back cleanly to disk (never accept forged manifest!)
      const handoffArchPath = path.join(validHandoff.bundleDir, 'nightcodex-0.1.0.tar.gz');
      const handoffArchSha = sha256Hex(fs.readFileSync(handoffArchPath));
      const forgedHeadManifest = {
        ...validManifest24c,
        phaserVersion: '9.9.9-forged-diff',
      };
      const forgedHeadDiff = runReleaseDiff({
        basePath: validHandoff.bundleDir,
        headPath: handoffArchPath,
        preVerifiedHeadArchive: {
          archiveSha256: handoffArchSha,
          verifiedManifest: {
            manifest: forgedHeadManifest,
            manifestRawBytes: 1234,
          },
        },
      });
      expect(forgedHeadDiff.ok).toBe(true);
      expect(forgedHeadDiff.head.phaserVersion).toBe(validManifest24c.phaserVersion);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
