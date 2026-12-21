import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TILE_METRICS, VIEWPORT } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  BELL_NODAL_AMETHYST_POOL,
  BELL_NODAL_CHIME_FILIGREE,
  COURTYARD_HEARTH_AMBER_WASH,
  COURTYARD_HEARTH_BRONZE_FILLET,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_CADENCE_WELL,
  disposeTileCaches,
  drawBellGalleryNodalResonanceOverlay,
  drawBellGalleryResonanceOverlay,
  drawCourtyardHearthGlowOverlay,
  drawCourtyardLanternMotesOverlay,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  drawSealCourtCadenceOverlay,
  drawSteleCloisterJadeVeilOverlay,
  drawSteleCloisterMistDriftOverlay,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;

interface RecordedOp {
  readonly kind: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly alpha: number;
  readonly cx: number;
  readonly cy: number;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly nonFiniteCalls: string[];
  getSaveDepth: () => number;
  reset: () => void;
}

function createRecorder(opts?: {
  readonly onFill?: (fillIndex: number) => void;
  readonly throwOnFillAt?: number;
}): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  const nonFiniteCalls: string[] = [];
  let saveDepth = 0;
  let fillCount = 0;
  let fillStyleValue = '#000000';
  let strokeStyleValue = '#000000';
  let alphaValue = 1;
  let lineWidthValue = 1;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  const stateStack: Array<{
    fillStyle: string;
    strokeStyle: string;
    alpha: number;
    lineWidth: number;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }> = [];
  let pathPoints: Array<{ readonly x: number; readonly y: number }> = [];

  const checkNums = (op: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFiniteCalls.push(`${op}(${vals.join(',')})`);
      }
    }
  };

  const toWorld = (x: number, y: number): { readonly x: number; readonly y: number } => ({
    x: tx + x * sx,
    y: ty + y * sy,
  });

  const recordPathOp = (kind: 'fill' | 'stroke'): void => {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of pathPoints) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const cx = Number.isFinite(minX) ? (minX + maxX) * 0.5 : Number.NaN;
    const cy = Number.isFinite(minY) ? (minY + maxY) * 0.5 : Number.NaN;
    ops.push({
      kind,
      style: kind === 'fill' ? fillStyleValue : strokeStyleValue,
      alpha: alphaValue,
      cx,
      cy,
    });
  };

  const rawCtx: Record<string, unknown> = {
    get fillStyle(): string {
      return fillStyleValue;
    },
    set fillStyle(v: unknown) {
      fillStyleValue = typeof v === 'string' ? v : '[gradient]';
    },
    get strokeStyle(): string {
      return strokeStyleValue;
    },
    set strokeStyle(v: unknown) {
      strokeStyleValue = typeof v === 'string' ? v : '[gradient]';
    },
    get lineWidth(): number {
      return lineWidthValue;
    },
    set lineWidth(v: number) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        lineWidthValue = v;
      }
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    globalCompositeOperation: 'source-over',
    setLineDash(): void {},
    save(): void {
      saveDepth += 1;
      stateStack.push({
        fillStyle: fillStyleValue,
        strokeStyle: strokeStyleValue,
        alpha: alphaValue,
        lineWidth: lineWidthValue,
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stateStack.pop();
      if (prev !== undefined) {
        fillStyleValue = prev.fillStyle;
        strokeStyleValue = prev.strokeStyle;
        alphaValue = prev.alpha;
        lineWidthValue = prev.lineWidth;
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
      }
    },
    translate(dx: number, dy: number): void {
      checkNums('translate', dx, dy);
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(kx: number, ky: number): void {
      checkNums('scale', kx, ky);
      sx *= kx;
      sy *= ky;
    },
    beginPath(): void {
      pathPoints = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkNums('moveTo', x, y);
      pathPoints.push(toWorld(x, y));
    },
    lineTo(x: number, y: number): void {
      checkNums('lineTo', x, y);
      pathPoints.push(toWorld(x, y));
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkNums('quadraticCurveTo', cpx, cpy, x, y);
      pathPoints.push(toWorld(cpx, cpy), toWorld(x, y));
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkNums('rect', x, y, w, h);
      pathPoints.push(toWorld(x, y), toWorld(x + w, y + h));
    },
    arc(cx: number, cy: number, r: number): void {
      checkNums('arc', cx, cy, r);
      pathPoints.push(toWorld(cx - r, cy - r), toWorld(cx + r, cy + r));
    },
    clip(): void {},
    fill(): void {
      fillCount += 1;
      if (opts?.throwOnFillAt === fillCount) {
        throw new Error(`injected fill failure #${fillCount}`);
      }
      if (opts?.onFill !== undefined) {
        opts.onFill(fillCount);
      }
      recordPathOp('fill');
    },
    stroke(): void {
      recordPathOp('stroke');
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkNums('fillRect', x, y, w, h);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      ops.push({
        kind: 'fillRect',
        style: fillStyleValue,
        alpha: alphaValue,
        cx: (p0.x + p1.x) * 0.5,
        cy: (p0.y + p1.y) * 0.5,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkNums('strokeRect', x, y, w, h);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      ops.push({
        kind: 'strokeRect',
        style: strokeStyleValue,
        alpha: alphaValue,
        cx: (p0.x + p1.x) * 0.5,
        cy: (p0.y + p1.y) * 0.5,
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkNums('clearRect', x, y, w, h);
    },
    drawImage(_img: unknown, x: number, y: number): void {
      checkNums('drawImage', x, y);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkNums('createLinearGradient', x0, y0, x1, y1);
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      checkNums('createRadialGradient', x0, y0, r0, x1, y1, r1);
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
  };

  Object.defineProperty(rawCtx, ALPHA_PROP, {
    enumerable: true,
    configurable: true,
    get(): number {
      return alphaValue;
    },
    set(v: number): void {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
        alphaValue = v;
      }
    },
  });

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    ops,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      nonFiniteCalls.length = 0;
      fillCount = 0;
    },
  };
}

function makeCell(
  x: number,
  y: number,
  overrides?: Partial<DungeonRenderCell>,
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: true,
    fog: 'visible',
    marker: 'none',
    hasLantern: false,
    ...overrides,
  };
}

function makeReentrantSconce(
  x: number,
  y: number,
  onSecondOrFirstRead: (readCount: number) => void,
): DungeonRenderCell {
  let reads = 0;
  return {
    get x(): number {
      reads += 1;
      onSecondOrFirstRead(reads);
      return x;
    },
    y,
    walkable: false,
    fog: 'visible',
    marker: 'none',
    hasLantern: true,
  };
}

function buildValidGridView(floor: FloorNumber): DungeonRenderView {
  const w = 9;
  const h = 7;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const isBorder = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      const isSconce = y === 0 && (x === 3 || x === 5);
      cells.push(
        makeCell(x, y, {
          walkable: !isBorder,
          fog: 'visible',
          hasLantern: isSconce,
          marker: x === 4 && y === 3 ? 'sanctuary' : 'none',
        }),
      );
    }
  }
  return {
    floor,
    width: w,
    height: h,
    cells,
    playerX: 4,
    playerY: 4,
  };
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

afterEach(() => {
  releaseTileFloorCache();
  disposeTileCaches();
});

// =============================================================================
// 1. [R169-3 Part A] 1F Hearth & 1F Motes Exact-Int -1 Sconce Target Tombstones
// =============================================================================

describe('[R169-3 Part A] 1F Hearth & 1F Motes exact-int -1 blocked sconce target tombstones', () => {
  it('1a. standalone 1F Hearth & 1F Motes block fractional (1.2, 2) hijacking when exact (1, 2) is wall/hidden/explored in both orders, and preserve S>E fallback', () => {
    const sconce11 = [makeCell(1, 1, { walkable: false, hasLantern: true, fog: 'visible' })];

    for (const badOverride of [
      { walkable: false },
      { fog: 'hidden' as const },
      { fog: 'explored' as const },
    ] as const) {
      for (const order of ['exact-first', 'frac-first'] as const) {
        const southPair =
          order === 'exact-first'
            ? [
                makeCell(1, 2, { ...badOverride, isCorridor: true }),
                makeCell(1.2, 2, { isCorridor: true }),
              ]
            : [
                makeCell(1.2, 2, { isCorridor: true }),
                makeCell(1, 2, { ...badOverride, isCorridor: true }),
              ];

        // Without East neighbor -> 0 ops on BOTH 1F Hearth and 1F Motes
        const hearthBlock = createRecorder();
        drawCourtyardHearthGlowOverlay(
          hearthBlock.ctx,
          southPair,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[1],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          sconce11,
        );
        expect(
          hearthBlock.ops.length,
          `1F Hearth exact blocked South ${JSON.stringify(badOverride)} (${order}) must emit 0 ops`,
        ).toBe(0);

        const motesBlock = createRecorder();
        drawCourtyardLanternMotesOverlay(
          motesBlock.ctx,
          southPair,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[1],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          sconce11,
        );
        expect(
          motesBlock.ops.length,
          `1F Motes exact blocked South ${JSON.stringify(badOverride)} (${order}) must emit 0 ops`,
        ).toBe(0);

        // With eligible East neighbor (2, 1) (odd-parity non-plinth!) -> S>E fallback projects onto (2, 1)
        const withEast = [...southPair, makeCell(2, 1, { isCorridor: true })];

        const hearthFb = createRecorder();
        drawCourtyardHearthGlowOverlay(
          hearthFb.ctx,
          withEast,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[1],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          sconce11,
        );
        const hearthFills = hearthFb.ops.filter(
          (o) => o.kind === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH,
        );
        expect(
          hearthFills.length,
          `1F Hearth S>E fallback with blocked South ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(1);
        expect(hearthFills[0]?.cx).toBeCloseTo(2.5 * TILE_SIZE, 3);
        expect(hearthFills[0]?.cy).toBeCloseTo(1.5 * TILE_SIZE, 3);

        const motesFb = createRecorder();
        drawCourtyardLanternMotesOverlay(
          motesFb.ctx,
          withEast,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[1],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          sconce11,
        );
        expect(
          motesFb.ops.length,
          `1F Motes S>E fallback with blocked South ${JSON.stringify(badOverride)} (${order})`,
        ).toBeGreaterThan(0);
        for (const op of motesFb.ops) {
          expect(op.cx).toBeGreaterThan(2.0 * TILE_SIZE);
          expect(op.cx).toBeLessThan(3.0 * TILE_SIZE);
          expect(op.cy).toBeGreaterThan(1.0 * TILE_SIZE);
          expect(op.cy).toBeLessThan(2.0 * TILE_SIZE);
        }
      }
    }

    // Last-wins exact [visible, blocked] blocks fractional; [blocked, visible] projects onto exact (1, 2)
    const lastWinsBlock = [
      makeCell(1, 2, { isCorridor: true }),
      makeCell(1, 2, { walkable: false, isCorridor: true }),
      makeCell(1.2, 2, { isCorridor: true }),
    ];
    const lwHearthBlock = createRecorder();
    drawCourtyardHearthGlowOverlay(
      lwHearthBlock.ctx,
      lastWinsBlock,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      sconce11,
    );
    expect(lwHearthBlock.ops.length).toBe(0);

    const lastWinsRecover = [
      makeCell(1, 2, { walkable: false, isCorridor: true }),
      makeCell(1, 2, { isCorridor: true }),
      makeCell(1.2, 2, { isCorridor: true }),
    ];
    const lwHearthRecover = createRecorder();
    drawCourtyardHearthGlowOverlay(
      lwHearthRecover.ctx,
      lastWinsRecover,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      sconce11,
    );
    const recoverFills = lwHearthRecover.ops.filter(
      (o) => o.kind === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH,
    );
    expect(recoverFills.length).toBe(1);
    expect(recoverFills[0]?.cx).toBeCloseTo(1.5 * TILE_SIZE, 3);
    expect(recoverFills[0]?.cy).toBeCloseTo(2.5 * TILE_SIZE, 3);
  });

  it('1b. non-grid drawDungeonViewport blocks fractional sconce target hijacking across 1F, 3F, and 5F, and steady valid-grid viewport incurs 0 Map.prototype.set calls', () => {
    for (const badOverride of [{ walkable: false }, { fog: 'hidden' as const }] as const) {
      for (const order of ['exact-first', 'frac-first'] as const) {
        const pair =
          order === 'exact-first'
            ? [
                makeCell(1, 2, { ...badOverride, isCorridor: true }),
                makeCell(1.2, 2, { isCorridor: true }),
              ]
            : [
                makeCell(1.2, 2, { isCorridor: true }),
                makeCell(1, 2, { ...badOverride, isCorridor: true }),
              ];

        const baseCells = [
          makeCell(1, 1, { walkable: false, hasLantern: true, fog: 'visible' }),
          ...pair,
        ];

        // 1F viewport (Hearth amber wash + Motes bright core)
        const vp1 = createRecorder();
        drawDungeonViewport(
          vp1.ctx,
          { floor: 1, width: 8, height: 8, cells: baseCells, playerX: 6, playerY: 6 },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(
          vp1.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH).length,
          `1F viewport Hearth blocked South ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);
        expect(
          vp1.ops.filter(
            (o) => o.style === FLOOR_THEMES[1].palette.lanternCoreBright && o.alpha <= 0.4,
          ).length,
          `1F viewport Motes blocked South ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);
        expect(
          vp1.ops.filter(
            (o) => o.style === FLOOR_THEMES[1].palette.lanternCorePrimary && o.alpha <= 0.12,
          ).length,
          `1F viewport Motes halo blocked South ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);

        // 3F viewport (Seal Cadence fillet)
        const vp3 = createRecorder();
        drawDungeonViewport(
          vp3.ctx,
          { floor: 3, width: 8, height: 8, cells: baseCells, playerX: 6, playerY: 6 },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(
          vp3.ops.filter((o) => o.style === SEAL_COURT_CADENCE_FILLET).length,
          `3F viewport Seal Cadence blocked South ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);

        // 5F viewport (Bell Nodal filigree)
        const pair5 =
          order === 'exact-first'
            ? [makeCell(1, 2, { ...badOverride, marker: 'altar' }), makeCell(1.2, 2, { marker: 'altar' })]
            : [makeCell(1.2, 2, { marker: 'altar' }), makeCell(1, 2, { ...badOverride, marker: 'altar' })];
        const vp5 = createRecorder();
        drawDungeonViewport(
          vp5.ctx,
          {
            floor: 5,
            width: 8,
            height: 8,
            cells: [makeCell(1, 1, { walkable: false, hasLantern: true, fog: 'visible' }), ...pair5],
            playerX: 6,
            playerY: 6,
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(
          vp5.ops.filter((o) => o.style === BELL_NODAL_CHIME_FILIGREE).length,
          `5F viewport Bell Nodal blocked South ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);
      }
    }

    // Steady valid-grid viewport on 1F, 3F, 5F: strictly 0 Map.prototype.set calls
    for (const floor of [1, 3, 5] as const) {
      releaseTileFloorCache();
      const view = buildValidGridView(floor);
      const rec = createRecorder();
      // Warmup frame
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      rec.reset();

      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      try {
        drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.75, {
          skipPlayerToken: true,
        });
        expect(
          mapSetSpy,
          `${floor}F steady valid-grid viewport must incur 0 Map.prototype.set calls`,
        ).not.toHaveBeenCalled();
      } finally {
        mapSetSpy.mockRestore();
      }
    }
  });
});

// =============================================================================
// 2. [R67-1 #1] 1F Hearth & 1F Motes Player Loop Exact-Int Blocked Tombstones
// =============================================================================

describe('[R67-1 #1] 1F Hearth & 1F Motes player loop exact-int blocked tombstones', () => {
  it('2a. standalone & non-grid viewport block co-rounded fractional (4.2, 5) player tile when exact (4, 5) is blocked in both orders', () => {
    for (const badOverride of [
      { walkable: false },
      { fog: 'hidden' as const },
      { fog: 'explored' as const },
    ] as const) {
      for (const order of ['exact-first', 'frac-first'] as const) {
        const pair =
          order === 'exact-first'
            ? [
                makeCell(4, 5, { ...badOverride, isCorridor: true }),
                makeCell(4.2, 5, { isCorridor: true }),
              ]
            : [
                makeCell(4.2, 5, { isCorridor: true }),
                makeCell(4, 5, { ...badOverride, isCorridor: true }),
              ];

        const hRec = createRecorder();
        drawCourtyardHearthGlowOverlay(
          hRec.ctx,
          pair,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[1],
          0.5,
          4,
          5,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          hRec.ops.length,
          `1F Hearth player exact blocked ${JSON.stringify(badOverride)} (${order}) must emit 0 ops`,
        ).toBe(0);

        const mRec = createRecorder();
        drawCourtyardLanternMotesOverlay(
          mRec.ctx,
          pair,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[1],
          0.5,
          4,
          5,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          mRec.ops.length,
          `1F Motes player exact blocked ${JSON.stringify(badOverride)} (${order}) must emit 0 ops`,
        ).toBe(0);

        const vpRec = createRecorder();
        drawDungeonViewport(
          vpRec.ctx,
          { floor: 1, width: 8, height: 8, cells: pair, playerX: 4, playerY: 5 },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(
          vpRec.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH).length,
          `1F viewport Hearth player exact blocked ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);
        expect(
          vpRec.ops.filter((o) => o.style === FLOOR_THEMES[1].palette.lanternCoreBright).length,
          `1F viewport Motes player exact blocked ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);
      }
    }
  });
});

// =============================================================================
// 3. [R67-1 #2] All-4-Overlay Focal & Ambient Exact-Int Blocked Tombstones
// =============================================================================

describe('[R67-1 #2] All-4-overlay focal & ambient exact-int blocked tombstones', () => {
  it('3a. focal (4.2, 5) is blocked by exact wall/hidden (4, 5) in both orders across 1F Hearth, 1F Motes, 3F Seal Cadence, and 5F Bell Nodal', () => {
    for (const badOverride of [{ walkable: false }, { fog: 'hidden' as const }] as const) {
      for (const order of ['exact-first', 'frac-first'] as const) {
        const focalFrac = makeCell(4.2, 5, { hasLantern: true, marker: 'sanctuary' });
        const exactBlocked = makeCell(4, 5, badOverride);
        const cells = order === 'exact-first' ? [exactBlocked, focalFrac] : [focalFrac, exactBlocked];

        const hRec = createRecorder();
        drawCourtyardHearthGlowOverlay(
          hRec.ctx,
          cells,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[1],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          hRec.ops.length,
          `1F Hearth focal exact blocked ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);

        const mRec = createRecorder();
        drawCourtyardLanternMotesOverlay(
          mRec.ctx,
          cells,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[1],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          mRec.ops.length,
          `1F Motes focal exact blocked ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);

        const cRec = createRecorder();
        drawSealCourtCadenceOverlay(
          cRec.ctx,
          cells,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[3],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          cRec.ops.filter((o) => o.style === SEAL_COURT_CADENCE_FILLET).length,
          `3F Seal Cadence focal exact blocked ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);

        const bRec = createRecorder();
        drawBellGalleryNodalResonanceOverlay(
          bRec.ctx,
          cells,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[5],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          bRec.ops.filter((o) => o.style === BELL_NODAL_CHIME_FILIGREE).length,
          `5F Bell Nodal focal exact blocked ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);

        // Non-grid viewport parity across 1F, 3F, 5F
        const vp1 = createRecorder();
        drawDungeonViewport(
          vp1.ctx,
          { floor: 1, width: 8, height: 8, cells, playerX: 7, playerY: 7 },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(vp1.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH).length).toBe(0);
        expect(
          vp1.ops.filter(
            (o) => o.style === FLOOR_THEMES[1].palette.lanternCoreBright && o.alpha <= 0.4,
          ).length,
        ).toBe(0);
        expect(
          vp1.ops.filter(
            (o) => o.style === FLOOR_THEMES[1].palette.lanternCorePrimary && o.alpha <= 0.12,
          ).length,
        ).toBe(0);

        const vp3 = createRecorder();
        drawDungeonViewport(
          vp3.ctx,
          { floor: 3, width: 8, height: 8, cells, playerX: 7, playerY: 7 },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(vp3.ops.filter((o) => o.style === SEAL_COURT_CADENCE_FILLET).length).toBe(0);

        const vp5 = createRecorder();
        drawDungeonViewport(
          vp5.ctx,
          { floor: 5, width: 8, height: 8, cells, playerX: 7, playerY: 7 },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(vp5.ops.filter((o) => o.style === BELL_NODAL_CHIME_FILIGREE).length).toBe(0);
      }
    }

    // 3F & 5F exact boss (and 3F exact exit) also block co-rounded fractional focal in both orders
    for (const order of ['exact-first', 'frac-first'] as const) {
      const focalFrac = makeCell(4.2, 5, { hasLantern: true, marker: 'sanctuary' });
      const bossExact = makeCell(4, 5, { marker: 'boss' });
      const bossPair = order === 'exact-first' ? [bossExact, focalFrac] : [focalFrac, bossExact];

      const cBoss = createRecorder();
      drawSealCourtCadenceOverlay(
        cBoss.ctx,
        bossPair,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      expect(cBoss.ops.filter((o) => o.style === SEAL_COURT_CADENCE_FILLET).length).toBe(0);

      const bBoss = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        bBoss.ctx,
        bossPair,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[5],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      expect(bBoss.ops.filter((o) => o.style === BELL_NODAL_CHIME_FILIGREE).length).toBe(0);
    }
  });

  it('3b. ambient fractional (gx+0.2, gy) is blocked by exact wall/hidden (gx, gy) in both orders across 3F Seal Cadence, 5F Bell Nodal, 1F Hearth, and 1F Motes', () => {
    // Find a verified 5F Bell Nodal ambient anchor & verified 1F plinth anchor
    let anchor5x = 4;
    let anchor5y = 4;
    for (let x = 2; x <= 10; x += 2) {
      const probe = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        probe.ctx,
        [makeCell(x, 4)],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[5],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      if (probe.ops.some((o) => o.style === BELL_NODAL_CHIME_FILIGREE)) {
        anchor5x = x;
        anchor5y = 4;
        break;
      }
    }
    let anchor1x = 3;
    let anchor1y = 3;
    for (let x = 2; x <= 10; x += 1) {
      const probe = createRecorder();
      drawCourtyardHearthGlowOverlay(
        probe.ctx,
        [makeCell(x, 3)],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      if (probe.ops.some((o) => o.style === COURTYARD_HEARTH_AMBER_WASH)) {
        anchor1x = x;
        anchor1y = 3;
        break;
      }
    }

    for (const badOverride of [{ walkable: false }, { fog: 'hidden' as const }] as const) {
      for (const order of ['exact-first', 'frac-first'] as const) {
        // 3F Seal Cadence even-parity (4, 4)
        const pair3 =
          order === 'exact-first'
            ? [makeCell(4, 4, badOverride), makeCell(4.2, 4)]
            : [makeCell(4.2, 4), makeCell(4, 4, badOverride)];
        const rec3 = createRecorder();
        drawSealCourtCadenceOverlay(
          rec3.ctx,
          pair3,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[3],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          rec3.ops.filter((o) => o.style === SEAL_COURT_CADENCE_WELL).length,
          `3F Seal Cadence ambient exact blocked ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);

        // 5F Bell Nodal verified anchor (anchor5x, anchor5y)
        const pair5 =
          order === 'exact-first'
            ? [makeCell(anchor5x, anchor5y, badOverride), makeCell(anchor5x + 0.2, anchor5y)]
            : [makeCell(anchor5x + 0.2, anchor5y), makeCell(anchor5x, anchor5y, badOverride)];
        const rec5 = createRecorder();
        drawBellGalleryNodalResonanceOverlay(
          rec5.ctx,
          pair5,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[5],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          rec5.ops.filter((o) => o.style === BELL_NODAL_AMETHYST_POOL).length,
          `5F Bell Nodal ambient exact blocked ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);

        // 1F Hearth & 1F Motes verified plinth anchor (anchor1x, anchor1y)
        const pair1 =
          order === 'exact-first'
            ? [makeCell(anchor1x, anchor1y, badOverride), makeCell(anchor1x + 0.2, anchor1y)]
            : [makeCell(anchor1x + 0.2, anchor1y), makeCell(anchor1x, anchor1y, badOverride)];
        const rec1h = createRecorder();
        drawCourtyardHearthGlowOverlay(
          rec1h.ctx,
          pair1,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[1],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          rec1h.ops.length,
          `1F Hearth ambient exact blocked ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);

        const rec1m = createRecorder();
        drawCourtyardLanternMotesOverlay(
          rec1m.ctx,
          pair1,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[1],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          rec1m.ops.length,
          `1F Motes ambient exact blocked ${JSON.stringify(badOverride)} (${order})`,
        ).toBe(0);
      }
    }
  });
});

// =============================================================================
// 4. [R67-1 #3] Distinct Fractional Sconce Key Isolation
// =============================================================================

describe('[R67-1 #3] Distinct fractional sconces never collide via rounded bucket key', () => {
  it('4a. [visible(4.2, 4), hidden(4.3, 4)] preserves visible (4.2, 4) while exact dup [4.2, 4.2] & exact int [4, 4] tombstone across all 4 overlays', () => {
    const distinctPair = [
      makeCell(4.2, 4, { walkable: false, fog: 'visible', hasLantern: true }),
      makeCell(4.3, 4, { walkable: false, fog: 'hidden', hasLantern: true }),
    ];
    const exactFracDup = [
      makeCell(4.2, 4, { walkable: false, fog: 'visible', hasLantern: true }),
      makeCell(4.2, 4, { walkable: false, fog: 'hidden', hasLantern: true }),
    ];
    const exactIntTomb = [
      makeCell(4.2, 4, { walkable: false, fog: 'visible', hasLantern: true }),
      makeCell(4, 4, { walkable: false, fog: 'hidden', hasLantern: true }),
    ];

    const floor1Target = [makeCell(4, 5, { isCorridor: true })];
    const floor3Target = [makeCell(4, 5, { marker: 'none' })]; // odd-parity -> no ambient
    const floor5Target = [makeCell(4, 5, { marker: 'altar' })]; // altar -> non-focal/non-ambient

    // 1) Distinct fractional siblings -> ALL 4 overlays emit!
    const hDistinct = createRecorder();
    drawCourtyardHearthGlowOverlay(
      hDistinct.ctx,
      floor1Target,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      distinctPair,
    );
    expect(
      hDistinct.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH).length,
      '1F Hearth distinct fractional sconces [4.2 visible, 4.3 hidden] must emit',
    ).toBe(1);

    const mDistinct = createRecorder();
    drawCourtyardLanternMotesOverlay(
      mDistinct.ctx,
      floor1Target,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      distinctPair,
    );
    expect(
      mDistinct.ops.length,
      '1F Motes distinct fractional sconces [4.2 visible, 4.3 hidden] must emit',
    ).toBeGreaterThan(0);

    const cDistinct = createRecorder();
    drawSealCourtCadenceOverlay(
      cDistinct.ctx,
      floor3Target,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      distinctPair,
    );
    expect(
      cDistinct.ops.filter((o) => o.style === SEAL_COURT_CADENCE_FILLET).length,
      '3F Seal Cadence distinct fractional sconces [4.2 visible, 4.3 hidden] must emit',
    ).toBe(1);

    const bDistinct = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      bDistinct.ctx,
      floor5Target,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      distinctPair,
    );
    expect(
      bDistinct.ops.filter((o) => o.style === BELL_NODAL_CHIME_FILIGREE).length,
      '5F Bell Nodal distinct fractional sconces [4.2 visible, 4.3 hidden] must emit',
    ).toBe(1);

    // 2) Exact fractional dup [4.2, 4.2] & exact integer tombstone [4.2, 4] -> ALL 4 emit 0!
    for (const [label, sconces] of [
      ['exact fractional dup', exactFracDup],
      ['exact int tombstone', exactIntTomb],
    ] as const) {
      const h = createRecorder();
      drawCourtyardHearthGlowOverlay(
        h.ctx,
        floor1Target,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        sconces,
      );
      expect(h.ops.length, `1F Hearth ${label}`).toBe(0);

      const m = createRecorder();
      drawCourtyardLanternMotesOverlay(
        m.ctx,
        floor1Target,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        sconces,
      );
      expect(m.ops.length, `1F Motes ${label}`).toBe(0);

      const c = createRecorder();
      drawSealCourtCadenceOverlay(
        c.ctx,
        floor3Target,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        sconces,
      );
      expect(c.ops.length, `3F Seal Cadence ${label}`).toBe(0);

      const b = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        b.ctx,
        floor5Target,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[5],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        sconces,
      );
      expect(b.ops.length, `5F Bell Nodal ${label}`).toBe(0);
    }
  });
});

// =============================================================================
// 5. [R169-3 Part B] SCRATCH_SCONCE_TARGET_* & Overlay Scratch Re-entrancy
// =============================================================================

describe('[R169-3 Part B] SCRATCH_SCONCE_TARGET_* & overlay scratch re-entrancy isolation', () => {
  const twoFloor1Targets = [
    makeCell(2, 3, { isCorridor: true }),
    makeCell(5, 3, { isCorridor: true }),
  ];
  const twoFloor3Targets = [
    makeCell(2, 3, { marker: 'none' }),
    makeCell(5, 2, { marker: 'none' }),
  ];
  const twoFloor5Targets = [
    makeCell(2, 3, { marker: 'altar' }),
    makeCell(5, 3, { marker: 'altar' }),
  ];

  const runClean1fHearth = (): number => {
    const rec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      rec.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeCell(5, 2, { walkable: false, fog: 'visible', hasLantern: true }),
      ],
    );
    return rec.ops.length;
  };

  const runClean1fMotes = (): number => {
    const rec = createRecorder();
    drawCourtyardLanternMotesOverlay(
      rec.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeCell(5, 2, { walkable: false, fog: 'visible', hasLantern: true }),
      ],
    );
    return rec.ops.length;
  };

  const runClean3fCadence = (): number => {
    const rec = createRecorder();
    drawSealCourtCadenceOverlay(
      rec.ctx,
      twoFloor3Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeCell(5, 1, { walkable: false, fog: 'visible', hasLantern: true }),
      ],
    );
    return rec.ops.length;
  };

  const runClean5fNodal = (): number => {
    const rec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      rec.ctx,
      twoFloor5Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeCell(5, 2, { walkable: false, fog: 'visible', hasLantern: true }),
      ],
    );
    return rec.ops.length;
  };

  it('5a. cross-overlay re-entry via hostile sconce.x getter preserves outer sconce target table & ops (1F->3F, 3F->5F, 5F->1F, 1F Hearth<->1F Motes)', () => {
    const clean1h = runClean1fHearth();
    const clean1m = runClean1fMotes();
    const clean3c = runClean3fCadence();
    const clean5n = runClean5fNodal();
    expect(clean1h).toBeGreaterThanOrEqual(4);
    expect(clean1m).toBeGreaterThanOrEqual(6);
    expect(clean3c).toBeGreaterThanOrEqual(4);
    expect(clean5n).toBeGreaterThanOrEqual(2);

    // 1) 1F Hearth outer -> 3F Seal Cadence inner (triggered on sconce 1's 2nd x read, AFTER sconce 0 built table!)
    let inner3Ops = 0;
    const outer1hTo3 = createRecorder();
    drawCourtyardHearthGlowOverlay(
      outer1hTo3.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 2, (r) => {
          if (r === 2) {
            inner3Ops = runClean3fCadence();
          }
        }),
      ],
    );
    expect(inner3Ops).toBe(clean3c);
    expect(outer1hTo3.ops.length, '1F Hearth -> 3F Seal Cadence must preserve all outer ops').toBe(clean1h);
    expect(outer1hTo3.getSaveDepth()).toBe(0);

    // 2) 1F Hearth outer -> 1F Motes inner (shares BOTH SCRATCH_SCONCE_TARGET_* AND SCRATCH_COURTYARD_DEDUP_*!)
    let inner1mOps = 0;
    const outer1hTo1m = createRecorder();
    drawCourtyardHearthGlowOverlay(
      outer1hTo1m.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 2, (r) => {
          if (r === 2) {
            inner1mOps = runClean1fMotes();
          }
        }),
      ],
    );
    expect(inner1mOps).toBe(clean1m);
    expect(outer1hTo1m.ops.length, '1F Hearth -> 1F Motes must preserve all outer ops').toBe(clean1h);
    expect(outer1hTo1m.getSaveDepth()).toBe(0);

    // 3) 1F Motes outer -> 1F Hearth inner
    let inner1hOps = 0;
    const outer1mTo1h = createRecorder();
    drawCourtyardLanternMotesOverlay(
      outer1mTo1h.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 2, (r) => {
          if (r === 2) {
            inner1hOps = runClean1fHearth();
          }
        }),
      ],
    );
    expect(inner1hOps).toBe(clean1h);
    expect(outer1mTo1h.ops.length, '1F Motes -> 1F Hearth must preserve all outer ops').toBe(clean1m);
    expect(outer1mTo1h.getSaveDepth()).toBe(0);

    // 4) 3F Seal Cadence viewport (non-dedup sconce loop!) -> 5F Bell Nodal inner
    let inner5Ops = 0;
    const vp3To5 = createRecorder();
    const view3 = buildValidGridView(3);
    const hostileCells3 = view3.cells.map((c) =>
      c.x === 5 && c.y === 0
        ? makeReentrantSconce(5, 0, (r) => {
            if (r === 2) {
              inner5Ops = runClean5fNodal();
            }
          })
        : c,
    );
    const cleanVp3 = createRecorder();
    drawDungeonViewport(cleanVp3.ctx, view3, VIEWPORT.width, VIEWPORT.height, 0.5, {
      skipPlayerToken: true,
    });
    const cleanVp3Fillets = cleanVp3.ops.filter((o) => o.style === SEAL_COURT_CADENCE_FILLET).length;
    releaseTileFloorCache();
    drawDungeonViewport(
      vp3To5.ctx,
      { ...view3, cells: hostileCells3 },
      VIEWPORT.width,
      VIEWPORT.height,
      0.5,
      { skipPlayerToken: true },
    );
    expect(inner5Ops).toBe(clean5n);
    expect(
      vp3To5.ops.filter((o) => o.style === SEAL_COURT_CADENCE_FILLET).length,
      '3F viewport -> 5F Bell Nodal must preserve all outer 3F cadence fillets',
    ).toBe(cleanVp3Fillets);

    // 5) 5F Bell Nodal viewport -> 1F Hearth inner
    let inner1hFrom5 = 0;
    const vp5To1 = createRecorder();
    const view5 = buildValidGridView(5);
    const hostileCells5 = view5.cells.map((c) =>
      c.x === 5 && c.y === 0
        ? makeReentrantSconce(5, 0, (r) => {
            if (r === 2) {
              inner1hFrom5 = runClean1fHearth();
            }
          })
        : c,
    );
    const cleanVp5 = createRecorder();
    drawDungeonViewport(cleanVp5.ctx, view5, VIEWPORT.width, VIEWPORT.height, 0.5, {
      skipPlayerToken: true,
    });
    const cleanVp5Filigree = cleanVp5.ops.filter((o) => o.style === BELL_NODAL_CHIME_FILIGREE).length;
    releaseTileFloorCache();
    drawDungeonViewport(
      vp5To1.ctx,
      { ...view5, cells: hostileCells5 },
      VIEWPORT.width,
      VIEWPORT.height,
      0.5,
      { skipPlayerToken: true },
    );
    expect(inner1hFrom5).toBe(clean1h);
    expect(
      vp5To1.ops.filter((o) => o.style === BELL_NODAL_CHIME_FILIGREE).length,
      '5F viewport -> 1F Hearth must preserve all outer 5F nodal filigrees',
    ).toBe(cleanVp5Filigree);
  });

  it('5b. same-overlay re-entry & depth-3 nesting (1F->3F->5F & 1F->1F->1F) preserve every level cleanly', () => {
    const clean1h = runClean1fHearth();
    const clean1m = runClean1fMotes();
    const clean3c = runClean3fCadence();
    const clean5n = runClean5fNodal();

    // Same-overlay: 1F Hearth -> 1F Hearth (on sconce 1's 2nd x read)
    let same1hInner = 0;
    const same1hOuter = createRecorder();
    drawCourtyardHearthGlowOverlay(
      same1hOuter.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 2, (r) => {
          if (r === 2) {
            same1hInner = runClean1fHearth();
          }
        }),
      ],
    );
    expect(same1hInner).toBe(clean1h);
    expect(same1hOuter.ops.length, '1F Hearth -> 1F Hearth preserves outer ops').toBe(clean1h);

    // Same-overlay: 1F Motes -> 1F Motes
    let same1mInner = 0;
    const same1mOuter = createRecorder();
    drawCourtyardLanternMotesOverlay(
      same1mOuter.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 2, (r) => {
          if (r === 2) {
            same1mInner = runClean1fMotes();
          }
        }),
      ],
    );
    expect(same1mInner).toBe(clean1m);
    expect(same1mOuter.ops.length, '1F Motes -> 1F Motes preserves outer ops').toBe(clean1m);

    // Same-overlay: 3F Seal Cadence -> 3F Seal Cadence (during sconce dedup read!)
    let same3cInner = 0;
    const same3cOuter = createRecorder();
    drawSealCourtCadenceOverlay(
      same3cOuter.ctx,
      twoFloor3Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 1, (r) => {
          if (r === 1) {
            same3cInner = runClean3fCadence();
          }
        }),
      ],
    );
    expect(same3cInner).toBe(clean3c);
    expect(same3cOuter.ops.length, '3F Seal Cadence -> 3F Seal Cadence preserves outer ops').toBe(clean3c);

    // Same-overlay: 5F Bell Nodal -> 5F Bell Nodal (during sconce dedup read!)
    let same5nInner = 0;
    const same5nOuter = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      same5nOuter.ctx,
      twoFloor5Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 2, (r) => {
          if (r === 1) {
            same5nInner = runClean5fNodal();
          }
        }),
      ],
    );
    expect(same5nInner).toBe(clean5n);
    expect(same5nOuter.ops.length, '5F Bell Nodal -> 5F Bell Nodal preserves outer ops').toBe(clean5n);

    // Depth-3 cross-overlay: 1F Hearth -> 3F Seal Cadence -> 5F Bell Nodal
    let depth2Ops = 0;
    let depth3Ops = 0;
    const depth1Rec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      depth1Rec.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 2, (r1) => {
          if (r1 === 2) {
            const depth2Rec = createRecorder();
            drawSealCourtCadenceOverlay(
              depth2Rec.ctx,
              twoFloor3Targets,
              0,
              0,
              TILE_SIZE,
              FLOOR_THEMES[3],
              0.5,
              undefined,
              undefined,
              VIEWPORT.width,
              VIEWPORT.height,
              [
                makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
                makeReentrantSconce(5, 1, (r2) => {
                  if (r2 === 1) {
                    depth3Ops = runClean5fNodal();
                  }
                }),
              ],
            );
            depth2Ops = depth2Rec.ops.length;
          }
        }),
      ],
    );
    expect(depth3Ops).toBe(clean5n);
    expect(depth2Ops).toBe(clean3c);
    expect(depth1Rec.ops.length, 'Depth-3 (1F->3F->5F) preserves all outer 1F ops').toBe(clean1h);

    // Depth-3 same-overlay: 1F Hearth -> 1F Hearth -> 1F Hearth
    let d2Same = 0;
    let d3Same = 0;
    const d1Same = createRecorder();
    drawCourtyardHearthGlowOverlay(
      d1Same.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 2, (r1) => {
          if (r1 === 2) {
            const d2Rec = createRecorder();
            drawCourtyardHearthGlowOverlay(
              d2Rec.ctx,
              twoFloor1Targets,
              0,
              0,
              TILE_SIZE,
              FLOOR_THEMES[1],
              0.5,
              undefined,
              undefined,
              VIEWPORT.width,
              VIEWPORT.height,
              [
                makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
                makeReentrantSconce(5, 2, (r2) => {
                  if (r2 === 2) {
                    d3Same = runClean1fHearth();
                  }
                }),
              ],
            );
            d2Same = d2Rec.ops.length;
          }
        }),
      ],
    );
    expect(d3Same).toBe(clean1h);
    expect(d2Same).toBe(clean1h);
    expect(d1Same.ops.length, 'Depth-3 same-overlay (1F->1F->1F) preserves all levels').toBe(clean1h);
  });

  it('5c. throwing sconce.x, throwing ctx.fill, and re-entrant releaseTileFloorCache() unwind inUse flags with zero leak', () => {
    const clean1h = runClean1fHearth();

    // 1) Throwing ctx.fill on Pass A unwinds sconceTargetTableInUse + overlay scratch inUse
    const throwCtxRec = createRecorder({ throwOnFillAt: 1 });
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        throwCtxRec.ctx,
        twoFloor1Targets,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        [
          makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
          makeCell(5, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        ],
      ),
    ).toThrow('injected fill failure #1');
    expect(throwCtxRec.getSaveDepth()).toBe(0);

    // 2) Throwing sconce.x during Loop 2 unwinds cleanly
    const throwSconceRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      throwSconceRec.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 2, (r) => {
          if (r === 2) {
            throw new Error('injected sconce.x failure');
          }
        }),
      ],
    );
    expect(throwSconceRec.ops.length).toBeGreaterThan(0);
    expect(throwSconceRec.getSaveDepth()).toBe(0);

    // 3) Re-entrant releaseTileFloorCache() inside sconce.x getter does NOT wipe active scratch table!
    const releaseMidRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      releaseMidRec.ctx,
      twoFloor1Targets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
        makeReentrantSconce(5, 2, (r) => {
          if (r === 2) {
            releaseTileFloorCache();
          }
        }),
      ],
    );
    expect(
      releaseMidRec.ops.length,
      're-entrant releaseTileFloorCache() mid-render must not wipe active sconce table',
    ).toBe(clean1h);

    // 4) Subsequent non-reentrant call + steady valid-grid viewport work cleanly with 0 Map.set
    expect(runClean1fHearth()).toBe(clean1h);
    releaseTileFloorCache();
    const view1 = buildValidGridView(1);
    const vpRec = createRecorder();
    drawDungeonViewport(vpRec.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0.5, {
      skipPlayerToken: true,
    });
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      drawDungeonViewport(vpRec.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0.75, {
        skipPlayerToken: true,
      });
      expect(mapSetSpy).not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});

// =============================================================================
// 6. Static Redlines & releaseTileFloorCache Hygiene
// =============================================================================

describe('[R169-3 / R67-1] Static redlines & releaseTileFloorCache hygiene', () => {
  it('6a. enforces CR=0, zero shadow-blur / bare alpha / any / postfix-bang, and clean releaseTileFloorCache', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const selfSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-r169-3-sconce-tombstone-and-reentrancy.test.ts'),
      'utf8',
    );

    expect(tilesSrc.includes('\r'), 'src/render/tiles.ts must be LF-only (CR=0)').toBe(false);
    expect(selfSrc.includes('\r'), 'r169-3 test file must be LF-only (CR=0)').toBe(false);

    const bareAlpha = `.${ALPHA_PROP}`;
    const suppressRe = new RegExp(`@ts-${'ignore'}|@ts-${'expect-error'}|eslint-${'disable'}`);
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;

    const tilesCode = stripComments(tilesSrc);
    const selfCode = stripComments(selfSrc);

    expect(tilesSrc).not.toContain(SHADOW_PROP);
    expect(tilesSrc.split(bareAlpha).length - 1).toBe(2);
    expect(tilesSrc).not.toMatch(suppressRe);
    expect(tilesCode).not.toMatch(anyTypeRe);
    expect(tilesCode).not.toMatch(postfixBangRe);

    expect(selfSrc).not.toContain(SHADOW_PROP);
    expect(selfSrc).not.toContain(bareAlpha);
    expect(selfSrc).not.toMatch(suppressRe);
    expect(selfCode).not.toMatch(anyTypeRe);
    expect(selfCode).not.toMatch(postfixBangRe);

    // Hot-path zero heap container allocation redline
    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    expect(tilesSrc.slice(patchStart, vpStart)).not.toMatch(
      /\bnew\s+(Map|Set|Uint8Array|Uint16Array|Uint32Array|Int32Array|Float32Array|Float64Array|Array)\b/,
    );

    // releaseTileFloorCache clears SCRATCH_SCONCE_TARGET_* and SCRATCH_COURTYARD_EXACT_VISIBLE_MAP
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\nexport function disposeTileCaches(', releaseStart);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBody = tilesSrc.slice(releaseStart, releaseEnd);
    expect(releaseBody).toContain('SCRATCH_COURTYARD_EXACT_VISIBLE_MAP.clear();');
    expect(releaseBody).toContain('SCRATCH_SEAL_CADENCE_PATROL_SEEN_COORDS.length = 0;');
    expect(releaseBody).toContain('SCRATCH_SCONCE_TARGET_HANDLE.mask = 0;');
    expect(releaseBody).toContain('if (!sconceTargetTableInUse)');

    // Also verify acquire/release helpers exist and COURTYARD_HEARTH_BRONZE_FILLET imported cleanly
    expect(COURTYARD_HEARTH_BRONZE_FILLET).toBe('#381900');
    expect(tilesSrc).toContain('function acquireSconceTargetTable(');
    expect(tilesSrc).toContain('function releaseSconceTargetTable(');
  });
});

// =============================================================================
// 7. [R169-3 R1] Red Team R1 Closure (P1-1, P1-2, P1-3)
// =============================================================================

describe('[R169-3 R1] Red Team R1 closure: viewport sconce tombstones, sibling dedup isolation & patrol seen-coords', () => {
  it('7a. [P1-1] non-grid drawDungeonViewport exact (4,4) tombstones fractional wall sconce (4.2,4) in both orders across all 4 overlays', () => {
    const exactVariants: readonly (readonly [string, Partial<DungeonRenderCell>])[] = [
      ['hidden wall sconce', { walkable: false, fog: 'hidden', hasLantern: true }],
      ['explored wall sconce', { walkable: false, fog: 'explored', hasLantern: true }],
      ['visible non-lantern wall', { walkable: false, fog: 'visible', hasLantern: false }],
      ['visible boss non-lantern wall', { walkable: false, fog: 'visible', hasLantern: false, marker: 'boss' }],
      ['visible walkable lantern', { walkable: true, fog: 'visible', hasLantern: true, isCorridor: true }],
    ];

    for (const [label, exactOverride] of exactVariants) {
      for (const order of ['exact-first', 'frac-first'] as const) {
        const exactCell = makeCell(4, 4, exactOverride);
        const fracSconce = makeCell(4.2, 4, { walkable: false, fog: 'visible', hasLantern: true });
        const ordered = order === 'exact-first' ? [exactCell, fracSconce] : [fracSconce, exactCell];

        // 1F (Hearth + Motes): target (4, 5) corridor must receive 0 ops from (4.2, 4)
        const view1: DungeonRenderView = {
          floor: 1,
          width: 8,
          height: 8,
          playerX: 0,
          playerY: 0,
          cells: [...ordered, makeCell(4, 5, { isCorridor: true })],
        };
        const rec1 = createRecorder();
        drawDungeonViewport(rec1.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        const expected1Hearth = exactOverride.walkable === true ? 1 : 0;
        expect(
          rec1.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH).length,
          `1F viewport Hearth exact ${label} (${order}) must suppress (4.2,4) sconce`,
        ).toBe(expected1Hearth);
        // Also assert 1F Motes does not emit any floating amber motes onto (4, 5) from suppressed (4.2, 4)
        const rec1Clean = createRecorder();
        drawDungeonViewport(
          rec1Clean.ctx,
          {
            floor: 1,
            width: 8,
            height: 8,
            playerX: 0,
            playerY: 0,
            cells: [exactCell, makeCell(4, 5, { isCorridor: true })],
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(
          rec1.ops.filter((o) => o.cy >= 5 * TILE_SIZE && o.cy <= 6 * TILE_SIZE && o.style === '#F8DFAC').length,
          `1F viewport Motes exact ${label} (${order}) must match clean (0 leaked motes on (4,5))`,
        ).toBe(
          rec1Clean.ops.filter((o) => o.cy >= 5 * TILE_SIZE && o.cy <= 6 * TILE_SIZE && o.style === '#F8DFAC').length,
        );

        // 3F Seal Cadence: target (4, 5) odd-parity must receive 0 cadence ops from (4.2, 4)
        const view3: DungeonRenderView = {
          floor: 3,
          width: 8,
          height: 8,
          playerX: 0,
          playerY: 0,
          cells: [...ordered, makeCell(4, 5, { marker: 'none' })],
        };
        const rec3 = createRecorder();
        drawDungeonViewport(rec3.ctx, view3, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        expect(
          rec3.ops.filter(
            (o) =>
              o.style === SEAL_COURT_CADENCE_FILLET &&
              o.cy >= 5 * TILE_SIZE &&
              o.cy <= 6 * TILE_SIZE,
          ).length,
          `3F viewport Seal Cadence exact ${label} (${order}) must suppress (4.2,4) sconce on (4,5)`,
        ).toBe(0);

        // 5F Bell Nodal: target (4, 5) altar must receive 0 nodal filigree ops from (4.2, 4)
        const view5: DungeonRenderView = {
          floor: 5,
          width: 8,
          height: 8,
          playerX: 0,
          playerY: 0,
          cells: [...ordered, makeCell(4, 5, { marker: 'altar' })],
        };
        const rec5 = createRecorder();
        drawDungeonViewport(rec5.ctx, view5, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        expect(
          rec5.ops.filter(
            (o) =>
              o.style === BELL_NODAL_CHIME_FILIGREE &&
              o.cy >= 5 * TILE_SIZE &&
              o.cy <= 6 * TILE_SIZE,
          ).length,
          `5F viewport Bell Nodal exact ${label} (${order}) must suppress (4.2,4) sconce on (4,5)`,
        ).toBe(0);
      }
    }
  });

  it('7b. [P1-2] bidirectional re-entry between 1F Hearth/Motes and all 4 sibling overlays preserves outer ops', () => {
    const twoTargets = [makeCell(2, 3, { isCorridor: true }), makeCell(5, 3, { isCorridor: true })];
    const cleanSconces = [
      makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
      makeCell(5, 2, { walkable: false, fog: 'visible', hasLantern: true }),
    ];

    const cleanH = createRecorder();
    drawCourtyardHearthGlowOverlay(
      cleanH.ctx,
      twoTargets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      cleanSconces,
    );
    const cleanM = createRecorder();
    drawCourtyardLanternMotesOverlay(
      cleanM.ctx,
      twoTargets,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      cleanSconces,
    );
    expect(cleanH.ops.length).toBeGreaterThan(0);
    expect(cleanM.ops.length).toBeGreaterThan(0);

    const siblingCells = [makeCell(1, 1, { marker: 'altar' }), makeCell(3, 1, { marker: 'vault' })];
    const siblingRunners: readonly (readonly [string, () => void])[] = [
      [
        '2F JadeVeil',
        () => {
          const r = createRecorder();
          drawSteleCloisterJadeVeilOverlay(
            r.ctx,
            siblingCells,
            0,
            0,
            TILE_SIZE,
            FLOOR_THEMES[2],
            VIEWPORT.width,
            VIEWPORT.height,
          );
        },
      ],
      [
        '2F Mist',
        () => {
          const r = createRecorder();
          drawSteleCloisterMistDriftOverlay(
            r.ctx,
            siblingCells,
            0,
            0,
            TILE_SIZE,
            FLOOR_THEMES[2],
            0.5,
            undefined,
            undefined,
            VIEWPORT.width,
            VIEWPORT.height,
          );
        },
      ],
      [
        '3F SealAmbient',
        () => {
          const r = createRecorder();
          drawSealCourtAmbientOverlay(
            r.ctx,
            siblingCells,
            0,
            0,
            TILE_SIZE,
            FLOOR_THEMES[3],
            0.5,
            undefined,
            undefined,
            VIEWPORT.width,
            VIEWPORT.height,
          );
        },
      ],
      [
        '5F BellResonance',
        () => {
          const r = createRecorder();
          drawBellGalleryResonanceOverlay(
            r.ctx,
            siblingCells,
            0,
            0,
            TILE_SIZE,
            FLOOR_THEMES[5],
            0.5,
            undefined,
            undefined,
            VIEWPORT.width,
            VIEWPORT.height,
          );
        },
      ],
    ];

    for (const [name, runSibling] of siblingRunners) {
      const hRec = createRecorder();
      drawCourtyardHearthGlowOverlay(
        hRec.ctx,
        twoTargets,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        [
          makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
          makeReentrantSconce(5, 2, (r) => {
            if (r === 2) runSibling();
          }),
        ],
      );
      expect(hRec.ops.length, `1F Hearth -> ${name} must preserve all outer ops`).toBe(cleanH.ops.length);

      const mRec = createRecorder();
      drawCourtyardLanternMotesOverlay(
        mRec.ctx,
        twoTargets,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        [
          makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: true }),
          makeReentrantSconce(5, 2, (r) => {
            if (r === 2) runSibling();
          }),
        ],
      );
      expect(mRec.ops.length, `1F Motes -> ${name} must preserve all outer ops`).toBe(cleanM.ops.length);
    }

    // Reverse: 2F Mist -> 1F Hearth during marker getter preserves outer Mist ops
    const cleanMist = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      cleanMist.ctx,
      [makeCell(2, 2, { marker: 'altar' }), makeCell(4, 2, { marker: 'vault' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(cleanMist.ops.length).toBeGreaterThan(0);
    let fired = false;
    const triggerCell = makeCell(2, 2, { marker: 'altar' });
    Object.defineProperty(triggerCell, 'marker', {
      enumerable: true,
      configurable: true,
      get() {
        if (!fired) {
          fired = true;
          const inner = createRecorder();
          drawCourtyardHearthGlowOverlay(
            inner.ctx,
            twoTargets,
            0,
            0,
            TILE_SIZE,
            FLOOR_THEMES[1],
            0.5,
            undefined,
            undefined,
            VIEWPORT.width,
            VIEWPORT.height,
            cleanSconces,
          );
        }
        return 'altar';
      },
    });
    const revMist = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      revMist.ctx,
      [triggerCell, makeCell(4, 2, { marker: 'vault' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(revMist.ops.length, '2F Mist -> 1F Hearth reverse re-entry must preserve all outer ops').toBe(
      cleanMist.ops.length,
    );
  });

  it('7c. [P1-3] 3F Seal Cadence -> 3F Seal Ambient re-entry preserves reverse patrol exact-coord tombstones', () => {
    const focal = [makeCell(2, 2, { marker: 'altar' })];
    const makeThrowingRadiusLantern = () => {
      const obj: Record<string, unknown> = { x: 2, y: 2 };
      Object.defineProperty(obj, 'lightRadius', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('poisoned radius');
        },
      });
      return obj as unknown as { readonly x: number; readonly y: number; readonly lightRadius: number };
    };

    // Clean baseline: trailing throwing-radius lantern tombstones earlier valid (2,2), so focal emits cadence ops
    const cleanRec = createRecorder();
    drawSealCourtCadenceOverlay(
      cleanRec.ctx,
      focal,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      undefined,
      [{ x: 2, y: 2, lightRadius: 3 }, makeThrowingRadiusLantern()],
    );
    expect(cleanRec.ops.length).toBeGreaterThan(0);

    // Re-entrant: earlier lantern.x invokes drawSealCourtAmbientOverlay with its own patrol lantern
    let triggered = false;
    const hostileFirst: Record<string, unknown> = { y: 2, lightRadius: 3 };
    Object.defineProperty(hostileFirst, 'x', {
      enumerable: true,
      configurable: true,
      get() {
        if (!triggered) {
          triggered = true;
          const inner = createRecorder();
          drawSealCourtAmbientOverlay(
            inner.ctx,
            [makeCell(4, 4)],
            0,
            0,
            TILE_SIZE,
            FLOOR_THEMES[3],
            0.5,
            undefined,
            undefined,
            VIEWPORT.width,
            VIEWPORT.height,
            [{ x: 4, y: 4, lightRadius: 3 }],
          );
        }
        return 2;
      },
    });
    const reRec = createRecorder();
    drawSealCourtCadenceOverlay(
      reRec.ctx,
      focal,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      undefined,
      [
        hostileFirst as unknown as { readonly x: number; readonly y: number; readonly lightRadius: number },
        makeThrowingRadiusLantern(),
      ],
    );
    expect(
      reRec.ops.length,
      '3F Seal Cadence -> 3F Seal Ambient must preserve reverse patrol tombstone on (2,2)',
    ).toBe(cleanRec.ops.length);
  });
});
