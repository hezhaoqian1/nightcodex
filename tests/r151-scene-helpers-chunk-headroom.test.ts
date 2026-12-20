import path from 'node:path';
import { build, createLogger, type Rolldown } from 'vite';
import { describe, expect, it } from 'vitest';
import { NIGHTCODEX_CODE_SPLITTING_GROUPS } from '../vite.config';

interface EmittedChunk {
  readonly fileName: string;
  readonly name: string;
  readonly isEntry: boolean;
  readonly byteLength: number;
  readonly imports: readonly string[];
  readonly moduleIds: readonly string[];
}

function findChunkCycles(chunks: readonly EmittedChunk[]): string[] {
  const adjacency = new Map<string, readonly string[]>();
  for (const chunk of chunks) {
    adjacency.set(chunk.fileName, chunk.imports);
  }

  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[] = [];

  const dfs = (node: string): void => {
    visited.add(node);
    onStack.add(node);
    stack.push(node);
    for (const dep of adjacency.get(node) ?? []) {
      if (onStack.has(dep)) {
        const idx = stack.indexOf(dep);
        cycles.push([...stack.slice(idx), dep].join(' -> '));
      } else if (!visited.has(dep)) {
        dfs(dep);
      }
    }
    onStack.delete(node);
    stack.pop();
  };

  for (const chunk of chunks) {
    if (!visited.has(chunk.fileName)) {
      dfs(chunk.fileName);
    }
  }
  return cycles;
}

describe('R151: scene-helpers chunk split & ui-core headroom', () => {
  it('defines scene-helpers with higher priority than ui-core and ui-modals and matches POSIX + Windows paths strictly', () => {
    const getGroupName = (group: (typeof NIGHTCODEX_CODE_SPLITTING_GROUPS)[number]): string | undefined =>
      typeof group.name === 'string' ? group.name : group.debugName;

    const uiAdapterIdx = NIGHTCODEX_CODE_SPLITTING_GROUPS.findIndex(
      (g) => getGroupName(g) === 'ui-adapter',
    );
    const sceneHelpersIdx = NIGHTCODEX_CODE_SPLITTING_GROUPS.findIndex(
      (g) => getGroupName(g) === 'scene-helpers',
    );
    const uiCoreIdx = NIGHTCODEX_CODE_SPLITTING_GROUPS.findIndex(
      (g) => getGroupName(g) === 'ui-core',
    );
    const uiModalsIdx = NIGHTCODEX_CODE_SPLITTING_GROUPS.findIndex(
      (g) => getGroupName(g) === 'ui-modals',
    );

    expect(uiAdapterIdx, 'NIGHTCODEX_CODE_SPLITTING_GROUPS must define "ui-adapter"').toBeGreaterThanOrEqual(0);
    expect(sceneHelpersIdx, 'NIGHTCODEX_CODE_SPLITTING_GROUPS must define "scene-helpers"').toBeGreaterThanOrEqual(0);
    expect(uiCoreIdx, 'NIGHTCODEX_CODE_SPLITTING_GROUPS must define "ui-core"').toBeGreaterThanOrEqual(0);
    expect(uiModalsIdx, 'NIGHTCODEX_CODE_SPLITTING_GROUPS must define "ui-modals"').toBeGreaterThanOrEqual(0);

    expect(sceneHelpersIdx).toBeLessThan(uiCoreIdx);
    expect(uiCoreIdx).toBeLessThan(uiModalsIdx);

    const uiAdapterGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS[uiAdapterIdx]!;
    const sceneHelpersGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS[sceneHelpersIdx]!;
    const uiCoreGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS[uiCoreIdx]!;
    const uiModalsGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS[uiModalsIdx]!;

    expect(uiAdapterGroup.priority ?? 0).toBeGreaterThan(uiCoreGroup.priority ?? 0);
    expect(sceneHelpersGroup.priority ?? 0).toBeGreaterThan(uiCoreGroup.priority ?? 0);
    expect(uiCoreGroup.priority ?? 0).toBeGreaterThan(uiModalsGroup.priority ?? 0);

    expect(sceneHelpersGroup.test).toBeInstanceOf(RegExp);
    expect(uiCoreGroup.test).toBeInstanceOf(RegExp);

    const sceneHelpersRe = sceneHelpersGroup.test as RegExp;
    const uiCoreRe = uiCoreGroup.test as RegExp;

    // Scene helper modules match scene-helpers and NOT ui-core across POSIX & Windows paths
    for (const relPath of [
      'src/scenes/sceneHelpers.ts',
      'src/scenes/eliteTrialAndSynergyOverlay.ts',
      'src/scenes/exploreSceneHelpers.ts',
    ]) {
      const posixPath = `D:/repo/${relPath}`;
      const winPath = `D:\\repo\\${relPath.replace(/\//g, '\\')}`;
      expect(sceneHelpersRe.test(posixPath), `POSIX path should match scene-helpers: ${relPath}`).toBe(true);
      expect(sceneHelpersRe.test(winPath), `Windows path should match scene-helpers: ${relPath}`).toBe(true);
      expect(uiCoreRe.test(posixPath), `POSIX path must not match ui-core: ${relPath}`).toBe(false);
      expect(uiCoreRe.test(winPath), `Windows path must not match ui-core: ${relPath}`).toBe(false);
    }

    // src/ui/hud.ts matches ui-core and NOT scene-helpers across POSIX & Windows paths
    expect(uiCoreRe.test('D:/repo/src/ui/hud.ts')).toBe(true);
    expect(uiCoreRe.test('D:\\repo\\src\\ui\\hud.ts')).toBe(true);
    expect(sceneHelpersRe.test('D:/repo/src/ui/hud.ts')).toBe(false);
    expect(sceneHelpersRe.test('D:\\repo\\src\\ui\\hud.ts')).toBe(false);

    // Entry scene, modals, adapters, and lookalike filenames match NEITHER scene-helpers NOR ui-core
    for (const relPath of [
      'src/scenes/ExploreScene.ts',
      'src/scenes/index.ts',
      'src/scenes/sceneHelpersExtra.ts',
      'src/ui/codexModal.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/hudExtra.ts',
    ]) {
      const posixPath = `D:/repo/${relPath}`;
      const winPath = `D:\\repo\\${relPath.replace(/\//g, '\\')}`;
      expect(sceneHelpersRe.test(posixPath), `POSIX path must not match scene-helpers: ${relPath}`).toBe(false);
      expect(sceneHelpersRe.test(winPath), `Windows path must not match scene-helpers: ${relPath}`).toBe(false);
      expect(uiCoreRe.test(posixPath), `POSIX path must not match ui-core: ${relPath}`).toBe(false);
      expect(uiCoreRe.test(winPath), `Windows path must not match ui-core: ${relPath}`).toBe(false);
    }
  });

  it('emits isolated scene-helpers and slimmer ui-core (<300 kB each), zero warnings, strict DAG, and preserves all headroom caps', async () => {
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
    const chunks: EmittedChunk[] = [];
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
      }
    }

    // 1. Zero build warnings & strictly acyclic chunk DAG (3-color DFS + no dangling imports)
    expect(warnings).toEqual([]);
    const byFileName = new Map(chunks.map((c) => [c.fileName, c]));
    for (const chunk of chunks) {
      for (const importedFile of chunk.imports) {
        expect(byFileName.has(importedFile), `Missing imported chunk "${importedFile}"`).toBe(true);
      }
    }
    expect(findChunkCycles(chunks)).toEqual([]);

    // 2. Required chunks are emitted
    const byName = new Map(chunks.map((c) => [c.name, c]));
    const sceneHelpersChunk = byName.get('scene-helpers');
    const uiCoreChunk = byName.get('ui-core');
    const uiModalsChunk = byName.get('ui-modals');
    const renderTilesChunk = byName.get('render-tiles');
    const renderStageChunk = byName.get('render-stage');
    const simDungeonChunk = byName.get('sim-dungeon');
    const simCoreChunk = byName.get('sim-core');
    const indexChunk = byName.get('index');

    expect(sceneHelpersChunk, 'Expected emitted chunk "scene-helpers"').toBeDefined();
    expect(uiCoreChunk, 'Expected emitted chunk "ui-core"').toBeDefined();
    expect(uiModalsChunk, 'Expected emitted chunk "ui-modals"').toBeDefined();
    expect(renderTilesChunk, 'Expected emitted chunk "render-tiles"').toBeDefined();
    expect(renderStageChunk, 'Expected emitted chunk "render-stage"').toBeDefined();
    expect(simDungeonChunk, 'Expected emitted chunk "sim-dungeon"').toBeDefined();
    expect(simCoreChunk, 'Expected emitted chunk "sim-core"').toBeDefined();
    expect(indexChunk, 'Expected emitted chunk "index"').toBeDefined();

    // 3. Clean module isolation between scene-helpers, ui-core, and index
    expect(
      sceneHelpersChunk!.moduleIds.some((id) => /[\\/]src[\\/]scenes[\\/]sceneHelpers\.ts$/.test(id)),
      'scene-helpers must contain src/scenes/sceneHelpers.ts',
    ).toBe(true);
    expect(
      sceneHelpersChunk!.moduleIds.some((id) => /[\\/]src[\\/]scenes[\\/]exploreSceneHelpers\.ts$/.test(id)),
      'scene-helpers must contain src/scenes/exploreSceneHelpers.ts',
    ).toBe(true);
    expect(
      sceneHelpersChunk!.moduleIds.some((id) => /[\\/]src[\\/]ui[\\/]hud\.ts$/.test(id)),
      'scene-helpers must not absorb src/ui/hud.ts',
    ).toBe(false);

    expect(
      uiCoreChunk!.moduleIds.some((id) => /[\\/]src[\\/]ui[\\/]hud\.ts$/.test(id)),
      'ui-core must retain src/ui/hud.ts',
    ).toBe(true);
    expect(
      uiCoreChunk!.moduleIds.some((id) => /[\\/]src[\\/]scenes[\\/]/.test(id)),
      'ui-core must not retain any src/scenes/* modules',
    ).toBe(false);

    expect(
      indexChunk!.moduleIds.some((id) =>
        /[\\/]src[\\/](ui[\\/]hud|scenes[\\/](sceneHelpers|exploreSceneHelpers))\.ts$/.test(id),
      ),
      'index entry chunk must not absorb hud or scene helper modules',
    ).toBe(false);

    // 4. Acyclic DAG import edges: ui-core & scene-helpers are strictly independent siblings
    const resolveNonRuntimeImports = (chunk: EmittedChunk): string[] =>
      chunk.imports
        .map((fileName) => byFileName.get(fileName)?.name ?? fileName)
        .filter((name) => !/rolldown[-_]?runtime/i.test(name))
        .sort();

    const uiCoreImports = resolveNonRuntimeImports(uiCoreChunk!);
    expect(
      uiCoreImports,
      `ui-core must import ONLY game-data and render-stage, got: ${uiCoreImports.join(', ')}`,
    ).toEqual(['game-data', 'render-stage']);

    const sceneHelpersImports = resolveNonRuntimeImports(sceneHelpersChunk!);
    expect(
      sceneHelpersImports,
      `scene-helpers must import ONLY lower-layer chunks (never ui-core/ui-modals/index), got: ${sceneHelpersImports.join(', ')}`,
    ).toEqual(['game-data', 'render-fx', 'render-stage', 'save-layer', 'ui-adapter']);

    const uiModalsImports = resolveNonRuntimeImports(uiModalsChunk!);
    expect(uiModalsImports).toContain('scene-helpers');
    expect(uiModalsImports).not.toContain('ui-core');
    expect(uiModalsImports).not.toContain('index');

    // 5. Headroom budgets: BOTH ui-core and scene-helpers strictly < 300 kB (200+ kB headroom under 500 kB)
    expect(
      uiCoreChunk!.byteLength,
      `ui-core exceeded 300 kB budget (${(uiCoreChunk!.byteLength / 1000).toFixed(2)} kB)`,
    ).toBeLessThan(300_000);
    expect(
      sceneHelpersChunk!.byteLength,
      `scene-helpers exceeded 300 kB budget (${(sceneHelpersChunk!.byteLength / 1000).toFixed(2)} kB)`,
    ).toBeLessThan(300_000);

    // Preserve R123 / R148 / R149 + global 500 kB first-party budgets
    expect(renderTilesChunk!.byteLength).toBeLessThan(350_000);
    expect(renderStageChunk!.byteLength).toBeLessThan(350_000);
    expect(simDungeonChunk!.byteLength).toBeLessThan(350_000);
    expect(simCoreChunk!.byteLength).toBeLessThan(350_000);
    expect(indexChunk!.byteLength).toBeLessThan(430_000);

    for (const chunk of chunks) {
      if (chunk.name === 'vendor-phaser') {
        continue;
      }
      expect(
        chunk.byteLength,
        `First-party chunk "${chunk.name}" exceeded 500 kB budget (${(chunk.byteLength / 1000).toFixed(2)} kB)`,
      ).toBeLessThan(500_000);
    }
  }, 30_000);
});
