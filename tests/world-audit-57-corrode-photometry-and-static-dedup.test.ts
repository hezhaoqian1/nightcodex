import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  AQUEDUCT_ARCHITECTURE_PIGMENTS,
  FLOOR_THEMES,
  drawSpecialRoomSurroundingInlay,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type FloorNumber,
  type FloorThemeSpec,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  CORRODE_TIDE_ABYSS_FILL,
  disposeTileCaches,
  drawBellGalleryNodalResonanceOverlay,
  drawBellGalleryResonanceOverlay,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawCourtyardHearthBeacon,
  drawCourtyardHearthGlowOverlay,
  drawCourtyardLanternMotesOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawFloorCoupledSealPedestal,
  drawFloorRoomSeal,
  drawLanternSconce,
  drawPatrolLanternBeacon,
  drawPlayerToken,
  drawSealCourtAmbientOverlay,
  drawSealCourtCadenceOverlay,
  drawSpecialRoomChamberFramingOverlay,
  drawStaticDungeonPass,
  drawSteleBrazierBeacon,
  drawSteleCloisterJadeVeilOverlay,
  drawSteleCloisterMistDriftOverlay,
  drawWallRoomSeal,
  releaseTileContextCaches,
  releaseTileFloorCache,
  traceCorrodeTideCornerFallbackWedges,
  traceCorrodeTideCornerTicks,
  traceCorrodeTideSurgeRim,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type TileRenderInput,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;

// =============================================================================
// Photometry, CIELAB dE76 & Machado (2009) Severity-1.0 Linear-RGB CVD Helpers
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

function channelToLinear(c: number): number {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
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

function lumContrast(l1: number, l2: number): number {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function addLightRgb(bg: Rgb, light: Rgb, alpha: number): Rgb {
  return {
    r: Math.min(255, bg.r + light.r * alpha),
    g: Math.min(255, bg.g + light.g * alpha),
    b: Math.min(255, bg.b + light.b * alpha),
  };
}

function rgbToLab(rgb: Rgb): { readonly L: number; readonly a: number; readonly b: number } {
  const r = channelToLinear(rgb.r);
  const g = channelToLinear(rgb.g);
  const b = channelToLinear(rgb.b);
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
  const l1 = rgbToLab(c1);
  const l2 = rgbToLab(c2);
  return Math.hypot(l1.L - l2.L, l1.a - l2.a, l1.b - l2.b);
}

function parseRgbaAlpha(style: string): number | null {
  const match = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/.exec(style);
  return match !== null ? Number(match[1]) : null;
}

const ALL_19_FGS_4F: readonly (readonly [string, Rgb])[] = [
  ['textPrimary', hexToRgb(PALETTE.textPrimary)],
  ['textSecondary', hexToRgb(PALETTE.textSecondary)],
  ['textMuted', hexToRgb(PALETTE.textMuted)],
  ['amberPrimary', hexToRgb(PALETTE.amberPrimary)],
  ['amberBright', hexToRgb(PALETTE.amberBright)],
  ['allyTeal', hexToRgb(PALETTE.allyTeal)],
  ['foeOchre', hexToRgb(PALETTE.foeOchre)],
  ['dangerCoral', hexToRgb(PALETTE.dangerCoral)],
  ['jadeBright', hexToRgb(PALETTE.jadeBright)],
  ['weaknessViolet', hexToRgb(PALETTE.weaknessViolet)],
  ['clanCorrode', hexToRgb(PALETTE.clanCorrode)],
  ['clanEcho', hexToRgb(PALETTE.clanEcho)],
  ['clanEmber', hexToRgb(PALETTE.clanEmber)],
  ['wallRimColor4F', hexToRgb(FLOOR_THEMES[4].palette.wallRimColor)],
  ['elMetal', hexToRgb(PALETTE.elMetal)],
  ['elWood', hexToRgb(PALETTE.elWood)],
  ['elWater', hexToRgb(PALETTE.elWater)],
  ['elFire', hexToRgb(PALETTE.elFire)],
  ['elEarth', hexToRgb(PALETTE.elEarth)],
];

// =============================================================================
// Headless Canvas2D Recorder & Helpers
// =============================================================================

interface RecordedOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'clip' | 'drawImage';
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly geom: string;
}

interface RecorderOptions {
  readonly throwOnDrawOpIndex?: number;
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly styles: string[];
  readonly getSaveCount: () => number;
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createRecorder(opts: RecorderOptions = {}): RecorderHandle {
  const ops: RecordedOp[] = [];
  const styles: string[] = [];

  interface Snap {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    alphaVal: number;
    tx: number;
    ty: number;
  }

  let saveCount = 0;
  let saveDepth = 0;
  let drawOpCounter = 0;
  let fillStyleVal: unknown = '#000000';
  let strokeStyleVal: unknown = '#000000';
  let lineWidthVal = 1;
  let lineCapVal: CanvasLineCap = 'butt';
  let lineJoinVal: CanvasLineJoin = 'miter';
  let alphaVal = 1;
  let tx = 0;
  let ty = 0;
  let pathParts: string[] = [];
  const stack: Snap[] = [];

  const styleStr = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (typeof v === 'object' && v !== null && '__tag' in v) {
      const tag = (v as { readonly __tag?: unknown }).__tag;
      if (typeof tag === 'string') return tag;
    }
    return '<grad>';
  };

  const maybeThrowOnDraw = (): void => {
    drawOpCounter += 1;
    if (opts.throwOnDrawOpIndex !== undefined && drawOpCounter === opts.throwOnDrawOpIndex) {
      throw new Error(`simulated mid-draw throw at op #${drawOpCounter}`);
    }
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyleVal;
    },
    set fillStyle(v: unknown) {
      fillStyleVal = v;
      styles.push(styleStr(v));
    },
    get strokeStyle(): unknown {
      return strokeStyleVal;
    },
    set strokeStyle(v: unknown) {
      strokeStyleVal = v;
      styles.push(styleStr(v));
    },
    get lineWidth(): number {
      return lineWidthVal;
    },
    set lineWidth(v: number) {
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
    globalCompositeOperation: 'source-over',
    save(): void {
      saveCount += 1;
      saveDepth += 1;
      stack.push({
        fillStyle: fillStyleVal,
        strokeStyle: strokeStyleVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        alphaVal,
        tx,
        ty,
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
        tx = top.tx;
        ty = top.ty;
      }
    },
    translate(dx: number, dy: number): void {
      tx += dx;
      ty += dy;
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
    getLineDash(): number[] {
      return [];
    },
    beginPath(): void {
      pathParts = [];
    },
    closePath(): void {
      pathParts.push('Z');
    },
    moveTo(x: number, y: number): void {
      pathParts.push(`M${(x + tx).toFixed(2)},${(y + ty).toFixed(2)}`);
    },
    lineTo(x: number, y: number): void {
      pathParts.push(`L${(x + tx).toFixed(2)},${(y + ty).toFixed(2)}`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      pathParts.push(
        `Q${(cpx + tx).toFixed(2)},${(cpy + ty).toFixed(2)},${(x + tx).toFixed(2)},${(y + ty).toFixed(2)}`,
      );
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      pathParts.push(
        `C${(cp1x + tx).toFixed(2)},${(cp1y + ty).toFixed(2)},${(cp2x + tx).toFixed(2)},${(cp2y + ty).toFixed(2)},${(x + tx).toFixed(2)},${(y + ty).toFixed(2)}`,
      );
    },
    arc(x: number, y: number, r: number, s: number, e: number): void {
      pathParts.push(
        `A${(x + tx).toFixed(2)},${(y + ty).toFixed(2)},${r.toFixed(2)},${s.toFixed(2)},${e.toFixed(2)}`,
      );
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      pathParts.push(
        `E${(x + tx).toFixed(2)},${(y + ty).toFixed(2)},${rx.toFixed(2)},${ry.toFixed(2)}`,
      );
    },
    rect(x: number, y: number, w: number, h: number): void {
      pathParts.push(
        `R${(x + tx).toFixed(2)},${(y + ty).toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}`,
      );
    },
    clip(): void {
      ops.push({
        op: 'clip',
        style: '<clip>',
        alpha: alphaVal,
        lineWidth: lineWidthVal,
        geom: pathParts.join(';'),
      });
    },
    fill(): void {
      maybeThrowOnDraw();
      ops.push({
        op: 'fill',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        lineWidth: lineWidthVal,
        geom: pathParts.join(';'),
      });
    },
    stroke(): void {
      maybeThrowOnDraw();
      ops.push({
        op: 'stroke',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        lineWidth: lineWidthVal,
        geom: pathParts.join(';'),
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      maybeThrowOnDraw();
      ops.push({
        op: 'fillRect',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        lineWidth: lineWidthVal,
        geom: `FR${(x + tx).toFixed(2)},${(y + ty).toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}`,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      maybeThrowOnDraw();
      ops.push({
        op: 'strokeRect',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        lineWidth: lineWidthVal,
        geom: `SR${(x + tx).toFixed(2)},${(y + ty).toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}`,
      });
    },
    clearRect(): void {
      // no-op
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      const stops: string[] = [];
      return {
        get __tag(): string {
          return `LG(${x0.toFixed(1)},${y0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)}:${stops.join(',')})`;
        },
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset.toFixed(2)}=${color}`);
        },
      } as unknown as CanvasGradient;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      const stops: string[] = [];
      return {
        get __tag(): string {
          return `RG(${x0.toFixed(1)},${y0.toFixed(1)},${r0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)},${r1.toFixed(1)}:${stops.join(',')})`;
        },
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset.toFixed(2)}=${color}`);
        },
      } as unknown as CanvasGradient;
    },
    drawImage(_img: unknown, dx: number, dy: number): void {
      ops.push({
        op: 'drawImage',
        style: '<image>',
        alpha: alphaVal,
        lineWidth: lineWidthVal,
        geom: `IMG${dx.toFixed(1)},${dy.toFixed(1)}`,
      });
    },
  };

  Object.defineProperty(raw, ALPHA_PROP, {
    get(): number {
      return alphaVal;
    },
    set(v: number) {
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
    styles,
    getSaveCount: () => saveCount,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      styles.length = 0;
      saveCount = 0;
      saveDepth = 0;
      drawOpCounter = 0;
    },
  };
}

function makeCell(
  x: number,
  y: number,
  overrides: Partial<DungeonRenderCell> = {},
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

function makeRevokedProxy<T>(): T {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy as unknown as T;
}

function makeGridAndLookup(
  width: number,
  height: number,
  cells: readonly DungeonRenderCell[],
): {
  readonly gridCells: Array<DungeonRenderCell | undefined>;
  readonly cellLookup: Map<string, DungeonRenderCell>;
} {
  const gridCells = new Array<DungeonRenderCell | undefined>(width * height);
  const cellLookup = new Map<string, DungeonRenderCell>();
  for (let i = 0; i < cells.length; i += 1) {
    const c = cells[i];
    if (c === undefined) continue;
    if (Number.isInteger(c.x) && Number.isInteger(c.y) && c.x >= 0 && c.x < width && c.y >= 0 && c.y < height) {
      gridCells[c.y * width + c.x] = c;
    }
    cellLookup.set(`${c.x + 0},${c.y + 0}`, c);
  }
  return { gridCells, cellLookup };
}

afterEach(() => {
  vi.restoreAllMocks();
  releaseTileFloorCache();
  disposeTileCaches();
});

// =============================================================================
// 1. [WORLD-AUD-57.1][P1] 4F Subtractive Abyssal-Corrode Fill (#002336)
// =============================================================================

describe('[WORLD-AUD-57.1][P1] 4F subtractive abyssal-corrode fill photometry & Tier-1 zero-churn', () => {
  it('1a. exports CORRODE_TIDE_ABYSS_FILL=#002336, renders warning (0.22..0.34) & surge (0.58 + 0.06..0.18), and preserves palette.accentMid validation', () => {
    expect(CORRODE_TIDE_ABYSS_FILL).toBe('#002336');
    const abyssRgb = hexToRgb(CORRODE_TIDE_ABYSS_FILL);
    expect(abyssRgb).toEqual({ r: 0, g: 35, b: 54 });
    expect(rgbLuminance(abyssRgb)).toBeCloseTo(0.01468, 4);

    const W = 5;
    const H = 5;
    const tile22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
    const mask = new Array<boolean>(W * H).fill(false);
    mask[2 * W + 2] = true;
    const theme4 = FLOOR_THEMES[4];

    // Warning trough (sin(t*5.2) = -1 -> pulse = 0 -> alpha = 0.22) & peak (sin(t*5.2) = +1 -> pulse = 1 -> alpha = 0.34)
    const warnTroughRec = createRecorder();
    drawCorrodeTideOverlay(
      warnTroughRec.ctx,
      { phase: 'warning', floodedMask: mask },
      W,
      H,
      [tile22],
      0,
      0,
      TILE_SIZE,
      theme4,
      (3 * Math.PI) / (2 * 5.2),
    );
    const warnPeakRec = createRecorder();
    drawCorrodeTideOverlay(
      warnPeakRec.ctx,
      { phase: 'warning', floodedMask: mask },
      W,
      H,
      [tile22],
      0,
      0,
      TILE_SIZE,
      theme4,
      Math.PI / (2 * 5.2),
    );

    const warnTroughFill = warnTroughRec.ops.find(
      (o) => o.op === 'fill' && o.style === CORRODE_TIDE_ABYSS_FILL,
    );
    const warnPeakFill = warnPeakRec.ops.find(
      (o) => o.op === 'fill' && o.style === CORRODE_TIDE_ABYSS_FILL,
    );
    expect(warnTroughFill, 'warning trough emits CORRODE_TIDE_ABYSS_FILL').toBeDefined();
    expect(warnPeakFill, 'warning peak emits CORRODE_TIDE_ABYSS_FILL').toBeDefined();
    expect(warnTroughFill?.alpha ?? 0).toBeCloseTo(0.22, 4);
    expect(warnPeakFill?.alpha ?? 0).toBeCloseTo(0.34, 4);

    // Surge Layer 1 (withAlpha(#002336, 0.58)) + Layer 1b (#002336 @ 0.06..0.18)
    const surgeTroughRec = createRecorder();
    drawCorrodeTideOverlay(
      surgeTroughRec.ctx,
      { phase: 'surge', floodedMask: mask },
      W,
      H,
      [tile22],
      0,
      0,
      TILE_SIZE,
      theme4,
      (3 * Math.PI) / (2 * 2.4),
    );
    const surgePeakRec = createRecorder();
    drawCorrodeTideOverlay(
      surgePeakRec.ctx,
      { phase: 'surge', floodedMask: mask },
      W,
      H,
      [tile22],
      0,
      0,
      TILE_SIZE,
      theme4,
      Math.PI / (2 * 2.4),
    );

    const expectedSurgeL1Style = withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58);
    const surgeL1 = surgePeakRec.ops.find(
      (o) => o.op === 'fill' && o.style === expectedSurgeL1Style,
    );
    const surgeL1bTrough = surgeTroughRec.ops.find(
      (o) => o.op === 'fill' && o.style === CORRODE_TIDE_ABYSS_FILL,
    );
    const surgeL1bPeak = surgePeakRec.ops.find(
      (o) => o.op === 'fill' && o.style === CORRODE_TIDE_ABYSS_FILL,
    );
    expect(surgeL1, 'surge Layer 1 emits withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58)').toBeDefined();
    expect(parseRgbaAlpha(surgeL1?.style ?? '')).toBeCloseTo(0.58, 3);
    expect(surgeL1bTrough, 'surge trough emits Layer 1b CORRODE_TIDE_ABYSS_FILL').toBeDefined();
    expect(surgeL1bPeak, 'surge peak emits Layer 1b CORRODE_TIDE_ABYSS_FILL').toBeDefined();
    expect(surgeL1bTrough?.alpha ?? 0).toBeCloseTo(0.06, 4);
    expect(surgeL1bPeak?.alpha ?? 0).toBeCloseTo(0.18, 4);

    // Existing palette.accentMid non-empty string validation remains intact (fail-closed 0 ops)
    const badTheme: FloorThemeSpec = {
      ...theme4,
      palette: { ...theme4.palette, accentMid: '' },
    };
    const badRec = createRecorder();
    drawCorrodeTideOverlay(
      badRec.ctx,
      { phase: 'surge', floodedMask: mask },
      W,
      H,
      [tile22],
      0,
      0,
      TILE_SIZE,
      badTheme,
      0.5,
    );
    expect(badRec.ops).toHaveLength(0);
    expect(badRec.getSaveDepth()).toBe(0);
  });

  it('1b. clears 5 surfaces x 19 FGs x N/P/D/T >= 4.5:1, L <= 0.022, Pass 3 < 0.06652, dE >= 10, rim >= 3.7:1 from ACTUAL rendered ops', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const W = 5;
    const H = 5;
    const tile22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
    const mask = new Array<boolean>(W * H).fill(false);
    mask[2 * W + 2] = true;

    const warnTroughRec = createRecorder();
    drawCorrodeTideOverlay(
      warnTroughRec.ctx,
      { phase: 'warning', floodedMask: mask },
      W,
      H,
      [tile22],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[4],
      (3 * Math.PI) / (2 * 5.2),
    );
    const warnPeakRec = createRecorder();
    drawCorrodeTideOverlay(
      warnPeakRec.ctx,
      { phase: 'warning', floodedMask: mask },
      W,
      H,
      [tile22],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[4],
      Math.PI / (2 * 5.2),
    );
    const surgePeakRec = createRecorder();
    drawCorrodeTideOverlay(
      surgePeakRec.ctx,
      { phase: 'surge', floodedMask: mask },
      W,
      H,
      [tile22],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[4],
      Math.PI / (2 * 2.4),
    );

    const warnTroughFillA =
      warnTroughRec.ops.find((o) => o.op === 'fill' && o.style === CORRODE_TIDE_ABYSS_FILL)
        ?.alpha ?? -1;
    const warnPeakFillA =
      warnPeakRec.ops.find((o) => o.op === 'fill' && o.style === CORRODE_TIDE_ABYSS_FILL)?.alpha ??
      -1;
    const warnTroughRimA =
      warnTroughRec.ops.find((o) => o.op === 'stroke' && o.style === p4.accentBright)?.alpha ?? -1;
    const warnPeakRimA =
      warnPeakRec.ops.find((o) => o.op === 'stroke' && o.style === p4.accentBright)?.alpha ?? -1;
    const surgeL1Style =
      surgePeakRec.ops.find(
        (o) => o.op === 'fill' && o.style === withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58),
      )?.style ?? '';
    const surgeL1A = parseRgbaAlpha(surgeL1Style) ?? -1;
    const surgeL1bPeakA =
      surgePeakRec.ops.find((o) => o.op === 'fill' && o.style === CORRODE_TIDE_ABYSS_FILL)?.alpha ??
      -1;
    const surgeRimStyle =
      surgePeakRec.ops.find(
        (o) => o.op === 'stroke' && o.style === withAlpha(p4.accentBright, 0.82),
      )?.style ?? '';
    const surgeRimA = parseRgbaAlpha(surgeRimStyle) ?? -1;

    expect(warnTroughFillA).toBeCloseTo(0.22, 4);
    expect(warnPeakFillA).toBeCloseTo(0.34, 4);
    expect(surgeL1A).toBeCloseTo(0.58, 3);
    expect(surgeL1bPeakA).toBeCloseTo(0.18, 4);
    expect(warnTroughRimA).toBeCloseTo(0.6, 4);
    expect(warnPeakRimA).toBeCloseTo(0.8, 4);
    expect(surgeRimA).toBeCloseTo(0.82, 3);

    const fillRgb = hexToRgb(CORRODE_TIDE_ABYSS_FILL);
    const brightRgb = hexToRgb(p4.accentBright);
    const playerLightRgb = hexToRgb(PALETTE.amberBright);
    const surfaces: readonly (readonly [string, string])[] = [
      ['floorBase', p4.floorBase],
      ['floorWash', p4.floorWash],
      ['causewayStone', AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone],
      ['sluiceBrass', AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass],
      ['sumpSlate', AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate],
    ];

    for (const [surfaceName, surfaceHex] of surfaces) {
      const bgRgb = hexToRgb(surfaceHex);
      const warnTroughBg = blendRgb(fillRgb, bgRgb, warnTroughFillA);
      const warnPeakBg = blendRgb(fillRgb, bgRgb, warnPeakFillA);
      const surgeL1Bg = blendRgb(fillRgb, bgRgb, surgeL1A);
      const surgePeakBg = blendRgb(fillRgb, surgeL1Bg, surgeL1bPeakA);

      for (const [phaseLbl, compRgb] of [
        ['warningTrough', warnTroughBg],
        ['warningPeak', warnPeakBg],
        ['surgeL1', surgeL1Bg],
        ['surgePeak', surgePeakBg],
      ] as const) {
        const compLum = rgbLuminance(compRgb);
        expect(
          compLum,
          `4F ${surfaceName}/${phaseLbl} L=${compLum.toFixed(5)} <= 0.022`,
        ).toBeLessThanOrEqual(0.022);

        for (const [fgName, fgRgb] of ALL_19_FGS_4F) {
          const crN = lumContrast(rgbLuminance(fgRgb), compLum);
          expect(
            crN,
            `4F ${surfaceName}/${phaseLbl} vs ${fgName} [Normal] CR=${crN.toFixed(3)} >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
          for (const [modeName, matrix] of MACHADO_MODES) {
            const crC = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(compRgb, matrix));
            expect(
              crC,
              `4F ${surfaceName}/${phaseLbl} vs ${fgName} [${modeName}] CR=${crC.toFixed(3)} >= 4.5`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }

      // Pass 3 warm player peak light (0.185 + 0.024 = 0.209 additive lighter) stays strictly < 0.06652
      const pass3Stack = addLightRgb(surgePeakBg, playerLightRgb, 0.209);
      const pass3Lum = rgbLuminance(pass3Stack);
      expect(
        pass3Lum,
        `4F ${surfaceName}/surgePeak+Pass3(0.209) L=${pass3Lum.toFixed(5)} < 0.06652`,
      ).toBeLessThan(0.06652);

      // CIELAB dE76 >= 10 between surgePeak and bare walkable surface
      const dE = deltaE76(surgePeakBg, bgRgb);
      expect(dE, `4F ${surfaceName} dE76(surgePeak, bare)=${dE.toFixed(2)} >= 10`).toBeGreaterThanOrEqual(
        10,
      );

      // Rim contrast >= 3.7:1 across Normal + Machado P/D/T over warning trough/peak & surge peak
      for (const [rimLbl, washBg, rimA] of [
        ['warningTroughRim', warnTroughBg, warnTroughRimA],
        ['warningPeakRim', warnPeakBg, warnPeakRimA],
        ['surgeRim', surgePeakBg, surgeRimA],
      ] as const) {
        const rimOverWash = blendRgb(brightRgb, washBg, rimA);
        const rimCrN = lumContrast(rgbLuminance(rimOverWash), rgbLuminance(washBg));
        expect(
          rimCrN,
          `4F ${surfaceName}/${rimLbl} [Normal] CR=${rimCrN.toFixed(2)} >= 3.7`,
        ).toBeGreaterThanOrEqual(3.7);
        for (const [modeName, matrix] of MACHADO_MODES) {
          const rimCrC = lumContrast(
            cvdLuminance(rimOverWash, matrix),
            cvdLuminance(washBg, matrix),
          );
          expect(
            rimCrC,
            `4F ${surfaceName}/${rimLbl} [${modeName}] CR=${rimCrC.toFixed(2)} >= 3.7`,
          ).toBeGreaterThanOrEqual(3.7);
        }
      }
    }
  });

  it('1c. registers CORRODE_TIDE_ABYSS_FILL in Tier-1 alpha table with 0 Map.set churn across timestamps', () => {
    const W = 5;
    const H = 5;
    const tile22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
    const mask = new Array<boolean>(W * H).fill(false);
    mask[2 * W + 2] = true;

    // Warm Tier-1 slot once, then assert 0 Map.prototype.set calls on repeated withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58)
    const first = withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58);
    expect(first).toBe('rgba(0, 35, 54, 0.580)');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (const a of [0.22, 0.34, 0.58, 0.06, 0.18] as const) {
        expect(withAlpha(CORRODE_TIDE_ABYSS_FILL, a)).toContain('rgba(0, 35, 54,');
      }
      expect(mapSetSpy, 'Tier-1 CORRODE_TIDE_ABYSS_FILL incurs 0 dynamic Map.set').toHaveBeenCalledTimes(
        0,
      );
    } finally {
      mapSetSpy.mockRestore();
    }

    // Zero continuous-float rgba string churn across animation timestamps
    for (const phase of ['warning', 'surge'] as const) {
      let refRgba: string[] | null = null;
      for (const t of [0, 0.17, 0.43, 1.19, 2.71] as const) {
        const rec = createRecorder();
        drawCorrodeTideOverlay(
          rec.ctx,
          { phase, floodedMask: mask },
          W,
          H,
          [tile22],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[4],
          t,
        );
        const rgbaSet = [...new Set(rec.styles.filter((s) => s.startsWith('rgba(')))].sort();
        if (refRgba === null) {
          refRgba = rgbaSet;
        } else {
          expect(rgbaSet, `${phase} t=${t} zero rgba churn`).toEqual(refRgba);
        }
      }
    }
  });
});

// =============================================================================
// 2. [WORLD-AUD-57.2][P1] Standalone drawStaticDungeonPass & drawCorridorDepthPass
//    Exact-Coord Last-Wins Dedup + Tombstones + Authoritative Neighbor Cache
// =============================================================================

describe('[WORLD-AUD-57.2][P1] Standalone static & corridor depth pass dedup, tombstones & neighbor cache', () => {
  it('2a. duplicate visible + trailing hidden/throwing tombstone emits 0 ops (0 saves), coalesces -0/+0, and deduplicates visible last-wins', () => {
    const visibleTile = makeCell(2, 1, { walkable: true, fog: 'visible', marker: 'vault' });
    const hiddenTomb = makeCell(2, 1, { walkable: false, fog: 'hidden', marker: 'none' });

    const negZeroVis = makeCell(-0, 0, { walkable: true, fog: 'visible', marker: 'relic' });
    const posZeroTomb = makeCell(0, -0, { walkable: false, fog: 'hidden', marker: 'none' });

    const throwingTomb = {
      x: 2,
      y: 1,
      get fog(): FogState {
        throw new Error('hostile tombstone fog');
      },
      walkable: false,
      marker: 'none' as RoomMarker,
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    const dupVisA = makeCell(2, 1, { walkable: false, fog: 'visible', marker: 'none' });
    const dupVisB = makeCell(2, 1, { walkable: true, fog: 'visible', marker: 'none' });

    for (const [passName, runPass] of [
      [
        'drawStaticDungeonPass',
        (ctx: CanvasRenderingContext2D, list: readonly DungeonRenderCell[]) =>
          drawStaticDungeonPass(ctx, list, null, 0, 0, null, 0, 0, TILE_SIZE, 1),
      ],
      [
        'drawCorridorDepthPass',
        (ctx: CanvasRenderingContext2D, list: readonly DungeonRenderCell[]) =>
          drawCorridorDepthPass(ctx, list, null, 0, 0, null, 0, 0, TILE_SIZE, 1),
      ],
    ] as const) {
      // [visible, hiddenTomb] -> 0 ops, 0 saves
      const tombRec = createRecorder();
      runPass(tombRec.ctx, [visibleTile, hiddenTomb]);
      expect(tombRec.ops, `${passName} [vis, hiddenTomb] -> 0 ops`).toHaveLength(0);
      expect(tombRec.getSaveCount(), `${passName} [vis, hiddenTomb] -> 0 saves`).toBe(0);
      expect(tombRec.getSaveDepth()).toBe(0);

      // [-0/+0] tombstone -> 0 ops, 0 saves
      const negZeroRec = createRecorder();
      runPass(negZeroRec.ctx, [negZeroVis, posZeroTomb]);
      expect(negZeroRec.ops, `${passName} [-0,+0] tombstone -> 0 ops`).toHaveLength(0);
      expect(negZeroRec.getSaveCount(), `${passName} [-0,+0] tombstone -> 0 saves`).toBe(0);

      // [visible, throwingTomb] -> 0 ops, 0 saves, no throw
      const throwTombRec = createRecorder();
      expect(() => runPass(throwTombRec.ctx, [visibleTile, throwingTomb])).not.toThrow();
      expect(throwTombRec.ops, `${passName} [vis, throwingTomb] -> 0 ops`).toHaveLength(0);
      expect(throwTombRec.getSaveCount(), `${passName} [vis, throwingTomb] -> 0 saves`).toBe(0);

      // [hiddenTomb, visible] -> last-wins matches single [visible] bit-for-bit
      const revRec = createRecorder();
      const singleVisRec = createRecorder();
      runPass(revRec.ctx, [hiddenTomb, visibleTile]);
      runPass(singleVisRec.ctx, [visibleTile]);
      expect(revRec.ops, `${passName} [hiddenTomb, vis] matches [vis]`).toEqual(singleVisRec.ops);

      // [dupVisA(wall), dupVisB(floor)] -> last-wins draws ONLY dupVisB ONCE
      const dupRec = createRecorder();
      const refBRec = createRecorder();
      runPass(dupRec.ctx, [dupVisA, dupVisB]);
      runPass(refBRec.ctx, [dupVisB]);
      expect(dupRec.ops, `${passName} [wall, floor] draws only trailing floor once`).toEqual(
        refBRec.ops,
      );
    }
  });

  it('2b. tombstone overrides stale gridCells (6x6 & 257x257) AND stale cellLookup across ALL 6 neighbor consumers (wallRim, southFacade, castShadow, doorwayThresholdSill, corridorAxis, surroundingInlay)', () => {
    const scenarios = [
      ['6x6 direct grid', 6, 6, 'grid'],
      ['257x257 map-fallback grid', 257, 257, 'grid'],
      ['cellLookup', 6, 6, 'lookup'],
    ] as const;

    const runWithMode = (
      mode: 'grid' | 'lookup',
      pass: 'static' | 'depth',
      ctx: CanvasRenderingContext2D,
      drawList: readonly DungeonRenderCell[],
      backing: readonly DungeonRenderCell[],
      w: number,
      h: number,
      floor: FloorNumber,
    ): void => {
      const { gridCells, cellLookup } = makeGridAndLookup(w, h, backing);
      if (pass === 'static') {
        drawStaticDungeonPass(
          ctx,
          drawList,
          mode === 'grid' ? gridCells : null,
          mode === 'grid' ? w : 0,
          mode === 'grid' ? h : 0,
          mode === 'lookup' ? cellLookup : null,
          0,
          0,
          TILE_SIZE,
          floor,
        );
      } else {
        drawCorridorDepthPass(
          ctx,
          drawList,
          mode === 'grid' ? gridCells : null,
          mode === 'grid' ? w : 0,
          mode === 'grid' ? h : 0,
          mode === 'lookup' ? cellLookup : null,
          0,
          0,
          TILE_SIZE,
          floor,
        );
      }
    };

    for (const [modeLabel, w, h, mode] of scenarios) {
      // Consumer 1: wallRim — wall(2,2) north of stale visible floor(2,1) -> hiddenTomb(2,1) suppresses rim
      {
        const wall22 = makeCell(2, 2, { walkable: false, fog: 'visible' });
        const staleFloor21 = makeCell(2, 1, { walkable: true, fog: 'visible' });
        const hidden21 = makeCell(2, 1, { walkable: false, fog: 'hidden' });
        for (const pass of ['static', 'depth'] as const) {
          const staleRec = createRecorder();
          const tombRec = createRecorder();
          const refHiddenRec = createRecorder();
          runWithMode(mode, pass, staleRec.ctx, [wall22], [wall22, staleFloor21], w, h, 1);
          runWithMode(
            mode,
            pass,
            tombRec.ctx,
            [staleFloor21, hidden21, wall22],
            [wall22, staleFloor21],
            w,
            h,
            1,
          );
          runWithMode(mode, pass, refHiddenRec.ctx, [wall22], [wall22, hidden21], w, h, 1);
          expect(staleRec.ops, `${modeLabel}/${pass}/wallRim setup differs from hidden`).not.toEqual(
            refHiddenRec.ops,
          );
          expect(tombRec.ops, `${modeLabel}/${pass}/wallRim tombstone matches hidden ref`).toEqual(
            refHiddenRec.ops,
          );
        }
      }

      // Consumer 2: southFacade — wall(2,1) north of stale visible floor(2,2) -> hiddenTomb(2,2) suppresses south facade
      {
        const wall21 = makeCell(2, 1, { walkable: false, fog: 'visible' });
        const staleFloor22 = makeCell(2, 2, { walkable: true, fog: 'visible' });
        const hidden22 = makeCell(2, 2, { walkable: false, fog: 'hidden' });
        for (const pass of ['static', 'depth'] as const) {
          const staleRec = createRecorder();
          const tombRec = createRecorder();
          const refHiddenRec = createRecorder();
          runWithMode(mode, pass, staleRec.ctx, [wall21], [wall21, staleFloor22], w, h, 1);
          runWithMode(
            mode,
            pass,
            tombRec.ctx,
            [staleFloor22, hidden22, wall21],
            [wall21, staleFloor22],
            w,
            h,
            1,
          );
          runWithMode(mode, pass, refHiddenRec.ctx, [wall21], [wall21, hidden22], w, h, 1);
          expect(
            staleRec.ops,
            `${modeLabel}/${pass}/southFacade setup differs from hidden`,
          ).not.toEqual(refHiddenRec.ops);
          expect(
            tombRec.ops,
            `${modeLabel}/${pass}/southFacade tombstone matches hidden ref`,
          ).toEqual(refHiddenRec.ops);
        }
      }

      // Consumer 3: castShadow — floor(2,2) south of stale visible wall(2,1) -> hiddenTomb(2,1) & throwingTomb(2,1) suppress shadow
      {
        const floor22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
        const staleWall21 = makeCell(2, 1, { walkable: false, fog: 'visible' });
        const hidden21 = makeCell(2, 1, { walkable: false, fog: 'hidden' });
        const throwing21 = {
          x: 2,
          y: 1,
          get fog(): FogState {
            throw new Error('tombstone throw');
          },
          walkable: false,
          marker: 'none' as RoomMarker,
          hasLantern: false,
        } as unknown as DungeonRenderCell;

        for (const pass of ['static', 'depth'] as const) {
          const staleRec = createRecorder();
          const tombRec = createRecorder();
          const refHiddenRec = createRecorder();
          const throwTombRec = createRecorder();
          const refAbsentRec = createRecorder();

          runWithMode(mode, pass, staleRec.ctx, [floor22], [floor22, staleWall21], w, h, 1);
          runWithMode(
            mode,
            pass,
            tombRec.ctx,
            [hidden21, floor22],
            [floor22, staleWall21],
            w,
            h,
            1,
          );
          runWithMode(mode, pass, refHiddenRec.ctx, [floor22], [floor22, hidden21], w, h, 1);
          runWithMode(
            mode,
            pass,
            throwTombRec.ctx,
            [staleWall21, throwing21, floor22],
            [floor22, staleWall21],
            w,
            h,
            1,
          );
          runWithMode(mode, pass, refAbsentRec.ctx, [floor22], [floor22], w, h, 1);

          expect(
            staleRec.ops,
            `${modeLabel}/${pass}/castShadow setup differs from hidden`,
          ).not.toEqual(refHiddenRec.ops);
          expect(
            tombRec.ops,
            `${modeLabel}/${pass}/castShadow hidden tombstone matches hidden ref`,
          ).toEqual(refHiddenRec.ops);
          expect(
            throwTombRec.ops,
            `${modeLabel}/${pass}/castShadow throwing tombstone matches absent ref`,
          ).toEqual(refAbsentRec.ops);
        }
      }

      // Consumer 4: doorwayThresholdSill — corridor(2,2) walled N/S opening east to stale room(3,2) -> tombstoning (3,2) removes sill
      {
        const corr22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: true });
        const wallN = makeCell(2, 1, { walkable: false, fog: 'visible' });
        const wallS = makeCell(2, 3, { walkable: false, fog: 'visible' });
        const staleRoomE = makeCell(3, 2, { walkable: true, fog: 'visible', isCorridor: false });
        const hiddenE = makeCell(3, 2, { walkable: false, fog: 'hidden' });
        for (const pass of ['static', 'depth'] as const) {
          const staleRec = createRecorder();
          const tombRec = createRecorder();
          const refHiddenRec = createRecorder();
          runWithMode(
            mode,
            pass,
            staleRec.ctx,
            [corr22],
            [corr22, wallN, wallS, staleRoomE],
            w,
            h,
            2,
          );
          runWithMode(
            mode,
            pass,
            tombRec.ctx,
            [staleRoomE, hiddenE, corr22],
            [corr22, wallN, wallS, staleRoomE],
            w,
            h,
            2,
          );
          runWithMode(
            mode,
            pass,
            refHiddenRec.ctx,
            [corr22],
            [corr22, wallN, wallS, hiddenE],
            w,
            h,
            2,
          );
          expect(
            staleRec.ops,
            `${modeLabel}/${pass}/doorwayThresholdSill setup differs from hidden`,
          ).not.toEqual(refHiddenRec.ops);
          expect(
            tombRec.ops,
            `${modeLabel}/${pass}/doorwayThresholdSill tombstone matches hidden ref`,
          ).toEqual(refHiddenRec.ops);
        }
      }

      // Consumer 5: corridorAxis — walkable(2,2) flanked N/S by stale walls(2,1) & (2,3) -> tombstoning (2,1) flips corridor axis to open room
      {
        const tile22 = makeCell(2, 2, { walkable: true, fog: 'visible' });
        const staleWallN = makeCell(2, 1, { walkable: false, fog: 'visible' });
        const wallS = makeCell(2, 3, { walkable: false, fog: 'visible' });
        const floorW = makeCell(1, 2, { walkable: true, fog: 'visible' });
        const floorE = makeCell(3, 2, { walkable: true, fog: 'visible' });
        const hiddenN = makeCell(2, 1, { walkable: false, fog: 'hidden' });

        const staleRec = createRecorder();
        const tombRec = createRecorder();
        const refHiddenRec = createRecorder();
        runWithMode(
          mode,
          'static',
          staleRec.ctx,
          [tile22],
          [tile22, staleWallN, wallS, floorW, floorE],
          w,
          h,
          4,
        );
        runWithMode(
          mode,
          'static',
          tombRec.ctx,
          [staleWallN, hiddenN, tile22],
          [tile22, staleWallN, wallS, floorW, floorE],
          w,
          h,
          4,
        );
        runWithMode(
          mode,
          'static',
          refHiddenRec.ctx,
          [tile22],
          [tile22, hiddenN, wallS, floorW, floorE],
          w,
          h,
          4,
        );
        expect(
          staleRec.ops,
          `${modeLabel}/static/corridorAxis setup differs from hidden`,
        ).not.toEqual(refHiddenRec.ops);
        expect(
          tombRec.ops,
          `${modeLabel}/static/corridorAxis tombstone matches hidden ref`,
        ).toEqual(refHiddenRec.ops);
      }

      // Consumer 6: surroundingInlay — plain floor(2,2) next to stale visible boss(3,2) -> tombstoning (3,2) suppresses inlay
      {
        const plain22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
        const staleBoss32 = makeCell(3, 2, {
          walkable: true,
          fog: 'visible',
          marker: 'boss',
          isCorridor: false,
        });
        const hidden32 = makeCell(3, 2, { walkable: false, fog: 'hidden' });

        const staleRec = createRecorder();
        const tombRec = createRecorder();
        const refHiddenRec = createRecorder();
        runWithMode(mode, 'static', staleRec.ctx, [plain22], [plain22, staleBoss32], w, h, 1);
        runWithMode(
          mode,
          'static',
          tombRec.ctx,
          [staleBoss32, hidden32, plain22],
          [plain22, staleBoss32],
          w,
          h,
          1,
        );
        runWithMode(mode, 'static', refHiddenRec.ctx, [plain22], [plain22, hidden32], w, h, 1);
        expect(
          staleRec.ops,
          `${modeLabel}/static/surroundingInlay setup differs from hidden`,
        ).not.toEqual(refHiddenRec.ops);
        expect(
          tombRec.ops,
          `${modeLabel}/static/surroundingInlay tombstone matches hidden ref`,
        ).toEqual(refHiddenRec.ops);
      }
    }

    // cellLookup authoritative update: fresh visible floor(2,1) overrides stale wall(2,1) in cellLookup with 0 extra lookup.get('2,1')
    {
      const staleWall21 = makeCell(2, 1, { walkable: false, fog: 'visible' });
      const freshFloor21 = makeCell(2, 1, { walkable: true, fog: 'visible', isCorridor: false });
      const southFloor22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });

      const staleLookup = new Map<string, DungeonRenderCell>([
        ['2,1', staleWall21],
        ['2,2', southFloor22],
      ]);
      const freshLookup = new Map<string, DungeonRenderCell>([
        ['2,1', freshFloor21],
        ['2,2', southFloor22],
      ]);

      let lookupGet21Count = 0;
      const origGet = staleLookup.get.bind(staleLookup);
      vi.spyOn(staleLookup, 'get').mockImplementation((k: string) => {
        if (k === '2,1') lookupGet21Count += 1;
        return origGet(k);
      });

      const updatedRec = createRecorder();
      const refFreshRec = createRecorder();
      drawStaticDungeonPass(
        updatedRec.ctx,
        [freshFloor21, southFloor22],
        null,
        0,
        0,
        staleLookup,
        0,
        0,
        TILE_SIZE,
        1,
      );
      drawStaticDungeonPass(
        refFreshRec.ctx,
        [freshFloor21, southFloor22],
        null,
        0,
        0,
        freshLookup,
        0,
        0,
        TILE_SIZE,
        1,
      );
      expect(updatedRec.ops).toEqual(refFreshRec.ops);
      expect(lookupGet21Count, 'authoritative cellLookup preseed incurs 0 lookup.get(2,1)').toBe(0);
    }

    // Regression lock: stray non-grid visible cells & fractional coords still NEVER poison real walls in gridCells
    {
      const southFloor22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
      const trueNorthWall21 = makeCell(2, 1, { walkable: false, fog: 'visible' });
      const strayVisFloor21 = makeCell(2, 1, { walkable: true, fog: 'visible' });
      const fracVisFloor21 = makeCell(2.2, 1, { walkable: true, fog: 'visible' });

      for (const [label, w, h] of [
        ['6x6 direct grid', 6, 6],
        ['257x257 map-fallback grid', 257, 257],
      ] as const) {
        const { gridCells } = makeGridAndLookup(w, h, [trueNorthWall21, southFloor22]);
        const refDepth = createRecorder();
        const strayDepth = createRecorder();
        const fracDepth = createRecorder();
        drawCorridorDepthPass(
          refDepth.ctx,
          [southFloor22],
          gridCells,
          w,
          h,
          null,
          0,
          0,
          TILE_SIZE,
          1,
        );
        drawCorridorDepthPass(
          strayDepth.ctx,
          [strayVisFloor21, southFloor22],
          gridCells,
          w,
          h,
          null,
          0,
          0,
          TILE_SIZE,
          1,
        );
        drawCorridorDepthPass(
          fracDepth.ctx,
          [fracVisFloor21, southFloor22],
          gridCells,
          w,
          h,
          null,
          0,
          0,
          TILE_SIZE,
          1,
        );
        const shadowOps = (ops: readonly RecordedOp[]) =>
          ops.filter((o) => o.op === 'fillRect' && o.geom.startsWith('FR96.00,96.00,'));
        expect(shadowOps(refDepth.ops).length, `${label}: ref emits north cast shadow`).toBeGreaterThan(
          0,
        );
        expect(
          shadowOps(strayDepth.ops),
          `${label}: stray non-grid visible floor must NOT suppress real north wall shadow`,
        ).toEqual(shadowOps(refDepth.ops));
        expect(
          shadowOps(fracDepth.ops),
          `${label}: fractional visible floor (2.2,1) must NOT suppress real north wall shadow`,
        ).toEqual(shadowOps(refDepth.ops));
      }
    }
  });

  it('2c. enforces <= 1x getter read on winning cell, 0x core read on shadowed duplicate, mid-draw throw unwind, and releaseTileFloorCache cleanup', () => {
    let shadowedFogReads = 0;
    let shadowedWalkReads = 0;
    const shadowedDup = {
      x: 2,
      y: 1,
      get fog(): FogState {
        shadowedFogReads += 1;
        return 'visible';
      },
      get walkable(): boolean {
        shadowedWalkReads += 1;
        return false;
      },
      marker: 'boss' as RoomMarker,
      hasLantern: true,
    } as unknown as DungeonRenderCell;

    let winnerFogReads = 0;
    let winnerWalkReads = 0;
    let winnerMarkerReads = 0;
    let winnerLanternReads = 0;
    const winnerCell = {
      x: 2,
      y: 1,
      get fog(): FogState {
        winnerFogReads += 1;
        return 'visible';
      },
      get walkable(): boolean {
        winnerWalkReads += 1;
        return true;
      },
      get marker(): RoomMarker {
        winnerMarkerReads += 1;
        return 'none';
      },
      get hasLantern(): boolean {
        winnerLanternReads += 1;
        return false;
      },
    } as unknown as DungeonRenderCell;

    const southFloor = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
    const { gridCells } = makeGridAndLookup(5, 5, [winnerCell, southFloor]);

    const staticRec = createRecorder();
    drawStaticDungeonPass(
      staticRec.ctx,
      [shadowedDup, winnerCell, southFloor],
      gridCells,
      5,
      5,
      null,
      0,
      0,
      TILE_SIZE,
      1,
    );
    expect(shadowedFogReads, 'drawStaticDungeonPass reads shadowed dup fog 0x').toBe(0);
    expect(shadowedWalkReads, 'drawStaticDungeonPass reads shadowed dup walkable 0x').toBe(0);
    expect(winnerFogReads, 'drawStaticDungeonPass reads winner fog 1x').toBe(1);
    expect(winnerWalkReads, 'drawStaticDungeonPass reads winner walkable 1x').toBe(1);
    expect(winnerMarkerReads, 'drawStaticDungeonPass reads winner marker 1x').toBe(1);
    expect(winnerLanternReads, 'drawStaticDungeonPass reads winner hasLantern 1x').toBe(1);

    // Same for drawCorridorDepthPass
    shadowedFogReads = 0;
    shadowedWalkReads = 0;
    winnerFogReads = 0;
    winnerWalkReads = 0;
    const depthRec = createRecorder();
    drawCorridorDepthPass(
      depthRec.ctx,
      [shadowedDup, winnerCell, southFloor],
      gridCells,
      5,
      5,
      null,
      0,
      0,
      TILE_SIZE,
      1,
    );
    expect(shadowedFogReads, 'drawCorridorDepthPass reads shadowed dup fog 0x').toBe(0);
    expect(shadowedWalkReads, 'drawCorridorDepthPass reads shadowed dup walkable 0x').toBe(0);
    expect(winnerFogReads, 'drawCorridorDepthPass reads winner fog 1x').toBe(1);
    expect(winnerWalkReads, 'drawCorridorDepthPass reads winner walkable 1x').toBe(1);

    // Mid-draw throw unwinds saveDepth === 0 and cleans scratch so subsequent call matches clean baseline
    const wall21 = makeCell(2, 1, { walkable: false, fog: 'visible' });
    const floor22 = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
    const { gridCells: throwGrid } = makeGridAndLookup(5, 5, [wall21, floor22]);

    for (const pass of ['static', 'depth'] as const) {
      const throwRec = createRecorder({ throwOnDrawOpIndex: 1 });
      expect(() => {
        if (pass === 'static') {
          drawStaticDungeonPass(
            throwRec.ctx,
            [wall21, floor22],
            throwGrid,
            5,
            5,
            null,
            0,
            0,
            TILE_SIZE,
            1,
          );
        } else {
          drawCorridorDepthPass(
            throwRec.ctx,
            [wall21, floor22],
            throwGrid,
            5,
            5,
            null,
            0,
            0,
            TILE_SIZE,
            1,
          );
        }
      }).toThrow();
      expect(throwRec.getSaveDepth(), `${pass} mid-draw throw unwinds saveDepth === 0`).toBe(0);

      // Clean subsequent call after throw + after releaseTileFloorCache matches fresh baseline
      const afterThrowRec = createRecorder();
      const afterReleaseRec = createRecorder();
      const cleanGrid = makeGridAndLookup(5, 5, [floor22]).gridCells;
      if (pass === 'static') {
        drawStaticDungeonPass(
          afterThrowRec.ctx,
          [floor22],
          cleanGrid,
          5,
          5,
          null,
          0,
          0,
          TILE_SIZE,
          1,
        );
        releaseTileFloorCache();
        drawStaticDungeonPass(
          afterReleaseRec.ctx,
          [floor22],
          cleanGrid,
          5,
          5,
          null,
          0,
          0,
          TILE_SIZE,
          1,
        );
      } else {
        drawCorridorDepthPass(
          afterThrowRec.ctx,
          [floor22],
          cleanGrid,
          5,
          5,
          null,
          0,
          0,
          TILE_SIZE,
          1,
        );
        releaseTileFloorCache();
        drawCorridorDepthPass(
          afterReleaseRec.ctx,
          [floor22],
          cleanGrid,
          5,
          5,
          null,
          0,
          0,
          TILE_SIZE,
          1,
        );
      }
      expect(
        afterThrowRec.ops,
        `${pass} post-throw call has 0 stale neighbor/dedup bleed`,
      ).toEqual(afterReleaseRec.ops);
    }
  });
});

// =============================================================================
// 3. @mon-core [R156-2] Revoked-Proxy-Safe Context & Theme Guards
// =============================================================================

describe('@mon-core [R156-2] Revoked-Proxy-safe ctx & theme guards across tiles.ts and floorThemes.ts', () => {
  it('3a. ALL exported draw/trace/cache entrypoints in tiles.ts and floorThemes.ts survive a revoked Proxy ctx with 0 throws', () => {
    const revokedCtx = makeRevokedProxy<CanvasRenderingContext2D>();
    const sampleTile: TileRenderInput = {
      floor: 4,
      gridX: 2,
      gridY: 2,
      walkable: true,
      fog: 'visible',
      marker: 'vault',
      hasLantern: true,
    };
    const sampleWallTile: TileRenderInput = {
      floor: 4,
      gridX: 2,
      gridY: 1,
      walkable: false,
      fog: 'visible',
      marker: 'secret',
      hasLantern: true,
    };
    const cell22 = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'vault' });
    const cells = [cell22];
    const mask = new Array<boolean>(25).fill(true);
    const tideState: CorrodeTideRenderState = { phase: 'surge', floodedMask: mask };
    const view: DungeonRenderView = {
      floor: 4,
      width: 5,
      height: 5,
      playerX: 2,
      playerY: 2,
      cells,
      corrodeTide: tideState,
    };

    // tiles.ts draw entrypoints
    expect(() => drawFloorCoupledSealPedestal(revokedCtx, 4, 24, 24, 48)).not.toThrow();
    expect(() => drawFloorRoomSeal(revokedCtx, sampleTile, 0, 0, 48, 0.5)).not.toThrow();
    expect(() => drawWallRoomSeal(revokedCtx, sampleWallTile, 0, 0, 48, 0.5)).not.toThrow();
    expect(() => drawLanternSconce(revokedCtx, sampleWallTile, 0, 0, 48, 0.5)).not.toThrow();
    expect(() => drawDungeonTile(revokedCtx, sampleTile, 0, 0, 48, 0.5)).not.toThrow();
    expect(() => drawPlayerToken(revokedCtx, 24, 24, 48, 0.5)).not.toThrow();
    expect(() =>
      drawCorridorDepthPass(revokedCtx, cells, null, 5, 5, null, 0, 0, 48, 4),
    ).not.toThrow();
    expect(() =>
      drawStaticDungeonPass(revokedCtx, cells, null, 5, 5, null, 0, 0, 48, 4),
    ).not.toThrow();
    expect(() =>
      drawCorrodeTideOverlay(revokedCtx, tideState, 5, 5, cells, 0, 0, 48, FLOOR_THEMES[4], 0.5),
    ).not.toThrow();
    expect(() =>
      drawPatrolLanternBeacon(revokedCtx, 24, 24, 48, FLOOR_THEMES[3], 0.5, 0),
    ).not.toThrow();
    expect(() =>
      drawSteleBrazierBeacon(revokedCtx, 24, 24, 48, FLOOR_THEMES[2], 'lit', 0.5, 0),
    ).not.toThrow();
    expect(() =>
      drawCourtyardHearthBeacon(revokedCtx, 24, 24, 48, FLOOR_THEMES[1], 'kindled', 0.5, 0),
    ).not.toThrow();
    expect(() =>
      drawSteleCloisterJadeVeilOverlay(revokedCtx, cells, 0, 0, 48, FLOOR_THEMES[2], 0.5),
    ).not.toThrow();
    expect(() =>
      drawSteleCloisterMistDriftOverlay(revokedCtx, cells, 0, 0, 48, FLOOR_THEMES[2], 0.5),
    ).not.toThrow();
    expect(() =>
      drawSealCourtAmbientOverlay(revokedCtx, cells, 0, 0, 48, FLOOR_THEMES[3], 0.5),
    ).not.toThrow();
    expect(() =>
      drawBellGalleryResonanceOverlay(revokedCtx, cells, 0, 0, 48, FLOOR_THEMES[5], 0.5),
    ).not.toThrow();
    expect(() =>
      drawCourtyardHearthGlowOverlay(revokedCtx, cells, 0, 0, 48, FLOOR_THEMES[1], 0.5),
    ).not.toThrow();
    expect(() =>
      drawCourtyardLanternMotesOverlay(revokedCtx, cells, 0, 0, 48, FLOOR_THEMES[1], 0.5),
    ).not.toThrow();
    expect(() =>
      drawBellGalleryNodalResonanceOverlay(revokedCtx, cells, 0, 0, 48, FLOOR_THEMES[5], 0.5),
    ).not.toThrow();
    expect(() =>
      drawSealCourtCadenceOverlay(revokedCtx, cells, 0, 0, 48, FLOOR_THEMES[3], 0.5),
    ).not.toThrow();
    expect(() =>
      drawSpecialRoomChamberFramingOverlay(revokedCtx, cells, 0, 0, 48, FLOOR_THEMES[4], 0.5),
    ).not.toThrow();
    expect(() =>
      drawDungeonViewport(revokedCtx, view, VIEWPORT.width, VIEWPORT.height, 0.5),
    ).not.toThrow();
    expect(() => releaseTileContextCaches(revokedCtx)).not.toThrow();

    // tiles.ts exported traceCorrodeTide* helpers -> return false with 0 throws
    expect(traceCorrodeTideCornerTicks(revokedCtx, 0, 0, 48, 3.8, 6.7, 7.5, 0.7, 0)).toBe(false);
    expect(traceCorrodeTideCornerFallbackWedges(revokedCtx, 0, 0, 48)).toBe(false);
    expect(traceCorrodeTideSurgeRim(revokedCtx, 0, 0, 48, 2.8, 7.6, 0.9, 0, undefined, 0, 0)).toBe(
      false,
    );
    expect(traceCorrodeTideSurgeRim(revokedCtx, 0, 0, 48, 2.8, 7.6, 0.9, 1, undefined, 0, 0)).toBe(
      false,
    );
    expect(traceCorrodeTideSurgeRim(revokedCtx, 0, 0, 48, 2.8, 7.6, 0.9, 0, undefined, 1, 0)).toBe(
      false,
    );

    // floorThemes.ts draw entrypoints
    expect(() =>
      drawThemedFloorSurface(revokedCtx, FLOOR_THEMES[4], 2, 2, 0, 0, 48, 'none'),
    ).not.toThrow();
    expect(() =>
      drawThemedWallCapRelief(revokedCtx, FLOOR_THEMES[4], 0, 0, 48, 32, 1, 1),
    ).not.toThrow();
    expect(() =>
      drawSpecialRoomSurroundingInlay(revokedCtx, FLOOR_THEMES[4], 'boss', 1, 0, 0, 0, 48),
    ).not.toThrow();
  });

  it('3b. secondary ctx method getter throws (closePath / translate / scale / arc / rect) fail closed with 0 throws & 0 ops', () => {
    const makeThrowingSecondaryCtx = (throwingProp: string): CanvasRenderingContext2D => {
      const base = createRecorder().ctx as unknown as Record<string, unknown>;
      const proxy = new Proxy(base, {
        get(target, prop, receiver): unknown {
          if (prop === throwingProp) {
            throw new TypeError(`hostile getter for ${String(prop)}`);
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      return proxy as unknown as CanvasRenderingContext2D;
    };

    const cell22 = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'vault' });
    const cells = [cell22];

    expect(() => drawPlayerToken(makeThrowingSecondaryCtx('translate'), 24, 24, 48, 0.5)).not.toThrow();
    expect(() => drawPlayerToken(makeThrowingSecondaryCtx('scale'), 24, 24, 48, 0.5)).not.toThrow();
    expect(() =>
      drawPatrolLanternBeacon(
        makeThrowingSecondaryCtx('translate'),
        24,
        24,
        48,
        FLOOR_THEMES[3],
        0.5,
        0,
      ),
    ).not.toThrow();
    expect(() =>
      drawCorridorDepthPass(
        makeThrowingSecondaryCtx('closePath'),
        cells,
        null,
        5,
        5,
        null,
        0,
        0,
        48,
        1,
      ),
    ).not.toThrow();
    expect(() =>
      drawCorridorDepthPass(
        makeThrowingSecondaryCtx('translate'),
        cells,
        null,
        5,
        5,
        null,
        0,
        0,
        48,
        1,
      ),
    ).not.toThrow();
    expect(() =>
      drawSteleCloisterMistDriftOverlay(
        makeThrowingSecondaryCtx('closePath'),
        cells,
        0,
        0,
        48,
        FLOOR_THEMES[2],
        0.5,
      ),
    ).not.toThrow();
    expect(() =>
      drawSealCourtAmbientOverlay(
        makeThrowingSecondaryCtx('closePath'),
        cells,
        0,
        0,
        48,
        FLOOR_THEMES[3],
        0.5,
      ),
    ).not.toThrow();
    expect(() =>
      drawBellGalleryResonanceOverlay(
        makeThrowingSecondaryCtx('arc'),
        cells,
        0,
        0,
        48,
        FLOOR_THEMES[5],
        0.5,
      ),
    ).not.toThrow();
    expect(
      traceCorrodeTideCornerFallbackWedges(makeThrowingSecondaryCtx('rect'), 0, 0, 48),
    ).toBe(false);
    expect(
      traceCorrodeTideSurgeRim(makeThrowingSecondaryCtx('rect'), 0, 0, 48, 2.8, 7.6, 0.9, 0),
    ).toBe(false);
  });

  it('3c. ALL theme-accepting draw entrypoints in tiles.ts and floorThemes.ts survive a revoked Proxy theme (and revoked Proxy palette) with 0 throws & 0 ops', () => {
    const revokedTheme = makeRevokedProxy<FloorThemeSpec>();
    const revokedPaletteTheme = {
      floor: 4,
      id: 'aqueduct',
      title: 't',
      englishTitle: 't',
      motif: 'aqueduct_grate',
      palette: makeRevokedProxy(),
    } as unknown as FloorThemeSpec;

    const cell22 = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'vault' });
    const cells = [cell22];
    const mask = new Array<boolean>(25).fill(true);
    const tideState: CorrodeTideRenderState = { phase: 'surge', floodedMask: mask };

    for (const [label, badTheme] of [
      ['revokedTheme', revokedTheme],
      ['revokedPaletteTheme', revokedPaletteTheme],
    ] as const) {
      const checks: readonly (readonly [string, (ctx: CanvasRenderingContext2D) => void])[] = [
        [
          'drawThemedFloorSurface',
          (ctx) => drawThemedFloorSurface(ctx, badTheme, 2, 2, 0, 0, 48, 'none'),
        ],
        [
          'drawThemedWallCapRelief',
          (ctx) => drawThemedWallCapRelief(ctx, badTheme, 0, 0, 48, 32, 1, 1),
        ],
        [
          'drawSpecialRoomSurroundingInlay',
          (ctx) => drawSpecialRoomSurroundingInlay(ctx, badTheme, 'boss', 1, 0, 0, 0, 48),
        ],
        [
          'drawCorrodeTideOverlay',
          (ctx) => drawCorrodeTideOverlay(ctx, tideState, 5, 5, cells, 0, 0, 48, badTheme, 0.5),
        ],
        [
          'drawPatrolLanternBeacon',
          (ctx) => drawPatrolLanternBeacon(ctx, 24, 24, 48, badTheme, 0.5, 0),
        ],
        [
          'drawSteleBrazierBeacon',
          (ctx) => drawSteleBrazierBeacon(ctx, 24, 24, 48, badTheme, 'lit', 0.5, 0),
        ],
        [
          'drawCourtyardHearthBeacon',
          (ctx) => drawCourtyardHearthBeacon(ctx, 24, 24, 48, badTheme, 'kindled', 0.5, 0),
        ],
        [
          'drawSteleCloisterJadeVeilOverlay',
          (ctx) => drawSteleCloisterJadeVeilOverlay(ctx, cells, 0, 0, 48, badTheme, 0.5),
        ],
        [
          'drawSteleCloisterMistDriftOverlay',
          (ctx) => drawSteleCloisterMistDriftOverlay(ctx, cells, 0, 0, 48, badTheme, 0.5),
        ],
        [
          'drawSealCourtAmbientOverlay',
          (ctx) => drawSealCourtAmbientOverlay(ctx, cells, 0, 0, 48, badTheme, 0.5),
        ],
        [
          'drawBellGalleryResonanceOverlay',
          (ctx) => drawBellGalleryResonanceOverlay(ctx, cells, 0, 0, 48, badTheme, 0.5),
        ],
        [
          'drawCourtyardHearthGlowOverlay',
          (ctx) => drawCourtyardHearthGlowOverlay(ctx, cells, 0, 0, 48, badTheme, 0.5),
        ],
        [
          'drawCourtyardLanternMotesOverlay',
          (ctx) => drawCourtyardLanternMotesOverlay(ctx, cells, 0, 0, 48, badTheme, 0.5),
        ],
        [
          'drawBellGalleryNodalResonanceOverlay',
          (ctx) => drawBellGalleryNodalResonanceOverlay(ctx, cells, 0, 0, 48, badTheme, 0.5),
        ],
        [
          'drawSealCourtCadenceOverlay',
          (ctx) => drawSealCourtCadenceOverlay(ctx, cells, 0, 0, 48, badTheme, 0.5),
        ],
        [
          'drawSpecialRoomChamberFramingOverlay',
          (ctx) => drawSpecialRoomChamberFramingOverlay(ctx, cells, 0, 0, 48, badTheme, 0.5),
        ],
      ];

      for (const [fnName, runFn] of checks) {
        const rec = createRecorder();
        expect(() => runFn(rec.ctx), `${fnName}(${label}) must not throw`).not.toThrow();
        expect(rec.ops, `${fnName}(${label}) emits 0 ops`).toHaveLength(0);
        expect(rec.getSaveDepth(), `${fnName}(${label}) saveDepth === 0`).toBe(0);
      }
    }
  });

  it('3d. [C208I-R1-1][P2] offscreen staticCanvas / staticCtx / lantern sprite / vignette canvas revoked Proxies & throwing ctx.drawImage fail closed into direct draw', () => {
    const cells = [
      makeCell(1, 1, { walkable: true, fog: 'visible', hasLantern: true }),
      makeCell(2, 1, { walkable: true, fog: 'visible', marker: 'vault' }),
      makeCell(1, 2, { walkable: false, fog: 'visible' }),
    ];
    const view: DungeonRenderView = {
      floor: 1,
      width: 5,
      height: 5,
      playerX: 1,
      playerY: 1,
      cells,
    };

    const runWithDocFactory = (
      label: string,
      createElement: (tag: string) => unknown,
      ctxFactory: () => ReturnType<typeof createRecorder> = () => createRecorder(),
    ): void => {
      disposeTileCaches();
      vi.stubGlobal('document', { createElement });
      try {
        const rec = ctxFactory();
        expect(
          () => drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5),
          `${label}: must not throw`,
        ).not.toThrow();
        expect(rec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
        expect(rec.ops.length, `${label}: falls back cleanly to direct draw`).toBeGreaterThan(0);
      } finally {
        disposeTileCaches();
        vi.unstubAllGlobals();
      }
    };

    // Repro 1: offscreen static canvas returns a revoked Proxy 2D context -> hasStaticTileDrawPrimitives fails closed
    runWithDocFactory('revoked staticCtx', () => ({
      width: 0,
      height: 0,
      getContext: () => makeRevokedProxy<CanvasRenderingContext2D>(),
    }));

    // Repro 2: document.createElement('canvas') itself returns a revoked Proxy canvas -> staticCanvas.getContext check fails closed
    runWithDocFactory('revoked staticCanvas', () => makeRevokedProxy<HTMLCanvasElement>());

    // Repro 3: 1st canvas (static) valid, 2nd canvas (lantern glow sprite) returns revoked Proxy sCtx,
    // 3rd canvas (vignette) returns revoked Proxy canvas -> getLanternGlowSprite & drawViewportVignette fail closed
    let canvasIndex = 0;
    runWithDocFactory('valid static + revoked lantern sCtx + revoked vignette canvas', () => {
      canvasIndex += 1;
      if (canvasIndex === 1) {
        const offRec = createRecorder();
        return { width: 0, height: 0, getContext: () => offRec.ctx };
      }
      if (canvasIndex === 2) {
        return {
          width: 0,
          height: 0,
          getContext: () => makeRevokedProxy<CanvasRenderingContext2D>(),
        };
      }
      return makeRevokedProxy<HTMLCanvasElement>();
    });

    // Repro 4: caller ctx with throwing drawImage getter while document.createElement exists -> canUseStaticViewportCache & drawViewportVignette fail closed
    runWithDocFactory(
      'throwing ctx.drawImage getter',
      () => {
        const offRec = createRecorder();
        return { width: 0, height: 0, getContext: () => offRec.ctx };
      },
      () => {
        const base = createRecorder();
        const proxyCtx = new Proxy(base.ctx as unknown as Record<string, unknown>, {
          get(target, prop, receiver): unknown {
            if (prop === 'drawImage') {
              throw new TypeError('hostile drawImage getter');
            }
            return Reflect.get(target, prop, receiver);
          },
        }) as unknown as CanvasRenderingContext2D;
        return { ...base, ctx: proxyCtx };
      },
    );
  });

  it('3e. [C208I-R1-2][P2] throwing rect/clip capability getters fail closed (canClip=false) across all standalone overlays and viewport passes', () => {
    const makeThrowingClipRec = (
      throwingProp: 'rect' | 'clip',
    ): { ctx: CanvasRenderingContext2D; getSaveDepth: () => number; opsCount: () => number } => {
      const base = createRecorder();
      const proxyCtx = new Proxy(base.ctx as unknown as Record<string, unknown>, {
        get(target, prop, receiver): unknown {
          if (prop === throwingProp) {
            throw new TypeError(`hostile ${throwingProp} getter`);
          }
          return Reflect.get(target, prop, receiver);
        },
      }) as unknown as CanvasRenderingContext2D;
      return {
        ctx: proxyCtx,
        getSaveDepth: base.getSaveDepth,
        opsCount: () => base.ops.length,
      };
    };

    const cells1F = [
      makeCell(1, 1, { walkable: true, fog: 'visible', hasLantern: true }),
      makeCell(2, 1, { walkable: true, fog: 'visible' }),
      makeCell(3, 1, { walkable: true, fog: 'explored' }),
    ];
    const cells2F = [
      makeCell(1, 1, { walkable: true, fog: 'visible' }),
      makeCell(2, 1, { walkable: true, fog: 'visible' }),
      makeCell(3, 1, { walkable: true, fog: 'explored' }),
    ];
    const cells3F = [
      makeCell(1, 1, { walkable: true, fog: 'visible', marker: 'altar' }),
      makeCell(2, 1, { walkable: true, fog: 'visible' }),
    ];
    const cells5F = [
      makeCell(1, 1, { walkable: true, fog: 'visible', marker: 'boss' }),
      makeCell(2, 1, { walkable: true, fog: 'visible' }),
    ];

    for (const throwingProp of ['rect', 'clip'] as const) {
      // Standalone overlays that probe canClip before ctx.save()
      const standaloneChecks: readonly (readonly [string, (ctx: CanvasRenderingContext2D) => void])[] =
        [
          [
            '2F drawSteleCloisterMistDriftOverlay',
            (ctx) =>
              drawSteleCloisterMistDriftOverlay(
                ctx,
                cells2F,
                0,
                0,
                TILE_SIZE,
                FLOOR_THEMES[2],
                0.5,
                1,
                1,
                VIEWPORT.width,
                VIEWPORT.height,
              ),
          ],
          [
            '3F drawSealCourtAmbientOverlay',
            (ctx) =>
              drawSealCourtAmbientOverlay(
                ctx,
                cells3F,
                0,
                0,
                TILE_SIZE,
                FLOOR_THEMES[3],
                0.5,
                1,
                1,
                VIEWPORT.width,
                VIEWPORT.height,
              ),
          ],
          [
            '5F drawBellGalleryResonanceOverlay',
            (ctx) =>
              drawBellGalleryResonanceOverlay(
                ctx,
                cells5F,
                0,
                0,
                TILE_SIZE,
                FLOOR_THEMES[5],
                0.5,
                1,
                1,
                VIEWPORT.width,
                VIEWPORT.height,
              ),
          ],
          [
            '1F drawCourtyardLanternMotesOverlay',
            (ctx) =>
              drawCourtyardLanternMotesOverlay(
                ctx,
                cells1F,
                0,
                0,
                TILE_SIZE,
                FLOOR_THEMES[1],
                0.5,
                1,
                1,
                VIEWPORT.width,
                VIEWPORT.height,
              ),
          ],
        ];

      for (const [label, runFn] of standaloneChecks) {
        const rec = makeThrowingClipRec(throwingProp);
        expect(() => runFn(rec.ctx), `${label} throwing ${throwingProp}`).not.toThrow();
        expect(rec.getSaveDepth(), `${label} throwing ${throwingProp} saveDepth === 0`).toBe(0);
      }

      // Viewport passes exercising drawSteleBrazierFogPass, drawCourtyardHearthFogPass,
      // Pass 2c 3F patrol beacon clip, and Pass 3 drawLightPoolsForClip
      const vpViews: readonly (readonly [string, DungeonRenderView])[] = [
        [
          '1F viewport hearth + motes + light pools',
          {
            floor: 1,
            width: 5,
            height: 5,
            playerX: 1,
            playerY: 1,
            cells: cells1F,
            courtyardHearths: [{ x: 2, y: 1, state: 'kindled', kindledRadius: 4 }],
          },
        ],
        [
          '2F viewport stele brazier + mist + light pools',
          {
            floor: 2,
            width: 5,
            height: 5,
            playerX: 1,
            playerY: 1,
            cells: cells2F,
            steleBraziers: [{ x: 2, y: 1, state: 'lit', lightRadius: 4, turnsRemaining: 3 }],
          },
        ],
        [
          '3F viewport patrol beacon + ambient + light pools',
          {
            floor: 3,
            width: 5,
            height: 5,
            playerX: 1,
            playerY: 1,
            cells: cells3F,
            patrolLanterns: [{ x: 2, y: 1, lightRadius: 4 }],
          },
        ],
      ];

      for (const [label, view] of vpViews) {
        releaseTileFloorCache();
        const rec = makeThrowingClipRec(throwingProp);
        expect(
          () => drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5),
          `${label} throwing ${throwingProp}`,
        ).not.toThrow();
        expect(rec.getSaveDepth(), `${label} throwing ${throwingProp} saveDepth === 0`).toBe(0);
      }
    }
  });
});

// =============================================================================
// 4. Static Redlines, Zero-Alloc Hygiene & Scratch Cleanup
// =============================================================================

describe('[Commit 208I] Static redlines, zero-alloc hygiene & scratch cleanup', () => {
  it('4. enforces zero forbidden tokens, zero hot-path allocations, Tier-1 registration, and full SCRATCH_STATIC_DEDUP_* cleanup', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const floorThemesSrc = readFileSync(
      resolve(process.cwd(), 'src/render/floorThemes.ts'),
      'utf8',
    );
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-57-corrode-photometry-and-static-dedup.test.ts'),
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

    expect(floorThemesSrc).not.toContain(SHADOW_PROP);
    expect(floorThemesSrc).not.toMatch(tsSuppressRe);
    expect(floorThemesSrc).not.toMatch(anyTypeRe);

    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);

    // CORRODE_TIDE_ABYSS_FILL & SCRATCH_STATIC_DEDUP_* declared strictly BEFORE tryIncrementalStaticPatch
    const abyssDecl = tilesSrc.indexOf("export const CORRODE_TIDE_ABYSS_FILL = '#002336'");
    const abyssReg = tilesSrc.indexOf('registerAlphaTableHexes([CORRODE_TIDE_ABYSS_FILL])');
    const dedupIndexDecl = tilesSrc.indexOf('const SCRATCH_STATIC_DEDUP_INDEX = new Map');
    const dedupCellsDecl = tilesSrc.indexOf('const SCRATCH_STATIC_DEDUP_CELLS:');
    const dedupXyDecl = tilesSrc.indexOf('const SCRATCH_STATIC_DEDUP_XY:');
    expect(abyssDecl).toBeGreaterThan(-1);
    expect(abyssDecl).toBeLessThan(patchStart);
    expect(abyssReg).toBeGreaterThan(abyssDecl);
    expect(abyssReg).toBeLessThan(patchStart);
    expect(dedupIndexDecl).toBeGreaterThan(-1);
    expect(dedupIndexDecl).toBeLessThan(patchStart);
    expect(dedupCellsDecl).toBeGreaterThan(-1);
    expect(dedupCellsDecl).toBeLessThan(patchStart);
    expect(dedupXyDecl).toBeGreaterThan(-1);
    expect(dedupXyDecl).toBeLessThan(patchStart);

    // Zero new Map/Set/TypedArray in tryIncrementalStaticPatch..drawDungeonViewport
    expect(tilesSrc.slice(patchStart, vpStart)).not.toMatch(
      /\bnew\s+(Map|Set|Uint8Array|Uint16Array|Uint32Array)\b/,
    );

    // Zero {} / [] inside ambient/chamber framing..pushCellToRenderBuckets
    const nodalStart = tilesSrc.indexOf('function isBellNodalAmbientAnchor(');
    const chamberStart = tilesSrc.indexOf('function isChamberFramingAnchorMarker(');
    const pushBucketsStart = tilesSrc.indexOf('function pushCellToRenderBuckets(');
    expect(nodalStart).toBeGreaterThan(-1);
    expect(chamberStart).toBeGreaterThan(nodalStart);
    expect(pushBucketsStart).toBeGreaterThan(chamberStart);
    const nodalCode = tilesSrc
      .slice(nodalStart, pushBucketsStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(nodalCode).not.toContain('{}');
    expect(nodalCode).not.toMatch(/(?<![\w)])\[\]/);
    const chamberCode = tilesSrc
      .slice(chamberStart, pushBucketsStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(chamberCode).not.toContain('{}');
    expect(chamberCode).not.toContain('[]');

    // SCRATCH_STATIC_DEDUP_* cleared in releaseTileFloorCache()
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\nexport function disposeTileCaches(', releaseStart);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBody = tilesSrc.slice(releaseStart, releaseEnd);
    expect(releaseBody).toContain('SCRATCH_STATIC_DEDUP_INDEX.clear()');
    expect(releaseBody).toContain('SCRATCH_STATIC_DEDUP_GRID_SLOT.length = 0');
    expect(releaseBody).toContain('SCRATCH_STATIC_DEDUP_GRID_TOUCHED.length = 0');
    expect(releaseBody).toContain('SCRATCH_STATIC_DEDUP_CELLS.length = 0');
    expect(releaseBody).toContain('SCRATCH_STATIC_DEDUP_XY.length = 0');
  });
});
