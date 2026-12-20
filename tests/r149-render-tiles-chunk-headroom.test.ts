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

describe('R149: render-tiles chunk split & render-stage headroom', () => {
  it('defines render-tiles with higher priority than render-stage and render-fx and matches POSIX + Windows paths strictly', () => {
    const getGroupName = (group: (typeof NIGHTCODEX_CODE_SPLITTING_GROUPS)[number]): string | undefined =>
      typeof group.name === 'string' ? group.name : group.debugName;

    const renderTilesIdx = NIGHTCODEX_CODE_SPLITTING_GROUPS.findIndex(
      (g) => getGroupName(g) === 'render-tiles',
    );
    const renderStageIdx = NIGHTCODEX_CODE_SPLITTING_GROUPS.findIndex(
      (g) => getGroupName(g) === 'render-stage',
    );
    const renderFxIdx = NIGHTCODEX_CODE_SPLITTING_GROUPS.findIndex(
      (g) => getGroupName(g) === 'render-fx',
    );

    expect(renderTilesIdx, 'NIGHTCODEX_CODE_SPLITTING_GROUPS must define "render-tiles"').toBeGreaterThanOrEqual(0);
    expect(renderStageIdx, 'NIGHTCODEX_CODE_SPLITTING_GROUPS must define "render-stage"').toBeGreaterThanOrEqual(0);
    expect(renderFxIdx, 'NIGHTCODEX_CODE_SPLITTING_GROUPS must define "render-fx"').toBeGreaterThanOrEqual(0);
    expect(renderTilesIdx).toBeLessThan(renderStageIdx);
    expect(renderStageIdx).toBeLessThan(renderFxIdx);

    const renderTilesGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS[renderTilesIdx]!;
    const renderStageGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS[renderStageIdx]!;
    const renderFxGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS[renderFxIdx]!;

    expect(renderTilesGroup.priority ?? 0).toBeGreaterThan(renderStageGroup.priority ?? 0);
    expect(renderTilesGroup.priority ?? 0).toBeGreaterThan(renderFxGroup.priority ?? 0);
    expect(renderStageGroup.priority ?? 0).toBeGreaterThan(renderFxGroup.priority ?? 0);

    expect(renderTilesGroup.test).toBeInstanceOf(RegExp);
    expect(renderStageGroup.test).toBeInstanceOf(RegExp);

    const tilesRe = renderTilesGroup.test as RegExp;
    const stageRe = renderStageGroup.test as RegExp;

    // POSIX & Windows src/render/tiles.ts match render-tiles and NOT render-stage
    expect(tilesRe.test('D:/repo/src/render/tiles.ts')).toBe(true);
    expect(tilesRe.test('D:\\repo\\src\\render\\tiles.ts')).toBe(true);
    expect(stageRe.test('D:/repo/src/render/tiles.ts')).toBe(false);
    expect(stageRe.test('D:\\repo\\src\\render\\tiles.ts')).toBe(false);

    // Non-tiles render modules must NOT match render-tiles
    for (const relPath of [
      'src/render/tilesHelper.ts',
      'src/render/floorThemes.ts',
      'src/render/palette.ts',
      'src/render/creatures.ts',
      'src/render/vfx.ts',
    ]) {
      const posixPath = `D:/repo/${relPath}`;
      const winPath = `D:\\repo\\${relPath.replace(/\//g, '\\')}`;
      expect(tilesRe.test(posixPath), `POSIX path must not match render-tiles: ${relPath}`).toBe(false);
      expect(tilesRe.test(winPath), `Windows path must not match render-tiles: ${relPath}`).toBe(false);
    }

    // Core render-stage leaf modules still match render-stage across POSIX & Windows paths
    for (const relPath of [
      'src/render/coords.ts',
      'src/render/palette.ts',
      'src/render/emblems.ts',
      'src/render/creatures.ts',
      'src/render/floorThemes.ts',
    ]) {
      const posixPath = `D:/repo/${relPath}`;
      const winPath = `D:\\repo\\${relPath.replace(/\//g, '\\')}`;
      expect(stageRe.test(posixPath), `POSIX path should match render-stage: ${relPath}`).toBe(true);
      expect(stageRe.test(winPath), `Windows path should match render-stage: ${relPath}`).toBe(true);
    }
  });

  it('emits pure-leaf render-stage and isolated render-tiles (<350 kB each), zero warnings, strict DAG, and preserves all headroom caps', async () => {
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

    // 1. Zero build warnings & strictly acyclic chunk DAG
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
    const renderTilesChunk = byName.get('render-tiles');
    const renderStageChunk = byName.get('render-stage');
    const simDungeonChunk = byName.get('sim-dungeon');
    const simCoreChunk = byName.get('sim-core');
    const indexChunk = byName.get('index');
    const uiCoreChunk = byName.get('ui-core');

    expect(renderTilesChunk, 'Expected emitted chunk "render-tiles"').toBeDefined();
    expect(renderStageChunk, 'Expected emitted chunk "render-stage"').toBeDefined();
    expect(simDungeonChunk, 'Expected emitted chunk "sim-dungeon"').toBeDefined();
    expect(simCoreChunk, 'Expected emitted chunk "sim-core"').toBeDefined();
    expect(indexChunk, 'Expected emitted chunk "index"').toBeDefined();
    expect(uiCoreChunk, 'Expected emitted chunk "ui-core"').toBeDefined();

    // 3. render-tiles isolates src/render/tiles.ts cleanly out of render-stage
    expect(
      renderTilesChunk!.moduleIds.some((id) => /[\\/]src[\\/]render[\\/]tiles\.ts$/.test(id)),
      'render-tiles must contain src/render/tiles.ts',
    ).toBe(true);
    expect(
      renderStageChunk!.moduleIds.some((id) => /[\\/]src[\\/]render[\\/]tiles\.ts$/.test(id)),
      'render-stage must not retain src/render/tiles.ts',
    ).toBe(false);
    for (const leafFile of ['coords.ts', 'palette.ts', 'emblems.ts', 'creatures.ts', 'floorThemes.ts']) {
      const leafRe = new RegExp(`[\\\\/]src[\\\\/]render[\\\\/]${leafFile.replace('.', '\\.')}$`);
      expect(
        renderStageChunk!.moduleIds.some((id) => leafRe.test(id)),
        `render-stage must retain src/render/${leafFile}`,
      ).toBe(true);
      expect(
        renderTilesChunk!.moduleIds.some((id) => leafRe.test(id)),
        `render-tiles must not absorb src/render/${leafFile}`,
      ).toBe(false);
    }

    // 4. render-stage remains a pure leaf chunk (zero first-party/vendor chunk imports; optional rolldown-runtime only)
    const renderStageImportedNames = renderStageChunk!.imports.map(
      (fileName) => byFileName.get(fileName)?.name ?? fileName,
    );
    const renderStageNonRuntimeImports = renderStageImportedNames.filter(
      (name) => !/rolldown[-_]?runtime/i.test(name),
    );
    expect(
      renderStageNonRuntimeImports,
      `render-stage must remain a pure leaf chunk, got imports: ${renderStageImportedNames.join(', ')}`,
    ).toEqual([]);

    // 5. render-tiles imports ONLY render-stage (plus optional rolldown-runtime)
    const renderTilesImportedNames = renderTilesChunk!.imports.map(
      (fileName) => byFileName.get(fileName)?.name ?? fileName,
    );
    const renderTilesNonRuntimeImports = renderTilesImportedNames.filter(
      (name) => !/rolldown[-_]?runtime/i.test(name),
    );
    expect(
      renderTilesNonRuntimeImports,
      `render-tiles must import ONLY render-stage, got imports: ${renderTilesImportedNames.join(', ')}`,
    ).toEqual(['render-stage']);

    // 6. Headroom budgets: render-tiles, render-stage, sim-dungeon, sim-core strictly < 350 kB
    expect(
      renderTilesChunk!.byteLength,
      `render-tiles exceeded 350 kB budget (${(renderTilesChunk!.byteLength / 1000).toFixed(2)} kB)`,
    ).toBeLessThan(350_000);
    expect(
      renderStageChunk!.byteLength,
      `render-stage exceeded 350 kB budget (${(renderStageChunk!.byteLength / 1000).toFixed(2)} kB)`,
    ).toBeLessThan(350_000);
    expect(
      simDungeonChunk!.byteLength,
      `sim-dungeon exceeded 350 kB budget (${(simDungeonChunk!.byteLength / 1000).toFixed(2)} kB)`,
    ).toBeLessThan(350_000);
    expect(
      simCoreChunk!.byteLength,
      `sim-core exceeded 350 kB budget (${(simCoreChunk!.byteLength / 1000).toFixed(2)} kB)`,
    ).toBeLessThan(350_000);

    // Preserve R123 + global 500 kB first-party budgets
    expect(indexChunk!.byteLength).toBeLessThan(430_000);
    expect(uiCoreChunk!.byteLength).toBeLessThan(420_000);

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
