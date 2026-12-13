import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  FLOOR_THEMES,
  drawThemedWallCapRelief,
  type FloorNumber,
} from '../src/render/floorThemes';
import {
  PALETTE,
  contrastRatio,
  hexToRgb,
  relativeLuminance,
  withAlpha,
} from '../src/render/palette';
import {
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonViewport,
  drawSteleBrazierBeacon,
  drawSteleCloisterMistDriftOverlay,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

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

function lumContrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hexToHsv(hex: string): { readonly hue: number; readonly satPct: number; readonly valPct: number } {
  const { r, g, b } = hexToRgb(hex);
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  let hue = 0;
  if (d > 0) {
    if (mx === r) {
      hue = ((g - b) / d) % 6;
    } else if (mx === g) {
      hue = (b - r) / d + 2;
    } else {
      hue = (r - g) / d + 4;
    }
    hue *= 60;
    if (hue < 0) {
      hue += 360;
    }
  }
  const satPct = mx === 0 ? 0 : (d / mx) * 100;
  const valPct = (mx / 255) * 100;
  return { hue, satPct, valPct };
}

function circularHueGap(h1: number, h2: number): number {
  const raw = Math.abs(h1 - h2) % 360;
  return raw > 180 ? 360 - raw : raw;
}

function hexToLab(hex: string): { readonly L: number; readonly a: number; readonly b: number } {
  const { r, g, b } = hexToRgb(hex);
  const lr = channelToLinear(r);
  const lg = channelToLinear(g);
  const lb = channelToLinear(b);
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const fy = f(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const fz = f((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

function deltaE(hexA: string, hexB: string): number {
  const a = hexToLab(hexA);
  const b = hexToLab(hexB);
  return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}

function parseRgbaAlpha(color: string): number {
  const m = color.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/);
  return m !== null && m[1] !== undefined ? Number(m[1]) : 0;
}

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly alpha: number;
  readonly radius?: number;
}

interface RecordedGradient {
  readonly kind: 'radial';
  readonly r0: number;
  readonly stops: { readonly offset: number; readonly color: string }[];
}

function createProbeCtx() {
  const paints: RecordedPaint[] = [];
  const styles: string[] = [];
  const gradients: RecordedGradient[] = [];
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let curAlpha = 1;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let pendingRadius: number | undefined;
  const stack: Array<{
    fillStyle: unknown;
    strokeStyle: unknown;
    curAlpha: number;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    globalCompositeOperation: GlobalCompositeOperation;
  }> = [];

  const ctxObj: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    save() {
      stack.push({
        fillStyle,
        strokeStyle,
        curAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        globalCompositeOperation,
      });
    },
    restore() {
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        curAlpha = top.curAlpha;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        globalCompositeOperation = top.globalCompositeOperation;
      }
    },
    beginPath() {
      pendingRadius = undefined;
    },
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc(_x: number, _y: number, r: number) {
      pendingRadius = r;
    },
    rect() {},
    clip() {},
    translate() {},
    scale() {},
    rotate() {},
    setLineDash() {},
    clearRect() {},
    fillRect() {
      if (typeof fillStyle === 'string') {
        styles.push(fillStyle);
      }
    },
    strokeRect() {
      if (typeof strokeStyle === 'string') {
        styles.push(strokeStyle);
      }
    },
    drawImage() {},
    createRadialGradient(_x0: number, _y0: number, r0: number) {
      const g: RecordedGradient = { kind: 'radial', r0, stops: [] };
      gradients.push(g);
      return {
        addColorStop(offset: number, color: string) {
          g.stops.push({ offset, color });
          styles.push(color);
        },
      };
    },
    createLinearGradient() {
      return {
        addColorStop(_offset: number, color: string) {
          styles.push(color);
        },
      };
    },
    fill() {
      const s = typeof fillStyle === 'string' ? fillStyle : 'gradient';
      styles.push(s);
      paints.push({
        op: 'fill',
        style: s,
        alpha: curAlpha,
        ...(pendingRadius !== undefined ? { radius: pendingRadius } : {}),
      });
    },
    stroke() {
      const s = typeof strokeStyle === 'string' ? strokeStyle : 'gradient';
      styles.push(s);
      paints.push({
        op: 'stroke',
        style: s,
        alpha: curAlpha,
        ...(pendingRadius !== undefined ? { radius: pendingRadius } : {}),
      });
    },
  };

  Object.defineProperty(ctxObj, 'global' + 'Alpha', {
    configurable: true,
    enumerable: true,
    get: () => curAlpha,
    set: (v: number) => {
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        curAlpha = v;
      }
    },
  });

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    styles,
    gradients,
    getSaveDepth: () => stack.length,
  };
}

function makeCell(
  x: number,
  y: number,
  opts: { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts.walkable ?? true,
    fog: opts.fog ?? 'visible',
    marker: opts.marker ?? 'none',
    hasLantern: false,
  };
}

afterEach(() => {
  disposeTileCaches();
});

describe('[Commit 190][WORLD-VIS-2F-BRAZIER-AND-TRIM-POP] 2F Moss-Celadon Trim Unification & Moonlit Frost-Aqua Unlit Brazier Pop', () => {
  it('1. [R26 WORLD-AUD-26.5] unifies 2F wallTrimSubtle into the Ancient Moss-Celadon Limestone ramp (H in [80°, 120°], G > R > B, L in [0.065, 0.090]) and eliminates legacy cold blue-slate seams', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;

    // Must no longer sit on old cold blue-slate #4A4F56 (H = 215°)
    expect(p2.wallTrimSubtle).not.toBe('#4A4F56');

    const trimRgb = hexToRgb(p2.wallTrimSubtle);
    const trimHsv = hexToHsv(p2.wallTrimSubtle);
    const trimLum = relativeLuminance(p2.wallTrimSubtle);

    // Unified moss-celadon limestone channel ordering & hue range (strictly NOT cold blue-slate H > 180°)
    expect(trimRgb.g, `2F wallTrimSubtle (${p2.wallTrimSubtle}) G > R`).toBeGreaterThan(trimRgb.r);
    expect(trimRgb.r, `2F wallTrimSubtle (${p2.wallTrimSubtle}) R > B`).toBeGreaterThan(trimRgb.b);
    expect(trimHsv.hue, `2F wallTrimSubtle H=${trimHsv.hue.toFixed(1)}° >= 80°`).toBeGreaterThanOrEqual(80);
    expect(trimHsv.hue, `2F wallTrimSubtle H=${trimHsv.hue.toFixed(1)}° <= 120°`).toBeLessThanOrEqual(120);
    expect(trimHsv.hue, '2F wallTrimSubtle must not sit in cold blue-slate H > 180°').toBeLessThan(180);

    // Hue-harmonized directly with 2F limestone ramp (wallCap ~83°, floorWash ~106°, wallTrimStrong ~114°)
    expect(circularHueGap(trimHsv.hue, hexToHsv(p2.floorWash).hue)).toBeLessThanOrEqual(15);
    expect(circularHueGap(trimHsv.hue, hexToHsv(p2.wallTrimStrong).hue)).toBeLessThanOrEqual(15);
    expect(circularHueGap(trimHsv.hue, hexToHsv(p2.wallCap).hue)).toBeLessThanOrEqual(30);

    // Balanced luminance preserving all existing stone-bevel & 2.5D wallCap contracts
    expect(trimLum, `2F wallTrimSubtle L=${trimLum.toFixed(4)} >= 0.065`).toBeGreaterThanOrEqual(0.065);
    expect(trimLum, `2F wallTrimSubtle L=${trimLum.toFixed(4)} <= 0.090`).toBeLessThanOrEqual(0.09);

    const floorWashRgb = hexToRgb(p2.floorWash);
    const wallCapLum = relativeLuminance(p2.wallCap);
    const bevel56Lum = rgbLuminance(blendRgb(trimRgb, floorWashRgb, 0.56));
    expect(bevel56Lum, '2F sharpened slab bevel wallTrimSubtle@0.56 stays strictly below wallCap').toBeLessThan(wallCapLum);

    // Exceeds legacy #4A4F56 (2.349:1) cinder-crack separation vs wallShadowInk while wallTrimStrong maintains >= 3.0:1 broken-rim WCAG 1.4.11 across Normal + Machado P/D/T
    expect(contrastRatio(p2.wallTrimSubtle, p2.wallShadowInk)).toBeGreaterThanOrEqual(2.35);
    expect(contrastRatio(p2.wallTrimStrong, p2.wallShadowInk)).toBeGreaterThanOrEqual(3.0);
    const shadowRgb = hexToRgb(p2.wallShadowInk);
    const strongRgb = hexToRgb(p2.wallTrimStrong);
    for (const [modeName, matrix] of MACHADO_MODES) {
      expect(
        lumContrastRatio(cvdLuminance(strongRgb, matrix), cvdLuminance(shadowRgb, matrix)),
        `2F spent brazier rim wallTrimStrong vs wallShadowInk [${modeName}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
    }

    // Live draw verification: wall-cap v1 pediment cleavage bevel & spent brazier cinder crack emit unified moss-celadon token, 0 legacy blue-slate
    const pedProbe = createProbeCtx();
    drawThemedWallCapRelief(pedProbe.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(pedProbe.getSaveDepth()).toBe(0);
    const trimPrefix = `rgba(${trimRgb.r}, ${trimRgb.g}, ${trimRgb.b},`;
    expect(pedProbe.styles.some((s) => s.startsWith(trimPrefix))).toBe(true);
    expect(pedProbe.styles.some((s) => s.startsWith('rgba(74, 79, 86,'))).toBe(false);

    const spentProbe = createProbeCtx();
    drawSteleBrazierBeacon(spentProbe.ctx, 120, 120, 48, theme2, 'spent', 0, 0, 'visible');
    expect(spentProbe.getSaveDepth()).toBe(0);
    expect(spentProbe.styles).toContain(p2.wallTrimSubtle);
    expect(spentProbe.styles).not.toContain('#4A4F56');
  });

  it('2. [R23 Defect #3] upgrades 2F unlit stele brazier accents to crisp moonlit frost-aqua / ice-cyan with >= 75° hue pop, >= 1.9x saturation lift, strong CIELAB ΔE, and WCAG AAA >= 7:1 crystal contrast', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;

    // Must no longer be legacy desaturated sage camouflage
    expect(p2.accentDark).not.toBe('#2C423B');
    expect(p2.accentMid).not.toBe('#587A6D');
    expect(p2.accentBright).not.toBe('#8CB5A4');

    const darkHsv = hexToHsv(p2.accentDark);
    const midHsv = hexToHsv(p2.accentMid);
    const brightHsv = hexToHsv(p2.accentBright);
    const capHsv = hexToHsv(p2.wallCap);
    const washHsv = hexToHsv(p2.floorWash);
    const legacyBrightSat = hexToHsv('#8CB5A4').satPct;

    // All three accent tiers sit inside crisp moonlit frost-aqua / ice-cyan sector H in [172°, 188°]
    for (const [label, hsv] of [
      ['accentDark', darkHsv],
      ['accentMid', midHsv],
      ['accentBright', brightHsv],
    ] as const) {
      expect(hsv.hue, `2F ${label} H=${hsv.hue.toFixed(1)}° >= 172°`).toBeGreaterThanOrEqual(172);
      expect(hsv.hue, `2F ${label} H=${hsv.hue.toFixed(1)}° <= 188°`).toBeLessThanOrEqual(188);
    }

    // Hue separation >= 75° from BOTH 2F moss-celadon wallCap (#343E24) AND floorWash (#151F12)
    expect(circularHueGap(brightHsv.hue, capHsv.hue)).toBeGreaterThanOrEqual(75);
    expect(circularHueGap(brightHsv.hue, washHsv.hue)).toBeGreaterThanOrEqual(75);
    expect(circularHueGap(midHsv.hue, capHsv.hue)).toBeGreaterThanOrEqual(75);
    expect(circularHueGap(midHsv.hue, washHsv.hue)).toBeGreaterThanOrEqual(75);

    // High figure-ground saturation (>= 42% on accentBright, >= 45% on accentMid, >= 1.9x legacy #8CB5A4's 22.7%)
    expect(brightHsv.satPct, `S(accentBright)=${brightHsv.satPct.toFixed(1)}% >= 42%`).toBeGreaterThanOrEqual(42);
    expect(brightHsv.satPct, 'S(accentBright) >= 1.9x legacy #8CB5A4').toBeGreaterThanOrEqual(legacyBrightSat * 1.9);
    expect(midHsv.satPct, `S(accentMid)=${midHsv.satPct.toFixed(1)}% >= 45%`).toBeGreaterThanOrEqual(45);
    expect(darkHsv.satPct, `S(accentDark)=${darkHsv.satPct.toFixed(1)}% >= 45%`).toBeGreaterThanOrEqual(45);

    // Strong CIELAB ΔE pull off 2F moss-celadon stone & distinct from 4F corrode accent
    expect(deltaE(p2.accentBright, p2.wallCap), 'ΔE(accentBright, wallCap) >= 45').toBeGreaterThanOrEqual(45);
    expect(deltaE(p2.accentBright, p2.floorWash), 'ΔE(accentBright, floorWash) >= 55').toBeGreaterThanOrEqual(55);
    expect(deltaE(p2.accentBright, p2.floorBase), 'ΔE(accentBright, floorBase) >= 60').toBeGreaterThanOrEqual(60);
    expect(deltaE(p2.accentBright, FLOOR_THEMES[4].palette.accentBright), 'ΔE(2F vs 4F accentBright) >= 20').toBeGreaterThanOrEqual(20);
    expect(deltaE(p2.accentBright, PALETTE.jadeBright), 'ΔE(2F accentBright vs 1F jadeBright) >= 10').toBeGreaterThanOrEqual(10);

    // WCAG AAA (>= 7.0:1) hearth crystal contrast against dark bowl wallShadowInk across Normal + Machado P/D/T
    const brightRgb = hexToRgb(p2.accentBright);
    const midRgb = hexToRgb(p2.accentMid);
    const shadowRgb = hexToRgb(p2.wallShadowInk);
    const washRgb = hexToRgb(p2.floorWash);

    expect(contrastRatio(p2.accentBright, p2.wallShadowInk), 'accentBright vs wallShadowInk [Normal] >= 7.0').toBeGreaterThanOrEqual(7.0);
    for (const [modeName, matrix] of MACHADO_MODES) {
      expect(
        lumContrastRatio(cvdLuminance(brightRgb, matrix), cvdLuminance(shadowRgb, matrix)),
        `accentBright vs wallShadowInk [${modeName}] >= 7.0`,
      ).toBeGreaterThanOrEqual(7.0);
    }

    // Live unlit brazier check at trough (2.14) and peak (0.72): crystal pops against bowlGlow (>= 3.0) & dark bowl/floor (>= 7.0)
    const r = 48 * 0.25;
    for (const [label, t] of [
      ['trough', 2.14],
      ['peak', 0.72],
    ] as const) {
      const probe = createProbeCtx();
      drawSteleBrazierBeacon(probe.ctx, 120, 120, 48, theme2, 'unlit', t, 0, 'visible');
      expect(probe.getSaveDepth()).toBe(0);

      const outerHalo = probe.paints.find((p) => p.op === 'fill' && p.style === p2.accentMid && (p.radius ?? 0) > r * 1.05);
      const hearthGlow = probe.paints.find((p) => p.op === 'fill' && p.style === p2.accentMid && (p.radius ?? 999) < r * 0.6);
      const crystal = probe.paints.find((p) => p.op === 'fill' && p.style === p2.accentBright);
      const outerArcs = probe.paints.filter((p) => p.op === 'stroke' && p.style === p2.accentBright && (p.radius ?? 0) > r * 1.05);

      expect(outerHalo, `${label}: unlit outer halo`).toBeDefined();
      expect(outerHalo?.alpha ?? 1, `${label}: outer halo alpha <= 0.026`).toBeLessThanOrEqual(0.026);
      expect(hearthGlow, `${label}: unlit hearth glow`).toBeDefined();
      expect(crystal, `${label}: unlit hearth crystal`).toBeDefined();
      expect(outerArcs, `${label}: twin outer beckon arcs`).toHaveLength(2);

      const bowlGlowRgb = blendRgb(midRgb, shadowRgb, hearthGlow?.alpha ?? 0);
      const crystalCompRgb = blendRgb(brightRgb, bowlGlowRgb, crystal?.alpha ?? 0);
      expect(lumContrastRatio(rgbLuminance(crystalCompRgb), rgbLuminance(bowlGlowRgb)), `${label}: crystal vs bowlGlow [Normal] >= 3.0`).toBeGreaterThanOrEqual(3.0);
      expect(lumContrastRatio(rgbLuminance(crystalCompRgb), rgbLuminance(shadowRgb)), `${label}: crystal vs wallShadowInk [Normal] >= 7.0`).toBeGreaterThanOrEqual(7.0);
      expect(lumContrastRatio(rgbLuminance(crystalCompRgb), rgbLuminance(washRgb)), `${label}: crystal vs floorWash [Normal] >= 7.0`).toBeGreaterThanOrEqual(7.0);
      for (const [modeName, matrix] of MACHADO_MODES) {
        expect(
          lumContrastRatio(cvdLuminance(crystalCompRgb, matrix), cvdLuminance(bowlGlowRgb, matrix)),
          `${label}: crystal vs bowlGlow [${modeName}] >= 3.0`,
        ).toBeGreaterThanOrEqual(3.0);
        expect(
          lumContrastRatio(cvdLuminance(crystalCompRgb, matrix), cvdLuminance(shadowRgb, matrix)),
          `${label}: crystal vs wallShadowInk [${modeName}] >= 7.0`,
        ).toBeGreaterThanOrEqual(7.0);
      }
    }
  });

  it('3. preserves strict 3-layer 2F photometry (L <= 0.024 & CR >= 4.5:1 across all 19 foregrounds x Normal + Machado P/D/T), stacked room/corridor patina L <= 0.022, Tier-1 zero-churn & Floors 1/3/4/5 lock', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const tileSize = 48;

    // Measure live peak mist ribbon/filament alphas across full cycle
    const mistCell: readonly DungeonRenderCell[] = [makeCell(3, 3, { marker: 'sanctuary' })];
    let peakMistMidAlpha = 0;
    let peakMistFilAlpha = 0;
    for (let s = 0; s < 54; s += 1) {
      const rec = createProbeCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, mistCell, 0, 0, tileSize, theme2, s * 0.1, undefined, undefined, 640, 480);
      for (const p of rec.paints) {
        if (p.op === 'fill' && p.style === STELE_MIST_RIBBON_PIGMENT && p.alpha > peakMistMidAlpha) {
          peakMistMidAlpha = p.alpha;
        }
        if (p.op === 'stroke' && p.style === STELE_MIST_FILAMENT_PIGMENT && p.alpha > peakMistFilAlpha) {
          peakMistFilAlpha = p.alpha;
        }
      }
    }
    expect(peakMistMidAlpha).toBeGreaterThan(0.02);
    expect(peakMistFilAlpha).toBeGreaterThan(0.008);

    // Measure live peak unlit brazier outer halo alpha across full breath cycle
    const r = tileSize * 0.25;
    let peakUnlitHaloAlpha = 0;
    for (let s = 0; s < 32; s += 1) {
      const rec = createProbeCtx();
      drawSteleBrazierBeacon(rec.ctx, 120, 120, tileSize, theme2, 'unlit', s * 0.1, 0, 'visible');
      for (const p of rec.paints) {
        if (p.op === 'fill' && p.style === p2.accentMid && (p.radius ?? 0) > r * 1.05 && p.alpha > peakUnlitHaloAlpha) {
          peakUnlitHaloAlpha = p.alpha;
        }
      }
    }
    expect(peakUnlitHaloAlpha).toBeGreaterThan(0.02);
    expect(peakUnlitHaloAlpha).toBeLessThanOrEqual(0.026);

    // Measure live 2F vignette stops
    const vpRec = createProbeCtx();
    const minView: DungeonRenderView = {
      floor: 2,
      width: 5,
      height: 5,
      playerX: 2,
      playerY: 2,
      cells: [makeCell(2, 2)],
    };
    drawDungeonViewport(vpRec.ctx, minView, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
    const vig = vpRec.gradients.find((g) => g.kind === 'radial' && g.r0 > 0);
    expect(vig).toBeDefined();
    const stopMid = vig?.stops.find((s) => Math.abs(s.offset - 0.46) < 0.02);
    const stopDark = vig?.stops.find((s) => Math.abs(s.offset - 0.66) < 0.02);
    const vigMidAlpha = stopMid !== undefined ? parseRgbaAlpha(stopMid.color) : 0;
    const vigDarkAlpha = stopDark !== undefined ? parseRgbaAlpha(stopDark.color) : 0;
    expect(vigMidAlpha).toBeGreaterThan(0.01);
    expect(vigDarkAlpha).toBeGreaterThan(0.05);

    const floorBaseRgb = hexToRgb(p2.floorBase);
    const floorWashRgb = hexToRgb(p2.floorWash);
    const wallCapLum = rgbLuminance(hexToRgb(p2.wallCap));
    const accentMidRgb = hexToRgb(p2.accentMid);
    const accentDarkRgb = hexToRgb(p2.accentDark);
    const mistRibbonRgb = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const mistFilamentRgb = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);
    const sideLichenRgb = blendRgb(accentMidRgb, floorBaseRgb, 0.12);

    const buildStacks = (base: Rgb): readonly (readonly [string, Rgb])[] => {
      const mistOnly = blendRgb(mistFilamentRgb, blendRgb(mistRibbonRgb, base, peakMistMidAlpha), peakMistFilAlpha);
      const mistPlusUnlit = blendRgb(accentMidRgb, mistOnly, peakUnlitHaloAlpha);
      return [
        ['mist+unlit', mistPlusUnlit],
        ['mist+unlit+vigMid', blendRgb(accentMidRgb, mistPlusUnlit, vigMidAlpha)],
        ['mist+unlit+vigDark', blendRgb(accentDarkRgb, mistPlusUnlit, vigDarkAlpha)],
      ];
    };

    const all19Fg: readonly (readonly [string, Rgb])[] = [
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
      ['wallRimColor', hexToRgb(p2.wallRimColor)],
      ['elMetal', hexToRgb(PALETTE.elMetal)],
      ['elWood', hexToRgb(PALETTE.elWood)],
      ['elWater', hexToRgb(PALETTE.elWater)],
      ['elFire', hexToRgb(PALETTE.elFire)],
      ['elEarth', hexToRgb(PALETTE.elEarth)],
    ];

    for (const [baseName, baseRgb] of [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
      ['sideLichen', sideLichenRgb],
    ] as const) {
      for (const [stackLabel, bgRgb] of buildStacks(baseRgb)) {
        const bgLum = rgbLuminance(bgRgb);
        expect(bgLum, `${baseName}:${stackLabel} L=${bgLum.toFixed(5)} <= 0.024`).toBeLessThanOrEqual(0.024);
        if (baseName === 'floorWash') {
          expect(bgLum, `${baseName}:${stackLabel} < 0.65*wallCap`).toBeLessThan(wallCapLum * 0.65);
        }
        for (const [fgName, fgRgb] of all19Fg) {
          expect(
            lumContrastRatio(rgbLuminance(fgRgb), bgLum),
            `${baseName}:${stackLabel} vs ${fgName} [Normal] >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
          for (const [modeName, matrix] of MACHADO_MODES) {
            expect(
              lumContrastRatio(cvdLuminance(fgRgb, matrix), cvdLuminance(bgRgb, matrix)),
              `${baseName}:${stackLabel} vs ${fgName} [${modeName}] >= 4.5`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }

    // Stacked 2F room plaque & corridor curb celadon patina stay strictly <= 0.022 L and >= 4.5:1 Normal + Machado P/D/T
    for (const [label, stackedRgb] of [
      ['roomPlaque(ad@0.16->am@0.08)', blendRgb(accentMidRgb, blendRgb(accentDarkRgb, floorWashRgb, 0.16), 0.08)],
      ['corridorCurb(ad@0.20->am@0.06)', blendRgb(accentMidRgb, blendRgb(accentDarkRgb, floorWashRgb, 0.2), 0.06)],
    ] as const) {
      const lum = rgbLuminance(stackedRgb);
      expect(lum, `${label} L=${lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      for (const [fgName, fgRgb] of all19Fg) {
        expect(lumContrastRatio(rgbLuminance(fgRgb), lum), `${label} vs ${fgName} [Normal] >= 4.5`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of MACHADO_MODES) {
          expect(
            lumContrastRatio(cvdLuminance(fgRgb, matrix), cvdLuminance(stackedRgb, matrix)),
            `${label} vs ${fgName} [${modeName}] >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Tier-1 zero-allocation pre-registration for all 4 updated 2F tokens
    const updatedTokens = [p2.wallTrimSubtle, p2.accentDark, p2.accentMid, p2.accentBright] as const;
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDelSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const hex of updatedTokens) {
        const { r: cr, g: cg, b: cb } = hexToRgb(hex);
        expect(withAlpha(hex, 0.413)).toBe(`rgba(${cr}, ${cg}, ${cb}, 0.413)`);
      }
      expect(mapSetSpy, 'updated 2F tokens must hit Tier-1 PALETTE_ALPHA_TABLES with 0 Map.set writes').toHaveBeenCalledTimes(0);
      expect(mapDelSpy, 'updated 2F tokens must trigger 0 Map.delete evictions').toHaveBeenCalledTimes(0);
    } finally {
      mapSetSpy.mockRestore();
      mapDelSpy.mockRestore();
    }

    // Floors 1/3/4/5 palette tokens remain 100% locked untouched
    const lockedOtherFloors: readonly (readonly [Exclude<FloorNumber, 2>, string, string])[] = [
      [1, PALETTE.borderSubtle, PALETTE.jadeBright],
      [3, '#5B4635', PALETTE.amberPrimary],
      [4, '#2A4F4A', PALETTE.clanCorrode],
      [5, '#4E3B63', PALETTE.clanEcho],
    ];
    for (const [floor, expectedTrim, expectedBright] of lockedOtherFloors) {
      expect(FLOOR_THEMES[floor].palette.wallTrimSubtle).toBe(expectedTrim);
      expect(FLOOR_THEMES[floor].palette.accentBright).toBe(expectedBright);
    }
  });

  it('4. enforces static redline & zero-allocation hygiene across src/render/floorThemes.ts', () => {
    const src = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    const shadowToken = 'shadow' + 'Blur';
    const bareGlobalAlphaRe = new RegExp('\\.' + 'global' + 'Alpha\\b');
    const tsIgnoreToken = '@' + 'ts-ignore';
    const tsExpectErrorToken = '@' + 'ts-expect-error';
    const eslintDisableToken = 'eslint-' + 'disable';

    expect(codeOnly.includes(shadowToken), '0 shadow-blur in floorThemes.ts').toBe(false);
    expect(bareGlobalAlphaRe.test(codeOnly), '0 bare alpha writes in floorThemes.ts').toBe(false);
    expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly), '0 loose any in floorThemes.ts').toBe(false);
    expect(src.includes(tsIgnoreToken), '0 ts-ignore directives in floorThemes.ts').toBe(false);
    expect(src.includes(tsExpectErrorToken), '0 ts-expect-error directives in floorThemes.ts').toBe(false);
    expect(src.includes(eslintDisableToken), '0 lint-disable directives in floorThemes.ts').toBe(false);
    expect(/[\w)\]]!\s*[.[,;)]/.test(codeOnly), '0 postfix bang assertions in floorThemes.ts').toBe(false);

    const lowerSrc = src.toLowerCase();
    const forbiddenTerms = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];
    for (const term of forbiddenTerms) {
      expect(lowerSrc.includes(term), '0 forbidden terms in floorThemes.ts').toBe(false);
    }
  });
});
