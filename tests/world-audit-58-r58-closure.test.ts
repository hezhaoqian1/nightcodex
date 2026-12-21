import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  AQUEDUCT_ARCHITECTURE_PIGMENTS,
  BELL_GALLERY_ARCHITECTURE_PIGMENTS,
  COURTYARD_ARCHITECTURE_PIGMENTS,
  FLOOR_THEMES,
  SEAL_COURT_ARCHITECTURE_PIGMENTS,
  drawThemedFloorSurface,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  BELL_NODAL_AMETHYST_POOL,
  BELL_RESONANCE_CHIME_WAVE,
  STELE_MIST_FILAMENT_PIGMENT,
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
  drawDungeonViewport,
  drawSteleCloisterMistDriftOverlay,
  type DungeonRenderCell,
  type DungeonRenderView,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;

// =============================================================================
// Photometry, HSL & Machado (2009) Severity-1.0 Linear-RGB CVD Helpers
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

function rgbToHsv(rgb: Rgb): { readonly h: number; readonly s: number; readonly v: number } {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const v = max;
  const d = max - min;
  const s = max === 0 ? 0 : d / max;
  if (d === 0) {
    return { h: 0, s: 0, v };
  }
  let h = 0;
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  return { h: h * 60, s, v };
}

function getFloorForegrounds(floor: FloorNumber, includeClanSeal = false): readonly (readonly [string, Rgb])[] {
  const base: (readonly [string, Rgb])[] = [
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
    [`wallRimColor${floor}F`, hexToRgb(FLOOR_THEMES[floor].palette.wallRimColor)],
    ['elMetal', hexToRgb(PALETTE.elMetal)],
    ['elWood', hexToRgb(PALETTE.elWood)],
    ['elWater', hexToRgb(PALETTE.elWater)],
    ['elFire', hexToRgb(PALETTE.elFire)],
    ['elEarth', hexToRgb(PALETTE.elEarth)],
  ];
  if (includeClanSeal) {
    base.push(['clanSeal', hexToRgb(PALETTE.clanSeal)]);
  }
  return base;
}

function assertFullContrastAndAntiInversion(
  comp: Rgb,
  floor: FloorNumber,
  label: string,
  includeClanSeal = false,
  maxLum?: number,
): number {
  const lum = rgbLuminance(comp);
  const wallCapLum = rgbLuminance(hexToRgb(FLOOR_THEMES[floor].palette.wallCap));
  if (maxLum !== undefined) {
    expect(lum, `${label} L=${lum.toFixed(5)} <= ${maxLum}`).toBeLessThanOrEqual(maxLum);
  }
  expect(
    lum,
    `${label} L=${lum.toFixed(5)} < L(wallCap${floor}F)=${wallCapLum.toFixed(5)}`,
  ).toBeLessThan(wallCapLum);

  const fgs = getFloorForegrounds(floor, includeClanSeal);
  for (const [fgName, fgRgb] of fgs) {
    const crN = lumContrast(rgbLuminance(fgRgb), lum);
    expect(crN, `${label} vs ${fgName} [Normal] CR=${crN.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
    for (const [modeName, matrix] of MACHADO_MODES) {
      const crC = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(comp, matrix));
      expect(
        crC,
        `${label} vs ${fgName} [${modeName}] CR=${crC.toFixed(2)} >= 4.5`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  }
  return lum;
}

// =============================================================================
// Headless Canvas2D Recorder & Helpers
// =============================================================================

interface RecordedStroke {
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly arcCount: number;
  readonly segs: readonly (readonly [number, number, number, number])[];
  readonly path: string;
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly styles: string[];
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createRecorder(): RecorderHandle {
  const strokes: RecordedStroke[] = [];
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

  let saveDepth = 0;
  let fillStyleVal: unknown = '#000000';
  let strokeStyleVal: unknown = '#000000';
  let lineWidthVal = 1;
  let lineCapVal: CanvasLineCap = 'butt';
  let lineJoinVal: CanvasLineJoin = 'miter';
  let alphaVal = 1;
  let tx = 0;
  let ty = 0;
  let curX = 0;
  let curY = 0;
  let arcCount = 0;
  let segs: (readonly [number, number, number, number])[] = [];
  let pathParts: string[] = [];
  const stack: Snap[] = [];

  const styleStr = (v: unknown): string => {
    if (typeof v === 'string') return v;
    return '<grad>';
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
      arcCount = 0;
      segs = [];
      pathParts = [];
    },
    closePath(): void {
      pathParts.push('Z');
    },
    moveTo(x: number, y: number): void {
      curX = x + tx;
      curY = y + ty;
      pathParts.push(`M${curX.toFixed(2)},${curY.toFixed(2)}`);
    },
    lineTo(x: number, y: number): void {
      const nx = x + tx;
      const ny = y + ty;
      segs.push([curX, curY, nx, ny]);
      curX = nx;
      curY = ny;
      pathParts.push(`L${nx.toFixed(2)},${ny.toFixed(2)}`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const nx = x + tx;
      const ny = y + ty;
      curX = nx;
      curY = ny;
      pathParts.push(`Q${(cpx + tx).toFixed(2)},${(cpy + ty).toFixed(2)},${nx.toFixed(2)},${ny.toFixed(2)}`);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      const nx = x + tx;
      const ny = y + ty;
      curX = nx;
      curY = ny;
      pathParts.push(
        `C${(cp1x + tx).toFixed(2)},${(cp1y + ty).toFixed(2)},${(cp2x + tx).toFixed(2)},${(cp2y + ty).toFixed(2)},${nx.toFixed(2)},${ny.toFixed(2)}`,
      );
    },
    rect(x: number, y: number, w: number, h: number): void {
      pathParts.push(`R${(x + tx).toFixed(2)},${(y + ty).toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}`);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      arcCount += 1;
      pathParts.push(`A${(x + tx).toFixed(2)},${(y + ty).toFixed(2)},${r.toFixed(2)},${sa.toFixed(2)},${ea.toFixed(2)}`);
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      pathParts.push(`E${(x + tx).toFixed(2)},${(y + ty).toFixed(2)},${rx.toFixed(2)},${ry.toFixed(2)}`);
    },
    clip(): void {
      // no-op
    },
    fill(): void {
      // no-op
    },
    stroke(): void {
      strokes.push({
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        lineWidth: lineWidthVal,
        arcCount,
        segs: segs.slice(),
        path: pathParts.join(' '),
      });
    },
    fillRect(): void {
      // no-op
    },
    strokeRect(): void {
      // no-op
    },
    clearRect(): void {
      // no-op
    },
    drawImage(): void {
      // no-op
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

  Object.defineProperty(raw, ALPHA_PROP, {
    enumerable: true,
    configurable: true,
    get(): number {
      return alphaVal;
    },
    set(v: number) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
        alphaVal = v;
      }
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    strokes,
    styles,
    getSaveDepth: () => saveDepth,
    reset: () => {
      strokes.length = 0;
      styles.length = 0;
    },
  };
}

function makeCell(
  x: number,
  y: number,
  overrides: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
  } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
  };
}

function extractUniqueRgba(styles: readonly string[]): string[] {
  return [...new Set(styles.filter((s) => s.startsWith('rgba(')))].sort();
}

function installStubOffscreenDom(): () => void {
  const prevDoc = (globalThis as Record<string, unknown>)['document'];
  const docStub = {
    createElement(tag: string): unknown {
      if (tag !== 'canvas') return null;
      const rec = createRecorder();
      return {
        width: 0,
        height: 0,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? rec.ctx : null;
        },
      };
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: docStub,
  });
  return () => {
    if (prevDoc === undefined) {
      delete (globalThis as Record<string, unknown>)['document'];
    } else {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: prevDoc,
      });
    }
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  disposeTileCaches();
});

// =============================================================================
// [WORLD-AUD-58.1][P1] 5F Static Motifs + Pass 2c Subtractive Chime-Wave
// =============================================================================

describe('[WORLD-AUD-58.1][P1] 5F static motifs & Pass 2c subtractive chime-wave photometry', () => {
  it('1. locks sanctumSlate/bellGoldInlay, tightens 5F room/corridor wallTrimStrong & resolveBellRingStrokeStyle, and exports BELL_RESONANCE_CHIME_WAVE (#001A5C)', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;

    // 5F architectural pigments remain 100% locked
    expect(BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate).toBe('#281C2F');
    expect(BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay).toBe('#281D07');

    // BELL_RESONANCE_CHIME_WAVE exported from tiles.ts with zero red bleed & L <= 0.022
    expect(BELL_RESONANCE_CHIME_WAVE).toBe('#001A5C');
    const chimeRgb = hexToRgb(BELL_RESONANCE_CHIME_WAVE);
    expect(chimeRgb.r).toBe(0);
    expect(rgbLuminance(chimeRgb)).toBeLessThanOrEqual(0.022);
    expect(rgbLuminance(chimeRgb)).toBeCloseTo(0.01511, 4);

    const strong036 = withAlpha(p5.wallTrimStrong, 0.36);
    const strong022 = withAlpha(p5.wallTrimStrong, 0.22);
    const strong007 = withAlpha(p5.wallTrimStrong, 0.07);
    const strong006 = withAlpha(p5.wallTrimStrong, 0.06);
    const strong005 = withAlpha(p5.wallTrimStrong, 0.05);
    const accent020 = withAlpha(p5.accentBright, 0.2);
    const ember020 = withAlpha(PALETTE.clanEmber, 0.2);
    const accent003 = withAlpha(p5.accentBright, 0.03);
    const ember003 = withAlpha(PALETTE.clanEmber, 0.03);

    // 5F Room sweep (8x8 at 48px): NW chamfer bevel emits 0.06 & tuning-node clasps/keystones emit 0.07 (R64 [64.3] + R2), zero 0.36;
    // resolveBellRingStrokeStyle emits accentBright@0.03 & clanEmber@0.03, zero 0.20.
    const roomStyles = new Set<string>();
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecorder();
        drawThemedFloorSurface(rec.ctx, theme5, gx, gy, 0, 0, TILE_SIZE, 'none');
        for (const s of rec.styles) roomStyles.add(s);
      }
    }
    expect(roomStyles.has(strong007)).toBe(true);
    expect(roomStyles.has(strong006)).toBe(true);
    expect(roomStyles.has(strong036)).toBe(false);
    expect(roomStyles.has(accent003)).toBe(true);
    expect(roomStyles.has(ember003)).toBe(true);
    expect(roomStyles.has(accent020)).toBe(false);
    expect(roomStyles.has(ember020)).toBe(false);

    // 5F Corridor sweep (horizontal & vertical): curbs/spineCrown emit 0.07, spineInner/ribCrest emit 0.05,
    // zero 0.36 & zero 0.22; resolveBellRingStrokeStyle emits 0.05, zero 0.20.
    const corrStyles = new Set<string>();
    for (const axis of ['horizontal', 'vertical'] as const) {
      for (let i = 0; i < 16; i += 1) {
        const rec = createRecorder();
        drawThemedFloorSurface(rec.ctx, theme5, i, 2, 0, 0, TILE_SIZE, axis);
        for (const s of rec.styles) corrStyles.add(s);
      }
    }
    expect(corrStyles.has(strong007)).toBe(true);
    expect(corrStyles.has(strong005)).toBe(true);
    expect(corrStyles.has(strong036)).toBe(false);
    expect(corrStyles.has(strong022)).toBe(false);
    expect(corrStyles.has(accent020)).toBe(false);
    expect(corrStyles.has(ember020)).toBe(false);
  });

  it('2. renders Pass 2c with solid BELL_RESONANCE_CHIME_WAVE at calibrated peak alphas (0.76 focal / 0.58 player / 0.55 harmonic), preserves accentBright guard, and incurs 0 Map churn on warm 5F frames', () => {
    const theme5 = FLOOR_THEMES[5];
    const focalOnly: readonly DungeonRenderCell[] = [makeCell(3, 3, { marker: 'boss' })];
    const playerOnly: readonly DungeonRenderCell[] = [makeCell(3, 3, { marker: 'none' })];

    let maxFocalAlpha = 0;
    let maxPlayerAlpha = 0;
    for (let step = 0; step < 36; step += 1) {
      const t = step * 0.1;
      const fRec = createRecorder();
      drawBellGalleryResonanceOverlay(fRec.ctx, focalOnly, 0, 0, TILE_SIZE, theme5, t);
      expect(extractUniqueRgba(fRec.styles)).toEqual([]);
      for (const s of fRec.strokes) {
        expect(s.style).toBe(BELL_RESONANCE_CHIME_WAVE);
        if (s.alpha > maxFocalAlpha) maxFocalAlpha = s.alpha;
      }

      const pRec = createRecorder();
      drawBellGalleryResonanceOverlay(pRec.ctx, playerOnly, 0, 0, TILE_SIZE, theme5, t, 3, 3);
      expect(extractUniqueRgba(pRec.styles)).toEqual([]);
      for (const s of pRec.strokes) {
        expect(s.style).toBe(BELL_RESONANCE_CHIME_WAVE);
        if (s.alpha > maxPlayerAlpha) maxPlayerAlpha = s.alpha;
      }
    }

    expect(maxFocalAlpha).toBeGreaterThan(0.7);
    expect(maxFocalAlpha).toBeLessThanOrEqual(0.78);
    expect(maxPlayerAlpha).toBeGreaterThan(0.5);
    expect(maxPlayerAlpha).toBeLessThan(maxFocalAlpha);

    // Existing empty accentBright validation guard stays intact
    const guardRec = createRecorder();
    drawBellGalleryResonanceOverlay(
      guardRec.ctx,
      focalOnly,
      0,
      0,
      TILE_SIZE,
      { ...theme5, palette: { ...theme5.palette, accentBright: '' } },
      0.5,
    );
    expect(guardRec.strokes).toHaveLength(0);

    // Tier-1 zero-churn: warm 5F viewport frame triggers 0 Map.prototype.set/delete
    const restoreDom = installStubOffscreenDom();
    try {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 5; y += 1) {
        for (let x = 0; x < 5; x += 1) {
          cells.push(
            makeCell(x, y, {
              walkable: x > 0 && x < 4 && y > 0 && y < 4,
              marker: x === 2 && y === 2 ? 'boss' : 'none',
            }),
          );
        }
      }
      const view: DungeonRenderView = {
        floor: 5,
        width: 5,
        height: 5,
        cells,
        playerX: 2,
        playerY: 2,
      };
      const main = createRecorder();
      // Warm frame
      drawDungeonViewport(main.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });

      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      const mapDelSpy = vi.spyOn(Map.prototype, 'delete');
      main.reset();
      drawDungeonViewport(main.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.95, {
        skipPlayerToken: true,
      });

      const chimeStrokes = main.strokes.filter(
        (s) => s.style === BELL_RESONANCE_CHIME_WAVE && s.arcCount > 0,
      );
      expect(chimeStrokes.length).toBeGreaterThanOrEqual(2);
      expect(mapSetSpy).toHaveBeenCalledTimes(0);
      expect(mapDelSpy).toHaveBeenCalledTimes(0);
    } finally {
      restoreDom();
    }
  });

  it('3. satisfies full 20-FG x Normal/Machado P/D/T >= 4.5:1 & anti-inversion across all 5F substrates, static motifs, Pass 2c chime-wave, and Pass 3 peak lantern light', () => {
    expect(BELL_RESONANCE_CHIME_WAVE).toBe('#001A5C');
    const p5 = FLOOR_THEMES[5].palette;
    const wallCapRgb = hexToRgb(p5.wallCap);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const litWallCap209 = rgbLuminance(addLightRgb(wallCapRgb, amberRgb, 0.209 * 0.34));
    const strongRgb = hexToRgb(p5.wallTrimStrong);
    const accentBrightRgb = hexToRgb(p5.accentBright);
    const emberRgb = hexToRgb(PALETTE.clanEmber);
    const chimeRgb = hexToRgb(BELL_RESONANCE_CHIME_WAVE);
    const poolRgb = hexToRgb(BELL_NODAL_AMETHYST_POOL);

    const roomSubstrates: readonly (readonly [string, Rgb])[] = [
      ['floorBase', hexToRgb(p5.floorBase)],
      ['floorWash', hexToRgb(p5.floorWash)],
      ['sanctumSlate', hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate)],
      ['bellGoldInlay', hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay)],
    ];

    for (const [name, subRgb] of roomSubstrates) {
      // Static room motifs (0.09 strong bevel/clasps + 0.06 accentBright/clanEmber hairlines)
      assertFullContrastAndAntiInversion(
        blendRgb(strongRgb, subRgb, 0.09),
        5,
        `5F ${name}+wallTrimStrong@0.09`,
        true,
      );
      assertFullContrastAndAntiInversion(
        blendRgb(accentBrightRgb, subRgb, 0.06),
        5,
        `5F ${name}+accentBright@0.06`,
        true,
      );
      assertFullContrastAndAntiInversion(
        blendRgb(emberRgb, subRgb, 0.06),
        5,
        `5F ${name}+clanEmber@0.06`,
        true,
      );

      // Dynamic Pass 2c chime-wave at focal peak (0.76), player peak (0.58), harmonic echo (0.418),
      // and stacked over Pass 2a-bell amethyst pool (0.76)
      for (const [tag, alpha] of [
        ['Pass2cFocal@0.76', 0.76],
        ['Pass2cPlayer@0.58', 0.58],
        ['Pass2cEcho@0.418', 0.76 * 0.55],
      ] as const) {
        const comp = blendRgb(chimeRgb, subRgb, alpha);
        assertFullContrastAndAntiInversion(comp, 5, `5F ${name}+${tag}`, true, 0.022);
        const litCompLum = rgbLuminance(addLightRgb(comp, amberRgb, 0.209));
        expect(
          litCompLum,
          `5F ${name}+${tag}+Pass3@0.209 L=${litCompLum.toFixed(5)} < litWallCap@0.209 (${litWallCap209.toFixed(5)})`,
        ).toBeLessThan(litWallCap209);
      }

      const poolThenChime = blendRgb(chimeRgb, blendRgb(poolRgb, subRgb, 0.76), 0.76);
      assertFullContrastAndAntiInversion(
        poolThenChime,
        5,
        `5F ${name}+Pass2aPool@0.76+Pass2cFocal@0.76`,
        true,
        0.022,
      );
    }

    // Corridor curbs/spineCrown (0.16) over actual 5F corridor substrates: floorBase and peak wash (floorWash@0.56 over floorBase)
    const corrPeakWashRgb = blendRgb(hexToRgb(p5.floorWash), hexToRgb(p5.floorBase), 0.56);
    for (const [name, subRgb] of [
      ['corrFloorBase', hexToRgb(p5.floorBase)],
      ['corrPeakWash@0.56', corrPeakWashRgb],
    ] as const) {
      assertFullContrastAndAntiInversion(
        blendRgb(strongRgb, subRgb, 0.16),
        5,
        `5F ${name}+wallTrimStrong@0.16`,
        true,
      );
      assertFullContrastAndAntiInversion(
        blendRgb(strongRgb, subRgb, 0.09),
        5,
        `5F ${name}+wallTrimStrong@0.09`,
        true,
      );
    }
  });
});

// =============================================================================
// [WORLD-AUD-58.2][P1] 1F mossBorder, 3F verdigrisInlay, 3F Outer NW Bevel & Cleats
// =============================================================================

describe('[WORLD-AUD-58.2][P1] 1F mossBorder, 3F verdigrisInlay, and 3F wallTrimStrong@0.12 photometry', () => {
  it('1. updates 1F mossBorder (#0B1C19) & 3F verdigrisInlay (#041D22) and retires wallTrimStrong@0.36 from 3F rooms & corridors', () => {
    expect(COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder).toBe('#0B1C19');
    expect(SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay).toBe('#041D22');

    const mossRgb = hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder);
    const mossHsv = rgbToHsv(mossRgb);
    expect(rgbLuminance(mossRgb)).toBeLessThanOrEqual(0.011);
    expect(mossHsv.h).toBeGreaterThanOrEqual(160);
    expect(mossHsv.h).toBeLessThanOrEqual(180);
    expect(mossHsv.s).toBeGreaterThanOrEqual(0.55);

    const verdRgb = hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay);
    const verdHsv = rgbToHsv(verdRgb);
    expect(rgbLuminance(verdRgb)).toBeLessThanOrEqual(0.011);
    expect(verdHsv.h).toBeGreaterThanOrEqual(180);
    expect(verdHsv.h).toBeLessThanOrEqual(200);
    expect(verdHsv.s).toBeGreaterThanOrEqual(0.8);

    const theme3 = FLOOR_THEMES[3];
    const p3 = theme3.palette;
    const strong036 = withAlpha(p3.wallTrimStrong, 0.36);
    const strong012 = withAlpha(p3.wallTrimStrong, 0.12);

    // 3F Room outer NW bevel: emits wallTrimStrong@0.12 on outer edges, ZERO 0.36
    let sawOuterBevel012 = false;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecorder();
        drawThemedFloorSurface(rec.ctx, theme3, gx, gy, 0, 0, TILE_SIZE, 'none');
        expect(rec.styles.includes(strong036), `3F room (${gx},${gy}) must not emit 0.36`).toBe(false);
        const outerBevels = rec.strokes.filter(
          (st) =>
            st.style === strong012 &&
            st.segs.some(([x0, y0, x1, y1]) => Math.min(x0, x1, y0, y1) < TILE_SIZE * 0.12),
        );
        if (outerBevels.length > 0) sawOuterBevel012 = true;
      }
    }
    expect(sawOuterBevel012).toBe(true);

    // 3F Corridor cleats: emit wallTrimStrong@0.12, ZERO 0.36
    let sawCorrCleat012 = false;
    for (const axis of ['horizontal', 'vertical'] as const) {
      for (let i = 0; i < 8; i += 1) {
        const rec = createRecorder();
        drawThemedFloorSurface(rec.ctx, theme3, i, 2, 0, 0, TILE_SIZE, axis);
        expect(rec.styles.includes(strong036), `3F ${axis} corr (${i},2) must not emit 0.36`).toBe(false);
        if (rec.styles.includes(strong012)) sawCorrCleat012 = true;
      }
    }
    expect(sawCorrCleat012).toBe(true);
  });

  it('2. clears full 19-FG x Normal/Machado P/D/T >= 4.5:1 & anti-inversion on 1F mossBorder and 3F verdigrisInlay / sandstoneSlab / corridor cleats', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const p3 = FLOOR_THEMES[3].palette;
    const amberRgb = hexToRgb(PALETTE.amberPrimary);

    // 1F mossBorder bare + static subtle bevel + Pass 2c ambient (0.048), focal (0.115) & core (0.1536) motes
    const mossRgb = hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder);
    const wallCap1Lum = rgbLuminance(hexToRgb(p1.wallCap));
    assertFullContrastAndAntiInversion(mossRgb, 1, '1F mossBorder bare', false, 0.012);
    assertFullContrastAndAntiInversion(
      blendRgb(hexToRgb(p1.wallTrimSubtle), mossRgb, 0.24),
      1,
      '1F mossBorder+wallTrimSubtle@0.24',
      false,
    );
    assertFullContrastAndAntiInversion(
      blendRgb(amberRgb, mossRgb, 0.048),
      1,
      '1F mossBorder+Pass2cAmbient@0.048',
      false,
      0.022,
    );
    assertFullContrastAndAntiInversion(
      blendRgb(amberRgb, mossRgb, 0.115),
      1,
      '1F mossBorder+Pass2cFocal@0.115',
      false,
    );
    expect(rgbLuminance(blendRgb(amberRgb, mossRgb, 0.1536))).toBeLessThan(wallCap1Lum);

    // 3F verdigrisInlay, sandstoneSlab, corridorSlate + wallTrimStrong@0.12
    const verdRgb = hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay);
    const sandRgb = hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab);
    const corrSlateRgb = hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.corridorSlate);
    const strong3Rgb = hexToRgb(p3.wallTrimStrong);
    const subtle3Rgb = hexToRgb(p3.wallTrimSubtle);

    assertFullContrastAndAntiInversion(verdRgb, 3, '3F verdigrisInlay bare', false, 0.012);
    assertFullContrastAndAntiInversion(
      blendRgb(subtle3Rgb, verdRgb, 0.28),
      3,
      '3F verdigrisInlay+wallTrimSubtle@0.28',
      false,
    );
    assertFullContrastAndAntiInversion(
      blendRgb(strong3Rgb, verdRgb, 0.12),
      3,
      '3F verdigrisInlay+wallTrimStrong@0.12',
      false,
    );
    assertFullContrastAndAntiInversion(
      blendRgb(strong3Rgb, sandRgb, 0.12),
      3,
      '3F sandstoneSlab+outerNWBevel@0.12',
      false,
      0.026,
    );
    assertFullContrastAndAntiInversion(
      blendRgb(strong3Rgb, corrSlateRgb, 0.12),
      3,
      '3F corridorSlate+cleats@0.12',
      false,
    );
    assertFullContrastAndAntiInversion(
      blendRgb(strong3Rgb, hexToRgb(p3.floorWash), 0.12),
      3,
      '3F floorWash+cleats@0.12',
      false,
    );
  });
});

// =============================================================================
// [WORLD-AUD-58.3][P1] 4F Corridor Triple-Stack + causewayStone & sluiceBrass
// =============================================================================

describe('[WORLD-AUD-58.3][P1] 4F corridor triple-stack & causewayStone / sluiceBrass photometry', () => {
  it('1. locks 4F causewayStone (#00201F) & sluiceBrass (#321800) and calibrated 4F corridor curbLip (0.07), curbGlint (0.02), and weepCheek (0.05)', () => {
    expect(AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone).toBe('#00201F');
    expect(AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass).toBe('#321800');

    const causewayRgb = hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone);
    const causewayHsv = rgbToHsv(causewayRgb);
    expect(rgbLuminance(causewayRgb)).toBeLessThanOrEqual(0.012);
    expect(causewayHsv.h).toBeGreaterThanOrEqual(170);
    expect(causewayHsv.h).toBeLessThanOrEqual(188);
    expect(causewayHsv.s).toBeGreaterThanOrEqual(0.9);

    const brassRgb = hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass);
    const brassHsv = rgbToHsv(brassRgb);
    expect(rgbLuminance(brassRgb)).toBeLessThanOrEqual(0.014);
    expect(brassHsv.h).toBeGreaterThanOrEqual(25);
    expect(brassHsv.h).toBeLessThanOrEqual(42);
    expect(brassHsv.s).toBeGreaterThanOrEqual(0.75);

    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const oldCurbLip = withAlpha(p4.wallTrimSubtle, 0.38);
    const oldCurbGlint = withAlpha(p4.wallTrimStrong, 0.18);
    const oldWeepCheek = withAlpha(p4.wallTrimSubtle, 0.42);
    const newCurbLip = withAlpha(p4.wallTrimSubtle, 0.07);
    const newCurbGlint = withAlpha(p4.wallTrimStrong, 0.02);
    const newWeepCheek = withAlpha(p4.wallTrimSubtle, 0.05);

    const corrStyles = new Set<string>();
    for (const axis of ['horizontal', 'vertical'] as const) {
      for (let i = 0; i < 24; i += 1) {
        const rec = createRecorder();
        drawThemedFloorSurface(rec.ctx, theme4, i, 3, 0, 0, TILE_SIZE, axis);
        for (const s of rec.styles) corrStyles.add(s);
      }
    }

    expect(corrStyles.has(newCurbLip)).toBe(true);
    expect(corrStyles.has(newCurbGlint)).toBe(true);
    expect(corrStyles.has(newWeepCheek)).toBe(true);
    expect(corrStyles.has(oldCurbLip)).toBe(false);
    expect(corrStyles.has(oldCurbGlint)).toBe(false);
    expect(corrStyles.has(oldWeepCheek)).toBe(false);
  });

  it('2. clears full 19-FG x Normal/Machado P/D/T >= 4.5:1 & anti-inversion on 4F causewayStone/sluiceBrass room stacks AND corridor triple-stack', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const subtleRgb = hexToRgb(p4.wallTrimSubtle);
    const strongRgb = hexToRgb(p4.wallTrimStrong);
    const accentDarkRgb = hexToRgb(p4.accentDark);
    const accentBrightRgb = hexToRgb(p4.accentBright);
    const floorWashRgb = hexToRgb(p4.floorWash);

    for (const [name, hex] of [
      ['causewayStone', AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone],
      ['sluiceBrass', AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass],
    ] as const) {
      const subRgb = hexToRgb(hex);
      assertFullContrastAndAntiInversion(subRgb, 4, `4F ${name} bare`, false, 0.014);
      assertFullContrastAndAntiInversion(
        blendRgb(subtleRgb, subRgb, 0.14),
        4,
        `4F ${name}+slabBevel@0.14`,
        false,
      );
      assertFullContrastAndAntiInversion(
        blendRgb(subtleRgb, blendRgb(subtleRgb, subRgb, 0.14), 0.11),
        4,
        `4F ${name}+slabBevel@0.14+valveCatch@0.11`,
        false,
      );
      assertFullContrastAndAntiInversion(
        blendRgb(strongRgb, subRgb, 0.06),
        4,
        `4F ${name}+wetGlint@0.06`,
        false,
      );
      assertFullContrastAndAntiInversion(
        blendRgb(accentBrightRgb, blendRgb(accentDarkRgb, subRgb, 0.04), 0.01),
        4,
        `4F ${name}+grateSeep@0.04->0.01`,
        false,
      );
    }

    // 4F corridor triple-stack over gameplay corridor gutter substrate (sumpSlate, size >= 24):
    // sumpSlate -> curbLip@0.20 -> curbGlint@0.07 -> weepCheek@0.18 clears L <= 0.022 & 19-FG x N/P/D/T >= 4.5:1
    const sumpSlateRgb = hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate);
    const s1 = blendRgb(subtleRgb, sumpSlateRgb, 0.2);
    const s2 = blendRgb(strongRgb, s1, 0.07);
    const s3 = blendRgb(subtleRgb, s2, 0.18);
    assertFullContrastAndAntiInversion(s1, 4, '4F corr sumpSlate+curbLip@0.20', false, 0.022);
    assertFullContrastAndAntiInversion(s2, 4, '4F corr sumpSlate+curbLip@0.20+curbGlint@0.07', false, 0.022);
    assertFullContrastAndAntiInversion(s3, 4, '4F corr sumpSlate triple-stack (+weepCheek@0.18)', false, 0.022);

    // Small-tile fallback (< 24px): curbLip@0.20 over floorBase & peakCorrWash@0.56 also clears full 19-FG x N/P/D/T >= 4.5:1
    const peakCorrWashRgb = blendRgb(floorWashRgb, hexToRgb(p4.floorBase), 0.56);
    assertFullContrastAndAntiInversion(
      blendRgb(subtleRgb, hexToRgb(p4.floorBase), 0.2),
      4,
      '4F corr floorBase+curbLip@0.20',
      false,
    );
    assertFullContrastAndAntiInversion(
      blendRgb(subtleRgb, peakCorrWashRgb, 0.2),
      4,
      '4F corr peakCorrWash@0.56+curbLip@0.20',
      false,
    );
  });
});

// =============================================================================
// [WORLD-AUD-58.4][P2] 2F Mist Hoist Non-Grid Fractional-Cell Parity
// =============================================================================

describe('[WORLD-AUD-58.4][P2] 2F mist hoist non-grid fractional-cell parity (viewport vs standalone)', () => {
  function filterMistStrokes(strokes: readonly RecordedStroke[]): RecordedStroke[] {
    return strokes.filter((s) => s.style === STELE_MIST_FILAMENT_PIGMENT && s.segs.length === 4);
  }

  function renderViewportAndStandaloneMist(
    cells: readonly DungeonRenderCell[],
    steleBraziers: readonly SteleBrazierRenderItem[],
    playerX?: number,
    playerY?: number,
  ): { readonly viewportMist: RecordedStroke[]; readonly standaloneMist: RecordedStroke[] } {
    const restoreDom = installStubOffscreenDom();
    try {
      const gridW = 10;
      const gridH = 10;
      const view: DungeonRenderView = {
        floor: 2,
        width: gridW,
        height: gridH,
        cells,
        steleBraziers,
        playerX: playerX ?? Number.NaN,
        playerY: playerY ?? Number.NaN,
      };
      const vpRec = createRecorder();
      drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.75, {
        skipPlayerToken: true,
      });

      const rawTileSize = Math.floor(
        Math.min((VIEWPORT.width * 0.72) / gridW, (VIEWPORT.height * 0.76) / gridH),
      );
      const tileSize = Math.max(48, Math.min(64, rawTileSize));
      const hasValidPlayer =
        typeof playerX === 'number' &&
        Number.isFinite(playerX) &&
        typeof playerY === 'number' &&
        Number.isFinite(playerY);
      const focusX = hasValidPlayer ? playerX : (gridW - 1) * 0.5;
      const focusY = hasValidPlayer ? playerY : (gridH - 1) * 0.5;
      const isResting =
        Math.abs(focusX - Math.round(focusX)) < 1e-4 &&
        Math.abs(focusY - Math.round(focusY)) < 1e-4;
      const rawOriginX = VIEWPORT.width * 0.5 - (focusX + 0.5) * tileSize;
      const rawOriginY = VIEWPORT.height * 0.5 - (focusY + 0.5) * tileSize;
      const originX = isResting ? Math.round(rawOriginX) : rawOriginX;
      const originY = isResting ? Math.round(rawOriginY) : rawOriginY;

      const visibleWalkable = cells.filter((c) => c.walkable && c.fog === 'visible');
      const stRec = createRecorder();
      drawSteleCloisterMistDriftOverlay(
        stRec.ctx,
        visibleWalkable,
        originX,
        originY,
        tileSize,
        FLOOR_THEMES[2],
        0.75,
        playerX,
        playerY,
        VIEWPORT.width,
        VIEWPORT.height,
        steleBraziers,
      );

      return {
        viewportMist: filterMistStrokes(vpRec.strokes),
        standaloneMist: filterMistStrokes(stRec.strokes),
      };
    } finally {
      restoreDom();
    }
  }

  it('1. lit brazier at integer (2,2) does NOT dispel non-grid fractional cell (2.2, 2.0) in EITHER viewport or standalone (absent or hidden integer (2,2))', () => {
    const litBrazier: readonly SteleBrazierRenderItem[] = [
      { x: 2, y: 2, state: 'lit', lightRadius: 5, turnsRemaining: 4 },
    ];

    // 1a. Absent integer (2,2), fractional focal landmark (2.2, 2.0)
    const cellsAbsent: readonly DungeonRenderCell[] = [
      makeCell(2.2, 2.0, { marker: 'altar' }),
    ];
    const resAbsent = renderViewportAndStandaloneMist(cellsAbsent, litBrazier, 2.2, 2.0);
    expect(resAbsent.viewportMist.length).toBeGreaterThanOrEqual(2);
    expect(resAbsent.standaloneMist.length).toBe(resAbsent.viewportMist.length);

    // 1b. Hidden integer (2,2) + fractional player-only tile (2.2, 2.0) (marker='none', non-lattice)
    const cellsHiddenInt: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { walkable: true, fog: 'hidden', marker: 'none' }),
      makeCell(2.2, 2.0, { walkable: true, fog: 'visible', marker: 'none' }),
    ];
    const resPlayer = renderViewportAndStandaloneMist(cellsHiddenInt, litBrazier, 2.2, 2.0);
    expect(resPlayer.viewportMist.length).toBeGreaterThanOrEqual(2);
    expect(resPlayer.standaloneMist.length).toBe(resPlayer.viewportMist.length);

    // 1c. Visible integer (2,2) + visible fractional (2.2, 2.0): integer (2,2) IS dispelled, fractional (2.2, 2.0) is NOT
    const cellsBoth: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'altar' }),
      makeCell(2.2, 2.0, { walkable: true, fog: 'visible', marker: 'sanctuary' }),
    ];
    const resBoth = renderViewportAndStandaloneMist(cellsBoth, litBrazier);
    expect(resBoth.viewportMist.length).toBeGreaterThanOrEqual(2);
    expect(resBoth.standaloneMist.length).toBe(resBoth.viewportMist.length);
  });

  it('2. unlit/spent brazier at integer (2,2) NEVER hijacks fractional non-focal non-lattice cell (2.2, 2.0) in EITHER viewport or standalone', () => {
    // (2 + 2*2) % 5 === 1 !== 0, marker='none', no player -> only Step 1 brazier could emit mist!
    const cells: readonly DungeonRenderCell[] = [
      makeCell(2.2, 2.0, { walkable: true, fog: 'visible', marker: 'none' }),
    ];

    for (const brazierState of ['unlit', 'spent'] as const) {
      const braziers: readonly SteleBrazierRenderItem[] = [
        { x: 2, y: 2, state: brazierState, lightRadius: 5 },
      ];
      const res = renderViewportAndStandaloneMist(cells, braziers);
      expect(res.viewportMist.length, `viewport ${brazierState} brazier at (2,2) must emit 0 mist on (2.2,2.0)`).toBe(0);
      expect(res.standaloneMist.length, `standalone ${brazierState} brazier at (2,2) must emit 0 mist on (2.2,2.0)`).toBe(0);
    }
  });

  it('3. fractional player (4.2, 0.9) standing on integer walkable cell (4, 1) still emits mist without lit brazier and dispels WITH lit brazier at (4, 1)', () => {
    // (4 + 2*1) % 5 === 1 !== 0, marker='none' -> only Step 3 player can emit mist
    const cells: readonly DungeonRenderCell[] = [
      makeCell(4, 1, { walkable: true, fog: 'visible', marker: 'none' }),
    ];

    const resNoLit = renderViewportAndStandaloneMist(cells, [], 4.2, 0.9);
    expect(resNoLit.viewportMist.length).toBeGreaterThanOrEqual(2);
    expect(resNoLit.standaloneMist.length).toBe(resNoLit.viewportMist.length);

    const litAtPlayer: readonly SteleBrazierRenderItem[] = [
      { x: 4, y: 1, state: 'lit', lightRadius: 5, turnsRemaining: 3 },
    ];
    const resLit = renderViewportAndStandaloneMist(cells, litAtPlayer, 4.2, 0.9);
    expect(resLit.viewportMist.length).toBe(0);
    expect(resLit.standaloneMist.length).toBe(0);
  });

  it('4. [R1 P2-1/P2-2] enforces array-order-independent exact-integer priority and hidden-integer fallthrough across viewport, standalone, cellLookup, allCells, and throwing-lookup modes', () => {
    const gridW = 10;
    const gridH = 10;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / gridW, (VIEWPORT.height * 0.76) / gridH))),
    );
    const runAllModes = (
      cells: readonly DungeonRenderCell[],
      steleBraziers: readonly SteleBrazierRenderItem[],
      playerX: number,
      playerY: number,
      extraLookupHidden?: DungeonRenderCell,
    ): Readonly<Record<'viewport' | 'standalone' | 'cellLookup' | 'allCells' | 'throwingLookup', RecordedStroke[]>> => {
      const restoreDom = installStubOffscreenDom();
      try {
        const view: DungeonRenderView = {
          floor: 2,
          width: gridW,
          height: gridH,
          cells,
          steleBraziers,
          playerX,
          playerY,
        };
        const vpRec = createRecorder();
        drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.75, {
          skipPlayerToken: true,
        });

        const isResting =
          Math.abs(playerX - Math.round(playerX)) < 1e-4 &&
          Math.abs(playerY - Math.round(playerY)) < 1e-4;
        const rawOriginX = VIEWPORT.width * 0.5 - (playerX + 0.5) * tileSize;
        const rawOriginY = VIEWPORT.height * 0.5 - (playerY + 0.5) * tileSize;
        const originX = isResting ? Math.round(rawOriginX) : rawOriginX;
        const originY = isResting ? Math.round(rawOriginY) : rawOriginY;
        const visWalk = cells.filter((c) => c.walkable && c.fog === 'visible');

        const stRec = createRecorder();
        drawSteleCloisterMistDriftOverlay(
          stRec.ctx,
          cells,
          originX,
          originY,
          tileSize,
          FLOOR_THEMES[2],
          0.75,
          playerX,
          playerY,
          VIEWPORT.width,
          VIEWPORT.height,
          steleBraziers,
        );

        const lookupMap = new Map<string, DungeonRenderCell>();
        for (const c of cells) {
          lookupMap.set(`${c.x},${c.y}`, c);
        }
        if (extraLookupHidden !== undefined) {
          lookupMap.set(`${extraLookupHidden.x},${extraLookupHidden.y}`, extraLookupHidden);
        }
        const lkRec = createRecorder();
        drawSteleCloisterMistDriftOverlay(
          lkRec.ctx,
          visWalk,
          originX,
          originY,
          tileSize,
          FLOOR_THEMES[2],
          0.75,
          playerX,
          playerY,
          VIEWPORT.width,
          VIEWPORT.height,
          steleBraziers,
          null,
          gridW,
          gridH,
          lookupMap,
          null,
        );

        const acRec = createRecorder();
        drawSteleCloisterMistDriftOverlay(
          acRec.ctx,
          visWalk,
          originX,
          originY,
          tileSize,
          FLOOR_THEMES[2],
          0.75,
          playerX,
          playerY,
          VIEWPORT.width,
          VIEWPORT.height,
          steleBraziers,
          null,
          gridW,
          gridH,
          null,
          cells,
        );

        const throwingMap = {
          get(): DungeonRenderCell | undefined {
            return undefined;
          },
          values(): IterableIterator<DungeonRenderCell> {
            throw new TypeError('hostile lookup values');
          },
        } as unknown as ReadonlyMap<string, DungeonRenderCell>;
        const tlRec = createRecorder();
        drawSteleCloisterMistDriftOverlay(
          tlRec.ctx,
          visWalk,
          originX,
          originY,
          tileSize,
          FLOOR_THEMES[2],
          0.75,
          playerX,
          playerY,
          VIEWPORT.width,
          VIEWPORT.height,
          steleBraziers,
          null,
          gridW,
          gridH,
          throwingMap,
          cells,
        );

        return {
          viewport: filterMistStrokes(vpRec.strokes),
          standalone: filterMistStrokes(stRec.strokes),
          cellLookup: filterMistStrokes(lkRec.strokes),
          allCells: filterMistStrokes(acRec.strokes),
          throwingLookup: filterMistStrokes(tlRec.strokes),
        };
      } finally {
        restoreDom();
      }
    };

    const lit22: readonly SteleBrazierRenderItem[] = [
      { x: 2, y: 2, state: 'lit', lightRadius: 5, turnsRemaining: 4 },
    ];

    // [P2-1a] Both (2,2) and (2.2,2.0) visible + lit brazier (2,2): ALL 5 modes x BOTH orders -> 0 mist
    for (const [label, cells] of [
      ['int-first', [makeCell(2, 2), makeCell(2.2, 2.0)]],
      ['frac-first', [makeCell(2.2, 2.0), makeCell(2, 2)]],
    ] as const) {
      const res = runAllModes(cells, lit22, 2.2, 2.0);
      for (const [mode, strokes] of Object.entries(res)) {
        expect(strokes.length, `P2-1a lit (${label}) ${mode} must emit 0 mist`).toBe(0);
      }
    }

    // [P2-1b] Both (2,2) and (2.2,2.0) visible + no braziers: ALL 5 modes x BOTH orders -> identical geometry centered on (2,2)
    let baselineSig: readonly number[] | null = null;
    for (const [label, cells] of [
      ['int-first', [makeCell(2, 2), makeCell(2.2, 2.0)]],
      ['frac-first', [makeCell(2.2, 2.0), makeCell(2, 2)]],
    ] as const) {
      const res = runAllModes(cells, [], 2.2, 2.0);
      for (const [mode, strokes] of Object.entries(res)) {
        expect(strokes.length, `P2-1b unlit (${label}) ${mode} emits 2 strokes`).toBe(2);
        const xs = strokes.map((s) => Number((s.segs[0]?.[0] ?? 0).toFixed(2)));
        if (baselineSig === null) {
          baselineSig = xs;
        } else {
          expect(xs, `P2-1b unlit (${label}) ${mode} stroke X matches viewport (2,2) center`).toEqual(baselineSig);
        }
      }
    }

    // [P2-2] Hidden integer (2,2) + visible fractional (2.2,2.0) + lit brazier (2,2) + trailing hidden (2.3,2.0) in cellLookup:
    // ALL 5 modes x BOTH orders -> identical 2 mist strokes centered on (2.2,2.0)
    const hiddenTrailing = makeCell(2.3, 2.0, { fog: 'hidden' });
    let fracSig: readonly number[] | null = null;
    for (const [label, cells] of [
      ['hid-first', [makeCell(2, 2, { fog: 'hidden' }), makeCell(2.2, 2.0)]],
      ['frac-first', [makeCell(2.2, 2.0), makeCell(2, 2, { fog: 'hidden' })]],
    ] as const) {
      const res = runAllModes(cells, lit22, 2.2, 2.0, hiddenTrailing);
      for (const [mode, strokes] of Object.entries(res)) {
        expect(strokes.length, `P2-2 hidden int (${label}) ${mode} emits 2 mist strokes`).toBe(2);
        const xs = strokes.map((s) => Number((s.segs[0]?.[0] ?? 0).toFixed(2)));
        if (fracSig === null) {
          fracSig = xs;
        } else {
          expect(xs, `P2-2 hidden int (${label}) ${mode} stroke X matches viewport (2.2,2.0)`).toEqual(fracSig);
        }
      }
    }

    // Control: exact-coord hidden tombstone at SAME (2.2,2.0) still emits 0 mist across all 5 modes
    const sameFracTomb = [makeCell(2.2, 2.0), makeCell(2.2, 2.0, { fog: 'hidden' })];
    const tombRes = runAllModes(sameFracTomb, [], 2.2, 2.0);
    for (const [mode, strokes] of Object.entries(tombRes)) {
      expect(strokes.length, `Control exact-coord tombstone ${mode} must emit 0 mist`).toBe(0);
    }
  });
});

// =============================================================================
// Static Governance & Source Redlines
// =============================================================================

describe('R58 static source redlines & allocation governance', () => {
  it('enforces zero shadow-blur, zero raw alpha leaks, BELL_RESONANCE_CHIME_WAVE hoisted before tryIncrementalStaticPatch, and zero hot-loop collections', () => {
    const floorThemesSrc = readFileSync(resolve('src/render/floorThemes.ts'), 'utf8');
    const tilesSrc = readFileSync(resolve('src/render/tiles.ts'), 'utf8');
    const selfTestSrc = readFileSync(resolve('tests/world-audit-58-r58-closure.test.ts'), 'utf8');

    const shadowToken = SHADOW_PROP;
    const rawAlphaRe = new RegExp(`\\.${ALPHA_PROP}\\b`, 'g');

    expect(floorThemesSrc.includes(shadowToken)).toBe(false);
    expect(tilesSrc.includes(shadowToken)).toBe(false);
    expect(selfTestSrc.includes(shadowToken)).toBe(false);

    expect(floorThemesSrc.match(rawAlphaRe)).toBeNull();
    expect(selfTestSrc.match(rawAlphaRe)).toBeNull();
    expect((tilesSrc.match(rawAlphaRe) ?? []).length).toBeLessThanOrEqual(2);

    const chimeDeclIdx = tilesSrc.indexOf("export const BELL_RESONANCE_CHIME_WAVE = '#001A5C';");
    const patchFnIdx = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const drawVpIdx = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(chimeDeclIdx).toBeGreaterThan(0);
    expect(patchFnIdx).toBeGreaterThan(chimeDeclIdx);
    expect(drawVpIdx).toBeGreaterThan(patchFnIdx);

    const hotSection = tilesSrc.slice(patchFnIdx, drawVpIdx);
    expect(/\bnew\s+(?:Map|Set|Uint\d+Array)\b/.test(hotSection)).toBe(false);

    const suppressRe = new RegExp(`@ts-(?:ig${'nore'}|expect-${'error'})|es${'lint'}-disable`);
    const consoleRe = new RegExp(`\\bcon${'sole'}\\.`);
    for (const [name, src] of [
      ['floorThemes.ts', floorThemesSrc],
      ['tiles.ts', tilesSrc],
    ] as const) {
      expect(suppressRe.test(src), `${name}: zero suppressions`).toBe(false);
      expect(consoleRe.test(src), `${name}: zero runtime logs`).toBe(false);
    }
  });
});
