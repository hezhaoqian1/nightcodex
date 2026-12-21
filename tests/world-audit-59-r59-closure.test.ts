import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  BELL_NODAL_AMETHYST_POOL,
  BELL_NODAL_CHIME_FILIGREE,
  BELL_RESONANCE_CHIME_WAVE,
  CHAMBER_FRAMING_PIGMENTS,
  COURTYARD_HEARTH_AMBER_WASH,
  COURTYARD_HEARTH_BRONZE_FILLET,
  SEAL_COURT_INLAY_PIGMENTS,
  STELE_MIST_FILAMENT_PIGMENT,
  disposeTileCaches,
  drawBellGalleryNodalResonanceOverlay,
  drawBellGalleryResonanceOverlay,
  drawCourtyardHearthGlowOverlay,
  drawCourtyardLanternMotesOverlay,
  drawDungeonViewport,
  drawSealCourtCadenceOverlay,
  drawSpecialRoomChamberFramingOverlay,
  drawSteleCloisterMistDriftOverlay,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
  type DungeonViewportOptions,
  type ReleaseTileFloorCacheOptions,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;

// =============================================================================
// Headless Canvas2D Recorder & Mock Offscreen DOM Helpers
// =============================================================================

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedArc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly style: string;
}

interface RecordedPathOp {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly alpha: number;
  readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly cx: number;
  readonly cy: number;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: RecordedPathOp[];
  readonly strokes: RecordedPathOp[];
  readonly ops: RecordedPathOp[];
  readonly arcs: RecordedArc[];
  readonly clips: RecordedRect[][];
  readonly nonFiniteCalls: string[];
  getSaveDepth: () => number;
}

interface RecorderOptions {
  readonly throwOnCreateLinearGradient?: boolean;
  readonly throwOnClip?: boolean;
  readonly throwOnRect?: boolean;
}

function createRecorder(opts?: RecorderOptions): RecordingCtxHandle {
  const fills: RecordedPathOp[] = [];
  const strokes: RecordedPathOp[] = [];
  const ops: RecordedPathOp[] = [];
  const arcs: RecordedArc[] = [];
  const clips: RecordedRect[][] = [];
  const nonFiniteCalls: string[] = [];

  let saveDepth = 0;
  let fillStyleValue = '#000000';
  let strokeStyleValue = '#000000';
  let alphaValue = 1;
  let lineWidthValue = 1;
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
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  let pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  let pathRects: RecordedRect[] = [];
  let pathArcs: Array<{ readonly cx: number; readonly cy: number; readonly r: number }> = [];

  const checkNums = (op: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFiniteCalls.push(`${op}(${vals.join(',')})`);
        break;
      }
    }
  };

  const pushPathOp = (kind: 'fill' | 'stroke'): void => {
    const style = kind === 'fill' ? fillStyleValue : strokeStyleValue;
    for (const a of pathArcs) {
      arcs.push({ cx: a.cx, cy: a.cy, r: a.r, style });
    }
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const p of pathPoints) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    for (const a of pathArcs) {
      if (a.cx - a.r < minX) minX = a.cx - a.r;
      if (a.cx + a.r > maxX) maxX = a.cx + a.r;
      if (a.cy - a.r < minY) minY = a.cy - a.r;
      if (a.cy + a.r > maxY) maxY = a.cy + a.r;
    }
    const cx = Number.isFinite(minX) && Number.isFinite(maxX) ? (minX + maxX) * 0.5 : Number.NaN;
    const cy = Number.isFinite(minY) && Number.isFinite(maxY) ? (minY + maxY) * 0.5 : Number.NaN;
    const entry: RecordedPathOp = {
      kind,
      style,
      alpha: alphaValue,
      points: pathPoints.slice(),
      minX,
      maxX,
      minY,
      maxY,
      cx,
      cy,
    };
    ops.push(entry);
    if (kind === 'fill') {
      fills.push(entry);
    } else {
      strokes.push(entry);
    }
  };

  const stub: Record<string, unknown> = {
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
      checkNums('lineWidth', v);
      lineWidthValue = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    globalCompositeOperation: 'source-over',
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
    scale(x: number, y: number): void {
      checkNums('scale', x, y);
      sx *= x;
      sy *= y;
    },
    rotate(angle: number): void {
      checkNums('rotate', angle);
    },
    setLineDash(): void {
      // no-op
    },
    beginPath(): void {
      pathPoints = [];
      pathRects = [];
      pathArcs = [];
    },
    closePath(): void {
      // no-op
    },
    moveTo(x: number, y: number): void {
      checkNums('moveTo', x, y);
      pathPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    lineTo(x: number, y: number): void {
      checkNums('lineTo', x, y);
      pathPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkNums('quadraticCurveTo', cpx, cpy, x, y);
      pathPoints.push({ x: tx + cpx * sx, y: ty + cpy * sy });
      pathPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkNums('bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y);
      pathPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    arc(x: number, y: number, r: number, start: number, end: number): void {
      checkNums('arc', x, y, r, start, end);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const wr = Math.abs(r * sx);
      pathArcs.push({ cx: wx, cy: wy, r: wr });
      pathPoints.push({ x: wx, y: wy });
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      checkNums('ellipse', x, y, rx, ry);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      pathPoints.push({ x: wx - Math.abs(rx * sx), y: wy - Math.abs(ry * sy) });
      pathPoints.push({ x: wx + Math.abs(rx * sx), y: wy + Math.abs(ry * sy) });
    },
    fill(): void {
      pushPathOp('fill');
    },
    stroke(): void {
      pushPathOp('stroke');
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkNums('fillRect', x, y, w, h);
      const x0 = tx + x * sx;
      const y0 = ty + y * sy;
      const x1 = x0 + w * sx;
      const y1 = y0 + h * sy;
      const entry: RecordedPathOp = {
        kind: 'fill',
        style: fillStyleValue,
        alpha: alphaValue,
        points: [
          { x: x0, y: y0 },
          { x: x1, y: y1 },
        ],
        minX: Math.min(x0, x1),
        maxX: Math.max(x0, x1),
        minY: Math.min(y0, y1),
        maxY: Math.max(y0, y1),
        cx: (x0 + x1) * 0.5,
        cy: (y0 + y1) * 0.5,
      };
      ops.push(entry);
      fills.push(entry);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkNums('strokeRect', x, y, w, h);
      const x0 = tx + x * sx;
      const y0 = ty + y * sy;
      const x1 = x0 + w * sx;
      const y1 = y0 + h * sy;
      const entry: RecordedPathOp = {
        kind: 'stroke',
        style: strokeStyleValue,
        alpha: alphaValue,
        points: [
          { x: x0, y: y0 },
          { x: x1, y: y1 },
        ],
        minX: Math.min(x0, x1),
        maxX: Math.max(x0, x1),
        minY: Math.min(y0, y1),
        maxY: Math.max(y0, y1),
        cx: (x0 + x1) * 0.5,
        cy: (y0 + y1) * 0.5,
      };
      ops.push(entry);
      strokes.push(entry);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkNums('clearRect', x, y, w, h);
    },
    drawImage(_img: unknown, x: number, y: number): void {
      checkNums('drawImage', x, y);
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
      return {
        addColorStop(): void {
          // no-op
        },
      } as unknown as CanvasGradient;
    },
  };

  Object.defineProperty(stub, ALPHA_PROP, {
    get(): number {
      return alphaValue;
    },
    set(v: number) {
      checkNums(ALPHA_PROP, v);
      alphaValue = v;
    },
    enumerable: true,
    configurable: true,
  });

  if (opts?.throwOnCreateLinearGradient === true) {
    Object.defineProperty(stub, 'createLinearGradient', {
      get(): never {
        throw new Error('hostile-createLinearGradient-boom');
      },
      enumerable: true,
      configurable: true,
    });
  } else {
    stub.createLinearGradient = (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
    ): CanvasGradient => {
      checkNums('createLinearGradient', x0, y0, x1, y1);
      return {
        addColorStop(): void {
          // no-op
        },
      } as unknown as CanvasGradient;
    };
  }

  if (opts?.throwOnRect === true) {
    Object.defineProperty(stub, 'rect', {
      get(): never {
        throw new Error('hostile-rect-boom');
      },
      enumerable: true,
      configurable: true,
    });
  } else {
    stub.rect = (x: number, y: number, w: number, h: number): void => {
      checkNums('rect', x, y, w, h);
      pathRects.push({ x: tx + x * sx, y: ty + y * sy, w: w * sx, h: h * sy });
    };
  }

  if (opts?.throwOnClip === true) {
    Object.defineProperty(stub, 'clip', {
      get(): never {
        throw new Error('hostile-clip-boom');
      },
      enumerable: true,
      configurable: true,
    });
  } else {
    stub.clip = (): void => {
      clips.push(pathRects.slice());
    };
  }

  return {
    ctx: stub as unknown as CanvasRenderingContext2D,
    fills,
    strokes,
    ops,
    arcs,
    clips,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
  };
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly recorder: RecordingCtxHandle;
  getContext: (id: string) => CanvasRenderingContext2D | null;
}

function installMockDocument(
  canvasFactory?: (index: number) => RecorderOptions | undefined,
): {
  readonly canvases: MockOffscreenCanvas[];
  readonly restore: () => void;
} {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: MockOffscreenCanvas[] = [];
  const mockDoc = {
    createElement(tag: string): HTMLCanvasElement {
      if (tag !== 'canvas') {
        throw new Error(`unexpected tag: ${tag}`);
      }
      const idx = canvases.length;
      const rec = createRecorder(canvasFactory ? canvasFactory(idx) : undefined);
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        recorder: rec,
        getContext(id: string): CanvasRenderingContext2D | null {
          return id === '2d' ? rec.ctx : null;
        },
      };
      canvases.push(canvas);
      return canvas as unknown as HTMLCanvasElement;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    value: mockDoc,
    writable: true,
    configurable: true,
  });
  return {
    canvases,
    restore: () => {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as { document?: unknown }).document;
      }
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

interface SpyCellHandle {
  readonly cell: DungeonRenderCell;
  readonly counts: {
    x: number;
    y: number;
    fog: number;
    walkable: number;
    marker: number;
    hasLantern: number;
  };
  resetCounts: () => void;
}

function makeSpyCell(
  x: number,
  y: number,
  overrides?: Partial<DungeonRenderCell>,
): SpyCellHandle {
  const base = makeCell(x, y, overrides);
  const counts = { x: 0, y: 0, fog: 0, walkable: 0, marker: 0, hasLantern: 0 };
  const cell: DungeonRenderCell = {
    get x(): number {
      counts.x += 1;
      return base.x;
    },
    get y(): number {
      counts.y += 1;
      return base.y;
    },
    get walkable(): boolean {
      counts.walkable += 1;
      return base.walkable;
    },
    get fog(): FogState {
      counts.fog += 1;
      return base.fog;
    },
    get marker(): RoomMarker {
      counts.marker += 1;
      return base.marker;
    },
    get hasLantern(): boolean {
      counts.hasLantern += 1;
      return base.hasLantern;
    },
    ...(base.isCorridor !== undefined ? { isCorridor: base.isCorridor } : {}),
    ...(base.framingMarker !== undefined ? { framingMarker: base.framingMarker } : {}),
  };
  return {
    cell,
    counts,
    resetCounts: () => {
      counts.x = 0;
      counts.y = 0;
      counts.fog = 0;
      counts.walkable = 0;
      counts.marker = 0;
      counts.hasLantern = 0;
    },
  };
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// 1. [WORLD-AUD-59.1][P1] Last-Wins Non-Grid Tombstone + Known-Wall Preservation
// =============================================================================

describe('[WORLD-AUD-59.1][P1] Last-wins non-grid tombstone & known-wall preservation in 3F Cadence and 2F/4F/5F Chamber Framing', () => {
  it('1a. [hiddenTomb(2,2), visPlainClone(2,2)] restores authoritative gridCells[2,2] vault framing on BOTH 6x6 and 257x257 across 3F Cadence & 2F/4F/5F Chamber Framing (incl. !hasVisibleAnchor)', () => {
    const cand32 = makeCell(3, 2, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      isCorridor: false,
    });
    const realVault22 = makeCell(2, 2, {
      walkable: true,
      fog: 'visible',
      marker: 'vault',
      isCorridor: false,
    });
    const hiddenTomb22 = makeCell(2, 2, {
      walkable: false,
      fog: 'hidden',
      marker: 'none',
    });
    const visPlainClone22 = makeCell(2, 2, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      isCorridor: false,
    });

    for (const [gridLabel, gridW, gridH] of [
      ['6x6 direct grid', 6, 6],
      ['257x257 map-fallback grid', 257, 257],
    ] as const) {
      const gridCells: Array<DungeonRenderCell | undefined> = new Array<
        DungeonRenderCell | undefined
      >(gridW * gridH);
      gridCells[2 * gridW + 2] = realVault22;
      gridCells[2 * gridW + 3] = cand32;

      // 3F Cadence
      const vaultPig3 = SEAL_COURT_INLAY_PIGMENTS.vault;
      const rec3 = createRecorder();
      drawSealCourtCadenceOverlay(
        rec3.ctx,
        [cand32, hiddenTomb22, visPlainClone22],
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
        undefined,
        gridCells,
        gridW,
        gridH,
      );
      expect(rec3.getSaveDepth()).toBe(0);
      expect(
        rec3.ops.filter((o) => o.style === vaultPig3.apron).length,
        `3F Cadence ${gridLabel}: trailing visible clone after hiddenTomb must restore authoritative gridCells[2,2] vault framing`,
      ).toBeGreaterThanOrEqual(1);

      // 2F/4F/5F Chamber Framing
      for (const floor of [2, 4, 5] as const) {
        const vaultPig = CHAMBER_FRAMING_PIGMENTS[floor].vault;
        const rec = createRecorder();
        drawSpecialRoomChamberFramingOverlay(
          rec.ctx,
          [cand32, hiddenTomb22, visPlainClone22],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[floor],
          0.5,
          VIEWPORT.width,
          VIEWPORT.height,
          gridCells,
          gridW,
          gridH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(
          rec.ops.filter((o) => o.style === vaultPig.apron).length,
          `F${floor} Chamber Framing ${gridLabel}: trailing visible clone after hiddenTomb must restore authoritative gridCells[2,2] vault framing`,
        ).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('1b. non-grid known-wall tombstones write NB_KNOWN_WALL (preserving inferred corridor exclusion) on BOTH 6x6 and 257x257 across 3F Cadence & 2F/4F/5F Chamber Framing', () => {
    // Plain corridor candidate at (3,2) with authoritative vault at (2,2) and walkable (4,2);
    // stale gridCells has walkable floors at (3,1) and (3,3), overridden by non-grid visible walls at (3,1) and (3,3).
    // With NB_KNOWN_WALL preserved, (3,2) has walls on North+South & open floor on West+East -> inferred corridor -> 0 inlays!
    const cand32 = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const vault22 = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false });
    const east42 = makeCell(4, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const staleFloor31 = makeCell(3, 1, { walkable: true, fog: 'visible', marker: 'none' });
    const staleFloor33 = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'none' });
    const nonGridWall31 = makeCell(3, 1, { walkable: false, fog: 'visible', marker: 'none' });
    const nonGridWall33 = makeCell(3, 3, { walkable: false, fog: 'visible', marker: 'none' });

    for (const [gridLabel, gridW, gridH] of [
      ['6x6 direct grid', 6, 6],
      ['257x257 map-fallback grid', 257, 257],
    ] as const) {
      const gridCells: Array<DungeonRenderCell | undefined> = new Array<
        DungeonRenderCell | undefined
      >(gridW * gridH);
      gridCells[2 * gridW + 2] = vault22;
      gridCells[2 * gridW + 3] = cand32;
      gridCells[2 * gridW + 4] = east42;
      gridCells[1 * gridW + 3] = staleFloor31;
      gridCells[3 * gridW + 3] = staleFloor33;

      // 3F Cadence
      const vaultPig3 = SEAL_COURT_INLAY_PIGMENTS.vault;
      const rec3 = createRecorder();
      drawSealCourtCadenceOverlay(
        rec3.ctx,
        [cand32, vault22, nonGridWall31, nonGridWall33],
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
        undefined,
        gridCells,
        gridW,
        gridH,
      );
      expect(rec3.getSaveDepth()).toBe(0);
      expect(
        rec3.ops.filter((o) => o.style === vaultPig3.apron || o.style === vaultPig3.rail),
        `3F Cadence ${gridLabel}: non-grid visible walls at (3,1)&(3,3) must preserve NB_KNOWN_WALL so corridor (3,2) gets 0 vault inlays`,
      ).toHaveLength(0);

      // 2F/4F/5F Chamber Framing
      for (const floor of [2, 4, 5] as const) {
        const vaultPig = CHAMBER_FRAMING_PIGMENTS[floor].vault;
        const rec = createRecorder();
        drawSpecialRoomChamberFramingOverlay(
          rec.ctx,
          [cand32, vault22, nonGridWall31, nonGridWall33],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[floor],
          0.5,
          VIEWPORT.width,
          VIEWPORT.height,
          gridCells,
          gridW,
          gridH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(
          rec.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail),
          `F${floor} Chamber Framing ${gridLabel}: non-grid visible walls at (3,1)&(3,3) must preserve NB_KNOWN_WALL so corridor (3,2) gets 0 vault framing`,
        ).toHaveLength(0);
      }
    }
  });

  it('1c. [exactGridCell(2,2), hiddenTomb(2,2), visPlainClone(2,2)] preserves single-read exact grid snapshot with 0 re-reads on BOTH 6x6 and 257x257', () => {
    const cand32 = makeCell(3, 2, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      isCorridor: false,
    });
    const hiddenTomb22 = makeCell(2, 2, { walkable: false, fog: 'hidden', marker: 'none' });
    const visPlainClone22 = makeCell(2, 2, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      isCorridor: false,
    });

    for (const [gridLabel, gridW, gridH] of [
      ['6x6 direct grid', 6, 6],
      ['257x257 map-fallback grid', 257, 257],
    ] as const) {
      // 3F Cadence
      const spy3 = makeSpyCell(2, 2, {
        walkable: true,
        fog: 'visible',
        marker: 'vault',
        isCorridor: false,
      });
      const grid3: Array<DungeonRenderCell | undefined> = new Array<DungeonRenderCell | undefined>(
        gridW * gridH,
      );
      grid3[2 * gridW + 2] = spy3.cell;
      grid3[2 * gridW + 3] = cand32;

      const rec3 = createRecorder();
      drawSealCourtCadenceOverlay(
        rec3.ctx,
        [cand32, spy3.cell, hiddenTomb22, visPlainClone22],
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
        undefined,
        grid3,
        gridW,
        gridH,
      );
      expect(rec3.ops.filter((o) => o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron).length).toBeGreaterThanOrEqual(1);
      expect(
        spy3.counts.fog,
        `3F Cadence ${gridLabel}: exactGridCell must incur strictly 1 fog read (0 re-reads)`,
      ).toBe(1);

      // 2F/4F/5F Chamber Framing
      for (const floor of [2, 4, 5] as const) {
        const spy = makeSpyCell(2, 2, {
          walkable: true,
          fog: 'visible',
          marker: 'vault',
          isCorridor: false,
        });
        const grid: Array<DungeonRenderCell | undefined> = new Array<DungeonRenderCell | undefined>(
          gridW * gridH,
        );
        grid[2 * gridW + 2] = spy.cell;
        grid[2 * gridW + 3] = cand32;

        const rec = createRecorder();
        drawSpecialRoomChamberFramingOverlay(
          rec.ctx,
          [cand32, spy.cell, hiddenTomb22, visPlainClone22],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[floor],
          0.5,
          VIEWPORT.width,
          VIEWPORT.height,
          grid,
          gridW,
          gridH,
        );
        expect(
          rec.ops.filter((o) => o.style === CHAMBER_FRAMING_PIGMENTS[floor].vault.apron).length,
          `F${floor} Chamber Framing ${gridLabel}: vault framing restored from exact snapshot`,
        ).toBeGreaterThanOrEqual(1);
        expect(
          spy.counts.fog,
          `F${floor} Chamber Framing ${gridLabel}: exactGridCell must incur strictly 1 fog read (0 re-reads)`,
        ).toBe(1);
      }
    }
  });
});

// =============================================================================
// 2. [WORLD-AUD-59.2][P1] Independent Single-Axis Viewport Culling in 4 Overlays
// =============================================================================

describe('[WORLD-AUD-59.2][P1] Independent single-axis viewport culling across 1F Hearth Glow, 5F Bell Nodal, 3F Seal Cadence & 2F/4F/5F Chamber Framing', () => {
  it('2a. culls off-screen-X tiles when ONLY viewportWidth is set while drawing on-screen-X tiles at large Y', () => {
    const vpW = TILE_SIZE * 4; // 192px -> x=1 on-screen, x=10 off-screen

    // 1F Hearth Glow
    const hearthOffX = createRecorder();
    drawCourtyardHearthGlowOverlay(
      hearthOffX.ctx,
      [makeCell(10, 1, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.0,
      undefined,
      undefined,
      vpW,
      undefined,
    );
    expect(hearthOffX.ops, '1F Hearth Glow: off-screen X with vpH=undefined must be culled').toHaveLength(0);

    const hearthOnXBigY = createRecorder();
    drawCourtyardHearthGlowOverlay(
      hearthOnXBigY.ctx,
      [makeCell(1, 20, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.0,
      undefined,
      undefined,
      vpW,
      undefined,
    );
    expect(
      hearthOnXBigY.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH).length,
      '1F Hearth Glow: on-screen X with large Y and vpH=undefined must draw',
    ).toBe(1);

    // 5F Bell Nodal
    const nodalOffX = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      nodalOffX.ctx,
      [makeCell(10, 1, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      1.0,
      undefined,
      undefined,
      vpW,
      undefined,
    );
    expect(nodalOffX.ops, '5F Bell Nodal: off-screen X with vpH=undefined must be culled').toHaveLength(0);

    const nodalOnXBigY = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      nodalOnXBigY.ctx,
      [makeCell(1, 20, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      1.0,
      undefined,
      undefined,
      vpW,
      undefined,
    );
    expect(
      nodalOnXBigY.fills.filter((f) => f.style === BELL_NODAL_AMETHYST_POOL).length,
      '5F Bell Nodal: on-screen X with large Y and vpH=undefined must draw',
    ).toBe(1);

    // 3F Seal Cadence (both inlay + cadence emitter)
    const cadOffX = createRecorder();
    drawSealCourtCadenceOverlay(
      cadOffX.ctx,
      [
        makeCell(10, 1, { marker: 'vault', isCorridor: false }),
        makeCell(11, 1, { marker: 'none', isCorridor: false }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      vpW,
      undefined,
    );
    expect(cadOffX.ops, '3F Seal Cadence: off-screen X with vpH=undefined must be culled').toHaveLength(0);

    const cadOnXBigY = createRecorder();
    drawSealCourtCadenceOverlay(
      cadOnXBigY.ctx,
      [
        makeCell(1, 20, { marker: 'vault', isCorridor: false }),
        makeCell(2, 20, { marker: 'none', isCorridor: false }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      vpW,
      undefined,
    );
    expect(
      cadOnXBigY.ops.filter((o) => o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron).length,
      '3F Seal Cadence: on-screen X with large Y and vpH=undefined must draw inlay',
    ).toBeGreaterThanOrEqual(1);

    // 2F/4F/5F Chamber Framing
    for (const floor of [2, 4, 5] as const) {
      const cfOffX = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        cfOffX.ctx,
        [
          makeCell(10, 1, { marker: 'vault', isCorridor: false }),
          makeCell(11, 1, { marker: 'none', isCorridor: false }),
        ],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[floor],
        1.0,
        vpW,
        undefined,
      );
      expect(cfOffX.ops, `F${floor} Chamber Framing: off-screen X with vpH=undefined must be culled`).toHaveLength(0);

      const cfOnXBigY = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        cfOnXBigY.ctx,
        [
          makeCell(1, 20, { marker: 'vault', isCorridor: false }),
          makeCell(2, 20, { marker: 'none', isCorridor: false }),
        ],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[floor],
        1.0,
        vpW,
        undefined,
      );
      expect(
        cfOnXBigY.ops.filter((o) => o.style === CHAMBER_FRAMING_PIGMENTS[floor].vault.apron).length,
        `F${floor} Chamber Framing: on-screen X with large Y and vpH=undefined must draw`,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it('2b. culls off-screen-Y tiles (incl. player & wall sconces) when ONLY viewportHeight is set while drawing on-screen-Y tiles at large X', () => {
    const vpH = TILE_SIZE * 4; // 192px -> y=1 on-screen, y=10 off-screen

    // 1F Hearth Glow (player & wall sconce off-screen Y)
    const hearthOffY = createRecorder();
    drawCourtyardHearthGlowOverlay(
      hearthOffY.ctx,
      [makeCell(1, 10, { marker: 'none' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.0,
      1,
      10,
      undefined,
      vpH,
      [makeCell(1, 9, { walkable: false, hasLantern: true })],
    );
    expect(hearthOffY.ops, '1F Hearth Glow: off-screen Y with vpW=undefined must be culled').toHaveLength(0);

    const hearthOnYBigX = createRecorder();
    drawCourtyardHearthGlowOverlay(
      hearthOnYBigX.ctx,
      [makeCell(20, 1, { marker: 'none' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.0,
      20,
      1,
      undefined,
      vpH,
    );
    expect(
      hearthOnYBigX.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH).length,
      '1F Hearth Glow: on-screen Y player at large X with vpW=undefined must draw',
    ).toBe(1);

    // 5F Bell Nodal
    const nodalOffY = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      nodalOffY.ctx,
      [makeCell(1, 10, { marker: 'none' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      1.0,
      1,
      10,
      undefined,
      vpH,
      [makeCell(1, 9, { walkable: false, hasLantern: true })],
    );
    expect(nodalOffY.ops, '5F Bell Nodal: off-screen Y with vpW=undefined must be culled').toHaveLength(0);

    const nodalOnYBigX = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      nodalOnYBigX.ctx,
      [makeCell(20, 1, { marker: 'none' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      1.0,
      20,
      1,
      undefined,
      vpH,
    );
    expect(
      nodalOnYBigX.strokes.filter((s) => s.style === BELL_NODAL_CHIME_FILIGREE).length,
      '5F Bell Nodal: on-screen Y player at large X with vpW=undefined must draw',
    ).toBe(1);

    // 3F Seal Cadence
    const cadOffY = createRecorder();
    drawSealCourtCadenceOverlay(
      cadOffY.ctx,
      [makeCell(1, 10, { marker: 'none' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      1.0,
      1,
      10,
      undefined,
      vpH,
      [makeCell(1, 9, { walkable: false, hasLantern: true })],
    );
    expect(cadOffY.ops, '3F Seal Cadence: off-screen Y with vpW=undefined must be culled').toHaveLength(0);

    const cadOnYBigX = createRecorder();
    drawSealCourtCadenceOverlay(
      cadOnYBigX.ctx,
      [makeCell(20, 1, { marker: 'none' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      1.0,
      20,
      1,
      undefined,
      vpH,
    );
    expect(cadOnYBigX.ops.length, '3F Seal Cadence: on-screen Y at large X with vpW=undefined must draw').toBeGreaterThanOrEqual(1);

    // 2F/4F/5F Chamber Framing
    for (const floor of [2, 4, 5] as const) {
      const cfOffY = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        cfOffY.ctx,
        [
          makeCell(1, 10, { marker: 'vault', isCorridor: false }),
          makeCell(2, 10, { marker: 'none', isCorridor: false }),
        ],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[floor],
        1.0,
        undefined,
        vpH,
      );
      expect(cfOffY.ops, `F${floor} Chamber Framing: off-screen Y with vpW=undefined must be culled`).toHaveLength(0);

      const cfOnYBigX = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        cfOnYBigX.ctx,
        [
          makeCell(20, 1, { marker: 'vault', isCorridor: false }),
          makeCell(21, 1, { marker: 'none', isCorridor: false }),
        ],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[floor],
        1.0,
        undefined,
        vpH,
      );
      expect(
        cfOnYBigX.ops.filter((o) => o.style === CHAMBER_FRAMING_PIGMENTS[floor].vault.apron).length,
        `F${floor} Chamber Framing: on-screen Y at large X with vpW=undefined must draw`,
      ).toBeGreaterThanOrEqual(1);
    }
  });
});

// =============================================================================
// 3. [WORLD-AUD-59.3][P1] Exact 1F Hearth Coords & Exact-Integer Precedence
// =============================================================================

describe('[WORLD-AUD-59.3][P1] Exact 1F Hearth Glow coordinates & exact-integer emitter precedence across 1F/2F/5F overlays', () => {
  it('3a. 1F Hearth Glow aligns fractional cells to exact normX/normY (0 FoW bleed onto adjacent hidden wall) & upgrades fractional duplicates to exact integer', () => {
    // Fractional visible lantern at (2.4, 2.0) beside adjacent hidden wall at (1, 2):
    // must clip & draw strictly inside [2.4*48, 3.4*48] x [2*48, 3*48] = [115.2, 163.2] x [96, 144]
    // (while exact co-bucket hidden wall at (2, 2) tombstones (2.4, 2.0) per [R67-1])
    const fracRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      fracRec.ctx,
      [
        makeCell(1, 2, { walkable: false, fog: 'hidden', hasLantern: false }),
        makeCell(2.4, 2.0, { walkable: true, fog: 'visible', hasLantern: true }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.1,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(fracRec.clips).toHaveLength(1);
    expect(fracRec.clips[0]?.[0]?.x).toBeCloseTo(2.4 * TILE_SIZE, 6);
    expect(fracRec.clips[0]?.[0]?.y).toBeCloseTo(2 * TILE_SIZE, 6);
    const fracFill = fracRec.fills.find((f) => f.style === COURTYARD_HEARTH_AMBER_WASH);
    expect(fracFill).toBeDefined();
    expect(fracFill?.cx).toBeCloseTo((2.4 + 0.5) * TILE_SIZE, 6);

    const exactBlockedFracRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      exactBlockedFracRec.ctx,
      [
        makeCell(2, 2, { walkable: false, fog: 'hidden', hasLantern: false }),
        makeCell(2.4, 2.0, { walkable: true, fog: 'visible', hasLantern: true }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.1,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(exactBlockedFracRec.fills).toHaveLength(0);

    // Focal duplicate precedence: [lantern(2.3, 2.0), lantern(2, 2)] -> exact integer center (2.5 * 48 = 120)
    const focalDupRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      focalDupRec.ctx,
      [
        makeCell(2.3, 2.0, { hasLantern: true }),
        makeCell(2, 2, { hasLantern: true }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.1,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const focalDupFills = focalDupRec.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH);
    expect(focalDupFills).toHaveLength(1);
    expect(focalDupFills[0]?.cx).toBeCloseTo(2.5 * TILE_SIZE, 6);

    // Wall sconce target precedence: sconce(2, 1) -> South prefers exact (2, 2) over leading fractional (2.3, 2.0)
    const sconceDupRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      sconceDupRec.ctx,
      [
        makeCell(2.3, 2.0, { hasLantern: false }),
        makeCell(2, 2, { hasLantern: false }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.1,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [makeCell(2, 1, { walkable: false, hasLantern: true })],
    );
    const sconceDupFills = sconceDupRec.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH);
    expect(sconceDupFills).toHaveLength(1);
    expect(sconceDupFills[0]?.cx).toBeCloseTo(2.5 * TILE_SIZE, 6);

    // Player tile precedence: [plain(2.3, 1.0), plain(2, 1)] -> player prefers exact (2, 1)
    const playerDupRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      playerDupRec.ctx,
      [
        makeCell(2.3, 1.0, { hasLantern: false }),
        makeCell(2, 1, { hasLantern: false }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.1,
      2,
      1,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const playerDupFills = playerDupRec.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH);
    expect(playerDupFills).toHaveLength(1);
    expect(playerDupFills[0]?.cx).toBeCloseTo(2.5 * TILE_SIZE, 6);

    // Ambient plain (2, 2) MUST NOT hijack focal lantern at (2.3, 2.0)
    const guardRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      guardRec.ctx,
      [
        makeCell(2.3, 2.0, { hasLantern: true }),
        makeCell(2, 2, { hasLantern: false }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.1,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const guardFills = guardRec.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH);
    expect(guardFills).toHaveLength(1);
    expect(guardFills[0]?.cx).toBeCloseTo(2.8 * TILE_SIZE, 6);
  });

  it('3b. 5F Bell Resonance offscreen stash & apron upgrade fractional (gx, gy) to exact integer even when saturated', () => {
    const onScreenFloor = makeCell(0, 2, { marker: 'none' });

    // Unsaturated off-screen stash upgrade: [-1.2, 2] then exact [-1, 2]
    const unsatRec = createRecorder();
    drawBellGalleryResonanceOverlay(
      unsatRec.ctx,
      [
        onScreenFloor,
        makeCell(-1.2, 2, { marker: 'boss' }),
        makeCell(-1, 2, { marker: 'boss' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      1.2,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const unsatArcs = unsatRec.arcs.filter((a) => a.style === BELL_RESONANCE_CHIME_WAVE);
    expect(unsatArcs.length).toBeGreaterThanOrEqual(1);
    for (const a of unsatArcs) {
      expect(a.cx, '5F Bell Resonance offscreen stash must upgrade (-1.2,2) to exact (-1,2)').toBeCloseTo(
        -0.5 * TILE_SIZE,
        5,
      );
    }

    // Saturated off-screen stash (6+ reachable offscreen emitters hitting compaction -> confirmedReachableOffscreen >= 6)
    // followed by exact (-1, 2) matching first stashed fractional (-1.2, 2): must still upgrade (-1.2, 2) -> (-1, 2)!
    const satCells: DungeonRenderCell[] = [
      makeCell(0, 0, { marker: 'none' }),
      makeCell(0, 1, { marker: 'none' }),
      makeCell(0, 2, { marker: 'none' }),
      makeCell(0, 3, { marker: 'none' }),
      makeCell(0, 4, { marker: 'none' }),
      makeCell(0, 5, { marker: 'none' }),
      makeCell(-1.2, 0, { marker: 'boss' }),
      makeCell(-1, 1, { marker: 'boss' }),
      makeCell(-1, 2, { marker: 'boss' }),
      makeCell(-1, 3, { marker: 'boss' }),
      makeCell(-1, 4, { marker: 'boss' }),
      makeCell(-1, 5, { marker: 'boss' }),
      // Extra dummy offscreen cells to force compaction past maxOffscreenStashLen (18)
      makeCell(-1, 6, { marker: 'boss' }),
      makeCell(-1, 7, { marker: 'boss' }),
      makeCell(-1, 8, { marker: 'boss' }),
      makeCell(-1, 9, { marker: 'boss' }),
      makeCell(-1, 10, { marker: 'boss' }),
      makeCell(-1, 11, { marker: 'boss' }),
      makeCell(-1, 12, { marker: 'boss' }),
      makeCell(-1, 13, { marker: 'boss' }),
      makeCell(-1, 14, { marker: 'boss' }),
      makeCell(-1, 15, { marker: 'boss' }),
      makeCell(-1, 16, { marker: 'boss' }),
      makeCell(-1, 17, { marker: 'boss' }),
      makeCell(-1, 18, { marker: 'boss' }),
      // Trailing exact integer matching first stashed fractional (-1.2, 0)!
      makeCell(-1, 0, { marker: 'boss' }),
    ];
    const satRec = createRecorder();
    drawBellGalleryResonanceOverlay(
      satRec.ctx,
      satCells,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      1.2,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const row0Arcs = satRec.arcs.filter(
      (a) => a.style === BELL_RESONANCE_CHIME_WAVE && Math.abs(a.cy - 0.5 * TILE_SIZE) < 1,
    );
    expect(row0Arcs.length).toBeGreaterThanOrEqual(1);
    for (const a of row0Arcs) {
      expect(
        a.cx,
        '5F Bell Resonance saturated offscreen stash must STILL upgrade (-1.2,0) to exact (-1,0)',
      ).toBeCloseTo(-0.5 * TILE_SIZE, 5);
    }
  });

  it('3c. 2F Stele Mist Loop 2, Loop 4, and apron prefer exact integer coords while blocking plain ambient from moving focal emitters', () => {
    const getMistAvgCx = (rec: RecordingCtxHandle): number => {
      const mist = rec.strokes.filter((s) => s.style === STELE_MIST_FILAMENT_PIGMENT);
      expect(mist.length).toBeGreaterThanOrEqual(1);
      return mist.reduce((sum, op) => sum + op.cx, 0) / mist.length;
    };

    // Loop 2 on-screen focal: [sanctuary(2.3, 2), sanctuary(2, 2)] matches solo sanctuary(2, 2)
    const refFocal = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      refFocal.ctx,
      [makeCell(2, 2, { marker: 'sanctuary' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      1.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const dupFocal = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      dupFocal.ctx,
      [
        makeCell(2.3, 2, { marker: 'sanctuary' }),
        makeCell(2, 2, { marker: 'sanctuary' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      1.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(getMistAvgCx(dupFocal)).toBeCloseTo(getMistAvgCx(refFocal), 4);

    // Loop 4 on-screen ambient lattice ((5 + 2*0) % 5 === 0): [plain(5.3, 0), plain(5, 0)] matches solo plain(5, 0)
    const refAmb = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      refAmb.ctx,
      [makeCell(5, 0, { marker: 'none' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      1.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const dupAmb = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      dupAmb.ctx,
      [
        makeCell(5.3, 0, { marker: 'none' }),
        makeCell(5, 0, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      1.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(getMistAvgCx(dupAmb)).toBeCloseTo(getMistAvgCx(refAmb), 4);

    // Guard: plain ambient (5, 0) MUST NOT overwrite focal sanctuary (5.3, 0)!
    const refFracFocal = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      refFracFocal.ctx,
      [makeCell(5.3, 0, { marker: 'sanctuary' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      1.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const guardAmb = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      guardAmb.ctx,
      [
        makeCell(5.3, 0, { marker: 'sanctuary' }),
        makeCell(5, 0, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      1.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(getMistAvgCx(guardAmb)).toBeCloseTo(getMistAvgCx(refFracFocal), 4);

    // Off-screen Loop 2 stash upgrade: [-1.2, 2] then [-1, 2] matches solo [-1, 2]
    const refOff = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      refOff.ctx,
      [makeCell(0, 2, { marker: 'none' }), makeCell(-1, 2, { marker: 'sanctuary' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      1.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const dupOff = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      dupOff.ctx,
      [
        makeCell(0, 2, { marker: 'none' }),
        makeCell(-1.2, 2, { marker: 'sanctuary' }),
        makeCell(-1, 2, { marker: 'sanctuary' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      1.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(getMistAvgCx(dupOff)).toBeCloseTo(getMistAvgCx(refOff), 4);

    // Preserve Commit 208J [58.4]: lit brazier at (2,2) does NOT dispel (2.2, 2)
    const litBrazier: readonly SteleBrazierRenderItem[] = [
      { x: 2, y: 2, state: 'lit', lightRadius: 5, turnsRemaining: 4 },
    ];
    const preserveRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      preserveRec.ctx,
      [makeCell(2.2, 2, { marker: 'altar' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      1.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      litBrazier,
    );
    expect(
      preserveRec.strokes.filter((s) => s.style === STELE_MIST_FILAMENT_PIGMENT).length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('3d. 1F Lantern Motes Loop 1, 1b, 2, and 2b prefer exact integer coords while blocking ambient plinths from moving focal emitters', () => {
    const getMoteAvgCx = (rec: RecordingCtxHandle): number => {
      expect(rec.arcs.length).toBeGreaterThanOrEqual(2);
      return rec.arcs.reduce((sum, a) => sum + a.cx, 0) / rec.arcs.length;
    };

    // Loop 1 focal: [lantern(2.3, 2), lantern(2, 2)] matches solo lantern(2, 2)
    const refFocal = createRecorder();
    drawCourtyardLanternMotesOverlay(
      refFocal.ctx,
      [makeCell(2, 2, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.3,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const dupFocal = createRecorder();
    drawCourtyardLanternMotesOverlay(
      dupFocal.ctx,
      [makeCell(2.3, 2, { hasLantern: true }), makeCell(2, 2, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.3,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(getMoteAvgCx(dupFocal)).toBeCloseTo(getMoteAvgCx(refFocal), 4);

    // Loop 1b wall sconce target: sconce(2, 1) -> South prefers exact (2, 2) over leading (2.3, 2)
    const refSconce = createRecorder();
    drawCourtyardLanternMotesOverlay(
      refSconce.ctx,
      [makeCell(2, 2, { hasLantern: false })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.3,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [makeCell(2, 1, { walkable: false, hasLantern: true })],
    );
    const dupSconce = createRecorder();
    drawCourtyardLanternMotesOverlay(
      dupSconce.ctx,
      [makeCell(2.3, 2, { hasLantern: false }), makeCell(2, 2, { hasLantern: false })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.3,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [makeCell(2, 1, { walkable: false, hasLantern: true })],
    );
    expect(getMoteAvgCx(dupSconce)).toBeCloseTo(getMoteAvgCx(refSconce), 4);

    // Loop 2 player tile: [plain(2.3, 1), plain(2, 1)] prefers exact (2, 1)
    const refPlayer = createRecorder();
    drawCourtyardLanternMotesOverlay(
      refPlayer.ctx,
      [makeCell(2, 1, { hasLantern: false })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.3,
      2,
      1,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const dupPlayer = createRecorder();
    drawCourtyardLanternMotesOverlay(
      dupPlayer.ctx,
      [makeCell(2.3, 1, { hasLantern: false }), makeCell(2, 1, { hasLantern: false })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.3,
      2,
      1,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(getMoteAvgCx(dupPlayer)).toBeCloseTo(getMoteAvgCx(refPlayer), 4);

    // Loop 2b ambient plinth: [plain(2.3, 2), plain(2, 2)] prefers exact (2, 2),
    // while plain (2, 2) NEVER moves a focal lantern at (2.3, 2)!
    const refAmb = createRecorder();
    drawCourtyardLanternMotesOverlay(
      refAmb.ctx,
      [makeCell(2, 2, { hasLantern: false })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.3,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const dupAmb = createRecorder();
    drawCourtyardLanternMotesOverlay(
      dupAmb.ctx,
      [makeCell(2.3, 2, { hasLantern: false }), makeCell(2, 2, { hasLantern: false })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.3,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(getMoteAvgCx(dupAmb)).toBeCloseTo(getMoteAvgCx(refAmb), 4);

    const refFracFocal = createRecorder();
    drawCourtyardLanternMotesOverlay(
      refFracFocal.ctx,
      [makeCell(2.3, 2, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.3,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const guardAmb = createRecorder();
    drawCourtyardLanternMotesOverlay(
      guardAmb.ctx,
      [makeCell(2.3, 2, { hasLantern: true }), makeCell(2, 2, { hasLantern: false })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.3,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(getMoteAvgCx(guardAmb)).toBeCloseTo(getMoteAvgCx(refFracFocal), 4);

    // [R1-P2-1] Loop 2b must skip buckets reserved in SCRATCH_COURTYARD_OVERFLOW_FOCAL
    // so an ambient plinth at (0,0) never overwrites or downgrades a 7th overflow focal sanctuary at (0.4, 0)
    const sixLanterns = Array.from({ length: 6 }, (_, idx) =>
      makeCell(20 + idx * 3, 20, { hasLantern: true }),
    );
    const refOverflow = createRecorder();
    drawCourtyardLanternMotesOverlay(
      refOverflow.ctx,
      [...sixLanterns, makeCell(0.4, 0, { marker: 'sanctuary' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.0,
      undefined,
      undefined,
      2000,
      2000,
    );
    const guardOverflow = createRecorder();
    drawCourtyardLanternMotesOverlay(
      guardOverflow.ctx,
      [...sixLanterns, makeCell(0.4, 0, { marker: 'sanctuary' }), makeCell(0, 0)],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      1.0,
      undefined,
      undefined,
      2000,
      2000,
    );
    const nearOverflowRef = refOverflow.fills.filter((f) => f.cx < 120 && f.cy < 120);
    const nearOverflowGuard = guardOverflow.fills.filter((f) => f.cx < 120 && f.cy < 120);
    expect(nearOverflowRef.length).toBeGreaterThanOrEqual(2);
    expect(nearOverflowGuard.length).toBe(nearOverflowRef.length);
    const avgRefOverCx =
      nearOverflowRef.reduce((sum, f) => sum + f.cx, 0) / nearOverflowRef.length;
    const avgGuardOverCx =
      nearOverflowGuard.reduce((sum, f) => sum + f.cx, 0) / nearOverflowGuard.length;
    const maxRefOverAlpha = Math.max(...nearOverflowRef.map((f) => f.alpha));
    const maxGuardOverAlpha = Math.max(...nearOverflowGuard.map((f) => f.alpha));
    expect(maxRefOverAlpha).toBeGreaterThan(0.2);
    expect(avgGuardOverCx, '[R1-P2-1] overflow focal center preserved').toBeCloseTo(avgRefOverCx, 4);
    expect(maxGuardOverAlpha, '[R1-P2-1] overflow focal alpha preserved').toBeCloseTo(
      maxRefOverAlpha,
      4,
    );
  });
});

// =============================================================================
// 4. [WORLD-AUD-59.4][P1] Pre-Snapped Flat Pass 2b Buffers
// =============================================================================

describe('[WORLD-AUD-59.4][P1] Pre-snapped flat Pass 2b buffers (0 live cell re-reads, 0 double-compositing)', () => {
  it('4a. Pass 2b incurs 0 live re-reads on wall/floor animated seal cells across cold build, cache hit & pure-scroll shift, and never throws or drops on throwing read #2', () => {
    const dom = installMockDocument();
    try {
      let wallReads = 0;
      const wallBossCell: DungeonRenderCell = {
        get x(): number {
          wallReads += 1;
          if (wallReads > 1) {
            throw new Error('pass2b-wall-reread-boom');
          }
          return 2;
        },
        get y(): number {
          return 1;
        },
        walkable: false,
        fog: 'visible',
        marker: 'boss',
        hasLantern: false,
      };
      const floorCell = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'exit' });
      const dungeon: DungeonRenderView = {
        floor: 4,
        width: 5,
        height: 5,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: [wallBossCell, floorCell],
      };

      // Frame 1 (cold build): wallBossCell.x must be read strictly ONCE (0 Pass 2b re-reads!)
      const rec1 = createRecorder();
      expect(() =>
        drawDungeonViewport(rec1.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, 1.0, {
          cameraX: 2,
          cameraY: 2,
        }),
      ).not.toThrow();
      expect(rec1.getSaveDepth()).toBe(0);
      expect(wallReads, 'Cold build: wallBossCell.x must be read strictly 1x (0 Pass 2b re-reads)').toBe(1);
      // Pass 2b clips each animated seal strictly to its tile rect -> 2 tile clips (floor exit + wall boss) + 1 viewport clip = 3!
      const wallBossClips1 = rec1.clips.filter(
        (c) => c.length === 1 && c[0] !== undefined && c[0].w === c[0].h && c[0].w <= 64,
      );
      expect(wallBossClips1.length, 'Cold build: both exit floor seal and wall boss seal must paint').toBe(2);

      // Frame 2 (cache hit): 0 reads of wallBossCell.x, BOTH seals still painted!
      const rec2 = createRecorder();
      expect(() =>
        drawDungeonViewport(rec2.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, 1.5, {
          cameraX: 2,
          cameraY: 2,
        }),
      ).not.toThrow();
      expect(rec2.getSaveDepth()).toBe(0);
      expect(wallReads, 'Cache hit: wallBossCell.x must incur 0 additional reads').toBe(1);
      const wallBossClips2 = rec2.clips.filter(
        (c) => c.length === 1 && c[0] !== undefined && c[0].w === c[0].h && c[0].w <= 64,
      );
      expect(wallBossClips2.length, 'Cache hit: both seals must still paint from pre-snapped meta').toBe(2);

      // Frame 3 (pure-scroll shift beyond pad -> tryIncrementalStaticPatch pure-scroll path): 0 reads!
      const rec3 = createRecorder();
      expect(() =>
        drawDungeonViewport(rec3.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, 2.0, {
          cameraX: 4.5,
          cameraY: 2,
        }),
      ).not.toThrow();
      expect(rec3.getSaveDepth()).toBe(0);
      expect(wallReads, 'Pure-scroll patch: wallBossCell.x must incur 0 additional reads').toBe(1);
      const wallBossClips3 = rec3.clips.filter(
        (c) => c.length === 1 && c[0] !== undefined && c[0].w === c[0].h && c[0].w <= 64,
      );
      expect(wallBossClips3.length, 'Pure-scroll patch: both seals must still paint from pre-snapped meta').toBe(2);
    } finally {
      dom.restore();
    }
  });

  it('4b. mutating exit cell x-getter (2 -> 3) NEVER shifts Pass 2b onto static vault(3,2) or double-composites it', () => {
    const dom = installMockDocument();
    try {
      let exitXReads = 0;
      const mutatingExitCell: DungeonRenderCell = {
        get x(): number {
          exitXReads += 1;
          return exitXReads === 1 ? 2 : 3;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'exit',
        hasLantern: false,
      };
      const staticVaultCell = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'vault' });
      const dungeon: DungeonRenderView = {
        floor: 4,
        width: 6,
        height: 6,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: [mutatingExitCell, staticVaultCell],
      };

      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, 1.0, {
        cameraX: 2.5,
        cameraY: 2,
      });
      expect(rec.getSaveDepth()).toBe(0);
      // Tile size at VIEWPORT.width x VIEWPORT.height with 6x6 grid = 64px; camera at (2.5, 2)
      const expectedOriginX = VIEWPORT.width * 0.5 - (2.5 + 0.5) * 64;
      const tileClips = rec.clips
        .filter((c) => c.length === 1 && c[0] !== undefined && c[0].w === c[0].h && c[0].w <= 64)
        .map((c) => c[0]);
      expect(tileClips).toHaveLength(1);
      expect(
        tileClips[0]?.x,
        'Pass 2b must clip & paint animated exit at pre-snapped x=2 (not mutated x=3 vault)',
      ).toBeCloseTo(expectedOriginX + 2 * 64, 4);
    } finally {
      dom.restore();
    }
  });
});

// =============================================================================
// 5. [WORLD-AUD-59.5][P2] Single-Read Options & 0e5562df R2 Polish
// =============================================================================

describe('[WORLD-AUD-59.5][P2] Single-read try/catch options & 0e5562df R2 polish', () => {
  it('5a. drawDungeonViewport single-reads each options field inside per-field try/catch (throwing & mutating getters safe)', () => {
    const dungeon: DungeonRenderView = {
      floor: 1,
      width: 5,
      height: 5,
      playerX: 2,
      playerY: 2,
      cells: [makeCell(2, 2, { walkable: true, fog: 'visible' })],
    };

    // Single-read spy + mutating values on 2nd read
    const readCounts = {
      cameraX: 0,
      cameraY: 0,
      playerRenderX: 0,
      playerRenderY: 0,
      skipPlayerToken: 0,
    };
    const spyOpts: DungeonViewportOptions = {
      get cameraX(): number {
        readCounts.cameraX += 1;
        return readCounts.cameraX === 1 ? 2 : Number.NaN;
      },
      get cameraY(): number {
        readCounts.cameraY += 1;
        return readCounts.cameraY === 1 ? 2 : Number.NaN;
      },
      get playerRenderX(): number {
        readCounts.playerRenderX += 1;
        return readCounts.playerRenderX === 1 ? 2 : Number.NaN;
      },
      get playerRenderY(): number {
        readCounts.playerRenderY += 1;
        return readCounts.playerRenderY === 1 ? 2 : Number.NaN;
      },
      get skipPlayerToken(): boolean {
        readCounts.skipPlayerToken += 1;
        return false;
      },
    };
    const spyRec = createRecorder();
    expect(() =>
      drawDungeonViewport(spyRec.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, 1.0, spyOpts),
    ).not.toThrow();
    expect(spyRec.getSaveDepth()).toBe(0);
    expect(readCounts).toEqual({
      cameraX: 1,
      cameraY: 1,
      playerRenderX: 1,
      playerRenderY: 1,
      skipPlayerToken: 1,
    });

    // Throwing getters on ALL 5 fields must never throw or leak save depth
    const throwingOpts: DungeonViewportOptions = {
      get cameraX(): number {
        throw new Error('boom-camX');
      },
      get cameraY(): number {
        throw new Error('boom-camY');
      },
      get playerRenderX(): number {
        throw new Error('boom-prX');
      },
      get playerRenderY(): number {
        throw new Error('boom-prY');
      },
      get skipPlayerToken(): boolean {
        throw new Error('boom-skip');
      },
    };
    const throwRec = createRecorder();
    expect(() =>
      drawDungeonViewport(throwRec.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, 1.0, throwingOpts),
    ).not.toThrow();
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.nonFiniteCalls).toHaveLength(0);
  });

  it('5b. releaseTileFloorCache single-reads preserveCanvasBacking & keepVignetteFloor inside try/catch', () => {
    // Case 1: preserveCanvasBacking=false -> keepVignetteFloor read 0x
    const countsFalse = { preserve: 0, keep: 0 };
    const optsFalse: ReleaseTileFloorCacheOptions = {
      get preserveCanvasBacking(): boolean {
        countsFalse.preserve += 1;
        return false;
      },
      get keepVignetteFloor(): number {
        countsFalse.keep += 1;
        return 1;
      },
    };
    expect(() => releaseTileFloorCache(optsFalse)).not.toThrow();
    expect(countsFalse).toEqual({ preserve: 1, keep: 0 });

    // Case 2: preserveCanvasBacking=true -> each read 1x
    const countsTrue = { preserve: 0, keep: 0 };
    const optsTrue: ReleaseTileFloorCacheOptions = {
      get preserveCanvasBacking(): boolean {
        countsTrue.preserve += 1;
        return true;
      },
      get keepVignetteFloor(): number {
        countsTrue.keep += 1;
        return 1;
      },
    };
    expect(() => releaseTileFloorCache(optsTrue)).not.toThrow();
    expect(countsTrue).toEqual({ preserve: 1, keep: 1 });

    // Case 3: throwing preserveCanvasBacking must not throw and must skip keepVignetteFloor
    let keepReadOnThrow = 0;
    const optsThrowPreserve: ReleaseTileFloorCacheOptions = {
      get preserveCanvasBacking(): boolean {
        throw new Error('boom-preserve');
      },
      get keepVignetteFloor(): number {
        keepReadOnThrow += 1;
        return 1;
      },
    };
    expect(() => releaseTileFloorCache(optsThrowPreserve)).not.toThrow();
    expect(keepReadOnThrow).toBe(0);

    // Case 4: preserveCanvasBacking=true + throwing keepVignetteFloor must not throw
    const optsThrowKeep: ReleaseTileFloorCacheOptions = {
      preserveCanvasBacking: true,
      get keepVignetteFloor(): number {
        throw new Error('boom-keep');
      },
    };
    expect(() => releaseTileFloorCache(optsThrowKeep)).not.toThrow();
  });

  it('5c. [R2 Polish 1] throwing ctx.createLinearGradient getter is guarded cleanly in player cloak & tile linear gradients', () => {
    const dungeon: DungeonRenderView = {
      floor: 1,
      width: 5,
      height: 5,
      playerX: 2,
      playerY: 2,
      cells: [
        makeCell(2, 1, { walkable: false, fog: 'visible' }),
        makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'sanctuary', hasLantern: true }),
      ],
    };
    const hostileRec = createRecorder({ throwOnCreateLinearGradient: true });
    expect(() =>
      drawDungeonViewport(hostileRec.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, 1.0),
    ).not.toThrow();
    expect(hostileRec.getSaveDepth()).toBe(0);
    expect(hostileRec.nonFiniteCalls).toHaveLength(0);
    expect(hostileRec.ops.length).toBeGreaterThan(0);
  });

  it('5d. [R2 Polish 2] tryIncrementalStaticPatch diff-patch dirty clip uses canClipCanvasCtx(staticCtx) safely on throwing clip getter', () => {
    const dom = installMockDocument(() => ({ throwOnClip: true }));
    try {
      const cells1: DungeonRenderCell[] = [
        makeCell(1, 1, { walkable: false, fog: 'visible' }),
        makeCell(2, 2, { walkable: true, fog: 'visible' }),
        makeCell(3, 2, { walkable: true, fog: 'hidden' }),
      ];
      const cells2: DungeonRenderCell[] = [
        makeCell(1, 1, { walkable: false, fog: 'visible' }),
        makeCell(2, 2, { walkable: true, fog: 'visible' }),
        makeCell(3, 2, { walkable: true, fog: 'visible' }),
      ];
      const rec1 = createRecorder();
      expect(() =>
        drawDungeonViewport(
          rec1.ctx,
          { floor: 1, width: 6, height: 6, playerX: 2, playerY: 2, cells: cells1 },
          VIEWPORT.width,
          VIEWPORT.height,
          1.0,
        ),
      ).not.toThrow();
      expect(rec1.getSaveDepth()).toBe(0);

      // Frame 2: single-cell fog reveal triggers tryIncrementalStaticPatch diff-patch dirty clip on staticCtx!
      const rec2 = createRecorder();
      expect(() =>
        drawDungeonViewport(
          rec2.ctx,
          { floor: 1, width: 6, height: 6, playerX: 2, playerY: 2, cells: cells2 },
          VIEWPORT.width,
          VIEWPORT.height,
          1.5,
        ),
      ).not.toThrow();
      expect(rec2.getSaveDepth()).toBe(0);
      expect(rec2.nonFiniteCalls).toHaveLength(0);
    } finally {
      dom.restore();
    }
  });
});

// =============================================================================
// 6. Static Redlines, Zero-Alloc Hygiene & Pass 2b Buffer Governance
// =============================================================================

describe('[Commit 208K] Static redlines, zero-alloc hygiene & Pass 2b buffer governance', () => {
  it('6. enforces source redlines, zero hot-path allocations, and flat Pass 2b cache cleanup', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const selfSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-59-r59-closure.test.ts'),
      'utf8',
    );
    const bareAlpha = '.' + ALPHA_PROP;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const suppressRe = new RegExp('@ts-(?:ig' + 'nore|expect-' + 'error)|es' + 'lint-disable');
    const consoleRe = new RegExp('\\bcon' + 'sole\\.');

    const stripComments = (s: string): string =>
      s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    const selfCode = stripComments(selfSrc);
    expect(selfSrc).not.toContain(SHADOW_PROP);
    expect(selfSrc).not.toContain(bareAlpha);
    expect(selfCode).not.toMatch(anyTypeRe);
    expect(selfCode).not.toMatch(postfixBangRe);
    expect(selfSrc).not.toMatch(suppressRe);
    expect(selfCode).not.toMatch(consoleRe);

    const tilesCode = stripComments(tilesSrc);
    expect(tilesSrc).not.toContain(SHADOW_PROP);
    expect(tilesSrc.split(bareAlpha).length - 1).toBe(2);
    expect(tilesSrc).not.toMatch(suppressRe);
    expect(tilesCode).not.toMatch(anyTypeRe);
    expect(tilesCode).not.toMatch(postfixBangRe);
    expect(tilesCode).not.toMatch(consoleRe);

    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    expect(tilesSrc.slice(patchStart, vpStart)).not.toMatch(
      /\bnew\s+(?:Map|Set|Uint8Array|Uint16Array|Uint32Array)\b/,
    );

    const emptyPass2bIdx = tilesSrc.indexOf('const EMPTY_PASS2B_META');
    expect(emptyPass2bIdx).toBeGreaterThan(-1);
    expect(emptyPass2bIdx).toBeLessThan(patchStart);

    const nodalStart = tilesSrc.indexOf('function isBellNodalAmbientAnchor(');
    const chamberStart = tilesSrc.indexOf('function isChamberFramingAnchorMarker(');
    const pushBucketsStart = tilesSrc.indexOf('function pushCellToRenderBuckets(');
    expect(nodalStart).toBeGreaterThan(-1);
    expect(chamberStart).toBeGreaterThan(nodalStart);
    expect(pushBucketsStart).toBeGreaterThan(chamberStart);

    const nodalCode = stripComments(tilesSrc.slice(nodalStart, pushBucketsStart));
    expect(nodalCode).not.toContain('{}');
    expect(nodalCode).not.toMatch(/(?<![\w)])\[\]/);

    const chamberCode = stripComments(tilesSrc.slice(chamberStart, pushBucketsStart));
    expect(chamberCode).not.toContain('{}');
    expect(chamberCode).not.toContain('[]');

    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\nexport function disposeTileCaches(', releaseStart);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBody = tilesSrc.slice(releaseStart, releaseEnd);
    expect(releaseBody).toContain('prev.animatedFloorSealMeta.length = 0');
    expect(releaseBody).toContain('prev.animatedLanternSconceMeta.length = 0');
    expect(releaseBody).toContain('prev.animatedWallSealMeta.length = 0');
  });
});
