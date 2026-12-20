import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild, createLogger, type Logger, type UserConfig } from 'vite';
import { describe, expect, it } from 'vitest';
import { verifyBuildOutput } from '../tools/release/build';
import viteConfig from '../vite.config';
import vitestConfig from '../vitest.config';

function resolveViteConfigForTest(command: 'serve' | 'build', mode: string): UserConfig {
  if (typeof viteConfig === 'function') {
    const resolved = viteConfig({ command, mode, isSsrBuild: false, isPreview: false });
    if (resolved instanceof Promise) {
      throw new Error('vite.config.ts must export a synchronous config function');
    }
    return resolved;
  }
  return viteConfig;
}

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
  readonly name?: string;
  readonly version?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly engines?: Readonly<Record<string, string>>;
}

interface PackageLockShape {
  readonly name: string;
  readonly version: string;
  readonly lockfileVersion: number;
  readonly packages: Readonly<Record<string, LockfilePackageEntry>>;
}

interface ViteManifestEntry {
  readonly file: string;
  readonly src?: string;
  readonly isEntry?: boolean;
  readonly css?: readonly string[];
  readonly imports?: readonly string[];
  readonly dynamicImports?: readonly string[];
}

interface ManifestGraphAudit {
  readonly cycles: readonly string[];
  readonly danglingRefs: readonly string[];
}

function auditManifestImportGraph(
  manifest: Readonly<Record<string, ViteManifestEntry>>,
): ManifestGraphAudit {
  // 0 = unvisited, 1 = visiting (on active DFS stack), 2 = visited
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[] = [];
  const danglingRefs: string[] = [];

  const visit = (node: string): void => {
    color.set(node, 1);
    stack.push(node);
    const entry = manifest[node];
    const allDeps = [...(entry?.imports ?? []), ...(entry?.dynamicImports ?? [])];
    for (const dep of allDeps) {
      if (!Object.prototype.hasOwnProperty.call(manifest, dep)) {
        danglingRefs.push(`${node} -> ${dep}`);
        continue;
      }
      const depColor = color.get(dep) ?? 0;
      if (depColor === 1) {
        const startIdx = stack.indexOf(dep);
        cycles.push([...stack.slice(startIdx), dep].join(' -> '));
      } else if (depColor === 0) {
        visit(dep);
      }
    }
    stack.pop();
    color.set(node, 2);
  };

  for (const key of Object.keys(manifest).sort()) {
    if ((color.get(key) ?? 0) === 0) {
      visit(key);
    }
  }
  return { cycles, danglingRefs };
}

function readJsonFile<T>(filePath: string): T {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw) as T;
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
  const stat = fs.lstatSync(resolvedAsset);
  expect(stat.isSymbolicLink()).toBe(false);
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
      expect('sessionStorage' in globalThis).toBe(false);
    }
  });
});

describe('Vite config reproducibility invariants', () => {
  it('sets relative base path, preserves loopback server/preview ports and outDir guard, enables reproducible artifacts, and scopes phaser-slim slimming to build mode only', async () => {
    const serveCfg = resolveViteConfigForTest('serve', 'development');
    const buildCfg = resolveViteConfigForTest('build', 'production');

    for (const cfg of [serveCfg, buildCfg]) {
      expect(cfg.base).toBe('./');

      expect(cfg.server?.host).toBe('127.0.0.1');
      expect(cfg.server?.port).toBe(16780);
      expect(cfg.server?.strictPort).toBe(true);

      expect(cfg.preview?.host).toBe('127.0.0.1');
      expect(cfg.preview?.port).toBe(16780);
      expect(cfg.preview?.strictPort).toBe(true);

      expect(cfg.build?.emptyOutDir).toBeUndefined();
      expect(cfg.build?.manifest).toBe(true);
      expect(cfg.build?.license).toBe(true);
      expect(cfg.build?.chunkSizeWarningLimit).toBe(550);
    }

    // Serve mode must NOT alias phaser or inject build-only defines
    expect(serveCfg.resolve?.alias).toBeUndefined();
    expect(serveCfg.define).toBeUndefined();

    // Build mode must alias exact 'phaser' (and NOT subpaths or prefix siblings) to tools/release/phaser-slim.cjs
    const aliasList = Array.isArray(buildCfg.resolve?.alias) ? buildCfg.resolve.alias : [];
    const phaserAlias = aliasList.find(
      (entry) =>
        entry.find instanceof RegExp &&
        entry.find.test('phaser') &&
        !entry.find.test('phaser-extra') &&
        !entry.find.test('phaser/src/phaser-core.js') &&
        !entry.find.test('phaser/src/core/Game'),
    );
    expect(phaserAlias).toBeDefined();
    expect(phaserAlias?.replacement.replace(/\\/g, '/')).toMatch(
      /\/tools\/release\/phaser-slim\.cjs$/,
    );
    expect(fs.existsSync(phaserAlias?.replacement ?? '')).toBe(true);

    // Runtime export parity check: execute phaser-slim.cjs in an isolated vm sandbox (mocking only
    // browser-DOM Phaser classes while loading REAL Phaser const/Extend/scale/events modules)
    // to prove Phaser.CANVAS, Phaser.Scale.FIT, Phaser.Scale.CENTER_BOTH, and Phaser.Scenes.Events.* match Phaser 3.90.0.
    const { createRequire } = await import('node:module');
    const vm = await import('node:vm');
    const localRequire = createRequire(import.meta.url);
    const fullConst = localRequire('phaser/src/const') as Record<string, unknown>;
    const fullScaleModeConst = localRequire('phaser/src/scale/const/SCALE_MODE_CONST') as Record<string, unknown>;
    const fullCenterConst = localRequire('phaser/src/scale/const/CENTER_CONST') as Record<string, unknown>;
    const fullSceneEvents = localRequire('phaser/src/scene/events') as Record<string, unknown>;
    const slimSrc = fs.readFileSync(path.join(REPO_ROOT, 'tools', 'release', 'phaser-slim.cjs'), 'utf8');
    const scaleIndexSrc = fs.readFileSync(localRequire.resolve('phaser/src/scale/index.js'), 'utf8');
    const scaleIndexDir = path.dirname(localRequire.resolve('phaser/src/scale/index.js'));
    const requiredSpecs: string[] = [];
    class StubClass {}
    const evalScaleIndex = (): Record<string, unknown> => {
      const mod: { exports: unknown } = { exports: {} };
      const scaleReq = (spec: string): unknown => {
        if (spec === './ScaleManager') return StubClass;
        return localRequire(path.resolve(scaleIndexDir, spec));
      };
      vm.runInNewContext(scaleIndexSrc, { module: mod, exports: mod.exports, require: scaleReq });
      return mod.exports as Record<string, unknown>;
    };
    const slimMod: { exports: unknown } = { exports: {} };
    const sandboxGlobal: Record<string, unknown> = {};
    const slimReq = (spec: string): unknown => {
      requiredSpecs.push(spec);
      expect(localRequire.resolve(spec)).toBeTruthy();
      if (spec === 'phaser/src/scale') return evalScaleIndex();
      if (spec === 'phaser/src/const' || spec === 'phaser/src/utils/object/Extend' || spec === 'phaser/src/scene/events') {
        return localRequire(spec);
      }
      return StubClass;
    };
    vm.runInNewContext(slimSrc, {
      module: slimMod,
      exports: slimMod.exports,
      require: slimReq,
      globalThis: sandboxGlobal,
    });
    const slimPhaser = slimMod.exports as Record<string, unknown>;
    expect(sandboxGlobal['Phaser']).toBe(slimPhaser);
    expect(slimPhaser['CANVAS']).toBe(fullConst['CANVAS']);
    expect(typeof slimPhaser['CANVAS']).toBe('number');
    expect(slimPhaser['VERSION']).toBe('3.90.0');
    expect(typeof slimPhaser['Game']).toBe('function');
    expect(typeof slimPhaser['Scene']).toBe('function');
    const slimScale = slimPhaser['Scale'] as Record<string, unknown>;
    expect(slimScale['FIT']).toBe(fullScaleModeConst['FIT']);
    expect(typeof slimScale['FIT']).toBe('number');
    expect(slimScale['CENTER_BOTH']).toBe(fullCenterConst['CENTER_BOTH']);
    expect(typeof slimScale['CENTER_BOTH']).toBe('number');
    const slimScenesEvents = (slimPhaser['Scenes'] as Record<string, unknown>)['Events'] as Record<string, unknown>;
    expect(slimScenesEvents['SHUTDOWN']).toBe(fullSceneEvents['SHUTDOWN']);
    expect(slimScenesEvents['DESTROY']).toBe(fullSceneEvents['DESTROY']);
    expect(typeof ((slimPhaser['Events'] as Record<string, unknown>)['EventEmitter'])).toBe('function');
    expect(requiredSpecs).toContain('phaser/src/events/EventEmitter');
    expect(requiredSpecs).toContain('phaser/src/cameras/2d/CameraManager');
    expect(requiredSpecs).toContain('phaser/src/gameobjects/DisplayList');
    expect(requiredSpecs).toContain('phaser/src/gameobjects/GameObjectCreator');
    expect(requiredSpecs).toContain('phaser/src/gameobjects/GameObjectFactory');
    expect(requiredSpecs).toContain('phaser/src/gameobjects/UpdateList');
    expect(requiredSpecs).toContain('phaser/src/scene/ScenePlugin');
    expect(requiredSpecs).toContain('phaser/src/input/InputPlugin');
    expect(requiredSpecs).toContain('phaser/src/gameobjects/image/ImageFactory');

    // Build mode defines must set all 9 CANVAS-only / globalThis constants with 'typeof ' keys
    expect(buildCfg.define?.['global']).toBe('globalThis');
    expect(buildCfg.define?.['typeof CANVAS_RENDERER']).toBe('true');
    expect(buildCfg.define?.['typeof WEBGL_RENDERER']).toBe('false');
    expect(buildCfg.define?.['typeof WEBGL_DEBUG']).toBe('false');
    expect(buildCfg.define?.['typeof EXPERIMENTAL']).toBe('false');
    expect(buildCfg.define?.['typeof PLUGIN_3D']).toBe('false');
    expect(buildCfg.define?.['typeof PLUGIN_CAMERA3D']).toBe('false');
    expect(buildCfg.define?.['typeof PLUGIN_FBINSTANT']).toBe('false');
    expect(buildCfg.define?.['typeof FEATURE_SOUND']).toBe('false');

    // vite.config.ts must resolve tools/release/phaser-slim.cjs via import.meta.url (not hardcoded ./node_modules)
    const viteConfigSrc = fs.readFileSync(path.join(REPO_ROOT, 'vite.config.ts'), 'utf8');
    expect(viteConfigSrc).toMatch(/fileURLToPath\s*\(\s*new URL\s*\(\s*['"]\.\/tools\/release\/phaser-slim\.cjs['"]\s*,\s*import\.meta\.url\s*\)\s*,?\s*\)/);
    expect(viteConfigSrc).not.toContain('./node_modules/phaser/src/phaser-core.js');

    // Rolldown 10-chunk acyclic codeSplitting groups must declare strict bottom-up priorities
    // and cross-platform POSIX/Windows path matchers (keeping src/ui/styles.css in index entry
    // and excluding node_modules paths that happen to contain /src/... segments)
    const output = buildCfg.build?.rolldownOptions?.output;
    const singleOutput = Array.isArray(output) ? output[0] : output;
    const codeSplitting =
      singleOutput && typeof singleOutput.codeSplitting === 'object'
        ? singleOutput.codeSplitting
        : undefined;
    const groups = codeSplitting?.groups ?? [];
    const expectedGroupSpecs: ReadonlyArray<{
      readonly name: string;
      readonly priority: number;
      readonly posixSample: string;
      readonly winSample: string;
      readonly extraMatchedSamples?: readonly string[];
      readonly rejectedSamples?: readonly string[];
    }> = [
      {
        name: 'vendor-phaser',
        priority: 100,
        posixSample: '/repo/node_modules/phaser/src/core/Game.js',
        winSample: 'D:\\repo\\node_modules\\eventemitter3\\index.js',
        extraMatchedSamples: [
          'node_modules/phaser/src/core/Game.js',
          'tools/release/phaser-slim.cjs',
          'tools\\release\\phaser-slim.cjs',
          '/repo/tools/release/phaser-slim.cjs',
          'D:\\repo\\tools\\release\\phaser-slim.cjs',
          '/repo/tools/release/phaser-slim.cjs?commonjs-es-import',
        ],
        rejectedSamples: [
          '/repo/tools/release/build.ts',
          '/repo/node_modules/evil/tools/release/phaser-slim.cjs',
          'node_modules/evil/tools/release/phaser-slim.cjs',
        ],
      },
      {
        name: 'data-codex',
        priority: 90,
        posixSample: '/repo/src/data/species.ts',
        winSample: 'D:\\repo\\src\\data\\relics.ts',
        rejectedSamples: ['/repo/node_modules/some-pkg/src/data/index.js'],
      },
      {
        name: 'sim-core',
        priority: 80,
        posixSample: '/repo/src/sim/index.ts',
        winSample: 'D:\\repo\\src\\sim\\dungeon\\generator.ts',
        rejectedSamples: ['D:\\repo\\node_modules\\some-pkg\\src\\sim\\index.js'],
      },
      {
        name: 'save-meta',
        priority: 70,
        posixSample: '/repo/src/save/storage.ts',
        winSample: 'D:\\repo\\src\\save\\progression.ts',
        rejectedSamples: ['/repo/node_modules/some-pkg/src/save/store.js'],
      },
      {
        name: 'audio-synth',
        priority: 65,
        posixSample: '/repo/src/audio/synth.ts',
        winSample: 'D:\\repo\\src\\audio\\elementSfx.ts',
        rejectedSamples: ['/repo/node_modules/some-pkg/src/audio/index.js'],
      },
      {
        name: 'render-world',
        priority: 60,
        posixSample: '/repo/src/render/tiles.ts',
        winSample: 'D:\\repo\\src\\render\\creatures.ts',
        rejectedSamples: ['/repo/node_modules/some-pkg/src/render/tiles.js'],
      },
      {
        name: 'render-fx',
        priority: 55,
        posixSample: '/repo/src/render/vfx.ts',
        winSample: 'D:\\repo\\src\\render\\bossStage.ts',
        rejectedSamples: ['D:\\repo\\node_modules\\some-pkg\\src\\render\\vfx.js'],
      },
      {
        name: 'ui-adapters',
        priority: 45,
        posixSample: '/repo/src/ui/liveAdapter.ts',
        winSample: 'D:\\repo\\src\\scenes\\sceneHelpers.ts',
        rejectedSamples: ['/repo/node_modules/some-pkg/src/ui/liveAdapter.js'],
      },
      {
        name: 'ui-hud',
        priority: 40,
        posixSample: '/repo/src/ui/hud.ts',
        winSample: 'D:\\repo\\src\\ui\\codexModal.ts',
        extraMatchedSamples: [
          '/repo/src/ui/hud.ts?commonjs-es-import',
          'D:\\repo\\src\\ui\\hud.ts?raw',
        ],
        rejectedSamples: [
          '/repo/src/ui/styles.css',
          'C:\\repo\\src\\ui\\styles.css',
          '/repo/src/ui/styles.css?direct',
          '/repo/node_modules/some-pkg/src/ui/hud.js',
        ],
      },
      {
        name: 'scenes-explore',
        priority: 20,
        posixSample: '/repo/src/scenes/ExploreScene.ts',
        winSample: 'D:\\repo\\src\\scenes\\ExploreScene.ts',
        rejectedSamples: [
          '/repo/src/scenes/index.ts',
          'D:\\repo\\src\\scenes\\index.ts',
          '/repo/node_modules/some-pkg/src/scenes/ExploreScene.js',
        ],
      },
    ];

    expect(groups.map((g) => (typeof g.name === 'string' ? g.name : ''))).toEqual(
      expectedGroupSpecs.map((s) => s.name),
    );
    expect(groups.map((g) => g.priority)).toEqual(expectedGroupSpecs.map((s) => s.priority));

    for (let idx = 0; idx < expectedGroupSpecs.length; idx += 1) {
      const spec = expectedGroupSpecs[idx];
      const group = groups[idx];
      expect(spec).toBeDefined();
      expect(group?.test instanceof RegExp).toBe(true);
      if (spec && group?.test instanceof RegExp) {
        expect(group.test.test(spec.posixSample), `${spec.name} should match ${spec.posixSample}`).toBe(
          true,
        );
        expect(group.test.test(spec.winSample), `${spec.name} should match ${spec.winSample}`).toBe(
          true,
        );
        for (const extra of spec.extraMatchedSamples ?? []) {
          expect(group.test.test(extra), `${spec.name} should match ${extra}`).toBe(true);
        }
        for (const rejected of spec.rejectedSamples ?? []) {
          expect(group.test.test(rejected), `${spec.name} must NOT match ${rejected}`).toBe(false);
        }
      }
    }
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
    expect(packageLock.name).toBe(packageJson.name);
    expect(packageLock.version).toBe(packageJson.version);
    expect(rootEntry?.name).toBe(packageJson.name);
    expect(rootEntry?.version).toBe(packageJson.version);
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
      'build:release',
      'verify:release',
      'pack:release',
      'diff:release',
      'smoke:preview',
      'release:cut',
      'verify:receipt',
      'bundle:release',
      'doctor:release',
      'inspect:release',
      'analyze:release',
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

    expect(packageJson.scripts['build:release']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['build:release']).toContain('tools/release/build.ts');
    expect(packageJson.scripts['verify:release']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['verify:release']).toContain('tools/release/preflight.ts');
    expect(packageJson.scripts['pack:release']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['pack:release']).toContain('tools/release/pack.ts');
    expect(packageJson.scripts['diff:release']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['diff:release']).toContain('tools/release/diff.ts');
    expect(packageJson.scripts['smoke:preview']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['smoke:preview']).toContain('tools/release/preview-smoke.ts');
    expect(packageJson.scripts['release:cut']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['release:cut']).toContain('tools/release/cut.ts');
    expect(packageJson.scripts['verify:receipt']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['verify:receipt']).toContain('tools/release/verify-receipt.ts');
    expect(packageJson.scripts['bundle:release']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['bundle:release']).toContain('tools/release/bundle.ts');
    expect(packageJson.scripts['doctor:release']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['doctor:release']).toContain('tools/release/doctor.ts');
    expect(packageJson.scripts['inspect:release']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['inspect:release']).toContain('tools/release/inspect.ts');
    expect(packageJson.scripts['analyze:release']).toContain('tools/balance/ts-loader.mjs');
    expect(packageJson.scripts['analyze:release']).toContain('tools/release/analyze.ts');
    expect(packageJson.scripts['test']).toContain('--maxWorkers=2');
    expect(packageJson.scripts['test:watch']).toContain('--maxWorkers=2');
    expect(packageJson.scripts['parity:strict']).toContain('--strict');
    expect(packageJson.scripts['validate:data']).toContain('tools/balance/validate.ts');
  });
});

function createWarningCapturingLogger(warningsOut: string[]): Logger {
  const base = createLogger('warn', { allowClearScreen: false });
  return {
    ...base,
    info() {
      // Silence info banners during automated test runs while keeping warnings captured.
    },
    warn(msg) {
      warningsOut.push(msg);
    },
    warnOnce(msg) {
      warningsOut.push(msg);
    },
  };
}

describe('Programmatic clean Vite production build', () => {
  it('emits relative ./assets/ references, manifest.json, and third-party license.md with zero Vite or Rolldown warnings', async () => {
    const tmpOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightcodex-r1-build-'));

    try {
      const buildWarnings: string[] = [];
      await viteBuild({
        root: REPO_ROOT,
        configFile: path.resolve(REPO_ROOT, 'vite.config.ts'),
        customLogger: createWarningCapturingLogger(buildWarnings),
        build: {
          outDir: tmpOutDir,
          emptyOutDir: false,
          reportCompressedSize: false,
          rolldownOptions: {
            onwarn(warning) {
              const code = typeof warning.code === 'string' ? `${warning.code}: ` : '';
              buildWarnings.push(`${code}${warning.message}`);
            },
          },
        },
      });
      expect(buildWarnings, `Unexpected Vite/Rolldown build warning(s):\n${buildWarnings.join('\n')}`).toEqual([]);

      const verification = verifyBuildOutput(tmpOutDir);
      expect(verification.ok, verification.errors.join('\n')).toBe(true);
      expect(verification.errors).toEqual([]);
      expect(verification.scripts.length).toBeGreaterThanOrEqual(1);
      expect(verification.stylesheets.length).toBeGreaterThanOrEqual(1);

      const emittedJsFiles = fs
        .readdirSync(path.join(tmpOutDir, 'assets'))
        .filter((name) => name.endsWith('.js'));
      const expectedChunkPrefixes = [
        'index-',
        'vendor-phaser-',
        'data-codex-',
        'sim-core-',
        'save-meta-',
        'audio-synth-',
        'render-world-',
        'render-fx-',
        'ui-adapters-',
        'ui-hud-',
        'scenes-explore-',
      ];
      for (const prefix of expectedChunkPrefixes) {
        expect(
          emittedJsFiles.some((name) => name.startsWith(prefix)),
          `Missing expected split JS chunk with prefix "${prefix}" in [${emittedJsFiles.join(', ')}]`,
        ).toBe(true);
      }

      // Every emitted JS chunk must stay within chunkSizeWarningLimit (550 kB decimal = 550,000 B),
      // vendor-phaser must stay within tightened phaser-slim ceiling (<= 420,000 B raw),
      // and none may contain stripped Phaser WebGL / Sound / FBInstant / Loader / Tweens / Gamepad / Keyboard / DataManager subsystems
      for (const jsFile of emittedJsFiles) {
        const fullJsPath = path.join(tmpOutDir, 'assets', jsFile);
        const jsSize = fs.lstatSync(fullJsPath).size;
        expect(
          jsSize,
          `Chunk "${jsFile}" exceeded 550 kB warning limit (${jsSize} bytes)`,
        ).toBeLessThanOrEqual(550_000);
        if (jsFile.startsWith('vendor-phaser-')) {
          expect(
            jsSize,
            `Slim vendor-phaser chunk "${jsFile}" exceeded 420 kB ceiling (${jsSize} bytes)`,
          ).toBeLessThanOrEqual(420_000);
        }
        const jsCode = fs.readFileSync(fullJsPath, 'utf8');
        expect(
          jsCode,
          `Chunk "${jsFile}" unexpectedly retained stripped Phaser subsystem`,
        ).not.toMatch(
          /WebGLRenderer|WebAudioSoundManager|FacebookInstantGamesPlugin|GamepadPlugin|KeyboardPlugin|LoaderPlugin|getTweensOf|delayedCall|requestVideoFrameCallback/,
        );
        expect(
          jsCode,
          `Chunk "${jsFile}" unexpectedly retained stripped Phaser PluginCache.register call`,
        ).not.toMatch(
          /\.register\(['"`](?:TweenManager|DataManagerPlugin|Loader|Clock|LightsPlugin|KeyboardPlugin|GamepadPlugin)['"`]/,
        );
      }

      for (const assetRef of [...verification.scripts, ...verification.stylesheets]) {
        expect(assetRef.startsWith('./assets/')).toBe(true);
        assertFileExistsAndNonEmpty(tmpOutDir, assetRef);
      }

      const manifestPath = path.join(tmpOutDir, '.vite', 'manifest.json');
      expect(fs.existsSync(manifestPath)).toBe(true);
      const manifest = readJsonFile<Record<string, ViteManifestEntry>>(manifestPath);

      // Verify emitted chunk import graph (static + dynamic) is strictly acyclic and has 0 dangling refs
      const graphAudit = auditManifestImportGraph(manifest);
      expect(graphAudit.danglingRefs).toEqual([]);
      expect(graphAudit.cycles).toEqual([]);

      // Verify EVERY manifest entry's emitted file and CSS files exist and are non-empty on disk
      for (const [entryKey, entry] of Object.entries(manifest)) {
        expect(typeof entry.file, `manifest["${entryKey}"].file must be string`).toBe('string');
        expect(entry.file.length, `manifest["${entryKey}"].file must be non-empty`).toBeGreaterThan(0);
        assertFileExistsAndNonEmpty(tmpOutDir, entry.file);
        for (const cssFile of entry.css ?? []) {
          assertFileExistsAndNonEmpty(tmpOutDir, cssFile);
        }
      }

      const htmlEntry = manifest['index.html'];
      expect(htmlEntry).toBeDefined();
      expect(htmlEntry?.isEntry).toBe(true);
      expect(typeof htmlEntry?.file).toBe('string');
      expect((htmlEntry?.file ?? '').length).toBeGreaterThan(0);
      assertFileExistsAndNonEmpty(tmpOutDir, htmlEntry?.file ?? '');

      const cssEntries = htmlEntry?.css ?? [];
      expect(cssEntries.length).toBeGreaterThanOrEqual(1);
      expect(cssEntries.some((f) => /^assets\/index-.*\.css$/.test(f))).toBe(true);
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

  it('captures Vite-level logger.warn messages via customLogger rather than dropping them under silent logLevel (Core Audit P1 #3)', async () => {
    const tmpFixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nightcodex-vite-warn-'));
    try {
      fs.writeFileSync(
        path.join(tmpFixture, 'index.html'),
        '<!doctype html><html><body><script type="module" src="/main.js"></script></body></html>\n',
        'utf8',
      );
      fs.writeFileSync(path.join(tmpFixture, 'main.js'), 'console.log("ok");\n', 'utf8');

      const capturedWarnings: string[] = [];
      await viteBuild({
        root: tmpFixture,
        configFile: false,
        customLogger: createWarningCapturingLogger(capturedWarnings),
        plugins: [
          {
            name: 'emit-synthetic-vite-warning',
            configResolved(resolved) {
              resolved.logger.warn('synthetic-vite-warning-token');
            },
          },
        ],
        build: {
          outDir: path.join(tmpFixture, 'dist'),
          emptyOutDir: true,
          reportCompressedSize: false,
        },
      });
      expect(capturedWarnings.some((w) => w.includes('synthetic-vite-warning-token'))).toBe(true);
    } finally {
      fs.rmSync(tmpFixture, { recursive: true, force: true });
    }
  });
});
