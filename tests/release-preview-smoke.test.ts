import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import type { BuildManifest } from '../tools/release/build';
import {
  buildDeterministicTarGz,
  formatSha256FileLine,
  verifyAndReadReleaseArchive,
  verifyReleaseArchive,
  type TarInputEntry,
} from '../tools/release/pack';
import { auditReleaseToolsCodeQuality, auditSimImportPurity } from '../tools/release/preflight';
import {
  DEFAULT_PREVIEW_SMOKE_FLOORS,
  DEFAULT_PREVIEW_SMOKE_PORT,
  DEFAULT_PREVIEW_SMOKE_SEED,
  DEFAULT_PREVIEW_SMOKE_SUBPATH,
  commitCanonicalScreenshots,
  comparePreviewPlaythroughParity,
  computePlaythroughDigestPassed,
  createPreviewReadyLineDetector,
  evaluatePlaythroughStageFailures,
  extractAssetChunkUrls,
  extractVerifiedReleaseArchiveToTempDir,
  formatPreviewSmokeHumanReport,
  formatPreviewSmokeUsage,
  parsePreviewSmokeArgs,
  resolveSubpathStaticFile,
  runPreviewSmoke,
  selectCanonicalScreenshots,
  startSubpathStaticServer,
  startViteDevServer,
  startVitePreviewServer,
  waitForPortFree,
  type PreviewPlaythroughDigest,
  type PreviewSmokeReport,
} from '../tools/release/preview-smoke';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');

type ParityFields = Pick<
  PreviewPlaythroughDigest,
  | 'finalStateHash'
  | 'browserDomDigest'
  | 'outcome'
  | 'floorReached'
  | 'finalFloor'
  | 'stepsTaken'
  | 'battlesWon'
  | 'pactsSucceeded'
  | 'relicsCollected'
>;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

function writeSyntheticDistFixture(distDir: string): void {
  fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(distDir, '.vite'), { recursive: true });

  fs.writeFileSync(
    path.join(distDir, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="en">',
      '  <head>',
      '    <meta charset="UTF-8" />',
      '    <script type="module" src="./assets/index-abc.js"></script>',
      '    <link rel="stylesheet" href="./assets/index-abc.css" />',
      '  </head>',
      '  <body><div id="app"></div></body>',
      '</html>',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(distDir, 'assets', 'index-abc.js'),
    'export const ok = true;\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(distDir, 'assets', 'index-abc.css'),
    'body { background: #0c1018; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(distDir, 'assets', '.hidden.js'),
    'export const secret = true;\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(distDir, '.vite', 'manifest.json'),
    `${JSON.stringify({ 'index.html': { file: 'assets/index-abc.js', isEntry: true } }, null, 2)}\n`,
    'utf8',
  );
}

function createBaseParityFields(): ParityFields {
  return {
    finalStateHash: 'a1b2c3d4e5f6',
    browserDomDigest: 'dom-digest-001',
    outcome: 'victory',
    floorReached: 5,
    finalFloor: 5,
    stepsTaken: 184,
    battlesWon: 12,
    pactsSucceeded: 4,
    relicsCollected: 5,
  };
}

function createMockPlaythroughDigest(
  overrides: Partial<PreviewPlaythroughDigest> = {},
): PreviewPlaythroughDigest {
  return {
    runLabel: 'prod-root-seed42',
    url: 'http://127.0.0.1:16780/?seed=42&floors=5',
    seed: 42,
    floors: 5,
    outcome: 'victory',
    finalPhase: 'victory',
    finalStateHash: 'a1b2c3d4e5f6',
    browserDomDigest: 'dom-digest-001',
    floorReached: 5,
    finalFloor: 5,
    stepsTaken: 184,
    battlesWon: 12,
    pactsSucceeded: 4,
    relicsCollected: 5,
    emittedChunkUrls: [
      'http://127.0.0.1:16780/assets/index-abc.css',
      'http://127.0.0.1:16780/assets/index-abc.js',
    ],
    emittedChunkCount: 2,
    httpErrors: [],
    loadingFailures: [],
    framePacing: {
      totalFrames: 600,
      medianMs: 16.6,
      effectiveHz: 60,
      maxFrameMs: 24.5,
      p95Ms: 18.2,
      p99Ms: 20.1,
      over20ms: 3,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 7.9,
      bootFrames: 12,
      bootMaxFrameMs: 28.0,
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
    passed: true,
    ...overrides,
  };
}

function createMockPreviewSmokeReport(
  overrides: Partial<PreviewSmokeReport> = {},
): PreviewSmokeReport {
  const rootPlaythrough = createMockPlaythroughDigest();
  const subpathPlaythrough = createMockPlaythroughDigest({
    runLabel: 'prod-subpath-seed42',
    url: 'http://127.0.0.1:16780/nightcodex/v0.1.0/?seed=42&floors=5',
    emittedChunkUrls: [
      'http://127.0.0.1:16780/nightcodex/v0.1.0/assets/index-abc.css',
      'http://127.0.0.1:16780/nightcodex/v0.1.0/assets/index-abc.js',
    ],
  });
  const devPlaythrough = createMockPlaythroughDigest({
    runLabel: 'dev-seed42',
    url: 'http://127.0.0.1:16780/?seed=42&floors=5',
    emittedChunkUrls: [],
    emittedChunkCount: 0,
  });

  return {
    ok: true,
    environment: {
      gitSha: 'abc1234',
      chromeVersion: '136.0.0.0',
      gpuDisabled: true,
      rendererMode: 'software-60hz',
      viewport: '1280x720',
      devicePixelRatio: 1,
      measuredHz: 60,
    },
    options: {
      port: DEFAULT_PREVIEW_SMOKE_PORT,
      seed: DEFAULT_PREVIEW_SMOKE_SEED,
      floors: DEFAULT_PREVIEW_SMOKE_FLOORS,
      subpath: DEFAULT_PREVIEW_SMOKE_SUBPATH,
      distDir: path.join(REPO_ROOT, 'dist'),
      screenshotsDir: null,
      skipDevParity: false,
    },
    rootPreview: {
      ok: true,
      url: 'http://127.0.0.1:16780/',
      smoke: {
        ok: true,
        url: 'http://127.0.0.1:16780/?seed=42&floors=5&resume=1',
        canvasWidth: 1280,
        canvasHeight: 720,
        canvasNonBlank: true,
        emittedChunkUrls: rootPlaythrough.emittedChunkUrls,
        emittedChunkCount: 2,
        jsChunkCount: 1,
        cssChunkCount: 1,
        httpErrors: [],
        loadingFailures: [],
        resizeChecks: [
          {
            viewportWidth: 1024,
            viewportHeight: 640,
            canvasVisible: true,
            canvasRectWidth: 1024,
            canvasRectHeight: 576,
            fitsViewport: true,
            aspectRatioOk: true,
            canvasNonBlank: true,
            ready: true,
            errorCount: 0,
            passed: true,
          },
          {
            viewportWidth: 1440,
            viewportHeight: 900,
            canvasVisible: true,
            canvasRectWidth: 1440,
            canvasRectHeight: 810,
            fitsViewport: true,
            aspectRatioOk: true,
            canvasNonBlank: true,
            ready: true,
            errorCount: 0,
            passed: true,
          },
          {
            viewportWidth: 1280,
            viewportHeight: 720,
            canvasVisible: true,
            canvasRectWidth: 1280,
            canvasRectHeight: 720,
            fitsViewport: true,
            aspectRatioOk: true,
            canvasNonBlank: true,
            ready: true,
            errorCount: 0,
            passed: true,
          },
        ],
        pagehideSave: {
          passed: true,
          actionKey: 'ArrowRight',
          rawPresent: true,
          status: 'ok',
          stateHash: 'step1hash',
          expectedStateHash: 'step1hash',
          hashMatched: true,
          stepsTaken: 1,
          expectedStepsTaken: 1,
        },
        unloadErrorCount: 0,
        errors: [],
        failureReasons: [],
      },
      playthrough: rootPlaythrough,
      screenshots: null,
      failureReasons: [],
    },
    subpath: {
      ok: true,
      url: 'http://127.0.0.1:16780/nightcodex/v0.1.0/',
      subpathPrefix: DEFAULT_PREVIEW_SMOKE_SUBPATH,
      rootAsset404Verified: true,
      rootIndex404Verified: true,
      canvasNonBlank: true,
      playthrough: subpathPlaythrough,
      parityVsRootPreview: { passed: true, diffs: [] },
      failureReasons: [],
    },
    devParitySkipped: false,
    devParity: {
      ok: true,
      url: 'http://127.0.0.1:16780/',
      playthrough: devPlaythrough,
      parityVsRootPreview: { passed: true, diffs: [] },
      parityVsSubpath: { passed: true, diffs: [] },
      destroyLifecycle: {
        passed: true,
        url: 'http://127.0.0.1:16780/?seed=42&floors=5',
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
    wallDurationMs: 1420,
    failureReasons: [],
    ...overrides,
  };
}

describe('parsePreviewSmokeArgs', () => {
  it('returns documented defaults when no flags are provided', () => {
    const customRoot = path.join(os.tmpdir(), 'nightcodex-preview-smoke-root');
    const opts = parsePreviewSmokeArgs([], customRoot);

    expect(opts).toEqual({
      repoRoot: path.resolve(customRoot),
      distDir: path.resolve(customRoot, 'dist'),
      port: DEFAULT_PREVIEW_SMOKE_PORT,
      seed: DEFAULT_PREVIEW_SMOKE_SEED,
      floors: DEFAULT_PREVIEW_SMOKE_FLOORS,
      subpath: DEFAULT_PREVIEW_SMOKE_SUBPATH,
      screenshotsDir: null,
      skipDevParity: false,
      json: false,
      help: false,
    });
    expect(opts.port).toBe(16780);
    expect(opts.seed).toBe(42);
    expect(opts.floors).toBe(5);
    expect(opts.subpath).toBe('/nightcodex/v0.1.0/');
  });

  it('parses valid space-separated and equals-separated flags including boundaries', () => {
    const customRoot = path.join(os.tmpdir(), 'nightcodex-preview-args-root');

    const spaceOpts = parsePreviewSmokeArgs(
      [
        '--port',
        '16794',
        '--seed',
        '101',
        '--floors',
        '3',
        '--subpath',
        '/app/v1/',
        '--screenshots-dir',
        'docs/screens',
        '--skip-dev-parity',
        '--json',
        '--help',
      ],
      customRoot,
    );
    expect(spaceOpts).toEqual({
      repoRoot: path.resolve(customRoot),
      distDir: path.resolve(customRoot, 'dist'),
      port: 16794,
      seed: 101,
      floors: 3,
      subpath: '/app/v1/',
      screenshotsDir: path.resolve(customRoot, 'docs/screens'),
      skipDevParity: true,
      json: true,
      help: true,
    });

    const equalsOpts = parsePreviewSmokeArgs(
      [
        '--port=16794',
        '--seed=101',
        '--floors=1',
        '--subpath=/release/',
        '--screenshots-dir=artifacts/shots',
        '-h',
      ],
      customRoot,
    );
    expect(equalsOpts).toEqual({
      repoRoot: path.resolve(customRoot),
      distDir: path.resolve(customRoot, 'dist'),
      port: 16794,
      seed: 101,
      floors: 1,
      subpath: '/release/',
      screenshotsDir: path.resolve(customRoot, 'artifacts/shots'),
      skipDevParity: false,
      json: false,
      help: true,
    });

    const minBounds = parsePreviewSmokeArgs(['--port=1024', '--floors=1', '--seed=0'], customRoot);
    expect(minBounds.port).toBe(1024);
    expect(minBounds.floors).toBe(1);
    expect(minBounds.seed).toBe(0);

    const maxBounds = parsePreviewSmokeArgs(['--port=65535', '--floors=5'], customRoot);
    expect(maxBounds.port).toBe(65535);
    expect(maxBounds.floors).toBe(5);
  });

  it('rejects out-of-range and non-integer --port, --seed, and --floors values', () => {
    for (const badPort of ['80', '1023', '65536', '70000', 'abc', '16780.5', '-16780', '']) {
      expect(() => parsePreviewSmokeArgs(['--port', badPort], REPO_ROOT)).toThrow(
        /Invalid --port=.*expected integer in \[1024, 65535\]/,
      );
      expect(() => parsePreviewSmokeArgs([`--port=${badPort}`], REPO_ROOT)).toThrow(
        /Invalid --port=.*expected integer in \[1024, 65535\]/,
      );
    }

    for (const badSeed of ['-1', 'abc', '3.14', '1e5', '', '9007199254740993']) {
      expect(() => parsePreviewSmokeArgs(['--seed', badSeed], REPO_ROOT)).toThrow(
        /Invalid --seed=.*non-negative safe integer/,
      );
      expect(() => parsePreviewSmokeArgs([`--seed=${badSeed}`], REPO_ROOT)).toThrow(
        /Invalid --seed=.*non-negative safe integer/,
      );
    }

    for (const badFloors of ['0', '6', '-1', '2.5', 'abc', '']) {
      expect(() => parsePreviewSmokeArgs(['--floors', badFloors], REPO_ROOT)).toThrow(
        /Invalid --floors=.*expected integer in \[1, 5\]/,
      );
      expect(() => parsePreviewSmokeArgs([`--floors=${badFloors}`], REPO_ROOT)).toThrow(
        /Invalid --floors=.*expected integer in \[1, 5\]/,
      );
    }
  });

  it('rejects malformed, traversal, and encoded-separator --subpath values', () => {
    const invalidSubpaths: readonly string[] = [
      'nightcodex/',
      '/nightcodex',
      '/',
      '//',
      '/a//b/',
      '/a/./b/',
      '/a/../b/',
      '/a/%2e%2e/b/',
      '/a%2fb/',
      '/a%5cb/',
      '/a\\b/',
      '/a?q=1/',
      '/a#frag/',
      '/a b/',
      '/a%ZZ/b/',
      '/c:/app/',
    ];

    for (const badSubpath of invalidSubpaths) {
      expect(
        () => parsePreviewSmokeArgs(['--subpath', badSubpath], REPO_ROOT),
        `space form should reject "${badSubpath}"`,
      ).toThrow(/Invalid --subpath=.*must start and end with "\/"/);
      expect(
        () => parsePreviewSmokeArgs([`--subpath=${badSubpath}`], REPO_ROOT),
        `equals form should reject "${badSubpath}"`,
      ).toThrow(/Invalid --subpath=.*must start and end with "\/"/);
    }
  });

  it('rejects missing flag values, invalid --screenshots-dir, unknown flags, and positional args', () => {
    expect(() => parsePreviewSmokeArgs(['--port'], REPO_ROOT)).toThrow(
      /Option --port requires a value/,
    );
    expect(() => parsePreviewSmokeArgs(['--seed'], REPO_ROOT)).toThrow(
      /Option --seed requires a value/,
    );
    expect(() => parsePreviewSmokeArgs(['--floors'], REPO_ROOT)).toThrow(
      /Option --floors requires a value/,
    );
    expect(() => parsePreviewSmokeArgs(['--subpath'], REPO_ROOT)).toThrow(
      /Option --subpath requires a value/,
    );
    expect(() => parsePreviewSmokeArgs(['--screenshots-dir'], REPO_ROOT)).toThrow(
      /Option --screenshots-dir requires a value/,
    );

    expect(() => parsePreviewSmokeArgs(['--screenshots-dir', '--json'], REPO_ROOT)).toThrow(
      /Option --screenshots-dir requires a non-empty directory path/,
    );
    expect(() => parsePreviewSmokeArgs(['--screenshots-dir', '   '], REPO_ROOT)).toThrow(
      /Option --screenshots-dir requires a non-empty directory path/,
    );
    expect(() => parsePreviewSmokeArgs(['--screenshots-dir='], REPO_ROOT)).toThrow(
      /Option --screenshots-dir requires a non-empty directory path/,
    );
    expect(() => parsePreviewSmokeArgs(['--screenshots-dir=   '], REPO_ROOT)).toThrow(
      /Option --screenshots-dir requires a non-empty directory path/,
    );
    expect(() => parsePreviewSmokeArgs(['--screenshots-dir=bad\0path'], REPO_ROOT)).toThrow(
      /Option --screenshots-dir requires a non-empty directory path/,
    );

    expect(() => parsePreviewSmokeArgs(['--unknown-flag'], REPO_ROOT)).toThrow(
      /Unknown CLI flag: --unknown-flag/,
    );
    expect(() => parsePreviewSmokeArgs(['-x'], REPO_ROOT)).toThrow(/Unknown CLI flag: -x/);

    expect(() => parsePreviewSmokeArgs(['extra'], REPO_ROOT)).toThrow(
      /Unexpected positional argument: extra/,
    );
    expect(() => parsePreviewSmokeArgs(['--json', 'positional'], REPO_ROOT)).toThrow(
      /Unexpected positional argument: positional/,
    );
  });
});

describe('resolveSubpathStaticFile', () => {
  it('serves index.html and static JS/CSS assets under the subpath prefix', () => {
    const sandbox = makeTempDir('nightcodex-subpath-ok-');
    const distDir = path.join(sandbox, 'dist');
    const subpath = '/nightcodex/v0.1.0/';

    try {
      writeSyntheticDistFixture(distDir);

      expect(resolveSubpathStaticFile(distDir, subpath, subpath)).toEqual({
        status: 200,
        filePath: path.join(path.resolve(distDir), 'index.html'),
        contentType: 'text/html; charset=utf-8',
      });

      expect(resolveSubpathStaticFile(distDir, subpath, `${subpath}index.html`)).toEqual({
        status: 200,
        filePath: path.join(path.resolve(distDir), 'index.html'),
        contentType: 'text/html; charset=utf-8',
      });

      expect(resolveSubpathStaticFile(distDir, subpath, `${subpath}assets/index-abc.js`)).toEqual({
        status: 200,
        filePath: path.join(path.resolve(distDir), 'assets', 'index-abc.js'),
        contentType: 'application/javascript; charset=utf-8',
      });

      expect(resolveSubpathStaticFile(distDir, subpath, `${subpath}assets/index-abc.css`)).toEqual({
        status: 200,
        filePath: path.join(path.resolve(distDir), 'assets', 'index-abc.css'),
        contentType: 'text/css; charset=utf-8',
      });
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('returns 404 for root paths, missing trailing slash, traversal, dotfiles, directories, and missing files', () => {
    const sandbox = makeTempDir('nightcodex-subpath-reject-');
    const distDir = path.join(sandbox, 'dist');
    const subpath = '/nightcodex/v0.1.0/';

    try {
      writeSyntheticDistFixture(distDir);
      // Place a real file outside dist/ so traversal attempts would hit an existing file if unguarded.
      fs.writeFileSync(path.join(sandbox, 'outside.txt'), 'secret-outside-dist\n', 'utf8');

      const rejectedPaths: readonly string[] = [
        '/',
        '/index.html',
        '/assets/index-abc.js',
        '/assets/index-abc.css',
        '/nightcodex/v0.1.0',
        '/nightcodex/v0.1.0-other/index.html',
        `${subpath}../outside.txt`,
        `${subpath}assets/../../outside.txt`,
        `${subpath}%2e%2e/outside.txt`,
        `${subpath}assets/%2e%2e/%2e%2e/outside.txt`,
        `${subpath}assets%2findex-abc.js`,
        `${subpath}assets%5cindex-abc.js`,
        `${subpath}assets\\index-abc.js`,
        `${subpath}./index.html`,
        `${subpath}%2e/index.html`,
        `${subpath}assets//index-abc.js`,
        `${subpath}index.html?v=1`,
        `${subpath}index.html#frag`,
        `${subpath}index.html\0.js`,
        `${subpath}%ZZ`,
        `${subpath}.vite/manifest.json`,
        `${subpath}%2evite/manifest.json`,
        `${subpath}assets/.hidden.js`,
        `${subpath}assets`,
        `${subpath}assets/`,
        `${subpath}assets/missing.js`,
        `${subpath}missing.html`,
      ];

      for (const reqPath of rejectedPaths) {
        expect(
          resolveSubpathStaticFile(distDir, subpath, reqPath),
          `expected 404 for requestPathname="${reqPath}"`,
        ).toEqual({ status: 404 });
      }
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('returns 404 for symlinked assets/directories escaping or inside distDir and symlinked distDir', () => {
    const sandbox = makeTempDir('nightcodex-subpath-symlink-');
    const distDir = path.join(sandbox, 'dist');
    const outsideDir = path.join(sandbox, 'outside');
    const subpath = '/nightcodex/v0.1.0/';
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';

    try {
      writeSyntheticDistFixture(distDir);
      fs.mkdirSync(outsideDir, { recursive: true });
      const outsideSecret = path.join(outsideDir, 'secret.js');
      fs.writeFileSync(outsideSecret, 'export const leaked = true;\n', 'utf8');

      // 1. Directory symlink/junction escaping distDir
      fs.symlinkSync(outsideDir, path.join(distDir, 'assets', 'escape-dir'), dirLinkType);
      expect(
        resolveSubpathStaticFile(distDir, subpath, `${subpath}assets/escape-dir/secret.js`),
      ).toEqual({ status: 404 });

      // 2. Directory symlink/junction pointing inside distDir
      fs.symlinkSync(path.join(distDir, 'assets'), path.join(distDir, 'linked-assets'), dirLinkType);
      expect(
        resolveSubpathStaticFile(distDir, subpath, `${subpath}linked-assets/index-abc.js`),
      ).toEqual({ status: 404 });

      // 3. distDir itself is a symlink/junction
      const distLink = path.join(sandbox, 'dist-link');
      fs.symlinkSync(distDir, distLink, dirLinkType);
      expect(resolveSubpathStaticFile(distLink, subpath, subpath)).toEqual({ status: 404 });
      expect(
        resolveSubpathStaticFile(distLink, subpath, `${subpath}assets/index-abc.js`),
      ).toEqual({ status: 404 });

      // 4. File symlinks (escaping and inside distDir) when the host OS grants file symlink privilege
      const escapeFileLink = path.join(distDir, 'assets', 'escape-file.js');
      const internalFileLink = path.join(distDir, 'assets', 'internal-file.js');
      let fileSymlinksCreated = false;
      try {
        fs.symlinkSync(outsideSecret, escapeFileLink, 'file');
        fs.symlinkSync(path.join(distDir, 'assets', 'index-abc.js'), internalFileLink, 'file');
        fileSymlinksCreated = true;
      } catch (err: unknown) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
        if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EACCES')) {
          throw err;
        }
      }

      if (fileSymlinksCreated) {
        expect(
          resolveSubpathStaticFile(distDir, subpath, `${subpath}assets/escape-file.js`),
        ).toEqual({ status: 404 });
        expect(
          resolveSubpathStaticFile(distDir, subpath, `${subpath}assets/internal-file.js`),
        ).toEqual({ status: 404 });
      }
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('returns 404 for invalid subpathPrefix or invalid distDir arguments', () => {
    const sandbox = makeTempDir('nightcodex-subpath-invalid-');
    const distDir = path.join(sandbox, 'dist');

    try {
      writeSyntheticDistFixture(distDir);

      const invalidPrefixes: readonly string[] = [
        '',
        '/',
        'nightcodex/',
        '/nightcodex',
        '/a/../b/',
        '/a/%2e%2e/b/',
        '/a%2fb/',
        '/a\\b/',
      ];
      for (const badPrefix of invalidPrefixes) {
        expect(
          resolveSubpathStaticFile(distDir, badPrefix, `${badPrefix}index.html`),
          `expected 404 for invalid subpathPrefix="${badPrefix}"`,
        ).toEqual({ status: 404 });
      }

      const validPrefix = '/nightcodex/v0.1.0/';
      expect(resolveSubpathStaticFile('', validPrefix, validPrefix)).toEqual({ status: 404 });
      expect(resolveSubpathStaticFile('   ', validPrefix, validPrefix)).toEqual({ status: 404 });
      expect(
        resolveSubpathStaticFile(path.join(sandbox, 'nonexistent'), validPrefix, validPrefix),
      ).toEqual({ status: 404 });
      expect(
        resolveSubpathStaticFile(path.join(distDir, 'index.html'), validPrefix, validPrefix),
      ).toEqual({ status: 404 });
      expect(resolveSubpathStaticFile(`${distDir}\0`, validPrefix, validPrefix)).toEqual({
        status: 404,
      });
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });
});

describe('comparePreviewPlaythroughParity', () => {
  it('returns passed=true and empty diffs when all 9 fields match', () => {
    const baseline = createBaseParityFields();
    const candidate = { ...baseline };

    expect(comparePreviewPlaythroughParity(baseline, candidate)).toEqual({
      passed: true,
      diffs: [],
    });
  });

  it('detects exact diffs independently on every single parity field', () => {
    const baseline = createBaseParityFields();

    const singleFieldCases: ReadonlyArray<{
      readonly field: keyof ParityFields;
      readonly mutated: Partial<ParityFields>;
      readonly expectedDiff: string;
    }> = [
      {
        field: 'finalStateHash',
        mutated: { finalStateHash: 'ffeeddccbbaa' },
        expectedDiff: 'finalStateHash: a1b2c3d4e5f6 !== ffeeddccbbaa',
      },
      {
        field: 'browserDomDigest',
        mutated: { browserDomDigest: 'dom-digest-999' },
        expectedDiff: 'browserDomDigest: dom-digest-001 !== dom-digest-999',
      },
      {
        field: 'outcome',
        mutated: { outcome: 'gameover' },
        expectedDiff: 'outcome: victory !== gameover',
      },
      {
        field: 'floorReached',
        mutated: { floorReached: 4 },
        expectedDiff: 'floorReached: 5 !== 4',
      },
      {
        field: 'finalFloor',
        mutated: { finalFloor: 3 },
        expectedDiff: 'finalFloor: 5 !== 3',
      },
      {
        field: 'stepsTaken',
        mutated: { stepsTaken: 185 },
        expectedDiff: 'stepsTaken: 184 !== 185',
      },
      {
        field: 'battlesWon',
        mutated: { battlesWon: 11 },
        expectedDiff: 'battlesWon: 12 !== 11',
      },
      {
        field: 'pactsSucceeded',
        mutated: { pactsSucceeded: 3 },
        expectedDiff: 'pactsSucceeded: 4 !== 3',
      },
      {
        field: 'relicsCollected',
        mutated: { relicsCollected: 6 },
        expectedDiff: 'relicsCollected: 5 !== 6',
      },
    ];

    expect(singleFieldCases).toHaveLength(9);

    for (const testCase of singleFieldCases) {
      const candidate: ParityFields = { ...baseline, ...testCase.mutated };
      const result = comparePreviewPlaythroughParity(baseline, candidate);
      expect(result, `mismatch check for field "${testCase.field}"`).toEqual({
        passed: false,
        diffs: [testCase.expectedDiff],
      });
    }
  });

  it('collects multiple diffs in deterministic field order', () => {
    const baseline = createBaseParityFields();
    const candidate: ParityFields = {
      ...baseline,
      finalStateHash: 'deadbeef',
      stepsTaken: 190,
      relicsCollected: 2,
    };

    expect(comparePreviewPlaythroughParity(baseline, candidate)).toEqual({
      passed: false,
      diffs: [
        'finalStateHash: a1b2c3d4e5f6 !== deadbeef',
        'stepsTaken: 184 !== 190',
        'relicsCollected: 5 !== 2',
      ],
    });
  });
});

describe('formatPreviewSmokeUsage & formatPreviewSmokeHumanReport', () => {
  it('formats CLI usage text mentioning the entrypoint, all flags, and default values', () => {
    const usage = formatPreviewSmokeUsage();

    expect(usage).toContain('tools/balance/ts-loader.mjs');
    expect(usage).toContain('tools/release/preview-smoke.ts');
    for (const flag of [
      '--port',
      '--seed',
      '--floors',
      '--subpath',
      '--screenshots-dir',
      '--skip-dev-parity',
      '--json',
      '-h',
      '--help',
    ]) {
      expect(usage).toContain(flag);
    }
    expect(usage).toContain(String(DEFAULT_PREVIEW_SMOKE_PORT));
    expect(usage).toContain(String(DEFAULT_PREVIEW_SMOKE_SEED));
    expect(usage).toContain(String(DEFAULT_PREVIEW_SMOKE_FLOORS));
    expect(usage).toContain(DEFAULT_PREVIEW_SMOKE_SUBPATH);
  });

  it('formats a full PASS human report with root, subpath, dev parity, screenshots, and perfNotes', () => {
    const base = createMockPreviewSmokeReport();
    const report: PreviewSmokeReport = {
      ...base,
      rootPreview: {
        ...base.rootPreview,
        playthrough: {
          ...base.rootPreview.playthrough,
          perfBudgetNotes: ['maxFrameMs within software-60hz budget'],
        },
        screenshots: {
          passed: true,
          timestamp: '20261209T213000Z',
          outputDir: path.join(REPO_ROOT, 'docs', 'screens'),
          files: [
            {
              kind: 'explore',
              filename: 'prod-explore-20261209T213000Z.png',
              filePath: path.join(REPO_ROOT, 'docs', 'screens', 'prod-explore-20261209T213000Z.png'),
              sourceTag: 'explore-start',
              bytes: 42_100,
            },
          ],
          errorCount: 0,
          desyncErrorCount: 0,
          failureReasons: [],
        },
      },
    };

    const output = formatPreviewSmokeHumanReport(report);

    expect(output).toContain('Nightcodex Preview Smoke — PASS (1420ms)');
    expect(output).toContain('renderer=software-60hz (60Hz)');
    expect(output).toContain('[Step 1] Root vite preview (http://127.0.0.1:16780/): PASS');
    expect(output).toContain('pagehideSave=OK');
    expect(output).toContain('perfNotes: maxFrameMs within software-60hz budget');
    expect(output).toContain('screenshots: PASS (prod-explore-20261209T213000Z.png=42100B)');
    expect(output).toContain(
      '[Step 2] Subpath (http://127.0.0.1:16780/nightcodex/v0.1.0/): PASS',
    );
    expect(output).toContain('parityVsRoot=EXACT');
    expect(output).toContain(
      '[Step 3] Vite dev parity & destroy (http://127.0.0.1:16780/): PASS',
    );
    expect(output).toContain('vsRoot=EXACT vsSubpath=EXACT');
    expect(output).toContain('destroy(): PASS');
    expect(output).not.toContain('Failures (');
  });

  it('formats Step 3 as SKIPPED when skipDevParity is enabled', () => {
    const base = createMockPreviewSmokeReport();
    const report: PreviewSmokeReport = {
      ...base,
      environment: {
        gitSha: base.environment.gitSha,
        chromeVersion: base.environment.chromeVersion,
        gpuDisabled: base.environment.gpuDisabled,
        rendererMode: base.environment.rendererMode,
        viewport: base.environment.viewport,
        devicePixelRatio: base.environment.devicePixelRatio,
      },
      options: {
        ...base.options,
        skipDevParity: true,
      },
      devParitySkipped: true,
      devParity: null,
    };

    const output = formatPreviewSmokeHumanReport(report);

    expect(output).toContain('Nightcodex Preview Smoke — PASS');
    expect(output).toContain('skipDevParity=true');
    expect(output).toContain(
      '[Step 3] Vite dev parity & destroy lifecycle: SKIPPED (--skip-dev-parity)',
    );
    expect(output).not.toContain('screenshots:');
    expect(output).not.toContain('perfNotes:');
    expect(output).not.toContain('Failures (');
  });

  it('formats a FAIL human report with section statuses and every failure reason', () => {
    const base = createMockPreviewSmokeReport();
    const failureReasons = [
      'Root preview smoke canvas appears blank on boot.',
      'Subpath vs Root Preview parity mismatch: finalStateHash: a1b2c3d4e5f6 !== deadbeef',
      'Expected 0 <canvas> elements after handle.destroy(), found 1.',
    ] as const;

    const failedReport: PreviewSmokeReport = {
      ...base,
      ok: false,
      rootPreview: {
        ...base.rootPreview,
        ok: false,
        smoke: {
          ...base.rootPreview.smoke,
          ok: false,
          canvasNonBlank: false,
          pagehideSave: {
            ...base.rootPreview.smoke.pagehideSave,
            passed: false,
            hashMatched: false,
          },
          failureReasons: [failureReasons[0]],
        },
        failureReasons: [failureReasons[0]],
      },
      subpath: {
        ...base.subpath,
        ok: false,
        parityVsRootPreview: {
          passed: false,
          diffs: ['finalStateHash: a1b2c3d4e5f6 !== deadbeef'],
        },
        failureReasons: [failureReasons[1]],
      },
      devParity:
        base.devParity !== null
          ? {
              ...base.devParity,
              ok: false,
              parityVsRootPreview: {
                passed: false,
                diffs: ['stepsTaken: 184 !== 185'],
              },
              destroyLifecycle: {
                ...base.devParity.destroyLifecycle,
                passed: false,
                canvasCountAfterDestroy: 1,
                failureReasons: [failureReasons[2]],
              },
              failureReasons: [failureReasons[2]],
            }
          : null,
      failureReasons: [...failureReasons],
    };

    const output = formatPreviewSmokeHumanReport(failedReport);

    expect(output).toContain('Nightcodex Preview Smoke — FAIL');
    expect(output).toContain('[Step 1] Root vite preview (http://127.0.0.1:16780/): FAIL');
    expect(output).toContain('pagehideSave=FAIL');
    expect(output).toContain(
      '[Step 2] Subpath (http://127.0.0.1:16780/nightcodex/v0.1.0/): FAIL',
    );
    expect(output).toContain('parityVsRoot=DIFF(finalStateHash: a1b2c3d4e5f6 !== deadbeef)');
    expect(output).toContain(
      '[Step 3] Vite dev parity & destroy (http://127.0.0.1:16780/): FAIL',
    );
    expect(output).toContain('vsRoot=DIFF vsSubpath=EXACT');
    expect(output).toContain('destroy(): FAIL');
    expect(output).toContain('Failures (3):');
    for (const reason of failureReasons) {
      expect(output).toContain(`  - ${reason}`);
    }
  });
});

describe('Node v26 strip-only CLI smoke & import hygiene', () => {
  it('exits 0 on --help with usage output and zero non-ExperimentalWarning stderr', () => {
    const proc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/preview-smoke.ts', '--help'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 10_000,
      },
    );

    expect(proc.error).toBeUndefined();
    expect(proc.status).toBe(0);
    expect(stripNodeExperimentalWarnings(proc.stderr)).toBe('');
    expect(proc.stdout.trim()).toBe(formatPreviewSmokeUsage());
  });

  it('exits non-zero with a clear stderr message on an unknown CLI flag', () => {
    const proc = spawnSync(
      process.execPath,
      [
        '--import',
        './tools/balance/ts-loader.mjs',
        'tools/release/preview-smoke.ts',
        '--unknown-flag',
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 10_000,
      },
    );

    expect(proc.error).toBeUndefined();
    expect(proc.status).toBe(1);
    expect(proc.stdout).toBe('');
    expect(stripNodeExperimentalWarnings(proc.stderr)).toMatch(
      /Error:\s*Unknown CLI flag:\s*--unknown-flag/,
    );
  });

  it('complies with Node strip-only TypeScript syntax and avoids src/sim/<non-index> imports via OXC AST (Retro P2 #11)', () => {
    const simAudit = auditSimImportPurity(REPO_ROOT);
    expect(simAudit.ok, simAudit.violations.join('\n')).toBe(true);
    expect(simAudit.scannedFiles).toBeGreaterThanOrEqual(20);
    expect(simAudit.violations.filter((v) => v.includes('preview-smoke.ts'))).toEqual([]);

    const toolsAudit = auditReleaseToolsCodeQuality(REPO_ROOT);
    expect(toolsAudit.ok, toolsAudit.violations.join('\n')).toBe(true);
    expect(toolsAudit.scannedFiles).toBeGreaterThanOrEqual(4);
    expect(toolsAudit.violations.filter((v) => v.includes('preview-smoke.ts'))).toEqual([]);
  });
});

describe('Commit 4A strict audit regressions (P1 #1-#4 & P2 #5-#7)', () => {
  it('P1 #1: evaluatePlaythroughStageFailures rejects wrong-prefix assets, non-200 assets, 0 JS or 0 CSS chunks, and digest.passed === false on Step 1 & Step 2', () => {
    const baseReport = createMockPreviewSmokeReport();
    const baseDigest = baseReport.rootPreview.playthrough;

    const okFailures = evaluatePlaythroughStageFailures({
      stageLabel: 'Step 1 playthrough',
      expectedAssetPrefix: 'http://127.0.0.1:16780/assets/',
      digest: baseDigest,
      canvasNonBlank: true,
      wrongPrefixAssetUrls: [],
      non200AssetUrls: [],
      jsChunkCount: 12,
      cssChunkCount: 1,
    });
    expect(okFailures).toEqual([]);

    const wrongPrefixFailures = evaluatePlaythroughStageFailures({
      stageLabel: 'Step 1 playthrough',
      expectedAssetPrefix: 'http://127.0.0.1:16780/assets/',
      digest: { ...baseDigest, passed: false },
      canvasNonBlank: true,
      wrongPrefixAssetUrls: ['http://127.0.0.1:16780/other.js'],
      non200AssetUrls: ['http://127.0.0.1:16780/assets/index-abc.js (status=304)'],
      jsChunkCount: 0,
      cssChunkCount: 1,
    });
    expect(wrongPrefixFailures.some((r) => /outside/i.test(r))).toBe(true);
    expect(wrongPrefixFailures.some((r) => /non-200/i.test(r))).toBe(true);
    expect(wrongPrefixFailures.some((r) => /js=0/i.test(r))).toBe(true);

    // Even if individual fields look ok, digest.passed === false must never silently pass
    const digestFailed = evaluatePlaythroughStageFailures({
      stageLabel: 'Step 1 playthrough',
      expectedAssetPrefix: 'http://127.0.0.1:16780/assets/',
      digest: { ...baseDigest, passed: false },
      canvasNonBlank: true,
      wrongPrefixAssetUrls: [],
      non200AssetUrls: [],
      jsChunkCount: 12,
      cssChunkCount: 1,
    });
    expect(digestFailed.length).toBeGreaterThanOrEqual(1);
    expect(digestFailed.some((r) => /passed=false/i.test(r))).toBe(true);
  });

  it('P1 #2: resolves percent-encoded non-ASCII subpaths and avoids false-positive wrongPrefix on /assets/ subpaths', () => {
    const tmpDir = makeTempDir('nightcodex-subpath-unicode-');
    try {
      writeSyntheticDistFixture(tmpDir);

      // Non-ASCII subpath with Chrome percent-encoded request pathname (uppercase & lowercase hex)
      const resUpper = resolveSubpathStaticFile(tmpDir, '/app/café/', '/app/caf%C3%A9/');
      expect(resUpper.status).toBe(200);
      if (resUpper.status === 200) {
        expect(path.basename(resUpper.filePath)).toBe('index.html');
      }

      const resLowerAsset = resolveSubpathStaticFile(
        tmpDir,
        '/app/café/',
        '/app/caf%c3%a9/assets/index-abc.js',
      );
      expect(resLowerAsset.status).toBe(200);

      // Root & wrong prefix remain strict 404
      expect(resolveSubpathStaticFile(tmpDir, '/app/café/', '/').status).toBe(404);
      expect(resolveSubpathStaticFile(tmpDir, '/app/café/', '/assets/index-abc.js').status).toBe(404);

      // extractAssetChunkUrls: non-ASCII expected prefix matches percent-encoded browser response URL
      const unicodeAudit = extractAssetChunkUrls(
        [
          { url: 'http://127.0.0.1:16780/app/caf%C3%A9/?seed=42', status: 200, mimeType: 'text/html' },
          {
            url: 'http://127.0.0.1:16780/app/caf%c3%a9/assets/index-abc12345.js',
            status: 200,
            mimeType: 'application/javascript',
          },
          {
            url: 'http://127.0.0.1:16780/app/caf%C3%A9/assets/index-abc12345.css',
            status: 200,
            mimeType: 'text/css',
          },
        ],
        'http://127.0.0.1:16780/app/café/assets/',
      );
      expect(unicodeAudit.wrongPrefixAssetUrls).toEqual([]);
      expect(unicodeAudit.non200AssetUrls).toEqual([]);
      expect(unicodeAudit.jsChunkUrls).toHaveLength(1);
      expect(unicodeAudit.cssChunkUrls).toHaveLength(1);

      // extractAssetChunkUrls: non-JS/CSS files under an /assets/v1/ subpath (HTML entry, favicon, manifest)
      // must NOT self-flag as wrongPrefixAssetUrls, while leaked root /assets/..., nested sub/assets/...,
      // and stray JS/CSS outside expectedAssetPrefix MUST still be caught!
      const assetsSubpathAudit = extractAssetChunkUrls(
        [
          { url: 'http://127.0.0.1:16780/assets/v1/?seed=42&floors=5', status: 200, mimeType: 'text/html' },
          { url: 'http://127.0.0.1:16780/assets/v1/index.html', status: 200, mimeType: 'text/html' },
          { url: 'http://127.0.0.1:16780/assets/v1/favicon.ico', status: 200, mimeType: 'image/x-icon' },
          {
            url: 'http://127.0.0.1:16780/assets/v1/manifest.webmanifest',
            status: 200,
            mimeType: 'application/manifest+json',
          },
          {
            url: 'http://127.0.0.1:16780/assets/v1/assets/index-abc12345.js',
            status: 200,
            mimeType: 'application/javascript',
          },
          {
            url: 'http://127.0.0.1:16780/assets/v1/assets/index-abc12345.css',
            status: 200,
            mimeType: 'text/css',
          },
          {
            url: 'http://127.0.0.1:16780/assets/leaked-root.js',
            status: 200,
            mimeType: 'application/javascript',
          },
          {
            url: 'http://127.0.0.1:16780/assets/v1/sub/assets/nested.png',
            status: 200,
            mimeType: 'image/png',
          },
          {
            url: 'http://127.0.0.1:16780/assets/v1/rogue.js',
            status: 200,
            mimeType: 'application/javascript',
          },
          {
            url: 'http://127.0.0.1:16780/assets/v1/assets/stale-304.js',
            status: 304,
            mimeType: 'application/javascript',
          },
        ],
        'http://127.0.0.1:16780/assets/v1/assets/',
      );
      expect(assetsSubpathAudit.wrongPrefixAssetUrls).toEqual([
        'http://127.0.0.1:16780/assets/leaked-root.js',
        'http://127.0.0.1:16780/assets/v1/rogue.js',
        'http://127.0.0.1:16780/assets/v1/sub/assets/nested.png',
      ]);
      expect(assetsSubpathAudit.non200AssetUrls).toEqual([
        'http://127.0.0.1:16780/assets/v1/assets/stale-304.js (status=304)',
      ]);
      expect(assetsSubpathAudit.jsChunkUrls).toEqual([
        'http://127.0.0.1:16780/assets/v1/assets/index-abc12345.js',
      ]);
      expect(assetsSubpathAudit.cssChunkUrls).toEqual([
        'http://127.0.0.1:16780/assets/v1/assets/index-abc12345.css',
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1 #2 & P2 #7: startSubpathStaticServer serves GET/HEAD/query/non-ASCII subpath, returns 405 for POST, and strict 404 at root', async () => {
    const tmpDir = makeTempDir('nightcodex-subpath-srv-');
    let server: Awaited<ReturnType<typeof startSubpathStaticServer>> | null = null;
    try {
      writeSyntheticDistFixture(tmpDir);
      // Use an ephemeral high port likely free on localhost
      const testPort = 19400 + (process.pid % 500);
      server = await startSubpathStaticServer({
        distDir: tmpDir,
        subpathPrefix: '/app/café/',
        port: testPort,
      });

      expect(server.url).toBe(`http://127.0.0.1:${testPort}/app/caf%C3%A9/`);

      const rootRes = await fetch(`http://127.0.0.1:${testPort}/`);
      expect(rootRes.status).toBe(404);
      await rootRes.body?.cancel();

      const rootAssetRes = await fetch(`http://127.0.0.1:${testPort}/assets/index-abc.js`);
      expect(rootAssetRes.status).toBe(404);
      await rootAssetRes.body?.cancel();

      const getIndexRes = await fetch(`${server.url}?seed=42&floors=1`);
      expect(getIndexRes.status).toBe(200);
      expect(getIndexRes.headers.get('content-type')).toContain('text/html');
      const htmlBody = await getIndexRes.text();
      expect(htmlBody).toContain('<div id="app"></div>');

      const headAssetRes = await fetch(`${server.url}assets/index-abc.js`, { method: 'HEAD' });
      expect(headAssetRes.status).toBe(200);
      expect(headAssetRes.headers.get('content-type')).toContain('javascript');
      expect(await headAssetRes.text()).toBe('');

      const postRes = await fetch(server.url, { method: 'POST' });
      expect(postRes.status).toBe(405);
      await postRes.body?.cancel();
    } finally {
      if (server !== null) {
        await server.stop();
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1 #4: selectCanonicalScreenshots refuses duplicate PNG copies and prefers terminal final over mid-battle shots', () => {
    const tmpDir = makeTempDir('nightcodex-shots-dedup-');
    try {
      const safeLabel = 'prod-shots-seed42';
      const ts = '20261210T010000Z';

      // Case 1: Only final.png exists -> must fail closed for explore & battle instead of copying final.png 3 times
      fs.writeFileSync(path.join(tmpDir, `${safeLabel}-final.png`), Buffer.alloc(100, 1));
      const onlyFinal = selectCanonicalScreenshots(tmpDir, safeLabel, ts);
      expect(onlyFinal.selections).toHaveLength(1);
      expect(onlyFinal.selections[0]?.kind).toBe('final');
      expect(onlyFinal.missingReasons.length).toBe(2);

      // Case 2: explore-start + boss-battle + final all exist -> 3 distinct files, final prefers 'final' (not boss-battle)
      fs.writeFileSync(path.join(tmpDir, `${safeLabel}-explore-start.png`), Buffer.alloc(100, 2));
      fs.writeFileSync(path.join(tmpDir, `${safeLabel}-boss-battle.png`), Buffer.alloc(100, 3));
      const distinct = selectCanonicalScreenshots(tmpDir, safeLabel, ts);
      expect(distinct.missingReasons).toEqual([]);
      expect(distinct.selections).toHaveLength(3);
      expect(distinct.selections.map((s) => `${s.kind}:${s.tag}`)).toEqual([
        'explore:explore-start',
        'battle:boss-battle',
        'final:final',
      ]);
      expect(new Set(distinct.selections.map((s) => s.sourcePath)).size).toBe(3);

      // Case 3: explore-start + boss-battle ONLY (no final.png, no battle-ready) -> battle takes boss-battle, final must NOT duplicate boss-battle!
      fs.rmSync(path.join(tmpDir, `${safeLabel}-final.png`));
      const noDupFallback = selectCanonicalScreenshots(tmpDir, safeLabel, ts);
      expect(noDupFallback.selections.map((s) => s.kind)).toEqual(['explore', 'battle']);
      expect(noDupFallback.missingReasons.length).toBe(1);
      expect(new Set(noDupFallback.selections.map((s) => s.sourcePath)).size).toBe(2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1 #3 & P2 #6-#7: runPreviewSmoke validates programmatic args, missing dist/index.html, and pre-aborted AbortSignal without calling process.exit', async () => {
    const emptyDist = makeTempDir('nightcodex-empty-dist-');
    try {
      await expect(
        runPreviewSmoke({
          distDir: emptyDist,
          port: 0,
          seed: 42,
          floors: 5,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
        }),
      ).rejects.toThrow(/Invalid port/i);

      await expect(
        runPreviewSmoke({
          distDir: emptyDist,
          port: 16780,
          seed: -5,
          floors: 5,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
        }),
      ).rejects.toThrow(/Invalid seed/i);

      await expect(
        runPreviewSmoke({
          distDir: emptyDist,
          port: 16780,
          seed: 42,
          floors: 99,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
        }),
      ).rejects.toThrow(/Invalid floors/i);

      await expect(
        runPreviewSmoke({
          distDir: emptyDist,
          port: 16780,
          seed: 42,
          floors: 5,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
        }),
      ).rejects.toThrow(/Missing production bundle entry/i);

      // Pre-aborted AbortSignal rejects cleanly before launching Chrome (no process.exit)
      writeSyntheticDistFixture(emptyDist);
      const ac = new AbortController();
      ac.abort();
      await expect(
        runPreviewSmoke({
          distDir: emptyDist,
          port: 16780,
          seed: 42,
          floors: 5,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
          signal: ac.signal,
        }),
      ).rejects.toThrow(/aborted/i);
      // Retro P2 #8: startSubpathStaticServer must reject invalid ports (0, 70000, NaN) immediately without 5s retry spin
      const badPortStart = Date.now();
      for (const badPort of [0, 80, -1, 70000, Number.NaN]) {
        await expect(
          startSubpathStaticServer({ distDir: emptyDist, subpathPrefix: '/app/', port: badPort }),
        ).rejects.toThrow(/Invalid port/i);
      }
      expect(Date.now() - badPortStart).toBeLessThan(1000);

      // Retro P2 #8: runPreviewSmoke must reject invalid screenshotsDir ('', '   ', NUL, existing regular file) immediately
      const existingFile = path.join(emptyDist, 'not-a-dir.txt');
      fs.writeFileSync(existingFile, 'x', 'utf8');
      for (const badShots of ['', '   ', 'bad\0path', existingFile]) {
        await expect(
          runPreviewSmoke({
            distDir: emptyDist,
            port: 16780,
            seed: 42,
            floors: 5,
            subpath: '/nightcodex/v0.1.0/',
            screenshotsDir: badShots,
            skipDevParity: true,
          }),
        ).rejects.toThrow(/screenshotsDir/i);
      }
    } finally {
      fs.rmSync(emptyDist, { recursive: true, force: true });
    }
  });

  it('Retro P1 #4 & P2 #9: computePlaythroughDigestPassed enforces chunk & network parity and createPreviewReadyLineDetector handles split ANSI/UTF-8 chunks', () => {
    const baseInput = {
      errorCount: 0,
      desyncErrorCount: 0,
      outcome: 'victory',
      canvasNonBlank: true,
      httpErrorCount: 0,
      loadingFailureCount: 0,
      expectedAssetPrefix: 'http://127.0.0.1:16780/assets/',
      wrongPrefixAssetCount: 0,
      non200AssetCount: 0,
      jsChunkCount: 3,
      cssChunkCount: 1,
      emittedChunkCount: 4,
    };
    expect(computePlaythroughDigestPassed(baseInput)).toBe(true);
    // Missing JS or CSS or emitted chunks when expectedAssetPrefix is set must set digest.passed = false
    expect(computePlaythroughDigestPassed({ ...baseInput, jsChunkCount: 0 })).toBe(false);
    expect(computePlaythroughDigestPassed({ ...baseInput, cssChunkCount: 0 })).toBe(false);
    expect(computePlaythroughDigestPassed({ ...baseInput, emittedChunkCount: 0 })).toBe(false);
    // Step 3 (expectedAssetPrefix === null) must still fail on HTTP errors or loading failures
    expect(
      computePlaythroughDigestPassed({
        ...baseInput,
        expectedAssetPrefix: null,
        jsChunkCount: 0,
        cssChunkCount: 0,
        emittedChunkCount: 0,
      }),
    ).toBe(true);
    expect(
      computePlaythroughDigestPassed({
        ...baseInput,
        expectedAssetPrefix: null,
        httpErrorCount: 1,
      }),
    ).toBe(false);
    expect(
      computePlaythroughDigestPassed({
        ...baseInput,
        expectedAssetPrefix: null,
        loadingFailureCount: 1,
      }),
    ).toBe(false);

    // evaluatePlaythroughStageFailures on Step 3 (expectedAssetPrefix === null) must report HTTP & loading failures
    const baseReport = createMockPreviewSmokeReport();
    const devFailReasons = evaluatePlaythroughStageFailures({
      stageLabel: 'Step 3 vite dev playthrough',
      expectedAssetPrefix: null,
      digest: {
        ...baseReport.rootPreview.playthrough,
        httpErrors: [{ url: 'http://127.0.0.1:16780/src/missing.css', status: 404, mimeType: 'text/plain' }],
        loadingFailures: [{ url: 'http://127.0.0.1:16780/src/broken.ts', errorText: 'net::ERR_FAILED', canceled: false }],
      },
      canvasNonBlank: true,
      wrongPrefixAssetUrls: [],
      non200AssetUrls: [],
      jsChunkCount: 0,
      cssChunkCount: 0,
    });
    expect(devFailReasons.some((r) => /404/.test(r))).toBe(true);
    expect(devFailReasons.some((r) => /loading failure/i.test(r))).toBe(true);

    // Retro P2 #9: split ANSI CSI escape & multi-byte UTF-8 across chunk boundaries must still detect readiness
    const detector = createPreviewReadyLineDetector(16780);
    expect(detector.pushChunk(Buffer.from('  ➜  Local:   http://127.0.0.1:\x1b['))).toBe(false);
    expect(detector.pushChunk(Buffer.from('1m16780\x1b[22m/\n'))).toBe(true);
    expect(detector.isReady()).toBe(true);

    // Multi-byte UTF-8 bullet "➜" (0xE2 0x9E 0x9C) split across chunks + split ANSI code
    const utf8Detector = createPreviewReadyLineDetector(16794);
    expect(utf8Detector.pushChunk(Buffer.from([0x20, 0x20, 0xe2]))).toBe(false);
    expect(utf8Detector.pushChunk(Buffer.concat([Buffer.from([0x9e, 0x9c]), Buffer.from('  Local:   http://localhost:\x1b[1')]))).toBe(false);
    expect(utf8Detector.pushChunk(Buffer.from('m16794\x1b[22m/\n'))).toBe(true);
  });

  it('Retro P1 #1: mid-flight AbortSignal promptly aborts an active runPreviewSmoke browser session and releases the port', async () => {
    const tmpDist = makeTempDir('nightcodex-midflight-abort-');
    const abortPort = 19520 + (process.pid % 400);
    const ac = new AbortController();
    const timer = setTimeout(() => {
      ac.abort();
    }, 2000);
    try {
      writeSyntheticDistFixture(tmpDist);
      const start = Date.now();
      await expect(
        runPreviewSmoke({
          distDir: tmpDist,
          port: abortPort,
          seed: 42,
          floors: 1,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
          signal: ac.signal,
        }),
      ).rejects.toThrow(/aborted/i);
      const elapsedMs = Date.now() - start;
      expect(elapsedMs).toBeLessThan(12_000);

      // Verify the port is immediately bindable (no orphaned Vite preview process)
      await new Promise<void>((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.once('listening', () => {
          probe.close((err) => {
            if (err) reject(err);
            else resolve();
          });
        });
        probe.listen({ host: '127.0.0.1', port: abortPort, exclusive: true });
      });
    } finally {
      clearTimeout(timer);
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });
});

describe('Deep Audit Commit 7 regressions (P1 #3b, P1 #7, P2 #8, P2 #9, P2 #10)', () => {
  it('P1 #3b: CLI emits structured JSON error payload to stdout when failing with --json', () => {
    const proc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/preview-smoke.ts', '--json', '--port', '80'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(proc.error).toBeUndefined();
    expect(proc.status).toBe(1);
    const payload = JSON.parse(proc.stdout) as { ok: boolean; error: string; errors: string[] };
    expect(payload.ok).toBe(false);
    expect(payload.error).toMatch(/Invalid --port/i);
    expect(payload.errors).toEqual([payload.error]);
  });

  it('P1 #7: resolveSubpathStaticFile rejects Windows trailing-dot/trailing-space/control-char segments with 404', () => {
    const sandbox = makeTempDir('nightcodex-subpath-windot-');
    const distDir = path.join(sandbox, 'dist');
    const subpath = '/nightcodex/v0.1.0/';
    try {
      writeSyntheticDistFixture(distDir);
      for (const badReq of [
        `${subpath}index.html.`,
        `${subpath}index.html%20`,
        `${subpath}assets./index-abc.js`,
        `${subpath}assets%20/index-abc.js`,
        `${subpath}%20index.html`,
        `${subpath}index%1f.html`,
      ]) {
        expect(resolveSubpathStaticFile(distDir, subpath, badReq), badReq).toEqual({ status: 404 });
      }
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('P2 #8: createPreviewReadyLineDetector rejects port-prefix collisions (1678 vs 16780) and preserves ANSI sequences across 8192-byte buffer wrap', () => {
    const prefixDetector = createPreviewReadyLineDetector(1678);
    expect(prefixDetector.pushChunk(Buffer.from('  ➜  Local:   http://127.0.0.1:16780/\n'))).toBe(false);
    expect(prefixDetector.isReady()).toBe(false);

    // Split 1678 + 0/ across chunks must also NOT false-positive on 1678
    const splitPrefixDetector = createPreviewReadyLineDetector(1678);
    expect(splitPrefixDetector.pushChunk(Buffer.from('http://127.0.0.1:1678'))).toBe(false);
    expect(splitPrefixDetector.pushChunk(Buffer.from('0/\n'))).toBe(false);
    expect(splitPrefixDetector.isReady()).toBe(false);

    // 8200+ byte stream aligned so -4096 cuts right after \x1b before [1m16780\x1b[22m/
    const wrapDetector = createPreviewReadyLineDetector(16780);
    const prefixPad = 'x'.repeat(4090);
    const tailPad = 'y'.repeat(4080);
    const bigChunk = Buffer.from(`${prefixPad}http://127.0.0.1:\x1b[1m16780\x1b[22m/\n${tailPad}`);
    expect(bigChunk.byteLength).toBeGreaterThan(8192);
    expect(wrapDetector.pushChunk(bigChunk)).toBe(true);
    expect(wrapDetector.isReady()).toBe(true);

    // Cross-chunk >8192 byte wrap with incomplete \x1b at end of chunk 1 and [1m16780\x1b[22m/ at start of chunk 2
    const crossWrapDetector = createPreviewReadyLineDetector(16780);
    expect(
      crossWrapDetector.pushChunk(Buffer.from(`${'a'.repeat(8180)}http://127.0.0.1:\x1b`)),
    ).toBe(false);
    expect(
      crossWrapDetector.pushChunk(Buffer.from(`[1m16780\x1b[22m/\n${'b'.repeat(4096)}`)),
    ).toBe(true);
  });

  it('P2 #9: startSubpathStaticServer fails fast (<500ms) when target port is already busy', async () => {
    const sandbox = makeTempDir('nightcodex-subpath-busy-');
    const distDir = path.join(sandbox, 'dist');
    writeSyntheticDistFixture(distDir);

    const holder = net.createServer();
    try {
      const busyPort = await new Promise<number>((resolve, reject) => {
        holder.once('error', reject);
        holder.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
          const addr = holder.address();
          if (addr === null || typeof addr === 'string') {
            reject(new Error('Unexpected server address'));
            return;
          }
          resolve(addr.port);
        });
      });

      const start = Date.now();
      await expect(
        startSubpathStaticServer({
          distDir,
          subpathPrefix: '/nightcodex/v0.1.0/',
          port: busyPort,
        }),
      ).rejects.toThrow(/already in use|already responding/i);
      expect(Date.now() - start).toBeLessThan(1000);

      // waitForPortFree(freePort, 0) must probe once and resolve instead of throwing off-by-one timeout
      await new Promise<void>((resolve) => holder.close(() => resolve()));
      await expect(waitForPortFree(busyPort, 0)).resolves.toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => {
        if (holder.listening) {
          holder.close(() => resolve());
        } else {
          resolve();
        }
      });
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('Commit 7 R1 P1 #2 & P2 #4: waitForPortFree keeps event loop alive in standalone Node, aborts promptly during backoff, and rejects invalid ports immediately', async () => {
    // R1 P2 #4: invalid ports (0, -1, 70000, NaN) must reject immediately without spinning or falsely resolving
    const invalidStart = Date.now();
    for (const badPort of [0, -1, 70000, Number.NaN]) {
      await expect(waitForPortFree(badPort, 3000), `port=${badPort}`).rejects.toThrow(/Invalid port/i);
    }
    expect(Date.now() - invalidStart).toBeLessThan(500);

    // R1 P1 #2: hold a real port and verify standalone Node subprocess does NOT exit 0 prematurely due to unref'd timer
    const holder = net.createServer();
    try {
      const busyPort = await new Promise<number>((resolve, reject) => {
        holder.once('error', reject);
        holder.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
          const addr = holder.address();
          if (addr === null || typeof addr === 'string') {
            reject(new Error('Unexpected server address'));
            return;
          }
          resolve(addr.port);
        });
      });

      const subStart = Date.now();
      const subRes = spawnSync(
        process.execPath,
        [
          '--import',
          './tools/balance/ts-loader.mjs',
          '--input-type=module',
          '-e',
          `import { waitForPortFree } from './tools/release/preview-smoke.ts'; try { await waitForPortFree(${busyPort}, 300); console.log('FREE'); } catch (e) { console.error('BUSY:' + (e instanceof Error ? e.message : String(e))); process.exitCode = 1; }`,
        ],
        { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
      );
      const subElapsed = Date.now() - subStart;
      expect(subRes.error).toBeUndefined();
      expect(subRes.status, `stdout=${subRes.stdout} stderr=${subRes.stderr}`).toBe(1);
      expect(subRes.stderr).toMatch(/BUSY:/);
      expect(subElapsed).toBeGreaterThanOrEqual(250);

      // Abort during sleep backoff must reject promptly (<1000ms) instead of waiting 5000ms
      const ac = new AbortController();
      const abortTimer = setTimeout(() => ac.abort(), 120);
      const abortStart = Date.now();
      try {
        await expect(waitForPortFree(busyPort, 5000, ac.signal)).rejects.toThrow(/Aborted/i);
      } finally {
        clearTimeout(abortTimer);
      }
      expect(Date.now() - abortStart).toBeLessThan(1000);
    } finally {
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  });

  it('P2 #10: runPreviewSmoke rejects screenshotsDir equal to or inside distDir before launching Chrome', async () => {
    const sandbox = makeTempDir('nightcodex-shots-inside-dist-');
    const distDir = path.join(sandbox, 'dist');
    try {
      writeSyntheticDistFixture(distDir);
      for (const badShotsDir of [
        distDir,
        path.join(distDir, 'assets'),
        path.join(distDir, 'nested', 'screens'),
      ]) {
        await expect(
          runPreviewSmoke({
            distDir,
            port: 16780,
            seed: 42,
            floors: 1,
            subpath: '/nightcodex/v0.1.0/',
            screenshotsDir: badShotsDir,
            skipDevParity: true,
          }),
        ).rejects.toThrow(/screenshotsDir/i);
      }
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('Cross-Commit Audit P2 #4: runPreviewSmoke fails fast before launching Chrome on regular-file or dangling-symlink screenshotsDir ancestor and symlinked distDir', async () => {
    const sandbox = makeTempDir('nightcodex-xcommit-p24-');
    const distDir = path.join(sandbox, 'dist');
    const blockerFile = path.join(sandbox, 'blocker.txt');
    const distLink = path.join(sandbox, 'dist-link');
    const danglingLink = path.join(sandbox, 'dangling-link');
    try {
      writeSyntheticDistFixture(distDir);
      fs.writeFileSync(blockerFile, 'not a directory', 'utf8');

      // 1. Regular-file ancestor for screenshotsDir must fail immediately (<1000ms) with /screenshotsDir/i
      const start1 = Date.now();
      await expect(
        runPreviewSmoke({
          distDir,
          port: 19681,
          seed: 42,
          floors: 1,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: path.join(blockerFile, 'shots'),
          skipDevParity: true,
        }),
      ).rejects.toThrow(/screenshotsDir/i);
      expect(Date.now() - start1).toBeLessThan(1000);

      // 2. Dangling symlink/junction ancestor for screenshotsDir must fail immediately (<1000ms) instead of swallowing ENOENT
      let danglingCreated = true;
      try {
        fs.symlinkSync(
          path.join(sandbox, 'does-not-exist'),
          danglingLink,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      } catch {
        danglingCreated = false;
      }
      expect(danglingCreated).toBe(true);
      const ac = new AbortController();
      const abortTimer = setTimeout(() => ac.abort(), 1500);
      try {
        const startDangling = Date.now();
        await expect(
          runPreviewSmoke({
            distDir,
            port: 19683,
            seed: 42,
            floors: 1,
            subpath: '/nightcodex/v0.1.0/',
            screenshotsDir: path.join(danglingLink, 'shots'),
            skipDevParity: true,
            signal: ac.signal,
          }),
        ).rejects.toThrow(/screenshotsDir.*(?:unresolvable|symbolic link|symlink)/i);
        expect(Date.now() - startDangling).toBeLessThan(1000);
      } finally {
        clearTimeout(abortTimer);
      }

      // 3. Symlinked/junction distDir must fail immediately (<1000ms) before Chrome launch
      let linkCreated = true;
      try {
        fs.symlinkSync(distDir, distLink, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        linkCreated = false;
      }
      expect(linkCreated).toBe(true);
      const start2 = Date.now();
      await expect(
        runPreviewSmoke({
          distDir: distLink,
          port: 19682,
          seed: 42,
          floors: 1,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
        }),
      ).rejects.toThrow(/distDir|symlink|regular directory/i);
      expect(Date.now() - start2).toBeLessThan(1000);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('Spot-Check Audit P1 #4: resolveSubpathStaticFile enforces exact filename casing (rejecting INDEX.HTML / ASSETS/ / INDEX-ABC.JS with 404 on Windows & POSIX)', () => {
    const sandbox = makeTempDir('nightcodex-subpath-case-');
    const distDir = path.join(sandbox, 'dist');
    const subpath = '/nightcodex/v0.1.0/';
    try {
      writeSyntheticDistFixture(distDir);
      // Exact case resolves to 200
      expect(resolveSubpathStaticFile(distDir, subpath, `${subpath}index.html`).status).toBe(200);
      expect(resolveSubpathStaticFile(distDir, subpath, `${subpath}assets/index-abc.js`).status).toBe(200);
      // Case-mismatched paths must return strict 404 everywhere (matching Linux/CDN static hosts)
      for (const badCaseReq of [
        `${subpath}INDEX.HTML`,
        `${subpath}Index.html`,
        `${subpath}ASSETS/index-abc.js`,
        `${subpath}assets/INDEX-ABC.JS`,
        `${subpath}assets/Index-Abc.js`,
      ]) {
        expect(resolveSubpathStaticFile(distDir, subpath, badCaseReq), badCaseReq).toEqual({ status: 404 });
      }
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('Post-C9b Audit P1 #2: extractAssetChunkUrls flags cross-origin requests, MIME-typed JS/CSS, case-varied /ASSETS/, and subpath escapes', () => {
    const prefix = 'http://127.0.0.1:16780/nightcodex/v0.1.0/assets/';
    const res = extractAssetChunkUrls(
      [
        // Valid same-origin subpath requests (entry HTML, favicon under subpath, valid JS/CSS chunks)
        { url: 'http://127.0.0.1:16780/nightcodex/v0.1.0/?seed=42', status: 200, mimeType: 'text/html' },
        { url: 'http://127.0.0.1:16780/nightcodex/v0.1.0/index.html', status: 200, mimeType: 'text/html' },
        { url: 'http://127.0.0.1:16780/nightcodex/v0.1.0/favicon.ico', status: 200, mimeType: 'image/x-icon' },
        { url: `${prefix}index-AAA11111.js`, status: 200, mimeType: 'application/javascript' },
        { url: `${prefix}index-CCC11111.css`, status: 200, mimeType: 'text/css' },
        // 5 disallowed requests that previously escaped wrongPrefixAssetUrls
        { url: 'https://fonts.googleapis.com/css2?family=Noto+Serif', status: 200, mimeType: 'text/css' },
        { url: 'https://cdn.evil/font.woff2', status: 200, mimeType: 'font/woff2' },
        { url: 'https://cdn.evil/pixel.png', status: 200, mimeType: 'image/png' },
        { url: 'http://127.0.0.1:16780/ASSETS/logo.png', status: 200, mimeType: 'image/png' },
        { url: 'http://127.0.0.1:16780/sprite.png', status: 200, mimeType: 'image/png' },
      ],
      prefix,
    );
    expect(res.jsChunkUrls).toEqual([`${prefix}index-AAA11111.js`]);
    expect(res.cssChunkUrls).toEqual([`${prefix}index-CCC11111.css`]);
    expect(res.wrongPrefixAssetUrls).toEqual([
      'http://127.0.0.1:16780/ASSETS/logo.png',
      'http://127.0.0.1:16780/sprite.png',
      'https://cdn.evil/font.woff2',
      'https://cdn.evil/pixel.png',
      'https://fonts.googleapis.com/css2',
    ]);
  });

  it('Post-C9b Audit P2 #3: commitCanonicalScreenshots leaves outputDir untouched on prior failures, <3 selections, corrupt/undersized PNGs, or symlinked destinations, and commits cleanly when valid', () => {
    const sandbox = makeTempDir('nightcodex-commit-shots-');
    const srcDir = path.join(sandbox, 'src');
    const validPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(12_000, 0x42),
    ]);
    const tinyPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(100, 0x42),
    ]);
    const badHeaderPng = Buffer.alloc(12_000, 0x58);
    try {
      fs.mkdirSync(srcDir, { recursive: true });
      const makeCandidate = (kind: 'explore' | 'battle' | 'final', file: string, content: Buffer) => {
        const srcPath = path.join(srcDir, file);
        fs.writeFileSync(srcPath, content);
        return {
          kind,
          tag: `${kind}-tag`,
          sourcePath: srcPath,
          filename: `prod-${kind}-20261211T000000Z.png`,
        };
      };

      const threeValid = [
        makeCandidate('explore', 'a.png', validPng),
        makeCandidate('battle', 'b.png', validPng),
        makeCandidate('final', 'c.png', validPng),
      ] as const;

      // 1. Prior playthrough failure -> 0 writes, outputDir not even created
      const outPriorFail = path.join(sandbox, 'out-prior-fail');
      const r1 = commitCanonicalScreenshots({
        outputDir: outPriorFail,
        selections: threeValid,
        priorFailureCount: 1,
      });
      expect(r1.files).toEqual([]);
      expect(fs.existsSync(outPriorFail)).toBe(false);

      // 2. Partial (< 3) selections -> 0 writes, outputDir not created
      const outPartial = path.join(sandbox, 'out-partial');
      const r2 = commitCanonicalScreenshots({
        outputDir: outPartial,
        selections: threeValid.slice(0, 2),
        priorFailureCount: 0,
      });
      expect(r2.files).toEqual([]);
      expect(r2.failureReasons.some((m) => /Expected 3/i.test(m))).toBe(true);
      expect(fs.existsSync(outPartial)).toBe(false);

      // 3. Corrupt PNG signature on 3rd file -> 0 writes (first 2 NOT copied)
      const outCorrupt = path.join(sandbox, 'out-corrupt');
      const r3 = commitCanonicalScreenshots({
        outputDir: outCorrupt,
        selections: [threeValid[0], threeValid[1], makeCandidate('final', 'bad.png', badHeaderPng)],
        priorFailureCount: 0,
      });
      expect(r3.files).toEqual([]);
      expect(r3.failureReasons.some((m) => /PNG signature/i.test(m))).toBe(true);
      expect(fs.existsSync(outCorrupt)).toBe(false);

      // 4. Undersized PNG on 2nd file -> 0 writes
      const outTiny = path.join(sandbox, 'out-tiny');
      const r4 = commitCanonicalScreenshots({
        outputDir: outTiny,
        selections: [threeValid[0], makeCandidate('battle', 'tiny.png', tinyPng), threeValid[2]],
        priorFailureCount: 0,
      });
      expect(r4.files).toEqual([]);
      expect(r4.failureReasons.some((m) => /bytes/i.test(m))).toBe(true);
      expect(fs.existsSync(outTiny)).toBe(false);

      // 5. Colliding directory/junction at destination path -> 0 writes, existing files untouched
      const outBadDest = path.join(sandbox, 'out-bad-dest');
      fs.mkdirSync(path.join(outBadDest, threeValid[1].filename), { recursive: true });
      const r5 = commitCanonicalScreenshots({
        outputDir: outBadDest,
        selections: threeValid,
        priorFailureCount: 0,
      });
      expect(r5.files).toEqual([]);
      expect(r5.failureReasons.some((m) => /symlink or non-regular/i.test(m))).toBe(true);
      expect(fs.existsSync(path.join(outBadDest, threeValid[0].filename))).toBe(false);

      // 6. Clean atomic commit of 3 valid PNGs succeeds with zero leftover .tmp-shot-* files
      const outOk = path.join(sandbox, 'out-ok');
      const r6 = commitCanonicalScreenshots({
        outputDir: outOk,
        selections: threeValid,
        priorFailureCount: 0,
      });
      expect(r6.failureReasons).toEqual([]);
      expect(r6.files).toHaveLength(3);
      expect(fs.readdirSync(outOk).filter((f) => f.startsWith('.tmp-shot-'))).toEqual([]);
      for (const rec of r6.files) {
        expect(fs.readFileSync(rec.filePath).equals(validPng)).toBe(true);
      }
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });
});

const SYNTHETIC_RELEASE_CHUNK_PREFIXES = [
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

function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toDecimalKb(bytes: number): number {
  return Math.round((bytes / 1000) * 100) / 100;
}

function resolveCanonicalPath(targetPath: string): string {
  try {
    return fs.realpathSync.native(targetPath);
  } catch {
    return fs.realpathSync(targetPath);
  }
}

function sameResolvedPath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function createSyntheticReleaseEntries(overrides?: {
  readonly tamperChunkAfterManifest?: string;
  readonly oversizedSimCoreBytes?: number;
  readonly extraFiles?: ReadonlyArray<{ readonly path: string; readonly content: Buffer }>;
}): {
  readonly entries: readonly TarInputEntry[];
  readonly aggregateSha256: string;
} {
  const baseFiles = new Map<string, Buffer>();
  const viteManifest: Record<string, unknown> = {
    'index.html': {
      file: 'assets/index-AAA11111.js',
      src: 'index.html',
      isEntry: true,
      css: ['assets/index-CCC11111.css'],
      imports: SYNTHETIC_RELEASE_CHUNK_PREFIXES.filter((p) => p !== 'index').map((p) => `_${p}`),
    },
  };

  for (const prefix of SYNTHETIC_RELEASE_CHUNK_PREFIXES) {
    const filePath = `assets/${prefix}-AAA11111.js`;
    let body: Buffer;
    if (prefix === 'vendor-phaser') {
      body = Buffer.from(
        '/* Phaser 3.90.0 banner https://phaser.io */\nexport const phaserCore = 1;\n',
        'utf8',
      );
    } else if (prefix === 'sim-core' && overrides?.oversizedSimCoreBytes !== undefined) {
      // High-entropy pseudo-random ASCII payload so both raw & gzipped sizes exceed sim-core budget.
      const randomHex = crypto.randomBytes(overrides.oversizedSimCoreBytes).toString('hex');
      body = Buffer.from(`export const payload = "${randomHex}";\n`, 'utf8');
    } else {
      body = Buffer.from(`export const chunk_${prefix.replace(/-/g, '_')} = 1;\n`, 'utf8');
    }
    baseFiles.set(filePath, body);
    if (prefix !== 'index') {
      viteManifest[`_${prefix}`] = { file: filePath };
    }
  }

  baseFiles.set(
    'assets/index-CCC11111.css',
    Buffer.from('body { background: #0B0F1A; color: #EDE6D6; }\n', 'utf8'),
  );
  baseFiles.set('.vite/manifest.json', Buffer.from(`${JSON.stringify(viteManifest, null, 2)}\n`, 'utf8'));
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
  if (overrides?.extraFiles !== undefined) {
    for (const extra of overrides.extraFiles) {
      baseFiles.set(extra.path, extra.content);
    }
  }

  const sortedPaths = Array.from(baseFiles.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let totalRaw = 0;
  let totalGzip = 0;
  let jsRaw = 0;
  let jsGzip = 0;
  let cssRaw = 0;
  let cssGzip = 0;
  let htmlRaw = 0;
  let htmlGzip = 0;

  const filesMeta: BuildManifest['files'][number][] = [];
  const aggregateLines: string[] = [];

  for (const p of sortedPaths) {
    const buf = baseFiles.get(p)!;
    const rawBytes = buf.byteLength;
    const gzipBytes = zlib.gzipSync(buf, { level: 9 }).byteLength;
    const sha256 = sha256Hex(buf);
    const kind =
      p === 'index.html' || p.endsWith('.html')
        ? 'html'
        : p.endsWith('.js') || p.endsWith('.mjs')
          ? 'js'
          : p.endsWith('.css')
            ? 'css'
            : p === '.vite/manifest.json'
              ? 'manifest'
              : p === '.vite/license.md'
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
      path: p,
      kind,
      rawBytes,
      decimalKb: toDecimalKb(rawBytes),
      gzipBytes,
      gzipDecimalKb: toDecimalKb(gzipBytes),
      sha256,
    });
    aggregateLines.push(`${p}\0${rawBytes}\0${sha256}\n`);
  }

  const aggregateSha256 = sha256Hex(aggregateLines.join(''));
  const manifest: BuildManifest = {
    schemaVersion: 1,
    packageName: 'nightcodex',
    packageVersion: '0.1.0',
    viteVersion: '8.4.0',
    phaserVersion: '3.90.0',
    base: './',
    entry: {
      html: 'index.html',
      scripts: ['./assets/index-AAA11111.js'],
      stylesheets: ['./assets/index-CCC11111.css'],
    },
    files: filesMeta,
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
    aggregateSha256,
  };
  baseFiles.set('build-manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));

  if (overrides?.tamperChunkAfterManifest !== undefined) {
    baseFiles.set(
      overrides.tamperChunkAfterManifest,
      Buffer.from('export const tampered = true;\n', 'utf8'),
    );
  }

  return {
    entries: Array.from(baseFiles.entries()).map(([entryPath, content]) => ({
      path: entryPath,
      content,
    })),
    aggregateSha256,
  };
}

function writeSyntheticReleaseArchive(
  dir: string,
  options?: {
    readonly archiveName?: string;
    readonly sha256Override?: string;
    readonly customSha256Path?: string;
    readonly omitSha256File?: boolean;
    readonly tamperChunkAfterManifest?: string;
    readonly oversizedSimCoreBytes?: number;
    readonly extraFiles?: ReadonlyArray<{ readonly path: string; readonly content: Buffer }>;
  },
): {
  readonly archivePath: string;
  readonly sha256FilePath: string;
  readonly archiveSha256: string;
  readonly aggregateSha256: string;
  readonly entries: readonly TarInputEntry[];
} {
  const archiveName = options?.archiveName ?? 'nightcodex-0.1.0.tar.gz';
  const { entries, aggregateSha256 } = createSyntheticReleaseEntries({
    ...(options?.tamperChunkAfterManifest !== undefined
      ? { tamperChunkAfterManifest: options.tamperChunkAfterManifest }
      : {}),
    ...(options?.oversizedSimCoreBytes !== undefined
      ? { oversizedSimCoreBytes: options.oversizedSimCoreBytes }
      : {}),
    ...(options?.extraFiles !== undefined ? { extraFiles: options.extraFiles } : {}),
  });
  const gzBuf = buildDeterministicTarGz(entries);
  const archiveSha256 = sha256Hex(gzBuf);
  const archivePath = path.join(dir, archiveName);
  const sha256FilePath = options?.customSha256Path ?? `${archivePath}.sha256`;

  fs.mkdirSync(path.dirname(archivePath), { recursive: true });
  fs.writeFileSync(archivePath, gzBuf);
  if (!options?.omitSha256File) {
    fs.mkdirSync(path.dirname(sha256FilePath), { recursive: true });
    fs.writeFileSync(
      sha256FilePath,
      options?.sha256Override ?? formatSha256FileLine(archiveSha256, archiveName),
      'utf8',
    );
  }

  return {
    archivePath,
    sha256FilePath,
    archiveSha256,
    aggregateSha256,
    entries,
  };
}

describe('Commit 10: archive-backed preview smoke (--archive / --sha256-file) & hardening', () => {
  it('parses --archive and --sha256-file in space & equals forms, updates usage, and rejects invalid/duplicate combos', () => {
    const customRoot = path.join(os.tmpdir(), 'nightcodex-archive-cli-root');

    const archiveOnlySpace = parsePreviewSmokeArgs(
      ['--archive', '.vite/release/nightcodex-0.1.0.tar.gz', '--skip-dev-parity'],
      customRoot,
    );
    expect(archiveOnlySpace.archivePath).toBe(
      path.resolve(customRoot, '.vite/release/nightcodex-0.1.0.tar.gz'),
    );
    expect(archiveOnlySpace.sha256FilePath).toBeUndefined();
    expect(archiveOnlySpace.skipDevParity).toBe(true);

    const bothSpace = parsePreviewSmokeArgs(
      [
        '--archive',
        'release/nightcodex-0.1.0.tar.gz',
        '--sha256-file',
        'checksums/nightcodex.sha256',
      ],
      customRoot,
    );
    expect(bothSpace.archivePath).toBe(
      path.resolve(customRoot, 'release/nightcodex-0.1.0.tar.gz'),
    );
    expect(bothSpace.sha256FilePath).toBe(
      path.resolve(customRoot, 'checksums/nightcodex.sha256'),
    );

    const bothEquals = parsePreviewSmokeArgs(
      [
        '--archive=release/nightcodex-0.1.0.tar.gz',
        '--sha256-file=checksums/nightcodex.sha256',
        '--json',
      ],
      customRoot,
    );
    expect(bothEquals.archivePath).toBe(
      path.resolve(customRoot, 'release/nightcodex-0.1.0.tar.gz'),
    );
    expect(bothEquals.sha256FilePath).toBe(
      path.resolve(customRoot, 'checksums/nightcodex.sha256'),
    );
    expect(bothEquals.json).toBe(true);

    const usage = formatPreviewSmokeUsage();
    expect(usage).toContain('--archive');
    expect(usage).toContain('--sha256-file');

    // Duplicate --archive rejection
    expect(() =>
      parsePreviewSmokeArgs(['--archive', 'a.tar.gz', '--archive', 'b.tar.gz'], customRoot),
    ).toThrow(/Duplicate option --archive/i);
    expect(() =>
      parsePreviewSmokeArgs(['--archive=a.tar.gz', '--archive=b.tar.gz'], customRoot),
    ).toThrow(/Duplicate option --archive/i);
    expect(() =>
      parsePreviewSmokeArgs(['--archive', 'a.tar.gz', '--archive=b.tar.gz'], customRoot),
    ).toThrow(/Duplicate option --archive/i);

    // Duplicate --sha256-file rejection
    expect(() =>
      parsePreviewSmokeArgs(
        ['--archive', 'a.tar.gz', '--sha256-file', 'a.sha256', '--sha256-file', 'b.sha256'],
        customRoot,
      ),
    ).toThrow(/Duplicate option --sha256-file/i);
    expect(() =>
      parsePreviewSmokeArgs(
        ['--archive=a.tar.gz', '--sha256-file=a.sha256', '--sha256-file=b.sha256'],
        customRoot,
      ),
    ).toThrow(/Duplicate option --sha256-file/i);

    // Missing, empty, flag-like, and NUL-byte values
    expect(() => parsePreviewSmokeArgs(['--archive'], customRoot)).toThrow(
      /Option --archive requires a value/i,
    );
    expect(() => parsePreviewSmokeArgs(['--sha256-file'], customRoot)).toThrow(
      /Option --sha256-file requires a value/i,
    );
    for (const badArgs of [
      ['--archive', '--json'],
      ['--archive', ''],
      ['--archive', '   '],
      ['--archive', 'bad\0.tar.gz'],
      ['--archive='],
      ['--archive=   '],
      ['--archive=bad\0.tar.gz'],
    ]) {
      expect(() => parsePreviewSmokeArgs(badArgs, customRoot), badArgs.join(' ')).toThrow(
        /Option --archive requires a non-empty file path/i,
      );
    }
    for (const badArgs of [
      ['--archive', 'a.tar.gz', '--sha256-file', '--json'],
      ['--archive', 'a.tar.gz', '--sha256-file', ''],
      ['--archive', 'a.tar.gz', '--sha256-file', '   '],
      ['--archive', 'a.tar.gz', '--sha256-file', 'bad\0.sha256'],
      ['--archive=a.tar.gz', '--sha256-file='],
      ['--archive=a.tar.gz', '--sha256-file=   '],
      ['--archive=a.tar.gz', '--sha256-file=bad\0.sha256'],
    ]) {
      expect(() => parsePreviewSmokeArgs(badArgs, customRoot), badArgs.join(' ')).toThrow(
        /Option --sha256-file requires a non-empty file path/i,
      );
    }

    // --sha256-file without --archive must be rejected
    expect(() => parsePreviewSmokeArgs(['--sha256-file', 'a.sha256'], customRoot)).toThrow(
      /Option --sha256-file is only valid together with --archive/i,
    );
    expect(() => parsePreviewSmokeArgs(['--sha256-file=a.sha256'], customRoot)).toThrow(
      /Option --sha256-file is only valid together with --archive/i,
    );

    // CLI subprocess with --json rejects --sha256-file without --archive with structured JSON error
    const cliProc = spawnSync(
      process.execPath,
      [
        '--import',
        './tools/balance/ts-loader.mjs',
        'tools/release/preview-smoke.ts',
        '--json',
        '--sha256-file',
        'orphan.sha256',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(cliProc.error).toBeUndefined();
    expect(cliProc.status).toBe(1);
    const cliPayload = JSON.parse(cliProc.stdout) as { ok: boolean; error: string; errors: string[] };
    expect(cliPayload.ok).toBe(false);
    expect(cliPayload.error).toMatch(/--sha256-file.*--archive/i);
    expect(cliPayload.errors).toEqual([cliPayload.error]);
  });

  it('extractVerifiedReleaseArchiveToTempDir extracts verified archives byte-for-byte in a single pass and removes temp dir on cleanup()', async () => {
    const sandbox = makeTempDir('nightcodex-extract-happy-');
    const archiveDir = path.join(sandbox, 'archives');
    const customShaPath = path.join(sandbox, 'checksums', 'custom.sha256');
    const extractTmpRoot = path.join(sandbox, 'tmp-root');

    try {
      // 1. Default sibling .sha256 + single-pass TOCTOU-free verification check (P1 #2)
      const fixture = writeSyntheticReleaseArchive(archiveDir);
      const directRead = verifyAndReadReleaseArchive({ archivePath: fixture.archivePath });
      expect(directRead.report.ok).toBe(true);
      expect(directRead.parsedArchive).not.toBeNull();
      expect(directRead.parsedArchive!.files.length).toBe(fixture.entries.length);
      expect(verifyReleaseArchive({ archivePath: fixture.archivePath }).archiveSha256).toBe(
        directRead.report.archiveSha256,
      );

      const openSpy = vi.spyOn(fs, 'openSync');
      const readSpy = vi.spyOn(fs, 'readFileSync');
      const inflateSpy = vi.spyOn(zlib, 'inflateRawSync');
      let handle: Awaited<ReturnType<typeof extractVerifiedReleaseArchiveToTempDir>> | null = null;
      try {
        handle = await extractVerifiedReleaseArchiveToTempDir({
          archivePath: fixture.archivePath,
          tmpRoot: extractTmpRoot,
        });
      } finally {
        const archiveOpens = openSpy.mock.calls.filter(
          (call) => typeof call[0] === 'string' && sameResolvedPath(call[0], fixture.archivePath),
        ).length;
        const shaOpens = openSpy.mock.calls.filter(
          (call) => typeof call[0] === 'string' && sameResolvedPath(call[0], fixture.sha256FilePath),
        ).length;
        const unboundedReads = readSpy.mock.calls.filter(
          (call) =>
            typeof call[0] === 'string' &&
            (sameResolvedPath(call[0], fixture.archivePath) ||
              sameResolvedPath(call[0], fixture.sha256FilePath)),
        ).length;
        const inflateCalls = inflateSpy.mock.calls.length;
        openSpy.mockRestore();
        readSpy.mockRestore();
        inflateSpy.mockRestore();
        expect(archiveOpens).toBe(1);
        expect(shaOpens).toBe(1);
        expect(unboundedReads).toBe(0);
        expect(inflateCalls).toBe(1);
      }

      try {
        expect(handle!.archivePath).toBe(path.resolve(fixture.archivePath));
        expect(handle!.sha256FilePath).toBe(path.resolve(fixture.sha256FilePath));
        expect(handle!.archiveSha256).toBe(fixture.archiveSha256);
        expect(handle!.aggregateSha256).toBe(fixture.aggregateSha256);
        expect(handle!.fileCount).toBe(fixture.entries.length);
        expect(path.basename(handle!.extractedDir)).toMatch(/^nightcodex-smoke-archive-/);
        expect(handle!.extractedDir).toBe(resolveCanonicalPath(handle!.extractedDir));
        expect(fs.existsSync(handle!.extractedDir)).toBe(true);

        // Verify every archived file was extracted with exact bytes and no symlinks
        for (const entry of fixture.entries) {
          const extractedPath = path.join(handle!.extractedDir, ...entry.path.split('/'));
          const st = fs.lstatSync(extractedPath);
          expect(st.isSymbolicLink(), entry.path).toBe(false);
          expect(st.isFile(), entry.path).toBe(true);
          const actualBytes = fs.readFileSync(extractedPath);
          expect(actualBytes.equals(entry.content), `byte mismatch for ${entry.path}`).toBe(true);
        }

        // Verify subpath static file resolver works cleanly against extractedDir (serves index/assets, blocks dotfiles)
        expect(
          resolveSubpathStaticFile(
            handle!.extractedDir,
            '/nightcodex/v0.1.0/',
            '/nightcodex/v0.1.0/',
          ).status,
        ).toBe(200);
        expect(
          resolveSubpathStaticFile(
            handle!.extractedDir,
            '/nightcodex/v0.1.0/',
            '/nightcodex/v0.1.0/assets/index-AAA11111.js',
          ).status,
        ).toBe(200);
        expect(
          resolveSubpathStaticFile(
            handle!.extractedDir,
            '/nightcodex/v0.1.0/',
            '/nightcodex/v0.1.0/.vite/manifest.json',
          ),
        ).toEqual({ status: 404 });
      } finally {
        await handle!.cleanup();
      }

      // Calling cleanup() a second time is idempotent and temp dir is completely removed
      await handle!.cleanup();
      expect(fs.existsSync(handle!.extractedDir)).toBe(false);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);

      // 2. Explicit custom --sha256-file path
      const explicitFixture = writeSyntheticReleaseArchive(path.join(sandbox, 'explicit'), {
        customSha256Path: customShaPath,
      });
      const explicitHandle = await extractVerifiedReleaseArchiveToTempDir({
        archivePath: explicitFixture.archivePath,
        sha256FilePath: explicitFixture.sha256FilePath,
        tmpRoot: extractTmpRoot,
      });
      try {
        expect(explicitHandle.sha256FilePath).toBe(path.resolve(customShaPath));
        expect(explicitHandle.archiveSha256).toBe(explicitFixture.archiveSha256);
        expect(fs.existsSync(path.join(explicitHandle.extractedDir, 'index.html'))).toBe(true);
      } finally {
        await explicitHandle.cleanup();
      }
      expect(fs.existsSync(explicitHandle.extractedDir)).toBe(false);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('extractVerifiedReleaseArchiveToTempDir fails closed with zero leftover temp dirs on invalid/tampered/over-budget/aborted/write-error paths', async () => {
    const sandbox = makeTempDir('nightcodex-extract-neg-');
    const extractTmpRoot = path.join(sandbox, 'tmp-root');
    fs.mkdirSync(extractTmpRoot, { recursive: true });

    try {
      // 1. Missing archive
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: path.join(sandbox, 'does-not-exist.tar.gz'),
          tmpRoot: extractTmpRoot,
        }),
      ).rejects.toThrow(/verification failed/i);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);

      // 2. Missing .sha256 file
      const noShaFixture = writeSyntheticReleaseArchive(path.join(sandbox, 'no-sha'), {
        omitSha256File: true,
      });
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: noShaFixture.archivePath,
          tmpRoot: extractTmpRoot,
        }),
      ).rejects.toThrow(/checksum file/i);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);

      // 3. Mismatched .sha256 checksum (+ verifyAndReadReleaseArchive returns parsedArchive: null)
      const badShaFixture = writeSyntheticReleaseArchive(path.join(sandbox, 'bad-sha'), {
        sha256Override: formatSha256FileLine('0'.repeat(64), 'nightcodex-0.1.0.tar.gz'),
      });
      const failedRead = verifyAndReadReleaseArchive({ archivePath: badShaFixture.archivePath });
      expect(failedRead.report.ok).toBe(false);
      expect(failedRead.parsedArchive).toBeNull();
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: badShaFixture.archivePath,
          tmpRoot: extractTmpRoot,
        }),
      ).rejects.toThrow(/SHA-256 mismatch/i);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);

      // 4. Tampered archive payload (matching .sha256 for tampered tarball, but build-manifest.json hash mismatches)
      const tamperedFixture = writeSyntheticReleaseArchive(path.join(sandbox, 'tampered'), {
        tamperChunkAfterManifest: 'assets/sim-core-AAA11111.js',
      });
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: tamperedFixture.archivePath,
          tmpRoot: extractTmpRoot,
        }),
      ).rejects.toThrow(/verification failed/i);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);

      // 5. Over-budget archive (valid .sha256 and matching build-manifest.json, but exceeds sim-core budget)
      const overBudgetFixture = writeSyntheticReleaseArchive(path.join(sandbox, 'over-budget'), {
        oversizedSimCoreBytes: 120_000,
      });
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: overBudgetFixture.archivePath,
          tmpRoot: extractTmpRoot,
        }),
      ).rejects.toThrow(/budget|exceeds/i);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);

      // 6. Invalid empty/NUL archivePath & sha256FilePath
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: '   ',
          tmpRoot: extractTmpRoot,
        }),
      ).rejects.toThrow(/Invalid archivePath/i);
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: 'bad\0.tar.gz',
          tmpRoot: extractTmpRoot,
        }),
      ).rejects.toThrow(/Invalid archivePath/i);
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: badShaFixture.archivePath,
          sha256FilePath: 'bad\0.sha256',
          tmpRoot: extractTmpRoot,
        }),
      ).rejects.toThrow(/Invalid sha256FilePath/i);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);

      // 7. Pre-aborted AbortSignal with a valid archive rejects before creating any temp dir
      const validFixture = writeSyntheticReleaseArchive(path.join(sandbox, 'valid'));
      const ac = new AbortController();
      ac.abort();
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: validFixture.archivePath,
          tmpRoot: extractTmpRoot,
          signal: ac.signal,
        }),
      ).rejects.toThrow(/aborted/i);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);

      // 8. Mid-extraction write error cleans up the newly created temp dir before rethrowing
      const originalWriteFileSync = fs.writeFileSync.bind(fs);
      let writeCalls = 0;
      const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation((...args) => {
        writeCalls += 1;
        if (writeCalls === 3) {
          throw new Error('Simulated disk full error during extraction');
        }
        return originalWriteFileSync(...args);
      });
      try {
        await expect(
          extractVerifiedReleaseArchiveToTempDir({
            archivePath: validFixture.archivePath,
            tmpRoot: extractTmpRoot,
          }),
        ).rejects.toThrow(/Simulated disk full error/i);
      } finally {
        writeSpy.mockRestore();
      }
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);

      // 9. Mid-extraction AbortSignal (abort inside fs.writeFileSync after mkdtempSync) rejects with 0 leftover temp dirs
      const midAbort = new AbortController();
      const mkdtempSpy = vi.spyOn(fs, 'mkdtempSync');
      let midWriteCalls = 0;
      const midWriteSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation((...args) => {
        midWriteCalls += 1;
        const result = originalWriteFileSync(...args);
        if (midWriteCalls === 2) {
          midAbort.abort();
        }
        return result;
      });
      let createdMidDir: string | null = null;
      try {
        await expect(
          extractVerifiedReleaseArchiveToTempDir({
            archivePath: validFixture.archivePath,
            tmpRoot: extractTmpRoot,
            signal: midAbort.signal,
          }),
        ).rejects.toThrow(/aborted/i);
        const mkResult = mkdtempSpy.mock.results.find((r) => r.type === 'return');
        if (mkResult !== undefined && typeof mkResult.value === 'string') {
          createdMidDir = mkResult.value;
        }
      } finally {
        midWriteSpy.mockRestore();
        mkdtempSpy.mockRestore();
      }
      expect(createdMidDir).not.toBeNull();
      expect(fs.existsSync(createdMidDir!)).toBe(false);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('P2 #4: rejects unsafe extraction segments in manifest-valid synthetic archives with 0 leftover temp dirs', async () => {
    const sandbox = makeTempDir('nightcodex-extract-unsafe-seg-');
    const extractTmpRoot = path.join(sandbox, 'tmp-root');
    fs.mkdirSync(extractTmpRoot, { recursive: true });

    const unsafePaths = [
      'assets/CON.txt',
      'assets/COM\u00b9.txt',
      'assets/LPT0.txt',
      'assets/trailing.',
      'assets/bad:ads.txt',
    ] as const;

    try {
      for (let i = 0; i < unsafePaths.length; i += 1) {
        const unsafePath = unsafePaths[i]!;
        const fixture = writeSyntheticReleaseArchive(path.join(sandbox, `case-${i}`), {
          extraFiles: [{ path: unsafePath, content: Buffer.from('unsafe segment payload\n', 'utf8') }],
        });
        // Confirm the synthetic archive passes pack verification so rejection specifically tests extraction hardening
        const verifyCheck = verifyAndReadReleaseArchive({ archivePath: fixture.archivePath });
        expect(verifyCheck.report.ok, unsafePath).toBe(true);
        expect(verifyCheck.parsedArchive, unsafePath).not.toBeNull();

        await expect(
          extractVerifiedReleaseArchiveToTempDir({
            archivePath: fixture.archivePath,
            tmpRoot: extractTmpRoot,
          }),
          unsafePath,
        ).rejects.toThrow(/Unsafe archive extraction segment/i);
        expect(fs.readdirSync(extractTmpRoot), unsafePath).toEqual([]);
      }
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('P2 #5: rejects symlinked archivePath/sha256FilePath & invalid PLAYTEST_TMP_ROOT and returns canonical extractedDir for symlinked tmpRoot', async () => {
    const sandbox = makeTempDir('nightcodex-extract-symlinks-');
    const extractTmpRoot = path.join(sandbox, 'tmp-root');
    const realTmpRoot = path.join(sandbox, 'real-tmp-root');
    const tmpRootLink = path.join(sandbox, 'tmp-root-link');
    const blockerFile = path.join(sandbox, 'blocker.txt');
    const danglingLink = path.join(sandbox, 'dangling-tmp-link');
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';

    const prevTmpRootEnv = process.env.PLAYTEST_TMP_ROOT;
    fs.mkdirSync(extractTmpRoot, { recursive: true });
    fs.mkdirSync(realTmpRoot, { recursive: true });
    fs.writeFileSync(blockerFile, 'not a directory', 'utf8');

    try {
      const fixture = writeSyntheticReleaseArchive(path.join(sandbox, 'release'));

      // 1. Symlinked archivePath & sha256FilePath (real file symlinks when host permits + directory junctions unconditionally)
      const archiveDirJunction = path.join(sandbox, 'archive-dir-junction.tar.gz');
      const shaDirJunction = path.join(sandbox, 'sha-dir-junction.sha256');
      fs.symlinkSync(path.join(sandbox, 'release'), archiveDirJunction, dirLinkType);
      fs.symlinkSync(path.join(sandbox, 'release'), shaDirJunction, dirLinkType);

      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: archiveDirJunction,
          sha256FilePath: fixture.sha256FilePath,
          tmpRoot: extractTmpRoot,
        }),
      ).rejects.toThrow(/regular file/i);
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath: fixture.archivePath,
          sha256FilePath: shaDirJunction,
          tmpRoot: extractTmpRoot,
        }),
      ).rejects.toThrow(/regular file/i);
      expect(fs.readdirSync(extractTmpRoot)).toEqual([]);

      const archiveFileLink = path.join(sandbox, 'linked-nightcodex-0.1.0.tar.gz');
      const shaFileLink = path.join(sandbox, 'linked-nightcodex-0.1.0.tar.gz.sha256');
      let fileSymlinksCreated = false;
      try {
        fs.symlinkSync(fixture.archivePath, archiveFileLink, 'file');
        fs.symlinkSync(fixture.sha256FilePath, shaFileLink, 'file');
        fileSymlinksCreated = true;
      } catch (err: unknown) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
        if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EACCES')) {
          throw err;
        }
      }
      if (fileSymlinksCreated) {
        await expect(
          extractVerifiedReleaseArchiveToTempDir({
            archivePath: archiveFileLink,
            sha256FilePath: fixture.sha256FilePath,
            tmpRoot: extractTmpRoot,
          }),
        ).rejects.toThrow(/regular file/i);
        await expect(
          extractVerifiedReleaseArchiveToTempDir({
            archivePath: fixture.archivePath,
            sha256FilePath: shaFileLink,
            tmpRoot: extractTmpRoot,
          }),
        ).rejects.toThrow(/regular file/i);
        expect(fs.readdirSync(extractTmpRoot)).toEqual([]);
      }

      // 2. Symlinked/junction tmpRoot resolves to canonical realExtractedDir & cleans up cleanly
      fs.symlinkSync(realTmpRoot, tmpRootLink, dirLinkType);
      const canonicalRealTmpRoot = resolveCanonicalPath(realTmpRoot);
      const symlinkTmpHandle = await extractVerifiedReleaseArchiveToTempDir({
        archivePath: fixture.archivePath,
        tmpRoot: tmpRootLink,
      });
      try {
        expect(symlinkTmpHandle.extractedDir).toBe(resolveCanonicalPath(symlinkTmpHandle.extractedDir));
        expect(sameResolvedPath(path.dirname(symlinkTmpHandle.extractedDir), canonicalRealTmpRoot)).toBe(
          true,
        );
        expect(symlinkTmpHandle.extractedDir).not.toContain('tmp-root-link');
        expect(fs.lstatSync(symlinkTmpHandle.extractedDir).isSymbolicLink()).toBe(false);
        expect(
          resolveSubpathStaticFile(
            symlinkTmpHandle.extractedDir,
            '/nightcodex/v0.1.0/',
            '/nightcodex/v0.1.0/',
          ).status,
        ).toBe(200);
      } finally {
        await symlinkTmpHandle.cleanup();
      }
      expect(fs.existsSync(symlinkTmpHandle.extractedDir)).toBe(false);
      expect(fs.readdirSync(realTmpRoot)).toEqual([]);

      // 3. Uniform PLAYTEST_TMP_ROOT validation (regular file, file ancestor, dangling symlink)
      //    plus explicit tmpRoot validation (NUL byte, blank string, file, dangling symlink — OS env vars truncate at NUL on Win32).
      fs.symlinkSync(path.join(sandbox, 'missing-target'), danglingLink, dirLinkType);
      for (const badEnvTmpRoot of [
        blockerFile,
        path.join(blockerFile, 'nested'),
        danglingLink,
        path.join(danglingLink, 'nested'),
      ]) {
        process.env.PLAYTEST_TMP_ROOT = badEnvTmpRoot;
        await expect(
          extractVerifiedReleaseArchiveToTempDir({
            archivePath: fixture.archivePath,
          }),
          `PLAYTEST_TMP_ROOT=${badEnvTmpRoot}`,
        ).rejects.toThrow(/Invalid tmpRoot/i);
      }
      for (const badExplicitTmpRoot of [
        '   ',
        path.join(sandbox, 'bad\0tmp'),
        blockerFile,
        danglingLink,
      ]) {
        await expect(
          extractVerifiedReleaseArchiveToTempDir({
            archivePath: fixture.archivePath,
            tmpRoot: badExplicitTmpRoot,
          }),
          `tmpRoot=${badExplicitTmpRoot}`,
        ).rejects.toThrow(/Invalid tmpRoot/i);
      }
    } finally {
      if (prevTmpRootEnv === undefined) {
        delete process.env.PLAYTEST_TMP_ROOT;
      } else {
        process.env.PLAYTEST_TMP_ROOT = prevTmpRootEnv;
      }
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('runPreviewSmoke validates archive options, upfront screenshotsDir guards, post-extraction cleanup, and relative distDir against repoRoot', async () => {
    const sandbox = makeTempDir('nightcodex-run-archive-');
    const emptyRepoRoot = path.join(sandbox, 'repo-without-dist');
    const isolatedTmpRoot = path.join(sandbox, 'playtest-tmp');
    const blockerFile = path.join(sandbox, 'blocker.txt');
    const danglingLink = path.join(sandbox, 'dangling-shots-link');
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.mkdirSync(emptyRepoRoot, { recursive: true });
    fs.mkdirSync(isolatedTmpRoot, { recursive: true });
    fs.writeFileSync(blockerFile, 'not a directory', 'utf8');
    fs.symlinkSync(path.join(sandbox, 'missing-shots-target'), danglingLink, dirLinkType);

    const prevTmpRootEnv = process.env.PLAYTEST_TMP_ROOT;
    process.env.PLAYTEST_TMP_ROOT = isolatedTmpRoot;

    try {
      const validFixture = writeSyntheticReleaseArchive(path.join(sandbox, 'release'));

      // 1. sha256FilePath without archivePath must reject immediately
      await expect(
        runPreviewSmoke({
          repoRoot: emptyRepoRoot,
          port: 16780,
          seed: 42,
          floors: 5,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
          sha256FilePath: validFixture.sha256FilePath,
        }),
      ).rejects.toThrow(/sha256FilePath.*archivePath/i);

      await expect(
        runPreviewSmoke({
          repoRoot: emptyRepoRoot,
          port: 16780,
          seed: 42,
          floors: 5,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
          archivePath: null,
          sha256FilePath: validFixture.sha256FilePath,
        }),
      ).rejects.toThrow(/sha256FilePath.*archivePath/i);

      // 2. Invalid/empty/NUL archivePath or sha256FilePath
      for (const badArchive of ['', '   ', 'bad\0.tar.gz']) {
        await expect(
          runPreviewSmoke({
            repoRoot: emptyRepoRoot,
            port: 16780,
            seed: 42,
            floors: 5,
            subpath: '/nightcodex/v0.1.0/',
            screenshotsDir: null,
            skipDevParity: true,
            archivePath: badArchive,
          }),
        ).rejects.toThrow(/Invalid archivePath/i);
      }
      for (const badSha of ['', '   ', 'bad\0.sha256']) {
        await expect(
          runPreviewSmoke({
            repoRoot: emptyRepoRoot,
            port: 16780,
            seed: 42,
            floors: 5,
            subpath: '/nightcodex/v0.1.0/',
            screenshotsDir: null,
            skipDevParity: true,
            archivePath: validFixture.archivePath,
            sha256FilePath: badSha,
          }),
        ).rejects.toThrow(/Invalid sha256FilePath/i);
      }

      // 3. Combining archivePath with a conflicting custom distDir must reject
      await expect(
        runPreviewSmoke({
          repoRoot: emptyRepoRoot,
          distDir: path.join(sandbox, 'other-dist'),
          port: 16780,
          seed: 42,
          floors: 5,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
          archivePath: validFixture.archivePath,
        }),
      ).rejects.toThrow(/cannot combine archivePath.*custom distDir/i);

      // 4. P1 #1: Upfront screenshotsDir validation in archive mode rejects regular-file/dangling ancestors & archive/sha256 overlap before extracting
      for (const [label, badShotsDir, pattern] of [
        ['regular-file ancestor', path.join(blockerFile, 'shots'), /Invalid screenshotsDir/i],
        [
          'dangling symlink ancestor',
          path.join(danglingLink, 'shots'),
          /Invalid screenshotsDir.*(?:unresolvable|symbolic link|symlink)/i,
        ],
        ['equals archivePath', validFixture.archivePath, /Invalid screenshotsDir/i],
        ['equals sha256FilePath', validFixture.sha256FilePath, /Invalid screenshotsDir/i],
      ] as const) {
        const t0 = Date.now();
        await expect(
          runPreviewSmoke({
            repoRoot: emptyRepoRoot,
            port: 19684,
            seed: 42,
            floors: 1,
            subpath: '/nightcodex/v0.1.0/',
            screenshotsDir: badShotsDir,
            skipDevParity: true,
            archivePath: validFixture.archivePath,
            sha256FilePath: validFixture.sha256FilePath,
          }),
          label,
        ).rejects.toThrow(pattern);
        expect(Date.now() - t0, label).toBeLessThan(1000);
      }
      // Also check non-existent archivePath / sha256FilePath subpath overlap
      const missingArchivePath = path.join(sandbox, 'missing-release.tar.gz');
      await expect(
        runPreviewSmoke({
          repoRoot: emptyRepoRoot,
          port: 19684,
          seed: 42,
          floors: 1,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: path.join(missingArchivePath, 'shots'),
          skipDevParity: true,
          archivePath: missingArchivePath,
        }),
      ).rejects.toThrow(/Invalid screenshotsDir.*archivePath/i);
      expect(fs.readdirSync(isolatedTmpRoot)).toEqual([]);

      // 5. Invalid archive fails verification cleanly without launching Chrome or leaving temp dirs
      await expect(
        runPreviewSmoke({
          repoRoot: emptyRepoRoot,
          port: 16780,
          seed: 42,
          floors: 5,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
          archivePath: missingArchivePath,
        }),
      ).rejects.toThrow(/verification failed/i);
      expect(fs.readdirSync(isolatedTmpRoot)).toEqual([]);

      // 6. Valid archive + pre-aborted AbortSignal (even without repoRoot/dist) rejects cleanly with zero leftover temp dirs
      const preAbort = new AbortController();
      preAbort.abort();
      await expect(
        runPreviewSmoke({
          repoRoot: emptyRepoRoot,
          port: 16780,
          seed: 42,
          floors: 5,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
          archivePath: validFixture.archivePath,
          sha256FilePath: validFixture.sha256FilePath,
          signal: preAbort.signal,
        }),
      ).rejects.toThrow(/aborted/i);
      expect(fs.readdirSync(isolatedTmpRoot)).toEqual([]);

      // 7. P1 #1 + P1 #3: Post-extraction bidirectional overlap (PLAYTEST_TMP_ROOT inside screenshotsDir) creates & cleans up extractedDir via finally
      const shotsContainingTmp = path.join(sandbox, 'shots-with-tmp');
      const tmpInsideShots = path.join(shotsContainingTmp, 'nested-tmp');
      fs.mkdirSync(tmpInsideShots, { recursive: true });
      process.env.PLAYTEST_TMP_ROOT = tmpInsideShots;
      const mkdtempOverlapSpy = vi.spyOn(fs, 'mkdtempSync');
      let createdOverlapDir: string | null = null;
      try {
        await expect(
          runPreviewSmoke({
            repoRoot: emptyRepoRoot,
            port: 19685,
            seed: 42,
            floors: 1,
            subpath: '/nightcodex/v0.1.0/',
            screenshotsDir: shotsContainingTmp,
            skipDevParity: true,
            archivePath: validFixture.archivePath,
            sha256FilePath: validFixture.sha256FilePath,
          }),
        ).rejects.toThrow(/Invalid screenshotsDir.*extracted archive/i);
        const mkRes = mkdtempOverlapSpy.mock.results.find((r) => r.type === 'return');
        if (mkRes !== undefined && typeof mkRes.value === 'string') {
          createdOverlapDir = mkRes.value;
        }
      } finally {
        mkdtempOverlapSpy.mockRestore();
        process.env.PLAYTEST_TMP_ROOT = isolatedTmpRoot;
      }
      expect(createdOverlapDir).not.toBeNull();
      expect(fs.existsSync(createdOverlapDir!)).toBe(false);
      expect(fs.readdirSync(tmpInsideShots)).toEqual([]);

      // 8. P1 #3: Valid archive + abort AFTER extraction completes cleans up extractedDir via runPreviewSmoke finally
      const postExtractAbort = new AbortController();
      const mkdtempAbortSpy = vi.spyOn(fs, 'mkdtempSync');
      const originalLstatSync = fs.lstatSync.bind(fs);
      let indexLstatHits = 0;
      const lstatSpy = vi.spyOn(fs, 'lstatSync').mockImplementation(((
        ...args: Parameters<typeof fs.lstatSync>
      ) => {
        const stat = originalLstatSync(...args);
        const firstArg = args[0];
        if (
          typeof firstArg === 'string' &&
          path.basename(firstArg) === 'index.html' &&
          path.basename(path.dirname(firstArg)).startsWith('nightcodex-smoke-archive-')
        ) {
          indexLstatHits += 1;
          // Hit 1 is inside extractVerifiedReleaseArchiveToTempDir; Hit 2 is runPreviewSmoke's post-extraction check.
          if (indexLstatHits === 2) {
            postExtractAbort.abort();
          }
        }
        return stat;
      }) as typeof fs.lstatSync);
      let createdPostAbortDir: string | null = null;
      try {
        await expect(
          runPreviewSmoke({
            repoRoot: emptyRepoRoot,
            port: 19686,
            seed: 42,
            floors: 1,
            subpath: '/nightcodex/v0.1.0/',
            screenshotsDir: null,
            skipDevParity: true,
            archivePath: validFixture.archivePath,
            sha256FilePath: validFixture.sha256FilePath,
            signal: postExtractAbort.signal,
          }),
        ).rejects.toThrow(/aborted/i);
        const mkRes = mkdtempAbortSpy.mock.results.find((r) => r.type === 'return');
        if (mkRes !== undefined && typeof mkRes.value === 'string') {
          createdPostAbortDir = mkRes.value;
        }
      } finally {
        lstatSpy.mockRestore();
        mkdtempAbortSpy.mockRestore();
      }
      expect(createdPostAbortDir).not.toBeNull();
      expect(indexLstatHits).toBeGreaterThanOrEqual(2);
      expect(fs.existsSync(createdPostAbortDir!)).toBe(false);
      expect(fs.readdirSync(isolatedTmpRoot)).toEqual([]);

      // 9. P2 #6: Relative distDir resolves against repoRoot (not process.cwd())
      const customRepo = path.join(sandbox, 'custom-repo');
      const relDistDir = path.join(customRepo, 'rel-dist');
      writeSyntheticDistFixture(relDistDir);

      // Missing relative distDir error references path inside customRepo
      await expect(
        runPreviewSmoke({
          repoRoot: customRepo,
          distDir: 'missing-rel-dist',
          port: 19687,
          seed: 42,
          floors: 1,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
        }),
      ).rejects.toThrow(
        new RegExp(
          path.join(customRepo, 'missing-rel-dist', 'index.html').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        ),
      );

      // Relative distDir + relative screenshotsDir inside it resolves consistently against customRepo
      await expect(
        runPreviewSmoke({
          repoRoot: customRepo,
          distDir: 'rel-dist',
          port: 19687,
          seed: 42,
          floors: 1,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: 'rel-dist/shots',
          skipDevParity: true,
        }),
      ).rejects.toThrow(/Invalid screenshotsDir.*inside distDir/i);

      // Relative 'dist' matches defaultDistDir under customRepo (allowed with archivePath)
      const relDefaultAbort = new AbortController();
      relDefaultAbort.abort();
      await expect(
        runPreviewSmoke({
          repoRoot: customRepo,
          distDir: 'dist',
          port: 19687,
          seed: 42,
          floors: 1,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
          archivePath: validFixture.archivePath,
          sha256FilePath: validFixture.sha256FilePath,
          signal: relDefaultAbort.signal,
        }),
      ).rejects.toThrow(/aborted/i);

      // Relative custom 'rel-dist' conflicts with archivePath and resolves against customRepo
      await expect(
        runPreviewSmoke({
          repoRoot: customRepo,
          distDir: 'rel-dist',
          port: 19687,
          seed: 42,
          floors: 1,
          subpath: '/nightcodex/v0.1.0/',
          screenshotsDir: null,
          skipDevParity: true,
          archivePath: validFixture.archivePath,
        }),
      ).rejects.toThrow(/cannot combine archivePath.*custom distDir/i);
    } finally {
      if (prevTmpRootEnv === undefined) {
        delete process.env.PLAYTEST_TMP_ROOT;
      } else {
        process.env.PLAYTEST_TMP_ROOT = prevTmpRootEnv;
      }
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('formatPreviewSmokeHumanReport includes archive and checksum metadata when report.archive is populated', () => {
    const base = createMockPreviewSmokeReport();
    const withoutArchive = formatPreviewSmokeHumanReport({ ...base, archive: null });
    expect(withoutArchive).not.toContain('Archive:');
    expect(withoutArchive).not.toContain('Checksum:');

    const archiveReport: PreviewSmokeReport = {
      ...base,
      archive: {
        archivePath: path.join(REPO_ROOT, '.vite', 'release', 'nightcodex-0.1.0.tar.gz'),
        sha256FilePath: path.join(REPO_ROOT, '.vite', 'release', 'nightcodex-0.1.0.tar.gz.sha256'),
        archiveSha256: 'a'.repeat(64),
        aggregateSha256: 'b'.repeat(64),
        fileCount: 16,
      },
    };
    const withArchive = formatPreviewSmokeHumanReport(archiveReport);
    expect(withArchive).toContain(
      `Archive: ${archiveReport.archive!.archivePath} (files=16, sha256=${'a'.repeat(64)}, buildSha256=${'b'.repeat(64)})`,
    );
    expect(withArchive).toContain(`Checksum: ${archiveReport.archive!.sha256FilePath}`);
  });

  it('Post-C11 Audit P2 #4: startVitePreviewServer passes --bypass-lock so isolated-port preview smoke succeeds while another vite preview runs in the repo', async () => {
    const sandbox = makeTempDir('nightcodex-preview-lock-');
    const dist1 = path.join(sandbox, 'dist1');
    const dist2 = path.join(sandbox, 'dist2');
    fs.mkdirSync(dist1, { recursive: true });
    fs.mkdirSync(dist2, { recursive: true });
    fs.writeFileSync(path.join(dist1, 'index.html'), '<!doctype html><html><body>DIST1</body></html>\n', 'utf8');
    fs.writeFileSync(path.join(dist2, 'index.html'), '<!doctype html><html><body>DIST2</body></html>\n', 'utf8');

    const getFreePort = (): Promise<number> =>
      new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
          srv.close((closeErr) => (closeErr ? reject(closeErr) : resolve(port)));
        });
      });

    const port1 = await getFreePort();
    let port2 = await getFreePort();
    if (port2 === port1) {
      port2 = await getFreePort();
    }

    const viteBin = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    const firstChild = spawn(
      process.execPath,
      [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(port1), '--strictPort', '--outDir', dist1],
      { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );

    let secondHandle: Awaited<ReturnType<typeof startVitePreviewServer>> | null = null;
    try {
      // Wait for first Vite preview server (which acquires node_modules/.vite/lock/*.json) to become ready
      await new Promise<void>((resolve, reject) => {
        const detector = createPreviewReadyLineDetector(port1);
        const timer = setTimeout(() => reject(new Error('Timed out waiting for first vite preview')), 10_000);
        const onData = (chunk: Buffer): void => {
          if (detector.pushChunk(chunk)) {
            clearTimeout(timer);
            resolve();
          }
        };
        firstChild.stdout?.on('data', onData);
        firstChild.stderr?.on('data', onData);
        firstChild.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`First vite preview exited early with code ${String(code)}`));
        });
      });

      secondHandle = await startVitePreviewServer({
        repoRoot: REPO_ROOT,
        distDir: dist2,
        port: port2,
      });
      const resp = await fetch(`http://127.0.0.1:${port2}/`);
      expect(resp.status).toBe(200);
      const html = await resp.text();
      expect(html).toContain('DIST2');
    } finally {
      if (secondHandle !== null) {
        await secondHandle.stop();
      }
      if (firstChild.exitCode === null) {
        firstChild.kill();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2000);
          firstChild.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('Commit 12b Audit Finding 2: startViteDevServer passes --bypass-lock and Step 3 uses it instead of cdp.ts startViteServer so isolated-port smoke succeeds alongside live npm run dev', async () => {
    const smokeSource = fs.readFileSync(
      path.join(REPO_ROOT, 'tools', 'release', 'preview-smoke.ts'),
      'utf8',
    );
    expect(smokeSource).toContain('startViteDevServer(');
    expect(smokeSource).not.toMatch(/\bstartViteServer\s*\(/);

    const getFreePort = (): Promise<number> =>
      new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
          srv.close((closeErr) => (closeErr ? reject(closeErr) : resolve(port)));
        });
      });

    const port1 = await getFreePort();
    let port2 = await getFreePort();
    if (port2 === port1) {
      port2 = await getFreePort();
    }

    const viteBin = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    const firstChild = spawn(
      process.execPath,
      [viteBin, '--host', '127.0.0.1', '--port', String(port1), '--strictPort'],
      { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );

    let secondHandle: Awaited<ReturnType<typeof startViteDevServer>> | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        const detector = createPreviewReadyLineDetector(port1);
        const timer = setTimeout(() => reject(new Error('Timed out waiting for first vite dev')), 15_000);
        const onData = (chunk: Buffer): void => {
          if (detector.pushChunk(chunk)) {
            clearTimeout(timer);
            resolve();
          }
        };
        firstChild.stdout?.on('data', onData);
        firstChild.stderr?.on('data', onData);
        firstChild.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`First vite dev exited early with code ${String(code)}`));
        });
      });

      secondHandle = await startViteDevServer({
        repoRoot: REPO_ROOT,
        port: port2,
      });
      const resp = await fetch(`http://127.0.0.1:${port2}/`);
      expect(resp.status).toBe(200);
      const html = await resp.text();
      expect(html.toLowerCase()).toContain('<!doctype html>');
    } finally {
      if (secondHandle !== null) {
        await secondHandle.stop();
      }
      if (firstChild.exitCode === null) {
        firstChild.kill();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2000);
          firstChild.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
  });

  it('Commit 16b Audit (F1): rejects control chars, leading-dash = values, and Windows UNC/drive-relative/illegal paths before path.resolve & fs.lstatSync', async () => {
    // 1. parsePreviewSmokeArgs rejects '=' starting with '-' and non-NUL control chars
    for (const [args, expectedRe] of [
      [['--archive=--json'], /Option --archive requires/i],
      [['--archive= --json'], /Option --archive requires/i],
      [['--archive', 'bad\n.tar.gz'], /Option --archive requires/i],
      [['--archive=a.tar.gz', '--sha256-file=--json'], /Option --sha256-file requires/i],
      [['--archive=a.tar.gz', '--sha256-file=bad\t.sha256'], /Option --sha256-file requires/i],
      [['--screenshots-dir=--json'], /Option --screenshots-dir requires/i],
      [['--screenshots-dir=shots\x07dir'], /Option --screenshots-dir requires/i],
    ] as const) {
      expect(() => parsePreviewSmokeArgs(args, REPO_ROOT), args.join(' ')).toThrow(expectedRe);
    }

    // 2. extractVerifiedReleaseArchiveToTempDir & runPreviewSmoke reject non-NUL control chars
    await expect(
      extractVerifiedReleaseArchiveToTempDir({ archivePath: 'bad\n.tar.gz' }),
    ).rejects.toThrow(/Invalid archivePath/i);
    await expect(
      extractVerifiedReleaseArchiveToTempDir({ archivePath: 'ok.tar.gz', sha256FilePath: 'bad\t.sha256' }),
    ).rejects.toThrow(/Invalid sha256FilePath/i);
    await expect(
      extractVerifiedReleaseArchiveToTempDir({ archivePath: 'ok.tar.gz', tmpRoot: 'bad\rtmp' }),
    ).rejects.toThrow(/Invalid tmpRoot/i);

    await expect(
      runPreviewSmoke({
        repoRoot: REPO_ROOT,
        distDir: 'dist\nbad',
        port: 16780,
        seed: 42,
        floors: 1,
        subpath: '/nightcodex/v0.1.0/',
        screenshotsDir: null,
        skipDevParity: true,
      }),
    ).rejects.toThrow(/Invalid distDir/i);

    if (process.platform === 'win32') {
      const winBad = [
        '\\\\attacker\\share\\target',
        '//attacker/share/target',
        'C:rel-target',
        'bad*seg\\target',
      ] as const;

      for (const badPath of winBad) {
        expect(() => parsePreviewSmokeArgs(['--archive', badPath], REPO_ROOT)).toThrow(/Refusing/i);
        expect(() => parsePreviewSmokeArgs([`--archive=${badPath}`], REPO_ROOT)).toThrow(/Refusing/i);
        expect(() =>
          parsePreviewSmokeArgs(['--archive', 'ok.tar.gz', '--sha256-file', badPath], REPO_ROOT),
        ).toThrow(/Refusing/i);
        expect(() => parsePreviewSmokeArgs([`--screenshots-dir=${badPath}`], REPO_ROOT)).toThrow(/Refusing/i);

        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          await expect(
            extractVerifiedReleaseArchiveToTempDir({ archivePath: badPath }),
            `extract.archivePath:${badPath}`,
          ).rejects.toThrow(/Invalid archivePath.*Refusing/i);
          await expect(
            extractVerifiedReleaseArchiveToTempDir({ archivePath: 'ok.tar.gz', tmpRoot: badPath }),
            `extract.tmpRoot:${badPath}`,
          ).rejects.toThrow(/Invalid tmpRoot.*Refusing/i);
          await expect(
            runPreviewSmoke({
              repoRoot: REPO_ROOT,
              distDir: badPath,
              port: 16780,
              seed: 42,
              floors: 1,
              subpath: '/nightcodex/v0.1.0/',
              screenshotsDir: null,
              skipDevParity: true,
            }),
            `run.distDir:${badPath}`,
          ).rejects.toThrow(/Invalid distDir.*Refusing/i);
          await expect(
            runPreviewSmoke({
              repoRoot: REPO_ROOT,
              port: 16780,
              seed: 42,
              floors: 1,
              subpath: '/nightcodex/v0.1.0/',
              screenshotsDir: badPath,
              skipDevParity: true,
            }),
            `run.screenshotsDir:${badPath}`,
          ).rejects.toThrow(/Invalid screenshotsDir.*Refusing/i);
          const touchedUnc = lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0])));
          expect(touchedUnc, `Windows unsafe path "${badPath}" must never reach fs.lstatSync`).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }
    }
  });

  it('Commit 17b Retro Audit (Findings #2 & #4): parsePreviewSmokeArgs validates repoRoot against null, hostile objects, control chars, filesystem root, and unsafe Windows paths', () => {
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
          parsePreviewSmokeArgs([], badRoot);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/repoRoot/i);
    }

    expect(() => parsePreviewSmokeArgs([], fsRoot)).toThrow(/filesystem root/i);

    if (process.platform === 'win32') {
      for (const [badWin, expectedRe] of [
        ['\\\\attacker\\share\\repo', /UNC|device|forbidden/i],
        ['C:rel-repo', /drive-relative/i],
        ['bad*repo', /illegal Windows/i],
      ] as const) {
        expect(() => parsePreviewSmokeArgs([], badWin), `cli:${badWin}`).toThrow(expectedRe);
      }
    }
  });

  it('Commit 17d Audit (F3, F4, F7): hardens resolveSubpathStaticFile, startViteCliServer, non-object/hostile-object entrypoints, and monotonic performance.now() timing', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nightcodex-smoke-c17d-'));
    try {
      const validDist = path.join(tmp, 'dist');
      fs.mkdirSync(validDist, { recursive: true });
      fs.writeFileSync(path.join(validDist, 'index.html'), '<!doctype html><html></html>\n', 'utf8');

      // F3a: resolveSubpathStaticFile blocks control chars, Windows UNC distDir, and Windows reserved device segments BEFORE fs.lstatSync
      const lstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        expect(resolveSubpathStaticFile('dist\nbad', '/app/', '/app/')).toEqual({ status: 404 });
        expect(lstatSpy).not.toHaveBeenCalled();

        if (process.platform === 'win32') {
          expect(resolveSubpathStaticFile('\\\\attacker\\share\\dist', '/app/', '/app/')).toEqual({
            status: 404,
          });
          expect(
            lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0]))),
            'UNC distDir must never reach fs.lstatSync',
          ).toBe(false);
        }

        lstatSpy.mockClear();
        for (const reservedReq of ['/app/CON', '/app/NUL.txt', '/app/sub/PRN', '/app/COM1']) {
          expect(resolveSubpathStaticFile(validDist, '/app/', reservedReq), reservedReq).toEqual({
            status: 404,
          });
        }
        expect(
          lstatSpy.mock.calls.some((args) => /(?:^|[\\/])(?:CON|NUL\.txt|PRN|COM1)$/i.test(String(args[0]))),
          'Windows reserved device name must never reach fs.lstatSync',
        ).toBe(false);
      } finally {
        lstatSpy.mockRestore();
      }

      // F3b: startVitePreviewServer / startViteDevServer reject non-plain options and Windows UNC paths BEFORE fs.existsSync
      for (const badOpts of [null, undefined, 'bad', []]) {
        await expect(
          (async () => {
            try {
              await startVitePreviewServer(badOpts as unknown as Parameters<typeof startVitePreviewServer>[0]);
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid Vite .* options/i);

        await expect(
          (async () => {
            try {
              await startViteDevServer(badOpts as unknown as Parameters<typeof startViteDevServer>[0]);
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid Vite .* options/i);
      }

      if (process.platform === 'win32') {
        const existsSpy = vi.spyOn(fs, 'existsSync');
        try {
          await expect(
            startVitePreviewServer({
              repoRoot: '\\\\attacker\\share\\repo',
              distDir: 'dist',
              port: 16780,
            }),
          ).rejects.toThrow(/Invalid repoRoot.*Refusing|UNC/i);
          await expect(
            startVitePreviewServer({
              repoRoot: tmp,
              distDir: '\\\\attacker\\share\\dist',
              port: 16780,
            }),
          ).rejects.toThrow(/Invalid distDir.*Refusing|UNC/i);
          await expect(
            startViteDevServer({
              repoRoot: '\\\\attacker\\share\\repo',
              port: 16780,
            }),
          ).rejects.toThrow(/Invalid repoRoot.*Refusing|UNC/i);
          expect(
            existsSpy.mock.calls.some((args) => /attacker/i.test(String(args[0]))),
            'UNC path in startVite*Server must never reach fs.existsSync',
          ).toBe(false);
        } finally {
          existsSpy.mockRestore();
        }
      }

      // F4: extractVerifiedReleaseArchiveToTempDir, waitForPortFree, startSubpathStaticServer, and runPreviewSmoke reject non-plain & hostile objects cleanly (zero TypeError)
      const hostileA = Object.create(null);
      const hostileB = { toString: null };

      for (const badOpts of [null, undefined, 'bad', []]) {
        await expect(
          (async () => {
            try {
              await extractVerifiedReleaseArchiveToTempDir(
                badOpts as unknown as Parameters<typeof extractVerifiedReleaseArchiveToTempDir>[0],
              );
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid archive extraction options/i);

        await expect(
          (async () => {
            try {
              await startSubpathStaticServer(
                badOpts as unknown as Parameters<typeof startSubpathStaticServer>[0],
              );
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid subpath static server options/i);

        await expect(
          (async () => {
            try {
              await runPreviewSmoke(badOpts as unknown as Parameters<typeof runPreviewSmoke>[0]);
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid preview smoke options/i);
      }

      for (const hostile of [hostileA, hostileB]) {
        await expect(
          (async () => {
            try {
              await waitForPortFree(hostile as unknown as number);
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid port/i);

        await expect(
          (async () => {
            try {
              await waitForPortFree(16780, hostile as unknown as number);
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid timeoutMs/i);

        await expect(
          (async () => {
            try {
              await startSubpathStaticServer({
                distDir: validDist,
                subpathPrefix: '/app/',
                port: hostile as unknown as number,
              });
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid port/i);

        await expect(
          (async () => {
            try {
              await startSubpathStaticServer({
                distDir: validDist,
                subpathPrefix: hostile as unknown as string,
                port: 16780,
              });
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid subpath/i);

        for (const [field, expectedRe] of [
          ['port', /Invalid port/i],
          ['seed', /Invalid seed/i],
          ['floors', /Invalid floors/i],
          ['subpath', /Invalid subpath/i],
        ] as const) {
          const baseOpts = {
            repoRoot: tmp,
            distDir: validDist,
            port: 16780,
            seed: 42,
            floors: 1,
            subpath: '/app/',
            screenshotsDir: null,
            skipDevParity: true,
            [field]: hostile,
          };
          await expect(
            (async () => {
              try {
                await runPreviewSmoke(baseOpts as unknown as Parameters<typeof runPreviewSmoke>[0]);
              } catch (err: unknown) {
                expect(err).toBeInstanceOf(Error);
                expect(err).not.toBeInstanceOf(TypeError);
                throw err;
              }
            })(),
            `runPreviewSmoke hostile ${field}`,
          ).rejects.toThrow(expectedRe);
        }
      }

      // F7: waitForPortFree and runPreviewSmoke use monotonic performance.now() (immune to backward Date.now() jumps)
      const blocker = net.createServer();
      await new Promise<void>((resolve, reject) => {
        blocker.once('error', reject);
        blocker.listen(0, '127.0.0.1', () => resolve());
      });
      const busyAddr = blocker.address();
      if (busyAddr === null || typeof busyAddr === 'string') {
        throw new Error('Failed to bind ephemeral TCP port.');
      }
      const busyPort = busyAddr.port;
      const realDateNow = Date.now;
      let dateNowCalls = 0;
      const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => {
        dateNowCalls += 1;
        // Jump backward by 5 seconds after initial call to catch non-monotonic Date.now() deadline stalls
        return dateNowCalls === 1 ? realDateNow() : realDateNow() - 5_000;
      });
      try {
        const t0 = performance.now();
        await expect(waitForPortFree(busyPort, 80)).rejects.toThrow(/in use|busy|EADDRINUSE/i);
        const elapsed = performance.now() - t0;
        expect(
          elapsed,
          `waitForPortFree stalled (${elapsed.toFixed(1)}ms) when Date.now() jumped backward by 5000ms`,
        ).toBeLessThan(1500);
      } finally {
        dateNowSpy.mockRestore();
        await new Promise<void>((resolve) => blocker.close(() => resolve()));
      }

      const smokeSrc = fs.readFileSync(path.join(REPO_ROOT, 'tools', 'release', 'preview-smoke.ts'), 'utf8');
      expect(smokeSrc).toMatch(/const wallStart = performance\.now\(\);/);
      expect(smokeSrc).toMatch(/wallDurationMs:\s*roundMs\(performance\.now\(\) - wallStart\)/);
      expect(smokeSrc).not.toMatch(/Date\.now\(\)\s*\+\s*timeoutMs/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('Commit 17e Deep Spot-Check (F3, F4): resolveSubpathStaticFile blocks symlink ancestors top-down; commitCanonicalScreenshots, createPreviewReadyLineDetector, and comparePreviewPlaythroughParity guard path escape and hostile inputs', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nightcodex-smoke-c17e-'));
    try {
      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';

      // F3: resolveSubpathStaticFile returns 404 for live symlink/junction ancestor and never lstatSyncs descendants behind dangling ancestor
      const realParent = path.join(tmp, 'real-parent');
      const realDist = path.join(realParent, 'dist');
      fs.mkdirSync(realDist, { recursive: true });
      fs.writeFileSync(path.join(realDist, 'index.html'), '<!doctype html><html></html>\n', 'utf8');
      const linkParent = path.join(tmp, 'link-parent');
      fs.symlinkSync(realParent, linkParent, dirLinkType);

      expect(resolveSubpathStaticFile(realDist, '/app/', '/app/').status).toBe(200);
      expect(resolveSubpathStaticFile(path.join(linkParent, 'dist'), '/app/', '/app/')).toEqual({
        status: 404,
      });

      const victimDir = path.join(tmp, 'dangling-victim');
      fs.mkdirSync(victimDir, { recursive: true });
      const danglingLink = path.join(tmp, 'dangling-link');
      fs.symlinkSync(victimDir, danglingLink, dirLinkType);
      fs.rmSync(victimDir, { recursive: true, force: true });

      const danglingSpy = vi.spyOn(fs, 'lstatSync');
      try {
        expect(
          resolveSubpathStaticFile(path.join(danglingLink, 'nested-sub', 'dist'), '/app/', '/app/'),
        ).toEqual({ status: 404 });
        expect(danglingSpy.mock.calls.some((args) => String(args[0]).includes('nested-sub'))).toBe(false);
      } finally {
        danglingSpy.mockRestore();
      }

      // F4a: commitCanonicalScreenshots rejects non-plain options, Windows UNC outputDir, and path-escaping filenames BEFORE fs I/O
      for (const badOpts of [null, undefined, 'bad', []]) {
        expect(() => {
          try {
            commitCanonicalScreenshots(
              badOpts as unknown as Parameters<typeof commitCanonicalScreenshots>[0],
            );
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid screenshot commit options/i);
      }

      const validPngBuf = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(12_000, 0x42),
      ]);
      const src1 = path.join(tmp, 'src1.png');
      const src2 = path.join(tmp, 'src2.png');
      const src3 = path.join(tmp, 'src3.png');
      fs.writeFileSync(src1, validPngBuf);
      fs.writeFileSync(src2, validPngBuf);
      fs.writeFileSync(src3, validPngBuf);

      const shotOutDir = path.join(tmp, 'shots', 'nested');
      expect(() =>
        commitCanonicalScreenshots({
          outputDir: shotOutDir,
          priorFailureCount: 0,
          selections: [
            { kind: 'explore', filename: '../escape.png', tag: 'a', sourcePath: src1 },
            { kind: 'battle', filename: 'b.png', tag: 'b', sourcePath: src2 },
            { kind: 'final', filename: 'c.png', tag: 'c', sourcePath: src3 },
          ],
        }),
      ).toThrow(/Invalid screenshot filename/i);
      expect(fs.existsSync(path.join(tmp, 'shots', 'escape.png'))).toBe(false);

      // R1 P1 #2: commitCanonicalScreenshots rejects empty-stem '.png', duplicate/case-colliding filenames, sparse selections,
      // and symlink/junction ancestors on outputDir or sourcePath
      expect(() =>
        commitCanonicalScreenshots({
          outputDir: shotOutDir,
          priorFailureCount: 0,
          selections: [
            { kind: 'explore', filename: '.png', tag: 'a', sourcePath: src1 },
            { kind: 'battle', filename: 'b.png', tag: 'b', sourcePath: src2 },
            { kind: 'final', filename: 'c.png', tag: 'c', sourcePath: src3 },
          ],
        }),
      ).toThrow(/Invalid screenshot filename/i);

      expect(() =>
        commitCanonicalScreenshots({
          outputDir: shotOutDir,
          priorFailureCount: 0,
          selections: [
            { kind: 'explore', filename: 'dup.png', tag: 'a', sourcePath: src1 },
            { kind: 'battle', filename: 'DUP.png', tag: 'b', sourcePath: src2 },
            { kind: 'final', filename: 'c.png', tag: 'c', sourcePath: src3 },
          ],
        }),
      ).toThrow(/Duplicate|case-colliding/i);

      expect(() =>
        commitCanonicalScreenshots({
          outputDir: shotOutDir,
          priorFailureCount: 0,
          selections: new Array(3) as unknown as Parameters<
            typeof commitCanonicalScreenshots
          >[0]['selections'],
        }),
      ).toThrow(/Invalid screenshot selection/i);

      const linkedOutRes = commitCanonicalScreenshots({
        outputDir: path.join(linkParent, 'screens-via-link'),
        priorFailureCount: 0,
        selections: [
          { kind: 'explore', filename: 'a.png', tag: 'a', sourcePath: src1 },
          { kind: 'battle', filename: 'b.png', tag: 'b', sourcePath: src2 },
          { kind: 'final', filename: 'c.png', tag: 'c', sourcePath: src3 },
        ],
      });
      expect(linkedOutRes.files).toHaveLength(0);
      expect(
        linkedOutRes.failureReasons.some((r) => /forbidden symlink ancestor/i.test(r)),
        linkedOutRes.failureReasons.join('\n'),
      ).toBe(true);
      expect(fs.existsSync(path.join(realParent, 'screens-via-link'))).toBe(false);

      const linkedSrcPath = path.join(linkParent, 'linked-src.png');
      fs.writeFileSync(path.join(realParent, 'linked-src.png'), validPngBuf);
      const linkedSrcRes = commitCanonicalScreenshots({
        outputDir: path.join(tmp, 'shots-from-linked-src'),
        priorFailureCount: 0,
        selections: [
          { kind: 'explore', filename: 'a.png', tag: 'a', sourcePath: linkedSrcPath },
          { kind: 'battle', filename: 'b.png', tag: 'b', sourcePath: src2 },
          { kind: 'final', filename: 'c.png', tag: 'c', sourcePath: src3 },
        ],
      });
      expect(linkedSrcRes.files).toHaveLength(0);
      expect(
        linkedSrcRes.failureReasons.some((r) => /forbidden symlink ancestor/i.test(r)),
        linkedSrcRes.failureReasons.join('\n'),
      ).toBe(true);

      if (process.platform === 'win32') {
        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          expect(() =>
            commitCanonicalScreenshots({
              outputDir: '\\\\attacker\\share\\shots',
              priorFailureCount: 0,
              selections: [],
            }),
          ).toThrow(/Invalid outputDir.*Refusing|UNC/i);
          expect(lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0])))).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }

      // F4b: createPreviewReadyLineDetector rejects hostile/invalid port without TypeError/SyntaxError
      for (const badPort of [Object.create(null), { toString: null }, 0, 70000, '16780(.*']) {
        expect(() => {
          try {
            createPreviewReadyLineDetector(badPort as unknown as number);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            expect(err).not.toBeInstanceOf(SyntaxError);
            throw err;
          }
        }).toThrow(/Invalid port/i);
      }

      // F4c: comparePreviewPlaythroughParity rejects non-plain inputs and safely formats hostile fields without TypeError
      expect(() => {
        try {
          comparePreviewPlaythroughParity(
            null as unknown as ParityFields,
            null as unknown as ParityFields,
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid parity/i);

      const baseParity: ParityFields = {
        finalStateHash: 'abc',
        browserDomDigest: 'def',
        outcome: 'victory',
        floorReached: 1,
        finalFloor: 1,
        stepsTaken: 10,
        battlesWon: 1,
        pactsSucceeded: 0,
        relicsCollected: 0,
      };
      const hostileParity = comparePreviewPlaythroughParity(baseParity, {
        ...baseParity,
        finalStateHash: Object.create(null) as unknown as string,
      });
      expect(hostileParity.passed).toBe(false);
      expect(hostileParity.diffs.some((d) => /finalStateHash: abc !== \[Object\]/.test(d))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('Commit 18b Recent Core Audit (F1, F4): startSubpathStaticServer and runPreviewSmoke reject symlink ancestors upfront and commitCanonicalScreenshots rejects negative/fractional priorFailureCount', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nightcodex-smoke-c18b-'));
    try {
      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';
      const realParent = path.join(tmp, 'real-parent');
      const realDist = path.join(realParent, 'dist');
      const realScreens = path.join(realParent, 'screens');
      fs.mkdirSync(realDist, { recursive: true });
      fs.mkdirSync(realScreens, { recursive: true });
      fs.writeFileSync(path.join(realDist, 'index.html'), '<!doctype html><html></html>\n', 'utf8');
      const linkParent = path.join(tmp, 'link-parent');
      fs.symlinkSync(realParent, linkParent, dirLinkType);

      // F1a: startSubpathStaticServer must reject symlink-ancestor distDir BEFORE binding any port
      await expect(
        startSubpathStaticServer({
          distDir: path.join(linkParent, 'dist'),
          subpathPrefix: '/app/',
          port: 19650 + (process.pid % 200),
        }),
      ).rejects.toThrow(/forbidden symlink ancestor/i);

      // F1b: runPreviewSmoke must reject symlink-ancestor distDir upfront (before launching Vite/Chromium)
      await expect(
        runPreviewSmoke({
          repoRoot: REPO_ROOT,
          distDir: path.join(linkParent, 'dist'),
          port: 19650 + (process.pid % 200),
          seed: 1,
          floors: 1,
          subpath: '/app/',
          screenshotsDir: null,
          skipDevParity: true,
        }),
      ).rejects.toThrow(/forbidden symlink ancestor/i);

      // F1c: runPreviewSmoke must reject symlink-ancestor screenshotsDir upfront (before launching Vite/Chromium)
      await expect(
        runPreviewSmoke({
          repoRoot: REPO_ROOT,
          distDir: realDist,
          port: 19650 + (process.pid % 200),
          seed: 1,
          floors: 1,
          subpath: '/app/',
          screenshotsDir: path.join(linkParent, 'screens'),
          skipDevParity: true,
        }),
      ).rejects.toThrow(/forbidden symlink ancestor/i);

      // F1d: Dangling symlink ancestor must NOT lstatSync descendants in runPreviewSmoke
      const victimDir = path.join(tmp, 'dangling-victim');
      fs.mkdirSync(victimDir, { recursive: true });
      const danglingLink = path.join(tmp, 'dangling-link');
      fs.symlinkSync(victimDir, danglingLink, dirLinkType);
      fs.rmSync(victimDir, { recursive: true, force: true });
      const lstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        await expect(
          runPreviewSmoke({
            repoRoot: REPO_ROOT,
            distDir: path.join(danglingLink, 'nested-dist'),
            port: 19650 + (process.pid % 200),
            seed: 1,
            floors: 1,
            subpath: '/app/',
            screenshotsDir: null,
            skipDevParity: true,
          }),
        ).rejects.toThrow(/forbidden symlink ancestor/i);
        expect(lstatSpy.mock.calls.some((args) => String(args[0]).includes('nested-dist'))).toBe(false);
      } finally {
        lstatSpy.mockRestore();
      }

      // F4: commitCanonicalScreenshots must reject negative and fractional priorFailureCount without writing
      const outDir = path.join(tmp, 'shots-out');
      for (const badPrior of [-1, -0.5, 0.5, 1.25]) {
        expect(() =>
          commitCanonicalScreenshots({
            outputDir: outDir,
            selections: [],
            priorFailureCount: badPrior,
          }),
        ).toThrow(/Invalid priorFailureCount.*non-negative safe integer/i);
      }
      expect(fs.existsSync(outDir)).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('Commit 18c Post-C18b Audit (F2, F3): runPreviewSmoke validates skipDevParity/json/help booleans & AbortSignal shape upfront without TypeError and blocks symlink ancestors on archivePath/sha256FilePath top-down', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nightcodex-smoke-c18c-'));
    try {
      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';
      const validDist = path.join(tmp, 'dist');
      fs.mkdirSync(validDist, { recursive: true });
      fs.writeFileSync(path.join(validDist, 'index.html'), '<!doctype html><html></html>\n', 'utf8');
      const testPort = 19710 + (process.pid % 200);

      // F2: non-boolean skipDevParity/json/help & malformed signal (null / plain object / null-proto) must throw Error (never TypeError)
      for (const [label, extraOpts, expectedRe] of [
        ['skipDevParity="false"', { skipDevParity: 'false' as unknown as boolean }, /Invalid skipDevParity.*expected boolean/i],
        ['skipDevParity=undefined', { skipDevParity: undefined as unknown as boolean }, /Invalid skipDevParity.*expected boolean/i],
        ['json="false"', { json: 'false' as unknown as boolean }, /Invalid json.*expected boolean/i],
        ['help="false"', { help: 'false' as unknown as boolean }, /Invalid help.*expected boolean/i],
        ['signal=null', { signal: null as unknown as AbortSignal }, /Invalid signal.*AbortSignal/i],
        ['signal={}', { signal: {} as unknown as AbortSignal }, /Invalid signal.*AbortSignal/i],
        ['signal=null-proto', { signal: Object.create(null) as unknown as AbortSignal }, /Invalid signal.*AbortSignal/i],
      ] as const) {
        await expect(
          (async () => {
            try {
              await runPreviewSmoke({
                repoRoot: REPO_ROOT,
                distDir: validDist,
                port: testPort,
                seed: 1,
                floors: 1,
                subpath: '/app/',
                screenshotsDir: null,
                skipDevParity: true,
                ...extraOpts,
              });
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
          label,
        ).rejects.toThrow(expectedRe);
      }

      // F3: archivePath & sha256FilePath behind dangling/live symlink ancestors with screenshotsDir set must reject top-down WITHOUT lstatSync on descendants
      const victimDir = path.join(tmp, 'dangling-victim');
      fs.mkdirSync(victimDir, { recursive: true });
      const danglingLink = path.join(tmp, 'dangling-link');
      fs.symlinkSync(victimDir, danglingLink, dirLinkType);
      fs.rmSync(victimDir, { recursive: true, force: true });

      const shotsOut = path.join(tmp, 'shots-out');
      const danglingArchive = path.join(danglingLink, 'nested-arch-dir', 'app.tar.gz');
      const lstatSpy1 = vi.spyOn(fs, 'lstatSync');
      try {
        await expect(
          runPreviewSmoke({
            repoRoot: REPO_ROOT,
            archivePath: danglingArchive,
            port: testPort,
            seed: 1,
            floors: 1,
            subpath: '/app/',
            screenshotsDir: shotsOut,
            skipDevParity: true,
          }),
        ).rejects.toThrow(/Invalid archivePath.*forbidden symlink ancestor/i);
        expect(lstatSpy1.mock.calls.some((args) => String(args[0]).includes('nested-arch-dir'))).toBe(false);
      } finally {
        lstatSpy1.mockRestore();
      }

      const realArchDir = path.join(tmp, 'real-arch');
      fs.mkdirSync(realArchDir, { recursive: true });
      const dummyArchive = path.join(realArchDir, 'app.tar.gz');
      fs.writeFileSync(dummyArchive, 'dummy', 'utf8');
      const danglingSha = path.join(danglingLink, 'nested-sha-dir', 'app.tar.gz.sha256');
      const lstatSpy2 = vi.spyOn(fs, 'lstatSync');
      try {
        await expect(
          runPreviewSmoke({
            repoRoot: REPO_ROOT,
            archivePath: dummyArchive,
            sha256FilePath: danglingSha,
            port: testPort,
            seed: 1,
            floors: 1,
            subpath: '/app/',
            screenshotsDir: shotsOut,
            skipDevParity: true,
          }),
        ).rejects.toThrow(/Invalid sha256FilePath.*forbidden symlink ancestor/i);
        expect(lstatSpy2.mock.calls.some((args) => String(args[0]).includes('nested-sha-dir'))).toBe(false);
      } finally {
        lstatSpy2.mockRestore();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('Commit 18d Fresh Seams Audit (F2, F4, F5): validates AbortSignal across all exported helpers, bridges duck-typed signals in Vite startup, uses O_NOFOLLOW in screenshot commit, and enforces distDir symlink guards in startVitePreviewServer', async () => {
    const pickFreePort = (): Promise<number> =>
      new Promise<number>((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
          srv.close((err) => (err ? reject(err) : resolve(port)));
        });
      });
    const tmp = makeTempDir('nightcodex-preview-c18d-');
    try {
      const validDist = path.join(tmp, 'dist');
      fs.mkdirSync(validDist, { recursive: true });
      fs.writeFileSync(path.join(validDist, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf8');
      const freePort = await pickFreePort();

      const badSignals: unknown[] = [
        null,
        {},
        'bad',
        { aborted: false },
        { aborted: false, addEventListener() {} },
        { aborted: 'false', addEventListener() {}, removeEventListener() {} },
      ];

      for (const badSig of badSignals) {
        const expectInvalidSignal = async (fn: () => Promise<unknown> | unknown): Promise<void> => {
          await expect(
            (async () => {
              try {
                await fn();
              } catch (err: unknown) {
                expect(err).toBeInstanceOf(Error);
                expect(err).not.toBeInstanceOf(TypeError);
                throw err;
              }
            })(),
          ).rejects.toThrow(/Invalid signal.*AbortSignal/i);
        };

        await expectInvalidSignal(() => waitForPortFree(freePort, 50, badSig as unknown as AbortSignal));
        await expectInvalidSignal(() =>
          startSubpathStaticServer({
            distDir: validDist,
            subpathPrefix: '/app/',
            port: freePort,
            signal: badSig as unknown as AbortSignal,
          }),
        );
        await expectInvalidSignal(() =>
          startVitePreviewServer({
            repoRoot: REPO_ROOT,
            distDir: validDist,
            port: freePort,
            timeoutMs: 1000,
            signal: badSig as unknown as AbortSignal,
          }),
        );
        await expectInvalidSignal(() =>
          startViteDevServer({
            repoRoot: REPO_ROOT,
            port: freePort,
            timeoutMs: 1000,
            signal: badSig as unknown as AbortSignal,
          }),
        );
        await expectInvalidSignal(() =>
          commitCanonicalScreenshots({
            outputDir: path.join(tmp, 'shots-out'),
            selections: [],
            priorFailureCount: 1,
            signal: badSig as unknown as AbortSignal,
          }),
        );
        await expectInvalidSignal(() =>
          extractVerifiedReleaseArchiveToTempDir({
            archivePath: path.join(tmp, 'nonexistent.tar.gz'),
            tmpRoot: tmp,
            signal: badSig as unknown as AbortSignal,
          }),
        );
      }

      // F2: startVitePreviewServer must bridge a valid duck-typed AbortSignal cleanly (no TypeError / 20s hang in AbortSignal.any)
      const duckSignal = {
        aborted: false,
        addEventListener(_type: string, _listener: () => void) {},
        removeEventListener(_type: string, _listener: () => void) {},
      } as unknown as AbortSignal;
      const duckPort = await pickFreePort();
      const duckHandle = await startVitePreviewServer({
        repoRoot: REPO_ROOT,
        distDir: validDist,
        port: duckPort,
        timeoutMs: 8000,
        signal: duckSignal,
      });
      try {
        expect(duckHandle.port).toBe(duckPort);
      } finally {
        await duckHandle.stop();
      }

      // Commit 18d R1 P2 #1: if signal.addEventListener throws in startVitePreviewServer, no Vite child process is leaked and port stays free
      const throwingSigPort = await pickFreePort();
      const throwingSignal = {
        aborted: false,
        addEventListener() {
          throw new Error('subscribe failed');
        },
        removeEventListener() {},
      } as unknown as AbortSignal;
      await expect(
        startVitePreviewServer({
          repoRoot: REPO_ROOT,
          distDir: validDist,
          port: throwingSigPort,
          timeoutMs: 3000,
          signal: throwingSignal,
        }),
      ).rejects.toThrow(/subscribe failed/i);
      await new Promise((r) => setTimeout(r, 350));
      await expect(waitForPortFree(throwingSigPort, 0)).resolves.toBeUndefined();

      // F5: startVitePreviewServer requires distDir and rejects symlink/junction ancestors & symlink distDir BEFORE spawn
      await expect(
        startVitePreviewServer({
          repoRoot: REPO_ROOT,
          distDir: undefined as unknown as string,
          port: freePort,
        }),
      ).rejects.toThrow(/Invalid distDir/i);

      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';
      const linkedParent = path.join(tmp, 'linked-parent');
      fs.symlinkSync(tmp, linkedParent, dirLinkType);
      await expect(
        startVitePreviewServer({
          repoRoot: REPO_ROOT,
          distDir: path.join(linkedParent, 'dist'),
          port: freePort,
        }),
      ).rejects.toThrow(/Invalid distDir.*forbidden symlink ancestor/i);

      const victimDir = path.join(tmp, 'dangling-victim');
      fs.mkdirSync(victimDir, { recursive: true });
      const danglingLink = path.join(tmp, 'dangling-link');
      fs.symlinkSync(victimDir, danglingLink, dirLinkType);
      fs.rmSync(victimDir, { recursive: true, force: true });
      const lstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        await expect(
          startVitePreviewServer({
            repoRoot: REPO_ROOT,
            distDir: path.join(danglingLink, 'nested-preview', 'dist'),
            port: freePort,
          }),
        ).rejects.toThrow(/Invalid distDir.*forbidden symlink ancestor/i);
        expect(lstatSpy.mock.calls.some((args) => String(args[0]).includes('nested-preview'))).toBe(false);
      } finally {
        lstatSpy.mockRestore();
      }

      // F4 (secondary): commitCanonicalScreenshots reads PNGs via O_NOFOLLOW openSync + fstatSync (zero readFileSync)
      const srcShotsDir = path.join(tmp, 'src-shots');
      fs.mkdirSync(srcShotsDir, { recursive: true });
      const validPng = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(12000, 0x41),
      ]);
      const specs = [
        { kind: 'explore' as const, filename: '01-explore.png', tag: 'explore' },
        { kind: 'battle' as const, filename: '02-battle.png', tag: 'battle' },
        { kind: 'final' as const, filename: '03-final.png', tag: 'final' },
      ];
      const selections = specs.map((spec) => {
        const sourcePath = path.join(srcShotsDir, spec.filename);
        fs.writeFileSync(sourcePath, validPng);
        return { kind: spec.kind, filename: spec.filename, tag: spec.tag, sourcePath };
      });
      const openSpy = vi.spyOn(fs, 'openSync');
      const readFileSpy = vi.spyOn(fs, 'readFileSync');
      try {
        const committed = commitCanonicalScreenshots({
          outputDir: path.join(tmp, 'committed-shots'),
          selections,
          priorFailureCount: 0,
        });
        expect(committed.failureReasons).toEqual([]);
        expect(committed.files.length).toBe(3);
        const pngOpens = openSpy.mock.calls.filter((args) =>
          String(args[0]).toLowerCase().startsWith(srcShotsDir.toLowerCase()),
        );
        expect(pngOpens.length).toBe(3);
        const pngUnboundedReads = readFileSpy.mock.calls.filter((args) =>
          String(args[0]).toLowerCase().startsWith(srcShotsDir.toLowerCase()),
        );
        expect(pngUnboundedReads).toEqual([]);
      } finally {
        openSpy.mockRestore();
        readFileSpy.mockRestore();
      }

      const realFstatSync = fs.fstatSync.bind(fs);
      const swapSpy = vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, opts?: unknown) => {
        const st = realFstatSync(fd, opts as Parameters<typeof fs.fstatSync>[1]);
        if (typeof st.ino === 'bigint') {
          return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
            ino: st.ino + 44n,
          });
        }
        return st;
      }) as typeof fs.fstatSync);
      try {
        const swapped = commitCanonicalScreenshots({
          outputDir: path.join(tmp, 'swapped-shots'),
          selections,
          priorFailureCount: 0,
        });
        expect(swapped.files).toEqual([]);
        expect(swapped.failureReasons.some((r) => /replaced on disk/i.test(r))).toBe(true);
      } finally {
        swapSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('Commit 18e Post-C18d Audit (P2 #2): runPreviewSmoke guards externalSignal.removeEventListener in finally so cleanup still removes extracted temp dirs and preserves primary error', async () => {
    const tmp = makeTempDir('nightcodex-preview-c18e-');
    const prevPlaytestTmpRoot = process.env['PLAYTEST_TMP_ROOT'];
    try {
      const archiveDir = path.join(tmp, 'arch');
      const customTmpRoot = path.join(tmp, 'tmp-extract-root');
      const fakeRepoWithoutVite = path.join(tmp, 'no-vite-repo');
      fs.mkdirSync(archiveDir, { recursive: true });
      fs.mkdirSync(customTmpRoot, { recursive: true });
      fs.mkdirSync(fakeRepoWithoutVite, { recursive: true });
      const { archivePath, sha256FilePath } = writeSyntheticReleaseArchive(archiveDir);
      process.env['PLAYTEST_TMP_ROOT'] = customTmpRoot;

      const throwingUnsubSignal = {
        aborted: false,
        addEventListener() {},
        removeEventListener() {
          throw new Error('unsubscribe failed');
        },
      } as unknown as AbortSignal;

      await expect(
        runPreviewSmoke({
          repoRoot: fakeRepoWithoutVite,
          archivePath,
          sha256FilePath,
          port: 16991,
          seed: 1,
          floors: 1,
          subpath: '/app/',
          screenshotsDir: path.join(tmp, 'shots'),
          skipDevParity: true,
          signal: throwingUnsubSignal,
        }),
      ).rejects.toThrow(/Vite binary not found/i);

      expect(
        fs.readdirSync(customTmpRoot),
        'cleanup() must still remove extracted archive temp dir even when removeEventListener throws',
      ).toEqual([]);
    } finally {
      if (prevPlaytestTmpRoot === undefined) {
        delete process.env['PLAYTEST_TMP_ROOT'];
      } else {
        process.env['PLAYTEST_TMP_ROOT'] = prevPlaytestTmpRoot;
      }
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('Commit 19b (F2/F3/F4/F6): validates preview CLI argv, serves static assets via O_NOFOLLOW bounded openSync, skips dir/empty/symlink screenshots, guards extractAssetChunkUrls, and reads options.signal once', async () => {
    // F2: parsePreviewSmokeArgs rejects malformed argv cleanly (never silently returns defaults or throws TypeError)
    const sparse: unknown[] = new Array(2);
    sparse[1] = '--json';
    for (const badArgv of [{}, null, undefined, '--json', [123], [null], [{ toString: null }], sparse]) {
      expect(() => {
        try {
          parsePreviewSmokeArgs(badArgv as unknown as readonly string[], REPO_ROOT);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid CLI argument/i);
    }

    const tmp = makeTempDir('nightcodex-smoke-c19b-');
    try {
      // F3: startSubpathStaticServer serves GET/HEAD via O_NOFOLLOW openSync (zero fs.readFileSync) and 404s on fstatSync inode swap
      const distDir = path.join(tmp, 'dist');
      writeSyntheticDistFixture(distDir);
      const port = 17931;
      const server = await startSubpathStaticServer({
        distDir,
        port,
        subpathPrefix: '/app/',
      });
      try {
        const readFileSpy = vi.spyOn(fs, 'readFileSync');
        try {
          const getRes = await fetch(`http://127.0.0.1:${port}/app/index.html`);
          expect(getRes.status).toBe(200);
          const html = await getRes.text();
          expect(html).toContain('<!doctype html>');
          const headRes = await fetch(`http://127.0.0.1:${port}/app/index.html`, { method: 'HEAD' });
          expect(headRes.status).toBe(200);
          await headRes.body?.cancel();
          expect(readFileSpy).not.toHaveBeenCalled();
        } finally {
          readFileSpy.mockRestore();
        }

        const realFstat = fs.fstatSync;
        const swapSpy = vi.spyOn(fs, 'fstatSync').mockImplementation(((
          fd: number,
          opts?: fs.StatOptions,
        ) => {
          const st = realFstat(fd, opts as never) as unknown as fs.BigIntStats;
          if (opts !== undefined && typeof st.ino === 'bigint') {
            return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
              ino: st.ino + 999n,
            });
          }
          return st;
        }) as typeof fs.fstatSync);
        try {
          const swappedRes = await fetch(`http://127.0.0.1:${port}/app/index.html`);
          expect(swappedRes.status).toBe(404);
          await swappedRes.body?.cancel();
        } finally {
          swapSpy.mockRestore();
        }
      } finally {
        await server.stop();
      }

      // F4a: selectCanonicalScreenshots skips directories & 0-byte files (and validates string args)
      const shotDir = path.join(tmp, 'shots');
      fs.mkdirSync(shotDir, { recursive: true });
      const safeLabel = 'prod-c19b';
      const ts = '20261214T000000Z';
      fs.writeFileSync(path.join(shotDir, `${safeLabel}-explore-start.png`), Buffer.alloc(128, 1));
      fs.mkdirSync(path.join(shotDir, `${safeLabel}-battle-ready.png`)); // directory decoy!
      fs.writeFileSync(path.join(shotDir, `${safeLabel}-boss-battle.png`), Buffer.alloc(128, 2));
      fs.writeFileSync(path.join(shotDir, `${safeLabel}-final.png`), Buffer.alloc(0)); // 0-byte decoy!
      fs.writeFileSync(path.join(shotDir, `${safeLabel}-boss-battle-f5.png`), Buffer.alloc(128, 3));

      const selected = selectCanonicalScreenshots(shotDir, safeLabel, ts);
      expect(selected.missingReasons).toEqual([]);
      expect(selected.selections.map((s) => `${s.kind}:${s.tag}`)).toEqual([
        'explore:explore-start',
        'battle:boss-battle',
        'final:boss-battle-f5',
      ]);

      for (const [d, l, t] of [
        [null, safeLabel, ts],
        [shotDir, '../evil', ts],
        [shotDir, safeLabel, 123],
      ]) {
        expect(() => {
          try {
            selectCanonicalScreenshots(
              d as unknown as string,
              l as unknown as string,
              t as unknown as string,
            );
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid (tmpShotDir|safeLabel|timestamp)/i);
      }

      // F4b: extractAssetChunkUrls validates responses & expectedAssetUrlPrefix cleanly (zero TypeError)
      const sparseResponses: unknown[] = new Array(2);
      sparseResponses[1] = { url: 'http://127.0.0.1:16780/app/assets/a.js', status: 200, mimeType: 'text/javascript' };
      const badCalls: Array<() => unknown> = [
        () => extractAssetChunkUrls([], null as unknown as string),
        () => extractAssetChunkUrls(null as unknown as readonly [], 'http://127.0.0.1:16780/app/assets/'),
        () => extractAssetChunkUrls(sparseResponses as unknown as readonly [], 'http://127.0.0.1:16780/app/assets/'),
        () => extractAssetChunkUrls([null] as unknown as readonly [], 'http://127.0.0.1:16780/app/assets/'),
        () =>
          extractAssetChunkUrls(
            [{ url: 123, status: 200, mimeType: 'text/javascript' }] as unknown as readonly [],
            'http://127.0.0.1:16780/app/assets/',
          ),
      ];
      for (const call of badCalls) {
        expect(() => {
          try {
            call();
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid (expectedAssetUrlPrefix|responses)/i);
      }

      // F6: extractVerifiedReleaseArchiveToTempDir reads options.signal strictly once upfront
      const archiveDir = path.join(tmp, 'archive');
      const customTmp = path.join(tmp, 'extract-root');
      fs.mkdirSync(archiveDir, { recursive: true });
      fs.mkdirSync(customTmp, { recursive: true });
      const { archivePath, sha256FilePath } = writeSyntheticReleaseArchive(archiveDir);
      let signalReads = 0;
      const singleReadOpts = {
        archivePath,
        sha256FilePath,
        tmpRoot: customTmp,
        get signal(): AbortSignal | undefined {
          signalReads += 1;
          if (signalReads > 1) {
            throw new Error('options.signal must not be re-read after upfront validation');
          }
          return undefined;
        },
      };
      const extracted = await extractVerifiedReleaseArchiveToTempDir(singleReadOpts);
      try {
        expect(signalReads).toBe(1);
        expect(fs.existsSync(path.join(extracted.extractedDir, 'index.html'))).toBe(true);
      } finally {
        await extracted.cleanup();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('Commit 19b R1 (P2 #1): commitCanonicalScreenshots reads options.signal strictly once upfront', () => {
    const tmp = makeTempDir('nightcodex-commit-shots-c19b-r1-');
    try {
      const srcDir = path.join(tmp, 'src');
      const outDir = path.join(tmp, 'out');
      fs.mkdirSync(srcDir, { recursive: true });
      const pngPayload = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(12_000, 0x42),
      ]);
      const kinds: ReadonlyArray<readonly ['explore' | 'battle' | 'final', string]> = [
        ['explore', 'explore-start'],
        ['battle', 'battle-ready'],
        ['final', 'final'],
      ];
      const selections = kinds.map(([kind, tag]) => {
        const sourcePath = path.join(srcDir, `${tag}.png`);
        fs.writeFileSync(sourcePath, pngPayload);
        return {
          kind,
          filename: `prod-${kind}-20261214T000000Z.png`,
          tag,
          sourcePath,
        };
      });

      let signalReads = 0;
      const result = commitCanonicalScreenshots({
        outputDir: outDir,
        selections,
        priorFailureCount: 0,
        get signal(): AbortSignal | undefined {
          signalReads += 1;
          if (signalReads > 1) {
            throw new Error('commitCanonicalScreenshots must not re-read options.signal');
          }
          return undefined;
        },
      });
      expect(signalReads).toBe(1);
      expect(result.failureReasons).toEqual([]);
      expect(result.files).toHaveLength(3);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('Commit 19d (F2/F4/F5): validates commitCanonicalScreenshots kind/tag/snapshots, blocks symlinked tmpShotDir & illegal Windows chars in selectCanonicalScreenshots, and snapshots subpathPrefix/runPreviewSmoke booleans', async () => {
    const tmp = makeTempDir('nightcodex-smoke-c19d-');
    try {
      // F2a: commitCanonicalScreenshots must reject duplicate/invalid kinds & invalid/hostile tags (zero getters needed!)
      const srcDir = path.join(tmp, 'src');
      const outDir = path.join(tmp, 'out');
      fs.mkdirSync(srcDir, { recursive: true });
      const pngPayload = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(12_000, 0x33),
      ]);
      const p1 = path.join(srcDir, '1.png');
      const p2 = path.join(srcDir, '2.png');
      const p3 = path.join(srcDir, '3.png');
      fs.writeFileSync(p1, pngPayload);
      fs.writeFileSync(p2, pngPayload);
      fs.writeFileSync(p3, pngPayload);

      // Invalid bogus kind (preceded by valid distinct kinds so bogus kind guard actually runs)
      expect(() =>
        commitCanonicalScreenshots({
          outputDir: outDir,
          priorFailureCount: 0,
          selections: [
            { kind: 'explore', filename: 'a.png', tag: 'explore-start', sourcePath: p1 },
            { kind: 'battle', filename: 'b.png', tag: 'battle-ready', sourcePath: p2 },
            {
              kind: 'bogus' as unknown as 'final',
              filename: 'c.png',
              tag: 'final',
              sourcePath: p3,
            },
          ],
        }),
      ).toThrow(/Invalid screenshot kind/i);
      expect(fs.existsSync(outDir), 'must not create outputDir on invalid kind').toBe(false);

      // Hostile tag ({ toString: null }) with valid distinct kinds so tag guard actually runs without TypeError
      let tagErr: unknown = null;
      try {
        commitCanonicalScreenshots({
          outputDir: outDir,
          priorFailureCount: 0,
          selections: [
            { kind: 'explore', filename: 'a.png', tag: 'explore-start', sourcePath: p1 },
            { kind: 'battle', filename: 'b.png', tag: 'battle-ready', sourcePath: p2 },
            {
              kind: 'final',
              filename: 'c.png',
              tag: { toString: null } as unknown as string,
              sourcePath: p3,
            },
          ],
        });
      } catch (err: unknown) {
        tagErr = err;
      }
      expect(tagErr).toBeInstanceOf(Error);
      expect(tagErr).not.toBeInstanceOf(TypeError);
      expect((tagErr as Error).message).toMatch(/Invalid screenshot tag/i);
      expect(fs.existsSync(outDir), 'must not create outputDir on invalid tag').toBe(false);

      // Duplicate valid kind (missing final)
      expect(() =>
        commitCanonicalScreenshots({
          outputDir: outDir,
          priorFailureCount: 0,
          selections: [
            { kind: 'explore', filename: 'a.png', tag: 'explore-start', sourcePath: p1 },
            { kind: 'explore', filename: 'b.png', tag: 'battle-ready', sourcePath: p2 },
            { kind: 'battle', filename: 'c.png', tag: 'final', sourcePath: p3 },
          ],
        }),
      ).toThrow(/Duplicate screenshot kind/i);

      // F2b: flipping options.selections & filename getters must snapshot once (zero TypeError / zero disk-vs-report divergence)
      let fnameReads = 0;
      let selReads = 0;
      const singleSel = [
        {
          kind: 'explore' as const,
          get filename(): string {
            fnameReads += 1;
            return fnameReads === 1 ? 'prod-explore-c19d.png' : '../evil.png';
          },
          tag: 'explore-start',
          sourcePath: p1,
        },
        { kind: 'battle' as const, filename: 'prod-battle-c19d.png', tag: 'battle-ready', sourcePath: p2 },
        { kind: 'final' as const, filename: 'prod-final-c19d.png', tag: 'final', sourcePath: p3 },
      ];
      const committed = commitCanonicalScreenshots({
        outputDir: outDir,
        priorFailureCount: 0,
        get selections() {
          selReads += 1;
          return selReads === 1 ? singleSel : (null as unknown as typeof singleSel);
        },
      });
      expect(selReads).toBe(1);
      expect(fnameReads).toBe(1);
      expect(committed.failureReasons).toEqual([]);
      expect(committed.files[0]?.filename).toBe('prod-explore-c19d.png');

      // F4: selectCanonicalScreenshots rejects symlink/junction tmpShotDir & Windows-illegal safeLabel/timestamp/UNC tmpShotDir
      const realShots = path.join(tmp, 'real-shots');
      fs.mkdirSync(realShots, { recursive: true });
      fs.writeFileSync(path.join(realShots, 'prod-explore-start.png'), Buffer.alloc(128, 1));
      fs.writeFileSync(path.join(realShots, 'prod-battle-ready.png'), Buffer.alloc(128, 2));
      fs.writeFileSync(path.join(realShots, 'prod-final.png'), Buffer.alloc(128, 3));
      const linkShots = path.join(tmp, 'link-shots');
      fs.symlinkSync(realShots, linkShots, process.platform === 'win32' ? 'junction' : 'dir');

      expect(() => selectCanonicalScreenshots(linkShots, 'prod', '20261214T000000Z')).toThrow(
        /symlink|regular directory|tmpShotDir/i,
      );
      expect(() => selectCanonicalScreenshots(realShots, 'prod', '2026:12:14')).toThrow(
        /Invalid timestamp/i,
      );
      expect(() => selectCanonicalScreenshots(realShots, 'prod*', '20261214T000000Z')).toThrow(
        /Invalid safeLabel/i,
      );
      expect(() => selectCanonicalScreenshots('\\\\?\\C:\\tmp\\shots', 'prod', '20261214T000000Z')).toThrow(
        /tmpShotDir|Windows|UNC|extended/i,
      );

      // F5a: startSubpathStaticServer snapshots options.subpathPrefix once so live HTTP requests never re-read it
      const distDir = path.join(tmp, 'dist');
      writeSyntheticDistFixture(distDir);
      let subpathReads = 0;
      const port = 17939;
      const server = await startSubpathStaticServer({
        distDir,
        port,
        get subpathPrefix(): string {
          subpathReads += 1;
          if (subpathReads > 1) {
            throw new Error('subpathPrefix must not be re-read after upfront validation');
          }
          return '/app/';
        },
      });
      try {
        const res = await fetch(`http://127.0.0.1:${port}/app/index.html`);
        expect(res.status).toBe(200);
        await res.body?.cancel();
        expect(subpathReads).toBe(1);
      } finally {
        await server.stop();
      }

      // F5b: runPreviewSmoke snapshots skipDevParity/json/help once (flipping getter fails fast without re-reading)
      let skipDevReads = 0;
      let jsonReads = 0;
      const badPortOpts = {
        distDir,
        port: 99, // invalid port triggers clean rejection after options snapshot
        seed: 1,
        floors: 1,
        subpath: '/app/',
        screenshotsDir: null,
        get skipDevParity(): boolean {
          skipDevReads += 1;
          if (skipDevReads > 1) {
            throw new Error('skipDevParity must not be re-read');
          }
          return true;
        },
        get json(): boolean {
          jsonReads += 1;
          if (jsonReads > 1) {
            throw new Error('json must not be re-read');
          }
          return false;
        },
      };
      await expect(runPreviewSmoke(badPortOpts)).rejects.toThrow(/Invalid port/i);
      expect(skipDevReads).toBe(1);
      expect(jsonReads).toBe(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('Commit 19f (F3): extractVerifiedReleaseArchiveToTempDir snapshots options.sha256FilePath once so flipping getters cannot drop explicit sidecar', async () => {
    const tmp = makeTempDir('nightcodex-smoke-c19f-');
    try {
      const archivePath = path.join(tmp, 'nightcodex-0.1.0.tar.gz');
      const customBadSidecar = path.join(tmp, 'explicit-missing-c19f.sha256');
      fs.writeFileSync(archivePath, 'not-a-tar-gz', 'utf8');

      let sha256Reads = 0;
      await expect(
        extractVerifiedReleaseArchiveToTempDir({
          archivePath,
          get sha256FilePath(): string | null {
            sha256Reads += 1;
            return sha256Reads === 1 ? customBadSidecar : null;
          },
          tmpRoot: tmp,
        }),
      ).rejects.toThrow(/explicit-missing-c19f\.sha256/i);
      expect(sha256Reads).toBe(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('Commit 19g (F4/F5): value-aware wantsJson for --archive --json and hardened formatPreviewSmokeHumanReport', () => {
    const cliProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/preview-smoke.ts', '--archive', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    );
    expect(cliProc.status).toBe(1);
    expect(cliProc.stdout.trim()).toBe('');
    expect(cliProc.stderr).toMatch(/Error:/);

    for (const bad of [null, undefined, 'bad', {}] as unknown[]) {
      expect(() => {
        try {
          formatPreviewSmokeHumanReport(bad as PreviewSmokeReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid preview smoke report/i);
    }
  });

  it('Commit 19h (Retro F4): formatPreviewSmokeHumanReport omits (nullHz) when environment.measuredHz is null', () => {
    const nullHzReport = {
      ok: true,
      wallDurationMs: 100,
      environment: {
        chromeVersion: 'Chrome/158',
        gitSha: 'abc1234',
        rendererMode: 'canvas',
        measuredHz: null,
      },
      options: {
        port: 16796,
        seed: 42,
        floors: 1,
        subpath: '/nightcodex/v0.1.0/',
        skipDevParity: true,
      },
      archive: null,
      rootPreview: {
        url: 'http://127.0.0.1:16796/',
        ok: true,
        smoke: {
          canvasWidth: 1280,
          canvasHeight: 720,
          canvasNonBlank: true,
          emittedChunkCount: 11,
          jsChunkCount: 11,
          cssChunkCount: 1,
          httpErrors: [],
          loadingFailures: [],
          resizeChecks: [],
          pagehideSave: { passed: true },
          unloadErrorCount: 0,
        },
        playthrough: {
          outcome: 'victory',
          floorReached: 1,
          floors: 1,
          finalFloor: 1,
          stepsTaken: 10,
          battlesWon: 1,
          pactsSucceeded: 0,
          relicsCollected: 0,
          emittedChunkCount: 11,
          finalStateHash: 'hash1',
          browserDomDigest: 'dom1',
          framePacing: { effectiveHz: 60, maxFrameMs: 16.7 },
          longTasks: { gameplayCount: 0 },
          perfBudgetNotes: [],
        },
        screenshots: null,
      },
      subpath: {
        url: 'http://127.0.0.1:16796/nightcodex/v0.1.0/',
        ok: true,
        rootIndex404Verified: true,
        rootAsset404Verified: true,
        canvasNonBlank: true,
        playthrough: {
          outcome: 'victory',
          emittedChunkCount: 11,
          finalStateHash: 'hash1',
          browserDomDigest: 'dom1',
        },
        parityVsRootPreview: { passed: true, diffs: [] },
      },
      devParitySkipped: true,
      devParity: null,
      failureReasons: [],
    } as unknown as PreviewSmokeReport;

    const rendered = formatPreviewSmokeHumanReport(nullHzReport);
    expect(rendered).toContain('renderer=canvas');
    expect(rendered).not.toContain('nullHz');
  });

  it('Commit 21b (F2): formatPreviewSmokeHumanReport strictly validates all nested boolean status flags upfront', () => {
    const makeValid = () => ({
      ok: true,
      wallDurationMs: 1200,
      environment: { chromeVersion: 'Chrome/158', gitSha: 'abc', rendererMode: 'canvas', measuredHz: 60 },
      options: { port: 16796, seed: 42, floors: 1, subpath: '/nightcodex/', skipDevParity: false },
      rootPreview: {
        url: 'http://127.0.0.1:16796/',
        ok: true,
        smoke: {
          canvasWidth: 1024,
          canvasHeight: 640,
          canvasNonBlank: true,
          emittedChunkCount: 11,
          jsChunkCount: 10,
          cssChunkCount: 1,
          httpErrors: [],
          loadingFailures: [],
          resizeChecks: [{ passed: true }],
          pagehideSave: { passed: true },
          unloadErrorCount: 0,
        },
        playthrough: {
          outcome: 'victory',
          floorReached: 1,
          floors: 1,
          finalFloor: 1,
          stepsTaken: 10,
          battlesWon: 1,
          pactsSucceeded: 0,
          relicsCollected: 0,
          emittedChunkCount: 11,
          finalStateHash: 'h1',
          browserDomDigest: 'd1',
          framePacing: { effectiveHz: 60, maxFrameMs: 16.7 },
          longTasks: { gameplayCount: 0 },
          perfBudgetNotes: [],
        },
        screenshots: { passed: true, files: [{ filename: 'a.png', bytes: 100 }] },
      },
      subpath: {
        url: 'http://127.0.0.1:16796/nightcodex/',
        ok: true,
        rootIndex404Verified: true,
        rootAsset404Verified: true,
        canvasNonBlank: true,
        playthrough: { outcome: 'victory', emittedChunkCount: 11, finalStateHash: 'h1', browserDomDigest: 'd1' },
        parityVsRootPreview: { passed: true, diffs: [] },
      },
      devParitySkipped: false,
      devParity: {
        url: 'http://127.0.0.1:16797/',
        ok: true,
        playthrough: { outcome: 'victory', finalStateHash: 'h1', browserDomDigest: 'd1' },
        parityVsRootPreview: { passed: true },
        parityVsSubpath: { passed: true },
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
      archive: null,
      failureReasons: [],
    });

    const mutations: Array<{ readonly mutate: (r: Record<string, unknown>) => void; readonly pattern: RegExp }> = [
      { mutate: (r) => { (r['rootPreview'] as Record<string, unknown>)['ok'] = 'true'; }, pattern: /rootPreview\.ok.*boolean/i },
      { mutate: (r) => { ((r['rootPreview'] as Record<string, unknown>)['smoke'] as Record<string, unknown>)['resizeChecks'] = [{ passed: 'true' }]; }, pattern: /resizeChecks\[0\]\.passed.*boolean/i },
      { mutate: (r) => { (((r['rootPreview'] as Record<string, unknown>)['smoke'] as Record<string, unknown>)['pagehideSave'] as Record<string, unknown>)['passed'] = 'true'; }, pattern: /pagehideSave\.passed.*boolean/i },
      { mutate: (r) => { ((r['rootPreview'] as Record<string, unknown>)['screenshots'] as Record<string, unknown>)['passed'] = 'true'; }, pattern: /screenshots\.passed.*boolean/i },
      { mutate: (r) => { (r['subpath'] as Record<string, unknown>)['ok'] = 'true'; }, pattern: /subpath\.ok.*boolean/i },
      { mutate: (r) => { ((r['subpath'] as Record<string, unknown>)['parityVsRootPreview'] as Record<string, unknown>)['passed'] = 'true'; }, pattern: /subpath\.parityVsRootPreview\.passed.*boolean/i },
      { mutate: (r) => { r['devParitySkipped'] = 'false'; }, pattern: /devParitySkipped.*boolean/i },
      { mutate: (r) => { (r['devParity'] as Record<string, unknown>)['ok'] = 'true'; }, pattern: /devParity\.ok.*boolean/i },
      { mutate: (r) => { ((r['devParity'] as Record<string, unknown>)['parityVsRootPreview'] as Record<string, unknown>)['passed'] = 'true'; }, pattern: /devParity\.parityVsRootPreview\.passed.*boolean/i },
      { mutate: (r) => { ((r['devParity'] as Record<string, unknown>)['parityVsSubpath'] as Record<string, unknown>)['passed'] = 'true'; }, pattern: /devParity\.parityVsSubpath\.passed.*boolean/i },
      { mutate: (r) => { ((r['devParity'] as Record<string, unknown>)['destroyLifecycle'] as Record<string, unknown>)['passed'] = 'true'; }, pattern: /devParity\.destroyLifecycle\.passed.*boolean/i },
    ];

    for (const m of mutations) {
      const copy = makeValid() as unknown as Record<string, unknown>;
      m.mutate(copy);
      expect(() => {
        try {
          formatPreviewSmokeHumanReport(copy as unknown as PreviewSmokeReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(m.pattern);
    }
  });

  it('Commit 24b (Retro P1 #5): rejects MAX_SAFE_INTEGER / throwing Proxies, throwing getters, and explicit null options without raw TypeError', async () => {
    const makeValid = () => ({
      ok: true,
      wallDurationMs: 1200,
      environment: { chromeVersion: 'Chrome/158', gitSha: 'abc', rendererMode: 'canvas', measuredHz: 60 },
      options: { port: 16796, seed: 42, floors: 1, subpath: '/nightcodex/', skipDevParity: false },
      rootPreview: {
        url: 'http://127.0.0.1:16796/',
        ok: true,
        smoke: {
          canvasWidth: 1024,
          canvasHeight: 640,
          canvasNonBlank: true,
          emittedChunkCount: 11,
          jsChunkCount: 10,
          cssChunkCount: 1,
          httpErrors: [],
          loadingFailures: [],
          resizeChecks: [{ passed: true }],
          pagehideSave: { passed: true },
          unloadErrorCount: 0,
        },
        playthrough: {
          outcome: 'victory',
          floorReached: 1,
          floors: 1,
          finalFloor: 1,
          stepsTaken: 10,
          battlesWon: 1,
          pactsSucceeded: 0,
          relicsCollected: 0,
          emittedChunkCount: 11,
          finalStateHash: 'h1',
          browserDomDigest: 'd1',
          framePacing: { effectiveHz: 60, maxFrameMs: 16.7 },
          longTasks: { gameplayCount: 0 },
          perfBudgetNotes: [],
        },
        screenshots: { passed: true, files: [{ filename: 'a.png', bytes: 100 }] },
      },
      subpath: {
        url: 'http://127.0.0.1:16796/nightcodex/',
        ok: true,
        rootIndex404Verified: true,
        rootAsset404Verified: true,
        canvasNonBlank: true,
        playthrough: { outcome: 'victory', emittedChunkCount: 11, finalStateHash: 'h1', browserDomDigest: 'd1' },
        parityVsRootPreview: { passed: true, diffs: [] },
      },
      devParitySkipped: false,
      devParity: {
        url: 'http://127.0.0.1:16797/',
        ok: true,
        playthrough: { outcome: 'victory', finalStateHash: 'h1', browserDomDigest: 'd1' },
        parityVsRootPreview: { passed: true },
        parityVsSubpath: { passed: true },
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
      archive: null,
      failureReasons: [],
    });

    // Commit 24b Retro P1 #5: MAX_SAFE_INTEGER / throwing Proxies, throwing getters, and explicit null option rejection
    const hugeLenProxy = new Proxy([], {
      has(t, p) {
        if (p === '0') return true;
        return Reflect.has(t, p);
      },
      get(t, p) {
        if (p === 'length') return Number.MAX_SAFE_INTEGER;
        if (p === '0') throw new TypeError('ps-elem-read-before-length-bound');
        return Reflect.get(t, p);
      },
    });
    const hasThrowingProxy = new Proxy(['x'], {
      has() {
        throw new TypeError('ps-has-boom');
      },
    });
    const throwingSmokeRep = Object.defineProperty(makeValid(), 'ok', {
      enumerable: true,
      get() {
        throw new TypeError('ps-ok-boom');
      },
    });
    for (const bad of [
      throwingSmokeRep,
      { ...makeValid(), failureReasons: hugeLenProxy },
      { ...makeValid(), failureReasons: hasThrowingProxy },
    ]) {
      expect(() => {
        try {
          formatPreviewSmokeHumanReport(bad as unknown as PreviewSmokeReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid preview smoke report/i);
    }

    expect(() =>
      extractAssetChunkUrls(
        hugeLenProxy as unknown as Parameters<typeof extractAssetChunkUrls>[0],
        'http://127.0.0.1:16796/assets/',
      ),
    ).toThrow(/Invalid responses/i);

    const throwingCommitOpts = Object.defineProperty({}, 'outputDir', {
      enumerable: true,
      get() {
        throw new TypeError('ps-commit-boom');
      },
    });
    expect(() =>
      commitCanonicalScreenshots(
        throwingCommitOpts as unknown as Parameters<typeof commitCanonicalScreenshots>[0],
      ),
    ).toThrow(/Invalid screenshot commit options/i);

    const throwingRunOpts = Object.defineProperty({}, 'skipDevParity', {
      enumerable: true,
      get() {
        throw new TypeError('ps-run-boom');
      },
    });
    await expect(
      runPreviewSmoke(throwingRunOpts as unknown as Parameters<typeof runPreviewSmoke>[0]),
    ).rejects.toThrow(/Invalid preview smoke options/i);

    // Explicit null tmpRoot & portWaitTimeoutMs MUST be rejected (never silently defaulted via ??)
    await expect(
      extractVerifiedReleaseArchiveToTempDir({
        archivePath: path.join(os.tmpdir(), 'dummy.tar.gz'),
        tmpRoot: null as unknown as string,
      }),
    ).rejects.toThrow(/Invalid tmpRoot/i);

    await expect(
      startSubpathStaticServer({
        distDir: os.tmpdir(),
        subpathPrefix: '/sub/',
        port: 16895,
        portWaitTimeoutMs: null as unknown as number,
      }),
    ).rejects.toThrow(/Invalid portWaitTimeoutMs/i);
  });

  it('Commit 25c (P1-2): hardens comparePreviewPlaythroughParity, startVitePreviewServer/DevServer, computePlaythroughDigestPassed, and evaluatePlaythroughStageFailures against null, throwing getters, and multi-read port TOCTOU', async () => {
    const validParity: ParityFields = {
      finalStateHash: 'h1',
      browserDomDigest: 'd1',
      outcome: 'victory',
      floorReached: 5,
      finalFloor: 5,
      stepsTaken: 42,
      battlesWon: 3,
      pactsSucceeded: 1,
      relicsCollected: 2,
    };
    const throwingParity = Object.defineProperty({ ...validParity }, 'finalStateHash', {
      enumerable: true,
      get() {
        throw new TypeError('parity-getter-boom');
      },
    });
    expect(() => {
      try {
        comparePreviewPlaythroughParity(throwingParity, validParity);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid baseline\.finalStateHash/i);

    let portReadsPreview = 0;
    const aborted = new AbortController();
    aborted.abort();
    const singleReadPreviewOpts = {
      repoRoot: REPO_ROOT,
      distDir: os.tmpdir(),
      signal: aborted.signal,
      get port(): number {
        portReadsPreview += 1;
        if (portReadsPreview > 1) {
          throw new TypeError('preview-port-reread');
        }
        return 16891;
      },
    };
    await expect(startVitePreviewServer(singleReadPreviewOpts)).rejects.toThrow(/aborted/i);
    expect(portReadsPreview).toBe(1);

    let portReadsDev = 0;
    const singleReadDevOpts = {
      repoRoot: REPO_ROOT,
      signal: aborted.signal,
      get port(): number {
        portReadsDev += 1;
        if (portReadsDev > 1) {
          throw new TypeError('dev-port-reread');
        }
        return 16892;
      },
    };
    await expect(startViteDevServer(singleReadDevOpts)).rejects.toThrow(/aborted/i);
    expect(portReadsDev).toBe(1);

    // Invalid port & throwing getter in startVitePreviewServer / startViteDevServer -> domain Error, zero raw TypeError
    const throwingServerOpts = Object.defineProperty({}, 'port', {
      enumerable: true,
      get() {
        throw new TypeError('server-port-boom');
      },
    });
    for (const fn of [startVitePreviewServer, startViteDevServer]) {
      let caught: unknown = null;
      try {
        await fn(throwingServerOpts as unknown as Parameters<typeof startVitePreviewServer>[0]);
      } catch (err: unknown) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as Error).message).toMatch(/Invalid Vite (preview|dev) server options/i);
    }

    await expect(
      startViteDevServer({
        repoRoot: REPO_ROOT,
        port: 99999,
        signal: aborted.signal,
      }),
    ).rejects.toThrow(/Invalid port/i);

    await expect(
      startViteDevServer({
        repoRoot: REPO_ROOT,
        port: 16893,
        portWaitTimeoutMs: -1,
        signal: aborted.signal,
      }),
    ).rejects.toThrow(/Invalid portWaitTimeoutMs/i);

    // computePlaythroughDigestPassed rejects null & throwing getters with domain Error
    const throwingDigestInput = Object.defineProperty({}, 'outcome', {
      enumerable: true,
      get() {
        throw new TypeError('digest-outcome-boom');
      },
    });
    for (const badDigest of [null, throwingDigestInput]) {
      expect(() => {
        try {
          computePlaythroughDigestPassed(
            badDigest as unknown as Parameters<typeof computePlaythroughDigestPassed>[0],
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid playthrough digest/i);
    }

    // evaluatePlaythroughStageFailures rejects null, null digest, throwing getters, and sparse httpErrors with domain Error
    const throwingStageInput = Object.defineProperty({}, 'stageLabel', {
      enumerable: true,
      get() {
        throw new TypeError('stage-label-boom');
      },
    });
    const sparseHttpErrors: unknown[] = new Array(2);
    sparseHttpErrors[1] = { status: 500, url: 'http://127.0.0.1/a.js' };
    for (const badStage of [
      null,
      throwingStageInput,
      { stageLabel: 'root', expectedAssetPrefix: null, canvasNonBlank: true, wrongPrefixAssetUrls: [], non200AssetUrls: [], jsChunkCount: 1, cssChunkCount: 1, digest: null },
      {
        stageLabel: 'root',
        expectedAssetPrefix: null,
        canvasNonBlank: true,
        wrongPrefixAssetUrls: [],
        non200AssetUrls: [],
        jsChunkCount: 1,
        cssChunkCount: 1,
        digest: {
          httpErrors: sparseHttpErrors,
          loadingFailures: [],
          emittedChunkCount: 1,
          errorCount: 0,
          desyncErrorCount: 0,
          outcome: 'victory',
          passed: true,
        },
      },
    ]) {
      expect(() => {
        try {
          evaluatePlaythroughStageFailures(
            badStage as unknown as Parameters<typeof evaluatePlaythroughStageFailures>[0],
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid playthrough stage failure/i);
    }

    // Commit 25d (Retro F2): reject negative & fractional counts in computePlaythroughDigestPassed and evaluatePlaythroughStageFailures
    const validDigestInput = {
      errorCount: 0,
      desyncErrorCount: 0,
      outcome: 'victory',
      canvasNonBlank: true,
      httpErrorCount: 0,
      loadingFailureCount: 0,
      expectedAssetPrefix: 'http://127.0.0.1:16780/assets/',
      wrongPrefixAssetCount: 0,
      non200AssetCount: 0,
      jsChunkCount: 1,
      cssChunkCount: 1,
      emittedChunkCount: 1,
    };
    for (const badDigest of [
      { ...validDigestInput, jsChunkCount: 0.5 },
      { ...validDigestInput, cssChunkCount: -1 },
      { ...validDigestInput, errorCount: -1 },
    ]) {
      expect(() => {
        try {
          computePlaythroughDigestPassed(badDigest);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid playthrough digest/i);
    }

    const validStageInput = {
      stageLabel: 'rootPreview',
      expectedAssetPrefix: 'http://127.0.0.1:16780/assets/',
      canvasNonBlank: true,
      wrongPrefixAssetUrls: [],
      non200AssetUrls: [],
      jsChunkCount: 1,
      cssChunkCount: 1,
      digest: {
        ...createMockPreviewSmokeReport().rootPreview.playthrough,
        httpErrors: [],
        loadingFailures: [],
        emittedChunkCount: 1,
        errorCount: 0,
        desyncErrorCount: 0,
        outcome: 'victory' as const,
        passed: true,
      },
    };
    for (const badStage of [
      { ...validStageInput, jsChunkCount: -1 },
      { ...validStageInput, cssChunkCount: 0.5 },
      { ...validStageInput, digest: { ...validStageInput.digest, emittedChunkCount: -1 } },
      { ...validStageInput, digest: { ...validStageInput.digest, errorCount: -1 } },
      { ...validStageInput, digest: { ...validStageInput.digest, desyncErrorCount: -1 } },
    ]) {
      expect(() => {
        try {
          evaluatePlaythroughStageFailures(badStage);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid playthrough stage failure/i);
    }
  });
});
