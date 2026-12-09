import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  assertSafeOutDir,
  buildArtifactManifest,
  bytesToDecimalKb,
  classifyArtifactKind,
  compareAscii,
  compareBuildPasses,
  createRetryableSingletonLoader,
  formatHumanReport,
  parseBuildCliArgs,
  runReleaseBuild,
  runSingleCleanBuild,
  verifyBuildOutput,
  type BuildManifest,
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

      // Simulated readFileSync failure on existing index.html must not misreport as Missing required file
      const realReadFileSync = fs.readFileSync;
      const readSpy = vi.spyOn(fs, 'readFileSync').mockImplementation(((
        filePath: fs.PathOrFileDescriptor,
        options?: unknown,
      ) => {
        if (typeof filePath === 'string' && filePath.endsWith('index.html')) {
          const err = new Error('EACCES read blocked') as NodeJS.ErrnoException;
          err.code = 'EACCES';
          throw err;
        }
        return realReadFileSync(filePath, options as never);
      }) as typeof fs.readFileSync);
      try {
        const res = verifyBuildOutput(tmpDir);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => /EACCES read blocked/i.test(e))).toBe(true);
        expect(res.errors.some((e) => /Missing required file: index\.html/i.test(e))).toBe(false);
      } finally {
        readSpy.mockRestore();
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
      expect(paths.length).toBeGreaterThanOrEqual(5);

      for (const entry of diskManifest.files) {
        expect(entry.path.includes('\\')).toBe(false);
        expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(entry.rawBytes).toBeGreaterThan(0);
        expect(entry.gzipBytes).toBeGreaterThan(0);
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
      expect(fs.existsSync(path.join(tmpOutDir, 'build-manifest.json'))).toBe(true);
    } finally {
      fs.rmSync(tmpOutDir, { recursive: true, force: true });
    }
  }, 35_000);
});
