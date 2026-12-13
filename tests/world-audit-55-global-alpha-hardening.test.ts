import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
  drawStaticDungeonPass,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type TileRenderInput,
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

interface MutatedAlphaThrowSpec {
  readonly op: 'stroke' | 'fill' | 'fillRect' | 'drawImage';
  readonly matchAlpha?: (alpha: number) => boolean;
}

interface StubCtxOptions {
  readonly initialAlpha?: number;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly includeDrawImage?: boolean;
  readonly hostileMode?: HostileGlobalAlphaMode;
  readonly throwWhenAlphaMutated?: MutatedAlphaThrowSpec;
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
  };
  getSaveDepth(): number;
  getRawAlpha(): number;
  getAlphaAtThrow(): number | null;
  getSetterThrowsAfterDrawError(): number;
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
  };
  const initialAlpha = options.initialAlpha ?? 1;
  const nonSnapshotting = options.nonSnapshottingSaveRestore ?? false;
  const includeDrawImage = options.includeDrawImage ?? true;
  const hostileMode = options.hostileMode;
  const throwWhenAlphaMutated = options.throwWhenAlphaMutated;

  let globalAlpha = initialAlpha;
  let attemptedAlpha = initialAlpha;
  let alphaAtThrow: number | null = null;
  let drawErrorThrown = false;
  let setterThrowsAfterDrawError = 0;
  let fillStyle: string | CanvasGradient = '#000000';
  let strokeStyle: string | CanvasGradient = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let saveDepth = 0;

  interface SavedState {
    globalAlpha: number;
    fillStyle: string | CanvasGradient;
    strokeStyle: string | CanvasGradient;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
  }
  const stack: SavedState[] = [];

  const maybeThrowOnMutatedAlpha = (op: 'stroke' | 'fill' | 'fillRect' | 'drawImage'): void => {
    if (throwWhenAlphaMutated === undefined || throwWhenAlphaMutated.op !== op) {
      return;
    }
    const activeAlpha = hostileMode !== undefined ? attemptedAlpha : globalAlpha;
    const isMutated = Math.abs(activeAlpha - initialAlpha) > 1e-4;
    const matchesTarget =
      throwWhenAlphaMutated.matchAlpha === undefined ||
      throwWhenAlphaMutated.matchAlpha(activeAlpha);
    if (isMutated && matchesTarget) {
      alphaAtThrow = activeAlpha;
      drawErrorThrown = true;
      throw new Error(`simulated ${op} failure`);
    }
  };

  const ctxObj: Record<string, unknown> = {
    canvas: { width: 480, height: 360 },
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
        stack.push({ globalAlpha, fillStyle, strokeStyle, lineWidth, lineCap, lineJoin });
      }
    },
    restore(): void {
      counts.restore += 1;
      saveDepth -= 1;
      if (!nonSnapshotting) {
        const snap = stack.pop();
        if (snap !== undefined) {
          globalAlpha = snap.globalAlpha;
          attemptedAlpha = snap.globalAlpha;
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
      maybeThrowOnMutatedAlpha('fill');
      counts.fill += 1;
      ops.push({ op: 'fill', alpha: globalAlpha, fillStyle, strokeStyle });
    },
    stroke(): void {
      maybeThrowOnMutatedAlpha('stroke');
      counts.stroke += 1;
      ops.push({ op: 'stroke', alpha: globalAlpha, fillStyle, strokeStyle });
    },
    fillRect(): void {
      maybeThrowOnMutatedAlpha('fillRect');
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
      get: () => initialAlpha,
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error('simulated globalAlpha get failure');
      },
      set: (value: number) => {
        attemptedAlpha = value;
        if (drawErrorThrown) {
          setterThrowsAfterDrawError += 1;
        }
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
      set: (value: number) => {
        attemptedAlpha = value;
        if (drawErrorThrown) {
          setterThrowsAfterDrawError += 1;
        }
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => globalAlpha,
      set: (value: number) => {
        globalAlpha = value;
        attemptedAlpha = value;
      },
    });
  }

  if (includeDrawImage) {
    ctxObj.drawImage = (): void => {
      maybeThrowOnMutatedAlpha('drawImage');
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
    getAlphaAtThrow: () => alphaAtThrow,
    getSetterThrowsAfterDrawError: () => setterThrowsAfterDrawError,
  };
}

function withMockOffscreenDocument(fn: () => void): void {
  const globalRecord = globalThis as unknown as Record<string, unknown>;
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const mockDoc = {
    createElement(tag: string): unknown {
      if (tag !== 'canvas') {
        return null;
      }
      const offscreenRec = createRecordingCtx({ includeDrawImage: true });
      return {
        width: 0,
        height: 0,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? offscreenRec.ctx : null;
        },
      };
    },
  };
  Object.defineProperty(globalRecord, 'document', {
    configurable: true,
    writable: true,
    value: mockDoc,
  });
  disposeTileCaches();
  try {
    fn();
  } finally {
    disposeTileCaches();
    if (prevDescriptor !== undefined) {
      Object.defineProperty(globalRecord, 'document', prevDescriptor);
    } else {
      delete globalRecord.document;
    }
  }
}

/**
 * Builds a compact 5x5 dungeon grid containing:
 * - A 2x3 room (x=1..2, y=1..3) with visible + explored special-room seals, boss/exit pulsing seals, and lantern
 * - A narrow 1-tile corridor at (3,1) connecting to room tile (2,1) so `drawDoorwayThresholdSill` fires
 * - A non-walkable explored `secret` wall tile at (1,0) and visible `boss` wall tile at (2,0)
 * - Outer walls along row 0 / row 4 / col 0 / col 4
 */
function buildDoorwayAndSealGrid(
  exploredCorridor: boolean,
): {
  readonly width: number;
  readonly height: number;
  readonly cells: readonly DungeonRenderCell[];
  readonly gridCells: readonly DungeonRenderCell[];
  readonly lookup: ReadonlyMap<string, DungeonRenderCell>;
} {
  const width = 5;
  const height = 5;
  const cells: DungeonRenderCell[] = [];
  const lookup = new Map<string, DungeonRenderCell>();

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let walkable = false;
      let fog: 'hidden' | 'explored' | 'visible' = 'explored';
      let marker: DungeonRenderCell['marker'] = 'none';
      let hasLantern = false;
      let isCorridor: boolean | undefined;

      // Room interior: x=1..2, y=1..3
      if (x >= 1 && x <= 2 && y >= 1 && y <= 3) {
        walkable = true;
        isCorridor = false;
        fog = y === 1 ? 'visible' : 'explored';
        if (x === 1 && y === 1) {
          marker = 'altar';
          hasLantern = true;
        } else if (x === 2 && y === 1) {
          marker = 'boss';
        } else if (x === 1 && y === 2) {
          marker = 'vault';
        } else if (x === 2 && y === 2) {
          marker = 'exit';
        } else if (x === 1 && y === 3) {
          marker = 'sanctuary';
        }
      } else if (x === 3 && y === 1) {
        // 1-tile horizontal corridor (walls at (3,0) and (3,2)) entering room (2,1) -> triggers doorway threshold sill
        walkable = true;
        isCorridor = true;
        fog = exploredCorridor ? 'explored' : 'visible';
      } else if (x === 1 && y === 0) {
        // Static explored wall-mounted secret seal (hits renderStaticTilesToContext Pass 2a)
        walkable = false;
        fog = 'explored';
        marker = 'secret';
      } else if (x === 2 && y === 0) {
        // Dynamic visible wall-mounted boss seal with lantern sconce
        walkable = false;
        fog = 'visible';
        marker = 'boss';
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

  return { width, height, cells, gridCells: cells, lookup };
}

afterEach(() => {
  disposeTileCaches();
});

describe('[WORLD-AUD-5.5][P2] globalAlpha read/write & finally restoration hardening across src/render/tiles.ts', () => {
  it('1. drawFloorCoupledSealPedestal restores caller globalAlpha on non-snapshotting stubs across Floors 1..5 (visible & explored)', () => {
    const floors: readonly FloorNumber[] = [1, 2, 3, 4, 5];
    const baseAlphas = [1, 0.78, 0.65] as const;

    for (const floor of floors) {
      for (const baseAlpha of baseAlphas) {
        const rec = createRecordingCtx({
          initialAlpha: baseAlpha,
          nonSnapshottingSaveRestore: true,
        });
        drawFloorCoupledSealPedestal(rec.ctx, floor, 64, 64, 48);

        expect(
          rec.ctx.globalAlpha,
          `Floor ${floor} baseAlpha=${baseAlpha}: drawFloorCoupledSealPedestal leaked ctx.globalAlpha`,
        ).toBeCloseTo(baseAlpha, 6);
        expect(rec.counts.save, `Floor ${floor}: save/restore mismatch`).toBe(rec.counts.restore);
        expect(rec.getSaveDepth(), `Floor ${floor}: saveDepth leaked`).toBe(0);

        if (floor >= 2) {
          expect(rec.counts.fill + rec.counts.stroke, `Floor ${floor}: must draw pedestal`).toBeGreaterThan(0);
          // Pedestal sub-strokes modulate below baseAlpha; confirm caller alpha wasn't stuck at final sub-stroke (e.g. 0.48 on 2F)
          const minPaintedAlpha = Math.min(...rec.ops.map((o) => o.alpha));
          expect(minPaintedAlpha).toBeLessThan(baseAlpha);
        }
      }
    }
  });

  it('2. drawDungeonTile does NOT leak pedestal (0.48) or explored-seal (0.78) alpha on non-snapshotting stubs across Floors 1..5', () => {
    const floors: readonly FloorNumber[] = [1, 2, 3, 4, 5];
    const markers: readonly TileRenderInput['marker'][] = ['altar', 'vault', 'relic', 'boss', 'exit', 'secret'];
    const fogs: readonly TileRenderInput['fog'][] = ['visible', 'explored'];

    for (const floor of floors) {
      for (const marker of markers) {
        const walkable = marker !== 'secret';
        for (const fog of fogs) {
          const callerAlpha = 0.9;
          const rec = createRecordingCtx({
            initialAlpha: callerAlpha,
            nonSnapshottingSaveRestore: true,
          });
          const isPedestalCheckMarker = marker === 'altar' || marker === 'vault' || marker === 'relic';
          const tile: TileRenderInput = {
            floor,
            gridX: 2,
            gridY: 2,
            walkable,
            fog,
            marker,
            hasLantern: fog === 'visible' && !isPedestalCheckMarker,
          };

          drawDungeonTile(rec.ctx, tile, 16, 16, 48, 1.25);

          expect(
            rec.ctx.globalAlpha,
            `F${floor}/${marker}/${fog}: drawDungeonTile leaked ctx.globalAlpha`,
          ).toBeCloseTo(callerAlpha, 6);
          expect(rec.counts.save).toBe(rec.counts.restore);
          expect(rec.getSaveDepth()).toBe(0);

          // On Floors 2..5 special-room tiles, the emblem drawn AFTER the pedestal must paint at full tile seal alpha,
          // NOT dimmed by 2F's 0.48 pedestal moss stroke leak.
          if (floor >= 2 && isPedestalCheckMarker) {
            const expectedSealAlpha = fog === 'explored' ? callerAlpha * 0.78 : callerAlpha;
            const lastOp = rec.ops[rec.ops.length - 1];
            expect(lastOp).toBeDefined();
            if (lastOp !== undefined) {
              expect(
                lastOp.alpha,
                `F${floor}/${marker}/${fog}: post-pedestal room emblem alpha must match ${expectedSealAlpha}`,
              ).toBeCloseTo(expectedSealAlpha, 5);
            }
          }
        }
      }
    }
  });

  it('3. explored doorway sills, static wall seals, patrol lanterns, and player token restore caller globalAlpha on non-snapshotting stubs', () => {
    const floors: readonly FloorNumber[] = [1, 2, 3, 4, 5];
    const callerAlpha = 0.85;
    const grid = buildDoorwayAndSealGrid(true);

    for (const floor of floors) {
      // 3a. drawCorridorDepthPass -> drawDoorwayThresholdSill (explored sills multiply by 0.62)
      const sillRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
      });
      drawCorridorDepthPass(
        sillRec.ctx,
        grid.cells,
        grid.gridCells,
        grid.width,
        grid.height,
        grid.lookup,
        0,
        0,
        48,
        floor,
      );
      expect(
        sillRec.ctx.globalAlpha,
        `F${floor} drawCorridorDepthPass leaked globalAlpha from explored doorway sill`,
      ).toBeCloseTo(callerAlpha, 6);
      expect(sillRec.counts.save).toBe(sillRec.counts.restore);
      expect(sillRec.getSaveDepth()).toBe(0);
      expect(
        sillRec.ops.some((op) => Math.abs(op.alpha - callerAlpha * 0.62) < 1e-4),
        `F${floor} drawCorridorDepthPass must exercise explored doorway sill 0.62 alpha path`,
      ).toBe(true);

      // 3b. drawStaticDungeonPass -> renderStaticTilesToContext Pass 2a (explored wall seal 0.78 alpha)
      const staticRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
      });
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
        floor,
      );
      expect(
        staticRec.ctx.globalAlpha,
        `F${floor} drawStaticDungeonPass leaked globalAlpha`,
      ).toBeCloseTo(callerAlpha, 6);
      expect(staticRec.counts.save).toBe(staticRec.counts.restore);
      expect(staticRec.getSaveDepth()).toBe(0);
    }

    // 3c. drawPatrolLanternBeacon (centered + corner-hovering)
    for (const beaconScale of [1, 0.64] as const) {
      const patrolRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
      });
      drawPatrolLanternBeacon(patrolRec.ctx, 96, 96, 48, FLOOR_THEMES[3], 1.3, 0, beaconScale);
      expect(
        patrolRec.ctx.globalAlpha,
        `drawPatrolLanternBeacon scale=${beaconScale} leaked globalAlpha`,
      ).toBeCloseTo(callerAlpha, 6);
      expect(patrolRec.counts.save).toBe(patrolRec.counts.restore);
      expect(patrolRec.getSaveDepth()).toBe(0);
    }

    // 3d. drawPlayerToken & drawLanternLightPool: exercise BOTH cached offscreen sprite (`drawImage`)
    //     AND radial-gradient fallback (`includeDrawImage: false`) paths on non-snapshotting stub.
    withMockOffscreenDocument(() => {
      const spritePlayerRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
        includeDrawImage: true,
      });
      drawPlayerToken(spritePlayerRec.ctx, 96, 96, 48, 0.7);
      expect(spritePlayerRec.counts.drawImage, 'sprite drawPlayerToken must exercise drawImage path').toBeGreaterThan(0);
      expect(
        spritePlayerRec.ctx.globalAlpha,
        'drawPlayerToken (sprite drawImage) leaked globalAlpha',
      ).toBeCloseTo(callerAlpha, 6);
      expect(spritePlayerRec.counts.save).toBe(spritePlayerRec.counts.restore);
      expect(spritePlayerRec.getSaveDepth()).toBe(0);

      const spriteTileRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
        includeDrawImage: true,
      });
      drawDungeonTile(
        spriteTileRec.ctx,
        { floor: 3, gridX: 2, gridY: 1, walkable: true, fog: 'visible', marker: 'boss', hasLantern: true },
        0,
        0,
        48,
        0.7,
      );
      expect(spriteTileRec.counts.drawImage, 'sprite lantern/seal must exercise drawImage path').toBeGreaterThan(0);
      expect(
        spriteTileRec.ctx.globalAlpha,
        'drawDungeonTile (sprite drawImage) leaked globalAlpha',
      ).toBeCloseTo(callerAlpha, 6);
      expect(spriteTileRec.counts.save).toBe(spriteTileRec.counts.restore);
      expect(spriteTileRec.getSaveDepth()).toBe(0);
    });

    const fallbackPlayerRec = createRecordingCtx({
      initialAlpha: callerAlpha,
      nonSnapshottingSaveRestore: true,
      includeDrawImage: false,
    });
    drawPlayerToken(fallbackPlayerRec.ctx, 96, 96, 48, 0.7);
    expect(fallbackPlayerRec.counts.drawImage).toBe(0);
    expect(
      fallbackPlayerRec.ctx.globalAlpha,
      'drawPlayerToken (gradient fallback) leaked globalAlpha',
    ).toBeCloseTo(callerAlpha, 6);
    expect(fallbackPlayerRec.counts.save).toBe(fallbackPlayerRec.counts.restore);
    expect(fallbackPlayerRec.getSaveDepth()).toBe(0);

    // 3e. Direct drawCorrodeTideOverlay across ALL 3 phases ('calm', 'warning', 'surge') on non-snapshotting stub
    const visibleWalkableForTide = grid.cells.filter((c) => c.walkable && c.fog === 'visible');
    const directFloodedMask = Array.from(
      { length: grid.width * grid.height },
      (_, idx) => idx === 1 * grid.width + 1 || idx === 1 * grid.width + 2,
    );
    for (const phase of ['calm', 'warning', 'surge'] as const) {
      const tideRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
      });
      const tideState: CorrodeTideRenderState = { phase, floodedMask: directFloodedMask };
      drawCorrodeTideOverlay(
        tideRec.ctx,
        tideState,
        grid.width,
        grid.height,
        visibleWalkableForTide,
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.65,
        grid.gridCells,
        grid.lookup,
        grid.cells,
      );
      expect(
        tideRec.ctx.globalAlpha,
        `drawCorrodeTideOverlay phase=${phase} leaked globalAlpha`,
      ).toBeCloseTo(callerAlpha, 6);
      expect(tideRec.counts.save).toBe(tideRec.counts.restore);
      expect(tideRec.getSaveDepth()).toBe(0);
      expect(
        tideRec.ops.some((o) => Math.abs(o.alpha - callerAlpha) > 1e-4),
        `drawCorrodeTideOverlay phase=${phase} must emit alpha-modulated draw ops`,
      ).toBe(true);
      if (phase === 'warning') {
        expect(
          tideRec.ops.some((o) => o.op === 'fill' && Math.abs(o.alpha - callerAlpha) > 1e-4),
          'warning Layer 1 must emit alpha-modulated fill',
        ).toBe(true);
        expect(
          tideRec.ops.some((o) => o.op === 'stroke' && Math.abs(o.alpha - callerAlpha) > 1e-4),
          'warning Layer 2 must emit alpha-modulated stroke',
        ).toBe(true);
      }
    }

    // 3f. Full drawDungeonViewport on non-snapshotting stub preserves caller globalAlpha across Floors 1..5
    const floodedMask = Array.from(
      { length: grid.width * grid.height },
      (_, idx) => idx === 1 * grid.width + 2 || idx === 1 * grid.width + 3,
    );
    for (const floor of floors) {
      const vpRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
        includeDrawImage: false,
      });
      const view: DungeonRenderView = {
        width: grid.width,
        height: grid.height,
        floor,
        playerX: 1,
        playerY: 1,
        cells: grid.cells,
        patrolLanterns: floor === 3 ? [{ x: 2, y: 1 }, { x: 1, y: 1 }] : undefined,
        corrodeTide: floor === 4 ? { phase: 'surge', floodedMask } : undefined,
      };
      drawDungeonViewport(vpRec.ctx, view, 320, 280, 1.1);
      expect(
        vpRec.ctx.globalAlpha,
        `F${floor} drawDungeonViewport leaked globalAlpha on non-snapshotting stub`,
      ).toBeCloseTo(callerAlpha, 6);
      expect(vpRec.counts.save).toBe(vpRec.counts.restore);
      expect(vpRec.getSaveDepth()).toBe(0);
    }
  });

  it('4. tolerates hostile ctx.globalAlpha stubs (readonly-getter, throwing-getter-and-setter, throwing-setter-only) across all helpers & drawDungeonViewport', () => {
    const modes: readonly HostileGlobalAlphaMode[] = [
      'readonly-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ];
    const grid = buildDoorwayAndSealGrid(true);
    const visibleWalkableForTide = grid.cells.filter((c) => c.walkable && c.fog === 'visible');
    const directFloodedMask = Array.from(
      { length: grid.width * grid.height },
      (_, idx) => idx === 1 * grid.width + 1 || idx === 1 * grid.width + 2,
    );

    for (const mode of modes) {
      // 4a. drawFloorCoupledSealPedestal (Floors 2..5)
      for (const floor of [2, 3, 4, 5] as const) {
        const rec = createRecordingCtx({ nonSnapshottingSaveRestore: true, hostileMode: mode });
        expect(
          () => drawFloorCoupledSealPedestal(rec.ctx, floor, 64, 64, 48),
          `${mode} drawFloorCoupledSealPedestal F${floor}`,
        ).not.toThrow();
        expect(rec.counts.save).toBe(rec.counts.restore);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.counts.fill + rec.counts.stroke).toBeGreaterThan(0);
      }

      // 4b. drawDungeonTile (explored & visible floor/wall seals + pulsing boss + lantern light pool)
      const tileCases: readonly TileRenderInput[] = [
        { floor: 2, gridX: 1, gridY: 1, walkable: true, fog: 'explored', marker: 'altar', hasLantern: false },
        { floor: 3, gridX: 2, gridY: 1, walkable: true, fog: 'visible', marker: 'boss', hasLantern: true },
        { floor: 4, gridX: 1, gridY: 2, walkable: true, fog: 'visible', marker: 'exit', hasLantern: true },
        { floor: 3, gridX: 1, gridY: 0, walkable: false, fog: 'explored', marker: 'secret', hasLantern: false },
        { floor: 5, gridX: 2, gridY: 0, walkable: false, fog: 'visible', marker: 'boss', hasLantern: true },
      ];
      for (const tile of tileCases) {
        const rec = createRecordingCtx({
          nonSnapshottingSaveRestore: true,
          includeDrawImage: false,
          hostileMode: mode,
        });
        expect(
          () => drawDungeonTile(rec.ctx, tile, 0, 0, 48, 0.9),
          `${mode} drawDungeonTile F${tile.floor}/${tile.marker}/${tile.fog}`,
        ).not.toThrow();
        expect(rec.counts.save).toBe(rec.counts.restore);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.counts.fill + rec.counts.stroke + rec.counts.fillRect).toBeGreaterThan(0);
      }

      // 4c. drawCorridorDepthPass (explored doorway sills across Floors 1..5)
      for (const floor of [1, 2, 3, 4, 5] as const) {
        const rec = createRecordingCtx({ nonSnapshottingSaveRestore: true, hostileMode: mode });
        expect(
          () =>
            drawCorridorDepthPass(
              rec.ctx,
              grid.cells,
              grid.gridCells,
              grid.width,
              grid.height,
              grid.lookup,
              0,
              0,
              48,
              floor,
            ),
          `${mode} drawCorridorDepthPass F${floor}`,
        ).not.toThrow();
        expect(rec.counts.save).toBe(rec.counts.restore);
        expect(rec.getSaveDepth()).toBe(0);
      }

      // 4d. drawStaticDungeonPass (Pass 2a static explored secret wall seal + explored doorway sills + floor seals)
      for (const floor of [3, 4, 5] as const) {
        const rec = createRecordingCtx({ nonSnapshottingSaveRestore: true, hostileMode: mode });
        expect(
          () =>
            drawStaticDungeonPass(
              rec.ctx,
              grid.cells,
              grid.gridCells,
              grid.width,
              grid.height,
              grid.lookup,
              0,
              0,
              48,
              floor,
            ),
          `${mode} drawStaticDungeonPass F${floor}`,
        ).not.toThrow();
        expect(rec.counts.save).toBe(rec.counts.restore);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.counts.fill + rec.counts.stroke + rec.counts.fillRect).toBeGreaterThan(0);
      }

      // 4e. drawPatrolLanternBeacon (centered + corner-hovering)
      for (const beaconScale of [1, 0.64] as const) {
        const rec = createRecordingCtx({ nonSnapshottingSaveRestore: true, hostileMode: mode });
        expect(
          () => drawPatrolLanternBeacon(rec.ctx, 100, 100, 48, FLOOR_THEMES[3], 0.5, 0, beaconScale),
          `${mode} drawPatrolLanternBeacon scale=${beaconScale}`,
        ).not.toThrow();
        expect(rec.counts.save).toBe(rec.counts.restore);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.counts.fill + rec.counts.stroke).toBeGreaterThan(0);
      }

      // 4f. drawPlayerToken
      const playerRec = createRecordingCtx({
        nonSnapshottingSaveRestore: true,
        includeDrawImage: false,
        hostileMode: mode,
      });
      expect(
        () => drawPlayerToken(playerRec.ctx, 100, 100, 48, 0.5),
        `${mode} drawPlayerToken`,
      ).not.toThrow();
      expect(playerRec.counts.save).toBe(playerRec.counts.restore);
      expect(playerRec.getSaveDepth()).toBe(0);

      // 4g. Direct drawCorrodeTideOverlay across ALL 3 phases ('calm', 'warning', 'surge')
      for (const phase of ['calm', 'warning', 'surge'] as const) {
        const tideRec = createRecordingCtx({ nonSnapshottingSaveRestore: true, hostileMode: mode });
        expect(
          () =>
            drawCorrodeTideOverlay(
              tideRec.ctx,
              { phase, floodedMask: directFloodedMask },
              grid.width,
              grid.height,
              visibleWalkableForTide,
              0,
              0,
              48,
              FLOOR_THEMES[4],
              0.65,
              grid.gridCells,
              grid.lookup,
              grid.cells,
            ),
          `${mode} drawCorrodeTideOverlay phase=${phase}`,
        ).not.toThrow();
        expect(tideRec.counts.save).toBe(tideRec.counts.restore);
        expect(tideRec.getSaveDepth()).toBe(0);
        expect(tideRec.counts.fill + tideRec.counts.stroke).toBeGreaterThan(0);
      }

      // 4h. Full drawDungeonViewport on 3F, 4F, 5F
      const floodedMask = Array.from(
        { length: grid.width * grid.height },
        (_, idx) => idx === 1 * grid.width + 2 || idx === 1 * grid.width + 3,
      );
      for (const floor of [3, 4, 5] as const) {
        const vpRec = createRecordingCtx({
          nonSnapshottingSaveRestore: true,
          includeDrawImage: false,
          hostileMode: mode,
        });
        const view: DungeonRenderView = {
          width: grid.width,
          height: grid.height,
          floor,
          playerX: 1,
          playerY: 1,
          cells: grid.cells,
          patrolLanterns: floor === 3 ? [{ x: 2, y: 1 }, { x: 1, y: 1 }] : undefined,
          corrodeTide:
            floor === 4
              ? { phase: 'surge', floodedMask }
              : undefined,
        };
        expect(
          () => drawDungeonViewport(vpRec.ctx, view, 320, 280, 1.1),
          `${mode} drawDungeonViewport F${floor}`,
        ).not.toThrow();
        expect(vpRec.counts.save).toBe(vpRec.counts.restore);
        expect(vpRec.getSaveDepth()).toBe(0);
        expect(vpRec.counts.fill + vpRec.counts.stroke + vpRec.counts.fillRect).toBeGreaterThan(0);
      }
    }
  });

  it('5. mid-draw throws INSIDE alpha-mutated sections unwind ctx.globalAlpha and ctx.restore() cleanly across all 10 hardened helpers even when globalAlpha setter throws in finally', () => {
    const callerAlpha = 0.8;
    const grid = buildDoorwayAndSealGrid(true);
    const visibleWalkableForTide = grid.cells.filter((c) => c.walkable && c.fog === 'visible');
    const directFloodedMask = Array.from(
      { length: grid.width * grid.height },
      (_, idx) => idx === 1 * grid.width + 1 || idx === 1 * grid.width + 2,
    );

    const staticExploredWallCells = grid.cells.filter(
      (c) => !c.walkable && c.fog === 'explored' && c.marker === 'secret',
    );
    expect(staticExploredWallCells).toHaveLength(1);

    const scenarios: readonly {
      readonly label: string;
      readonly run: (ctx: CanvasRenderingContext2D) => void;
      readonly throwSpec: MutatedAlphaThrowSpec;
    }[] = [
      {
        label: '1. drawFloorCoupledSealPedestal 2F mid-stroke inside mutated alpha',
        run: (ctx) => drawFloorCoupledSealPedestal(ctx, 2, 64, 64, 48),
        throwSpec: { op: 'stroke', matchAlpha: (a) => Math.abs(a - callerAlpha * 0.48) < 1e-4 },
      },
      {
        label: '2. drawDungeonTileInternal explored 1F altar floor seal (0.78 alpha)',
        run: (ctx) =>
          drawDungeonTile(
            ctx,
            { floor: 1, gridX: 1, gridY: 1, walkable: true, fog: 'explored', marker: 'altar', hasLantern: false },
            0,
            0,
            48,
            0.5,
          ),
        throwSpec: { op: 'stroke', matchAlpha: (a) => Math.abs(a - callerAlpha * 0.78) < 1e-4 },
      },
      {
        label: '3. drawFloorRoomSeal visible 3F boss pulsing aura/ring',
        run: (ctx) =>
          drawDungeonTile(
            ctx,
            { floor: 3, gridX: 2, gridY: 1, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false },
            0,
            0,
            48,
            0.5,
          ),
        throwSpec: { op: 'fill' },
      },
      {
        label: '4. drawLanternLightPool visible 3F plain lantern tile (gradient fallback)',
        run: (ctx) =>
          drawDungeonTile(
            ctx,
            { floor: 3, gridX: 2, gridY: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
            0,
            0,
            48,
            0.5,
          ),
        throwSpec: { op: 'fill' },
      },
      {
        label: '5. drawDungeonTileInternal explored 3F secret wall seal (0.78 alpha)',
        run: (ctx) =>
          drawDungeonTile(
            ctx,
            { floor: 3, gridX: 1, gridY: 0, walkable: false, fog: 'explored', marker: 'secret', hasLantern: false },
            0,
            0,
            48,
            0.5,
          ),
        throwSpec: { op: 'stroke', matchAlpha: (a) => Math.abs(a - callerAlpha * 0.78) < 1e-4 },
      },
      {
        label: '6. drawWallRoomSeal visible 5F boss wall pulsing aura',
        run: (ctx) =>
          drawDungeonTile(
            ctx,
            { floor: 5, gridX: 2, gridY: 0, walkable: false, fog: 'visible', marker: 'boss', hasLantern: false },
            0,
            0,
            48,
            0.5,
          ),
        throwSpec: { op: 'fill' },
      },
      {
        label: '7. drawDoorwayThresholdSill explored 3F sill (0.62 alpha)',
        run: (ctx) =>
          drawCorridorDepthPass(
            ctx,
            grid.cells,
            grid.gridCells,
            grid.width,
            grid.height,
            grid.lookup,
            0,
            0,
            48,
            3,
          ),
        throwSpec: { op: 'stroke', matchAlpha: (a) => Math.abs(a - callerAlpha * 0.62) < 1e-4 },
      },
      {
        label: '8. renderStaticTilesToContext Pass 2a explored wall seal (0.78 alpha)',
        run: (ctx) =>
          drawStaticDungeonPass(
            ctx,
            staticExploredWallCells,
            grid.gridCells,
            grid.width,
            grid.height,
            grid.lookup,
            0,
            0,
            48,
            3,
          ),
        throwSpec: { op: 'stroke', matchAlpha: (a) => Math.abs(a - callerAlpha * 0.78) < 1e-4 },
      },
      {
        label: '9. drawPatrolLanternBeacon aura disc (nested try/finally)',
        run: (ctx) => drawPatrolLanternBeacon(ctx, 100, 100, 48, FLOOR_THEMES[3], 0.4, 0, 1),
        throwSpec: { op: 'fill', matchAlpha: (a) => a < callerAlpha * 0.3 },
      },
      {
        label: '10. drawPlayerToken compass halo ring',
        run: (ctx) => drawPlayerToken(ctx, 100, 100, 48, 0.4),
        throwSpec: { op: 'stroke' },
      },
      {
        label: '11. drawCorrodeTideOverlayInternal calm (0.58 alpha stroke)',
        run: (ctx) =>
          drawCorrodeTideOverlay(
            ctx,
            { phase: 'calm', floodedMask: directFloodedMask },
            grid.width,
            grid.height,
            visibleWalkableForTide,
            0,
            0,
            48,
            FLOOR_THEMES[4],
            0.65,
            grid.gridCells,
            grid.lookup,
            grid.cells,
          ),
        throwSpec: { op: 'stroke', matchAlpha: (a) => Math.abs(a - callerAlpha * 0.58) < 1e-4 },
      },
      {
        label: '12. drawCorrodeTideOverlayInternal warning Layer 1 wash (fill)',
        run: (ctx) =>
          drawCorrodeTideOverlay(
            ctx,
            { phase: 'warning', floodedMask: directFloodedMask },
            grid.width,
            grid.height,
            visibleWalkableForTide,
            0,
            0,
            48,
            FLOOR_THEMES[4],
            0.65,
            grid.gridCells,
            grid.lookup,
            grid.cells,
          ),
        throwSpec: { op: 'fill', matchAlpha: (a) => a < callerAlpha * 0.2 },
      },
      {
        label: '13. drawCorrodeTideOverlayInternal warning Layer 2 brackets (stroke)',
        run: (ctx) =>
          drawCorrodeTideOverlay(
            ctx,
            { phase: 'warning', floodedMask: directFloodedMask },
            grid.width,
            grid.height,
            visibleWalkableForTide,
            0,
            0,
            48,
            FLOOR_THEMES[4],
            0.65,
            grid.gridCells,
            grid.lookup,
            grid.cells,
          ),
        throwSpec: { op: 'stroke', matchAlpha: (a) => a >= callerAlpha * 0.55 && a <= callerAlpha * 0.85 },
      },
      {
        label: '14. drawCorrodeTideOverlayInternal surge Layer 3 ripples (stroke)',
        run: (ctx) =>
          drawCorrodeTideOverlay(
            ctx,
            { phase: 'surge', floodedMask: directFloodedMask },
            grid.width,
            grid.height,
            visibleWalkableForTide,
            0,
            0,
            48,
            FLOOR_THEMES[4],
            0.65,
            grid.gridCells,
            grid.lookup,
            grid.cells,
          ),
        throwSpec: { op: 'stroke', matchAlpha: (a) => a >= callerAlpha * 0.35 && a <= callerAlpha * 0.6 },
      },
    ];

    for (const sc of scenarios) {
      const expectedErr = `simulated ${sc.throwSpec.op} failure`;

      // 5a. Non-snapshotting writable stub: MUST throw while alpha is mutated AND unwind to callerAlpha + saveDepth === 0
      const writableRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
        includeDrawImage: false,
        throwWhenAlphaMutated: sc.throwSpec,
      });
      expect(() => sc.run(writableRec.ctx), `${sc.label} (writable)`).toThrow(expectedErr);
      const writableThrownAlpha = writableRec.getAlphaAtThrow();
      expect(writableThrownAlpha, `${sc.label} (writable): throw must fire while globalAlpha is mutated`).not.toBeNull();
      expect(
        Math.abs((writableThrownAlpha ?? callerAlpha) - callerAlpha),
        `${sc.label} (writable): globalAlpha at throw must differ from callerAlpha`,
      ).toBeGreaterThan(1e-4);
      expect(writableRec.counts.save, `${sc.label} (writable): save/restore`).toBe(writableRec.counts.restore);
      expect(writableRec.getSaveDepth(), `${sc.label} (writable): saveDepth`).toBe(0);
      expect(
        writableRec.ctx.globalAlpha,
        `${sc.label} (writable): globalAlpha must unwind to callerAlpha`,
      ).toBeCloseTo(callerAlpha, 6);

      // 5b. Throwing globalAlpha setter + mid-draw throw: MUST hit finally setter during unwind, swallow setter throw,
      //     preserve original draw error, AND still balance ctx.save()/ctx.restore()!
      const hostileRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
        includeDrawImage: false,
        hostileMode: 'throwing-setter-only',
        throwWhenAlphaMutated: sc.throwSpec,
      });
      expect(() => sc.run(hostileRec.ctx), `${sc.label} (hostile setter)`).toThrow(expectedErr);
      const hostileThrownAlpha = hostileRec.getAlphaAtThrow();
      expect(hostileThrownAlpha, `${sc.label} (hostile setter): throw must fire inside mutated-alpha section`).not.toBeNull();
      expect(
        Math.abs((hostileThrownAlpha ?? callerAlpha) - callerAlpha),
        `${sc.label} (hostile setter): attempted alpha at throw must differ from callerAlpha`,
      ).toBeGreaterThan(1e-4);
      expect(
        hostileRec.getSetterThrowsAfterDrawError(),
        `${sc.label} (hostile setter): finally block must attempt writeSafeGlobalAlpha restore during unwind`,
      ).toBeGreaterThan(0);
      expect(hostileRec.counts.save, `${sc.label} (hostile setter): save/restore`).toBe(
        hostileRec.counts.restore,
      );
      expect(hostileRec.getSaveDepth(), `${sc.label} (hostile setter): saveDepth`).toBe(0);
    }
  });

  it('6. source guard: zero raw .globalAlpha reads/writes remain in src/render/tiles.ts outside readSafeGlobalAlpha/writeSafeGlobalAlpha', () => {
    const tilesPath = resolve(process.cwd(), 'src/render/tiles.ts');
    const source = readFileSync(tilesPath, 'utf8');
    // Strip block and line comments so prose comments mentioning globalAlpha are ignored.
    const codeOnly = source
      .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
      .replace(/\/\/[^\n]*/g, '');
    const lines = codeOnly.split('\n');

    const rawOffenders: string[] = [];
    const seenSafeHelpers = new Set<string>();
    let insideSafeHelper = false;
    let braceDepth = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      const helperMatch = /^function (readSafeGlobalAlpha|writeSafeGlobalAlpha)\b/.exec(line.trim());
      if (helperMatch !== null) {
        const helperName = helperMatch[1];
        if (helperName !== undefined) {
          seenSafeHelpers.add(helperName);
        }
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
      if (/\.globalAlpha\b/.test(line)) {
        rawOffenders.push(`L${i + 1}: ${line.trim()}`);
      }
    }

    expect(seenSafeHelpers).toEqual(new Set(['readSafeGlobalAlpha', 'writeSafeGlobalAlpha']));
    expect(
      rawOffenders,
      `Found raw .globalAlpha accesses outside readSafeGlobalAlpha/writeSafeGlobalAlpha:\n${rawOffenders.join('\n')}`,
    ).toEqual([]);
  });
});
