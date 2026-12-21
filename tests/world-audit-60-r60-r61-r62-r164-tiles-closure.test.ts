import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  TILE_METRICS,
  VIEWPORT,
  type FogState,
  type RoomMarker,
} from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import {
  FLOOR_THEMES,
  SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS,
  type FloorNumber,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import {
  CORRODE_TIDE_ABYSS_FILL,
  SEAL_COURT_INLAY_PIGMENTS,
  SEAL_COURT_VERDIGRIS_PATINA,
  disposeTileCaches,
  drawBellGalleryNodalResonanceOverlay,
  drawBellGalleryResonanceOverlay,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawCourtyardHearthGlowOverlay,
  drawCourtyardLanternMotesOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawFloorRoomSeal,
  drawLanternSconce,
  drawPlayerToken,
  drawSealCourtAmbientOverlay,
  drawSealCourtCadenceOverlay,
  drawSpecialRoomChamberFramingOverlay,
  drawStaticDungeonPass,
  drawSteleCloisterMistDriftOverlay,
  drawWallRoomSeal,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
  type TileRenderInput,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;

// =============================================================================
// Headless Canvas2D Recorder & Photometry Helpers
// =============================================================================

interface RecordedOp {
  readonly kind: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly cx: number;
  readonly cy: number;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly nonFiniteCalls: string[];
  getSaveDepth: () => number;
}

interface RecorderOptions {
  readonly omitDrawImage?: boolean;
  readonly throwingGetters?: Readonly<Record<string, number>>;
}

function createRecorder(opts?: RecorderOptions): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  const nonFiniteCalls: string[] = [];
  let saveDepth = 0;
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
      lineWidth: lineWidthValue,
      minX,
      maxX,
      minY,
      maxY,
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
      recordPathOp('fill');
    },
    stroke(): void {
      recordPathOp('stroke');
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkNums('fillRect', x, y, w, h);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      ops.push({
        kind: 'fillRect',
        style: fillStyleValue,
        alpha: alphaValue,
        lineWidth: lineWidthValue,
        minX,
        maxX,
        minY,
        maxY,
        cx: (minX + maxX) * 0.5,
        cy: (minY + maxY) * 0.5,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkNums('strokeRect', x, y, w, h);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      ops.push({
        kind: 'strokeRect',
        style: strokeStyleValue,
        alpha: alphaValue,
        lineWidth: lineWidthValue,
        minX,
        maxX,
        minY,
        maxY,
        cx: (minX + maxX) * 0.5,
        cy: (minY + maxY) * 0.5,
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkNums('clearRect', x, y, w, h);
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

  if (opts?.omitDrawImage !== true) {
    rawCtx.drawImage = (_img: unknown, x: number, y: number): void => {
      checkNums('drawImage', x, y);
    };
  }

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

  if (opts?.throwingGetters !== undefined) {
    for (const [prop, failOnRead] of Object.entries(opts.throwingGetters)) {
      const origFn = rawCtx[prop];
      let reads = 0;
      Object.defineProperty(rawCtx, prop, {
        configurable: true,
        enumerable: true,
        get(): unknown {
          reads += 1;
          if (reads >= failOnRead) {
            throw new Error(`injected throwing getter on ctx.${prop} read #${reads}`);
          }
          return origFn;
        },
      });
    }
  }

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    ops,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
  };
}

interface MockCanvasEntry {
  readonly canvas: HTMLCanvasElement;
  readonly ctxHandle: RecordingCtxHandle;
  width: number;
  height: number;
  revoke(): void;
}

function installMockDom(opts?: {
  readonly failCreateElementOnRead?: number;
  readonly staticCtxThrowingGetters?: Readonly<Record<string, number>>;
}): {
  readonly canvases: MockCanvasEntry[];
  getCreateElementReads: () => number;
  restore: () => void;
} {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = Object.prototype.hasOwnProperty.call(g, 'document');
  const prevDescriptor = Object.getOwnPropertyDescriptor(g, 'document');
  const canvases: MockCanvasEntry[] = [];
  let createElementReads = 0;

  const createElementFn = (_tag: string): HTMLCanvasElement => {
    const ctxHandle = createRecorder({
      throwingGetters: opts?.staticCtxThrowingGetters,
    });
    let w = 0;
    let h = 0;
    let isRevoked = false;
    const rawTarget: Record<string, unknown> = {
      get width(): number {
        if (isRevoked) {
          throw new TypeError("Cannot perform 'get' on a proxy that has been revoked");
        }
        return w;
      },
      set width(v: number) {
        if (isRevoked) {
          throw new TypeError("Cannot perform 'set' on a proxy that has been revoked");
        }
        w = v;
      },
      get height(): number {
        if (isRevoked) {
          throw new TypeError("Cannot perform 'get' on a proxy that has been revoked");
        }
        return h;
      },
      set height(v: number) {
        if (isRevoked) {
          throw new TypeError("Cannot perform 'set' on a proxy that has been revoked");
        }
        h = v;
      },
      getContext(kind: string): CanvasRenderingContext2D | null {
        if (isRevoked) {
          throw new TypeError("Cannot perform 'get' on a proxy that has been revoked");
        }
        return kind === '2d' ? ctxHandle.ctx : null;
      },
    };
    const entry: MockCanvasEntry = {
      canvas: rawTarget as unknown as HTMLCanvasElement,
      ctxHandle,
      get width(): number {
        return w;
      },
      set width(v: number) {
        w = v;
      },
      get height(): number {
        return h;
      },
      set height(v: number) {
        h = v;
      },
      revoke(): void {
        isRevoked = true;
      },
    };
    canvases.push(entry);
    return entry.canvas;
  };

  const mockDoc: Record<string, unknown> = {};
  Object.defineProperty(mockDoc, 'createElement', {
    configurable: true,
    enumerable: true,
    get(): (tag: string) => HTMLCanvasElement {
      createElementReads += 1;
      if (
        opts?.failCreateElementOnRead !== undefined &&
        createElementReads >= opts.failCreateElementOnRead
      ) {
        throw new Error(`injected document.createElement getter throw on read #${createElementReads}`);
      }
      return createElementFn;
    },
  });

  Object.defineProperty(g, 'document', {
    configurable: true,
    writable: true,
    value: mockDoc,
  });

  return {
    canvases,
    getCreateElementReads: () => createElementReads,
    restore(): void {
      if (hadDocument && prevDescriptor !== undefined) {
        Object.defineProperty(g, 'document', prevDescriptor);
      } else {
        delete g.document;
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

function makeThrowingCoreCell(x: number, y: number): DungeonRenderCell {
  return {
    x,
    y,
    get walkable(): boolean {
      throw new Error('injected throwing cell.walkable');
    },
    get fog(): FogState {
      throw new Error('injected throwing cell.fog');
    },
    get marker(): RoomMarker {
      throw new Error('injected throwing cell.marker');
    },
    get hasLantern(): boolean {
      throw new Error('injected throwing cell.hasLantern');
    },
  };
}

function makeGrid(
  w: number,
  h: number,
  cells: readonly DungeonRenderCell[],
): Array<DungeonRenderCell | undefined> {
  const grid = new Array<DungeonRenderCell | undefined>(w * h).fill(undefined);
  for (const c of cells) {
    if (Number.isInteger(c.x) && Number.isInteger(c.y) && c.x >= 0 && c.x < w && c.y >= 0 && c.y < h) {
      grid[c.y * w + c.x] = c;
    }
  }
  return grid;
}

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function compositeOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function additiveOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return {
    r: Math.min(255, bg.r + fg.r * alpha),
    g: Math.min(255, bg.g + fg.g * alpha),
    b: Math.min(255, bg.b + fg.b * alpha),
  };
}

function srgbToLinear(c: number): number {
  const v = Math.max(0, Math.min(255, c)) / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgb(v: number): number {
  const c = Math.max(0, Math.min(1, v));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * srgbToLinear(rgb.r) +
    0.7152 * srgbToLinear(rgb.g) +
    0.0722 * srgbToLinear(rgb.b)
  );
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = rgbLuminance(a);
  const lb = rgbLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

type CvdMode = 'normal' | 'protan' | 'deutan' | 'tritan';

const MACHADO_MATRICES: Record<Exclude<CvdMode, 'normal'>, readonly number[]> = {
  protan: [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  deutan: [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  tritan: [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
};

function simCvd(rgb: Rgb, mode: CvdMode): Rgb {
  if (mode === 'normal') return rgb;
  const m = MACHADO_MATRICES[mode];
  const lr = srgbToLinear(rgb.r);
  const lg = srgbToLinear(rgb.g);
  const lb = srgbToLinear(rgb.b);
  return {
    r: linearToSrgb((m[0] ?? 0) * lr + (m[1] ?? 0) * lg + (m[2] ?? 0) * lb),
    g: linearToSrgb((m[3] ?? 0) * lr + (m[4] ?? 0) * lg + (m[5] ?? 0) * lb),
    b: linearToSrgb((m[6] ?? 0) * lr + (m[7] ?? 0) * lg + (m[8] ?? 0) * lb),
  };
}

function rgbToLab(rgb: Rgb): { readonly L: number; readonly a: number; readonly b: number } {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

function deltaE76(c1: Rgb, c2: Rgb): number {
  const lab1 = rgbToLab(c1);
  const lab2 = rgbToLab(c2);
  return Math.hypot(lab1.L - lab2.L, lab1.a - lab2.a, lab1.b - lab2.b);
}

afterEach(() => {
  releaseTileFloorCache();
  disposeTileCaches();
});

// =============================================================================
// 1. [R60.1] preseedStaticNeighborCache Shadowed-Grid-Cell Supersede vs Stray Guard
// =============================================================================

describe('[R60.1] preseedStaticNeighborCache shadowed grid cell supersede vs stray guard', () => {
  it('1a. supersedes stale grid wall when replaced in cellsToDraw on both 6x6 and 257x257 grids with 0 reads on shadowed cell', () => {
    for (const [label, w, h] of [
      ['6x6 direct grid', 6, 6],
      ['257x257 map-fallback grid', 257, 257],
    ] as const) {
      let shadowedFogReads = 0;
      let shadowedWalkReads = 0;
      const staleWall11: DungeonRenderCell = {
        x: 1,
        y: 1,
        get walkable(): boolean {
          shadowedWalkReads += 1;
          return false;
        },
        get fog(): FogState {
          shadowedFogReads += 1;
          return 'visible';
        },
        marker: 'none',
        hasLantern: false,
      };
      const freshFloor11 = makeCell(1, 1, { walkable: true, fog: 'visible', isCorridor: false });
      const southFloor12 = makeCell(1, 2, { walkable: true, fog: 'visible', isCorridor: false });

      const staleGrid = makeGrid(w, h, [staleWall11, southFloor12]);
      const freshGrid = makeGrid(w, h, [freshFloor11, southFloor12]);

      const depthSupersede = createRecorder();
      const depthFreshRef = createRecorder();
      const depthWallRef = createRecorder();

      drawCorridorDepthPass(
        depthWallRef.ctx,
        [southFloor12],
        staleGrid,
        w,
        h,
        null,
        0,
        0,
        TILE_SIZE,
        1,
      );
      shadowedFogReads = 0;
      shadowedWalkReads = 0;
      drawCorridorDepthPass(
        depthSupersede.ctx,
        [staleWall11, freshFloor11, southFloor12],
        staleGrid,
        w,
        h,
        null,
        0,
        0,
        TILE_SIZE,
        1,
      );
      drawCorridorDepthPass(
        depthFreshRef.ctx,
        [freshFloor11, southFloor12],
        freshGrid,
        w,
        h,
        null,
        0,
        0,
        TILE_SIZE,
        1,
      );

      expect(depthWallRef.ops, `${label} depth wall ref differs from open floor`).not.toEqual(
        depthFreshRef.ops,
      );
      expect(depthSupersede.ops, `${label} depth supersede matches fresh floor`).toEqual(
        depthFreshRef.ops,
      );
      expect(shadowedFogReads, `${label} depth: 0 fog reads on shadowed staleWall11`).toBe(0);
      expect(shadowedWalkReads, `${label} depth: 0 walkable reads on shadowed staleWall11`).toBe(0);

      const staticSupersede = createRecorder();
      const staticFreshRef = createRecorder();
      drawStaticDungeonPass(
        staticSupersede.ctx,
        [staleWall11, freshFloor11, southFloor12],
        staleGrid,
        w,
        h,
        null,
        0,
        0,
        TILE_SIZE,
        1,
      );
      drawStaticDungeonPass(
        staticFreshRef.ctx,
        [freshFloor11, southFloor12],
        freshGrid,
        w,
        h,
        null,
        0,
        0,
        TILE_SIZE,
        1,
      );
      expect(staticSupersede.ops, `${label} static supersede matches fresh floor`).toEqual(
        staticFreshRef.ops,
      );
      expect(shadowedFogReads, `${label} static: 0 fog reads on shadowed staleWall11`).toBe(0);
      expect(shadowedWalkReads, `${label} static: 0 walkable reads on shadowed staleWall11`).toBe(0);
    }
  });

  it('1b. preserves stray non-grid cell & fractional coordinate isolation over real grid walls', () => {
    for (const [label, w, h] of [
      ['6x6 direct grid', 6, 6],
      ['257x257 map-fallback grid', 257, 257],
    ] as const) {
      const trueNorthWall = makeCell(2, 1, { walkable: false, fog: 'visible' });
      const southFloor = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
      const strayFloor = makeCell(2, 1, { walkable: true, fog: 'visible', isCorridor: false });
      const fracFloor = makeCell(2.2, 1, { walkable: true, fog: 'visible', isCorridor: false });
      const grid = makeGrid(w, h, [trueNorthWall, southFloor]);

      const refRec = createRecorder();
      const strayRec = createRecorder();
      const fracRec = createRecorder();

      drawCorridorDepthPass(refRec.ctx, [southFloor], grid, w, h, null, 0, 0, TILE_SIZE, 1);
      drawCorridorDepthPass(
        strayRec.ctx,
        [strayFloor, southFloor],
        grid,
        w,
        h,
        null,
        0,
        0,
        TILE_SIZE,
        1,
      );
      drawCorridorDepthPass(
        fracRec.ctx,
        [fracFloor, southFloor],
        grid,
        w,
        h,
        null,
        0,
        0,
        TILE_SIZE,
        1,
      );

      // Compare southFloor (2,2) ops specifically: stray/frac at (2,1)/(2.2,1) must not suppress north cast shadow on (2,2)
      const opsOnSouth = (ops: readonly RecordedOp[]): readonly RecordedOp[] =>
        ops.filter((o) => o.cy >= 2 * TILE_SIZE - 1 && o.cy <= 3 * TILE_SIZE + 1);
      expect(opsOnSouth(strayRec.ops), `${label}: stray cell must not poison grid wall`).toEqual(
        opsOnSouth(refRec.ops),
      );
      expect(opsOnSouth(fracRec.ops), `${label}: fractional cell must not poison grid wall`).toEqual(
        opsOnSouth(refRec.ops),
      );
    }
  });
});

// =============================================================================
// 2. [R60.2] + [R163-2] Guarded Secondary ctx Probes in tiles.ts
// =============================================================================

describe('[R60.2] + [R163-2] secondary ctx capability probes survive throwing getters', () => {
  it('2a. [R163-2] drawPlayerToken survives throwing createLinearGradient, translate, and scale getters (read #1 and read #2)', () => {
    for (const [label, throwingGetters] of [
      ['createLinearGradient read #1', { createLinearGradient: 1 }],
      ['translate read #1', { translate: 1 }],
      ['translate read #2 (post entry guard)', { translate: 2 }],
      ['scale read #1', { scale: 1 }],
      ['scale read #2 (post entry guard)', { scale: 2 }],
    ] as const) {
      const rec = createRecorder({ omitDrawImage: true, throwingGetters });
      expect(() => drawPlayerToken(rec.ctx, 64, 64, TILE_SIZE, 0.5), label).not.toThrow();
      expect(rec.getSaveDepth(), `${label} saveDepth`).toBe(0);
      expect(rec.nonFiniteCalls, `${label} nonFiniteCalls`).toHaveLength(0);
    }
  });

  it('2b. [R163-2] drawDungeonTile survives throwing createLinearGradient, translate, scale, and strokeRect getters', () => {
    const markedWall1F: TileRenderInput = {
      floor: 1,
      gridX: 2,
      gridY: 2,
      walkable: false,
      fog: 'visible',
      marker: 'vault',
      hasLantern: true,
    };
    const markedWall2F: TileRenderInput = {
      floor: 2,
      gridX: 3,
      gridY: 3,
      walkable: false,
      fog: 'visible',
      marker: 'boss',
      hasLantern: true,
    };

    for (const prop of ['createLinearGradient', 'translate', 'scale', 'strokeRect'] as const) {
      for (const tile of [markedWall1F, markedWall2F] as const) {
        const rec = createRecorder({ omitDrawImage: true, throwingGetters: { [prop]: 1 } });
        expect(
          () => drawDungeonTile(rec.ctx, tile, 48, 48, TILE_SIZE, 0.6),
          `drawDungeonTile F${tile.floor} throwing ${prop}`,
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toHaveLength(0);
      }
    }
  });

  it('2c. [R60.2] drawFloorRoomSeal, drawWallRoomSeal, drawLanternSconce, and doorway thresholds survive throwing secondary getters', () => {
    const vaultFloor: TileRenderInput = {
      floor: 1,
      gridX: 2,
      gridY: 2,
      walkable: true,
      fog: 'visible',
      marker: 'vault',
      hasLantern: true,
    };
    const vaultWall: TileRenderInput = {
      floor: 1,
      gridX: 2,
      gridY: 1,
      walkable: false,
      fog: 'visible',
      marker: 'vault',
      hasLantern: true,
    };

    for (const prop of ['translate', 'scale', 'strokeRect'] as const) {
      const r1 = createRecorder({ omitDrawImage: true, throwingGetters: { [prop]: 1 } });
      expect(() => drawFloorRoomSeal(r1.ctx, vaultFloor, 0, 0, TILE_SIZE, 0.4)).not.toThrow();
      expect(r1.getSaveDepth()).toBe(0);

      const r2 = createRecorder({ omitDrawImage: true, throwingGetters: { [prop]: 1 } });
      expect(() => drawWallRoomSeal(r2.ctx, vaultWall, 0, 0, TILE_SIZE, 0.4)).not.toThrow();
      expect(r2.getSaveDepth()).toBe(0);

      const r3 = createRecorder({ omitDrawImage: true, throwingGetters: { [prop]: 1 } });
      expect(() => drawLanternSconce(r3.ctx, vaultWall, 0, 0, TILE_SIZE, 0.4)).not.toThrow();
      expect(r3.getSaveDepth()).toBe(0);
    }

    // Doorway threshold layout triggering thresholdQuadCurveTo & traceChamferedThresholdPath
    const doorwayCells: DungeonRenderCell[] = [
      makeCell(1, 0, { walkable: false }),
      makeCell(2, 0, { walkable: false }),
      makeCell(3, 0, { walkable: false }),
      makeCell(1, 1, { walkable: true, isCorridor: true }),
      makeCell(2, 1, { walkable: true, isCorridor: false }),
      makeCell(3, 1, { walkable: true, isCorridor: false }),
      makeCell(1, 2, { walkable: false }),
      makeCell(2, 2, { walkable: true, isCorridor: false }),
      makeCell(3, 2, { walkable: true, isCorridor: false }),
    ];
    const grid = makeGrid(5, 5, doorwayCells);

    for (const [label, throwingGetters] of [
      ['quadraticCurveTo read #1', { quadraticCurveTo: 1 }],
      ['closePath read #2 (post entry guard)', { closePath: 2 }],
      ['translate read #2 (post entry guard)', { translate: 2 }],
    ] as const) {
      for (const floor of [1, 2, 3, 4, 5] as const) {
        const rec = createRecorder({ omitDrawImage: true, throwingGetters });
        expect(
          () => drawCorridorDepthPass(rec.ctx, doorwayCells, grid, 5, 5, null, 0, 0, TILE_SIZE, floor),
          `doorway threshold F${floor} ${label}`,
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
      }
    }
  });
});

// =============================================================================
// 3. [R60.3] Offscreen Document/Canvas/Patch Hardening
// =============================================================================

describe('[R60.3] single-read document.createElement, staticCtx.clearRect probe guard, and revoked canvas dim guards', () => {
  it('3a. survives stateful document.createElement throwing on read #3+ across static viewport, lantern glow sprite, and vignette', () => {
    // Read #1 & #2 succeed inside canUseStaticViewportCache; read #3 hits unguarded drawDungeonViewport access before fix.
    const dom = installMockDom({ failCreateElementOnRead: 3 });
    try {
      const cells: DungeonRenderCell[] = [
        makeCell(2, 2, { walkable: true, fog: 'visible', hasLantern: true }),
        makeCell(3, 2, { walkable: true, fog: 'visible' }),
      ];
      const view: DungeonRenderView = {
        floor: 1,
        width: 6,
        height: 6,
        playerX: 2,
        playerY: 2,
        cells,
      };
      const rec = createRecorder();
      expect(() =>
        drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(rec.ops.length).toBeGreaterThan(0);

      // Fresh DOM with throw on read #2 proves single-read static viewport cache acquisition succeeds without hitting a 2nd read
      releaseTileFloorCache();
      disposeTileCaches();
      dom.restore();
      const domSingle = installMockDom({ failCreateElementOnRead: 2 });
      try {
        const recSingle = createRecorder();
        expect(() =>
          drawDungeonViewport(recSingle.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.8),
        ).not.toThrow();
        expect(recSingle.getSaveDepth()).toBe(0);
        // Must have successfully created static offscreen canvas on read #1 without throwing on read #2!
        expect(domSingle.canvases.length).toBeGreaterThanOrEqual(1);
      } finally {
        domSingle.restore();
      }
    } finally {
      releaseTileFloorCache();
      disposeTileCaches();
      dom.restore();
    }
  });

  it('3b. tryIncrementalStaticPatch survives throwing staticCtx.clearRect getter on both within-pad and scroll-shift patches', () => {
    const dom = installMockDom({ staticCtxThrowingGetters: { clearRect: 1 } });
    try {
      const makeGridView = (px: number, revealWall: boolean): DungeonRenderView => {
        const cells: DungeonRenderCell[] = [];
        for (let y = 0; y < 12; y += 1) {
          for (let x = 0; x < 24; x += 1) {
            const isWall = y === 0 || y === 11 || (x === 8 && y === 5 && !revealWall);
            cells.push(makeCell(x, y, { walkable: !isWall, fog: 'visible' }));
          }
        }
        return { floor: 1, width: 24, height: 12, playerX: px, playerY: 5, cells };
      };

      const stage = createRecorder();
      // Frame 1: seed static offscreen cache
      drawDungeonViewport(stage.ctx, makeGridView(6, false), VIEWPORT.width, VIEWPORT.height, 0.1);
      expect(stage.getSaveDepth()).toBe(0);

      // Frame 2: within-pad cell flip triggers unshifted dirty-clip clearRect probe
      expect(() =>
        drawDungeonViewport(stage.ctx, makeGridView(7, true), VIEWPORT.width, VIEWPORT.height, 0.2),
      ).not.toThrow();
      expect(stage.getSaveDepth()).toBe(0);

      // Frame 3: > 2-tile jump triggers scroll-shift dirty-clip clearRect probe
      expect(() =>
        drawDungeonViewport(stage.ctx, makeGridView(11, false), VIEWPORT.width, VIEWPORT.height, 0.3),
      ).not.toThrow();
      expect(stage.getSaveDepth()).toBe(0);
    } finally {
      releaseTileFloorCache();
      disposeTileCaches();
      dom.restore();
    }
  });

  it('3c. revoked cached static & vignette canvases survive canDeferSignatureToPatch and releaseTileFloorCache({ preserveCanvasBacking: true })', () => {
    const dom = installMockDom();
    try {
      const cells1: DungeonRenderCell[] = [
        makeCell(2, 2, { walkable: true, fog: 'visible' }),
        makeCell(3, 2, { walkable: true, fog: 'visible' }),
      ];
      const cells2: DungeonRenderCell[] = [
        makeCell(2, 2, { walkable: true, fog: 'visible' }),
        makeCell(3, 2, { walkable: false, fog: 'visible' }),
      ];
      const stage = createRecorder();
      drawDungeonViewport(
        stage.ctx,
        { floor: 1, width: 6, height: 6, playerX: 2, playerY: 2, cells: cells1 },
        VIEWPORT.width,
        VIEWPORT.height,
        0.1,
      );
      expect(dom.canvases.length).toBeGreaterThanOrEqual(2);

      // Revoke ALL offscreen canvases (static + vignette + lantern glow)
      for (const c of dom.canvases) {
        c.revoke();
      }

      // Next frame with different cells hits canDeferSignatureToPatch -> must NOT throw on revoked .width/.height!
      expect(() =>
        drawDungeonViewport(
          stage.ctx,
          { floor: 1, width: 6, height: 6, playerX: 2, playerY: 2, cells: cells2 },
          VIEWPORT.width,
          VIEWPORT.height,
          0.2,
        ),
      ).not.toThrow();
      expect(stage.getSaveDepth()).toBe(0);

      // Re-seed fresh offscreen canvases, then revoke and call releaseTileFloorCache({ preserveCanvasBacking: true })
      const countBefore = dom.canvases.length;
      drawDungeonViewport(
        stage.ctx,
        { floor: 2, width: 6, height: 6, playerX: 2, playerY: 2, cells: cells1 },
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
      );
      for (const c of dom.canvases.slice(countBefore)) {
        c.revoke();
      }
      expect(() => releaseTileFloorCache({ preserveCanvasBacking: true })).not.toThrow();
    } finally {
      releaseTileFloorCache();
      disposeTileCaches();
      dom.restore();
    }
  });
});

// =============================================================================
// 4. [R60.4] Trailing Throwing-Getter Duplicates Tombstoning
// =============================================================================

describe('[R60.4] trailing throwing-getter duplicates tombstone across drawDungeonViewport, tryIncrementalStaticPatch & signature', () => {
  it('4a. tombstones trailing throwing duplicate in drawDungeonViewport (static, shadows, overlays & lights)', () => {
    const northWall21 = makeCell(2, 1, { walkable: false, fog: 'visible', hasLantern: true });
    const throwing21 = makeThrowingCoreCell(2, 1);
    const floor22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });

    const tombRec = createRecorder({ omitDrawImage: true });
    const refRec = createRecorder({ omitDrawImage: true });
    const wallRec = createRecorder({ omitDrawImage: true });

    drawDungeonViewport(
      tombRec.ctx,
      {
        floor: 1,
        width: 6,
        height: 6,
        playerX: 2,
        playerY: 2,
        cells: [northWall21, throwing21, floor22],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.5,
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      refRec.ctx,
      {
        floor: 1,
        width: 6,
        height: 6,
        playerX: 2,
        playerY: 2,
        cells: [floor22],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.5,
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      wallRec.ctx,
      {
        floor: 1,
        width: 6,
        height: 6,
        playerX: 2,
        playerY: 2,
        cells: [northWall21, floor22],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.5,
      { skipPlayerToken: true },
    );

    expect(wallRec.ops).not.toEqual(refRec.ops);
    expect(tombRec.ops).toEqual(refRec.ops);
    expect(tombRec.getSaveDepth()).toBe(0);
  });

  it('4b. tryIncrementalStaticPatch hands off trailing throwing duplicate to rebuild & tombstones cleanly', () => {
    const dom = installMockDom();
    try {
      const northWall21 = makeCell(2, 1, { walkable: false, fog: 'visible' });
      const throwing21 = makeThrowingCoreCell(2, 1);
      const floor22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });

      // Frame 1: seed valid-grid offscreen cache with northWall21 + floor22
      const stage1 = createRecorder();
      drawDungeonViewport(
        stage1.ctx,
        {
          floor: 1,
          width: 6,
          height: 6,
          playerX: 2,
          playerY: 2,
          cells: [northWall21, floor22],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.1,
        { skipPlayerToken: true },
      );

      // Frame 2 (within-pad): append trailing throwing21 -> must rebuild & tombstone (2,1)
      const stage2 = createRecorder();
      drawDungeonViewport(
        stage2.ctx,
        {
          floor: 1,
          width: 6,
          height: 6,
          playerX: 2,
          playerY: 2,
          cells: [northWall21, floor22, throwing21],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.1,
        { skipPlayerToken: true },
      );
      expect(stage2.getSaveDepth()).toBe(0);

      // Compare static canvas ops of Frame 2 against fresh baseline [floor22]
      const staticEntryAfterTomb = dom.canvases.find(
        (c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height,
      );
      expect(staticEntryAfterTomb).toBeDefined();
      const tombOpsCount = staticEntryAfterTomb?.ctxHandle.ops.length ?? 0;

      // Fresh run with [floor22] only
      releaseTileFloorCache();
      disposeTileCaches();
      const domRef = installMockDom();
      try {
        const stageRef = createRecorder();
        drawDungeonViewport(
          stageRef.ctx,
          {
            floor: 1,
            width: 6,
            height: 6,
            playerX: 2,
            playerY: 2,
            cells: [floor22],
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.1,
          { skipPlayerToken: true },
        );
        const refStaticEntry = domRef.canvases.find(
          (c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height,
        );
        expect(refStaticEntry).toBeDefined();
        const refOpsCount = refStaticEntry?.ctxHandle.ops.length ?? 0;
        // Static canvas ops of tombstoned rebuild must match [floor22] baseline (no northWall21 drawn on rebuilt pass)
        const tombTail = staticEntryAfterTomb?.ctxHandle.ops.slice(tombOpsCount - refOpsCount) ?? [];
        expect(tombTail).toEqual(refStaticEntry?.ctxHandle.ops);
      } finally {
        domRef.restore();
      }
    } finally {
      releaseTileFloorCache();
      disposeTileCaches();
      dom.restore();
    }
  });

  it('4c. signature distinguishes [visible, throwing] from [visible, null] (same cellsLen) and supports last-wins revival', () => {
    const dom = installMockDom();
    try {
      const floor22 = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'vault' });
      const throwing22 = makeThrowingCoreCell(2, 2);

      // Frame 1: [floor22, throwing22] -> tombstoned (empty floor)
      const stage1 = createRecorder();
      drawDungeonViewport(
        stage1.ctx,
        {
          floor: 1,
          width: 6,
          height: 6,
          playerX: 2,
          playerY: 2,
          cells: [floor22, throwing22],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      );
      const staticEntry = dom.canvases.find(
        (c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height,
      );
      expect(staticEntry).toBeDefined();
      const opsAfterTomb = staticEntry?.ctxHandle.ops.length ?? 0;

      // Frame 2: [floor22, null] has SAME cellsLen=2 -> MUST NOT false-hit tombstoned cache!
      const stage2 = createRecorder();
      drawDungeonViewport(
        stage2.ctx,
        {
          floor: 1,
          width: 6,
          height: 6,
          playerX: 2,
          playerY: 2,
          cells: [floor22, null as unknown as DungeonRenderCell],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      );
      expect(staticEntry?.ctxHandle.ops.length ?? 0).toBeGreaterThan(opsAfterTomb);

      // Last-wins revival: [floor22, throwing22, floor22Revived] matches [floor22Revived]
      releaseTileFloorCache();
      const floor22Revived = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'sanctuary' });
      const revRec = createRecorder({ omitDrawImage: true });
      const revRef = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        revRec.ctx,
        {
          floor: 1,
          width: 6,
          height: 6,
          playerX: 2,
          playerY: 2,
          cells: [floor22, throwing22, floor22Revived],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      );
      drawDungeonViewport(
        revRef.ctx,
        {
          floor: 1,
          width: 6,
          height: 6,
          playerX: 2,
          playerY: 2,
          cells: [floor22Revived],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      );
      expect(revRec.ops).toEqual(revRef.ops);
    } finally {
      releaseTileFloorCache();
      disposeTileCaches();
      dom.restore();
    }
  });
});

// =============================================================================
// 5. [R60.5] Option 1 — 4F Corrode Tide Photometry (#002048 & Ripple 0.52..0.64)
// =============================================================================

describe('[R60.5] 4F corrode tide Option 1 photometry (#002048 + Layer 3 ripple 0.52..0.64)', () => {
  it('5a. exports CORRODE_TIDE_ABYSS_FILL=#002048 and renders Layer 3 ripples at 0.52..0.64 while keeping L1=0.58', () => {
    expect(CORRODE_TIDE_ABYSS_FILL).toBe('#002048');
    const abyssRgb = hexToRgb(CORRODE_TIDE_ABYSS_FILL);
    expect(abyssRgb).toEqual({ r: 0, g: 32, b: 72 });
    expect(rgbLuminance(abyssRgb)).toBeCloseTo(0.01501, 4);

    const W = 5;
    const H = 5;
    const mask = new Array<boolean>(W * H).fill(false);
    mask[2 * W + 2] = true;
    const cell22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
    const p4 = FLOOR_THEMES[4].palette;

    // Ripple trough: sin(t * 3.8) = -1 -> t = (3*PI/2) / 3.8
    const tTrough = (Math.PI * 1.5) / 3.8;
    // Ripple peak: sin(t * 3.8) = +1 -> t = (PI/2) / 3.8
    const tPeak = (Math.PI * 0.5) / 3.8;

    const troughRec = createRecorder({ omitDrawImage: true });
    drawCorrodeTideOverlay(
      troughRec.ctx,
      { phase: 'surge', floodedMask: mask },
      W,
      H,
      [cell22],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[4],
      tTrough,
    );
    const peakRec = createRecorder({ omitDrawImage: true });
    drawCorrodeTideOverlay(
      peakRec.ctx,
      { phase: 'surge', floodedMask: mask },
      W,
      H,
      [cell22],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[4],
      tPeak,
    );

    const troughRipple = troughRec.ops.find(
      (o) => o.kind === 'stroke' && o.style === p4.accentBright,
    );
    const peakRipple = peakRec.ops.find(
      (o) => o.kind === 'stroke' && o.style === p4.accentBright,
    );
    expect(troughRipple).toBeDefined();
    expect(peakRipple).toBeDefined();
    expect(troughRipple?.alpha).toBeCloseTo(0.52, 4);
    expect(peakRipple?.alpha).toBeCloseTo(0.64, 4);
  });

  it('5b. satisfies dE76 >= 10 (N/P/D), >= 4.0 (Tritan), L <= 0.022, +Pass3 < 0.06652, 19-FG CR >= 4.5, and L3 ripple CR >= 3.0 across all 7 4F surfaces', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const abyss = hexToRgb(CORRODE_TIDE_ABYSS_FILL);
    const accentBright = hexToRgb(p4.accentBright);
    const amberBright = hexToRgb(PALETTE.amberBright);

    const surfaces: ReadonlyArray<readonly [string, Rgb]> = [
      ['floorBase', hexToRgb(p4.floorBase)],
      ['floorWash', hexToRgb(p4.floorWash)],
      ['causewayStone_cur', hexToRgb('#1C201B')],
      ['causewayStone_208k', hexToRgb('#1A1815')],
      ['sluiceBrass_cur', hexToRgb('#2A1D0C')],
      ['sluiceBrass_208k', hexToRgb('#261807')],
      ['sumpSlate', hexToRgb('#040D0E')],
    ];

    const foregrounds: ReadonlyArray<readonly [string, Rgb]> = [
      ['textPrimary', hexToRgb(PALETTE.textPrimary)],
      ['textSecondary', hexToRgb(PALETTE.textSecondary)],
      ['textMuted', hexToRgb(PALETTE.textMuted)],
      ['amberPrimary', hexToRgb(PALETTE.amberPrimary)],
      ['amberBright', hexToRgb(PALETTE.amberBright)],
      ['allyTeal', hexToRgb(PALETTE.allyTeal)],
      ['foeOchre', hexToRgb(PALETTE.foeOchre)],
      ['dangerCoral', hexToRgb(PALETTE.dangerCoral)],
      ['weaknessViolet', hexToRgb(PALETTE.weaknessViolet)],
      ['jadeBright', hexToRgb(PALETTE.jadeBright)],
      ['elMetal', hexToRgb(PALETTE.elMetal)],
      ['elWood', hexToRgb(PALETTE.elWood)],
      ['elWater', hexToRgb(PALETTE.elWater)],
      ['elFire', hexToRgb(PALETTE.elFire)],
      ['elEarth', hexToRgb(PALETTE.elEarth)],
      ['clanCorrode', hexToRgb(PALETTE.clanCorrode)],
      ['clanSeal', hexToRgb(PALETTE.clanSeal)],
      ['clanEcho', hexToRgb(PALETTE.clanEcho)],
      ['clanEmber', hexToRgb(PALETTE.clanEmber)],
    ];

    const cvdModes: readonly CvdMode[] = ['normal', 'protan', 'deutan', 'tritan'];

    for (const [sName, baseRgb] of surfaces) {
      const surgeL1 = compositeOver(abyss, 0.58, baseRgb);
      const surgeTrough = compositeOver(abyss, 0.06, surgeL1);
      const surgePeak = compositeOver(abyss, 0.18, surgeL1);
      const warnPeak = compositeOver(abyss, 0.34, baseRgb);

      // Surface luminance cap + Pass 3 additive budget
      expect(rgbLuminance(surgeL1), `${sName} surgeL1 L`).toBeLessThanOrEqual(0.022);
      expect(rgbLuminance(surgeTrough), `${sName} surgeTrough L`).toBeLessThanOrEqual(0.022);
      expect(rgbLuminance(surgePeak), `${sName} surgePeak L`).toBeLessThanOrEqual(0.022);
      expect(
        rgbLuminance(additiveOver(amberBright, 0.209, surgePeak)),
        `${sName} surgePeak + Pass 3 L`,
      ).toBeLessThan(0.06652);

      if (sName === 'floorBase' || sName === 'floorWash') {
        expect(rgbLuminance(surgeL1), `${sName} L(surgeL1) > L(warnPeak)`).toBeGreaterThan(
          rgbLuminance(warnPeak),
        );
      }

      for (const mode of cvdModes) {
        const baseSim = simCvd(baseRgb, mode);
        const troughSim = simCvd(surgeTrough, mode);
        const peakSim = simCvd(surgePeak, mode);
        const deTrough = deltaE76(troughSim, baseSim);
        const dePeak = deltaE76(peakSim, baseSim);

        if (mode === 'tritan') {
          expect(deTrough, `${sName} tritan dE76 trough`).toBeGreaterThanOrEqual(4.0);
          expect(dePeak, `${sName} tritan dE76 peak`).toBeGreaterThanOrEqual(4.0);
        } else {
          expect(deTrough, `${sName} ${mode} dE76 trough`).toBeGreaterThanOrEqual(10.0);
          expect(dePeak, `${sName} ${mode} dE76 peak`).toBeGreaterThanOrEqual(10.0);
        }

        // Layer 3 ripple trough (0.52) & peak (0.64) WCAG 1.4.11 >= 3.0:1 over surge trough & surge peak
        for (const [bgLabel, bgRgb] of [
          ['surgeTrough', surgeTrough],
          ['surgePeak', surgePeak],
        ] as const) {
          const rippleTroughColor = compositeOver(accentBright, 0.52, bgRgb);
          const ripplePeakColor = compositeOver(accentBright, 0.64, bgRgb);
          expect(
            contrastRatio(simCvd(rippleTroughColor, mode), simCvd(bgRgb, mode)),
            `${sName}/${bgLabel}/${mode} L3 ripple trough CR`,
          ).toBeGreaterThanOrEqual(3.0);
          expect(
            contrastRatio(simCvd(ripplePeakColor, mode), simCvd(bgRgb, mode)),
            `${sName}/${bgLabel}/${mode} L3 ripple peak CR`,
          ).toBeGreaterThanOrEqual(3.0);

          for (const [fgName, fgRgb] of foregrounds) {
            expect(
              contrastRatio(simCvd(fgRgb, mode), simCvd(bgRgb, mode)),
              `${sName}/${bgLabel}/${fgName}/${mode} CR`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });
});

// =============================================================================
// 6. [R61.5] CELL_STATE_CORRIDOR_AXIS_MASK Pass 1 vs Pass 2a Parity
// =============================================================================

describe('[R61.5] isSurroundingInlayCandidateState excludes CELL_STATE_CORRIDOR_AXIS_MASK matching Pass 2a', () => {
  it('6. suppresses Pass 1 surrounding special-room inlay on isCorridor:false + corridorAxis tiles matching Pass 2a, across floors 2-5 and incremental transitions', () => {
    for (const floor of [2, 3, 4, 5] as const) {
      const vaultRgb = hexToRgb(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor].vaultPrimary);
      const vaultRgbaPrefix = `rgba(${vaultRgb.r}, ${vaultRgb.g}, ${vaultRgb.b},`;
      const roomAnchor = makeCell(3, 2, {
        walkable: true,
        fog: 'visible',
        marker: 'vault',
        isCorridor: false,
      });
      const axisCorridorTile: DungeonRenderCell & { readonly corridorAxis: 'horizontal' } = {
        ...makeCell(2, 2, {
          walkable: true,
          fog: 'visible',
          marker: 'none',
          isCorridor: false,
        }),
        corridorAxis: 'horizontal',
      };
      const plainRoomTile = makeCell(2, 2, {
        walkable: true,
        fog: 'visible',
        marker: 'none',
        isCorridor: false,
      });

      const opsOnTile22WithVaultPigment = (ops: readonly RecordedOp[]): readonly RecordedOp[] =>
        ops.filter(
          (o) =>
            o.style.startsWith(vaultRgbaPrefix) &&
            o.cx >= 2 * TILE_SIZE - 1 &&
            o.cx <= 3 * TILE_SIZE + 1 &&
            o.cy >= 2 * TILE_SIZE - 1 &&
            o.cy <= 3 * TILE_SIZE + 1,
        );

      // Control: plainRoomTile (no corridorAxis) DOES receive Pass 1 surrounding vault inlay
      const ctrlGrid = makeGrid(6, 6, [plainRoomTile, roomAnchor]);
      const ctrlRec = createRecorder({ omitDrawImage: true });
      drawStaticDungeonPass(
        ctrlRec.ctx,
        [plainRoomTile, roomAnchor],
        ctrlGrid,
        6,
        6,
        null,
        0,
        0,
        TILE_SIZE,
        floor,
      );
      expect(
        opsOnTile22WithVaultPigment(ctrlRec.ops).length,
        `F${floor} control plainRoomTile emits Pass 1 surrounding inlay`,
      ).toBeGreaterThan(0);

      // Target: axisCorridorTile (isCorridor:false + corridorAxis:'horizontal') MUST NOT receive Pass 1 inlay!
      const axisGrid = makeGrid(6, 6, [axisCorridorTile, roomAnchor]);
      const axisRec = createRecorder({ omitDrawImage: true });
      drawStaticDungeonPass(
        axisRec.ctx,
        [axisCorridorTile, roomAnchor],
        axisGrid,
        6,
        6,
        null,
        0,
        0,
        TILE_SIZE,
        floor,
      );
      expect(
        opsOnTile22WithVaultPigment(axisRec.ops),
        `F${floor} axisCorridorTile emits 0 Pass 1 surrounding inlay`,
      ).toHaveLength(0);

      // Confirm Pass 2a agrees (0 vault inlay / chamber framing overlay on axisCorridorTile at (2,2))
      const p2Rec = createRecorder({ omitDrawImage: true });
      if (floor === 3) {
        drawSealCourtCadenceOverlay(
          p2Rec.ctx,
          [axisCorridorTile, roomAnchor],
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
          axisGrid,
          6,
          6,
        );
      } else {
        drawSpecialRoomChamberFramingOverlay(
          p2Rec.ctx,
          [axisCorridorTile, roomAnchor],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[floor],
          0.5,
          VIEWPORT.width,
          VIEWPORT.height,
          axisGrid,
          6,
          6,
        );
      }
      const apronRgb3 = hexToRgb(SEAL_COURT_INLAY_PIGMENTS.vault.apron);
      const railRgb3 = hexToRgb(SEAL_COURT_INLAY_PIGMENTS.vault.rail);
      const apronPrefix3 = `rgba(${apronRgb3.r}, ${apronRgb3.g}, ${apronRgb3.b},`;
      const railPrefix3 = `rgba(${railRgb3.r}, ${railRgb3.g}, ${railRgb3.b},`;
      const p2On22 = p2Rec.ops.filter((o) => {
        const inTile22 =
          o.cx >= 2 * TILE_SIZE - 1 &&
          o.cx <= 3 * TILE_SIZE + 1 &&
          o.cy >= 2 * TILE_SIZE - 1 &&
          o.cy <= 3 * TILE_SIZE + 1;
        if (!inTile22) return false;
        return floor === 3
          ? o.style.startsWith(apronPrefix3) || o.style.startsWith(railPrefix3)
          : true;
      });
      expect(p2On22, `F${floor} Pass 2a also excludes axisCorridorTile`).toHaveLength(0);
    }

    // Incremental patch transition: corridorAxis undefined -> 'horizontal' clears Pass 1 surrounding inlay cleanly
    const dom = installMockDom();
    try {
      const anchor32 = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false });
      const plain22 = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
      const axis22: DungeonRenderCell & { readonly corridorAxis: 'horizontal' } = {
        ...plain22,
        corridorAxis: 'horizontal',
      };
      const stage = createRecorder();
      drawDungeonViewport(
        stage.ctx,
        { floor: 2, width: 6, height: 6, playerX: 2, playerY: 2, cells: [plain22, anchor32] },
        VIEWPORT.width,
        VIEWPORT.height,
        0.1,
        { skipPlayerToken: true },
      );
      const staticEntry = dom.canvases.find(
        (c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height,
      );
      expect(staticEntry).toBeDefined();
      const opsBeforeFlip = staticEntry?.ctxHandle.ops.length ?? 0;

      // Flip (2,2) to corridorAxis: 'horizontal' -> triggers incremental dirty patch repainting (2,2) without vault inlay
      drawDungeonViewport(
        stage.ctx,
        { floor: 2, width: 6, height: 6, playerX: 2, playerY: 2, cells: [axis22, anchor32] },
        VIEWPORT.width,
        VIEWPORT.height,
        0.2,
        { skipPlayerToken: true },
      );
      const vaultRgb2 = hexToRgb(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].vaultPrimary);
      const vaultPrefix2 = `rgba(${vaultRgb2.r}, ${vaultRgb2.g}, ${vaultRgb2.b},`;
      const repaintedOps = staticEntry?.ctxHandle.ops.slice(opsBeforeFlip) ?? [];
      expect(repaintedOps.length, 'corridorAxis transition triggered incremental repaint').toBeGreaterThan(0);
      expect(
        repaintedOps.filter((o) => o.style.startsWith(vaultPrefix2)),
        'incremental repaint of axis22 emits 0 vault inlay ops',
      ).toHaveLength(0);
    } finally {
      releaseTileFloorCache();
      disposeTileCaches();
      dom.restore();
    }
  });
});

// =============================================================================
// 7. [R62.1] Exact-Coord Fractional Dedup Across All 6 Standalone Overlays
// =============================================================================

describe('[R62.1] distinct fractional siblings never erase each other across all 6 standalone overlays', () => {
  it('7. preserves distinct fractional siblings (2.2, 2) and (2.4, 2) while coalescing exact duplicates last-wins', () => {
    const vis22 = makeCell(2.2, 2, { walkable: true, fog: 'visible', marker: 'vault', hasLantern: true });
    const vis24 = makeCell(2.4, 2, { walkable: true, fog: 'visible', marker: 'vault', hasLantern: true });
    const hidden22 = makeCell(2.2, 2, { walkable: false, fog: 'hidden', marker: 'none' });
    const hidden21 = makeCell(2.1, 2, { walkable: false, fog: 'hidden', marker: 'none' });
    const flank32 = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none' });

    // 1) drawSealCourtAmbientOverlay: [vis(2.2,2), vis(2.4,2), hidden(2.1,2), flank(3,2)] -> BOTH (2.2,2) and (2.4,2) survive!
    for (const patrolX of [2.2, 2.4] as const) {
      const rec = createRecorder({ omitDrawImage: true });
      drawSealCourtAmbientOverlay(
        rec.ctx,
        [vis22, vis24, hidden21, flank32],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        0.8,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        [{ x: patrolX, y: 2, lightRadius: 3 }],
      );
      expect(
        rec.ops.filter((o) => o.style === SEAL_COURT_VERDIGRIS_PATINA).length,
        `3F ambient patrolX=${patrolX} survives hidden(2.1,2)`,
      ).toBeGreaterThan(0);
    }
    // Exact duplicate tombstones (2.2, 2) ONLY
    const recExactTomb = createRecorder({ omitDrawImage: true });
    drawSealCourtAmbientOverlay(
      recExactTomb.ctx,
      [vis22, hidden22, flank32],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 2.2, y: 2, lightRadius: 3 }],
    );
    expect(recExactTomb.ops.filter((o) => o.style === SEAL_COURT_VERDIGRIS_PATINA)).toHaveLength(0);

    // 2) drawCourtyardHearthGlowOverlay & 3) drawCourtyardLanternMotesOverlay: [vis(2.2,2), hidden(2.1,2)] -> (2.2,2) survives!
    const hearthRec = createRecorder({ omitDrawImage: true });
    drawCourtyardHearthGlowOverlay(
      hearthRec.ctx,
      [vis22, hidden21],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.9,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(hearthRec.ops.length, '1F hearth glow preserves (2.2,2) past hidden(2.1,2)').toBeGreaterThan(0);

    const motesRec = createRecorder({ omitDrawImage: true });
    drawCourtyardLanternMotesOverlay(
      motesRec.ctx,
      [vis22, hidden21],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.9,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(motesRec.ops.length, '1F motes preserves (2.2,2) past hidden(2.1,2)').toBeGreaterThan(0);

    // 4) drawSteleCloisterMistDriftOverlay: [vis(2.2,2), hidden(2.1,2)] -> (2.2,2) survives!
    const mistRec = createRecorder({ omitDrawImage: true });
    drawSteleCloisterMistDriftOverlay(
      mistRec.ctx,
      [vis22, hidden21],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.9,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(mistRec.ops.length, '2F mist preserves (2.2,2) past hidden(2.1,2)').toBeGreaterThan(0);

    // 5) drawBellGalleryResonanceOverlay: [visAltar(2.2,2), hidden(2.1,2)] -> (2.2,2) survives; exact [visAltar(2.2,2), hidden(2.2,2)] -> 0!
    const altar22 = makeCell(2.2, 2, { walkable: true, fog: 'visible', marker: 'altar' });
    const bellRec = createRecorder({ omitDrawImage: true });
    drawBellGalleryResonanceOverlay(
      bellRec.ctx,
      [altar22, hidden21],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.9,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(bellRec.ops.length, '5F bell resonance preserves (2.2,2) past hidden(2.1,2)').toBeGreaterThan(0);

    const bellExactTomb = createRecorder({ omitDrawImage: true });
    drawBellGalleryResonanceOverlay(
      bellExactTomb.ctx,
      [altar22, hidden22],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.9,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(bellExactTomb.ops, '5F bell resonance tombstones exact [altar(2.2,2), hidden(2.2,2)]').toHaveLength(0);

    // 6) drawBellGalleryNodalResonanceOverlay: [vis(2.2,2), hidden(2.1,2)] -> (2.2,2) survives; exact [vis(2.2,2), hidden(2.2,2)] -> 0!
    const nodalSurvive = createRecorder({ omitDrawImage: true });
    drawBellGalleryNodalResonanceOverlay(
      nodalSurvive.ctx,
      [vis22, hidden21],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.9,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(
      nodalSurvive.ops.length,
      '5F bell nodal preserves (2.2,2) past hidden(2.1,2)',
    ).toBeGreaterThan(0);

    const nodalExactTomb = createRecorder({ omitDrawImage: true });
    drawBellGalleryNodalResonanceOverlay(
      nodalExactTomb.ctx,
      [vis22, hidden22],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.9,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(
      nodalExactTomb.ops,
      '5F bell nodal tombstones exact duplicate [vis(2.2,2), hidden(2.2,2)]',
    ).toHaveLength(0);
  });
});

// =============================================================================
// 8. [R164-1] tryCollectSteleMistFromCellList O(N) Performance & Exact Parity
// =============================================================================

describe('[R164-1] SCRATCH_STELE_MIST_BUCKET_SEEN O(1) Set eliminates 32k-cell O(N^2) DoS', () => {
  it('8a. preserves exact-coord tombstoning in tryCollectSteleMistFromCellList when allCells has mixed fractional duplicates', () => {
    const visibleAnchor = makeCell(3, 2, { walkable: true, fog: 'visible' });
    const fracVis22 = makeCell(2.2, 2, { walkable: true, fog: 'visible' });
    const fracHid22 = makeCell(2.2, 2, { walkable: false, fog: 'hidden' });
    const fracVis24 = makeCell(2.4, 2, { walkable: true, fog: 'visible' });

    // Step 3 (playerX=2, playerY=2, exactCoordOnly=false) scans allCells with listDedupXY=null:
    // (2.2, 2) is tombstoned by trailing hidden(2.2, 2), leaving (2.4, 2) as visible fallback in bucket (2, 2).
    const rec = createRecorder({ omitDrawImage: true });
    drawSteleCloisterMistDriftOverlay(
      rec.ctx,
      [visibleAnchor],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.9,
      2,
      2,
      VIEWPORT.width,
      VIEWPORT.height,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      [fracVis22, fracVis24, fracHid22, visibleAnchor],
    );
    expect(rec.getSaveDepth()).toBe(0);
    // Mist ribbons centered near (2.4, 2) vs only (3, 2)
    const recTombOnly = createRecorder({ omitDrawImage: true });
    drawSteleCloisterMistDriftOverlay(
      recTombOnly.ctx,
      [visibleAnchor],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.9,
      2,
      2,
      VIEWPORT.width,
      VIEWPORT.height,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      [fracVis22, fracHid22, visibleAnchor],
    );
    expect(recTombOnly.getSaveDepth()).toBe(0);
    // With (2.4, 2) surviving, player bucket (2, 2) contributes mist ops distinct from tomb-only baseline
    expect(rec.ops).not.toEqual(recTombOnly.ops);
  });

  it('8b. handles 32,000 distinct fractional cells in the same rounded mist bucket in < 100ms', () => {
    const N = 32_000;
    const allCells: DungeonRenderCell[] = new Array<DungeonRenderCell>(N + 1);
    for (let i = 0; i < N; i += 1) {
      allCells[i] = makeCell(2 + (i + 1) * 1e-5, 2, { walkable: false, fog: 'hidden' });
    }
    const visAnchor = makeCell(3, 2, { walkable: true, fog: 'visible' });
    allCells[N] = visAnchor;

    const rec = createRecorder({ omitDrawImage: true });
    const t0 = performance.now();
    // Step 3 (playerX=2, playerY=2, exactCoordOnly=false) scans all 32,000 same-bucket fractional cells!
    drawSteleCloisterMistDriftOverlay(
      rec.ctx,
      [visAnchor],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.9,
      2,
      2,
      VIEWPORT.width,
      VIEWPORT.height,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      allCells,
    );
    const elapsedMs = performance.now() - t0;
    expect(rec.getSaveDepth()).toBe(0);
    expect(elapsedMs, `32k same-bucket fractional cells took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(
      100,
    );
  });
});

// =============================================================================
// 9. Static Redlines, Zero-Alloc Hygiene & Scratch Cleanup
// =============================================================================

describe('[Commit 208L-Tiles] Static redlines, zero-alloc hygiene & scratch cleanup', () => {
  it('9. enforces zero forbidden tokens, declaration order, zero hot-path allocations, and full scratch cleanup', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const selfSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-60-r60-r61-r62-r164-tiles-closure.test.ts'),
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

    // Scratch buffers declared strictly BEFORE tryIncrementalStaticPatch
    const replacedGridDecl = tilesSrc.indexOf('const SCRATCH_STATIC_DEDUP_REPLACED_GRID:');
    const bucketSeenSetDecl = tilesSrc.indexOf('const SCRATCH_STELE_MIST_BUCKET_SEEN = new Set');
    const hasCtxFnDecl = tilesSrc.indexOf('function hasCtxFn(');
    expect(replacedGridDecl).toBeGreaterThan(-1);
    expect(replacedGridDecl).toBeLessThan(patchStart);
    expect(bucketSeenSetDecl).toBeGreaterThan(-1);
    expect(bucketSeenSetDecl).toBeLessThan(patchStart);
    expect(hasCtxFnDecl).toBeGreaterThan(-1);
    expect(hasCtxFnDecl).toBeLessThan(patchStart);

    // Zero new Map/Set/TypedArray in tryIncrementalStaticPatch..drawDungeonViewport
    expect(tilesSrc.slice(patchStart, vpStart)).not.toMatch(
      /\bnew\s+(?:Map|Set|Uint8Array|Uint16Array|Uint32Array)\b/,
    );

    // Zero {} / [] inside ambient/chamber framing..pushCellToRenderBuckets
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

    // releaseTileFloorCache cleans up SCRATCH_STATIC_DEDUP_REPLACED_GRID & SCRATCH_STELE_MIST_BUCKET_SEEN.clear()
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\nexport function disposeTileCaches(', releaseStart);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBody = tilesSrc.slice(releaseStart, releaseEnd);
    expect(releaseBody).toContain('SCRATCH_STATIC_DEDUP_REPLACED_GRID.length = 0');
    expect(releaseBody).toContain('SCRATCH_STELE_MIST_BUCKET_SEEN.clear()');
  });
});
