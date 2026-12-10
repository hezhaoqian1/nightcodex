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
  readonly shouldReturnNullRadialGradient?: (callCount: number) => boolean;
  readonly throwOnRadialGradient?: boolean;
  readonly shouldThrowOnRadialGradient?: (callCount: number) => boolean;
  readonly throwOnAddColorStop?: boolean;
  readonly shouldThrowOnAddColorStop?: (gradCallCount: number, stopIndex: number) => boolean;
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
      const gradCall = bump('createRadialGradient');
      checkNums('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      if (options.throwOnRadialGradient || options.shouldThrowOnRadialGradient?.(gradCall)) {
        throw new Error('Injected createRadialGradient failure');
      }
      if (options.nullRadialGradient || options.shouldReturnNullRadialGradient?.(gradCall)) {
        return null;
      }
      const stops: Array<{ readonly offset: number; readonly color: string }> = [];
      let stopIndex = 0;
      const grad: RecordedGradient = {
        kind: 'radial',
        args: [x0, y0, r0, x1, y1, r1],
        stops,
        addColorStop(offset: number, color: string) {
          bump('addColorStop');
          const currentStopIndex = stopIndex;
          stopIndex += 1;
          checkNums('addColorStop', [offset]);
          if (
            options.throwOnAddColorStop ||
            options.shouldThrowOnAddColorStop?.(gradCall, currentStopIndex)
          ) {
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
    const aspectCases = [
      { outerRx: 2000, outerRy: 20, innerRx: 1700, innerRy: 15 },
      { outerRx: 20, outerRy: 2000, innerRx: 15, innerRy: 1700 },
    ] as const;

    for (const dims of aspectCases) {
      const rec = createRecordingCtx();
      expect(
        drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({
            floor: 2,
            ...dims,
            isBoss: false,
          }),
        ),
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);

      // Floor 2 emits 2 closed 4-point inner stele hairline frames (north and south)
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

// =============================================================================
// 9. Per-Context Ambient Dais Wash Gradient Caching & 5-Failure Breaker (R94-2)
// =============================================================================

describe('Art R94-2: Per-context ambient dais wash gradient caching & 5-failure breaker', () => {
  it('invokes createRadialGradient exactly 1 time across 60 consecutive frames on the same (ctx, floor)', () => {
    const rec = createRecordingCtx({ initialAlpha: 0.72 });
    const pal = getFloorBattleAtmospherePalette(3);
    const washStyles: Array<string | RecordedGradient> = [];

    for (let frame = 0; frame < 60; frame += 1) {
      const paintStart = rec.paints.length;
      const ok = drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({
          floor: 3,
          elapsedSec: frame / 60,
          outerRx: 320 + (frame % 5) * 4,
          outerRy: 60 + (frame % 3) * 2,
          isBoss: frame % 2 === 0,
        }),
      );
      expect(ok).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBeCloseTo(0.72, 9);

      const frameWashFill = rec.paints.slice(paintStart).find((p) => p.kind === 'fill');
      expect(frameWashFill).toBeDefined();
      washStyles.push(frameWashFill!.style);
    }

    expect(rec.opCounts.createRadialGradient).toBe(1);
    expect(rec.opCounts.addColorStop).toBe(3);
    expect(rec.gradients.length).toBe(1);
    expect(rec.getNonFiniteArgs()).toEqual([]);

    const cachedGrad = rec.gradients[0]!;
    expect(cachedGrad.args).toEqual([0, 0, 0.08, 0, 0, 1]);
    expect(cachedGrad.stops).toEqual([
      { offset: 0, color: pal.ambientInnerFill },
      { offset: 0.62, color: pal.ambientMidFill },
      { offset: 1, color: pal.ambientEdgeClear },
    ]);
    for (const style of washStyles) {
      expect(style).toBe(cachedGrad);
    }
  });

  it('creates exactly 5 distinct cached gradients (1 per floor) on the same ctx across 5 x 20 = 100 frames', () => {
    const rec = createRecordingCtx();
    const gradByFloor = new Map<FloorNumber, RecordedGradient>();

    for (let round = 0; round < 20; round += 1) {
      for (const floor of ALL_FLOORS) {
        const paintStart = rec.paints.length;
        const ok = drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({ floor, elapsedSec: round * 0.25 + floor * 0.1 }),
        );
        expect(ok).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);

        const washFill = rec.paints.slice(paintStart).find((p) => p.kind === 'fill');
        expect(washFill).toBeDefined();
        expect(isRecordedGradient(washFill!.style)).toBe(true);
        const grad = washFill!.style as RecordedGradient;

        const existing = gradByFloor.get(floor);
        if (existing === undefined) {
          gradByFloor.set(floor, grad);
        } else {
          expect(grad).toBe(existing);
        }
      }
    }

    expect(rec.opCounts.createRadialGradient).toBe(5);
    expect(rec.opCounts.addColorStop).toBe(15);
    expect(rec.gradients.length).toBe(5);
    expect(new Set(gradByFloor.values()).size).toBe(5);
    expect(rec.getNonFiniteArgs()).toEqual([]);

    for (const floor of ALL_FLOORS) {
      const pal = getFloorBattleAtmospherePalette(floor);
      expect(gradByFloor.get(floor)?.stops).toEqual([
        { offset: 0, color: pal.ambientInnerFill },
        { offset: 0.62, color: pal.ambientMidFill },
        { offset: 1, color: pal.ambientEdgeClear },
      ]);
    }
  });

  it('isolates cached CanvasGradient instances and failure latches across distinct contexts', () => {
    const recA = createRecordingCtx();
    const recB = createRecordingCtx();

    for (let frame = 0; frame < 10; frame += 1) {
      expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 2, elapsedSec: frame }))).toBe(true);
      expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 2, elapsedSec: frame }))).toBe(true);
    }

    expect(recA.opCounts.createRadialGradient).toBe(1);
    expect(recB.opCounts.createRadialGradient).toBe(1);
    expect(recA.gradients.length).toBe(1);
    expect(recB.gradients.length).toBe(1);
    expect(recA.gradients[0]).not.toBe(recB.gradients[0]);

    // Tripping the 5-failure latch on a broken ctx must never affect a healthy sibling ctx
    const broken = createRecordingCtx({ throwOnRadialGradient: true });
    for (let frame = 0; frame < 10; frame += 1) {
      expect(drawFloorBattleDaisAtmosphere(broken.ctx, makeParams({ floor: 1 }))).toBe(true);
    }
    expect(broken.opCounts.createRadialGradient).toBe(5);

    const healthy = createRecordingCtx();
    expect(drawFloorBattleDaisAtmosphere(healthy.ctx, makeParams({ floor: 1 }))).toBe(true);
    expect(healthy.opCounts.createRadialGradient).toBe(1);
    expect(healthy.gradients.length).toBe(1);
  });

  it('never poisons cache on transient createRadialGradient, partial addColorStop, or null failures and recovers cleanly', () => {
    // 1. Transient createRadialGradient throws for first 3 calls, recovers on 4th
    const transientCreateRec = createRecordingCtx({
      initialAlpha: 0.85,
      shouldThrowOnRadialGradient: (call) => call <= 3,
    });
    const pal1 = getFloorBattleAtmospherePalette(1);
    const createWashStyles: Array<string | RecordedGradient> = [];
    for (let frame = 0; frame < 12; frame += 1) {
      const paintStart = transientCreateRec.paints.length;
      expect(
        drawFloorBattleDaisAtmosphere(transientCreateRec.ctx, makeParams({ floor: 1, elapsedSec: frame })),
      ).toBe(true);
      expect(transientCreateRec.getSaveDepth()).toBe(0);
      expect(transientCreateRec.ctx.globalAlpha).toBeCloseTo(0.85, 9);
      createWashStyles.push(
        transientCreateRec.paints.slice(paintStart).find((p) => p.kind === 'fill')!.style,
      );
    }
    expect(transientCreateRec.opCounts.createRadialGradient).toBe(4);
    expect(transientCreateRec.opCounts.addColorStop).toBe(3);
    expect(transientCreateRec.gradients.length).toBe(1);
    for (let i = 0; i < 3; i += 1) {
      expect(createWashStyles[i]).toBe(pal1.ambientFallbackFill);
    }
    for (let i = 3; i < 12; i += 1) {
      expect(createWashStyles[i]).toBe(transientCreateRec.gradients[0]);
    }

    // 2. Transient partial addColorStop throw on stop #2 (index 1) for first 2 calls — never caches partial gradient
    const transientStopRec = createRecordingCtx({
      shouldThrowOnAddColorStop: (gradCall, stopIdx) => gradCall <= 2 && stopIdx === 1,
    });
    const pal4 = getFloorBattleAtmospherePalette(4);
    const stopWashStyles: Array<string | RecordedGradient> = [];
    for (let frame = 0; frame < 12; frame += 1) {
      const paintStart = transientStopRec.paints.length;
      expect(
        drawFloorBattleDaisAtmosphere(transientStopRec.ctx, makeParams({ floor: 4, elapsedSec: frame })),
      ).toBe(true);
      expect(transientStopRec.getSaveDepth()).toBe(0);
      stopWashStyles.push(
        transientStopRec.paints.slice(paintStart).find((p) => p.kind === 'fill')!.style,
      );
    }
    expect(transientStopRec.opCounts.createRadialGradient).toBe(3);
    expect(transientStopRec.opCounts.addColorStop).toBe(7); // 2 failed calls x 2 stops + 1 complete call x 3 stops
    const goodGrad = transientStopRec.gradients[2]!;
    expect(goodGrad.stops.length).toBe(3);
    for (let i = 0; i < 2; i += 1) {
      expect(stopWashStyles[i]).toBe(pal4.ambientFallbackFill);
    }
    for (let i = 2; i < 12; i += 1) {
      expect(stopWashStyles[i]).toBe(goodGrad);
    }

    // 3. Transient null return for first 2 calls, recovers on 3rd
    const transientNullRec = createRecordingCtx({
      shouldReturnNullRadialGradient: (call) => call <= 2,
    });
    const pal2 = getFloorBattleAtmospherePalette(2);
    const nullWashStyles: Array<string | RecordedGradient> = [];
    for (let frame = 0; frame < 10; frame += 1) {
      const paintStart = transientNullRec.paints.length;
      expect(
        drawFloorBattleDaisAtmosphere(transientNullRec.ctx, makeParams({ floor: 2, elapsedSec: frame })),
      ).toBe(true);
      expect(transientNullRec.getSaveDepth()).toBe(0);
      nullWashStyles.push(
        transientNullRec.paints.slice(paintStart).find((p) => p.kind === 'fill')!.style,
      );
    }
    expect(transientNullRec.opCounts.createRadialGradient).toBe(3);
    expect(transientNullRec.opCounts.addColorStop).toBe(3);
    for (let i = 0; i < 2; i += 1) {
      expect(nullWashStyles[i]).toBe(pal2.ambientFallbackFill);
    }
    for (let i = 2; i < 10; i += 1) {
      expect(nullWashStyles[i]).toBe(transientNullRec.gradients[0]);
    }
  });

  it('latches cleanly after 5 permanent gradient failures and falls back to ambientFallbackFill with balanced ctx state', () => {
    const permanentFailureModes: ReadonlyArray<{
      readonly label: string;
      readonly opts: MockCanvasOptions;
    }> = [
      { label: 'throwOnRadialGradient', opts: { throwOnRadialGradient: true, initialAlpha: 0.65 } },
      { label: 'throwOnAddColorStop', opts: { throwOnAddColorStop: true, initialAlpha: 0.65 } },
      { label: 'nullRadialGradient', opts: { nullRadialGradient: true, initialAlpha: 0.65 } },
    ];

    for (const mode of permanentFailureModes) {
      const rec = createRecordingCtx(mode.opts);

      for (let frame = 0; frame < 25; frame += 1) {
        const floor = ALL_FLOORS[frame % ALL_FLOORS.length]!;
        const pal = getFloorBattleAtmospherePalette(floor);
        const paintStart = rec.paints.length;

        expect(
          drawFloorBattleDaisAtmosphere(
            rec.ctx,
            makeParams({ floor, elapsedSec: frame * 0.1, isBoss: frame % 3 === 0 }),
          ),
          `${mode.label} frame=${frame}`,
        ).toBe(true);
        expect(rec.getSaveDepth(), `${mode.label} frame=${frame}`).toBe(0);
        expect(rec.ctx.globalAlpha).toBeCloseTo(0.65, 9);

        const washFill = rec.paints.slice(paintStart).find((p) => p.kind === 'fill');
        expect(washFill?.style, `${mode.label} frame=${frame}`).toBe(pal.ambientFallbackFill);
      }

      expect(rec.opCounts.createRadialGradient, `${mode.label} must latch after 5 attempts`).toBe(5);
      expect(rec.getNonFiniteArgs()).toEqual([]);
    }
  });
});

// =============================================================================
// 10. Stage 6 R8-C Pixel-Verified Battle-Stage Sightline Clearance (1F, 2F, Boss)
// =============================================================================

describe('Art R10 #7: Stage 6 R8-C battle-stage sightline clearance (1F, 2F, Boss)', () => {
  const DAIS_CX = 605;
  const DAIS_CY = 356;
  const ALLY_BACK_1 = { x: 256, y: 318 } as const;
  const FOE_BACK_0 = { x: 966, y: 334 } as const;

  function polygonCentroid(
    pts: ReadonlyArray<{ readonly x: number; readonly y: number }>,
  ): { readonly x: number; readonly y: number } {
    let sx = 0;
    let sy = 0;
    for (const pt of pts) {
      sx += pt.x;
      sy += pt.y;
    }
    return { x: sx / pts.length, y: sy / pts.length };
  }

  function dist2D(a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  it('places 1F warm amber corner brackets & glints outside front-row occlusion boxes and adds paired north/south threshold glints', () => {
    const rec = createRecordingCtx();
    const pal = getFloorBattleAtmospherePalette(1);
    expect(
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({ floor: 1, isBoss: false, reducedMotion: true }),
      ),
    ).toBe(true);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getNonFiniteArgs()).toEqual([]);

    // 1. 1F ambient wash leans visibly warm amber (r > b) vs cool slate 2F
    const innerRgba = parseCanvasColor(pal.ambientInnerFill);
    const midRgba = parseCanvasColor(pal.ambientMidFill);
    expect(innerRgba.r).toBeGreaterThan(innerRgba.b);
    expect(midRgba.r).toBeGreaterThan(midRgba.b);

    // 2. Four 1F amber corner brackets sit strictly outside front-row occlusion boxes
    const bracketStrokes = rec.paints.filter(
      (p) => p.kind === 'stroke' && p.style === pal.accentStroke && !p.pathClosed,
    );
    expect(bracketStrokes.length).toBeGreaterThanOrEqual(1);
    const bracketPts = bracketStrokes[0]!.pathPoints;
    expect(bracketPts.length).toBe(12); // 4 L-brackets x 3 vertices
    for (const pt of bracketPts) {
      expect(Math.abs(pt.x - DAIS_CX)).toBeGreaterThanOrEqual(285);
    }
    const cornerVertices = [bracketPts[1]!, bracketPts[4]!, bracketPts[7]!, bracketPts[10]!];
    const bracketQuads = new Set<string>();
    for (const v of cornerVertices) {
      expect(Math.abs(v.x - DAIS_CX)).toBeGreaterThanOrEqual(285);
      expect(Math.abs(v.y - DAIS_CY)).toBeGreaterThanOrEqual(64);
      bracketQuads.add(`${v.x < DAIS_CX ? 'W' : 'E'}${v.y < DAIS_CY ? 'N' : 'S'}`);
    }
    expect(bracketQuads.size).toBe(4);

    // 3. Four corner amber diamond glints + four paired north/south central threshold glints
    const glintDiamonds = rec.paints.filter(
      (p) =>
        p.kind === 'fill' &&
        p.style === pal.accentGlintFill &&
        p.pathClosed &&
        p.pathPoints.length === 4,
    );
    expect(glintDiamonds.length).toBe(8);

    const cornerGlints: Array<{ readonly x: number; readonly y: number }> = [];
    const thresholdGlints: Array<{ readonly x: number; readonly y: number }> = [];
    for (const g of glintDiamonds) {
      const c = polygonCentroid(g.pathPoints);
      // Zero glints may fall inside front-row unit occlusion zones (x in [355, 505] or [705, 855])
      const inAllyFrontBox = c.x >= 355 && c.x <= 505;
      const inFoeFrontBox = c.x >= 705 && c.x <= 855;
      expect(inAllyFrontBox || inFoeFrontBox).toBe(false);

      if (Math.abs(c.x - DAIS_CX) >= 285) {
        cornerGlints.push(c);
      } else {
        thresholdGlints.push(c);
      }
    }

    expect(cornerGlints.length).toBe(4);
    for (const c of cornerGlints) {
      expect(Math.abs(c.x - DAIS_CX)).toBeGreaterThanOrEqual(285);
      expect(Math.abs(c.y - DAIS_CY)).toBeGreaterThanOrEqual(64);
    }

    expect(thresholdGlints.length).toBe(4);
    const northThresh = thresholdGlints.filter((c) => c.y < DAIS_CY);
    const southThresh = thresholdGlints.filter((c) => c.y > DAIS_CY);
    expect(northThresh.length).toBe(2);
    expect(southThresh.length).toBe(2);
    for (const c of thresholdGlints) {
      expect(Math.abs(c.x - DAIS_CX)).toBeLessThanOrEqual(115);
      expect(Math.abs(c.x - DAIS_CX)).toBeGreaterThanOrEqual(50);
      expect(Math.abs(c.y - DAIS_CY)).toBeGreaterThanOrEqual(64);
    }
  });

  it('places 2F carved stele epigraph tablets in the unobstructed north/south central corridor and adds 4 clear outer-corner stele pins', () => {
    const rec = createRecordingCtx();
    const pal = getFloorBattleAtmospherePalette(2);
    expect(
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({ floor: 2, isBoss: false, reducedMotion: true }),
      ),
    ).toBe(true);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getNonFiniteArgs()).toEqual([]);

    // 1. Two chamfered horizontal carved stele tablet bodies (north & south)
    const steleBodies = rec.paints.filter(
      (p) => p.kind === 'fill' && p.style === pal.inlayFill && p.pathClosed && p.pathPoints.length === 8,
    );
    expect(steleBodies.length).toBe(2);

    // 2. Two closed 4-point inner stele hairline frames
    const innerFrames = rec.paints.filter(
      (p) =>
        p.kind === 'stroke' &&
        p.style === pal.primaryStroke &&
        p.pathClosed &&
        p.pathPoints.length === 4,
    );
    expect(innerFrames.length).toBe(2);

    // 3. Two epigraph chisel + flanking end-cap stroke passes
    const epigraphStrokes = rec.paints.filter(
      (p) => p.kind === 'stroke' && p.style === pal.secondaryStroke && !p.pathClosed,
    );
    expect(epigraphStrokes.length).toBe(2);

    const bodyCenters = steleBodies.map((b) => polygonCentroid(b.pathPoints));
    expect(bodyCenters.some((c) => c.y < DAIS_CY)).toBe(true);
    expect(bodyCenters.some((c) => c.y > DAIS_CY)).toBe(true);

    for (const paint of [...steleBodies, ...innerFrames, ...epigraphStrokes]) {
      for (const pt of paint.pathPoints) {
        expect(Math.abs(pt.x - DAIS_CX)).toBeLessThanOrEqual(115);
        expect(Math.abs(pt.y - DAIS_CY)).toBeGreaterThanOrEqual(64);
        expect(dist2D(pt, ALLY_BACK_1)).toBeGreaterThanOrEqual(200);
        expect(dist2D(pt, FOE_BACK_0)).toBeGreaterThanOrEqual(200);
      }
    }

    // 4. Four outer-corner jade-slate stele corner pins in clear outer sightlines
    const cornerPins = rec.paints.filter(
      (p) =>
        p.kind === 'fill' &&
        p.style === pal.accentGlintFill &&
        p.pathClosed &&
        p.pathPoints.length === 4,
    );
    expect(cornerPins.length).toBe(4);
    const pinQuads = new Set<string>();
    for (const pin of cornerPins) {
      const c = polygonCentroid(pin.pathPoints);
      expect(Math.abs(c.x - DAIS_CX)).toBeGreaterThanOrEqual(285);
      expect(Math.abs(c.y - DAIS_CY)).toBeGreaterThanOrEqual(64);
      expect(dist2D(c, ALLY_BACK_1)).toBeGreaterThanOrEqual(45);
      expect(dist2D(c, FOE_BACK_0)).toBeGreaterThanOrEqual(45);
      pinQuads.add(`${c.x < DAIS_CX ? 'W' : 'E'}${c.y < DAIS_CY ? 'N' : 'S'}`);
    }
    expect(pinQuads.size).toBe(4);
  });

  it('positions Boss ceremonial north/south finials >= 5px clear of the cy +/- 76 altar apex (|finY - 356| >= 81) across all 5 floors', () => {
    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx();
      const pal = getFloorBattleAtmospherePalette(floor);
      expect(
        drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({ floor, isBoss: true, reducedMotion: true }),
        ),
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);

      const finials = rec.paints.filter(
        (p) =>
          p.kind === 'fill' &&
          p.style === pal.bossFinialFill &&
          p.pathClosed &&
          p.pathPoints.length === 4,
      );
      expect(finials.length).toBe(4);

      const cardinalNS = finials.filter(
        (f) => Math.abs(polygonCentroid(f.pathPoints).x - DAIS_CX) < 1e-6,
      );
      expect(cardinalNS.length).toBe(2);

      const north = cardinalNS.find((f) => polygonCentroid(f.pathPoints).y < DAIS_CY);
      const south = cardinalNS.find((f) => polygonCentroid(f.pathPoints).y > DAIS_CY);
      expect(north).toBeDefined();
      expect(south).toBeDefined();

      for (const finial of [north!, south!]) {
        const center = polygonCentroid(finial.pathPoints);
        expect(
          Math.abs(center.y - DAIS_CY),
          `F${floor} boss finial center clearance`,
        ).toBeGreaterThanOrEqual(81);
        for (const pt of finial.pathPoints) {
          expect(
            Math.abs(pt.y - DAIS_CY),
            `F${floor} boss finial vertex must clear cy +/- 76 altar apex`,
          ).toBeGreaterThan(76);
        }
      }
    }
  });
});

// =============================================================================
// 11. Stage 7 R12 Live-16801 Crispness Lift (3F Bronze & 5F Amethyst / Boss)
// =============================================================================

describe('Art R10 #8: Stage 7 R12 3F bronze & 5F amethyst/boss-finial crispness lift', () => {
  it('lifts 3F ceremonial bronze wash, seal notches, axial inlays & boss finials while preserving strict <= 0.045 Normal + CVD luminance', () => {
    const pal3 = getFloorBattleAtmospherePalette(3);
    const inner = parseCanvasColor(pal3.ambientInnerFill);
    const primary = parseCanvasColor(pal3.primaryStroke);
    const secondary = parseCanvasColor(pal3.secondaryStroke);
    const accent = parseCanvasColor(pal3.accentStroke);
    const rim = parseCanvasColor(pal3.ambientRimStroke);
    const glint = parseCanvasColor(pal3.accentGlintFill);
    const bossRim = parseCanvasColor(pal3.bossOuterRim);
    const bossInner = parseCanvasColor(pal3.bossInnerAccent);
    const bossFinial = parseCanvasColor(pal3.bossFinialFill);

    // Warm tarnished bronze center wash lifts 3F center L cleanly above the live-16801 0.0098 trough
    expect(inner.r).toBeGreaterThan(inner.g);
    expect(inner.g).toBeGreaterThan(inner.b);
    expect(inner.a).toBeGreaterThanOrEqual(0.27);

    const daisBaseRgb = compositeOver(
      rgbFromHex(PALETTE.inkDeep),
      rgbFromHex(PALETTE.bgIndigo),
      0.24,
    );
    const centerBronzeLum = relativeLuminanceRgb(
      compositeOver(inner, daisBaseRgb, inner.a),
      'normal',
    );
    expect(centerBronzeLum).toBeGreaterThanOrEqual(0.014);
    expect(centerBronzeLum).toBeLessThanOrEqual(0.025);

    // Uplifted 3F bronze seal-notch, axial inlay & boss ceremonial visibility floors
    expect(primary.a).toBeGreaterThanOrEqual(0.36);
    expect(secondary.a).toBeGreaterThanOrEqual(0.22);
    expect(accent.a).toBeGreaterThanOrEqual(0.165);
    expect(rim.a).toBeGreaterThanOrEqual(0.125);
    expect(glint.a).toBeGreaterThanOrEqual(0.165);
    expect(bossRim.a).toBeGreaterThanOrEqual(0.11);
    expect(bossInner.a).toBeGreaterThanOrEqual(0.22);
    expect(bossFinial.a).toBeGreaterThanOrEqual(0.13);

    // Keep boss ceremonial tokens cleanly distinct from non-boss 3F tokens
    expect(pal3.bossOuterRim).not.toBe(pal3.accentStroke);
    expect(pal3.bossOuterRim).not.toBe(pal3.ambientRimStroke);
    expect(pal3.bossFinialFill).not.toBe(pal3.accentGlintFill);

    const rec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({ floor: 3, isBoss: true, reducedMotion: true }),
      ),
    ).toBe(true);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getNonFiniteArgs()).toEqual([]);
    expect(rec.paints.some((p) => p.kind === 'stroke' && p.style === pal3.accentStroke)).toBe(true);
    expect(rec.paints.filter((p) => p.kind === 'fill' && p.style === pal3.accentGlintFill)).toHaveLength(4);
    expect(rec.paints.some((p) => p.kind === 'stroke' && p.style === pal3.bossOuterRim)).toBe(true);
    expect(rec.paints.filter((p) => p.kind === 'fill' && p.style === pal3.bossFinialFill)).toHaveLength(4);
  });

  it('lifts 5F amethyst bell-wave resonance, nodal dots & boss finials/aura while preserving strict <= 0.045 Normal + CVD luminance', () => {
    const pal5 = getFloorBattleAtmospherePalette(5);
    const primary = parseCanvasColor(pal5.primaryStroke);
    const secondary = parseCanvasColor(pal5.secondaryStroke);
    const accent = parseCanvasColor(pal5.accentStroke);
    const rim = parseCanvasColor(pal5.ambientRimStroke);
    const glint = parseCanvasColor(pal5.accentGlintFill);
    const bossRim = parseCanvasColor(pal5.bossOuterRim);
    const bossInner = parseCanvasColor(pal5.bossInnerAccent);
    const bossFinial = parseCanvasColor(pal5.bossFinialFill);

    // Uplifted 5F amethyst harmonic bell-wave & boss finial visibility floors
    expect(primary.a).toBeGreaterThanOrEqual(0.38);
    expect(secondary.a).toBeGreaterThanOrEqual(0.2);
    expect(accent.a).toBeGreaterThanOrEqual(0.165);
    expect(rim.a).toBeGreaterThanOrEqual(0.18);
    expect(glint.a).toBeGreaterThanOrEqual(0.155);
    expect(bossRim.a).toBeGreaterThanOrEqual(0.11);
    expect(bossInner.a).toBeGreaterThanOrEqual(0.2);
    expect(bossFinial.a).toBeGreaterThanOrEqual(0.135);

    // Keep boss ceremonial tokens cleanly distinct from non-boss 5F tokens
    expect(pal5.bossOuterRim).not.toBe(pal5.accentStroke);
    expect(pal5.bossFinialFill).not.toBe(pal5.accentGlintFill);
    expect(pal5.ambientRimStroke).not.toBe(pal5.secondaryStroke);

    // 5F boss finials lift cleanly above the live-16801 L=0.015 floor on dark battle grounds
    const finialOverAbyssLum = relativeLuminanceRgb(
      compositeOver(bossFinial, rgbFromHex(PALETTE.bgAbyss), bossFinial.a),
      'normal',
    );
    const finialOverIndigoLum = relativeLuminanceRgb(
      compositeOver(bossFinial, rgbFromHex(PALETTE.bgIndigo), bossFinial.a),
      'normal',
    );
    expect(finialOverAbyssLum).toBeGreaterThanOrEqual(0.017);
    expect(finialOverIndigoLum).toBeGreaterThanOrEqual(0.025);

    const rec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({ floor: 5, isBoss: true, reducedMotion: true }),
      ),
    ).toBe(true);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getNonFiniteArgs()).toEqual([]);
    expect(rec.paints.some((p) => p.kind === 'stroke' && p.style === pal5.accentStroke)).toBe(true);
    expect(rec.paints.some((p) => p.kind === 'stroke' && p.style === pal5.ambientRimStroke)).toBe(true);
    expect(rec.paints.filter((p) => p.kind === 'fill' && p.style === pal5.accentGlintFill)).toHaveLength(8);
    expect(rec.paints.some((p) => p.kind === 'stroke' && p.style === pal5.bossOuterRim)).toBe(true);
    expect(rec.paints.filter((p) => p.kind === 'fill' && p.style === pal5.bossFinialFill)).toHaveLength(4);
  });
});
