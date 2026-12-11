import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  drawStaticDungeonPass,
  type DungeonRenderCell,
  type DungeonRenderView,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';

type HostileGlobalAlphaMode =
  | 'readonly-getter'
  | 'throwing-getter-and-setter'
  | 'throwing-setter-only';

interface RecordedDrawOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly alpha: number;
  readonly fillStyle: string | CanvasGradient;
  readonly strokeStyle: string | CanvasGradient;
}

interface StubCtxOptions {
  readonly initialAlpha?: number;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly includeDrawImage?: boolean;
  readonly hostileMode?: HostileGlobalAlphaMode;
}

interface RecordingCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedDrawOp[];
  readonly counts: {
    save: number;
    restore: number;
    fill: number;
    stroke: number;
    fillRect: number;
    strokeRect: number;
    drawImage: number;
    globalAlphaReads: number;
    globalAlphaWrites: number;
  };
  getSaveDepth(): number;
  getRawAlpha(): number;
}

function createRecordingCtx(options: StubCtxOptions = {}): RecordingCtx {
  const ops: RecordedDrawOp[] = [];
  const counts = {
    save: 0,
    restore: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
    strokeRect: 0,
    drawImage: 0,
    globalAlphaReads: 0,
    globalAlphaWrites: 0,
  };
  const initialAlpha = options.initialAlpha ?? 1;
  const nonSnapshotting = options.nonSnapshottingSaveRestore ?? false;
  const includeDrawImage = options.includeDrawImage ?? true;
  const hostileMode = options.hostileMode;

  let globalAlpha = initialAlpha;
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let fillStyle: string | CanvasGradient = '#123456';
  let strokeStyle: string | CanvasGradient = '#654321';
  let lineWidth = 2.25;
  let lineCap: CanvasLineCap = 'round';
  let lineJoin: CanvasLineJoin = 'bevel';
  let saveDepth = 0;

  interface SavedState {
    globalAlpha: number;
    globalCompositeOperation: GlobalCompositeOperation;
    fillStyle: string | CanvasGradient;
    strokeStyle: string | CanvasGradient;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
  }
  const stack: SavedState[] = [];

  const ctxObj: Record<string, unknown> = {
    canvas: { width: 512, height: 384 },
    get globalCompositeOperation(): GlobalCompositeOperation {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(value: GlobalCompositeOperation) {
      globalCompositeOperation = value;
    },
    get fillStyle(): string | CanvasGradient {
      return fillStyle;
    },
    set fillStyle(value: string | CanvasGradient) {
      fillStyle = value;
    },
    get strokeStyle(): string | CanvasGradient {
      return strokeStyle;
    },
    set strokeStyle(value: string | CanvasGradient) {
      strokeStyle = value;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(value: number) {
      lineWidth = value;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(value: CanvasLineCap) {
      lineCap = value;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(value: CanvasLineJoin) {
      lineJoin = value;
    },
    save(): void {
      counts.save += 1;
      saveDepth += 1;
      if (!nonSnapshotting) {
        stack.push({
          globalAlpha,
          globalCompositeOperation,
          fillStyle,
          strokeStyle,
          lineWidth,
          lineCap,
          lineJoin,
        });
      }
    },
    restore(): void {
      counts.restore += 1;
      saveDepth -= 1;
      if (!nonSnapshotting) {
        const snap = stack.pop();
        if (snap !== undefined) {
          globalAlpha = snap.globalAlpha;
          globalCompositeOperation = snap.globalCompositeOperation;
          fillStyle = snap.fillStyle;
          strokeStyle = snap.strokeStyle;
          lineWidth = snap.lineWidth;
          lineCap = snap.lineCap;
          lineJoin = snap.lineJoin;
        }
      }
    },
    beginPath(): void {
      // no-op
    },
    closePath(): void {
      // no-op
    },
    moveTo(): void {
      // no-op
    },
    lineTo(): void {
      // no-op
    },
    quadraticCurveTo(): void {
      // no-op
    },
    bezierCurveTo(): void {
      // no-op
    },
    arc(): void {
      // no-op
    },
    ellipse(): void {
      // no-op
    },
    rect(): void {
      // no-op
    },
    clip(): void {
      // no-op
    },
    translate(): void {
      // no-op
    },
    scale(): void {
      // no-op
    },
    rotate(): void {
      // no-op
    },
    setLineDash(): void {
      // no-op
    },
    clearRect(): void {
      // no-op
    },
    fill(): void {
      counts.fill += 1;
      ops.push({ op: 'fill', alpha: globalAlpha, fillStyle, strokeStyle });
    },
    stroke(): void {
      counts.stroke += 1;
      ops.push({ op: 'stroke', alpha: globalAlpha, fillStyle, strokeStyle });
    },
    fillRect(): void {
      counts.fillRect += 1;
      ops.push({ op: 'fillRect', alpha: globalAlpha, fillStyle, strokeStyle });
    },
    strokeRect(): void {
      counts.strokeRect += 1;
      ops.push({ op: 'strokeRect', alpha: globalAlpha, fillStyle, strokeStyle });
    },
    createRadialGradient(): CanvasGradient {
      return {
        addColorStop(): void {
          // no-op
        },
      } as unknown as CanvasGradient;
    },
    createLinearGradient(): CanvasGradient {
      return {
        addColorStop(): void {
          // no-op
        },
      } as unknown as CanvasGradient;
    },
  };

  if (hostileMode === 'readonly-getter') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        counts.globalAlphaReads += 1;
        return initialAlpha;
      },
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        counts.globalAlphaReads += 1;
        throw new Error('simulated globalAlpha get failure');
      },
      set: () => {
        counts.globalAlphaWrites += 1;
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        counts.globalAlphaReads += 1;
        return initialAlpha;
      },
      set: () => {
        counts.globalAlphaWrites += 1;
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        counts.globalAlphaReads += 1;
        return globalAlpha;
      },
      set: (value: number) => {
        counts.globalAlphaWrites += 1;
        globalAlpha = value;
      },
    });
  }

  if (includeDrawImage) {
    ctxObj.drawImage = (): void => {
      counts.drawImage += 1;
      ops.push({ op: 'drawImage', alpha: globalAlpha, fillStyle, strokeStyle });
    };
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    ops,
    counts,
    getSaveDepth: () => saveDepth,
    getRawAlpha: () => globalAlpha,
  };
}

/**
 * Builds an 8x8 dungeon grid rich enough to exercise:
 * - ~36 unmarked visible/explored walls across varied (gridX, gridY) coordinates so BOTH
 *   1F `drawCourtyardWallCapNicheRelief` (variant=1) AND 2F `drawSteleCloisterWallCapPedimentRelief`
 *   (variant=1) are deterministically hit on direct viewport & static-pass rendering
 * - Wall-mounted markers (`secret` explored, `boss` visible) and wall sconces (`hasLantern: true`)
 * - Open room interior (`x=1..3, y=1..3`) with visible + explored room markers (`altar`, `vault`,
 *   `relic`, `boss`, `exit`, `sanctuary`) and floor lanterns (driving 1F courtyard lantern motes)
 * - Both horizontal (`(4,2)`, `(5,2)`) and vertical (`(2,4)`, `(2,5)`) 1-tile corridors with
 *   explored/visible fog so corridor paving + doorway threshold sills fire
 * - Hidden perimeter corner cells so fog-boundary transitions are covered
 */
function buildRichFloorGrid(): {
  readonly width: number;
  readonly height: number;
  readonly cells: readonly DungeonRenderCell[];
  readonly gridCells: readonly DungeonRenderCell[];
  readonly lookup: ReadonlyMap<string, DungeonRenderCell>;
  readonly steleBraziers: readonly SteleBrazierRenderItem[];
} {
  const width = 8;
  const height = 8;
  const cells: DungeonRenderCell[] = [];
  const lookup = new Map<string, DungeonRenderCell>();

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let walkable = false;
      let fog: 'hidden' | 'explored' | 'visible' = (x + y) % 2 === 0 ? 'visible' : 'explored';
      let marker: DungeonRenderCell['marker'] = 'none';
      let hasLantern = false;
      let isCorridor: boolean | undefined;

      // Hidden extreme corners
      if ((x === 7 && y === 7) || (x === 7 && y === 0)) {
        fog = 'hidden';
      } else if (x >= 1 && x <= 3 && y >= 1 && y <= 3) {
        // 3x3 open room
        walkable = true;
        isCorridor = false;
        fog = y <= 2 ? 'visible' : 'explored';
        if (x === 1 && y === 1) {
          marker = 'altar';
          hasLantern = true;
        } else if (x === 2 && y === 1) {
          marker = 'boss';
          hasLantern = true;
        } else if (x === 3 && y === 1) {
          marker = 'relic';
        } else if (x === 1 && y === 2) {
          marker = 'vault';
        } else if (x === 2 && y === 2) {
          hasLantern = true;
        } else if (x === 3 && y === 2) {
          marker = 'exit';
        } else if (x === 1 && y === 3) {
          marker = 'sanctuary';
        }
      } else if ((x === 4 || x === 5) && y === 2) {
        // Horizontal 1-tile corridor
        walkable = true;
        isCorridor = true;
        fog = x === 4 ? 'visible' : 'explored';
        hasLantern = x === 4;
      } else if (x === 2 && (y === 4 || y === 5)) {
        // Vertical 1-tile corridor
        walkable = true;
        isCorridor = true;
        fog = y === 4 ? 'visible' : 'explored';
      } else if (x === 1 && y === 0) {
        // Wall-mounted explored secret seal
        walkable = false;
        fog = 'explored';
        marker = 'secret';
      } else if (x === 2 && y === 0) {
        // Wall-mounted visible boss seal + sconce
        walkable = false;
        fog = 'visible';
        marker = 'boss';
        hasLantern = true;
      } else if (x === 4 && y === 1) {
        // Corridor flanking wall with warm sconce
        walkable = false;
        fog = 'visible';
        hasLantern = true;
      } else if (x === 5 && y === 1) {
        // Explored corridor flanking wall with dimmed sconce
        walkable = false;
        fog = 'explored';
        hasLantern = true;
      }

      const cell: DungeonRenderCell = {
        x,
        y,
        walkable,
        fog,
        marker,
        hasLantern,
        isCorridor,
      };
      cells.push(cell);
      lookup.set(`${x},${y}`, cell);
    }
  }

  // 2F stele mist-braziers covering all 3 states across visible & explored walkable cells
  const steleBraziers: readonly SteleBrazierRenderItem[] = [
    { x: 2, y: 2, state: 'lit', turnsRemaining: 5, lightRadius: 4 },
    { x: 4, y: 2, state: 'unlit' },
    { x: 2, y: 3, state: 'spent' },
    { x: 3, y: 3, state: 'lit', turnsRemaining: 2, lightRadius: 3 },
  ];

  return { width, height, cells, gridCells: cells, lookup, steleBraziers };
}

afterEach(() => {
  disposeTileCaches();
});

describe('[WORLD-AUD-5.5B][P2] Eliminate raw ctx.globalAlpha accesses in src/render/floorThemes.ts', () => {
  const allFloors: readonly FloorNumber[] = [1, 2, 3, 4, 5];
  const hostileModes: readonly HostileGlobalAlphaMode[] = [
    'readonly-getter',
    'throwing-getter-and-setter',
    'throwing-setter-only',
  ];

  it('1. drawThemedWallCapRelief tolerates all 3 hostile globalAlpha modes & preserves caller globalAlpha bit-for-bit across Floors 1..5 and all variants', () => {
    const variants = [0, 1, 2] as const;
    const sizes: readonly (readonly [number, number, number])[] = [
      [16, 16 * 0.68, 16 / 48],
      [24, 24 * 0.68, 24 / 48],
      [48, 48 * 0.68, 1],
      [64, 64 * 0.68, 64 / 48],
      [64, 14, 64 / 48],
    ];

    for (const floor of allFloors) {
      const theme = FLOOR_THEMES[floor];
      for (const variant of variants) {
        for (const [size, capH, scale] of sizes) {
          // 1a. All 3 hostile globalAlpha modes must never throw
          for (const mode of hostileModes) {
            const rec = createRecordingCtx({
              nonSnapshottingSaveRestore: true,
              hostileMode: mode,
            });
            expect(
              () => drawThemedWallCapRelief(rec.ctx, theme, 12, 20, size, capH, scale, variant),
              `F${floor} variant=${variant} size=${size}x${capH} mode=${mode}`,
            ).not.toThrow();
            expect(rec.counts.save, `F${floor} v=${variant} ${mode}: save/restore`).toBe(
              rec.counts.restore,
            );
            expect(rec.getSaveDepth(), `F${floor} v=${variant} ${mode}: saveDepth`).toBe(0);
            expect(
              rec.counts.fill + rec.counts.stroke,
              `F${floor} v=${variant} ${mode}: must emit draw ops`,
            ).toBeGreaterThan(0);
          }

          // 1b. Non-snapshotting stub preserves caller globalAlpha bit-for-bit and restores pen state
          for (const callerAlpha of [1, 0.73, 0.42, 0.15] as const) {
            const rec = createRecordingCtx({
              initialAlpha: callerAlpha,
              nonSnapshottingSaveRestore: true,
            });
            const origCap = rec.ctx.lineCap;
            const origJoin = rec.ctx.lineJoin;
            const origLineWidth = rec.ctx.lineWidth;
            const origStrokeStyle = rec.ctx.strokeStyle;
            const origFillStyle = rec.ctx.fillStyle;
            drawThemedWallCapRelief(rec.ctx, theme, 12, 20, size, capH, scale, variant);

            expect(
              Object.is(rec.getRawAlpha(), callerAlpha),
              `F${floor} v=${variant} alpha=${callerAlpha}: raw globalAlpha must remain bit-identical`,
            ).toBe(true);
            expect(
              rec.counts.globalAlphaReads,
              `F${floor} v=${variant}: drawThemedWallCapRelief must not read ctx.globalAlpha`,
            ).toBe(0);
            expect(
              rec.counts.globalAlphaWrites,
              `F${floor} v=${variant}: drawThemedWallCapRelief must not write ctx.globalAlpha`,
            ).toBe(0);
            expect(rec.counts.save).toBe(rec.counts.restore);
            expect(rec.getSaveDepth()).toBe(0);
            expect(rec.ctx.lineCap).toBe(origCap);
            expect(rec.ctx.lineJoin).toBe(origJoin);
            if ((floor === 1 || floor === 2) && variant !== 0) {
              expect(rec.ctx.lineWidth).toBe(origLineWidth);
              expect(rec.ctx.strokeStyle).toBe(origStrokeStyle);
              expect(rec.ctx.fillStyle).toBe(origFillStyle);
            }
            for (const op of rec.ops) {
              expect(Object.is(op.alpha, callerAlpha)).toBe(true);
            }
          }
        }
      }
    }
  });

  it('2. drawThemedFloorSurface tolerates all 3 hostile globalAlpha modes & preserves caller globalAlpha bit-for-bit across Floors 1..5, room + H/V corridors, and varied grid coordinates', () => {
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    const coords: readonly (readonly [number, number])[] = [
      [0, 0],
      [1, 0],
      [2, 1],
      [3, 2],
      [4, 3],
      [5, 4],
      [6, 5],
      [7, 2],
    ];

    for (const floor of allFloors) {
      const theme = FLOOR_THEMES[floor];
      for (const axis of axes) {
        for (const [gx, gy] of coords) {
          // 2a. All 3 hostile globalAlpha modes
          for (const mode of hostileModes) {
            const rec = createRecordingCtx({
              nonSnapshottingSaveRestore: true,
              hostileMode: mode,
            });
            expect(
              () => drawThemedFloorSurface(rec.ctx, theme, gx, gy, gx * 48, gy * 48, 48, axis),
              `F${floor} axis=${axis} (${gx},${gy}) mode=${mode}`,
            ).not.toThrow();
            expect(rec.counts.save).toBe(rec.counts.restore);
            expect(rec.getSaveDepth()).toBe(0);
            expect(
              rec.counts.fill + rec.counts.stroke + rec.counts.fillRect + rec.counts.strokeRect,
              `F${floor} axis=${axis} (${gx},${gy}) mode=${mode}: must emit draw ops`,
            ).toBeGreaterThan(0);
          }

          // 2b. Non-snapshotting stub preserves caller globalAlpha bit-for-bit
          const callerAlpha = 0.67;
          const rec = createRecordingCtx({
            initialAlpha: callerAlpha,
            nonSnapshottingSaveRestore: true,
          });
          drawThemedFloorSurface(rec.ctx, theme, gx, gy, gx * 48, gy * 48, 48, axis);

          expect(
            Object.is(rec.getRawAlpha(), callerAlpha),
            `F${floor} axis=${axis} (${gx},${gy}): globalAlpha must remain bit-identical`,
          ).toBe(true);
          expect(rec.counts.globalAlphaReads).toBe(0);
          expect(rec.counts.globalAlphaWrites).toBe(0);
          expect(rec.counts.save).toBe(rec.counts.restore);
          expect(rec.getSaveDepth()).toBe(0);
          for (const op of rec.ops) {
            expect(Object.is(op.alpha, callerAlpha)).toBe(true);
          }
        }
      }
    }
  });

  it('3. direct 1F drawDungeonViewport, drawStaticDungeonPass, and drawDungeonTile (walls + niche reliefs + floors + markers + sconces + motes) tolerate all 3 hostile globalAlpha modes', () => {
    const grid = buildRichFloorGrid();

    for (const mode of hostileModes) {
      const vpRec = createRecordingCtx({
        nonSnapshottingSaveRestore: true,
        includeDrawImage: false,
        hostileMode: mode,
      });
      const view: DungeonRenderView = {
        width: grid.width,
        height: grid.height,
        floor: 1,
        playerX: 2,
        playerY: 2,
        cells: grid.cells,
      };
      expect(
        () => drawDungeonViewport(vpRec.ctx, view, 420, 420, 1.35),
        `F1 direct drawDungeonViewport mode=${mode}`,
      ).not.toThrow();
      expect(vpRec.counts.save, `F1 vp ${mode}: save/restore`).toBe(vpRec.counts.restore);
      expect(vpRec.getSaveDepth(), `F1 vp ${mode}: saveDepth`).toBe(0);
      expect(
        vpRec.counts.fill + vpRec.counts.stroke + vpRec.counts.fillRect,
        `F1 vp ${mode}: must emit viewport draw ops`,
      ).toBeGreaterThan(0);

      const staticRec = createRecordingCtx({
        nonSnapshottingSaveRestore: true,
        includeDrawImage: false,
        hostileMode: mode,
      });
      expect(
        () =>
          drawStaticDungeonPass(
            staticRec.ctx,
            grid.cells,
            grid.gridCells,
            grid.width,
            grid.height,
            grid.lookup,
            0,
            0,
            48,
            1,
          ),
        `F1 drawStaticDungeonPass mode=${mode}`,
      ).not.toThrow();
      expect(staticRec.counts.save).toBe(staticRec.counts.restore);
      expect(staticRec.getSaveDepth()).toBe(0);
      expect(staticRec.counts.fill + staticRec.counts.stroke + staticRec.counts.fillRect).toBeGreaterThan(0);

      // Direct drawDungeonTile across 0..5 x 0..5 unmarked walls on 1F (guarantees niche reliefVariant === 1 hit)
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          const tileRec = createRecordingCtx({
            nonSnapshottingSaveRestore: true,
            includeDrawImage: false,
            hostileMode: mode,
          });
          expect(
            () =>
              drawDungeonTile(
                tileRec.ctx,
                {
                  floor: 1,
                  gridX: gx,
                  gridY: gy,
                  walkable: false,
                  fog: 'visible',
                  marker: 'none',
                  hasLantern: false,
                },
                0,
                0,
                48,
                0.8,
              ),
            `F1 drawDungeonTile wall (${gx},${gy}) mode=${mode}`,
          ).not.toThrow();
          expect(tileRec.counts.save).toBe(tileRec.counts.restore);
          expect(tileRec.getSaveDepth()).toBe(0);
        }
      }
    }

    const callerAlpha = 0.82;
    const normalVpRec = createRecordingCtx({
      initialAlpha: callerAlpha,
      nonSnapshottingSaveRestore: true,
      includeDrawImage: false,
    });
    drawDungeonViewport(
      normalVpRec.ctx,
      {
        width: grid.width,
        height: grid.height,
        floor: 1,
        playerX: 2,
        playerY: 2,
        cells: grid.cells,
      },
      420,
      420,
      1.35,
    );
    expect(normalVpRec.getRawAlpha(), 'F1 direct drawDungeonViewport leaked caller globalAlpha').toBeCloseTo(
      callerAlpha,
      6,
    );
    expect(normalVpRec.counts.save).toBe(normalVpRec.counts.restore);
    expect(normalVpRec.getSaveDepth()).toBe(0);
  });

  it('4. direct 2F drawDungeonViewport, drawStaticDungeonPass, and drawDungeonTile (walls + pediment reliefs + floors + markers + sconces + 2F braziers) tolerate all 3 hostile globalAlpha modes', () => {
    const grid = buildRichFloorGrid();

    for (const mode of hostileModes) {
      const vpRec = createRecordingCtx({
        nonSnapshottingSaveRestore: true,
        includeDrawImage: false,
        hostileMode: mode,
      });
      const view: DungeonRenderView = {
        width: grid.width,
        height: grid.height,
        floor: 2,
        playerX: 2,
        playerY: 2,
        cells: grid.cells,
        steleBraziers: grid.steleBraziers,
      };
      expect(
        () => drawDungeonViewport(vpRec.ctx, view, 420, 420, 1.35),
        `F2 direct drawDungeonViewport mode=${mode}`,
      ).not.toThrow();
      expect(vpRec.counts.save, `F2 vp ${mode}: save/restore`).toBe(vpRec.counts.restore);
      expect(vpRec.getSaveDepth(), `F2 vp ${mode}: saveDepth`).toBe(0);
      expect(
        vpRec.counts.fill + vpRec.counts.stroke + vpRec.counts.fillRect,
        `F2 vp ${mode}: must emit viewport draw ops`,
      ).toBeGreaterThan(0);

      const staticRec = createRecordingCtx({
        nonSnapshottingSaveRestore: true,
        includeDrawImage: false,
        hostileMode: mode,
      });
      expect(
        () =>
          drawStaticDungeonPass(
            staticRec.ctx,
            grid.cells,
            grid.gridCells,
            grid.width,
            grid.height,
            grid.lookup,
            0,
            0,
            48,
            2,
          ),
        `F2 drawStaticDungeonPass mode=${mode}`,
      ).not.toThrow();
      expect(staticRec.counts.save).toBe(staticRec.counts.restore);
      expect(staticRec.getSaveDepth()).toBe(0);
      expect(staticRec.counts.fill + staticRec.counts.stroke + staticRec.counts.fillRect).toBeGreaterThan(0);

      // Direct drawDungeonTile across 0..5 x 0..5 unmarked walls on 2F (guarantees pediment reliefVariant === 1 hit)
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          const tileRec = createRecordingCtx({
            nonSnapshottingSaveRestore: true,
            includeDrawImage: false,
            hostileMode: mode,
          });
          expect(
            () =>
              drawDungeonTile(
                tileRec.ctx,
                {
                  floor: 2,
                  gridX: gx,
                  gridY: gy,
                  walkable: false,
                  fog: 'visible',
                  marker: 'none',
                  hasLantern: false,
                },
                0,
                0,
                48,
                0.8,
              ),
            `F2 drawDungeonTile wall (${gx},${gy}) mode=${mode}`,
          ).not.toThrow();
          expect(tileRec.counts.save).toBe(tileRec.counts.restore);
          expect(tileRec.getSaveDepth()).toBe(0);
        }
      }
    }

    const callerAlpha = 0.82;
    const normalVpRec = createRecordingCtx({
      initialAlpha: callerAlpha,
      nonSnapshottingSaveRestore: true,
      includeDrawImage: false,
    });
    drawDungeonViewport(
      normalVpRec.ctx,
      {
        width: grid.width,
        height: grid.height,
        floor: 2,
        playerX: 2,
        playerY: 2,
        cells: grid.cells,
        steleBraziers: grid.steleBraziers,
      },
      420,
      420,
      1.35,
    );
    expect(normalVpRec.getRawAlpha(), 'F2 direct drawDungeonViewport leaked caller globalAlpha').toBeCloseTo(
      callerAlpha,
      6,
    );
    expect(normalVpRec.counts.save).toBe(normalVpRec.counts.restore);
    expect(normalVpRec.getSaveDepth()).toBe(0);
  });

  it('5. source guard: zero unprotected raw .globalAlpha reads/writes remain in src/render/floorThemes.ts', () => {
    const floorThemesPath = resolve(process.cwd(), 'src/render/floorThemes.ts');
    const source = readFileSync(floorThemesPath, 'utf8');
    // Strip block and line comments while preserving line numbering so prose mentions are ignored.
    const codeOnly = source
      .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
      .replace(/\/\/[^\n]*/g, '');
    const lines = codeOnly.split('\n');

    const rawOffenders: string[] = [];
    let insideSafeHelper = false;
    let braceDepth = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      const helperMatch = /^function (readSafeGlobalAlpha|writeSafeGlobalAlpha)\b/.exec(line.trim());
      if (helperMatch !== null) {
        insideSafeHelper = true;
        braceDepth = 0;
      }
      if (insideSafeHelper) {
        for (let c = 0; c < line.length; c += 1) {
          const ch = line[c];
          if (ch === '{') braceDepth += 1;
          else if (ch === '}') braceDepth -= 1;
        }
        if (braceDepth <= 0 && line.includes('}')) {
          insideSafeHelper = false;
        }
        continue;
      }
      if (/\.globalAlpha\b|\[\s*['"`]globalAlpha['"`]\s*\]/.test(line)) {
        rawOffenders.push(`L${i + 1}: ${line.trim()}`);
      }
    }

    expect(
      rawOffenders,
      `Found unprotected raw globalAlpha accesses in src/render/floorThemes.ts:\n${rawOffenders.join('\n')}`,
    ).toEqual([]);
  });
});
