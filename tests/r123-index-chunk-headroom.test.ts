import fs from 'node:fs';
import path from 'node:path';
import { build, createLogger, type Rolldown } from 'vite';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { findForbiddenTerm } from '../src/data/validate';
import * as exploreSceneModule from '../src/scenes/ExploreScene';
import * as exploreSceneHelpers from '../src/scenes/exploreSceneHelpers';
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

describe('R123: index entry chunk headroom, ui-core routing & helper parity', () => {
  it('routes sceneHelpers, eliteTrialAndSynergyOverlay, and exploreSceneHelpers into scene-helpers and hud into ui-core across POSIX and Windows paths', () => {
    const sceneHelpersGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS.find(
      (g) => (typeof g.name === 'string' ? g.name : g.debugName) === 'scene-helpers',
    );
    const uiCoreGroup = NIGHTCODEX_CODE_SPLITTING_GROUPS.find(
      (g) => (typeof g.name === 'string' ? g.name : g.debugName) === 'ui-core',
    );
    expect(sceneHelpersGroup).toBeDefined();
    expect(sceneHelpersGroup?.test).toBeInstanceOf(RegExp);
    expect(uiCoreGroup).toBeDefined();
    expect(uiCoreGroup?.test).toBeInstanceOf(RegExp);
    const sceneHelpersRe = sceneHelpersGroup!.test as RegExp;
    const uiCoreRe = uiCoreGroup!.test as RegExp;

    for (const relPath of [
      'src/scenes/sceneHelpers.ts',
      'src/scenes/eliteTrialAndSynergyOverlay.ts',
      'src/scenes/exploreSceneHelpers.ts',
    ]) {
      expect(sceneHelpersRe.test(`D:/repo/${relPath}`), `POSIX path should match scene-helpers: ${relPath}`).toBe(true);
      expect(
        sceneHelpersRe.test(`D:\\repo\\${relPath.replace(/\//g, '\\')}`),
        `Windows path should match scene-helpers: ${relPath}`,
      ).toBe(true);
    }

    expect(uiCoreRe.test('D:/repo/src/ui/hud.ts'), 'POSIX path should match ui-core: src/ui/hud.ts').toBe(true);
    expect(uiCoreRe.test('D:\\repo\\src\\ui\\hud.ts'), 'Windows path should match ui-core: src/ui/hud.ts').toBe(true);

    // ExploreScene stays in the entry chunk
    expect(sceneHelpersRe.test('D:/repo/src/scenes/ExploreScene.ts')).toBe(false);
    expect(sceneHelpersRe.test('D:\\repo\\src\\scenes\\ExploreScene.ts')).toBe(false);
    expect(uiCoreRe.test('D:/repo/src/scenes/ExploreScene.ts')).toBe(false);
    expect(uiCoreRe.test('D:\\repo\\src\\scenes\\ExploreScene.ts')).toBe(false);
  });

  it('keeps entry index chunk well below 430 kB with exploreSceneHelpers in scene-helpers, strict acyclic DAG, and zero build warnings', async () => {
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

    expect(warnings).toEqual([]);
    expect(findChunkCycles(chunks)).toEqual([]);

    const byName = new Map(chunks.map((c) => [c.name, c]));
    const indexChunk = byName.get('index');
    const sceneHelpersChunk = byName.get('scene-helpers');
    const uiCoreChunk = byName.get('ui-core');
    expect(indexChunk).toBeDefined();
    expect(sceneHelpersChunk).toBeDefined();
    expect(uiCoreChunk).toBeDefined();

    // Headroom cap: strictly < 430 kB (leaving >= 20 kB minimum and >= 55 kB target headroom under 450 kB)
    expect(indexChunk!.byteLength).toBeLessThan(430_000);
    // scene-helpers & ui-core stay well below 420 kB (and 500 kB global cap)
    expect(sceneHelpersChunk!.byteLength).toBeLessThan(420_000);
    expect(uiCoreChunk!.byteLength).toBeLessThan(420_000);

    for (const chunk of chunks) {
      if (chunk.name === 'vendor-phaser') continue;
      expect(
        chunk.byteLength,
        `First-party chunk "${chunk.name}" exceeded 500 kB budget (${(chunk.byteLength / 1000).toFixed(2)} kB)`,
      ).toBeLessThan(500_000);
    }

    // exploreSceneHelpers.ts is emitted in scene-helpers, NOT in entry index or ui-core
    expect(
      sceneHelpersChunk!.moduleIds.some((id) => /[\\/]src[\\/]scenes[\\/]exploreSceneHelpers\.ts$/.test(id)),
    ).toBe(true);
    expect(
      uiCoreChunk!.moduleIds.some((id) => /[\\/]src[\\/]scenes[\\/]exploreSceneHelpers\.ts$/.test(id)),
    ).toBe(false);
    expect(
      indexChunk!.moduleIds.some((id) => /[\\/]src[\\/]scenes[\\/]exploreSceneHelpers\.ts$/.test(id)),
    ).toBe(false);
  }, 30_000);

  it('preserves 1:1 re-export parity between ExploreScene.ts and exploreSceneHelpers.ts', () => {
    const sharedExports = [
      'EXPLORE_AUTOWALK_DIR_UP',
      'EXPLORE_AUTOWALK_DIR_DOWN',
      'EXPLORE_AUTOWALK_DIR_LEFT',
      'EXPLORE_AUTOWALK_DIR_RIGHT',
      'MAX_EXPLORE_AUTOWALK_STEPS',
      'MAX_EXPLORE_AUTOWALK_GRID_CELLS',
      'MAX_EXPLORE_AUTOWALK_GRID_DIM',
      'buildPreRunSettlementBaseline',
      'buildStageDungeonView',
      'classifyExploreHoverTileKind',
      'collectFloorPrewarmCreatureSpecs',
      'computeBattleArriveBannerLayout',
      'computeBossArriveBannerLayout',
      'computeBossArriveOverlayAlphaScale',
      'computeExploreAutoWalkPath',
      'exploreAutoWalkDirCodeToDirection',
      'formatPactConditionBlockedWhisper',
      'isSameBattleTurnAction',
      'projectFallbackBattleRewardOffer',
      'resolveBootSaveNotice',
      'resolveDuplicateAwarePactReplaceSlot',
      'resolveExploreClickAction',
      'resolveExploreLatestEventLine',
      'traceEllipseSafe',
      'traceEllipticalArcSafe',
    ] as const;

    for (const key of sharedExports) {
      expect(
        exploreSceneModule[key],
        `ExploreScene re-export "${key}" must strictly match exploreSceneHelpers`,
      ).toBe(exploreSceneHelpers[key]);
    }
  });

  it('keeps exploreSceneHelpers free of forbidden terms, Phaser, ui-modals, ExploreScene, and deep sim imports', () => {
    const helpersSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/exploreSceneHelpers.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(helpersSrc)).toBeNull();
    expect(helpersSrc).not.toMatch(/from\s+['"]phaser['"]/);
    expect(helpersSrc).not.toMatch(/from\s+['"]\.\/ExploreScene['"]/);
    expect(helpersSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])/);
    expect(helpersSrc).not.toMatch(/from\s+['"]\.\.\/ui\/(?!liveAdapter['"]|viewModel['"])/);
  });

  it('preserves all protected ExploreScene anchors and bare-stub safety on delegated methods', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(sceneSrc)).toBeNull();

    for (const anchor of [
      'mono12WidthCache.clear()',
      'stageTextWidthCache.clear()',
      'foeTrailHpByUid.clear()',
      'foeTrailToneByUid.clear()',
      'boundOutroUnitIds.clear()',
      'railSpriteCache.clear()',
      'altarBurst',
      'lastResolvedBattleRef = null',
      'this.vfx.clear(true);',
      "window.removeEventListener('contextmenu', this.handleWindowBlur)",
      'chronicleModal?.destroy()',
    ]) {
      expect(sceneSrc, `Missing protected anchor "${anchor}"`).toContain(anchor);
    }

    expect(sceneSrc.match(/(?<!\bslot)\.width = 0/g) ?? []).toHaveLength(1);
    expect(sceneSrc.match(/(?<!\bslot)\.height = 0/g) ?? []).toHaveLength(1);
    expect(sceneSrc).not.toContain('secretRoomMode === false');

    const openIdx = sceneSrc.indexOf('this.pactReplaceModal.open({');
    expect(openIdx).toBeGreaterThan(0);
    expect(sceneSrc.slice(Math.max(0, openIdx - 600), openIdx)).toContain(
      'this.currentVm.codex.entries',
    );

    // Bare stub safety on delegated prototype methods
    const stub = Object.create(exploreSceneModule.ExploreScene.prototype) as {
      drawSanctuaryHearths: (ctx: unknown, dungeon: unknown, metrics: unknown, t: number) => void;
      drawVaultLandmark: (ctx: unknown, dungeon: unknown, metrics: unknown, t: number) => void;
      drawEliteTrialLandmark: (ctx: unknown, dungeon: unknown, metrics: unknown, t: number) => void;
      drawTrapLandmark: (ctx: unknown, dungeon: unknown, metrics: unknown, t: number) => void;
      drawResolvedRemnants: (ctx: unknown, dungeon: unknown, metrics: unknown) => void;
      drawChasingTrails: (ctx: unknown, dungeon: unknown, metrics: unknown) => void;
      isExploreAutoWalkNextStepBlockedByHazard: (
        dungeon: unknown,
        nextX: number,
        nextY: number,
        isFinalStep: boolean,
      ) => boolean;
    };
    const emptyFloor = { width: 5, height: 5, encounters: [], traps: [], vaults: [], sanctuaries: [], eliteTrials: [] };
    const metrics = { tileSize: 52, originX: 0, originY: 0 };
    expect(() => stub.drawSanctuaryHearths({}, emptyFloor, metrics, 0)).not.toThrow();
    expect(() => stub.drawVaultLandmark({}, emptyFloor, metrics, 0)).not.toThrow();
    expect(() => stub.drawEliteTrialLandmark({}, emptyFloor, metrics, 0)).not.toThrow();
    expect(() => stub.drawTrapLandmark({}, emptyFloor, metrics, 0)).not.toThrow();
    expect(() => stub.drawResolvedRemnants({}, emptyFloor, metrics)).not.toThrow();
    expect(() => stub.drawChasingTrails({}, emptyFloor, metrics)).not.toThrow();
    expect(stub.isExploreAutoWalkNextStepBlockedByHazard(emptyFloor, 0, 0, true)).toBe(true);
  });
});
