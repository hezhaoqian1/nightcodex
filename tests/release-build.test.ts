import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RELEASE_BUDGETS,
  assertOptionalAbortSignal,
  assertSafeOutDir,
  buildArtifactManifest,
  bytesToDecimalKb,
  classifyArtifactKind,
  compareAscii,
  compareBuildPasses,
  configHasCustomPlugins,
  createMarkdownHostPathRedactor,
  createRetryableSingletonLoader,
  decodeHtmlCharReferences,
  evaluateBuildBudgets,
  evaluateBudgetUtilizationCeiling,
  extractChunkNameFromPath,
  findForbiddenSymlinkAncestor,
  formatFiniteFixedNoNegZero,
  formatHumanReport,
  formatUnknownError,
  formatUntrustedValue,
  parseBuildCliArgs,
  readRegularFileSafeBounded,
  redactHostPathsForMarkdown,
  runReleaseBuild,
  runSingleCleanBuild,
  scanArtifactExternalUrls,
  validateCliArgv,
  verifyBuildOutput,
  verifyBuildOutputFromSnapshot,
  wantsJsonFlagFromRawArgs,
  type BuildManifest,
  type ReleaseBudgetConfig,
  type ReleaseBuildPassResult,
  type ReleaseBuildReport,
} from '../tools/release/build';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');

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

function writeValidFixture(rootDir: string): void {
  fs.mkdirSync(path.join(rootDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, '.vite'), { recursive: true });

  fs.writeFileSync(
    path.join(rootDir, 'assets', 'app-1234abcd.js'),
    'console.log("nightcodex-release-fixture");\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(rootDir, 'assets', 'app-1234abcd.css'),
    'body { background: #0b0f1a; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(rootDir, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="zh-CN">',
      '  <head>',
      '    <meta charset="UTF-8" />',
      '    <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%3E%3C/svg%3E" />',
      '    <script type="module" data-src="https://ignored.example/non-src.js" src="./assets/app-1234abcd.js"></script>',
      '    <link rel="stylesheet" href="./assets/app-1234abcd.css" />',
      '  </head>',
      '  <body><div id="app"></div></body>',
      '</html>',
      '',
    ].join('\n'),
    'utf8',
  );

  const viteManifest = {
    'index.html': {
      file: 'assets/app-1234abcd.js',
      name: 'index',
      src: 'index.html',
      isEntry: true,
      css: ['assets/app-1234abcd.css'],
    },
  };
  fs.writeFileSync(
    path.join(rootDir, '.vite', 'manifest.json'),
    `${JSON.stringify(viteManifest, null, 2)}\n`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(rootDir, '.vite', 'license.md'),
    '# Licenses\n\n## phaser v3.90.0\nMIT License\n',
    'utf8',
  );
}

describe('parseBuildCliArgs', () => {
  it('returns clean defaults when no flags are provided', () => {
    const customRoot = path.join(os.tmpdir(), 'fake-repo-root');
    const opts = parseBuildCliArgs([], customRoot);
    expect(opts).toEqual({
      outDir: path.join(path.resolve(customRoot), 'dist'),
      verifyReproducible: false,
      json: false,
      help: false,
    });
  });

  it('parses --out-dir <path>, --out-dir=<path>, --verify-reproducible, --json, and --help/-h', () => {
    const absTarget = path.join(os.tmpdir(), 'nightcodex-cli-out-a');
    const optsA = parseBuildCliArgs(
      ['--out-dir', absTarget, '--verify-reproducible', '--json'],
      REPO_ROOT,
    );
    expect(optsA).toEqual({
      outDir: path.resolve(absTarget),
      verifyReproducible: true,
      json: true,
      help: false,
    });

    const optsB = parseBuildCliArgs(['--out-dir=.tmp-custom-out', '-h'], REPO_ROOT);
    expect(optsB).toEqual({
      outDir: path.resolve(process.cwd(), '.tmp-custom-out'),
      verifyReproducible: false,
      json: false,
      help: true,
    });

    const optsHelp = parseBuildCliArgs(['--help'], REPO_ROOT);
    expect(optsHelp.help).toBe(true);
  });

  it('rejects unknown flags, missing/empty --out-dir values, and extra positional arguments', () => {
    expect(() => parseBuildCliArgs(['--unknown-flag'], REPO_ROOT)).toThrow(/Unknown CLI flag/i);
    expect(() => parseBuildCliArgs(['-x'], REPO_ROOT)).toThrow(/Unknown CLI flag/i);
    expect(() => parseBuildCliArgs(['--out-dir'], REPO_ROOT)).toThrow(/--out-dir/i);
    expect(() => parseBuildCliArgs(['--out-dir', '--json'], REPO_ROOT)).toThrow(/--out-dir/i);
    expect(() => parseBuildCliArgs(['--out-dir='], REPO_ROOT)).toThrow(/--out-dir/i);
    expect(() => parseBuildCliArgs(['--out-dir=   '], REPO_ROOT)).toThrow(/--out-dir/i);
    expect(() => parseBuildCliArgs(['dist'], REPO_ROOT)).toThrow(/positional argument/i);
    expect(() => parseBuildCliArgs(['--json', 'extra-arg'], REPO_ROOT)).toThrow(
      /positional argument/i,
    );
  });
});

describe('assertSafeOutDir', () => {
  it('accepts safe subdirectories inside repoRoot or os.tmpdir()', () => {
    expect(() => assertSafeOutDir(path.join(REPO_ROOT, 'dist'), REPO_ROOT)).not.toThrow();
    expect(() =>
      assertSafeOutDir(path.join(REPO_ROOT, '.tmp-release-check'), REPO_ROOT),
    ).not.toThrow();
    expect(() =>
      assertSafeOutDir(path.join(os.tmpdir(), 'nightcodex-test-xyz'), REPO_ROOT),
    ).not.toThrow();
  });

  it('rejects roots, homedir, repoRoot, tmpRoot, ancestors, protected entries, and external directories', () => {
    const fsRoot = path.parse(REPO_ROOT).root;
    const repoParent = path.dirname(REPO_ROOT);
    const outsideDir = path.join(os.homedir(), '.nightcodex-disallowed-outside-dir');

    const unsafeCandidates: readonly string[] = [
      '',
      '   ',
      fsRoot,
      os.homedir(),
      REPO_ROOT,
      repoParent,
      os.tmpdir(),
      path.join(REPO_ROOT, 'src'),
      path.join(REPO_ROOT, 'src', 'nested'),
      path.join(REPO_ROOT, 'SRC'),
      path.join(REPO_ROOT, 'tests'),
      path.join(REPO_ROOT, 'tools'),
      path.join(REPO_ROOT, 'docs'),
      path.join(REPO_ROOT, 'node_modules'),
      path.join(REPO_ROOT, '.git'),
      path.join(REPO_ROOT, '.gitignore'),
      path.join(REPO_ROOT, 'package.json'),
      path.join(REPO_ROOT, 'package-lock.json'),
      path.join(REPO_ROOT, 'index.html'),
      path.join(REPO_ROOT, 'vite.config.ts'),
      path.join(REPO_ROOT, 'vitest.config.ts'),
      path.join(REPO_ROOT, 'tsconfig.json'),
      path.join(REPO_ROOT, 'dist', '..', 'src'),
      `${REPO_ROOT}-evil`,
      `${os.tmpdir()}-evil`,
      path.join(REPO_ROOT, 'dist\0evil'),
      outsideDir,
    ];

    for (const candidate of unsafeCandidates) {
      expect(() => assertSafeOutDir(candidate, REPO_ROOT), `should reject "${candidate}"`).toThrow(
        /Refusing unsafe outDir/i,
      );
    }

    // Verify protected repo directories remain completely untouched.
    expect(fs.existsSync(path.join(REPO_ROOT, 'src'))).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, 'package.json'))).toBe(true);
  });

  it('rejects symbolic links / junctions as target or escaping ancestor', () => {
    const sandbox = makeTempDir('nightcodex-symlink-guard-');
    const realTarget = path.join(sandbox, 'real-target');
    const linkPath = path.join(sandbox, 'link-out');

    try {
      fs.mkdirSync(realTarget, { recursive: true });
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(realTarget, linkPath, linkType);

      expect(() => assertSafeOutDir(linkPath, REPO_ROOT)).toThrow(/symbolic link/i);
      expect(() => assertSafeOutDir(`${linkPath}${path.sep}`, REPO_ROOT)).toThrow(/symbolic link/i);

      // Symlink pointing to protected repo/src must reject nested descendant too.
      const escapeLink = path.join(sandbox, 'link-to-src');
      fs.symlinkSync(path.join(REPO_ROOT, 'src'), escapeLink, linkType);
      expect(() => assertSafeOutDir(path.join(escapeLink, 'sub'), REPO_ROOT)).toThrow(
        /protected repository entry/i,
      );
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('canonicalizes nonexistent repoRoot under a symlink/junction ancestor symmetrically (Finding #1)', () => {
    const sandbox = makeTempDir('nightcodex-sym-repo-');
    const realDir = path.join(sandbox, 'real');
    const linkDir = path.join(sandbox, 'link');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';

    try {
      fs.mkdirSync(realDir, { recursive: true });
      fs.symlinkSync(realDir, linkDir, linkType);
      const fakeRepo = path.join(linkDir, 'future-repo');

      expect(() => assertSafeOutDir(path.join(fakeRepo, 'src'), fakeRepo)).toThrow(
        /protected repository entry/i,
      );
      expect(() => assertSafeOutDir(path.join(realDir, 'future-repo'), fakeRepo)).toThrow(
        /repository root/i,
      );
      const safeDist = assertSafeOutDir(path.join(fakeRepo, 'dist'), fakeRepo);
      expect(safeDist.toLowerCase()).toBe(
        path.join(fs.realpathSync.native(realDir), 'future-repo', 'dist').toLowerCase(),
      );
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('fails closed on broken/dangling symlink ancestors and regular-file ancestors', () => {
    const sandbox = makeTempDir('nightcodex-ancestor-guard-');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';

    try {
      // 1. Dangling symlink pointing to nonexistent target inside sandbox.
      const danglingInside = path.join(sandbox, 'dangling-inside');
      fs.symlinkSync(path.join(sandbox, 'does-not-exist'), danglingInside, linkType);
      expect(() => assertSafeOutDir(path.join(danglingInside, 'sub'), REPO_ROOT)).toThrow(
        /unresolvable symbolic link/i,
      );

      // 2. Dangling symlink pointing to nonexistent target outside repo/tmpdir.
      const danglingOutside = path.join(sandbox, 'dangling-outside');
      fs.symlinkSync(
        path.join(os.homedir(), '.nightcodex-nonexistent-dangling-target'),
        danglingOutside,
        linkType,
      );
      expect(() => assertSafeOutDir(path.join(danglingOutside, 'sub'), REPO_ROOT)).toThrow(
        /unresolvable symbolic link/i,
      );

      // 3. Regular file ancestor inside sandbox and inside repoRoot.
      const plainFile = path.join(sandbox, 'plain-file.txt');
      fs.writeFileSync(plainFile, 'not a directory\n', 'utf8');
      expect(() => assertSafeOutDir(path.join(plainFile, 'sub'), REPO_ROOT)).toThrow(
        /not a directory/i,
      );
      expect(() => assertSafeOutDir(path.join(REPO_ROOT, 'index.html', 'sub'), REPO_ROOT)).toThrow(
        /not a directory/i,
      );
      expect(() =>
        assertSafeOutDir(path.join(REPO_ROOT, 'package.json', 'sub'), REPO_ROOT),
      ).toThrow(/not a directory/i);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('blocks Windows device prefixes, trailing dot/space segments, NTFS ADS, and os.homedir() ancestors (Holistic P0 & P2)', () => {
    const fakeRepo = makeTempDir('nightcodex-win-guard-repo-');
    try {
      // P2: Targeting an ancestor of os.homedir() (e.g. CI HOME inside os.tmpdir()) must be rejected
      const mockedHomeParent = path.join(os.tmpdir(), 'nightcodex-ci-home-parent');
      const mockedHome = path.join(mockedHomeParent, 'home');
      const homedirSpy = vi.spyOn(os, 'homedir').mockReturnValue(mockedHome);
      try {
        expect(() => assertSafeOutDir(mockedHomeParent, REPO_ROOT)).toThrow(
          /ancestor of .*home/i,
        );
      } finally {
        homedirSpy.mockRestore();
      }

      if (process.platform === 'win32') {
        // P0: Windows \\?\ extended-length prefixes & trailing dot/space segments must never bypass safety guards
        expect(() => assertSafeOutDir(`\\\\?\\${REPO_ROOT}\\src.`, REPO_ROOT)).toThrow(
          /Refusing unsafe outDir/i,
        );
        expect(() => assertSafeOutDir(`\\\\?\\${REPO_ROOT}\\ `, REPO_ROOT)).toThrow(
          /Refusing unsafe outDir/i,
        );
        expect(() => assertSafeOutDir(`\\\\?\\${os.tmpdir()}\\ `, REPO_ROOT)).toThrow(
          /Refusing unsafe outDir/i,
        );
        expect(() => assertSafeOutDir(`\\\\.\\${REPO_ROOT}\\dist`, REPO_ROOT)).toThrow(
          /Refusing unsafe outDir/i,
        );
        expect(() => assertSafeOutDir(path.join(fakeRepo, 'src.'), fakeRepo)).toThrow(
          /Refusing unsafe outDir/i,
        );
        expect(() => assertSafeOutDir(path.join(fakeRepo, 'dist '), fakeRepo)).toThrow(
          /Refusing unsafe outDir/i,
        );
        expect(() => assertSafeOutDir(path.join(fakeRepo, 'dist:ads'), fakeRepo)).toThrow(
          /Refusing unsafe outDir/i,
        );
      }
    } finally {
      fs.rmSync(fakeRepo, { recursive: true, force: true });
    }
  });
});

describe('verifyBuildOutput', () => {
  it('passes on a valid minimal synthetic fixture and ignores data-src / data: icons', () => {
    const tmpDir = makeTempDir('nightcodex-verify-ok-');
    try {
      writeValidFixture(tmpDir);
      const result = verifyBuildOutput(tmpDir);
      expect(result.ok).toBe(true);
      expect(result.errors).toEqual([]);
      expect(result.scripts).toEqual(['./assets/app-1234abcd.js']);
      expect(result.stylesheets).toEqual(['./assets/app-1234abcd.css']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails when index.html is missing', () => {
    const tmpDir = makeTempDir('nightcodex-verify-no-html-');
    try {
      writeValidFixture(tmpDir);
      fs.unlinkSync(path.join(tmpDir, 'index.html'));
      const result = verifyBuildOutput(tmpDir);
      expect(result.ok).toBe(false);
      expect(result.errors.some((e) => /index\.html/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails on root-absolute /assets/ references', () => {
    const tmpDir = makeTempDir('nightcodex-verify-root-abs-');
    try {
      writeValidFixture(tmpDir);
      const htmlPath = path.join(tmpDir, 'index.html');
      const mutated = fs
        .readFileSync(htmlPath, 'utf8')
        .replace('./assets/app-1234abcd.js', '/assets/app-1234abcd.js');
      fs.writeFileSync(htmlPath, mutated, 'utf8');

      const result = verifyBuildOutput(tmpDir);
      expect(result.ok).toBe(false);
      expect(result.errors.some((e) => /root-absolute/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails on external https:// or protocol-relative // script and stylesheet refs', () => {
    const tmpDir = makeTempDir('nightcodex-verify-ext-');
    try {
      writeValidFixture(tmpDir);
      const htmlPath = path.join(tmpDir, 'index.html');
      const mutated = fs
        .readFileSync(htmlPath, 'utf8')
        .replace(
          '</head>',
          '    <script src="https://cdn.example.com/x.js"></script>\n' +
            '    <link rel="stylesheet" href="https://fonts.example.com/a.css" />\n' +
            '    <link rel="preload" href="//cdn.example.com/b.js" />\n  </head>',
        );
      fs.writeFileSync(htmlPath, mutated, 'utf8');

      const result = verifyBuildOutput(tmpDir);
      expect(result.ok).toBe(false);
      expect(result.errors.filter((e) => /external/i.test(e)).length).toBeGreaterThanOrEqual(3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails on path traversal ./assets/../../escape.js', () => {
    const tmpDir = makeTempDir('nightcodex-verify-traversal-');
    try {
      writeValidFixture(tmpDir);
      const htmlPath = path.join(tmpDir, 'index.html');
      const mutated = fs
        .readFileSync(htmlPath, 'utf8')
        .replace('./assets/app-1234abcd.js', './assets/../../escape.js');
      fs.writeFileSync(htmlPath, mutated, 'utf8');

      const result = verifyBuildOutput(tmpDir);
      expect(result.ok).toBe(false);
      expect(result.errors.some((e) => /traversal/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails when a referenced asset file is missing', () => {
    const tmpDir = makeTempDir('nightcodex-verify-missing-asset-');
    try {
      writeValidFixture(tmpDir);
      fs.unlinkSync(path.join(tmpDir, 'assets', 'app-1234abcd.css'));

      const result = verifyBuildOutput(tmpDir);
      expect(result.ok).toBe(false);
      expect(result.errors.some((e) => /does not exist/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails when any zero-byte file exists in build output', () => {
    const tmpDir = makeTempDir('nightcodex-verify-zero-byte-');
    try {
      writeValidFixture(tmpDir);
      fs.writeFileSync(path.join(tmpDir, 'assets', 'empty.bin'), Buffer.alloc(0));

      const result = verifyBuildOutput(tmpDir);
      expect(result.ok).toBe(false);
      expect(result.errors.some((e) => /Zero-byte/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails on missing, corrupt, non-object, or incomplete .vite/manifest.json', () => {
    const tmpDir = makeTempDir('nightcodex-verify-manifest-');
    try {
      writeValidFixture(tmpDir);
      const manifestPath = path.join(tmpDir, '.vite', 'manifest.json');

      // Missing manifest.json
      fs.unlinkSync(manifestPath);
      const missingManifestRes = verifyBuildOutput(tmpDir);
      expect(missingManifestRes.ok).toBe(false);
      expect(missingManifestRes.errors.some((e) => /manifest\.json/i.test(e))).toBe(true);

      // Corrupt JSON
      fs.writeFileSync(manifestPath, '{ broken json', 'utf8');
      const corruptRes = verifyBuildOutput(tmpDir);
      expect(corruptRes.ok).toBe(false);
      expect(corruptRes.errors.some((e) => /not valid JSON/i.test(e))).toBe(true);

      // JSON null / array root
      fs.writeFileSync(manifestPath, 'null\n', 'utf8');
      const nullRes = verifyBuildOutput(tmpDir);
      expect(nullRes.ok).toBe(false);
      expect(nullRes.errors.some((e) => /plain JSON object/i.test(e))).toBe(true);

      fs.writeFileSync(manifestPath, '[]\n', 'utf8');
      const arrRes = verifyBuildOutput(tmpDir);
      expect(arrRes.ok).toBe(false);
      expect(arrRes.errors.some((e) => /plain JSON object/i.test(e))).toBe(true);

      // Missing index.html entry
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          'other.js': { file: 'assets/app-1234abcd.js' },
        }),
        'utf8',
      );
      const missingEntryRes = verifyBuildOutput(tmpDir);
      expect(missingEntryRes.ok).toBe(false);
      expect(missingEntryRes.errors.some((e) => /missing required "index\.html"/i.test(e))).toBe(
        true,
      );

      // Missing imports target key & missing assets file
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          'index.html': {
            file: 'assets/app-1234abcd.js',
            isEntry: true,
            css: ['assets/app-1234abcd.css'],
            imports: ['_missing-chunk.js'],
            dynamicImports: ['_missing-dynamic.js'],
            assets: ['assets/nonexistent.png'],
          },
        }),
        'utf8',
      );
      const brokenRefsRes = verifyBuildOutput(tmpDir);
      expect(brokenRefsRes.ok).toBe(false);
      expect(brokenRefsRes.errors.some((e) => /_missing-chunk\.js/.test(e))).toBe(true);
      expect(brokenRefsRes.errors.some((e) => /_missing-dynamic\.js/.test(e))).toBe(true);
      expect(brokenRefsRes.errors.some((e) => /nonexistent\.png/.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails when .vite/license.md is missing or omits Phaser attribution', () => {
    const tmpDir = makeTempDir('nightcodex-verify-license-');
    try {
      writeValidFixture(tmpDir);
      const licensePath = path.join(tmpDir, '.vite', 'license.md');

      fs.unlinkSync(licensePath);
      const missingRes = verifyBuildOutput(tmpDir);
      expect(missingRes.ok).toBe(false);
      expect(missingRes.errors.some((e) => /license\.md/i.test(e))).toBe(true);

      fs.writeFileSync(licensePath, '# Licenses\n\nSome other library MIT\n', 'utf8');
      const noPhaserRes = verifyBuildOutput(tmpDir);
      expect(noPhaserRes.ok).toBe(false);
      expect(noPhaserRes.errors.some((e) => /Phaser/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails when a symlink exists inside the build output tree', () => {
    const tmpDir = makeTempDir('nightcodex-verify-symlink-');
    const outsideDir = makeTempDir('nightcodex-verify-symlink-target-');
    try {
      writeValidFixture(tmpDir);
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(outsideDir, path.join(tmpDir, 'assets', 'linked-dir'), linkType);

      const res = verifyBuildOutput(tmpDir);
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => /Symlink is forbidden/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects unquoted external/root-absolute refs and non-icon data: links while handling HTML comments and quoted > attributes', () => {
    const tmpDir = makeTempDir('nightcodex-verify-html-hardening-');
    try {
      // 1. Unquoted external script
      writeValidFixture(tmpDir);
      const htmlPath = path.join(tmpDir, 'index.html');
      const baseHtml = fs.readFileSync(htmlPath, 'utf8');

      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <script type=module src=https://cdn.example.com/evil.js></script>\n  </head>',
        ),
        'utf8',
      );
      const unquotedScriptRes = verifyBuildOutput(tmpDir);
      expect(unquotedScriptRes.ok).toBe(false);
      expect(unquotedScriptRes.errors.some((e) => /external script/i.test(e))).toBe(true);

      // 2. Unquoted external stylesheet link
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <link rel=stylesheet href=https://fonts.example.com/a.css>\n  </head>',
        ),
        'utf8',
      );
      const unquotedLinkRes = verifyBuildOutput(tmpDir);
      expect(unquotedLinkRes.ok).toBe(false);
      expect(unquotedLinkRes.errors.some((e) => /external link/i.test(e))).toBe(true);

      // 3. Unquoted root-absolute /assets/ script
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace('</head>', '    <script src=/assets/evil.js></script>\n  </head>'),
        'utf8',
      );
      const unquotedRootAbsRes = verifyBuildOutput(tmpDir);
      expect(unquotedRootAbsRes.ok).toBe(false);
      expect(unquotedRootAbsRes.errors.some((e) => /root-absolute/i.test(e))).toBe(true);

      // 4. Stylesheet using data: URI must fail
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <link rel="stylesheet" href="data:text/css,body{color:red}" />\n  </head>',
        ),
        'utf8',
      );
      const dataCssRes = verifyBuildOutput(tmpDir);
      expect(dataCssRes.ok).toBe(false);
      expect(dataCssRes.errors.some((e) => /must not use a data: URI/i.test(e))).toBe(true);

      // 5. Commented-out bad tags are ignored and quoted '>' inside attributes are parsed accurately
      fs.writeFileSync(
        htmlPath,
        [
          '<!doctype html>',
          '<html lang="zh-CN">',
          '  <head>',
          '    <meta charset="UTF-8" />',
          '    <!-- <script src="https://ignored.example/x.js"></script> <script src=/assets/ignored.js></script> -->',
          '    <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%3E%3C/svg%3E" />',
          '    <script type="module" data-note="a>b" src="./assets/app-1234abcd.js"></script>',
          '    <link rel="stylesheet" data-meta="x>y" href="./assets/app-1234abcd.css" />',
          '  </head>',
          '  <body><div id="app"></div></body>',
          '</html>',
          '',
        ].join('\n'),
        'utf8',
      );
      const validHardenedRes = verifyBuildOutput(tmpDir);
      expect(validHardenedRes.ok).toBe(true);
      expect(validHardenedRes.errors).toEqual([]);
      expect(validHardenedRes.scripts).toEqual(['./assets/app-1234abcd.js']);
      expect(validHardenedRes.stylesheets).toEqual(['./assets/app-1234abcd.css']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails when index.html references stale assets that disagree with .vite/manifest.json["index.html"]', () => {
    const tmpDir = makeTempDir('nightcodex-verify-manifest-mismatch-');
    try {
      fs.mkdirSync(path.join(tmpDir, 'assets'), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, '.vite'), { recursive: true });

      fs.writeFileSync(path.join(tmpDir, 'assets', 'stale.js'), 'console.log("stale");\n', 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'assets', 'stale.css'), 'body { color: #111; }\n', 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'assets', 'fresh.js'), 'console.log("fresh");\n', 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'assets', 'fresh.css'), 'body { color: #eee; }\n', 'utf8');

      fs.writeFileSync(
        path.join(tmpDir, 'index.html'),
        [
          '<!doctype html>',
          '<html lang="zh-CN">',
          '  <head>',
          '    <script type="module" src="./assets/stale.js"></script>',
          '    <link rel="stylesheet" href="./assets/stale.css" />',
          '  </head>',
          '  <body><div id="app"></div></body>',
          '</html>',
          '',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDir, '.vite', 'manifest.json'),
        `${JSON.stringify(
          {
            'index.html': {
              file: 'assets/fresh.js',
              isEntry: true,
              css: ['assets/fresh.css'],
            },
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDir, '.vite', 'license.md'),
        '# Licenses\n\n## phaser v3.90.0\nMIT License\n',
        'utf8',
      );

      const res = verifyBuildOutput(tmpDir);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) => e.includes('"index.html".file') && e.includes('assets/fresh.js'),
        ),
      ).toBe(true);
      expect(
        res.errors.some(
          (e) => e.includes('"index.html".css') && e.includes('assets/fresh.css'),
        ),
      ).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces two-way HTML <-> manifest parity, rejects duplicate tags and mixed-rel data: links (Finding #2)', () => {
    const tmpDir = makeTempDir('nightcodex-verify-twoway-');
    try {
      writeValidFixture(tmpDir);
      fs.writeFileSync(path.join(tmpDir, 'assets', 'rogue.js'), 'console.log("rogue");\n', 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'assets', 'rogue.css'), 'body{color:#fff}\n', 'utf8');
      const htmlPath = path.join(tmpDir, 'index.html');
      const baseHtml = fs.readFileSync(htmlPath, 'utf8');

      // 1. Extra untracked script in index.html
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <script type="module" src="./assets/rogue.js"></script>\n  </head>',
        ),
        'utf8',
      );
      const rogueScriptRes = verifyBuildOutput(tmpDir);
      expect(rogueScriptRes.ok).toBe(false);
      expect(rogueScriptRes.errors.some((e) => /rogue\.js/.test(e))).toBe(true);

      // 2. Extra untracked stylesheet in index.html
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <link rel="stylesheet" href="./assets/rogue.css" />\n  </head>',
        ),
        'utf8',
      );
      const rogueCssRes = verifyBuildOutput(tmpDir);
      expect(rogueCssRes.ok).toBe(false);
      expect(rogueCssRes.errors.some((e) => /rogue\.css/.test(e))).toBe(true);

      // 3. Duplicate script tag in index.html
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <script type="module" src="./assets/app-1234abcd.js"></script>\n  </head>',
        ),
        'utf8',
      );
      const dupScriptRes = verifyBuildOutput(tmpDir);
      expect(dupScriptRes.ok).toBe(false);
      expect(dupScriptRes.errors.some((e) => /duplicate/i.test(e))).toBe(true);

      // 4. Mixed rel="icon modulepreload" with data: URI must fail
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <link rel="icon modulepreload" href="data:text/javascript,alert(1)" />\n  </head>',
        ),
        'utf8',
      );
      const mixedRelRes = verifyBuildOutput(tmpDir);
      expect(mixedRelRes.ok).toBe(false);
      expect(mixedRelRes.errors.some((e) => /data: URI/i.test(e))).toBe(true);

      // 5. Untracked <link rel="modulepreload"> not declared in manifest imports must fail
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <link rel="modulepreload" href="./assets/rogue.js" />\n  </head>',
        ),
        'utf8',
      );
      const roguePreloadRes = verifyBuildOutput(tmpDir);
      expect(roguePreloadRes.ok).toBe(false);
      expect(roguePreloadRes.errors.some((e) => /modulepreload/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('prevents HTML comment/attribute/inline-script parser bypasses and rejects <base href> (Findings #3 & #13)', () => {
    const tmpDir = makeTempDir('nightcodex-verify-html-tok-');
    try {
      writeValidFixture(tmpDir);
      const htmlPath = path.join(tmpDir, 'index.html');
      const baseHtml = fs.readFileSync(htmlPath, 'utf8');

      // 1. Quoted "<!--" in attribute must NOT hide subsequent external <script>
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <meta name="x" content="<!--" />\n' +
            '    <script src="https://evil.example/pwn.js"></script>\n' +
            '    <!-- benign comment -->\n  </head>',
        ),
        'utf8',
      );
      const attrBypassRes = verifyBuildOutput(tmpDir);
      expect(attrBypassRes.ok).toBe(false);
      expect(attrBypassRes.errors.some((e) => /external script/i.test(e))).toBe(true);

      // 2. Inline <script> body containing "<!--" or string literals resembling <link>/assets must not corrupt parsing
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</body>',
          '    <script>const a = "<!--"; const b = \'<link rel="stylesheet" href="https://example.com/x.css">\'; const c = \'src="/assets/fake.js"\';</script>\n' +
            '    <!-- trailing comment -->\n  </body>',
        ),
        'utf8',
      );
      const inlineScriptRes = verifyBuildOutput(tmpDir);
      expect(inlineScriptRes.ok).toBe(true);
      expect(inlineScriptRes.errors).toEqual([]);

      // 3. <base href="..."> hijacks relative ./assets/ subpath deployment and must be rejected
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace('<head>', '<head>\n    <base href="https://cdn.example.com/" />'),
        'utf8',
      );
      const baseTagRes = verifyBuildOutput(tmpDir);
      expect(baseTagRes.ok).toBe(false);
      expect(baseTagRes.errors.some((e) => /<base/i.test(e))).toBe(true);

      // 4. Unicode case-expanding characters (e.g. U+0130 'İ' -> 'i\u0307') before <script>/<style>
      //    must not shift raw-text close-tag indices and hide subsequent external tags (R3 P1)
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <title>\u0130</title>\n' +
            '    <script>const x = 1;</SCRIPT>\n' +
            '    <script src="https://evil.example/unicode-shift.js"></script>\n  </head>',
        ),
        'utf8',
      );
      const unicodeScriptRes = verifyBuildOutput(tmpDir);
      expect(unicodeScriptRes.ok).toBe(false);
      expect(unicodeScriptRes.errors.some((e) => /external script/i.test(e))).toBe(true);

      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <title>\u0130\u0130</title>\n' +
            '    <style>body{color:#111}</STYLE>\n' +
            '    <link rel="stylesheet" href="https://evil.example/unicode-shift.css" />\n  </head>',
        ),
        'utf8',
      );
      const unicodeStyleRes = verifyBuildOutput(tmpDir);
      expect(unicodeStyleRes.ok).toBe(false);
      expect(unicodeStyleRes.errors.some((e) => /external link/i.test(e))).toBe(true);

      // 5. HTML5 abrupt-closing comments (<!-->, <!--->) and --!> comment closers must not swallow
      //    subsequent active tags (R3 P2)
      for (const commentCloser of ['<!-->', '<!--->', '<!-- benign --!>']) {
        fs.writeFileSync(
          htmlPath,
          baseHtml.replace(
            '</head>',
            `    ${commentCloser}<script src="https://evil.example/comment-bypass.js"></script><!-- trailing -->\n  </head>`,
          ),
          'utf8',
        );
        const commentBypassRes = verifyBuildOutput(tmpDir);
        expect(commentBypassRes.ok, `Expected failure for closer ${commentCloser}`).toBe(false);
        expect(commentBypassRes.errors.some((e) => /external script/i.test(e))).toBe(true);
      }

      // 6. Verify <!--!> does NOT prematurely close a comment per HTML5 spec
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <!--!><script src="https://ignored.example/still-commented.js"></script>-->\n  </head>',
        ),
        'utf8',
      );
      const html5CommentStartBangRes = verifyBuildOutput(tmpDir);
      expect(html5CommentStartBangRes.ok).toBe(true);
      expect(html5CommentStartBangRes.errors).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('closes HTML5 tokenizer desyncs, O(N) comment scanning, and combined rel parity (R4 Findings #1-#7)', () => {
    const tmpDir = makeTempDir('nightcodex-verify-r4-html5-');
    try {
      writeValidFixture(tmpDir);
      const htmlPath = path.join(tmpDir, 'index.html');
      const baseHtml = fs.readFileSync(htmlPath, 'utf8');

      // R4 #1: O(N) comment scanning (25,000 comments without --!> must stay linear, not quadratic)
      // plus <!----!>, ---!>, and non-closing <!---!> semantics
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</body>',
          `    ${'<!---->'.repeat(25_000)}\n    <!---!><script src="https://ignored.example/c.js"></script>-->\n  </body>`,
        ),
        'utf8',
      );
      const perfStart = performance.now();
      const manyCommentsRes = verifyBuildOutput(tmpDir);
      const perfMs = performance.now() - perfStart;
      expect(manyCommentsRes.ok, manyCommentsRes.errors.join('\n')).toBe(true);
      expect(perfMs).toBeLessThan(500);

      for (const bangCloser of ['<!----!>', '<!-- x ---!>']) {
        fs.writeFileSync(
          htmlPath,
          baseHtml.replace(
            '</head>',
            `    ${bangCloser}<script src="https://evil.example/bang-close.js"></script><!-- end -->\n  </head>`,
          ),
          'utf8',
        );
        const bangRes = verifyBuildOutput(tmpDir);
        expect(bangRes.ok, `Expected failure for closer ${bangCloser}`).toBe(false);
        expect(bangRes.errors.some((e) => /external script/i.test(e))).toBe(true);
      }

      // R4 #2: <![CDATA[ and foreign namespaces (<svg>/<math>) are strictly forbidden in release index.html;
      // <![CDATA[> advances as HTML5 bogus comment so trailing external scripts are also caught
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <![CDATA[><script src="https://evil.example/cdata-bypass.js"></script>\n  </head>',
        ),
        'utf8',
      );
      const cdataOutsideRes = verifyBuildOutput(tmpDir);
      expect(cdataOutsideRes.ok).toBe(false);
      expect(cdataOutsideRes.errors.some((e) => /<!\[CDATA\[/i.test(e))).toBe(true);
      expect(cdataOutsideRes.errors.some((e) => /external script/i.test(e))).toBe(true);

      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</body>',
          '    <svg><![CDATA[<script src="https://ignored.example/in-svg.js"></script>]]></svg>\n  </body>',
        ),
        'utf8',
      );
      const cdataInsideSvgRes = verifyBuildOutput(tmpDir);
      expect(cdataInsideSvgRes.ok).toBe(false);
      expect(cdataInsideSvgRes.errors.some((e) => /<svg>/i.test(e))).toBe(true);
      expect(cdataInsideSvgRes.errors.some((e) => /<!\[CDATA\[/i.test(e))).toBe(true);

      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</body>',
          '    <svg><div><![CDATA[><script src="https://evil.example/svg-breakout.js"></script></div></svg>\n  </body>',
        ),
        'utf8',
      );
      const cdataBreakoutRes = verifyBuildOutput(tmpDir);
      expect(cdataBreakoutRes.ok).toBe(false);
      expect(cdataBreakoutRes.errors.some((e) => /<svg>/i.test(e))).toBe(true);
      expect(cdataBreakoutRes.errors.some((e) => /external script/i.test(e))).toBe(true);

      // R4 #3: Unknown tag names like <script_x> must NOT truncate to "script" and enter raw-text mode
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <script_x><script src="https://evil.example/tagname-bypass.js"></script>\n  </head>',
        ),
        'utf8',
      );
      const unknownTagRes = verifyBuildOutput(tmpDir);
      expect(unknownTagRes.ok).toBe(false);
      expect(unknownTagRes.errors.some((e) => /external script/i.test(e))).toBe(true);

      // R4 #4: RCDATA/RAWTEXT elements (<textarea>, <title>, <xmp>, <iframe>) treat <!-- as literal text
      for (const snippet of [
        '<textarea><!--</textarea><script src="https://evil.example/textarea-bypass.js"></script>',
        '<title><!--</title><script src="https://evil.example/title-bypass.js"></script>',
        '<xmp><!--</xmp><script src="https://evil.example/xmp-bypass.js"></script>',
      ]) {
        fs.writeFileSync(htmlPath, baseHtml.replace('</body>', `    ${snippet}\n  </body>`), 'utf8');
        const rawTextRes = verifyBuildOutput(tmpDir);
        expect(rawTextRes.ok, `Expected failure for ${snippet}`).toBe(false);
        expect(rawTextRes.errors.some((e) => /external script/i.test(e))).toBe(true);
      }

      // R4 #5: Attribute name starting with '=' per HTML5 §13.2.5.32
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <script ==">" src="https://evil.example/leading-eq.js"></script>\n  </head>',
        ),
        'utf8',
      );
      const leadingEqRes = verifyBuildOutput(tmpDir);
      expect(leadingEqRes.ok).toBe(false);
      expect(leadingEqRes.errors.some((e) => /external script/i.test(e))).toBe(true);

      // R4 #6: HTML5 <script> escaped / double-escaped state & quote-aware end tags
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</body>',
          '    <script><!--\n' +
            '      const a = "<script></script><!--";\n' +
            '    </script>\n' +
            '    <script src="https://evil.example/double-escape.js"></script>\n  </body>',
        ),
        'utf8',
      );
      const doubleEscapeRes = verifyBuildOutput(tmpDir);
      expect(doubleEscapeRes.ok).toBe(false);
      expect(doubleEscapeRes.errors.some((e) => /external script/i.test(e))).toBe(true);

      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</body>',
          '    <script><!--><script></script><script src="https://evil.example/escaped-exit.js"></script>\n  </body>',
        ),
        'utf8',
      );
      const escapedExitRes = verifyBuildOutput(tmpDir);
      expect(escapedExitRes.ok).toBe(false);
      expect(escapedExitRes.errors.some((e) => /external script/i.test(e))).toBe(true);

      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</body>',
          '    </div a="><!--"><script src="https://evil.example/endtag-quote.js"></script><!-- -->\n  </body>',
        ),
        'utf8',
      );
      const endTagQuoteRes = verifyBuildOutput(tmpDir);
      expect(endTagQuoteRes.ok).toBe(false);
      expect(endTagQuoteRes.errors.some((e) => /external script/i.test(e))).toBe(true);

      // R4 #7: Combined rel="stylesheet modulepreload" must enforce BOTH stylesheet and modulepreload parity
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace('rel="stylesheet"', 'rel="stylesheet modulepreload"'),
        'utf8',
      );
      const combinedRelRes = verifyBuildOutput(tmpDir);
      expect(combinedRelRes.ok).toBe(false);
      expect(combinedRelRes.errors.some((e) => /modulepreload/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed in O(N) on foreign-content, mode-altering HTML5 tags, CDATA, and unclosed constructs (R5 Findings)', () => {
    const tmpDir = makeTempDir('nightcodex-verify-r5-strict-html-');
    try {
      writeValidFixture(tmpDir);
      const htmlPath = path.join(tmpDir, 'index.html');
      const baseHtml = fs.readFileSync(htmlPath, 'utf8');

      // 1. O(N) performance on 20,000 nested <svg> + 20,000 unmatched </x> (previously Θ(N²))
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace('</body>', `    ${'<svg>'.repeat(20_000)}${'</x>'.repeat(20_000)}\n  </body>`),
        'utf8',
      );
      const svgPerfStart = performance.now();
      const manySvgRes = verifyBuildOutput(tmpDir);
      const svgPerfMs = performance.now() - svgPerfStart;
      expect(svgPerfMs).toBeLessThan(500);
      expect(manySvgRes.ok).toBe(false);
      expect(manySvgRes.errors.some((e) => /<svg>/i.test(e))).toBe(true);

      // Benign 20,000 <div> + 20,000 </x> stays fast O(N) and passes
      fs.writeFileSync(
        htmlPath,
        baseHtml.replace('</body>', `    ${'<div>'.repeat(20_000)}${'</x>'.repeat(20_000)}\n  </body>`),
        'utf8',
      );
      const divPerfStart = performance.now();
      const manyDivRes = verifyBuildOutput(tmpDir);
      const divPerfMs = performance.now() - divPerfStart;
      expect(divPerfMs).toBeLessThan(500);
      expect(manyDivRes.ok, manyDivRes.errors.join('\n')).toBe(true);

      // 2. Foreign-content breakout, integration-point, cross-namespace, <mglyph>, <select>, and <frameset> bypasses
      const bypassSnippets = [
        '<svg></p><![CDATA[><script src="https://evil.example/breakout-p.js"></script>',
        '<svg></br><![CDATA[><script src="https://evil.example/breakout-br.js"></script>',
        '<div><svg></div><![CDATA[><script src="https://evil.example/div-close-svg.js"></script>',
        '<svg><foreignObject><![CDATA[><!--]]><script src="https://evil.example/fo-cdata.js"></script><!-- --></foreignObject></svg>',
        '<svg><foreignObject><div></foreignObject><![CDATA[><script src="https://evil.example/fo-div.js"></script>',
        '<svg><math><mi><textarea><div><script src="https://evil.example/svg-math.js"></script>',
        '<math><svg><foreignObject><textarea><div><script src="https://evil.example/math-svg.js"></script>',
        '<math><mtext><mglyph><textarea><div><script src="https://evil.example/mglyph.js"></script>',
        '<select><style><script src="https://evil.example/select-style.js"></script></style></select>',
        '<frameset><style><script src="https://evil.example/frameset-style.js"></script></style></frameset>',
        '<template><script src="https://evil.example/template.js"></script></template>',
        '<plaintext><script src="https://evil.example/plaintext.js"></script>',
      ];

      for (const snippet of bypassSnippets) {
        fs.writeFileSync(htmlPath, baseHtml.replace('</body>', `    ${snippet}\n  </body>`), 'utf8');
        const res = verifyBuildOutput(tmpDir);
        expect(res.ok, `Expected failure for snippet: ${snippet}`).toBe(false);
      }

      // 3. Unclosed constructs must fail closed (never silently swallow trailing tags to EOF)
      for (const unclosed of [
        '<!-- unclosed comment',
        '<script>const x = 1;',
        '<style>body { color: red; }',
        '<title>unclosed title',
      ]) {
        fs.writeFileSync(htmlPath, baseHtml.replace('</body>', `    ${unclosed}\n  </body>`), 'utf8');
        const res = verifyBuildOutput(tmpDir);
        expect(res.ok, `Expected failure for unclosed construct: ${unclosed}`).toBe(false);
        expect(res.errors.some((e) => /unclosed/i.test(e))).toBe(true);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles readdirSync/readFileSync I/O failures without crashing and validates non-dir/missing outDir (Finding #4)', () => {
    const tmpDir = makeTempDir('nightcodex-verify-io-');
    try {
      writeValidFixture(tmpDir);

      // Non-existent outDir & file outDir
      const missingDirRes = verifyBuildOutput(path.join(tmpDir, 'nonexistent-out'));
      expect(missingDirRes.ok).toBe(false);
      expect(missingDirRes.errors.some((e) => /does not exist/i.test(e))).toBe(true);

      const fileOut = path.join(tmpDir, 'not-a-dir.txt');
      fs.writeFileSync(fileOut, 'x', 'utf8');
      const fileOutRes = verifyBuildOutput(fileOut);
      expect(fileOutRes.ok).toBe(false);
      expect(fileOutRes.errors.some((e) => /not a regular directory/i.test(e))).toBe(true);

      // Simulated EACCES from readdirSync must return { ok: false, errors } rather than throwing
      const readdirSpy = vi.spyOn(fs, 'readdirSync').mockImplementationOnce(() => {
        const err = new Error('permission denied') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      });
      try {
        const res = verifyBuildOutput(tmpDir);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => /permission denied/i.test(e))).toBe(true);
      } finally {
        readdirSpy.mockRestore();
      }

      // Simulated openSync/read failure on existing index.html must not misreport as Missing required file
      const realOpenSync = fs.openSync.bind(fs);
      const openSpy = vi.spyOn(fs, 'openSync').mockImplementation(((
        filePath: fs.PathLike,
        flags: fs.OpenMode,
        mode?: fs.Mode | null,
      ) => {
        if (typeof filePath === 'string' && filePath.endsWith('index.html')) {
          const err = new Error('EACCES read blocked') as NodeJS.ErrnoException;
          err.code = 'EACCES';
          throw err;
        }
        return realOpenSync(filePath, flags, mode as never);
      }) as typeof fs.openSync);
      try {
        const res = verifyBuildOutput(tmpDir);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => /EACCES read blocked/i.test(e))).toBe(true);
        expect(res.errors.some((e) => /Missing required file: index\.html/i.test(e))).toBe(false);
      } finally {
        openSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('detects asset filename case mismatches even on case-insensitive filesystems like Windows (Finding #10)', () => {
    const tmpDir = makeTempDir('nightcodex-verify-case-');
    try {
      writeValidFixture(tmpDir);
      fs.writeFileSync(path.join(tmpDir, 'assets', 'chunk-abc.js'), 'export const x = 1;\n', 'utf8');
      const manifestPath = path.join(tmpDir, '.vite', 'manifest.json');
      fs.writeFileSync(
        manifestPath,
        `${JSON.stringify(
          {
            'index.html': {
              file: 'assets/app-1234abcd.js',
              isEntry: true,
              css: ['assets/app-1234abcd.css'],
              imports: ['_chunk-abc.js'],
            },
            '_chunk-abc.js': {
              file: 'assets/CHUNK-ABC.js',
            },
          },
          null,
          2,
        )}\n`,
        'utf8',
      );

      const res = verifyBuildOutput(tmpDir);
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => /case|does not exist/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces exact-case, symlink containment on required files and HTML5 ASCII whitespace on <link rel> (R6 Findings #1-#2)', () => {
    const tmpDir = makeTempDir('nightcodex-verify-r6-');
    const outsideVite = makeTempDir('nightcodex-verify-r6-outside-');
    try {
      // R6 #1a: Case-mismatched index.html, .vite/manifest.json, .vite/license.md
      for (const [relFrom, relTo] of [
        ['index.html', 'INDEX.HTML'],
        [path.join('.vite', 'manifest.json'), path.join('.vite', 'MANIFEST.JSON')],
        [path.join('.vite', 'license.md'), path.join('.vite', 'LICENSE.md')],
      ] as const) {
        const caseDir = path.join(tmpDir, `case-${relTo.replace(/[^a-zA-Z0-9]/g, '_')}`);
        writeValidFixture(caseDir);
        const origPath = path.join(caseDir, relFrom);
        const pivotPath = `${origPath}.pivot`;
        const renamedPath = path.join(caseDir, relTo);
        fs.renameSync(origPath, pivotPath);
        fs.renameSync(pivotPath, renamedPath);

        const res = verifyBuildOutput(caseDir);
        expect(res.ok, `Expected failure for renamed ${relTo}`).toBe(false);
        expect(res.errors.some((e) => /case mismatch|missing required file/i.test(e))).toBe(true);
      }

      // R6 #1b: Symlinked .vite directory escaping outDir must be rejected before reading
      const escapeDir = path.join(tmpDir, 'escape-vite');
      writeValidFixture(escapeDir);
      fs.copyFileSync(
        path.join(escapeDir, '.vite', 'manifest.json'),
        path.join(outsideVite, 'manifest.json'),
      );
      fs.copyFileSync(
        path.join(escapeDir, '.vite', 'license.md'),
        path.join(outsideVite, 'license.md'),
      );
      fs.rmSync(path.join(escapeDir, '.vite'), { recursive: true, force: true });
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(outsideVite, path.join(escapeDir, '.vite'), linkType);

      const escapeRes = verifyBuildOutput(escapeDir);
      expect(escapeRes.ok).toBe(false);
      expect(escapeRes.errors.some((e) => /escapes output directory/i.test(e))).toBe(true);

      // R6 #2: <link rel> must split strictly on HTML5 ASCII whitespace (not Unicode \u00A0)
      const relWsDir = path.join(tmpDir, 'rel-unicode-ws');
      writeValidFixture(relWsDir);
      const htmlPath = path.join(relWsDir, 'index.html');
      const baseHtml = fs.readFileSync(htmlPath, 'utf8');

      fs.writeFileSync(
        htmlPath,
        baseHtml.replace('rel="stylesheet"', 'rel="stylesheet\u00A0"'),
        'utf8',
      );
      const sheetNbspRes = verifyBuildOutput(relWsDir);
      expect(sheetNbspRes.ok).toBe(false);
      expect(sheetNbspRes.errors.some((e) => /stylesheet/i.test(e))).toBe(true);

      fs.writeFileSync(
        htmlPath,
        baseHtml.replace(
          '</head>',
          '    <link rel="icon\u00A0" href="data:text/html,evil" />\n  </head>',
        ),
        'utf8',
      );
      const iconNbspRes = verifyBuildOutput(relWsDir);
      expect(iconNbspRes.ok).toBe(false);
      expect(iconNbspRes.errors.some((e) => /must not use a data: URI/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(outsideVite, { recursive: true, force: true });
    }
  });

  it('enforces forward parity on transitive split-chunk css[] and rejects HTML character references in <link rel> (R2 P2 #1-#2)', () => {
    const tmpDir = makeTempDir('nightcodex-verify-r2-p2-');
    try {
      // R2 P2 #1: Statically imported split chunk declaring css[] not referenced in index.html must fail
      const splitCssDir = path.join(tmpDir, 'split-css');
      writeValidFixture(splitCssDir);
      fs.writeFileSync(
        path.join(splitCssDir, 'assets', 'split-chunk.js'),
        'export const split = 1;\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(splitCssDir, 'assets', 'split-style.css'),
        '.split { color: #ede6d6; }\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(splitCssDir, '.vite', 'manifest.json'),
        `${JSON.stringify(
          {
            'index.html': {
              file: 'assets/app-1234abcd.js',
              isEntry: true,
              css: ['assets/app-1234abcd.css'],
              imports: ['_split-chunk.js'],
            },
            '_split-chunk.js': {
              file: 'assets/split-chunk.js',
              css: ['assets/split-style.css'],
            },
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
      const splitCssRes = verifyBuildOutput(splitCssDir);
      expect(splitCssRes.ok).toBe(false);
      expect(splitCssRes.errors.some((e) => /split-style\.css/.test(e))).toBe(true);

      // Depth-2 transitive static import css[] missing from index.html must also fail; adding it passes
      const depth2Dir = path.join(tmpDir, 'split-css-depth2');
      writeValidFixture(depth2Dir);
      fs.writeFileSync(path.join(depth2Dir, 'assets', 'mid-chunk.js'), 'export const m = 1;\n', 'utf8');
      fs.writeFileSync(path.join(depth2Dir, 'assets', 'leaf-chunk.js'), 'export const l = 1;\n', 'utf8');
      fs.writeFileSync(
        path.join(depth2Dir, 'assets', 'leaf-style.css'),
        '.leaf { color: #ede6d6; }\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(depth2Dir, '.vite', 'manifest.json'),
        `${JSON.stringify(
          {
            'index.html': {
              file: 'assets/app-1234abcd.js',
              isEntry: true,
              css: ['assets/app-1234abcd.css'],
              imports: ['_mid-chunk.js'],
            },
            '_mid-chunk.js': {
              file: 'assets/mid-chunk.js',
              imports: ['_leaf-chunk.js'],
            },
            '_leaf-chunk.js': {
              file: 'assets/leaf-chunk.js',
              css: ['assets/leaf-style.css'],
            },
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
      const depth2MissingRes = verifyBuildOutput(depth2Dir);
      expect(depth2MissingRes.ok).toBe(false);
      expect(depth2MissingRes.errors.some((e) => /leaf-style\.css/.test(e))).toBe(true);

      const depth2HtmlPath = path.join(depth2Dir, 'index.html');
      fs.writeFileSync(
        depth2HtmlPath,
        fs
          .readFileSync(depth2HtmlPath, 'utf8')
          .replace('</head>', '    <link rel="stylesheet" href="./assets/leaf-style.css" />\n  </head>'),
        'utf8',
      );
      const depth2OkRes = verifyBuildOutput(depth2Dir);
      expect(depth2OkRes.ok, depth2OkRes.errors.join('\n')).toBe(true);

      // R2 P2 #2: HTML character references in <link rel> must fail closed (preventing bypass of duplicate/manifest parity)
      const entityRelDir = path.join(tmpDir, 'entity-rel');
      writeValidFixture(entityRelDir);
      fs.writeFileSync(
        path.join(entityRelDir, 'assets', 'rogue.css'),
        '.rogue { color: #ede6d6; }\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(entityRelDir, 'assets', 'rogue.js'),
        'export const rogue = 1;\n',
        'utf8',
      );
      const entityHtmlPath = path.join(entityRelDir, 'index.html');
      const baseHtml = fs.readFileSync(entityHtmlPath, 'utf8');

      for (const badLink of [
        '<link rel="&#x73;tylesheet" href="./assets/rogue.css" />',
        '<link rel="&#109;odulepreload" href="./assets/rogue.js" />',
      ]) {
        fs.writeFileSync(
          entityHtmlPath,
          baseHtml.replace('</head>', `    ${badLink}\n  </head>`),
          'utf8',
        );
        const entityRes = verifyBuildOutput(entityRelDir);
        expect(entityRes.ok, `Expected failure for ${badLink}`).toBe(false);
        expect(entityRes.errors.some((e) => /character reference/i.test(e))).toBe(true);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('buildArtifactManifest metadata validation', () => {
  it('throws clean Invalid package.json metadata error when dependencies is null or fields are whitespace-only (Finding #9)', () => {
    const fakeRepo = makeTempDir('nightcodex-fake-repo-');
    const outDir = path.join(fakeRepo, 'dist');
    try {
      writeValidFixture(outDir);
      const verification = verifyBuildOutput(outDir);
      expect(verification.ok).toBe(true);

      fs.writeFileSync(
        path.join(fakeRepo, 'package.json'),
        JSON.stringify({ name: 'nightcodex', version: '0.1.0', dependencies: null }),
        'utf8',
      );
      expect(() => buildArtifactManifest(fakeRepo, outDir, verification, './')).toThrow(
        /Invalid package\.json metadata/i,
      );

      // Whitespace-only name must be rejected
      fs.writeFileSync(
        path.join(fakeRepo, 'package.json'),
        JSON.stringify({ name: '   ', version: '0.1.0', dependencies: { phaser: '3.90.0' } }),
        'utf8',
      );
      expect(() => buildArtifactManifest(fakeRepo, outDir, verification, './')).toThrow(
        /Invalid package\.json metadata/i,
      );

      // Corrupt package.json JSON must throw contextual metadata error
      fs.writeFileSync(path.join(fakeRepo, 'package.json'), '{ bad json', 'utf8');
      expect(() => buildArtifactManifest(fakeRepo, outDir, verification, './')).toThrow(
        /Invalid package\.json metadata/i,
      );

      // Holistic P1: Valid isolated repoRoot without local node_modules/vite must resolve tool's installed Vite
      fs.writeFileSync(
        path.join(fakeRepo, 'package.json'),
        JSON.stringify({ name: 'isolated-demo', version: '1.2.3', dependencies: { phaser: '3.90.0' } }),
        'utf8',
      );
      const isolatedManifest = buildArtifactManifest(fakeRepo, outDir, verification, './');
      expect(isolatedManifest.packageName).toBe('isolated-demo');
      expect(isolatedManifest.packageVersion).toBe('1.2.3');
      expect(isolatedManifest.viteVersion).toMatch(/^\d+\.\d+\.\d+/);
    } finally {
      fs.rmSync(fakeRepo, { recursive: true, force: true });
    }
  });

  it('computes decimal kB, artifact kinds, totals, aggregateSha256, and skips pre-existing build-manifest.json (Finding #8)', () => {
    expect(bytesToDecimalKb(1000)).toBe(1);
    expect(bytesToDecimalKb(1024)).toBe(1.02);
    expect(classifyArtifactKind('index.html')).toBe('html');
    expect(classifyArtifactKind('assets/app.js')).toBe('js');
    expect(classifyArtifactKind('assets/app.css')).toBe('css');
    expect(classifyArtifactKind('.vite/manifest.json')).toBe('manifest');
    expect(classifyArtifactKind('.vite/license.md')).toBe('license');
    expect(classifyArtifactKind('assets/icon.svg')).toBe('other');

    const tmpOut = makeTempDir('nightcodex-manifest-math-');
    try {
      writeValidFixture(tmpOut);
      // Pre-existing build-manifest.json must be excluded from files[]
      fs.writeFileSync(path.join(tmpOut, 'build-manifest.json'), '{"stale":true}\n', 'utf8');
      const verification = verifyBuildOutput(tmpOut);
      expect(verification.ok).toBe(true);

      const manifest = buildArtifactManifest(REPO_ROOT, tmpOut, verification, './');
      expect(manifest.schemaVersion).toBe(1);
      expect(manifest.base).toBe('./');
      expect(manifest.packageName).toBe('nightcodex');
      expect(manifest.phaserVersion).toBe('3.90.0');
      expect(manifest.files.some((f) => f.path === 'build-manifest.json')).toBe(false);
      expect(manifest.totals.fileCount).toBe(manifest.files.length);

      const sumRaw = manifest.files.reduce((acc, f) => acc + f.rawBytes, 0);
      const sumGzip = manifest.files.reduce((acc, f) => acc + f.gzipBytes, 0);
      expect(manifest.totals.rawBytes).toBe(sumRaw);
      expect(manifest.totals.decimalKb).toBe(bytesToDecimalKb(sumRaw));
      expect(manifest.totals.gzipBytes).toBe(sumGzip);
      expect(manifest.totals.gzipDecimalKb).toBe(bytesToDecimalKb(sumGzip));

      const expectedHash = crypto.createHash('sha256');
      for (const f of manifest.files) {
        expectedHash.update(`${f.path}\0${f.rawBytes}\0${f.sha256}\n`, 'utf8');
      }
      expect(manifest.aggregateSha256).toBe(expectedHash.digest('hex'));
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});

describe('runSingleCleanBuild preflight & lazy Vite loading (Findings #5 & #7)', () => {
  it('preserves existing outDir when vite.config.ts is missing or package.json is corrupt (Finding #5)', async () => {
    const fakeRepo = makeTempDir('nightcodex-preflight-preserve-');
    const distDir = path.join(fakeRepo, 'dist');
    try {
      fs.mkdirSync(distDir, { recursive: true });
      const sentinel = path.join(distDir, 'keep.txt');
      fs.writeFileSync(sentinel, 'previous-good-build\n', 'utf8');

      await expect(runSingleCleanBuild(fakeRepo, distDir)).rejects.toThrow(/vite\.config\.ts/i);
      expect(fs.existsSync(sentinel)).toBe(true);

      // Even when vite.config.ts exists, corrupt package.json must fail BEFORE wiping outDir
      fs.writeFileSync(
        path.join(fakeRepo, 'vite.config.ts'),
        'export default { base: "./" };\n',
        'utf8',
      );
      fs.writeFileSync(path.join(fakeRepo, 'package.json'), '{ invalid json', 'utf8');
      await expect(runSingleCleanBuild(fakeRepo, distDir)).rejects.toThrow(
        /Invalid package\.json metadata/i,
      );
      expect(fs.existsSync(sentinel)).toBe(true);
    } finally {
      fs.rmSync(fakeRepo, { recursive: true, force: true });
    }
  });

  it('lazy-loads vite instead of eagerly importing it at module top level (Finding #7 & Holistic P2)', () => {
    const buildSrc = fs.readFileSync(path.join(REPO_ROOT, 'tools', 'release', 'build.ts'), 'utf8');
    // Catch single-line, multi-line, and side-effect eager imports of 'vite' as well as require('vite')
    expect(buildSrc).not.toMatch(/^\s*import\s+(?!type\b)(?:[^;]*?\bfrom\s+)?['"]vite['"]/m);
    expect(buildSrc).not.toMatch(/\brequire\(\s*['"]vite['"]\s*\)/);
  });

  it('evicts rejected promises from createRetryableSingletonLoader so transient failures can retry (Holistic P2)', async () => {
    let calls = 0;
    const load = createRetryableSingletonLoader<string>(async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error('transient import failure');
      }
      return 'vite-runtime-ok';
    });

    await expect(load()).rejects.toThrow(/transient import failure/);
    expect(await load()).toBe('vite-runtime-ok');
    expect(await load()).toBe('vite-runtime-ok');
    expect(calls).toBe(2);
  });
});

describe('compareBuildPasses', () => {
  it('reports exact file, aggregate, and manifest hash mismatches', () => {
    const baseFile = {
      path: 'assets/app.js',
      kind: 'js' as const,
      rawBytes: 100,
      decimalKb: 0.1,
      gzipBytes: 60,
      gzipDecimalKb: 0.06,
      sha256: 'a'.repeat(64),
    };

    const baseManifest: BuildManifest = {
      schemaVersion: 1,
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      base: './',
      phaserVersion: '3.90.0',
      viteVersion: '8.4.0',
      entry: {
        html: 'index.html',
        scripts: ['./assets/app.js'],
        stylesheets: ['./assets/app.css'],
      },
      totals: {
        fileCount: 1,
        rawBytes: 100,
        decimalKb: 0.1,
        gzipBytes: 60,
        gzipDecimalKb: 0.06,
        jsRawBytes: 100,
        jsGzipBytes: 60,
        cssRawBytes: 0,
        cssGzipBytes: 0,
        htmlRawBytes: 0,
        htmlGzipBytes: 0,
      },
      files: [baseFile],
      aggregateSha256: 'b'.repeat(64),
    };

    const pass1: ReleaseBuildPassResult = {
      durationMs: 120,
      manifest: baseManifest,
      manifestSha256: 'c'.repeat(64),
    };

    const pass2Changed: ReleaseBuildPassResult = {
      durationMs: 115,
      manifest: {
        ...baseManifest,
        files: [
          {
            ...baseFile,
            rawBytes: 104,
            sha256: 'd'.repeat(64),
          },
        ],
        aggregateSha256: 'e'.repeat(64),
      },
      manifestSha256: 'f'.repeat(64),
    };

    expect(compareBuildPasses(pass1, { ...pass1, durationMs: 999 })).toEqual([]);
    const diffs = compareBuildPasses(pass1, pass2Changed);
    expect(diffs.some((d) => /Byte size mismatch/.test(d))).toBe(true);
    expect(diffs.some((d) => /SHA-256 mismatch for assets\/app\.js/.test(d))).toBe(true);
    expect(diffs.some((d) => /aggregateSha256 mismatch/.test(d))).toBe(true);
    expect(diffs.some((d) => /build-manifest\.json SHA-256 mismatch/.test(d))).toBe(true);

    // Non-file metadata, entry, totals, gzipBytes, kind, pass-only files, and file order diffs (Finding #6)
    const pass2MetaDrift: ReleaseBuildPassResult = {
      ...pass1,
      manifest: {
        ...baseManifest,
        base: '/sub/',
        packageVersion: '0.2.0',
        entry: {
          html: 'index.html',
          scripts: ['./assets/other.js'],
          stylesheets: ['./assets/app.css'],
        },
        totals: {
          ...baseManifest.totals,
          gzipBytes: 61,
        },
        files: [
          {
            ...baseFile,
            kind: 'other',
            gzipBytes: 61,
          },
        ],
      },
    };
    const metaDiffs = compareBuildPasses(pass1, pass2MetaDrift);
    expect(metaDiffs.some((d) => /\bbase\b/i.test(d))).toBe(true);
    expect(metaDiffs.some((d) => /packageVersion/i.test(d))).toBe(true);
    expect(metaDiffs.some((d) => /entry\.scripts/i.test(d))).toBe(true);
    expect(metaDiffs.some((d) => /totals\.gzipBytes/i.test(d))).toBe(true);
    expect(metaDiffs.some((d) => /gzipBytes mismatch/i.test(d))).toBe(true);
    expect(metaDiffs.some((d) => /kind mismatch/i.test(d))).toBe(true);

    const fileB = { ...baseFile, path: 'assets/b.js' };
    const passWithOrder1: ReleaseBuildPassResult = {
      ...pass1,
      manifest: { ...baseManifest, files: [baseFile, fileB] },
    };
    const passWithOrder2: ReleaseBuildPassResult = {
      ...pass1,
      manifest: { ...baseManifest, files: [fileB, baseFile] },
    };
    const orderDiffs = compareBuildPasses(passWithOrder1, passWithOrder2);
    expect(orderDiffs.some((d) => /order/i.test(d))).toBe(true);

    const passOnlyDiffs = compareBuildPasses(passWithOrder1, {
      ...pass1,
      manifest: { ...baseManifest, files: [baseFile, { ...baseFile, path: 'assets/c.js' }] },
    });
    expect(passOnlyDiffs.some((d) => /present only in pass 1: assets\/b\.js/.test(d))).toBe(true);
    expect(passOnlyDiffs.some((d) => /present only in pass 2: assets\/c\.js/.test(d))).toBe(true);

    const dupEntryDiffs = compareBuildPasses(pass1, {
      ...pass1,
      manifest: { ...baseManifest, files: [baseFile, baseFile] },
    });
    expect(dupEntryDiffs.some((d) => /Duplicate file entry in pass 2/i.test(d))).toBe(true);

    // formatHumanReport coverage across unverified / verified / failed modes (Finding #8)
    const unverifiedText = formatHumanReport({
      ok: true,
      outDir: '/tmp/dist',
      reproducibleVerified: false,
      reproducible: null,
      pass1,
      pass2: null,
      diffSummary: [],
    });
    expect(unverifiedText).toContain('NOT VERIFIED');
    expect(unverifiedText).toContain('assets/app.js');

    const verifiedText = formatHumanReport({
      ok: true,
      outDir: '/tmp/dist',
      reproducibleVerified: true,
      reproducible: true,
      pass1,
      pass2: pass1,
      diffSummary: [],
    });
    expect(verifiedText).toContain('VERIFIED');
    expect(verifiedText).toContain('pass2=');

    const failedText = formatHumanReport({
      ok: false,
      outDir: '/tmp/dist',
      reproducibleVerified: true,
      reproducible: false,
      pass1,
      pass2: pass2Changed,
      diffSummary: diffs,
    });
    expect(failedText).toContain('FAILED');
    expect(failedText).toContain('SHA-256 mismatch');

    // Commit 3B R1 #5: formatHumanReport budget PASS / FAILED rendering (report.budgets & pass1.budgets fallback)
    const budgetPassText = formatHumanReport({
      ok: true,
      outDir: '/tmp/dist',
      reproducibleVerified: false,
      reproducible: null,
      pass1: {
        ...pass1,
        budgets: { ok: true, evaluatedChunkCount: 12, violations: [] },
      },
      pass2: null,
      diffSummary: [],
    });
    expect(budgetPassText).toContain('Budgets          : PASS (12 JS chunks + JS/CSS totals within ceilings)');

    const budgetFailText = formatHumanReport({
      ok: false,
      outDir: '/tmp/dist',
      reproducibleVerified: false,
      reproducible: null,
      pass1,
      pass2: null,
      diffSummary: [],
      budgets: {
        ok: false,
        evaluatedChunkCount: 12,
        violations: [
          {
            scope: 'chunk',
            target: 'audio-synth',
            metric: 'rawBytes',
            actual: 150_000,
            limit: 120_000,
            message: 'JS chunk "audio-synth" raw size exceeds ceiling.',
          },
        ],
      },
    });
    expect(budgetFailText).toContain('Budgets          : FAILED (1 violation(s))');
    expect(budgetFailText).toContain('JS chunk "audio-synth" raw size exceeds ceiling.');
  });
});

describe('Node v26 strip-only release build CLI (end-to-end)', () => {
  it(
    'runs two clean builds via --verify-reproducible --json and emits 100% deterministic artifacts and manifest',
    () => {
      const tmpOutDir = makeTempDir('nightcodex-e2e-release-');

      try {
        const proc = spawnSync(
          process.execPath,
          [
            '--import',
            './tools/balance/ts-loader.mjs',
            'tools/release/build.ts',
            '--out-dir',
            tmpOutDir,
            '--verify-reproducible',
            '--json',
          ],
          {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            timeout: 30_000,
          },
        );

      expect(proc.error).toBeUndefined();
      expect(proc.status).toBe(0);
      expect(stripNodeExperimentalWarnings(proc.stderr)).toBe('');

      const report = JSON.parse(proc.stdout) as ReleaseBuildReport;
      expect(report.ok).toBe(true);
      expect(report.reproducibleVerified).toBe(true);
      expect(report.reproducible).toBe(true);
      expect(report.diffSummary).toEqual([]);
      expect(report.pass2).not.toBeNull();

      expect(report.pass1.durationMs).toBeGreaterThan(0);
      expect(report.pass2?.durationMs).toBeGreaterThan(0);
      expect(report.pass1.manifest.aggregateSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(report.pass1.manifest.aggregateSha256).toBe(report.pass2?.manifest.aggregateSha256);
      expect(report.pass1.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(report.pass1.manifestSha256).toBe(report.pass2?.manifestSha256);

      // Verify build-manifest.json on disk matches pass2 manifest verbatim and has zero volatile fields.
      const diskManifestPath = path.join(tmpOutDir, 'build-manifest.json');
      expect(fs.existsSync(diskManifestPath)).toBe(true);
      const diskManifestRaw = fs.readFileSync(diskManifestPath, 'utf8');
      expect(diskManifestRaw.includes('\r')).toBe(false);
      expect(diskManifestRaw.endsWith('\n')).toBe(true);

      const diskManifest = JSON.parse(diskManifestRaw) as BuildManifest;
      expect(diskManifest).toEqual(report.pass2?.manifest);
      expect(diskManifest.schemaVersion).toBe(1);
      expect(diskManifest.packageName).toBe('nightcodex');
      expect(diskManifest.packageVersion).toBe('0.1.0');
      expect(diskManifest.base).toBe('./');
      expect(diskManifest.phaserVersion).toBe('3.90.0');
      expect(diskManifest.viteVersion).toMatch(/^\d+\.\d+\.\d+/);
      expect(diskManifest.entry.html).toBe('index.html');
      expect(diskManifest.entry.scripts.length).toBeGreaterThanOrEqual(1);
      expect(diskManifest.entry.stylesheets.length).toBeGreaterThanOrEqual(1);
      expect(diskManifest.totals.fileCount).toBe(diskManifest.files.length);
      expect(diskManifest.totals.rawBytes).toBe(
        diskManifest.files.reduce((sum, f) => sum + f.rawBytes, 0),
      );
      expect(diskManifest.totals.gzipBytes).toBe(
        diskManifest.files.reduce((sum, f) => sum + f.gzipBytes, 0),
      );

      const volatileKeys = [
        'timestamp',
        'builtAt',
        'createdAt',
        'durationMs',
        'outDir',
        'cwd',
        'hostname',
      ];
      for (const key of volatileKeys) {
        expect(Object.prototype.hasOwnProperty.call(diskManifest, key)).toBe(false);
      }
      expect(diskManifestRaw).not.toContain(tmpOutDir);

      // Check sorted POSIX paths, zero backslashes, valid SHA-256, and matching disk sizes.
      const paths = diskManifest.files.map((f) => f.path);
      expect(paths).toEqual([...paths].sort(compareAscii));
      expect(paths.length).toBeGreaterThanOrEqual(15);
      expect(report.budgets?.ok).toBe(true);
      expect(report.budgets?.violations).toEqual([]);

      // R2 P2 #3: Prove build:release genuinely honors vite.config.ts command === 'build'
      // (11 expected split JS chunks, <= 550,000 B ceiling, and stripped Phaser subsystems)
      const expectedJsPrefixes = [
        'assets/index-',
        'assets/vendor-phaser-',
        'assets/data-codex-',
        'assets/sim-core-',
        'assets/save-meta-',
        'assets/audio-synth-',
        'assets/render-world-',
        'assets/render-fx-',
        'assets/ui-adapters-',
        'assets/ui-hud-',
        'assets/scenes-explore-',
      ];
      for (const prefix of expectedJsPrefixes) {
        expect(
          paths.some((p) => p.startsWith(prefix) && p.endsWith('.js')),
          `build:release output missing expected JS chunk "${prefix}*.js" in [${paths.join(', ')}]`,
        ).toBe(true);
      }

      const vendorPhaserEntry = diskManifest.files.find(
        (f) => f.kind === 'js' && f.path.startsWith('assets/vendor-phaser-'),
      );
      expect(vendorPhaserEntry).toBeDefined();
      expect(vendorPhaserEntry!.rawBytes).toBeLessThanOrEqual(420_000);
      expect(vendorPhaserEntry!.gzipBytes).toBeLessThanOrEqual(120_000);
      const vendorCode = fs.readFileSync(
        path.join(tmpOutDir, ...(vendorPhaserEntry?.path.split('/') ?? [])),
        'utf8',
      );
      expect(vendorCode).not.toMatch(
        /WebGLRenderer|WebAudioSoundManager|FacebookInstantGamesPlugin|GamepadPlugin|KeyboardPlugin|LoaderPlugin|getTweensOf|delayedCall|requestVideoFrameCallback/,
      );
      expect(vendorCode).not.toMatch(
        /\.register\(['"`](?:TweenManager|DataManagerPlugin|Loader|Clock|LightsPlugin|KeyboardPlugin|GamepadPlugin)['"`]/,
      );

      for (const entry of diskManifest.files) {
        expect(entry.path.includes('\\')).toBe(false);
        expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(entry.rawBytes).toBeGreaterThan(0);
        expect(entry.gzipBytes).toBeGreaterThan(0);
        if (entry.kind === 'js') {
          expect(entry.rawBytes).toBeLessThanOrEqual(550_000);
        }
        const absFile = path.join(tmpOutDir, ...entry.path.split('/'));
        expect(fs.existsSync(absFile)).toBe(true);
        expect(fs.statSync(absFile).size).toBe(entry.rawBytes);
      }
    } finally {
      fs.rmSync(tmpOutDir, { recursive: true, force: true });
    }
  }, 35_000);

  it('exits 0 for --help and exits non-zero on unknown flag or protected --out-dir without touching src/', () => {
    const helpProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/build.ts', '--help'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 10_000,
      },
    );
    expect(helpProc.error).toBeUndefined();
    expect(helpProc.status).toBe(0);
    expect(helpProc.stdout).toContain('--verify-reproducible');

    const badFlagProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/build.ts', '--unknown-flag'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 10_000,
      },
    );
    expect(badFlagProc.error).toBeUndefined();
    expect(badFlagProc.status).toBe(1);
    expect(badFlagProc.stderr).toMatch(/Unknown CLI flag/i);

    const srcBefore = fs.readdirSync(path.join(REPO_ROOT, 'src')).sort(compareAscii);
    const protectedDirProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/build.ts', '--out-dir', 'src'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 10_000,
      },
    );
    expect(protectedDirProc.error).toBeUndefined();
    expect(protectedDirProc.status).toBe(1);
    expect(protectedDirProc.stderr).toMatch(/Refusing unsafe outDir/i);

    const srcAfter = fs.readdirSync(path.join(REPO_ROOT, 'src')).sort(compareAscii);
    expect(srcAfter).toEqual(srcBefore);
  });

  it('supports single-pass programmatic runReleaseBuild without verifyReproducible (Finding #8)', async () => {
    const tmpOutDir = makeTempDir('nightcodex-single-pass-');
    try {
      const report = await runReleaseBuild(
        {
          outDir: tmpOutDir,
          verifyReproducible: false,
          json: false,
          help: false,
        },
        REPO_ROOT,
      );
      expect(report.ok).toBe(true);
      expect(report.reproducibleVerified).toBe(false);
      expect(report.reproducible).toBeNull();
      expect(report.pass2).toBeNull();
      expect(report.diffSummary).toEqual([]);
      expect(report.budgets?.ok).toBe(true);
      expect(fs.existsSync(path.join(tmpOutDir, 'build-manifest.json'))).toBe(true);
    } finally {
      fs.rmSync(tmpOutDir, { recursive: true, force: true });
    }
  }, 35_000);
});

describe('Round 2B size budget evaluation (extractChunkNameFromPath & evaluateBuildBudgets)', () => {
  function makeSyntheticSplitManifest(): BuildManifest {
    const files = [
      { path: 'assets/index-CGoYj3c_.js', kind: 'js' as const, rawBytes: 1_500, gzipBytes: 820 },
      { path: 'assets/rolldown-runtime-Dl_DZoUm.js', kind: 'js' as const, rawBytes: 600, gzipBytes: 360 },
      { path: 'assets/vendor-phaser-Cum6xjuD.js', kind: 'js' as const, rawBytes: 358_200, gzipBytes: 96_200 },
      { path: 'assets/data-codex-Dp7J5yro.js', kind: 'js' as const, rawBytes: 359_400, gzipBytes: 83_700 },
      { path: 'assets/sim-core-DT7whDen.js', kind: 'js' as const, rawBytes: 360_700, gzipBytes: 97_600 },
      { path: 'assets/save-meta-TEpcts7O.js', kind: 'js' as const, rawBytes: 169_000, gzipBytes: 46_000 },
      { path: 'assets/audio-synth-BxA1JYfE.js', kind: 'js' as const, rawBytes: 82_800, gzipBytes: 21_100 },
      { path: 'assets/render-world-DFlKkEaw.js', kind: 'js' as const, rawBytes: 220_500, gzipBytes: 58_400 },
      { path: 'assets/render-fx-DOaxAbbs.js', kind: 'js' as const, rawBytes: 284_800, gzipBytes: 77_600 },
      { path: 'assets/ui-adapters-CL7MxBNJ.js', kind: 'js' as const, rawBytes: 261_800, gzipBytes: 78_800 },
      { path: 'assets/ui-hud-D_unqI29.js', kind: 'js' as const, rawBytes: 261_300, gzipBytes: 76_800 },
      { path: 'assets/scenes-explore-B8gVr5i3.js', kind: 'js' as const, rawBytes: 304_700, gzipBytes: 76_200 },
      { path: 'assets/index-C4b0p_wy.css', kind: 'css' as const, rawBytes: 201_000, gzipBytes: 26_200 },
      { path: 'index.html', kind: 'html' as const, rawBytes: 2_100, gzipBytes: 920 },
    ].map((f) => ({
      ...f,
      decimalKb: bytesToDecimalKb(f.rawBytes),
      gzipDecimalKb: bytesToDecimalKb(f.gzipBytes),
      sha256: 'a'.repeat(64),
    }));

    const jsRawBytes = files.filter((f) => f.kind === 'js').reduce((s, f) => s + f.rawBytes, 0);
    const jsGzipBytes = files.filter((f) => f.kind === 'js').reduce((s, f) => s + f.gzipBytes, 0);
    const cssRawBytes = files.filter((f) => f.kind === 'css').reduce((s, f) => s + f.rawBytes, 0);
    const cssGzipBytes = files.filter((f) => f.kind === 'css').reduce((s, f) => s + f.gzipBytes, 0);
    const htmlRawBytes = files.filter((f) => f.kind === 'html').reduce((s, f) => s + f.rawBytes, 0);
    const htmlGzipBytes = files.filter((f) => f.kind === 'html').reduce((s, f) => s + f.gzipBytes, 0);
    const rawBytes = jsRawBytes + cssRawBytes + htmlRawBytes;
    const gzipBytes = jsGzipBytes + cssGzipBytes + htmlGzipBytes;

    return {
      schemaVersion: 1,
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      base: './',
      phaserVersion: '3.90.0',
      viteVersion: '8.4.0',
      entry: {
        html: 'index.html',
        scripts: ['./assets/index-CGoYj3c_.js'],
        stylesheets: ['./assets/index-C4b0p_wy.css'],
      },
      totals: {
        fileCount: files.length,
        rawBytes,
        decimalKb: bytesToDecimalKb(rawBytes),
        gzipBytes,
        gzipDecimalKb: bytesToDecimalKb(gzipBytes),
        jsRawBytes,
        jsGzipBytes,
        cssRawBytes,
        cssGzipBytes,
        htmlRawBytes,
        htmlGzipBytes,
      },
      files,
      aggregateSha256: 'b'.repeat(64),
    };
  }

  it('extracts logical chunk names accurately including 8-char hashes containing hyphens, unhashed/short-hashed hyphenated names, and .mjs/.cjs/.JS extensions', () => {
    expect(extractChunkNameFromPath('assets/vendor-phaser-Cum6xjuD.js')).toBe('vendor-phaser');
    expect(extractChunkNameFromPath('./assets/ui-hud-ab-cd123.js')).toBe('ui-hud');
    expect(extractChunkNameFromPath('assets/rolldown-runtime-Dl_DZoUm.js')).toBe('rolldown-runtime');
    expect(extractChunkNameFromPath('assets/index-CGoYj3c_.js')).toBe('index');
    expect(extractChunkNameFromPath('assets/app.js')).toBe('app');
    // Commit 3B R1 #4 + Core Audit P1 #2: unhashed & realistic short-hashed hyphenated chunk names
    expect(extractChunkNameFromPath('assets/vendor-phaser.js')).toBe('vendor-phaser');
    expect(extractChunkNameFromPath('assets/sim-core.js')).toBe('sim-core');
    expect(extractChunkNameFromPath('assets/ui-adapters.js')).toBe('ui-adapters');
    expect(extractChunkNameFromPath('assets/sim-core-123.js')).toBe('sim-core');
    expect(extractChunkNameFromPath('assets/sim-core-v123.js')).toBe('sim-core');
    expect(extractChunkNameFromPath('assets/ui-hud-a1b2c3.js')).toBe('ui-hud');
    expect(extractChunkNameFromPath('assets/render-fx-12345.js')).toBe('render-fx');
    expect(extractChunkNameFromPath('assets/my-custom-chunk.js')).toBe('my-custom-chunk');
    expect(extractChunkNameFromPath('assets/audio-synth-BxA1JYfE.mjs')).toBe('audio-synth');
    expect(extractChunkNameFromPath('assets/audio-synth-BxA1JYfE.cjs')).toBe('audio-synth');
    expect(extractChunkNameFromPath('assets/audio-synth-BxA1JYfE.JS')).toBe('audio-synth');
    // Core Audit P1 #2: short version/numeric suffixes (-v2, -2d, -1, -2) and digitless hex-letter English words
    // (-facade, -fade, -feed) must NOT be stripped or impersonate known chunks
    expect(extractChunkNameFromPath('assets/vendor-phaser-v2.js')).toBe('vendor-phaser-v2');
    expect(extractChunkNameFromPath('assets/sim-core-v2.js')).toBe('sim-core-v2');
    expect(extractChunkNameFromPath('assets/level-1.js')).toBe('level-1');
    expect(extractChunkNameFromPath('assets/level-2.js')).toBe('level-2');
    expect(extractChunkNameFromPath('assets/shader-2d.js')).toBe('shader-2d');
    expect(extractChunkNameFromPath('assets/vendor-phaser-facade.js')).toBe('vendor-phaser-facade');
    expect(extractChunkNameFromPath('assets/render-fx-fade.js')).toBe('render-fx-fade');
    expect(extractChunkNameFromPath('assets/ui-hud-feed.js')).toBe('ui-hud-feed');
    // Commit 6 R1 P1 #1: 8-char kebab-version tails must never truncate known chunks or impersonate known prefixes
    expect(extractChunkNameFromPath('assets/data-codex-v2.js')).toBe('data-codex-v2');
    expect(extractChunkNameFromPath('assets/render-world-v2.js')).toBe('render-world-v2');
    expect(extractChunkNameFromPath('assets/audio-synth-v2.js')).toBe('audio-synth-v2');
    expect(extractChunkNameFromPath('assets/vendor-phaser-1.js')).toBe('vendor-phaser-1');
    expect(extractChunkNameFromPath('assets/vendor-phaser-2.js')).toBe('vendor-phaser-2');
    expect(extractChunkNameFromPath('assets/vendor-phaser-worker-2.js')).toBe('vendor-phaser-worker-2');
    expect(extractChunkNameFromPath('assets/vendor-phaser-v2-debug.js')).toBe('vendor-phaser-v2-debug');
    expect(extractChunkNameFromPath('assets/index-worker-2.js')).toBe('index-worker-2');
    expect(extractChunkNameFromPath('assets/index-level-10.js')).toBe('index-level-10');
    expect(extractChunkNameFromPath('assets/ui-hud-v2-1.js')).toBe('ui-hud-v2-1');
    expect(extractChunkNameFromPath('assets/app-shader-1.js')).toBe('app-shader-1');
    expect(extractChunkNameFromPath('assets/data-codex-v2-Cum6xjuD.js')).toBe('data-codex-v2');
    // Commit 6 R2 P2 #1 & #2: shorter known prefix cannot slice longer known chunk; generalized kebab-version tails blocked
    expect(
      extractChunkNameFromPath('assets/my-custom-chunk2-1.js', ['my-custom', 'my-custom-chunk2']),
    ).toBe('my-custom-chunk2-1');
    expect(extractChunkNameFromPath('assets/app-ui-bg-10.js', ['app', 'app-ui'])).toBe('app-ui-bg-10');
    expect(extractChunkNameFromPath('assets/vendor-phaser-v2-dbg-1.js')).toBe('vendor-phaser-v2-dbg-1');
    expect(extractChunkNameFromPath('assets/index-v2-ui-10.js')).toBe('index-v2-ui-10');
    expect(extractChunkNameFromPath('assets/index-ui-bg-10.js')).toBe('index-ui-bg-10');
    // Commit 3B R2 P2 #1 & #3: known-chunk prefix hijack guard + custom knownChunkNames longest-first precedence
    expect(extractChunkNameFromPath('assets/vendor-phaser-debug.js')).toBe('vendor-phaser-debug');
    expect(extractChunkNameFromPath('assets/index-worker.js')).toBe('index-worker');
    expect(
      extractChunkNameFromPath('assets/my-custom-chunk-1234.js', ['my-custom', 'my-custom-chunk']),
    ).toBe('my-custom-chunk');
    expect(
      extractChunkNameFromPath('assets/my-custom-chunk.js', ['my-custom', 'my-custom-chunk']),
    ).toBe('my-custom-chunk');
    expect(
      extractChunkNameFromPath('assets/my-custom-helper.js', ['my-custom', 'my-custom-chunk']),
    ).toBe('my-custom-helper');
    expect(extractChunkNameFromPath('assets/index-C4b0p_wy.css')).toBeNull();
    expect(extractChunkNameFromPath('index.html')).toBeNull();
    expect(extractChunkNameFromPath('assets/nested/chunk-12345678.js')).toBeNull();
    expect(extractChunkNameFromPath('assets/.js')).toBeNull();
  });

  it('enforces budgets on nested/non-assets JS, aggregates duplicate logical chunks, reconciles files[] vs totals, and fails closed on NaN/negative/invalid configs (Commit 3B R1 #1-#3)', () => {
    const valid = makeSyntheticSplitManifest();

    // R1 #1: Non-assets & nested-assets JS files must NOT bypass unknown-chunk budgets
    const trimmedValid: BuildManifest = {
      ...valid,
      files: valid.files.map((f) =>
        f.path.startsWith('assets/vendor-phaser-') ? { ...f, rawBytes: 250_000, gzipBytes: 70_000 } : f,
      ),
    };
    const nestedJsRes = evaluateBuildBudgets({
      ...trimmedValid,
      files: [
        ...trimmedValid.files,
        {
          path: 'assets/nested/huge-12345678.js',
          kind: 'js',
          rawBytes: 450_000,
          decimalKb: 450,
          gzipBytes: 120_000,
          gzipDecimalKb: 120,
          sha256: 'd'.repeat(64),
        },
        {
          path: 'worker.js',
          kind: 'js',
          rawBytes: 310_000,
          decimalKb: 310,
          gzipBytes: 95_000,
          gzipDecimalKb: 95,
          sha256: 'e'.repeat(64),
        },
      ],
    });
    expect(nestedJsRes.ok).toBe(false);
    expect(nestedJsRes.evaluatedChunkCount).toBe(14);
    expect(
      nestedJsRes.violations.some((v) => v.target === 'assets/nested/huge-12345678.js' && v.metric === 'rawBytes'),
    ).toBe(true);
    expect(
      nestedJsRes.violations.some((v) => v.target === 'worker.js' && v.metric === 'gzipBytes'),
    ).toBe(true);

    // R1 #2a: NaN / negative byte counts in files[] or totals must fail closed (never ok: true)
    const nanTotalsRes = evaluateBuildBudgets({
      ...valid,
      totals: { ...valid.totals, jsRawBytes: Number.NaN, cssRawBytes: -1 },
    });
    expect(nanTotalsRes.ok).toBe(false);
    expect(nanTotalsRes.violations.some((v) => v.scope === 'total-js' && v.metric === 'rawBytes')).toBe(true);
    expect(nanTotalsRes.violations.some((v) => v.scope === 'total-css' && v.metric === 'rawBytes')).toBe(true);

    const nanFileRes = evaluateBuildBudgets({
      ...valid,
      files: valid.files.map((f) =>
        f.path.startsWith('assets/audio-synth-') ? { ...f, rawBytes: Number.NaN, gzipBytes: -5 } : f,
      ),
    });
    expect(nanFileRes.ok).toBe(false);
    expect(nanFileRes.violations.some((v) => v.target === 'audio-synth' && v.metric === 'rawBytes')).toBe(true);
    expect(nanFileRes.violations.some((v) => v.target === 'audio-synth' && v.metric === 'gzipBytes')).toBe(true);

    // Invalid budget ceilings must fail fast with contextual Error
    expect(() =>
      evaluateBuildBudgets(valid, { ...DEFAULT_RELEASE_BUDGETS, maxTotalJsRawBytes: Number.NaN }),
    ).toThrow(/Invalid budget ceiling/i);
    expect(() =>
      evaluateBuildBudgets(valid, {
        ...DEFAULT_RELEASE_BUDGETS,
        chunkBudgets: {
          ...DEFAULT_RELEASE_BUDGETS.chunkBudgets,
          index: null as unknown as { readonly maxRawBytes: number; readonly maxGzipBytes: number },
        },
      }),
    ).toThrow(/Invalid chunk budget/i);

    // R1 #2b: files[] sum exceeding total JS/CSS budgets must fail even if manifest.totals is stale
    const staleTotalsRes = evaluateBuildBudgets({
      ...valid,
      files: [
        ...valid.files.map((f) =>
          f.kind === 'css' ? { ...f, rawBytes: 500_000, gzipBytes: 90_000 } : f,
        ),
        {
          path: 'assets/extra1-12345678.js',
          kind: 'js',
          rawBytes: 250_000,
          decimalKb: 250,
          gzipBytes: 70_000,
          gzipDecimalKb: 70,
          sha256: 'f'.repeat(64),
        },
        {
          path: 'assets/extra2-12345678.js',
          kind: 'js',
          rawBytes: 250_000,
          decimalKb: 250,
          gzipBytes: 70_000,
          gzipDecimalKb: 70,
          sha256: '1'.repeat(64),
        },
      ],
    });
    expect(staleTotalsRes.ok).toBe(false);
    expect(staleTotalsRes.violations.some((v) => v.scope === 'total-js' && v.metric === 'rawBytes')).toBe(true);
    expect(staleTotalsRes.violations.some((v) => v.scope === 'total-js' && v.metric === 'gzipBytes')).toBe(true);
    expect(staleTotalsRes.violations.some((v) => v.scope === 'total-css' && v.metric === 'rawBytes')).toBe(true);
    expect(staleTotalsRes.violations.some((v) => v.scope === 'total-css' && v.metric === 'gzipBytes')).toBe(true);

    // R1 #3: Duplicate logical chunk files must be summed against the single chunk ceiling
    const dupLogicalRes = evaluateBuildBudgets({
      ...valid,
      files: [
        ...valid.files.filter((f) => !f.path.startsWith('assets/index-') || f.kind !== 'js'),
        {
          path: 'assets/index-AAAAAAAA.js',
          kind: 'js',
          rawBytes: 20_000,
          decimalKb: 20,
          gzipBytes: 8_000,
          gzipDecimalKb: 8,
          sha256: '2'.repeat(64),
        },
        {
          path: 'assets/index-BBBBBBBB.js',
          kind: 'js',
          rawBytes: 20_000,
          decimalKb: 20,
          gzipBytes: 8_000,
          gzipDecimalKb: 8,
          sha256: '3'.repeat(64),
        },
      ],
    });
    expect(dupLogicalRes.ok).toBe(false);
    expect(dupLogicalRes.violations.some((v) => v.target === 'index' && v.metric === 'rawBytes')).toBe(true);
    expect(dupLogicalRes.violations.some((v) => v.target === 'index' && v.metric === 'gzipBytes')).toBe(true);

    // Duplicate identical file.path (including ./ and ././ prefixed variants) must be rejected
    const dupPathRes = evaluateBuildBudgets({
      ...valid,
      files: [...valid.files, valid.files[0]!],
    });
    expect(dupPathRes.ok).toBe(false);
    expect(dupPathRes.violations.some((v) => /Duplicate file entry/i.test(v.message))).toBe(true);

    const dupDotSlashRes = evaluateBuildBudgets({
      ...valid,
      files: [
        ...valid.files,
        {
          ...valid.files[0]!,
          path: `./${valid.files[0]!.path}`,
        },
        {
          path: 'worker.js',
          kind: 'js',
          rawBytes: 10_000,
          decimalKb: 10,
          gzipBytes: 4_000,
          gzipDecimalKb: 4,
          sha256: '4'.repeat(64),
        },
        {
          path: '././worker.js',
          kind: 'js',
          rawBytes: 10_000,
          decimalKb: 10,
          gzipBytes: 4_000,
          gzipDecimalKb: 4,
          sha256: '5'.repeat(64),
        },
      ],
    });
    expect(dupDotSlashRes.ok).toBe(false);
    expect(
      dupDotSlashRes.violations.filter((v) => /Duplicate file entry/i.test(v.message)).length,
    ).toBe(2);

    // Commit 3B R2 P2 #1: unhashed unknown chunks sharing a known prefix must NOT impersonate known chunks
    const impersonateVendorRes = evaluateBuildBudgets({
      ...valid,
      files: valid.files.map((f) =>
        f.path.startsWith('assets/vendor-phaser-')
          ? { ...f, path: 'assets/vendor-phaser-debug.js', rawBytes: 400_000, gzipBytes: 110_000 }
          : f,
      ),
    });
    expect(impersonateVendorRes.ok).toBe(false);
    expect(
      impersonateVendorRes.violations.some(
        (v) => v.scope === 'required-chunk' && v.target === 'vendor-phaser',
      ),
    ).toBe(true);
    expect(
      impersonateVendorRes.violations.some(
        (v) => v.scope === 'chunk' && v.target === 'vendor-phaser-debug' && v.metric === 'rawBytes',
      ),
    ).toBe(true);

    const validSiblingWorkerRes = evaluateBuildBudgets({
      ...valid,
      files: [
        ...valid.files,
        {
          path: 'assets/index-worker.js',
          kind: 'js',
          rawBytes: 40_000,
          decimalKb: 40,
          gzipBytes: 12_000,
          gzipDecimalKb: 12,
          sha256: '6'.repeat(64),
        },
      ],
    });
    expect(
      validSiblingWorkerRes.ok,
      validSiblingWorkerRes.violations.map((v) => v.message).join('\n'),
    ).toBe(true);

    // Commit 3B R2 P2 #3: custom valid ReleaseBudgetConfig end-to-end (non-default requiredChunks & chunkBudgets)
    const customBudgets = {
      maxTotalJsRawBytes: 500_000,
      maxTotalJsGzipBytes: 150_000,
      maxTotalCssRawBytes: 50_000,
      maxTotalCssGzipBytes: 15_000,
      maxUnknownJsChunkRawBytes: 80_000,
      maxUnknownJsChunkGzipBytes: 25_000,
      requiredChunks: ['my-custom-chunk'],
      chunkBudgets: {
        'my-custom': { maxRawBytes: 50_000, maxGzipBytes: 20_000 },
        'my-custom-chunk': { maxRawBytes: 120_000, maxGzipBytes: 40_000 },
      },
    };
    const customManifest: BuildManifest = {
      ...valid,
      totals: {
        ...valid.totals,
        fileCount: 2,
        rawBytes: 110_000,
        decimalKb: 110,
        gzipBytes: 35_000,
        gzipDecimalKb: 35,
        jsRawBytes: 100_000,
        jsGzipBytes: 30_000,
        cssRawBytes: 10_000,
        cssGzipBytes: 5_000,
        htmlRawBytes: 0,
        htmlGzipBytes: 0,
      },
      files: [
        {
          path: 'assets/my-custom-chunk-1234.js',
          kind: 'js',
          rawBytes: 100_000,
          decimalKb: 100,
          gzipBytes: 30_000,
          gzipDecimalKb: 30,
          sha256: '7'.repeat(64),
        },
        {
          path: 'assets/index-C4b0p_wy.css',
          kind: 'css',
          rawBytes: 10_000,
          decimalKb: 10,
          gzipBytes: 5_000,
          gzipDecimalKb: 5,
          sha256: '8'.repeat(64),
        },
      ],
    };
    const customPass = evaluateBuildBudgets(customManifest, customBudgets);
    expect(customPass.ok, customPass.violations.map((v) => v.message).join('\n')).toBe(true);
    expect(customPass.evaluatedChunkCount).toBe(1);
    const customFail = evaluateBuildBudgets(
      {
        ...customManifest,
        files: [
          { ...customManifest.files[0]!, rawBytes: 130_000, decimalKb: 130 },
          customManifest.files[1]!,
        ],
      },
      customBudgets,
    );
    expect(customFail.ok).toBe(false);
    expect(
      customFail.violations.some((v) => v.target === 'my-custom-chunk' && v.metric === 'rawBytes'),
    ).toBe(true);
  });

  it('passes on baseline split manifest and fails on chunk overflow, unknown chunk, prototype keys, missing required chunk, and total JS/CSS overflow', () => {
    const valid = makeSyntheticSplitManifest();
    const okRes = evaluateBuildBudgets(valid, DEFAULT_RELEASE_BUDGETS);
    expect(okRes.ok, okRes.violations.map((v) => v.message).join('\n')).toBe(true);
    expect(okRes.evaluatedChunkCount).toBe(12);
    expect(okRes.violations).toEqual([]);

    // 1. Named chunk raw + gzip overflow
    const bloatedChunk: BuildManifest = {
      ...valid,
      files: valid.files.map((f) =>
        f.path.startsWith('assets/audio-synth-')
          ? { ...f, rawBytes: 150_000, gzipBytes: 40_000 }
          : f,
      ),
    };
    const chunkFail = evaluateBuildBudgets(bloatedChunk);
    expect(chunkFail.ok).toBe(false);
    expect(chunkFail.violations.some((v) => v.target === 'audio-synth' && v.metric === 'rawBytes')).toBe(true);
    expect(chunkFail.violations.some((v) => v.target === 'audio-synth' && v.metric === 'gzipBytes')).toBe(true);

    // 2. Unknown chunk + prototype-key chunk name ("constructor") must fall back to unknown ceilings safely
    const unknownAndProto: BuildManifest = {
      ...valid,
      files: [
        ...valid.files,
        {
          path: 'assets/constructor-12345678.js',
          kind: 'js',
          rawBytes: 350_000,
          decimalKb: 350,
          gzipBytes: 95_000,
          gzipDecimalKb: 95,
          sha256: 'c'.repeat(64),
        },
      ],
    };
    const protoFail = evaluateBuildBudgets(unknownAndProto);
    expect(protoFail.ok).toBe(false);
    expect(protoFail.violations.some((v) => v.target === 'constructor' && v.metric === 'rawBytes')).toBe(true);
    expect(protoFail.violations.some((v) => v.target === 'constructor' && v.metric === 'gzipBytes')).toBe(true);

    // 3. Missing required chunk fails closed
    const missingSim: BuildManifest = {
      ...valid,
      files: valid.files.filter((f) => !f.path.startsWith('assets/sim-core-')),
    };
    const missingFail = evaluateBuildBudgets(missingSim);
    expect(missingFail.ok).toBe(false);
    expect(missingFail.violations.some((v) => v.scope === 'required-chunk' && v.target === 'sim-core')).toBe(true);

    // 4. Aggregate JS & CSS raw/gzip ceiling breaches
    const totalOverflow: BuildManifest = {
      ...valid,
      totals: {
        ...valid.totals,
        jsRawBytes: 3_200_000,
        jsGzipBytes: 850_000,
        cssRawBytes: 250_000,
        cssGzipBytes: 40_000,
      },
    };
    const totalFail = evaluateBuildBudgets(totalOverflow);
    expect(totalFail.ok).toBe(false);
    expect(totalFail.violations.some((v) => v.scope === 'total-js' && v.metric === 'rawBytes')).toBe(true);
    expect(totalFail.violations.some((v) => v.scope === 'total-js' && v.metric === 'gzipBytes')).toBe(true);
    expect(totalFail.violations.some((v) => v.scope === 'total-css' && v.metric === 'rawBytes')).toBe(true);
    expect(totalFail.violations.some((v) => v.scope === 'total-css' && v.metric === 'gzipBytes')).toBe(true);
  });

  it('Retro P1 #3: verifyBuildOutput accepts transitive split-chunk CSS when index.html has no direct css[] and rejects when omitted from index.html', () => {
    const tmpDir = makeTempDir('nightcodex-split-css-only-');
    try {
      writeValidFixture(tmpDir);
      fs.writeFileSync(
        path.join(tmpDir, 'assets', 'ui-hud-1234abcd.js'),
        'export const hud = 1;\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDir, 'assets', 'ui-hud-1234abcd.css'),
        '.hud { color: #ede6d6; }\n',
        'utf8',
      );
      // Manifest where index.html has NO direct css[] — all CSS lives on transitively imported _ui-hud.js
      fs.writeFileSync(
        path.join(tmpDir, '.vite', 'manifest.json'),
        JSON.stringify(
          {
            'index.html': {
              file: 'assets/app-1234abcd.js',
              isEntry: true,
              imports: ['_ui-hud.js'],
            },
            '_ui-hud.js': {
              file: 'assets/ui-hud-1234abcd.js',
              css: ['assets/ui-hud-1234abcd.css'],
            },
          },
          null,
          2,
        ),
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDir, 'index.html'),
        [
          '<!doctype html>',
          '<html lang="zh-CN">',
          '<head>',
          '  <script type="module" src="./assets/app-1234abcd.js"></script>',
          '  <link rel="stylesheet" href="./assets/ui-hud-1234abcd.css" />',
          '</head>',
          '<body><div id="app"></div></body>',
          '</html>',
        ].join('\n'),
        'utf8',
      );

      const okRes = verifyBuildOutput(tmpDir);
      expect(okRes.ok, okRes.errors.join('\n')).toBe(true);

      // Omitting the transitive split CSS from index.html must still fail closed
      fs.writeFileSync(
        path.join(tmpDir, 'index.html'),
        [
          '<!doctype html>',
          '<html lang="zh-CN">',
          '<head>',
          '  <script type="module" src="./assets/app-1234abcd.js"></script>',
          '</head>',
          '<body><div id="app"></div></body>',
          '</html>',
        ].join('\n'),
        'utf8',
      );
      const omittedRes = verifyBuildOutput(tmpDir);
      expect(omittedRes.ok).toBe(false);
      expect(
        omittedRes.errors.some((e) => e.includes('ui-hud-1234abcd.css')),
      ).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Core Audit P1 #1, P1 #2, P2 #4, P2 #5, P2 #6: reloads vite.config.ts on Pass 2, blocks -v2/-facade chunk impersonation & level-1/2 collision, tolerates os.homedir failure, blocks CON .txt/CONIN$, and validates manifest & symlinked outDir root', async () => {
    // 1. P1 #2 budget-level enforcement: vendor-phaser-v2.js (450kB) cannot spoof vendor-phaser or bypass 300kB unknown ceiling,
    //    while distinct level-1.js (160kB) + level-2.js (160kB) must NOT falsely sum into one "level" chunk.
    const baseManifest = makeSyntheticSplitManifest();
    const spoofV2Res = evaluateBuildBudgets({
      ...baseManifest,
      files: baseManifest.files.map((f) =>
        f.path.startsWith('assets/vendor-phaser-')
          ? { ...f, path: 'assets/vendor-phaser-v2.js', rawBytes: 450_000, gzipBytes: 120_000 }
          : f,
      ),
    });
    expect(spoofV2Res.ok).toBe(false);
    expect(spoofV2Res.violations.some((v) => v.scope === 'required-chunk' && v.target === 'vendor-phaser')).toBe(true);
    expect(spoofV2Res.violations.some((v) => v.scope === 'chunk' && v.target === 'vendor-phaser-v2')).toBe(true);

    const distinctLevelsRes = evaluateBuildBudgets({
      ...baseManifest,
      totals: {
        ...baseManifest.totals,
        jsRawBytes: baseManifest.totals.jsRawBytes + 120_000,
        jsGzipBytes: baseManifest.totals.jsGzipBytes + 30_000,
      },
      files: [
        ...baseManifest.files.map((f) =>
          f.path.startsWith('assets/vendor-phaser-')
            ? { ...f, rawBytes: f.rawBytes - 200_000, gzipBytes: f.gzipBytes - 50_000 }
            : f,
        ),
        {
          path: 'assets/level-1.js',
          kind: 'js',
          rawBytes: 160_000,
          decimalKb: 160,
          gzipBytes: 40_000,
          gzipDecimalKb: 40,
          sha256: 'e'.repeat(64),
        },
        {
          path: 'assets/level-2.js',
          kind: 'js',
          rawBytes: 160_000,
          decimalKb: 160,
          gzipBytes: 40_000,
          gzipDecimalKb: 40,
          sha256: 'f'.repeat(64),
        },
      ],
    });
    expect(
      distinctLevelsRes.ok,
      distinctLevelsRes.violations.map((v) => v.message).join('\n'),
    ).toBe(true);

    // 2. P2 #6: evaluateBuildBudgets must throw clean validation Errors (not raw TypeError) on malformed manifest shapes
    expect(() => evaluateBuildBudgets({} as BuildManifest)).toThrow(/Invalid build manifest/i);
    expect(() =>
      evaluateBuildBudgets({ files: [null], totals: {} } as unknown as BuildManifest),
    ).toThrow(/Invalid build manifest/i);

    // 3. P2 #4: assertSafeOutDir tolerates os.homedir() throwing ERR_SYSTEM_ERROR or returning ""
    const tmpRepo = makeTempDir('nightcodex-core-audit-repo-');
    try {
      const throwSpy = vi.spyOn(os, 'homedir').mockImplementation(() => {
        const err = new Error('uv_os_homedir returned ENOENT') as NodeJS.ErrnoException;
        err.code = 'ERR_SYSTEM_ERROR';
        throw err;
      });
      try {
        const resolved = assertSafeOutDir(path.join(tmpRepo, 'dist'), tmpRepo);
        expect(resolved.toLowerCase()).toContain('dist');
        expect(() => assertSafeOutDir(tmpRepo, tmpRepo)).toThrow(/repository root/i);
        expect(() => assertSafeOutDir(path.join(tmpRepo, 'src'), tmpRepo)).toThrow(/protected/i);
      } finally {
        throwSpy.mockRestore();
      }

      const emptySpy = vi.spyOn(os, 'homedir').mockReturnValue('');
      try {
        const resolved = assertSafeOutDir(path.join(tmpRepo, 'dist'), tmpRepo);
        expect(resolved.toLowerCase()).toContain('dist');
      } finally {
        emptySpy.mockRestore();
      }

      // 4. P2 #5 & C10 Quality P2 #3: Windows DOS device names with spaces before dot, CONIN$/CONOUT$, COM0/LPT0, and superscripts COM¹⁻³/LPT¹⁻³
      if (process.platform === 'win32') {
        for (const badSeg of [
          'CON .txt',
          'NUL   .dir',
          'CONIN$',
          'CONOUT$',
          'COM0',
          'LPT0.dir',
          'COM\u00b9',
          'COM\u00b2.txt',
          'LPT\u00b3.dir',
        ]) {
          expect(() => assertSafeOutDir(path.join(tmpRepo, 'dist', badSeg), tmpRepo), badSeg).toThrow(
            /reserved device name/i,
          );
        }
      }

      // 5. P2 #6: buildArtifactManifest rejects symlink/junction outDir root
      const realDist = path.join(tmpRepo, 'real-dist');
      writeValidFixture(realDist);
      const linkDist = path.join(tmpRepo, 'link-dist');
      let linked = true;
      try {
        fs.symlinkSync(realDist, linkDist, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        linked = false;
      }
      expect(linked).toBe(true);
      const ver = verifyBuildOutput(realDist);
      expect(() => buildArtifactManifest(REPO_ROOT, linkDist, ver)).toThrow(/symlink|regular directory/i);

      // 6. P1 #1: --verify-reproducible MUST reload vite.config.ts on Pass 2 and catch dynamic config non-determinism
      const dynRepo = path.join(tmpRepo, 'dyn-repo');
      fs.mkdirSync(path.join(dynRepo, 'src'), { recursive: true });
      fs.mkdirSync(path.join(dynRepo, 'node_modules', 'phaser'), { recursive: true });
      fs.writeFileSync(
        path.join(dynRepo, 'package.json'),
        JSON.stringify({ name: 'dyn-test', version: '0.1.0', dependencies: { phaser: '3.90.0' } }, null, 2),
        'utf8',
      );
      fs.writeFileSync(
        path.join(dynRepo, 'node_modules', 'phaser', 'package.json'),
        JSON.stringify({ name: 'phaser', version: '3.90.0', license: 'MIT', main: 'index.js' }, null, 2),
        'utf8',
      );
      fs.writeFileSync(
        path.join(dynRepo, 'node_modules', 'phaser', 'index.js'),
        '/* Phaser MIT License */\nexport const PHASER_VER = "3.90.0";\n',
        'utf8',
      );
      fs.writeFileSync(path.join(dynRepo, 'src', 'styles.css'), 'body { color: #ede6d6; }\n', 'utf8');
      const chunkModules = [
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
      for (const mod of chunkModules) {
        fs.writeFileSync(
          path.join(dynRepo, 'src', `${mod}.ts`),
          `export const tag_${mod.replace(/-/g, '_')} = "${mod}";\n`,
          'utf8',
        );
      }
      fs.writeFileSync(
        path.join(dynRepo, 'src', 'main.ts'),
        [
          "import './styles.css';",
          "import { PHASER_VER } from 'phaser';",
          ...chunkModules.map((m) => `import { tag_${m.replace(/-/g, '_')} } from './${m}';`),
          'declare const __BUILD_NONCE__: string;',
          `console.log(PHASER_VER, __BUILD_NONCE__, ${chunkModules.map((m) => `tag_${m.replace(/-/g, '_')}`).join(', ')});`,
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(dynRepo, 'index.html'),
        '<!doctype html><html><head><title>dyn</title></head><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(dynRepo, 'vite.config.ts'),
        [
          "import crypto from 'node:crypto';",
          'export default () => ({',
          "  base: './',",
          '  define: { __BUILD_NONCE__: JSON.stringify(crypto.randomUUID()) },',
          '  build: {',
          '    manifest: true,',
          '    license: true,',
          '    rolldownOptions: {',
          '      output: {',
          '        codeSplitting: {',
          '          groups: [',
          "            { name: 'vendor-phaser', test: /node_modules[\\\\/]phaser/, priority: 100 },",
          ...chunkModules.map(
            (m, idx) => `            { name: '${m}', test: /src[\\\\/]${m}\\.ts$/, priority: ${90 - idx * 5} },`,
          ),
          '          ],',
          '        },',
          '      },',
          '    },',
          '  },',
          '});',
        ].join('\n'),
        'utf8',
      );

      const dynOut = path.join(dynRepo, 'dist');
      const dynReport = await runReleaseBuild(
        { outDir: dynOut, verifyReproducible: true, json: false, help: false },
        dynRepo,
      );
      expect(dynReport.ok).toBe(false);
      expect(dynReport.reproducible).toBe(false);
      expect(dynReport.diffSummary.length).toBeGreaterThan(0);

      // 7. Commit 6 R1 P2 #2 + R2 P2 #3: configHasCustomPlugins guards empty/falsy negatives and all Rollup/Rolldown/environments branches
      expect(configHasCustomPlugins({})).toBe(false);
      expect(
        configHasCustomPlugins({
          plugins: [],
          build: {
            rolldownOptions: { plugins: [], output: [{ plugins: [] }] },
            rollupOptions: { plugins: null as never, output: { plugins: false as never } },
          },
          environments: {
            client: { plugins: [], build: { rollupOptions: { plugins: [] } } },
          },
        } as unknown as Record<string, unknown>),
      ).toBe(false);
      expect(configHasCustomPlugins({ plugins: { name: 'top-single' } as never })).toBe(true);
      expect(
        configHasCustomPlugins({
          build: { rolldownOptions: { plugins: { name: 'single-plugin' } as never } },
        }),
      ).toBe(true);
      expect(
        configHasCustomPlugins({
          build: { rolldownOptions: { output: { plugins: { name: 'single-out-plugin' } as never } } },
        }),
      ).toBe(true);
      expect(
        configHasCustomPlugins({
          build: { rollupOptions: { plugins: { name: 'rollup-single' } as never } },
        } as unknown as Record<string, unknown>),
      ).toBe(true);
      expect(
        configHasCustomPlugins({
          build: { rollupOptions: { output: [{}, { plugins: { name: 'rollup-arr-out' } }] } },
        } as unknown as Record<string, unknown>),
      ).toBe(true);
      expect(
        configHasCustomPlugins({
          environments: {
            client: { plugins: { name: 'env-top-single' } },
          },
        } as unknown as Record<string, unknown>),
      ).toBe(true);
      expect(
        configHasCustomPlugins({
          environments: {
            client: { build: { rolldownOptions: { plugins: [{ name: 'env-plugin' }] } } },
          },
        } as unknown as Record<string, unknown>),
      ).toBe(true);
      expect(
        configHasCustomPlugins({
          environments: {
            client: { build: { rollupOptions: { output: { plugins: [{ name: 'env-rollup-out' }] } } } },
          },
        } as unknown as Record<string, unknown>),
      ).toBe(true);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 7 R1 P1 #1: runReleaseBuild honors AbortSignal cleanly without mutating or recreating outDir after rejection', async () => {
    const tmpOut = makeTempDir('nightcodex-build-abort-');
    try {
      // 1. Pre-aborted signal rejects before touching outDir
      const sentinelFile = path.join(tmpOut, 'keep.txt');
      fs.writeFileSync(sentinelFile, 'untouched', 'utf8');
      const preAc = new AbortController();
      preAc.abort();
      await expect(
        runReleaseBuild(
          { outDir: tmpOut, verifyReproducible: true, json: false, help: false },
          REPO_ROOT,
          preAc.signal,
        ),
      ).rejects.toThrow(/aborted/i);
      expect(fs.existsSync(sentinelFile)).toBe(true);

      // 2. Mid-Pass-1 abort stops before Pass 2 and NEVER recreates deleted outDir after rejection
      const midAc = new AbortController();
      const abortTimer = setTimeout(() => midAc.abort(), 60);
      try {
        await expect(
          runReleaseBuild(
            { outDir: tmpOut, verifyReproducible: true, json: false, help: false },
            REPO_ROOT,
            midAc.signal,
          ),
        ).rejects.toThrow(/aborted/i);
      } finally {
        clearTimeout(abortTimer);
      }
      fs.rmSync(tmpOut, { recursive: true, force: true });
      await new Promise((r) => setTimeout(r, 500));
      expect(fs.existsSync(tmpOut)).toBe(false);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it('Cross-Commit Audit P2 #5: build.ts CLI emits structured JSON error payload to stdout when failing with --json', () => {
    const proc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/build.ts', '--out-dir', 'src', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(proc.error).toBeUndefined();
    expect(proc.status).toBe(1);
    const payload = JSON.parse(proc.stdout) as { ok: boolean; error: string; errors: string[] };
    expect(payload.ok).toBe(false);
    expect(payload.error).toMatch(/Refusing unsafe outDir/i);
    expect(payload.errors).toEqual([payload.error]);
  });

  it('Spot-Check Audit P1 #1b, P1 #2, P1 #3 & P2 #6: duplicate HTML attrs, imagesrcset, Base64URL 8-char hyphenated hashes, and single config eval per pass', async () => {
    // 1. P1 #3: legitimate Vite 8 / Rolldown 8-char Base64URL hashes containing hyphens + single uppercase/underscore
    expect(extractChunkNameFromPath('assets/sim-core-Da-bcdef.js')).toBe('sim-core');
    expect(extractChunkNameFromPath('assets/vendor-phaser-a_-bcdef.js')).toBe('vendor-phaser');
    expect(extractChunkNameFromPath('assets/ui-hud-ab-Cdefg.js')).toBe('ui-hud');
    // Lowercase kebab version suffixes must STILL remain preserved verbatim
    expect(extractChunkNameFromPath('assets/sim-core-worker-2.js')).toBe('sim-core-worker-2');
    expect(extractChunkNameFromPath('assets/sim-core-v2-debug.js')).toBe('sim-core-v2-debug');
    expect(extractChunkNameFromPath('assets/sim-core-level-10.js')).toBe('sim-core-level-10');
    expect(extractChunkNameFromPath('assets/sim-core-v2-dbg-1.js')).toBe('sim-core-v2-dbg-1');

    const tmpRoot = makeTempDir('nightcodex-spotcheck-build-');
    try {
      // 2. P1 #1b & P1 #2: verifyBuildOutput rejects duplicate src/rel/href, secondary rel entity, and external imagesrcset
      const htmlCases: ReadonlyArray<{ readonly id: string; readonly extraHead: string; readonly re: RegExp }> = [
        {
          id: 'dup-script-src',
          extraHead: '<script type="module" src="./assets/index-12345678.js" src="./assets/index-12345678.js"></script>',
          re: /duplicate src/i,
        },
        {
          id: 'dup-link-rel',
          extraHead: '<link rel="icon" rel="stylesheet" href="data:image/svg+xml,%3Csvg/%3E" />',
          re: /duplicate rel/i,
        },
        {
          id: 'dup-link-href',
          extraHead: '<link rel="icon" href="data:image/svg+xml,%3Csvg/%3E" href="./assets/index-12345678.css" />',
          re: /duplicate href/i,
        },
        {
          id: 'second-rel-entity',
          extraHead: '<link rel="icon" rel="style&#x73;heet" href="data:image/svg+xml,%3Csvg/%3E" />',
          re: /HTML character references/i,
        },
        {
          id: 'link-imagesrcset-external',
          extraHead: '<link rel="preload" as="image" imagesrcset="//cdn.evil/x.png 1x" />',
          re: /imagesrcset/i,
        },
      ];

      for (const tc of htmlCases) {
        const distDir = path.join(tmpRoot, `dist-${tc.id}`);
        fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
        fs.mkdirSync(path.join(distDir, '.vite'), { recursive: true });
        fs.writeFileSync(path.join(distDir, 'assets', 'index-12345678.js'), 'export const ok = 1;\n', 'utf8');
        fs.writeFileSync(path.join(distDir, 'assets', 'index-12345678.css'), 'body{margin:0}\n', 'utf8');
        fs.writeFileSync(
          path.join(distDir, '.vite', 'manifest.json'),
          JSON.stringify(
            {
              'index.html': {
                file: 'assets/index-12345678.js',
                src: 'index.html',
                isEntry: true,
                css: ['assets/index-12345678.css'],
              },
            },
            null,
            2,
          ),
          'utf8',
        );
        fs.writeFileSync(path.join(distDir, '.vite', 'license.md'), '# phaser\nMIT\n', 'utf8');
        const scriptTag =
          tc.id === 'dup-script-src'
            ? tc.extraHead
            : `${tc.extraHead}\n  <script type="module" src="./assets/index-12345678.js"></script>`;
        fs.writeFileSync(
          path.join(distDir, 'index.html'),
          `<!doctype html><html><head>\n  <link rel="stylesheet" href="./assets/index-12345678.css">\n  ${scriptTag}\n</head><body></body></html>\n`,
          'utf8',
        );
        const ver = verifyBuildOutput(distDir);
        expect(ver.ok, `case ${tc.id} should fail`).toBe(false);
        expect(ver.errors.some((e) => tc.re.test(e)), `case ${tc.id}: ${ver.errors.join('; ')}`).toBe(true);
      }

      // 3. P2 #6: custom-plugin vite.config.ts must execute ONCE per build pass (2x total for --verify-reproducible, not 4x)
      const pluginRepo = path.join(tmpRoot, 'plugin-repo');
      fs.mkdirSync(path.join(pluginRepo, 'src'), { recursive: true });
      fs.mkdirSync(path.join(pluginRepo, 'node_modules', 'phaser'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginRepo, 'package.json'),
        JSON.stringify({ name: 'plugin-eval-test', version: '0.1.0', dependencies: { phaser: '3.90.0' } }, null, 2),
        'utf8',
      );
      fs.writeFileSync(
        path.join(pluginRepo, 'node_modules', 'phaser', 'package.json'),
        JSON.stringify({ name: 'phaser', version: '3.90.0', license: 'MIT', main: 'index.js' }, null, 2),
        'utf8',
      );
      fs.writeFileSync(
        path.join(pluginRepo, 'node_modules', 'phaser', 'index.js'),
        '/* Phaser MIT License */\nexport const PHASER_VER = "3.90.0";\n',
        'utf8',
      );
      fs.writeFileSync(path.join(pluginRepo, 'src', 'style.css'), 'body { color: #EDE6D6; }\n', 'utf8');
      const pluginChunkModules = [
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
      for (const mod of pluginChunkModules) {
        fs.writeFileSync(
          path.join(pluginRepo, 'src', `${mod}.ts`),
          `export const tag_${mod.replace(/-/g, '_')} = "${mod}";\n`,
          'utf8',
        );
      }
      fs.writeFileSync(
        path.join(pluginRepo, 'src', 'main.ts'),
        [
          'import "./style.css";',
          'import { PHASER_VER } from "phaser";',
          ...pluginChunkModules.map((m) => `import { tag_${m.replace(/-/g, '_')} } from "./${m}";`),
          `console.log(PHASER_VER, ${pluginChunkModules.map((m) => `tag_${m.replace(/-/g, '_')}`).join(', ')});`,
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(pluginRepo, 'index.html'),
        '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>\n',
        'utf8',
      );
      const counterPath = path.join(pluginRepo, 'config-eval-count.txt');
      fs.writeFileSync(
        path.join(pluginRepo, 'vite.config.ts'),
        [
          'import fs from "node:fs";',
          `const counterFile = ${JSON.stringify(counterPath)};`,
          'export default () => {',
          '  const prev = fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, "utf8")) : 0;',
          '  fs.writeFileSync(counterFile, String(prev + 1), "utf8");',
          '  return {',
          '    base: "./",',
          '    plugins: [{ name: "noop-release-test-plugin" }],',
          '    build: {',
          '      manifest: true,',
          '      license: true,',
          '      rolldownOptions: {',
          '        output: {',
          '          codeSplitting: {',
          '            groups: [',
          '              { name: "vendor-phaser", test: /node_modules[\\\\/]phaser/, priority: 100 },',
          ...pluginChunkModules.map(
            (m, idx) => `              { name: "${m}", test: /src[\\\\/]${m}\\.ts$/, priority: ${90 - idx * 5} },`,
          ),
          '            ],',
          '          },',
          '        },',
          '      },',
          '    },',
          '  };',
          '};',
          '',
        ].join('\n'),
        'utf8',
      );
      const pluginOut = path.join(pluginRepo, 'dist');
      const pluginReport = await runReleaseBuild(
        { outDir: pluginOut, verifyReproducible: true, json: false, help: false },
        pluginRepo,
      );
      expect(pluginReport.reproducible).toBe(true);
      expect(Number(fs.readFileSync(counterPath, 'utf8'))).toBe(2);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Spot-Check R2 P2 #3: decodeHtmlCharReferences ignores Object.prototype keys like &constructor; and &toString;', () => {
    expect(decodeHtmlCharReferences('x&constructor;&Constructor;&toString;&__proto__;&sol;y')).toBe(
      'x&constructor;&Constructor;&toString;&__proto__;/y',
    );
  });

  it('Post-C9b Audit P2 #5: buildArtifactManifest fails closed on mis-cased root BUILD-MANIFEST.JSON on both Windows & POSIX', () => {
    const tmpOut = makeTempDir('nightcodex-postc9b-p25-build-');
    try {
      writeValidFixture(tmpOut);
      fs.writeFileSync(path.join(tmpOut, 'BUILD-MANIFEST.JSON'), '{"stale":true}\n', 'utf8');
      const verification = verifyBuildOutput(tmpOut);
      expect(verification.ok).toBe(true);
      expect(() => buildArtifactManifest(REPO_ROOT, tmpOut, verification)).toThrow(/Mis-cased build manifest/i);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it('Post-C11 Audit P1 #1 & P1 #2: single-pass CSS Syntax L3 tokenizer blocks unquoted url(./x/*) wipeout and backslash/hex-escaped @import/url/image-set identifiers without false positives or O(N^2) blowup', () => {
    // 1. P1 #1: Unquoted <url-token> containing /* must NOT wipe subsequent stylesheet rules
    for (const [label, relPath, content] of [
      [
        'css-url-comment-eof',
        'assets/index-AAA11111.css',
        ".a{background:url(./x/*)}body{background:url('//cdn.evil/bg.png')}",
      ],
      [
        'css-url-comment-trailing-close',
        'assets/index-AAA11111.css',
        ".a{background:url(./x/*)}body{background:url('//cdn.evil/bg.png')}/* end */",
      ],
      [
        'css-url-comment-import',
        'assets/index-AAA11111.css',
        ".a{background:url(./x/*)}@import '//cdn.evil/font.css';",
      ],
      [
        'css-url-comment-imageset',
        'assets/index-AAA11111.css',
        ".a{background:url(./x/*)}body{background-image:image-set('//cdn.evil/bg.png' 1x)}",
      ],
      [
        'html-style-url-comment-escaped-https',
        'index.html',
        '<!doctype html><html><head><style>.a{background:url(./x/*)}body{background:url("https:\\2f\\2f cdn.evil/bg.png")}</style></head><body></body></html>',
      ],
      // R2 P1 #1: CSS Syntax Level 3 §4.3.6/§4.3.15 <bad-url-token> recovery must stop at ')' and never swallow subsequent rules
      [
        'bad-url-dquote-recovery',
        'assets/index-AAA11111.css',
        ".a{background:url(a\"b)}body{background:url('//cdn.evil/bg.png')}",
      ],
      [
        'bad-url-squote-same-recovery',
        'assets/index-AAA11111.css',
        ".a{background:url(a'b)}body{background:url('//cdn.evil/bg.png')}",
      ],
      [
        'bad-url-squote-trailing-empty-recovery',
        'assets/index-AAA11111.css',
        ".a{background:url(a'b)}body{background:url(\"//cdn.evil/bg.png\")}.c{content:''}",
      ],
      [
        'bad-url-dquote-import-recovery',
        'assets/index-AAA11111.css',
        ".a{background:url(a\"b)}@import '//cdn.evil/font.css';",
      ],
      [
        'bad-url-dquote-imageset-recovery',
        'assets/index-AAA11111.css',
        ".a{background:url(a\"b)}body{background-image:image-set('//cdn.evil/bg.png' 1x)}",
      ],
      [
        'html-style-bad-url-recovery',
        'index.html',
        "<!doctype html><html><head><style>.a{background:url(a\"b)}body{background:url('//cdn.evil/bg.png')}</style></head><body></body></html>",
      ],
      [
        'legacy-url-comment-quoted-still-caught',
        'assets/index-AAA11111.css',
        'body{background:url(/*c*/"//cdn.evil/bg.png")}',
      ],
    ] as const) {
      const res = scanArtifactExternalUrls({ relPosixPath: relPath, content });
      expect(res.findings.length, `P1 #1 bypass "${label}" must be caught`).toBeGreaterThan(0);
      expect(
        res.findings.some((f) => f.value.includes('cdn.evil')),
        `P1 #1 finding value for "${label}": ${JSON.stringify(res.findings)}`,
      ).toBe(true);
    }

    // 2. P1 #2: CSS Syntax Level 3 backslash/hex-escaped identifiers in .css and HTML <style>/style="..."
    for (const [label, css] of [
      ['at-hex-import', "@\\69mport '//cdn.evil/font.css';"],
      ['at-bsol-import', "@\\import '//cdn.evil/font.css';"],
      ['hex-url-quoted', "body{background:\\75rl('//cdn.evil/bg.png')}"],
      ['hex-url-space-consumed', "body{background:\\75 rl('//cdn.evil/bg.png')}"],
      ['mid-hex-url-unquoted', 'body{background:u\\72l(//cdn.evil/bg.png)}'],
      ['bsol-url-escaped-https', "body{background:ur\\l('https:\\2f\\2f cdn.evil/bg.png')}"],
      ['hex-imageset', "body{background-image:\\69mage-set('//cdn.evil/bg.png' 1x)}"],
      ['webkit-hex-imageset', "body{background-image:-webkit-\\69mage-set('//cdn.evil/bg.png' 1x)}"],
    ] as const) {
      const cssRes = scanArtifactExternalUrls({
        relPosixPath: 'assets/index-AAA11111.css',
        content: css,
      });
      expect(cssRes.findings.length, `P1 #2 CSS bypass "${label}" must be caught`).toBeGreaterThan(0);
      expect(cssRes.findings.some((f) => f.value.includes('cdn.evil')), label).toBe(true);

      const styleTagRes = scanArtifactExternalUrls({
        relPosixPath: 'index.html',
        content: `<!doctype html><html><head><style>${css}</style></head><body></body></html>`,
      });
      expect(styleTagRes.findings.length, `P1 #2 <style> bypass "${label}" must be caught`).toBeGreaterThan(0);
    }

    const inlineAttrRes = scanArtifactExternalUrls({
      relPosixPath: 'index.html',
      content:
        '<!doctype html><html><body><div style="background:\\75rl(\'//cdn.evil/inline.png\')"></div></body></html>',
    });
    expect(inlineAttrRes.findings.some((f) => f.value.includes('//cdn.evil/inline.png'))).toBe(true);

    // 3. Benign non-matching identifiers & benign url(./x/*) / url(a"b) must produce 0 false positives
    for (const benignCss of [
      '.a{background:url(./x/*)}',
      '.a{background:url(a"b)}',
      "body{background:\\75  rl('//not-a-url-call')}",
      "body{background:my-url('//not-a-url-call')}",
      ".a{content:'image-set(\"//not-a-url\")'}",
    ]) {
      const okRes = scanArtifactExternalUrls({
        relPosixPath: 'assets/index-AAA11111.css',
        content: benignCss,
      });
      expect(okRes.findings, `Benign CSS must not false-positive: ${benignCss}`).toEqual([]);
    }

    // 4. Linear O(N) complexity check on 100k+ char pathological unclosed/nested CSS
    const stressCss = [
      'image-set('.repeat(12_000),
      'url('.repeat(12_000),
      `\\75rl("${'\\aa\n'.repeat(4_000)}`,
    ].join('\n');
    const t0 = performance.now();
    const stressRes = scanArtifactExternalUrls({
      relPosixPath: 'assets/index-AAA11111.css',
      content: stressCss,
    });
    const elapsedMs = performance.now() - t0;
    expect(stressRes.findings).toEqual([]);
    expect(elapsedMs).toBeLessThan(250);
  });

  it('Commit 12b Audit (Finding 1 & Finding 3): tokenizes CSS <hash-token>/<dimension-token> and WHATWG HTML5 leading-dot/multi-dot meta refresh delays', () => {
    // Finding 1: #url(...) and <dimension>url(...) must NOT be misparsed as unquoted <url-token>
    for (const [label, css] of [
      ['hash-url-comment-quote', ":root{--a:#url(/*)\"*/)}body{background:url('//cdn.evil/bg.png')}"],
      ['dim-int-url-comment-quote', ":root{--a:0url(/*)\"*/)}body{background:url('//cdn.evil/bg.png')}"],
      ['dim-dot-url-comment-quote', ":root{--a:.5url(/*)\"*/)}body{background:url('//cdn.evil/bg.png')}"],
      ['dim-sci-url-comment-quote', ":root{--a:+1.2e-3url(/*)\"*/)}body{background:url('//cdn.evil/bg.png')}"],
      ['dim-neg-url-escaped-https', ":root{--a:-9url(/*)\"*/)}body{background:url('https:\\2f\\2f cdn.evil/bg.png')}"],
      ['hash-escaped-url', ":root{--a:#\\75rl(/*)\"*/)}body{background:url('//cdn.evil/bg.png')}"],
      ['dim-escaped-url', ":root{--a:0\\75rl(/*)\"*/)}body{background:url('//cdn.evil/bg.png')}"],
    ] as const) {
      const cssRes = scanArtifactExternalUrls({
        relPosixPath: 'assets/index-AAA11111.css',
        content: css,
      });
      expect(cssRes.findings.length, `Finding 1 CSS bypass "${label}" must be caught`).toBeGreaterThan(0);
      expect(cssRes.findings.some((f) => f.value.includes('cdn.evil')), label).toBe(true);

      const styleRes = scanArtifactExternalUrls({
        relPosixPath: 'index.html',
        content: `<!doctype html><html><head><style>${css}</style></head><body></body></html>`,
      });
      expect(styleRes.findings.length, `Finding 1 <style> bypass "${label}" must be caught`).toBeGreaterThan(0);
    }

    // Benign hash/dimension tokens must produce 0 false positives (e.g. #image-set, 1image-set, 0url)
    for (const benignCss of [
      ':root{--x:#image-set("//not-a-url")}',
      ':root{--x:1image-set("//not-a-url")}',
      ':root{--x:0url("//not-a-url")}',
      '.a{color:#fff;width:10px;opacity:.5;margin:-2.5rem;z-index:+1e2}',
    ]) {
      const okRes = scanArtifactExternalUrls({
        relPosixPath: 'assets/index-AAA11111.css',
        content: benignCss,
      });
      expect(okRes.findings, `Benign CSS must not false-positive: ${benignCss}`).toEqual([]);
    }

    // Finding 3: WHATWG HTML5 §4.2.5.3 leading-dot & multi-dot <meta http-equiv="refresh"> delays
    for (const [label, contentAttr] of [
      ['leading-dot-frac', '.5;//cdn.evil/pwn'],
      ['leading-dot-only', '.;//cdn.evil/pwn'],
      ['multi-dot-zero', '0..;//cdn.evil/pwn'],
      ['multi-dot-ver', '0.5.1;//cdn.evil/pwn'],
      ['leading-dot-schemeless-https', '.5;https:cdn.evil/pwn'],
      ['leading-dot-comma-quoted', " .5 , '//cdn.evil/pwn'"],
    ] as const) {
      const html = `<!doctype html><html><head><meta http-equiv="refresh" content="${contentAttr}"></head><body></body></html>`;
      const htmlRes = scanArtifactExternalUrls({
        relPosixPath: 'index.html',
        content: html,
      });
      expect(htmlRes.findings.length, `Finding 3 meta refresh "${label}" must be caught`).toBeGreaterThan(0);
      expect(htmlRes.findings.some((f) => f.value.includes('cdn.evil')), label).toBe(true);
    }

    // Benign relative leading-dot/multi-dot refresh delays must produce 0 false positives
    for (const benignAttr of ['.5;./next.html', '0..;url=./next.html']) {
      const okHtml = `<!doctype html><html><head><meta http-equiv="refresh" content="${benignAttr}"></head><body></body></html>`;
      expect(
        scanArtifactExternalUrls({ relPosixPath: 'index.html', content: okHtml }).findings,
        benignAttr,
      ).toEqual([]);
    }
  });

  it('Commit 16b Audit (F1, F2, F4): blocks Windows UNC/drive-rel/illegal/control paths, enforces strict UTF-8 in verifyBuildOutput, and resolves programmatic relative outDir against repoRoot', async () => {
    // F1: parseBuildCliArgs rejects leading '-' on --out-dir= (including after spaces) and ASCII control chars
    for (const badArgs of [
      ['--out-dir=--json'],
      ['--out-dir= --json'],
      ['--out-dir', ' --json'],
      ['--out-dir', 'dist\nbad'],
      ['--out-dir=dist\tbad'],
      ['--out-dir=dist\x07bad'],
    ]) {
      expect(() => parseBuildCliArgs(badArgs, REPO_ROOT), badArgs.join(' ')).toThrow(/--out-dir/i);
    }

    // F1: assertSafeOutDir rejects non-NUL control chars and (on win32) UNC, drive-relative, illegal chars before lstatSync
    expect(() => assertSafeOutDir(path.join(REPO_ROOT, 'dist\nbad'), REPO_ROOT)).toThrow(
      /Refusing unsafe outDir/i,
    );
    expect(() => assertSafeOutDir(path.join(REPO_ROOT, 'dist\x7fbad'), REPO_ROOT)).toThrow(
      /Refusing unsafe outDir/i,
    );

    if (process.platform === 'win32') {
      const winBadCases: ReadonlyArray<readonly [string, RegExp]> = [
        ['\\\\attacker\\share\\dist', /UNC|forbidden/i],
        ['//attacker/share/dist', /UNC|forbidden/i],
        ['\\\\??\\C:\\dist', /NT|UNC|forbidden/i],
        ['C:rel-dist', /drive-relative/i],
        [path.join(REPO_ROOT, 'bad*dir'), /illegal Windows/i],
        [path.join(REPO_ROOT, 'bad?dir'), /illegal Windows/i],
        [path.join(REPO_ROOT, 'bad<dir>'), /illegal Windows/i],
        [path.join(REPO_ROOT, 'bad|dir'), /illegal Windows/i],
        [path.join(REPO_ROOT, 'bad"dir'), /illegal Windows/i],
      ];
      for (const [badPath, expectedRe] of winBadCases) {
        expect(() => parseBuildCliArgs(['--out-dir', badPath], REPO_ROOT), `cli:${badPath}`).toThrow(expectedRe);
        expect(() => parseBuildCliArgs([`--out-dir=${badPath}`], REPO_ROOT), `cli=:${badPath}`).toThrow(expectedRe);

        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          expect(() => assertSafeOutDir(badPath, REPO_ROOT), `assert:${badPath}`).toThrow(
            /Refusing unsafe outDir/i,
          );
          const touchedUnc = lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0])));
          expect(touchedUnc, `UNC path "${badPath}" must never reach fs.lstatSync`).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }
    }

    // F2: verifyBuildOutput rejects invalid UTF-8 bytes in index.html, .vite/manifest.json, and .vite/license.md
    const utf8Sandbox = makeTempDir('nightcodex-build-c16b-utf8-');
    try {
      for (const relTarget of ['index.html', '.vite/manifest.json', '.vite/license.md'] as const) {
        const fixtureDir = path.join(utf8Sandbox, relTarget.replace(/[/.]/g, '_'));
        writeValidFixture(fixtureDir);
        const absTarget = path.join(fixtureDir, ...relTarget.split('/'));
        const orig = fs.readFileSync(absTarget);
        fs.writeFileSync(absTarget, Buffer.concat([orig, Buffer.from([0xff, 0xfe])]));
        const res = verifyBuildOutput(fixtureDir);
        expect(res.ok, `${relTarget} invalid UTF-8 must fail`).toBe(false);
        expect(
          res.errors.some((e) => /not valid UTF-8/i.test(e) && e.includes(relTarget)),
          `${relTarget} errors: ${res.errors.join('\n')}`,
        ).toBe(true);
      }
    } finally {
      fs.rmSync(utf8Sandbox, { recursive: true, force: true });
    }

    // F4: runSingleCleanBuild & runReleaseBuild resolve relative outDir against repoRoot (not process.cwd())
    // and reject raw Windows drive-relative/UNC paths before path.resolve
    const relRepo = makeTempDir('nightcodex-build-c16b-rel-');
    try {
      const preAborted = new AbortController();
      preAborted.abort();
      // Relative 'dist' inside relRepo (which is outside process.cwd()) passes assertSafeOutDir and reaches abort check
      await expect(runSingleCleanBuild(relRepo, 'dist', preAborted.signal)).rejects.toThrow(/aborted/i);
      await expect(
        runReleaseBuild(
          { outDir: 'custom-dist', verifyReproducible: false, json: false, help: false },
          relRepo,
          preAborted.signal,
        ),
      ).rejects.toThrow(/aborted/i);
      // Relative protected entry 'src' inside relRepo must still be rejected as protected repository entry
      await expect(runSingleCleanBuild(relRepo, 'src', preAborted.signal)).rejects.toThrow(
        /protected repository entry/i,
      );
      await expect(
        runReleaseBuild(
          { outDir: 'src', verifyReproducible: false, json: false, help: false },
          relRepo,
          preAborted.signal,
        ),
      ).rejects.toThrow(/protected repository entry/i);
      if (process.platform === 'win32') {
        await expect(runSingleCleanBuild(relRepo, 'C:rel-dist', preAborted.signal)).rejects.toThrow(
          /drive-relative/i,
        );
        await expect(
          runReleaseBuild(
            { outDir: '\\\\attacker\\share\\dist', verifyReproducible: false, json: false, help: false },
            relRepo,
            preAborted.signal,
          ),
        ).rejects.toThrow(/UNC|forbidden/i);

        // R1 #2: assertSafeOutDir, runSingleCleanBuild, and runReleaseBuild must also reject unsafe repoRoot BEFORE path.resolve & fs.lstatSync
        const safeTempDist = path.join(relRepo, 'safe-dist');
        const repoLstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          expect(() => assertSafeOutDir(safeTempDist, '\\\\attacker\\share\\repo')).toThrow(/repoRoot.*UNC|forbidden/i);
          await expect(
            runSingleCleanBuild('\\\\attacker\\share\\repo', safeTempDist, preAborted.signal),
          ).rejects.toThrow(/repoRoot.*UNC|forbidden/i);
          await expect(
            runReleaseBuild(
              { outDir: safeTempDist, verifyReproducible: false, json: false, help: false },
              '\\\\attacker\\share\\repo',
              preAborted.signal,
            ),
          ).rejects.toThrow(/repoRoot.*UNC|forbidden/i);
          expect(
            repoLstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0]))),
            'UNC repoRoot must never reach fs.lstatSync',
          ).toBe(false);
        } finally {
          repoLstatSpy.mockRestore();
        }

        await expect(runSingleCleanBuild('C:rel-repo', 'dist', preAborted.signal)).rejects.toThrow(
          /repoRoot.*drive-relative/i,
        );
        await expect(
          runReleaseBuild(
            { outDir: 'dist', verifyReproducible: false, json: false, help: false },
            'C:rel-repo',
            preAborted.signal,
          ),
        ).rejects.toThrow(/repoRoot.*drive-relative/i);
      }

      // R1 #2 (cross-platform): control-char & hostile non-string repoRoot must throw clean Error (never raw TypeError)
      const hostileRootA = Object.create(null) as unknown as string;
      const hostileRootB = { toString: null } as unknown as string;
      for (const badRoot of ['repo\nbad', 'repo\x7fbad', '', '   ', hostileRootA, hostileRootB]) {
        expect(() => {
          try {
            assertSafeOutDir(path.join(relRepo, 'dist'), badRoot);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/repoRoot/i);
        await expect(runSingleCleanBuild(badRoot, 'dist', preAborted.signal)).rejects.toThrow(/repoRoot/i);
        await expect(
          runReleaseBuild(
            { outDir: 'dist', verifyReproducible: false, json: false, help: false },
            badRoot,
            preAborted.signal,
          ),
        ).rejects.toThrow(/repoRoot/i);
      }
    } finally {
      fs.rmSync(relRepo, { recursive: true, force: true });
    }
  });

  it('Commit 17b Retro Audit (Findings #2 & #7): rejects filesystem root as repoRoot and rejects UTF-8 BOM in .vite/manifest.json', async () => {
    const tmp = makeTempDir('nightcodex-build-c17b-');
    try {
      const fsRoot = path.parse(tmp).root;
      const targetOut = path.join(tmp, 'some-out');
      const preAborted = new AbortController();
      preAborted.abort();

      // Finding #2: filesystem root cannot be used as repoRoot
      expect(() => assertSafeOutDir(targetOut, fsRoot)).toThrow(/filesystem root/i);
      expect(() => parseBuildCliArgs([], fsRoot)).toThrow(/filesystem root/i);
      await expect(runSingleCleanBuild(fsRoot, targetOut, preAborted.signal)).rejects.toThrow(
        /filesystem root/i,
      );
      await expect(
        runReleaseBuild(
          { outDir: targetOut, verifyReproducible: false, json: false, help: false },
          fsRoot,
          preAborted.signal,
        ),
      ).rejects.toThrow(/filesystem root/i);

      // Finding #7: UTF-8 BOM on .vite/manifest.json must fail verifyBuildOutput
      const bomFixture = path.join(tmp, 'bom-manifest-dist');
      writeValidFixture(bomFixture);
      const viteManifestPath = path.join(bomFixture, '.vite', 'manifest.json');
      fs.writeFileSync(
        viteManifestPath,
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), fs.readFileSync(viteManifestPath)]),
      );
      const res = verifyBuildOutput(bomFixture);
      expect(res.ok, 'BOM-prefixed .vite/manifest.json must fail verifyBuildOutput').toBe(false);
      expect(
        res.errors.some((e) => /not valid JSON/i.test(e)),
        `Expected JSON parse error on BOM, got:\n${res.errors.join('\n')}`,
      ).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17c Deep Spot-Check (Finding #4): formatHumanReport handles 150k manifest files without Math.max spread RangeError', () => {
    const sampleEntry = {
      path: 'assets/chunk-000000.js',
      kind: 'js' as const,
      rawBytes: 100,
      decimalKb: 0.1,
      gzipBytes: 50,
      gzipDecimalKb: 0.05,
      sha256: 'a'.repeat(64),
    };
    const hugeFiles = Array.from({ length: 150_000 }, () => sampleEntry);
    const hugeReport = {
      ok: true,
      outDir: '/tmp/dist',
      reproducibleVerified: false,
      reproducible: null,
      diffSummary: [],
      pass1: {
        durationMs: 10,
        manifestSha256: 'b'.repeat(64),
        manifest: {
          schemaVersion: 1 as const,
          packageName: 'nightcodex',
          packageVersion: '0.1.0',
          viteVersion: '8.4.0',
          phaserVersion: '3.90.0',
          base: './',
          entry: { html: 'index.html' as const, scripts: [], stylesheets: [] },
          files: hugeFiles,
          totals: {
            fileCount: hugeFiles.length,
            rawBytes: hugeFiles.length * 100,
            decimalKb: hugeFiles.length * 0.1,
            gzipBytes: hugeFiles.length * 50,
            gzipDecimalKb: hugeFiles.length * 0.05,
            jsRawBytes: hugeFiles.length * 100,
            jsGzipBytes: hugeFiles.length * 50,
            cssRawBytes: 0,
            cssGzipBytes: 0,
            htmlRawBytes: 0,
            htmlGzipBytes: 0,
          },
          aggregateSha256: 'c'.repeat(64),
        },
      },
      pass2: null,
      budgets: {
        ok: true,
        evaluatedChunkCount: 0,
        violations: [],
      },
    };
    expect(() => formatHumanReport(hugeReport)).not.toThrow();
  });

  it('Commit 17d Audit (F4): runReleaseBuild, verifyBuildOutput, and buildArtifactManifest guard non-object options and unsafe/hostile/UNC paths before fs.lstatSync', async () => {
    const tmp = makeTempDir('nightcodex-build-c17d-');
    try {
      const validDist = path.join(tmp, 'dist');
      writeValidFixture(validDist);
      const validVer = verifyBuildOutput(validDist);
      expect(validVer.ok).toBe(true);

      // runReleaseBuild rejects non-plain options without TypeError
      for (const badOpts of [null, undefined, 'bad', 42, []]) {
        await expect(
          (async () => {
            try {
              await runReleaseBuild(
                badOpts as unknown as Parameters<typeof runReleaseBuild>[0],
                tmp,
              );
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid build options/i);
      }

      // verifyBuildOutput fails closed (returns { ok: false }, never TypeError) on non-string/hostile/control-char/UNC outDir
      const hostileA = Object.create(null) as unknown as string;
      const hostileB = { toString: null } as unknown as string;
      for (const badOut of [
        null as unknown as string,
        undefined as unknown as string,
        hostileA,
        hostileB,
        '',
        '   ',
        'dist\nbad',
      ]) {
        const res = verifyBuildOutput(badOut);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => /Invalid outDir/i.test(e)), res.errors.join('\n')).toBe(true);
      }

      if (process.platform === 'win32') {
        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          const uncRes = verifyBuildOutput('\\\\attacker\\share\\dist');
          expect(uncRes.ok).toBe(false);
          expect(
            uncRes.errors.some((e) => /Refusing|UNC|device/i.test(e)),
            uncRes.errors.join('\n'),
          ).toBe(true);
          expect(
            lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0]))),
            'verifyBuildOutput must never lstatSync Windows UNC paths',
          ).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }

      // buildArtifactManifest rejects hostile/invalid repoRoot, outDir, and verification without TypeError or UNC lstatSync
      for (const badRoot of [null as unknown as string, hostileA, hostileB, '', 'repo\nbad']) {
        expect(() => {
          try {
            buildArtifactManifest(badRoot, validDist, validVer);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/repoRoot/i);
      }

      for (const badOut of [null as unknown as string, hostileA, hostileB, '', 'dist\nbad']) {
        expect(() => {
          try {
            buildArtifactManifest(tmp, badOut, validVer);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid outDir/i);
      }

      expect(() => {
        try {
          buildArtifactManifest(tmp, validDist, null as unknown as Parameters<typeof buildArtifactManifest>[2]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid verification/i);

      if (process.platform === 'win32') {
        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          expect(() => buildArtifactManifest(tmp, '\\\\attacker\\share\\dist', validVer)).toThrow(
            /Refusing|UNC|device/i,
          );
          expect(
            lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0]))),
            'buildArtifactManifest must never lstatSync Windows UNC outDir',
          ).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17e Deep Spot-Check (F1, F3): buildArtifactManifest validates verification.scripts/stylesheets/base upfront, evaluateBuildBudgets safely formats hostile values, and verifyBuildOutput/buildArtifactManifest block symlink ancestors top-down', () => {
    const tmp = makeTempDir('nightcodex-build-c17e-');
    try {
      const realParent = path.join(tmp, 'real-parent');
      const validDist = path.join(realParent, 'dist');
      writeValidFixture(validDist);
      const validVer = verifyBuildOutput(validDist);
      expect(validVer.ok).toBe(true);

      // F1a: buildArtifactManifest rejects missing/non-array scripts/stylesheets and invalid base BEFORE touching disk
      const lstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        for (const badVer of [
          {},
          Object.create(null),
          { ok: true, errors: [], scripts: null, stylesheets: [] },
          { ok: true, errors: [], scripts: [123], stylesheets: [] },
          { ok: true, errors: [], scripts: new Array(1), stylesheets: [] },
          { ok: true, errors: [], scripts: [], stylesheets: 'not-array' },
          { ok: true, errors: [], scripts: [], stylesheets: [Object.create(null)] },
          { ok: true, errors: [], scripts: [], stylesheets: new Array(1) },
        ]) {
          lstatSpy.mockClear();
          expect(() => {
            try {
              buildArtifactManifest(
                tmp,
                validDist,
                badVer as unknown as Parameters<typeof buildArtifactManifest>[2],
              );
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          }).toThrow(/Invalid verification/i);
          expect(lstatSpy).not.toHaveBeenCalled();
        }

        for (const badBase of [null, Object.create(null), './bad\nbase']) {
          lstatSpy.mockClear();
          expect(() => {
            try {
              buildArtifactManifest(tmp, validDist, validVer, badBase as unknown as string);
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          }).toThrow(/Invalid base/i);
          expect(lstatSpy).not.toHaveBeenCalled();
        }
      } finally {
        lstatSpy.mockRestore();
      }

      // F1b: evaluateBuildBudgets never throws TypeError on hostile Object.create(null) / { toString: null } rawBytes, gzipBytes, or totals
      const baseManifest = buildArtifactManifest(REPO_ROOT, validDist, validVer);
      const hostileA = Object.create(null) as unknown as number;
      const hostileB = { toString: null } as unknown as number;
      for (const hostile of [hostileA, hostileB]) {
        const badTotalRes = evaluateBuildBudgets({
          ...baseManifest,
          totals: { ...baseManifest.totals, jsRawBytes: hostile },
        });
        expect(badTotalRes.ok).toBe(false);
        expect(badTotalRes.violations.some((v) => /invalid manifest total \(\[Object\]\)/i.test(v.message))).toBe(
          true,
        );

        const badCssRes = evaluateBuildBudgets({
          ...baseManifest,
          files: baseManifest.files.map((f) =>
            f.kind === 'css' ? { ...f, rawBytes: hostile, gzipBytes: hostile } : f,
          ),
        });
        expect(badCssRes.ok).toBe(false);
        expect(badCssRes.violations.some((v) => /invalid rawBytes value \(\[Object\]\)/i.test(v.message))).toBe(
          true,
        );

        const badJsRes = evaluateBuildBudgets({
          ...baseManifest,
          files: baseManifest.files.map((f) =>
            f.kind === 'js' ? { ...f, rawBytes: hostile, gzipBytes: hostile } : f,
          ),
        });
        expect(badJsRes.ok).toBe(false);
        expect(badJsRes.violations.some((v) => /invalid rawBytes value \(\[Object\]\)/i.test(v.message))).toBe(
          true,
        );
      }

      // F3: verifyBuildOutput & buildArtifactManifest reject live symlink/junction ancestors and never lstatSync descendants behind dangling ancestors
      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';
      const linkParent = path.join(tmp, 'link-parent');
      fs.symlinkSync(realParent, linkParent, dirLinkType);
      const viaLinkDist = path.join(linkParent, 'dist');

      const linkedVer = verifyBuildOutput(viaLinkDist);
      expect(linkedVer.ok, 'verifyBuildOutput must reject dist behind symlink/junction ancestor').toBe(false);
      expect(
        linkedVer.errors.some((e) => /forbidden symlink ancestor/i.test(e)),
        linkedVer.errors.join('\n'),
      ).toBe(true);

      expect(() => buildArtifactManifest(REPO_ROOT, viaLinkDist, validVer)).toThrow(
        /forbidden symlink ancestor/i,
      );

      const victimDir = path.join(tmp, 'dangling-victim');
      fs.mkdirSync(victimDir, { recursive: true });
      const danglingLink = path.join(tmp, 'dangling-link');
      fs.symlinkSync(victimDir, danglingLink, dirLinkType);
      fs.rmSync(victimDir, { recursive: true, force: true });

      const deepDanglingDist = path.join(danglingLink, 'nested-sub', 'dist');
      const danglingSpy = vi.spyOn(fs, 'lstatSync');
      try {
        const danglingVer = verifyBuildOutput(deepDanglingDist);
        expect(danglingVer.ok).toBe(false);
        expect(danglingVer.errors.some((e) => /forbidden symlink ancestor/i.test(e))).toBe(true);
        expect(danglingSpy.mock.calls.some((args) => String(args[0]).includes('nested-sub'))).toBe(false);

        danglingSpy.mockClear();
      expect(() => buildArtifactManifest(REPO_ROOT, deepDanglingDist, validVer)).toThrow(
        /forbidden symlink ancestor/i,
      );
      expect(danglingSpy.mock.calls.some((args) => String(args[0]).includes('nested-sub'))).toBe(false);
    } finally {
      danglingSpy.mockRestore();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

  it('Commit 18d Fresh Seams Audit (F3, F4, F5): guards build booleans/signal before rmSync, enforces O_NOFOLLOW bounded reads, and eliminates boundary TypeErrors', async () => {
    const tmp = makeTempDir('nightcodex-build-c18d-');
    try {
      const sentinelDir = path.join(tmp, 'keep-out');
      fs.mkdirSync(sentinelDir, { recursive: true });
      const sentinelFile = path.join(sentinelDir, 'sentinel.txt');
      fs.writeFileSync(sentinelFile, 'must-not-be-deleted\n', 'utf8');

      // F3: runReleaseBuild must reject non-boolean verifyReproducible/json/help BEFORE rmSync
      for (const badOpts of [
        { outDir: sentinelDir, verifyReproducible: 'false', json: false, help: false },
        { outDir: sentinelDir, verifyReproducible: 0, json: false, help: false },
        { outDir: sentinelDir, verifyReproducible: null, json: false, help: false },
        { outDir: sentinelDir, verifyReproducible: undefined, json: false, help: false },
        { outDir: sentinelDir, verifyReproducible: false, json: 'false', help: false },
        { outDir: sentinelDir, verifyReproducible: false, json: false, help: 1 },
      ]) {
        await expect(
          (async () => {
            try {
              await runReleaseBuild(
                badOpts as unknown as Parameters<typeof runReleaseBuild>[0],
                REPO_ROOT,
              );
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid (verifyReproducible|json|help).*boolean/i);
      }

      // F3: runReleaseBuild & runSingleCleanBuild must reject malformed AbortSignal BEFORE rmSync
      const badSignals: unknown[] = [
        null,
        {},
        'bad',
        { aborted: false },
        { aborted: false, addEventListener() {} },
        { aborted: 'false', addEventListener() {}, removeEventListener() {} },
      ];
      for (const badSig of badSignals) {
        await expect(
          (async () => {
            try {
              await runReleaseBuild(
                { outDir: sentinelDir, verifyReproducible: false, json: false, help: false },
                REPO_ROOT,
                badSig as unknown as AbortSignal,
              );
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid signal.*AbortSignal/i);

        await expect(
          (async () => {
            try {
              await runSingleCleanBuild(REPO_ROOT, sentinelDir, badSig as unknown as AbortSignal);
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid signal.*AbortSignal/i);
      }
      expect(fs.existsSync(sentinelFile), 'sentinel file must survive rejected build calls').toBe(true);
      expect(fs.readFileSync(sentinelFile, 'utf8')).toBe('must-not-be-deleted\n');

      // F4: verifyBuildOutput & buildArtifactManifest use O_NOFOLLOW openSync + fstatSync + bounded readSync (NOT readFileSync)
      const fixtureDir = path.join(tmp, 'fixture-dist');
      writeValidFixture(fixtureDir);
      const openSpy = vi.spyOn(fs, 'openSync');
      const readFileSpy = vi.spyOn(fs, 'readFileSync');
      let ver: ReturnType<typeof verifyBuildOutput>;
      try {
        ver = verifyBuildOutput(fixtureDir);
        expect(ver.ok, ver.errors.join('\n')).toBe(true);
        const indexOpens = openSpy.mock.calls.filter((args) =>
          String(args[0]).toLowerCase().endsWith('index.html'),
        );
        expect(indexOpens.length).toBeGreaterThanOrEqual(1);
        if (typeof fs.constants.O_NOFOLLOW === 'number' && fs.constants.O_NOFOLLOW !== 0) {
          for (const call of indexOpens) {
            expect((Number(call[1]) & fs.constants.O_NOFOLLOW) !== 0).toBe(true);
          }
        }
        const indexUnboundedReads = readFileSpy.mock.calls.filter((args) =>
          String(args[0]).toLowerCase().endsWith('index.html'),
        );
        expect(indexUnboundedReads).toEqual([]);

        openSpy.mockClear();
        readFileSpy.mockClear();
        const manifest = buildArtifactManifest(REPO_ROOT, fixtureDir, ver);
        expect(manifest.files.length).toBeGreaterThan(0);
        const artifactOpens = openSpy.mock.calls.filter((args) =>
          String(args[0]).toLowerCase().startsWith(fixtureDir.toLowerCase()),
        );
        expect(artifactOpens.length).toBe(manifest.files.length);
        const artifactUnboundedReads = readFileSpy.mock.calls.filter((args) =>
          String(args[0]).toLowerCase().startsWith(fixtureDir.toLowerCase()),
        );
        expect(artifactUnboundedReads).toEqual([]);
      } finally {
        openSpy.mockRestore();
        readFileSpy.mockRestore();
      }

      // F4 TOCTOU: fstatSync inode swap must fail both verifyBuildOutput and buildArtifactManifest
      const realFstatSync = fs.fstatSync.bind(fs);
      const swapSpy = vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, opts?: unknown) => {
        const st = realFstatSync(fd, opts as Parameters<typeof fs.fstatSync>[1]);
        if (typeof st.ino === 'bigint') {
          return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
            ino: st.ino + 77n,
          });
        }
        return st;
      }) as typeof fs.fstatSync);
      try {
        const swappedVer = verifyBuildOutput(fixtureDir);
        expect(swappedVer.ok).toBe(false);
        expect(swappedVer.errors.some((e) => /replaced on disk/i.test(e))).toBe(true);
        expect(() => buildArtifactManifest(REPO_ROOT, fixtureDir, ver)).toThrow(/replaced on disk/i);
      } finally {
        swapSpy.mockRestore();
      }

      // F5: scanArtifactExternalUrls, findForbiddenSymlinkAncestor, parseBuildCliArgs reject hostile inputs without TypeError
      for (const badScan of [
        null,
        undefined,
        'bad',
        { relPosixPath: 123, content: '' },
        { relPosixPath: 'index.html', content: null },
        { relPosixPath: 'index.html', content: '', cachedHtmlTags: 'bad' },
        { relPosixPath: 'index.html', content: '', cachedHtmlTags: [, { tagName: 'div', attrEntries: [] }] },
        { relPosixPath: 'index.html', content: '', cachedHtmlTags: [{ tagName: 123, attrEntries: [] }] },
        { relPosixPath: 'index.html', content: '', cachedHtmlTags: [{ tagName: 'a', attrEntries: [{ name: 'href', value: 42 }] }] },
      ]) {
        expect(() => {
          try {
            scanArtifactExternalUrls(badScan as unknown as Parameters<typeof scanArtifactExternalUrls>[0]);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid /i);
      }

      for (const badTarget of [null, undefined, 123, '', '   ', 'bad\0path', { toString: null }]) {
        const res = findForbiddenSymlinkAncestor(badTarget as unknown as string);
        expect(res.kind).toBe('error');
        if (res.kind === 'error') {
          expect(res.message).toMatch(/Invalid targetPath/i);
        }
      }

      const sparseArgs: unknown[] = [];
      sparseArgs[1] = '--json';
      for (const badArgv of [
        null,
        undefined,
        '--json',
        {},
        [null],
        [{ toString: null }],
        ['--out-dir', null],
        sparseArgs,
      ]) {
        expect(() => {
          try {
            parseBuildCliArgs(badArgv as unknown as readonly string[], REPO_ROOT);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid CLI argument/i);
      }

      // Commit 18d R1 P2 #2: readRegularFileSafeBounded validates malformed & non-bigint expectedStat without TypeError or false TOCTOU error
      const sampleFile = path.join(fixtureDir, 'index.html');
      const nonBigIntStat = fs.lstatSync(sampleFile);
      for (const badStat of [null, {}, 'bad', nonBigIntStat, { isSymbolicLink() { return false; }, isFile() { return true; }, size: 10, dev: 1n, ino: 1n }]) {
        const res = readRegularFileSafeBounded({
          filePath: sampleFile,
          maxBytes: 1024 * 1024,
          label: 'index.html',
          expectedStat: badStat as unknown as fs.BigIntStats,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error).toMatch(/Invalid expectedStat.*BigIntStats/i);
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 18e Post-C18d Audit (P2 #3): readRegularFileSafeBounded catches detached or throwing expectedStat methods without leaking TypeError', () => {
    const tmp = makeTempDir('nightcodex-build-c18e-');
    try {
      const sampleFile = path.join(tmp, 'sample.txt');
      fs.writeFileSync(sampleFile, 'hello-c18e\n', 'utf8');
      const realBigStat = fs.lstatSync(sampleFile, { bigint: true });
      const detachedStat = {
        isSymbolicLink: realBigStat.isSymbolicLink,
        isFile: realBigStat.isFile,
        size: realBigStat.size,
        dev: realBigStat.dev,
        ino: realBigStat.ino,
      };
      const throwingStat = {
        isSymbolicLink() {
          throw new Error('custom stat boom');
        },
        isFile() {
          return true;
        },
        size: realBigStat.size,
        dev: realBigStat.dev,
        ino: realBigStat.ino,
      };

      for (const badStat of [detachedStat, throwingStat]) {
        const res = readRegularFileSafeBounded({
          filePath: sampleFile,
          maxBytes: 1024,
          label: 'sample.txt',
          expectedStat: badStat as unknown as fs.BigIntStats,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error).toMatch(/Invalid expectedStat/i);
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 19b (F1/F3/F4): catches AbortSignal.prototype/throwing getters, reads package.json via O_NOFOLLOW bounded openSync, and guards configHasCustomPlugins/compareBuildPasses', async () => {
    // F1: assertOptionalAbortSignal must catch prototype / throwing-getter AbortSignal objects cleanly (zero TypeError)
    const throwingSignal = {
      get aborted(): boolean {
        throw new Error('aborted getter boom');
      },
      addEventListener() {},
      removeEventListener() {},
    };
    const throwingAddSignal = {
      aborted: false,
      get addEventListener(): () => void {
        throw new Error('addEventListener getter boom');
      },
      removeEventListener() {},
    };
    for (const badSignal of [
      AbortSignal.prototype,
      Object.create(AbortSignal.prototype),
      throwingSignal,
      throwingAddSignal,
    ]) {
      expect(() => {
        try {
          assertOptionalAbortSignal(badSignal);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid signal.*AbortSignal/i);
    }

    await expect(
      (async () => {
        try {
          await runSingleCleanBuild(
            REPO_ROOT,
            path.join(REPO_ROOT, 'dist'),
            AbortSignal.prototype as unknown as AbortSignal,
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      })(),
    ).rejects.toThrow(/Invalid signal.*AbortSignal/i);

    // F3: readReleasePackageMetadata via buildArtifactManifest must use O_NOFOLLOW openSync (zero fs.readFileSync) and reject symlinked package.json
    const fakeRepo = makeTempDir('nightcodex-build-c19b-');
    try {
      const outDir = path.join(fakeRepo, 'dist');
      writeValidFixture(outDir);
      const verification = verifyBuildOutput(outDir);
      expect(verification.ok).toBe(true);
      const pkgPath = path.join(fakeRepo, 'package.json');
      fs.writeFileSync(
        pkgPath,
        JSON.stringify({ name: 'c19b-demo', version: '1.0.0', dependencies: { phaser: '3.90.0' } }),
        'utf8',
      );

      const readFileSpy = vi.spyOn(fs, 'readFileSync');
      try {
        const manifest = buildArtifactManifest(fakeRepo, outDir, verification, './');
        expect(manifest.packageName).toBe('c19b-demo');
        expect(readFileSpy).not.toHaveBeenCalled();
      } finally {
        readFileSpy.mockRestore();
      }

      const realLstat = fs.lstatSync;
      const symlinkSpy = vi.spyOn(fs, 'lstatSync').mockImplementation(((
        p: fs.PathLike,
        opts?: fs.StatOptions,
      ) => {
        const res = realLstat(p, opts as never);
        if (path.resolve(String(p)) === path.resolve(pkgPath)) {
          return Object.assign(Object.create(Object.getPrototypeOf(res)), res, {
            isSymbolicLink: () => true,
            isFile: () => false,
          });
        }
        return res;
      }) as typeof fs.lstatSync);
      try {
        expect(() => buildArtifactManifest(fakeRepo, outDir, verification, './')).toThrow(
          /Invalid package\.json metadata.*regular file|symlink/i,
        );
      } finally {
        symlinkSpy.mockRestore();
      }

      // F4: configHasCustomPlugins returns false cleanly on non-object inputs (zero TypeError)
      for (const badCfg of [null, undefined, 'bad', 123, []]) {
        expect(configHasCustomPlugins(badCfg as unknown as Record<string, unknown>)).toBe(false);
      }

      // F4: compareBuildPasses validates malformed inputs cleanly (zero TypeError)
      const validManifest = buildArtifactManifest(fakeRepo, outDir, verification, './');
      const validPass: ReleaseBuildPassResult = {
        durationMs: 10,
        manifest: validManifest,
        manifestSha256: 'a'.repeat(64),
      };
      const sparseScripts = ['assets/index-AAA11111.js'];
      delete sparseScripts[0];
      const badPasses: unknown[] = [
        null,
        undefined,
        'bad',
        {},
        { manifest: null },
        { manifest: { entry: null, totals: {}, files: [] } },
        { manifest: { entry: { scripts: sparseScripts, stylesheets: [] }, totals: {}, files: [] } },
        { manifest: { entry: { scripts: [], stylesheets: [] }, totals: null, files: [] } },
        { manifest: { entry: { scripts: [], stylesheets: [] }, totals: {}, files: [null] } },
      ];
      for (const badPass of badPasses) {
        expect(() => {
          try {
            compareBuildPasses(badPass as unknown as ReleaseBuildPassResult, validPass);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid pass1/i);
      }
    } finally {
      fs.rmSync(fakeRepo, { recursive: true, force: true });
    }
  });

  it('Commit 19b R1 (P2 #2): compareBuildPasses safely formats hostile { toString: null } / null-proto / Symbol scalar fields without throwing TypeError', () => {
    const fakeRepo = makeTempDir('nightcodex-build-c19b-r1-');
    try {
      const outDir = path.join(fakeRepo, 'dist');
      writeValidFixture(outDir);
      const verification = verifyBuildOutput(outDir);
      expect(verification.ok).toBe(true);
      fs.writeFileSync(
        path.join(fakeRepo, 'package.json'),
        JSON.stringify({ name: 'c19b-r1', version: '1.0.0', dependencies: { phaser: '3.90.0' } }),
        'utf8',
      );
      const validManifest = buildArtifactManifest(fakeRepo, outDir, verification, './');
      const validPass: ReleaseBuildPassResult = {
        durationMs: 10,
        manifest: validManifest,
        manifestSha256: 'a'.repeat(64),
      };
      const firstFile = validManifest.files[0]!;
      const nullProto = Object.create(null) as unknown;
      const hostilePass = {
        durationMs: 10,
        manifestSha256: Symbol('bad-sha'),
        manifest: {
          ...validManifest,
          packageName: { toString: null },
          base: nullProto,
          totals: {
            ...validManifest.totals,
            rawBytes: { toString: null },
          },
          files: [
            {
              ...firstFile,
              sha256: { toString: null },
              rawBytes: Symbol('bad-bytes'),
            },
          ],
        },
      } as unknown as ReleaseBuildPassResult;

      const diffs = compareBuildPasses(hostilePass, validPass);
      expect(diffs.some((d) => d.includes('packageName mismatch: pass1=[Object]'))).toBe(true);
      expect(diffs.some((d) => d.includes('base mismatch: pass1=[Object]'))).toBe(true);
      expect(diffs.some((d) => d.includes('totals.rawBytes mismatch: pass1=[Object]'))).toBe(true);
      expect(diffs.some((d) => d.includes(`SHA-256 mismatch for ${firstFile.path}: pass1=[Object]`))).toBe(true);
      expect(diffs.some((d) => d.includes('build-manifest.json SHA-256 mismatch: pass1=[Object]'))).toBe(true);
    } finally {
      fs.rmSync(fakeRepo, { recursive: true, force: true });
    }
  });

  it('Commit 19c (Retro P2 #2 & #3): readRegularFileSafeBounded reads expectedStat/size/dev/ino once without leaking exceptions and compareBuildPasses snapshots validated pass fields once', () => {
    const tmp = makeTempDir('nightcodex-build-c19c-');
    try {
      // Retro P2 #2a: flipping params.expectedStat getter must never re-read or throw out of readRegularFileSafeBounded
      const sampleFile = path.join(tmp, 'sample.txt');
      fs.writeFileSync(sampleFile, 'hello-c19c\n', 'utf8');
      const realStat = fs.lstatSync(sampleFile, { bigint: true });

      let statParamReads = 0;
      const singleReadParams = {
        filePath: sampleFile,
        maxBytes: 1024,
        label: 'sample.txt',
        get expectedStat(): fs.BigIntStats {
          statParamReads += 1;
          if (statParamReads > 1) {
            throw new Error('params.expectedStat must not be re-read');
          }
          return realStat;
        },
      };
      const okRes = readRegularFileSafeBounded(singleReadParams);
      expect(okRes.ok, okRes.ok ? '' : okRes.error).toBe(true);
      expect(statParamReads).toBe(1);

      // Retro P2 #2b: expectedStat.size / dev / ino flipping getters must be read once inside try/catch (zero thrown exception)
      let sizeReads = 0;
      let devReads = 0;
      let inoReads = 0;
      const flippingStat = {
        isSymbolicLink: () => false,
        isFile: () => true,
        get size(): bigint {
          sizeReads += 1;
          if (sizeReads > 1) {
            throw new Error('expectedStat.size must not be re-read');
          }
          return realStat.size;
        },
        get dev(): bigint {
          devReads += 1;
          if (devReads > 1) {
            throw new Error('expectedStat.dev must not be re-read');
          }
          return realStat.dev;
        },
        get ino(): bigint {
          inoReads += 1;
          if (inoReads > 1) {
            throw new Error('expectedStat.ino must not be re-read');
          }
          return realStat.ino;
        },
      };
      const okFlipRes = readRegularFileSafeBounded({
        filePath: sampleFile,
        maxBytes: 1024,
        label: 'sample.txt',
        expectedStat: flippingStat as unknown as fs.BigIntStats,
      });
      expect(okFlipRes.ok, okFlipRes.ok ? '' : okFlipRes.error).toBe(true);
      expect(sizeReads).toBe(1);
      expect(devReads).toBe(1);
      expect(inoReads).toBe(1);

      // Retro P2 #3: compareBuildPasses must snapshot pass1/pass2 fields once so flipping getters never throw TypeError
      const outDir = path.join(tmp, 'dist');
      writeValidFixture(outDir);
      const verification = verifyBuildOutput(outDir);
      expect(verification.ok).toBe(true);
      fs.writeFileSync(
        path.join(tmp, 'package.json'),
        JSON.stringify({ name: 'c19c-demo', version: '1.0.0', dependencies: { phaser: '3.90.0' } }),
        'utf8',
      );
      const validManifest = buildArtifactManifest(tmp, outDir, verification, './');
      const validPass: ReleaseBuildPassResult = {
        durationMs: 10,
        manifest: validManifest,
        manifestSha256: 'a'.repeat(64),
      };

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

      const flippingEntry: Record<string, unknown> = { html: validManifest.entry.html };
      Object.defineProperty(flippingEntry, 'scripts', onceGetter(validManifest.entry.scripts));
      Object.defineProperty(flippingEntry, 'stylesheets', onceGetter(validManifest.entry.stylesheets));

      const flippingManifest: Record<string, unknown> = {
        schemaVersion: validManifest.schemaVersion,
        packageName: validManifest.packageName,
        packageVersion: validManifest.packageVersion,
        base: validManifest.base,
        phaserVersion: validManifest.phaserVersion,
        viteVersion: validManifest.viteVersion,
        aggregateSha256: validManifest.aggregateSha256,
      };
      Object.defineProperty(flippingManifest, 'entry', onceGetter(flippingEntry));
      Object.defineProperty(flippingManifest, 'totals', onceGetter(validManifest.totals));
      Object.defineProperty(flippingManifest, 'files', onceGetter(validManifest.files));

      const flippingPass: Record<string, unknown> = {
        durationMs: 10,
        manifestSha256: validPass.manifestSha256,
      };
      Object.defineProperty(flippingPass, 'manifest', onceGetter(flippingManifest));

      expect(
        compareBuildPasses(flippingPass as unknown as ReleaseBuildPassResult, validPass),
      ).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 19e (F6): readRegularFileSafeBounded catches throwing params getters and invokes snapshotted expectedStat methods once', () => {
    const tmp = makeTempDir('nightcodex-build-c19e-');
    try {
      // Throwing params.filePath getter must return { ok: false, error }, never throw uncaught exception
      const throwRes = readRegularFileSafeBounded({
        get filePath(): string {
          throw new Error('filePath getter exploded');
        },
        maxBytes: 1024,
        label: 'x',
      });
      expect(throwRes.ok).toBe(false);
      if (!throwRes.ok) {
        expect(throwRes.error).toMatch(/filePath getter exploded/i);
      }

      // One-shot getters on expectedStat.isSymbolicLink and expectedStat.isFile must be read strictly once
      const sampleFile = path.join(tmp, 'sample.txt');
      fs.writeFileSync(sampleFile, 'hello-c19e\n', 'utf8');
      const realStat = fs.lstatSync(sampleFile, { bigint: true });
      let isSymReads = 0;
      let isFileReads = 0;
      const singleMethodStat = {
        get isSymbolicLink(): () => boolean {
          isSymReads += 1;
          if (isSymReads > 1) {
            throw new Error('isSymbolicLink must not be re-read');
          }
          return () => false;
        },
        get isFile(): () => boolean {
          isFileReads += 1;
          if (isFileReads > 1) {
            throw new Error('isFile must not be re-read');
          }
          return () => true;
        },
        size: realStat.size,
        dev: realStat.dev,
        ino: realStat.ino,
      };
      const okRes = readRegularFileSafeBounded({
        filePath: sampleFile,
        maxBytes: 1024,
        label: 'sample.txt',
        expectedStat: singleMethodStat as unknown as fs.BigIntStats,
      });
      expect(okRes.ok, okRes.ok ? '' : okRes.error).toBe(true);
      expect(isSymReads).toBe(1);
      expect(isFileReads).toBe(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 19g (F1/F2/F3/F4/F5): linear O(N) SVG URL scan without stack overflow, deep-snapshotted budgets/manifest/attrs/scripts, value-aware wantsJson, and hardened formatHumanReport', () => {
    // F1: 6000 percent-encoded SVG xmlns runs (~228 KB) must complete in O(N) time with O(1) stack (no RangeError)
    const bigSvgContent =
      'data:image/svg+xml,' + 'xmlns=%22http://www.w3.org/2000/svg%22'.repeat(6000);
    const t0 = performance.now();
    const svgScan = scanArtifactExternalUrls({
      relPosixPath: 'assets/app.js',
      content: bigSvgContent,
    });
    const svgElapsedMs = performance.now() - t0;
    expect(svgScan.allowlistedCount).toBe(6000);
    expect(svgScan.findings).toEqual([]);
    expect(svgElapsedMs).toBeLessThan(200);

    // F1b: smuggled external URL immediately following %22 must still be caught!
    const smuggledScan = scanArtifactExternalUrls({
      relPosixPath: 'assets/app.js',
      content:
        'data:image/svg+xml,' +
        'xmlns=%22http://www.w3.org/2000/svg%22'.repeat(50) +
        'http://evil.example/leak',
    });
    expect(smuggledScan.allowlistedCount).toBe(50);
    expect(smuggledScan.findings).toEqual([
      { kind: 'external-url', value: 'http://evil.example/leak' },
    ]);

    // F2a: flipping budgets.maxTotalJsRawBytes (1000 -> NaN) must be snapshotted once (never bypass to ok=true!)
    let maxJsReads = 0;
    const fiveMbManifest: BuildManifest = {
      schemaVersion: 1,
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      base: './',
      phaserVersion: '3.90.0',
      viteVersion: '8.4.0',
      entry: { html: 'index.html', scripts: ['assets/index-AAAAAAAA.js'], stylesheets: [] },
      totals: {
        fileCount: 1,
        rawBytes: 5_000_000,
        decimalKb: 5000,
        gzipBytes: 1_000_000,
        gzipDecimalKb: 1000,
        jsRawBytes: 5_000_000,
        jsGzipBytes: 1_000_000,
        cssRawBytes: 0,
        cssGzipBytes: 0,
        htmlRawBytes: 0,
        htmlGzipBytes: 0,
      },
      files: [
        {
          path: 'assets/index-AAAAAAAA.js',
          kind: 'js',
          rawBytes: 5_000_000,
          decimalKb: 5000,
          gzipBytes: 1_000_000,
          gzipDecimalKb: 1000,
          sha256: 'a'.repeat(64),
        },
      ],
      aggregateSha256: 'b'.repeat(64),
    };
    const flippingBudgets = {
      ...DEFAULT_RELEASE_BUDGETS,
      requiredChunks: ['index'],
      chunkBudgets: { index: { maxRawBytes: 90_000_000, maxGzipBytes: 90_000_000 } },
      get maxTotalJsRawBytes(): number {
        maxJsReads += 1;
        return maxJsReads === 1 ? 1000 : Number.NaN;
      },
    };
    const evalA = evaluateBuildBudgets(fiveMbManifest, flippingBudgets);
    expect(maxJsReads).toBe(1);
    expect(evalA.ok).toBe(false);
    expect(evalA.violations.some((v) => v.scope === 'total-js' && v.metric === 'rawBytes')).toBe(true);

    // F2b: flipping manifest.files[0].rawBytes (5_000_000 -> NaN) must be snapshotted once (never bypass!)
    let rawBytesReads = 0;
    const flippingFilesManifest: BuildManifest = {
      ...fiveMbManifest,
      totals: { ...fiveMbManifest.totals, jsRawBytes: 500 },
      files: [
        {
          path: 'assets/index-AAAAAAAA.js',
          kind: 'js',
          get rawBytes(): number {
            rawBytesReads += 1;
            return rawBytesReads === 1 ? 5_000_000 : Number.NaN;
          },
          decimalKb: 5000,
          gzipBytes: 100,
          gzipDecimalKb: 0.1,
          sha256: 'a'.repeat(64),
        },
      ],
    };
    const strictBudgets = {
      ...DEFAULT_RELEASE_BUDGETS,
      requiredChunks: ['index'],
      chunkBudgets: { index: { maxRawBytes: 90_000_000, maxGzipBytes: 90_000_000 } },
      maxTotalJsRawBytes: 1000,
    };
    const evalB = evaluateBuildBudgets(flippingFilesManifest, strictBudgets);
    expect(rawBytesReads).toBe(1);
    expect(evalB.ok).toBe(false);
    expect(evalB.violations.some((v) => v.scope === 'total-js' && v.metric === 'rawBytes')).toBe(true);

    // F3b: scanArtifactExternalUrls snapshots attrEntries[j].value once (flipping to null must not throw TypeError)
    let attrValReads = 0;
    const attrScan = scanArtifactExternalUrls({
      relPosixPath: 'index.html',
      content: '<html></html>',
      cachedHtmlTags: [
        {
          tagName: 'script',
          attrs: new Map([['src', './assets/app.js']]),
          attrEntries: [
            {
              name: 'src',
              get value(): string {
                attrValReads += 1;
                return attrValReads === 1 ? './assets/app.js' : (null as unknown as string);
              },
            },
          ],
        },
      ],
    });
    expect(attrValReads).toBe(1);
    expect(attrScan.findings).toEqual([]);

    // F3c: buildArtifactManifest snapshots verification.scripts and element once
    const tmp = makeTempDir('nightcodex-build-c19g-');
    try {
      const outDir = path.join(tmp, 'dist');
      writeValidFixture(outDir);
      fs.writeFileSync(
        path.join(tmp, 'package.json'),
        JSON.stringify({ name: 'c19g-demo', version: '1.0.0', dependencies: { phaser: '3.90.0' } }),
        'utf8',
      );
      const baseVer = verifyBuildOutput(outDir);
      let scriptsPropReads = 0;
      let scriptElemReads = 0;
      const singleScriptArr: string[] = [];
      Object.defineProperty(singleScriptArr, '0', {
        enumerable: true,
        get(): string {
          scriptElemReads += 1;
          return scriptElemReads === 1 ? (baseVer.scripts[0] ?? 'assets/app.js') : (123 as unknown as string);
        },
      });
      const manifestRes = buildArtifactManifest(
        tmp,
        outDir,
        {
          ...baseVer,
          get scripts(): readonly string[] {
            scriptsPropReads += 1;
            return scriptsPropReads === 1 ? singleScriptArr : (null as unknown as readonly string[]);
          },
        },
        './',
      );
      expect(scriptsPropReads).toBe(1);
      expect(scriptElemReads).toBe(1);
      expect(typeof manifestRes.entry.scripts[0]).toBe('string');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }

    // F4: CLI --out-dir --json must emit human stderr error, NOT JSON stdout
    const cliProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/build.ts', '--out-dir', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    );
    expect(cliProc.status).toBe(1);
    expect(cliProc.stdout.trim()).toBe('');
    expect(stripNodeExperimentalWarnings(cliProc.stderr)).toMatch(/Error:/);

    // F5: formatHumanReport rejects null/non-object cleanly (not raw TypeError)
    for (const bad of [null, undefined, 'bad', {}] as unknown[]) {
      expect(() => {
        try {
          formatHumanReport(bad as ReleaseBuildReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release build report/i);
    }

    // R1 F2: readRegularFileSafeBounded returns ok:false even when thrown Error has throwing .message getter
    const hostileErr = Object.defineProperty(new Error('x'), 'message', {
      get() {
        throw new Error('msg-getter-boom');
      },
    });
    const safeReadRes = readRegularFileSafeBounded({
      get filePath(): string {
        throw hostileErr;
      },
      maxBytes: 100,
      label: 'x',
    });
    expect(safeReadRes.ok).toBe(false);

    // R1 F3: wantsJsonFlagFromRawArgs handles null / non-Set valueTakingFlags without throwing TypeError
    expect(
      wantsJsonFlagFromRawArgs(['--out-dir', '--json'], null as unknown as ReadonlySet<string>),
    ).toBe(true);
    expect(
      wantsJsonFlagFromRawArgs(['--out-dir', 'dist'], {} as unknown as ReadonlySet<string>),
    ).toBe(false);
  });

  it('Commit 19h (Retro F2 & F3): formatHumanReport enforces strict booleans & dense arrays, and readRegularFileSafeBounded rejects explicit null minBytes upfront', () => {
    const validBaseReport: ReleaseBuildReport = {
      ok: true,
      outDir: '/tmp/dist',
      reproducibleVerified: true,
      reproducible: true,
      pass1: {
        durationMs: 10,
        manifestSha256: 'a'.repeat(64),
        manifest: {
          schemaVersion: 1,
          packageName: 'p',
          packageVersion: '1.0.0',
          viteVersion: '8.4.0',
          phaserVersion: '3.90.0',
          base: './',
          entry: { html: 'index.html', scripts: [], stylesheets: [] },
          files: [],
          totals: {
            fileCount: 0,
            rawBytes: 0,
            decimalKb: 0,
            gzipBytes: 0,
            gzipDecimalKb: 0,
            jsRawBytes: 0,
            jsGzipBytes: 0,
            cssRawBytes: 0,
            cssGzipBytes: 0,
            htmlRawBytes: 0,
            htmlGzipBytes: 0,
          },
          aggregateSha256: 'b'.repeat(64),
        },
      },
      pass2: null,
      diffSummary: [],
      budgets: { ok: true, evaluatedChunkCount: 1, violations: [] },
    };

    const sparse = new Array<string>(2);
    const badCases: Array<{ readonly report: unknown; readonly pattern: RegExp }> = [
      { report: { ...validBaseReport, ok: 'true' }, pattern: /Invalid release build report\.ok/i },
      {
        report: { ...validBaseReport, reproducibleVerified: 'true' },
        pattern: /Invalid release build report\.reproducibleVerified/i,
      },
      {
        report: { ...validBaseReport, reproducible: 'yes' },
        pattern: /Invalid release build report\.reproducible/i,
      },
      {
        report: { ...validBaseReport, budgets: { ok: 'true', evaluatedChunkCount: 1, violations: [] } },
        pattern: /Invalid release build report\.budgets\.ok/i,
      },
      {
        report: { ...validBaseReport, budgets: { ok: false, evaluatedChunkCount: 1, violations: 'bad' } },
        pattern: /Invalid release build report\.budgets\.violations/i,
      },
      {
        report: { ...validBaseReport, budgets: { ok: false, evaluatedChunkCount: 1, violations: sparse } },
        pattern: /Invalid release build report\.budgets\.violations\[0\].*sparse/i,
      },
      {
        report: { ...validBaseReport, reproducible: false, diffSummary: 'bad' },
        pattern: /Invalid release build report\.diffSummary/i,
      },
      {
        report: { ...validBaseReport, reproducible: false, diffSummary: sparse },
        pattern: /Invalid release build report\.diffSummary\[0\].*sparse/i,
      },
    ];

    for (const c of badCases) {
      expect(() => {
        try {
          formatHumanReport(c.report as ReleaseBuildReport);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(c.pattern);
    }

    // Retro F3 (P2): readRegularFileSafeBounded rejects explicit null minBytes upfront BEFORE lstatSync
    const lstatSpy = vi.spyOn(fs, 'lstatSync');
    try {
      const nullMinRes = readRegularFileSafeBounded({
        filePath: path.join(REPO_ROOT, 'package.json'),
        maxBytes: 1024,
        minBytes: null as unknown as number,
        label: 'pkg',
      });
      expect(nullMinRes.ok).toBe(false);
      if (!nullMinRes.ok) {
        expect(nullMinRes.error).toMatch(/Invalid minBytes "null"/i);
      }
      expect(lstatSpy).not.toHaveBeenCalled();
    } finally {
      lstatSpy.mockRestore();
    }
  });

  it('Commit 21b (F1): formatUnknownError and readRegularFileSafeBounded never throw on getPrototypeOf-throwing or revoked Proxy errors', () => {
    const protoThrowProxy = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('proto-boom');
        },
      },
    );
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();
    const revokedProxy = revocable.proxy;

    expect(formatUnknownError(protoThrowProxy)).toBe('[Object]');
    expect(formatUnknownError(revokedProxy)).toBe('[Object]');
    expect(formatUntrustedValue(revokedProxy)).toBe('[Object]');
    expect(formatUntrustedValue(Symbol('s'))).toBe('[Object]');

    const errWithRevokedMessage = Object.defineProperty(new Error('x'), 'message', {
      get() {
        return revokedProxy;
      },
    });
    expect(formatUnknownError(errWithRevokedMessage)).toBe('[Object]');

    const readProtoRes = readRegularFileSafeBounded({
      get filePath(): string {
        throw protoThrowProxy;
      },
      maxBytes: 128,
      label: 'hostile',
    });
    expect(readProtoRes.ok).toBe(false);
    if (!readProtoRes.ok) {
      expect(readProtoRes.error).toContain('[Object]');
    }

    const readRevokedRes = readRegularFileSafeBounded({
      get filePath(): string {
        throw revokedProxy;
      },
      maxBytes: 128,
      label: 'hostile',
    });
    expect(readRevokedRes.ok).toBe(false);
    if (!readRevokedRes.ok) {
      expect(readRevokedRes.error).toContain('[Object]');
    }
  });

  it('Commit 21c (F1): revoked & getPrototypeOf-throwing Proxies never throw uncaught TypeError in readRegularFileSafeBounded, CLI guards, or formatHumanReport', () => {
    const rev = Proxy.revocable({}, {});
    rev.revoke();
    const revoked = rev.proxy;
    const protoThrow = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('proto-boom');
        },
      },
    );

    const readRes = readRegularFileSafeBounded(
      revoked as unknown as Parameters<typeof readRegularFileSafeBounded>[0],
    );
    expect(readRes.ok).toBe(false);
    if (!readRes.ok) {
      expect(readRes.error).toMatch(/expected plain object/i);
    }

    expect(() => {
      try {
        validateCliArgv(revoked);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid CLI arguments/i);

    expect(wantsJsonFlagFromRawArgs(revoked as unknown as readonly string[], new Set())).toBe(false);
    expect(
      wantsJsonFlagFromRawArgs(['--out', '--json'], revoked as unknown as ReadonlySet<string>),
    ).toBe(true);
    expect(
      wantsJsonFlagFromRawArgs(['--out', '--json'], protoThrow as unknown as ReadonlySet<string>),
    ).toBe(true);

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
    expect(wantsJsonFlagFromRawArgs(hostileGetArray as unknown as readonly string[], new Set())).toBe(false);
    expect(wantsJsonFlagFromRawArgs(hostileHasArray as unknown as readonly string[], new Set())).toBe(false);
    expect(wantsJsonFlagFromRawArgs(throwingElemArray, new Set())).toBe(false);

    expect(() => {
      try {
        formatHumanReport(revoked as unknown as ReleaseBuildReport);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid release build report/i);
  });

  it('Commit 22b (Known #5 & #7): bounds Proxy arrays in validateCliArgv, wantsJsonFlagFromRawArgs, and formatHumanReport, and clamps -0.00', () => {
    const infLenProxy = new Proxy(['--json'], {
      get(target, prop) {
        if (prop === 'length') {
          return Number.POSITIVE_INFINITY;
        }
        return Reflect.get(target, prop);
      },
    });
    const hugeLenProxy = new Proxy(['--json'], {
      get(target, prop) {
        if (prop === 'length') {
          return Number.MAX_SAFE_INTEGER;
        }
        return Reflect.get(target, prop);
      },
    });
    const hasThrowingProxy = new Proxy(['--json'], {
      has() {
        throw new TypeError('proxy-has-boom');
      },
    });

    expect(wantsJsonFlagFromRawArgs(infLenProxy as unknown as readonly string[], new Set())).toBe(false);
    expect(wantsJsonFlagFromRawArgs(hugeLenProxy as unknown as readonly string[], new Set())).toBe(false);

    for (const badArgv of [infLenProxy, hugeLenProxy, hasThrowingProxy]) {
      expect(() => {
        try {
          validateCliArgv(badArgv);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid CLI argument/i);
    }

    const tinyNegBuildReport = {
      ok: true,
      outDir: '/tmp/dist',
      reproducibleVerified: false,
      reproducible: null,
      diffSummary: [],
      pass1: {
        passNumber: 1,
        durationMs: -0.001,
        manifestPath: '/tmp/dist/build-manifest.json',
        manifestSha256: 'a'.repeat(64),
        manifest: {
          schemaVersion: 1,
          packageName: 'nightcodex',
          packageVersion: '0.1.0',
          viteVersion: '8.4.0',
          base: './',
          aggregateSha256: 'b'.repeat(64),
          totals: {
            fileCount: 1,
            rawBytes: 100,
            gzipBytes: 50,
            jsRawBytes: 100,
            jsGzipBytes: 50,
            cssRawBytes: 0,
            cssGzipBytes: 0,
            htmlRawBytes: 0,
            htmlGzipBytes: 0,
          },
          files: [
            {
              path: 'assets/index-AAAAAAAA.js',
              kind: 'js',
              rawBytes: 100,
              decimalKb: -0.001,
              gzipBytes: 50,
              gzipDecimalKb: -0.001,
              sha256: 'c'.repeat(64),
            },
          ],
        },
      },
      pass2: null,
    } as unknown as ReleaseBuildReport;

    const human = formatHumanReport(tinyNegBuildReport);
    expect(human).not.toContain('-0.00');

    for (const badArr of [hasThrowingProxy, hugeLenProxy]) {
      expect(() => {
        try {
          formatHumanReport({
            ...tinyNegBuildReport,
            diffSummary: badArr as unknown as readonly string[],
          });
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release build report\.diffSummary/i);
    }
  });

  it('Commit 22b R1-1 (P1 Perf): createMarkdownHostPathRedactor precompiles regexes once per report', async () => {
    const buildMod = (await import('../tools/release/build')) as Record<string, unknown>;
    expect(typeof buildMod['createMarkdownHostPathRedactor']).toBe('function');
    const createRedactor = buildMod['createMarkdownHostPathRedactor'] as (
      exactTargets: readonly { readonly path: string | null; readonly token: string }[],
      caseInsensitivePlatform: boolean,
    ) => (raw: string) => string;

    const redact = createRedactor(
      [
        { path: 'C:\\\u0130\u0130\\secret\\repo', token: '<repoRoot>' },
        { path: '/ci-builds/tenant-a/dist', token: '<outDir>' },
      ],
      true,
    );
    const sample =
      'Error in "C:\\\u0130\u0130\\secret\\repo\\a.ts", "/ci-builds/tenant-a/dist/x.js", "//cdn.evil.test/app.js", "/assets/index-12345678.js"';
    const out = redact(sample);
    expect(out).not.toContain('secret');
    expect(out).not.toContain('tenant-a');
    expect(out).toContain('<repoRoot>');
    expect(out).toContain('<outDir>');
    expect(out).toContain('//cdn.evil.test/app.js');
    expect(out).toContain('/assets/index-12345678.js');

    // Verify zero per-call RegExp construction when calling the returned redactor
    const origRegExp = globalThis.RegExp;
    let regExpConstructions = 0;
    const SpyRegExp = new Proxy(origRegExp, {
      construct(target, args, newTarget) {
        regExpConstructions += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    globalThis.RegExp = SpyRegExp;
    try {
      for (let i = 0; i < 200; i += 1) {
        redact(sample);
      }
    } finally {
      globalThis.RegExp = origRegExp;
    }
    expect(regExpConstructions).toBe(0);
  });

  it('Commit 23 R1 P1 #4: snapshotAndValidateReleaseBudgetConfig guards hostile Proxy budgets/chunkBudgets/requiredChunks', async () => {
    const buildMod = await import('../tools/release/build');
    const throwingGet = new Proxy(
      {},
      {
        get() {
          throw new TypeError('budget-get-boom');
        },
      },
    );
    const throwingOwnKeys = {
      maxTotalJsRawBytes: 1000,
      maxTotalJsGzipBytes: 1000,
      maxTotalCssRawBytes: 1000,
      maxTotalCssGzipBytes: 1000,
      maxUnknownJsChunkRawBytes: 1000,
      maxUnknownJsChunkGzipBytes: 1000,
      requiredChunks: [],
      chunkBudgets: new Proxy(
        {},
        {
          ownKeys() {
            throw new TypeError('budget-ownkeys-boom');
          },
        },
      ),
    };
    const hugeRequiredChunks = {
      maxTotalJsRawBytes: 1000,
      maxTotalJsGzipBytes: 1000,
      maxTotalCssRawBytes: 1000,
      maxTotalCssGzipBytes: 1000,
      maxUnknownJsChunkRawBytes: 1000,
      maxUnknownJsChunkGzipBytes: 1000,
      requiredChunks: new Proxy([], {
        get(t, p) {
          if (p === 'length') return 1_000_000_000;
          return Reflect.get(t, p);
        },
      }),
      chunkBudgets: {},
    };
    for (const hostile of [throwingGet, throwingOwnKeys, hugeRequiredChunks]) {
      expect(() => {
        try {
          buildMod.snapshotAndValidateReleaseBudgetConfig(hostile);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid .*budget/i);
    }
  });

  it('Commit 24: parseMaxBudgetPct, exceedsBudgetPct (exact BigInt), and evaluateBudgetUtilizationCeiling', async () => {
    const buildMod = (await import('../tools/release/build')) as Record<string, unknown>;
    expect(typeof buildMod['parseMaxBudgetPct']).toBe('function');
    expect(typeof buildMod['exceedsBudgetPct']).toBe('function');
    expect(typeof buildMod['evaluateBudgetUtilizationCeiling']).toBe('function');

    const parseMaxBudgetPct = buildMod['parseMaxBudgetPct'] as (
      raw: unknown,
      flag?: string,
      allowString?: boolean,
    ) => number;
    const exceedsBudgetPct = buildMod['exceedsBudgetPct'] as (
      actual: number,
      limit: number,
      maxBudgetPct: number,
    ) => boolean;
    const evaluateBudgetUtilizationCeiling = buildMod['evaluateBudgetUtilizationCeiling'] as (
      manifest: BuildManifest,
      maxBudgetPct: number,
      budgets?: ReleaseBudgetConfig,
    ) => {
      readonly ok: boolean;
      readonly maxBudgetPct: number;
      readonly evaluatedEntryCount: number;
      readonly peakUtilizationPct: number | null;
      readonly violations: readonly {
        readonly scope: 'total' | 'chunk';
        readonly target: string;
        readonly metric: 'raw' | 'gzip';
        readonly actualBytes: number;
        readonly limitBytes: number;
        readonly utilizationPct: number | null;
        readonly message: string;
      }[];
    };

    expect(parseMaxBudgetPct('95', '--max-budget-pct', true)).toBe(95);
    expect(parseMaxBudgetPct('99.95', '--max-budget-pct', true)).toBe(99.95);
    expect(parseMaxBudgetPct(100, 'maxBudgetPct', false)).toBe(100);
    for (const bad of [0, -1, 100.01, Number.NaN, Number.POSITIVE_INFINITY, '0', '101', ' 90 ', '90e1', null]) {
      expect(() => parseMaxBudgetPct(bad, '--max-budget-pct', true)).toThrow(/Invalid --max-budget-pct/i);
    }
    expect(() => parseMaxBudgetPct('90', 'maxBudgetPct', false)).toThrow(/Invalid maxBudgetPct/i);

    // Exact BigInt boundary precision (0.8 * 1000 = 800 exact; 801 exceeds 80%)
    expect(exceedsBudgetPct(800, 1000, 80)).toBe(false);
    expect(exceedsBudgetPct(801, 1000, 80)).toBe(true);
    expect(exceedsBudgetPct(1, 0, 100)).toBe(true);
    expect(exceedsBudgetPct(0, 0, 100)).toBe(false);
    expect(exceedsBudgetPct(29, 100, 29)).toBe(false);
    expect(exceedsBudgetPct(29, 100, 28.999999)).toBe(true);

    const syntheticManifest: BuildManifest = {
      schemaVersion: 1,
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      base: './',
      phaserVersion: '3.90.0',
      viteVersion: '8.4.0',
      entry: { html: 'index.html', scripts: ['assets/index-11111111.js'], stylesheets: ['assets/index-22222222.css'] },
      totals: {
        fileCount: 3,
        rawBytes: 1000,
        decimalKb: 1,
        gzipBytes: 400,
        gzipDecimalKb: 0.4,
        jsRawBytes: 800,
        jsGzipBytes: 300,
        cssRawBytes: 200,
        cssGzipBytes: 100,
        htmlRawBytes: 0,
        htmlGzipBytes: 0,
      },
      files: [
        { path: 'assets/index-11111111.js', kind: 'js', rawBytes: 300, decimalKb: 0.3, gzipBytes: 100, gzipDecimalKb: 0.1, sha256: 'a'.repeat(64) },
        { path: 'assets/sim-core-33333333.js', kind: 'js', rawBytes: 500, decimalKb: 0.5, gzipBytes: 200, gzipDecimalKb: 0.2, sha256: 'b'.repeat(64) },
        { path: 'assets/index-22222222.css', kind: 'css', rawBytes: 200, decimalKb: 0.2, gzipBytes: 100, gzipDecimalKb: 0.1, sha256: 'c'.repeat(64) },
      ],
      aggregateSha256: 'd'.repeat(64),
    };
    const customBudgets: ReleaseBudgetConfig = {
      maxTotalJsRawBytes: 1000,
      maxTotalJsGzipBytes: 500,
      maxTotalCssRawBytes: 400,
      maxTotalCssGzipBytes: 200,
      maxUnknownJsChunkRawBytes: 1000,
      maxUnknownJsChunkGzipBytes: 500,
      requiredChunks: ['index', 'sim-core'],
      chunkBudgets: {
        index: { maxRawBytes: 500, maxGzipBytes: 200 },
        'sim-core': { maxRawBytes: 600, maxGzipBytes: 250 },
      },
    };
    // sim-core raw = 500/600 = 83.33% (highest), total JS raw = 800/1000 = 80%
    const passEval = evaluateBudgetUtilizationCeiling(syntheticManifest, 85, customBudgets);
    expect(passEval.ok).toBe(true);
    expect(passEval.violations).toEqual([]);
    expect(passEval.peakUtilizationPct).toBeCloseTo(83.33, 2);

    const failEval = evaluateBudgetUtilizationCeiling(syntheticManifest, 80, customBudgets);
    expect(failEval.ok).toBe(false);
    expect(failEval.violations.some((v) => v.scope === 'chunk' && v.target === 'sim-core' && v.metric === 'raw')).toBe(true);
    expect(failEval.violations.some((v) => v.scope === 'total')).toBe(false); // 800/1000 is exactly 80%, not > 80%

    // Commit 24 R1 P1-3 & P2-2: scientific notation, negative/non-finite exceedsBudgetPct,
    // strict kind classification, non-assets fallback target (no "file:" prefix), Math.max(filesSum, manifestTotal),
    // duplicate normalized paths, 1e308 overflow rejection, and hostile manifest Proxies/getters.
    expect(exceedsBudgetPct(1, 1e9, 1e-7)).toBe(false);
    expect(exceedsBudgetPct(2, 1e9, 1e-7)).toBe(true);
    expect(exceedsBudgetPct(-5, 100, 1)).toBe(false);
    expect(exceedsBudgetPct(Number.NaN, 100, 50)).toBe(true);

    const strictKindManifest: BuildManifest = {
      ...syntheticManifest,
      totals: {
        ...syntheticManifest.totals,
        jsRawBytes: 900, // higher than filesSum (850) -> Math.max picks 900 (90% > 85%)
      },
      files: [
        ...syntheticManifest.files,
        { path: 'docs/demo.js', kind: 'other', rawBytes: 999_999, decimalKb: 1000, gzipBytes: 999_999, gzipDecimalKb: 1000, sha256: 'e'.repeat(64) },
        { path: 'sw.js', kind: 'js', rawBytes: 900, decimalKb: 0.9, gzipBytes: 100, gzipDecimalKb: 0.1, sha256: 'f'.repeat(64) },
      ],
    };
    const strictEval = evaluateBudgetUtilizationCeiling(strictKindManifest, 85, customBudgets);
    expect(strictEval.ok).toBe(false);
    // docs/demo.js (kind='other') must NOT be counted as JS
    expect(strictEval.violations.some((v) => v.target.includes('demo.js'))).toBe(false);
    // sw.js (kind='js' outside assets/) must report target === 'sw.js' (NOT 'file:sw.js')
    expect(strictEval.violations.some((v) => v.scope === 'chunk' && v.target === 'sw.js' && v.metric === 'raw')).toBe(true);
    expect(strictEval.violations.some((v) => v.target.startsWith('file:'))).toBe(false);

    // Duplicate normalized path rejected
    expect(() =>
      evaluateBudgetUtilizationCeiling(
        {
          ...syntheticManifest,
          files: [
            syntheticManifest.files[0]!,
            { ...syntheticManifest.files[0]!, path: `./${syntheticManifest.files[0]!.path}` },
          ],
        },
        90,
        customBudgets,
      ),
    ).toThrow(/duplicate artifact path/i);

    // 1e308 byte sum overflow rejected cleanly (no Infinity)
    expect(() =>
      evaluateBudgetUtilizationCeiling(
        {
          ...syntheticManifest,
          files: [
            { ...syntheticManifest.files[0]!, rawBytes: 1e308 },
            { ...syntheticManifest.files[1]!, rawBytes: 1e308 },
          ],
        },
        90,
        customBudgets,
      ),
    ).toThrow(/overflow|byte count/i);

    // Hostile manifest (revoked Proxy, throwing getter, sparse array) throws domain Error, never TypeError
    const rev = Proxy.revocable({}, {});
    rev.revoke();
    const throwingManifest = Object.defineProperty({ ...syntheticManifest }, 'totals', {
      enumerable: true,
      get() {
        throw new TypeError('manifest-totals-boom');
      },
    });
    const sparseFiles: BuildManifest['files'] = new Array(2) as unknown as BuildManifest['files'];
    for (const badManifest of [rev.proxy, throwingManifest, { ...syntheticManifest, files: sparseFiles }]) {
      expect(() => {
        try {
          evaluateBudgetUtilizationCeiling(badManifest as unknown as BuildManifest, 90, customBudgets);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid build manifest/i);
    }

    // Commit 24b Retro P1 #4 & P2 #8:
    // (a) evaluateBuildBudgets guards MAX_SAFE_INTEGER length Proxy, throwing has() Proxy, and throwing property getters
    const hugeLenProxy = new Proxy([], {
      has(t, p) {
        if (p === '0') return true;
        return Reflect.has(t, p);
      },
      get(t, p) {
        if (p === 'length') return Number.MAX_SAFE_INTEGER;
        if (p === '0') throw new TypeError('budgets-elem-read-before-length-bound');
        return Reflect.get(t, p);
      },
    });
    const hasThrowingProxy = new Proxy(['x'], {
      has() {
        throw new TypeError('budgets-has-boom');
      },
    });
    const throwingTotalsManifest = Object.defineProperty({ ...syntheticManifest }, 'totals', {
      enumerable: true,
      get() {
        throw new TypeError('budgets-totals-getter-boom');
      },
    });
    for (const badManifest of [
      { ...syntheticManifest, files: hugeLenProxy },
      { ...syntheticManifest, files: hasThrowingProxy },
      throwingTotalsManifest,
    ]) {
      expect(() => {
        try {
          evaluateBuildBudgets(badManifest as unknown as BuildManifest, customBudgets);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid build manifest/i);
    }

    // (b) P2 #8: createMarkdownHostPathRedactor scrubs unquoted Unicode POSIX paths and file:/// POSIX URLs
    const createRedactor = buildMod['createMarkdownHostPathRedactor'] as (
      exactTargets: readonly { readonly path: string | null; readonly token: string }[],
      caseInsensitivePlatform: boolean,
    ) => (raw: string) => string;
    const redact = createRedactor([], false);
    const out = redact(
      'err at /home/用户/secret/dist and /Users/José/secret and file:///Users/alice/secret/dist while keeping //cdn.test/a.js and /assets/app.js',
    );
    expect(out).not.toContain('用户');
    expect(out).not.toContain('José');
    expect(out).not.toContain('alice');
    expect(out).not.toContain('secret');
    expect(out).toContain('//cdn.test/a.js');
    expect(out).toContain('/assets/app.js');

    // Commit 24c P1 #3: compareBuildPasses & runReleaseBuild guard MAX_SAFE_INTEGER Proxies & throwing getters (zero raw TypeError)
    const validPass24c: ReleaseBuildPassResult = {
      durationMs: 10,
      manifest: syntheticManifest,
      manifestSha256: 'a'.repeat(64),
    };
    const throwingPass24c = Object.defineProperty({ ...validPass24c }, 'manifest', {
      enumerable: true,
      get() {
        throw new TypeError('compare-manifest-getter-boom');
      },
    });
    for (const badPass of [
      throwingPass24c,
      { ...validPass24c, manifest: { ...syntheticManifest, files: hugeLenProxy } },
      {
        ...validPass24c,
        manifest: {
          ...syntheticManifest,
          entry: { ...syntheticManifest.entry, scripts: hugeLenProxy },
        },
      },
    ]) {
      expect(() => {
        try {
          compareBuildPasses(badPass as unknown as ReleaseBuildPassResult, validPass24c);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid pass1/i);
    }

    const throwingBuildOpts = Object.defineProperty({}, 'outDir', {
      enumerable: true,
      get() {
        throw new TypeError('build-opts-outdir-boom');
      },
    });
    await expect(
      (async () => {
        try {
          await runReleaseBuild(throwingBuildOpts as unknown as Parameters<typeof runReleaseBuild>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      })(),
    ).rejects.toThrow(/Invalid build options/i);

    // Post-C24c Audit Finding #3 (P1): scanArtifactExternalUrls & buildArtifactManifest guard MAX_SAFE_INTEGER Proxies and throwing getters/has() traps
    const throwingScanOpts = Object.defineProperty({}, 'relPosixPath', {
      enumerable: true,
      get() {
        throw new TypeError('scan-path-getter-boom');
      },
    });
    for (const badScan of [
      throwingScanOpts,
      { relPosixPath: 'index.html', content: '<html></html>', cachedHtmlTags: hugeLenProxy },
      { relPosixPath: 'index.html', content: '<html></html>', cachedHtmlTags: hasThrowingProxy },
      {
        relPosixPath: 'index.html',
        content: '<html></html>',
        cachedHtmlTags: [{ tagName: 'a', attrEntries: hugeLenProxy }],
      },
    ]) {
      expect(() => {
        try {
          scanArtifactExternalUrls(badScan as unknown as Parameters<typeof scanArtifactExternalUrls>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid (?:scanArtifactExternalUrls|cachedHtmlTags)/i);
    }

    const throwingVerif = Object.defineProperty({ ok: true, stylesheets: [], errors: [] }, 'scripts', {
      enumerable: true,
      get() {
        throw new TypeError('verif-scripts-getter-boom');
      },
    });
    for (const badVerif of [
      throwingVerif,
      { ok: true, scripts: hugeLenProxy, stylesheets: [], errors: [] },
      { ok: true, scripts: [], stylesheets: hasThrowingProxy, errors: [] },
    ]) {
      expect(() => {
        try {
          buildArtifactManifest(
            REPO_ROOT,
            path.join(os.tmpdir(), 'unused-out'),
            badVerif as unknown as Parameters<typeof buildArtifactManifest>[2],
            './',
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid verification/i);
    }

    // Commit 25: vendor-phaser budget ceiling tightened to 420 kB raw / 120 kB gzip9 to lock in phaser-slim.cjs savings
    expect(DEFAULT_RELEASE_BUDGETS.chunkBudgets['vendor-phaser']).toEqual({
      maxRawBytes: 420_000,
      maxGzipBytes: 120_000,
    });

    // Post-C25 Audit P1-3: evaluateBudgetUtilizationCeiling must not overflow finite 1e307/100 to null (∞%)
    // and must not emit contradictory "80.00% ... exceeds --max-budget-pct 80%" on 1-byte sub-0.01% overages
    const extremeCeilingBudgets: ReleaseBudgetConfig = {
      maxTotalJsRawBytes: 100,
      maxTotalJsGzipBytes: 1_000_000,
      maxTotalCssRawBytes: 1_000_000,
      maxTotalCssGzipBytes: 1_000_000,
      maxUnknownJsChunkRawBytes: 1_000_000,
      maxUnknownJsChunkGzipBytes: 1_000_000,
      requiredChunks: [],
      chunkBudgets: {},
    };
    const extremeCeilingManifest: BuildManifest = {
      schemaVersion: 1,
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      base: './',
      phaserVersion: '3.90.0',
      viteVersion: '8.4.0',
      entry: { html: 'index.html', scripts: ['./assets/index-11111111.js'], stylesheets: [] },
      totals: {
        fileCount: 0,
        rawBytes: 1e307,
        decimalKb: bytesToDecimalKb(1e307),
        gzipBytes: 10,
        gzipDecimalKb: 0.01,
        jsRawBytes: 1e307,
        jsGzipBytes: 10,
        cssRawBytes: 0,
        cssGzipBytes: 0,
        htmlRawBytes: 0,
        htmlGzipBytes: 0,
      },
      files: [],
      aggregateSha256: '0'.repeat(64),
    };
    const extremeEval = evaluateBudgetUtilizationCeiling(
      extremeCeilingManifest,
      80,
      extremeCeilingBudgets,
    );
    expect(extremeEval.ok).toBe(false);
    expect(extremeEval.peakUtilizationPct).toBe(1e307);
    expect(extremeEval.violations[0]?.message).not.toContain('∞%');

    const oneByteOverBudgets: ReleaseBudgetConfig = {
      ...extremeCeilingBudgets,
      maxTotalJsRawBytes: 1_000_000,
    };
    const oneByteOverManifest: BuildManifest = {
      ...extremeCeilingManifest,
      totals: {
        ...extremeCeilingManifest.totals,
        rawBytes: 800_001,
        decimalKb: bytesToDecimalKb(800_001),
        jsRawBytes: 800_001,
      },
    };
    const oneByteOverEval = evaluateBudgetUtilizationCeiling(
      oneByteOverManifest,
      80,
      oneByteOverBudgets,
    );
    expect(oneByteOverEval.ok).toBe(false);
    expect(oneByteOverEval.peakUtilizationPct).not.toBeNull();
    expect(oneByteOverEval.peakUtilizationPct!).toBeGreaterThan(80);
    expect(oneByteOverEval.violations[0]?.message).not.toContain(' 80.00% ');
    expect(oneByteOverEval.violations[0]?.message).toContain('80.0001%');
    expect(oneByteOverEval.violations[0]?.message).toContain('800.001 / 1000.00 kB');
  });

  it('Commit 25d (Retro F1, F3, F5): fails closed on null required snapshot files, eliminates high-precision ceiling contradictions, and hardens redactor & formatFiniteFixedNoNegZero', () => {
    // F1: verifyBuildOutputFromSnapshot with null required files and omitted/empty preErrors MUST return ok: false
    const allNullSnap = verifyBuildOutputFromSnapshot({
      resolvedOutDir: '/tmp/dist',
      realOutDir: '/tmp/dist',
      exactDiskFiles: null,
      indexHtmlContent: null,
      viteManifestRaw: null,
      licenseText: null,
    });
    expect(allNullSnap.ok).toBe(false);
    expect(allNullSnap.errors).toContain('Missing required file: index.html.');
    expect(allNullSnap.errors).toContain('Missing required file: .vite/manifest.json.');
    expect(allNullSnap.errors).toContain('Missing required file: .vite/license.md.');

    const validHtml =
      '<!doctype html><html><head><script type="module" src="./assets/index-aaa.js"></script><link rel="stylesheet" href="./assets/index-aaa.css"></head><body></body></html>';
    const validViteMan = JSON.stringify({
      'index.html': { file: 'assets/index-aaa.js', isEntry: true, css: ['assets/index-aaa.css'] },
    });
    const validLic = 'Phaser MIT License';
    const baseValidSnap = {
      resolvedOutDir: '/tmp/dist',
      realOutDir: '/tmp/dist',
      exactDiskFiles: new Set(['index.html', '.vite/manifest.json', '.vite/license.md', 'assets/index-aaa.js', 'assets/index-aaa.css']),
      verifiedRegularFileSizes: new Map([
        ['assets/index-aaa.js', 100],
        ['assets/index-aaa.css', 50],
      ]),
      indexHtmlContent: validHtml,
      viteManifestRaw: validViteMan,
      licenseText: validLic,
    };
    expect(verifyBuildOutputFromSnapshot(baseValidSnap).ok).toBe(true);
    expect(verifyBuildOutputFromSnapshot({ ...baseValidSnap, indexHtmlContent: null }).ok).toBe(false);
    expect(verifyBuildOutputFromSnapshot({ ...baseValidSnap, viteManifestRaw: null }).ok).toBe(false);
    expect(verifyBuildOutputFromSnapshot({ ...baseValidSnap, licenseText: null }).ok).toBe(false);

    // F3a & F3c: Passing 800_060 / 1_000_000 vs 80.007% must NOT emit peakUtilizationPct > 80.007 (e.g. 80.01);
    // Failing 800_054 / 1_000_000 vs 80.0053% must NOT round actual kB down to 800.05 / 1000.00 kB (<= 80.0053%)
    const budgets1M: ReleaseBudgetConfig = {
      maxTotalJsRawBytes: 1_000_000,
      maxTotalJsGzipBytes: 1_000_000,
      maxTotalCssRawBytes: 1_000_000,
      maxTotalCssGzipBytes: 1_000_000,
      maxUnknownJsChunkRawBytes: 1_000_000,
      maxUnknownJsChunkGzipBytes: 1_000_000,
      requiredChunks: [],
      chunkBudgets: {},
    };
    const makeManifest = (jsRaw: number): BuildManifest => ({
      schemaVersion: 1,
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      base: './',
      phaserVersion: '3.90.0',
      viteVersion: '8.4.0',
      entry: { html: 'index.html', scripts: ['./assets/index-aaa.js'], stylesheets: ['./assets/index-aaa.css'] },
      totals: {
        fileCount: 1,
        rawBytes: jsRaw,
        decimalKb: bytesToDecimalKb(jsRaw),
        gzipBytes: 100,
        gzipDecimalKb: 0.1,
        jsRawBytes: jsRaw,
        jsGzipBytes: 100,
        cssRawBytes: 0,
        cssGzipBytes: 0,
        htmlRawBytes: 0,
        htmlGzipBytes: 0,
      },
      files: [],
      aggregateSha256: '0'.repeat(64),
    });

    const passHighPrec = evaluateBudgetUtilizationCeiling(makeManifest(800_060), 80.007, budgets1M);
    expect(passHighPrec.ok).toBe(true);
    expect(passHighPrec.peakUtilizationPct).not.toBeNull();
    expect(passHighPrec.peakUtilizationPct!).toBeLessThanOrEqual(80.007);
    expect(passHighPrec.peakUtilizationPct).toBe(80.006);

    const failHighPrec = evaluateBudgetUtilizationCeiling(makeManifest(800_054), 80.0053, budgets1M);
    expect(failHighPrec.ok).toBe(false);
    expect(failHighPrec.violations[0]?.message).toContain('800.054 / 1000.00 kB');
    expect(failHighPrec.violations[0]?.message).not.toContain('800.05 / 1000.00 kB');

    // F5: createMarkdownHostPathRedactor, redactHostPathsForMarkdown & formatFiniteFixedNoNegZero throw domain Error (zero TypeError/RangeError/hang)
    const hugeProxy = new Proxy([], {
      get(target, prop) {
        if (prop === 'length') return Number.MAX_SAFE_INTEGER;
        return Reflect.get(target, prop);
      },
    });
    const throwingTarget = Object.defineProperty({ token: '<t>' }, 'path', {
      enumerable: true,
      get() {
        throw new TypeError('target-path-boom');
      },
    });
    for (const call of [
      () => createMarkdownHostPathRedactor(null as unknown as [], false),
      () => createMarkdownHostPathRedactor(hugeProxy as unknown as [], false),
      () =>
        createMarkdownHostPathRedactor(
          [{ path: 123 as unknown as string, token: '<t>' }],
          false,
        ),
      () =>
        createMarkdownHostPathRedactor(
          [throwingTarget as unknown as { path: string; token: string }],
          false,
        ),
      () => createMarkdownHostPathRedactor([], false)(null as unknown as string),
      () => redactHostPathsForMarkdown(null as unknown as string, [], false),
      () => formatFiniteFixedNoNegZero(1.23, Number.POSITIVE_INFINITY),
      () => formatFiniteFixedNoNegZero(1.23, 1e308),
      () => formatFiniteFixedNoNegZero(1.23, -1),
      () => formatFiniteFixedNoNegZero(1.23, Symbol('d') as unknown as number),
    ]) {
      expect(() => {
        try {
          call();
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          expect(err).not.toBeInstanceOf(RangeError);
          throw err;
        }
      }).toThrow(/Invalid/i);
    }
  });
});
