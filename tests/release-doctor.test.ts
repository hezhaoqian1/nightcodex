import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DOCTOR_SMOKE_PORT,
  REPO_ROOT,
  formatDoctorHumanReport,
  formatDoctorMarkdownReport,
  formatDoctorUsage,
  parseDoctorCliArgs,
  runReleaseDoctor,
  satisfiesNodeEngineRange,
  type ReleaseDoctorReport,
} from '../tools/release/doctor';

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

interface FixtureRepoOptions {
  readonly phaserSpec?: string;
  readonly lockPhaserVersion?: string;
  readonly installedPhaserVersion?: string;
  readonly enginesNode?: string;
  readonly lockEnginesNode?: string;
  readonly lockfileVersion?: number;
  readonly includeBomOnPackageJson?: boolean;
  readonly omitPhaserCore?: boolean;
  readonly omitPhaserSlim?: boolean;
  readonly omitViteConfig?: boolean;
  readonly omitRolldown?: boolean;
  readonly brokenRolldown?: boolean;
}

function createHealthyFixtureRepo(opts: FixtureRepoOptions = {}): string {
  const repo = makeTempDir('nightcodex-doctor-repo-');
  const phaserSpec = opts.phaserSpec ?? '3.90.0';
  const lockPhaserVersion = opts.lockPhaserVersion ?? '3.90.0';
  const installedPhaserVersion = opts.installedPhaserVersion ?? lockPhaserVersion;
  const enginesNode = opts.enginesNode ?? '^22.18.0 || ^24.0.0 || >=26.0.0';
  const lockEnginesNode = opts.lockEnginesNode ?? enginesNode;
  const lockfileVersion = opts.lockfileVersion ?? 3;

  const pkgJsonObj = {
    name: 'nightcodex',
    version: '0.1.0',
    private: true,
    type: 'module',
    engines: { node: enginesNode },
    dependencies: { phaser: phaserSpec },
    devDependencies: {
      typescript: '^7.0.2',
      vite: '^8.4.0',
      vitest: '^5.1.2',
    },
  };
  const pkgJsonRaw = `${opts.includeBomOnPackageJson ? '\uFEFF' : ''}${JSON.stringify(pkgJsonObj, null, 2)}\n`;
  fs.writeFileSync(path.join(repo, 'package.json'), pkgJsonRaw, 'utf8');

  const pkgLockObj = {
    name: 'nightcodex',
    version: '0.1.0',
    lockfileVersion,
    packages: {
      '': {
        name: 'nightcodex',
        version: '0.1.0',
        engines: { node: lockEnginesNode },
        dependencies: { phaser: phaserSpec },
        devDependencies: {
          typescript: '^7.0.2',
          vite: '^8.4.0',
          vitest: '^5.1.2',
        },
      },
      'node_modules/phaser': { version: lockPhaserVersion },
      'node_modules/vite': { version: '8.4.0' },
      'node_modules/vitest': { version: '5.1.2' },
      'node_modules/typescript': { version: '7.0.2' },
    },
  };
  fs.writeFileSync(
    path.join(repo, 'package-lock.json'),
    `${JSON.stringify(pkgLockObj, null, 2)}\n`,
    'utf8',
  );

  const writeFile = (rel: string, content: string): void => {
    const full = path.join(repo, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  };

  writeFile('node_modules/phaser/package.json', JSON.stringify({ name: 'phaser', version: installedPhaserVersion }));
  writeFile('node_modules/vite/package.json', JSON.stringify({ name: 'vite', version: '8.4.0' }));
  writeFile('node_modules/vitest/package.json', JSON.stringify({ name: 'vitest', version: '5.1.2' }));
  writeFile('node_modules/typescript/package.json', JSON.stringify({ name: 'typescript', version: '7.0.2' }));
  if (!opts.omitRolldown) {
    writeFile(
      'node_modules/rolldown/package.json',
      JSON.stringify({
        name: 'rolldown',
        version: '1.0.0-stub',
        exports: { './experimental': './experimental.cjs' },
      }),
    );
    writeFile(
      'node_modules/rolldown/experimental.cjs',
      opts.brokenRolldown
        ? 'module.exports = {};\n'
        : 'module.exports = { parseSync() { return { errors: [] }; } };\n',
    );
  }

  if (!opts.omitPhaserCore) {
    writeFile('node_modules/phaser/src/phaser-core.js', 'export default {};\n');
  }
  if (!opts.omitPhaserSlim) {
    writeFile('tools/release/phaser-slim.cjs', 'module.exports = {};\n');
  }
  writeFile('node_modules/typescript/bin/tsc', '#!/usr/bin/env node\n');
  writeFile('node_modules/vitest/vitest.mjs', 'export {};\n');
  writeFile('node_modules/vite/bin/vite.js', '#!/usr/bin/env node\n');
  writeFile('tools/balance/ts-loader.mjs', 'export {};\n');
  if (!opts.omitViteConfig) {
    writeFile('vite.config.ts', 'export default {};\n');
  }
  writeFile('vitest.config.ts', 'export default {};\n');

  return repo;
}

describe('satisfiesNodeEngineRange', () => {
  it('evaluates caret, tilde, comparator, exact, and OR engine ranges accurately', () => {
    const range = '^22.18.0 || ^24.0.0 || >=26.0.0';
    expect(satisfiesNodeEngineRange('22.18.0', range)).toBe(true);
    expect(satisfiesNodeEngineRange('22.20.1', range)).toBe(true);
    expect(satisfiesNodeEngineRange('v24.3.0', range)).toBe(true);
    expect(satisfiesNodeEngineRange('26.13.1', range)).toBe(true);
    expect(satisfiesNodeEngineRange('27.0.0', range)).toBe(true);

    expect(satisfiesNodeEngineRange('22.17.9', range)).toBe(false);
    expect(satisfiesNodeEngineRange('23.0.0', range)).toBe(false);
    expect(satisfiesNodeEngineRange('25.9.0', range)).toBe(false);
    expect(satisfiesNodeEngineRange('20.19.0', range)).toBe(false);

    // Tilde, exact, AND compound ranges, 0.x caret semantics
    expect(satisfiesNodeEngineRange('22.18.5', '~22.18.0')).toBe(true);
    expect(satisfiesNodeEngineRange('22.19.0', '~22.18.0')).toBe(false);
    expect(satisfiesNodeEngineRange('24.1.0', '>=24.0.0 <25.0.0')).toBe(true);
    expect(satisfiesNodeEngineRange('25.0.0', '>=24.0.0 <25.0.0')).toBe(false);
    expect(satisfiesNodeEngineRange('26.13.1', '26.13.1')).toBe(true);
    expect(satisfiesNodeEngineRange('26.13.2', '=26.13.1')).toBe(false);
    expect(satisfiesNodeEngineRange('0.2.5', '^0.2.3')).toBe(true);
    expect(satisfiesNodeEngineRange('0.3.0', '^0.2.3')).toBe(false);
    expect(satisfiesNodeEngineRange('0.0.3', '^0.0.3')).toBe(true);
    expect(satisfiesNodeEngineRange('0.0.4', '^0.0.3')).toBe(false);
  });

  it('fails closed on malformed versions, empty ranges, or invalid comparators', () => {
    expect(satisfiesNodeEngineRange('', '>=22.0.0')).toBe(false);
    expect(satisfiesNodeEngineRange('not-a-version', '>=22.0.0')).toBe(false);
    expect(satisfiesNodeEngineRange('26.13.1', '')).toBe(false);
    expect(satisfiesNodeEngineRange('26.13.1', '   ||  ')).toBe(false);
    expect(satisfiesNodeEngineRange('26.13.1', '>=invalid')).toBe(false);
    expect(satisfiesNodeEngineRange('26.13.1', '26.13.1 || ')).toBe(false);
    expect(satisfiesNodeEngineRange('26.13.1', 'foo >=26.0.0')).toBe(false);
  });
});

describe('parseDoctorCliArgs', () => {
  it('returns documented defaults when no flags are provided', () => {
    expect(parseDoctorCliArgs([])).toEqual({
      requireCleanGit: false,
      checkSmoke: false,
      smokePort: DEFAULT_DOCTOR_SMOKE_PORT,
      chromePath: null,
      format: 'text',
      json: false,
      help: false,
    });
  });

  it('parses all flags in space-separated and equals forms', () => {
    const tmpChrome = path.join(os.tmpdir(), 'fake-chrome.exe');
    expect(
      parseDoctorCliArgs([
        '--require-clean-git',
        '--check-smoke',
        '--smoke-port',
        '16820',
        '--chrome-path',
        tmpChrome,
        '--format',
        'markdown',
      ]),
    ).toEqual({
      requireCleanGit: true,
      checkSmoke: true,
      smokePort: 16820,
      chromePath: path.resolve(tmpChrome),
      format: 'markdown',
      json: false,
      help: false,
    });

    expect(
      parseDoctorCliArgs([
        '--check-smoke',
        '--smoke-port=16821',
        `--chrome-path=${tmpChrome}`,
        '--json',
        '-h',
      ]),
    ).toEqual({
      requireCleanGit: false,
      checkSmoke: true,
      smokePort: 16821,
      chromePath: path.resolve(tmpChrome),
      format: 'text',
      json: true,
      help: true,
    });
  });

  it('rejects mutual exclusions, duplicates, dependent flags, invalid bounds, non-string/sparse argv, and unsafe paths', () => {
    expect(() => parseDoctorCliArgs(['--format', 'markdown', '--json'])).toThrow(
      /mutually exclusive/i,
    );
    expect(() => parseDoctorCliArgs(['--format=text', '--json'])).toThrow(/mutually exclusive/i);
    expect(() => parseDoctorCliArgs(['--smoke-port', '16780'])).toThrow(
      /--smoke-port requires --check-smoke/i,
    );
    expect(() => parseDoctorCliArgs(['--chrome-path', 'chrome.exe'])).toThrow(
      /--chrome-path requires --check-smoke/i,
    );
    expect(() => parseDoctorCliArgs(['--format', 'yaml'])).toThrow(/Invalid --format/i);
    expect(() => parseDoctorCliArgs(['--format', 'text', '--format=markdown'])).toThrow(
      /Duplicate --format/i,
    );
    expect(() => parseDoctorCliArgs(['--json', '--json'])).toThrow(/Duplicate --json/i);
    expect(() => parseDoctorCliArgs(['--require-clean-git', '--require-clean-git'])).toThrow(
      /Duplicate --require-clean-git/i,
    );
    expect(() => parseDoctorCliArgs(['--check-smoke', '--check-smoke'])).toThrow(
      /Duplicate --check-smoke/i,
    );
    expect(() =>
      parseDoctorCliArgs(['--check-smoke', '--smoke-port', '16780', '--smoke-port=16781']),
    ).toThrow(/Duplicate --smoke-port/i);
    expect(() =>
      parseDoctorCliArgs(['--check-smoke', '--chrome-path', 'a.exe', '--chrome-path=b.exe']),
    ).toThrow(/Duplicate --chrome-path/i);
    expect(() => parseDoctorCliArgs(['--check-smoke', '--smoke-port', '1023'])).toThrow(
      /--smoke-port/i,
    );
    expect(() => parseDoctorCliArgs(['--check-smoke', '--smoke-port=65536'])).toThrow(
      /--smoke-port/i,
    );
    expect(() => parseDoctorCliArgs(['--check-smoke', '--chrome-path', '--json'])).toThrow(
      /--chrome-path requires/i,
    );
    expect(() => parseDoctorCliArgs(['--check-smoke', '--chrome-path=bad\0exe'])).toThrow(
      /--chrome-path requires/i,
    );
    expect(() => parseDoctorCliArgs(['--unknown-flag'])).toThrow(/Unknown CLI flag/i);
    expect(() => parseDoctorCliArgs(['unexpected-positional'])).toThrow(/Unexpected positional/i);

    const sparse = new Array<string>(1);
    expect(() => parseDoctorCliArgs(sparse)).toThrow(/sparse array hole/i);
    expect(() => parseDoctorCliArgs(['--json', 123 as unknown as string])).toThrow(
      /Invalid CLI argument at index 1/i,
    );
    expect(() => parseDoctorCliArgs(null as unknown as readonly string[])).toThrow(
      /Invalid CLI arguments/i,
    );

    if (process.platform === 'win32') {
      expect(() =>
        parseDoctorCliArgs(['--check-smoke', '--chrome-path', '\\\\server\\share\\chrome.exe']),
      ).toThrow(/--chrome-path.*(?:UNC|prefix|forbidden)/i);
      expect(() =>
        parseDoctorCliArgs(['--check-smoke', '--chrome-path', 'C:relative\\chrome.exe']),
      ).toThrow(/--chrome-path.*drive-relative/i);
      expect(() =>
        parseDoctorCliArgs(['--check-smoke', '--chrome-path', 'C:\\tmp\\CON.exe']),
      ).toThrow(/--chrome-path.*reserved device/i);
    }
  });
});

describe('runReleaseDoctor core checks', () => {
  it('passes all 5 active checks and skips smoke-readiness on a healthy fixture repo', async () => {
    const repo = createHealthyFixtureRepo();
    const report = await runReleaseDoctor({
      repoRoot: repo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({
        ok: true,
        branch: 'dev-rel',
        dirtyLines: [],
      }),
    });

    expect(report.ok).toBe(true);
    expect(report.failedCount).toBe(0);
    expect(report.warnedCount).toBe(0);
    expect(report.passedCount).toBe(5);
    expect(report.skippedCount).toBe(1);
    expect(report.checks.map((c) => [c.id, c.status])).toEqual([
      ['node-runtime', 'passed'],
      ['manifest-lock-sync', 'passed'],
      ['installed-toolchain', 'passed'],
      ['host-env', 'passed'],
      ['git-worktree', 'passed'],
      ['smoke-readiness', 'skipped'],
    ]);
    expect(report.failureReasons).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it('fails node-runtime on unsupported Node versions and warns when webstorage opt-out flag is missing on Node >= 22.4', async () => {
    const repo = createHealthyFixtureRepo();

    const failReport = await runReleaseDoctor({
      repoRoot: repo,
      env: {},
      nodeVersion: '20.11.0',
      allowedNodeFlags: new Set<string>(),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(failReport.ok).toBe(false);
    const failNode = failReport.checks.find((c) => c.id === 'node-runtime');
    expect(failNode?.status).toBe('failed');
    expect(failNode?.details.join('\n')).toMatch(/20\.11\.0/);

    const warnReport = await runReleaseDoctor({
      repoRoot: repo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set<string>(),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(warnReport.ok).toBe(true);
    const warnNode = warnReport.checks.find((c) => c.id === 'node-runtime');
    expect(warnNode?.status).toBe('warned');
    expect(warnNode?.details.join('\n')).toMatch(/webstorage/i);
  });

  it('fails manifest-lock-sync on floating phaser pin, lockfile drift, engines mismatch, or UTF-8 BOM', async () => {
    const floatingRepo = createHealthyFixtureRepo({ phaserSpec: '^3.90.0' });
    const floatingReport = await runReleaseDoctor({
      repoRoot: floatingRepo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(floatingReport.ok).toBe(false);
    expect(floatingReport.checks.find((c) => c.id === 'manifest-lock-sync')?.details.join('\n')).toMatch(
      /exact semver/i,
    );

    const driftedRepo = createHealthyFixtureRepo({ lockPhaserVersion: '3.89.0' });
    const driftedReport = await runReleaseDoctor({
      repoRoot: driftedRepo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(driftedReport.ok).toBe(false);
    expect(driftedReport.checks.find((c) => c.id === 'manifest-lock-sync')?.details.join('\n')).toMatch(
      /node_modules\/phaser/i,
    );

    const enginesDriftRepo = createHealthyFixtureRepo({ lockEnginesNode: '>=20.0.0' });
    const enginesDriftReport = await runReleaseDoctor({
      repoRoot: enginesDriftRepo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(enginesDriftReport.ok).toBe(false);
    expect(
      enginesDriftReport.checks.find((c) => c.id === 'manifest-lock-sync')?.details.join('\n'),
    ).toMatch(/engines\.node/i);

    const bomRepo = createHealthyFixtureRepo({ includeBomOnPackageJson: true });
    const bomReport = await runReleaseDoctor({
      repoRoot: bomRepo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(bomReport.ok).toBe(false);
    expect(bomReport.checks.find((c) => c.id === 'manifest-lock-sync')?.details.join('\n')).toMatch(
      /UTF-8 BOM/i,
    );
  });

  it('fails installed-toolchain on version mismatch or missing required entrypoint', async () => {
    const mismatchRepo = createHealthyFixtureRepo({ installedPhaserVersion: '3.88.0' });
    const mismatchReport = await runReleaseDoctor({
      repoRoot: mismatchRepo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(mismatchReport.ok).toBe(false);
    expect(
      mismatchReport.checks.find((c) => c.id === 'installed-toolchain')?.details.join('\n'),
    ).toMatch(/phaser.*3\.88\.0.*3\.90\.0/i);

    const missingEntryRepo = createHealthyFixtureRepo({ omitPhaserCore: true });
    const missingEntryReport = await runReleaseDoctor({
      repoRoot: missingEntryRepo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(missingEntryReport.ok).toBe(false);
    expect(
      missingEntryReport.checks.find((c) => c.id === 'installed-toolchain')?.details.join('\n'),
    ).toMatch(/phaser-core\.js/i);

    const missingSlimRepo = createHealthyFixtureRepo({ omitPhaserSlim: true });
    const missingSlimReport = await runReleaseDoctor({
      repoRoot: missingSlimRepo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(missingSlimReport.ok).toBe(false);
    expect(
      missingSlimReport.checks.find((c) => c.id === 'installed-toolchain')?.details.join('\n'),
    ).toMatch(/phaser-slim\.cjs/i);
  });

  it('evaluates host-env failures and warnings accurately', async () => {
    const repo = createHealthyFixtureRepo();

    const innerFail = await runReleaseDoctor({
      repoRoot: repo,
      env: { NIGHTCODEX_PREFLIGHT_INNER: '1' },
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(innerFail.ok).toBe(false);
    expect(innerFail.checks.find((c) => c.id === 'host-env')?.status).toBe('failed');
    expect(innerFail.checks.find((c) => c.id === 'host-env')?.details.join('\n')).toMatch(
      /NIGHTCODEX_PREFLIGHT_INNER/,
    );

    const envWarn = await runReleaseDoctor({
      repoRoot: repo,
      env: {
        npm_config_store_dir: 'D:\\pnpm-store',
        NODE_OPTIONS: '--experimental-webstorage --max-old-space-size=4096',
      },
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(envWarn.ok).toBe(true);
    const hostCheck = envWarn.checks.find((c) => c.id === 'host-env');
    expect(hostCheck?.status).toBe('warned');
    expect(hostCheck?.details.join('\n')).toMatch(/npm_config_store_dir/);
    expect(hostCheck?.details.join('\n')).toMatch(/--experimental-webstorage/);
  });

  it('warns by default on dirty git-worktree and fails when requireCleanGit=true', async () => {
    const repo = createHealthyFixtureRepo();

    const defaultDirty = await runReleaseDoctor({
      repoRoot: repo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({
        ok: true,
        branch: 'dev-rel',
        dirtyLines: [' M package.json', '?? scratch.tmp'],
      }),
    });
    expect(defaultDirty.ok).toBe(true);
    expect(defaultDirty.checks.find((c) => c.id === 'git-worktree')?.status).toBe('warned');

    const strictDirty = await runReleaseDoctor({
      repoRoot: repo,
      requireCleanGit: true,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({
        ok: true,
        branch: 'dev-rel',
        dirtyLines: [' M package.json'],
      }),
    });
    expect(strictDirty.ok).toBe(false);
    expect(strictDirty.checks.find((c) => c.id === 'git-worktree')?.status).toBe('failed');

    const gitErr = await runReleaseDoctor({
      repoRoot: repo,
      requireCleanGit: true,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({
        ok: false,
        branch: null,
        dirtyLines: [],
        error: 'git executable unavailable',
      }),
    });
    expect(gitErr.ok).toBe(false);
    expect(gitErr.checks.find((c) => c.id === 'git-worktree')?.status).toBe('failed');
  });

  it('verifies smoke-readiness Chrome regular file and real loopback port bindability (free vs occupied)', async () => {
    const repo = createHealthyFixtureRepo();
    const fakeChrome = path.join(makeTempDir('nc-doctor-chrome-'), 'chrome.exe');
    fs.writeFileSync(fakeChrome, 'MZ-fake-chrome-binary', { mode: 0o755 });

    // Hold a live ephemeral loopback server to test occupied-port detection
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (addr === null || typeof addr === 'string') {
      server.close();
      throw new Error('Expected TCP address info');
    }
    const occupiedPort = addr.port;

    try {
      const busyReport = await runReleaseDoctor({
        repoRoot: repo,
        checkSmoke: true,
        smokePort: occupiedPort,
        chromePath: fakeChrome,
        env: {},
        nodeVersion: '26.13.1',
        allowedNodeFlags: new Set(['--no-experimental-webstorage']),
        runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
      });
      expect(busyReport.ok).toBe(false);
      const busyCheck = busyReport.checks.find((c) => c.id === 'smoke-readiness');
      expect(busyCheck?.status).toBe('failed');
      expect(busyCheck?.details.join('\n')).toMatch(/in use|EADDRINUSE|unavailable/i);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const freeReport = await runReleaseDoctor({
      repoRoot: repo,
      checkSmoke: true,
      smokePort: occupiedPort,
      chromePath: fakeChrome,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(freeReport.ok).toBe(true);
    expect(freeReport.checks.find((c) => c.id === 'smoke-readiness')?.status).toBe('passed');

    const missingChromeReport = await runReleaseDoctor({
      repoRoot: repo,
      checkSmoke: true,
      smokePort: occupiedPort,
      chromePath: path.join(path.dirname(fakeChrome), 'does-not-exist-chrome.exe'),
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(missingChromeReport.ok).toBe(false);
    expect(
      missingChromeReport.checks.find((c) => c.id === 'smoke-readiness')?.details.join('\n'),
    ).toMatch(/Chrome/i);
  });
});

describe('runReleaseDoctor security, snapshot, and AbortSignal hardening', () => {
  it('rejects non-plain options, non-boolean flags, invalid ports, fs-root repoRoot, and pre-aborted AbortSignal', async () => {
    await expect(runReleaseDoctor('bad' as unknown as Record<string, unknown>)).rejects.toThrow(
      /expected plain object/i,
    );
    await expect(
      runReleaseDoctor({ requireCleanGit: 'true' as unknown as boolean }),
    ).rejects.toThrow(/Invalid requireCleanGit/i);
    await expect(runReleaseDoctor({ checkSmoke: 1 as unknown as boolean })).rejects.toThrow(
      /Invalid checkSmoke/i,
    );
    await expect(runReleaseDoctor({ checkSmoke: true, smokePort: 80 })).rejects.toThrow(
      /Invalid smokePort/i,
    );
    await expect(
      runReleaseDoctor({ repoRoot: path.parse(REPO_ROOT).root }),
    ).rejects.toThrow(/filesystem root/i);

    const ac = new AbortController();
    ac.abort();
    await expect(runReleaseDoctor({ signal: ac.signal })).rejects.toThrow(/aborted/i);
    await expect(
      runReleaseDoctor({ signal: { aborted: false } as unknown as AbortSignal }),
    ).rejects.toThrow(/Invalid signal.*expected AbortSignal/i);

    // SemVer prereleases & leading zeros must be rejected against stable ranges
    expect(satisfiesNodeEngineRange('22.18.0-rc.1', '^22.18.0 || ^24.0.0 || >=26.0.0')).toBe(false);
    expect(satisfiesNodeEngineRange('26.0.0-alpha.1', '^22.18.0 || ^24.0.0 || >=26.0.0')).toBe(false);
    expect(satisfiesNodeEngineRange('026.0.0', '>=26.0.0')).toBe(false);
  });

  it('validates CHROME_PATH env fallback and rejects control characters before trimming', async () => {
    const repo = createHealthyFixtureRepo();
    const fakeChrome = path.join(makeTempDir('nc-doctor-env-chrome-'), 'chrome.exe');
    fs.writeFileSync(fakeChrome, 'fake-chrome-binary', 'utf8');

    const okReport = await runReleaseDoctor({
      repoRoot: repo,
      checkSmoke: true,
      env: { CHROME_PATH: fakeChrome },
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(okReport.ok).toBe(true);
    expect(okReport.checks.find((c) => c.id === 'smoke-readiness')?.status).toBe('passed');

    const badCtrlReport = await runReleaseDoctor({
      repoRoot: repo,
      checkSmoke: true,
      env: { CHROME_PATH: `\n${fakeChrome}` },
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(badCtrlReport.ok).toBe(false);
    const smokeCheck = badCtrlReport.checks.find((c) => c.id === 'smoke-readiness');
    expect(smokeCheck?.status).toBe('failed');
    expect(smokeCheck?.details.join('\n')).toMatch(/control characters/i);
    expect(smokeCheck?.remediation.length).toBeGreaterThan(0);
  });

  it('snapshots options once (flipping getters cannot downgrade requireCleanGit/checkSmoke or throw TypeError)', async () => {
    const repo = createHealthyFixtureRepo();
    let reads = 0;
    const hostileOptions = {};
    Object.defineProperty(hostileOptions, 'repoRoot', {
      enumerable: true,
      get() {
        reads += 1;
        return reads === 1 ? repo : 42;
      },
    });
    let cleanReads = 0;
    Object.defineProperty(hostileOptions, 'requireCleanGit', {
      enumerable: true,
      get() {
        cleanReads += 1;
        return cleanReads === 1 ? true : false;
      },
    });
    Object.defineProperty(hostileOptions, 'env', {
      enumerable: true,
      value: {},
    });
    Object.defineProperty(hostileOptions, 'nodeVersion', {
      enumerable: true,
      value: '26.13.1',
    });
    Object.defineProperty(hostileOptions, 'allowedNodeFlags', {
      enumerable: true,
      value: new Set(['--no-experimental-webstorage']),
    });
    Object.defineProperty(hostileOptions, 'runGitStatus', {
      enumerable: true,
      value: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [' M dirty.ts'] }),
    });

    const report = await runReleaseDoctor(hostileOptions);
    expect(reads).toBe(1);
    expect(cleanReads).toBe(1);
    expect(report.requireCleanGit).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.id === 'git-worktree')?.status).toBe('failed');
  });

  it('rejects symlink/junction on repoRoot (leaf & ancestor) and chromePath (works on non-admin Windows too)', async () => {
    const parent = makeTempDir('nc-doctor-junc-root-');
    const nestedReal = path.join(parent, 'real-parent');
    fs.mkdirSync(nestedReal, { recursive: true });
    const repo = createHealthyFixtureRepo();
    const linkParent = makeTempDir('nc-doctor-junc-');
    const junctionRepo = path.join(linkParent, 'linked-repo');
    fs.symlinkSync(repo, junctionRepo, process.platform === 'win32' ? 'junction' : 'dir');

    // Direct symlink/junction leaf on repoRoot fails upfront before running any checks.
    await expect(
      runReleaseDoctor({
        repoRoot: junctionRepo,
        env: {},
        nodeVersion: '26.13.1',
        allowedNodeFlags: new Set(['--no-experimental-webstorage']),
        runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
      }),
    ).rejects.toThrow(/must be a regular non-symlink directory/i);

    // Symlink/junction ancestor above repoRoot also fails upfront via findForbiddenSymlinkAncestor.
    const nestedChildRepo = path.join(nestedReal, 'repo');
    fs.mkdirSync(nestedChildRepo, { recursive: true });
    const junctionParent = path.join(linkParent, 'linked-parent');
    fs.symlinkSync(nestedReal, junctionParent, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(
      runReleaseDoctor({
        repoRoot: path.join(junctionParent, 'repo'),
        env: {},
        nodeVersion: '26.13.1',
        allowedNodeFlags: new Set(['--no-experimental-webstorage']),
        runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
      }),
    ).rejects.toThrow(/traverses forbidden symbolic link\/junction ancestor/i);

    const realChromeDir = makeTempDir('nc-doctor-chrome-real-');
    fs.writeFileSync(path.join(realChromeDir, 'chrome.exe'), 'fake-chrome', 'utf8');
    const junctionChromeDir = path.join(linkParent, 'linked-chrome');
    fs.symlinkSync(realChromeDir, junctionChromeDir, process.platform === 'win32' ? 'junction' : 'dir');

    const chromeReport = await runReleaseDoctor({
      repoRoot: repo,
      platform: 'win32',
      checkSmoke: true,
      chromePath: path.join(junctionChromeDir, 'chrome.exe'),
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(chromeReport.ok).toBe(false);
    expect(
      chromeReport.checks.find((c) => c.id === 'smoke-readiness')?.details.join('\n'),
    ).toMatch(/symbolic link|junction/i);
  });
});

describe('formatDoctorUsage, formatDoctorHumanReport & formatDoctorMarkdownReport', () => {
  it('renders complete usage, human text, and injection-safe GFM markdown (omitting host paths by default)', async () => {
    const usage = formatDoctorUsage();
    for (const token of [
      'tools/release/doctor.ts',
      '--require-clean-git',
      '--check-smoke',
      '--smoke-port',
      '--chrome-path',
      '--format',
      '--json',
      '--help',
    ]) {
      expect(usage).toContain(token);
    }

    const synthetic: ReleaseDoctorReport = {
      ok: false,
      repoRoot: 'C:\\secret-host\\nightcodex-rel',
      nodeVersion: '26.13.1',
      platform: 'win32',
      requireCleanGit: true,
      checkSmoke: true,
      smokePort: 16780,
      chromePath: 'C:\\secret-host\\chrome.exe',
      wallDurationMs: 42.5,
      passedCount: 4,
      warnedCount: 1,
      failedCount: 1,
      skippedCount: 0,
      checks: [
        {
          id: 'host-env',
          label: 'Host environment hygiene',
          status: 'warned',
          ok: true,
          durationMs: 1.2,
          summary: 'WARN | <script>alert(1)</script> \u202e `code`',
          details: ['env `npm_config_store_dir` | \\\\|'],
          remediation: ['Unset `npm_config_store_dir`'],
        },
        {
          id: 'git-worktree',
          label: 'Git working tree cleanliness',
          status: 'failed',
          ok: false,
          durationMs: 12.3,
          summary: 'FAIL (1 dirty entry)',
          details: ['M package.json'],
          remediation: ['Commit or stash local changes'],
        },
      ],
      failureReasons: ['[git-worktree] FAIL (1 dirty entry)'],
      warnings: ['[host-env] WARN'],
    };

    const human = formatDoctorHumanReport(synthetic);
    expect(human).toContain('Nightcodex Release Doctor — FAIL');
    expect(human).toContain('[WARN]');
    expect(human).toContain('[FAIL]');
    expect(human).toContain('C:\\secret-host\\nightcodex-rel');

    const mdDefault = formatDoctorMarkdownReport(synthetic);
    expect(mdDefault).not.toContain('\r');
    expect(mdDefault).toContain('# Nightcodex Release Doctor — FAIL');
    expect(mdDefault).not.toContain('secret-host');
    expect(mdDefault).not.toContain('<script>');
    expect(mdDefault).not.toContain('\u202e');
    expect(mdDefault).toContain('&lt;script&gt;');

    const mdWithPaths = formatDoctorMarkdownReport(synthetic, { includePaths: true });
    expect(mdWithPaths).toContain('secret-host');
  });

  it('guards formatDoctorMarkdownReport against hostile inputs, non-boolean ok, and 500k-backslash ReDoS', () => {
    expect(() =>
      formatDoctorMarkdownReport(null as unknown as ReleaseDoctorReport),
    ).toThrow(/expected plain object/i);

    const nullToString = Object.create(null) as Record<string, unknown>;
    nullToString['toString'] = null;
    expect(() =>
      formatDoctorMarkdownReport({
        ok: 'yes' as unknown as boolean,
      } as unknown as ReleaseDoctorReport),
    ).toThrow(/expected boolean/i);
    expect(() =>
      formatDoctorMarkdownReport({
        ok: nullToString as unknown as boolean,
      } as unknown as ReleaseDoctorReport),
    ).toThrow(/expected boolean/i);
    expect(() => {
      try {
        formatDoctorHumanReport({ ok: nullToString as unknown as boolean } as unknown as ReleaseDoctorReport);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/expected boolean/i);

    const hugeBackslashes = `${'\\'.repeat(250_000)}|end`;
    const bigReport: ReleaseDoctorReport = {
      ok: true,
      repoRoot: REPO_ROOT,
      nodeVersion: '26.13.1',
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
        {
          id: hugeBackslashes as unknown as ReleaseDoctorReport['checks'][number]['id'],
          label: 'Node runtime',
          status: 'passed',
          ok: true,
          durationMs: 1,
          summary: hugeBackslashes,
          details: [],
          remediation: [],
        },
      ],
      failureReasons: [],
      warnings: [],
    };
    const t0 = performance.now();
    const rendered = formatDoctorMarkdownReport(bigReport);
    const elapsedMs = performance.now() - t0;
    expect(rendered).toContain('\\|end');
    expect(elapsedMs).toBeLessThan(350);
  });
});

describe('live repository & CLI smoke', () => {
  it('runs cleanly against the live Nightcodex repository in <2s via both API and CLI (--help, text, --json, --format markdown, value-aware errors & NIGHTCODEX_PREFLIGHT_INNER)', async () => {
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv['NIGHTCODEX_PREFLIGHT_INNER'];

    const report = await runReleaseDoctor({ repoRoot: REPO_ROOT, env: cleanEnv });
    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.id)).toEqual([
      'node-runtime',
      'manifest-lock-sync',
      'installed-toolchain',
      'host-env',
      'git-worktree',
      'smoke-readiness',
    ]);
    expect(report.checks.find((c) => c.id === 'node-runtime')?.status).toBe('passed');
    expect(report.checks.find((c) => c.id === 'manifest-lock-sync')?.status).toBe('passed');
    expect(report.checks.find((c) => c.id === 'installed-toolchain')?.status).toBe('passed');
    expect(report.checks.find((c) => c.id === 'smoke-readiness')?.status).toBe('skipped');

    const helpCli = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/doctor.ts', '--help'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(helpCli.status).toBe(0);
    expect(helpCli.stdout).toContain('tools/release/doctor.ts');

    const textCli = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/doctor.ts'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(textCli.status).toBe(0);
    expect(textCli.stdout).toContain('Nightcodex Release Doctor — PASS');

    const jsonCli = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/doctor.ts', '--json'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(jsonCli.status).toBe(0);
    const parsed = JSON.parse(jsonCli.stdout) as ReleaseDoctorReport;
    expect(parsed.ok).toBe(true);
    expect(parsed.checks).toHaveLength(6);

    const mdCli = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/doctor.ts', '--format', 'markdown'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(mdCli.status).toBe(0);
    expect(mdCli.stdout).toContain('# Nightcodex Release Doctor — PASS');

    const errJsonCli = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/doctor.ts', '--unknown', '--json'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(errJsonCli.status).toBe(1);
    const errPayload = JSON.parse(errJsonCli.stdout) as { ok: boolean; error: string };
    expect(errPayload.ok).toBe(false);
    expect(errPayload.error).toMatch(/Unknown CLI flag/i);

    const valueAwareCli = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/doctor.ts', '--check-smoke', '--chrome-path', '--json'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(valueAwareCli.status).toBe(1);
    expect(valueAwareCli.stdout.trim()).toBe('');
    expect(valueAwareCli.stderr).toMatch(/Error:/);

    const innerFailCli = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/doctor.ts', '--json'],
      {
        cwd: REPO_ROOT,
        env: { ...cleanEnv, NIGHTCODEX_PREFLIGHT_INNER: '1' },
        encoding: 'utf8',
        windowsHide: true,
      },
    );
    expect(innerFailCli.status).toBe(1);
    const innerParsed = JSON.parse(innerFailCli.stdout) as ReleaseDoctorReport;
    expect(innerParsed.ok).toBe(false);
    expect(innerParsed.checks.find((c) => c.id === 'host-env')?.status).toBe('failed');
  });

  it('Commit 21c (F1/F2/F3/F5): doctor enforces Proxy safety, repoRoot-scoped rolldown, cdp.ts Chrome parity, win32 case-insensitive env, and in-flight abort', async () => {
    const rev = Proxy.revocable({}, {});
    rev.revoke();
    const protoThrow = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('proto-boom');
        },
      },
    );

    // F1: revoked & getPrototypeOf-throwing Proxy on options & allowedNodeFlags throw domain Error (not TypeError / proto-boom)
    for (const fn of [
      () => runReleaseDoctor(rev.proxy as unknown as Record<string, unknown>),
      () => runReleaseDoctor({ allowedNodeFlags: rev.proxy as unknown as ReadonlySet<string> }),
      () => runReleaseDoctor({ allowedNodeFlags: protoThrow as unknown as ReadonlySet<string> }),
    ]) {
      await expect(fn()).rejects.toSatisfy(
        (err: unknown) => err instanceof Error && !(err instanceof TypeError) && /Invalid/i.test(err.message),
      );
    }

    // F2: installed-toolchain MUST resolve rolldown/experimental strictly from options.repoRoot (not host repo)
    const noRolldownRepo = createHealthyFixtureRepo({ omitRolldown: true });
    const noRolldownReport = await runReleaseDoctor({
      repoRoot: noRolldownRepo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(noRolldownReport.ok).toBe(false);
    expect(
      noRolldownReport.checks.find((c) => c.id === 'installed-toolchain')?.details.join('\n'),
    ).toMatch(/rolldown/i);

    const brokenRolldownRepo = createHealthyFixtureRepo({ brokenRolldown: true });
    const brokenRolldownReport = await runReleaseDoctor({
      repoRoot: brokenRolldownRepo,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(brokenRolldownReport.ok).toBe(false);
    expect(
      brokenRolldownReport.checks.find((c) => c.id === 'installed-toolchain')?.details.join('\n'),
    ).toMatch(/parseSync/i);

    // F3: Chrome resolution matches tools/playtest/cdp.ts (blank/untrimmed CHROME_PATH & non-win32 missing CHROME_PATH fail!)
    const fakeChrome = path.join(makeTempDir('nc-doctor-c21c-chrome-'), 'chrome.exe');
    fs.writeFileSync(fakeChrome, 'fake-chrome', 'utf8');
    for (const envCase of [
      { env: { CHROME_PATH: '' }, platform: 'win32' as NodeJS.Platform, pattern: /empty|whitespace/i },
      { env: { CHROME_PATH: '   ' }, platform: 'win32' as NodeJS.Platform, pattern: /empty|whitespace/i },
      { env: { CHROME_PATH: `  ${fakeChrome}  ` }, platform: 'win32' as NodeJS.Platform, pattern: /whitespace/i },
      { env: {}, platform: 'darwin' as NodeJS.Platform, pattern: /CHROME_PATH.*explicitly|Windows-only/i },
      { env: {}, platform: 'linux' as NodeJS.Platform, pattern: /CHROME_PATH.*explicitly|Windows-only/i },
    ]) {
      const rep = await runReleaseDoctor({
        repoRoot: noRolldownRepo,
        checkSmoke: true,
        platform: envCase.platform,
        env: envCase.env,
        nodeVersion: '26.13.1',
        allowedNodeFlags: new Set(['--no-experimental-webstorage']),
        checkPortFree: async () => ({ free: true }),
        runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
      });
      const smokeCheck = rep.checks.find((c) => c.id === 'smoke-readiness');
      expect(smokeCheck?.status).toBe('failed');
      expect(smokeCheck?.details.join('\n')).toMatch(envCase.pattern);
    }

    // F5: win32 case-insensitive options.env matching on cloned plain objects
    const winEnvReport = await runReleaseDoctor({
      repoRoot: noRolldownRepo,
      platform: 'win32',
      env: { nightcodex_preflight_inner: '1', NPM_CONFIG_STORE_DIR: 'D:\\store' },
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    const hostEnvCheck = winEnvReport.checks.find((c) => c.id === 'host-env');
    expect(hostEnvCheck?.status).toBe('failed');
    expect(hostEnvCheck?.details.join('\n')).toMatch(/NIGHTCODEX_PREFLIGHT_INNER/i);
    expect(hostEnvCheck?.details.join('\n')).toMatch(/npm_config_store_dir/i);

    // F5 (Commit 20b Finding 5): deterministic real defaultRunGitStatus cancellation (NEVER accepts normal fulfillment!)
    const liveAbortAc = new AbortController();
    const livePromise = runReleaseDoctor({
      repoRoot: REPO_ROOT,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      gitTimeoutMs: 5000,
      signal: liveAbortAc.signal,
    });
    // Checks 1-4 and spawn('git', ...) execute synchronously before the first await yields.
    liveAbortAc.abort();
    await expect(livePromise).rejects.toThrow(/aborted/i);

    // F5: deterministic in-flight AbortSignal propagation to runGitStatus
    const inFlightAc = new AbortController();
    const abortRunPromise = runReleaseDoctor({
      repoRoot: REPO_ROOT,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      signal: inFlightAc.signal,
      runGitStatus: async (_root, _timeout, sig) =>
        await new Promise((_resolve, reject) => {
          sig?.addEventListener('abort', () => reject(new Error('Release doctor aborted by signal.')), {
            once: true,
          });
          inFlightAc.abort();
        }),
    });
    await expect(abortRunPromise).rejects.toThrow(/aborted/i);

    // F5 (Commit 20b Finding 5): checkPortFree spy MUST actually be invoked with portAc.signal and cancel in-flight
    const portAc = new AbortController();
    const checkPortFreeSpy = vi.fn(
      async (_port: number, sig?: AbortSignal) => {
        expect(sig).toBe(portAc.signal);
        return await new Promise<{ readonly free: boolean }>((_resolve, reject) => {
          sig?.addEventListener('abort', () => reject(new Error('Release doctor aborted by signal.')), {
            once: true,
          });
          portAc.abort();
        });
      },
    );
    await expect(
      runReleaseDoctor({
        repoRoot: REPO_ROOT,
        checkSmoke: true,
        chromePath: fakeChrome,
        env: {},
        nodeVersion: '26.13.1',
        allowedNodeFlags: new Set(['--no-experimental-webstorage']),
        runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
        checkPortFree: checkPortFreeSpy,
        signal: portAc.signal,
      }),
    ).rejects.toThrow(/aborted/i);
    expect(checkPortFreeSpy).toHaveBeenCalledTimes(1);

    // F5 (Commit 20b Finding 5): real defaultProbeLoopbackPortFree honors in-flight AbortSignal deterministically
    const realPortAc = new AbortController();
    const origAddListener = realPortAc.signal.addEventListener.bind(realPortAc.signal);
    const addListenerSpy = vi
      .spyOn(realPortAc.signal, 'addEventListener')
      .mockImplementation((type, listener, options) => {
        origAddListener(type, listener, options);
        if (type === 'abort') {
          queueMicrotask(() => realPortAc.abort());
        }
      });
    try {
      await expect(
        runReleaseDoctor({
          repoRoot: REPO_ROOT,
          checkSmoke: true,
          smokePort: 16891,
          chromePath: fakeChrome,
          env: {},
          nodeVersion: '26.13.1',
          allowedNodeFlags: new Set(['--no-experimental-webstorage']),
          runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
          signal: realPortAc.signal,
        }),
      ).rejects.toThrow(/aborted/i);
      expect(addListenerSpy).toHaveBeenCalled();
    } finally {
      addListenerSpy.mockRestore();
    }
  });

  it('Commit 20b (Findings 2, 3, 4 & 7): wildcard 0.0.0.0 port detection, win32 env masking/unrelated-getter safety, CHROME_PATH cwd & POSIX symlink ancestor parity, and Markdown path redaction', async () => {
    const healthyRepo = createHealthyFixtureRepo();
    const fakeChromeDir = makeTempDir('nc-doctor-c20b-chrome-');
    const fakeChrome = path.join(fakeChromeDir, 'chrome.exe');
    fs.writeFileSync(fakeChrome, 'fake-chrome', 'utf8');

    // Finding 2: defaultProbeLoopbackPortFree detects wildcard 0.0.0.0 listener (even on Windows where exclusive 127.0.0.1 bind succeeds!)
    const wildcardServer = net.createServer();
    await new Promise<void>((resolve, reject) => {
      wildcardServer.once('error', reject);
      wildcardServer.listen(0, '0.0.0.0', () => resolve());
    });
    try {
      const boundAddr = wildcardServer.address();
      expect(boundAddr !== null && typeof boundAddr === 'object').toBe(true);
      const wildcardPort = (boundAddr as net.AddressInfo).port;
      const portReport = await runReleaseDoctor({
        repoRoot: healthyRepo,
        checkSmoke: true,
        smokePort: wildcardPort,
        chromePath: fakeChrome,
        env: {},
        nodeVersion: '26.13.1',
        allowedNodeFlags: new Set(['--no-experimental-webstorage']),
        runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
      });
      const smokeCheck = portReport.checks.find((c) => c.id === 'smoke-readiness');
      expect(portReport.ok).toBe(false);
      expect(smokeCheck?.status).toBe('failed');
      expect(smokeCheck?.details.join('\n')).toMatch(/already responding|already in use/i);
    } finally {
      await new Promise<void>((resolve) => wildcardServer.close(() => resolve()));
    }

    // Finding 3a: win32 undefined/non-string alias MUST NOT mask defined string case variants
    for (const maskedEnv of [
      { nightcodex_preflight_inner: undefined, Nightcodex_Preflight_Inner: '1' },
      { NIGHTCODEX_PREFLIGHT_INNER: undefined, nightcodex_preflight_inner: '1' },
      { NIGHTCODEX_PREFLIGHT_INNER: 123 as unknown as string, nightcodex_preflight_inner: '1' },
    ]) {
      const envRes = await runReleaseDoctor({
        repoRoot: healthyRepo,
        platform: 'win32',
        env: maskedEnv,
        nodeVersion: '26.13.1',
        allowedNodeFlags: new Set(['--no-experimental-webstorage']),
        runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
      });
      expect(envRes.ok).toBe(false);
      expect(envRes.checks.find((c) => c.id === 'host-env')?.status).toBe('failed');
    }

    // Finding 3b: win32 MUST NOT eagerly read unrelated getters on options.env (symmetric with POSIX!)
    let unrelatedReadCount = 0;
    const envWithExplodingUnrelated: Record<string, string | undefined> = {};
    Object.defineProperty(envWithExplodingUnrelated, 'UNRELATED_EXPLODING_KEY', {
      enumerable: true,
      get() {
        unrelatedReadCount += 1;
        throw new Error('unrelated-getter-boom');
      },
    });
    const unrelatedRes = await runReleaseDoctor({
      repoRoot: healthyRepo,
      platform: 'win32',
      env: envWithExplodingUnrelated,
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(unrelatedRes.ok).toBe(true);
    expect(unrelatedReadCount).toBe(0);

    // Finding 4a: relative CHROME_PATH resolves against cwd (matching tools/playtest/cdp.ts), NOT repoRoot!
    const otherCwd = makeTempDir('nc-doctor-c20b-cwd-');
    fs.writeFileSync(path.join(healthyRepo, 'repo-only-chrome.exe'), 'fake-chrome', 'utf8');
    fs.writeFileSync(path.join(otherCwd, 'cwd-only-chrome.exe'), 'fake-chrome', 'utf8');

    const repoOnlyRes = await runReleaseDoctor({
      repoRoot: healthyRepo,
      cwd: otherCwd,
      platform: 'win32',
      checkSmoke: true,
      env: { CHROME_PATH: './repo-only-chrome.exe' },
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(repoOnlyRes.ok).toBe(false);
    expect(repoOnlyRes.checks.find((c) => c.id === 'smoke-readiness')?.status).toBe('failed');

    const cwdOnlyRes = await runReleaseDoctor({
      repoRoot: healthyRepo,
      cwd: otherCwd,
      platform: 'win32',
      checkSmoke: true,
      env: { CHROME_PATH: './cwd-only-chrome.exe' },
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(cwdOnlyRes.ok).toBe(true);
    expect(cwdOnlyRes.checks.find((c) => c.id === 'smoke-readiness')?.status).toBe('passed');

    // Finding 4b: POSIX external OS/package-manager symlinked ancestor dir allowed (like /bin -> usr/bin, Homebrew, Nix)
    const realOptDir = makeTempDir('nc-doctor-c20b-opt-real-');
    const posixChromeReal = path.join(realOptDir, 'google-chrome');
    fs.writeFileSync(posixChromeReal, '#!/bin/sh\necho ok\n', 'utf8');
    if (process.platform !== 'win32') {
      fs.chmodSync(posixChromeReal, 0o755);
    }
    const linkHostDir = makeTempDir('nc-doctor-c20b-opt-link-');
    const linkedOptDir = path.join(linkHostDir, 'chrome-current');
    fs.symlinkSync(realOptDir, linkedOptDir, process.platform === 'win32' ? 'junction' : 'dir');

    const posixLinkRes = await runReleaseDoctor({
      repoRoot: healthyRepo,
      platform: 'linux',
      checkSmoke: true,
      env: { CHROME_PATH: path.join(linkedOptDir, 'google-chrome') },
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(posixLinkRes.ok).toBe(true);
    expect(posixLinkRes.checks.find((c) => c.id === 'smoke-readiness')?.status).toBe('passed');

    // Finding 7: formatDoctorMarkdownReport with default includePaths=false MUST redact host paths in failure details
    const noRolldownRepo = createHealthyFixtureRepo({ omitRolldown: true });
    const secretChromeParent = makeTempDir('nc-doctor-c20b-secret-host-');
    const missingSecretChrome = path.join(secretChromeParent, 'missing-chrome.exe');
    const failReport = await runReleaseDoctor({
      repoRoot: noRolldownRepo,
      checkSmoke: true,
      chromePath: missingSecretChrome,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(failReport.ok).toBe(false);
    const mdDefault = formatDoctorMarkdownReport(failReport);
    expect(mdDefault).not.toContain(noRolldownRepo);
    expect(mdDefault).not.toContain(noRolldownRepo.replace(/\\/g, '\\\\'));
    expect(mdDefault).not.toContain(secretChromeParent);
    expect(mdDefault).not.toContain(secretChromeParent.replace(/\\/g, '\\\\'));
    expect(mdDefault).toContain('&lt;repoRoot&gt;');
    expect(mdDefault).toContain('&lt;chromePath&gt;');

    const mdWithPaths = formatDoctorMarkdownReport(failReport, { includePaths: true });
    expect(mdWithPaths).toContain(noRolldownRepo);
    expect(mdWithPaths).toContain(missingSecretChrome);
  });

  it('Commit 22b (Known #3, #4, #5, #6, #7 & NEW-1, NEW-3, NEW-4): POSIX repo symlink guard, fallback & Unicode-safe redaction, smoke-readiness failure order, options/env Proxy traps, cwd chromePath, and zero -0.00', async () => {
    const healthyRepo = createHealthyFixtureRepo();

    // Known #3 (P1): POSIX (platform='linux') repo-internal leaf symlink AND repo-internal ancestor symlink MUST fail smoke-readiness
    const externalChromeDir = makeTempDir('nc-doctor-c22b-ext-chrome-');
    const externalChromeBin = path.join(externalChromeDir, 'real-chrome');
    fs.writeFileSync(externalChromeBin, 'fake-chrome-binary', 'utf8');
    const repoLinksDir = path.join(healthyRepo, 'tmp-links');
    fs.mkdirSync(repoLinksDir, { recursive: true });
    const repoInternalLeafLink = path.join(repoLinksDir, 'leaf-chrome');
    let createdLeafSymlink = false;
    try {
      fs.symlinkSync(externalChromeBin, repoInternalLeafLink, 'file');
      createdLeafSymlink = true;
    } catch {
      // On Windows without Developer Mode/SeCreateSymbolicLinkPrivilege, file symlinks may throw EPERM; test directory junction below unconditionally
    }
    if (createdLeafSymlink) {
      const posixLeafRes = await runReleaseDoctor({
        repoRoot: healthyRepo,
        platform: 'linux',
        checkSmoke: true,
        chromePath: repoInternalLeafLink,
        env: {},
        nodeVersion: '26.13.1',
        allowedNodeFlags: new Set(['--no-experimental-webstorage']),
        checkPortFree: async () => ({ free: true }),
        runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
      });
      expect(posixLeafRes.ok).toBe(false);
      expect(posixLeafRes.checks.find((c) => c.id === 'smoke-readiness')?.status).toBe('failed');
      expect(posixLeafRes.failureReasons[0]).toMatch(/symbolic link/i);
    }

    // Repo-internal ancestor symlink/junction under platform='linux' (works on Windows via junction too!)
    const repoInternalDirLink = path.join(repoLinksDir, 'dir-link');
    fs.symlinkSync(externalChromeDir, repoInternalDirLink, process.platform === 'win32' ? 'junction' : 'dir');
    const posixAncRes = await runReleaseDoctor({
      repoRoot: healthyRepo,
      platform: 'linux',
      checkSmoke: true,
      chromePath: path.join(repoInternalDirLink, 'real-chrome'),
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(posixAncRes.ok).toBe(false);
    expect(posixAncRes.checks.find((c) => c.id === 'smoke-readiness')?.status).toBe('failed');

    // Known #6 (P2): relative options.chromePath resolves against cwd (NOT repoRoot) and rejects trailing slash/dot
    const otherCwd = makeTempDir('nc-doctor-c22b-cwd-');
    fs.writeFileSync(path.join(healthyRepo, 'repo-only-chrome.exe'), 'fake-chrome', 'utf8');
    fs.writeFileSync(path.join(otherCwd, 'cwd-only-chrome.exe'), 'fake-chrome', 'utf8');

    const cwdOkRes = await runReleaseDoctor({
      repoRoot: healthyRepo,
      cwd: otherCwd,
      checkSmoke: true,
      chromePath: './cwd-only-chrome.exe',
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(cwdOkRes.ok).toBe(true);

    const repoOnlyFailRes = await runReleaseDoctor({
      repoRoot: healthyRepo,
      cwd: otherCwd,
      checkSmoke: true,
      chromePath: './repo-only-chrome.exe',
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(repoOnlyFailRes.ok).toBe(false);

    for (const badDirChrome of ['./chrome-dir/', './chrome-dir\\', './.', './..']) {
      await expect(
        runReleaseDoctor({
          repoRoot: healthyRepo,
          cwd: otherCwd,
          checkSmoke: true,
          chromePath: badDirChrome,
          env: {},
          nodeVersion: '26.13.1',
          allowedNodeFlags: new Set(['--no-experimental-webstorage']),
          checkPortFree: async () => ({ free: true }),
          runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
        }),
      ).rejects.toThrow(/chromePath.*file, not a directory/i);
    }

    // NEW-1 (P1): smoke-readiness failure MUST put actual failure in details[0] & failureReasons[0], NOT the passing half!
    const busyPortRes = await runReleaseDoctor({
      repoRoot: healthyRepo,
      cwd: otherCwd,
      checkSmoke: true,
      chromePath: './cwd-only-chrome.exe',
      smokePort: 16892,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: false, error: 'Port 127.0.0.1:16892 is already in use (EADDRINUSE).' }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(busyPortRes.ok).toBe(false);
    expect(busyPortRes.failureReasons[0]).toMatch(/already in use|EADDRINUSE/i);
    expect(busyPortRes.failureReasons[0]).not.toMatch(/Chrome binary verified/i);

    const missingChromeRes = await runReleaseDoctor({
      repoRoot: healthyRepo,
      cwd: otherCwd,
      checkSmoke: true,
      chromePath: path.join(otherCwd, 'missing-chrome.exe'),
      smokePort: 16892,
      env: {},
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(missingChromeRes.ok).toBe(false);
    expect(missingChromeRes.failureReasons[0]).toMatch(/Chrome binary.*missing/i);
    expect(missingChromeRes.failureReasons[0]).not.toMatch(/free and bindable/i);

    // Known #4 (P1): rejected CHROME_PATH (snap.chromePath === null) & external symlink ancestor redacted in default Markdown
    const rejectedEnvRes = await runReleaseDoctor({
      repoRoot: healthyRepo,
      platform: 'win32',
      checkSmoke: true,
      env: { CHROME_PATH: 'C:\\secret-host\\CON.exe' },
      nodeVersion: '26.13.1',
      allowedNodeFlags: new Set(['--no-experimental-webstorage']),
      checkPortFree: async () => ({ free: true }),
      runGitStatus: async () => ({ ok: true, branch: 'dev-rel', dirtyLines: [] }),
    });
    expect(rejectedEnvRes.ok).toBe(false);
    expect(rejectedEnvRes.chromePath).toBeNull();
    const rejectedMd = formatDoctorMarkdownReport(rejectedEnvRes);
    expect(rejectedMd).not.toContain('secret-host');
    expect(rejectedMd).not.toContain('C:\\secret-host');

    // NEW-3 (P1): Unicode case-expanding 'İ' (U+0130) in win32 repoRoot MUST NOT drift indices or leak host path chars
    const unicodeRepoRoot = 'C:\\\u0130\u0130\u0130\u0130\\secret\\repo';
    const unicodeMd = formatDoctorMarkdownReport({
      ...missingChromeRes,
      platform: 'win32',
      repoRoot: unicodeRepoRoot,
      wallDurationMs: -0.001,
      checks: [
        {
          ...missingChromeRes.checks[0]!,
          status: 'failed',
          ok: false,
          durationMs: -0.01,
          details: [
            `Error in "${unicodeRepoRoot}" (path "${unicodeRepoRoot}\\file.ts" and "//cdn.evil.test/app.js")`,
          ],
          remediation: [],
        },
      ],
    });
    expect(unicodeMd).not.toContain('C:');
    expect(unicodeMd).not.toContain('secret');
    expect(unicodeMd).toContain('\\file.ts');
    expect(unicodeMd).toContain('//cdn.evil.test/app.js');
    expect((unicodeMd.match(/&lt;repoRoot&gt;/g) ?? []).length).toBe(2);
    // Known #7 (P2): zero -0.00 / -0.0 in human and markdown reports
    expect(unicodeMd).not.toContain('-0.00');
    expect(unicodeMd).not.toContain('-0.0 ms');
    const negHuman = formatDoctorHumanReport({
      ...missingChromeRes,
      wallDurationMs: -0.001,
      checks: [{ ...missingChromeRes.checks[0]!, durationMs: -0.01 }],
    });
    expect(negHuman).not.toContain('-0.00');
    expect(negHuman).not.toContain('-0.0 ms');

    // NEW-4 (P1): hostile options.* getter, win32 ownKeys Proxy env, and hostile env.CHROME_PATH getter reject with domain Error (NOT TypeError!)
    const hostileOptGetter = Object.defineProperty({}, 'repoRoot', {
      enumerable: true,
      get() {
        throw new TypeError('opt-boom');
      },
    });
    const hostileOwnKeysEnv = new Proxy(
      {},
      {
        ownKeys() {
          throw new TypeError('ownkeys-boom');
        },
      },
    );
    const hostileChromeEnv = Object.defineProperty({}, 'CHROME_PATH', {
      enumerable: true,
      get() {
        throw new TypeError('env-boom');
      },
    });
    for (const call of [
      () => runReleaseDoctor(hostileOptGetter as Parameters<typeof runReleaseDoctor>[0]),
      () =>
        runReleaseDoctor({
          repoRoot: healthyRepo,
          platform: 'win32',
          env: hostileOwnKeysEnv as Record<string, string | undefined>,
        }),
      () =>
        runReleaseDoctor({
          repoRoot: healthyRepo,
          platform: 'linux',
          env: hostileChromeEnv as Record<string, string | undefined>,
        }),
    ]) {
      let caught: unknown;
      try {
        await call();
      } catch (err: unknown) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as Error).message).toMatch(/Invalid/i);
    }

    // Known #5 (P1): Proxy array traps (has/length throwing & MAX_SAFE_INTEGER) in formatDoctorHumanReport/Markdown throw domain Error
    const hasThrowingArr = new Proxy(['x'], {
      has() {
        throw new TypeError('has-boom');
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
      for (const fn of [formatDoctorHumanReport, formatDoctorMarkdownReport]) {
        expect(() => {
          try {
            fn({ ...missingChromeRes, failureReasons: badArr as unknown as readonly string[] });
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid report\.failureReasons/i);
      }
    }
  });

  it('Commit 25c (P2-8): doctor human & Markdown formatters render n/a instead of fabricating 0 / 0.00 ms for non-finite durations and counts', () => {
    const nonFiniteRep: ReleaseDoctorReport = {
      ok: true,
      repoRoot: REPO_ROOT,
      nodeVersion: '26.13.1',
      platform: 'win32',
      requireCleanGit: false,
      checkSmoke: false,
      smokePort: null,
      chromePath: null,
      wallDurationMs: Number.NaN,
      passedCount: Number.NaN,
      warnedCount: Number.POSITIVE_INFINITY,
      failedCount: Number.NEGATIVE_INFINITY,
      skippedCount: Number.NaN,
      checks: [
        {
          id: 'node-runtime',
          label: 'Node.js runtime',
          status: 'passed',
          ok: true,
          durationMs: Number.POSITIVE_INFINITY,
          summary: 'Node v26.13.1 ok',
          details: [],
          remediation: [],
        },
      ],
      failureReasons: [],
      warnings: [],
    };
    const human = formatDoctorHumanReport(nonFiniteRep);
    const md = formatDoctorMarkdownReport(nonFiniteRep);
    expect(human).toContain('PASS (n/a)');
    expect(human).not.toContain('0.00 ms');
    expect(human).not.toContain('n/a ms');
    expect(human).toContain('passed=n/a, warned=n/a, failed=n/a, skipped=n/a');
    expect(human).toMatch(/\[PASS\] node-runtime\s+n\/a\s+Node v26\.13\.1 ok/);

    expect(md).toContain('`PASS` (n/a)');
    expect(md).not.toContain('0.00 ms');
    expect(md).not.toContain('0.0 ms');
    expect(md).not.toContain('n/a ms');
    expect(md).toContain('passed=`n/a`, warned=`n/a`, failed=`n/a`, skipped=`n/a`');
    expect(md).toContain('| `node-runtime` | `PASS` | n/a | Node v26.13.1 ok |');
  });

  it('Commit 25d (Retro F6): doctor installed-toolchain detail dynamically reports all 8 required entrypoints', async () => {
    const rep = await runReleaseDoctor({ repoRoot: REPO_ROOT });
    const tc = rep.checks.find((c) => c.id === 'installed-toolchain');
    expect(tc?.ok).toBe(true);
    expect(tc?.details.join('\n')).toContain('+ 8 entrypoints');
    expect(tc?.details.join('\n')).not.toContain('+ 7 entrypoints');
  });
});
