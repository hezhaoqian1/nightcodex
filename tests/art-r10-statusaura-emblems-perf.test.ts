import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  disposeEmblemCaches,
  drawClanEmblem,
  drawElementEmblem,
  drawRelicCategoryEmblem,
  drawRoomMarker,
  drawStatusGlyph,
  getEmblemCacheStats,
} from '../src/render/emblems';
import * as paletteModule from '../src/render/palette';
import { hexToRgb, PALETTE } from '../src/render/palette';
import {
  drawUnitStatusAuras,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import type { StatusEffectView, UnitClanTelemetryView } from '../src/ui/viewModel';

// =============================================================================
// Shared Canvas2D Recorders & Helpers
// =============================================================================

interface RecordedAuraPaint {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly globalAlpha: number;
  readonly lineDash: readonly number[];
  readonly pointCount: number;
  readonly closed: boolean;
  readonly arcCount: number;
  readonly ellipseCount: number;
}

interface AuraRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedAuraPaint[];
  readonly assignedStyles: string[];
  readonly invalidAlphaWrites: number[];
  readonly getSaveDepth: () => number;
  readonly getLineDash: () => readonly number[];
  readonly reset: () => void;
}

function parseStyleAlpha(style: string): number {
  const m = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/i.exec(style.trim());
  return m !== null ? Number(m[1]) : 1;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const s = style.trim().toLowerCase();
  if (s === hex.toLowerCase()) {
    return true;
  }
  const { r, g, b } = hexToRgb(hex);
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[0-9.]+)?\s*\)$/i.exec(s);
  return m !== null && Number(m[1]) === r && Number(m[2]) === g && Number(m[3]) === b;
}

function createAuraRecorder(options?: {
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
  readonly restoreDash?: boolean;
  readonly omitGlobalAlpha?: boolean;
  readonly throwOnGlobalAlphaGet?: boolean;
  readonly throwOnGlobalAlphaSet?: boolean;
  readonly throwOnStrokeIndex?: number;
}): AuraRecorder {
  const paints: RecordedAuraPaint[] = [];
  const assignedStyles: string[] = [];
  const invalidAlphaWrites: number[] = [];

  const restoreAlpha = options?.restoreAlpha ?? true;
  const restoreDash = options?.restoreDash ?? true;
  let saveDepth = 0;
  let globalAlpha = options?.initialAlpha ?? 1;
  let fillStyle = PALETTE.inkDeep as string;
  let strokeStyle = PALETTE.inkDeep as string;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let lineDash: number[] = [];
  let lineDashOffset = 0;
  let strokeCounter = 0;

  let curPoints = 0;
  let curClosed = false;
  let curArcs = 0;
  let curEllipses = 0;

  const stack: Array<{
    globalAlpha: number;
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    lineDash: number[];
    lineDashOffset: number;
  }> = [];

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
      assignedStyles.push(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
      assignedStyles.push(v);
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
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get lineDashOffset() {
      return lineDashOffset;
    },
    set lineDashOffset(v: number) {
      lineDashOffset = v;
    },
    save() {
      saveDepth += 1;
      stack.push({
        globalAlpha,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        lineDash: lineDash.slice(),
        lineDashOffset,
      });
    },
    restore() {
      saveDepth -= 1;
      const top = stack.pop();
      if (top) {
        if (restoreAlpha) globalAlpha = top.globalAlpha;
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        miterLimit = top.miterLimit;
        if (restoreDash) lineDash = top.lineDash;
        lineDashOffset = top.lineDashOffset;
      }
    },
    setLineDash(segs: number[]) {
      lineDash = Array.isArray(segs) ? segs.slice() : [];
    },
    getLineDash() {
      return lineDash.slice();
    },
    beginPath() {
      curPoints = 0;
      curClosed = false;
      curArcs = 0;
      curEllipses = 0;
    },
    closePath() {
      curClosed = true;
    },
    moveTo() {
      curPoints += 1;
    },
    lineTo() {
      curPoints += 1;
    },
    quadraticCurveTo() {
      curPoints += 1;
    },
    arc() {
      curArcs += 1;
    },
    ellipse() {
      curEllipses += 1;
    },
    fill() {
      paints.push({
        kind: 'fill',
        style: fillStyle,
        globalAlpha,
        lineDash: lineDash.slice(),
        pointCount: curPoints,
        closed: curClosed,
        arcCount: curArcs,
        ellipseCount: curEllipses,
      });
    },
    stroke() {
      strokeCounter += 1;
      if (
        options?.throwOnStrokeIndex !== undefined &&
        strokeCounter === options.throwOnStrokeIndex
      ) {
        throw new Error(`simulated stroke throw #${strokeCounter}`);
      }
      paints.push({
        kind: 'stroke',
        style: strokeStyle,
        globalAlpha,
        lineDash: lineDash.slice(),
        pointCount: curPoints,
        closed: curClosed,
        arcCount: curArcs,
        ellipseCount: curEllipses,
      });
    },
  };

  if (!options?.omitGlobalAlpha) {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get() {
        if (options?.throwOnGlobalAlphaGet) {
          throw new Error('globalAlpha getter unavailable');
        }
        return globalAlpha;
      },
      set(v: number) {
        if (options?.throwOnGlobalAlphaSet) {
          throw new Error('globalAlpha setter read-only');
        }
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) {
          invalidAlphaWrites.push(v);
        }
        globalAlpha = v;
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    paints,
    assignedStyles,
    invalidAlphaWrites,
    getSaveDepth: () => saveDepth,
    getLineDash: () => lineDash.slice(),
    reset: () => {
      paints.length = 0;
      assignedStyles.length = 0;
      invalidAlphaWrites.length = 0;
      strokeCounter = 0;
    },
  };
}

const ZERO_TELEMETRY: UnitClanTelemetryView = {
  corrodeStacks: 0,
  corrodeDefShred: 0,
  corrodeEotDamage: 0,
  sealStacks: 0,
  sealSlow: 0,
  echoStacks: 0,
  pendingEcho: 0,
  emberStacks: 0,
  emberBonusPct: 0,
};

function makeStatus(id: string, stacks = 1): StatusEffectView {
  return {
    id,
    shortLabel: id,
    stacks,
    duration: 2,
    tone: id === 'corrode' || id === 'seal' || id === 'echo' || id === 'ember' ? id : 'debuff',
  };
}

function makeAllStatusesAuraInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  return {
    x: 420,
    y: 320,
    plinthX: 420,
    plinthY: 320 + 128 * 0.37,
    size: 128,
    isFront: true,
    shield: 35,
    hp: 18,
    maxHp: 100,
    weakness: 3,
    clanTelemetry: {
      ...ZERO_TELEMETRY,
      corrodeStacks: 3,
      corrodeDefShred: 4,
      corrodeEotDamage: 9,
      sealStacks: 4,
      sealSlow: 2,
      echoStacks: 2,
      pendingEcho: 12,
      emberStacks: 3,
      emberBonusPct: 24,
    },
    statuses: [makeStatus('vulnerable', 2), makeStatus('charge_lock', 1)],
    animTimeSec: 0,
    reducedMotion: false,
    reducedStimulus: false,
    ...overrides,
  };
}

// =============================================================================
// Emblems Mock Canvas2D & OffscreenCanvas Harness
// =============================================================================

interface MockEmblemCtxRecord {
  readonly ctx: CanvasRenderingContext2D;
  readonly paintOps: string[];
  readonly drawImageSuccesses: unknown[];
  readonly getDrawImageAttempts: () => number;
  readonly getSaveDepth: () => number;
  readonly setThrowOnDrawImage: (flag: boolean) => void;
  readonly reset: () => void;
}

function createMockEmblemCtx(options?: {
  throwOnDrawImage?: boolean;
  shouldThrowOnDrawImage?: (img: unknown) => boolean;
  throwOnBeginPath?: boolean;
}): MockEmblemCtxRecord {
  const paintOps: string[] = [];
  const drawImageSuccesses: unknown[] = [];
  let drawImageAttempts = 0;
  let saveDepth = 0;
  let throwOnDrawImage = options?.throwOnDrawImage === true;
  const shouldThrowOnDrawImage = options?.shouldThrowOnDrawImage;

  const raw: Record<string, unknown> = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    save() {
      saveDepth += 1;
    },
    restore() {
      saveDepth -= 1;
    },
    translate() {},
    scale() {},
    setLineDash() {},
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    beginPath() {
      if (options?.throwOnBeginPath) {
        throw new Error('offscreen beginPath failed');
      }
    },
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    fill() {
      paintOps.push('fill');
    },
    stroke() {
      paintOps.push('stroke');
    },
    fillRect() {
      paintOps.push('fillRect');
    },
    strokeRect() {
      paintOps.push('strokeRect');
    },
    drawImage(img: unknown) {
      drawImageAttempts += 1;
      if (throwOnDrawImage || shouldThrowOnDrawImage?.(img) === true) {
        throw new Error('target ctx drawImage failed (detached canvas)');
      }
      drawImageSuccesses.push(img);
    },
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    paintOps,
    drawImageSuccesses,
    getDrawImageAttempts: () => drawImageAttempts,
    getSaveDepth: () => saveDepth,
    setThrowOnDrawImage: (flag: boolean) => {
      throwOnDrawImage = flag;
    },
    reset: () => {
      paintOps.length = 0;
      drawImageSuccesses.length = 0;
      drawImageAttempts = 0;
    },
  };
}

interface OffscreenHarness {
  readonly created: Array<{ width: number; height: number }>;
  setThrowOnConstruct(flag: boolean): void;
  setReturnNullContext(flag: boolean): void;
  setThrowOnOffscreenBeginPath(flag: boolean): void;
  restore(): void;
}

function installOffscreenHarness(): OffscreenHarness {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  const created: Array<{ width: number; height: number }> = [];
  let throwOnConstruct = false;
  let returnNullContext = false;
  let throwOnOffscreenBeginPath = false;

  class StubOffscreenCanvas {
    public width: number;
    public height: number;
    private readonly offRec: MockEmblemCtxRecord;

    constructor(w: number, h: number) {
      if (throwOnConstruct) {
        throw new Error('OffscreenCanvas constructor failed');
      }
      this.width = w;
      this.height = h;
      this.offRec = createMockEmblemCtx({ throwOnBeginPath: throwOnOffscreenBeginPath });
      created.push(this);
    }

    getContext(type: string): CanvasRenderingContext2D | null {
      if (type !== '2d' || returnNullContext) {
        return null;
      }
      return this.offRec.ctx;
    }
  }

  Object.defineProperty(globalThis, 'OffscreenCanvas', {
    configurable: true,
    writable: true,
    value: StubOffscreenCanvas,
  });

  return {
    created,
    setThrowOnConstruct(flag: boolean) {
      throwOnConstruct = flag;
    },
    setReturnNullContext(flag: boolean) {
      returnNullContext = flag;
    },
    setThrowOnOffscreenBeginPath(flag: boolean) {
      throwOnOffscreenBeginPath = flag;
    },
    restore() {
      if (prevDesc === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevDesc);
      }
    },
  };
}

let activeOffscreen: OffscreenHarness | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  disposeEmblemCaches();
  if (activeOffscreen !== null) {
    activeOffscreen.restore();
    activeOffscreen = null;
  }
});

// =============================================================================
// 1. [UI-AUD-5afcbf7e-5][P1][性能] statusAura.ts zero per-frame withAlpha churn
// =============================================================================

describe('[UI-AUD-5afcbf7e-5][P1][性能] statusAura.ts zero per-frame animated withAlpha / rgba string churn', () => {
  it('draws drawShieldBarrierUnderlay outer/inner hex strokes with constant PALETTE tokens + globalAlpha (0 Map.prototype.set, 0 rgba string churn across 120 animated frames) and exact composited alpha parity', () => {
    const shield = 35;
    const maxHp = 100;
    const strength = Math.min(1, Math.max(0.2, shield / (maxHp * 0.45)));
    const baseInput: UnitStatusAuraInput = {
      x: 420,
      y: 320,
      plinthX: 420,
      plinthY: 320 + 128 * 0.37,
      size: 128,
      isFront: true,
      shield,
      maxHp,
      weakness: 0,
      animTimeSec: 0,
      reducedMotion: false,
      reducedStimulus: false,
      layer: 'underlay',
    };

    // Frame 0 warmup
    const warmupRec = createAuraRecorder({ initialAlpha: 0.65, restoreAlpha: false });
    drawUnitStatusAuras(warmupRec.ctx, baseInput);
    expect(warmupRec.getSaveDepth()).toBe(0);
    expect(warmupRec.ctx.globalAlpha).toBeCloseTo(0.65, 6);
    const warmupStyles = new Set(warmupRec.assignedStyles);
    expect(warmupStyles.size).toBeGreaterThan(0);

    // Steady-state 120 animated frames (elapsedSec = i * 0.017)
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const seenOuterAlphas = new Set<number>();
    const newStylesAfterWarmup = new Set<string>();
    const rec = createAuraRecorder({ initialAlpha: 0.65, restoreAlpha: false });

    for (let frame = 1; frame <= 120; frame += 1) {
      const animTimeSec = frame * 0.017;
      rec.reset();
      drawUnitStatusAuras(rec.ctx, { ...baseInput, animTimeSec });

      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.invalidAlphaWrites).toEqual([]);
      expect(rec.ctx.globalAlpha).toBeCloseTo(0.65, 6);
      expect(rec.getLineDash()).toEqual([]);

      for (const s of rec.assignedStyles) {
        if (!warmupStyles.has(s)) {
          newStylesAfterWarmup.add(s);
        }
      }

      // Outer solid hex stroke uses exact constant PALETTE.elWater + exact composited alpha
      const outerStroke = rec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.closed &&
          p.pointCount === 6 &&
          p.lineDash.length === 0 &&
          matchesHexRgb(p.style, PALETTE.elWater),
      );
      expect(outerStroke).toBeDefined();
      expect(outerStroke!.style).toBe(PALETTE.elWater);

      const shimmer = 0.5 + 0.5 * Math.sin(animTimeSec * 2.6);
      const expectedOuterAlpha = 0.65 * (0.64 + strength * 0.26 + shimmer * 0.06);
      const actualOuterAlpha = parseStyleAlpha(outerStroke!.style) * outerStroke!.globalAlpha;
      expect(actualOuterAlpha).toBeCloseTo(expectedOuterAlpha, 5);
      seenOuterAlphas.add(Math.round(actualOuterAlpha * 1000));

      // Inner dashed hex stroke uses exact constant PALETTE.jadeBright + exact composited alpha
      const innerStroke = rec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.closed &&
          p.pointCount === 6 &&
          p.lineDash.length > 0 &&
          matchesHexRgb(p.style, PALETTE.jadeBright),
      );
      expect(innerStroke).toBeDefined();
      expect(innerStroke!.style).toBe(PALETTE.jadeBright);
      const expectedInnerAlpha = 0.65 * (0.34 + strength * 0.22 + shimmer * 0.1);
      const actualInnerAlpha = parseStyleAlpha(innerStroke!.style) * innerStroke!.globalAlpha;
      expect(actualInnerAlpha).toBeCloseTo(expectedInnerAlpha, 5);
    }

    expect(mapSetSpy).toHaveBeenCalledTimes(0);
    expect(newStylesAfterWarmup.size).toBe(0);
    // Shimmer still genuinely animates via globalAlpha (not frozen!)
    expect(seenOuterAlphas.size).toBeGreaterThan(10);
  });

  it('produces 0 Map.prototype.set and 0 distinct rgba(...) string churn across 120 animated frames of full underlay + overlay (all 8 statuses + Low-HP Crisis)', () => {
    const baseInput = makeAllStatusesAuraInput({ animTimeSec: 0 });

    // Warmup frame 0 for underlay & overlay
    const warmUnder = createAuraRecorder({ initialAlpha: 0.72, restoreAlpha: false });
    const warmOver = createAuraRecorder({ initialAlpha: 0.72, restoreAlpha: false });
    drawUnitStatusAuras(warmUnder.ctx, { ...baseInput, layer: 'underlay' });
    drawUnitStatusAuras(warmOver.ctx, { ...baseInput, layer: 'overlay' });
    expect(warmUnder.getSaveDepth()).toBe(0);
    expect(warmOver.getSaveDepth()).toBe(0);
    expect(warmUnder.ctx.globalAlpha).toBeCloseTo(0.72, 6);
    expect(warmOver.ctx.globalAlpha).toBeCloseTo(0.72, 6);

    const warmupUnderStyles = new Set(warmUnder.assignedStyles);
    const warmupOverStyles = new Set(warmOver.assignedStyles);

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    const newUnderStyles = new Set<string>();
    const newOverStyles = new Set<string>();

    const underRec = createAuraRecorder({ initialAlpha: 0.72, restoreAlpha: false });
    const overRec = createAuraRecorder({ initialAlpha: 0.72, restoreAlpha: false });

    for (let frame = 1; frame <= 120; frame += 1) {
      const animTimeSec = frame * 0.017;
      underRec.reset();
      overRec.reset();

      drawUnitStatusAuras(underRec.ctx, { ...baseInput, animTimeSec, layer: 'underlay' });
      drawUnitStatusAuras(overRec.ctx, { ...baseInput, animTimeSec, layer: 'overlay' });

      expect(underRec.getSaveDepth()).toBe(0);
      expect(overRec.getSaveDepth()).toBe(0);
      expect(underRec.invalidAlphaWrites).toEqual([]);
      expect(overRec.invalidAlphaWrites).toEqual([]);
      expect(underRec.ctx.globalAlpha).toBeCloseTo(0.72, 6);
      expect(overRec.ctx.globalAlpha).toBeCloseTo(0.72, 6);
      expect(underRec.getLineDash()).toEqual([]);
      expect(overRec.getLineDash()).toEqual([]);

      for (const s of underRec.assignedStyles) {
        if (!warmupUnderStyles.has(s)) newUnderStyles.add(s);
      }
      for (const s of overRec.assignedStyles) {
        if (!warmupOverStyles.has(s)) newOverStyles.add(s);
      }
    }

    expect(mapSetSpy).toHaveBeenCalledTimes(0);
    expect(newUnderStyles.size).toBe(0);
    expect(newOverStyles.size).toBe(0);
    // Strictly ZERO runtime withAlpha() calls across all 120 animated frames of BOTH underlay & overlay!
    expect(withAlphaSpy).toHaveBeenCalledTimes(0);
  });

  it('produces 0 withAlpha(), 0 Map.prototype.set, and 0 style churn across 120 animated frames across all solo (!dense && !veryDense) animated status paths', () => {
    const soloBase = (overrides: Partial<UnitStatusAuraInput>): UnitStatusAuraInput => ({
      x: 420,
      y: 320,
      plinthX: 420,
      plinthY: 320 + 128 * 0.37,
      size: 128,
      isFront: true,
      shield: 0,
      hp: 100,
      maxHp: 100,
      weakness: 0,
      statuses: [],
      clanTelemetry: ZERO_TELEMETRY,
      animTimeSec: 0,
      reducedMotion: false,
      reducedStimulus: false,
      ...overrides,
    });

    const soloCases: ReadonlyArray<{
      readonly label: string;
      readonly input: UnitStatusAuraInput;
      readonly minPaints: number;
    }> = [
      {
        label: 'solo-ember (!dense && !veryDense: inner hearth glow + 4 tongues + cinders)',
        input: soloBase({
          clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 4, emberBonusPct: 36 },
        }),
        minPaints: 14,
      },
      {
        label: 'solo-shield (!dense: underlay hexes + overlay bevels + 4 hatches + 6 vertex diamonds)',
        input: soloBase({ shield: 45, maxHp: 100 }),
        minPaints: 18,
      },
      {
        label: 'solo-corrode (!dense && !veryDense: 4-seg miasma + 5 droplets/specs + 3 bubbles/glints)',
        input: soloBase({
          clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 5 },
        }),
        minPaints: 24,
      },
      {
        label: 'solo-sealSlow (!dense: pulsing dashed shackle + 4 tablets w/ jade ticks)',
        input: soloBase({
          clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 4, sealSlow: 2 },
        }),
        minPaints: 14,
      },
      {
        label: 'solo-chargeLock (!dense: crossed bars + pulsing amber core + 3 clasps + 5 rivets)',
        input: soloBase({ statuses: [makeStatus('charge_lock', 1)] }),
        minPaints: 14,
      },
      {
        label: 'solo-weakness>=3 (!dense: split crown + inner dashed arc + 4 chevrons)',
        input: soloBase({ weakness: 4 }),
        minPaints: 12,
      },
      {
        label: 'solo-echo (!dense: 3 rings + inner jade shimmer + 4 diamond nodes)',
        input: soloBase({
          clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 3, pendingEcho: 12 },
        }),
        minPaints: 16,
      },
      {
        label: 'solo-vulnerable (!dense: primary + outer echo breach chevrons)',
        input: soloBase({ statuses: [makeStatus('vulnerable', 2)] }),
        minPaints: 8,
      },
    ];

    for (const tc of soloCases) {
      // Frame 0 warmup
      const warmRec = createAuraRecorder({ initialAlpha: 0.68, restoreAlpha: false });
      drawUnitStatusAuras(warmRec.ctx, { ...tc.input, animTimeSec: 0, layer: 'all' });
      expect(warmRec.getSaveDepth(), `${tc.label}: warmup saveDepth`).toBe(0);
      expect(warmRec.ctx.globalAlpha, `${tc.label}: warmup alpha restore`).toBeCloseTo(0.68, 6);
      expect(warmRec.paints.length, `${tc.label}: paint coverage`).toBeGreaterThanOrEqual(tc.minPaints);
      const warmupStyles = new Set(warmRec.assignedStyles);

      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
      const newStyles = new Set<string>();
      const rec = createAuraRecorder({ initialAlpha: 0.68, restoreAlpha: false });

      try {
        for (let frame = 1; frame <= 120; frame += 1) {
          rec.reset();
          drawUnitStatusAuras(rec.ctx, {
            ...tc.input,
            animTimeSec: frame * 0.017,
            layer: 'all',
          });
          expect(rec.getSaveDepth(), `${tc.label} f=${frame}: saveDepth`).toBe(0);
          expect(rec.invalidAlphaWrites, `${tc.label} f=${frame}: invalid alpha`).toEqual([]);
          expect(rec.ctx.globalAlpha, `${tc.label} f=${frame}: alpha restore`).toBeCloseTo(0.68, 6);
          expect(rec.getLineDash(), `${tc.label} f=${frame}: lineDash reset`).toEqual([]);

          for (const s of rec.assignedStyles) {
            if (!warmupStyles.has(s)) {
              newStyles.add(s);
            }
          }
        }

        expect(mapSetSpy, `${tc.label}: 0 Map.prototype.set`).toHaveBeenCalledTimes(0);
        expect(withAlphaSpy, `${tc.label}: 0 runtime withAlpha()`).toHaveBeenCalledTimes(0);
        expect(newStyles.size, `${tc.label}: 0 new style strings across 120 frames`).toBe(0);
      } finally {
        mapSetSpy.mockRestore();
        withAlphaSpy.mockRestore();
      }
    }
  });

  it('sanitizes non-finite, negative, omitted, and throwing ctx.globalAlpha cleanly and restores globalAlpha & lineDash on mid-draw throws', () => {
    const input = makeAllStatusesAuraInput({ animTimeSec: 0.63 });

    // Non-finite / negative / out-of-range / omitted / throwing globalAlpha contexts
    const edgeContexts = [
      { label: 'NaN globalAlpha', rec: createAuraRecorder({ initialAlpha: Number.NaN }) },
      { label: 'Infinity globalAlpha', rec: createAuraRecorder({ initialAlpha: Number.POSITIVE_INFINITY }) },
      { label: 'negative globalAlpha', rec: createAuraRecorder({ initialAlpha: -0.4 }) },
      { label: '> 1 globalAlpha', rec: createAuraRecorder({ initialAlpha: 2.5 }) },
      { label: 'omitted globalAlpha', rec: createAuraRecorder({ omitGlobalAlpha: true }) },
      { label: 'throwing globalAlpha getter', rec: createAuraRecorder({ throwOnGlobalAlphaGet: true }) },
      { label: 'throwing globalAlpha setter', rec: createAuraRecorder({ throwOnGlobalAlphaSet: true }) },
    ] as const;

    for (const { label, rec } of edgeContexts) {
      expect(() => drawUnitStatusAuras(rec.ctx, { ...input, layer: 'all' }), label).not.toThrow();
      expect(rec.getSaveDepth(), `${label}: saveDepth`).toBe(0);
      expect(rec.invalidAlphaWrites, `${label}: invalid alpha writes`).toEqual([]);
      expect(rec.paints.length, `${label}: rendered paints`).toBeGreaterThan(20);
      expect(rec.getLineDash(), `${label}: lineDash reset`).toEqual([]);
    }

    // Mid-draw stroke throw inside drawShieldBarrierUnderlay (stroke #2 = inner dashed hex)
    // must restore globalAlpha AND lineDash AND unwind ctx.save() even with restoreAlpha/restoreDash=false
    const throwRec = createAuraRecorder({
      initialAlpha: 0.55,
      restoreAlpha: false,
      restoreDash: false,
      throwOnStrokeIndex: 2,
    });
    expect(() =>
      drawUnitStatusAuras(throwRec.ctx, {
        ...input,
        hp: 100,
        weakness: 0,
        statuses: [],
        clanTelemetry: ZERO_TELEMETRY,
        layer: 'underlay',
      }),
    ).toThrow('simulated stroke throw #2');
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.ctx.globalAlpha).toBeCloseTo(0.55, 6);
    expect(throwRec.getLineDash()).toEqual([]);
  });
});

// =============================================================================
// 2. [UI-AUD-5afcbf7e-6][P1][性能] emblems.ts per-target-ctx drawImage isolation
// =============================================================================

describe('[UI-AUD-5afcbf7e-6][P1][性能] emblems.ts isolates target-ctx drawImage failures from global OffscreenCanvas breaker', () => {
  it('latches one broken target ctxA after <= 5 throwing drawImage calls on cache misses while keeping healthy ctxB fully bitmap-cached (hit rate > 0%, 0 global breaker trip)', () => {
    activeOffscreen = installOffscreenHarness();

    const ctxA = createMockEmblemCtx({ throwOnDrawImage: true });
    const ctxB = createMockEmblemCtx();

    // Call draw*Emblem 10 times on broken ctxA across distinct keys (all cache misses)
    for (let i = 0; i < 10; i += 1) {
      const hex = `#${(0x334455 + i * 0x010203).toString(16).padStart(6, '0').slice(0, 6)}`;
      expect(() => drawClanEmblem(ctxA.ctx, 'corrode', 32, 32, 24, { color: hex })).not.toThrow();
      expect(ctxA.getSaveDepth()).toBe(0);
    }

    // ctxA trips its isolated per-ctx latch at <= 5 attempts and falls back cleanly to vector on all 10 calls
    expect(ctxA.getDrawImageAttempts()).toBe(5);
    expect(ctxA.drawImageSuccesses.length).toBe(0);
    expect(ctxA.paintOps.length).toBeGreaterThan(0);
    expect(activeOffscreen.created.length).toBe(5);
    for (const c of activeOffscreen.created) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // Immediately drawing on healthy ctxB MUST still use OffscreenCanvas bitmap cache (zero global breaker trip!)
    drawElementEmblem(ctxB.ctx, 'water', 32, 32, 24); // miss -> bake + blit
    drawElementEmblem(ctxB.ctx, 'water', 32, 32, 24); // hit -> cached blit
    drawElementEmblem(ctxB.ctx, 'water', 64, 32, 24); // hit -> cached blit

    expect(ctxB.drawImageSuccesses.length).toBe(3);
    expect(ctxB.paintOps.length).toBe(0);
    expect(ctxB.getSaveDepth()).toBe(0);

    const stats = getEmblemCacheStats();
    expect(stats.size).toBe(1);
    expect(stats.misses).toBe(1);
    expect(stats.hits).toBe(2);
    expect(stats.hits / (stats.hits + stats.misses)).toBeGreaterThan(0);

    // Calling ctxA again afterwards stays latched (0 new drawImage attempts, 0 new OffscreenCanvas allocations)
    const attemptsBeforeRetryA = ctxA.getDrawImageAttempts();
    const createdBeforeRetryA = activeOffscreen.created.length;
    drawRoomMarker(ctxA.ctx, 'boss', 32, 32, 24);
    expect(ctxA.getDrawImageAttempts()).toBe(attemptsBeforeRetryA);
    expect(activeOffscreen.created.length).toBe(createdBeforeRetryA);
    expect(ctxA.getSaveDepth()).toBe(0);
  });

  it('latches broken ctxA after <= 5 cache-hit drawImage throws, resets per-ctx counter on drawImage success, and clears on disposeEmblemCaches()', () => {
    activeOffscreen = installOffscreenHarness();

    const ctxA = createMockEmblemCtx({ throwOnDrawImage: true });
    const ctxB = createMockEmblemCtx();

    // Warm cache with healthy ctxB
    drawStatusGlyph(ctxB.ctx, 'shield', 32, 32, 24);
    expect(getEmblemCacheStats().size).toBe(1);
    expect(getEmblemCacheStats().misses).toBe(1);

    // 10 throwing cache-hit calls on ctxA -> ctxA latches at 5 attempts without poisoning cache stats or ctxB
    for (let i = 0; i < 10; i += 1) {
      expect(() => drawStatusGlyph(ctxA.ctx, 'shield', 32, 32, 24)).not.toThrow();
    }
    expect(ctxA.getDrawImageAttempts()).toBe(5);
    expect(ctxA.drawImageSuccesses.length).toBe(0);
    expect(ctxA.paintOps.length).toBeGreaterThan(0);
    expect(getEmblemCacheStats().hits).toBe(0);

    // Healthy ctxB still gets immediate cache hit
    drawStatusGlyph(ctxB.ctx, 'shield', 32, 32, 24);
    expect(ctxB.drawImageSuccesses.length).toBe(2);
    expect(getEmblemCacheStats().hits).toBe(1);

    // Transient recovery on ctxC: 4 consecutive drawImage throws + 1 success resets ctxC counter
    const ctxC = createMockEmblemCtx({ throwOnDrawImage: true });
    for (let i = 0; i < 4; i += 1) {
      drawStatusGlyph(ctxC.ctx, 'shield', 32, 32, 24);
    }
    expect(ctxC.getDrawImageAttempts()).toBe(4);
    ctxC.setThrowOnDrawImage(false);
    drawStatusGlyph(ctxC.ctx, 'shield', 32, 32, 24);
    expect(ctxC.drawImageSuccesses.length).toBe(1);

    // Another 4 throws + 1 success still recovers without tripping latch
    ctxC.setThrowOnDrawImage(true);
    for (let i = 0; i < 4; i += 1) {
      drawStatusGlyph(ctxC.ctx, 'shield', 32, 32, 24);
    }
    ctxC.setThrowOnDrawImage(false);
    drawStatusGlyph(ctxC.ctx, 'shield', 32, 32, 24);
    expect(ctxC.drawImageSuccesses.length).toBe(2);

    // disposeEmblemCaches() clears ctxA's latch so a healed ctxA can cache again
    ctxA.setThrowOnDrawImage(false);
    ctxA.reset();
    disposeEmblemCaches();
    drawStatusGlyph(ctxA.ctx, 'shield', 32, 32, 24);
    expect(ctxA.drawImageSuccesses.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);
  });

  it('still trips global OffscreenCanvas breaker on 5 real OffscreenCanvas constructor, null 2D-context, or offscreen bake failures', () => {
    activeOffscreen = installOffscreenHarness();

    // 1. 5 OffscreenCanvas constructor throws -> global breaker latches
    activeOffscreen.setThrowOnConstruct(true);
    for (let i = 0; i < 10; i += 1) {
      const healthy = createMockEmblemCtx();
      expect(() => drawRelicCategoryEmblem(healthy.ctx, 'combat', 32, 32, 24)).not.toThrow();
      expect(healthy.paintOps.length).toBeGreaterThan(0);
    }
    activeOffscreen.setThrowOnConstruct(false);
    const probeAfterCtor = createMockEmblemCtx();
    drawRelicCategoryEmblem(probeAfterCtor.ctx, 'combat', 32, 32, 24);
    expect(probeAfterCtor.drawImageSuccesses.length).toBe(0);
    expect(activeOffscreen.created.length).toBe(0);

    // 2. 5 null 2D-context failures -> global breaker latches at 5 canvases
    disposeEmblemCaches();
    activeOffscreen.setReturnNullContext(true);
    const beforeNull = activeOffscreen.created.length;
    for (let i = 0; i < 10; i += 1) {
      const healthy = createMockEmblemCtx();
      drawClanEmblem(healthy.ctx, 'seal', 32, 32, 24);
    }
    expect(activeOffscreen.created.length - beforeNull).toBe(5);
    activeOffscreen.setReturnNullContext(false);
    const probeAfterNull = createMockEmblemCtx();
    drawClanEmblem(probeAfterNull.ctx, 'seal', 32, 32, 24);
    expect(probeAfterNull.drawImageSuccesses.length).toBe(0);

    // 3. 5 offscreen bake (renderVector on offCtx) failures -> global breaker latches at 5 canvases
    disposeEmblemCaches();
    activeOffscreen.setThrowOnOffscreenBeginPath(true);
    const beforeBake = activeOffscreen.created.length;
    for (let i = 0; i < 10; i += 1) {
      const healthy = createMockEmblemCtx();
      drawElementEmblem(healthy.ctx, 'fire', 32, 32, 24);
    }
    expect(activeOffscreen.created.length - beforeBake).toBe(5);
    activeOffscreen.setThrowOnOffscreenBeginPath(false);
    const probeAfterBake = createMockEmblemCtx();
    drawElementEmblem(probeAfterBake.ctx, 'fire', 32, 32, 24);
    expect(probeAfterBake.drawImageSuccesses.length).toBe(0);
  });

  it('prevents a single flaky ctxA alternating uncached miss-fail & cached hit-success (Trigger A) or 6 transient detached secondary canvases interleaved with healthy hits (Trigger B) from tripping the global breaker, while preserving [e72b-P1-3] and real init-failure accounting', () => {
    activeOffscreen = installOffscreenHarness();

    // --- Trigger A: single flaky ctxA alternating uncached miss-fail & cached hit-success 8 times ---
    const ctxB = createMockEmblemCtx();
    // Warm one cached entry K0 via healthy ctxB
    drawClanEmblem(ctxB.ctx, 'corrode', 32, 32, 24);
    expect(ctxB.drawImageSuccesses.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);

    const flakyCtxA = createMockEmblemCtx();
    for (let i = 0; i < 8; i += 1) {
      // Uncached miss -> fails drawImage on flakyCtxA
      flakyCtxA.setThrowOnDrawImage(true);
      const missHex = `#${(0x223344 + i * 0x020304).toString(16).padStart(6, '0').slice(0, 6)}`;
      expect(() => drawClanEmblem(flakyCtxA.ctx, 'seal', 32, 32, 24, { color: missHex })).not.toThrow();
      expect(flakyCtxA.getSaveDepth()).toBe(0);

      // Cached hit on K0 -> succeeds on flakyCtxA (clears per-ctx consecutive counter!)
      flakyCtxA.setThrowOnDrawImage(false);
      expect(() => drawClanEmblem(flakyCtxA.ctx, 'corrode', 32, 32, 24)).not.toThrow();
      expect(flakyCtxA.getSaveDepth()).toBe(0);
    }

    // Healthy ctxB MUST still hit cached K0 AND bake a brand-new cached entry (0 global breaker trip!)
    const hitsBeforeTriggerAProbe = getEmblemCacheStats().hits;
    drawClanEmblem(ctxB.ctx, 'corrode', 48, 48, 24); // cache hit
    drawElementEmblem(ctxB.ctx, 'wood', 48, 48, 24); // cache miss -> bake + blit
    drawElementEmblem(ctxB.ctx, 'wood', 64, 48, 24); // cache hit
    expect(ctxB.paintOps.length).toBe(0);
    expect(ctxB.drawImageSuccesses.length).toBe(4);
    expect(getEmblemCacheStats().hits).toBe(hitsBeforeTriggerAProbe + 2);

    // --- Trigger B: 6 distinct detached secondary canvases failing 1 uncached draw each, interleaved with healthy ctxB cache hits ---
    disposeEmblemCaches();
    const healthyMain = createMockEmblemCtx();
    drawStatusGlyph(healthyMain.ctx, 'shield', 32, 32, 24); // warm K_hit
    expect(healthyMain.drawImageSuccesses.length).toBe(1);

    for (let i = 0; i < 6; i += 1) {
      const detachedSecondary = createMockEmblemCtx({ throwOnDrawImage: true });
      const uniqueHex = `#${(0x445566 + i * 0x030201).toString(16).padStart(6, '0').slice(0, 6)}`;
      expect(() =>
        drawRoomMarker(detachedSecondary.ctx, 'boss', 32, 32, 24, { color: uniqueHex }),
      ).not.toThrow();
      expect(detachedSecondary.paintOps.length).toBeGreaterThan(0);
      expect(detachedSecondary.drawImageSuccesses.length).toBe(0);

      // Interleaved healthy cache hit proves runtime accepts OffscreenCanvas drawImage
      drawStatusGlyph(healthyMain.ctx, 'shield', 32, 32, 24);
    }

    // Healthy main canvas MUST still hit bitmap cache and bake new uncached entries!
    expect(healthyMain.paintOps.length).toBe(0);
    expect(healthyMain.drawImageSuccesses.length).toBe(7);
    drawElementEmblem(healthyMain.ctx, 'earth', 32, 32, 24);
    drawElementEmblem(healthyMain.ctx, 'earth', 64, 32, 24);
    expect(healthyMain.paintOps.length).toBe(0);
    expect(healthyMain.drawImageSuccesses.length).toBe(9);
    expect(getEmblemCacheStats().hits).toBe(7);

    // --- Real OffscreenCanvas init failures are NOT falsely wiped by cache hits ---
    disposeEmblemCaches();
    const initProbeHealthy = createMockEmblemCtx();
    drawClanEmblem(initProbeHealthy.ctx, 'echo', 32, 32, 24); // warm 1 cached entry

    activeOffscreen.setReturnNullContext(true);
    const createdBeforeInitCheck = activeOffscreen.created.length;
    for (let i = 0; i < 2; i += 1) {
      drawElementEmblem(createMockEmblemCtx().ctx, 'fire', 32, 32, 24, { color: `#aa110${i}` });
    }
    // Healthy cache hit resets global drawImage failure counter ONLY — MUST NOT erase real init failures!
    drawClanEmblem(initProbeHealthy.ctx, 'echo', 32, 32, 24);
    expect(initProbeHealthy.drawImageSuccesses.length).toBe(2);

    // 3 more real null-context failures reach 2 + 3 = 5 and latch the global init breaker!
    for (let i = 2; i < 8; i += 1) {
      drawElementEmblem(createMockEmblemCtx().ctx, 'fire', 32, 32, 24, { color: `#aa110${i}` });
    }
    expect(activeOffscreen.created.length - createdBeforeInitCheck).toBe(5);
    activeOffscreen.setReturnNullContext(false);
    const afterInitLatch = createMockEmblemCtx();
    drawClanEmblem(afterInitLatch.ctx, 'echo', 32, 32, 24);
    expect(afterInitLatch.drawImageSuccesses.length).toBe(0);
    expect(afterInitLatch.paintOps.length).toBeGreaterThan(0);

    // --- [e72b-P1-3] preserved: 5 distinct contexts failing drawImage with 0 successes anywhere still latches ---
    disposeEmblemCaches();
    const beforeDistinctFive = activeOffscreen.created.length;
    for (let i = 0; i < 8; i += 1) {
      const badCtx = createMockEmblemCtx({ throwOnDrawImage: true });
      drawRelicCategoryEmblem(badCtx.ctx, 'pact', 32, 32, 24, { color: `#55667${i}` });
      expect(badCtx.paintOps.length).toBeGreaterThan(0);
    }
    expect(activeOffscreen.created.length - beforeDistinctFive).toBe(5);
    const afterDistinctLatch = createMockEmblemCtx();
    drawRelicCategoryEmblem(afterDistinctLatch.ctx, 'pact', 32, 32, 24);
    expect(afterDistinctLatch.drawImageSuccesses.length).toBe(0);
    expect(afterDistinctLatch.paintOps.length).toBeGreaterThan(0);
  });

  it('[R96-3][P1] Path A: clears per-ctor global drawImage strikes on recovery (both miss & hit) so the same ctx1..ctx4 can still latch the global breaker on a later outage', () => {
    activeOffscreen = installOffscreenHarness();

    // --- Sub-case A1: Recovery via uncached cache-miss success ---
    const wave1Ctxs = [
      createMockEmblemCtx({ throwOnDrawImage: true }),
      createMockEmblemCtx({ throwOnDrawImage: true }),
      createMockEmblemCtx({ throwOnDrawImage: true }),
      createMockEmblemCtx({ throwOnDrawImage: true }),
    ];
    const ctx5 = createMockEmblemCtx();

    // Wave 1: ctx1..ctx4 each fail 1 uncached drawImage (4 global strikes; per-ctx count = 1 < 5)
    for (let i = 0; i < wave1Ctxs.length; i += 1) {
      drawClanEmblem(wave1Ctxs[i]!.ctx, 'corrode', 32, 32, 24, { color: `#11223${i}` });
      expect(wave1Ctxs[i]!.getDrawImageAttempts()).toBe(1);
      expect(wave1Ctxs[i]!.paintOps.length).toBeGreaterThan(0);
    }
    expect(activeOffscreen.created.length).toBe(4);

    // Transient recovery: ctx5 succeeds once on an uncached miss -> resets global count & clears strikes
    drawElementEmblem(ctx5.ctx, 'water', 32, 32, 24, { color: '#224466' });
    expect(ctx5.drawImageSuccesses.length).toBe(1);
    expect(activeOffscreen.created.length).toBe(5);

    // Wave 2 (universal OffscreenCanvas drawImage outage): ctx1..ctx4 + ctx5 each fail 1 distinct uncached miss
    ctx5.setThrowOnDrawImage(true);
    const wave2Ctxs = [...wave1Ctxs, ctx5];
    const createdBeforeWave2 = activeOffscreen.created.length;
    for (let i = 0; i < wave2Ctxs.length; i += 1) {
      drawRoomMarker(wave2Ctxs[i]!.ctx, 'boss', 32, 32, 24, { color: `#33445${i}` });
      expect(wave2Ctxs[i]!.getSaveDepth()).toBe(0);
    }
    expect(activeOffscreen.created.length - createdBeforeWave2).toBe(5);

    // Global breaker MUST now be latched at 5 strikes: fresh ctx6 (and healthy ctx7) construct 0 OffscreenCanvas
    const createdAfterWave2 = activeOffscreen.created.length;
    const ctx6 = createMockEmblemCtx({ throwOnDrawImage: true });
    drawStatusGlyph(ctx6.ctx, 'shield', 32, 32, 24, { color: '#445566' });
    expect(activeOffscreen.created.length).toBe(createdAfterWave2);
    expect(ctx6.getDrawImageAttempts()).toBe(0);
    expect(ctx6.paintOps.length).toBeGreaterThan(0);

    const ctx7Healthy = createMockEmblemCtx();
    drawRelicCategoryEmblem(ctx7Healthy.ctx, 'combat', 32, 32, 24, { color: '#556677' });
    expect(activeOffscreen.created.length).toBe(createdAfterWave2);
    expect(ctx7Healthy.getDrawImageAttempts()).toBe(0);
    expect(ctx7Healthy.drawImageSuccesses.length).toBe(0);
    expect(ctx7Healthy.paintOps.length).toBeGreaterThan(0);

    // --- Sub-case A2: Recovery via cached cache-hit success ---
    disposeEmblemCaches();
    const warmCtx = createMockEmblemCtx();
    drawClanEmblem(warmCtx.ctx, 'seal', 32, 32, 24); // warm cache key K_hit
    expect(warmCtx.drawImageSuccesses.length).toBe(1);

    const hitWave1Ctxs = [
      createMockEmblemCtx({ throwOnDrawImage: true }),
      createMockEmblemCtx({ throwOnDrawImage: true }),
      createMockEmblemCtx({ throwOnDrawImage: true }),
      createMockEmblemCtx({ throwOnDrawImage: true }),
    ];
    for (let i = 0; i < hitWave1Ctxs.length; i += 1) {
      drawElementEmblem(hitWave1Ctxs[i]!.ctx, 'fire', 32, 32, 24, { color: `#66112${i}` });
      expect(hitWave1Ctxs[i]!.getDrawImageAttempts()).toBe(1);
    }

    // Cache-hit recovery on warmCtx resets global drawImage count AND strikes for this ctor
    drawClanEmblem(warmCtx.ctx, 'seal', 32, 32, 24);
    expect(warmCtx.drawImageSuccesses.length).toBe(2);

    // Wave 2 after hit recovery: hitWave1Ctxs (4) + warmCtx (now failing) = 5 strikes -> global latch
    warmCtx.setThrowOnDrawImage(true);
    const createdBeforeHitWave2 = activeOffscreen.created.length;
    const hitWave2Ctxs = [...hitWave1Ctxs, warmCtx];
    for (let i = 0; i < hitWave2Ctxs.length; i += 1) {
      drawRoomMarker(hitWave2Ctxs[i]!.ctx, 'vault', 32, 32, 24, { color: `#77223${i}` });
    }
    expect(activeOffscreen.created.length - createdBeforeHitWave2).toBe(5);

    const createdAfterHitWave2 = activeOffscreen.created.length;
    const probeAfterHitRecovery = createMockEmblemCtx({ throwOnDrawImage: true });
    drawStatusGlyph(probeAfterHitRecovery.ctx, 'charge', 32, 32, 24, { color: '#883344' });
    expect(activeOffscreen.created.length).toBe(createdAfterHitWave2);
    expect(probeAfterHitRecovery.getDrawImageAttempts()).toBe(0);
    expect(probeAfterHitRecovery.paintOps.length).toBeGreaterThan(0);
  });

  it('[R96-3][P1] Path B: scopes global drawImage strikes per OffscreenCanvas constructor so prior CtorA strikes cannot block CtorB from latching', () => {
    const harnessA = installOffscreenHarness();
    activeOffscreen = harnessA;
    const ctorA = globalThis.OffscreenCanvas;

    const sharedCtxs = [
      createMockEmblemCtx({ throwOnDrawImage: true }),
      createMockEmblemCtx({ throwOnDrawImage: true }),
      createMockEmblemCtx({ throwOnDrawImage: true }),
      createMockEmblemCtx({ throwOnDrawImage: true }),
    ];
    const ctx5 = createMockEmblemCtx({ throwOnDrawImage: true });

    // ctx1..ctx4 each record 1 strike under CtorA (per-ctx count = 1 < 5; CtorA global count = 4 < 5)
    for (let i = 0; i < sharedCtxs.length; i += 1) {
      drawClanEmblem(sharedCtxs[i]!.ctx, 'ember', 32, 32, 24, { color: `#a1223${i}` });
      expect(sharedCtxs[i]!.getDrawImageAttempts()).toBe(1);
    }
    expect(harnessA.created.length).toBe(4);

    // Swap globalThis.OffscreenCanvas to a distinct constructor CtorB WITHOUT disposeEmblemCaches()
    const harnessB = installOffscreenHarness();
    try {
      const ctorB = globalThis.OffscreenCanvas;
      expect(ctorB).not.toBe(ctorA);

      // Under CtorB, ctx1..ctx4 + ctx5 each fail 1 uncached miss -> MUST record 5 strikes on CtorB & latch it
      const ctorBFailingCtxs = [...sharedCtxs, ctx5];
      for (let i = 0; i < ctorBFailingCtxs.length; i += 1) {
        drawElementEmblem(ctorBFailingCtxs[i]!.ctx, 'metal', 32, 32, 24, { color: `#b2334${i}` });
        expect(ctorBFailingCtxs[i]!.getSaveDepth()).toBe(0);
      }
      expect(harnessB.created.length).toBe(5);
      for (const canvas of harnessB.created) {
        expect(canvas.width).toBe(0);
        expect(canvas.height).toBe(0);
      }

      // CtorB's global breaker MUST now be latched: ctx6 constructs 0 CtorB instances and makes 0 drawImage attempts
      const ctx6 = createMockEmblemCtx({ throwOnDrawImage: true });
      drawRoomMarker(ctx6.ctx, 'altar', 32, 32, 24, { color: '#c34455' });
      expect(harnessB.created.length).toBe(5);
      expect(ctx6.getDrawImageAttempts()).toBe(0);
      expect(ctx6.paintOps.length).toBeGreaterThan(0);

      // Healthy ctx7 also respects CtorB's latched global breaker (0 CtorB allocations)
      const ctx7Healthy = createMockEmblemCtx();
      drawStatusGlyph(ctx7Healthy.ctx, 'weakness', 32, 32, 24, { color: '#d45566' });
      expect(harnessB.created.length).toBe(5);
      expect(ctx7Healthy.getDrawImageAttempts()).toBe(0);
      expect(ctx7Healthy.drawImageSuccesses.length).toBe(0);
      expect(ctx7Healthy.paintOps.length).toBeGreaterThan(0);
    } finally {
      harnessB.restore();
    }

    // Swapping back to CtorA preserves CtorA's own independent strike epoch (4 strikes from ctx1..ctx4;
    // one more distinct failing ctx8 reaches 5 and latches CtorA without extra allocations on ctx9)
    expect(globalThis.OffscreenCanvas).toBe(ctorA);
    const ctx8 = createMockEmblemCtx({ throwOnDrawImage: true });
    drawRelicCategoryEmblem(ctx8.ctx, 'dungeon', 32, 32, 24, { color: '#e56677' });
    expect(harnessA.created.length).toBe(5);

    const ctx9 = createMockEmblemCtx({ throwOnDrawImage: true });
    drawRelicCategoryEmblem(ctx9.ctx, 'dungeon', 32, 32, 24, { color: '#f67788' });
    expect(harnessA.created.length).toBe(5);
    expect(ctx9.getDrawImageAttempts()).toBe(0);
    expect(ctx9.paintOps.length).toBeGreaterThan(0);
  });

  it('[R96-3][P1] Path B (cached-entry ctor provenance): interleaved CtorA cache hits do not wipe CtorB global drawImage strikes or prevent CtorB from latching', () => {
    const harnessA = installOffscreenHarness();
    activeOffscreen = harnessA;
    const ctorA = globalThis.OffscreenCanvas;

    let ctorBRef: (typeof OffscreenCanvas) | null = null;
    const healthyCtx = createMockEmblemCtx({
      shouldThrowOnDrawImage: (img) => ctorBRef !== null && img instanceof ctorBRef,
    });

    // Warm 'corrode' under healthy CtorA
    drawClanEmblem(healthyCtx.ctx, 'corrode', 32, 32, 24);
    expect(healthyCtx.drawImageSuccesses.length).toBe(1);
    expect(healthyCtx.drawImageSuccesses[0]).toBeInstanceOf(ctorA);
    expect(harnessA.created.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);

    // Record 4 failing draws under CtorA so we can also verify the CtorA cache hit resets CtorA (not CtorB)
    for (let i = 0; i < 4; i += 1) {
      const failA = createMockEmblemCtx({ throwOnDrawImage: true });
      drawElementEmblem(failA.ctx, 'water', 32, 32, 24, { color: `#10203${i}` });
    }
    expect(harnessA.created.length).toBe(5);

    // Swap globalThis.OffscreenCanvas to CtorB WITHOUT calling disposeEmblemCaches()
    const harnessB = installOffscreenHarness();
    try {
      const ctorB = globalThis.OffscreenCanvas;
      ctorBRef = ctorB;
      expect(ctorB).not.toBe(ctorA);

      // 4 distinct uncached failing CtorB draws -> 4 global strikes on CtorB
      for (let i = 0; i < 4; i += 1) {
        const failB = createMockEmblemCtx({ throwOnDrawImage: true });
        drawRoomMarker(failB.ctx, 'boss', 32, 32, 24, { color: `#20304${i}` });
        expect(failB.getDrawImageAttempts()).toBe(1);
        expect(failB.paintOps.length).toBeGreaterThan(0);
      }
      expect(harnessB.created.length).toBe(4);

      // Interleaved cache hit on CtorA-originated 'corrode' bitmap succeeds on healthyCtx;
      // MUST reset CtorA's failure epoch ONLY — MUST NOT wipe CtorB's 4 strikes!
      drawClanEmblem(healthyCtx.ctx, 'corrode', 32, 32, 24);
      expect(healthyCtx.drawImageSuccesses.length).toBe(2);
      expect(healthyCtx.drawImageSuccesses[1]).toBeInstanceOf(ctorA);
      expect(getEmblemCacheStats().hits).toBe(1);
      expect(harnessB.created.length).toBe(4);

      // 5th distinct failing CtorB ctx reaches 4 + 1 = 5 and latches CtorB's global breaker
      const failB5 = createMockEmblemCtx({ throwOnDrawImage: true });
      drawRoomMarker(failB5.ctx, 'boss', 32, 32, 24, { color: '#203049' });
      expect(failB5.getDrawImageAttempts()).toBe(1);
      expect(harnessB.created.length).toBe(5);

      // 6th ctx MUST observe CtorB latched: 0 new CtorB constructions & 0 drawImage attempts
      const ctx6 = createMockEmblemCtx({ throwOnDrawImage: true });
      drawStatusGlyph(ctx6.ctx, 'shield', 32, 32, 24, { color: '#304050' });
      expect(harnessB.created.length).toBe(5);
      expect(ctx6.getDrawImageAttempts()).toBe(0);
      expect(ctx6.paintOps.length).toBeGreaterThan(0);

      // healthyCtx uncached draw under latched CtorB also makes 0 CtorB constructions & 0 drawImage attempts
      const healthyAttemptsBefore = healthyCtx.getDrawImageAttempts();
      drawRelicCategoryEmblem(healthyCtx.ctx, 'combat', 32, 32, 24, { color: '#405060' });
      expect(harnessB.created.length).toBe(5);
      expect(healthyCtx.getDrawImageAttempts()).toBe(healthyAttemptsBefore);
      expect(healthyCtx.paintOps.length).toBeGreaterThan(0);
    } finally {
      harnessB.restore();
    }

    // Back on CtorA: the interleaved CtorA cache hit properly reset CtorA's 4 strikes -> 0,
    // so 1 failure does not latch CtorA and healthyCtx can still bake & cache under CtorA
    expect(globalThis.OffscreenCanvas).toBe(ctorA);
    const failA5 = createMockEmblemCtx({ throwOnDrawImage: true });
    drawElementEmblem(failA5.ctx, 'fire', 32, 32, 24, { color: '#506070' });
    expect(harnessA.created.length).toBe(6);

    drawElementEmblem(healthyCtx.ctx, 'wood', 32, 32, 24, { color: '#607080' });
    expect(harnessA.created.length).toBe(7);
    expect(healthyCtx.drawImageSuccesses.length).toBe(3);
    expect(healthyCtx.drawImageSuccesses[2]).toBeInstanceOf(ctorA);
  });
});
