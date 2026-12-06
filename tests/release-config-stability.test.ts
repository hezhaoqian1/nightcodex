import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { describe, expect, it } from 'vitest';
import viteConfig from '../vite.config';
import vitestConfig from '../vitest.config';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');

interface PackageJsonShape {
  readonly name: string;
  readonly version: string;
  readonly engines?: Readonly<Record<string, string>>;
  readonly scripts: Readonly<Record<string, string>>;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
}

interface LockfilePackageEntry {
  readonly version?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly engines?: Readonly<Record<string, string>>;
}

interface PackageLockShape {
  readonly lockfileVersion: number;
  readonly packages: Readonly<Record<string, LockfilePackageEntry>>;
}

interface ViteManifestEntry {
  readonly file: string;
  readonly src?: string;
  readonly isEntry?: boolean;
  readonly css?: readonly string[];
}

function readJsonFile<T>(filePath: string): T {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw) as T;
}

function extractHtmlAttribute(tag: string, attrName: string): string | null {
  const pattern = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = pattern.exec(tag);
  if (!match) {
    return null;
  }
  return match[1] ?? match[2] ?? null;
}

function resolveSupportedWebstorageOptOutFlag(): string | undefined {
  if (process.allowedNodeEnvironmentFlags.has('--no-experimental-webstorage')) {
    return '--no-experimental-webstorage';
  }
  if (process.allowedNodeEnvironmentFlags.has('--no-webstorage')) {
    return '--no-webstorage';
  }
  return undefined;
}

function isWebstorageFlagExpectedForCurrentNode(): boolean {
  const [majorRaw, minorRaw] = process.versions.node.split('.');
  const major = Number.parseInt(majorRaw ?? '0', 10);
  const minor = Number.parseInt(minorRaw ?? '0', 10);
  return major > 22 || (major === 22 && minor >= 4);
}

function assertFileExistsAndNonEmpty(rootDir: string, relativeRef: string): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedAsset = path.resolve(resolvedRoot, relativeRef);
  expect(resolvedAsset.startsWith(`${resolvedRoot}${path.sep}`)).toBe(true);
  expect(fs.existsSync(resolvedAsset)).toBe(true);
  const stat = fs.statSync(resolvedAsset);
  expect(stat.isFile()).toBe(true);
  expect(stat.size).toBeGreaterThan(0);
}

describe('Vitest config stability invariants', () => {
  it('configures node environment, test glob, 20s timeout, and supported webstorage execArgv', () => {
    const testConfig = vitestConfig.test;
    expect(testConfig).toBeDefined();
    expect(testConfig?.environment).toBe('node');
    expect(testConfig?.include).toContain('tests/**/*.test.ts');
    expect(testConfig?.testTimeout).toBe(20_000);
    expect(testConfig?.testTimeout).toBeGreaterThanOrEqual(15_000);

    const execArgv = testConfig?.execArgv;
    expect(Array.isArray(execArgv)).toBe(true);
    for (const arg of execArgv ?? []) {
      expect(typeof arg).toBe('string');
      expect(process.allowedNodeEnvironmentFlags.has(arg)).toBe(true);
    }

    const expectedFlag = resolveSupportedWebstorageOptOutFlag();
    const expectedExecArgv = expectedFlag !== undefined ? [expectedFlag] : [];
    if (isWebstorageFlagExpectedForCurrentNode()) {
      expect(expectedFlag).toBeDefined();
      expect(expectedExecArgv.length).toBe(1);
    }
    expect(execArgv).toEqual(expectedExecArgv);
  });

  it('disables Node experimental webstorage in the live Vitest worker runtime', () => {
    const expectedFlag = resolveSupportedWebstorageOptOutFlag();
    const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
    if (nodeMajor >= 25 || isWebstorageFlagExpectedForCurrentNode()) {
      expect(expectedFlag).toBeDefined();
    }
    if (expectedFlag !== undefined) {
      expect(process.execArgv).toContain(expectedFlag);
      expect('localStorage' in globalThis).toBe(false);
    }
  });
});

describe('Vite config reproducibility invariants', () => {
  it('sets relative base path, preserves loopback server/preview ports and outDir guard, and enables reproducible build artifacts', () => {
    expect(viteConfig.base).toBe('./');

    expect(viteConfig.server?.host).toBe('127.0.0.1');
    expect(viteConfig.server?.port).toBe(16780);
    expect(viteConfig.server?.strictPort).toBe(true);

    expect(viteConfig.preview?.host).toBe('127.0.0.1');
    expect(viteConfig.preview?.port).toBe(16780);
    expect(viteConfig.preview?.strictPort).toBe(true);

    expect(viteConfig.build?.emptyOutDir).toBeUndefined();
    expect(viteConfig.build?.manifest).toBe(true);
    expect(viteConfig.build?.license).toBe(true);
  });
});

describe('Package manifest and lockfile invariants', () => {
  it('pins phaser to an exact semver synced with package-lock.json', () => {
    const packageJson = readJsonFile<PackageJsonShape>(path.join(REPO_ROOT, 'package.json'));
    const packageLock = readJsonFile<PackageLockShape>(path.join(REPO_ROOT, 'package-lock.json'));

    const phaserVersion = packageJson.dependencies.phaser;
    expect(phaserVersion).toBe('3.90.0');
    expect(phaserVersion).toMatch(/^\d+\.\d+\.\d+$/);

    const rootEntry = packageLock.packages[''];
    expect(rootEntry).toBeDefined();
    expect(rootEntry?.dependencies).toEqual(packageJson.dependencies);
    expect(rootEntry?.devDependencies).toEqual(packageJson.devDependencies);

    const phaserLockEntry = packageLock.packages['node_modules/phaser'];
    expect(phaserLockEntry).toBeDefined();
    expect(phaserLockEntry?.version).toBe(phaserVersion);
  });

  it('declares supported Node engines and required validation/parity scripts', () => {
    const packageJson = readJsonFile<PackageJsonShape>(path.join(REPO_ROOT, 'package.json'));
    const packageLock = readJsonFile<PackageLockShape>(path.join(REPO_ROOT, 'package-lock.json'));

    expect(packageJson.engines?.node).toBe('^22.18.0 || ^24.0.0 || >=26.0.0');

    const rootLockEngines = packageLock.packages['']?.engines;
    expect(rootLockEngines).toBeDefined();
    expect(rootLockEngines?.node).toBe(packageJson.engines?.node);

    const requiredScripts = [
      'dev',
      'build',
      'preview',
      'typecheck',
      'test',
      'test:watch',
      'parity',
      'validate:data',
      'parity:strict',
    ] as const;

    for (const scriptName of requiredScripts) {
      const command = packageJson.scripts[scriptName];
      expect(typeof command).toBe('string');
      expect((command ?? '').trim().length).toBeGreaterThan(0);
    }

    expect(packageJson.scripts['parity:strict']).toContain('--strict');
    expect(packageJson.scripts['validate:data']).toContain('tools/balance/validate.ts');
  });
});

describe('Programmatic clean Vite production build', () => {
  it('emits relative ./assets/ references, manifest.json, and third-party license.md', async () => {
    const tmpOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightcodex-r1-build-'));

    try {
      await viteBuild({
        root: REPO_ROOT,
        configFile: path.resolve(REPO_ROOT, 'vite.config.ts'),
        logLevel: 'silent',
        build: {
          outDir: tmpOutDir,
          emptyOutDir: false,
        },
      });

      const indexHtmlPath = path.join(tmpOutDir, 'index.html');
      expect(fs.existsSync(indexHtmlPath)).toBe(true);
      const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');

      expect(indexHtml).not.toMatch(/(?:^|\s)(?:src|href)\s*=\s*["']\/assets\//i);

      const scriptTags = indexHtml.match(/<script\b[^>]*>/gi) ?? [];
      const scriptRefs: string[] = [];
      for (const tag of scriptTags) {
        const src = extractHtmlAttribute(tag, 'src');
        if (src !== null) {
          scriptRefs.push(src);
        }
      }

      const linkTags = indexHtml.match(/<link\b[^>]*>/gi) ?? [];
      const nonDataLinkRefs: string[] = [];
      const stylesheetRefs: string[] = [];
      for (const tag of linkTags) {
        const href = extractHtmlAttribute(tag, 'href');
        if (href === null || href.startsWith('data:')) {
          continue;
        }
        nonDataLinkRefs.push(href);
        const rel = extractHtmlAttribute(tag, 'rel');
        if (rel !== null && rel.toLowerCase().split(/\s+/).includes('stylesheet')) {
          stylesheetRefs.push(href);
        }
      }

      expect(scriptRefs.length).toBeGreaterThanOrEqual(1);
      expect(stylesheetRefs.length).toBeGreaterThanOrEqual(1);

      for (const assetRef of [...scriptRefs, ...nonDataLinkRefs]) {
        expect(assetRef.startsWith('./assets/')).toBe(true);
        assertFileExistsAndNonEmpty(tmpOutDir, assetRef);
      }

      const manifestPath = path.join(tmpOutDir, '.vite', 'manifest.json');
      expect(fs.existsSync(manifestPath)).toBe(true);
      const manifest = readJsonFile<Record<string, ViteManifestEntry>>(manifestPath);

      const htmlEntry = manifest['index.html'];
      expect(htmlEntry).toBeDefined();
      expect(htmlEntry?.isEntry).toBe(true);
      expect(typeof htmlEntry?.file).toBe('string');
      expect((htmlEntry?.file ?? '').length).toBeGreaterThan(0);
      assertFileExistsAndNonEmpty(tmpOutDir, htmlEntry?.file ?? '');

      const cssEntries = htmlEntry?.css ?? [];
      expect(cssEntries.length).toBeGreaterThanOrEqual(1);
      for (const cssFile of cssEntries) {
        assertFileExistsAndNonEmpty(tmpOutDir, cssFile);
      }

      const licensePath = path.join(tmpOutDir, '.vite', 'license.md');
      expect(fs.existsSync(licensePath)).toBe(true);
      const licenseText = fs.readFileSync(licensePath, 'utf8');
      expect(licenseText.trim().length).toBeGreaterThan(0);
      expect(licenseText).toMatch(/phaser/i);
    } finally {
      fs.rmSync(tmpOutDir, { recursive: true, force: true });
    }
  });
});
