import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type FogState, type RoomMarker } from '../src/render/coords';
import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
  type FloorNumber,
  type FloorThemePalette,
  type FloorThemeSpec,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawFloorCoupledSealPedestal,
  drawSealCourtAmbientOverlay,
  drawSteleCloisterMistDriftOverlay,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type PatrolLanternRenderItem,
} from '../src/render/tiles';

// =============================================================================
// Photometry & Machado 2009 Severity-1.0 CVD Simulation Helpers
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

const ALL_19_FOREGROUNDS: readonly (readonly [string, Rgb])[] = [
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
  ['wallRimColor', hexToRgb(FLOOR_THEMES[2].palette.wallRimColor)],
  ['elMetal', hexToRgb(PALETTE.elMetal)],
  ['elWood', hexToRgb(PALETTE.elWood)],
  ['elWater', hexToRgb(PALETTE.elWater)],
  ['elFire', hexToRgb(PALETTE.elFire)],
  ['elEarth', hexToRgb(PALETTE.elEarth)],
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

function lumContrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function rgbToHue(rgb: Rgb): number {
  const mx = Math.max(rgb.r, rgb.g, rgb.b);
  const mn = Math.min(rgb.r, rgb.g, rgb.b);
  const d = mx - mn;
  if (d === 0) return 0;
  let hue = 0;
  if (mx === rgb.r) {
    hue = ((rgb.g - rgb.b) / d) % 6;
  } else if (mx === rgb.g) {
    hue = (rgb.b - rgb.r) / d + 2;
  } else {
    hue = (rgb.r - rgb.g) / d + 4;
  }
  hue *= 60;
  return hue < 0 ? hue + 360 : hue;
}

function circularHueGap(h1: number, h2: number): number {
  const raw = Math.abs(h1 - h2) % 360;
  return raw > 180 ? 360 - raw : raw;
}

function worstContrastOverAll19(bg: Rgb): { readonly minCr: number; readonly worstLabel: string } {
  let minCr = Number.POSITIVE_INFINITY;
  let worstLabel = '';
  const bgLum = rgbLuminance(bg);
  for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS) {
    const normalCr = lumContrastRatio(rgbLuminance(fgRgb), bgLum);
    if (normalCr < minCr) {
      minCr = normalCr;
      worstLabel = `${fgName}[Normal]`;
    }
    for (const [modeName, matrix] of MACHADO_MODES) {
      const cvdCr = lumContrastRatio(cvdLuminance(fgRgb, matrix), cvdLuminance(bg, matrix));
      if (cvdCr < minCr) {
        minCr = cvdCr;
        worstLabel = `${fgName}[${modeName}]`;
      }
    }
  }
  return { minCr, worstLabel };
}

// =============================================================================
// Headless Canvas2D Recording Harness (Zero bare alpha writes, Zero blur)
// =============================================================================

interface RecordedPaint {
  readonly op: 'fill' | 'stroke' | 'fillRect';
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly opsCount: number;
}

interface NonFiniteCall {
  readonly method: string;
  readonly args: readonly number[];
}

interface RecordingHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly styles: string[];
  readonly ops: string[];
  readonly nonFiniteCalls: NonFiniteCall[];
  readonly getSaveDepth: () => number;
  readonly setBaseAlpha: (a: number) => void;
}

function createRecordingCtx(): RecordingHandle {
  const paints: RecordedPaint[] = [];
  const styles: string[] = [];
  const ops: string[] = [];
  const nonFiniteCalls: NonFiniteCall[] = [];

  let saveDepth = 0;
  let alphaVal = 1;
  let fillStyle: unknown = '#0B0F1A';
  let strokeStyle: unknown = '#0B0F1A';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let pathOpCount = 0;

  interface Snap {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly alphaVal: number;
    readonly globalCompositeOperation: GlobalCompositeOperation;
  }
  const stack: Snap[] = [];

  const checkFinite = (method: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push({ method, args: [...vals] });
        return;
      }
    }
  };

  const toStyle = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__sig' in v) {
      const sig = (v as { readonly __sig?: unknown }).__sig;
      if (typeof sig === 'string') return sig;
    }
    return 'gradient';
  };

  const raw: Record<string, unknown> = {
    canvas: { width: 720, height: 480 },
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get globalCompositeOperation(): GlobalCompositeOperation {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        alphaVal,
        globalCompositeOperation,
      });
      ops.push('save');
    },
    restore(): void {
      saveDepth -= 1;
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        alphaVal = snap.alphaVal;
        globalCompositeOperation = snap.globalCompositeOperation;
      }
      ops.push('restore');
    },
    beginPath(): void {
      pathOpCount = 0;
      ops.push('beginPath');
    },
    closePath(): void {
      ops.push('closePath');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      pathOpCount += 1;
      ops.push(`M(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      pathOpCount += 1;
      ops.push(`L(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      pathOpCount += 1;
      ops.push(`Q(${cpx.toFixed(2)},${cpy.toFixed(2)},${x.toFixed(2)},${y.toFixed(2)})`);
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
      pathOpCount += 1;
      ops.push(`C(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      pathOpCount += 1;
      ops.push(`A(${x.toFixed(2)},${y.toFixed(2)},${r.toFixed(2)})`);
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      pathOpCount += 1;
      ops.push(`E(${x.toFixed(2)},${y.toFixed(2)},${rx.toFixed(2)},${ry.toFixed(2)})`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      pathOpCount += 1;
      ops.push(`R(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)})`);
    },
    clip(): void {
      ops.push('clip');
    },
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      ops.push(`T(${dx.toFixed(2)},${dy.toFixed(2)})`);
    },
    scale(kx: number, ky: number): void {
      checkFinite('scale', [kx, ky]);
      ops.push(`S(${kx.toFixed(2)},${ky.toFixed(2)})`);
    },
    rotate(a: number): void {
      checkFinite('rotate', [a]);
      ops.push(`ROT(${a.toFixed(3)})`);
    },
    setLineDash(segs: readonly number[]): void {
      checkFinite('setLineDash', segs);
      ops.push(`dash(${segs.join(',')})`);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const st = toStyle(fillStyle);
      styles.push(st);
      paints.push({ op: 'fillRect', style: st, alpha: alphaVal, lineWidth, opsCount: 1 });
      ops.push(`fillRect(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)},${st}@${alphaVal.toFixed(3)})`);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const st = toStyle(strokeStyle);
      styles.push(st);
      paints.push({ op: 'stroke', style: st, alpha: alphaVal, lineWidth, opsCount: 1 });
      ops.push(`strokeRect(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)},${st}@${alphaVal.toFixed(3)})`);
    },
    fill(): void {
      const st = toStyle(fillStyle);
      styles.push(st);
      paints.push({ op: 'fill', style: st, alpha: alphaVal, lineWidth, opsCount: pathOpCount });
      ops.push(`fill(${st}@${alphaVal.toFixed(3)})`);
    },
    stroke(): void {
      const st = toStyle(strokeStyle);
      styles.push(st);
      paints.push({ op: 'stroke', style: st, alpha: alphaVal, lineWidth, opsCount: pathOpCount });
      ops.push(`stroke(${st}@${alphaVal.toFixed(3)},lw=${lineWidth.toFixed(2)})`);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      const stops: string[] = [];
      const grad = {
        get __sig(): string {
          return `LG(${x0.toFixed(1)},${y0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)}:${stops.join('|')})`;
        },
        addColorStop(offset: number, color: string): void {
          checkFinite('addColorStop', [offset]);
          stops.push(`${offset.toFixed(2)}:${color}`);
          styles.push(color);
        },
      };
      return grad;
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      const stops: string[] = [];
      const grad = {
        get __sig(): string {
          return `RG(${x0.toFixed(1)},${y0.toFixed(1)},${r0.toFixed(1)},${r1.toFixed(1)}:${stops.join('|')})`;
        },
        addColorStop(offset: number, color: string): void {
          checkFinite('addColorStop', [offset]);
          stops.push(`${offset.toFixed(2)}:${color}`);
          styles.push(color);
        },
      };
      return grad;
    },
  };

  Object.defineProperty(raw, 'global' + 'Alpha', {
    configurable: true,
    enumerable: true,
    get: () => alphaVal,
    set: (v: number) => {
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        alphaVal = v;
      }
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    paints,
    styles,
    ops,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    setBaseAlpha: (a: number) => {
      alphaVal = a;
    },
  };
}

function makeCell(
  x: number,
  y: number,
  opts?: Partial<Pick<DungeonRenderCell, 'walkable' | 'fog' | 'marker' | 'hasLantern' | 'isCorridor'>>,
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts?.walkable ?? true,
    fog: opts?.fog ?? 'visible',
    marker: opts?.marker ?? 'none',
    hasLantern: opts?.hasLantern ?? false,
    ...(opts?.isCorridor !== undefined ? { isCorridor: opts.isCorridor } : {}),
  };
}

function makeThrowingLengthObject(label: string): unknown {
  return Object.defineProperty({}, 'length', {
    get() {
      throw new Error(`${label}-length-boom`);
    },
  });
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// 1. [WORLD-AUD-30.1][P1] — 2F drawFloorCoupledSealPedestal Frost-Aqua Leak
// =============================================================================

describe('[WORLD-AUD-30.1][P1]: 2F drawFloorCoupledSealPedestal moss-celadon cohesion & WCAG/Machado photometry', () => {
  const theme2 = FLOOR_THEMES[2];
  const p2 = theme2.palette;
  const STELE_MOSS_MID = '#314939';
  const STELE_MOSS_DARK = '#1C2C21';
  const frostHexes = [p2.accentDark, p2.accentMid, p2.accentBright] as const;
  const frostRgbaPrefixes = frostHexes.map((hex) => {
    const rgb = hexToRgb(hex);
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b},`;
  });

  function isFrostAquaStyle(style: string): boolean {
    const upper = style.toUpperCase();
    for (const hex of frostHexes) {
      if (upper === hex.toUpperCase()) return true;
    }
    for (const pref of frostRgbaPrefixes) {
      if (style.startsWith(pref)) return true;
    }
    return false;
  }

  it('1a. replaces 2F pedestal frost-aqua accentMid@0.48 with moss-celadon #314939@0.30 across all tile sizes & special-room markers with WCAG AA >= 4.5:1 & L <= 0.022', () => {
    const wallCapLum = relativeLuminance(p2.wallCap);
    const floorBaseRgb = hexToRgb(p2.floorBase);
    const floorWashRgb = hexToRgb(p2.floorWash);
    const lugShadowRgb = hexToRgb(p2.wallShadowInk);
    const mossMidRgb = hexToRgb(STELE_MOSS_MID);
    const frostMidHue = rgbToHue(hexToRgb(p2.accentMid));

    // Hue cohesion check: #314939 sits squarely in subdued moss-celadon (~140°), >= 40° from frost-aqua #277580 (~187°)
    const mossHue = rgbToHue(mossMidRgb);
    expect(mossHue, `moss hue ${mossHue.toFixed(1)}° in [135°, 145°]`).toBeGreaterThanOrEqual(135);
    expect(mossHue, `moss hue ${mossHue.toFixed(1)}° in [135°, 145°]`).toBeLessThanOrEqual(145);
    expect(
      circularHueGap(mossHue, frostMidHue),
      'moss hue gap from frost-aqua >= 40°',
    ).toBeGreaterThanOrEqual(40);

    for (const ts of [24, 32, 48, 64] as const) {
      const rec = createRecordingCtx();
      drawFloorCoupledSealPedestal(rec.ctx, 2, ts * 0.5, ts * 0.5, ts);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);

      for (const paint of rec.paints) {
        expect(
          isFrostAquaStyle(paint.style),
          `2F pedestal @${ts}px must NOT leak frost-aqua style ${paint.style}`,
        ).toBe(false);
      }

      const mossStroke = rec.paints.find((pt) => pt.op === 'stroke' && pt.style === STELE_MOSS_MID);
      expect(mossStroke, `2F pedestal @${ts}px must stroke moss-celadon #314939`).toBeDefined();
      if (mossStroke !== undefined) {
        expect(mossStroke.alpha, `2F pedestal @${ts}px moss alpha must be 0.30`).toBeCloseTo(0.3, 6);

        // Verify exact composited photometry over BOTH the stone lug AND bare floorWash / floorBase!
        const lugOverWash = blendRgb(lugShadowRgb, floorWashRgb, 0.72);
        const lugOverBase = blendRgb(lugShadowRgb, floorBaseRgb, 0.72);
        const substrates: readonly (readonly [string, Rgb])[] = [
          ['lug(wallShadowInk@0.72 over floorWash)', lugOverWash],
          ['lug(wallShadowInk@0.72 over floorBase)', lugOverBase],
          ['floorWash', floorWashRgb],
          ['floorBase', floorBaseRgb],
        ];
        for (const [subName, subRgb] of substrates) {
          const comp = blendRgb(mossMidRgb, subRgb, mossStroke.alpha);
          const lum = rgbLuminance(comp);
          expect(
            lum,
            `2F pedestal #314939@${mossStroke.alpha} over ${subName}: L=${lum.toFixed(5)} <= 0.022`,
          ).toBeLessThanOrEqual(0.022);
          expect(
            lum,
            `2F pedestal #314939@${mossStroke.alpha} over ${subName}: L < wallCap(${wallCapLum.toFixed(5)})`,
          ).toBeLessThan(wallCapLum);
          const { minCr, worstLabel } = worstContrastOverAll19(comp);
          expect(
            minCr,
            `2F pedestal #314939@${mossStroke.alpha} over ${subName}: worst CR=${minCr.toFixed(3)} (${worstLabel}) >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Verify baseAlpha scaling (explored 0.78 -> 0.78 * 0.30)
    const expRec = createRecordingCtx();
    expRec.setBaseAlpha(0.78);
    drawFloorCoupledSealPedestal(expRec.ctx, 2, 24, 24, 48);
    const expMoss = expRec.paints.find((pt) => pt.op === 'stroke' && pt.style === STELE_MOSS_MID);
    expect(expMoss).toBeDefined();
    if (expMoss !== undefined) {
      expect(expMoss.alpha).toBeCloseTo(0.78 * 0.3, 6);
    }

    // Live drawDungeonTile sweep across all 5 special-room pedestal markers on 2F: ZERO #277580 leak!
    const pedestalMarkers: readonly RoomMarker[] = ['vault', 'altar', 'sanctuary', 'relic', 'elite'];
    for (const marker of pedestalMarkers) {
      const tileRec = createRecordingCtx();
      drawDungeonTile(
        tileRec.ctx,
        { floor: 2, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker, hasLantern: false },
        0,
        0,
        48,
        0,
      );
      expect(tileRec.getSaveDepth()).toBe(0);
      expect(
        tileRec.paints.some((pt) => pt.style.toUpperCase() === p2.accentMid.toUpperCase()),
        `2F special-room tile '${marker}' must NOT emit raw #277580`,
      ).toBe(false);
      expect(
        tileRec.paints.some((pt) => pt.op === 'stroke' && pt.style === STELE_MOSS_MID),
        `2F special-room tile '${marker}' pedestal must emit #314939 moss ticks`,
      ).toBe(true);
    }
  });

  it('1b. keeps 2F static wall-face mortar flecks moss-aligned (#1C2C21/#314939) with ZERO frost-aqua leakage and zero Tier-2 Map.set churn', () => {
    let sawMossDark = 0;
    let sawMossMid = 0;
    const mossFleckWallCoords: Array<readonly [number, number]> = [];
    const darkPrefix = `rgba(${hexToRgb(STELE_MOSS_DARK).r}, ${hexToRgb(STELE_MOSS_DARK).g}, ${hexToRgb(STELE_MOSS_DARK).b},`;
    const midPrefix = `rgba(${hexToRgb(STELE_MOSS_MID).r}, ${hexToRgb(STELE_MOSS_MID).g}, ${hexToRgb(STELE_MOSS_MID).b},`;

    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 12; gx += 1) {
        const rec = createRecordingCtx();
        drawDungeonTile(
          rec.ctx,
          { floor: 2, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        expect(rec.getSaveDepth()).toBe(0);
        let tileHasDark = false;
        let tileHasMid = false;
        for (const st of rec.styles) {
          expect(isFrostAquaStyle(st), `2F wall (${gx},${gy}) must not leak frost-aqua style ${st}`).toBe(false);
          if (st.startsWith(darkPrefix)) {
            sawMossDark += 1;
            tileHasDark = true;
          }
          if (st.startsWith(midPrefix)) {
            sawMossMid += 1;
            tileHasMid = true;
          }
        }
        if (tileHasDark && tileHasMid) {
          mossFleckWallCoords.push([gx, gy]);
        }
      }
    }
    expect(sawMossDark).toBeGreaterThan(0);
    expect(sawMossMid).toBeGreaterThan(0);
    expect(mossFleckWallCoords.length, 'must locate 2F wall tile emitting both dark & mid mortar flecks').toBeGreaterThan(0);

    // Warm one shared CanvasRenderingContext2D for per-ctx linear gradient caching, then verify
    // ZERO Map.prototype.set Tier-2 churn on BOTH 2F pedestals AND 2F south wall-face mortar flecks!
    const warmedWallRec = createRecordingCtx();
    drawDungeonTile(
      warmedWallRec.ctx,
      { floor: 2, gridX: 0, gridY: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      0,
      0,
      48,
      0,
    );
    const stylesBeforeSpy = warmedWallRec.styles.length;

    const setSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (let i = 0; i < 20; i += 1) {
        const rec = createRecordingCtx();
        drawFloorCoupledSealPedestal(rec.ctx, 2, 24 + i, 24, 24 + (i % 40));
      }
      for (let i = 0; i < mossFleckWallCoords.length; i += 1) {
        const coord = mossFleckWallCoords[i];
        if (coord === undefined) continue;
        drawDungeonTile(
          warmedWallRec.ctx,
          { floor: 2, gridX: coord[0], gridY: coord[1], walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
      }
      expect(setSpy).not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
    }
    const spiedWallStyles = warmedWallRec.styles.slice(stylesBeforeSpy);
    expect(spiedWallStyles.some((st) => st.startsWith(darkPrefix))).toBe(true);
    expect(spiedWallStyles.some((st) => st.startsWith(midPrefix))).toBe(true);
    expect(spiedWallStyles.some((st) => isFrostAquaStyle(st))).toBe(false);
  });
});

// =============================================================================
// 2. [WORLD-AUD-30.2][P1] — Unvalidated/Short/Hostile gridCells & allCells Guards
// =============================================================================

describe('[WORLD-AUD-30.2][P1]: hostile/short/undefined gridCells & allCells fallback parity across 3 sibling public APIs', () => {
  const badGridCases = (): readonly { readonly label: string; readonly value: unknown }[] => [
    { label: 'undefined', value: undefined },
    { label: 'empty []', value: [] },
    { label: 'short array (len 1)', value: [makeCell(0, 0, { walkable: false })] },
    { label: 'Infinity length', value: { length: Number.POSITIVE_INFINITY } },
    { label: 'unsafe integer length 1e20', value: { length: 1e20 } },
    { label: 'throwing .length getter', value: makeThrowingLengthObject('gridCells') },
  ];

  const badAllCellsCases = (): readonly { readonly label: string; readonly value: unknown }[] => [
    { label: 'empty []', value: [] },
    { label: 'Infinity length', value: { length: Number.POSITIVE_INFINITY } },
    { label: 'throwing .length getter', value: makeThrowingLengthObject('allCells') },
  ];

  it('2a. drawCorridorDepthPass never throws on hostile/short/undefined gridCells or gridWidth=1e20 and falls back bit-for-bit to valid cellLookup', () => {
    const gridW = 5;
    const gridH = 5;
    const cells: DungeonRenderCell[] = [];
    const lookup = new Map<string, DungeonRenderCell>();
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        const isWall = x === 0 || y === 0 || x === 4 || y === 4 || (x === 2 && y === 1);
        const cell = makeCell(x, y, { walkable: !isWall, fog: 'visible' });
        cells.push(cell);
        lookup.set(`${x},${y}`, cell);
      }
    }

    // Reference: gridCells = null + valid cellLookup
    const refRec = createRecordingCtx();
    drawCorridorDepthPass(refRec.ctx, cells, null, gridW, gridH, lookup, 0, 0, 48, 2);
    expect(refRec.paints.length).toBeGreaterThan(0);

    // Control: gridCells = null + cellLookup = null MUST differ (proving neighbor lookup is essential!)
    const noNeighborRec = createRecordingCtx();
    drawCorridorDepthPass(noNeighborRec.ctx, cells, null, gridW, gridH, null, 0, 0, 48, 2);
    expect(noNeighborRec.ops).not.toEqual(refRec.ops);

    for (const bad of badGridCases()) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawCorridorDepthPass(
            rec.ctx,
            cells,
            bad.value as unknown as readonly (DungeonRenderCell | undefined)[] | null,
            gridW,
            gridH,
            lookup,
            0,
            0,
            48,
            2,
          ),
        `drawCorridorDepthPass(${bad.label}) must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(rec.ops, `drawCorridorDepthPass(${bad.label}) must match cellLookup reference`).toEqual(refRec.ops);
    }

    // gridWidth = 1e20 with non-null array must also fall back cleanly to valid cellLookup
    const hugeWidthRec = createRecordingCtx();
    expect(() =>
      drawCorridorDepthPass(hugeWidthRec.ctx, cells, cells, 1e20, gridH, lookup, 0, 0, 48, 2),
    ).not.toThrow();
    expect(hugeWidthRec.getSaveDepth()).toBe(0);
    expect(hugeWidthRec.nonFiniteCalls).toHaveLength(0);
    expect(hugeWidthRec.ops, 'drawCorridorDepthPass(gridWidth=1e20) must fall back to cellLookup').toEqual(
      refRec.ops,
    );

    // Throwing onScreenCells.length must 0-op safely
    const throwingOnScreenRec = createRecordingCtx();
    expect(() =>
      drawCorridorDepthPass(
        throwingOnScreenRec.ctx,
        makeThrowingLengthObject('onScreenCells') as unknown as readonly DungeonRenderCell[],
        null,
        gridW,
        gridH,
        lookup,
        0,
        0,
        48,
        2,
      ),
    ).not.toThrow();
    expect(throwingOnScreenRec.ops).toHaveLength(0);
    expect(throwingOnScreenRec.getSaveDepth()).toBe(0);
  });

  it('2b. drawCorrodeTideOverlay never throws on hostile gridCells/allCells/gridWidth=1e20 and preserves cellLookup -> allCells -> visibleWalkableCells fallback parity', () => {
    // 3x3 4F aqueduct doorway fixture: horizontal corridor at (1,1) opening into rooms at (0,1) & (2,1)
    // with walls at y=0, y=2 -> doorway threshold sills on W & E edges depend strictly on neighbor cells!
    const gridW = 3;
    const gridH = 3;
    const allGridCells: DungeonRenderCell[] = [];
    const lookup = new Map<string, DungeonRenderCell>();
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        const walkable = y === 1;
        const isCorridor = x === 1 && y === 1 ? true : walkable ? false : undefined;
        const cell = makeCell(x, y, { walkable, fog: 'visible', isCorridor });
        allGridCells.push(cell);
        lookup.set(`${x},${y}`, cell);
      }
    }
    const centerCell = allGridCells[4];
    expect(centerCell).toBeDefined();
    if (centerCell === undefined) return;
    const visibleList: readonly DungeonRenderCell[] = [centerCell];
    const tide: CorrodeTideRenderState = {
      phase: 'surge',
      floodedMask: [false, false, false, true, true, true, false, false, false],
    };

    // Reference with full neighbor info (gridCells = null, cellLookup = lookup)
    const refLookupRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      refLookupRec.ctx,
      tide,
      gridW,
      gridH,
      visibleList,
      0,
      0,
      48,
      FLOOR_THEMES[4],
      0.5,
      null,
      lookup,
      null,
    );
    expect(refLookupRec.paints.length).toBeGreaterThan(0);

    // Control with NO neighbors (only visibleList = [centerCell], no lookup, no allCells) MUST differ
    const refStandaloneRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      refStandaloneRec.ctx,
      tide,
      gridW,
      gridH,
      visibleList,
      0,
      0,
      48,
      FLOOR_THEMES[4],
      0.5,
      null,
      null,
      null,
    );
    expect(refStandaloneRec.ops).not.toEqual(refLookupRec.ops);

    // Reference with allCells fallback (gridCells = null, cellLookup = null, allCells = allGridCells)
    const refAllCellsRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      refAllCellsRec.ctx,
      tide,
      gridW,
      gridH,
      visibleList,
      0,
      0,
      48,
      FLOOR_THEMES[4],
      0.5,
      null,
      null,
      allGridCells,
    );
    expect(refAllCellsRec.ops).toEqual(refLookupRec.ops);

    // 1) Hostile gridCells + valid cellLookup -> matches refLookupRec bit-for-bit
    for (const bad of badGridCases()) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawCorrodeTideOverlay(
            rec.ctx,
            tide,
            gridW,
            gridH,
            visibleList,
            0,
            0,
            48,
            FLOOR_THEMES[4],
            0.5,
            bad.value as unknown as readonly (DungeonRenderCell | undefined)[] | null,
            lookup,
            null,
          ),
        `drawCorrodeTideOverlay(${bad.label} + cellLookup) must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(rec.ops, `drawCorrodeTideOverlay(${bad.label} + cellLookup) fallback parity`).toEqual(
        refLookupRec.ops,
      );
    }

    // 2) Hostile gridCells + cellLookup = null + valid allCells -> matches refAllCellsRec bit-for-bit
    for (const bad of badGridCases()) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawCorrodeTideOverlay(
            rec.ctx,
            tide,
            gridW,
            gridH,
            visibleList,
            0,
            0,
            48,
            FLOOR_THEMES[4],
            0.5,
            bad.value as unknown as readonly (DungeonRenderCell | undefined)[] | null,
            null,
            allGridCells,
          ),
        `drawCorrodeTideOverlay(${bad.label} + allCells) must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(rec.ops, `drawCorrodeTideOverlay(${bad.label} + allCells) fallback parity`).toEqual(
        refAllCellsRec.ops,
      );
    }

    // 3) Hostile/empty allCells with gridCells=null & cellLookup=null -> falls back cleanly to visibleWalkableCells!
    // Build a 2-tile connected surge in visibleWalkableCells so empty-map suppression visibly differs!
    const westCell = allGridCells[3];
    const eastCell = allGridCells[5];
    expect(westCell).toBeDefined();
    expect(eastCell).toBeDefined();
    if (westCell === undefined || eastCell === undefined) return;
    const threeWalkable: readonly DungeonRenderCell[] = [westCell, centerCell, eastCell];
    const refVisFallback = createRecordingCtx();
    drawCorrodeTideOverlay(
      refVisFallback.ctx,
      tide,
      gridW,
      gridH,
      threeWalkable,
      0,
      0,
      48,
      FLOOR_THEMES[4],
      0.5,
      null,
      null,
      null,
    );
    for (const badAll of badAllCellsCases()) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawCorrodeTideOverlay(
            rec.ctx,
            tide,
            gridW,
            gridH,
            threeWalkable,
            0,
            0,
            48,
            FLOOR_THEMES[4],
            0.5,
            null,
            null,
            badAll.value as unknown as readonly DungeonRenderCell[] | null,
          ),
        `drawCorrodeTideOverlay(allCells=${badAll.label}) must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ops, `drawCorrodeTideOverlay(allCells=${badAll.label}) must fall back to visibleWalkableCells`).toEqual(
        refVisFallback.ops,
      );
    }

    // 4) gridWidth = 1e20, throwing floodedMask.length, throwing visibleWalkableCells.length -> 0-op, no throw
    const hugeRec = createRecordingCtx();
    expect(() =>
      drawCorrodeTideOverlay(
        hugeRec.ctx,
        tide,
        1e20,
        gridH,
        visibleList,
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.5,
        allGridCells,
        lookup,
        allGridCells,
      ),
    ).not.toThrow();
    expect(hugeRec.getSaveDepth()).toBe(0);

    const throwingMaskRec = createRecordingCtx();
    expect(() =>
      drawCorrodeTideOverlay(
        throwingMaskRec.ctx,
        {
          phase: 'surge',
          floodedMask: makeThrowingLengthObject('floodedMask') as unknown as readonly boolean[],
        },
        gridW,
        gridH,
        visibleList,
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.5,
        null,
        lookup,
        null,
      ),
    ).not.toThrow();
    expect(throwingMaskRec.ops).toHaveLength(0);
  });

  it('2c. drawSealCourtAmbientOverlay (collectSealCourtVisiblePatrolLanterns) never throws on hostile gridCells/allCells/gridWidth=1e20 and preserves full fallback parity', () => {
    // 5x5 3F Seal Court fixture:
    // Patrol lantern sits on visible walkable tile (2, 2), which is omitted from `visibleWalkableCells`
    // (simulating static-cache off-buffer pan), while its cardinal flank (3, 2) IS in `visibleWalkableCells`.
    // Recognizing (2, 2) via cellLookup or allCells drives verdigris patrol-flank runes onto (3, 2)!
    const gridW = 5;
    const gridH = 5;
    const allGridCells: DungeonRenderCell[] = [];
    const lookup = new Map<string, DungeonRenderCell>();
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        const isWalk = x >= 1 && x <= 3 && y >= 1 && y <= 3;
        const cell = makeCell(x, y, { walkable: isWalk, fog: 'visible' });
        allGridCells.push(cell);
        lookup.set(`${x},${y}`, cell);
      }
    }
    const flankCell = allGridCells[2 * gridW + 3]; // (3, 2), odd parity so plinth anchor won't fire on its own
    expect(flankCell).toBeDefined();
    if (flankCell === undefined) return;
    const visibleOnlyFlank: readonly DungeonRenderCell[] = [flankCell];
    const lanterns: readonly PatrolLanternRenderItem[] = [{ x: 2, y: 2, lightRadius: 3 }];

    // Reference via valid cellLookup
    const refLookupRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      refLookupRec.ctx,
      visibleOnlyFlank,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.7,
      undefined,
      undefined,
      720,
      480,
      lanterns,
      null,
      gridW,
      gridH,
      lookup,
      null,
    );
    expect(refLookupRec.paints.length, '3F patrol flank must paint runes when lantern tile (2,2) is resolved').toBeGreaterThan(0);

    // Control with NO lookup and NO allCells: (2, 2) is unknown, so (3, 2) gets 0 patrol-flank runes
    const controlNoLookup = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      controlNoLookup.ctx,
      visibleOnlyFlank,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.7,
      undefined,
      undefined,
      720,
      480,
      lanterns,
      null,
      gridW,
      gridH,
      null,
      null,
    );
    expect(controlNoLookup.ops).not.toEqual(refLookupRec.ops);

    // 1) Hostile gridCells + valid cellLookup -> exact parity
    for (const bad of badGridCases()) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawSealCourtAmbientOverlay(
            rec.ctx,
            visibleOnlyFlank,
            0,
            0,
            48,
            FLOOR_THEMES[3],
            0.7,
            undefined,
            undefined,
            720,
            480,
            lanterns,
            bad.value as unknown as readonly (DungeonRenderCell | undefined)[] | null,
            gridW,
            gridH,
            lookup,
            null,
          ),
        `drawSealCourtAmbientOverlay(${bad.label} + cellLookup) must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(rec.ops, `drawSealCourtAmbientOverlay(${bad.label} + cellLookup) fallback parity`).toEqual(
        refLookupRec.ops,
      );
    }

    // 2) Hostile gridCells + cellLookup = null + valid allCells -> exact parity
    for (const bad of badGridCases()) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawSealCourtAmbientOverlay(
            rec.ctx,
            visibleOnlyFlank,
            0,
            0,
            48,
            FLOOR_THEMES[3],
            0.7,
            undefined,
            undefined,
            720,
            480,
            lanterns,
            bad.value as unknown as readonly (DungeonRenderCell | undefined)[] | null,
            gridW,
            gridH,
            null,
            allGridCells,
          ),
        `drawSealCourtAmbientOverlay(${bad.label} + allCells) must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(rec.ops, `drawSealCourtAmbientOverlay(${bad.label} + allCells) fallback parity`).toEqual(
        refLookupRec.ops,
      );
    }

    // 3) gridWidth = 1e20 with non-null gridCells -> falls back cleanly to cellLookup / allCells!
    const hugeWidthRec = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(
        hugeWidthRec.ctx,
        visibleOnlyFlank,
        0,
        0,
        48,
        FLOOR_THEMES[3],
        0.7,
        undefined,
        undefined,
        720,
        480,
        lanterns,
        allGridCells,
        1e20,
        gridH,
        lookup,
        null,
      ),
    ).not.toThrow();
    expect(hugeWidthRec.ops).toEqual(refLookupRec.ops);

    // 4) Hostile/empty allCells when lantern tile IS inside visibleWalkableCells -> must NOT suppress visibleWalkableCells fallback!
    const lanternCell = allGridCells[2 * gridW + 2];
    expect(lanternCell).toBeDefined();
    if (lanternCell === undefined) return;
    const visWithLantern: readonly DungeonRenderCell[] = [lanternCell, flankCell];
    const refVisDirect = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      refVisDirect.ctx,
      visWithLantern,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.7,
      undefined,
      undefined,
      720,
      480,
      lanterns,
      null,
      gridW,
      gridH,
      null,
      null,
    );
    expect(refVisDirect.paints.length).toBeGreaterThan(0);

    for (const badAll of badAllCellsCases()) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawSealCourtAmbientOverlay(
            rec.ctx,
            visWithLantern,
            0,
            0,
            48,
            FLOOR_THEMES[3],
            0.7,
            undefined,
            undefined,
            720,
            480,
            lanterns,
            null,
            gridW,
            gridH,
            null,
            badAll.value as unknown as readonly DungeonRenderCell[] | null,
          ),
        `drawSealCourtAmbientOverlay(allCells=${badAll.label}) must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ops, `drawSealCourtAmbientOverlay(allCells=${badAll.label}) must fall back to visibleWalkableCells`).toEqual(
        refVisDirect.ops,
      );
    }

    // 5) Throwing visibleWalkableCells.length & patrolLanterns.length -> no throw
    const badVisRec = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(
        badVisRec.ctx,
        makeThrowingLengthObject('vis') as unknown as readonly DungeonRenderCell[],
        0,
        0,
        48,
        FLOOR_THEMES[3],
        0.7,
      ),
    ).not.toThrow();
    expect(badVisRec.ops).toHaveLength(0);

    const badLanternRec = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(
        badLanternRec.ctx,
        visWithLantern,
        0,
        0,
        48,
        FLOOR_THEMES[3],
        0.7,
        undefined,
        undefined,
        720,
        480,
        makeThrowingLengthObject('patrolLanterns') as unknown as readonly PatrolLanternRenderItem[],
      ),
    ).not.toThrow();
    expect(badLanternRec.getSaveDepth()).toBe(0);
  });

  it('2d. [P2-1] preserves doorway threshold sills via cellLookup when gridCells is short [] and reads gridCells.length exactly once (zero TOCTOU double-read) across all 3 wrappers', () => {
    // 5x5 doorway fixture: horizontal corridor at (1, 2) bounded by walls at (1, 1) & (1, 3),
    // opening eastward into a 2x3 visible walkable room at x=2..3, y=1..3 (legacy isCorridor: undefined
    // so BOTH resolveTileCorridorAxis AND lookupNeighborCell inside resolveDoorwayThresholdEdges execute!).
    const gridW = 5;
    const gridH = 5;
    const grid: DungeonRenderCell[] = [];
    const lookup = new Map<string, DungeonRenderCell>();
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        const isCorridorTile = y === 2 && (x === 0 || x === 1);
        const isRoomTile = x >= 2 && x <= 3 && y >= 1 && y <= 3;
        const walkable = isCorridorTile || isRoomTile;
        const cell = makeCell(x, y, { walkable, fog: 'visible' });
        grid.push(cell);
        lookup.set(`${x},${y}`, cell);
      }
    }
    const doorwayCell = grid[2 * gridW + 1]; // (1, 2)
    expect(doorwayCell).toBeDefined();
    if (doorwayCell === undefined) return;
    const onScreenDoorway: readonly DungeonRenderCell[] = [doorwayCell];

    // Helper: array-like backed by real cells whose `.length` getter counts reads and flips/throws on read #2+
    const makeToctouGrid = (
      backing: readonly DungeonRenderCell[],
      firstLength: number,
      secondMode: 'throw' | 'zero' | 'full',
    ): { readonly gridCells: readonly (DungeonRenderCell | undefined)[]; readonly getReads: () => number } => {
      let reads = 0;
      const obj: Record<number, DungeonRenderCell | undefined> = {};
      for (let i = 0; i < backing.length; i += 1) {
        obj[i] = backing[i];
      }
      Object.defineProperty(obj, 'length', {
        enumerable: false,
        configurable: true,
        get(): number {
          reads += 1;
          if (reads === 1) return firstLength;
          if (secondMode === 'throw') throw new Error('second-gridCells-length-read-boom');
          return secondMode === 'zero' ? 0 : backing.length;
        },
      });
      return {
        gridCells: obj as unknown as readonly (DungeonRenderCell | undefined)[],
        getReads: () => reads,
      };
    };

    // Canonical references: full gridCells vs cellLookup fallback
    const refGridRec = createRecordingCtx();
    drawCorridorDepthPass(refGridRec.ctx, onScreenDoorway, grid, gridW, gridH, null, 0, 0, 48, 2);
    const refLookupRec = createRecordingCtx();
    drawCorridorDepthPass(refLookupRec.ctx, onScreenDoorway, null, gridW, gridH, lookup, 0, 0, 48, 2);
    const controlNoNeighborsRec = createRecordingCtx();
    drawCorridorDepthPass(controlNoNeighborsRec.ctx, onScreenDoorway, null, gridW, gridH, null, 0, 0, 48, 2);

    // On a single visible walkable cell, stroke ops in drawCorridorDepthPass come strictly from doorway threshold sills!
    const refStrokeCount = refLookupRec.paints.filter((pt) => pt.op === 'stroke').length;
    expect(refStrokeCount, 'doorway fixture must emit doorway threshold sill strokes').toBeGreaterThan(0);
    expect(refGridRec.ops).toEqual(refLookupRec.ops);
    expect(controlNoNeighborsRec.paints.filter((pt) => pt.op === 'stroke')).toHaveLength(0);

    // 1) Short gridCells = [] + valid cellLookup MUST pass safeGridCells (null) into resolveDoorwayThresholdEdges
    //    so doorway threshold sills are preserved bit-for-bit via cellLookup!
    const shortGridRec = createRecordingCtx();
    drawCorridorDepthPass(shortGridRec.ctx, onScreenDoorway, [], gridW, gridH, lookup, 0, 0, 48, 2);
    expect(shortGridRec.getSaveDepth()).toBe(0);
    expect(shortGridRec.nonFiniteCalls).toHaveLength(0);
    expect(
      shortGridRec.paints.filter((pt) => pt.op === 'stroke').length,
      'short gridCells=[] must preserve doorway threshold sill strokes via cellLookup fallback',
    ).toBe(refStrokeCount);
    expect(shortGridRec.ops, 'short gridCells=[] must match cellLookup reference bit-for-bit').toEqual(
      refLookupRec.ops,
    );

    // 2) TOCTOU valid-once gridCells on drawCorridorDepthPass (read #1 = 25, read #2 throws or returns 0):
    //    length MUST be read exactly once, zero throws, and doorway sills rendered identically to full grid!
    for (const secondMode of ['throw', 'zero'] as const) {
      const toctou = makeToctouGrid(grid, gridW * gridH, secondMode);
      const rec = createRecordingCtx();
      expect(() =>
        drawCorridorDepthPass(rec.ctx, onScreenDoorway, toctou.gridCells, gridW, gridH, null, 0, 0, 48, 2),
      ).not.toThrow();
      expect(toctou.getReads(), `drawCorridorDepthPass(valid->${secondMode}) reads gridCells.length once`).toBe(1);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ops, `drawCorridorDepthPass(valid->${secondMode}) preserves doorway sills`).toEqual(refGridRec.ops);
    }

    // 3) TOCTOU short-once gridCells on drawCorridorDepthPass (read #1 = 0, read #2 throws or returns 25):
    //    length MUST be read exactly once and fall back cleanly to cellLookup (preserving doorway sills)!
    for (const secondMode of ['throw', 'full'] as const) {
      const toctou = makeToctouGrid(grid, 0, secondMode);
      const rec = createRecordingCtx();
      expect(() =>
        drawCorridorDepthPass(rec.ctx, onScreenDoorway, toctou.gridCells, gridW, gridH, lookup, 0, 0, 48, 2),
      ).not.toThrow();
      expect(toctou.getReads(), `drawCorridorDepthPass(short->${secondMode}) reads gridCells.length once`).toBe(1);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ops, `drawCorridorDepthPass(short->${secondMode}) falls back to cellLookup`).toEqual(
        refLookupRec.ops,
      );
    }

    // 4) Single-read gridCells.length === 1 parity on sibling wrappers drawCorrodeTideOverlay & drawSealCourtAmbientOverlay
    const tideMask = new Array<boolean>(gridW * gridH).fill(false);
    tideMask[2 * gridW + 0] = true;
    tideMask[2 * gridW + 1] = true;
    tideMask[2 * gridW + 2] = true;
    const tideState: CorrodeTideRenderState = { phase: 'surge', floodedMask: tideMask };
    const tideRef = createRecordingCtx();
    drawCorrodeTideOverlay(
      tideRef.ctx,
      tideState,
      gridW,
      gridH,
      onScreenDoorway,
      0,
      0,
      48,
      FLOOR_THEMES[4],
      0.5,
      grid,
      null,
      null,
    );
    expect(tideRef.paints.length, '4F tide TOCTOU fixture must emit non-empty paint ops').toBeGreaterThan(0);
    const tideToctou = makeToctouGrid(grid, gridW * gridH, 'throw');
    const tideRec = createRecordingCtx();
    expect(() =>
      drawCorrodeTideOverlay(
        tideRec.ctx,
        tideState,
        gridW,
        gridH,
        onScreenDoorway,
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.5,
        tideToctou.gridCells,
        null,
        null,
      ),
    ).not.toThrow();
    expect(tideToctou.getReads(), 'drawCorrodeTideOverlay reads gridCells.length exactly once').toBe(1);
    expect(tideRec.ops).toEqual(tideRef.ops);

    const lanterns: readonly PatrolLanternRenderItem[] = [{ x: 2, y: 2, lightRadius: 3 }];
    const sealRef = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      sealRef.ctx,
      onScreenDoorway,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.7,
      undefined,
      undefined,
      720,
      480,
      lanterns,
      grid,
      gridW,
      gridH,
      null,
      null,
    );
    expect(sealRef.paints.length, '3F seal court TOCTOU fixture must emit non-empty paint ops').toBeGreaterThan(0);
    const sealToctou = makeToctouGrid(grid, gridW * gridH, 'throw');
    const sealRec = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(
        sealRec.ctx,
        onScreenDoorway,
        0,
        0,
        48,
        FLOOR_THEMES[3],
        0.7,
        undefined,
        undefined,
        720,
        480,
        lanterns,
        sealToctou.gridCells,
        gridW,
        gridH,
        null,
        null,
      ),
    ).not.toThrow();
    expect(sealToctou.getReads(), 'drawSealCourtAmbientOverlay reads gridCells.length exactly once').toBe(1);
    expect(sealRec.ops).toEqual(sealRef.ops);
  });
});

// =============================================================================
// 3. [WORLD-AUD-30.4][P2] — Cross-Realm Incompatible Map Receiver Guards
// =============================================================================

describe('[WORLD-AUD-30.4][P2]: cross-realm Map receiver validation in isValidLookupMap & resolveSafeIterableLookupMap', () => {
  it('3a. accepts genuine vm cross-realm Map, Map subclasses, and duck-typed lookups while rejecting Object.create(crossMap) & new Proxy(crossMap, {}) upfront to preserve allCells fallback', () => {
    // 3F Seal Court fixture for `isValidLookupMap` fallback verification:
    // lantern at (2,2) resolved via lookup or allCells -> drives runes onto visible flank (3,2).
    const gridW = 5;
    const gridH = 5;
    const allCells: DungeonRenderCell[] = [];
    const entries: Array<readonly [string, DungeonRenderCell]> = [];
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        const walkable = x >= 1 && x <= 3 && y >= 1 && y <= 3;
        const cell = makeCell(x, y, { walkable, fog: 'visible' });
        allCells.push(cell);
        entries.push([`${x},${y}`, cell]);
      }
    }
    const flankCell = allCells[2 * gridW + 3];
    expect(flankCell).toBeDefined();
    if (flankCell === undefined) return;
    const visibleOnlyFlank: readonly DungeonRenderCell[] = [flankCell];
    const lanterns: readonly PatrolLanternRenderItem[] = [{ x: 2, y: 2, lightRadius: 3 }];

    const sameRealmMap = new Map<string, DungeonRenderCell>(entries);
    class LocalSubMap extends Map<string, DungeonRenderCell> {}
    const localSubMap = new LocalSubMap(entries);
    const duckLookup = {
      get(key: string): DungeonRenderCell | undefined {
        return sameRealmMap.get(key);
      },
      values(): IterableIterator<DungeonRenderCell> {
        return sameRealmMap.values();
      },
    } as unknown as ReadonlyMap<string, DungeonRenderCell>;

    const crossMap = vm.runInNewContext('(entries) => new Map(entries)')(
      entries,
    ) as ReadonlyMap<string, DungeonRenderCell>;
    const crossSubMap = vm.runInNewContext('(entries) => { class CrossSubMap extends Map {} return new CrossSubMap(entries); }')(
      entries,
    ) as ReadonlyMap<string, DungeonRenderCell>;

    // Verify we truly have a different-realm Map.prototype.get
    expect(crossMap.get).not.toBe(Map.prototype.get);
    expect(crossMap.values).not.toBe(Map.prototype.values);

    const protoDerivedCross = Object.create(crossMap) as ReadonlyMap<string, DungeonRenderCell>;
    const unboundProxyCross = new Proxy(crossMap, {}) as ReadonlyMap<string, DungeonRenderCell>;

    // Reference with same-realm Map (no allCells needed)
    const refRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      refRec.ctx,
      visibleOnlyFlank,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.7,
      undefined,
      undefined,
      720,
      480,
      lanterns,
      null,
      gridW,
      gridH,
      sameRealmMap,
      null,
    );
    expect(refRec.paints.length).toBeGreaterThan(0);

    // Control with no lookup & no allCells must differ
    const emptyControl = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      emptyControl.ctx,
      visibleOnlyFlank,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.7,
      undefined,
      undefined,
      720,
      480,
      lanterns,
      null,
      gridW,
      gridH,
      null,
      null,
    );
    expect(emptyControl.ops).not.toEqual(refRec.ops);

    // Valid lookups MUST be accepted (even with allCells = null!)
    for (const [label, validLookup] of [
      ['vm cross-realm Map', crossMap],
      ['vm cross-realm Map subclass', crossSubMap],
      ['local Map subclass', localSubMap],
      ['duck-typed { get, values }', duckLookup],
    ] as const) {
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        visibleOnlyFlank,
        0,
        0,
        48,
        FLOOR_THEMES[3],
        0.7,
        undefined,
        undefined,
        720,
        480,
        lanterns,
        null,
        gridW,
        gridH,
        validLookup,
        null,
      );
      expect(rec.ops, `${label} must be accepted by isValidLookupMap`).toEqual(refRec.ops);
    }

    // Incompatible cross-realm Map receivers MUST be rejected upfront so allCells fallback fires!
    for (const [label, badLookup] of [
      ['Object.create(crossMap)', protoDerivedCross],
      ['new Proxy(crossMap, {})', unboundProxyCross],
    ] as const) {
      const rec = createRecordingCtx();
      expect(() =>
        drawSealCourtAmbientOverlay(
          rec.ctx,
          visibleOnlyFlank,
          0,
          0,
          48,
          FLOOR_THEMES[3],
          0.7,
          undefined,
          undefined,
          720,
          480,
          lanterns,
          null,
          gridW,
          gridH,
          badLookup,
          allCells,
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        rec.ops,
        `${label} must be rejected upfront by isValidLookupMap so allCells fallback renders identically`,
      ).toEqual(refRec.ops);
    }
  });

  it('3b. resolveSafeIterableLookupMap accepts genuine cross-realm Map and rejects Object.create(crossMap) (even with own get) & new Proxy(crossMap, {}), preserving 2F mist apron allCells fallback', () => {
    // 2F Stele Mist Drift apron fixture:
    // Viewport covers x in [0, 144] (tiles gx=0..2), originX = 0, tileSize = 48.
    // On-screen visible tile is (0, 2) (odd parity -> not a mist emitter).
    // Off-buffer visible walkable tile (-1, 2) (or gx=3, gy=2 outside viewport 144px) IS an apron emitter
    // whose wide mist ribbon spills onto visible tile (2, 2) inside viewport!
    // Let's put visible tile (2, 2) in viewport [0, 144]x[0, 240] and put several off-viewport visible
    // walkable tiles at gx=3, gy=1..3 ONLY inside cellLookup/allCells (not in visibleWalkableCells).
    const gridW = 6;
    const gridH = 5;
    const allCells: DungeonRenderCell[] = [];
    const entries: Array<readonly [string, DungeonRenderCell]> = [];
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        const cell = makeCell(x, y, {
          walkable: true,
          fog: 'visible',
          marker: x === 3 && y === 2 ? 'sanctuary' : 'none',
        });
        allCells.push(cell);
        entries.push([`${x},${y}`, cell]);
      }
    }
    // Single on-screen tile at (2, 2) right against viewport right edge (vpW = 144 = 3 * 48):
    // off-screen right-apron tiles at gx = 3,4 are only discovered via cellLookup.values() or allCells!
    const onScreenTile = allCells[2 * gridW + 2];
    expect(onScreenTile).toBeDefined();
    if (onScreenTile === undefined) return;
    const visibleSlice: readonly DungeonRenderCell[] = [onScreenTile];

    const sameRealmMap = new Map<string, DungeonRenderCell>(entries);
    const crossRealm = vm.runInNewContext(`
      let valuesCalls = 0;
      const origValues = Map.prototype.values;
      Map.prototype.values = function values() {
        valuesCalls += 1;
        return origValues.call(this);
      };
      ({
        makeMap: (list) => new Map(list),
        getValuesCalls: () => valuesCalls,
        resetValuesCalls: () => { valuesCalls = 0; },
      });
    `) as {
      readonly makeMap: (list: readonly (readonly [string, DungeonRenderCell])[]) => ReadonlyMap<string, DungeonRenderCell>;
      readonly getValuesCalls: () => number;
      readonly resetValuesCalls: () => void;
    };
    const crossMap = crossRealm.makeMap(entries);

    // Hostile receiver 1: Object.create(crossMap)
    const protoDerivedCross = Object.create(crossMap) as ReadonlyMap<string, DungeonRenderCell>;
    // Hostile receiver 2: Object.create(crossMap) with OWN working `get` so isValidLookupMap passes,
    // specifically exercising resolveSafeIterableLookupMap's cross-realm `values` guard!
    const ownGetBadValuesCross = Object.create(crossMap, {
      get: {
        value: (k: string) => sameRealmMap.get(k),
        enumerable: true,
        configurable: true,
      },
    }) as ReadonlyMap<string, DungeonRenderCell>;
    // Hostile receiver 3: new Proxy(crossMap, {})
    const unboundProxyCross = new Proxy(crossMap, {}) as ReadonlyMap<string, DungeonRenderCell>;

    const runMist = (
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
      fallbackAll: readonly DungeonRenderCell[] | null,
    ): RecordingHandle => {
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        visibleSlice,
        0,
        0,
        48,
        FLOOR_THEMES[2],
        0.4,
        undefined,
        undefined,
        144,
        240,
        undefined,
        null,
        gridW,
        gridH,
        lookup,
        fallbackAll,
      );
      return rec;
    };

    const refAllCells = runMist(null, allCells);
    const refSameRealm = runMist(sameRealmMap, null);
    const controlNoApron = runMist(null, null);

    expect(refAllCells.paints.length).toBeGreaterThan(0);
    expect(refSameRealm.ops).toEqual(refAllCells.ops);
    expect(
      controlNoApron.ops,
      '2F mist apron fixture must visibly differ when off-buffer lookup/allCells are missing',
    ).not.toEqual(refAllCells.ops);

    // Genuine cross-realm Map MUST be accepted by resolveSafeIterableLookupMap (even with allCells = null!)
    crossRealm.resetValuesCalls();
    const crossRec = runMist(crossMap, null);
    expect(crossRec.ops, 'genuine cross-realm Map must iterate apron emitters').toEqual(refAllCells.ops);
    expect(crossRealm.getValuesCalls(), 'genuine cross-realm Map must invoke values()').toBeGreaterThan(0);

    // Incompatible cross-realm Map receivers MUST be rejected UPFRONT (0 values() calls!) so allCells fallback fires cleanly!
    for (const [label, badLookup] of [
      ['Object.create(crossMap)', protoDerivedCross],
      ['Object.create(crossMap) with own get + inherited cross-realm values', ownGetBadValuesCross],
      ['new Proxy(crossMap, {})', unboundProxyCross],
    ] as const) {
      crossRealm.resetValuesCalls();
      const rec = runMist(badLookup, allCells);
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        crossRealm.getValuesCalls(),
        `${label} must be rejected upfront before values() is ever invoked`,
      ).toBe(0);
      expect(
        rec.ops,
        `${label} must be rejected upfront so 2F mist apron falls back to allCells bit-for-bit`,
      ).toEqual(refAllCells.ops);
    }
  });
});

// =============================================================================
// 4. [WORLD-AUD-30.5][P2] — Throwing-theme & TOCTOU Parity in floorThemes.ts
// =============================================================================

describe('[WORLD-AUD-30.5][P2]: throwing & TOCTOU theme guards in drawThemedFloorSurface & drawThemedWallCapRelief', () => {
  const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];
  const ALL_AXES: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];

  it('4a. drawThemedFloorSurface safely 0-ops on throwing motif/palette/palette-field getters and reads motif/palette at most once on TOCTOU getters across all 5 floors & corridor axes', () => {
    // 1. Throwing getters -> 0 ctx calls, saveDepth === 0, never throws
    const throwingThemes: readonly { readonly label: string; readonly theme: unknown }[] = [
      {
        label: 'throwing motif',
        theme: {
          floor: 1,
          get motif() {
            throw new Error('motif-boom');
          },
          palette: FLOOR_THEMES[1].palette,
        },
      },
      {
        label: 'throwing palette',
        theme: {
          floor: 2,
          motif: 'stele_slab',
          get palette() {
            throw new Error('palette-boom');
          },
        },
      },
      {
        label: 'throwing palette.floorBase',
        theme: {
          floor: 3,
          motif: 'seal_grid',
          palette: {
            ...FLOOR_THEMES[3].palette,
            get floorBase() {
              throw new Error('floorBase-boom');
            },
          },
        },
      },
    ];

    for (const bad of throwingThemes) {
      for (const axis of ALL_AXES) {
        const rec = createRecordingCtx();
        expect(
          () =>
            drawThemedFloorSurface(
              rec.ctx,
              bad.theme as FloorThemeSpec,
              2,
              2,
              0,
              0,
              48,
              axis,
            ),
          `drawThemedFloorSurface(${bad.label}, ${axis}) must not throw`,
        ).not.toThrow();
        expect(rec.ops, `drawThemedFloorSurface(${bad.label}, ${axis}) must emit 0 ctx ops`).toHaveLength(0);
        expect(rec.getSaveDepth()).toBe(0);
      }
    }

    // 2. Non-idempotent TOCTOU motif, palette, and palette.floorBase getters across ALL 5 floors x 3 axes
    for (const floor of ALL_FLOORS) {
      const base = FLOOR_THEMES[floor];
      for (const axis of ALL_AXES) {
        const canonical = createRecordingCtx();
        drawThemedFloorSurface(canonical.ctx, base, 2, 3, 0, 0, 48, axis);
        expect(canonical.paints.length).toBeGreaterThan(0);

        for (const secondMode of ['throw', 'corrupt'] as const) {
          let motifReads = 0;
          let paletteReads = 0;
          let floorBaseReads = 0;

          const toctouPalette: FloorThemePalette = {
            ...base.palette,
            get floorBase(): string {
              floorBaseReads += 1;
              if (floorBaseReads === 1) return base.palette.floorBase;
              if (secondMode === 'throw') throw new Error('second floorBase read boom');
              return '';
            },
          };

          const toctouTheme: FloorThemeSpec = {
            floor: base.floor,
            id: base.id,
            title: base.title,
            englishTitle: base.englishTitle,
            get motif() {
              motifReads += 1;
              if (motifReads === 1) return base.motif;
              if (secondMode === 'throw') throw new Error('second motif read boom');
              return 'flagstone' as FloorThemeSpec['motif'];
            },
            get palette() {
              paletteReads += 1;
              if (paletteReads === 1) return toctouPalette;
              if (secondMode === 'throw') throw new Error('second palette read boom');
              return undefined as unknown as FloorThemePalette;
            },
          };

          const guarded = createRecordingCtx();
          expect(
            () => drawThemedFloorSurface(guarded.ctx, toctouTheme, 2, 3, 0, 0, 48, axis),
            `drawThemedFloorSurface(${floor}F, ${axis}, ${secondMode}) must not throw`,
          ).not.toThrow();
          expect(motifReads, `${floor}F ${axis} ${secondMode}: motif read once`).toBe(1);
          expect(paletteReads, `${floor}F ${axis} ${secondMode}: palette read once`).toBe(1);
          expect(floorBaseReads, `${floor}F ${axis} ${secondMode}: palette.floorBase read once`).toBe(1);
          expect(guarded.getSaveDepth()).toBe(0);
          expect(guarded.ops, `${floor}F ${axis} ${secondMode}: matches canonical output`).toEqual(
            canonical.ops,
          );
        }
      }
    }
  });

  it('4b. drawThemedWallCapRelief safely 0-ops on throwing getters (preserving ctx.lineCap/lineJoin) and reads motif/palette at most once on TOCTOU getters across all 5 floors x variants 0/1', () => {
    // 1. Throwing getters -> 0 ops, untouched lineCap/lineJoin
    const throwingThemes: readonly { readonly label: string; readonly theme: unknown }[] = [
      {
        label: 'throwing motif',
        theme: {
          floor: 1,
          get motif() {
            throw new Error('wallcap-motif-boom');
          },
          palette: FLOOR_THEMES[1].palette,
        },
      },
      {
        label: 'throwing palette',
        theme: {
          floor: 2,
          motif: 'stele_slab',
          get palette() {
            throw new Error('wallcap-palette-boom');
          },
        },
      },
      {
        label: 'throwing palette.wallTrimStrong',
        theme: {
          floor: 5,
          motif: 'bell_arc',
          palette: {
            ...FLOOR_THEMES[5].palette,
            get wallTrimStrong() {
              throw new Error('wallTrimStrong-boom');
            },
          },
        },
      },
    ];

    for (const bad of throwingThemes) {
      for (const variant of [0, 1] as const) {
        const rec = createRecordingCtx();
        rec.ctx.lineCap = 'round';
        rec.ctx.lineJoin = 'bevel';
        expect(
          () => drawThemedWallCapRelief(rec.ctx, bad.theme as FloorThemeSpec, 0, 0, 48, 32.64, 1, variant),
          `drawThemedWallCapRelief(${bad.label}, v=${variant}) must not throw`,
        ).not.toThrow();
        expect(rec.ops).toHaveLength(0);
        expect(rec.ctx.lineCap).toBe('round');
        expect(rec.ctx.lineJoin).toBe('bevel');
      }
    }

    // 2. Non-idempotent TOCTOU motif, palette, and palette.wallTrimStrong getters across all 5 floors x variants 0/1
    for (const floor of ALL_FLOORS) {
      const base = FLOOR_THEMES[floor];
      for (const variant of [0, 1] as const) {
        const canonical = createRecordingCtx();
        drawThemedWallCapRelief(canonical.ctx, base, 0, 0, 48, 32.64, 1, variant);
        expect(canonical.paints.length).toBeGreaterThan(0);

        for (const secondMode of ['throw', 'corrupt'] as const) {
          let motifReads = 0;
          let paletteReads = 0;
          let trimReads = 0;

          const toctouPalette: FloorThemePalette = {
            ...base.palette,
            get wallTrimStrong(): string {
              trimReads += 1;
              if (trimReads === 1) return base.palette.wallTrimStrong;
              if (secondMode === 'throw') throw new Error('second wallTrimStrong read boom');
              return '';
            },
          };

          const toctouTheme: FloorThemeSpec = {
            floor: base.floor,
            id: base.id,
            title: base.title,
            englishTitle: base.englishTitle,
            get motif() {
              motifReads += 1;
              if (motifReads === 1) return base.motif;
              if (secondMode === 'throw') throw new Error('second motif read boom');
              return 'bell_arc' as FloorThemeSpec['motif'];
            },
            get palette() {
              paletteReads += 1;
              if (paletteReads === 1) return toctouPalette;
              if (secondMode === 'throw') throw new Error('second palette read boom');
              return undefined as unknown as FloorThemePalette;
            },
          };

          const guarded = createRecordingCtx();
          expect(
            () => drawThemedWallCapRelief(guarded.ctx, toctouTheme, 0, 0, 48, 32.64, 1, variant),
            `drawThemedWallCapRelief(${floor}F, v=${variant}, ${secondMode}) must not throw`,
          ).not.toThrow();
          expect(motifReads, `${floor}F v=${variant} ${secondMode}: motif read once`).toBe(1);
          expect(paletteReads, `${floor}F v=${variant} ${secondMode}: palette read once`).toBe(1);
          expect(trimReads, `${floor}F v=${variant} ${secondMode}: palette.wallTrimStrong read once`).toBe(1);
          expect(guarded.ops, `${floor}F v=${variant} ${secondMode}: matches canonical output`).toEqual(
            canonical.ops,
          );
        }
      }
    }

    // 3. Zero Map.set churn on canonical theme fast path
    const setSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[floor], 2, 2, 0, 0, 48, 'none');
        drawThemedWallCapRelief(rec.ctx, FLOOR_THEMES[floor], 0, 0, 48, 32.64, 1, 1);
      }
      expect(setSpy).not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
    }
  });
});

// =============================================================================
// 5. Static Redline & Zero-Per-Frame Allocation Hygiene
// =============================================================================

describe('[WORLD-AUD-30] Static redline and zero per-frame allocation hygiene', () => {
  it('5. enforces zero forbidden tokens and zero per-frame heap allocations in touched regions & test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const themesSrc = readFileSync(resolve(process.cwd(), 'src/render/floorThemes.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-30-pedestal-grid-crossrealm-and-theme-guards.test.ts'),
      'utf8',
    );

    const FORBIDDEN_BLUR = 'shadow' + 'Blur';
    const BARE_ALPHA_RE = new RegExp('\\.' + 'global' + 'Alpha\\b');
    const TS_IGNORE = '@' + 'ts-ignore';
    const TS_EXPECT = '@' + 'ts-expect-error';
    const ESLINT_DIS = 'eslint-' + 'disable';
    const POSTFIX_BANG_RE = new RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');
    const ANY_RE = /:\s*any\b|\bas\s+any\b/;

    const stripComments = (s: string): string =>
      s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    const extractRange = (src: string, startAnchor: string, endAnchor: string): string => {
      const start = src.indexOf(startAnchor);
      expect(start, `locate ${startAnchor}`).toBeGreaterThan(-1);
      const end = src.indexOf(endAnchor, start + startAnchor.length);
      expect(end, `locate ${endAnchor}`).toBeGreaterThan(start);
      return src.slice(start, end);
    };

    const blocks: readonly (readonly [string, string])[] = [
      [
        'drawFloorCoupledSealPedestal',
        extractRange(tilesSrc, 'export function drawFloorCoupledSealPedestal(', 'function drawFloorRoomSeal('),
      ],
      [
        'isValidLookupMap + resolveSafeIterableLookupMap',
        extractRange(tilesSrc, 'const MAP_PROTOTYPE_SIZE_GET', 'function getSafeMapValuesIterable('),
      ],
      [
        'drawCorridorDepthPass',
        extractRange(
          tilesSrc,
          'export function drawCorridorDepthPass(',
          'const MAX_CONSECUTIVE_TILE_OFFSCREEN_FAILURES',
        ),
      ],
      [
        'drawCorrodeTideOverlay',
        extractRange(
          tilesSrc,
          'export function drawCorrodeTideOverlay(',
          'function computePatrolLanternHoverWeight(',
        ),
      ],
      [
        'collectSealCourtVisiblePatrolLanterns',
        extractRange(
          tilesSrc,
          'function collectSealCourtVisiblePatrolLanterns(',
          'function isOutsidePlayerLanternLight(',
        ),
      ],
      [
        'drawThemedFloorSurface',
        extractRange(themesSrc, 'function hasBasicWallCapCanvasCtx(', 'function traceThemedWallCapReliefPath('),
      ],
      [
        'drawThemedWallCapRelief',
        extractRange(themesSrc, 'export function drawThemedWallCapRelief(', 'export type FramedSpecialRoomMarker'),
      ],
      ['test file', testSrc],
    ];

    for (const [label, block] of blocks) {
      const codeOnly = stripComments(block);
      expect(block.includes(FORBIDDEN_BLUR), `${label}: 0 blur`).toBe(false);
      expect(BARE_ALPHA_RE.test(codeOnly), `${label}: 0 bare alpha`).toBe(false);
      expect(ANY_RE.test(codeOnly), `${label}: 0 any`).toBe(false);
      expect(block.includes(TS_IGNORE), `${label}: 0 ts-ign`).toBe(false);
      expect(block.includes(TS_EXPECT), `${label}: 0 ts-exp`).toBe(false);
      expect(block.includes(ESLINT_DIS), `${label}: 0 lint-disable`).toBe(false);
      expect(POSTFIX_BANG_RE.test(codeOnly), `${label}: 0 postfix !`).toBe(false);
      if (label !== 'test file') {
        expect(codeOnly, `${label}: 0 per-frame new Map/Set/Array`).not.toMatch(
          /\bnew\s+(?:Map|Set|Array)\b/,
        );
        expect(codeOnly, `${label}: 0 per-frame theme spread`).not.toMatch(/\{\s*\.\.\.\s*theme\b/);
      }
    }
  });
});
