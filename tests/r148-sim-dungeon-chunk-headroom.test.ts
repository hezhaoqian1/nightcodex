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

describe('R148: sim-dungeon leaf chunk split & sim-core headroom', () => {
  it('defines sim-dungeon group with higher priority than sim-core and matches POSIX + Windows paths strictly', () => {
    const getGroupName = (group: (typeof NIGHTCODEX_CODE_SPLITTING_GROUPS)[number]): string | undefined =>
      typeof group.name === 'string' ? group.name : group.debugName;

    const simDungeonIdx = NIGHTCODEX_CODE_SPLITTING_GROUPS.findIndex(
      (g) => getGroupName(g) === 'sim-dungeon',
    );
    const simCoreIdx = NIGHTCODEX_CODE_SPLITTING_GROUPS.findIndex(
      (g) => getGroupName(g) === 'sim-core',
    );

    expect(simDungeonIdx, 'NIGHTCODEX_CODE_SPLITTING_GROUPS must define "sim-dungeon"').toBeGreaterThanOrEqual(0);
    expect(simCoreIdx, 'NIGHTCODEX_CODE_SPLITTING_GROUPS must define "sim-core"').toBeGreaterThanOrEqual(0);
    expect(simDungeonIdx).toBeLessThan(simCoreIdx);

    const simDungeonGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS[simDungeonIdx]!;
    const simCoreGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS[simCoreIdx]!;

    expect(simDungeonGroup.priority ?? 0).toBeGreaterThan(simCoreGroup.priority ?? 0);
    expect(simDungeonGroup.test).toBeInstanceOf(RegExp);
    expect(simCoreGroup.test).toBeInstanceOf(RegExp);

    const dungeonRe = simDungeonGroup.test as RegExp;
    const simCoreRe = simCoreGroup.test as RegExp;

    for (const relPath of [
      'src/sim/dungeon/index.ts',
      'src/sim/dungeon/generator.ts',
      'src/sim/dungeon/themes.ts',
      'src/sim/dungeon/validator.ts',
      'src/sim/dungeon/movement.ts',
      'src/sim/dungeon/ascii.ts',
      'src/sim/dungeon/fov.ts',
      'src/sim/dungeon/types.ts',
    ]) {
      const posixPath = `D:/repo/${relPath}`;
      const winPath = `D:\\repo\\${relPath.replace(/\//g, '\\')}`;
      expect(dungeonRe.test(posixPath), `POSIX path should match sim-dungeon: ${relPath}`).toBe(true);
      expect(dungeonRe.test(winPath), `Windows path should match sim-dungeon: ${relPath}`).toBe(true);
    }

    // Non-dungeon sim modules must NOT match sim-dungeon (they remain in sim-core)
    for (const relPath of [
      'src/sim/index.ts',
      'src/sim/battle/combat.ts',
      'src/sim/hash.ts',
      'src/sim/dungeonHelper.ts',
    ]) {
      const posixPath = `D:/repo/${relPath}`;
      const winPath = `D:\\repo\\${relPath.replace(/\//g, '\\')}`;
      expect(dungeonRe.test(posixPath), `POSIX path must not match sim-dungeon: ${relPath}`).toBe(false);
      expect(dungeonRe.test(winPath), `Windows path must not match sim-dungeon: ${relPath}`).toBe(false);
      expect(simCoreRe.test(posixPath), `POSIX path should still match sim-core: ${relPath}`).toBe(true);
      expect(simCoreRe.test(winPath), `Windows path should still match sim-core: ${relPath}`).toBe(true);
    }
  });

  it('emits pure-leaf sim-dungeon and slimmer sim-core (<350 kB each), zero warnings, strict DAG, and preserves all headroom caps', async () => {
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

    // 2. Both sim-dungeon and sim-core (plus index and ui-core) are emitted
    const byName = new Map(chunks.map((c) => [c.name, c]));
    const simDungeonChunk = byName.get('sim-dungeon');
    const simCoreChunk = byName.get('sim-core');
    const indexChunk = byName.get('index');
    const uiCoreChunk = byName.get('ui-core');

    expect(simDungeonChunk, 'Expected emitted chunk "sim-dungeon"').toBeDefined();
    expect(simCoreChunk, 'Expected emitted chunk "sim-core"').toBeDefined();
    expect(indexChunk, 'Expected emitted chunk "index"').toBeDefined();
    expect(uiCoreChunk, 'Expected emitted chunk "ui-core"').toBeDefined();

    // 3. sim-dungeon isolates src/sim/dungeon/* cleanly out of sim-core
    expect(
      simDungeonChunk!.moduleIds.some((id) => /[\\/]src[\\/]sim[\\/]dungeon[\\/]generator\.ts$/.test(id)),
    ).toBe(true);
    expect(
      simDungeonChunk!.moduleIds.some((id) => /[\\/]src[\\/]sim[\\/]dungeon[\\/]themes\.ts$/.test(id)),
    ).toBe(true);
    expect(
      simCoreChunk!.moduleIds.some((id) => /[\\/]src[\\/]sim[\\/]dungeon[\\/]/.test(id)),
      'sim-core must not retain any src/sim/dungeon/* modules',
    ).toBe(false);

    // 4. sim-dungeon is a pure leaf chunk (zero imports, or at most rolldown-runtime; never imports app/vendor chunks)
    const simDungeonImportedNames = simDungeonChunk!.imports.map(
      (fileName) => byFileName.get(fileName)?.name ?? fileName,
    );
    for (const importedName of simDungeonImportedNames) {
      expect(importedName).not.toBe('sim-core');
      expect(importedName).not.toBe('save-layer');
      expect(importedName).not.toBe('game-data');
      expect(importedName).not.toBe('audio-synth');
      expect(importedName).not.toBe('index');
      expect(importedName).not.toMatch(/^(ui|render|vendor)-/);
    }
    const nonRuntimeImports = simDungeonImportedNames.filter(
      (name) => !/rolldown[-_]?runtime/i.test(name),
    );
    expect(
      nonRuntimeImports,
      `sim-dungeon must remain a pure leaf chunk, got imports: ${simDungeonImportedNames.join(', ')}`,
    ).toEqual([]);

    // 5. Headroom budgets: both sim-dungeon & sim-core strictly < 350 kB (150+ kB headroom under 500 kB)
    expect(
      simDungeonChunk!.byteLength,
      `sim-dungeon exceeded 350 kB budget (${(simDungeonChunk!.byteLength / 1000).toFixed(2)} kB)`,
    ).toBeLessThan(350_000);
    expect(
      simCoreChunk!.byteLength,
      `sim-core exceeded 350 kB budget (${(simCoreChunk!.byteLength / 1000).toFixed(2)} kB)`,
    ).toBeLessThan(350_000);

    // Preserve existing R123 + global 500 kB first-party budgets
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
