import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildArtifactManifest,
  verifyBuildOutput,
  verifyBuildOutputFromSnapshot,
  type BuildManifest,
} from '../tools/release/build';
import { bundleReleaseArtifacts } from '../tools/release/bundle';
import { runReleaseCut, type ReleaseCutRunners } from '../tools/release/cut';
import { verifyAndLoadDistDirForInspect } from '../tools/release/diff';
import {
  formatInspectHumanReport,
  formatInspectMarkdownReport,
  formatInspectUsage,
  inspectReleaseArtifact,
  parseInspectCliArgs,
  wantsJsonOutputFromRawArgs,
  type ReleaseInspectReport,
} from '../tools/release/inspect';
import { packReleaseArchive } from '../tools/release/pack';
import {
  auditOriginalityRedline,
  auditReleaseToolsCodeQuality,
  auditSimImportPurity,
} from '../tools/release/preflight';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createSyntheticReleaseRepoAndDist(): {
  readonly fakeRepo: string;
  readonly distDir: string;
  readonly manifestPath: string;
  readonly manifest: BuildManifest;
} {
  const fakeRepo = makeTempDir('nc-inspect-repo-');
  const distDir = path.join(fakeRepo, 'dist');
  fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(distDir, '.vite'), { recursive: true });

  fs.writeFileSync(
    path.join(fakeRepo, 'package.json'),
    `${JSON.stringify(
      {
        name: 'nightcodex',
        version: '0.1.0',
        dependencies: { phaser: '3.90.0' },
        devDependencies: { vite: '^8.4.0' },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const chunkFiles = [
    'assets/index-aaaaaaaa.js',
    'assets/vendor-phaser-bbbbbbbb.js',
    'assets/data-codex-cccccccc.js',
    'assets/sim-core-dddddddd.js',
    'assets/save-meta-eeeeeeee.js',
    'assets/audio-synth-ffffffff.js',
    'assets/render-world-11111111.js',
    'assets/render-fx-22222222.js',
    'assets/ui-adapters-33333333.js',
    'assets/ui-hud-44444444.js',
    'assets/scenes-explore-55555555.js',
  ];

  const viteManifest: Record<string, unknown> = {
    'index.html': {
      file: chunkFiles[0]!,
      src: 'index.html',
      isEntry: true,
      css: ['assets/index-99999999.css'],
      imports: chunkFiles.slice(1),
    },
  };

  for (let i = 0; i < chunkFiles.length; i += 1) {
    const rel = chunkFiles[i]!;
    const payload = `// chunk ${rel}\nexport const v${i} = "${'x'.repeat(2000 + i * 500)}";\n`;
    fs.writeFileSync(path.join(distDir, rel), payload, 'utf8');
    if (i > 0) {
      viteManifest[rel] = { file: rel, src: `src/${i}.ts` };
    }
  }
  fs.writeFileSync(
    path.join(distDir, 'assets', 'index-99999999.css'),
    'body { background: #0B0F1A; color: #EDE6D6; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(distDir, '.vite', 'manifest.json'),
    `${JSON.stringify(viteManifest, null, 2)}\n`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(distDir, '.vite', 'license.md'),
    '# Third-party licenses\n\nPhaser 3.90.0 MIT License\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(distDir, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="utf-8">',
      '  <link rel="stylesheet" href="./assets/index-99999999.css">',
      '  <script type="module" src="./assets/index-aaaaaaaa.js"></script>',
      '</head>',
      '<body><div id="app"></div></body>',
      '</html>',
      '',
    ].join('\n'),
    'utf8',
  );

  const ver = verifyBuildOutput(distDir);
  if (!ver.ok) {
    throw new Error(`Synthetic dist fixture invalid: ${ver.errors.join('; ')}`);
  }
  const manifest = buildArtifactManifest(fakeRepo, distDir, ver, './');
  const manifestPath = path.join(distDir, 'build-manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return { fakeRepo, distDir, manifestPath, manifest };
}

describe('parseInspectCliArgs', () => {
  it('returns documented defaults and parses positional, --target, SHA pins, --max-budget-pct, --sort, --format, and --json', () => {
    const def = parseInspectCliArgs([], REPO_ROOT);
    expect(def.targetPath).toBe(path.join(REPO_ROOT, 'dist'));
    expect(def.sort).toBe('util');
    expect(def.format).toBe('human');
    expect(def.json).toBe(false);
    expect(def.maxBudgetPct).toBeNull();

    const shaA = 'a'.repeat(64);
    const shaB = 'B'.repeat(64);
    const parsed = parseInspectCliArgs(
      [
        '--target',
        'dist',
        '--expected-aggregate-sha256',
        shaA,
        `--expected-archive-sha256=${shaB}`,
        '--max-budget-pct',
        '92.5',
        '--require-full',
        '--require-smoke',
        '--require-screenshots',
        '--sort=name',
        '--format',
        'markdown',
      ],
      REPO_ROOT,
    );
    expect(parsed.expectedAggregateSha256).toBe(shaA);
    expect(parsed.expectedArchiveSha256).toBe('b'.repeat(64));
    expect(parsed.maxBudgetPct).toBe(92.5);
    expect(parsed.requireFull).toBe(true);
    expect(parsed.requireSmoke).toBe(true);
    expect(parsed.requireScreenshots).toBe(true);
    expect(parsed.sort).toBe('name');
    expect(parsed.format).toBe('markdown');
  });

  it('rejects mutually exclusive flags, invalid numbers/hashes, hostile argv, and Windows UNC/device paths', () => {
    expect(() => parseInspectCliArgs(['dist', '--target', 'dist'])).toThrow(/Duplicate target/i);
    expect(() => parseInspectCliArgs(['--json', '--format', 'markdown'])).toThrow(/mutually exclusive/i);
    expect(() => parseInspectCliArgs(['--format', 'yaml'])).toThrow(/Invalid --format/i);
    expect(() => parseInspectCliArgs(['--sort', 'random'])).toThrow(/Invalid --sort/i);
    expect(() => parseInspectCliArgs(['--max-budget-pct', '0'])).toThrow(/Invalid --max-budget-pct/i);
    expect(() => parseInspectCliArgs(['--max-budget-pct', '101'])).toThrow(/Invalid --max-budget-pct/i);
    expect(() => parseInspectCliArgs(['--expected-aggregate-sha256', 'deadbeef'])).toThrow(
      /64-char hex/i,
    );
    expect(() => parseInspectCliArgs(['--unknown-flag'])).toThrow(/Unknown CLI flag/i);
    expect(() => parseInspectCliArgs(['a', 'b'])).toThrow(/Unexpected extra positional/i);
    expect(() => parseInspectCliArgs(null as unknown as readonly string[])).toThrow(
      /Invalid CLI arguments/i,
    );
    expect(() => parseInspectCliArgs(new Array<string>(1))).toThrow(/sparse array hole/i);
    expect(() => parseInspectCliArgs([], path.parse(REPO_ROOT).root)).toThrow(/filesystem root/i);

    if (process.platform === 'win32') {
      expect(() => parseInspectCliArgs(['\\\\server\\share\\dist'])).toThrow(/UNC|prefix|forbidden/i);
      expect(() => parseInspectCliArgs(['C:relative\\dist'])).toThrow(/drive-relative/i);
      expect(() => parseInspectCliArgs(['C:\\tmp\\CON.json'])).toThrow(/reserved device/i);
    }
  });
});

describe('inspectReleaseArtifact — all 5 artifact kinds, gates, sorting & security', () => {
  it('inspects dist-dir & manifest-file cleanly, enforces --max-budget-pct and --expected-aggregate-sha256, and detects tampered dist files', () => {
    const { fakeRepo, distDir, manifestPath, manifest } = createSyntheticReleaseRepoAndDist();

    const distReport = inspectReleaseArtifact({
      targetPath: distDir,
      repoRoot: fakeRepo,
      expectedAggregateSha256: manifest.aggregateSha256,
      maxBudgetPct: 95,
      sort: 'util',
    });
    expect(distReport.ok, distReport.errors.join('\n')).toBe(true);
    expect(distReport.artifactKind).toBe('dist-dir');
    expect(distReport.chunks.length).toBe(11);
    expect(distReport.totals?.budgets.jsRaw.overBudget).toBe(false);

    // --max-budget-pct early warning gate fail
    const tightPct = inspectReleaseArtifact({
      targetPath: manifestPath,
      repoRoot: fakeRepo,
      maxBudgetPct: 0.1,
      sort: 'name',
    });
    expect(tightPct.ok).toBe(false);
    expect(tightPct.artifactKind).toBe('manifest-file');
    expect(tightPct.gates.checks.find((c) => c.id === 'max-budget-pct')?.ok).toBe(false);
    // Name sort check
    const sortedNames = [...tightPct.chunks.map((c) => c.chunkName)].sort();
    expect(tightPct.chunks.map((c) => c.chunkName)).toEqual(sortedNames);

    // Pin mismatch fails closed
    const badPin = inspectReleaseArtifact({
      targetPath: manifestPath,
      repoRoot: fakeRepo,
      expectedAggregateSha256: '0'.repeat(64),
    });
    expect(badPin.ok).toBe(false);
    expect(badPin.gates.checks.find((c) => c.id === 'expected-aggregate-sha256')?.ok).toBe(false);

    // Policy flags fail closed on non-receipt artifact kinds
    const policyFail = inspectReleaseArtifact({
      targetPath: distDir,
      repoRoot: fakeRepo,
      requireFull: true,
    });
    expect(policyFail.ok).toBe(false);
    expect(policyFail.errors.join('\n')).toMatch(/require receipt-file or bundle-dir/i);

    // Tampered JS asset in dist-dir fails verification
    const firstJs = path.join(distDir, 'assets', 'index-aaaaaaaa.js');
    fs.appendFileSync(firstJs, '\n// tampered\n', 'utf8');
    const tampered = inspectReleaseArtifact({ targetPath: distDir, repoRoot: fakeRepo });
    expect(tampered.ok).toBe(false);
    expect(tampered.gates.checks.find((c) => c.id === 'artifact-verify')?.ok).toBe(false);
  });

  it('inspects tar-gz, receipt-file, and bundle-dir end-to-end (including relocated outside repo)', async () => {
    const { fakeRepo, distDir, manifest } = createSyntheticReleaseRepoAndDist();
    const releaseDir = path.join(fakeRepo, '.vite', 'release');
    const packed = packReleaseArchive({ distDir, outDir: releaseDir, repoRoot: fakeRepo });
    expect(packed.ok).toBe(true);

    // 1. tar-gz
    const tarReport = inspectReleaseArtifact({
      targetPath: packed.archivePath,
      repoRoot: fakeRepo,
      expectedAggregateSha256: manifest.aggregateSha256,
      expectedArchiveSha256: packed.archiveSha256,
    });
    expect(tarReport.ok, tarReport.errors.join('\n')).toBe(true);
    expect(tarReport.artifactKind).toBe('tar-gz');
    expect(tarReport.provenance.archiveSha256).toBe(packed.archiveSha256);

    // 2. receipt-file via runReleaseCut stubbed preflight + real pack/verify
    const receiptPath = path.join(releaseDir, 'receipt.json');
    const cutReport = await runReleaseCut(
      {
        mode: 'full',
        outDir: distDir,
        releaseDir,
        reportOut: receiptPath,
        runners: {
          runPreflight: async () => ({
            ok: true,
            mode: 'full',
            repoRoot: fakeRepo,
            outDir: distDir,
            wallDurationMs: 10,
            steps: [],
            buildSummary: {
              ok: true,
              reproducible: true,
              budgetsOk: true,
              aggregateSha256: manifest.aggregateSha256,
              manifestSha256: crypto
                .createHash('sha256')
                .update(fs.readFileSync(path.join(distDir, 'build-manifest.json')))
                .digest('hex'),
            },
            failureReasons: [],
          }),
        },
      },
      fakeRepo,
    );
    expect(cutReport.ok, cutReport.failureReasons.join('\n')).toBe(true);

    const receiptInspect = inspectReleaseArtifact({
      targetPath: receiptPath,
      repoRoot: fakeRepo,
      requireFull: true,
      expectedArchiveSha256: cutReport.archiveSha256,
    });
    expect(receiptInspect.ok, receiptInspect.errors.join('\n')).toBe(true);
    expect(receiptInspect.artifactKind).toBe('receipt-file');
    expect(receiptInspect.provenance.receiptMode).toBe('full');

    // 3. bundle-dir
    const bundleDir = path.join(makeTempDir('nc-inspect-bundle-'), 'handoff');
    const bundleRes = bundleReleaseArtifacts({
      receiptPath,
      outDir: bundleDir,
      repoRoot: fakeRepo,
      requireFull: true,
    });
    expect(bundleRes.ok, bundleRes.errors.join('\n')).toBe(true);

    const bundleInspect = inspectReleaseArtifact({
      targetPath: bundleDir,
      repoRoot: fakeRepo,
      requireFull: true,
      expectedAggregateSha256: manifest.aggregateSha256,
      expectedArchiveSha256: cutReport.archiveSha256,
    });
    expect(bundleInspect.ok, bundleInspect.errors.join('\n')).toBe(true);
    expect(bundleInspect.artifactKind).toBe('bundle-dir');
    expect(bundleInspect.provenance.sha256SumsVerified).toBe(true);

    // 4. relocated receipt-file (--bundle-dir) & minimal bundle-dir without SHA256SUMS
    const relocatedDir = makeTempDir('nc-inspect-reloc-');
    fs.copyFileSync(receiptPath, path.join(relocatedDir, 'receipt.json'));
    fs.copyFileSync(packed.archivePath, path.join(relocatedDir, path.basename(packed.archivePath)));
    fs.copyFileSync(packed.sha256FilePath, path.join(relocatedDir, path.basename(packed.sha256FilePath)));

    const relocReceiptRes = inspectReleaseArtifact({
      targetPath: path.join(relocatedDir, 'receipt.json'),
      bundleDir: relocatedDir,
      repoRoot: fakeRepo,
      requireFull: true,
    });
    expect(relocReceiptRes.ok, relocReceiptRes.errors.join('\n')).toBe(true);

    const noSumsBundleRes = inspectReleaseArtifact({
      targetPath: relocatedDir,
      repoRoot: fakeRepo,
      requireFull: true,
    });
    expect(noSumsBundleRes.ok, noSumsBundleRes.errors.join('\n')).toBe(true);
    expect(noSumsBundleRes.provenance.sha256SumsVerified).toBeNull();

    // Mis-cased sha256sums in bundle-dir must fail closed (never silently bypass!)
    fs.writeFileSync(path.join(relocatedDir, 'sha256sums'), 'deadbeef  receipt.json\n', 'utf8');
    const miscasedSumsRes = inspectReleaseArtifact({ targetPath: relocatedDir, repoRoot: fakeRepo });
    expect(miscasedSumsRes.ok).toBe(false);
    expect(miscasedSumsRes.errors.join('\n')).toMatch(/mis-cased.*SHA256SUMS/i);
  });

  it('rejects UTF-8 BOM, symlink/junction ancestors & optional paths, exact BigInt 323/1000 vs 32.3% boundary, explicit null caps, pre-aborted AbortSignal, and flipping-getter options', () => {
    const { fakeRepo, distDir, manifest } = createSyntheticReleaseRepoAndDist();

    // Exact BigInt boundary: 323 / 1000 at maxBudgetPct = 32.3 must NOT false-fail due to IEEE-754!
    // Companion check: 324 / 1000 at 32.3% MUST fail, and non-integer finite budget ceilings (1000.5) must NOT throw RangeError!
    const buildExactManifest = (jsRawVal: number): BuildManifest => {
      let updatedFirstJs = false;
      const files = manifest.files.map((f) => {
        if (f.kind === 'js') {
          const rawBytes = !updatedFirstJs ? jsRawVal : 0;
          const gzipBytes = !updatedFirstJs ? 100 : 0;
          updatedFirstJs = true;
          return {
            ...f,
            rawBytes,
            gzipBytes,
            decimalKb: Math.round((rawBytes / 1000) * 100) / 100,
            gzipDecimalKb: Math.round((gzipBytes / 1000) * 100) / 100,
          };
        }
        return f;
      });
      const sum = (items: typeof files, fn: (x: (typeof files)[number]) => number): number =>
        items.reduce((acc, x) => acc + fn(x), 0);
      const rawBytes = sum(files, (x) => x.rawBytes);
      const gzipBytes = sum(files, (x) => x.gzipBytes);
      const jsFiles = files.filter((x) => x.kind === 'js');
      const cssFiles = files.filter((x) => x.kind === 'css');
      const htmlFiles = files.filter((x) => x.kind === 'html');
      const jsRawBytes = sum(jsFiles, (x) => x.rawBytes);
      const jsGzipBytes = sum(jsFiles, (x) => x.gzipBytes);
      const cssRawBytes = sum(cssFiles, (x) => x.rawBytes);
      const cssGzipBytes = sum(cssFiles, (x) => x.gzipBytes);
      const htmlRawBytes = sum(htmlFiles, (x) => x.rawBytes);
      const htmlGzipBytes = sum(htmlFiles, (x) => x.gzipBytes);
      const aggHash = crypto.createHash('sha256');
      for (const f of files) {
        aggHash.update(`${f.path}\0${f.rawBytes}\0${f.sha256}\n`);
      }
      return {
        ...manifest,
        aggregateSha256: aggHash.digest('hex'),
        files,
        totals: {
          fileCount: files.length,
          rawBytes,
          decimalKb: Math.round((rawBytes / 1000) * 100) / 100,
          gzipBytes,
          gzipDecimalKb: Math.round((gzipBytes / 1000) * 100) / 100,
          jsRawBytes,
          jsGzipBytes,
          cssRawBytes,
          cssGzipBytes,
          htmlRawBytes,
          htmlGzipBytes,
        },
      };
    };
    const exactDir = makeTempDir('nc-inspect-exact-');
    const exactFile = path.join(exactDir, 'build-manifest.json');
    fs.writeFileSync(exactFile, `${JSON.stringify(buildExactManifest(323), null, 2)}\n`, 'utf8');
    const customBudgets = {
      maxTotalJsRawBytes: 1000,
      maxTotalJsGzipBytes: 1000,
      maxTotalCssRawBytes: 1000,
      maxTotalCssGzipBytes: 1000,
      maxUnknownJsChunkRawBytes: 1000,
      maxUnknownJsChunkGzipBytes: 1000,
      requiredChunks: [] as readonly string[],
      chunkBudgets: {},
    };
    const exactRes = inspectReleaseArtifact({
      targetPath: exactFile,
      repoRoot: fakeRepo,
      maxBudgetPct: 32.3,
      budgets: customBudgets,
    });
    expect(exactRes.ok, exactRes.errors.join('\n')).toBe(true);

    // Non-integer finite budget ceiling (1000.5) must NOT crash with RangeError
    const fracBudgetRes = inspectReleaseArtifact({
      targetPath: exactFile,
      repoRoot: fakeRepo,
      maxBudgetPct: 32.3,
      budgets: { ...customBudgets, maxTotalJsRawBytes: 1000.5 },
    });
    expect(fracBudgetRes.ok, fracBudgetRes.errors.join('\n')).toBe(true);

    // Companion over-threshold: 324 / 1000 exceeds 32.3%
    const overFile = path.join(exactDir, 'over-manifest.json');
    fs.writeFileSync(overFile, `${JSON.stringify(buildExactManifest(324), null, 2)}\n`, 'utf8');
    const overRes = inspectReleaseArtifact({
      targetPath: overFile,
      repoRoot: fakeRepo,
      maxBudgetPct: 32.3,
      budgets: customBudgets,
    });
    expect(overRes.ok).toBe(false);
    expect(overRes.gates.failures.join('\n')).toMatch(/exceeding --max-budget-pct=32\.3%/i);

    // UTF-8 BOM rejected
    const bomManifest = path.join(makeTempDir('nc-inspect-bom-'), 'build-manifest.json');
    fs.writeFileSync(
      bomManifest,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), fs.readFileSync(path.join(distDir, 'build-manifest.json'))]),
    );
    const bomRes = inspectReleaseArtifact({ targetPath: bomManifest, repoRoot: fakeRepo });
    expect(bomRes.ok).toBe(false);
    expect(bomRes.errors.join('\n')).toMatch(/UTF-8 BOM/i);

    // True junction ANCESTOR (leaf file behind junction dir) + symlinked optional bundleDir blocked upfront
    const juncParent = makeTempDir('nc-inspect-junc-');
    const juncDist = path.join(juncParent, 'linked-dist');
    fs.symlinkSync(distDir, juncDist, process.platform === 'win32' ? 'junction' : 'dir');
    const juncAncRes = inspectReleaseArtifact({
      targetPath: path.join(juncDist, 'build-manifest.json'),
      repoRoot: fakeRepo,
    });
    expect(juncAncRes.ok).toBe(false);
    expect(juncAncRes.errors.join('\n')).toMatch(/symbolic link|junction/i);

    const juncOptRes = inspectReleaseArtifact({
      targetPath: distDir,
      bundleDir: juncDist,
      repoRoot: fakeRepo,
    });
    expect(juncOptRes.ok).toBe(false);
    expect(juncOptRes.errors.join('\n')).toMatch(/symbolic link|junction/i);

    // Explicit null on numeric/string options rejected cleanly
    expect(() =>
      inspectReleaseArtifact({ targetPath: distDir, maxManifestBytes: null as unknown as number }),
    ).toThrow(/Invalid maxManifestBytes/i);
    expect(() =>
      inspectReleaseArtifact({ targetPath: distDir, maxBudgetPct: '95' as unknown as number }),
    ).toThrow(/Invalid maxBudgetPct/i);

    // Pre-aborted signal
    const ac = new AbortController();
    ac.abort();
    expect(() => inspectReleaseArtifact({ targetPath: distDir, signal: ac.signal })).toThrow(
      /aborted/i,
    );

    // Flipping getter read once
    let targetReads = 0;
    const snapRes = inspectReleaseArtifact({
      get targetPath(): string {
        targetReads += 1;
        return targetReads === 1 ? distDir : (123 as unknown as string);
      },
      repoRoot: fakeRepo,
    });
    expect(targetReads).toBe(1);
    expect(snapRes.ok).toBe(true);
  });
});

describe('formatInspectUsage, formatInspectHumanReport & formatInspectMarkdownReport', () => {
  it('hardens formatters against hostile/flipping/throwing getters, omits host paths in markdown by default, and runs O(N) on 250k backslashes', () => {
    expect(formatInspectUsage()).toContain('tools/release/inspect.ts');
    expect(wantsJsonOutputFromRawArgs(['--format', 'json'])).toBe(true);
    expect(wantsJsonOutputFromRawArgs(['--target', '--json'])).toBe(false);
    expect(wantsJsonOutputFromRawArgs(['--max-budget-pct', '--json'])).toBe(false);
    expect(wantsJsonOutputFromRawArgs(['--format', '--json'])).toBe(false);
    expect(parseInspectCliArgs(['dist', '--sort=size'], REPO_ROOT).sort).toBe('size');
    expect(() => parseInspectCliArgs(['--json', '--json'], REPO_ROOT)).toThrow(/Duplicate --json/i);
    expect(() => parseInspectCliArgs(['--target', ' --json'], REPO_ROOT)).toThrow(/requires a non-empty valid value/i);

    const { fakeRepo, distDir } = createSyntheticReleaseRepoAndDist();
    const report = inspectReleaseArtifact({ targetPath: distDir, repoRoot: fakeRepo });
    const human = formatInspectHumanReport(report);
    expect(human).toContain('Nightcodex Release Inspect — PASS');
    expect(human).toContain('Budget Headroom & Totals');
    expect(human).toContain('headroom=');
    expect(human).toContain('release-budgets');

    const mdDefault = formatInspectMarkdownReport(report);
    expect(mdDefault).not.toContain('\r');
    expect(mdDefault).toContain('# Nightcodex Release Inspect — PASS');
    expect(mdDefault).not.toContain(distDir);
    const mdWithPath = formatInspectMarkdownReport(report, { includeInputPath: true });
    expect(mdWithPath).toContain(distDir);

    const nullToString = Object.create(null) as Record<string, unknown>;
    nullToString['toString'] = null;
    for (const bad of [null, undefined, 'bad', {}, { ok: nullToString }, { ok: Symbol('x') }] as unknown[]) {
      expect(() => {
        try {
          formatInspectHumanReport(bad as ReleaseInspectReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release inspect report/i);
    }

    // Throwing getter inside report wrapped as domain Error, not TypeError
    const throwingReport = {
      get ok(): boolean {
        throw new TypeError('hostile-getter');
      },
    };
    expect(() => {
      try {
        formatInspectHumanReport(throwingReport as unknown as ReleaseInspectReport);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid release inspect report\.ok/i);

    // Invalid nullable booleans in provenance rejected strictly (not coerced to null)
    for (const badProv of [
      { ...report.provenance, smokeIncluded: 'true' },
      { ...report.provenance, sha256SumsVerified: 'true' },
    ]) {
      expect(() =>
        formatInspectHumanReport({
          ...report,
          provenance: badProv as unknown as ReleaseInspectReport['provenance'],
        }),
      ).toThrow(/expected boolean or null/i);
    }

    // Pure BiDi chunk name renders `n/a`, never empty ``
    const bidiMd = formatInspectMarkdownReport({
      ...report,
      chunks: [{ ...report.chunks[0]!, chunkName: '\u202e\u2066' }],
    });
    expect(bidiMd).not.toContain('``');
    expect(bidiMd).toContain('| n/a |');

    const huge = `${'\\'.repeat(250_000)}|end`;
    const bigReport: ReleaseInspectReport = {
      ...report,
      chunks: [{ ...report.chunks[0]!, chunkName: huge }],
    };
    const t0 = performance.now();
    const mdBig = formatInspectMarkdownReport(bigReport);
    expect(mdBig).toContain('\\|end');
    expect(performance.now() - t0).toBeLessThan(350);
  });

  it('passes OXC AST hygiene, sim purity, originality redline, and CLI subprocess smoke', () => {
    expect(auditReleaseToolsCodeQuality(REPO_ROOT).ok).toBe(true);
    expect(auditSimImportPurity(REPO_ROOT).ok).toBe(true);
    expect(auditOriginalityRedline(REPO_ROOT).ok).toBe(true);

    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv['NIGHTCODEX_PREFLIGHT_INNER'];

    const { distDir } = createSyntheticReleaseRepoAndDist();
    const helpProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/inspect.ts', '--help'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(helpProc.status).toBe(0);
    expect(helpProc.stdout).toContain('tools/release/inspect.ts');

    const mdProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/inspect.ts', distDir, '--format', 'markdown'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(mdProc.status).toBe(0);
    expect(mdProc.stdout).toContain('# Nightcodex Release Inspect — PASS');

    const badJsonProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/inspect.ts', '--target', '--json'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(badJsonProc.status).toBe(1);
    expect(badJsonProc.stdout.trim()).toBe('');
    expect(badJsonProc.stderr).toMatch(/Error:/);

    const fmtJsonErrProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/inspect.ts', '--format', 'json', '--unknown-flag'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(fmtJsonErrProc.status).toBe(1);
    const errPayload = JSON.parse(fmtJsonErrProc.stdout) as { ok: boolean; error: string };
    expect(errPayload.ok).toBe(false);
    expect(errPayload.error).toMatch(/Unknown CLI flag/i);

    // Non-revoked array Proxy with throwing get/has traps & throwing index getter never throw TypeError in wantsJsonOutputFromRawArgs
    const rev = Proxy.revocable({}, {});
    rev.revoke();
    expect(wantsJsonOutputFromRawArgs(rev.proxy as unknown as readonly string[])).toBe(false);
    expect(
      wantsJsonOutputFromRawArgs(
        new Proxy(['--json'], {
          get() {
            throw new TypeError('proxy-get-boom');
          },
        }) as unknown as readonly string[],
      ),
    ).toBe(false);
    expect(
      wantsJsonOutputFromRawArgs(
        new Proxy(['--json'], {
          has() {
            throw new TypeError('proxy-has-boom');
          },
        }) as unknown as readonly string[],
      ),
    ).toBe(false);
    const throwingElem: string[] = [];
    Object.defineProperty(throwingElem, 0, {
      enumerable: true,
      get() {
        throw new TypeError('elem-boom');
      },
    });
    expect(wantsJsonOutputFromRawArgs(throwingElem)).toBe(false);
  });

  it('Commit 22 R1 audit regressions (P1-1..P1-3, P2-1..P2-2): Markdown path redaction on failures, fail-closed SHA pins on tamper, array-Proxy safety, -0.00 normalization, and symlink repoRoot guard', () => {
    const { fakeRepo, distDir, manifest } = createSyntheticReleaseRepoAndDist();

    // P1-1: formatInspectMarkdownReport (default includeInputPath=false) redacts host paths in ## Gates & ## Errors
    const secretMissingParent = makeTempDir('nc-inspect-r1-secret-');
    const missingTarget = path.join(secretMissingParent, 'definitely-missing-dist');
    const missingRep = inspectReleaseArtifact({ targetPath: missingTarget, repoRoot: fakeRepo });
    expect(missingRep.ok).toBe(false);
    const missingMd = formatInspectMarkdownReport(missingRep);
    expect(missingMd).not.toContain(secretMissingParent);
    expect(missingMd).not.toContain(secretMissingParent.replace(/\\/g, '\\\\'));
    expect(missingMd).toContain('&lt;target&gt;');
    const missingMdWithPath = formatInspectMarkdownReport(missingRep, { includeInputPath: true });
    expect(missingMdWithPath).toContain(missingTarget);

    // P1-1: also redacts symlink ancestor & optional --bundle-dir host paths without mangling relative asset paths
    const realAnc = makeTempDir('nc-inspect-r1-anc-real-');
    const linkAncHost = makeTempDir('nc-inspect-r1-anc-link-');
    const linkAnc = path.join(linkAncHost, 'junc-anc');
    fs.symlinkSync(realAnc, linkAnc, process.platform === 'win32' ? 'junction' : 'dir');
    const symRep = inspectReleaseArtifact({
      targetPath: path.join(linkAnc, 'dist'),
      repoRoot: fakeRepo,
    });
    expect(symRep.ok).toBe(false);
    const symMd = formatInspectMarkdownReport(symRep);
    expect(symMd).not.toContain(linkAncHost);
    expect(symMd).not.toContain(linkAncHost.replace(/\\/g, '\\\\'));

    // P1-1: tampered dist-dir redacts host path while preserving relative artifact path `assets/index-aaaaaaaa.js`
    const tamperedDistRepo = createSyntheticReleaseRepoAndDist();
    fs.appendFileSync(path.join(tamperedDistRepo.distDir, 'assets', 'index-aaaaaaaa.js'), '// tamper\n');
    const tamperedDistRep = inspectReleaseArtifact({
      targetPath: tamperedDistRepo.distDir,
      repoRoot: tamperedDistRepo.fakeRepo,
    });
    expect(tamperedDistRep.ok).toBe(false);
    const tamperedDistMd = formatInspectMarkdownReport(tamperedDistRep);
    expect(tamperedDistMd).not.toContain(tamperedDistRepo.fakeRepo);
    expect(tamperedDistMd).not.toContain(tamperedDistRepo.fakeRepo.replace(/\\/g, '\\\\'));
    expect(tamperedDistMd).toContain('assets/index-aaaaaaaa.js');

    // P1-1: failed optional --bundle-dir redacts host path too
    const secretBundleHost = makeTempDir('nc-inspect-r1-optbundle-');
    const optBundleLink = path.join(secretBundleHost, 'junc-bundle');
    fs.symlinkSync(realAnc, optBundleLink, process.platform === 'win32' ? 'junction' : 'dir');
    const optBundleRep = inspectReleaseArtifact({
      targetPath: distDir,
      bundleDir: optBundleLink,
      repoRoot: fakeRepo,
    });
    expect(optBundleRep.ok).toBe(false);
    const optBundleMd = formatInspectMarkdownReport(optBundleRep);
    expect(optBundleMd).not.toContain(secretBundleHost);
    expect(optBundleMd).not.toContain(secretBundleHost.replace(/\\/g, '\\\\'));

    // P1-2: tampered archive behind receipt-file & tar-gz MUST fail closed on expected-archive-sha256 and expected-aggregate-sha256 gates!
    const relDir = path.join(fakeRepo, '.vite', 'release');
    const packed = packReleaseArchive({ distDir, outDir: relDir, repoRoot: fakeRepo });
    expect(packed.ok).toBe(true);
    const receiptPath = path.join(relDir, 'receipt.json');
    fs.writeFileSync(
      receiptPath,
      `${JSON.stringify(
        {
          ok: true,
          mode: 'fast',
          repoRoot: fakeRepo,
          outDir: distDir,
          releaseDir: relDir,
          outFile: null,
          reportOutPath: receiptPath,
          archivePath: packed.archivePath,
          sha256FilePath: packed.sha256FilePath,
          archiveSha256: packed.archiveSha256,
          aggregateSha256: manifest.aggregateSha256,
          packageName: manifest.packageName,
          packageVersion: manifest.packageVersion,
          wallDurationMs: 10,
          steps: [
            { id: 'preflight', label: 'p', status: 'passed', ok: true, durationMs: 1, summary: 'PASS', errors: [] },
            { id: 'pack', label: 'k', status: 'passed', ok: true, durationMs: 1, summary: 'PASS', errors: [] },
            { id: 'verify-archive', label: 'v', status: 'passed', ok: true, durationMs: 1, summary: 'PASS', errors: [] },
            { id: 'diff', label: 'd', status: 'skipped', ok: true, durationMs: 0, summary: 'SKIP', errors: [] },
            { id: 'smoke', label: 's', status: 'skipped', ok: true, durationMs: 0, summary: 'SKIP', errors: [] },
          ],
          preflight: { ok: true, mode: 'fast', buildSummary: { ok: true, reproducible: true, budgetsOk: true, aggregateSha256: manifest.aggregateSha256 }, steps: [], failureReasons: [] },
          pack: { ok: true, archivePath: packed.archivePath, sha256FilePath: packed.sha256FilePath, archiveSha256: packed.archiveSha256, aggregateSha256: manifest.aggregateSha256, archiveBytes: packed.archiveBytes, fileCount: packed.fileCount, packageName: manifest.packageName, packageVersion: manifest.packageVersion },
          verifyArchive: { ok: true, budgetsOk: true, archiveSha256: packed.archiveSha256, aggregateSha256: manifest.aggregateSha256, archiveBytes: packed.archiveBytes, fileCount: packed.fileCount },
          diff: null,
          smoke: null,
          failureReasons: [],
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    // Tamper the archive bytes on disk so verification fails while receipt.json still claims the original hashes
    fs.appendFileSync(packed.archivePath, Buffer.from([0x00]));

    const tamperedReceiptRes = inspectReleaseArtifact({
      targetPath: receiptPath,
      repoRoot: fakeRepo,
      expectedArchiveSha256: packed.archiveSha256,
      expectedAggregateSha256: manifest.aggregateSha256,
    });
    expect(tamperedReceiptRes.ok).toBe(false);
    expect(
      tamperedReceiptRes.gates.checks.find((c) => c.id === 'expected-archive-sha256')?.ok,
    ).toBe(false);
    expect(
      tamperedReceiptRes.gates.checks.find((c) => c.id === 'expected-aggregate-sha256')?.ok,
    ).toBe(false);

    const tamperedTarRes = inspectReleaseArtifact({
      targetPath: packed.archivePath,
      repoRoot: fakeRepo,
      expectedArchiveSha256: packed.archiveSha256,
      expectedAggregateSha256: manifest.aggregateSha256,
    });
    expect(tamperedTarRes.ok).toBe(false);
    expect(
      tamperedTarRes.gates.checks.find((c) => c.id === 'expected-archive-sha256')?.ok,
    ).toBe(false);
    expect(
      tamperedTarRes.gates.checks.find((c) => c.id === 'expected-aggregate-sha256')?.ok,
    ).toBe(false);

    // P1-3: non-revoked array Proxies with throwing length/has traps throw domain Error (never raw TypeError)
    const validDistRep = inspectReleaseArtifact({ targetPath: distDir, repoRoot: fakeRepo });
    expect(validDistRep.ok).toBe(true);
    const hasThrowingProxy = new Proxy(['e'], {
      has() {
        throw new TypeError('has-boom');
      },
    });
    const lenThrowingProxy = new Proxy([], {
      get(target, prop) {
        if (prop === 'length') {
          throw new TypeError('len-boom');
        }
        return Reflect.get(target, prop);
      },
    });
    for (const hostileRep of [
      { ...validDistRep, errors: hasThrowingProxy as unknown as readonly string[] },
      { ...validDistRep, errors: lenThrowingProxy as unknown as readonly string[] },
      { ...validDistRep, chunks: hasThrowingProxy as unknown as ReleaseInspectReport['chunks'] },
      { ...validDistRep, chunks: lenThrowingProxy as unknown as ReleaseInspectReport['chunks'] },
      {
        ...validDistRep,
        gates: {
          ...validDistRep.gates,
          checks: hasThrowingProxy as unknown as ReleaseInspectReport['gates']['checks'],
        },
      },
      {
        ...validDistRep,
        gates: {
          ...validDistRep.gates,
          checks: lenThrowingProxy as unknown as ReleaseInspectReport['gates']['checks'],
        },
      },
    ]) {
      for (const fmt of [formatInspectHumanReport, formatInspectMarkdownReport]) {
        expect(() => {
          try {
            fmt(hostileRep);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid release inspect report/i);
      }
    }

    // P2-1: values in (-0.005, 0) NEVER render as -0.00 or -0.00%
    const tinyNegReport: ReleaseInspectReport = {
      ...validDistRep,
      durationMs: -0.001,
      chunks: [{ ...validDistRep.chunks[0]!, peakUtilizationPct: -0.004, rawDecimalKb: -0.002 }],
    };
    const tinyNegHuman = formatInspectHumanReport(tinyNegReport);
    const tinyNegMd = formatInspectMarkdownReport(tinyNegReport);
    expect(tinyNegHuman).not.toContain('-0.00');
    expect(tinyNegMd).not.toContain('-0.00');
    expect(tinyNegHuman).toContain('0.00 ms');
    expect(tinyNegMd).toContain('0.00 ms');

    // P2-2: symlink/junction repoRoot (leaf & ancestor) rejected upfront before disk I/O
    const linkRepoHost = makeTempDir('nc-inspect-r1-repohost-');
    const juncRepo = path.join(linkRepoHost, 'linked-repo');
    fs.symlinkSync(fakeRepo, juncRepo, process.platform === 'win32' ? 'junction' : 'dir');
    const symRepoRes = inspectReleaseArtifact({ targetPath: distDir, repoRoot: juncRepo });
    expect(symRepoRes.ok).toBe(false);
    expect(symRepoRes.errors.join('\n')).toMatch(/Option repoRoot.*symbolic link|junction/i);

    const symRepoAncRes = inspectReleaseArtifact({
      targetPath: distDir,
      repoRoot: path.join(juncRepo, 'nested'),
    });
    expect(symRepoAncRes.ok).toBe(false);
    expect(symRepoAncRes.errors.join('\n')).toMatch(/Option repoRoot.*symbolic link\/junction ancestor/i);

    // Retro Audit Finding 8: quoted web paths like "/assets/index-aaaaaaaa.js" MUST NOT be over-redacted into "<host-path>"
    const webPathRepo = createSyntheticReleaseRepoAndDist();
    fs.writeFileSync(
      path.join(webPathRepo.distDir, 'index.html'),
      '<!doctype html><html><body><script type="module" src="/assets/index-aaaaaaaa.js"></script></body></html>\n',
      'utf8',
    );
    const webPathRep = inspectReleaseArtifact({
      targetPath: webPathRepo.distDir,
      repoRoot: webPathRepo.fakeRepo,
    });
    expect(webPathRep.ok).toBe(false);
    const webPathMd = formatInspectMarkdownReport(webPathRep);
    expect(webPathMd).toContain('/assets/index-aaaaaaaa.js');
    expect(webPathMd).not.toContain(webPathRepo.fakeRepo);
    expect(webPathMd).not.toContain(webPathRepo.fakeRepo.replace(/\\/g, '\\\\'));

    // Still redacts POSIX OS-root host paths like /Users/secret/file while keeping web subpath /nightcodex/v0.1.0/
    const posixHostMd = formatInspectMarkdownReport({
      ...webPathRep,
      errors: [
        'Failed reading "/Users/secret-dev/work/file.json" while serving "/nightcodex/v0.1.0/"',
      ],
    });
    expect(posixHostMd).not.toContain('/Users/secret-dev');
    expect(posixHostMd).toContain('/nightcodex/v0.1.0/');

    // Retro Audit Finding 5 (inspect): Proxy returning length: Infinity MUST return false immediately (no infinite loop)
    const infLenProxy = new Proxy(['--json'], {
      get(target, prop) {
        if (prop === 'length') {
          return Number.POSITIVE_INFINITY;
        }
        return Reflect.get(target, prop);
      },
    });
    expect(wantsJsonOutputFromRawArgs(infLenProxy as unknown as readonly string[])).toBe(false);
  });

  it('9. Commit 22b (NEW-2, NEW-3, NEW-5, NEW-6 & Known #5 sibling): preserves protocol-relative URLs, Unicode İ redaction, tight bundle caps, receipt-policies gate, and bounded array Proxy', async () => {
    // NEW-2 (P1): protocol-relative external URL //cdn.evil.test/app.js MUST stay visible in Markdown Errors
    // while Windows UNC (\\server\share\dist) & NT forward-slash device (//?/C:/secret/dist) remain redacted
    const protoRepo = createSyntheticReleaseRepoAndDist();
    fs.writeFileSync(
      path.join(protoRepo.distDir, 'index.html'),
      '<!doctype html><html><body><script type="module" src="//cdn.evil.test/app.js"></script></body></html>\n',
      'utf8',
    );
    const protoRep = inspectReleaseArtifact({
      targetPath: protoRepo.distDir,
      repoRoot: protoRepo.fakeRepo,
    });
    expect(protoRep.ok).toBe(false);
    const protoMd = formatInspectMarkdownReport({
      ...protoRep,
      errors: [
        ...protoRep.errors,
        'UNC leak at "\\\\server\\share\\dist" and NT path "//?/C:/secret-nt/dist"',
      ],
    });
    expect(protoMd).toContain('//cdn.evil.test/app.js');
    expect(protoMd).not.toContain('reference: "&lt;host-path&gt;"');
    expect(protoMd).not.toContain('server\\share');
    expect(protoMd).not.toContain('secret-nt');
    expect(protoMd).not.toContain(protoRepo.fakeRepo);

    // NEW-3 (P1): Unicode case-expanding 'İ' (U+0130) in inputPath MUST NOT drift indices or leak host path chars
    const unicodeTarget = 'C:\\\u0130\u0130\u0130\u0130\\secret\\dist';
    const unicodeMd = formatInspectMarkdownReport({
      ...protoRep,
      inputPath: unicodeTarget,
      errors: [
        `Failed reading "${unicodeTarget}" and "${unicodeTarget}\\index.html"`,
      ],
    });
    expect(unicodeMd).not.toContain('C:');
    expect(unicodeMd).not.toContain('secret');
    expect(unicodeMd).toContain('\\index.html');
    expect((unicodeMd.match(/&lt;target&gt;/g) ?? []).length).toBe(2);

    // NEW-5 (P2) & NEW-6 (P2): build a real bundle-dir & receipts (full and fast) to test tight caps AND receipt-policies gate
    const synth = createSyntheticReleaseRepoAndDist();
    const relDir = path.join(synth.fakeRepo, '.vite', 'release');
    const fullReceiptPath = path.join(relDir, 'receipt-full.json');
    const fastReceiptPath = path.join(relDir, 'receipt-fast.json');
    const fullBundleDir = path.join(synth.fakeRepo, '.vite', 'bundle-full');
    const fastBundleDir = path.join(synth.fakeRepo, '.vite', 'bundle-fast');

    const cutBase = async (mode: 'full' | 'fast', receiptOut: string, bundleOut: string) =>
      runReleaseCut(
        {
          mode,
          outDir: synth.distDir,
          releaseDir: relDir,
          reportOut: receiptOut,
          bundleOut,
          runners: {
            runPreflight: async () => ({
              ok: true,
              mode,
              repoRoot: synth.fakeRepo,
              outDir: synth.distDir,
              wallDurationMs: 10,
              steps: [],
              failureReasons: [],
              buildSummary: {
                ok: true,
                reproducible: true,
                budgetsOk: true,
                aggregateSha256: synth.manifest.aggregateSha256,
                manifestSha256: crypto
                  .createHash('sha256')
                  .update(fs.readFileSync(synth.manifestPath))
                  .digest('hex'),
              },
            }),
          },
        },
        synth.fakeRepo,
      );

    const fullCut = await cutBase('full', fullReceiptPath, fullBundleDir);
    expect(fullCut.ok, fullCut.failureReasons.join('\n')).toBe(true);
    const fastCut = await cutBase('fast', fastReceiptPath, fastBundleDir);
    expect(fastCut.ok, fastCut.failureReasons.join('\n')).toBe(true);

    // NEW-6 (P2): receipt-file & bundle-dir with requireFull=true MUST emit 'receipt-policies' in gates.checks
    for (const target of [fullReceiptPath, fullBundleDir]) {
      const passPol = inspectReleaseArtifact({
        targetPath: target,
        repoRoot: synth.fakeRepo,
        requireFull: true,
      });
      expect(passPol.ok, passPol.errors.join('\n')).toBe(true);
      const polGate = passPol.gates.checks.find((c) => c.id === 'receipt-policies');
      expect(polGate).toBeDefined();
      expect(polGate?.ok).toBe(true);
    }
    for (const target of [fastReceiptPath, fastBundleDir]) {
      const failPol = inspectReleaseArtifact({
        targetPath: target,
        repoRoot: synth.fakeRepo,
        requireFull: true,
      });
      expect(failPol.ok).toBe(false);
      const polGate = failPol.gates.checks.find((c) => c.id === 'receipt-policies');
      expect(polGate).toBeDefined();
      expect(polGate?.ok).toBe(false);
    }

    // NEW-5 (P2): 10 KiB RELEASE_NOTES.md (with valid SHA256SUMS) MUST fail on 2048 B tight cap!
    const bloatedBundle = makeTempDir('nc-inspect-c22b-bloated-');
    fs.cpSync(fullBundleDir, bloatedBundle, { recursive: true });
    const bloatedNotesPath = path.join(bloatedBundle, 'RELEASE_NOTES.md');
    const bloatedNotesBuf = Buffer.from(`# Release Notes\n${'A'.repeat(10 * 1024)}\n`, 'utf8');
    fs.writeFileSync(bloatedNotesPath, bloatedNotesBuf);
    const bloatedNotesSha = crypto.createHash('sha256').update(bloatedNotesBuf).digest('hex');
    const sumsPath = path.join(bloatedBundle, 'SHA256SUMS');
    const oldSums = fs.readFileSync(sumsPath, 'utf8');
    const updatedSums = oldSums.replace(
      /^[0-9a-f]{64}  RELEASE_NOTES\.md$/m,
      `${bloatedNotesSha}  RELEASE_NOTES.md`,
    );
    fs.writeFileSync(sumsPath, updatedSums, 'utf8');

    // R4 #6 (P2): keep maxArchiveBytes above the synthetic archive size so this specifically isolates the RELEASE_NOTES.md cap
    const tightCapRes = inspectReleaseArtifact({
      targetPath: bloatedBundle,
      repoRoot: synth.fakeRepo,
      maxArchiveBytes: 2 * 1024 * 1024,
      maxReceiptBytes: 2048,
    });
    expect(tightCapRes.ok).toBe(false);
    expect(
      tightCapRes.errors.some(
        (e) => /RELEASE_NOTES\.md/i.test(e) && /2048|bounds|exceeds/i.test(e),
      ),
      tightCapRes.errors.join('\n'),
    ).toBe(true);

    // R4 #4 (P2): inspect.ts --max-budget-pct violation formatting matches build.ts (3-decimal kB on 1-byte overage & '∞%' on zero ceiling)
    const oneByteOverManifestPath = path.join(makeTempDir('nc-inspect-r4-'), 'build-manifest.json');
    const oneByteJsFile = 'assets/index-11111111.js';
    const oneByteSha = '1'.repeat(64);
    const oneByteAgg = crypto
      .createHash('sha256')
      .update(`${oneByteJsFile}\x00800001\x00${oneByteSha}\n`, 'utf8')
      .digest('hex');
    fs.writeFileSync(
      oneByteOverManifestPath,
      JSON.stringify({
        schemaVersion: 1,
        packageName: 'nightcodex',
        packageVersion: '0.1.0',
        base: './',
        phaserVersion: '3.90.0',
        viteVersion: '8.4.0',
        entry: { html: 'index.html', scripts: [`./${oneByteJsFile}`], stylesheets: [] },
        totals: {
          fileCount: 1,
          rawBytes: 800_001,
          decimalKb: 800,
          gzipBytes: 100,
          gzipDecimalKb: 0.1,
          jsRawBytes: 800_001,
          jsGzipBytes: 100,
          cssRawBytes: 0,
          cssGzipBytes: 0,
          htmlRawBytes: 0,
          htmlGzipBytes: 0,
        },
        files: [
          {
            path: oneByteJsFile,
            kind: 'js',
            rawBytes: 800_001,
            decimalKb: 800,
            gzipBytes: 100,
            gzipDecimalKb: 0.1,
            sha256: oneByteSha,
          },
        ],
        aggregateSha256: oneByteAgg,
      }),
      'utf8',
    );
    const r4OneByteInsp = inspectReleaseArtifact({
      targetPath: oneByteOverManifestPath,
      repoRoot: synth.fakeRepo,
      maxBudgetPct: 80,
      budgets: {
        maxTotalJsRawBytes: 1_000_000,
        maxTotalJsGzipBytes: 1_000_000,
        maxTotalCssRawBytes: 1_000_000,
        maxTotalCssGzipBytes: 1_000_000,
        maxUnknownJsChunkRawBytes: 1_000_000,
        maxUnknownJsChunkGzipBytes: 1_000_000,
        requiredChunks: [],
        chunkBudgets: { index: { maxRawBytes: 1_000_000, maxGzipBytes: 1_000_000 } },
      },
    });
    expect(r4OneByteInsp.ok).toBe(false);
    expect(r4OneByteInsp.errors.join('\n')).toContain('80.0001% (800.001/1000.00 kB)');
    const r4ZeroLimitInsp = inspectReleaseArtifact({
      targetPath: oneByteOverManifestPath,
      repoRoot: synth.fakeRepo,
      maxBudgetPct: 80,
      budgets: {
        maxTotalJsRawBytes: 0,
        maxTotalJsGzipBytes: 1_000_000,
        maxTotalCssRawBytes: 1_000_000,
        maxTotalCssGzipBytes: 1_000_000,
        maxUnknownJsChunkRawBytes: 1_000_000,
        maxUnknownJsChunkGzipBytes: 1_000_000,
        requiredChunks: [],
        chunkBudgets: { index: { maxRawBytes: 1_000_000, maxGzipBytes: 1_000_000 } },
      },
    });
    expect(r4ZeroLimitInsp.ok).toBe(false);
    expect(r4ZeroLimitInsp.errors.join('\n')).toContain('at ∞%');

    // Known #5 Sibling (P1): huge MAX_SAFE_INTEGER array Proxy in formatInspectHumanReport/Markdown throws domain Error immediately
    const hugeLenArr = new Proxy([], {
      get(target, prop) {
        if (prop === 'length') {
          return Number.MAX_SAFE_INTEGER;
        }
        return Reflect.get(target, prop);
      },
    });
    for (const fn of [formatInspectHumanReport, formatInspectMarkdownReport]) {
      expect(() => {
        try {
          fn({ ...protoRep, errors: hugeLenArr as unknown as readonly string[] });
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release inspect report\.errors/i);
    }
  });

  it('Commit 25c (P1-3, P1-5): fails receipt-policies when --require-screenshots fails on-disk PNG verification, and reads receipt-file & dist-dir strictly 1x', async () => {
    const synth = createSyntheticReleaseRepoAndDist();

    // P1-5(b): dist-dir inspect walks dist/assets and reads index.html strictly 1x (no double walk / TOCTOU)
    const realOpenSync = fs.openSync.bind(fs);
    const realReaddirSync = fs.readdirSync.bind(fs);
    let indexHtmlOpens = 0;
    let assetsDirReads = 0;
    const assetsDirAbs = path.join(synth.distDir, 'assets');
    const openSpyDist = vi.spyOn(fs, 'openSync').mockImplementation((filePath, ...rest) => {
      if (typeof filePath === 'string' && path.basename(filePath) === 'index.html') {
        indexHtmlOpens += 1;
      }
      return realOpenSync(filePath, ...rest);
    });
    const readdirSpyDist = vi.spyOn(fs, 'readdirSync').mockImplementation((...args) => {
      const target = typeof args[0] === 'string' ? path.resolve(args[0]) : '';
      if (target.toLowerCase() === assetsDirAbs.toLowerCase()) {
        assetsDirReads += 1;
      }
      return Reflect.apply(realReaddirSync, fs, args);
    });
    let distRep: ReleaseInspectReport;
    try {
      distRep = inspectReleaseArtifact({
        targetPath: synth.distDir,
        repoRoot: synth.fakeRepo,
      });
    } finally {
      openSpyDist.mockRestore();
      readdirSpyDist.mockRestore();
    }
    expect(distRep.ok, distRep.errors.join('\n')).toBe(true);
    expect(indexHtmlOpens).toBe(1);
    expect(assetsDirReads).toBe(1);

    // P1-5(a): receipt-file inspect opens and parses receipt.json strictly 1x via WeakMap binding
    const releaseDir = path.join(synth.fakeRepo, '.vite', 'release');
    const packed = packReleaseArchive({
      repoRoot: synth.fakeRepo,
      distDir: synth.distDir,
      outDir: releaseDir,
    });
    expect(packed.ok).toBe(true);
    const receiptPath = path.join(releaseDir, 'receipt.json');
    const ihdrTypeAndData = Buffer.from([
      0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x05, 0x00,
      0x00, 0x00, 0x02, 0xd0,
      0x08, 0x06, 0x00, 0x00, 0x00,
    ]);
    const ihdrCrc = Buffer.alloc(4);
    ihdrCrc.writeUInt32BE(zlib.crc32(ihdrTypeAndData) >>> 0, 0);
    const validPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
      ihdrTypeAndData,
      ihdrCrc,
      Buffer.alloc(12_000, 0x11),
    ]);
    const screensDir = path.join(releaseDir, 'screens');
    fs.mkdirSync(screensDir, { recursive: true });
    const shotKinds = ['explore', 'battle', 'final'] as const;
    const shotFiles = shotKinds.map((kind, idx) => {
      const buf = Buffer.from(validPng);
      buf[buf.byteLength - 1] = idx + 1;
      const filename = `prod-${kind}-20261221T000000Z.png`;
      const filePath = path.join(screensDir, filename);
      fs.writeFileSync(filePath, buf);
      return { kind, filename, filePath, bytes: buf.byteLength };
    });
    const cutRes = await runReleaseCut(
      {
        mode: 'full',
        outDir: synth.distDir,
        releaseDir,
        reportOut: receiptPath,
        smoke: true,
        smokeScreenshotsDir: screensDir,
        verifyReceipt: false,
        runners: {
          runPreflight: async () => ({
            ok: true,
            mode: 'full',
            repoRoot: synth.fakeRepo,
            outDir: synth.distDir,
            wallDurationMs: 10,
            steps: [],
            buildSummary: {
              ok: true,
              reproducible: true,
              budgetsOk: true,
              aggregateSha256: synth.manifest.aggregateSha256,
              manifestSha256: crypto
                .createHash('sha256')
                .update(fs.readFileSync(path.join(synth.distDir, 'build-manifest.json')))
                .digest('hex'),
            },
            failureReasons: [],
          }),
          runSmoke: async () => ({
            ok: true,
            port: 16899,
            seed: 42,
            floors: 5,
            subpathPrefix: '/nightcodex/v0.1.0/',
            screenshotsDir: screensDir,
            devParitySkipped: false,
            wallDurationMs: 10,
            environment: {
              platform: process.platform,
              nodeVersion: process.version,
              chromePath: 'chrome',
              chromeVersion: '130',
              effectiveHz: 60,
            },
            archive: {
              archivePath: packed.archivePath,
              sha256FilePath: packed.sha256FilePath,
              archiveSha256: packed.archiveSha256,
              aggregateSha256: packed.aggregateSha256,
              fileCount: packed.fileCount,
            },
            rootPreview: {
              url: 'http://127.0.0.1:16899/',
              ok: true,
              canvasNonBlank: true,
              playthrough: {
                passed: true,
                outcome: 'victory',
                floorReached: 5,
                finalFloor: 5,
                stepsTaken: 10,
                battlesWon: 1,
                pactsSucceeded: 0,
                relicsCollected: 0,
                finalStateHash: 'h1',
                browserDomDigest: 'd1',
                errorCount: 0,
                desyncErrorCount: 0,
                emittedChunkCount: 11,
                httpErrors: [],
                loadingFailures: [],
                perfBudgetPassed: true,
                perfBudgetNotes: [],
                framePacing: { effectiveHz: 60, maxFrameMs: 16 },
                longTasks: { gameplayCount: 0 },
              },
              pageHideSave: { passed: true },
              resizeCheckpoints: [],
              screenshots: {
                passed: true,
                outputDir: screensDir,
                files: shotFiles,
                failureReasons: [],
              },
            },
            subpath: {
              url: 'http://127.0.0.1:16899/nightcodex/v0.1.0/',
              ok: true,
              rootIndex404Verified: true,
              rootAsset404Verified: true,
              canvasNonBlank: true,
              playthrough: {
                passed: true,
                outcome: 'victory',
                floorReached: 5,
                finalFloor: 5,
                stepsTaken: 10,
                battlesWon: 1,
                pactsSucceeded: 0,
                relicsCollected: 0,
                finalStateHash: 'h1',
                browserDomDigest: 'd1',
                errorCount: 0,
                desyncErrorCount: 0,
                emittedChunkCount: 11,
                httpErrors: [],
                loadingFailures: [],
                perfBudgetPassed: true,
                perfBudgetNotes: [],
                framePacing: { effectiveHz: 60, maxFrameMs: 16 },
                longTasks: { gameplayCount: 0 },
              },
              parityVsRootPreview: { passed: true, diffs: [] },
            },
            devParity: {
              url: 'http://127.0.0.1:16898/',
              ok: true,
              playthrough: {
                passed: true,
                outcome: 'victory',
                floorReached: 5,
                finalFloor: 5,
                stepsTaken: 10,
                battlesWon: 1,
                pactsSucceeded: 0,
                relicsCollected: 0,
                finalStateHash: 'h1',
                browserDomDigest: 'd1',
                errorCount: 0,
                desyncErrorCount: 0,
                emittedChunkCount: 11,
                httpErrors: [],
                loadingFailures: [],
                perfBudgetPassed: true,
                perfBudgetNotes: [],
                framePacing: { effectiveHz: 60, maxFrameMs: 16 },
                longTasks: { gameplayCount: 0 },
              },
              parityVsRootPreview: { passed: true, diffs: [] },
              parityVsSubpath: { passed: true, diffs: [] },
              destroyLifecycle: {
                passed: true,
                mounted: true,
                canvasNonBlankBeforeDestroy: true,
                stageShellPresentAfterDestroy: false,
                canvasCountAfterDestroy: 0,
                testRootChildCountAfterDestroy: 0,
                errors: [],
              },
            },
            failureReasons: [],
          } as unknown as Awaited<ReturnType<NonNullable<ReleaseCutRunners['runSmoke']>>>),
        },
      },
      synth.fakeRepo,
    );
    expect(cutRes.ok, cutRes.failureReasons.join('\n')).toBe(true);

    let receiptOpens = 0;
    const openSpyReceipt = vi.spyOn(fs, 'openSync').mockImplementation((filePath, ...rest) => {
      if (typeof filePath === 'string' && path.basename(filePath) === 'receipt.json') {
        receiptOpens += 1;
      }
      return realOpenSync(filePath, ...rest);
    });
    let receiptRep: ReleaseInspectReport;
    try {
      receiptRep = inspectReleaseArtifact({
        targetPath: receiptPath,
        repoRoot: synth.fakeRepo,
        requireScreenshots: true,
      });
    } finally {
      openSpyReceipt.mockRestore();
    }
    expect(receiptRep.ok, receiptRep.errors.join('\n')).toBe(true);
    expect(receiptOpens).toBe(1);

    // P1-3: Missing/corrupt on-disk PNG with receipt JSON declaring screenshots.passed=true MUST fail receipt-policies gate
    fs.rmSync(shotFiles[0]!.filePath);
    const missingPngInsp = inspectReleaseArtifact({
      targetPath: receiptPath,
      repoRoot: synth.fakeRepo,
      requireScreenshots: true,
    });
    expect(missingPngInsp.ok).toBe(false);
    const polGate = missingPngInsp.gates.checks.find((c) => c.id === 'receipt-policies');
    expect(polGate).toBeDefined();
    expect(polGate?.ok).toBe(false);
    expect(polGate?.message).toMatch(/screenshot/i);
    expect(missingPngInsp.gates.failures.some((f) => /Receipt policy gate failed/i.test(f))).toBe(true);
  });

  it('Commit 25c R2-F2 & R2-F3: avoids false self-case-mismatch diagnostics on cap/read failure, hardens verifyAndLoadDistDirForInspect options/paths, and skips eager gzipSync(9) when build-manifest.json is invalid/missing', () => {
    const synth = createSyntheticReleaseRepoAndDist();

    // R2-F2a: low maxArchiveBytes MUST NOT emit false "filename case mismatch ... (found 'index.html')"
    const lowCapRep = inspectReleaseArtifact({
      targetPath: synth.distDir,
      repoRoot: synth.fakeRepo,
      maxArchiveBytes: 500,
    });
    expect(lowCapRep.ok).toBe(false);
    expect(lowCapRep.errors.some((e) => /exceeds safety cap/i.test(e))).toBe(true);
    expect(
      lowCapRep.errors.some((e) => /filename case mismatch/i.test(e)),
      lowCapRep.errors.join('\n'),
    ).toBe(false);

    // R2-F2b: verifyBuildOutputFromSnapshot with exact-case file present in exactDiskFiles but missing from verifiedRegularFileSizes MUST NOT emit false case mismatch
    const snapRes = verifyBuildOutputFromSnapshot({
      resolvedOutDir: synth.distDir,
      realOutDir: fs.realpathSync.native(synth.distDir),
      exactDiskFiles: new Set(['index.html', 'assets/index-aaaaaaaa.js', 'assets/index-aaaaaaaa.css']),
      verifiedRegularFileSizes: new Map([['assets/index-aaaaaaaa.css', 100]]),
      indexHtmlContent:
        '<!doctype html><html><head><script type="module" src="./assets/index-aaaaaaaa.js"></script><link rel="stylesheet" href="./assets/index-aaaaaaaa.css"></head><body></body></html>',
      viteManifestRaw: JSON.stringify({
        'index.html': {
          file: 'assets/index-aaaaaaaa.js',
          isEntry: true,
          css: ['assets/index-aaaaaaaa.css'],
        },
      }),
      licenseText: 'Phaser MIT License',
    });
    expect(snapRes.ok).toBe(false);
    expect(
      snapRes.errors.some((e) => /filename case mismatch/i.test(e)),
      snapRes.errors.join('\n'),
    ).toBe(false);
    expect(snapRes.errors.some((e) => /could not be read/i.test(e))).toBe(true);

    // R2-F3a: verifyAndLoadDistDirForInspect rejects null/throwing options & invalid paths with domain Error (zero raw TypeError)
    const throwingOpts = Object.defineProperty({}, 'maxManifestBytes', {
      enumerable: true,
      get() {
        throw new TypeError('r2f3-opts-boom');
      },
    });
    for (const call of [
      () =>
        verifyAndLoadDistDirForInspect(
          synth.distDir,
          null as unknown as Parameters<typeof verifyAndLoadDistDirForInspect>[1],
        ),
      () =>
        verifyAndLoadDistDirForInspect(
          synth.distDir,
          throwingOpts as unknown as Parameters<typeof verifyAndLoadDistDirForInspect>[1],
        ),
      () => verifyAndLoadDistDirForInspect(''),
      () => verifyAndLoadDistDirForInspect('bad\x00dir'),
    ]) {
      expect(() => {
        try {
          call();
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid/i);
    }

    // R2-F3b: When build-manifest.json is corrupt/missing, verifyAndLoadDistDirForInspect MUST NOT run eager gzipSync(9) over assets/*
    const corruptDist = makeTempDir('nc-inspect-r2f3-corrupt-');
    fs.cpSync(synth.distDir, corruptDist, { recursive: true });
    fs.writeFileSync(path.join(corruptDist, 'build-manifest.json'), '{not-valid-json', 'utf8');
    const gzipSpy = vi.spyOn(zlib, 'gzipSync');
    try {
      const corruptRes = verifyAndLoadDistDirForInspect(corruptDist);
      expect(corruptRes.manifest).toBeNull();
      expect(corruptRes.manifestErrors.length).toBeGreaterThan(0);
      expect(gzipSpy).toHaveBeenCalledTimes(0);
    } finally {
      gzipSpy.mockRestore();
    }

    // Post-C25c Audit F1 (P1): verifyAndLoadDistDirForInspect MUST NOT return buildVerification.ok === true
    // when a required text file (e.g. index.html containing forbidden <base href="/">) trips cumulative maxArchiveBytes
    const capBypassDist = makeTempDir('nc-inspect-postc25c-f1-');
    fs.cpSync(synth.distDir, capBypassDist, { recursive: true });
    // Overwrite index.html with forbidden <base href="/"> & no script, and keep build-manifest.json structurally valid
    const badIndexHtml = '<!doctype html><html><head><base href="/"></head><body>bad</body></html>';
    fs.writeFileSync(path.join(capBypassDist, 'index.html'), badIndexHtml, 'utf8');
    // Compute size of .vite/* + assets/* so maxArchiveBytes runs out strictly before index.html (which sorts after .vite/ and assets/)
    let preIndexBytes = 0;
    const sumBeforeIndex = (dir: string): void => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          sumBeforeIndex(abs);
        } else if (ent.isFile()) {
          const rel = path.relative(capBypassDist, abs).replace(/\\/g, '/');
          if (rel !== 'build-manifest.json' && rel !== 'index.html') {
            preIndexBytes += fs.statSync(abs).size;
          }
        }
      }
    };
    sumBeforeIndex(capBypassDist);
    const f1Res = verifyAndLoadDistDirForInspect(capBypassDist, {
      maxArchiveBytes: preIndexBytes + 1,
    });
    expect(f1Res.buildVerification.ok).toBe(false);
    expect(f1Res.buildVerification.errors.length).toBeGreaterThan(0);
    expect(f1Res.manifestErrors.length).toBeGreaterThan(0);

    // Post-C25c Audit F2 (P2) + R2: verifyBuildOutputFromSnapshot rejects null, primitives, throwing getters,
    // and revoked/throwing-getPrototypeOf Set/Map Proxies with domain Error (zero raw TypeError)
    const throwingSnap = Object.defineProperty({}, 'resolvedOutDir', {
      enumerable: true,
      get() {
        throw new TypeError('snap-boom');
      },
    });
    const revSet = Proxy.revocable(new Set(['a']), {});
    revSet.revoke();
    const revMap = Proxy.revocable(new Map([['a', 1]]), {});
    revMap.revoke();
    const protoThrowProxy = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new TypeError('proto-boom');
        },
      },
    );
    const validSnapBase = {
      resolvedOutDir: synth.distDir,
      realOutDir: fs.realpathSync.native(synth.distDir),
      exactDiskFiles: null,
      indexHtmlContent: null,
      viteManifestRaw: null,
      licenseText: null,
    };
    for (const badSnap of [
      null,
      42,
      throwingSnap,
      { ...validSnapBase, exactDiskFiles: revSet.proxy },
      { ...validSnapBase, exactDiskFiles: protoThrowProxy },
      { ...validSnapBase, verifiedRegularFileSizes: revMap.proxy },
      { ...validSnapBase, verifiedRegularFileSizes: protoThrowProxy },
    ]) {
      expect(() => {
        try {
          verifyBuildOutputFromSnapshot(
            badSnap as unknown as Parameters<typeof verifyBuildOutputFromSnapshot>[0],
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid build output snapshot/i);
    }

    // Commit 25d (Retro F3c & F7): high-precision --max-budget-pct avoids contradictory 2-decimal kB ratio,
    // and non-finite durationMs renders "n/a" instead of "n/a ms" in both human and Markdown reports
    const highPrecManPath = path.join(makeTempDir('nc-inspect-c25d-'), 'build-manifest.json');
    const jsPath = 'assets/index-11111111.js';
    const jsSha = '2'.repeat(64);
    const aggSha = crypto
      .createHash('sha256')
      .update(`${jsPath}\x00800054\x00${jsSha}\n`, 'utf8')
      .digest('hex');
    fs.writeFileSync(
      highPrecManPath,
      JSON.stringify({
        schemaVersion: 1,
        packageName: 'nightcodex',
        packageVersion: '0.1.0',
        base: './',
        phaserVersion: '3.90.0',
        viteVersion: '8.4.0',
        entry: { html: 'index.html', scripts: [`./${jsPath}`], stylesheets: [] },
        totals: {
          fileCount: 1,
          rawBytes: 800_054,
          decimalKb: 800.05,
          gzipBytes: 100,
          gzipDecimalKb: 0.1,
          jsRawBytes: 800_054,
          jsGzipBytes: 100,
          cssRawBytes: 0,
          cssGzipBytes: 0,
          htmlRawBytes: 0,
          htmlGzipBytes: 0,
        },
        files: [
          {
            path: jsPath,
            kind: 'js',
            rawBytes: 800_054,
            decimalKb: 800.05,
            gzipBytes: 100,
            gzipDecimalKb: 0.1,
            sha256: jsSha,
          },
        ],
        aggregateSha256: aggSha,
      }),
      'utf8',
    );
    const highPrecInsp = inspectReleaseArtifact({
      targetPath: highPrecManPath,
      repoRoot: synth.fakeRepo,
      maxBudgetPct: 80.0053,
      budgets: {
        maxTotalJsRawBytes: 1_000_000,
        maxTotalJsGzipBytes: 1_000_000,
        maxTotalCssRawBytes: 1_000_000,
        maxTotalCssGzipBytes: 1_000_000,
        maxUnknownJsChunkRawBytes: 1_000_000,
        maxUnknownJsChunkGzipBytes: 1_000_000,
        requiredChunks: [],
        chunkBudgets: { index: { maxRawBytes: 1_000_000, maxGzipBytes: 1_000_000 } },
      },
    });
    expect(highPrecInsp.ok).toBe(false);
    expect(highPrecInsp.errors.join('\n')).toContain('800.054/1000.00 kB');
    expect(highPrecInsp.errors.join('\n')).not.toContain('800.05/1000.00 kB');

    const nanDurInsp = { ...highPrecInsp, durationMs: Number.NaN };
    const nanInspHuman = formatInspectHumanReport(nanDurInsp);
    const nanInspMd = formatInspectMarkdownReport(nanDurInsp);
    expect(nanInspHuman).not.toContain('n/a ms');
    expect(nanInspHuman).toContain('(manifest-file, n/a)');
    expect(nanInspMd).not.toContain('n/a ms');
    expect(nanInspMd).toContain('- **Status**: `FAIL` (n/a)');
  });
});
