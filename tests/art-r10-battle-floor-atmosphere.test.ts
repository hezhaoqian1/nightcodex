import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  drawFloorBattleDaisAtmosphere,
  getFloorBattleAtmospherePalette,
  hasBattleAtmosphereDrawPrimitives,
  type BattleStageAtmosphereParams,
} from '../src/render/battleStageAtmosphere';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';

// =============================================================================
// 1. Exact sRGB Alpha-Over & Machado (2009) P/D/T CVD Luminance Utilities
// =============================================================================

interface RgbFloat {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface RgbaColor extends RgbFloat {
  readonly a: number;
}

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

type VisionMode = 'normal' | 'protanopia' | 'deuteranopia' | 'tritanopia';

const VISION_MATRICES: Readonly<Record<VisionMode, Matrix3x3>> = {
  normal: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

const ALL_VISION_MODES: readonly VisionMode[] = [
  'normal',
  'protanopia',
  'deuteranopia',
  'tritanopia',
];

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

function srgbToLinear(channel255: number): number {
  const c = Math.max(0, Math.min(255, channel255)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function parseCanvasColor(style: string): RgbaColor {
  const s = style.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) {
    const { r, g, b } = hexToRgb(s);
    return { r, g, b, a: 1 };
  }
  const rgbaMatch =
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s);
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
    };
  }
  throw new Error(`Unsupported Canvas2D color string: ${style}`);
}

function rgbFromHex(hex: string): RgbFloat {
  const { r, g, b } = hexToRgb(hex);
  return { r, g, b };
}

function compositeOver(fg: RgbFloat, bg: RgbFloat, alpha: number): RgbFloat {
  const a = Math.max(0, Math.min(1, alpha));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  };
}

function relativeLuminanceRgb(rgb: RgbFloat, mode: VisionMode = 'normal'): number {
  const m = VISION_MATRICES[mode];
  const lr = srgbToLinear(rgb.r);
  const lg = srgbToLinear(rgb.g);
  const lb = srgbToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function wcagContrastRatio(a: RgbFloat, b: RgbFloat, mode: VisionMode = 'normal'): number {
  const la = relativeLuminanceRgb(a, mode);
  const lb = relativeLuminanceRgb(b, mode);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

// =============================================================================
// 2. Full-Fidelity Canvas2D Recording Mock
// =============================================================================

interface RecordedGradient {
  readonly kind: 'radial';
  readonly args: readonly number[];
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
  addColorStop(offset: number, color: string): void;
}

interface RecordedPaintOp {
  readonly kind: 'fill' | 'stroke';
  readonly style: string | RecordedGradient;
  readonly globalAlpha: number;
  readonly lineWidth: number;
  readonly dash: readonly number[];
  readonly pathCmdCount: number;
  readonly pathClosed: boolean;
  readonly pathPoints: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

interface MockCanvasOptions {
  readonly omitEllipse?: boolean;
  readonly omitRadialGradient?: boolean;
  readonly nullRadialGradient?: boolean;
  readonly throwOnRadialGradient?: boolean;
  readonly throwOnAddColorStop?: boolean;
  readonly omitSetLineDash?: boolean;
  readonly throwOnSetLineDash?: boolean;
  readonly throwOnGlobalAlphaGet?: boolean;
  readonly throwOnGlobalAlphaSet?: boolean;
  readonly throwOnOp?: { readonly op: 'stroke' | 'fill' | 'arc' | 'lineTo'; readonly atCall: number };
  readonly initialAlpha?: number;
}

interface MockCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly paints: RecordedPaintOp[];
  readonly gradients: RecordedGradient[];
  readonly opCounts: Record<string, number>;
  readonly getSaveDepth: () => number;
  readonly getSaveCalls: () => number;
  readonly getShadowBlurWrites: () => number;
  readonly getNonFiniteArgs: () => readonly string[];
  readonly getCurrentDash: () => readonly number[];
}

function isRecordedGradient(v: unknown): v is RecordedGradient {
  return typeof v === 'object' && v !== null && (v as Partial<RecordedGradient>).kind === 'radial';
}

function createRecordingCtx(options: MockCanvasOptions = {}): MockCanvasRecorder {
  const ops: string[] = [];
  const paints: RecordedPaintOp[] = [];
  const gradients: RecordedGradient[] = [];
  const opCounts: Record<string, number> = {};
  const nonFiniteArgs: string[] = [];

  let saveDepth = 0;
  let saveCalls = 0;
  let shadowBlur = 0;
  let shadowBlurWrites = 0;
  let globalAlpha = options.initialAlpha ?? 1;
  let fillStyle: unknown = PALETTE.bgAbyss;
  let strokeStyle: unknown = PALETTE.borderSubtle;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let currentDash: number[] = [];

  let pathCmdCount = 0;
  let pathClosed = false;
  let pathPoints: Array<{ readonly x: number; readonly y: number }> = [];

  const stack: Array<{
    globalAlpha: number;
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    dash: number[];
  }> = [];

  const bump = (name: string): number => {
    const next = (opCounts[name] ?? 0) + 1;
    opCounts[name] = next;
    return next;
  };

  const checkNums = (opName: string, nums: readonly number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      const n = nums[i]!;
      if (typeof n !== 'number' || !Number.isFinite(n)) {
        nonFiniteArgs.push(`${opName}[${i}]=${String(n)}`);
      }
    }
  };

  const fmt = (n: number): string => (Number.isFinite(n) ? n.toFixed(4) : String(n));

  const maybeThrow = (op: 'stroke' | 'fill' | 'arc' | 'lineTo', count: number): void => {
    if (options.throwOnOp && options.throwOnOp.op === op && options.throwOnOp.atCall === count) {
      throw new Error(`Injected mid-draw failure at ${op}#${count}`);
    }
  };

  const raw: Record<string, unknown> = {
    get globalAlpha() {
      if (options.throwOnGlobalAlphaGet) {
        throw new Error('Injected globalAlpha getter failure');
      }
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      if (options.throwOnGlobalAlphaSet) {
        throw new Error('Injected globalAlpha setter failure');
      }
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        nonFiniteArgs.push(`globalAlpha=${String(v)}`);
      }
      globalAlpha = v;
      ops.push(`globalAlpha=${fmt(v)}`);
    },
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
      checkNums('lineWidth', [v]);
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
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      shadowBlurWrites += 1;
    },
    save: () => {
      bump('save');
      saveCalls += 1;
      saveDepth += 1;
      stack.push({
        globalAlpha,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        dash: [...currentDash],
      });
      ops.push('save');
    },
    restore: () => {
      bump('restore');
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        globalAlpha = top.globalAlpha;
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        currentDash = top.dash;
      }
      ops.push('restore');
    },
    translate: (x: number, y: number) => {
      bump('translate');
      checkNums('translate', [x, y]);
      ops.push(`translate(${fmt(x)},${fmt(y)})`);
    },
    scale: (x: number, y: number) => {
      bump('scale');
      checkNums('scale', [x, y]);
      ops.push(`scale(${fmt(x)},${fmt(y)})`);
    },
    beginPath: () => {
      bump('beginPath');
      pathCmdCount = 0;
      pathClosed = false;
      pathPoints = [];
      ops.push('beginPath');
    },
    moveTo: (x: number, y: number) => {
      bump('moveTo');
      checkNums('moveTo', [x, y]);
      pathCmdCount += 1;
      pathPoints.push({ x, y });
      ops.push(`moveTo(${fmt(x)},${fmt(y)})`);
    },
    lineTo: (x: number, y: number) => {
      const n = bump('lineTo');
      checkNums('lineTo', [x, y]);
      maybeThrow('lineTo', n);
      pathCmdCount += 1;
      pathPoints.push({ x, y });
      ops.push(`lineTo(${fmt(x)},${fmt(y)})`);
    },
    closePath: () => {
      bump('closePath');
      pathClosed = true;
      ops.push('closePath');
    },
    arc: (x: number, y: number, r: number, start: number, end: number) => {
      const n = bump('arc');
      checkNums('arc', [x, y, r, start, end]);
      maybeThrow('arc', n);
      pathCmdCount += 1;
      ops.push(`arc(${fmt(x)},${fmt(y)},${fmt(r)},${fmt(start)},${fmt(end)})`);
    },
    stroke: () => {
      const n = bump('stroke');
      maybeThrow('stroke', n);
      const s = typeof strokeStyle === 'string' ? strokeStyle : String(strokeStyle);
      paints.push({
        kind: 'stroke',
        style: s,
        globalAlpha,
        lineWidth,
        dash: [...currentDash],
        pathCmdCount,
        pathClosed,
        pathPoints: [...pathPoints],
      });
      ops.push(
        `stroke(${s},lw=${fmt(lineWidth)},a=${fmt(globalAlpha)},d=[${currentDash.join(',')}])`,
      );
    },
    fill: () => {
      const n = bump('fill');
      maybeThrow('fill', n);
      const styleSnapshot: string | RecordedGradient = isRecordedGradient(fillStyle)
        ? fillStyle
        : typeof fillStyle === 'string'
          ? fillStyle
          : String(fillStyle);
      paints.push({
        kind: 'fill',
        style: styleSnapshot,
        globalAlpha,
        lineWidth,
        dash: [...currentDash],
        pathCmdCount,
        pathClosed,
        pathPoints: [...pathPoints],
      });
      const label = isRecordedGradient(styleSnapshot)
        ? `grad(${styleSnapshot.stops.map((st) => `${st.offset}:${st.color}`).join('|')})`
        : styleSnapshot;
      ops.push(`fill(${label},a=${fmt(globalAlpha)})`);
    },
  };

  if (!options.omitEllipse) {
    raw.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number,
    ) => {
      bump('ellipse');
      checkNums('ellipse', [x, y, rx, ry, rot, start, end]);
      pathCmdCount += 1;
      ops.push(
        `ellipse(${fmt(x)},${fmt(y)},${fmt(rx)},${fmt(ry)},${fmt(rot)},${fmt(start)},${fmt(end)})`,
      );
    };
  }

  if (!options.omitSetLineDash) {
    raw.setLineDash = (segments: number[]) => {
      bump('setLineDash');
      if (options.throwOnSetLineDash) {
        throw new Error('Injected setLineDash failure');
      }
      currentDash = [...segments];
      ops.push(`setLineDash([${segments.join(',')}])`);
    };
  }

  if (!options.omitRadialGradient) {
    raw.createRadialGradient = (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => {
      bump('createRadialGradient');
      checkNums('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      if (options.throwOnRadialGradient) {
        throw new Error('Injected createRadialGradient failure');
      }
      if (options.nullRadialGradient) {
        return null;
      }
      const stops: Array<{ readonly offset: number; readonly color: string }> = [];
      const grad: RecordedGradient = {
        kind: 'radial',
        args: [x0, y0, r0, x1, y1, r1],
        stops,
        addColorStop(offset: number, color: string) {
          checkNums('addColorStop', [offset]);
          if (options.throwOnAddColorStop) {
            throw new Error('Injected addColorStop failure');
          }
          stops.push({ offset, color });
        },
      };
      gradients.push(grad);
      ops.push(`createRadialGradient(${fmt(x0)},${fmt(y0)},${fmt(r0)},${fmt(x1)},${fmt(y1)},${fmt(r1)})`);
      return grad;
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    paints,
    gradients,
    opCounts,
    getSaveDepth: () => saveDepth,
    getSaveCalls: () => saveCalls,
    getShadowBlurWrites: () => shadowBlurWrites,
    getNonFiniteArgs: () => nonFiniteArgs,
    getCurrentDash: () => [...currentDash],
  };
}

function makeParams(
  overrides: Partial<BattleStageAtmosphereParams> = {},
): BattleStageAtmosphereParams {
  return {
    floor: 1,
    width: 1280,
    height: 720,
    daisCx: 605,
    daisCy: 356,
    outerRx: 330,
    outerRy: 62,
    innerRx: 278,
    innerRy: 49,
    elapsedSec: 0,
    reducedMotion: false,
    reducedStimulus: false,
    isBoss: false,
    ...overrides,
  };
}

function extractColorSamples(paints: readonly RecordedPaintOp[]): Array<{
  readonly kind: 'fill' | 'stroke' | 'gradientStop';
  readonly color: string;
  readonly effectiveAlpha: number;
  readonly rgba: RgbaColor;
}> {
  const out: Array<{
    readonly kind: 'fill' | 'stroke' | 'gradientStop';
    readonly color: string;
    readonly effectiveAlpha: number;
    readonly rgba: RgbaColor;
  }> = [];

  for (const paint of paints) {
    if (isRecordedGradient(paint.style)) {
      for (const stop of paint.style.stops) {
        const rgba = parseCanvasColor(stop.color);
        out.push({
          kind: 'gradientStop',
          color: stop.color,
          effectiveAlpha: rgba.a * paint.globalAlpha,
          rgba,
        });
      }
    } else {
      const rgba = parseCanvasColor(paint.style);
      out.push({
        kind: paint.kind,
        color: paint.style,
        effectiveAlpha: rgba.a * paint.globalAlpha,
        rgba,
      });
    }
  }

  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// =============================================================================
// 3. Floor Palette Contract & Normalization
// =============================================================================

describe('Art R10 #1: FloorBattleAtmospherePalette API & floor normalization', () => {
  it('returns frozen, distinct, floor-backed palettes for all 5 floors with zero pure black/white', () => {
    const signatures = new Set<string>();

    for (const floor of ALL_FLOORS) {
      const pal = getFloorBattleAtmospherePalette(floor);
      const spec = FLOOR_THEMES[floor];
      expect(Object.isFrozen(pal)).toBe(true);
      expect(pal.floor).toBe(floor);
      expect(pal.themeId).toBe(spec.id);
      expect(pal.motif).toBe(spec.motif);
      // Same precomputed reference on repeated queries (zero allocations)
      expect(getFloorBattleAtmospherePalette(floor)).toBe(pal);

      const colorFields = [
        pal.ambientInnerFill,
        pal.ambientMidFill,
        pal.ambientEdgeClear,
        pal.ambientFallbackFill,
        pal.primaryStroke,
        pal.secondaryStroke,
        pal.inlayFill,
        pal.accentStroke,
        pal.ambientRimStroke,
        pal.accentGlintFill,
        pal.bossOuterRim,
        pal.bossInnerAccent,
        pal.bossFinialFill,
      ];

      for (const c of colorFields) {
        const parsed = parseCanvasColor(c);
        const isPureBlack = parsed.r === 0 && parsed.g === 0 && parsed.b === 0;
        const isPureWhite = parsed.r === 255 && parsed.g === 255 && parsed.b === 255;
        expect(isPureBlack).toBe(false);
        expect(isPureWhite).toBe(false);
      }

      signatures.add(colorFields.join('|'));
    }

    expect(signatures.size).toBe(5);
  });

  it('safely clamps and normalizes invalid, non-finite, and out-of-range floor numbers into 1..5', () => {
    const f1 = getFloorBattleAtmospherePalette(1);
    const f2 = getFloorBattleAtmospherePalette(2);
    const f5 = getFloorBattleAtmospherePalette(5);

    expect(getFloorBattleAtmospherePalette(0)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(-7)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(Number.NaN)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(Number.POSITIVE_INFINITY)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(Number.NEGATIVE_INFINITY)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(undefined as unknown as number)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(2.9)).toBe(f2);
    expect(getFloorBattleAtmospherePalette(6)).toBe(f5);
    expect(getFloorBattleAtmospherePalette(999)).toBe(f5);
  });
});

// =============================================================================
// 4. Five-Floor Architectural Identity, Grayscale Geometry & Boss Elevation
// =============================================================================

describe('Art R10 #2: Five-floor distinct geometry, colors, boss elevation & fallback', () => {
  it('renders 5 unmistakable floor signatures with distinct colors AND distinct grayscale geometry op profiles', () => {
    const colorSignatures = new Set<string>();
    const geometrySignatures = new Set<string>();

    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx();
      const ok = drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor, elapsedSec: 1.2 }));

      expect(ok).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);
      expect(rec.getShadowBlurWrites()).toBe(0);
      expect(rec.paints.length).toBeGreaterThanOrEqual(4);

      const colors = extractColorSamples(rec.paints)
        .map((s) => s.color)
        .sort()
        .join(';');
      colorSignatures.add(colors);

      // Geometry-only profile (stripping color values to prove grayscale structural distinctness)
      const geomProfile = [
        `moveTo:${rec.opCounts.moveTo ?? 0}`,
        `lineTo:${rec.opCounts.lineTo ?? 0}`,
        `closePath:${rec.opCounts.closePath ?? 0}`,
        `arc:${rec.opCounts.arc ?? 0}`,
        `ellipse:${rec.opCounts.ellipse ?? 0}`,
        `fill:${rec.opCounts.fill ?? 0}`,
        `stroke:${rec.opCounts.stroke ?? 0}`,
        `dashed:${rec.paints.filter((p) => p.dash.length > 0).length}`,
      ].join('|');
      geometrySignatures.add(geomProfile);
    }

    expect(colorSignatures.size).toBe(5);
    expect(geometrySignatures.size).toBe(5);
  });

  it('adds distinct ceremonial boss elevation geometry on every floor when isBoss is true', () => {
    for (const floor of ALL_FLOORS) {
      const normalRec = createRecordingCtx();
      const bossRec = createRecordingCtx();

      expect(drawFloorBattleDaisAtmosphere(normalRec.ctx, makeParams({ floor, isBoss: false }))).toBe(true);
      expect(drawFloorBattleDaisAtmosphere(bossRec.ctx, makeParams({ floor, isBoss: true }))).toBe(true);

      expect(bossRec.getSaveDepth()).toBe(0);
      expect(bossRec.getNonFiniteArgs()).toEqual([]);
      expect(bossRec.paints.length).toBeGreaterThan(normalRec.paints.length);
      expect(bossRec.ops.length).toBeGreaterThan(normalRec.ops.length);
      // Boss adds 2 ceremonial rings (ellipse), 4 double-chevron corner brackets (stroke), and 4 finial diamonds (fill)
      expect((bossRec.opCounts.fill ?? 0) - (normalRec.opCounts.fill ?? 0)).toBe(4);
      expect((bossRec.opCounts.stroke ?? 0) - (normalRec.opCounts.stroke ?? 0)).toBe(3);
    }
  });

  it('supports compact 1024x640 layouts and contexts lacking ctx.ellipse via scale+arc fallback', () => {
    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx({ omitEllipse: true });
      const ok = drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({
          floor,
          width: 1024,
          height: 640,
          daisCx: 492,
          daisCy: 318,
          outerRx: 264,
          outerRy: 54,
          innerRx: 222,
          innerRy: 42,
          isBoss: true,
        }),
      );
      expect(ok).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);
      expect(rec.opCounts.ellipse ?? 0).toBe(0);
      expect(rec.opCounts.arc ?? 0).toBeGreaterThan(0);
    }
  });

  it('preserves caller globalAlpha (< 1) and binds each floor to its authentic FLOOR_THEMES hue tokens', () => {
    const expectedFloorAccentHex: Readonly<Record<FloorNumber, string>> = {
      1: PALETTE.amberPrimary,
      2: FLOOR_THEMES[2].palette.accentMid,
      3: FLOOR_THEMES[3].palette.accentMid,
      4: FLOOR_THEMES[4].palette.accentMid,
      5: FLOOR_THEMES[5].palette.wallTrimStrong,
    };

    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx({ initialAlpha: 0.5 });
      expect(
        drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({ floor, elapsedSec: 1.366, isBoss: true }),
        ),
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);

      for (const paint of rec.paints) {
        expect(paint.globalAlpha).toBeLessThanOrEqual(0.5 + 1e-9);
      }

      const targetRgb = rgbFromHex(expectedFloorAccentHex[floor]);
      const samples = extractColorSamples(rec.paints);
      const matchedFloorHue = samples.some(
        (s) =>
          Math.round(s.rgba.r) === targetRgb.r &&
          Math.round(s.rgba.g) === targetRgb.g &&
          Math.round(s.rgba.b) === targetRgb.b,
      );
      expect(matchedFloorHue, `Floor ${floor} must emit its theme accent hue`).toBe(true);
    }
  });

  it('keeps Floor 2 inner stele tablet frame uninverted (top < bottom, left < right) at extreme aspect ratios', () => {
    const rec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({
          floor: 2,
          outerRx: 2000,
          outerRy: 20,
          innerRx: 1700,
          innerRy: 15,
          isBoss: false,
        }),
      ),
    ).toBe(true);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getNonFiniteArgs()).toEqual([]);

    // Floor 2 emits 2 closed 4-point inner stele hairline frames (west and east)
    const innerSteleFrames = rec.paints.filter(
      (p) => p.kind === 'stroke' && p.pathClosed && p.pathPoints.length === 4,
    );
    expect(innerSteleFrames.length).toBe(2);
    for (const frame of innerSteleFrames) {
      const p0 = frame.pathPoints[0]!;
      const p1 = frame.pathPoints[1]!;
      const p2 = frame.pathPoints[2]!;
      // Top-left (p0) to top-right (p1) to bottom-right (p2)
      expect(p0.x).toBeLessThan(p1.x);
      expect(p0.y).toBeLessThan(p2.y);
    }
  });
});

// =============================================================================
// 5. Strict sRGB Alpha-Over Composited Luminance Restraint (Normal + Machado CVD)
// =============================================================================

describe('Art R10 #3: Strict composited background luminance ceiling (L <= 0.045)', () => {
  const BASE_SUBSTRATES: ReadonlyArray<{ readonly name: string; readonly hex: string }> = [
    { name: 'PALETTE.bgAbyss', hex: PALETTE.bgAbyss },
    { name: 'PALETTE.bgIndigo', hex: PALETTE.bgIndigo },
    { name: 'specAbyss(#0A0A14)', hex: '#0A0A14' },
    { name: 'specIndigo(#121226)', hex: '#121226' },
  ];

  it('keeps every single fill, gradient stop, stroke, and 2-layer stack strictly <= 0.045 across all 5 floors x normal/boss x animated/calm x Normal+P/D/T CVD', () => {
    const timestamps = [0, 1.366, 2.732, 4.098, 7.3];

    for (const floor of ALL_FLOORS) {
      const floorBaseHex = FLOOR_THEMES[floor].palette.floorBase;
      const substrates = [
        ...BASE_SUBSTRATES,
        { name: `floor${floor}.floorBase`, hex: floorBaseHex },
      ];

      for (const isBoss of [false, true]) {
        const modeConfigs = [
          { label: 'calm-rm', reducedMotion: true, reducedStimulus: false, times: [0] },
          { label: 'calm-rs', reducedMotion: false, reducedStimulus: true, times: [0] },
          { label: 'animated', reducedMotion: false, reducedStimulus: false, times: timestamps },
        ];

        for (const cfg of modeConfigs) {
          for (const elapsedSec of cfg.times) {
            const rec = createRecordingCtx();
            const ok = drawFloorBattleDaisAtmosphere(
              rec.ctx,
              makeParams({
                floor,
                isBoss,
                elapsedSec,
                reducedMotion: cfg.reducedMotion,
                reducedStimulus: cfg.reducedStimulus,
              }),
            );
            expect(ok).toBe(true);

            const samples = extractColorSamples(rec.paints);
            expect(samples.length).toBeGreaterThan(0);

            const washStops = samples.filter((s) => s.kind === 'gradientStop');

            for (const sub of substrates) {
              const bgRgb = rgbFromHex(sub.hex);

              for (const mode of ALL_VISION_MODES) {
                // Track worst ambient wash RGB over this substrate so we also verify 2-layer stacking
                let worstWashRgb = bgRgb;
                let worstWashLum = relativeLuminanceRgb(bgRgb, mode);

                for (const stop of washStops) {
                  const blended = compositeOver(stop.rgba, bgRgb, stop.effectiveAlpha);
                  const lum = relativeLuminanceRgb(blended, mode);
                  expect(
                    lum,
                    `F${floor} boss=${isBoss} ${cfg.label} t=${elapsedSec} ${sub.name} ${mode} stop=${stop.color}`,
                  ).toBeLessThanOrEqual(0.045);
                  if (lum > worstWashLum) {
                    worstWashLum = lum;
                    worstWashRgb = blended;
                  }
                }

                // Check every fill & stroke both directly over base AND stacked over worst ambient wash
                for (const s of samples) {
                  if (s.kind === 'gradientStop') continue;
                  const direct = compositeOver(s.rgba, bgRgb, s.effectiveAlpha);
                  const directLum = relativeLuminanceRgb(direct, mode);
                  expect(
                    directLum,
                    `Direct F${floor} boss=${isBoss} ${cfg.label} t=${elapsedSec} ${sub.name} ${mode} ${s.kind}=${s.color}`,
                  ).toBeLessThanOrEqual(0.045);

                  const stacked = compositeOver(s.rgba, worstWashRgb, s.effectiveAlpha);
                  const stackedLum = relativeLuminanceRgb(stacked, mode);
                  expect(
                    stackedLum,
                    `Stacked F${floor} boss=${isBoss} ${cfg.label} t=${elapsedSec} ${sub.name} ${mode} ${s.kind}=${s.color}`,
                  ).toBeLessThanOrEqual(0.045);
                }
              }
            }
          }
        }
      }
    }
  });

  it('preserves WCAG AA foreground readability (>= 4.5:1 text / >= 3.0:1 UI accents) over worst-case composited atmosphere', () => {
    const bgRgb = rgbFromHex(PALETTE.bgIndigo);
    const textPrimaryRgb = rgbFromHex(PALETTE.textPrimary);
    const allyTealRgb = rgbFromHex(PALETTE.allyTeal);
    const foeOchreRgb = rgbFromHex(PALETTE.foeOchre);
    const amberPrimaryRgb = rgbFromHex(PALETTE.amberPrimary);

    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx();
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({ floor, isBoss: true, reducedMotion: true }),
      );
      const samples = extractColorSamples(rec.paints);

      for (const s of samples) {
        const comp = compositeOver(s.rgba, bgRgb, s.effectiveAlpha);
        for (const mode of ALL_VISION_MODES) {
          expect(wcagContrastRatio(textPrimaryRgb, comp, mode)).toBeGreaterThanOrEqual(7.0);
          expect(wcagContrastRatio(allyTealRgb, comp, mode)).toBeGreaterThanOrEqual(4.5);
          expect(wcagContrastRatio(amberPrimaryRgb, comp, mode)).toBeGreaterThanOrEqual(4.5);
          expect(wcagContrastRatio(foeOchreRgb, comp, mode)).toBeGreaterThanOrEqual(3.5);
        }
      }
    }
  });

  it('keeps ambientFallbackFill and bossOuterRim + bossFinialFill stacked strictly <= 0.045 across all 5 floors & vision modes', () => {
    for (const floor of ALL_FLOORS) {
      const pal = getFloorBattleAtmospherePalette(floor);
      const fallbackRgba = parseCanvasColor(pal.ambientFallbackFill);
      const bossRimRgba = parseCanvasColor(pal.bossOuterRim);
      const bossFinialRgba = parseCanvasColor(pal.bossFinialFill);

      // Verify runtime emission of ambientFallbackFill when radial gradient is absent
      const fallbackRec = createRecordingCtx({ omitRadialGradient: true });
      expect(
        drawFloorBattleDaisAtmosphere(
          fallbackRec.ctx,
          makeParams({ floor, isBoss: true, reducedMotion: true }),
        ),
      ).toBe(true);
      expect(fallbackRec.paints[0]?.style).toBe(pal.ambientFallbackFill);

      const substrates = [
        ...BASE_SUBSTRATES,
        { name: `floor${floor}.floorBase`, hex: FLOOR_THEMES[floor].palette.floorBase },
      ];

      for (const sub of substrates) {
        const bgRgb = rgbFromHex(sub.hex);
        const overFallback = compositeOver(fallbackRgba, bgRgb, fallbackRgba.a);
        const rimOverBase = compositeOver(bossRimRgba, bgRgb, bossRimRgba.a);
        const finialOverRim = compositeOver(bossFinialRgba, rimOverBase, bossFinialRgba.a);
        const rimOverFallback = compositeOver(bossRimRgba, overFallback, bossRimRgba.a);
        const finialOverRimFallback = compositeOver(
          bossFinialRgba,
          rimOverFallback,
          bossFinialRgba.a,
        );

        for (const mode of ALL_VISION_MODES) {
          expect(
            relativeLuminanceRgb(overFallback, mode),
            `F${floor} ${sub.name} ${mode} ambientFallbackFill`,
          ).toBeLessThanOrEqual(0.045);
          expect(
            relativeLuminanceRgb(finialOverRim, mode),
            `F${floor} ${sub.name} ${mode} bossOuterRim+bossFinialFill`,
          ).toBeLessThanOrEqual(0.045);
          expect(
            relativeLuminanceRgb(finialOverRimFallback, mode),
            `F${floor} ${sub.name} ${mode} fallback+bossOuterRim+bossFinialFill`,
          ).toBeLessThanOrEqual(0.045);
        }
      }
    }
  });
});

// =============================================================================
// 6. Accessibility Calm Modes & Deterministic Repeatability
// =============================================================================

describe('Art R10 #4: reducedMotion & reducedStimulus time-invariance and determinism', () => {
  it('produces byte-identical draw ops for elapsedSec=0 vs elapsedSec=7.3 under reducedMotion or reducedStimulus', () => {
    for (const floor of ALL_FLOORS) {
      for (const isBoss of [false, true]) {
        // reducedMotion: true
        const rm0 = createRecordingCtx();
        const rm7 = createRecordingCtx();
        drawFloorBattleDaisAtmosphere(
          rm0.ctx,
          makeParams({ floor, isBoss, elapsedSec: 0, reducedMotion: true, reducedStimulus: false }),
        );
        drawFloorBattleDaisAtmosphere(
          rm7.ctx,
          makeParams({ floor, isBoss, elapsedSec: 7.3, reducedMotion: true, reducedStimulus: false }),
        );
        expect(rm7.ops).toEqual(rm0.ops);

        // reducedStimulus: true
        const rs0 = createRecordingCtx();
        const rs7 = createRecordingCtx();
        drawFloorBattleDaisAtmosphere(
          rs0.ctx,
          makeParams({ floor, isBoss, elapsedSec: 0, reducedMotion: false, reducedStimulus: true }),
        );
        drawFloorBattleDaisAtmosphere(
          rs7.ctx,
          makeParams({ floor, isBoss, elapsedSec: 7.3, reducedMotion: false, reducedStimulus: true }),
        );
        expect(rs7.ops).toEqual(rs0.ops);
      }
    }
  });

  it('subtly breathes when both reducedMotion and reducedStimulus are false, and repeats deterministically', () => {
    for (const floor of ALL_FLOORS) {
      const peakA = createRecordingCtx();
      const peakB = createRecordingCtx();
      const trough = createRecordingCtx();

      drawFloorBattleDaisAtmosphere(peakA.ctx, makeParams({ floor, elapsedSec: 1.366 }));
      drawFloorBattleDaisAtmosphere(peakB.ctx, makeParams({ floor, elapsedSec: 1.366 }));
      drawFloorBattleDaisAtmosphere(trough.ctx, makeParams({ floor, elapsedSec: 4.098 }));

      // Deterministic repeatability
      expect(peakB.ops).toEqual(peakA.ops);
      // Animated breathing creates measurable difference between peak and trough
      expect(trough.ops).not.toEqual(peakA.ops);
    }
  });
});

// =============================================================================
// 7. Day-0 Hardening: Primitive Matrix, Parameter Validation & Fault Isolation
// =============================================================================

describe('Art R10 #5: Entry guards, parameter validation & mid-draw throw safety', () => {
  const REQUIRED_PRIMITIVES = [
    'save',
    'restore',
    'translate',
    'scale',
    'beginPath',
    'moveTo',
    'lineTo',
    'closePath',
    'arc',
    'stroke',
    'fill',
  ] as const;

  it('rejects null, undefined, {}, primitives, and every single missing primitive in the 11-op matrix with false and 0 save() calls', () => {
    const degenerateInputs: unknown[] = [null, undefined, {}, 42, 'ctx', []];
    for (const badCtx of degenerateInputs) {
      expect(hasBattleAtmosphereDrawPrimitives(badCtx)).toBe(false);
      expect(
        drawFloorBattleDaisAtmosphere(badCtx as CanvasRenderingContext2D, makeParams()),
      ).toBe(false);
    }

    for (const missingKey of REQUIRED_PRIMITIVES) {
      let saveCalls = 0;
      const stub: Record<string, unknown> = {
        save: () => {
          saveCalls += 1;
        },
        restore: () => {},
        translate: () => {},
        scale: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        closePath: () => {},
        arc: () => {},
        stroke: () => {},
        fill: () => {},
      };
      delete stub[missingKey];

      expect(hasBattleAtmosphereDrawPrimitives(stub)).toBe(false);
      expect(
        drawFloorBattleDaisAtmosphere(stub as unknown as CanvasRenderingContext2D, makeParams()),
      ).toBe(false);
      expect(saveCalls).toBe(0);
    }
  });

  it('rejects invalid/non-finite/zero/negative dimensions and radii with 0 save() calls', () => {
    const badParamCases: Array<Partial<BattleStageAtmosphereParams>> = [
      { width: 0 },
      { width: -1280 },
      { width: Number.NaN },
      { width: Number.POSITIVE_INFINITY },
      { height: 0 },
      { height: -720 },
      { height: Number.NaN },
      { daisCx: Number.NaN },
      { daisCx: Number.POSITIVE_INFINITY },
      { daisCy: Number.NEGATIVE_INFINITY },
      { outerRx: 0 },
      { outerRx: -100 },
      { outerRx: Number.NaN },
      { outerRx: Number.MAX_VALUE },
      { outerRy: 0 },
      { outerRy: -30 },
      { outerRy: Number.POSITIVE_INFINITY },
      { innerRx: 0 },
      { innerRx: -50 },
      { innerRx: Number.NaN },
      { innerRy: 0 },
      { innerRy: -10 },
      { innerRy: Number.NEGATIVE_INFINITY },
    ];

    for (const override of badParamCases) {
      const rec = createRecordingCtx();
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams(override))).toBe(false);
      expect(rec.getSaveCalls()).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }

    const nullRec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        nullRec.ctx,
        null as unknown as BattleStageAtmosphereParams,
      ),
    ).toBe(false);
    expect(nullRec.getSaveCalls()).toBe(0);
  });

  it('sanitizes non-finite and extreme elapsedSec safely and handles inverted inner radii', () => {
    const baseline = createRecordingCtx();
    expect(drawFloorBattleDaisAtmosphere(baseline.ctx, makeParams({ floor: 4, elapsedSec: 0 }))).toBe(true);

    for (const badElapsed of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const rec = createRecordingCtx();
      expect(
        drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 4, elapsedSec: badElapsed })),
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);
      expect(rec.ops).toEqual(baseline.ops);
    }

    // Extreme finite elapsedSec must not overflow sine phase into NaN
    const hugeTimeRec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        hugeTimeRec.ctx,
        makeParams({ floor: 4, elapsedSec: Number.MAX_VALUE }),
      ),
    ).toBe(true);
    expect(hugeTimeRec.getSaveDepth()).toBe(0);
    expect(hugeTimeRec.getNonFiniteArgs()).toEqual([]);

    // Inverted innerRx/innerRy >= outerRx/outerRy safely clamps without NaN
    const invRec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        invRec.ctx,
        makeParams({ floor: 1, outerRx: 200, outerRy: 50, innerRx: 260, innerRy: 80 }),
      ),
    ).toBe(true);
    expect(invRec.getSaveDepth()).toBe(0);
    expect(invRec.getNonFiniteArgs()).toEqual([]);
  });

  it('prevents IEEE-754 float64 overflow for near-max valid radii (1e308 / 9e307) across all 5 floors with and without ellipse', () => {
    for (const omitEllipse of [false, true]) {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx({ omitEllipse });
        const ok = drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({
            floor,
            daisCx: 0,
            daisCy: 0,
            outerRx: 1e308,
            outerRy: 1e308,
            innerRx: 9e307,
            innerRy: 9e307,
            isBoss: true,
          }),
        );
        expect(ok, `F${floor} omitEllipse=${omitEllipse}`).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs(), `F${floor} omitEllipse=${omitEllipse}`).toEqual([]);
      }
    }

    // Extreme cross-axis aspect ratio near MAX_VALUE must not overflow keystone X on Floor 4
    const crossAxisRec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        crossAxisRec.ctx,
        makeParams({
          floor: 4,
          daisCx: 1.79e308,
          daisCy: 0,
          outerRx: 10,
          outerRy: 1e308,
          innerRx: 8,
          innerRy: 9e307,
          isBoss: true,
        }),
      ),
    ).toBe(true);
    expect(crossAxisRec.getSaveDepth()).toBe(0);
    expect(crossAxisRec.getNonFiniteArgs()).toEqual([]);
  });

  it('degrades gracefully when globalAlpha getter or setter throws', () => {
    for (const opts of [
      { throwOnGlobalAlphaGet: true },
      { throwOnGlobalAlphaSet: true },
      { throwOnGlobalAlphaGet: true, throwOnGlobalAlphaSet: true },
    ]) {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx(opts);
        expect(
          drawFloorBattleDaisAtmosphere(
            rec.ctx,
            makeParams({ floor, isBoss: true, elapsedSec: 1.366 }),
          ),
        ).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs()).toEqual([]);
      }
    }
  });

  it('degrades gracefully when createRadialGradient or setLineDash is missing, returns null, or throws', () => {
    const fallbackCases: MockCanvasOptions[] = [
      { omitRadialGradient: true },
      { nullRadialGradient: true },
      { throwOnRadialGradient: true },
      { throwOnAddColorStop: true },
      { omitSetLineDash: true },
      { throwOnSetLineDash: true },
    ];

    for (const opts of fallbackCases) {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx(opts);
        expect(
          drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor, isBoss: true })),
        ).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs()).toEqual([]);

        if (
          opts.omitRadialGradient ||
          opts.nullRadialGradient ||
          opts.throwOnRadialGradient ||
          opts.throwOnAddColorStop
        ) {
          const pal = getFloorBattleAtmospherePalette(floor);
          const firstFill = rec.paints.find((p) => p.kind === 'fill');
          expect(firstFill?.style).toBe(pal.ambientFallbackFill);
        }
      }
    }
  });

  it('always unwinds saveDepth === 0 (including depth-2 nested saves) and explicitly resets setLineDash([]) before outer restore on mid-draw exceptions', () => {
    const throwSpecs: Array<{
      readonly floor: FloorNumber;
      readonly op: 'stroke' | 'fill' | 'arc' | 'lineTo';
      readonly atCall: number;
      readonly omitEllipse?: boolean;
      readonly expectDashResetBeforeRestore?: boolean;
    }> = [
      { floor: 1, op: 'lineTo', atCall: 3 },
      // Depth-2 throw inside drawAmbientDaisWash (save -> save -> arc)
      { floor: 1, op: 'arc', atCall: 1 },
      // Depth-2/3 throw inside traceEllipticalArcSafe fallback when ellipse is omitted
      { floor: 4, op: 'arc', atCall: 2, omitEllipse: true },
      // Mid-dashed-stroke throws on Floors 2, 3, and 5 must reset setLineDash([]) BEFORE final restore
      { floor: 2, op: 'stroke', atCall: 7, expectDashResetBeforeRestore: true },
      { floor: 3, op: 'stroke', atCall: 3, expectDashResetBeforeRestore: true },
      { floor: 5, op: 'stroke', atCall: 3, expectDashResetBeforeRestore: true },
      { floor: 4, op: 'fill', atCall: 2 },
      { floor: 5, op: 'arc', atCall: 2 },
    ];

    for (const spec of throwSpecs) {
      const rec = createRecordingCtx({
        omitEllipse: spec.omitEllipse,
        throwOnOp: { op: spec.op, atCall: spec.atCall },
      });
      expect(() =>
        drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({ floor: spec.floor, isBoss: true }),
        ),
      ).toThrow(/Injected mid-draw failure/);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getCurrentDash()).toEqual([]);

      if (spec.expectDashResetBeforeRestore) {
        const nonEmptyDashIdx = rec.ops.findIndex(
          (op) => op.startsWith('setLineDash([') && op !== 'setLineDash([])',
        );
        const resetAfterDashIdx = rec.ops.indexOf('setLineDash([])', nonEmptyDashIdx + 1);
        const finalRestoreIdx = rec.ops.lastIndexOf('restore');
        expect(nonEmptyDashIdx, `F${spec.floor} must enter dashed stroke`).toBeGreaterThan(-1);
        expect(
          resetAfterDashIdx,
          `F${spec.floor} must explicitly call setLineDash([]) in finally`,
        ).toBeGreaterThan(nonEmptyDashIdx);
        expect(
          resetAfterDashIdx,
          `F${spec.floor} must reset setLineDash([]) before final outer restore`,
        ).toBeLessThan(finalRestoreIdx);
      }
    }
  });
});

// =============================================================================
// 8. Zero Cache Churn & Static Redlines
// =============================================================================

describe('Art R10 #6: Zero WITH_ALPHA_CACHE churn, zero Math.random, zero shadowBlur & clean source', () => {
  it('incurs zero Map.prototype.set churn and zero Math.random calls across 50 draws covering all floors', () => {
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const randSpy = vi.spyOn(Math, 'random');

    for (let rep = 0; rep < 5; rep += 1) {
      for (const floor of ALL_FLOORS) {
        for (const isBoss of [false, true]) {
          const rec = createRecordingCtx();
          expect(
            drawFloorBattleDaisAtmosphere(
              rec.ctx,
              makeParams({
                floor,
                isBoss,
                elapsedSec: rep * 1.1 + floor * 0.3,
                reducedMotion: rep === 0,
                reducedStimulus: rep === 1,
              }),
            ),
          ).toBe(true);
          expect(rec.getShadowBlurWrites()).toBe(0);
        }
      }
    }

    expect(mapSetSpy).not.toHaveBeenCalled();
    expect(randSpy).not.toHaveBeenCalled();
  });

  it('obeys all static source redlines in src/render/battleStageAtmosphere.ts', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/render/battleStageAtmosphere.ts'),
      'utf8',
    );

    expect(src).not.toContain('shadow' + 'Blur');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
    // Zero inline array literals passed to setLineDash(...) or setLineDashSafe(ctx, [...])
    expect(src).not.toMatch(/\.setLineDash\s*\(\s*\[/);
    expect(src).not.toMatch(/setLineDashSafe\s*\([^,)]*,\s*\[/);
    // Zero runtime withAlpha() calls inside drawFloorBattleDaisAtmosphere or its draw helpers
    const drawEntryIdx = src.indexOf('function drawAmbientDaisWash');
    expect(drawEntryIdx).toBeGreaterThan(0);
    expect(src.slice(drawEntryIdx)).not.toContain('withAlpha(');
  });
});
