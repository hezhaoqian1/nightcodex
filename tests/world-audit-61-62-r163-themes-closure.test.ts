import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AQUEDUCT_ARCHITECTURE_PIGMENTS,
  BELL_GALLERY_ARCHITECTURE_PIGMENTS,
  COURTYARD_ARCHITECTURE_PIGMENTS,
  FLOOR_THEMES,
  SEAL_COURT_ARCHITECTURE_PIGMENTS,
  SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS,
  STELE_CLOISTER_ARCHITECTURE_PIGMENTS,
  drawSpecialRoomSurroundingInlay,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
  type FloorNumber,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';

interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface RgbaColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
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

const CVD_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

const ALL_MARKERS: readonly FramedSpecialRoomMarker[] = [
  'vault',
  'altar',
  'sanctuary',
  'relic',
  'elite',
  'boss',
];

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace('#', '');
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function channelToLinear(channel: number): number {
  const c = Math.max(0, Math.min(255, channel)) / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToChannel(lin: number): number {
  const clamped = Math.max(0, Math.min(1, lin));
  const s = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return s * 255;
}

function applyCvdRgb(rgb: RgbColor, m: Matrix3x3): RgbColor {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return {
    r: linearToChannel(nr),
    g: linearToChannel(ng),
    b: linearToChannel(nb),
  };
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

function lumContrast(la: number, lb: number): number {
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

function deltaE76(a: RgbColor, b: RgbColor): number {
  const la = rgbToLab(a);
  const lb = rgbToLab(b);
  return Math.hypot(la.L - lb.L, la.a - lb.a, la.b - lb.b);
}

function blendOver(fg: RgbColor, bg: RgbColor, alpha: number): RgbColor {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function parseColor(style: string): RgbaColor | null {
  const m = /^rgba\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\)$/.exec(
    style.trim(),
  );
  if (m !== null) {
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: Number(m[4]),
    };
  }
  if (/^#[0-9A-Fa-f]{6}$/.test(style.trim())) {
    const rgb = hexToRgb(style.trim());
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: 1 };
  }
  return null;
}

function blendStyleOver(style: string, bg: RgbColor): RgbColor {
  const parsed = parseColor(style);
  if (parsed === null) {
    throw new Error(`Unparseable style: ${style}`);
  }
  return blendOver(parsed, bg, parsed.a);
}

function getAll19Foregrounds(wallRimColor: string): readonly (readonly [string, RgbColor])[] {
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
    ['clanEcho', hexToRgb(PALETTE.clanEcho)],
    ['clanEmber', hexToRgb(PALETTE.clanEmber)],
    ['wallRimColor', hexToRgb(wallRimColor)],
    ['elMetal', hexToRgb(PALETTE.elMetal)],
    ['elWood', hexToRgb(PALETTE.elWood)],
    ['elWater', hexToRgb(PALETTE.elWater)],
    ['elFire', hexToRgb(PALETTE.elFire)],
    ['elEarth', hexToRgb(PALETTE.elEarth)],
  ];
}

function measurePhotometry(
  surf: RgbColor,
  wallRimColor: string,
): {
  readonly lumNormal: number;
  readonly maxLum: number;
  readonly minCr: number;
  readonly worstDetail: string;
} {
  const fgs = getAll19Foregrounds(wallRimColor);
  const lumNormal = rgbLuminance(surf);
  let maxLum = lumNormal;
  let minCr = Number.POSITIVE_INFINITY;
  let worstDetail = '';

  for (const [fgName, fgRgb] of fgs) {
    const cr = lumContrast(rgbLuminance(fgRgb), lumNormal);
    if (cr < minCr) {
      minCr = cr;
      worstDetail = `Normal/${fgName}`;
    }
  }
  for (const [modeName, matrix] of CVD_MODES) {
    const bgL = cvdLuminance(surf, matrix);
    if (bgL > maxLum) {
      maxLum = bgL;
    }
    for (const [fgName, fgRgb] of fgs) {
      const cr = lumContrast(cvdLuminance(fgRgb, matrix), bgL);
      if (cr < minCr) {
        minCr = cr;
        worstDetail = `${modeName}/${fgName}`;
      }
    }
  }
  return { lumNormal, maxLum, minCr, worstDetail };
}

interface RecordedOp {
  readonly kind: 'fillRect' | 'strokeRect' | 'fill' | 'stroke';
  readonly style: string;
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly styles: Set<string>;
  readonly getSaveDepth: () => number;
}

function createRecorderCtx(): RecorderHandle {
  const ops: RecordedOp[] = [];
  const styles = new Set<string>();
  let saveDepth = 0;
  let fillStyle: string | CanvasGradient | CanvasPattern = '#000000';
  let strokeStyle: string | CanvasGradient | CanvasPattern = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let lineDash: number[] = [];

  const mock = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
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
    save() {
      saveDepth += 1;
    },
    restore() {
      saveDepth -= 1;
    },
    translate() {
      // no-op
    },
    scale() {
      // no-op
    },
    beginPath() {
      // no-op
    },
    moveTo() {
      // no-op
    },
    lineTo() {
      // no-op
    },
    closePath() {
      // no-op
    },
    rect() {
      // no-op
    },
    arc() {
      // no-op
    },
    fillRect() {
      const st = String(fillStyle);
      styles.add(st);
      ops.push({ kind: 'fillRect', style: st });
    },
    strokeRect() {
      const st = String(strokeStyle);
      styles.add(st);
      ops.push({ kind: 'strokeRect', style: st });
    },
    fill() {
      const st = String(fillStyle);
      styles.add(st);
      ops.push({ kind: 'fill', style: st });
    },
    stroke() {
      const st = String(strokeStyle);
      styles.add(st);
      ops.push({ kind: 'stroke', style: st });
    },
    getLineDash() {
      return lineDash.slice();
    },
    setLineDash(segments: Iterable<number>) {
      lineDash = Array.from(segments);
    },
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    ops,
    styles,
    getSaveDepth: () => saveDepth,
  };
}

type ThrowingMethodName = 'fill' | 'arc' | 'closePath' | 'translate' | 'scale' | 'strokeRect';

function createThrowingGetterCtx(throwingMethod: ThrowingMethodName): {
  readonly ctx: CanvasRenderingContext2D;
  readonly getDrawOps: () => number;
  readonly getSaveDepth: () => number;
} {
  let drawOps = 0;
  let saveDepth = 0;
  const base: Record<string, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    save() {
      saveDepth += 1;
    },
    restore() {
      saveDepth -= 1;
    },
    beginPath() {
      // no-op
    },
    moveTo() {
      // no-op
    },
    lineTo() {
      // no-op
    },
    rect() {
      // no-op
    },
    fillRect() {
      drawOps += 1;
    },
    stroke() {
      drawOps += 1;
    },
    fill() {
      drawOps += 1;
    },
    arc() {
      // no-op
    },
    closePath() {
      // no-op
    },
    translate() {
      // no-op
    },
    scale() {
      // no-op
    },
    strokeRect() {
      drawOps += 1;
    },
    getLineDash() {
      return [];
    },
    setLineDash() {
      // no-op
    },
  };

  Object.defineProperty(base, throwingMethod, {
    configurable: true,
    enumerable: true,
    get() {
      throw new Error(`injected throwing getter: ctx.${throwingMethod}`);
    },
  });

  return {
    ctx: base as unknown as CanvasRenderingContext2D,
    getDrawOps: () => drawOps,
    getSaveDepth: () => saveDepth,
  };
}

describe('Commit 208N-Themes Closure — R60.2 (floorThemes) + @mon-core [R163-1] + R61.2/61.4 + R62.2/62.3/62.4', () => {
  it('1. [R60.2 + R163-1] survives throwing ctx.fill/arc/closePath/translate/scale/strokeRect getters across ALL 6 special rooms, 1F-5F wall caps (v0/v1), and 1F-5F floor surfaces with 0 throws and balanced saveDepth', () => {
    const methods: readonly ThrowingMethodName[] = [
      'fill',
      'arc',
      'closePath',
      'translate',
      'scale',
      'strokeRect',
    ];

    // 1a. drawSpecialRoomSurroundingInlay: all 6 markers x 5 floors x cardinal & corner x all 6 throwing getters
    for (const method of methods) {
      for (const floor of ALL_FLOORS) {
        const theme = FLOOR_THEMES[floor];
        for (const marker of ALL_MARKERS) {
          for (const [relDx, relDy] of [
            [0, -1],
            [-1, -1],
          ] as const) {
            const handle = createThrowingGetterCtx(method);
            expect(() => {
              drawSpecialRoomSurroundingInlay(handle.ctx, theme, marker, relDx, relDy, 0, 0, 48);
            }, `inlay F${floor} ${marker} (${relDx},${relDy}) throwing ctx.${method}`).not.toThrow();
            expect(handle.getSaveDepth()).toBe(0);
            expect(
              handle.getDrawOps(),
              `inlay F${floor} ${marker} (${relDx},${relDy}) throwing ctx.${method} emits fallback ops`,
            ).toBeGreaterThan(0);
          }
        }
      }
    }

    // 1b. drawThemedWallCapRelief: all 5 floors x v0/v1 x all 6 throwing getters
    for (const method of methods) {
      for (const floor of ALL_FLOORS) {
        const theme = FLOOR_THEMES[floor];
        for (const variant of [0, 1] as const) {
          const handle = createThrowingGetterCtx(method);
          expect(() => {
            drawThemedWallCapRelief(handle.ctx, theme, 0, 0, 48, 22, 1, variant);
          }, `wallCap F${floor} v${variant} throwing ctx.${method}`).not.toThrow();
          expect(handle.getSaveDepth()).toBe(0);
          if (method !== 'fill') {
            expect(
              handle.getDrawOps(),
              `wallCap F${floor} v${variant} throwing ctx.${method} degrades to non-empty relief`,
            ).toBeGreaterThan(0);
          }
        }
      }
    }

    // 1c. drawThemedFloorSurface: 1F-5F rooms & corridors (including 4F grate tiles & ellipse moss/patina)
    //     under throwing secondary methods translate, scale, strokeRect (and safe early exit on fill/arc/closePath)
    for (const method of methods) {
      for (const floor of ALL_FLOORS) {
        const theme = FLOOR_THEMES[floor];
        const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
        for (const axis of axes) {
          for (let i = 0; i < 12; i += 1) {
            const gx = i;
            const gy = (i * 3) % 7;
            const handle = createThrowingGetterCtx(method);
            expect(() => {
              drawThemedFloorSurface(handle.ctx, theme, gx, gy, 0, 0, 48, axis);
            }, `floor F${floor} ${axis} (${gx},${gy}) throwing ctx.${method}`).not.toThrow();
            expect(handle.getSaveDepth()).toBe(0);
            if (method === 'translate' || method === 'scale' || method === 'strokeRect') {
              expect(
                handle.getDrawOps(),
                `floor F${floor} ${axis} (${gx},${gy}) throwing ctx.${method} degrades cleanly`,
              ).toBeGreaterThan(0);
            }
          }
        }
      }
    }
  });

  it('2. [R61.2] recalibrates 4F grate bars (room + corridor) to wallTrimSubtle@0.36 (disjoint from 0.38 valve) and 1F room corner lozenges & chamfer moss to L <= 0.022 / minCR >= 4.5:1 across N/P/D/T', () => {
    // 2a. 4F grate bars (room AND corridor)
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const oldGrate4 = withAlpha(p4.wallTrimSubtle, 0.56);
    const newGrate4 = withAlpha(p4.wallTrimSubtle, 0.36);
    const valve4 = withAlpha(p4.wallTrimSubtle, 0.28);
    expect(newGrate4).not.toBe(valve4);

    let sawRoomGrate = false;
    let sawRoomValve = false;
    for (let gy = 0; gy < 10; gy += 1) {
      for (let gx = 0; gx < 10; gx += 1) {
        const rec = createRecorderCtx();
        drawThemedFloorSurface(rec.ctx, theme4, gx, gy, 0, 0, 48, 'none');
        expect(rec.styles.has(oldGrate4), `4F room (${gx},${gy}) must not emit old 0.56 grate`).toBe(false);
        if (rec.styles.has(newGrate4)) sawRoomGrate = true;
        if (rec.styles.has(valve4)) sawRoomValve = true;
      }
    }
    expect(sawRoomGrate, '4F room sweep must observe 0.36 grate bars').toBe(true);
    expect(sawRoomValve, '4F room sweep must still observe disjoint 0.28 valve ribs').toBe(true);

    let sawCorrGrate = false;
    for (const axis of ['horizontal', 'vertical'] as const) {
      for (let i = 0; i < 16; i += 1) {
        const rec = createRecorderCtx();
        drawThemedFloorSurface(rec.ctx, theme4, axis === 'horizontal' ? 4 + i : 3, axis === 'horizontal' ? 3 : 4 + i, 0, 0, 48, axis);
        expect(rec.styles.has(oldGrate4), `4F ${axis} corr must not emit old 0.56 grate`).toBe(false);
        if (rec.styles.has(newGrate4)) sawCorrGrate = true;
      }
    }
    expect(sawCorrGrate, '4F corridor sweep must observe 0.36 grate bars').toBe(true);

    const wallCap4L = rgbLuminance(hexToRgb(p4.wallCap));
    const f4Substrates: readonly (readonly [string, RgbColor])[] = [
      ['floorBase', hexToRgb(p4.floorBase)],
      ['floorWash@0.56', blendOver(hexToRgb(p4.floorWash), hexToRgb(p4.floorBase), 0.56)],
      ['floorWash', hexToRgb(p4.floorWash)],
      ['causewayStone', hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone)],
      ['sluiceBrass', hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass)],
      ['sumpSlate', hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate)],
    ];
    for (const [subName, subRgb] of f4Substrates) {
      const basinRgb = blendOver(hexToRgb(p4.crackInk), subRgb, 0.62);
      const grateRgb = blendStyleOver(newGrate4, basinRgb);
      const phot = measurePhotometry(grateRgb, p4.wallRimColor);
      expect(phot.lumNormal, `4F grate over basin(${subName}) L_N=${phot.lumNormal.toFixed(5)}`).toBeLessThanOrEqual(0.022);
      expect(phot.maxLum, `4F grate over basin(${subName}) maxL=${phot.maxLum.toFixed(5)}`).toBeLessThanOrEqual(0.022);
      expect(phot.maxLum).toBeLessThan(wallCap4L);
      expect(phot.minCr, `4F grate over basin(${subName}) minCR=${phot.minCr.toFixed(3)} (${phot.worstDetail})`).toBeGreaterThanOrEqual(4.5);
    }

    // 2b. 1F room corner lozenges & chamfer moss (R2: raised 2x2 bay bedRaised + full 4-fleck stack)
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const oldLozMoss = withAlpha(p1.accentDark, 0.56);
    const oldChamferDark = withAlpha(p1.accentDark, 0.42);
    const oldChamferMid = withAlpha(p1.accentMid, 0.28);
    const newLozMoss = withAlpha(p1.accentDark, 0.07);
    const newLozSlate = withAlpha(p1.wallTrimSubtle, 0.09);
    const newLozBevel = withAlpha(p1.wallTrimStrong, 0.03);
    const newChamferDark = withAlpha(p1.accentDark, 0.04);
    const newChamferMid = withAlpha(p1.accentMid, 0.02);
    expect(newLozMoss).not.toBe(newChamferDark);

    let sawLozMoss = false;
    let sawLozSlate = false;
    let sawLozBevel = false;
    let sawChamferDark = false;
    let sawChamferMid = false;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecorderCtx();
        drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, 48, 'none');
        expect(rec.styles.has(oldLozMoss)).toBe(false);
        expect(rec.styles.has(oldChamferDark)).toBe(false);
        expect(rec.styles.has(oldChamferMid)).toBe(false);
        expect(rec.styles.has(withAlpha(p1.accentDark, 0.16))).toBe(false);
        expect(rec.styles.has(withAlpha(p1.wallTrimSubtle, 0.18))).toBe(false);
        expect(rec.styles.has(withAlpha(p1.accentDark, 0.1))).toBe(false);
        expect(rec.styles.has(withAlpha(p1.accentMid, 0.05))).toBe(false);
        if (rec.styles.has(newLozMoss)) sawLozMoss = true;
        if (rec.styles.has(newLozSlate)) sawLozSlate = true;
        if (rec.styles.has(newLozBevel)) sawLozBevel = true;
        if (rec.styles.has(newChamferDark)) sawChamferDark = true;
        if (rec.styles.has(newChamferMid)) sawChamferMid = true;
      }
    }
    expect(sawLozMoss && sawLozSlate && sawLozBevel && sawChamferDark && sawChamferMid).toBe(true);

    const wallCap1L = rgbLuminance(hexToRgb(p1.wallCap));
    const bed0 = blendOver(hexToRgb(p1.crackInk), hexToRgb(p1.floorBase), 0.42);
    const bedRaised = blendOver(hexToRgb(p1.crackInk), hexToRgb(p1.floorWash), 0.42);
    for (const [bedLabel, bedRgb] of [
      ['bed0(floorBase)', bed0],
      ['bedRaised(floorWash)', bedRaised],
    ] as const) {
      for (const [lozLabel, lozStyle] of [
        ['lozMoss', newLozMoss],
        ['lozSlate', newLozSlate],
      ] as const) {
        const afterLoz = blendStyleOver(lozStyle, bedRgb);
        const afterBevel = blendStyleOver(newLozBevel, afterLoz);
        // Worst-case 4-fleck stack (3x dark@0.04 + 1x mid@0.02) over raised/recessed lozenge + bevel
        let worst4 = blendStyleOver(newChamferDark, afterBevel);
        worst4 = blendStyleOver(newChamferDark, worst4);
        worst4 = blendStyleOver(newChamferDark, worst4);
        worst4 = blendStyleOver(newChamferMid, worst4);
        const phot = measurePhotometry(worst4, p1.wallRimColor);
        expect(phot.lumNormal, `1F ${bedLabel}+${lozLabel}+bev+4flecks L_N=${phot.lumNormal.toFixed(5)}`).toBeLessThanOrEqual(0.022);
        expect(phot.maxLum, `1F ${bedLabel}+${lozLabel}+bev+4flecks maxL=${phot.maxLum.toFixed(5)}`).toBeLessThanOrEqual(0.022);
        expect(phot.maxLum).toBeLessThan(wallCap1L);
        expect(phot.minCr, `1F ${bedLabel}+${lozLabel}+bev+4flecks minCR=${phot.minCr.toFixed(3)} (${phot.worstDetail})`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('3. [R61.4] upgrades 5 primary hexes in SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS (2F-5F) clearing all 15-pair CVD dE76 floors and L <= 0.022 / minCR >= 4.5:1 across all substrates (including Commit 221 2F pigments)', () => {
    for (const floor of [2, 3, 4, 5] as const) {
      expect(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor].elitePrimary).toBe('#3C0600');
      expect(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor].bossPrimary).toBe(
        floor === 4 ? '#4F0025' : '#510026',
      );
    }
    expect(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].relicPrimary).toBe('#00283E');
    expect(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[3].relicPrimary).toBe('#002D22');
    expect(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[4].relicPrimary).toBe('#1A1650');
    expect(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[5].relicPrimary).toBe('#072044');

    const primaryAlphas: Readonly<Record<Exclude<FloorNumber, 1>, Readonly<Record<FramedSpecialRoomMarker, number>>>> = {
      2: { vault: 0.84, altar: 0.84, sanctuary: 0.84, relic: 0.8, elite: 0.86, boss: 0.86 },
      3: { vault: 0.84, altar: 0.84, sanctuary: 0.84, relic: 0.82, elite: 0.86, boss: 0.86 },
      4: { vault: 0.84, altar: 0.84, sanctuary: 0.84, relic: 0.8, elite: 0.86, boss: 0.86 },
      5: { vault: 0.84, altar: 0.84, sanctuary: 0.84, relic: 0.82, elite: 0.86, boss: 0.86 },
    };

    const extraWalkableSubstrates: Readonly<Record<Exclude<FloorNumber, 1>, readonly RgbColor[]>> = {
      2: [
        hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon),
        hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleJadeFillet),
        hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate),
      ],
      3: [
        hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab),
        hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay),
      ],
      4: [
        hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone),
        hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass),
        hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate),
      ],
      5: [
        hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate),
        hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay),
      ],
    };

    for (const floor of [2, 3, 4, 5] as const) {
      const p = FLOOR_THEMES[floor].palette;
      const sp = SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor];
      const washRgb = hexToRgb(p.floorWash);
      const baseRgb = hexToRgb(p.floorBase);
      const wallCapL = rgbLuminance(hexToRgb(p.wallCap));
      const roomHexes: Readonly<Record<FramedSpecialRoomMarker, string>> = {
        vault: sp.vaultPrimary,
        altar: sp.altarPrimary,
        sanctuary: sp.sanctuaryPrimary,
        relic: sp.relicPrimary,
        elite: sp.elitePrimary,
        boss: sp.bossPrimary,
      };

      // Photometry check across floorBase, floorWash, and floor-specific architectural walkable substrates
      const substrates = [baseRgb, washRgb, ...extraWalkableSubstrates[floor]];
      for (const marker of ALL_MARKERS) {
        const fg = hexToRgb(roomHexes[marker]);
        const alpha = primaryAlphas[floor][marker];
        for (const sub of substrates) {
          const comp = blendOver(fg, sub, alpha);
          const phot = measurePhotometry(comp, p.wallRimColor);
          expect(phot.lumNormal, `F${floor} ${marker} L_N=${phot.lumNormal.toFixed(5)}`).toBeLessThanOrEqual(0.022);
          expect(phot.maxLum, `F${floor} ${marker} maxL=${phot.maxLum.toFixed(5)} < wallCap`).toBeLessThan(wallCapL);
          if (marker === 'elite' || marker === 'boss' || marker === 'relic') {
            expect(phot.maxLum, `F${floor} upgraded ${marker} maxL=${phot.maxLum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
          }
          expect(phot.minCr, `F${floor} ${marker} minCR=${phot.minCr.toFixed(3)} (${phot.worstDetail})`).toBeGreaterThanOrEqual(4.5);
        }
      }

      // 15-pair room-vs-room composited over floorWash CVD dE76 floors
      let minN = Number.POSITIVE_INFINITY;
      let minP = Number.POSITIVE_INFINITY;
      let minD = Number.POSITIVE_INFINITY;
      let minT = Number.POSITIVE_INFINITY;
      for (let i = 0; i < ALL_MARKERS.length; i += 1) {
        const mi = ALL_MARKERS[i];
        if (mi === undefined) continue;
        const ci = blendOver(hexToRgb(roomHexes[mi]), washRgb, primaryAlphas[floor][mi]);
        for (let j = i + 1; j < ALL_MARKERS.length; j += 1) {
          const mj = ALL_MARKERS[j];
          if (mj === undefined) continue;
          const cj = blendOver(hexToRgb(roomHexes[mj]), washRgb, primaryAlphas[floor][mj]);
          minN = Math.min(minN, deltaE76(ci, cj));
          minP = Math.min(minP, deltaE76(applyCvdRgb(ci, MACHADO_PROTAN), applyCvdRgb(cj, MACHADO_PROTAN)));
          minD = Math.min(minD, deltaE76(applyCvdRgb(ci, MACHADO_DEUTAN), applyCvdRgb(cj, MACHADO_DEUTAN)));
          minT = Math.min(minT, deltaE76(applyCvdRgb(ci, MACHADO_TRITAN), applyCvdRgb(cj, MACHADO_TRITAN)));
        }
      }
      expect(minN, `F${floor} 15-pair Normal min dE76=${minN.toFixed(2)} >= 11.5`).toBeGreaterThanOrEqual(11.5);
      expect(minP, `F${floor} 15-pair Protan min dE76=${minP.toFixed(2)} >= 6.0`).toBeGreaterThanOrEqual(6.0);
      expect(minD, `F${floor} 15-pair Deutan min dE76=${minD.toFixed(2)} >= 3.5`).toBeGreaterThanOrEqual(3.5);
      expect(minT, `F${floor} 15-pair Tritan min dE76=${minT.toFixed(2)} >= 3.5`).toBeGreaterThanOrEqual(3.5);
    }
  });

  it('4. [R62.2] closes 1F corridor & plinth bare anti-inversion and Protan >= 4.5:1 while keeping all 1F room/plinth/corridor tokens mutually disjoint', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const wallCap1L = rgbLuminance(hexToRgb(p1.wallCap));
    const wash1 = hexToRgb(p1.floorWash);
    const base1 = hexToRgb(p1.floorBase);

    const newRailStrong = withAlpha(p1.wallTrimStrong, 0.05);
    const newV1Bevel = withAlpha(p1.wallTrimStrong, 0.04);
    const newRailSubtle = withAlpha(p1.wallTrimSubtle, 0.14);
    const newTerraceBevel = withAlpha(p1.wallTrimSubtle, 0.32);
    const newPlaqueBevel = withAlpha(p1.wallTrimStrong, 0.16);
    const newPinHead = withAlpha(p1.wallTrimSubtle, 0.36);

    const oldCorrForbidden = [
      withAlpha(p1.wallTrimStrong, 0.32),
      withAlpha(p1.wallTrimStrong, 0.22),
      withAlpha(p1.wallTrimSubtle, 0.52),
    ];
    const oldPlinthForbidden = [
      withAlpha(p1.wallTrimSubtle, 0.52),
      withAlpha(p1.wallTrimStrong, 0.24),
      withAlpha(p1.wallTrimSubtle, 0.56),
    ];

    let sawRailStrong = false;
    let sawV1Bevel = false;
    let sawRailSubtle = false;
    for (const axis of ['horizontal', 'vertical'] as const) {
      for (let i = 0; i < 20; i += 1) {
        const rec = createRecorderCtx();
        drawThemedFloorSurface(rec.ctx, theme1, axis === 'horizontal' ? 4 + i : 3, axis === 'horizontal' ? 3 : 4 + i, 0, 0, 48, axis);
        for (const oldSt of oldCorrForbidden) {
          expect(rec.styles.has(oldSt), `1F ${axis} corr must not emit old ${oldSt}`).toBe(false);
        }
        if (rec.styles.has(newRailStrong)) sawRailStrong = true;
        if (rec.styles.has(newV1Bevel)) sawV1Bevel = true;
        if (rec.styles.has(newRailSubtle)) sawRailSubtle = true;
      }
    }
    expect(sawRailStrong && sawV1Bevel && sawRailSubtle).toBe(true);

    let sawTerrace = false;
    let sawPlaque = false;
    let sawPinHead = false;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecorderCtx();
        drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, 48, 'none');
        for (const oldSt of oldPlinthForbidden) {
          expect(rec.styles.has(oldSt), `1F room/plinth (${gx},${gy}) must not emit old ${oldSt}`).toBe(false);
        }
        // Zero corridor bleed of railStrong/v1Bevel/railSubtle into 1F rooms
        expect(rec.styles.has(newRailStrong), `1F room (${gx},${gy}) must not collide with corr railStrong`).toBe(false);
        expect(rec.styles.has(newV1Bevel), `1F room (${gx},${gy}) must not collide with corr v1Bevel`).toBe(false);
        expect(rec.styles.has(newRailSubtle), `1F room (${gx},${gy}) must not collide with corr railSubtle`).toBe(false);
        if (rec.styles.has(newTerraceBevel)) sawTerrace = true;
        if (rec.styles.has(newPlaqueBevel)) sawPlaque = true;
        if (rec.styles.has(newPinHead)) sawPinHead = true;
      }
    }
    expect(sawTerrace && sawPlaque && sawPinHead).toBe(true);

    const seatRgb = blendOver(hexToRgb(p1.wallShadowInk), base1, 0.52);
    const plaqueRgb = blendOver(hexToRgb(p1.wallShadowInk), base1, 0.42);
    const pinCollarRgb = blendOver(hexToRgb(p1.wallShadowInk), plaqueRgb, 0.84);
    const checks: readonly (readonly [string, string, RgbColor])[] = [
      ['1F corr railStrong@0.05 over floorWash', newRailStrong, wash1],
      ['1F corr v1Bevel@0.04 over floorWash', newV1Bevel, wash1],
      ['1F corr railSubtle@0.14 over floorWash', newRailSubtle, wash1],
      ['1F plinth terrace@0.32 over seat', newTerraceBevel, seatRgb],
      ['1F plinth plaque@0.16 over plaque', newPlaqueBevel, plaqueRgb],
      ['1F plinth pinHead@0.36 over plaque', newPinHead, plaqueRgb],
      ['1F plinth pinHead@0.36 over pinCollar', newPinHead, pinCollarRgb],
    ];
    for (const [label, style, sub] of checks) {
      const phot = measurePhotometry(blendStyleOver(style, sub), p1.wallRimColor);
      expect(phot.maxLum, `${label} maxL=${phot.maxLum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(phot.maxLum).toBeLessThan(wallCap1L);
      expect(phot.minCr, `${label} minCR=${phot.minCr.toFixed(3)} (${phot.worstDetail}) >= 4.5`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('5. [R62.3] closes 3F/4F/5F bare anti-inversion and Protan >= 4.5:1 across all 6 target styles', () => {
    // 3F corridor railHi (0.10), railSub (0.26) & room patina (accentDark@0.09 + accentMid@0.05)
    const theme3 = FLOOR_THEMES[3];
    const p3 = theme3.palette;
    const new3RailHi = withAlpha(p3.wallTrimStrong, 0.1);
    const new3RailSub = withAlpha(p3.wallTrimSubtle, 0.26);
    const new3PatinaDark = withAlpha(p3.accentDark, 0.09);
    const new3PatinaMid = withAlpha(p3.accentMid, 0.05);
    let saw3RailHi = false;
    let saw3RailSub = false;
    for (let i = 0; i < 8; i += 1) {
      const rec = createRecorderCtx();
      drawThemedFloorSurface(rec.ctx, theme3, 4 + i, 3, 0, 0, 48, 'horizontal');
      expect(rec.styles.has(withAlpha(p3.wallTrimStrong, 0.28))).toBe(false);
      expect(rec.styles.has(withAlpha(p3.wallTrimSubtle, 0.42))).toBe(false);
      if (rec.styles.has(new3RailHi)) saw3RailHi = true;
      if (rec.styles.has(new3RailSub)) saw3RailSub = true;
    }
    expect(saw3RailHi && saw3RailSub).toBe(true);

    let saw3PatinaDark = false;
    let saw3PatinaMid = false;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecorderCtx();
        drawThemedFloorSurface(rec.ctx, theme3, gx, gy, 0, 0, 48, 'none');
        expect(rec.styles.has(withAlpha(p3.accentDark, 0.42))).toBe(false);
        expect(rec.styles.has(withAlpha(p3.accentMid, 0.24))).toBe(false);
        expect(rec.styles.has(withAlpha(p3.accentMid, 0.1))).toBe(false);
        if (rec.styles.has(new3PatinaDark)) saw3PatinaDark = true;
        if (rec.styles.has(new3PatinaMid)) saw3PatinaMid = true;
      }
    }
    expect(saw3PatinaDark && saw3PatinaMid).toBe(true);

    // 4F corridor collar bevel (0.16)
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const new4Collar = withAlpha(p4.wallTrimSubtle, 0.16);
    let saw4Collar = false;
    for (let i = 0; i < 20; i += 1) {
      const rec = createRecorderCtx();
      drawThemedFloorSurface(rec.ctx, theme4, 4 + i, 3, 0, 0, 48, 'horizontal');
      expect(rec.styles.has(withAlpha(p4.wallTrimSubtle, 0.46))).toBe(false);
      if (rec.styles.has(new4Collar)) saw4Collar = true;
    }
    expect(saw4Collar).toBe(true);

    // 5F room minor arc (accentMid@0.10) & resolveBellRingStrokeStyle non-major (wallTrimSubtle@0.13)
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const new5Minor = withAlpha(p5.accentMid, 0.1);
    const new5BellRing = withAlpha(p5.wallTrimSubtle, 0.13);
    let saw5Minor = false;
    let saw5BellRing = false;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecorderCtx();
        drawThemedFloorSurface(rec.ctx, theme5, gx, gy, 0, 0, 48, 'none');
        expect(rec.styles.has(withAlpha(p5.accentMid, 0.2))).toBe(false);
        expect(rec.styles.has(withAlpha(p5.wallTrimSubtle, 0.36))).toBe(false);
        if (rec.styles.has(new5Minor)) saw5Minor = true;
        if (rec.styles.has(new5BellRing)) saw5BellRing = true;
      }
    }
    expect(saw5Minor && saw5BellRing).toBe(true);

    // Photometry audit across all 6 targets on worst substrates
    const collarPlate4 = blendOver(hexToRgb(p4.floorWash), hexToRgb(p4.floorBase), 0.44);
    const targets: readonly (readonly [string, string, RgbColor, string, number])[] = [
      ['3F railHi@0.10 over floorWash', new3RailHi, hexToRgb(p3.floorWash), p3.wallRimColor, rgbLuminance(hexToRgb(p3.wallCap))],
      ['3F railSub@0.26 over floorWash', new3RailSub, hexToRgb(p3.floorWash), p3.wallRimColor, rgbLuminance(hexToRgb(p3.wallCap))],
      ['3F room patinaDark@0.09 over sandstoneSlab', new3PatinaDark, hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab), p3.wallRimColor, rgbLuminance(hexToRgb(p3.wallCap))],
      ['3F room patinaMid@0.05 over sandstoneSlab', new3PatinaMid, hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab), p3.wallRimColor, rgbLuminance(hexToRgb(p3.wallCap))],
      ['4F collar bevel@0.16 over collarPlate', new4Collar, collarPlate4, p4.wallRimColor, rgbLuminance(hexToRgb(p4.wallCap))],
      ['4F collar bevel@0.16 over floorWash', new4Collar, hexToRgb(p4.floorWash), p4.wallRimColor, rgbLuminance(hexToRgb(p4.wallCap))],
      ['5F minor arc@0.10 over sanctumSlate', new5Minor, hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate), p5.wallRimColor, rgbLuminance(hexToRgb(p5.wallCap))],
      ['5F bell ring@0.13 over sanctumSlate', new5BellRing, hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate), p5.wallRimColor, rgbLuminance(hexToRgb(p5.wallCap))],
    ];
    // 3F room patina worst-case 3-fleck stack (sandstoneSlab -> 2x accentDark@0.09 -> accentMid@0.05)
    const sand3Rgb = hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab);
    const pat3Stack = blendStyleOver(
      new3PatinaMid,
      blendStyleOver(new3PatinaDark, blendStyleOver(new3PatinaDark, sand3Rgb)),
    );
    const pat3Phot = measurePhotometry(pat3Stack, p3.wallRimColor);
    expect(pat3Phot.lumNormal, `3F patina 3-fleck stack L_N=${pat3Phot.lumNormal.toFixed(5)}`).toBeLessThanOrEqual(0.022);
    expect(pat3Phot.maxLum, `3F patina 3-fleck stack maxL=${pat3Phot.maxLum.toFixed(5)}`).toBeLessThanOrEqual(0.022);
    expect(pat3Phot.maxLum).toBeLessThan(rgbLuminance(hexToRgb(p3.wallCap)));
    expect(pat3Phot.minCr, `3F patina 3-fleck stack minCR=${pat3Phot.minCr.toFixed(3)}`).toBeGreaterThanOrEqual(4.5);
    for (const [label, style, sub, rimHex, capL] of targets) {
      const phot = measurePhotometry(blendStyleOver(style, sub), rimHex);
      expect(phot.maxLum, `${label} maxL=${phot.maxLum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(phot.maxLum).toBeLessThan(capL);
      expect(phot.minCr, `${label} minCR=${phot.minCr.toFixed(3)} (${phot.worstDetail}) >= 4.5`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('6. [R62.4] removes 1F V2 no-op floorWash@0.38 fillRect and paints V2 recessed key-stone bed AFTER courtyardBasin walkway', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const noopWashStyle = withAlpha(p1.floorWash, 0.38);
    const v2BedStyle = withAlpha(p1.crackInk, 0.28);
    const basinStyle = COURTYARD_ARCHITECTURE_PIGMENTS.courtyardBasin;

    let verifiedV2H = 0;
    let verifiedV2V = 0;
    for (const axis of ['horizontal', 'vertical'] as const) {
      for (let i = 0; i < 32; i += 1) {
        const gx = axis === 'horizontal' ? 4 + i : 3;
        const gy = axis === 'horizontal' ? 3 : 4 + i;
        const rec48 = createRecorderCtx();
        drawThemedFloorSurface(rec48.ctx, theme1, gx, gy, 0, 0, 48, axis);

        // No-op floorWash@0.38 must NEVER be emitted on any 1F corridor tile
        expect(rec48.styles.has(noopWashStyle), `1F ${axis} (${gx},${gy}) omits no-op floorWash@0.38`).toBe(false);

        const idxBed = rec48.ops.findIndex((o) => o.kind === 'fillRect' && o.style === v2BedStyle);
        if (idxBed >= 0) {
          const idxBasin = rec48.ops.findIndex((o) => o.kind === 'fill' && o.style === basinStyle);
          expect(idxBasin, `1F V2 ${axis} (${gx},${gy}) @48px emits courtyardBasin`).toBeGreaterThanOrEqual(0);
          expect(
            idxBed,
            `1F V2 ${axis} (${gx},${gy}) @48px must paint v2Bed AFTER courtyardBasin (${idxBed} > ${idxBasin})`,
          ).toBeGreaterThan(idxBasin);

          // At size = 16 (<24px, no courtyardBasin), V2 bed still renders as fillRect
          const rec16 = createRecorderCtx();
          drawThemedFloorSurface(rec16.ctx, theme1, gx, gy, 0, 0, 16, axis);
          expect(rec16.ops.some((o) => o.kind === 'fillRect' && o.style === v2BedStyle)).toBe(true);

          if (axis === 'horizontal') verifiedV2H += 1;
          else verifiedV2V += 1;
        }
      }
    }
    expect(verifiedV2H).toBeGreaterThanOrEqual(4);
    expect(verifiedV2V).toBeGreaterThanOrEqual(4);
  });

  it('7. Static redlines: 0 unguarded typeof ctx.* probes in floorThemes.ts and 0 forbidden tokens/suppressions', () => {
    const shadowToken = ['shadow', 'Blur'].join('');
    const alphaToken = ['.', 'global', 'Alpha'].join('');
    const tsIgnore = ['@ts', '-ignore'].join('');
    const tsExpect = ['@ts', '-expect-error'].join('');
    const eslintDis = ['eslint', '-disable'].join('');
    const postfixBangRe = /\b[A-Za-z_$][A-Za-z0-9_$]*!(?!=)/;

    for (const rel of [
      'src/render/floorThemes.ts',
      'tests/world-audit-61-62-r163-themes-closure.test.ts',
    ] as const) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(src.includes('\r'), `${rel}: LF-only (0 CRLF)`).toBe(false);
      expect(src.includes(shadowToken), `${rel}: 0 shadow token`).toBe(false);
      expect(src.includes(alphaToken), `${rel}: 0 raw alpha token`).toBe(false);
      expect(src.includes(tsIgnore), `${rel}: 0 ts-ign`).toBe(false);
      expect(src.includes(tsExpect), `${rel}: 0 ts-exp`).toBe(false);
      expect(src.includes(eslintDis), `${rel}: 0 lint-dis`).toBe(false);
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly), `${rel}: 0 any`).toBe(false);
      expect(postfixBangRe.test(codeOnly), `${rel}: 0 postfix bang`).toBe(false);
    }

    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    expect(themesSrc.includes('function hasCtxMethod(')).toBe(true);
    // ZERO bare typeof ctx.(translate|scale|arc|closePath|strokeRect|fill) outside hasCtxMethod (including traceRectPath!)
    const lines = themesSrc.split('\n');
    const badProbes: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line === undefined) continue;
      if (/\btypeof\s+ctx\.(translate|scale|arc|closePath|strokeRect|fill)\b/.test(line)) {
        badProbes.push(`L${i + 1}: ${line.trim()}`);
      }
    }
    expect(badProbes, `Unguarded secondary ctx probes: ${badProbes.join('; ')}`).toEqual([]);

    // [P2-3] Minimal 5-method canvas stub (no rect) + throwing closePath getter MUST still emit moveTo/lineTo on 1F & 3F v0 wall caps!
    for (const fl of [1, 3] as const) {
      let moveToCount = 0;
      let lineToCount = 0;
      const minimalStub: Record<string, unknown> = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {
          moveToCount += 1;
        },
        lineTo() {
          lineToCount += 1;
        },
        fill() {},
        stroke() {},
        fillRect() {},
      };
      Object.defineProperty(minimalStub, 'closePath', {
        get() {
          throw new Error('injected throwing closePath getter');
        },
        configurable: true,
      });
      expect(() =>
        drawThemedWallCapRelief(
          minimalStub as unknown as CanvasRenderingContext2D,
          FLOOR_THEMES[fl],
          0,
          0,
          48,
          22,
          1,
          0,
        ),
      ).not.toThrow();
      expect(moveToCount, `F${fl} v0 wall cap emits moveTo via lineTo fallback when closePath throws`).toBeGreaterThan(0);
      expect(lineToCount, `F${fl} v0 wall cap emits lineTo fallback when closePath throws`).toBeGreaterThan(0);
    }
  });
});
