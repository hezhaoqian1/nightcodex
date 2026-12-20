import fs from 'node:fs';
import path from 'node:path';
import { build, createLogger, type Rolldown, type UserConfig } from 'vite';
import { describe, expect, it } from 'vitest';
import viteConfig, { NIGHTCODEX_CODE_SPLITTING_GROUPS } from '../vite.config';

const RESOLVED_CONFIG = viteConfig as UserConfig;

interface EmittedChunkInfo {
  readonly fileName: string;
  readonly name: string;
  readonly isEntry: boolean;
  readonly byteLength: number;
  readonly imports: readonly string[];
  readonly moduleIds: readonly string[];
}

function findChunkCycles(chunks: readonly EmittedChunkInfo[]): string[] {
  const adjacency = new Map<string, readonly string[]>();
  for (const chunk of chunks) {
    adjacency.set(chunk.fileName, chunk.imports);
  }

  const visited = new Set<string>();
  const onStack = new Set<string>();
  const pathStack: string[] = [];
  const cycles: string[] = [];

  const dfs = (node: string): void => {
    visited.add(node);
    onStack.add(node);
    pathStack.push(node);
    for (const dep of adjacency.get(node) ?? []) {
      if (onStack.has(dep)) {
        const startIdx = pathStack.indexOf(dep);
        cycles.push([...pathStack.slice(startIdx), dep].join(' -> '));
      } else if (!visited.has(dep)) {
        dfs(dep);
      }
    }
    onStack.delete(node);
    pathStack.pop();
  };

  for (const chunk of chunks) {
    if (!visited.has(chunk.fileName)) {
      dfs(chunk.fileName);
    }
  }
  return cycles;
}

describe('R5-A: Vite 8 / Rolldown bundle splitting & cold-load configuration', () => {
  it('preserves hard server/preview port 16780 redlines untouched', () => {
    expect(RESOLVED_CONFIG.server).toEqual({
      host: '127.0.0.1',
      port: 16780,
      strictPort: true,
    });
    expect(RESOLVED_CONFIG.preview).toEqual({
      host: '127.0.0.1',
      port: 16780,
      strictPort: true,
    });
  });

  it('uses native Vite 8 build.rolldownOptions.output.codeSplitting with acyclic non-recursive groups', () => {
    const buildConfig = RESOLVED_CONFIG.build;
    expect(buildConfig).toBeDefined();
    expect(buildConfig?.rollupOptions).toBeUndefined();

    const rolldownOutput = buildConfig?.rolldownOptions?.output;
    expect(rolldownOutput).toBeDefined();
    expect(Array.isArray(rolldownOutput)).toBe(false);

    const outputObj = rolldownOutput as Rolldown.OutputOptions;
    expect(outputObj.manualChunks).toBeUndefined();
    expect(outputObj.advancedChunks).toBeUndefined();

    const codeSplitting = outputObj.codeSplitting;
    expect(codeSplitting).toBeDefined();
    expect(typeof codeSplitting).toBe('object');

    const csObj = codeSplitting as Exclude<Rolldown.OutputOptions['codeSplitting'], boolean | undefined>;
    expect(csObj.includeDependenciesRecursively).toBe(false);
    expect(csObj.groups).toBe(NIGHTCODEX_CODE_SPLITTING_GROUPS);

    const groupNames = NIGHTCODEX_CODE_SPLITTING_GROUPS.map((g) =>
      typeof g.name === 'string' ? g.name : g.debugName,
    );
    expect(groupNames).toEqual([
      'vendor-phaser',
      'vendor-deps',
      'game-data',
      'sim-dungeon',
      'sim-core',
      'audio-synth',
      'save-layer',
      'render-tiles',
      'render-stage',
      'render-fx',
      'ui-adapter',
      'scene-helpers',
      'ui-core',
      'ui-modals',
    ]);

    for (const group of NIGHTCODEX_CODE_SPLITTING_GROUPS) {
      if (typeof group.name === 'function') {
        expect(typeof group.debugName).toBe('string');
        expect((group.debugName ?? '').length).toBeGreaterThan(0);
      }
    }
  });

  it('keeps ui-modals group forward-compatible with R5-B dynamic/transitive lazy modals and Windows paths', () => {
    const modalGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS.find((g) => g.debugName === 'ui-modals');
    expect(modalGroup).toBeDefined();
    if (modalGroup === undefined || typeof modalGroup.name !== 'function') {
      throw new Error('Expected ui-modals codeSplitting group to expose a name() function');
    }

    // $initial tag prevents transitive helpers imported only by dynamic modals from leaking into eager ui-modals
    expect(modalGroup.tags).toEqual(['$initial']);

    const resolveName = modalGroup.name;
    const makeCtx = (
      importers: readonly string[],
      dynamicImporters: readonly string[],
    ): Rolldown.ChunkingContext => ({
      getModuleInfo: () =>
        ({
          importers,
          dynamicImporters,
        }) as unknown as Rolldown.ModuleInfo,
    });
    const makeNullCtx = (): Rolldown.ChunkingContext => ({
      getModuleInfo: () => null,
    });
    const makeUndefinedCtx = (): Rolldown.ChunkingContext => ({
      getModuleInfo: () => undefined as unknown as Rolldown.ModuleInfo | null,
    });

    // Statically imported modal stays in ui-modals (POSIX & Windows paths)
    expect(
      resolveName(
        'D:/repo/src/ui/codexModal.ts',
        makeCtx(['D:/repo/src/scenes/ExploreScene.ts'], []),
      ),
    ).toBe('ui-modals');
    expect(
      resolveName(
        'D:\\repo\\src\\ui\\codexModal.ts',
        makeCtx(['D:\\repo\\src\\scenes\\ExploreScene.ts'], []),
      ),
    ).toBe('ui-modals');

    // Mixed static + dynamic importers remain in eager ui-modals
    expect(
      resolveName(
        'D:/repo/src/ui/codexModal.ts',
        makeCtx(['D:/repo/src/scenes/ExploreScene.ts'], ['D:/repo/src/scenes/ExploreScene.ts']),
      ),
    ).toBe('ui-modals');

    // Dynamically-only imported modal (R5-B) returns null so Rolldown emits an on-demand async chunk
    expect(
      resolveName(
        'D:/repo/src/ui/codexModal.ts',
        makeCtx([], ['D:/repo/src/scenes/ExploreScene.ts']),
      ),
    ).toBeNull();
    expect(
      resolveName(
        'D:\\repo\\src\\ui\\codexModal.ts',
        makeCtx([], ['D:\\repo\\src\\scenes\\ExploreScene.ts']),
      ),
    ).toBeNull();

    // Null / undefined ModuleInfo fallbacks safely return 'ui-modals' without throwing
    expect(resolveName('D:/repo/src/ui/codexModal.ts', makeNullCtx())).toBe('ui-modals');
    expect(resolveName('D:\\repo\\src\\ui\\codexModal.ts', makeUndefinedCtx())).toBe('ui-modals');

    // CSS assets and non-ui modules never match ui-modals
    expect(
      resolveName(
        'D:/repo/src/ui/styles.css',
        makeCtx(['D:/repo/src/scenes/index.ts'], []),
      ),
    ).toBeNull();
    expect(
      resolveName(
        'D:/repo/src/scenes/ExploreScene.ts',
        makeCtx(['D:/repo/src/scenes/index.ts'], []),
      ),
    ).toBeNull();

    // Verify Windows backslash path matching across key static chunk group RegExps
    const findGroupTest = (groupName: string): RegExp => {
      const group = NIGHTCODEX_CODE_SPLITTING_GROUPS.find(
        (g) => (typeof g.name === 'string' ? g.name : g.debugName) === groupName,
      );
      if (group === undefined || !(group.test instanceof RegExp)) {
        throw new Error(`Expected RegExp test for group "${groupName}"`);
      }
      return group.test;
    };

    expect(findGroupTest('vendor-phaser').test('D:\\repo\\node_modules\\phaser\\dist\\phaser.js')).toBe(true);
    expect(findGroupTest('sim-dungeon').test('D:/repo/src/sim/dungeon/generator.ts')).toBe(true);
    expect(findGroupTest('sim-dungeon').test('D:\\repo\\src\\sim\\dungeon\\generator.ts')).toBe(true);
    expect(findGroupTest('sim-dungeon').test('D:/repo/src/sim/index.ts')).toBe(false);
    expect(findGroupTest('render-tiles').test('D:/repo/src/render/tiles.ts')).toBe(true);
    expect(findGroupTest('render-tiles').test('D:\\repo\\src\\render\\tiles.ts')).toBe(true);
    expect(findGroupTest('render-tiles').test('D:/repo/src/render/palette.ts')).toBe(false);
    expect(findGroupTest('render-stage').test('D:\\repo\\src\\render\\palette.ts')).toBe(true);
    expect(findGroupTest('scene-helpers').test('D:/repo/src/scenes/sceneHelpers.ts')).toBe(true);
    expect(findGroupTest('scene-helpers').test('D:\\repo\\src\\scenes\\sceneHelpers.ts')).toBe(true);
    expect(findGroupTest('scene-helpers').test('D:\\repo\\src\\scenes\\exploreSceneHelpers.ts')).toBe(true);
    expect(findGroupTest('scene-helpers').test('D:/repo/src/scenes/ExploreScene.ts')).toBe(false);
    expect(findGroupTest('ui-core').test('D:\\repo\\src\\ui\\hud.ts')).toBe(true);
    expect(findGroupTest('ui-core').test('D:\\repo\\src\\scenes\\sceneHelpers.ts')).toBe(false);
    expect(findGroupTest('ui-modals').test('D:\\repo\\src\\ui\\codexModal.ts')).toBe(true);
  });

  it('produces zero warnings, strict DAG chunks, <500 kB first-party chunks, isolated vendor-phaser, and modulepreload links', async () => {
    const warnings: string[] = [];
    const customLogger = createLogger('warn', { allowClearScreen: false });
    customLogger.warn = (msg) => {
      warnings.push(msg);
    };
    customLogger.warnOnce = (msg) => {
      warnings.push(msg);
    };

    const rawResult = await build({
      configFile: path.resolve(process.cwd(), 'vite.config.ts'),
      customLogger,
      build: {
        write: false,
        reportCompressedSize: false,
        rolldownOptions: {
          onwarn(warning) {
            warnings.push(warning.message);
          },
        },
      },
    });

    const bundleOutput = Array.isArray(rawResult) ? rawResult[0] : rawResult;
    expect(bundleOutput).toBeDefined();
    expect('output' in bundleOutput!).toBe(true);

    const outputs = (bundleOutput as Rolldown.RolldownOutput).output;
    const chunks: EmittedChunkInfo[] = [];
    let htmlSource = '';
    let cssAssetCount = 0;

    for (const item of outputs) {
      if (item.type === 'chunk') {
        chunks.push({
          fileName: item.fileName,
          name: item.name,
          isEntry: item.isEntry,
          byteLength: Buffer.byteLength(item.code, 'utf8'),
          imports: item.imports,
          moduleIds: Object.keys(item.modules),
        });
      } else if (item.fileName === 'index.html' && typeof item.source === 'string') {
        htmlSource = item.source;
      } else if (item.fileName.endsWith('.css')) {
        cssAssetCount += 1;
      }
    }

    // 1. Zero build warnings (no chunk-size warnings, no deprecation notices, no circular warnings)
    expect(warnings).toEqual([]);
    expect(cssAssetCount).toBe(1);

    // 2. All semantic chunks exist
    const byName = new Map(chunks.map((c) => [c.name, c]));
    for (const expectedName of [
      'index',
      'vendor-phaser',
      'game-data',
      'sim-dungeon',
      'sim-core',
      'audio-synth',
      'save-layer',
      'render-tiles',
      'render-stage',
      'render-fx',
      'ui-adapter',
      'scene-helpers',
      'ui-core',
      'ui-modals',
    ]) {
      expect(byName.has(expectedName), `Missing expected chunk "${expectedName}"`).toBe(true);
    }

    // 3. vendor-phaser isolates third-party Phaser with zero first-party src/ modules and stays within budget
    const phaserChunk = byName.get('vendor-phaser')!;
    expect(phaserChunk.moduleIds.some((id) => /[\\/]node_modules[\\/]phaser[\\/]/.test(id))).toBe(true);
    expect(phaserChunk.moduleIds.some((id) => /[\\/]src[\\/]/.test(id))).toBe(false);
    expect(phaserChunk.byteLength).toBeLessThan(1_250_000);

    // 4. Entry chunk shrunk drastically (<450 kB) and EVERY first-party chunk stays strictly <500 kB
    const entryChunk = byName.get('index')!;
    expect(entryChunk.isEntry).toBe(true);
    expect(entryChunk.byteLength).toBeLessThan(450_000);

    for (const chunk of chunks) {
      if (chunk.name === 'vendor-phaser') {
        continue;
      }
      expect(
        chunk.byteLength,
        `First-party chunk "${chunk.name}" exceeded 500 kB budget (${(chunk.byteLength / 1000).toFixed(2)} kB)`,
      ).toBeLessThan(500_000);
    }

    // 5. Strict DAG: zero circular chunk imports & zero dangling import targets
    const emittedFileSet = new Set(chunks.map((c) => c.fileName));
    for (const chunk of chunks) {
      for (const importedFile of chunk.imports) {
        expect(emittedFileSet.has(importedFile), `Missing imported chunk "${importedFile}"`).toBe(true);
      }
    }
    expect(findChunkCycles(chunks)).toEqual([]);

    // 6. index.html preloads all static chunks in parallel alongside entry module script
    const assetPrefix =
      typeof viteConfig.base === 'string' && viteConfig.base.length > 0 ? viteConfig.base : '/';
    expect(htmlSource).toContain(`src="${assetPrefix}${entryChunk.fileName}"`);
    for (const chunk of chunks) {
      if (chunk.isEntry) {
        continue;
      }
      expect(
        htmlSource,
        `index.html missing modulepreload for static chunk "${chunk.fileName}"`,
      ).toContain(`href="${assetPrefix}${chunk.fileName}"`);
    }
  }, 30_000);

  it('keeps src/main.ts thin with zero static previewAdapter import and intact HMR disposal', () => {
    const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/main.ts'), 'utf8');
    expect(mainSrc).not.toContain('previewAdapter');
    expect(mainSrc).toMatch(/const\s+\w+\s*=\s*mountNightcodexApp\s*\(/);
    expect(mainSrc).toContain('import.meta.hot');
    expect(mainSrc).toContain('.dispose(');
    expect(mainSrc).toMatch(/\.destroy\s*\(\s*\)/);
  });
});
