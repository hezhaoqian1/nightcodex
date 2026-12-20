import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  auditDistExternalUrls,
  auditOriginalityRedline,
  auditReleaseToolsCodeQuality,
  auditSimImportPurity,
  extractStepFailureDiagnosticLines,
  formatPreflightHumanReport,
  formatPreflightUsage,
  parsePreflightCliArgs,
  runNodeCommandStep,
  runReleasePreflight,
  type ReleasePreflightReport,
} from '../tools/release/preflight';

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

describe('parsePreflightCliArgs', () => {
  it('returns documented defaults when no flags are provided', () => {
    const opts = parsePreflightCliArgs([], REPO_ROOT);
    expect(opts).toEqual({
      mode: 'full',
      outDir: path.join(REPO_ROOT, 'dist'),
      testWorkers: 2,
      json: false,
      help: false,
    });
  });

  it('parses --fast, --full, --out-dir, --test-workers, --json, and --help/-h cleanly', () => {
    const customDir = path.join(os.tmpdir(), 'nightcodex-preflight-arg-test');
    expect(
      parsePreflightCliArgs(['--fast', '--test-workers', '1', '--json', '--out-dir', customDir], REPO_ROOT),
    ).toEqual({
      mode: 'fast',
      outDir: path.resolve(customDir),
      testWorkers: 1,
      json: true,
      help: false,
    });
    expect(
      parsePreflightCliArgs(['--full', '--test-workers=2', `--out-dir=${customDir}`, '-h'], REPO_ROOT),
    ).toEqual({
      mode: 'full',
      outDir: path.resolve(customDir),
      testWorkers: 2,
      json: false,
      help: true,
    });
  });

  it('rejects mutually exclusive --fast + --full, invalid --test-workers, unknown flags, missing/empty --out-dir, and positional args', () => {
    expect(() => parsePreflightCliArgs(['--fast', '--full'], REPO_ROOT)).toThrow(/mutually exclusive/i);
    expect(() => parsePreflightCliArgs(['--test-workers', '0'], REPO_ROOT)).toThrow(/--test-workers/i);
    expect(() => parsePreflightCliArgs(['--test-workers=3'], REPO_ROOT)).toThrow(/--test-workers/i);
    expect(() => parsePreflightCliArgs(['--unknown'], REPO_ROOT)).toThrow(/Unknown CLI flag/i);
    expect(() => parsePreflightCliArgs(['--out-dir'], REPO_ROOT)).toThrow(/--out-dir requires/i);
    expect(() => parsePreflightCliArgs(['--out-dir', '--json'], REPO_ROOT)).toThrow(/--out-dir requires/i);
    expect(() => parsePreflightCliArgs(['--out-dir='], REPO_ROOT)).toThrow(/--out-dir requires/i);
    expect(() => parsePreflightCliArgs(['extra-pos'], REPO_ROOT)).toThrow(/Unexpected positional/i);
  });
});

describe('auditOriginalityRedline', () => {
  it('passes on the real repository source tree', () => {
    const res = auditOriginalityRedline(REPO_ROOT);
    expect(res.ok, res.violations.join('\n')).toBe(true);
    expect(res.scannedFiles).toBeGreaterThanOrEqual(50);
    expect(res.violations).toEqual([]);
  });

  it('detects forbidden terms in both source files and dist artifacts and fails closed on missing/empty dist', () => {
    const tmpRepo = makeTempDir('nightcodex-orig-repo-');
    const tmpDist = makeTempDir('nightcodex-orig-dist-');
    try {
      fs.mkdirSync(path.join(tmpRepo, 'src'), { recursive: true });
      fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });

      const forbiddenAscii = String.fromCharCode(112, 111, 107, 101, 109, 111, 110);
      const forbiddenCjk = String.fromCharCode(31934, 28789, 29699);

      fs.writeFileSync(path.join(tmpRepo, 'src', 'clean.ts'), 'export const x = 1;\n', 'utf8');
      fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html></html>\n', 'utf8');

      const cleanRes = auditOriginalityRedline(tmpRepo, tmpDist);
      expect(cleanRes.ok, cleanRes.violations.join('\n')).toBe(true);
      expect(cleanRes.scannedFiles).toBe(2);

      fs.writeFileSync(
        path.join(tmpRepo, 'src', 'bad.ts'),
        `export const bad = "${forbiddenAscii}";\n`,
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'bundle.js'),
        `console.log("${forbiddenCjk}");\n`,
        'utf8',
      );

      const badRes = auditOriginalityRedline(tmpRepo, tmpDist);
      expect(badRes.ok).toBe(false);
      expect(badRes.violations.some((v) => v.startsWith('src/bad.ts:'))).toBe(true);
      expect(badRes.violations.some((v) => v.startsWith('dist/assets/bundle.js:'))).toBe(true);

      const missingDistRes = auditOriginalityRedline(tmpRepo, path.join(tmpDist, 'nonexistent'));
      expect(missingDistRes.ok).toBe(false);
      expect(missingDistRes.violations.some((v) => /missing or invalid/i.test(v))).toBe(true);

      // P1 #5: empty repoRoot must fail closed even when valid distDir is supplied, and src/**/*.css must be scanned
      const emptyRepo = makeTempDir('nightcodex-orig-empty-repo-');
      try {
        const emptyRepoRes = auditOriginalityRedline(emptyRepo, tmpDist);
        expect(emptyRepoRes.ok).toBe(false);
        expect(emptyRepoRes.violations.some((v) => /0 source files/i.test(v))).toBe(true);

        fs.mkdirSync(path.join(emptyRepo, 'src', 'ui'), { recursive: true });
        fs.writeFileSync(
          path.join(emptyRepo, 'src', 'ui', 'styles.css'),
          `/* ${forbiddenAscii} */\nbody { color: #ede6d6; }\n`,
          'utf8',
        );
        const cssRes = auditOriginalityRedline(emptyRepo);
        expect(cssRes.ok).toBe(false);
        expect(cssRes.violations.some((v) => v.startsWith('src/ui/styles.css:'))).toBe(true);
      } finally {
        fs.rmSync(emptyRepo, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });
});

describe('auditSimImportPurity', () => {
  it('passes on the real repository and catches synthetic deep sim imports across all ESM/TS/CJS forms while ignoring comments (P2 #8)', () => {
    const realRes = auditSimImportPurity(REPO_ROOT);
    expect(realRes.ok, realRes.violations.join('\n')).toBe(true);
    expect(realRes.scannedFiles).toBeGreaterThanOrEqual(20);

    const tmpRepo = makeTempDir('nightcodex-sim-purity-');
    try {
      fs.mkdirSync(path.join(tmpRepo, 'src', 'sim', 'battle'), { recursive: true });
      fs.mkdirSync(path.join(tmpRepo, 'src', 'ui'), { recursive: true });
      fs.mkdirSync(path.join(tmpRepo, 'tools', 'release'), { recursive: true });

      const internalDeepLine = ['import { x } ', 'from ', "'./battle/combat';\n"].join('');
      const okUiLine = [
        `// never import from '../si`,
        `m/battle/combat' in comments\n`,
        'import type { RunState } ',
        'from ',
        "'../sim/index';\n",
      ].join('');
      const badUiNoSpace = ['import { combat } ', "from'../sim/", "battle/combat';\n"].join('');
      const badUiDynamicTpl = [
        'export const load = () => import(/* @vite-ignore */ `../sim/',
        'types`);\n',
      ].join('');
      const badUiImportType = [
        'export type Bad = import("../sim/',
        'types").Foo;\n',
      ].join('');
      const badToolRequire = ['export const m = require(`../../src/sim/', 'types`);\n'].join('');
      const badWinBackslash = ['export const w = require("..\\\\..\\\\src\\\\sim\\\\', 'types");\n'].join('');
      const badMixedCaseSim = ['import { y } ', 'from ', "'../Sim/", "types';\n"].join('');

      fs.writeFileSync(path.join(tmpRepo, 'src', 'sim', 'index.ts'), internalDeepLine, 'utf8');
      fs.writeFileSync(path.join(tmpRepo, 'src', 'ui', 'ok.ts'), okUiLine, 'utf8');
      fs.writeFileSync(path.join(tmpRepo, 'tools', 'release', 'ok.ts'), 'export const ok = 1;\n', 'utf8');

      const okRes = auditSimImportPurity(tmpRepo);
      expect(okRes.ok, okRes.violations.join('\n')).toBe(true);

      fs.writeFileSync(path.join(tmpRepo, 'src', 'ui', 'bad-nospace.ts'), badUiNoSpace, 'utf8');
      fs.writeFileSync(path.join(tmpRepo, 'src', 'ui', 'bad-dyn.ts'), badUiDynamicTpl, 'utf8');
      fs.writeFileSync(path.join(tmpRepo, 'src', 'ui', 'bad-type.ts'), badUiImportType, 'utf8');
      fs.writeFileSync(path.join(tmpRepo, 'tools', 'release', 'bad-req.ts'), badToolRequire, 'utf8');
      fs.writeFileSync(path.join(tmpRepo, 'tools', 'release', 'bad-win.ts'), badWinBackslash, 'utf8');
      fs.writeFileSync(path.join(tmpRepo, 'src', 'ui', 'bad-case.ts'), badMixedCaseSim, 'utf8');

      const badRes = auditSimImportPurity(tmpRepo);
      expect(badRes.ok).toBe(false);
      expect(badRes.violations.some((v) => v.includes('src/ui/bad-nospace.ts'))).toBe(true);
      expect(badRes.violations.some((v) => v.includes('src/ui/bad-dyn.ts'))).toBe(true);
      expect(badRes.violations.some((v) => v.includes('src/ui/bad-type.ts'))).toBe(true);
      expect(badRes.violations.some((v) => v.includes('tools/release/bad-req.ts'))).toBe(true);
      expect(badRes.violations.some((v) => v.includes('tools/release/bad-win.ts'))).toBe(true);
      expect(badRes.violations.some((v) => v.includes('src/ui/bad-case.ts'))).toBe(true);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});

describe('auditReleaseToolsCodeQuality', () => {
  it('passes on the real tools/release/** directory and catches suppressions, all any positions, non-erasable syntax, and constructs after regex/nested-template literals (P0 #1 & P1 #3)', () => {
    const realRes = auditReleaseToolsCodeQuality(REPO_ROOT);
    expect(realRes.ok, realRes.violations.join('\n')).toBe(true);
    expect(realRes.scannedFiles).toBeGreaterThanOrEqual(3);

    const tmpRepo = makeTempDir('nightcodex-tools-hygiene-');
    try {
      const relDir = path.join(tmpRepo, 'tools', 'release');
      fs.mkdirSync(relDir, { recursive: true });

      fs.writeFileSync(
        path.join(relDir, 'clean.ts'),
        [
          `// prose talking about ${'any'} type and ${'en'}${'um'} is allowed in comments`,
          `export const msg = "no ${'any'} here";`,
          'export const re = /["\'`]/g;',
          'export const tpl = `a ${`}`}`;',
        ].join('\n'),
        'utf8',
      );
      expect(auditReleaseToolsCodeQuality(tmpRepo).ok).toBe(true);

      // P0 #1: violation appearing AFTER regex literal containing unescaped quotes & nested template literal
      fs.writeFileSync(
        path.join(relDir, 'after-regex.ts'),
        [
          'const re = /(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'`]+))/gi;',
          'const tpl = `outer ${`}`}`;',
          `export type LeakMap = Record<string, ${'any'}>;`,
          `export const leakArr: Promise<${'any'}[]> = Promise.resolve([]);`,
          `/* header */ export ${'en'}${'um'} PostRegexEnum { A = 1 }`,
          `  export ${'name'}${'space'} IndentedNs { export const a = 1; }`,
          'export class AfterFn { constructor(cb: () => void, readonly x: number) {} }',
          `// @ts-${'ignore'}`,
          `/* eslint-${'disable'} */`,
        ].join('\n'),
        'utf8',
      );

      fs.writeFileSync(
        path.join(relDir, 'bad-strip-only.ts'),
        [
          'function dec(t: unknown) { return t; }',
          '@dec class DecoratedClass {}',
          'export = DecoratedClass;',
        ].join('\n'),
        'utf8',
      );

      const dirtyRes = auditReleaseToolsCodeQuality(tmpRepo);
      expect(dirtyRes.ok).toBe(false);
      expect(dirtyRes.violations.some((v) => v.includes(`@ts-${'ignore'}`))).toBe(true);
      expect(dirtyRes.violations.some((v) => v.includes(`eslint-${'disable'}`))).toBe(true);
      expect(dirtyRes.violations.some((v) => /any/i.test(v))).toBe(true);
      expect(dirtyRes.violations.some((v) => /enum/i.test(v))).toBe(true);
      expect(dirtyRes.violations.some((v) => /namespace|module/i.test(v))).toBe(true);
      expect(dirtyRes.violations.some((v) => /parameter property/i.test(v))).toBe(true);
      expect(dirtyRes.violations.some((v) => /export\s*=/i.test(v))).toBe(true);
      expect(dirtyRes.violations.some((v) => /decorator/i.test(v))).toBe(true);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});

describe('auditDistExternalUrls', () => {
  it('allowlists all 4 W3C XML namespaces (including uppercase XML) & vendor-phaser banner only, skips license.md, and rejects HTTP/WS/CSS/HTML external refs (P1 #2 & P1 #6)', () => {
    const tmpDist = makeTempDir('nightcodex-dist-urls-');
    try {
      fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
      fs.mkdirSync(path.join(tmpDist, '.vite'), { recursive: true });

      fs.writeFileSync(
        path.join(tmpDist, 'index.html'),
        '<!doctype html><html><head><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22%3E%3C/svg%3E"></head><body></body></html>\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'vendor-phaser-Cum6xjuD.js'),
        'console.log("Phaser v3.90.0 https://phaser.io/");\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'index-abc12345.js'),
        'export const ns1 = "http://www.w3.org/1999/xhtml"; export const ns2 = "http://www.w3.org/XML/1998/namespace";\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDist, '.vite', 'license.md'),
        'MIT License https://opensource.org/licenses/MIT\n',
        'utf8',
      );

      const cleanRes = auditDistExternalUrls(tmpDist);
      expect(cleanRes.ok, cleanRes.violations.join('\n')).toBe(true);
      expect(cleanRes.scannedFiles).toBe(3);
      expect(cleanRes.allowlistedCount).toBe(4);

      // Phaser URL outside vendor-phaser, Phaser subpath, CDN URL, wss://, CSS //, HTML leading-space //
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'sim-core-12345678.js'),
        'const a = "https://phaser.io"; const b = "https://cdn.example.com/lib.js"; const c = "wss://telemetry.example.com/ws";\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'vendor-phaser-Cum6xjuD.js'),
        'const bad = "https://phaser.io/tracker";\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'index-C4b0p_wy.css'),
        '@import "//cdn.example.com/font.css";\n@import"//cdn.example.com/min.css";\n@import\'//cdn.example.com/min2.css\';\nbody { background: url(//cdn.example.com/bg.png); }\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDist, 'index.html'),
        '<!doctype html><html><head><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cimage href=%22https://evil.example/x.png%22/%3E%3C/svg%3E"><style>@import"//cdn.example.com/inline-min.css";</style><script src=" //cdn.example.com/pwn.js"></script><img srcset=" //cdn.example.com/1x.png 1x"></head><body></body></html>\n',
        'utf8',
      );

      const badRes = auditDistExternalUrls(tmpDist);
      expect(badRes.ok).toBe(false);
      expect(
        badRes.violations.some(
          (v) => v.includes('assets/sim-core-12345678.js') && v.includes('https://phaser.io'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) =>
            v.includes('assets/sim-core-12345678.js') &&
            v.includes('https://cdn.example.com/lib.js'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) =>
            v.includes('assets/sim-core-12345678.js') &&
            v.includes('wss://telemetry.example.com/ws'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) =>
            v.includes('assets/vendor-phaser-Cum6xjuD.js') &&
            v.includes('https://phaser.io/tracker'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) => v.includes('assets/index-C4b0p_wy.css') && v.includes('//cdn.example.com/font.css'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) => v.includes('assets/index-C4b0p_wy.css') && v.includes('//cdn.example.com/min.css'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) => v.includes('assets/index-C4b0p_wy.css') && v.includes('//cdn.example.com/min2.css'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) => v.includes('index.html') && v.includes('//cdn.example.com/inline-min.css'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) => v.includes('index.html') && v.includes('https://evil.example/x.png'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) => v.includes('assets/index-C4b0p_wy.css') && v.includes('//cdn.example.com/bg.png'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) => v.includes('index.html') && v.includes('//cdn.example.com/pwn.js'),
        ),
      ).toBe(true);
      expect(
        badRes.violations.some(
          (v) => v.includes('index.html') && v.includes('//cdn.example.com/1x.png'),
        ),
      ).toBe(true);

      // Missing distDir, license-only distDir, and symlink inside distDir all fail closed
      expect(auditDistExternalUrls(path.join(tmpDist, 'missing')).ok).toBe(false);
      const licenseOnly = makeTempDir('nightcodex-license-only-');
      try {
        fs.mkdirSync(path.join(licenseOnly, '.vite'), { recursive: true });
        fs.writeFileSync(path.join(licenseOnly, '.vite', 'license.md'), 'MIT\n', 'utf8');
        expect(auditDistExternalUrls(licenseOnly).ok).toBe(false);

        const symlinkTarget = path.join(licenseOnly, 'real.js');
        fs.writeFileSync(symlinkTarget, 'export const a = 1;\n', 'utf8');
        const symlinkPath = path.join(licenseOnly, 'link.js');
        let createdFileSymlink = false;
        try {
          fs.symlinkSync(symlinkTarget, symlinkPath, 'file');
          createdFileSymlink = true;
        } catch (err: unknown) {
          const code = (err as NodeJS.ErrnoException).code;
          if (!(process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES'))) {
            throw err;
          }
        }
        if (createdFileSymlink) {
          const symRes = auditDistExternalUrls(licenseOnly);
          expect(symRes.ok).toBe(false);
          expect(symRes.violations.some((v) => /Symlink is forbidden/i.test(v))).toBe(true);
          fs.unlinkSync(symlinkPath);
        }

        // Unconditionally assert directory symlink / Windows junction rejection outside try/catch
        const realSub = path.join(licenseOnly, 'real-sub');
        fs.mkdirSync(realSub, { recursive: true });
        fs.writeFileSync(path.join(realSub, 'a.js'), 'export const a = 1;\n', 'utf8');
        fs.symlinkSync(realSub, path.join(licenseOnly, 'link-sub'), process.platform === 'win32' ? 'junction' : 'dir');
        const juncRes = auditDistExternalUrls(licenseOnly);
        expect(juncRes.ok).toBe(false);
        expect(juncRes.violations.some((v) => /Symlink is forbidden/i.test(v))).toBe(true);
      } finally {
        fs.rmSync(licenseOnly, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });
});

describe('formatPreflightUsage & formatPreflightHumanReport', () => {
  it('formats usage and PASS / FAIL reports accurately', () => {
    const usage = formatPreflightUsage();
    expect(usage).toContain('tools/release/preflight.ts');
    expect(usage).toContain('--fast');
    expect(usage).toContain('--full');
    expect(usage).toContain('--out-dir');
    expect(usage).toContain('--json');

    const passReport: ReleasePreflightReport = {
      ok: true,
      mode: 'fast',
      repoRoot: REPO_ROOT,
      outDir: path.join(REPO_ROOT, 'dist'),
      wallDurationMs: 1234.5,
      steps: [
        {
          id: 'typecheck',
          label: 'TypeScript typecheck',
          ok: true,
          durationMs: 420.1,
          summary: 'PASS',
          errors: [],
        },
      ],
      buildSummary: {
        ok: true,
        reproducible: true,
        budgetsOk: true,
        aggregateSha256: 'a'.repeat(64),
        manifestSha256: 'b'.repeat(64),
      },
      failureReasons: [],
    };
    const passText = formatPreflightHumanReport(passReport);
    expect(passText).toContain('Nightcodex Release Preflight — PASS');
    expect(passText).toContain('[PASS] typecheck');
    expect(passText).toContain('a'.repeat(64));

    const failText = formatPreflightHumanReport({
      ...passReport,
      ok: false,
      steps: [
        {
          id: 'audit:dist-urls',
          label: 'Offline URL audit',
          ok: false,
          durationMs: 12.3,
          summary: 'FAIL (1 violation(s))',
          errors: ['assets/index.js: disallowed external URL "https://cdn.example.com/x.js"'],
        },
      ],
      failureReasons: ['[audit:dist-urls] FAIL (1 violation(s))'],
    });
    expect(failText).toContain('Nightcodex Release Preflight — FAIL');
    expect(failText).toContain('[FAIL] audit:dist-urls');
    expect(failText).toContain('https://cdn.example.com/x.js');
    expect(failText).toContain('Failures (1):');
  });
});

describe('Node v26 strip-only CLI & end-to-end verify:release --fast', () => {
  it('exits 0 for --help, rejects unknown flags / protected --out-dir / pre-aborted signal cleanly', async () => {
    const helpProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/preflight.ts', '--help'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(helpProc.error).toBeUndefined();
    expect(helpProc.status).toBe(0);
    expect(stripNodeExperimentalWarnings(helpProc.stderr)).toBe('');
    expect(helpProc.stdout.trim()).toBe(formatPreflightUsage());

    const badProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/preflight.ts', '--fast', '--full'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(badProc.error).toBeUndefined();
    expect(badProc.status).toBe(1);
    expect(badProc.stderr).toMatch(/mutually exclusive/i);

    const unsafeOutProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/preflight.ts', '--fast', '--out-dir', 'src'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(unsafeOutProc.error).toBeUndefined();
    expect(unsafeOutProc.status).toBe(1);
    expect(unsafeOutProc.stderr).toMatch(/Refusing unsafe outDir/i);

    const ac = new AbortController();
    ac.abort();
    const tmpOut = makeTempDir('nightcodex-preflight-abort-');
    try {
      await expect(
        runReleasePreflight({ mode: 'fast', outDir: tmpOut, repoRoot: REPO_ROOT, signal: ac.signal }),
      ).rejects.toThrow(/aborted/i);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it.skipIf(process.env['NIGHTCODEX_PREFLIGHT_INNER'] === '1')(
    'aborts mid-flight preflight steps and fails closed on missing fast-tier guardrail test files',
    async () => {
      const tmpOut = makeTempDir('nightcodex-preflight-midflight-');
      try {
        // Mid-flight AbortSignal aborts an actively running child step and rejects cleanly
        const midAc = new AbortController();
        const abortTimer = setTimeout(() => midAc.abort(), 150);
        try {
          await expect(
            runReleasePreflight({ mode: 'fast', outDir: tmpOut, repoRoot: REPO_ROOT, signal: midAc.signal }),
          ).rejects.toThrow(/aborted/i);
        } finally {
          clearTimeout(abortTimer);
        }

        // Missing required fast-tier guardrail test files must fail closed (never silently pass)
        const emptyRepo = makeTempDir('nightcodex-preflight-missing-tests-');
        const emptyOut = path.join(emptyRepo, 'dist');
        try {
          const missingReport = await runReleasePreflight({
            mode: 'fast',
            outDir: emptyOut,
            repoRoot: emptyRepo,
            testWorkers: 1,
          });
          expect(missingReport.ok).toBe(false);
          const testStep = missingReport.steps.find((s) => s.id === 'tests');
          expect(testStep?.ok).toBe(false);
          expect(testStep?.errors.some((e) => /Required fast-tier guardrail test file is missing/i.test(e))).toBe(true);
        } finally {
          fs.rmSync(emptyRepo, { recursive: true, force: true });
        }
      } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.env['NIGHTCODEX_PREFLIGHT_INNER'] === '1')(
    'runs all 9 preflight checks end-to-end via verify:release --fast --test-workers 1 --out-dir <tmp> --json',
    () => {
      const tmpOut = makeTempDir('nightcodex-preflight-e2e-');
      try {
        const proc = spawnSync(
          process.execPath,
          [
            '--import',
            './tools/balance/ts-loader.mjs',
            'tools/release/preflight.ts',
            '--fast',
            '--test-workers',
            '1',
            '--out-dir',
            tmpOut,
            '--json',
          ],
          { cwd: REPO_ROOT, encoding: 'utf8', timeout: 90_000 },
        );
        expect(proc.error).toBeUndefined();
        expect(proc.status, `stderr:\n${proc.stderr}\nstdout:\n${proc.stdout}`).toBe(0);
        expect(stripNodeExperimentalWarnings(proc.stderr)).toBe('');

        const report = JSON.parse(proc.stdout) as ReleasePreflightReport;
        expect(report.ok, report.failureReasons.join('\n')).toBe(true);
        expect(report.mode).toBe('fast');
        expect(report.failureReasons).toEqual([]);
        expect(report.steps.map((s) => s.id)).toEqual([
          'typecheck',
          'validate:data',
          'parity:strict',
          'build:release',
          'audit:originality',
          'audit:sim-imports',
          'audit:release-tools',
          'audit:dist-urls',
          'tests',
        ]);
        for (const step of report.steps) {
          expect(step.ok, `Step "${step.id}" failed: ${step.errors.join('\n')}`).toBe(true);
        }
        expect(report.buildSummary?.ok).toBe(true);
        expect(report.buildSummary?.reproducible).toBe(true);
        expect(report.buildSummary?.budgetsOk).toBe(true);
        expect(report.buildSummary?.aggregateSha256).toMatch(/^[0-9a-f]{64}$/);
      } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
      }
    },
    100_000,
  );
});

describe('Deep Audit Commit 7 regressions (P1 #1 recursion guard & P1 #3 --json error contract)', () => {
  it('P1 #1: blocks recursive execution immediately when NIGHTCODEX_PREFLIGHT_INNER=1 (CLI + programmatic)', async () => {
    const start = Date.now();
    const proc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/preflight.ts', '--fast', '--json'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 10_000,
        env: { ...process.env, NIGHTCODEX_PREFLIGHT_INNER: '1' },
      },
    );
    const elapsedMs = Date.now() - start;
    expect(proc.error).toBeUndefined();
    expect(proc.status).toBe(1);
    expect(elapsedMs).toBeLessThan(3000);
    const payload = JSON.parse(proc.stdout) as { ok: boolean; error: string; errors: string[] };
    expect(payload.ok).toBe(false);
    expect(payload.error).toMatch(/recursive|NIGHTCODEX_PREFLIGHT_INNER/i);
    expect(payload.errors).toEqual([payload.error]);

    // Programmatic runReleasePreflight() must also block immediately when NIGHTCODEX_PREFLIGHT_INNER=1
    const progProc = spawnSync(
      process.execPath,
      [
        '--import',
        './tools/balance/ts-loader.mjs',
        '--input-type=module',
        '-e',
        `import { runReleasePreflight } from './tools/release/preflight.ts'; try { await runReleasePreflight({ mode: 'fast' }); console.log('ALLOWED'); } catch (e) { console.log('BLOCKED:' + (e instanceof Error ? e.message : String(e))); }`,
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

  it('P1 #2: runNodeCommandStep enforces timeoutMs and settles promptly on abort even when a detached grandchild inherits stdio pipes', async () => {
    // 1. Timeout test: 30s sleeper must settle with TIMEOUT in < 2000ms
    const timeoutStart = Date.now();
    const timeoutRes = await runNodeCommandStep({
      id: 'timeout-probe',
      label: 'Timeout probe',
      cwd: REPO_ROOT,
      args: ['-e', 'setTimeout(() => {}, 30000)'],
      timeoutMs: 250,
    });
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.summary).toBe('TIMEOUT');
    expect(Date.now() - timeoutStart).toBeLessThan(3000);

    // 2. Detached pipe-inheriting grandchild test: child exits immediately while detached grandchild holds stdout/stderr open
    const tmpDir = makeTempDir('nightcodex-grandchild-');
    const pidFile = path.join(tmpDir, 'gc.pid');
    const ac = new AbortController();
    let gcPid: number | null = null;
    try {
      const childScript = [
        'const fs = require("node:fs");',
        'const { spawn } = require("node:child_process");',
        'const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {',
        '  detached: true,',
        '  stdio: ["ignore", process.stdout, process.stderr],',
        '  windowsHide: true,',
        '});',
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid), "utf8");`,
        'gc.unref();',
        'process.exit(0);',
      ].join(' ');

      const stepPromise = runNodeCommandStep({
        id: 'grandchild-abort',
        label: 'Grandchild pipe-holder probe',
        cwd: REPO_ROOT,
        args: ['-e', childScript],
        signal: ac.signal,
      });

      // Wait until detached grandchild PID is written (child has spawned it and exited)
      const waitDeadline = Date.now() + 5000;
      while (!fs.existsSync(pidFile) && Date.now() < waitDeadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(fs.existsSync(pidFile)).toBe(true);
      gcPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      expect(Number.isSafeInteger(gcPid) && gcPid > 0).toBe(true);

      const abortStart = Date.now();
      ac.abort();
      let raceTimer: ReturnType<typeof setTimeout> | null = null;
      const abortRes = await Promise.race([
        stepPromise,
        new Promise<null>((resolve) => {
          raceTimer = setTimeout(() => resolve(null), 2500);
          raceTimer.unref();
        }),
      ]);
      if (raceTimer !== null) {
        clearTimeout(raceTimer);
      }
      expect(abortRes, 'runNodeCommandStep hung on abort with pipe-inheriting grandchild').not.toBeNull();
      expect(abortRes?.ok).toBe(false);
      expect(abortRes?.summary).toBe('ABORTED');
      expect(Date.now() - abortStart).toBeLessThan(2500);

      // Invalid timeoutMs (<= 0 or NaN) must fail closed immediately
      await expect(
        runNodeCommandStep({
          id: 'bad-timeout',
          label: 'Bad timeout',
          cwd: REPO_ROOT,
          args: ['-e', 'process.exit(0)'],
          timeoutMs: 0,
        }),
      ).rejects.toThrow(/Invalid timeoutMs/i);
      await expect(
        runNodeCommandStep({
          id: 'nan-timeout',
          label: 'NaN timeout',
          cwd: REPO_ROOT,
          args: ['-e', 'process.exit(0)'],
          timeoutMs: Number.NaN,
        }),
      ).rejects.toThrow(/Invalid timeoutMs/i);
    } finally {
      if (gcPid !== null && gcPid > 0) {
        try {
          process.kill(gcPid);
        } catch {
          // Already exited.
        }
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 15_000);

  it('P1 #3: emits structured JSON error payload to stdout when CLI fails with --json', () => {
    const proc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/preflight.ts', '--json', '--fast', '--full'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 },
    );
    expect(proc.error).toBeUndefined();
    expect(proc.status).toBe(1);
    const payload = JSON.parse(proc.stdout) as { ok: boolean; error: string; errors: string[] };
    expect(payload.ok).toBe(false);
    expect(payload.error).toMatch(/mutually exclusive/i);
    expect(payload.errors).toEqual([payload.error]);
  });

  it('Cross-Commit Audit P1 #2: auditDistExternalUrls uses HTML5 scanner to catch quoted-attribute shadowing bypasses and avoid data-src false positives', () => {
    const tmpDist = makeTempDir('nightcodex-dist-url-html5-');
    try {
      // 1. Benign data-src="//marker" & inline script string must NOT false-positive
      fs.writeFileSync(
        path.join(tmpDist, 'index.html'),
        '<!doctype html><html><head></head><body><div data-src="//local-marker"></div><script>const s = \'data="//ok"\';</script></body></html>\n',
        'utf8',
      );
      const benignRes = auditDistExternalUrls(tmpDist);
      expect(benignRes.ok, benignRes.violations.join('\n')).toBe(true);

      // 2. Quoted-attribute shadowing bypass MUST be caught
      fs.writeFileSync(
        path.join(tmpDist, 'index.html'),
        '<!doctype html><html><head></head><body><img data-x="src=\'" src="//cdn.evil/beacon.png" data-y="\'"></body></html>\n',
        'utf8',
      );
      const bypassRes = auditDistExternalUrls(tmpDist);
      expect(bypassRes.ok).toBe(false);
      expect(bypassRes.violations.some((v) => v.includes('//cdn.evil/beacon.png'))).toBe(true);
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('Spot-Check Audit P1 #2 & P2 #7: blocks HTML entity/imagesrcset/ping/allowlist-%20 external URL bypasses and rejects timeoutMs > 2^31-1', async () => {
    // 1. P2 #7: 32-bit signed setTimeout overflow (> 2_147_483_647) must reject immediately instead of clamping to 1ms
    for (const badTimeout of [2_147_483_648, Number.MAX_SAFE_INTEGER]) {
      await expect(
        runNodeCommandStep({
          id: 'overflow-timeout',
          label: 'overflow-timeout',
          cwd: REPO_ROOT,
          args: ['-e', 'process.exit(0)'],
          timeoutMs: badTimeout,
        }),
      ).rejects.toThrow(/Invalid timeoutMs/i);
    }

    const tmpDist = makeTempDir('nightcodex-spotcheck-preflight-');
    try {
      fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });

      // 2a. Legitimate percent-encoded inline SVG favicon W3C xmlns MUST remain allowlisted
      fs.writeFileSync(
        path.join(tmpDist, 'index.html'),
        '<!doctype html><html><head><link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20viewBox=%220%200%2032%2032%22%3E%3C/svg%3E"></head><body></body></html>\n',
        'utf8',
      );
      const okSvgRes = auditDistExternalUrls(tmpDist);
      expect(okSvgRes.ok, okSvgRes.violations.join('\n')).toBe(true);

      // 2b. HTML character-reference bypasses (&#x2f;&#x2f; and &#104;ttps://) MUST be caught
      for (const badHtml of [
        '<!doctype html><html><body><img src="&#x2f;&#x2f;cdn.evil/beacon.png"></body></html>\n',
        '<!doctype html><html><body><img src="&#104;ttps://cdn.evil/beacon.png"></body></html>\n',
        '<!doctype html><html><head><link rel="preload" as="image" imagesrcset="//cdn.evil/x.png 1x"></head><body></body></html>\n',
        '<!doctype html><html><body><a href="./ok" ping="//cdn.evil/track">x</a></body></html>\n',
        '<!doctype html><html><head><link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cimage%20href=%22https://cdn.evil/pwn.png%22/%3E%3C/svg%3E"></head><body></body></html>\n',
      ]) {
        fs.writeFileSync(path.join(tmpDist, 'index.html'), badHtml, 'utf8');
        const res = auditDistExternalUrls(tmpDist);
        expect(res.ok, `HTML bypass should fail: ${badHtml}`).toBe(false);
      }

      // Reset index.html to clean and verify JS allowlist %20 truncation bypasses
      fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body></body></html>\n', 'utf8');
      const phaserPath = path.join(tmpDist, 'assets', 'vendor-phaser-Cum6xjuD.js');
      fs.writeFileSync(phaserPath, '/* banner */\nfetch("https://phaser.io/%20track");\n', 'utf8');
      const phaserBypass = auditDistExternalUrls(tmpDist);
      expect(phaserBypass.ok).toBe(false);
      expect(phaserBypass.violations.some((v) => v.includes('https://phaser.io/%20track'))).toBe(true);

      fs.rmSync(phaserPath, { force: true });
      const appPath = path.join(tmpDist, 'assets', 'index-AAA11111.js');
      fs.writeFileSync(appPath, 'fetch("http://www.w3.org/2000/svg%20/pwn");\n', 'utf8');
      const w3cBypass = auditDistExternalUrls(tmpDist);
      expect(w3cBypass.ok).toBe(false);
      expect(w3cBypass.violations.some((v) => v.includes('http://www.w3.org/2000/svg%20/pwn'))).toBe(true);
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('Spot-Check R2 P1 #1 & P1 #2: allows multi-namespace W3C SVG data URIs (xmlns:xlink & foreignObject) and blocks backslash/schemeless-slash external URLs', () => {
    const tmpDist = makeTempDir('nightcodex-spotcheck-r2-preflight-');
    try {
      // 1. P1 #1 positives: valid multi-namespace W3C SVG data URIs must PASS
      for (const validSvgHtml of [
        '<!doctype html><html><head><link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20xmlns:xlink=%22http://www.w3.org/1999/xlink%22/%3E"></head><body></body></html>\n',
        '<!doctype html><html><head><link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%3E%3CforeignObject%20xmlns=%22http://www.w3.org/1999/xhtml%22/%3E%3C/svg%3E"></head><body></body></html>\n',
      ]) {
        fs.writeFileSync(path.join(tmpDist, 'index.html'), validSvgHtml, 'utf8');
        const okRes = auditDistExternalUrls(tmpDist);
        expect(okRes.ok, `Valid multi-ns SVG should pass: ${okRes.violations.join('\n')}`).toBe(true);
        expect(okRes.allowlistedCount).toBe(2);
      }

      // 2. P1 #1 negative: smuggled external URL after a second W3C namespace must still FAIL
      fs.writeFileSync(
        path.join(tmpDist, 'index.html'),
        '<!doctype html><html><head><link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20xmlns:xlink=%22http://www.w3.org/1999/xlink%22%3E%3Cimage%20href=%22https://cdn.evil/pwn.png%22/%3E%3C/svg%3E"></head><body></body></html>\n',
        'utf8',
      );
      const smuggledRes = auditDistExternalUrls(tmpDist);
      expect(smuggledRes.ok).toBe(false);
      expect(
        smuggledRes.violations.some((v) => /disallowed external URL/i.test(v)),
        smuggledRes.violations.join('\n'),
      ).toBe(true);

      // 3. P1 #2 negatives: WHATWG URL §4.3 backslash-normalized & schemeless-slash external URLs must all FAIL
      for (const badBackslashHtml of [
        '<!doctype html><html><body><img src="/\\cdn.evil/beacon.png"></body></html>\n',
        '<!doctype html><html><body><img src="\\\\cdn.evil/beacon.png"></body></html>\n',
        '<!doctype html><html><body><img src="\\/cdn.evil/beacon.png"></body></html>\n',
        '<!doctype html><html><body><img src="https:\\\\cdn.evil/beacon.png"></body></html>\n',
        '<!doctype html><html><body><img src="https:/\\cdn.evil/beacon.png"></body></html>\n',
        '<!doctype html><html><body><img src="&sol;&bsol;cdn.evil/beacon.png"></body></html>\n',
        '<!doctype html><html><body><img src="https:cdn.evil/beacon.png"></body></html>\n',
      ]) {
        fs.writeFileSync(path.join(tmpDist, 'index.html'), badBackslashHtml, 'utf8');
        const res = auditDistExternalUrls(tmpDist);
        expect(res.ok, `Backslash/scheme bypass must fail: ${badBackslashHtml}`).toBe(false);
        expect(
          res.violations.some((v) => /external URL|protocol-relative/i.test(v)),
          `Expected URL diagnostic for ${badBackslashHtml}, got:\n${res.violations.join('\n')}`,
        ).toBe(true);
      }
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('Post-C9b Audit P1 #1: blocks CSS comment/image-set bypasses, inline style entities, and <meta http-equiv="refresh"> external URLs', () => {
    const tmpDist = makeTempDir('nightcodex-postc9b-p11-preflight-');
    try {
      fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body></body></html>\n', 'utf8');

      // 1. CSS comment & image-set bypasses
      for (const badCss of [
        '@import/*c*/"//cdn.evil/font.css";\n',
        'body{background:url(/*c*/"//cdn.evil/bg.png");}\n',
        'body{background-image:image-set("//cdn.evil/bg.png" 1x);}\n',
        'body{background-image:-webkit-image-set(\'//cdn.evil/bg2.png\' 2x);}\n',
      ]) {
        fs.writeFileSync(path.join(tmpDist, 'assets', 'a.css'), badCss, 'utf8');
        const res = auditDistExternalUrls(tmpDist);
        expect(res.ok, `CSS bypass must fail: ${badCss}`).toBe(false);
        expect(
          res.violations.some((v) => /external URL|protocol-relative/i.test(v)),
          `Expected URL diagnostic for ${badCss}, got:\n${res.violations.join('\n')}`,
        ).toBe(true);
      }
      fs.rmSync(path.join(tmpDist, 'assets', 'a.css'), { force: true });

      // 2. HTML inline style entities & <meta http-equiv="refresh"> bypasses
      for (const badHtml of [
        '<!doctype html><html><body><div style="background:url(&#104;ttps://cdn.evil/beacon.png)"></div></body></html>\n',
        '<!doctype html><html><body><div style="background:url(&#x2f;&#x2f;cdn.evil/beacon.png)"></div></body></html>\n',
        '<!doctype html><html><body><div style="background:url(/*c*/\'//cdn.evil/beacon.png\')"></div></body></html>\n',
        '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=//cdn.evil/pwn"></head><body></body></html>\n',
        '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=&#104;ttps://cdn.evil/pwn"></head><body></body></html>\n',
      ]) {
        fs.writeFileSync(path.join(tmpDist, 'index.html'), badHtml, 'utf8');
        const res = auditDistExternalUrls(tmpDist);
        expect(res.ok, `HTML style/meta bypass must fail: ${badHtml}`).toBe(false);
        expect(
          res.violations.some((v) => /external URL|protocol-relative/i.test(v)),
          `Expected URL diagnostic for ${badHtml}, got:\n${res.violations.join('\n')}`,
        ).toBe(true);
      }
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('Post-C9b R2 P1 #1 & P1 #2: blocks apostrophe-preceded <style> comments/image-set, unescaped-newline CSS quotes, HTML5 refresh unclosed-quote/space delimiters, and CSS url()/@import https: scheme bypasses', () => {
    const tmpDist = makeTempDir('nightcodex-postc9b-r2-preflight-');
    try {
      fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body></body></html>\n', 'utf8');

      // 1. Standalone CSS bypasses (unescaped newline in string, https: without //, CSS-escaped backslash)
      for (const badCss of [
        'a{content:"broken\n}\nbody{background:url(/*c*/\'//cdn.evil/bg.png\');}\n',
        'body{background:url("https:cdn.evil/bg.png");}\n',
        '@import "https:cdn.evil/font.css";\n',
        'body{background:url("https:/\\\\cdn.evil/bg.png");}\n',
        // R3 P2: CSS backslash-newline string continuations (LF & CRLF), image-set hex escapes, and unquoted url() hex escapes
        'body{background:url("https:\\\n//cdn.evil/bg.png");}\n',
        'body{background:url("https:\\\r\n//cdn.evil/bg.png");}\n',
        '@import "\\\n//cdn.evil/font.css";\n',
        'body{background-image:image-set("\\68 ttps://cdn.evil/bg.png" 1x);}\n',
        'body{background-image:image-set("https:\\\n//cdn.evil/bg.png" 1x);}\n',
        'body{background:url(\\68 ttps://cdn.evil/bg.png);}\n',
      ]) {
        fs.writeFileSync(path.join(tmpDist, 'assets', 'a.css'), badCss, 'utf8');
        const res = auditDistExternalUrls(tmpDist);
        expect(res.ok, `R2 CSS bypass must fail: ${badCss}`).toBe(false);
        expect(
          res.violations.some((v) => /external URL|protocol-relative/i.test(v)),
          `Expected URL diagnostic for ${badCss}, got:\n${res.violations.join('\n')}`,
        ).toBe(true);
      }
      fs.rmSync(path.join(tmpDist, 'assets', 'a.css'), { force: true });

      // 2. HTML bypasses (apostrophe before <style>, HTML5 §4.2.5.3 refresh unclosed quote & whitespace delimiter, inline style https:)
      for (const badHtml of [
        '<!doctype html><html><head><title>Hero\'s Night</title><style>body{background:url(/*c*/"//cdn.evil/bg.png");}</style></head><body></body></html>\n',
        '<!doctype html><html><head><title>Don\'t</title><style>body{background-image:image-set(/*)*/"//cdn.evil/bg.png" 1x);}</style></head><body></body></html>\n',
        '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=\'//cdn.evil/pwn"></head><body></body></html>\n',
        '<!doctype html><html><head><meta http-equiv="refresh" content="0 //cdn.evil/pwn"></head><body></body></html>\n',
        '<!doctype html><html><body><div style="background:url(\'https:cdn.evil/bg.png\')"></div></body></html>\n',
      ]) {
        fs.writeFileSync(path.join(tmpDist, 'index.html'), badHtml, 'utf8');
        const res = auditDistExternalUrls(tmpDist);
        expect(res.ok, `R2 HTML bypass must fail: ${badHtml}`).toBe(false);
        expect(
          res.violations.some((v) => /external URL|protocol-relative/i.test(v)),
          `Expected URL diagnostic for ${badHtml}, got:\n${res.violations.join('\n')}`,
        ).toBe(true);
      }
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('C10 Quality Audit R1 (P1 #1 & P2 #2): handles unquoted CSS backslash escapes in stripCssComments and scans image-set() in linear O(N) with string/escape context', () => {
    const tmpDist = makeTempDir('nightcodex-c10-quality-preflight-');
    try {
      fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body></body></html>\n', 'utf8');

      // 1. P1 #1: Unquoted CSS backslash escapes & R2 P1 #1: quoted CSS hex-escape + newline continuations
      for (const badCss of [
        ":root{--x:\\/*}body{background:url('//cdn.evil/bg.png')}\n",
        ".a\\\"{color:red}body{background:url(/*c*/'//cdn.evil/bg.png')}\n",
        ".a\\\"{color:red}@import/*c*/'//cdn.evil/font.css';\n",
        ".a\\\\/*\"*/body{background:url(/*c*/'//cdn.evil/bg.png')}\n",
        'body{background-image:image-set(\\) "//cdn.evil/escaped-paren.png" 1x)}\n',
        'body{background-image:image-set(\\" "//cdn.evil/escaped-quote.png" 1x)}\n',
        // R2 P1 #1: quoted CSS hex escapes consuming trailing LF/CRLF per CSS Syntax Level 3 §4.3.7
        '.a{content:"x\\20\n/*"}body{background:url(\'//cdn.evil/bg.png\')}\n',
        '.a{content:"x\\20\r\n/*"}body{background:url(\'//cdn.evil/bg.png\')}\n',
        '.a{content:"x\\20\n"}body{background:url(/*c*/\'//cdn.evil/bg.png\')}\n',
        'body{background-image:image-set("\\2f\n/cdn.evil/bg.png" 1x)}\n',
        '.a{content:"x\\20\n"}body{background-image:image-set(\'//cdn.evil/bg.png\' 1x)}\n',
        'body{background:url("\\2f\n/cdn.evil/bg.png")}\n',
        'body{background:url("\\2f\r\n/cdn.evil/bg.png")}\n',
        '@import "\\2f\n/cdn.evil/font.css";\n',
        // 7-hex-digit escape does NOT consume trailing newline (bad-string terminates at \n)
        '.a{content:"\\1234567\n}body{background:url(/*c*/\'//cdn.evil/bg.png\')}\n',
      ]) {
        fs.writeFileSync(path.join(tmpDist, 'assets', 'a.css'), badCss, 'utf8');
        const res = auditDistExternalUrls(tmpDist);
        expect(res.ok, `Unquoted escape / nested image-set bypass must fail: ${badCss}`).toBe(false);
        expect(res.violations.some((u) => u.includes('//cdn.evil/'))).toBe(true);
      }

      // Nested image-set must catch BOTH nested and outer URLs
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'a.css'),
        'body{background-image:image-set(image-set("//cdn.evil/nested.png" 1x), "//cdn.evil/outer.png" 2x)}\n',
        'utf8',
      );
      const nestedImageSetRes = auditDistExternalUrls(tmpDist);
      expect(nestedImageSetRes.ok).toBe(false);
      expect(nestedImageSetRes.violations.some((u) => u.includes('//cdn.evil/nested.png'))).toBe(true);
      expect(nestedImageSetRes.violations.some((u) => u.includes('//cdn.evil/outer.png'))).toBe(true);

      // 2. P1 #1 inline <style> variant
      fs.rmSync(path.join(tmpDist, 'assets', 'a.css'), { force: true });
      fs.writeFileSync(
        path.join(tmpDist, 'index.html'),
        "<!doctype html><html><head><style>:root{--x:\\/*}body{background:url('//cdn.evil/bg.png')}</style></head><body></body></html>\n",
        'utf8',
      );
      const inlineStyleRes = auditDistExternalUrls(tmpDist);
      expect(inlineStyleRes.ok).toBe(false);
      expect(inlineStyleRes.violations.some((u) => u.includes('//cdn.evil/'))).toBe(true);

      // 3. P2 #2 & R2 ReDoS guard: Quoted string containing image-set("//not-a-url") must NOT false-positive,
      //    and pathological unclosed image-set / escaped url() strings must finish linearly (<200ms)
      fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body></body></html>\n', 'utf8');
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'a.css'),
        [
          `.a{content:'image-set("//not-a-url")'}`,
          'image-set('.repeat(15_000),
          `url("${'\\aa'.repeat(5_000)}`,
          `url("${'\\aa\n'.repeat(5_000)}`,
          `url("${'\\\r\n'.repeat(5_000)}`,
        ].join('\n'),
        'utf8',
      );
      const t0 = performance.now();
      const benignRes = auditDistExternalUrls(tmpDist);
      const elapsedMs = performance.now() - t0;
      expect(benignRes.ok, benignRes.violations.join('\n')).toBe(true);
      expect(elapsedMs).toBeLessThan(200);
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('Commit 14: extractStepFailureDiagnosticLines & runNodeCommandStep preserve stderr FAIL/AssertionError details even behind noisy passing stdout and strip ANSI codes', async () => {
    // 1. Vitest pattern: FAIL + AssertionError on stderr, 30 passing ✓ lines + summary on stdout
    const noisyStdout = [
      ...Array.from({ length: 30 }, (_, idx) => ` \x1b[32m✓\x1b[39m tests/passing-${idx}.test.ts (5 tests) 12ms`),
      ' \x1b[1m\x1b[31mTest Files\x1b[39m\x1b[22m  1 failed | 335 passed (336)',
      ' \x1b[1mTests\x1b[22m       1 failed | 3691 passed (3692)',
    ].join('\n');
    const vitestStderr = [
      '\x1b[31m FAIL \x1b[39m tests/example-broken.test.ts > suite > breaks loudly',
      '\x1b[31mAssertionError: expected 1 to be 2\x1b[39m',
      ' ❯ tests/example-broken.test.ts:42:11',
    ].join('\n');

    const extracted = extractStepFailureDiagnosticLines(vitestStderr, noisyStdout);
    expect(extracted.every((line) => !/\x1b\[/.test(line))).toBe(true);
    expect(extracted.some((line) => line.includes('FAIL  tests/example-broken.test.ts'))).toBe(true);
    expect(extracted.some((line) => line.includes('AssertionError: expected 1 to be 2'))).toBe(true);
    expect(extracted.some((line) => line.includes('tests/example-broken.test.ts:42:11'))).toBe(true);
    expect(extracted.some((line) => line.includes('Test Files  1 failed | 335 passed (336)'))).toBe(true);
    expect(extracted.some((line) => line.includes('tests/passing-25.test.ts'))).toBe(false);

    // 2. TypeScript compiler errors on stdout with empty stderr
    const tscStdout = [
      'tools/release/demo.ts(12,5): error TS2322: Type \'string\' is not assignable to type \'number\'.',
      'tools/release/demo.ts(19,3): error TS2304: Cannot find name \'missingSymbol\'.',
    ].join('\n');
    const tscLines = extractStepFailureDiagnosticLines('', tscStdout);
    expect(tscLines).toEqual([
      "tools/release/demo.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      "tools/release/demo.ts(19,3): error TS2304: Cannot find name 'missingSymbol'.",
    ]);

    // 3. Generic fallback (no known failure keywords): never drops stderr behind noisy stdout
    const genericStderr = Array.from({ length: 10 }, (_, idx) => `stderr-detail-${idx}`).join('\n');
    const genericStdout = Array.from({ length: 25 }, (_, idx) => `stdout-noise-${idx}`).join('\n');
    const fallbackLines = extractStepFailureDiagnosticLines(genericStderr, genericStdout, 10);
    expect(fallbackLines.length).toBeLessThanOrEqual(10);
    expect(fallbackLines.some((l) => l.includes('stderr-detail-9'))).toBe(true);
    expect(fallbackLines.some((l) => l.includes('stdout-noise-24'))).toBe(true);

    // 4. Live runNodeCommandStep subprocess emitting Vitest-style stderr + 30 passing stdout lines
    const liveStep = await runNodeCommandStep({
      id: 'tests',
      label: 'Synthetic failing test suite',
      cwd: REPO_ROOT,
      args: [
        '-e',
        [
          "process.stderr.write('\\x1b[31mFAIL\\x1b[39m tests/live-fail.test.ts > boom\\nAssertionError: expected true to be false\\n ❯ tests/live-fail.test.ts:88:5\\n');",
          "for (let i = 0; i < 30; i += 1) process.stdout.write(` ✓ tests/ok-${i}.test.ts 5ms\\n`);",
          "process.stdout.write(' Test Files  1 failed | 30 passed (31)\\n');",
          'process.exit(1);',
        ].join(''),
      ],
    });
    expect(liveStep.ok).toBe(false);
    expect(liveStep.errors.every((e) => !/\x1b\[/.test(e))).toBe(true);
    expect(liveStep.errors.some((e) => e.includes('FAIL tests/live-fail.test.ts'))).toBe(true);
    expect(liveStep.errors.some((e) => e.includes('AssertionError: expected true to be false'))).toBe(true);
    expect(liveStep.errors.some((e) => e.includes('Test Files  1 failed | 30 passed (31)'))).toBe(true);

    // 5. formatPreflightHumanReport displays up to 16 error lines without truncating a 10-line failure block
    const tenLineReport: ReleasePreflightReport = {
      ok: false,
      mode: 'fast',
      repoRoot: REPO_ROOT,
      outDir: path.join(REPO_ROOT, 'dist'),
      wallDurationMs: 100,
      steps: [
        {
          id: 'tests',
          label: 'Tests',
          ok: false,
          durationMs: 90,
          summary: 'FAIL (exit code 1)',
          errors: Array.from({ length: 10 }, (_, idx) => `ERR_LINE_${idx}`),
        },
      ],
      buildSummary: null,
      failureReasons: ['[tests] FAIL'],
    };
    const human = formatPreflightHumanReport(tenLineReport);
    expect(human).toContain('ERR_LINE_9');
    expect(human).not.toContain('... (+2 more)');
  });

  it('Commit 14 R1 Audit (Findings #3-#7): closes 17-vs-16 off-by-one, tightens Vitest summary regex, preserves salient lines at maxLines=1/2, balances fallback stderr, and strips OSC/colon-CSI/CR', async () => {
    // Finding #3: 15 salient lines + 2 summary lines through live runNodeCommandStep -> formatPreflightHumanReport must NOT drop Tests summary behind (+1 more)
    const heavyStep = await runNodeCommandStep({
      id: 'tests',
      label: 'Heavy failing test suite',
      cwd: REPO_ROOT,
      args: [
        '-e',
        [
          "for (let i = 0; i < 15; i += 1) process.stderr.write(`FAIL tests/f${i}.test.ts > broken_${i}\\n`);",
          "process.stdout.write(' Test Files  15 failed | 321 passed (336)\\n');",
          "process.stdout.write(' Tests       15 failed | 3677 passed (3692)\\n');",
          'process.exit(1);',
        ].join(''),
      ],
    });
    expect(heavyStep.ok).toBe(false);
    expect(heavyStep.errors.length).toBeLessThanOrEqual(16);
    expect(heavyStep.errors.some((e) => e.includes('Tests       15 failed | 3677 passed (3692)'))).toBe(true);
    const heavyHuman = formatPreflightHumanReport({
      ok: false,
      mode: 'full',
      repoRoot: REPO_ROOT,
      outDir: path.join(REPO_ROOT, 'dist'),
      wallDurationMs: 100,
      steps: [heavyStep],
      buildSummary: null,
      failureReasons: ['[tests] FAIL'],
    });
    expect(heavyHuman).toContain('Tests       15 failed | 3677 passed (3692)');
    expect(heavyHuman).not.toContain('... (+1 more)');

    // Finding #4: Broad "Tests ..." failure lines must NOT be swallowed into summaryMap or overwrite real Vitest summary
    const swallowedStderr = [
      'Tests failed: AssertionError: expected 1 to be 2',
      ...Array.from({ length: 20 }, (_, i) => `at frame_${i}`),
    ].join('\n');
    const swallowedOut = extractStepFailureDiagnosticLines(swallowedStderr, '', 5);
    expect(swallowedOut).toContain('Tests failed: AssertionError: expected 1 to be 2');

    const corruptedSummary = extractStepFailureDiagnosticLines(
      'FAIL tests/a.test.ts > x\nAssertionError: boom',
      ' Test Files  1 failed | 10 passed (11)\n Tests       1 failed | 50 passed (51)\n  Tests  cleanup complete',
    );
    expect(corruptedSummary.some((l) => l.includes('Tests       1 failed | 50 passed (51)'))).toBe(true);
    expect(corruptedSummary.some((l) => l.includes('cleanup complete'))).toBe(false);

    // Finding #5: maxLines=1/2 still retains at least 1 salient failure line, and fallback uses unused stdout slots for stderr
    const limit1 = extractStepFailureDiagnosticLines(
      'FAIL tests/a.test.ts > boom\nAssertionError: expected 1 to be 2',
      ' Test Files  1 failed | 10 passed (11)\n Tests       1 failed | 50 passed (51)',
      1,
    );
    expect(limit1).toEqual(['FAIL tests/a.test.ts > boom']);

    const limit2 = extractStepFailureDiagnosticLines(
      'FAIL tests/a.test.ts > boom\nAssertionError: expected 1 to be 2',
      ' Test Files  1 failed | 10 passed (11)\n Tests       1 failed | 50 passed (51)',
      2,
    );
    expect(limit2).toEqual(['FAIL tests/a.test.ts > boom', ' Test Files  1 failed | 10 passed (11)']);

    const unbalancedFallback = extractStepFailureDiagnosticLines(
      Array.from({ length: 20 }, (_, i) => `stderr-${i}`).join('\n'),
      'stdout-0',
      16,
    );
    expect(unbalancedFallback).toHaveLength(16);
    expect(unbalancedFallback[0]).toBe('stderr-5');
    expect(unbalancedFallback[14]).toBe('stderr-19');
    expect(unbalancedFallback[15]).toBe('stdout-0');

    // Finding #6: OSC hyperlinks, colon-CSI truecolor escapes, and bare \r overwrites must be stripped/split cleanly
    const oscAndColon = extractStepFailureDiagnosticLines(
      '\x1b]8;;file:///a.ts\x07FAIL tests/osc.test.ts\x1b]8;;\x07\n\x1b[38:2::255:0:0mFAIL tests/colon.test.ts\x1b[0m\n',
      ' ✓ tests/ok.test.ts\r FAIL tests/cr.test.ts > boom\n',
    );
    expect(oscAndColon.every((l) => !/[\x1b\x07\r]/.test(l))).toBe(true);
    expect(oscAndColon.some((l) => l.includes('FAIL tests/osc.test.ts'))).toBe(true);
    expect(oscAndColon.some((l) => l.includes('FAIL tests/colon.test.ts'))).toBe(true);
    expect(oscAndColon.some((l) => l.includes('FAIL tests/cr.test.ts > boom'))).toBe(true);
  });

  it('Commit 14c Retro Audit (Findings #2, #7, #10, #11, #12): resolves relative outDir against repoRoot, streams bounded chunks cleanly, safely formats null-proto options, avoids Math.max spread overflow, and reports ABORTED over TIMEOUT on forceCloseTimer', async () => {
    // 1. Finding #2: programmatic relative outDir resolves against repoRoot (NOT process.cwd())
    const tmpRepo = makeTempDir('nightcodex-preflight-relroot-');
    try {
      const preAborted = new AbortController();
      preAborted.abort();
      await expect(
        runReleasePreflight({
          mode: 'fast',
          repoRoot: tmpRepo,
          outDir: 'custom-dist',
          signal: preAborted.signal,
        }),
      ).rejects.toThrow(/aborted by signal/i);
      await expect(
        runReleasePreflight({
          mode: 'fast',
          repoRoot: tmpRepo,
          outDir: '   ',
        }),
      ).rejects.toThrow(/non-empty valid path/i);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }

    // 2. Finding #7 + R2 P2 #4: bounded chunk queue retains final failure lines on the SAME overflowed stream (both stdout and stderr) and evicts head lines
    const noisyStdoutStep = await runNodeCommandStep({
      id: 'noisy-stdout',
      label: 'Noisy stdout failing process',
      cwd: REPO_ROOT,
      args: [
        '-e',
        [
          "process.stdout.write('FAIL tests/evicted-head.test.ts > early\\n');",
          "for (let i = 0; i < 4000; i += 1) process.stdout.write(` ✓ tests/ok-${i}.test.ts 1ms (${'x'.repeat(40)})\\n`);",
          "process.stdout.write('FAIL tests/final-stdout-boom.test.ts > end\\nAssertionError: stdout tail preserved\\n');",
          'process.exit(1);',
        ].join(''),
      ],
    });
    expect(noisyStdoutStep.ok).toBe(false);
    expect(noisyStdoutStep.errors.some((e) => e.includes('FAIL tests/final-stdout-boom.test.ts > end'))).toBe(true);
    expect(noisyStdoutStep.errors.some((e) => e.includes('AssertionError: stdout tail preserved'))).toBe(true);
    expect(noisyStdoutStep.errors.some((e) => e.includes('evicted-head.test.ts'))).toBe(false);

    const noisyStderrStep = await runNodeCommandStep({
      id: 'noisy-stderr',
      label: 'Noisy stderr failing process',
      cwd: REPO_ROOT,
      args: [
        '-e',
        [
          "process.stderr.write('FAIL tests/evicted-stderr-head.test.ts > early\\n');",
          "for (let i = 0; i < 4000; i += 1) process.stderr.write(` ✓ tests/ok-${i}.test.ts 1ms (${'y'.repeat(40)})\\n`);",
          "process.stderr.write('FAIL tests/final-stderr-boom.test.ts > end\\nAssertionError: stderr tail preserved\\n');",
          'process.exit(1);',
        ].join(''),
      ],
    });
    expect(noisyStderrStep.ok).toBe(false);
    expect(noisyStderrStep.errors.some((e) => e.includes('FAIL tests/final-stderr-boom.test.ts > end'))).toBe(true);
    expect(noisyStderrStep.errors.some((e) => e.includes('AssertionError: stderr tail preserved'))).toBe(true);
    expect(noisyStderrStep.errors.some((e) => e.includes('evicted-stderr-head.test.ts'))).toBe(false);

    // 3. Finding #10: null-prototype options must NOT throw TypeError: Cannot convert object to primitive value
    await expect(
      runReleasePreflight({
        mode: Object.create(null) as unknown as 'fast',
      }),
    ).rejects.toThrow(/Invalid preflight mode "\[Object\]"/);
    await expect(
      runNodeCommandStep({
        id: 'bad-timeout',
        label: 'Bad timeout',
        cwd: REPO_ROOT,
        args: ['-e', 'process.exit(0)'],
        timeoutMs: Object.create(null) as unknown as number,
      }),
    ).rejects.toThrow(/Invalid timeoutMs "\[Object\]"/);

    // 4. Finding #11: formatPreflightHumanReport handles 200,000 steps without RangeError
    const hugeSteps = Array.from({ length: 200_000 }, () => ({
      id: 'typecheck',
      label: 'Typecheck',
      ok: true,
      durationMs: 0,
      summary: 'PASS',
      errors: [],
    }));
    const hugeHuman = formatPreflightHumanReport({
      ok: true,
      mode: 'fast',
      repoRoot: REPO_ROOT,
      outDir: path.join(REPO_ROOT, 'dist'),
      wallDurationMs: 1,
      steps: hugeSteps,
      buildSummary: null,
      failureReasons: [],
    });
    expect(hugeHuman).toContain('Nightcodex Release Preflight — PASS');

    // 5. Finding #12 + R2 P1 #2: deterministic, leak-free scheduleForceClose race where direct child exits immediately while detached grandchild keeps stdio open
    const raceTmpDir = makeTempDir('nightcodex-c14c-race-');
    const racePidFile = path.join(raceTmpDir, 'gc.pid');
    const raceAc = new AbortController();
    let raceGcPid: number | null = null;
    try {
      const childScript = [
        'const fs = require("node:fs");',
        'const { spawn } = require("node:child_process");',
        'const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {',
        '  detached: true,',
        '  stdio: ["ignore", process.stdout, process.stderr],',
        '  windowsHide: true,',
        '});',
        `fs.writeFileSync(${JSON.stringify(racePidFile)}, String(gc.pid), "utf8");`,
        'gc.unref();',
        'process.exit(0);',
      ].join(' ');

      const launchAt = Date.now();
      const racePromise = runNodeCommandStep({
        id: 'abort-timeout-race',
        label: 'Abort-Timeout Race',
        cwd: REPO_ROOT,
        args: ['-e', childScript],
        timeoutMs: 1500,
        signal: raceAc.signal,
      });

      const waitDeadline = Date.now() + 5000;
      while (!fs.existsSync(racePidFile) && Date.now() < waitDeadline) {
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(fs.existsSync(racePidFile)).toBe(true);
      raceGcPid = Number(fs.readFileSync(racePidFile, 'utf8').trim());
      expect(Number.isSafeInteger(raceGcPid) && raceGcPid > 0).toBe(true);

      // Wait strictly past timeoutMs (1500ms) into the 250ms alreadyExited forceCloseTimer window (~1500ms..1750ms)
      const waitForGraceMs = Math.max(0, launchAt + 1560 - Date.now());
      if (waitForGraceMs > 0) {
        await new Promise((r) => setTimeout(r, waitForGraceMs));
      }
      raceAc.abort();

      const raceStep = await racePromise;
      expect(raceStep.ok).toBe(false);
      expect(raceStep.summary).toBe('ABORTED');
      expect(raceStep.errors.some((e) => /aborted by signal/i.test(e))).toBe(true);
    } finally {
      if (raceGcPid !== null && raceGcPid > 0) {
        try {
          process.kill(raceGcPid);
        } catch {
          // Already exited.
        }
      }
      fs.rmSync(raceTmpDir, { recursive: true, force: true });
    }
  });

  it('Commit 15b C14-Series Audit (Finding 1): blocks control chars, Windows UNC, device, and drive-relative --out-dir in parsePreflightCliArgs and runReleasePreflight before fs.lstatSync', async () => {
    expect(() => parsePreflightCliArgs(['--out-dir', 'dist\nbad'], REPO_ROOT)).toThrow(
      /non-empty|control/i,
    );
    expect(() => parsePreflightCliArgs(['--out-dir=dist\tbad'], REPO_ROOT)).toThrow(
      /non-empty|control/i,
    );
    await expect(
      runReleasePreflight({ mode: 'fast', repoRoot: REPO_ROOT, outDir: 'dist\rbad' }),
    ).rejects.toThrow(/non-empty|control/i);

    if (process.platform === 'win32') {
      const cases: ReadonlyArray<readonly [string, string, RegExp]> = [
        ['unc-backslash', '\\\\attacker\\share\\dist', /UNC|forbidden/i],
        ['unc-slash', '//attacker/share/dist', /UNC|forbidden/i],
        ['device-prefix', '\\\\?\\C:\\temp\\dist', /UNC|device|forbidden/i],
        ['drive-relative', 'C:dist', /drive-relative|forbidden/i],
      ];
      for (const [label, badPath, expectedRe] of cases) {
        expect(
          () => parsePreflightCliArgs(['--out-dir', badPath], REPO_ROOT),
          `cli-space:${label}`,
        ).toThrow(expectedRe);
        expect(
          () => parsePreflightCliArgs([`--out-dir=${badPath}`], REPO_ROOT),
          `cli-eq:${label}`,
        ).toThrow(expectedRe);

        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          await expect(
            runReleasePreflight({ mode: 'fast', repoRoot: REPO_ROOT, outDir: badPath }),
            `programmatic:${label}`,
          ).rejects.toThrow(expectedRe);
          const touchedUnc = lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0])));
          expect(touchedUnc, `programmatic:${label} must never reach fs.lstatSync`).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }
    }
  });

  it('Commit 16c Spot-Check Audit (Finding #4 + R1 #2): validates repoRoot (including null!) BEFORE path.resolve & fs.lstatSync in parsePreflightCliArgs and runReleasePreflight', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const hostileA = Object.create(null) as unknown as string;
    const hostileB = { toString: null } as unknown as string;
    for (const badRoot of ['', '   ', 'repo\nbad', 'repo\x7fbad', null as unknown as string, hostileA, hostileB]) {
      expect(() => parsePreflightCliArgs([], badRoot)).toThrow(/Invalid repoRoot/i);
      await expect(
        runReleasePreflight({ mode: 'fast', repoRoot: badRoot, signal: preAborted.signal }),
      ).rejects.toThrow(/Invalid repoRoot/i);
    }

    if (process.platform === 'win32') {
      for (const [badWin, expectedRe] of [
        ['D:rel-repo', /drive-relative/i],
        ['\\\\attacker\\share\\repo', /UNC|device|forbidden/i],
        ['//attacker/share/repo', /UNC|device|forbidden/i],
        ['bad*repo', /illegal Windows/i],
      ] as const) {
        expect(() => parsePreflightCliArgs([], badWin), `cli:${badWin}`).toThrow(expectedRe);
        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          await expect(
            runReleasePreflight({ mode: 'fast', repoRoot: badWin, signal: preAborted.signal }),
            `run:${badWin}`,
          ).rejects.toThrow(expectedRe);
          expect(lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0])))).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }
    }
  });

  it('Commit 17b Retro Audit (Findings #2 & #3): rejects filesystem-root repoRoot, leading-dash --out-dir= values, and pre-resolve Windows illegal segments', async () => {
    const tmp = makeTempDir('nightcodex-preflight-c17b-');
    try {
      const fsRoot = path.parse(tmp).root;
      const preAborted = new AbortController();
      preAborted.abort();

      // Finding #2: filesystem root cannot be used as repoRoot
      expect(() => parsePreflightCliArgs([], fsRoot)).toThrow(/filesystem root/i);
      await expect(
        runReleasePreflight({ mode: 'fast', repoRoot: fsRoot, signal: preAborted.signal }),
      ).rejects.toThrow(/filesystem root/i);

      // Finding #3 (cross-platform): leading-dash --out-dir= and leading-whitespace-dash --out-dir
      expect(() => parsePreflightCliArgs(['--out-dir=--json'], REPO_ROOT)).toThrow(
        /requires a non-empty directory path/i,
      );
      expect(() => parsePreflightCliArgs(['--out-dir= --json'], REPO_ROOT)).toThrow(
        /requires a non-empty directory path/i,
      );
      expect(() => parsePreflightCliArgs(['--out-dir', ' --json'], REPO_ROOT)).toThrow(
        /requires a non-empty directory path/i,
      );

      // Finding #3 (Windows): illegal/reserved/trailing-dot/ADS segments rejected BEFORE path.resolve
      if (process.platform === 'win32') {
        for (const badOut of ['bad*dir', 'CON', 'dist.', 'foo:ads', 'bad*dir/../custom-dist']) {
          expect(() => parsePreflightCliArgs(['--out-dir', badOut], REPO_ROOT), `space:${badOut}`).toThrow(
            /Refusing/i,
          );
          expect(() => parsePreflightCliArgs([`--out-dir=${badOut}`], REPO_ROOT), `eq:${badOut}`).toThrow(
            /Refusing/i,
          );
          await expect(
            runReleasePreflight({ mode: 'fast', repoRoot: tmp, outDir: badOut, signal: preAborted.signal }),
            `run:${badOut}`,
          ).rejects.toThrow(/Refusing/i);
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17d Audit (F2, F4): auditDistExternalUrls enforces strict UTF-8 and guards non-string/hostile/UNC distDir; runReleasePreflight and runNodeCommandStep reject non-plain options without TypeError', async () => {
    const tmp = makeTempDir('nightcodex-preflight-c17d-');
    try {
      // F2a: invalid UTF-8 bytes in dist JS/CSS/HTML must fail closed (never U+FFFD-replaced pass)
      const badUtf8Dist = path.join(tmp, 'bad-utf8-dist');
      fs.mkdirSync(path.join(badUtf8Dist, 'assets'), { recursive: true });
      fs.writeFileSync(
        path.join(badUtf8Dist, 'index.html'),
        '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(badUtf8Dist, 'assets', 'app.js'),
        Buffer.concat([Buffer.from('export const ok = 1;\n', 'utf8'), Buffer.from([0xff, 0xfe])]),
      );
      const utf8Res = auditDistExternalUrls(badUtf8Dist);
      expect(utf8Res.ok, 'Invalid UTF-8 dist artifact must fail auditDistExternalUrls').toBe(false);
      expect(
        utf8Res.violations.some((v) => /assets\/app\.js.*not valid UTF-8/i.test(v)),
        utf8Res.violations.join('\n'),
      ).toBe(true);

      // F2b: non-string / hostile / control-char distDir returns { ok: false } without TypeError or fs.lstatSync
      const hostileA = Object.create(null) as unknown as string;
      const hostileB = { toString: null } as unknown as string;
      for (const badDist of [
        null as unknown as string,
        undefined as unknown as string,
        hostileA,
        hostileB,
        '',
        '   ',
        'dist\nbad',
      ]) {
        const res = auditDistExternalUrls(badDist);
        expect(res.ok).toBe(false);
        expect(
          res.violations.some((v) => /Invalid distDir/i.test(v)),
          res.violations.join('\n'),
        ).toBe(true);
      }

      if (process.platform === 'win32') {
        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          const uncRes = auditDistExternalUrls('\\\\attacker\\share\\dist');
          expect(uncRes.ok).toBe(false);
          expect(
            uncRes.violations.some((v) => /Refusing|UNC|device/i.test(v)),
            uncRes.violations.join('\n'),
          ).toBe(true);
          expect(
            lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0]))),
            'Windows UNC distDir must never reach fs.lstatSync',
          ).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }

      // F4: runReleasePreflight and runNodeCommandStep reject non-plain options & hostile fields without TypeError
      for (const badOpts of [null, undefined, 'bad', 123, []]) {
        await expect(
          (async () => {
            try {
              await runReleasePreflight(badOpts as unknown as Parameters<typeof runReleasePreflight>[0]);
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid preflight options/i);

        await expect(
          (async () => {
            try {
              await runNodeCommandStep(badOpts as unknown as Parameters<typeof runNodeCommandStep>[0]);
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid step options/i);
      }

      await expect(
        (async () => {
          try {
            await runNodeCommandStep({
              id: Object.create(null) as unknown as string,
              label: 'Hostile id step',
              cwd: REPO_ROOT,
              args: ['-v'],
              timeoutMs: -1,
            });
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        })(),
      ).rejects.toThrow(/Invalid step id|Invalid timeoutMs/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 17e Deep Spot-Check (F2, F3): hardens sibling audits against hostile/UNC/invalid-UTF-8 inputs, guards extractStepFailureDiagnosticLines and runNodeCommandStep args/extraEnv, and blocks symlink ancestors in auditDistExternalUrls', async () => {
    const tmp = makeTempDir('nightcodex-preflight-c17e-');
    try {
      const hostileA = Object.create(null) as unknown as string;
      const hostileB = { toString: null } as unknown as string;

      // F2a: sibling exported audits return { ok: false } without TypeError on null/hostile/control-char paths
      for (const badPath of [null as unknown as string, hostileA, hostileB, '', 'repo\nbad']) {
        const origRes = auditOriginalityRedline(badPath);
        expect(origRes.ok).toBe(false);
        expect(origRes.violations.some((v) => /Invalid repoRoot/i.test(v)), origRes.violations.join('\n')).toBe(
          true,
        );

        const origDistRes = auditOriginalityRedline(REPO_ROOT, badPath);
        expect(origDistRes.ok).toBe(false);
        expect(
          origDistRes.violations.some((v) => /Invalid distDir/i.test(v)),
          origDistRes.violations.join('\n'),
        ).toBe(true);

        const simRes = auditSimImportPurity(badPath);
        expect(simRes.ok).toBe(false);
        expect(simRes.violations.some((v) => /Invalid repoRoot/i.test(v)), simRes.violations.join('\n')).toBe(
          true,
        );

        const relToolsRes = auditReleaseToolsCodeQuality(badPath);
        expect(relToolsRes.ok).toBe(false);
        expect(
          relToolsRes.violations.some((v) => /Invalid repoRoot/i.test(v)),
          relToolsRes.violations.join('\n'),
        ).toBe(true);
      }

      if (process.platform === 'win32') {
        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          for (const [label, res] of [
            ['orig-root', auditOriginalityRedline('\\\\attacker\\share\\repo')],
            ['orig-dist', auditOriginalityRedline(REPO_ROOT, '\\\\attacker\\share\\dist')],
            ['sim-root', auditSimImportPurity('\\\\attacker\\share\\repo')],
            ['tools-root', auditReleaseToolsCodeQuality('\\\\attacker\\share\\repo')],
          ] as const) {
            expect(res.ok, label).toBe(false);
            expect(res.violations.some((v) => /Refusing|UNC|device/i.test(v)), `${label}: ${res.violations.join('\n')}`).toBe(
              true,
            );
          }
          expect(
            lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0]))),
            'Sibling audits must never lstatSync Windows UNC paths',
          ).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }

      // F2b: strict UTF-8 decoding in auditOriginalityRedline, auditSimImportPurity, auditReleaseToolsCodeQuality
      const badUtf8Repo = path.join(tmp, 'bad-utf8-repo');
      fs.mkdirSync(path.join(badUtf8Repo, 'src'), { recursive: true });
      fs.mkdirSync(path.join(badUtf8Repo, 'tools', 'release'), { recursive: true });
      const badUtf8Dist = path.join(tmp, 'bad-utf8-dist');
      fs.mkdirSync(badUtf8Dist, { recursive: true });
      const badJsBuf = Buffer.concat([Buffer.from('export const x = 1;\n', 'utf8'), Buffer.from([0xff, 0xfe])]);
      fs.writeFileSync(path.join(badUtf8Repo, 'src', 'app.ts'), badJsBuf);
      fs.writeFileSync(path.join(badUtf8Repo, 'tools', 'release', 'sample.ts'), badJsBuf);
      fs.writeFileSync(path.join(badUtf8Dist, 'index.html'), Buffer.concat([Buffer.from('<html></html>\n'), Buffer.from([0xff, 0xfe])]));

      const origUtf8 = auditOriginalityRedline(badUtf8Repo, badUtf8Dist);
      expect(origUtf8.ok).toBe(false);
      expect(origUtf8.violations.some((v) => /src\/app\.ts.*not valid UTF-8/i.test(v))).toBe(true);
      expect(origUtf8.violations.some((v) => /dist\/index\.html.*not valid UTF-8/i.test(v))).toBe(true);

      const simUtf8 = auditSimImportPurity(badUtf8Repo);
      expect(simUtf8.ok).toBe(false);
      expect(simUtf8.violations.some((v) => /src\/app\.ts.*not valid UTF-8/i.test(v))).toBe(true);

      const toolsUtf8 = auditReleaseToolsCodeQuality(badUtf8Repo);
      expect(toolsUtf8.ok).toBe(false);
      expect(toolsUtf8.violations.some((v) => /tools\/release\/sample\.ts.*not valid UTF-8/i.test(v))).toBe(
        true,
      );

      // F2c: extractStepFailureDiagnosticLines handles non-string stderr/stdout cleanly (no TypeError)
      expect(
        extractStepFailureDiagnosticLines(
          null as unknown as string,
          undefined as unknown as string,
        ),
      ).toEqual([]);

      // F2d: runNodeCommandStep rejects NUL in args, sparse args arrays, and invalid/non-plain/NUL extraEnv without TypeError
      for (const badArgs of [['-e', '1\0'], new Array(1) as unknown as string[]]) {
        await expect(
          (async () => {
            try {
              await runNodeCommandStep({
                id: 'bad-arg',
                label: 'Bad arg',
                cwd: REPO_ROOT,
                args: badArgs,
              });
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid step args/i);
      }

      for (const badEnv of ['bad', null, [], { FOO: 123 }, { FOO: 'a\0b' }, { 'A=B': '1' }]) {
        await expect(
          (async () => {
            try {
              await runNodeCommandStep({
                id: 'bad-env',
                label: 'Bad env',
                cwd: REPO_ROOT,
                args: ['-v'],
                extraEnv: badEnv as unknown as Record<string, string>,
              });
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid step extraEnv/i);
      }

      // F3 + R1 P1 #3: auditDistExternalUrls AND auditOriginalityRedline(distDir) reject live symlink/junction ancestors and never lstatSync descendants behind dangling ancestors
      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';
      const realParent = path.join(tmp, 'real-parent');
      const realDist = path.join(realParent, 'dist');
      fs.mkdirSync(realDist, { recursive: true });
      fs.writeFileSync(path.join(realDist, 'index.html'), '<!doctype html><html></html>\n', 'utf8');
      const cleanRepo = path.join(tmp, 'clean-repo');
      fs.mkdirSync(path.join(cleanRepo, 'src'), { recursive: true });
      fs.writeFileSync(path.join(cleanRepo, 'src', 'ok.ts'), 'export const ok = 1;\n', 'utf8');
      const linkParent = path.join(tmp, 'link-parent');
      fs.symlinkSync(realParent, linkParent, dirLinkType);

      const linkedUrlRes = auditDistExternalUrls(path.join(linkParent, 'dist'));
      expect(linkedUrlRes.ok).toBe(false);
      expect(
        linkedUrlRes.violations.some((v) => /forbidden symlink ancestor/i.test(v)),
        linkedUrlRes.violations.join('\n'),
      ).toBe(true);

      const linkedOrigRes = auditOriginalityRedline(cleanRepo, path.join(linkParent, 'dist'));
      expect(linkedOrigRes.ok, 'auditOriginalityRedline must reject dist behind symlink/junction ancestor').toBe(
        false,
      );
      expect(
        linkedOrigRes.violations.some((v) => /forbidden symlink ancestor/i.test(v)),
        linkedOrigRes.violations.join('\n'),
      ).toBe(true);

      const victimDir = path.join(tmp, 'dangling-victim');
      fs.mkdirSync(victimDir, { recursive: true });
      const danglingLink = path.join(tmp, 'dangling-link');
      fs.symlinkSync(victimDir, danglingLink, dirLinkType);
      fs.rmSync(victimDir, { recursive: true, force: true });

      const danglingSpy = vi.spyOn(fs, 'lstatSync');
      try {
        const danglingUrlRes = auditDistExternalUrls(path.join(danglingLink, 'nested-sub', 'dist'));
        expect(danglingUrlRes.ok).toBe(false);
        expect(danglingUrlRes.violations.some((v) => /forbidden symlink ancestor/i.test(v))).toBe(true);
        expect(danglingSpy.mock.calls.some((args) => String(args[0]).includes('nested-sub'))).toBe(false);

        danglingSpy.mockClear();
        const danglingOrigRes = auditOriginalityRedline(
          cleanRepo,
          path.join(danglingLink, 'nested-sub', 'dist'),
        );
        expect(danglingOrigRes.ok).toBe(false);
        expect(danglingOrigRes.violations.some((v) => /forbidden symlink ancestor/i.test(v))).toBe(true);
        expect(danglingSpy.mock.calls.some((args) => String(args[0]).includes('nested-sub'))).toBe(false);
      } finally {
        danglingSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 18d Fresh Seams Audit (F1, F4, F5): validates AbortSignal before spawn, enforces O_NOFOLLOW bounded reads, and eliminates parsePreflightCliArgs TypeErrors', async () => {
    const tmp = makeTempDir('nightcodex-preflight-c18d-');
    try {
      // F1: runNodeCommandStep & runReleasePreflight must reject malformed signal cleanly (zero TypeError, zero orphan spawn)
      const badSignals: unknown[] = [
        { aborted: 'false', addEventListener() {}, removeEventListener() {} },
        null,
        {},
        'bad',
        { aborted: false },
        { aborted: false, addEventListener() {} },
      ];
      for (const badSig of badSignals) {
        await expect(
          (async () => {
            try {
              await runNodeCommandStep({
                id: 'sig-check',
                label: 'Signal validation check',
                cwd: REPO_ROOT,
                args: ['-e', 'process.exit(0)'],
                signal: badSig as unknown as AbortSignal,
              });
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
              await runReleasePreflight({
                mode: 'fast',
                repoRoot: REPO_ROOT,
                outDir: path.join(tmp, 'dist'),
                signal: badSig as unknown as AbortSignal,
              });
            } catch (err: unknown) {
              expect(err).toBeInstanceOf(Error);
              expect(err).not.toBeInstanceOf(TypeError);
              throw err;
            }
          })(),
        ).rejects.toThrow(/Invalid signal.*AbortSignal/i);
      }

      // F4: auditDistExternalUrls & auditOriginalityRedline read via O_NOFOLLOW openSync + fstatSync + bounded readSync
      const distDir = path.join(tmp, 'dist');
      fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf8');
      fs.writeFileSync(path.join(distDir, 'assets', 'app.js'), 'export const x = 1;\n', 'utf8');

      const openSpy = vi.spyOn(fs, 'openSync');
      const readFileSpy = vi.spyOn(fs, 'readFileSync');
      try {
        const res = auditDistExternalUrls(distDir);
        expect(res.ok, res.violations.join('\n')).toBe(true);
        const distOpens = openSpy.mock.calls.filter((args) =>
          String(args[0]).toLowerCase().startsWith(distDir.toLowerCase()),
        );
        expect(distOpens.length).toBe(2);
        if (typeof fs.constants.O_NOFOLLOW === 'number' && fs.constants.O_NOFOLLOW !== 0) {
          for (const call of distOpens) {
            expect((Number(call[1]) & fs.constants.O_NOFOLLOW) !== 0).toBe(true);
          }
        }
        const distUnboundedReads = readFileSpy.mock.calls.filter((args) =>
          String(args[0]).toLowerCase().startsWith(distDir.toLowerCase()),
        );
        expect(distUnboundedReads).toEqual([]);
      } finally {
        openSpy.mockRestore();
        readFileSpy.mockRestore();
      }

      const cleanRepo = path.join(tmp, 'repo');
      fs.mkdirSync(path.join(cleanRepo, 'src'), { recursive: true });
      fs.writeFileSync(path.join(cleanRepo, 'src', 'clean.ts'), 'export const v = 1;\n', 'utf8');
      const realFstatSync = fs.fstatSync.bind(fs);
      const swapSpy = vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, opts?: unknown) => {
        const st = realFstatSync(fd, opts as Parameters<typeof fs.fstatSync>[1]);
        if (typeof st.ino === 'bigint') {
          return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
            ino: st.ino + 55n,
          });
        }
        return st;
      }) as typeof fs.fstatSync);
      try {
        const swappedDist = auditDistExternalUrls(distDir);
        expect(swappedDist.ok).toBe(false);
        expect(swappedDist.violations.some((v) => /replaced on disk/i.test(v))).toBe(true);

        const swappedOrig = auditOriginalityRedline(cleanRepo);
        expect(swappedOrig.ok).toBe(false);
        expect(swappedOrig.violations.some((v) => /replaced on disk/i.test(v))).toBe(true);
      } finally {
        swapSpy.mockRestore();
      }

      // F5: parsePreflightCliArgs rejects non-array, non-string, and sparse argv without TypeError
      const sparseArgs: unknown[] = [];
      sparseArgs[1] = '--fast';
      for (const badArgv of [
        null,
        undefined,
        '--fast',
        {},
        [null],
        [{ toString: null }],
        ['--out-dir', null],
        ['--test-workers', null],
        sparseArgs,
      ]) {
      expect(() => {
        try {
          parsePreflightCliArgs(badArgv as unknown as readonly string[], REPO_ROOT);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid CLI argument/i);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

  it('Commit 18e Post-C18d Audit (P2 #1): runNodeCommandStep subscribes to AbortSignal before spawn so a throwing addEventListener spawns zero child processes', async () => {
    const tmp = makeTempDir('nightcodex-preflight-c18e-');
    try {
      const markerPath = path.join(tmp, 'child-ran.marker');
      const throwingSignal = {
        aborted: false,
        addEventListener() {
          throw new Error('subscribe failed');
        },
        removeEventListener() {},
      } as unknown as AbortSignal;

      const res = await runNodeCommandStep({
        id: 'c18e-sub-fail',
        label: 'Subscribe failure check',
        cwd: REPO_ROOT,
        args: [
          '-e',
          `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'ran');`,
        ],
        signal: throwingSignal,
      });

      expect(res.ok).toBe(false);
      expect(res.summary).toBe('ABORTED');
      expect(res.errors.some((e) => /failed to subscribe to AbortSignal.*subscribe failed/i.test(e))).toBe(true);
      await new Promise((r) => setTimeout(r, 250));
      expect(fs.existsSync(markerPath), 'child process must NEVER be spawned when addEventListener throws').toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Commit 19b (F6): runReleasePreflight reads options.signal strictly once upfront and never re-reads rawOptions.signal', async () => {
    const tmpRepo = makeTempDir('nightcodex-preflight-c19b-');
    const prevInner = process.env['NIGHTCODEX_PREFLIGHT_INNER'];
    delete process.env['NIGHTCODEX_PREFLIGHT_INNER'];
    try {
      const controller = new AbortController();
      let signalReads = 0;
      const report = await runReleasePreflight({
        mode: 'fast',
        repoRoot: tmpRepo,
        outDir: path.join(tmpRepo, 'dist'),
        testWorkers: 1,
        get signal(): AbortSignal {
          signalReads += 1;
          if (signalReads > 1) {
            throw new Error('rawOptions.signal must not be re-read after upfront validation');
          }
          return controller.signal;
        },
      });
      expect(signalReads).toBe(1);
      expect(report.mode).toBe('fast');
      expect(report.steps.length).toBe(9);
    } finally {
      if (prevInner === undefined) {
        delete process.env['NIGHTCODEX_PREFLIGHT_INNER'];
      } else {
        process.env['NIGHTCODEX_PREFLIGHT_INNER'] = prevInner;
      }
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 19d (F6): runReleasePreflight and runNodeCommandStep snapshot outDir/cwd/args/timeoutMs once without TypeError', async () => {
    const tmpRepo = makeTempDir('nightcodex-preflight-c19d-');
    try {
      // 6a. runReleasePreflight snapshots outDir once (no TypeError in path.resolve on flipping getter)
      let outDirReads = 0;
      await expect(
        (async () => {
          try {
            await runReleasePreflight({
              mode: 'invalid' as 'fast',
              repoRoot: tmpRepo,
              get outDir(): string {
                outDirReads += 1;
                return outDirReads === 1 ? 'dist-ok' : (123 as unknown as string);
              },
            });
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        })(),
      ).rejects.toThrow(/Invalid preflight mode/i);
      expect(outDirReads).toBe(1);

      // 6b. runNodeCommandStep snapshots id/label/cwd/args/timeoutMs once
      let cwdReads = 0;
      let argsReads = 0;
      let timeoutReads = 0;
      const stepRes = await runNodeCommandStep({
        id: 'c19d-once',
        label: 'Single read step',
        get cwd(): string {
          cwdReads += 1;
          return cwdReads === 1 ? REPO_ROOT : (123 as unknown as string);
        },
        get args(): readonly string[] {
          argsReads += 1;
          return argsReads === 1 ? ['-e', 'process.exit(0)'] : (null as unknown as readonly string[]);
        },
        get timeoutMs(): number {
          timeoutReads += 1;
          return timeoutReads === 1 ? 5000 : (Number.NaN as number);
        },
      });
      expect(stepRes.ok, stepRes.errors.join('\n')).toBe(true);
      expect(cwdReads).toBe(1);
      expect(argsReads).toBe(1);
      expect(timeoutReads).toBe(1);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('Commit 19g (F4/F5): value-aware wantsJson for --out-dir --json and hardened formatPreflightHumanReport', () => {
    const cliProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/preflight.ts', '--out-dir', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    );
    expect(cliProc.status).toBe(1);
    expect(cliProc.stdout.trim()).toBe('');
    expect(cliProc.stderr).toMatch(/Error:/);

    for (const bad of [null, undefined, 'bad', {}] as unknown[]) {
      expect(() => {
        try {
          formatPreflightHumanReport(bad as Parameters<typeof formatPreflightHumanReport>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release preflight report/i);
    }
  });

  it('Commit 21b (F2): formatPreflightHumanReport validates buildSummary.reproducible and buildSummary.budgetsOk as boolean|null', () => {
    const validBase = {
      ok: true,
      mode: 'fast',
      repoRoot: '/repo',
      outDir: '/repo/dist',
      wallDurationMs: 12,
      steps: [],
      buildSummary: {
        ok: true,
        reproducible: null,
        budgetsOk: null,
        aggregateSha256: 'a'.repeat(64),
        manifestSha256: 'b'.repeat(64),
      },
      failureReasons: [],
    };
    expect(
      formatPreflightHumanReport(
        validBase as unknown as Parameters<typeof formatPreflightHumanReport>[0],
      ),
    ).toContain('reproducible=null, budgets=null');

    for (const bad of [
      {
        report: { ...validBase, buildSummary: { ...validBase.buildSummary, reproducible: 'true' } },
        pattern: /buildSummary\.reproducible.*boolean or null/i,
      },
      {
        report: { ...validBase, buildSummary: { ...validBase.buildSummary, budgetsOk: 'true' } },
        pattern: /buildSummary\.budgetsOk.*boolean or null/i,
      },
    ]) {
      expect(() => {
        try {
          formatPreflightHumanReport(
            bad.report as unknown as Parameters<typeof formatPreflightHumanReport>[0],
          );
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(bad.pattern);
    }
  });

  it('Commit 21c (F1/F4): runReleasePreflight rejects explicit null testWorkers upfront and survives revoked Proxy without TypeError', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(
      runReleasePreflight({
        mode: 'fast',
        testWorkers: null as unknown as number,
        signal: ac.signal,
      }),
    ).rejects.toThrow(/Invalid testWorkers "null"/i);

    const rev = Proxy.revocable({}, {});
    rev.revoke();
    await expect(
      runReleasePreflight(rev.proxy as unknown as Parameters<typeof runReleasePreflight>[0]),
    ).rejects.toThrow(/Invalid preflight options.*expected plain object/i);
  });

  it('Commit 24b Retro P1 #5: preflight formatters and entrypoints guard MAX_SAFE_INTEGER Proxies, throwing getters, and -0.00', async () => {
    const validRep = {
      ok: true,
      mode: 'fast' as const,
      repoRoot: '/repo',
      outDir: '/repo/dist',
      wallDurationMs: -0.001,
      steps: [
        {
          id: 'typecheck',
          label: 'typecheck',
          ok: true,
          durationMs: -0.01,
          summary: 'PASS',
          errors: [],
        },
      ],
      buildSummary: null,
      failureReasons: [],
    };
    const human = formatPreflightHumanReport(validRep);
    expect(human).not.toContain('-0.00');
    expect(human).not.toContain('-0.0 ms');

    const hugeLenProxy = new Proxy([], {
      has(t, p) {
        if (p === '0') return true;
        return Reflect.has(t, p);
      },
      get(t, p) {
        if (p === 'length') return Number.MAX_SAFE_INTEGER;
        if (p === '0') throw new TypeError('pf-elem-read-before-length-bound');
        return Reflect.get(t, p);
      },
    });
    const hasThrowingProxy = new Proxy(['x'], {
      has() {
        throw new TypeError('pf-has-boom');
      },
    });
    const throwingOkRep = Object.defineProperty({ ...validRep }, 'ok', {
      enumerable: true,
      get() {
        throw new TypeError('pf-ok-boom');
      },
    });
    for (const bad of [
      throwingOkRep,
      { ...validRep, steps: hugeLenProxy },
      { ...validRep, failureReasons: hasThrowingProxy },
    ]) {
      expect(() => {
        try {
          formatPreflightHumanReport(bad as unknown as Parameters<typeof formatPreflightHumanReport>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release preflight report/i);
    }

    const throwingOpts = Object.defineProperty({}, 'mode', {
      enumerable: true,
      get() {
        throw new TypeError('pf-opt-mode-boom');
      },
    });
    await expect(
      runReleasePreflight(throwingOpts as unknown as Parameters<typeof runReleasePreflight>[0]),
    ).rejects.toThrow(/Invalid preflight options/i);

    await expect(
      runNodeCommandStep({
        id: 'x',
        label: 'x',
        cwd: REPO_ROOT,
        args: hugeLenProxy as unknown as readonly string[],
      }),
    ).rejects.toThrow(/Invalid step args/i);
  });
});
