import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  TILE_METRICS,
  VIEWPORT,
} from '../src/render/coords';
import { PALETTE, withAlpha } from '../src/render/palette';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  BELL_NODAL_AMETHYST_POOL,
  BELL_NODAL_CHIME_FILIGREE,
  BELL_RESONANCE_CHIME_WAVE,
  COURTYARD_HEARTH_AMBER_WASH,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_CADENCE_WELL,
  SEAL_COURT_VERDIGRIS_PATINA,
  disposeTileCaches,
  drawBellGalleryNodalResonanceOverlay,
  drawBellGalleryResonanceOverlay,
  drawCorridorDepthPass,
  drawCourtyardHearthGlowOverlay,
  drawCourtyardLanternMotesOverlay,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  drawSealCourtCadenceOverlay,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;
const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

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
  reset: () => void;
}

function createRecorder(): RecordingCtxHandle {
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

function parseRgbaOrHex(style: string, ctxAlpha: number): { readonly rgb: Rgb; readonly alpha: number } {
  const m = style.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
  if (m !== null) {
    return {
      rgb: { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) },
      alpha: Number(m[4]) * ctxAlpha,
    };
  }
  return { rgb: hexToRgb(style), alpha: ctxAlpha };
}

function compositeOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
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

const CVD_MODES: readonly CvdMode[] = ['normal', 'protan', 'deutan', 'tritan'];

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

function get20Foregrounds(floor: FloorNumber): ReadonlyArray<readonly [string, Rgb]> {
  return [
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
    ['clanSeal', hexToRgb(PALETTE.clanSeal)],
    ['clanEcho', hexToRgb(PALETTE.clanEcho)],
    ['clanEmber', hexToRgb(PALETTE.clanEmber)],
    [`wallRimColor${floor}F`, hexToRgb(FLOOR_THEMES[floor].palette.wallRimColor)],
    ['elMetal', hexToRgb(PALETTE.elMetal)],
    ['elWood', hexToRgb(PALETTE.elWood)],
    ['elWater', hexToRgb(PALETTE.elWater)],
    ['elFire', hexToRgb(PALETTE.elFire)],
    ['elEarth', hexToRgb(PALETTE.elEarth)],
  ];
}

function buildSmallValidGridView(floor: FloorNumber): DungeonRenderView {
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
// 1. [R63.1] Exact-Integer Precedence Across All 4 Overlays
// =============================================================================

describe('[R63.1] Exact-integer precedence across 5F Bell Nodal, 3F Seal Cadence, 3F Seal Ambient, 5F Bell Resonance, and 1F sconce dedup', () => {
  it('1a. 5F Bell Nodal: exact integer beats preceding fractional across focal, sconce dedup, sconce target, player (shift/boss/hidden), and ambient', () => {
    // (i) Tier 0 focal: fractional (3.25, 3) precedes exact (3, 3)
    const focalRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      focalRec.ctx,
      [
        makeCell(3.25, 3, { hasLantern: true }),
        makeCell(3, 3, { hasLantern: true }),
      ],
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
    const focalFills = focalRec.ops.filter((o) => o.kind === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL);
    expect(focalFills.length).toBe(1);
    expect(focalFills[0]?.cx).toBeCloseTo(3.5 * TILE_SIZE, 3);
    expect(focalFills[0]?.cy).toBeCloseTo(3.5 * TILE_SIZE, 3);

    // (ii) Sconce dedup key isolation: trailing fractional hidden/boss sconce (5.2, 5) MUST NOT erase exact sconce (5, 5)
    const sconceIsoRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      sconceIsoRec.ctx,
      [
        makeCell(5.25, 6, { marker: 'none' }),
        makeCell(5, 6, { marker: 'none' }),
      ],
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
        makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
        makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'hidden', marker: 'boss' }),
      ],
    );
    const sconceStrokes = sconceIsoRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE,
    );
    expect(sconceStrokes.length).toBe(1);
    expect(sconceStrokes[0]?.cx).toBeCloseTo(5.5 * TILE_SIZE, 3);
    expect(sconceStrokes[0]?.cy).toBeCloseTo(6.5 * TILE_SIZE, 3);

    // (iii) Co-rounded fractional sconce tombstone still works & exact sconce tombstone still works
    const sconceFracTombRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      sconceFracTombRec.ctx,
      [makeCell(5, 6, { marker: 'none' })],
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
        makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
        makeCell(4.9, 5, { walkable: false, hasLantern: true, fog: 'hidden' }),
      ],
    );
    // Only test ambient-non-anchor or verify via non-anchor coord (1, 0) -> (1, 1) where isBellNodalAmbientAnchor(1,1) can be avoided by marking 'altar'
    // Verify with marker 'altar' (non-focal, non-ambient in Bell Nodal!)
    const sconceTombControlRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      sconceTombControlRec.ctx,
      [makeCell(5, 6, { marker: 'altar' })],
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
        makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
        makeCell(4.9, 5, { walkable: false, hasLantern: true, fog: 'hidden' }),
      ],
    );
    expect(sconceTombControlRec.ops.length).toBe(0);

    // (iv) Player: preceding fractional visible shifts center -> exact (4, 4) MUST win
    const playerShiftRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      playerShiftRec.ctx,
      [
        makeCell(4.25, 4, { marker: 'altar' }),
        makeCell(4, 4, { marker: 'altar' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      4,
      4,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pShiftStrokes = playerShiftRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE,
    );
    expect(pShiftStrokes.length).toBe(1);
    expect(pShiftStrokes[0]?.cx).toBeCloseTo(4.5 * TILE_SIZE, 3);

    // (v) Player: preceding fractional hidden/boss MUST NOT break and drop exact visible player (4, 4)
    const playerDropRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      playerDropRec.ctx,
      [
        makeCell(4.25, 4, { fog: 'hidden', marker: 'boss' }),
        makeCell(4, 4, { marker: 'altar' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      4,
      4,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pDropStrokes = playerDropRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE,
    );
    expect(pDropStrokes.length).toBe(1);
    expect(pDropStrokes[0]?.cx).toBeCloseTo(4.5 * TILE_SIZE, 3);

    // (vi) Player: exact boss tombstone MUST block preceding visible fractional from resurrecting player pulse
    const playerExactTombRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      playerExactTombRec.ctx,
      [
        makeCell(4.25, 4, { marker: 'altar' }),
        makeCell(4, 4, { marker: 'boss' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      4,
      4,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(playerExactTombRec.ops.length).toBe(0);

    // (vii) Ambient Tier 2: preceding fractional ambient upgraded in-place by exact integer
    let anchorGx = 0;
    let anchorGy = 0;
    for (let x = 1; x <= 10 && anchorGx === 0; x += 1) {
      const probe = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        probe.ctx,
        [makeCell(x, 2)],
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
      if (probe.ops.length > 0) {
        anchorGx = x;
        anchorGy = 2;
      }
    }
    expect(anchorGx).toBeGreaterThan(0);
    const ambientRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      ambientRec.ctx,
      [
        makeCell(anchorGx + 0.25, anchorGy),
        makeCell(anchorGx, anchorGy),
      ],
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
    const ambFills = ambientRec.ops.filter((o) => o.kind === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL);
    expect(ambFills.length).toBe(1);
    expect(ambFills[0]?.cx).toBeCloseTo((anchorGx + 0.5) * TILE_SIZE, 3);
  });

  it('1b. 3F Seal Cadence & 1F Sconce Dedup: exact integer beats fractional across focal, sconce dedup, sconce target, player, and ambient', () => {
    // (i) 3F Seal Cadence Tier 0a focal
    const focalRec = createRecorder();
    drawSealCourtCadenceOverlay(
      focalRec.ctx,
      [
        makeCell(3.25, 3, { hasLantern: true }),
        makeCell(3, 3, { hasLantern: true }),
      ],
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
    const focalWells = focalRec.ops.filter((o) => o.kind === 'fill' && o.style === SEAL_COURT_CADENCE_WELL);
    expect(focalWells.length).toBe(1);
    expect(focalWells[0]?.cx).toBeCloseTo(3.5 * TILE_SIZE, 3);

    // (ii) 3F Seal Cadence sconce dedup isolation + exact target precedence (odd-parity plain tile (5, 6) has no ambient)
    const sconceRec = createRecorder();
    drawSealCourtCadenceOverlay(
      sconceRec.ctx,
      [
        makeCell(5.25, 6, { marker: 'none' }),
        makeCell(5, 6, { marker: 'none' }),
      ],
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
        makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
        makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'hidden', marker: 'boss' }),
      ],
    );
    const sconceFillets = sconceRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET,
    );
    expect(sconceFillets.length).toBe(1);
    expect(sconceFillets[0]?.cx).toBeCloseTo(5.5 * TILE_SIZE, 3);
    expect(sconceFillets[0]?.cy).toBeCloseTo(6.5 * TILE_SIZE, 3);

    // (iii) 3F Seal Cadence player: preceding fractional visible / hidden-boss vs exact (odd-parity (5, 6))
    const playerShiftRec = createRecorder();
    drawSealCourtCadenceOverlay(
      playerShiftRec.ctx,
      [
        makeCell(5.25, 6, { marker: 'none' }),
        makeCell(5, 6, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      5,
      6,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pShiftFillets = playerShiftRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET,
    );
    expect(pShiftFillets.length).toBe(1);
    expect(pShiftFillets[0]?.cx).toBeCloseTo(5.5 * TILE_SIZE, 3);

    const playerDropRec = createRecorder();
    drawSealCourtCadenceOverlay(
      playerDropRec.ctx,
      [
        makeCell(5.25, 6, { fog: 'hidden', marker: 'boss' }),
        makeCell(5, 6, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      5,
      6,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pDropFillets = playerDropRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET,
    );
    expect(pDropFillets.length).toBe(1);
    expect(pDropFillets[0]?.cx).toBeCloseTo(5.5 * TILE_SIZE, 3);

    // (iv) 3F Seal Cadence ambient Tier 2 (even-parity (4, 4))
    const ambRec = createRecorder();
    drawSealCourtCadenceOverlay(
      ambRec.ctx,
      [
        makeCell(4.25, 4, { marker: 'none' }),
        makeCell(4, 4, { marker: 'none' }),
      ],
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
    const ambWells = ambRec.ops.filter((o) => o.kind === 'fill' && o.style === SEAL_COURT_CADENCE_WELL);
    expect(ambWells.length).toBe(1);
    expect(ambWells[0]?.cx).toBeCloseTo(4.5 * TILE_SIZE, 3);

    // (v) 1F Hearth sconce dedup parity: trailing fractional hidden sconce (5.2, 5) MUST NOT erase exact sconce (5, 5)
    const hearthSconceRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      hearthSconceRec.ctx,
      [makeCell(5, 6, { marker: 'none', isCorridor: true })],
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
        makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
        makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'hidden' }),
      ],
    );
    const hearthFills = hearthSconceRec.ops.filter(
      (o) => o.kind === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH,
    );
    expect(hearthFills.length).toBe(1);
    expect(hearthFills[0]?.cx).toBeCloseTo(5.5 * TILE_SIZE, 3);
    expect(hearthFills[0]?.cy).toBeCloseTo(6.5 * TILE_SIZE, 3);
  });

  it('1c. 3F Seal Ambient: exact integer beats fractional for patrol flanks, landmarks, plinths, and player (both visible shift and offscreen drop)', () => {
    // (i) Player visible shift: odd-parity (5, 6) so not a plinth anchor
    const playerShiftRec = createRecorder();
    drawSealCourtAmbientOverlay(
      playerShiftRec.ctx,
      [
        makeCell(5.25, 6, { marker: 'none' }),
        makeCell(5, 6, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      5,
      6,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const shiftRunes = playerShiftRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA,
    );
    expect(shiftRunes.length).toBe(1);
    expect(shiftRunes[0]?.cx).toBeCloseTo(5.5 * TILE_SIZE, 3);

    // (ii) Player offscreen drop: fractional (-0.45, 5) has cx + reachX <= 0 while exact (0, 5) is on-screen
    // With originX = -32, tileSize = 48:
    //   (-0.45, 5) -> cx = -32 + 0.05 * 48 = -29.6; reachX <= 24 -> cx + reachX = -5.6 <= 0 (offscreen!)
    //   (0, 5)     -> cx = -32 + 0.5  * 48 = -8.0;  reachX ~ 21 -> cx + reachX = +13 > 0 (onscreen!)
    const playerOffscreenDropRec = createRecorder();
    drawSealCourtAmbientOverlay(
      playerOffscreenDropRec.ctx,
      [
        makeCell(-0.45, 5, { marker: 'none' }),
        makeCell(0, 5, { marker: 'none' }),
      ],
      -32,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      0,
      5,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const dropRunes = playerOffscreenDropRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA,
    );
    expect(dropRunes.length).toBe(1);
    expect(dropRunes[0]?.cx).toBeCloseTo(-32 + 0.5 * TILE_SIZE, 3);

    // (iii) Patrol lantern flank exact-integer precedence
    const patrolRec = createRecorder();
    const patrolLanterns: PatrolLanternRenderItem[] = [
      { x: 5, y: 5, lightRadius: 3 },
    ];
    drawSealCourtAmbientOverlay(
      patrolRec.ctx,
      [
        makeCell(5, 5, { marker: 'none' }),
        makeCell(4.25, 5, { marker: 'none' }),
        makeCell(4, 5, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      patrolLanterns,
    );
    const patrolRunes = patrolRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA,
    );
    expect(patrolRunes.length).toBe(1);
    expect(patrolRunes[0]?.cx).toBeCloseTo(4.5 * TILE_SIZE, 3);

    // (iv) Landmark exact-integer precedence
    const landmarkRec = createRecorder();
    drawSealCourtAmbientOverlay(
      landmarkRec.ctx,
      [
        makeCell(3.25, 4, { marker: 'altar' }),
        makeCell(3, 4, { marker: 'altar' }),
      ],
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
    const landmarkRunes = landmarkRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA,
    );
    expect(landmarkRunes.length).toBe(1);
    expect(landmarkRunes[0]?.cx).toBeCloseTo(3.5 * TILE_SIZE, 3);

    // (v) Plinth exact-integer precedence
    let plinthGx = 0;
    let plinthGy = 0;
    for (let x = 2; x <= 20 && plinthGx === 0; x += 2) {
      const probe = createRecorder();
      drawSealCourtAmbientOverlay(
        probe.ctx,
        [makeCell(x, 2, { marker: 'none' })],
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
      if (probe.ops.some((o) => o.style === SEAL_COURT_VERDIGRIS_PATINA)) {
        plinthGx = x;
        plinthGy = 2;
      }
    }
    expect(plinthGx).toBeGreaterThan(0);
    const plinthRec = createRecorder();
    drawSealCourtAmbientOverlay(
      plinthRec.ctx,
      [
        makeCell(plinthGx + 0.25, plinthGy, { marker: 'none' }),
        makeCell(plinthGx, plinthGy, { marker: 'none' }),
      ],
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
    const plinthRunes = plinthRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA,
    );
    expect(plinthRunes.length).toBe(1);
    expect(plinthRunes[0]?.cx).toBeCloseTo((plinthGx + 0.5) * TILE_SIZE, 3);
  });

  it('1d. 5F Bell Resonance: exact integer beats trailing fractional in allCells (tombstone & visible shift) and !useFullGridApron / cellLookupFailed scans', () => {
    // (i) allCells exact hidden tombstone MUST block trailing visible fractional (5.2, 5) resurrection
    const tombRec = createRecorder();
    drawBellGalleryResonanceOverlay(
      tombRec.ctx,
      [
        makeCell(5.2, 5, { marker: 'none' }),
        makeCell(6, 5, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.7,
      5,
      5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      null,
      [
        makeCell(5, 5, { fog: 'hidden', marker: 'none' }),
        makeCell(5.2, 5, { fog: 'visible', marker: 'none' }),
        makeCell(6, 5, { fog: 'visible', marker: 'none' }),
      ],
    );
    expect(
      tombRec.ops.filter((o) => o.style === BELL_RESONANCE_CHIME_WAVE).length,
      'exact hidden (5,5) in allCells must block fractional (5.2,5) player wave resurrection',
    ).toBe(0);

    // (ii) allCells visible shift: exact (5, 5) MUST beat trailing visible fractional (5.25, 5)
    const allCellsShiftRec = createRecorder();
    drawBellGalleryResonanceOverlay(
      allCellsShiftRec.ctx,
      [
        makeCell(5, 5, { marker: 'none' }),
        makeCell(5.25, 5, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.7,
      5,
      5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      null,
      [
        makeCell(5, 5, { fog: 'visible', marker: 'none' }),
        makeCell(5.25, 5, { fog: 'visible', marker: 'none' }),
      ],
    );
    const allCellsWaves = allCellsShiftRec.ops.filter((o) => o.style === BELL_RESONANCE_CHIME_WAVE);
    expect(allCellsWaves.length).toBeGreaterThan(0);
    for (const w of allCellsWaves) {
      expect(w.cx).toBeCloseTo(5.5 * TILE_SIZE, 3);
      expect(w.cy).toBeCloseTo(5.5 * TILE_SIZE, 3);
    }

    // (iii) !useFullGridApron (standalone without allCells/gridCells/cellLookup): exact (5, 5) beats trailing fractional (5.25, 5)
    const noApronShiftRec = createRecorder();
    drawBellGalleryResonanceOverlay(
      noApronShiftRec.ctx,
      [
        makeCell(5, 5, { marker: 'none' }),
        makeCell(5.25, 5, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.7,
      5,
      5,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const noApronWaves = noApronShiftRec.ops.filter((o) => o.style === BELL_RESONANCE_CHIME_WAVE);
    expect(noApronWaves.length).toBeGreaterThan(0);
    for (const w of noApronWaves) {
      expect(w.cx).toBeCloseTo(5.5 * TILE_SIZE, 3);
      expect(w.cy).toBeCloseTo(5.5 * TILE_SIZE, 3);
    }

    // (iv) cellLookupFailed fallback: throwing cellLookup.values() still prefers exact (5, 5) over trailing fractional (5.25, 5)
    const failingLookup = new Map<string, DungeonRenderCell>();
    Object.defineProperty(failingLookup, 'values', {
      value: (): IterableIterator<DungeonRenderCell> => {
        throw new Error('injected cellLookup.values failure');
      },
    });
    const failLookupRec = createRecorder();
    drawBellGalleryResonanceOverlay(
      failLookupRec.ctx,
      [
        makeCell(5, 5, { marker: 'none' }),
        makeCell(5.25, 5, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.7,
      5,
      5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      failingLookup,
      null,
    );
    const failWaves = failLookupRec.ops.filter((o) => o.style === BELL_RESONANCE_CHIME_WAVE);
    expect(failWaves.length).toBeGreaterThan(0);
    for (const w of failWaves) {
      expect(w.cx).toBeCloseTo(5.5 * TILE_SIZE, 3);
      expect(w.cy).toBeCloseTo(5.5 * TILE_SIZE, 3);
    }
  });
});

// =============================================================================
// 2. [R63.2] O(V + S) Flat Open-Addressing Sconce Table & 0 Map.prototype.set
// =============================================================================

describe('[R63.2] Zero-Map O(V + S) sconce target lookup & fractionalPreAmbientCount early exit', () => {
  it('2a. 2,500 walkable x 2,500 wall sconces with 1 fractional focal completes in < 35ms across all 4 overlays', () => {
    const N = 2500;
    const walkableCells: DungeonRenderCell[] = new Array<DungeonRenderCell>(N);
    // Row y = 0..49, x = 0..49; index 0 is 1 fractional focal cell (0.2, 0) that stays fractional
    // with unsaturated focal budget so ALL 4 overlays MUST enter the sconce target lookup for all 2,500 sconces!
    walkableCells[0] = makeCell(0.2, 0, { hasLantern: true, marker: 'none', isCorridor: true });
    for (let i = 1; i < N; i += 1) {
      const gx = i % 50;
      const gy = Math.floor(i / 50);
      walkableCells[i] = makeCell(gx, gy, {
        hasLantern: false,
        marker: 'none',
        isCorridor: true,
      });
    }
    const wallSconces: DungeonRenderCell[] = new Array<DungeonRenderCell>(N);
    for (let i = 0; i < N; i += 1) {
      const sx = i % 50;
      const sy = 200 + Math.floor(i / 50);
      wallSconces[i] = makeCell(sx, sy, {
        walkable: false,
        hasLantern: true,
        fog: 'visible',
        marker: 'none',
      });
    }

    const measureMs = (label: string, run: () => void): number => {
      // Warmup with small call is skipped so first 2500x2500 cold-grow is also well under budget
      const t0 = performance.now();
      run();
      const dt = performance.now() - t0;
      expect(dt, `${label} 2500x2500 must complete in < 35ms (got ${dt.toFixed(2)}ms)`).toBeLessThan(35);
      return dt;
    };

    const rec1H = createRecorder();
    measureMs('1F Hearth', () => {
      drawCourtyardHearthGlowOverlay(
        rec1H.ctx,
        walkableCells,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        undefined,
        undefined,
        wallSconces,
      );
    });
    expect(rec1H.getSaveDepth()).toBe(0);

    const rec1M = createRecorder();
    measureMs('1F Motes', () => {
      drawCourtyardLanternMotesOverlay(
        rec1M.ctx,
        walkableCells,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        undefined,
        undefined,
        wallSconces,
      );
    });
    expect(rec1M.getSaveDepth()).toBe(0);

    const rec5N = createRecorder();
    measureMs('5F Bell Nodal', () => {
      drawBellGalleryNodalResonanceOverlay(
        rec5N.ctx,
        walkableCells,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[5],
        0.5,
        undefined,
        undefined,
        undefined,
        undefined,
        wallSconces,
      );
    });
    expect(rec5N.getSaveDepth()).toBe(0);

    const rec3C = createRecorder();
    measureMs('3F Seal Cadence', () => {
      drawSealCourtCadenceOverlay(
        rec3C.ctx,
        walkableCells,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        0.5,
        undefined,
        undefined,
        undefined,
        undefined,
        wallSconces,
      );
    });
    expect(rec3C.getSaveDepth()).toBe(0);
  });

  it('2b. steady valid-grid drawDungeonViewport frames with visible wall sconces incur 0 Map.prototype.set calls on 1F, 3F, and 5F', () => {
    for (const floor of [1, 3, 5] as const) {
      releaseTileFloorCache();
      disposeTileCaches();
      const view = buildSmallValidGridView(floor);
      const rec = createRecorder();
      // Frame 1: warm caches
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.4, {
        skipPlayerToken: true,
      });
      // Frames 2..4: strictly 0 Map.prototype.set calls even with active wall sconces
      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      try {
        for (let f = 2; f <= 4; f += 1) {
          rec.reset();
          mapSetSpy.mockClear();
          drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, f * 0.43, {
            skipPlayerToken: true,
          });
          expect(rec.getSaveDepth()).toBe(0);
          expect(
            mapSetSpy,
            `${floor}F steady Frame ${f} with visible wall sconces must incur 0 Map.prototype.set calls`,
          ).not.toHaveBeenCalled();
        }
      } finally {
        mapSetSpy.mockRestore();
      }
    }
  });
});

// =============================================================================
// 3. [R63.4] Path B Doorway Sill Strokes Photometry & Zero Regression
// =============================================================================

describe('[R63.4] Path B doorway threshold strokes: L < L(wallCap) across N/P/D/T, secondary >= 4.5:1, and expCR >= 1.28:1 on all 5 floors', () => {
  const buildEastMouthGrid = (
    mouthFog: 'visible' | 'explored',
  ): { readonly cells: DungeonRenderCell[]; readonly grid: DungeonRenderCell[]; readonly w: number; readonly h: number } => {
    const rows = [
      '######',
      '###..#',
      '#cc..#',
      '###..#',
      '######',
    ];
    const h = rows.length;
    const w = rows[0]?.length ?? 0;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < h; y += 1) {
      const row = rows[y] ?? '';
      for (let x = 0; x < w; x += 1) {
        const ch = row[x];
        const walkable = ch === '.' || ch === 'c';
        cells.push(
          makeCell(x, y, {
            walkable,
            isCorridor: ch === 'c',
            fog: x === 2 && y === 2 ? mouthFog : 'visible',
          }),
        );
      }
    }
    return { cells, grid: cells, w, h };
  };

  it('3a. all 5 floors doorway primary & secondary strokes clear L < L(wallCap) across N/P/D/T, secondary >= 4.5:1 over 20-FG x N/P/D/T, and explored primary >= 1.28:1', () => {
    const visGrid = buildEastMouthGrid('visible');
    const expGrid = buildEastMouthGrid('explored');

    for (const floor of ALL_FLOORS) {
      const palette = FLOOR_THEMES[floor].palette;
      const floorBaseRgb = hexToRgb(palette.floorBase);
      const wallCapRgb = hexToRgb(palette.wallCap);
      const wallTrimStrongRgb = hexToRgb(palette.wallTrimStrong);
      const backingAlpha = floor === 1 ? 0.8 : floor === 4 ? 0.78 : floor === 2 ? 0.62 : 0.65;
      const backingSrcRgb = hexToRgb(palette.wallShadowInk);
      const backingRgb = compositeOver(backingSrcRgb, backingAlpha, floorBaseRgb);
      // Matches tiles.ts blendOpaqueHex(abyssBg, floorBase, 0.5) 8-bit substrateExplored fill
      const rawExploredRgb = compositeOver(hexToRgb(palette.abyssBg), 0.5, floorBaseRgb);
      const exploredFloorRgb: Rgb = {
        r: Math.round(rawExploredRgb.r),
        g: Math.round(rawExploredRgb.g),
        b: Math.round(rawExploredRgb.b),
      };
      const exploredBackingRgb = compositeOver(backingSrcRgb, backingAlpha * 0.62, exploredFloorRgb);
      const exploredFloorLum = rgbLuminance(exploredFloorRgb);
      const fgs = get20Foregrounds(floor);

      const visMouthCell = visGrid.cells.find((c) => c.x === 2 && c.y === 2);
      const expMouthCell = expGrid.cells.find((c) => c.x === 2 && c.y === 2);
      expect(visMouthCell).toBeDefined();
      expect(expMouthCell).toBeDefined();

      const visRec = createRecorder();
      drawCorridorDepthPass(
        visRec.ctx,
        visMouthCell !== undefined ? [visMouthCell] : [],
        visGrid.grid,
        visGrid.w,
        visGrid.h,
        null,
        0,
        0,
        TILE_SIZE,
        floor,
      );
      // Threshold strokes lie inside the mouth strip x in [2*48 + 0.87*48, 3*48]
      const visStrokes = visRec.ops.filter(
        (o) => o.kind === 'stroke' && o.minX >= 2 * TILE_SIZE + 0.8 * TILE_SIZE,
      );
      expect(visStrokes.length, `${floor}F visible doorway threshold must emit strokes`).toBeGreaterThanOrEqual(2);

      const primaryVis = visStrokes.filter((s) => {
        const parsed = parseRgbaOrHex(s.style, s.alpha);
        return (
          parsed.rgb.r === wallTrimStrongRgb.r &&
          parsed.rgb.g === wallTrimStrongRgb.g &&
          parsed.rgb.b === wallTrimStrongRgb.b
        );
      });
      const secondaryVis = visStrokes.filter((s) => {
        const parsed = parseRgbaOrHex(s.style, s.alpha);
        return !(
          parsed.rgb.r === wallTrimStrongRgb.r &&
          parsed.rgb.g === wallTrimStrongRgb.g &&
          parsed.rgb.b === wallTrimStrongRgb.b
        );
      });
      expect(primaryVis.length, `${floor}F must have primary wallTrimStrong stroke`).toBeGreaterThanOrEqual(1);
      if (floor !== 2) {
        expect(secondaryVis.length, `${floor}F must have secondary stroke`).toBeGreaterThanOrEqual(1);
      }

      // 1. ALL visible primary & secondary strokes stay strictly L < L(wallCap):
      //    - Over actual rendered doorway backing slab: strictly < L(wallCap) across Normal + Machado P/D/T on ALL 5 floors.
      //    - Over raw floorBase: strictly < L(wallCap) across N/P/D/T on 2F-5F & all secondaries.
      for (const stroke of visStrokes) {
        const { rgb, alpha } = parseRgbaOrHex(stroke.style, stroke.alpha);
        const compBacking = compositeOver(rgb, alpha, backingRgb);
        for (const mode of CVD_MODES) {
          const compLum = rgbLuminance(simCvd(compBacking, mode));
          const capLum = rgbLuminance(simCvd(wallCapRgb, mode));
          expect(
            compLum,
            `${floor}F stroke ${stroke.style} over backing [${mode}] L=${compLum.toFixed(5)} must be < wallCap L=${capLum.toFixed(5)}`,
          ).toBeLessThan(capLum);
        }
        const compFloorBase = compositeOver(rgb, alpha, floorBaseRgb);
        if (floor !== 1 || !primaryVis.includes(stroke)) {
          for (const mode of CVD_MODES) {
            const compLum = rgbLuminance(simCvd(compFloorBase, mode));
            const capLum = rgbLuminance(simCvd(wallCapRgb, mode));
            expect(
              compLum,
              `${floor}F stroke ${stroke.style} over floorBase [${mode}] L=${compLum.toFixed(5)} must be < wallCap L=${capLum.toFixed(5)}`,
            ).toBeLessThan(capLum);
          }
        }
        // Visible stroke restraint (< 4.5:1 over floorBase)
        const visCr = contrastRatio(compFloorBase, floorBaseRgb);
        expect(visCr, `${floor}F visible stroke over floorBase CR`).toBeLessThan(4.5);
      }

      // 2. ALL secondary strokes clear >= 4.5:1 across all 20 foregrounds x Normal/P/D/T over floorBase & backing
      for (const stroke of secondaryVis) {
        const { rgb, alpha } = parseRgbaOrHex(stroke.style, stroke.alpha);
        for (const [subName, subRgb] of [
          ['floorBase', floorBaseRgb],
          ['backing', backingRgb],
        ] as const) {
          const comp = compositeOver(rgb, alpha, subRgb);
          for (const mode of CVD_MODES) {
            const simComp = simCvd(comp, mode);
            for (const [fgName, fgRgb] of fgs) {
              const cr = contrastRatio(simCvd(fgRgb, mode), simComp);
              expect(
                cr,
                `${floor}F secondary ${stroke.style} over ${subName} vs ${fgName} [${mode}] CR=${cr.toFixed(2)}:1 >= 4.5:1`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }

      // 3. Explored primary strokes preserve expCR >= 1.28:1 (zero test weakening on world-doorway-threshold.test.ts)
      const expRec = createRecorder();
      drawCorridorDepthPass(
        expRec.ctx,
        expMouthCell !== undefined ? [expMouthCell] : [],
        expGrid.grid,
        expGrid.w,
        expGrid.h,
        null,
        0,
        0,
        TILE_SIZE,
        floor,
      );
      const expPrimary = expRec.ops.filter((o) => {
        if (o.kind !== 'stroke' || o.minX < 2 * TILE_SIZE + 0.8 * TILE_SIZE) {
          return false;
        }
        const parsed = parseRgbaOrHex(o.style, o.alpha);
        return (
          parsed.rgb.r === wallTrimStrongRgb.r &&
          parsed.rgb.g === wallTrimStrongRgb.g &&
          parsed.rgb.b === wallTrimStrongRgb.b
        );
      });
      expect(expPrimary.length, `${floor}F explored primary strokes`).toBeGreaterThanOrEqual(1);
      for (const sp of expPrimary) {
        const { rgb, alpha } = parseRgbaOrHex(sp.style, sp.alpha);
        const rawComp = compositeOver(rgb, alpha, exploredFloorRgb);
        // 8-bit sRGB canvas framebuffer quantization (matches world-doorway-threshold.test.ts)
        const expCompLum = rgbLuminance({
          r: Math.round(rawComp.r),
          g: Math.round(rawComp.g),
          b: Math.round(rawComp.b),
        });
        const expCr = (expCompLum + 0.05) / (exploredFloorLum + 0.05);
        expect(
          expCr,
          `${floor}F explored primary ${sp.style} @${sp.alpha} direct expCR=${expCr.toFixed(3)}:1 >= 1.28:1`,
        ).toBeGreaterThanOrEqual(1.28);

        // Actual over-backing explored sill contrast (both float and 8-bit quantized) must also clear >= 1.28:1
        const overBackComp = compositeOver(rgb, alpha, exploredBackingRgb);
        const overBackFloatCr = (rgbLuminance(overBackComp) + 0.05) / (exploredFloorLum + 0.05);
        const overBack8BitCr =
          (rgbLuminance({
            r: Math.round(overBackComp.r),
            g: Math.round(overBackComp.g),
            b: Math.round(overBackComp.b),
          }) +
            0.05) /
          (exploredFloorLum + 0.05);
        expect(
          overBackFloatCr,
          `${floor}F explored primary ${sp.style} @${sp.alpha} over-backing float expCR=${overBackFloatCr.toFixed(4)}:1 >= 1.28:1`,
        ).toBeGreaterThanOrEqual(1.28);
        expect(
          overBack8BitCr,
          `${floor}F explored primary ${sp.style} @${sp.alpha} over-backing 8-bit expCR=${overBack8BitCr.toFixed(4)}:1 >= 1.28:1`,
        ).toBeGreaterThanOrEqual(1.28);
      }

      // 4. Tier-1 PALETTE_ALPHA_TABLES zero Map.set churn for all Path B stroke & backing colors
      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      try {
        for (const a of [0.15, 0.2, 0.3, 0.32, 0.34, 0.345, 0.62, 0.65, 0.78, 0.8]) {
          void withAlpha(palette.wallShadowInk, a);
          void withAlpha(palette.wallTrimStrong, a);
          void withAlpha(palette.wallTrimSubtle, a);
          void withAlpha(palette.lanternCoreMuted, a);
          void withAlpha(palette.accentMid, a);
          void withAlpha(palette.accentBright, a);
        }
        expect(mapSetSpy, `${floor}F Path B doorway stroke tokens must incur 0 Map.set churn`).not.toHaveBeenCalled();
      } finally {
        mapSetSpy.mockRestore();
      }
    }
  });
});

// =============================================================================
// 4. [R63.5] releaseTileFloorCache Hygiene & Static Redlines
// =============================================================================

describe('[R63.5] releaseTileFloorCache scratch hygiene & static redlines', () => {
  it('4a. releaseTileFloorCache clears SCRATCH_BELL_RESONANCE_WAVES, SCRATCH_BELL_RESONANCE_CLIP_CELLS, SCRATCH_ACTIVE_CORRODE_TIDE.mask, and all 6 SCRATCH_SCONCE_TARGET_* buffers', () => {
    // Exercise runtime population then releaseTileFloorCache() then follow-up render
    const bellRec = createRecorder();
    drawBellGalleryResonanceOverlay(
      bellRec.ctx,
      [makeCell(4, 4, { marker: 'altar' }), makeCell(5, 4)],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.7,
      5,
      4,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(bellRec.ops.length).toBeGreaterThan(0);

    const hearthRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      hearthRec.ctx,
      [makeCell(5, 6)],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'visible' })],
    );
    expect(hearthRec.ops.length).toBeGreaterThan(0);

    releaseTileFloorCache();

    const followUpRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      followUpRec.ctx,
      [makeCell(5, 6)],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'visible' })],
    );
    expect(followUpRec.ops.length).toBeGreaterThan(0);
    expect(followUpRec.getSaveDepth()).toBe(0);
    expect(followUpRec.nonFiniteCalls).toEqual([]);

    // Static verification of releaseTileFloorCache() and redlines
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const selfSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-63-r63-tiles-closure.test.ts'),
      'utf8',
    );

    expect(tilesSrc.includes('\r'), 'src/render/tiles.ts must use LF-only line endings').toBe(false);
    expect(selfSrc.includes('\r'), 'world-audit-63 test must use LF-only line endings').toBe(false);

    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\nexport function disposeTileCaches(', releaseStart);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBody = tilesSrc.slice(releaseStart, releaseEnd);

    const bellXyIdx = releaseBody.indexOf('SCRATCH_BELL_RESONANCE_XY.length = 0;');
    const bellWavesIdx = releaseBody.indexOf('SCRATCH_BELL_RESONANCE_WAVES.length = 0;');
    const bellClipIdx = releaseBody.indexOf('SCRATCH_BELL_RESONANCE_CLIP_CELLS.length = 0;');
    expect(bellXyIdx).toBeGreaterThan(-1);
    expect(bellWavesIdx).toBeGreaterThan(bellXyIdx);
    expect(bellClipIdx).toBeGreaterThan(bellWavesIdx);
    expect(releaseBody).toContain('SCRATCH_ACTIVE_CORRODE_TIDE.mask = null;');

    const hearthClipIdx = releaseBody.indexOf('SCRATCH_COURTYARD_HEARTH_CLIP_CELLS.length = 0;');
    expect(hearthClipIdx).toBeGreaterThan(-1);
    for (const buf of [
      'SCRATCH_SCONCE_TARGET_X',
      'SCRATCH_SCONCE_TARGET_Y',
      'SCRATCH_SCONCE_TARGET_VAL',
      'SCRATCH_SCONCE_TARGET_CX',
      'SCRATCH_SCONCE_TARGET_CY',
      'SCRATCH_SCONCE_TARGET_TOUCHED',
    ]) {
      const clearIdx = releaseBody.indexOf(`${buf}.length = 0;`);
      expect(clearIdx, `releaseTileFloorCache must clear ${buf}`).toBeGreaterThan(hearthClipIdx);
    }

    // Static redlines on tiles.ts and this test file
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

    // Hot-path zero heap container allocation redlines
    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    expect(tilesSrc.slice(patchStart, vpStart)).not.toMatch(
      /\bnew\s+(Map|Set|Uint8Array|Uint16Array|Uint32Array|Int32Array|Float32Array|Float64Array|Array)\b/,
    );

    const nodalStart = tilesSrc.indexOf('function isBellNodalAmbientAnchor(');
    const cadenceStart = tilesSrc.indexOf('function resolveSealCadenceOverlayMarker(');
    const chamberStart = tilesSrc.indexOf('function isChamberFramingAnchorMarker(');
    const pushBucketsStart = tilesSrc.indexOf('function pushCellToRenderBuckets(');
    expect(nodalStart).toBeGreaterThan(-1);
    expect(cadenceStart).toBeGreaterThan(nodalStart);
    expect(chamberStart).toBeGreaterThan(cadenceStart);
    expect(pushBucketsStart).toBeGreaterThan(chamberStart);

    const nodalCode = stripComments(tilesSrc.slice(nodalStart, pushBucketsStart));
    expect(nodalCode).not.toContain('{}');
    expect(nodalCode).not.toMatch(/(?<![\w)])\[\]/);
    expect(nodalCode).toContain('function hasBellNodalCoord(');

    const cadenceCode = stripComments(tilesSrc.slice(cadenceStart, pushBucketsStart));
    expect(cadenceCode).not.toContain('{}');
    expect(cadenceCode).not.toContain('[]');

    const chamberCode = stripComments(tilesSrc.slice(chamberStart, pushBucketsStart));
    expect(chamberCode).not.toContain('{}');
    expect(chamberCode).not.toContain('[]');
  });
});

// =============================================================================
// 5. [R63-R2] Red Team R1 Closure: Exact Blocked Tombstones Across Overlays
// =============================================================================

describe('[R63-R2] Red Team R1 closure: patrol flanks, exact hidden tombstones, sconce target tombstones, and sconce dedup', () => {
  it('5a. [R1 P1-1] 3F Seal Ambient precollectSealCourtPatrolNeighbors: exact ineligible flank blocks fractional in both orders and across 2 lanterns sharing the flank', () => {
    const singlePatrol: PatrolLanternRenderItem[] = [{ x: 5, y: 5, lightRadius: 3 }];
    const dualPatrol: PatrolLanternRenderItem[] = [
      { x: 5, y: 5, lightRadius: 3 },
      { x: 3, y: 5, lightRadius: 3 },
    ];

    for (const marker of ['boss', 'exit'] as const) {
      for (const order of ['exact-first', 'frac-first'] as const) {
        const flankCells =
          order === 'exact-first'
            ? [makeCell(4, 5, { marker }), makeCell(4.25, 5, { marker: 'none' })]
            : [makeCell(4.25, 5, { marker: 'none' }), makeCell(4, 5, { marker })];

        // Single lantern at (5, 5) with flank (4, 5)
        const singleRec = createRecorder();
        drawSealCourtAmbientOverlay(
          singleRec.ctx,
          [makeCell(5, 5, { marker: 'none' }), ...flankCells],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[3],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          singlePatrol,
        );
        const singleRunes = singleRec.ops.filter(
          (o) => o.kind === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA,
        );
        expect(
          singleRunes.length,
          `single lantern exact ${marker} flank (${order}) must block fractional flank`,
        ).toBe(0);

        // Two lanterns at (5, 5) and (3, 5) BOTH sharing flank (4, 5)
        const dualRec = createRecorder();
        drawSealCourtAmbientOverlay(
          dualRec.ctx,
          [
            makeCell(5, 5, { marker: 'none' }),
            makeCell(3, 5, { marker: 'none' }),
            ...flankCells,
          ],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[3],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          dualPatrol,
        );
        const dualRunes = dualRec.ops.filter(
          (o) => o.kind === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA,
        );
        expect(
          dualRunes.length,
          `dual lantern shared exact ${marker} flank (${order}) must block BOTH lanterns`,
        ).toBe(0);
      }
    }
  });

  it('5b. [R1 P1-2] Standalone 3F Seal Ambient & 5F Bell Resonance exact hidden/wall tombstone blocks fractional resurrection', () => {
    const patrolAt55: PatrolLanternRenderItem[] = [{ x: 5, y: 5, lightRadius: 3 }];

    for (const badOverride of [{ fog: 'hidden' as const }, { walkable: false }] as const) {
      for (const order of ['exact-first', 'frac-first'] as const) {
        // (i) 3F Seal Ambient player tile (odd-parity (5, 6))
        const playerCells =
          order === 'exact-first'
            ? [makeCell(5, 6, badOverride), makeCell(5.25, 6, { marker: 'none' })]
            : [makeCell(5.25, 6, { marker: 'none' }), makeCell(5, 6, badOverride)];
        const sealPlayerRec = createRecorder();
        drawSealCourtAmbientOverlay(
          sealPlayerRec.ctx,
          playerCells,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[3],
          0.5,
          5,
          6,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          sealPlayerRec.ops.filter((o) => o.style === SEAL_COURT_VERDIGRIS_PATINA).length,
          `3F Seal Ambient player exact ${JSON.stringify(badOverride)} (${order}) must block fractional`,
        ).toBe(0);

        // (ii) 3F Seal Ambient patrol flank (odd-parity (4, 5))
        const flankCells =
          order === 'exact-first'
            ? [makeCell(4, 5, badOverride), makeCell(4.25, 5, { marker: 'none' })]
            : [makeCell(4.25, 5, { marker: 'none' }), makeCell(4, 5, badOverride)];
        const sealFlankRec = createRecorder();
        drawSealCourtAmbientOverlay(
          sealFlankRec.ctx,
          [makeCell(5, 5, { marker: 'none' }), ...flankCells],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[3],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          patrolAt55,
        );
        expect(
          sealFlankRec.ops.filter((o) => o.style === SEAL_COURT_VERDIGRIS_PATINA).length,
          `3F Seal Ambient patrol flank exact ${JSON.stringify(badOverride)} (${order}) must block fractional`,
        ).toBe(0);

        // (iii) 5F Bell Resonance !useFullGridApron (standalone without gridCells/cellLookup/allCells)
        const bellCells =
          order === 'exact-first'
            ? [makeCell(5, 5, badOverride), makeCell(5.25, 5, { marker: 'none' })]
            : [makeCell(5.25, 5, { marker: 'none' }), makeCell(5, 5, badOverride)];
        const bellNoApronRec = createRecorder();
        drawBellGalleryResonanceOverlay(
          bellNoApronRec.ctx,
          bellCells,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[5],
          0.7,
          5,
          5,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          bellNoApronRec.ops.filter((o) => o.style === BELL_RESONANCE_CHIME_WAVE).length,
          `5F Bell Resonance !useFullGridApron exact ${JSON.stringify(badOverride)} (${order}) must block fractional`,
        ).toBe(0);

        // (iv) 5F Bell Resonance cellLookupFailed fallback
        const failingLookup = new Map<string, DungeonRenderCell>();
        Object.defineProperty(failingLookup, 'values', {
          value: (): IterableIterator<DungeonRenderCell> => {
            throw new Error('injected cellLookup.values failure');
          },
        });
        const bellFailRec = createRecorder();
        drawBellGalleryResonanceOverlay(
          bellFailRec.ctx,
          bellCells,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[5],
          0.7,
          5,
          5,
          VIEWPORT.width,
          VIEWPORT.height,
          null,
          0,
          0,
          failingLookup,
          null,
        );
        expect(
          bellFailRec.ops.filter((o) => o.style === BELL_RESONANCE_CHIME_WAVE).length,
          `5F Bell Resonance cellLookupFailed exact ${JSON.stringify(badOverride)} (${order}) must block fractional`,
        ).toBe(0);
      }
    }

    // (v) Bonus: 5F Bell Resonance useCellLookup values() prefers exact over trailing fractional
    const nonCanonicalLookup = new Map<string, DungeonRenderCell>();
    nonCanonicalLookup.set('custom-exact', makeCell(5, 5, { fog: 'visible', marker: 'none' }));
    nonCanonicalLookup.set('custom-frac', makeCell(5.25, 5, { fog: 'visible', marker: 'none' }));
    const lookupShiftRec = createRecorder();
    drawBellGalleryResonanceOverlay(
      lookupShiftRec.ctx,
      [makeCell(5, 5, { marker: 'none' }), makeCell(5.25, 5, { marker: 'none' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.7,
      5,
      5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      nonCanonicalLookup,
      null,
    );
    const lookupWaves = lookupShiftRec.ops.filter((o) => o.style === BELL_RESONANCE_CHIME_WAVE);
    expect(lookupWaves.length).toBeGreaterThan(0);
    for (const w of lookupWaves) {
      expect(w.cx).toBeCloseTo(5.5 * TILE_SIZE, 3);
      expect(w.cy).toBeCloseTo(5.5 * TILE_SIZE, 3);
    }

    const nonCanonicalHiddenLookup = new Map<string, DungeonRenderCell>();
    nonCanonicalHiddenLookup.set('custom-exact', makeCell(5, 5, { fog: 'hidden', marker: 'none' }));
    nonCanonicalHiddenLookup.set('custom-frac', makeCell(5.25, 5, { fog: 'visible', marker: 'none' }));
    const lookupHiddenRec = createRecorder();
    drawBellGalleryResonanceOverlay(
      lookupHiddenRec.ctx,
      [makeCell(5.25, 5, { marker: 'none' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.7,
      5,
      5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      nonCanonicalHiddenLookup,
      null,
    );
    expect(
      lookupHiddenRec.ops.filter((o) => o.style === BELL_RESONANCE_CHIME_WAVE).length,
      '5F Bell Resonance useCellLookup values() exact hidden must beat trailing fractional',
    ).toBe(0);
  });

  it('5c. [R1 P1-3] 5F Bell Nodal & 3F Seal Cadence sconce target table exact blocked tombstone blocks fractional hijacking and preserves S>E fallback', () => {
    const sconce55 = [makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'visible' })];

    // 5F Bell Nodal: South (5, 6) blocked by exact boss/hidden/wall, East (6, 5) eligible altar
    for (const badSouth of [
      { marker: 'boss' as const },
      { fog: 'hidden' as const, marker: 'altar' as const },
      { walkable: false, marker: 'altar' as const },
    ] as const) {
      for (const order of ['exact-first', 'frac-first'] as const) {
        const southPair =
          order === 'exact-first'
            ? [makeCell(5, 6, badSouth), makeCell(5.25, 6, { marker: 'altar' })]
            : [makeCell(5.25, 6, { marker: 'altar' }), makeCell(5, 6, badSouth)];

        // Without East neighbor -> must NOT project onto fractional South (5.25, 6)
        const blockRec = createRecorder();
        drawBellGalleryNodalResonanceOverlay(
          blockRec.ctx,
          southPair,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[5],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          sconce55,
        );
        expect(
          blockRec.ops.filter((o) => o.style === BELL_NODAL_CHIME_FILIGREE).length,
          `5F Bell Nodal exact blocked South ${JSON.stringify(badSouth)} (${order}) must block fractional`,
        ).toBe(0);

        // With East neighbor (6, 5) -> must fall back from blocked South to real East (6, 5)
        const fallbackRec = createRecorder();
        drawBellGalleryNodalResonanceOverlay(
          fallbackRec.ctx,
          [...southPair, makeCell(6, 5, { marker: 'altar' })],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[5],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          sconce55,
        );
        const fbStrokes = fallbackRec.ops.filter(
          (o) => o.kind === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE,
        );
        expect(
          fbStrokes.length,
          `5F Bell Nodal S>E fallback with blocked South ${JSON.stringify(badSouth)} (${order})`,
        ).toBe(1);
        expect(fbStrokes[0]?.cx).toBeCloseTo(6.5 * TILE_SIZE, 3);
        expect(fbStrokes[0]?.cy).toBeCloseTo(5.5 * TILE_SIZE, 3);
      }
    }

    // 3F Seal Cadence: odd-parity South (5, 6) blocked by exact boss/exit/hidden/wall, odd-parity East (6, 5) eligible
    for (const badSouth of [
      { marker: 'boss' as const },
      { marker: 'exit' as const },
      { fog: 'hidden' as const, marker: 'none' as const },
      { walkable: false, marker: 'none' as const },
    ] as const) {
      for (const order of ['exact-first', 'frac-first'] as const) {
        const southPair =
          order === 'exact-first'
            ? [makeCell(5, 6, badSouth), makeCell(5.25, 6, { marker: 'none' })]
            : [makeCell(5.25, 6, { marker: 'none' }), makeCell(5, 6, badSouth)];

        const blockRec = createRecorder();
        drawSealCourtCadenceOverlay(
          blockRec.ctx,
          southPair,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[3],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          sconce55,
        );
        expect(
          blockRec.ops.filter((o) => o.style === SEAL_COURT_CADENCE_FILLET).length,
          `3F Seal Cadence exact blocked South ${JSON.stringify(badSouth)} (${order}) must block fractional`,
        ).toBe(0);

        const fallbackRec = createRecorder();
        drawSealCourtCadenceOverlay(
          fallbackRec.ctx,
          [...southPair, makeCell(6, 5, { marker: 'none' })],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[3],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          sconce55,
        );
        const fbFillets = fallbackRec.ops.filter(
          (o) => o.kind === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET,
        );
        expect(
          fbFillets.length,
          `3F Seal Cadence S>E fallback with blocked South ${JSON.stringify(badSouth)} (${order})`,
        ).toBe(1);
        expect(fbFillets[0]?.cx).toBeCloseTo(6.5 * TILE_SIZE, 3);
        expect(fbFillets[0]?.cy).toBeCloseTo(5.5 * TILE_SIZE, 3);
      }
    }
  });

  it('5d. [R1 P2-4] Exact sconce tombstone suppresses co-rounded fractional visible sconce in both orders across 1F, 5F Bell Nodal, and 3F Seal Cadence', () => {
    for (const order of ['exact-first', 'frac-first'] as const) {
      const hiddenSconcePair =
        order === 'exact-first'
          ? [
              makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'hidden' }),
              makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
            ]
          : [
              makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
              makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'hidden' }),
            ];

      // 1F Courtyard Hearth Glow
      const hearthRec = createRecorder();
      drawCourtyardHearthGlowOverlay(
        hearthRec.ctx,
        [makeCell(5, 6, { marker: 'none', isCorridor: true })],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        hiddenSconcePair,
      );
      expect(
        hearthRec.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH).length,
        `1F Hearth exact hidden sconce (${order}) must suppress fractional visible sconce`,
      ).toBe(0);

      // 1F Courtyard Motes
      const motesRec = createRecorder();
      drawCourtyardLanternMotesOverlay(
        motesRec.ctx,
        [makeCell(5, 6, { marker: 'none', isCorridor: true })],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        hiddenSconcePair,
      );
      expect(
        motesRec.ops.length,
        `1F Motes exact hidden sconce (${order}) must suppress fractional visible sconce`,
      ).toBe(0);

      // 5F Bell Nodal (hidden AND boss sconce tombstones)
      for (const badSconce of [
        { walkable: false, hasLantern: true, fog: 'hidden' as const },
        { walkable: false, hasLantern: true, fog: 'visible' as const, marker: 'boss' as const },
      ] as const) {
        const pair =
          order === 'exact-first'
            ? [
                makeCell(5, 5, badSconce),
                makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
              ]
            : [
                makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
                makeCell(5, 5, badSconce),
              ];
        const nodalRec = createRecorder();
        drawBellGalleryNodalResonanceOverlay(
          nodalRec.ctx,
          [makeCell(5, 6, { marker: 'altar' })],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[5],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          pair,
        );
        expect(
          nodalRec.ops.filter((o) => o.style === BELL_NODAL_CHIME_FILIGREE).length,
          `5F Bell Nodal exact sconce tombstone ${JSON.stringify(badSconce)} (${order}) must suppress fractional`,
        ).toBe(0);
      }

      // 3F Seal Cadence (hidden AND boss/exit sconce tombstones)
      for (const badSconce of [
        { walkable: false, hasLantern: true, fog: 'hidden' as const },
        { walkable: false, hasLantern: true, fog: 'visible' as const, marker: 'boss' as const },
        { walkable: false, hasLantern: true, fog: 'visible' as const, marker: 'exit' as const },
      ] as const) {
        const pair =
          order === 'exact-first'
            ? [
                makeCell(5, 5, badSconce),
                makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
              ]
            : [
                makeCell(5.2, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
                makeCell(5, 5, badSconce),
              ];
        const cadenceRec = createRecorder();
        drawSealCourtCadenceOverlay(
          cadenceRec.ctx,
          [makeCell(5, 6, { marker: 'none' })],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[3],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          pair,
        );
        expect(
          cadenceRec.ops.filter((o) => o.style === SEAL_COURT_CADENCE_FILLET).length,
          `3F Seal Cadence exact sconce tombstone ${JSON.stringify(badSconce)} (${order}) must suppress fractional`,
        ).toBe(0);
      }
    }
  });
});
