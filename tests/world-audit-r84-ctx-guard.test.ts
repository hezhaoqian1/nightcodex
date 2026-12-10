import { afterEach, describe, expect, it } from 'vitest';

import type { RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawFloorCoupledSealPedestal,
  drawPatrolLanternBeacon,
  drawPlayerToken,
  traceCorrodeTideCornerFallbackWedges,
  traceCorrodeTideCornerTicks,
  traceCorrodeTideSurgeRim,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const CORE_CANVAS_METHODS = [
  'save',
  'restore',
  'fillRect',
  'beginPath',
  'moveTo',
  'lineTo',
  'fill',
  'stroke',
] as const;

const ARC_PATH_CANVAS_METHODS = ['closePath', 'arc'] as const;

type CoreCanvasMethod = (typeof CORE_CANVAS_METHODS)[number] | (typeof ARC_PATH_CANVAS_METHODS)[number];

const OPTIONAL_CANVAS_METHODS = [
  'drawImage',
  'createRadialGradient',
  'createLinearGradient',
  'setLineDash',
  'rect',
  'clip',
  'quadraticCurveTo',
  'translate',
  'scale',
  'strokeRect',
  'clearRect',
] as const;

type OptionalCanvasMethod = (typeof OPTIONAL_CANVAS_METHODS)[number];
type ManagedCanvasMethod = CoreCanvasMethod | OptionalCanvasMethod;

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly getSaveCalls: () => number;
  readonly getRestoreCalls: () => number;
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getDrawOps: () => number;
  readonly resetCounts: () => void;
}

interface TrackedMockCanvas {
  width: number;
  height: number;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

const ORIGINAL_DOCUMENT_DESC = Object.getOwnPropertyDescriptor(globalThis, 'document');

function installMockDocument(doc: unknown): void {
  Object.defineProperty(globalThis, 'document', {
    value: doc,
    configurable: true,
    writable: true,
  });
}

function restoreDocument(): void {
  if (ORIGINAL_DOCUMENT_DESC !== undefined) {
    Object.defineProperty(globalThis, 'document', ORIGINAL_DOCUMENT_DESC);
  } else {
    Reflect.deleteProperty(globalThis, 'document');
  }
}

function createConfigurableSpyCtx(omitMethods: readonly ManagedCanvasMethod[] = []): SpyCtxHandle {
  const omitted = new Set<string>(omitMethods);
  let saveCalls = 0;
  let restoreCalls = 0;
  let saveDepth = 0;
  let minSaveDepth = 0;
  let drawOps = 0;

  const noop = (): void => {};
  const recordDraw = (): void => {
    drawOps += 1;
  };
  const mockGrad = { addColorStop: noop };

  const raw: Record<string, unknown> = {
    fillStyle: '#12192B',
    strokeStyle: '#12192B',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
  };

  const methodTable: Record<ManagedCanvasMethod, (...args: unknown[]) => unknown> = {
    save: () => {
      saveCalls += 1;
      saveDepth += 1;
    },
    restore: () => {
      restoreCalls += 1;
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
    },
    fillRect: recordDraw,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    closePath: noop,
    arc: noop,
    fill: recordDraw,
    stroke: recordDraw,
    drawImage: recordDraw,
    createRadialGradient: () => mockGrad,
    createLinearGradient: () => mockGrad,
    setLineDash: noop,
    rect: noop,
    clip: noop,
    quadraticCurveTo: noop,
    translate: noop,
    scale: noop,
    strokeRect: recordDraw,
    clearRect: noop,
  };

  for (const [name, fn] of Object.entries(methodTable)) {
    if (!omitted.has(name)) {
      raw[name] = fn;
    }
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    getSaveCalls: () => saveCalls,
    getRestoreCalls: () => restoreCalls,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getDrawOps: () => drawOps,
    resetCounts: () => {
      saveCalls = 0;
      restoreCalls = 0;
      saveDepth = 0;
      minSaveDepth = 0;
      drawOps = 0;
    },
  };
}

function makeRichDungeon(
  floor: FloorNumber = 4,
  tidePhase: CorrodeTideRenderState['phase'] = 'surge',
): {
  readonly view: DungeonRenderView;
  readonly cells: readonly DungeonRenderCell[];
  readonly tide: CorrodeTideRenderState;
} {
  const cells: DungeonRenderCell[] = [
    { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
    { x: 1, y: 0, walkable: false, fog: 'explored', marker: 'boss', hasLantern: false },
    { x: 2, y: 0, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
    { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'vault', hasLantern: true, isCorridor: true },
    { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false, isCorridor: false },
    { x: 2, y: 1, walkable: true, fog: 'explored', marker: 'exit', hasLantern: false, isCorridor: false },
    { x: 0, y: 2, walkable: true, fog: 'visible', marker: 'sanctuary', hasLantern: false, isCorridor: false },
    { x: 1, y: 2, walkable: true, fog: 'explored', marker: 'relic', hasLantern: true, isCorridor: true },
    { x: 2, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
  ];
  const tide: CorrodeTideRenderState = {
    phase: tidePhase,
    floodedMask: [false, false, false, true, true, true, true, true, false],
  };
  const view: DungeonRenderView = {
    floor,
    width: 3,
    height: 3,
    playerX: 1,
    playerY: 1,
    cells,
    corrodeTide: tide,
    patrolLanterns: [
      { x: 0, y: 1, lightRadius: 3 },
      { x: 1, y: 1, lightRadius: 2.5 },
    ],
  };
  return { view, cells, tide };
}

function makeDegenerateZeroDungeon(floor: FloorNumber = 1): DungeonRenderView {
  return {
    floor,
    width: 0,
    height: 0,
    playerX: 0,
    playerY: 0,
    cells: [],
  };
}

function invokeAllTilesDrawEntryPoints(ctx: CanvasRenderingContext2D): void {
  const { view, cells, tide } = makeRichDungeon(4, 'surge');
  const zeroView = makeDegenerateZeroDungeon(2);
  const theme4 = FLOOR_THEMES[4];
  const theme3 = FLOOR_THEMES[3];

  drawDungeonViewport(ctx, view, 320, 240, 0.5);
  drawDungeonViewport(ctx, zeroView, 320, 240, 0.5);

  const sampleMarkers: readonly RoomMarker[] = [
    'none',
    'entrance',
    'encounter',
    'relic',
    'sanctuary',
    'vault',
    'trap',
    'altar',
    'elite',
    'secret',
    'exit',
    'boss',
  ];
  for (let i = 0; i < sampleMarkers.length; i += 1) {
    const marker = sampleMarkers[i];
    if (marker === undefined) continue;
    const floor = ((i % 5) + 1) as FloorNumber;
    drawDungeonTile(
      ctx,
      { floor, gridX: i, gridY: 1, walkable: true, fog: 'visible', marker, hasLantern: i % 2 === 0 },
      0,
      0,
      48,
      0.5,
    );
    drawDungeonTile(
      ctx,
      { floor, gridX: i, gridY: 0, walkable: false, fog: i % 2 === 0 ? 'visible' : 'explored', marker, hasLantern: true },
      0,
      0,
      48,
      0.5,
    );
  }
  for (const wallFloor of [1, 2, 3, 4, 5] as const) {
    drawDungeonTile(
      ctx,
      { floor: wallFloor, gridX: wallFloor, gridY: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: true },
      0,
      0,
      48,
      0.5,
    );
  }
  drawDungeonTile(
    ctx,
    { floor: 1, gridX: 0, gridY: 0, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
    0,
    0,
    48,
    0.5,
  );

  drawPlayerToken(ctx, 24, 24, 48, 0.5);
  // Real doorway corridor-to-room 3x3 fixture exercising drawDoorwayThresholdSill on ALL 5 floors (incl. 1F chamfered sill & 5F quad curves)
  const doorwayCells: DungeonRenderCell[] = [
    { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    { x: 1, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
    { x: 2, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: true },
    { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
    { x: 2, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: true },
    { x: 0, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    { x: 1, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
    { x: 2, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
  ];
  for (const sillFloor of [1, 2, 3, 4, 5] as const) {
    drawCorridorDepthPass(ctx, doorwayCells, doorwayCells, 3, 3, null, 0, 0, 48, sillFloor);
  }
  drawCorridorDepthPass(ctx, cells, cells, 3, 3, null, 0, 0, 48, 4);

  for (const phase of ['calm', 'warning', 'surge'] as const) {
    drawCorrodeTideOverlay(
      ctx,
      { phase, floodedMask: tide.floodedMask },
      3,
      3,
      cells,
      0,
      0,
      48,
      theme4,
      0.5,
      cells,
      null,
      cells,
    );
  }

  drawPatrolLanternBeacon(ctx, 24, 24, 48, theme3, 0.5, 0, 1);
  drawPatrolLanternBeacon(ctx, 24, 24, 48, theme3, 0.5, 1, 0.65);

  for (const floor of [2, 3, 4, 5] as const) {
    drawFloorCoupledSealPedestal(ctx, floor, 24, 24, 48);
  }
}

afterEach(() => {
  restoreDocument();
  disposeTileCaches();
});

describe('[R84-3][P1] tiles.ts Canvas2D context guard hardening', () => {
  it('guards minimal { save() {}, restore() {} } and malformed contexts with 0-op early return across all exported render entry points', () => {
    let minSaveCalls = 0;
    let minRestoreCalls = 0;
    const minimalSaveRestoreCtx = {
      save() {
        minSaveCalls += 1;
      },
      restore() {
        minRestoreCalls += 1;
      },
    } as unknown as CanvasRenderingContext2D;

    expect(() => invokeAllTilesDrawEntryPoints(minimalSaveRestoreCtx)).not.toThrow();
    expect(minSaveCalls).toBe(0);
    expect(minRestoreCalls).toBe(0);

    expect(traceCorrodeTideCornerTicks(minimalSaveRestoreCtx, 0, 0, 48, 3.84, 6.72, 7.36, 0.64, 0)).toBe(false);
    expect(traceCorrodeTideCornerFallbackWedges(minimalSaveRestoreCtx, 0, 0, 48)).toBe(false);
    expect(traceCorrodeTideSurgeRim(minimalSaveRestoreCtx, 0, 0, 48, 2.88, 7.645, 0.925, 0)).toBe(false);

    const malformedInputs: readonly unknown[] = [
      null,
      undefined,
      0,
      42,
      'ctx',
      true,
      {},
      { save() {} },
      { restore() {} },
    ];
    for (const badRaw of malformedInputs) {
      const badCtx = badRaw as CanvasRenderingContext2D;
      expect(() => invokeAllTilesDrawEntryPoints(badCtx)).not.toThrow();
    }

    // Subsequent healthy render still succeeds with balanced saveDepth === 0
    const healthy = createConfigurableSpyCtx();
    invokeAllTilesDrawEntryPoints(healthy.ctx);
    expect(healthy.getSaveDepth()).toBe(0);
    expect(healthy.getMinSaveDepth()).toBe(0);
    expect(healthy.getDrawOps()).toBeGreaterThan(0);
  });

  it('guards partial stubs missing any single core Canvas2D method (0-op early return, balanced saveDepth === 0)', () => {
    for (const missingCore of CORE_CANVAS_METHODS) {
      const stub = createConfigurableSpyCtx([missingCore]);
      expect(
        () => invokeAllTilesDrawEntryPoints(stub.ctx),
        `missing core method "${missingCore}" must never throw`,
      ).not.toThrow();
      expect(stub.getSaveCalls(), `missing "${missingCore}" should early-return before save()`).toBe(0);
      expect(stub.getRestoreCalls(), `missing "${missingCore}" should early-return before restore()`).toBe(0);
      expect(stub.getSaveDepth(), `missing "${missingCore}" must keep saveDepth === 0`).toBe(0);
      expect(stub.getDrawOps(), `missing "${missingCore}" must emit 0 draw ops`).toBe(0);
    }

    // Arc/closePath-using entry points 0-op cleanly when `arc` or `closePath` is absent,
    // while stroke-only overlays (`drawCorridorDepthPass`, `drawCorrodeTideOverlay`) still render cleanly without throwing.
    for (const missingArcMethod of ARC_PATH_CANVAS_METHODS) {
      const stub = createConfigurableSpyCtx([missingArcMethod]);
      const { view, cells, tide } = makeRichDungeon(4, 'surge');
      const zeroView = makeDegenerateZeroDungeon(2);

      expect(() => drawDungeonViewport(stub.ctx, view, 320, 240, 0.5)).not.toThrow();
      expect(() => drawDungeonViewport(stub.ctx, zeroView, 320, 240, 0.5)).not.toThrow();
      expect(() =>
        drawDungeonTile(
          stub.ctx,
          { floor: 4, gridX: 1, gridY: 1, walkable: true, fog: 'visible', marker: 'vault', hasLantern: true },
          0,
          0,
          48,
          0.5,
        ),
      ).not.toThrow();
      expect(() => drawPlayerToken(stub.ctx, 24, 24, 48, 0.5)).not.toThrow();
      expect(() => drawPatrolLanternBeacon(stub.ctx, 24, 24, 48, FLOOR_THEMES[3], 0.5, 0, 1)).not.toThrow();
      expect(() => drawFloorCoupledSealPedestal(stub.ctx, 4, 24, 24, 48)).not.toThrow();
      expect(stub.getSaveCalls(), `arc/closePath entry points must 0-op without "${missingArcMethod}"`).toBe(0);
      expect(stub.getDrawOps(), `arc/closePath entry points must emit 0 ops without "${missingArcMethod}"`).toBe(0);

      // Stroke-only overlays degrade cleanly without throwing across ALL 5 floors (incl. 1F chamfered sill & 5F quad curves)
      const doorwayCells: DungeonRenderCell[] = [
        { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
        { x: 2, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: true },
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
        { x: 2, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: true },
        { x: 0, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
        { x: 2, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      ];
      for (const sillFloor of [1, 2, 3, 4, 5] as const) {
        expect(
          () => drawCorridorDepthPass(stub.ctx, doorwayCells, doorwayCells, 3, 3, null, 0, 0, 48, sillFloor),
          `drawCorridorDepthPass floor ${sillFloor} without "${missingArcMethod}" must not throw`,
        ).not.toThrow();
      }
      expect(() => drawCorridorDepthPass(stub.ctx, cells, cells, 3, 3, null, 0, 0, 48, 4)).not.toThrow();
      expect(() =>
        drawCorrodeTideOverlay(
          stub.ctx,
          tide,
          3,
          3,
          cells,
          0,
          0,
          48,
          FLOOR_THEMES[4],
          0.5,
          cells,
          null,
          cells,
        ),
      ).not.toThrow();
      expect(stub.getSaveDepth(), `stroke-only overlays without "${missingArcMethod}" keep saveDepth === 0`).toBe(0);
      expect(stub.getMinSaveDepth(), `stroke-only overlays without "${missingArcMethod}" keep minSaveDepth === 0`).toBe(0);
    }
  });

  it('renders cleanly without throwing when optional Canvas2D methods are omitted individually or all at once', () => {
    for (const missingOpt of OPTIONAL_CANVAS_METHODS) {
      const partial = createConfigurableSpyCtx([missingOpt]);
      expect(
        () => invokeAllTilesDrawEntryPoints(partial.ctx),
        `missing optional method "${missingOpt}" must degrade cleanly`,
      ).not.toThrow();
      expect(partial.getSaveDepth(), `missing "${missingOpt}" saveDepth`).toBe(0);
      expect(partial.getMinSaveDepth(), `missing "${missingOpt}" minSaveDepth`).toBe(0);
      expect(partial.getDrawOps(), `missing "${missingOpt}" must still draw`).toBeGreaterThan(0);
    }

    // Bare 10-method core context missing ALL 11 optional methods simultaneously
    const bareCore = createConfigurableSpyCtx(OPTIONAL_CANVAS_METHODS);
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const { view } = makeRichDungeon(floor, 'surge');
      expect(
        () => drawDungeonViewport(bareCore.ctx, view, 320, 240, 0.5),
        `bare 10-method ctx on floor ${floor} must not throw`,
      ).not.toThrow();
    }
    expect(() => invokeAllTilesDrawEntryPoints(bareCore.ctx)).not.toThrow();
    expect(bareCore.getSaveDepth()).toBe(0);
    expect(bareCore.getMinSaveDepth()).toBe(0);
    expect(bareCore.getDrawOps()).toBeGreaterThan(0);
  });

  it('safely handles malformed offscreen getContext("2d") stubs and missing ctx.drawImage in drawDungeonViewport', () => {
    // 1. document.createElement('canvas').getContext('2d') returns { save() {}, restore() {} }
    const createdCanvases: TrackedMockCanvas[] = [];
    installMockDocument({
      createElement: () => {
        const canvas: TrackedMockCanvas = {
          width: 0,
          height: 0,
          getContext: (kind: string) =>
            kind === '2d'
              ? ({ save() {}, restore() {} } as unknown as CanvasRenderingContext2D)
              : null,
        };
        createdCanvases.push(canvas);
        return canvas;
      },
    });

    const main = createConfigurableSpyCtx();
    const { view } = makeRichDungeon(4, 'warning');
    expect(() => drawDungeonViewport(main.ctx, view, 320, 240, 0.5)).not.toThrow();
    expect(main.getSaveDepth()).toBe(0);
    expect(main.getMinSaveDepth()).toBe(0);
    expect(main.getDrawOps()).toBeGreaterThan(0);
    expect(createdCanvases.length).toBeGreaterThan(0);
    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // 2. Main ctx omits drawImage while document is present -> bypasses static cache cleanly
    disposeTileCaches();
    let canvasesCreatedWhenNoDrawImage = 0;
    installMockDocument({
      createElement: () => {
        canvasesCreatedWhenNoDrawImage += 1;
        return {
          width: 0,
          height: 0,
          getContext: () => createConfigurableSpyCtx().ctx,
        };
      },
    });

    const noDrawImage = createConfigurableSpyCtx(['drawImage']);
    expect(() => drawDungeonViewport(noDrawImage.ctx, view, 320, 240, 0.5)).not.toThrow();
    expect(noDrawImage.getSaveDepth()).toBe(0);
    expect(noDrawImage.getMinSaveDepth()).toBe(0);
    expect(noDrawImage.getDrawOps()).toBeGreaterThan(0);
    expect(canvasesCreatedWhenNoDrawImage).toBe(0);

    // 3. 2-frame incremental StaticDungeonCache patch when offscreen staticCtx omits `clearRect`
    //    (both with rect+clip enabled and with rect+clip omitted)
    for (const omittedOffscreen of [['clearRect'], ['clearRect', 'rect', 'clip']] as const) {
      disposeTileCaches();
      const offscreenHandles: SpyCtxHandle[] = [];
      installMockDocument({
        createElement: () => {
          const handle = createConfigurableSpyCtx(omittedOffscreen);
          offscreenHandles.push(handle);
          return {
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? handle.ctx : null),
          };
        },
      });

      const target = createConfigurableSpyCtx();
      const frame1Cells: DungeonRenderCell[] = [
        { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 2, y: 0, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
        { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
        { x: 2, y: 1, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false, isCorridor: false },
        { x: 0, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 2, y: 2, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
      ];
      const frame2Cells: DungeonRenderCell[] = frame1Cells.map((c) =>
        c.x === 2 && c.y === 1 ? { ...c, fog: 'visible' } : c,
      );
      const view1: DungeonRenderView = { floor: 2, width: 3, height: 3, playerX: 1, playerY: 1, cells: frame1Cells };
      const view2: DungeonRenderView = { floor: 2, width: 3, height: 3, playerX: 1, playerY: 1, cells: frame2Cells };

      expect(() => drawDungeonViewport(target.ctx, view1, 320, 240, 0.2)).not.toThrow();
      expect(() => drawDungeonViewport(target.ctx, view2, 320, 240, 0.3)).not.toThrow();
      expect(target.getSaveDepth()).toBe(0);
      expect(target.getMinSaveDepth()).toBe(0);
      expect(offscreenHandles.length).toBeGreaterThan(0);
      for (const h of offscreenHandles) {
        expect(h.getSaveDepth()).toBe(0);
        expect(h.getMinSaveDepth()).toBe(0);
      }
    }
  });
});
