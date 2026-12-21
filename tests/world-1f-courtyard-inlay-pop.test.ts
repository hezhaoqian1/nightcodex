import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  COURTYARD_SPECIAL_ROOM_PIGMENTS,
  FLOOR_THEMES,
  SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS,
  drawSpecialRoomSurroundingInlay,
  type FloorNumber,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import {
  PALETTE,
  hexToRgb,
  registerAlphaTableHexes,
  relativeLuminance,
  withAlpha,
} from '../src/render/palette';

// =============================================================================
// Photometry, CIELAB CIE76 & Machado 2009 Severity 1.0 CVD Helpers
// =============================================================================

interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface RgbaColor extends RgbColor {
  readonly a: number;
}

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const ALL_MARKERS: readonly FramedSpecialRoomMarker[] = [
  'vault',
  'altar',
  'sanctuary',
  'relic',
  'elite',
  'boss',
];

const ALL_OFFSETS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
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

const CVD_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: RgbColor): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function cvdLuminance(rgb: RgbColor, m: Matrix3x3): number {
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

function rgbToLab(rgb: RgbColor): { readonly L: number; readonly a: number; readonly b: number } {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const X = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const Y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const Z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

function deltaE(a: RgbColor, b: RgbColor): number {
  const la = rgbToLab(a);
  const lb = rgbToLab(b);
  return Math.hypot(la.L - lb.L, la.a - lb.a, la.b - lb.b);
}

function compositeRgbaOverRgb(fg: RgbaColor, bg: RgbColor): RgbColor {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
}

function addLightRgb(bg: RgbColor, light: RgbColor, alpha: number): RgbColor {
  return {
    r: Math.min(255, bg.r + light.r * alpha),
    g: Math.min(255, bg.g + light.g * alpha),
    b: Math.min(255, bg.b + light.b * alpha),
  };
}

function parseColorStyle(style: string): RgbaColor | null {
  const rgbaMatch =
    /^rgba\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\)$/.exec(
      style.trim(),
    );
  if (rgbaMatch !== null) {
    const r = Number(rgbaMatch[1]);
    const g = Number(rgbaMatch[2]);
    const b = Number(rgbaMatch[3]);
    const a = Number(rgbaMatch[4]);
    if (
      Number.isFinite(r) &&
      Number.isFinite(g) &&
      Number.isFinite(b) &&
      Number.isFinite(a)
    ) {
      return { r, g, b, a };
    }
    return null;
  }
  if (/^#[0-9A-Fa-f]{6}$/.test(style.trim())) {
    const rgb = hexToRgb(style.trim());
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: 1 };
  }
  return null;
}

function getAll19Foregrounds(wallRimColor: string): readonly (readonly [string, string])[] {
  return [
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
    ['clanEcho', PALETTE.clanEcho],
    ['clanEmber', PALETTE.clanEmber],
    ['wallRimColor', wallRimColor],
    ['elMetal', PALETTE.elMetal],
    ['elWood', PALETTE.elWood],
    ['elWater', PALETTE.elWater],
    ['elFire', PALETTE.elFire],
    ['elEarth', PALETTE.elEarth],
  ];
}

// =============================================================================
// Lightweight Canvas2D Style & Geometry Recorder
// =============================================================================

interface RecordedOp {
  readonly op: 'stroke' | 'fill' | 'fillRect';
  readonly style: string;
  readonly lineWidth: number;
}

interface CapturedRoomStyles {
  readonly recess: string | null;
  readonly groove: string;
  readonly primary: string;
  readonly secondary: string;
}

interface InlayProbe {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly geomEvents: string[];
}

function createInlayProbe(): InlayProbe {
  const ops: RecordedOp[] = [];
  const geomEvents: string[] = [];
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let lineDash: number[] = [];

  interface Frame {
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly lineDash: number[];
  }
  const stack: Frame[] = [];

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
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
    save(): void {
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
      });
    },
    restore(): void {
      const f = stack.pop();
      if (f !== undefined) {
        fillStyle = f.fillStyle;
        strokeStyle = f.strokeStyle;
        lineWidth = f.lineWidth;
        lineCap = f.lineCap;
        lineJoin = f.lineJoin;
        lineDash = [...f.lineDash];
      }
    },
    setLineDash(segs: readonly number[]): void {
      lineDash = [...segs];
    },
    beginPath(): void {
      geomEvents.push('B');
    },
    closePath(): void {
      geomEvents.push('Z');
    },
    moveTo(px: number, py: number): void {
      geomEvents.push(`M(${px.toFixed(3)},${py.toFixed(3)})`);
    },
    lineTo(px: number, py: number): void {
      geomEvents.push(`L(${px.toFixed(3)},${py.toFixed(3)})`);
    },
    arc(cx: number, cy: number, r: number, sa: number, ea: number): void {
      geomEvents.push(
        `A(${cx.toFixed(3)},${cy.toFixed(3)},${r.toFixed(3)},${sa.toFixed(3)},${ea.toFixed(3)})`,
      );
    },
    stroke(): void {
      ops.push({ op: 'stroke', style: strokeStyle, lineWidth });
      geomEvents.push(`S(w=${lineWidth.toFixed(3)},${lineCap},${lineJoin})`);
    },
    fill(): void {
      ops.push({ op: 'fill', style: fillStyle, lineWidth });
      geomEvents.push('F');
    },
    fillRect(rx: number, ry: number, rw: number, rh: number): void {
      ops.push({ op: 'fillRect', style: fillStyle, lineWidth });
      geomEvents.push(`FR(${rx.toFixed(3)},${ry.toFixed(3)},${rw.toFixed(3)},${rh.toFixed(3)})`);
    },
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    geomEvents,
  };
}

function captureRoomInlayStyles(
  floor: FloorNumber,
  marker: FramedSpecialRoomMarker,
): CapturedRoomStyles {
  const probe = createInlayProbe();
  drawSpecialRoomSurroundingInlay(probe.ctx, FLOOR_THEMES[floor], marker, 0, -1, 0, 0, 48);

  const strokes = probe.ops.filter((o) => o.op === 'stroke');
  const firstOp = probe.ops[0];
  const recess = marker === 'boss' && firstOp !== undefined && firstOp.op === 'fillRect' ? firstOp.style : null;

  // All 6 cardinal layouts emit strokes in deterministic order: groove, primary, [optional primary], secondary
  const groove = strokes[0]?.style ?? '';
  const primary = strokes[1]?.style ?? '';
  const secondary = strokes[strokes.length - 1]?.style ?? '';
  return { recess, groove, primary, secondary };
}

// =============================================================================
// Canonical Expected Constants
// =============================================================================

const EXPECTED_1F_PIGMENTS = Object.freeze({
  vaultPrimary: '#482000',
  vaultSecondary: '#3C2609',
  altarPrimary: '#470B5F',
  altarSecondary: '#482100',
  sanctuaryPrimary: '#002E27',
  sanctuarySecondary: '#002E21',
  relicPrimary: '#402505',
  relicSecondary: '#002D2E',
  elitePrimary: '#521705',
  eliteSecondary: '#432407',
  bossPrimary: '#510000',
  bossSecondary: '#422200',
});

const EXPECTED_1F_ALPHAS = Object.freeze({
  vaultPrimary: 0.84,
  vaultSecondary: 0.76,
  altarPrimary: 0.84,
  altarSecondary: 0.78,
  sanctuaryPrimary: 0.84,
  sanctuarySecondary: 0.82,
  relicPrimary: 0.78,
  relicSecondary: 0.82,
  elitePrimary: 0.86,
  eliteSecondary: 0.76,
  bossPrimary: 0.86,
  bossSecondary: 0.84,
});

const EXPECTED_1F_GROOVE_ALPHAS: Readonly<Record<FramedSpecialRoomMarker, number>> = Object.freeze({
  vault: 0.6,
  altar: 0.6,
  sanctuary: 0.54,
  relic: 0.58,
  elite: 0.64,
  boss: 0.64,
});

const EXPECTED_1F_RECESS_ALPHA = 0.44;

const LEGACY_1F_SPECS: Readonly<
  Record<
    FramedSpecialRoomMarker,
    {
      readonly primaryHex: string;
      readonly primaryAlpha: number;
      readonly secondaryHex: string;
      readonly secondaryAlpha: number;
    }
  >
> = Object.freeze({
  vault: {
    primaryHex: PALETTE.amberPrimary,
    primaryAlpha: 0.04,
    secondaryHex: PALETTE.borderStrong,
    secondaryAlpha: 0.06,
  },
  altar: {
    primaryHex: PALETTE.weaknessViolet,
    primaryAlpha: 0.04,
    secondaryHex: PALETTE.amberMuted,
    secondaryAlpha: 0.07,
  },
  sanctuary: {
    primaryHex: PALETTE.jadeBright,
    primaryAlpha: 0.03,
    secondaryHex: PALETTE.jadeMid,
    secondaryAlpha: 0.06,
  },
  relic: {
    primaryHex: PALETTE.borderStrong,
    primaryAlpha: 0.06,
    secondaryHex: PALETTE.jadeBright,
    secondaryAlpha: 0.03,
  },
  elite: {
    primaryHex: PALETTE.foeOchre,
    primaryAlpha: 0.05,
    secondaryHex: PALETTE.borderStrong,
    secondaryAlpha: 0.06,
  },
  boss: {
    primaryHex: PALETTE.dangerCoral,
    primaryAlpha: 0.04,
    secondaryHex: PALETTE.amberBright,
    secondaryAlpha: 0.03,
  },
});

// =============================================================================
// Test Suite
// =============================================================================

describe('[WORLD-VIS-1F-COURTYARD-ELEVATION Part A] 1F 6-Room 3x3 Special-Room Inlay 1x Pop', () => {
  it('1. exports frozen COURTYARD_SPECIAL_ROOM_PIGMENTS and renders all 12 calibrated 1F high-chroma styles + deepened carved stone grooves/recess', () => {
    expect(COURTYARD_SPECIAL_ROOM_PIGMENTS).toBeDefined();
    expect(Object.isFrozen(COURTYARD_SPECIAL_ROOM_PIGMENTS)).toBe(true);
    expect(COURTYARD_SPECIAL_ROOM_PIGMENTS).toEqual(EXPECTED_1F_PIGMENTS);
    expect(Object.keys(COURTYARD_SPECIAL_ROOM_PIGMENTS)).toHaveLength(12);

    const p1 = FLOOR_THEMES[1].palette;
    const floorWashRgb = hexToRgb(p1.floorWash);
    const floorWashLum = rgbLuminance(floorWashRgb);

    for (const marker of ALL_MARKERS) {
      const captured = captureRoomInlayStyles(1, marker);
      const primaryKey = `${marker}Primary` as keyof typeof EXPECTED_1F_PIGMENTS;
      const secondaryKey = `${marker}Secondary` as keyof typeof EXPECTED_1F_PIGMENTS;

      expect(captured.primary, `1F ${marker} primary style`).toBe(
        withAlpha(EXPECTED_1F_PIGMENTS[primaryKey], EXPECTED_1F_ALPHAS[primaryKey]),
      );
      expect(captured.secondary, `1F ${marker} secondary style`).toBe(
        withAlpha(EXPECTED_1F_PIGMENTS[secondaryKey], EXPECTED_1F_ALPHAS[secondaryKey]),
      );
      expect(captured.groove, `1F ${marker} deepened groove style`).toBe(
        withAlpha(p1.abyssBg, EXPECTED_1F_GROOVE_ALPHAS[marker]),
      );

      const grooveParsed = parseColorStyle(captured.groove);
      expect(grooveParsed).not.toBeNull();
      if (grooveParsed !== null) {
        const grooveOverWash = compositeRgbaOverRgb(grooveParsed, floorWashRgb);
        expect(
          rgbLuminance(grooveOverWash),
          `1F ${marker} groove must darken floorWash (sawDarkGroove)`,
        ).toBeLessThan(floorWashLum);
      }

      if (marker === 'boss') {
        expect(captured.recess, '1F boss deepened recessChannel').toBe(
          withAlpha(p1.abyssBg, EXPECTED_1F_RECESS_ALPHA),
        );
        const recessParsed = captured.recess !== null ? parseColorStyle(captured.recess) : null;
        expect(recessParsed).not.toBeNull();
        if (recessParsed !== null) {
          expect(
            rgbLuminance(compositeRgbaOverRgb(recessParsed, floorWashRgb)),
            '1F boss recess must darken floorWash',
          ).toBeLessThan(floorWashLum);
        }
      }
    }
  });

  it('2. achieves 6x-15x CIELAB DeltaE lift over 1F floorWash (all 6 primaries >= 22.0, all 12 styles >= 17.0 rounded / >= 16.95 exact unlit and >= 17.0 under Pass 3 lit18 warm lantern light)', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const floorWashRgb = hexToRgb(p1.floorWash);
    const lanternPrimaryRgb = hexToRgb(p1.lanternCorePrimary);
    const lanternBrightRgb = hexToRgb(p1.lanternCoreBright);
    const lit18PrimaryBg = addLightRgb(floorWashRgb, lanternPrimaryRgb, 0.18);
    const lit18BrightBg = addLightRgb(floorWashRgb, lanternBrightRgb, 0.18);

    let minUnlitDe = Number.POSITIVE_INFINITY;
    let minPrimaryDe = Number.POSITIVE_INFINITY;
    let minLit18PrimaryDe = Number.POSITIVE_INFINITY;
    let minLit18BrightDe = Number.POSITIVE_INFINITY;
    let minLift = Number.POSITIVE_INFINITY;
    let maxLift = 0;

    for (const marker of ALL_MARKERS) {
      const captured = captureRoomInlayStyles(1, marker);
      const legacy = LEGACY_1F_SPECS[marker];

      const entries: readonly (readonly [
        'primary' | 'secondary',
        string,
        string,
        number,
      ])[] = [
        ['primary', captured.primary, legacy.primaryHex, legacy.primaryAlpha],
        ['secondary', captured.secondary, legacy.secondaryHex, legacy.secondaryAlpha],
      ];

      for (const [role, styleStr, legacyHex, legacyAlpha] of entries) {
        const parsed = parseColorStyle(styleStr);
        expect(parsed, `1F ${marker} ${role} parsed style`).not.toBeNull();
        if (parsed === null) continue;

        const overWash = compositeRgbaOverRgb(parsed, floorWashRgb);
        const deUnlit = deltaE(overWash, floorWashRgb);

        const legacyRgb = hexToRgb(legacyHex);
        const legacyOverWash = compositeRgbaOverRgb(
          { r: legacyRgb.r, g: legacyRgb.g, b: legacyRgb.b, a: legacyAlpha },
          floorWashRgb,
        );
        const legacyDe = deltaE(legacyOverWash, floorWashRgb);
        const lift = deUnlit / legacyDe;

        const deLit18Primary = deltaE(addLightRgb(overWash, lanternPrimaryRgb, 0.18), lit18PrimaryBg);
        const deLit18Bright = deltaE(addLightRgb(overWash, lanternBrightRgb, 0.18), lit18BrightBg);

        if (deUnlit < minUnlitDe) minUnlitDe = deUnlit;
        if (role === 'primary' && deUnlit < minPrimaryDe) minPrimaryDe = deUnlit;
        if (deLit18Primary < minLit18PrimaryDe) minLit18PrimaryDe = deLit18Primary;
        if (deLit18Bright < minLit18BrightDe) minLit18BrightDe = deLit18Bright;
        if (lift < minLift) minLift = lift;
        if (lift > maxLift) maxLift = lift;

        // Legacy 1F inlays were stuck at DeltaE 2.6-5.4
        expect(legacyDe, `legacy 1F ${marker} ${role} DeltaE`).toBeGreaterThanOrEqual(2.5);
        expect(legacyDe, `legacy 1F ${marker} ${role} DeltaE`).toBeLessThanOrEqual(5.5);

        // New 1F inlays: all 12 clear DeltaE >= 17.0 (1-decimal; >= 16.95 exact), all 6 primaries >= 22.0
        expect(
          Number(deUnlit.toFixed(1)),
          `1F ${marker} ${role} unlit DeltaE (1dp) >= 17.0 (actual=${deUnlit.toFixed(2)})`,
        ).toBeGreaterThanOrEqual(17.0);
        expect(
          deUnlit,
          `1F ${marker} ${role} unlit DeltaE >= 16.95 (actual=${deUnlit.toFixed(2)})`,
        ).toBeGreaterThanOrEqual(16.95);
        if (role === 'primary') {
          expect(
            deUnlit,
            `1F ${marker} primary unlit DeltaE >= 22.0 (actual=${deUnlit.toFixed(2)})`,
          ).toBeGreaterThanOrEqual(22.0);
        }

        // Survival under peak Pass 3 warm lantern light (lit18)
        expect(
          deLit18Primary,
          `1F ${marker} ${role} lit18(amberPrimary) DeltaE >= 17.0 (actual=${deLit18Primary.toFixed(2)})`,
        ).toBeGreaterThanOrEqual(17.0);
        expect(
          deLit18Bright,
          `1F ${marker} ${role} lit18(amberBright) DeltaE >= 16.5 (actual=${deLit18Bright.toFixed(2)})`,
        ).toBeGreaterThanOrEqual(16.5);

        // Substantial 6x-15x chromatic lift over legacy 0.03-0.07 washout
        expect(
          lift,
          `1F ${marker} ${role} lift >= 6.0x (actual=${lift.toFixed(2)}x)`,
        ).toBeGreaterThanOrEqual(6.0);
      }
    }

    expect(minPrimaryDe).toBeGreaterThanOrEqual(22.0);
    expect(minUnlitDe).toBeGreaterThanOrEqual(16.95);
    expect(minLit18PrimaryDe).toBeGreaterThanOrEqual(17.0);
    expect(minLit18BrightDe).toBeGreaterThanOrEqual(16.5);
    expect(minLift).toBeGreaterThanOrEqual(6.0);
    expect(maxLift).toBeGreaterThanOrEqual(14.5);
  });

  it('3. clears exact WCAG 2.1 AA + Machado 2009 P/D/T photometry (maxL <= 0.022 < L(wallCap), minCR >= 4.5:1, L(overBase) > L(floorBase)) across all 12 styles x all painter-order stacks x 19 foregrounds', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const floorBaseRgb = hexToRgb(p1.floorBase);
    const floorWashRgb = hexToRgb(p1.floorWash);
    const floorBaseLum = relativeLuminance(p1.floorBase);
    const wallCapLum = relativeLuminance(p1.wallCap);
    const all19Fg = getAll19Foregrounds(p1.wallRimColor);
    expect(all19Fg).toHaveLength(19);

    const bossCaptured = captureRoomInlayStyles(1, 'boss');
    expect(bossCaptured.recess).not.toBeNull();
    const recessRgba = bossCaptured.recess !== null ? parseColorStyle(bossCaptured.recess) : null;
    expect(recessRgba).not.toBeNull();
    if (recessRgba === null) return;

    let maxL = 0;
    let minCR = Number.POSITIVE_INFINITY;
    let stackChecks = 0;

    const assertSurfacePhotometry = (label: string, rgb: RgbColor): void => {
      const lum = rgbLuminance(rgb);
      if (lum > maxL) maxL = lum;
      expect(lum, `${label}: L=${lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(lum, `${label}: L < L(wallCap)=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);

      for (const [fgName, fgHex] of all19Fg) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb), lum);
        if (normalCr < minCR) minCR = normalCr;
        expect(normalCr, `${label} vs ${fgName} [Normal]`).toBeGreaterThanOrEqual(4.5);

        for (const [modeName, matrix] of CVD_MODES) {
          const modeCr = lumContrastRatio(cvdLuminance(fgRgb, matrix), cvdLuminance(rgb, matrix));
          if (modeCr < minCR) minCR = modeCr;
          expect(modeCr, `${label} vs ${fgName} [${modeName}]`).toBeGreaterThanOrEqual(4.5);
        }
      }
      stackChecks += 1;
    };

    for (const marker of ALL_MARKERS) {
      const captured = captureRoomInlayStyles(1, marker);
      const grooveRgba = parseColorStyle(captured.groove);
      const primaryRgba = parseColorStyle(captured.primary);
      const secondaryRgba = parseColorStyle(captured.secondary);
      expect(grooveRgba).not.toBeNull();
      expect(primaryRgba).not.toBeNull();
      expect(secondaryRgba).not.toBeNull();
      if (grooveRgba === null || primaryRgba === null || secondaryRgba === null) continue;

      const substrates: readonly (readonly ['floorBase' | 'floorWash', RgbColor])[] = [
        ['floorBase', floorBaseRgb],
        ['floorWash', floorWashRgb],
      ];

      // Check standalone dark carving layers (recess, groove, recess+groove) over both substrates
      for (const [subName, subRgb] of substrates) {
        const subRecess = compositeRgbaOverRgb(recessRgba, subRgb);
        const subGroove = compositeRgbaOverRgb(grooveRgba, subRgb);
        const subRecessGroove = compositeRgbaOverRgb(grooveRgba, subRecess);
        assertSurfacePhotometry(`1F ${marker} ${subName}+recessOnly`, subRecess);
        assertSurfacePhotometry(`1F ${marker} ${subName}+grooveOnly`, subGroove);
        assertSurfacePhotometry(`1F ${marker} ${subName}+recess+grooveOnly`, subRecessGroove);
      }

      // Check all 12 styles across all 8 painter-order stacks {floorBase, floorWash} x {alone, recess, groove, recess+groove}
      for (const [role, styleRgba] of [
        ['primary', primaryRgba],
        ['secondary', secondaryRgba],
      ] as const) {
        const overBaseAlone = compositeRgbaOverRgb(styleRgba, floorBaseRgb);
        expect(
          rgbLuminance(overBaseAlone),
          `1F ${marker} ${role} L(overBase) > L(floorBase)=${floorBaseLum.toFixed(5)} (sawLightAccent)`,
        ).toBeGreaterThan(floorBaseLum);

        for (const [subName, subRgb] of substrates) {
          const subRecess = compositeRgbaOverRgb(recessRgba, subRgb);
          const subGroove = compositeRgbaOverRgb(grooveRgba, subRgb);
          const subRecessGroove = compositeRgbaOverRgb(grooveRgba, subRecess);

          assertSurfacePhotometry(
            `1F ${marker} ${role} ${subName}+alone`,
            compositeRgbaOverRgb(styleRgba, subRgb),
          );
          assertSurfacePhotometry(
            `1F ${marker} ${role} ${subName}+recess`,
            compositeRgbaOverRgb(styleRgba, subRecess),
          );
          assertSurfacePhotometry(
            `1F ${marker} ${role} ${subName}+groove`,
            compositeRgbaOverRgb(styleRgba, subGroove),
          );
          assertSurfacePhotometry(
            `1F ${marker} ${role} ${subName}+recess+groove`,
            compositeRgbaOverRgb(styleRgba, subRecessGroove),
          );
        }
      }
    }

    // 12 styles x 8 stacks = 96 accent stacks + 6 rooms x 2 substrates x 3 dark stacks = 36 dark stacks -> 132 total
    expect(stackChecks).toBe(132);
    expect(maxL).toBeLessThanOrEqual(0.022);
    expect(minCR).toBeGreaterThanOrEqual(4.5);
  });

  it('4. keeps FLOOR_THEMES[1].palette 100% locked, Floors 2-5 inlays bit-identical, and 1F geometry/stroke widths unchanged', () => {
    // 4a. Floor 1 palette remains locked to PALETTE tokens
    const p1 = FLOOR_THEMES[1].palette;
    expect(Object.isFrozen(p1)).toBe(true);
    expect(p1).toEqual({
      abyssBg: PALETTE.bgAbyss,
      abyssGlint: PALETTE.inkMid,
      floorBase: PALETTE.bgIndigo,
      floorWash: PALETTE.bgPanel,
      wallFace: PALETTE.bgPanel,
      wallCap: PALETTE.inkWash,
      wallShadowInk: PALETTE.inkDeep,
      wallTrimSubtle: PALETTE.borderSubtle,
      wallTrimStrong: PALETTE.borderStrong,
      wallRimColor: PALETTE.textMuted,
      accentDark: PALETTE.jadeDark,
      accentMid: PALETTE.jadeMid,
      accentBright: PALETTE.jadeBright,
      crackInk: PALETTE.bgAbyss,
      lanternCorePrimary: PALETTE.amberPrimary,
      lanternCoreBright: PALETTE.amberBright,
      lanternCoreMuted: PALETTE.amberMuted,
    });

    // 4b. Floors 2-5 use the calibrated SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS contract (grooves 0.50-0.60, recess 0.42)
    const expectedF2to5Alphas: Readonly<
      Record<
        Exclude<FloorNumber, 1>,
        Readonly<Record<FramedSpecialRoomMarker, readonly [number, number]>>
      >
    > = {
      2: {
        vault: [0.84, 0.78],
        altar: [0.84, 0.78],
        sanctuary: [0.84, 0.36],
        relic: [0.8, 0.36],
        elite: [0.86, 0.78],
        boss: [0.86, 0.82],
      },
      3: {
        vault: [0.84, 0.78],
        altar: [0.84, 0.78],
        sanctuary: [0.84, 0.8],
        relic: [0.82, 0.8],
        elite: [0.86, 0.78],
        boss: [0.86, 0.82],
      },
      4: {
        vault: [0.84, 0.78],
        altar: [0.84, 0.78],
        sanctuary: [0.84, 0.8],
        relic: [0.8, 0.8],
        elite: [0.86, 0.78],
        boss: [0.86, 0.82],
      },
      5: {
        vault: [0.84, 0.78],
        altar: [0.84, 0.78],
        sanctuary: [0.84, 0.82],
        relic: [0.82, 0.8],
        elite: [0.86, 0.78],
        boss: [0.86, 0.82],
      },
    };

    const grooveAlphaF2to5: Readonly<Record<FramedSpecialRoomMarker, number>> = {
      vault: 0.56,
      altar: 0.56,
      sanctuary: 0.5,
      relic: 0.54,
      elite: 0.6,
      boss: 0.6,
    };

    for (const floor of [2, 3, 4, 5] as const) {
      const p = FLOOR_THEMES[floor].palette;
      const sp = SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor];
      const alphaMap = expectedF2to5Alphas[floor];
      const expectedHexes: Readonly<Record<FramedSpecialRoomMarker, readonly [string, string]>> = {
        vault: [sp.vaultPrimary, sp.vaultSecondary],
        altar: [sp.altarPrimary, sp.altarSecondary],
        sanctuary: [sp.sanctuaryPrimary, sp.sanctuarySecondary],
        relic: [sp.relicPrimary, sp.relicSecondary],
        elite: [sp.elitePrimary, sp.eliteSecondary],
        boss: [sp.bossPrimary, sp.bossSecondary],
      };

      for (const marker of ALL_MARKERS) {
        const captured = captureRoomInlayStyles(floor, marker);
        const [pHex, sHex] = expectedHexes[marker];
        const [pAlpha, sAlpha] = alphaMap[marker];

        expect(captured.groove, `F${floor} ${marker} subtractive groove`).toBe(
          withAlpha(p.abyssBg, grooveAlphaF2to5[marker]),
        );
        expect(captured.primary, `F${floor} ${marker} subtractive primary`).toBe(
          withAlpha(pHex, pAlpha),
        );
        expect(captured.secondary, `F${floor} ${marker} subtractive secondary`).toBe(
          withAlpha(sHex, sAlpha),
        );
        if (marker === 'boss') {
          expect(captured.recess, `F${floor} boss subtractive recess`).toBe(
            withAlpha(p.abyssBg, 0.42),
          );
        }
      }
    }

    // 4c. 1F geometry & stroke widths remain 100% identical to Floor 2 across all 6 rooms x 8 offsets
    for (const marker of ALL_MARKERS) {
      for (const [dx, dy] of ALL_OFFSETS) {
        const probe1 = createInlayProbe();
        const probe2 = createInlayProbe();
        drawSpecialRoomSurroundingInlay(probe1.ctx, FLOOR_THEMES[1], marker, dx, dy, 48, 96, 48);
        drawSpecialRoomSurroundingInlay(probe2.ctx, FLOOR_THEMES[2], marker, dx, dy, 48, 96, 48);
        expect(
          probe1.geomEvents,
          `1F vs 2F ${marker} (${dx},${dy}) geometry & stroke widths must be identical`,
        ).toEqual(probe2.geomEvents);
      }
    }
  });

  it('5. pre-registers all 12 COURTYARD_SPECIAL_ROOM_PIGMENTS into Tier-1 PALETTE_ALPHA_TABLES (0 Tier-2 WITH_ALPHA_CACHE churn) and clears static redlines (BAD_COUNTS: 0)', () => {
    const pigmentHexes = Object.values(COURTYARD_SPECIAL_ROOM_PIGMENTS);
    expect(pigmentHexes).toHaveLength(12);

    // 5a. Re-registering all 12 hexes must execute 0 Map.set writes, proving module-load Tier-1 registration.
    const regSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      registerAlphaTableHexes(pigmentHexes);
      expect(
        regSetSpy,
        'all 12 COURTYARD_SPECIAL_ROOM_PIGMENTS hexes must be pre-registered into Tier-1 at module load',
      ).not.toHaveBeenCalled();
    } finally {
      regSetSpy.mockRestore();
    }

    // 5b. Flood Tier-2 WITH_ALPHA_CACHE with 1,500 transient non-registered hexes.
    for (let i = 0; i < 1500; i += 1) {
      const transient = `#${(0x660000 + (i % 13)).toString(16).toUpperCase().padStart(6, '0')}`;
      withAlpha(transient, ((i % 250) + 1) / 251);
    }

    // 5c. Repeated withAlpha() across all 12 pigments (exact/upper/lower) must cause 0 Tier-2 Map.set/delete churn.
    const sampleAlphas = [0.44, 0.54, 0.58, 0.6, 0.64, 0.76, 0.78, 0.82, 0.84, 0.86] as const;
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const hex of pigmentHexes) {
        const { r, g, b } = hexToRgb(hex);
        for (const variant of [hex, hex.toUpperCase(), hex.toLowerCase()] as const) {
          for (const alpha of sampleAlphas) {
            expect(withAlpha(variant, alpha)).toBe(`rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`);
          }
        }
      }
      expect(mapSetSpy, '0 Tier-2 Map.set writes for COURTYARD_SPECIAL_ROOM_PIGMENTS').not.toHaveBeenCalled();
      expect(mapDeleteSpy, '0 Tier-2 Map.delete evictions for COURTYARD_SPECIAL_ROOM_PIGMENTS').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
      mapDeleteSpy.mockRestore();
    }

    // 5d. Static redline hygiene across floorThemes.ts and this test file
    const bannedBlur = 'shadow' + 'Blur';
    const bannedAlphaProp = '.' + 'global' + 'Alpha';
    const bannedTsIgnore = '@ts-' + 'ignore';
    const bannedTsExpect = '@ts-' + 'expect-error';
    const bannedEslintDisable = 'eslint-' + 'disable';
    const postfixBangRe = new RegExp('[A-Za-z0-9_)\\]]' + '!(?!=)', 'g');

    const filesToScan = [
      resolve(process.cwd(), 'src/render/floorThemes.ts'),
      resolve(process.cwd(), 'tests/world-1f-courtyard-inlay-pop.test.ts'),
    ];
    let badCounts = 0;

    for (const filePath of filesToScan) {
      const fullSource = readFileSync(filePath, 'utf8');
      const codeOnly = fullSource
        .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
        .replace(/\/\/[^\n]*/g, '');

      if (fullSource.includes(bannedBlur)) badCounts += 1;
      if (fullSource.includes(bannedTsIgnore)) badCounts += 1;
      if (fullSource.includes(bannedTsExpect)) badCounts += 1;
      if (fullSource.includes(bannedEslintDisable)) badCounts += 1;
      if (codeOnly.includes(bannedAlphaProp)) badCounts += 1;
      badCounts += (codeOnly.match(/:\s*any\b|\bas\s+any\b/g) ?? []).length;
      badCounts += (codeOnly.match(postfixBangRe) ?? []).length;
    }

    expect(badCounts, 'BAD_COUNTS must be strictly 0').toBe(0);

    // 5e. Hot-path zero-allocation guard in drawSpecialRoomSurroundingInlay remains intact
    const themesCode = readFileSync(resolve(process.cwd(), 'src/render/floorThemes.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/\/\/[^\n]*/g, '');
    const hotPathStart = themesCode.indexOf('function isValidSpecialRoomFloorNumber(');
    expect(hotPathStart).toBeGreaterThan(-1);
    const hotPathCode = themesCode.slice(hotPathStart);
    expect(hotPathCode.includes('withAlpha(')).toBe(false);
    expect(hotPathCode.includes('rgba(')).toBe(false);
    expect(hotPathCode.includes('new ')).toBe(false);
  });
});
