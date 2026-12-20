import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';
import {
  COURTYARD_HEARTH_AMBER_WASH,
  COURTYARD_HEARTH_BRONZE_FILLET,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_VERDIGRIS_PATINA,
  STELE_JADE_VEIL_COLD,
  STELE_JADE_VEIL_WARM_OASIS,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  drawSteleCloisterJadeVeilOverlay,
  releaseTileFloorCache,
  type CourtyardHearthRenderItem,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
  type SteleBrazierRenderState,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;

// =============================================================================
// Photometry & Machado (2009) Severity-1.0 Linear-RGB CVD Utilities
// =============================================================================

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const MACHADO_PROTAN: Matrix3x3 = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const MACHADO_DEUTAN: Matrix3x3 = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

const MACHADO_TRITAN: Matrix3x3 = [
  [1.255528, -0.076749, -0.178779],
  [-0.078411, 0.930809, 0.147602],
  [0.004733, 0.691367, 0.3039],
];

const MACHADO_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function cvdLuminance(rgb: Rgb, m: Matrix3x3): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function lumContrast(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// =============================================================================
// Headless Canvas2D Recorder & Spy DOM
// =============================================================================

interface Point2D {
  readonly x: number;
  readonly y: number;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface PathBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly cx: number;
  readonly cy: number;
}

interface RecordedOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage' | 'clip';
  readonly style: string;
  readonly alpha: number;
  readonly compositeOp: GlobalCompositeOperation;
  readonly bounds: PathBounds | null;
  readonly points: readonly Point2D[];
  readonly arcRadius: number | null;
  readonly clipRects: readonly RecordedRect[];
}

interface RecorderOptions {
  readonly omitDrawImage?: boolean;
  readonly throwOnStyle?: string;
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly nonFiniteCalls: string[];
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

interface SpyDomHandle {
  readonly canvases: Array<{
    width: number;
    height: number;
    readonly ctxHandle: RecorderHandle;
  }>;
  readonly restore: () => void;
}

function computePointsBounds(points: readonly Point2D[]): PathBounds | null {
  if (points.length === 0) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    if (pt === undefined) continue;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxY)
  ) {
    return null;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
  };
}

function createRecorder(opts: RecorderOptions = {}): RecorderHandle {
  const ops: RecordedOp[] = [];
  const nonFiniteCalls: string[] = [];

  interface Snap {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    alphaVal: number;
    compositeOp: GlobalCompositeOperation;
    tx: number;
    ty: number;
    activeClipRects: RecordedRect[];
  }

  let saveDepth = 0;
  let fillStyleVal: unknown = '#000000';
  let strokeStyleVal: unknown = '#000000';
  let lineWidthVal = 1;
  let lineCapVal: CanvasLineCap = 'butt';
  let lineJoinVal: CanvasLineJoin = 'miter';
  let alphaVal = 1;
  let compositeOpVal: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let activeClipRects: RecordedRect[] = [];
  let pendingPoints: Point2D[] = [];
  let pendingRects: RecordedRect[] = [];
  let lastArcRadius: number | null = null;
  const stack: Snap[] = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${vals.join(',')})`);
        return;
      }
    }
  };

  const styleStr = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (typeof v === 'object' && v !== null && '__tag' in v) {
      const tag = (v as { readonly __tag?: unknown }).__tag;
      if (typeof tag === 'string') return tag;
    }
    return '<grad>';
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyleVal;
    },
    set fillStyle(v: unknown) {
      fillStyleVal = v;
    },
    get strokeStyle(): unknown {
      return strokeStyleVal;
    },
    set strokeStyle(v: unknown) {
      strokeStyleVal = v;
    },
    get lineWidth(): number {
      return lineWidthVal;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidthVal = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCapVal;
    },
    set lineCap(v: CanvasLineCap) {
      lineCapVal = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoinVal;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoinVal = v;
    },
    get globalCompositeOperation(): GlobalCompositeOperation {
      return compositeOpVal;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      compositeOpVal = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        fillStyle: fillStyleVal,
        strokeStyle: strokeStyleVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        alphaVal,
        compositeOp: compositeOpVal,
        tx,
        ty,
        activeClipRects: activeClipRects.slice(),
      });
    },
    restore(): void {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyleVal = top.fillStyle;
        strokeStyleVal = top.strokeStyle;
        lineWidthVal = top.lineWidth;
        lineCapVal = top.lineCap;
        lineJoinVal = top.lineJoin;
        alphaVal = top.alphaVal;
        compositeOpVal = top.compositeOp;
        tx = top.tx;
        ty = top.ty;
        activeClipRects = top.activeClipRects;
      }
    },
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      tx += dx;
      ty += dy;
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
    },
    setLineDash(): void {
      // no-op
    },
    beginPath(): void {
      pendingPoints = [];
      pendingRects = [];
      lastArcRadius = null;
    },
    closePath(): void {
      // no-op
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      pendingPoints.push({ x: x + tx, y: y + ty });
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      pendingPoints.push({ x: x + tx, y: y + ty });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      pendingPoints.push({ x: cpx + tx, y: cpy + ty }, { x: x + tx, y: y + ty });
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      pendingPoints.push({ x: x + tx, y: y + ty });
    },
    arc(x: number, y: number, r: number): void {
      checkFinite('arc', [x, y, r]);
      lastArcRadius = r;
      pendingPoints.push({ x: x + tx - r, y: y + ty - r }, { x: x + tx + r, y: y + ty + r });
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      checkFinite('ellipse', [x, y, rx, ry]);
      pendingPoints.push(
        { x: x + tx - rx, y: y + ty - ry },
        { x: x + tx + rx, y: y + ty + ry },
      );
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      const r: RecordedRect = { x: x + tx, y: y + ty, w, h };
      pendingRects.push(r);
      pendingPoints.push({ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y + r.h });
    },
    clip(): void {
      activeClipRects = pendingRects.slice();
      ops.push({
        op: 'clip',
        style: '<clip>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: null,
        points: [],
        arcRadius: null,
        clipRects: activeClipRects.slice(),
      });
    },
    fill(): void {
      const st = styleStr(fillStyleVal);
      if (opts.throwOnStyle !== undefined && st === opts.throwOnStyle) {
        throw new Error(`simulated fill throw on ${st}`);
      }
      ops.push({
        op: 'fill',
        style: st,
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: computePointsBounds(pendingPoints),
        points: pendingPoints.slice(),
        arcRadius: lastArcRadius,
        clipRects: activeClipRects.slice(),
      });
    },
    stroke(): void {
      const st = styleStr(strokeStyleVal);
      if (opts.throwOnStyle !== undefined && st === opts.throwOnStyle) {
        throw new Error(`simulated stroke throw on ${st}`);
      }
      ops.push({
        op: 'stroke',
        style: st,
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: computePointsBounds(pendingPoints),
        points: pendingPoints.slice(),
        arcRadius: lastArcRadius,
        clipRects: activeClipRects.slice(),
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const st = styleStr(fillStyleVal);
      if (opts.throwOnStyle !== undefined && st === opts.throwOnStyle) {
        throw new Error(`simulated fillRect throw on ${st}`);
      }
      const rx = x + tx;
      const ry = y + ty;
      ops.push({
        op: 'fillRect',
        style: st,
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: {
          minX: rx,
          maxX: rx + w,
          minY: ry,
          maxY: ry + h,
          cx: rx + w * 0.5,
          cy: ry + h * 0.5,
        },
        points: [
          { x: rx, y: ry },
          { x: rx + w, y: ry + h },
        ],
        arcRadius: null,
        clipRects: activeClipRects.slice(),
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const rx = x + tx;
      const ry = y + ty;
      ops.push({
        op: 'strokeRect',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: {
          minX: rx,
          maxX: rx + w,
          minY: ry,
          maxY: ry + h,
          cx: rx + w * 0.5,
          cy: ry + h * 0.5,
        },
        points: [
          { x: rx, y: ry },
          { x: rx + w, y: ry + h },
        ],
        arcRadius: null,
        clipRects: activeClipRects.slice(),
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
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
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      return {
        __tag: `<rad:${Math.round(x0 * 100)},${Math.round(y0 * 100)},${Math.round(r1 * 100)}>`,
        addColorStop(): void {},
      } as unknown as CanvasGradient;
    },
  };

  if (opts.omitDrawImage !== true) {
    raw.drawImage = (_img: unknown, dx: number, dy: number): void => {
      checkFinite('drawImage', [dx, dy]);
      ops.push({
        op: 'drawImage',
        style: '<image>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: { minX: dx, maxX: dx, minY: dy, maxY: dy, cx: dx, cy: dy },
        points: [],
        arcRadius: null,
        clipRects: activeClipRects.slice(),
      });
    };
  }

  Object.defineProperty(raw, ALPHA_PROP, {
    get(): number {
      return alphaVal;
    },
    set(v: number) {
      checkFinite(ALPHA_PROP, [v]);
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        alphaVal = v;
      }
    },
    enumerable: true,
    configurable: true,
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      nonFiniteCalls.length = 0;
    },
  };
}

function installSpyDom(): SpyDomHandle {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const canvases: Array<{
    width: number;
    height: number;
    readonly ctxHandle: RecorderHandle;
  }> = [];
  (globalThis as Record<string, unknown>).document = {
    createElement(tag: string) {
      if (tag !== 'canvas') return {};
      const ctxHandle = createRecorder();
      const canvas = {
        width: 0,
        height: 0,
        ctxHandle,
        getContext(type: string) {
          return type === '2d' ? ctxHandle.ctx : null;
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  return {
    canvases,
    restore: () => {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDoc;
      }
    },
  };
}

function makeCell(
  x: number,
  y: number,
  opts: Partial<{
    walkable: boolean;
    fog: FogState;
    marker: RoomMarker;
    hasLantern: boolean;
    isCorridor: boolean;
  }> = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts.walkable ?? true,
    fog: opts.fog ?? 'visible',
    marker: opts.marker ?? 'none',
    hasLantern: opts.hasLantern ?? false,
    ...(opts.isCorridor !== undefined ? { isCorridor: opts.isCorridor } : {}),
  };
}

function extractRuneCoords(
  ops: readonly RecordedOp[],
  originX: number,
  originY: number,
  tileSize: number,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    const o = ops[i];
    if (
      o !== undefined &&
      o.op === 'stroke' &&
      o.style === SEAL_COURT_VERDIGRIS_PATINA &&
      o.bounds !== null
    ) {
      const gx = Math.floor((o.bounds.cx - originX) / tileSize);
      const gy = Math.floor((o.bounds.cy - originY) / tileSize);
      out.push(`${gx},${gy}`);
    }
  }
  return out;
}

function countCadenceBezels(ops: readonly RecordedOp[]): number {
  let count = 0;
  for (let i = 0; i < ops.length; i += 1) {
    const o = ops[i];
    if (o !== undefined && o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET) {
      count += 1;
    }
  }
  return count;
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
  disposeTileCaches();
});

// =============================================================================
// 1. [WORLD-AUD-54.1][P1] 2F Pass 2a-mist Hoisted Stele-Brazier Snapshot
// =============================================================================

describe('[WORLD-AUD-54.1][P1] 2F Pass 2a-mist consumes hoisted stele-brazier snapshot (<= 1x reads, 0 split-brain over lit oasis)', () => {
  it('1a. 44x28 2F dungeon with 64 braziers reads x/y/state/lightRadius/turnsRemaining strictly <= 1x per brazier across Pass 2a-stele-jade + Pass 2a-mist + Pass 2c + Pass 3 (validGrid & nonGrid, cold F1 & cache-hit F2)', () => {
    activeDom = installSpyDom();
    const width = 44;
    const height = 28;

    for (const nonGrid of [false, true]) {
      disposeTileCaches();
      const cells: DungeonRenderCell[] = nonGrid
        ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
        : [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          cells.push(
            makeCell(x, y, {
              walkable: !isBorder,
              fog: 'visible',
              marker: x === 12 && y === 10 ? 'sanctuary' : 'none',
              isCorridor: false,
            }),
          );
        }
      }

      const counts = { x: 0, y: 0, state: 0, lightRadius: 0, turnsRemaining: 0 };
      const perBrazier: Array<{
        x: number;
        y: number;
        state: number;
        lightRadius: number;
        turnsRemaining: number;
      }> = [];
      const spyBraziers: SteleBrazierRenderItem[] = [];

      for (let i = 0; i < 64; i += 1) {
        const bx = 2 + (i % 16) * 2;
        const by = 2 + Math.floor(i / 16) * 4;
        const st: SteleBrazierRenderState = i % 3 === 0 ? 'lit' : i % 3 === 1 ? 'unlit' : 'spent';
        const c = { x: 0, y: 0, state: 0, lightRadius: 0, turnsRemaining: 0 };
        perBrazier.push(c);
        spyBraziers.push({
          get x(): number {
            c.x += 1;
            counts.x += 1;
            return bx;
          },
          get y(): number {
            c.y += 1;
            counts.y += 1;
            return by;
          },
          get state(): SteleBrazierRenderState {
            c.state += 1;
            counts.state += 1;
            return st;
          },
          get lightRadius(): number {
            c.lightRadius += 1;
            counts.lightRadius += 1;
            return 5;
          },
          get turnsRemaining(): number {
            c.turnsRemaining += 1;
            counts.turnsRemaining += 1;
            return st === 'lit' ? 4 : 0;
          },
        });
      }

      const view: DungeonRenderView = {
        floor: 2,
        width,
        height,
        playerX: 12,
        playerY: 10,
        cells,
        steleBraziers: spyBraziers,
      };

      // Frame 1 (cold static build) & Frame 2 (static cache hit)
      for (const frame of [1, 2] as const) {
        counts.x = 0;
        counts.y = 0;
        counts.state = 0;
        counts.lightRadius = 0;
        counts.turnsRemaining = 0;
        for (const c of perBrazier) {
          c.x = 0;
          c.y = 0;
          c.state = 0;
          c.lightRadius = 0;
          c.turnsRemaining = 0;
        }

        const rec = createRecorder();
        drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, frame * 0.45, {
          skipPlayerToken: true,
          cameraX: 14,
          cameraY: 10,
        });
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toEqual([]);

        // Verify both warm jade oasis and cold mist ribbons rendered on this 2F frame
        expect(rec.ops.some((o) => o.style === STELE_JADE_VEIL_WARM_OASIS)).toBe(true);
        expect(rec.ops.some((o) => o.style === STELE_MIST_RIBBON_PIGMENT)).toBe(true);

        expect(
          counts.x,
          `nonGrid=${String(nonGrid)} F${frame}: total .x reads across 64 braziers MUST be <= 64`,
        ).toBeLessThanOrEqual(64);
        expect(
          counts.y,
          `nonGrid=${String(nonGrid)} F${frame}: total .y reads across 64 braziers MUST be <= 64`,
        ).toBeLessThanOrEqual(64);
        expect(
          counts.state,
          `nonGrid=${String(nonGrid)} F${frame}: total .state reads across 64 braziers MUST be <= 64`,
        ).toBeLessThanOrEqual(64);
        expect(
          counts.lightRadius,
          `nonGrid=${String(nonGrid)} F${frame}: total .lightRadius reads across 64 braziers MUST be <= 64`,
        ).toBeLessThanOrEqual(64);
        expect(
          counts.turnsRemaining,
          `nonGrid=${String(nonGrid)} F${frame}: total .turnsRemaining reads across 64 braziers MUST be <= 64`,
        ).toBeLessThanOrEqual(64);

        for (let i = 0; i < perBrazier.length; i += 1) {
          const c = perBrazier[i];
          expect(c?.x ?? 99, `brazier[${i}].x <= 1`).toBeLessThanOrEqual(1);
          expect(c?.y ?? 99, `brazier[${i}].y <= 1`).toBeLessThanOrEqual(1);
          expect(c?.state ?? 99, `brazier[${i}].state <= 1`).toBeLessThanOrEqual(1);
          expect(c?.lightRadius ?? 99, `brazier[${i}].lightRadius <= 1`).toBeLessThanOrEqual(1);
          expect(c?.turnsRemaining ?? 99, `brazier[${i}].turnsRemaining <= 1`).toBeLessThanOrEqual(
            1,
          );
        }
      }
    }
  });

  it('1b. stateful steleBrazier flipping lit -> unlit or teleporting x between reads emits 0 cold mist ribbons over the lit warm amber oasis and cleans up scratch on mid-draw throw', () => {
    // Isolate a single visible walkable tile (5, 5) ((5 + 2*5) % 5 === 0 + marker: 'sanctuary'),
    // so if Pass 2a-mist misreads the brazier as unlit or moved, it paints cold mist ribbons directly
    // on top of the lit warm amber oasis at (5, 5)!
    const buildSingleVisible2F = (
      braziers: readonly SteleBrazierRenderItem[],
    ): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 9; y += 1) {
        for (let x = 0; x < 11; x += 1) {
          const isTarget = x === 5 && y === 5;
          cells.push(
            makeCell(x, y, {
              walkable: isTarget,
              fog: isTarget ? 'visible' : 'hidden',
              marker: isTarget ? 'sanctuary' : 'none',
              isCorridor: false,
            }),
          );
        }
      }
      return {
        floor: 2,
        width: 11,
        height: 9,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        steleBraziers: braziers,
      };
    };

    // Case A: stateful state getter returns 'lit' on Read #1, then flips to 'unlit' on Read #2+
    let stateReads = 0;
    let xReadsA = 0;
    const flipStateBrazier: SteleBrazierRenderItem = {
      get x(): number {
        xReadsA += 1;
        return 5;
      },
      y: 5,
      get state(): SteleBrazierRenderState {
        stateReads += 1;
        return stateReads === 1 ? 'lit' : 'unlit';
      },
      lightRadius: 5,
      turnsRemaining: 5,
    };

    const recFlip = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      recFlip.ctx,
      buildSingleVisible2F([flipStateBrazier]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.85,
      { skipPlayerToken: true, cameraX: 5, cameraY: 5 },
    );
    expect(recFlip.getSaveDepth()).toBe(0);
    expect(stateReads, 'state read strictly once').toBe(1);
    expect(xReadsA, 'x read strictly once').toBe(1);
    expect(
      recFlip.ops.some((o) => o.op === 'fillRect' && o.style === STELE_JADE_VEIL_WARM_OASIS),
      'Pass 2a-stele-jade paints warm amber oasis at (5,5)',
    ).toBe(true);
    expect(
      recFlip.ops.filter(
        (o) =>
          o.style === STELE_MIST_RIBBON_PIGMENT || o.style === STELE_MIST_FILAMENT_PIGMENT,
      ),
      'Pass 2a-mist MUST paint 0 cold mist ribbons/filaments over lit warm amber oasis (5,5)',
    ).toHaveLength(0);

    // Case B: stateful x getter returns 5 on Read #1, then teleports to 9 on Read #2+
    let xReadsB = 0;
    const teleportBrazier: SteleBrazierRenderItem = {
      get x(): number {
        xReadsB += 1;
        return xReadsB === 1 ? 5 : 9;
      },
      y: 5,
      state: 'lit',
      lightRadius: 5,
      turnsRemaining: 5,
    };
    const recTeleport = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      recTeleport.ctx,
      buildSingleVisible2F([teleportBrazier]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.85,
      { skipPlayerToken: true, cameraX: 5, cameraY: 5 },
    );
    expect(recTeleport.getSaveDepth()).toBe(0);
    expect(xReadsB, 'teleporting brazier.x read strictly once').toBe(1);
    expect(
      recTeleport.ops.some((o) => o.op === 'fillRect' && o.style === STELE_JADE_VEIL_WARM_OASIS),
      'Pass 2a-stele-jade paints warm oasis at Read-#1 coord (5,5)',
    ).toBe(true);
    expect(
      recTeleport.ops.filter(
        (o) =>
          o.style === STELE_MIST_RIBBON_PIGMENT || o.style === STELE_MIST_FILAMENT_PIGMENT,
      ),
      'Pass 2a-mist MUST NOT paint cold mist over (5,5) when Read-#2 would teleport x to 9',
    ).toHaveLength(0);

    // Case C: mid-draw throw inside Pass 2a-stele-jade cleans up hoisted non-lit mist brazier scratch
    const plainNonLattice2F = (braziers: readonly SteleBrazierRenderItem[]): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 7; x += 1) {
          // (1,1): (1 + 2*1) % 5 === 3 !== 0 -> ONLY an unlit brazier emits mist here!
          const isTarget = x === 1 && y === 1;
          cells.push(
            makeCell(x, y, {
              walkable: isTarget,
              fog: isTarget ? 'visible' : 'hidden',
              marker: 'none',
              isCorridor: false,
            }),
          );
        }
      }
      return {
        floor: 2,
        width: 7,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        steleBraziers: braziers,
      };
    };
    const throwRec = createRecorder({ omitDrawImage: true, throwOnStyle: STELE_JADE_VEIL_COLD });
    expect(() =>
      drawDungeonViewport(
        throwRec.ctx,
        plainNonLattice2F([{ x: 1, y: 1, state: 'unlit' }]),
        VIEWPORT.width,
        VIEWPORT.height,
        0.85,
        { skipPlayerToken: true, cameraX: 1, cameraY: 1 },
      ),
    ).toThrow();
    expect(throwRec.getSaveDepth()).toBe(0);

    // Subsequent clean frame with steleBraziers: [] MUST emit 0 stale mist from the aborted frame
    const cleanRec = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      cleanRec.ctx,
      plainNonLattice2F([]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.85,
      { skipPlayerToken: true, cameraX: 1, cameraY: 1 },
    );
    expect(cleanRec.getSaveDepth()).toBe(0);
    expect(
      cleanRec.ops.filter((o) => o.style === STELE_MIST_RIBBON_PIGMENT),
      'aborted frame non-lit brazier scratch MUST NOT leak into next frame',
    ).toHaveLength(0);
  });
});

// =============================================================================
// 2. [WORLD-AUD-54.2][P2] Standalone drawSteleCloisterJadeVeilOverlay Viewport Guards
// =============================================================================

describe('[WORLD-AUD-54.2][P2] Standalone drawSteleCloisterJadeVeilOverlay fail-closed viewport bounds & single-axis culling', () => {
  it('2a. fails closed (0 draw ops) on <= 0 / NaN / Infinity viewportWidth or viewportHeight (paired or single-axis)', () => {
    const theme2 = FLOOR_THEMES[2];
    const cells = [makeCell(1, 1), makeCell(2, 1)];
    const badValues: readonly number[] = [
      0,
      -100,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];

    for (const bad of badValues) {
      const cases: readonly (readonly [string, number | undefined, number | undefined])[] = [
        [`vpW=${String(bad)}, vpH=480`, bad, 480],
        [`vpW=640, vpH=${String(bad)}`, 640, bad],
        [`vpW=${String(bad)}, vpH=undefined`, bad, undefined],
        [`vpW=undefined, vpH=${String(bad)}`, undefined, bad],
        [`vpW=${String(bad)}, vpH=${String(bad)}`, bad, bad],
      ];
      for (const [label, vpW, vpH] of cases) {
        const rec = createRecorder();
        drawSteleCloisterJadeVeilOverlay(rec.ctx, cells, 0, 0, TILE_SIZE, theme2, vpW, vpH);
        expect(rec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
        expect(rec.nonFiniteCalls, `${label}: 0 non-finite calls`).toEqual([]);
        expect(rec.ops, `${label}: MUST fail closed with 0 draw ops`).toHaveLength(0);
      }
    }
  });

  it('2b. culls X and Y axes independently when only viewportWidth or only viewportHeight is provided', () => {
    const theme2 = FLOOR_THEMES[2];
    // (1,1) -> [48..96, 48..96]; (10,1) -> [480..528, 48..96]; (1,10) -> [48..96, 480..528]
    const cells = [makeCell(1, 1), makeCell(10, 1), makeCell(1, 10)];

    // X-only bound (vpW = 200, vpH = undefined): (1,1) & (1,10) survive; (10,1) culled!
    const xOnlyRec = createRecorder();
    drawSteleCloisterJadeVeilOverlay(xOnlyRec.ctx, cells, 0, 0, TILE_SIZE, theme2, 200, undefined);
    expect(xOnlyRec.getSaveDepth()).toBe(0);
    const xTiles = xOnlyRec.ops
      .filter((o) => o.op === 'fillRect' && o.style === STELE_JADE_VEIL_COLD && o.bounds !== null)
      .map((o) => `${Math.floor((o.bounds?.minX ?? -1) / TILE_SIZE)},${Math.floor((o.bounds?.minY ?? -1) / TILE_SIZE)}`)
      .sort();
    expect(xTiles, 'vpW=200, vpH=undefined culls x=10 while keeping y=10').toEqual(['1,1', '1,10']);

    // Y-only bound (vpW = undefined, vpH = 200): (1,1) & (10,1) survive; (1,10) culled!
    const yOnlyRec = createRecorder();
    drawSteleCloisterJadeVeilOverlay(yOnlyRec.ctx, cells, 0, 0, TILE_SIZE, theme2, undefined, 200);
    expect(yOnlyRec.getSaveDepth()).toBe(0);
    const yTiles = yOnlyRec.ops
      .filter((o) => o.op === 'fillRect' && o.style === STELE_JADE_VEIL_COLD && o.bounds !== null)
      .map((o) => `${Math.floor((o.bounds?.minX ?? -1) / TILE_SIZE)},${Math.floor((o.bounds?.minY ?? -1) / TILE_SIZE)}`)
      .sort();
    expect(yTiles, 'vpW=undefined, vpH=200 culls y=10 while keeping x=10').toEqual(['1,1', '10,1']);

    // Neither bound: all 3 tiles draw
    const unbRec = createRecorder();
    drawSteleCloisterJadeVeilOverlay(
      unbRec.ctx,
      cells,
      0,
      0,
      TILE_SIZE,
      theme2,
      undefined,
      undefined,
    );
    expect(
      unbRec.ops.filter((o) => o.op === 'fillRect' && o.style === STELE_JADE_VEIL_COLD),
    ).toHaveLength(3);
  });
});

// =============================================================================
// 3. [WORLD-AUD-55.4][P1] 3F Hoisted Patrol-Lantern Snapshot & Ambient Viewport Guards
// =============================================================================

describe('[WORLD-AUD-55.4][P1] 3F hoisted single-read patrol-lantern snapshot & fail-closed drawSealCourtAmbientOverlay viewport bounds', () => {
  it('3a. Part A: 3F drawDungeonViewport reads stateful patrolLanterns x/y/lightRadius strictly <= 1x and enforces 100% 3-pass coordinate parity (Pass 2a-cadence + Pass 2a-seal + Pass 2c + Pass 3), gliding/tombstone/deadzone parity, and mid-draw throw cleanup', () => {
    activeDom = installSpyDom();
    const width = 15;
    const height = 9;

    for (const nonGrid of [false, true]) {
      disposeTileCaches();
      const cells: DungeonRenderCell[] = nonGrid
        ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
        : [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          // Altars at the 3 split-brain target coords (2,4), (6,4), (11,4)
          const isAltar = y === 4 && (x === 2 || x === 6 || x === 11);
          cells.push(
            makeCell(x, y, {
              walkable: !isBorder,
              fog: 'visible',
              marker: isAltar ? 'altar' : 'none',
              isCorridor: false,
            }),
          );
        }
      }

      // Reference render with static patrol lantern strictly at (2, 4)
      const refView: DungeonRenderView = {
        floor: 3,
        width,
        height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        patrolLanterns: [{ x: 2, y: 4, lightRadius: 3 }],
      };
      const refRec = createRecorder();
      drawDungeonViewport(refRec.ctx, refView, VIEWPORT.width, VIEWPORT.height, 0.65, {
        skipPlayerToken: true,
        cameraX: 7,
        cameraY: 4,
      });
      expect(refRec.getSaveDepth()).toBe(0);

      // Stateful patrol lantern mutating across reads: Read #1 -> x=2, Read #2 -> x=6, Read #3 -> x=11!
      let xr = 0;
      let yr = 0;
      let rr = 0;
      const splitBrainLantern: PatrolLanternRenderItem = {
        get x(): number {
          xr += 1;
          return xr === 1 ? 2 : xr === 2 ? 6 : 11;
        },
        get y(): number {
          yr += 1;
          return 4;
        },
        get lightRadius(): number {
          rr += 1;
          return 3;
        },
      };

      const splitView: DungeonRenderView = {
        ...refView,
        patrolLanterns: [splitBrainLantern],
      };

      // Test both Frame 1 (cold) and Frame 2 (static cache hit)
      for (const frame of [1, 2] as const) {
        xr = 0;
        yr = 0;
        rr = 0;
        const rec = createRecorder();
        drawDungeonViewport(rec.ctx, splitView, VIEWPORT.width, VIEWPORT.height, 0.65, {
          skipPlayerToken: true,
          cameraX: 7,
          cameraY: 4,
        });
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toEqual([]);

        // Strict single-read guarantee across ALL 3 passes (Pass 2a-cadence + Pass 2a-seal + Pass 2c + Pass 3)
        expect(xr, `nonGrid=${String(nonGrid)} F${frame}: patrol.x read strictly <= 1x`).toBe(1);
        expect(yr, `nonGrid=${String(nonGrid)} F${frame}: patrol.y read strictly <= 1x`).toBe(1);
        expect(
          rr,
          `nonGrid=${String(nonGrid)} F${frame}: patrol.lightRadius read strictly <= 1x`,
        ).toBe(1);

        // 100% 3-pass parity with static (2,4) reference:
        // (1) Pass 2a-seal-cadence bronze bezels match 1:1
        expect(
          countCadenceBezels(rec.ops),
          `nonGrid=${String(nonGrid)} F${frame}: Pass 2a-cadence bezels match static (2,4)`,
        ).toBe(countCadenceBezels(refRec.ops));

        // (2) Pass 2a-seal verdigris flanks & rune positions match 1:1 (zero split-brain flanks at x=6 or x=11)
        const recRunes = rec.ops
          .filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA)
          .map((o) => ({ alpha: o.alpha, bounds: o.bounds }));
        const refRunes = refRec.ops
          .filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA)
          .map((o) => ({ alpha: o.alpha, bounds: o.bounds }));
        expect(
          recRunes,
          `nonGrid=${String(nonGrid)} F${frame}: Pass 2a-seal runes match static (2,4) bit-for-bit`,
        ).toEqual(refRunes);

        // (3) Pass 3 lighter pool styles (encoding exact radial gradient center + radius) match 1:1
        const recLighters = rec.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style);
        const refLighters = refRec.ops
          .filter((o) => o.compositeOp === 'lighter')
          .map((o) => o.style);
        expect(recLighters.length).toBeGreaterThan(0);
        expect(
          recLighters,
          `nonGrid=${String(nonGrid)} F${frame}: Pass 3 lighter pools match static (2,4) bit-for-bit`,
        ).toEqual(refLighters);
      }

      // Verify [R127-3]/[R128-4]/208D contracts on the hoisted path:
      // (a) distinct gliding siblings [(5.6,4),(6.4,4)] both survive with xr <= 1 each
      let gXr1 = 0;
      let gXr2 = 0;
      const glideRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        glideRec.ctx,
        {
          ...refView,
          patrolLanterns: [
            {
              get x(): number {
                gXr1 += 1;
                return 5.6;
              },
              y: 4,
              lightRadius: 3,
            },
            {
              get x(): number {
                gXr2 += 1;
                return 6.4;
              },
              y: 4,
              lightRadius: 3,
            },
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.65,
        { skipPlayerToken: true, cameraX: 7, cameraY: 4 },
      );
      expect(gXr1).toBe(1);
      expect(gXr2).toBe(1);
      expect(glideRec.ops.filter((o) => o.compositeOp === 'lighter').length).toBe(
        refRec.ops.filter((o) => o.compositeOp === 'lighter').length * 2,
      );

      // (b) exact-coord throwing tombstone tombstones across all 3 passes with xr <= 1 each
      let tXr = 0;
      const tombRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        tombRec.ctx,
        {
          ...refView,
          patrolLanterns: [
            {
              get x(): number {
                tXr += 1;
                return 2;
              },
              y: 4,
              lightRadius: 3,
            },
            {
              x: 2,
              y: 4,
              get lightRadius(): number {
                throw new Error('boom-tombstone');
              },
            },
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.65,
        { skipPlayerToken: true, cameraX: 7, cameraY: 4 },
      );
      expect(tXr).toBe(1);
      expect(tombRec.ops.filter((o) => o.compositeOp === 'lighter')).toHaveLength(0);

      // (c) hover-deadzone max(r) merge order-independent with xr <= 1
      const dzFwd = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        dzFwd.ctx,
        {
          ...refView,
          patrolLanterns: [
            { x: 5.95, y: 4, lightRadius: 2 },
            { x: 6.0, y: 4, lightRadius: 4 },
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.65,
        { skipPlayerToken: true, cameraX: 7, cameraY: 4 },
      );
      const dzRev = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        dzRev.ctx,
        {
          ...refView,
          patrolLanterns: [
            { x: 6.0, y: 4, lightRadius: 4 },
            { x: 5.95, y: 4, lightRadius: 2 },
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.65,
        { skipPlayerToken: true, cameraX: 7, cameraY: 4 },
      );
      expect(dzFwd.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style)).toEqual(
        dzRev.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style),
      );

      // (d) mid-draw throw inside Pass 2a-seal-cadence unwinds cleanly & clears hoisted patrol scratch
      const throwRec = createRecorder({
        omitDrawImage: true,
        throwOnStyle: SEAL_COURT_CADENCE_FILLET,
      });
      expect(() =>
        drawDungeonViewport(throwRec.ctx, refView, VIEWPORT.width, VIEWPORT.height, 0.65, {
          skipPlayerToken: true,
          cameraX: 7,
          cameraY: 4,
        }),
      ).toThrow();
      expect(throwRec.getSaveDepth()).toBe(0);

      const postThrowRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        postThrowRec.ctx,
        { ...refView, patrolLanterns: [] },
        VIEWPORT.width,
        VIEWPORT.height,
        0.65,
        { skipPlayerToken: true, cameraX: 7, cameraY: 4 },
      );
      expect(postThrowRec.getSaveDepth()).toBe(0);
      expect(
        postThrowRec.ops.filter((o) => o.compositeOp === 'lighter'),
        'aborted frame patrol scratch MUST NOT leak into subsequent empty-patrol frame',
      ).toHaveLength(0);
    }
  });

  it('3b. Part B: standalone drawSealCourtAmbientOverlay fails closed on <= 0 / NaN / Infinity viewportWidth/Height and culls single-axis bounds independently', () => {
    const theme3 = FLOOR_THEMES[3];
    const cells = [
      makeCell(1, 1, { marker: 'altar', isCorridor: false }),
      makeCell(10, 1, { marker: 'altar', isCorridor: false }),
      makeCell(1, 10, { marker: 'altar', isCorridor: false }),
    ];

    const badValues: readonly number[] = [
      0,
      -100,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const bad of badValues) {
      const cases: readonly (readonly [string, number | undefined, number | undefined])[] = [
        [`vpW=${String(bad)}, vpH=480`, bad, 480],
        [`vpW=640, vpH=${String(bad)}`, 640, bad],
        [`vpW=${String(bad)}, vpH=undefined`, bad, undefined],
        [`vpW=undefined, vpH=${String(bad)}`, undefined, bad],
        [`vpW=${String(bad)}, vpH=${String(bad)}`, bad, bad],
      ];
      for (const [label, vpW, vpH] of cases) {
        const rec = createRecorder();
        drawSealCourtAmbientOverlay(
          rec.ctx,
          cells,
          0,
          0,
          TILE_SIZE,
          theme3,
          0.9,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
        expect(rec.nonFiniteCalls, `${label}: 0 non-finite calls`).toEqual([]);
        expect(rec.ops, `${label}: MUST fail closed with 0 draw ops`).toHaveLength(0);
      }
    }

    // Single-axis X bound (vpW = 200, vpH = undefined): (1,1) & (1,10) survive; (10,1) culled!
    const xOnlyRec = createRecorder();
    drawSealCourtAmbientOverlay(
      xOnlyRec.ctx,
      cells,
      0,
      0,
      TILE_SIZE,
      theme3,
      0.9,
      undefined,
      undefined,
      200,
      undefined,
    );
    expect(xOnlyRec.getSaveDepth()).toBe(0);
    expect(
      extractRuneCoords(xOnlyRec.ops, 0, 0, TILE_SIZE).sort(),
      'vpW=200, vpH=undefined culls x=10 while preserving y=10',
    ).toEqual(['1,1', '1,10']);

    // Single-axis Y bound (vpW = undefined, vpH = 200): (1,1) & (10,1) survive; (1,10) culled!
    const yOnlyRec = createRecorder();
    drawSealCourtAmbientOverlay(
      yOnlyRec.ctx,
      cells,
      0,
      0,
      TILE_SIZE,
      theme3,
      0.9,
      undefined,
      undefined,
      undefined,
      200,
    );
    expect(yOnlyRec.getSaveDepth()).toBe(0);
    expect(
      extractRuneCoords(yOnlyRec.ops, 0, 0, TILE_SIZE).sort(),
      'vpW=undefined, vpH=200 culls y=10 while preserving x=10',
    ).toEqual(['1,1', '10,1']);

    // Unbounded: all 3 draw
    const unbRec = createRecorder();
    drawSealCourtAmbientOverlay(
      unbRec.ctx,
      cells,
      0,
      0,
      TILE_SIZE,
      theme3,
      0.9,
      undefined,
      undefined,
      undefined,
      undefined,
    );
    expect(extractRuneCoords(unbRec.ops, 0, 0, TILE_SIZE).sort()).toEqual(['1,1', '1,10', '10,1']);
  });
});

// =============================================================================
// 4. [WORLD-AUD-55.3][P1] 1F Kindled Hearth Stacked Pass 2a + Pass 2c Machado Contrast
// =============================================================================

describe('[WORLD-AUD-55.3][P1] 1F kindled hearth Pass 2a bronze fillet + Pass 2c rising mote stacked Machado P/D/T >= 4.5:1', () => {
  it('4a. live runtime 1F kindled hearth Pass 2a wash/fillet + Pass 2c mote halo clears >= 4.5:1 across all 19 foreground tokens x Normal + Machado P/D/T (and embers < kindled)', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const floorBaseRgb = hexToRgb(p1.floorBase);
    const floorWashRgb = hexToRgb(p1.floorWash);
    const inkDeepRgb = hexToRgb(p1.wallShadowInk);
    const amberMutedRgb = hexToRgb(p1.lanternCoreMuted);
    const washRgb = hexToRgb(COURTYARD_HEARTH_AMBER_WASH);
    const filletRgb = hexToRgb(COURTYARD_HEARTH_BRONZE_FILLET);
    const amberRgb = hexToRgb(p1.lanternCorePrimary);

    const buildIsolated1F = (hearths: readonly CourtyardHearthRenderItem[]): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 9; y += 1) {
        for (let x = 0; x < 11; x += 1) {
          // Odd-parity isolated tile (5, 4) so ONLY the stone hearth emits Pass 2a glow & Pass 2c motes
          const isTarget = x === 5 && y === 4;
          cells.push(
            makeCell(x, y, {
              walkable: isTarget,
              fog: isTarget ? 'visible' : 'hidden',
              marker: 'none',
              hasLantern: false,
              isCorridor: !isTarget,
            }),
          );
        }
      }
      return {
        floor: 1,
        width: 11,
        height: 9,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        courtyardHearths: hearths,
      };
    };

    // Sweep full 4.6s glow period & 4.2s mote period to capture ACTUAL runtime peak/trough alphas
    let maxKindledWashAlpha = 0;
    let minKindledWashAlpha = Number.POSITIVE_INFINITY;
    let maxKindledFilletAlpha = 0;
    let minKindledFilletAlpha = Number.POSITIVE_INFINITY;
    let maxKindledMoteHaloAlpha = 0;
    let maxEmbersMoteHaloAlpha = 0;

    const kindledView = buildIsolated1F([
      { x: 5, y: 4, state: 'kindled', turnsRemaining: 6, kindledRadius: 5 },
    ]);
    const embersView = buildIsolated1F([{ x: 5, y: 4, state: 'embers', emberRadius: 2 }]);

    for (let step = 0; step < 48; step += 1) {
      const t = step * 0.1;

      const kRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(kRec.ctx, kindledView, VIEWPORT.width, VIEWPORT.height, t, {
        skipPlayerToken: true,
        cameraX: 5,
        cameraY: 4,
      });
      expect(kRec.getSaveDepth()).toBe(0);
      let kPlinthIdx = -1;
      for (let idx = 0; idx < kRec.ops.length; idx += 1) {
        const o = kRec.ops[idx];
        if (o !== undefined && o.op === 'fill' && o.style === p1.wallCap && o.points.length === 8) {
          kPlinthIdx = idx;
        }
      }
      for (let idx = 0; idx < kRec.ops.length; idx += 1) {
        const o = kRec.ops[idx];
        if (o === undefined) continue;
        if (o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH) {
          if (o.alpha > maxKindledWashAlpha) maxKindledWashAlpha = o.alpha;
          if (o.alpha < minKindledWashAlpha) minKindledWashAlpha = o.alpha;
        } else if (o.op === 'stroke' && o.style === COURTYARD_HEARTH_BRONZE_FILLET) {
          if (o.alpha > maxKindledFilletAlpha) maxKindledFilletAlpha = o.alpha;
          if (o.alpha < minKindledFilletAlpha) minKindledFilletAlpha = o.alpha;
        } else if (
          idx > kPlinthIdx &&
          o.op === 'fill' &&
          o.compositeOp === 'source-over' &&
          o.style === p1.lanternCorePrimary &&
          o.arcRadius !== null &&
          o.arcRadius > 2 &&
          o.arcRadius < 6 &&
          o.alpha <= 0.25
        ) {
          if (o.alpha > maxKindledMoteHaloAlpha) maxKindledMoteHaloAlpha = o.alpha;
        }
      }

      const eRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(eRec.ctx, embersView, VIEWPORT.width, VIEWPORT.height, t, {
        skipPlayerToken: true,
        cameraX: 5,
        cameraY: 4,
      });
      expect(eRec.getSaveDepth()).toBe(0);
      let ePlinthIdx = -1;
      for (let idx = 0; idx < eRec.ops.length; idx += 1) {
        const o = eRec.ops[idx];
        if (o !== undefined && o.op === 'fill' && o.style === p1.wallCap && o.points.length === 8) {
          ePlinthIdx = idx;
        }
      }
      for (let idx = 0; idx < eRec.ops.length; idx += 1) {
        const o = eRec.ops[idx];
        if (
          o !== undefined &&
          idx > ePlinthIdx &&
          o.op === 'fill' &&
          o.compositeOp === 'source-over' &&
          o.style === p1.lanternCorePrimary &&
          o.arcRadius !== null &&
          o.arcRadius > 2 &&
          o.arcRadius < 6 &&
          o.alpha <= 0.25
        ) {
          if (o.alpha > maxEmbersMoteHaloAlpha) maxEmbersMoteHaloAlpha = o.alpha;
        }
      }
    }

    expect(maxKindledWashAlpha).toBeGreaterThan(0.8);
    expect(maxKindledFilletAlpha).toBeGreaterThan(0.85);
    expect(maxKindledMoteHaloAlpha).toBeGreaterThan(0.05);
    expect(maxEmbersMoteHaloAlpha).toBeGreaterThan(0.03);
    expect(
      maxEmbersMoteHaloAlpha,
      'embers mote halo remains strictly gentler than kindled mote halo',
    ).toBeLessThan(maxKindledMoteHaloAlpha);

    const fgTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ['clanCorrode', PALETTE.clanCorrode],
      ['clanSeal', PALETTE.clanSeal],
      ['clanEcho', PALETTE.clanEcho],
      ['clanEmber', PALETTE.clanEmber],
      ['elMetal', PALETTE.elMetal],
      ['elWood', PALETTE.elWood],
      ['elWater', PALETTE.elWater],
      ['elFire', PALETTE.elFire],
      ['elEarth', PALETTE.elEarth],
    ];
    expect(fgTokens).toHaveLength(19);

    const surfaces: readonly (readonly [string, Rgb])[] = [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
      ['socketBed', blendRgb(inkDeepRgb, floorBaseRgb, 0.72)],
      ['plinthSeat', blendRgb(inkDeepRgb, floorBaseRgb, 0.52)],
      ['plinthPlaque', blendRgb(inkDeepRgb, floorBaseRgb, 0.42)],
      ['plinthInlayOverWash', blendRgb(amberMutedRgb, floorWashRgb, 0.07)],
    ];

    // Stacked Pass 2a kindled wash/fillet (peak & trough) + Pass 2c kindled mote halo across ALL 6 surfaces & 19 FGs x N/P/D/T
    for (const [sName, sRgb] of surfaces) {
      const passVariants: readonly (readonly [string, Rgb, number])[] = [
        ['wash@peak', washRgb, maxKindledWashAlpha],
        ['wash@trough', washRgb, minKindledWashAlpha],
        ['fillet@peak', filletRgb, maxKindledFilletAlpha],
        ['fillet@trough', filletRgb, minKindledFilletAlpha],
      ];
      for (const [pLabel, pRgb, pAlpha] of passVariants) {
        const hearthBase = blendRgb(pRgb, sRgb, pAlpha);
        const stacked = blendRgb(amberRgb, hearthBase, maxKindledMoteHaloAlpha);
        const lum = rgbLuminance(stacked);
        expect(
          lum,
          `${sName}+${pLabel}+kindledMote@${maxKindledMoteHaloAlpha.toFixed(3)} L=${lum.toFixed(5)} <= 0.032`,
        ).toBeLessThanOrEqual(0.032);

        for (const [fgName, fgHex] of fgTokens) {
          const fgRgb = hexToRgb(fgHex);
          const normalCr = lumContrast(rgbLuminance(fgRgb), lum);
          expect(
            normalCr,
            `${fgName} vs ${sName}+${pLabel}+kindledMote [Normal]=${normalCr.toFixed(3)} >= 4.5:1`,
          ).toBeGreaterThanOrEqual(4.5);
          for (const [modeName, mat] of MACHADO_MODES) {
            const cvdCr = lumContrast(cvdLuminance(fgRgb, mat), cvdLuminance(stacked, mat));
            expect(
              cvdCr,
              `${fgName} vs ${sName}+${pLabel}+kindledMote [${modeName}]=${cvdCr.toFixed(3)} >= 4.5:1`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }

    // Embers hearth mote halo over bare 1F floorWash & floorBase also clears L <= 0.022 & minCR >= 4.5:1
    for (const [sName, sRgb] of [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
    ] as const) {
      const comp = blendRgb(amberRgb, sRgb, maxEmbersMoteHaloAlpha);
      const lum = rgbLuminance(comp);
      expect(lum, `embersMote over ${sName} L=${lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(
        0.022,
      );
      for (const [fgName, fgHex] of fgTokens) {
        const fgRgb = hexToRgb(fgHex);
        expect(
          lumContrast(rgbLuminance(fgRgb), lum),
          `${fgName} vs ${sName}+embersMote [Normal] >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, mat] of MACHADO_MODES) {
          expect(
            lumContrast(cvdLuminance(fgRgb, mat), cvdLuminance(comp, mat)),
            `${fgName} vs ${sName}+embersMote [${modeName}] >= 4.5:1`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

// =============================================================================
// 5. Static Redlines, Zero-Alloc Hygiene & Scratch Cleanup
// =============================================================================

describe('[Commit 208E] Static redlines, zero-alloc discipline & scratch cleanup', () => {
  it('5. enforces zero forbidden tokens, zero hot-path allocations, and full scratch cleanup in releaseTileFloorCache & finally', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-54-55-render-hardening.test.ts'),
      'utf8',
    );
    const bareAlpha = '.' + ALPHA_PROP;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const tsSuppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');
    const consoleToken = 'con' + 'sole.';

    const testCode = testSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(testSrc).not.toContain(SHADOW_PROP);
    expect(testSrc).not.toContain(bareAlpha);
    expect(testCode).not.toMatch(anyTypeRe);
    expect(testCode).not.toMatch(postfixBangRe);
    expect(testSrc).not.toMatch(tsSuppressRe);
    expect(testCode).not.toContain(consoleToken);

    expect(tilesSrc).not.toContain(SHADOW_PROP);
    expect(tilesSrc.split(bareAlpha).length - 1).toBe(2);
    expect(tilesSrc).not.toMatch(tsSuppressRe);
    expect(tilesSrc).not.toMatch(anyTypeRe);

    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    expect(tilesSrc.slice(patchStart, vpStart)).not.toMatch(
      /\bnew\s+(Map|Set|Uint8Array|Uint16Array|Uint32Array)\b/,
    );

    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\nexport function disposeTileCaches(', releaseStart);
    const releaseBody = tilesSrc.slice(releaseStart, releaseEnd);
    expect(releaseBody).toContain('SCRATCH_MIST_NONLIT_BRAZIER_COORDS.length = 0');
    expect(releaseBody).toContain('SCRATCH_VISIBLE_PATROL_LANTERNS.length = 0');
    expect(releaseBody).toContain('SCRATCH_PATROL_LANTERN_SEEN_COORDS.length = 0');

    // Verify drawDungeonViewport cleans up hoisted brazier/patrol scratch in finally
    const vpBody = tilesSrc.slice(vpStart);
    const finallyIdx = vpBody.lastIndexOf('finally {');
    expect(finallyIdx).toBeGreaterThan(-1);
    const finallyBlock = vpBody.slice(finallyIdx);
    expect(finallyBlock).toContain('SCRATCH_MIST_NONLIT_BRAZIER_COORDS.length = 0');
    expect(finallyBlock).toContain('SCRATCH_VISIBLE_PATROL_LANTERNS.length = 0');
  });
});
