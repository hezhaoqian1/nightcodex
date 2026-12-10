import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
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
  formatPreviewSmokeHumanReport,
  formatPreviewSmokeUsage,
  parsePreviewSmokeArgs,
  resolveSubpathStaticFile,
  runPreviewSmoke,
  selectCanonicalScreenshots,
  startSubpathStaticServer,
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
