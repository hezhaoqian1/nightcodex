import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RoomMarker } from '../src/render/coords';
import {
  disposeEmblemCaches,
  drawClanEmblem,
  drawElementEmblem,
  drawRelicCategoryEmblem,
  drawRoomMarker,
  drawStatusGlyph,
  getEmblemCacheStats,
  type StatusGlyphKind,
} from '../src/render/emblems';
import * as paletteModule from '../src/render/palette';
import { hexToRgb, PALETTE, type ClanId, type ElementId } from '../src/render/palette';
import type { RelicCategory } from '../src/sim/index';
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

// =============================================================================
// 3. [Stage 7 R15] emblems.ts Zero Runtime withAlpha Churn, Boundary/Primitive
//    Hardening & Compact 12-16px 1-Bit Containment Audit
// =============================================================================

describe('[Stage 7 R15] emblems.ts zero runtime withAlpha churn, boundary/primitive hardening & compact 12-16px 1-bit containment', () => {
  interface RelicAlphaPaint {
    readonly kind: 'fill' | 'stroke';
    readonly style: string;
    readonly globalAlpha: number;
  }

  function createEmblemAlphaRecorder(options?: {
    readonly initialAlpha?: number;
    readonly restoreAlpha?: boolean;
    readonly omitGlobalAlpha?: boolean;
    readonly throwOnGlobalAlphaGet?: boolean;
    readonly throwOnGlobalAlphaSet?: boolean;
    readonly throwOnFillIndex?: number;
  }) {
    const paints: RelicAlphaPaint[] = [];
    const invalidAlphaWrites: number[] = [];
    const nonFiniteArgs: string[] = [];
    const restoreAlpha = options?.restoreAlpha ?? true;
    let saveDepth = 0;
    let saveCalls = 0;
    let restoreCalls = 0;
    let globalAlpha = options?.initialAlpha ?? 1;
    let fillStyle = '';
    let strokeStyle = '';
    let lineWidth = 1;
    let lineCap = 'butt';
    let lineJoin = 'miter';
    let miterLimit = 10;
    let fillCount = 0;

    const stack: Array<{
      globalAlpha: number;
      fillStyle: string;
      strokeStyle: string;
      lineWidth: number;
      lineCap: string;
      lineJoin: string;
      miterLimit: number;
    }> = [];

    const checkFinite = (op: string, values: readonly number[]): void => {
      for (const v of values) {
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          nonFiniteArgs.push(`${op}(${values.join(',')})`);
          break;
        }
      }
    };

    const raw: Record<string, unknown> = {
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(v: string) {
        fillStyle = String(v);
      },
      get strokeStyle() {
        return strokeStyle;
      },
      set strokeStyle(v: string) {
        strokeStyle = String(v);
      },
      get lineWidth() {
        return lineWidth;
      },
      set lineWidth(v: number) {
        checkFinite('lineWidth', [v]);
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
        checkFinite('miterLimit', [v]);
        miterLimit = v;
      },
      save() {
        saveDepth += 1;
        saveCalls += 1;
        stack.push({ globalAlpha, fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, miterLimit });
      },
      restore() {
        saveDepth -= 1;
        restoreCalls += 1;
        const top = stack.pop();
        if (top) {
          if (restoreAlpha) globalAlpha = top.globalAlpha;
          fillStyle = top.fillStyle;
          strokeStyle = top.strokeStyle;
          lineWidth = top.lineWidth;
          lineCap = top.lineCap;
          lineJoin = top.lineJoin;
          miterLimit = top.miterLimit;
        }
      },
      translate(x: number, y: number) {
        checkFinite('translate', [x, y]);
      },
      scale(x: number, y: number) {
        checkFinite('scale', [x, y]);
      },
      setLineDash() {},
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      beginPath() {},
      closePath() {},
      moveTo(x: number, y: number) {
        checkFinite('moveTo', [x, y]);
      },
      lineTo(x: number, y: number) {
        checkFinite('lineTo', [x, y]);
      },
      quadraticCurveTo(a: number, b: number, c: number, d: number) {
        checkFinite('quadraticCurveTo', [a, b, c, d]);
      },
      bezierCurveTo(a: number, b: number, c: number, d: number, e: number, f: number) {
        checkFinite('bezierCurveTo', [a, b, c, d, e, f]);
      },
      arc(x: number, y: number, r: number, sa: number, ea: number) {
        checkFinite('arc', [x, y, r, sa, ea]);
      },
      fillRect(x: number, y: number, w: number, h: number) {
        checkFinite('fillRect', [x, y, w, h]);
        paints.push({ kind: 'fill', style: fillStyle, globalAlpha });
      },
      strokeRect(x: number, y: number, w: number, h: number) {
        checkFinite('strokeRect', [x, y, w, h]);
        paints.push({ kind: 'stroke', style: strokeStyle, globalAlpha });
      },
      fill() {
        fillCount += 1;
        if (options?.throwOnFillIndex !== undefined && fillCount === options.throwOnFillIndex) {
          throw new Error(`simulated fill throw #${fillCount}`);
        }
        paints.push({ kind: 'fill', style: fillStyle, globalAlpha });
      },
      stroke() {
        paints.push({ kind: 'stroke', style: strokeStyle, globalAlpha });
      },
      drawImage(_img: unknown, dx: number, dy: number, dw: number, dh: number) {
        checkFinite('drawImage', [dx, dy, dw, dh]);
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
      invalidAlphaWrites,
      nonFiniteArgs,
      getSaveDepth: () => saveDepth,
      getSaveCalls: () => saveCalls,
      getRestoreCalls: () => restoreCalls,
      reset: () => {
        paints.length = 0;
        invalidAlphaWrites.length = 0;
        nonFiniteArgs.length = 0;
        fillCount = 0;
      },
    };
  }

  it('emits 0 runtime withAlpha() calls and 0 Map.prototype.set churn for drawRoomMarker("relic") (custom color & default color, bypassCache: true), preserves exact 0.28 halo composited alpha, and restores globalAlpha in finally even on throw', () => {
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');

    // 1. Custom color #D4A857 + 30 distinct uncached custom colors on bypassCache: true with restoreAlpha: false
    const rec = createEmblemAlphaRecorder({ initialAlpha: 0.65, restoreAlpha: false });
    drawRoomMarker(rec.ctx, 'relic', 32, 32, 24, { bypassCache: true, color: '#D4A857' });

    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.invalidAlphaWrites).toEqual([]);
    expect(rec.ctx.globalAlpha).toBeCloseTo(0.65, 6);

    const fills = rec.paints.filter((p) => p.kind === 'fill');
    expect(fills).toHaveLength(2);
    // Halo fill uses primary color directly with baseAlpha * 0.28 globalAlpha modulation
    expect(fills[0]!.style).toBe('#D4A857');
    expect(parseStyleAlpha(fills[0]!.style) * fills[0]!.globalAlpha).toBeCloseTo(0.65 * 0.28, 6);
    // Core dot fill restores full baseAlpha
    expect(fills[1]!.style).toBe('#D4A857');
    expect(parseStyleAlpha(fills[1]!.style) * fills[1]!.globalAlpha).toBeCloseTo(0.65, 6);

    for (let i = 0; i < 30; i += 1) {
      const hex = `#${(0x812345 + i * 0x020305).toString(16).padStart(6, '0').slice(0, 6)}`;
      rec.reset();
      drawRoomMarker(rec.ctx, 'relic', 32, 32, 24, { bypassCache: true, color: hex });
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBeCloseTo(0.65, 6);
    }

    // 2. Default color relic (bypassCache: true) also emits 0 runtime withAlpha() and 0 Map.prototype.set
    rec.reset();
    drawRoomMarker(rec.ctx, 'relic', 32, 32, 24, { bypassCache: true });
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.ctx.globalAlpha).toBeCloseTo(0.65, 6);
    const defaultFills = rec.paints.filter((p) => p.kind === 'fill');
    expect(defaultFills).toHaveLength(2);
    expect(parseStyleAlpha(defaultFills[0]!.style) * defaultFills[0]!.globalAlpha).toBeCloseTo(0.65 * 0.28, 6);
    expect(parseStyleAlpha(defaultFills[1]!.style) * defaultFills[1]!.globalAlpha).toBeCloseTo(0.65, 6);

    expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    expect(mapSetSpy).toHaveBeenCalledTimes(0);

    // 3. Mid-draw throw on halo fill (#1) MUST restore baseAlpha in finally AND unwind ctx.save()
    const throwRec = createEmblemAlphaRecorder({
      initialAlpha: 0.55,
      restoreAlpha: false,
      throwOnFillIndex: 1,
    });
    expect(() =>
      drawRoomMarker(throwRec.ctx, 'relic', 32, 32, 24, { bypassCache: true, color: '#D4A857' }),
    ).toThrow('simulated fill throw #1');
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.ctx.globalAlpha).toBeCloseTo(0.55, 6);
  });

  it('guards hostile/read-only/non-finite globalAlpha cleanly on BOTH main ctx and offCtx without leaking save() or aborting offscreen baking', () => {
    const edgeContexts = [
      { label: 'NaN globalAlpha', rec: createEmblemAlphaRecorder({ initialAlpha: Number.NaN }) },
      { label: 'Infinity globalAlpha', rec: createEmblemAlphaRecorder({ initialAlpha: Number.POSITIVE_INFINITY }) },
      { label: 'negative globalAlpha', rec: createEmblemAlphaRecorder({ initialAlpha: -0.4 }) },
      { label: '> 1 globalAlpha', rec: createEmblemAlphaRecorder({ initialAlpha: 2.5 }) },
      { label: 'omitted globalAlpha', rec: createEmblemAlphaRecorder({ omitGlobalAlpha: true }) },
      { label: 'throwing globalAlpha getter', rec: createEmblemAlphaRecorder({ throwOnGlobalAlphaGet: true }) },
      { label: 'throwing globalAlpha setter', rec: createEmblemAlphaRecorder({ throwOnGlobalAlphaSet: true }) },
    ] as const;

    for (const { label, rec } of edgeContexts) {
      expect(() => {
        drawClanEmblem(rec.ctx, 'corrode', 32, 32, 24, { bypassCache: true });
        drawElementEmblem(rec.ctx, 'fire', 32, 32, 24, { bypassCache: true });
        drawRoomMarker(rec.ctx, 'relic', 32, 32, 24, { bypassCache: true });
        drawRoomMarker(rec.ctx, 'relic', 32, 32, 24, { bypassCache: true, color: '#D4A857' });
        drawStatusGlyph(rec.ctx, 'shield', 32, 32, 24, { bypassCache: true });
        drawRelicCategoryEmblem(rec.ctx, 'combat', 32, 32, 24, { bypassCache: true });
      }, label).not.toThrow();
      expect(rec.getSaveDepth(), `${label}: saveDepth`).toBe(0);
      expect(rec.invalidAlphaWrites, `${label}: invalid alpha writes`).toEqual([]);
      expect(rec.paints.length, `${label}: rendered paints`).toBeGreaterThan(0);
    }

    // Hostile offCtx with throwing globalAlpha getter AND setter MUST still complete offscreen bake & cache!
    const prevOffDesc = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    let offBakedCount = 0;
    class HostileAlphaOffscreenCanvas {
      public width: number;
      public height: number;
      public readonly offRec: ReturnType<typeof createEmblemAlphaRecorder>;

      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
        this.offRec = createEmblemAlphaRecorder({
          throwOnGlobalAlphaGet: true,
          throwOnGlobalAlphaSet: true,
        });
        offBakedCount += 1;
      }

      getContext(type: string): CanvasRenderingContext2D | null {
        return type === '2d' ? this.offRec.ctx : null;
      }
    }

    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: HostileAlphaOffscreenCanvas,
    });
    try {
      const dest = createMockEmblemCtx();
      const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');

      drawClanEmblem(dest.ctx, 'corrode', 32, 32, 24);
      drawElementEmblem(dest.ctx, 'water', 32, 32, 24);
      drawRoomMarker(dest.ctx, 'relic', 32, 32, 24);
      drawRoomMarker(dest.ctx, 'relic', 32, 32, 24, { color: '#D4A857' });
      drawStatusGlyph(dest.ctx, 'shield', 32, 32, 24);
      drawRelicCategoryEmblem(dest.ctx, 'pact', 32, 32, 24);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
      expect(offBakedCount).toBe(6);
      expect(dest.drawImageSuccesses.length).toBe(6);
      expect(dest.paintOps.length).toBe(0);
      expect(getEmblemCacheStats().size).toBe(6);
      expect(getEmblemCacheStats().misses).toBe(6);

      // Re-drawing hits cached bitmaps cleanly (0 global breaker trip)
      drawRoomMarker(dest.ctx, 'relic', 64, 32, 24, { color: '#D4A857' });
      expect(getEmblemCacheStats().hits).toBe(1);
      expect(dest.drawImageSuccesses.length).toBe(7);
      expect(dest.getSaveDepth()).toBe(0);
    } finally {
      if (prevOffDesc === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffDesc);
      }
    }
  });

  it('guards empty/partial/throwing-getter stubs and extreme finite dimensions/coordinates (Number.MAX_VALUE) across all 5 public draw entry points with 0 throws, 0 save() calls, and 0 non-finite Canvas2D args', () => {
    activeOffscreen = installOffscreenHarness();

    const callAllFive = (
      ctx: CanvasRenderingContext2D,
      cx: number,
      cy: number,
      size: number,
      opts?: { readonly bypassCache?: boolean; readonly lineWidth?: number },
    ): void => {
      drawClanEmblem(ctx, 'corrode', cx, cy, size, opts);
      drawElementEmblem(ctx, 'metal', cx, cy, size, opts);
      drawRoomMarker(ctx, 'relic', cx, cy, size, opts);
      drawStatusGlyph(ctx, 'foe', cx, cy, size, opts);
      drawRelicCategoryEmblem(ctx, 'dungeon', cx, cy, size, opts);
    };

    // 1. Empty object {} & throwing-getter hostile stub
    const emptyStub = {} as unknown as CanvasRenderingContext2D;
    const throwingGetterStub = new Proxy(
      {},
      {
        get() {
          throw new Error('hostile ctx property getter');
        },
      },
    ) as unknown as CanvasRenderingContext2D;

    for (const bypassCache of [false, true]) {
      expect(() => callAllFive(emptyStub, 32, 32, 24, { bypassCache })).not.toThrow();
      expect(() => callAllFive(throwingGetterStub, 32, 32, 24, { bypassCache })).not.toThrow();
    }
    expect(activeOffscreen.created.length).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);

    // 2. Extreme finite coordinates / sizes (Number.MAX_VALUE / 1e308) and non-positive/non-finite inputs
    const extremeInputs: ReadonlyArray<readonly [number, number, number, string]> = [
      [32, 32, Number.MAX_VALUE, 'size=MAX_VALUE'],
      [32, 32, 1e308, 'size=1e308'],
      [Number.MAX_VALUE, 32, 24, 'cx=MAX_VALUE'],
      [32, -Number.MAX_VALUE, 24, 'cy=-MAX_VALUE'],
      [1e308, 32, 1e307, 'cx+size overflow'],
      [-1e308, 32, 1e307, 'cx-size overflow'],
      [32, 32, 0, 'size=0'],
      [32, 32, -16, 'size=-16'],
      [Number.NaN, 32, 24, 'cx=NaN'],
      [32, Number.POSITIVE_INFINITY, 24, 'cy=Infinity'],
    ];

    for (const [cx, cy, size, label] of extremeInputs) {
      const rec = createEmblemAlphaRecorder();
      for (const bypassCache of [false, true]) {
        expect(() => callAllFive(rec.ctx, cx, cy, size, { bypassCache }), `${label} bypass=${bypassCache}`).not.toThrow();
      }
      expect(rec.getSaveCalls(), `${label}: 0 save() calls`).toBe(0);
      expect(rec.getRestoreCalls(), `${label}: 0 restore() calls`).toBe(0);
      expect(rec.paints.length, `${label}: 0 paint ops`).toBe(0);
      expect(rec.nonFiniteArgs, `${label}: 0 non-finite Canvas2D args`).toEqual([]);
    }
    expect(activeOffscreen.created.length).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);

    // 3. Extreme options.lineWidth = Number.MAX_VALUE falls back cleanly to finite default width (0 non-finite args)
    const lwRec = createEmblemAlphaRecorder();
    expect(() => callAllFive(lwRec.ctx, 32, 32, 24, { bypassCache: true, lineWidth: Number.MAX_VALUE })).not.toThrow();
    expect(lwRec.getSaveDepth()).toBe(0);
    expect(lwRec.nonFiniteArgs).toEqual([]);
    expect(lwRec.paints.length).toBeGreaterThan(0);
  });

  it('keeps all 29 exported emblems strictly contained inside [cx-size/2, cx+size/2] x [cy-size/2, cy+size/2] at 12/16/24/32px (color & monochrome) and pairwise 1-bit distinct at 12px & 16px', () => {
    interface Pt {
      readonly x: number;
      readonly y: number;
    }
    interface Subpath {
      readonly pts: Pt[];
      closed: boolean;
    }
    interface Shape {
      readonly type: 'fill' | 'stroke';
      readonly rule?: string;
      readonly subpaths: readonly Subpath[];
      readonly lineWidth: number;
    }

    const pointInPoly = (px: number, py: number, pts: readonly Pt[]): boolean => {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const xi = pts[i]!.x;
        const yi = pts[i]!.y;
        const xj = pts[j]!.x;
        const yj = pts[j]!.y;
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
      return inside;
    };

    const distSegSq = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      if (lenSq <= 1e-12) return (px - ax) ** 2 + (py - ay) ** 2;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
      return (px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2;
    };

    const createBoundsAndRasterCtx = () => {
      let tx = 0;
      let ty = 0;
      let lineWidth = 1;
      let lineCap = 'butt';
      let lineJoin = 'miter';
      let miterLimit = 10;
      let saveDepth = 0;
      const stack: Array<{
        tx: number;
        ty: number;
        lineWidth: number;
        lineCap: string;
        lineJoin: string;
        miterLimit: number;
      }> = [];
      let subpaths: Subpath[] = [];
      let active: Subpath | null = null;
      const shapes: Shape[] = [];
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;

      const expand = (x: number, y: number): void => {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      };

      const expandStroke = (sps: readonly Subpath[], lw: number, cap: string, join: string, ml: number): void => {
        const half = lw * 0.5;
        for (const sp of sps) {
          const pts = sp.pts.slice();
          if (sp.closed && pts.length > 1) {
            const first = pts[0]!;
            const last = pts[pts.length - 1]!;
            if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) {
              pts.pop();
            }
          }
          const n = pts.length;
          for (let i = 0; i < n; i += 1) {
            const px = pts[i]!.x;
            const py = pts[i]!.y;
            if (!sp.closed && (i === 0 || i === n - 1) && n >= 2) {
              const nb = i === 0 ? pts[1]! : pts[n - 2]!;
              const dx = px - nb.x;
              const dy = py - nb.y;
              const len = Math.hypot(dx, dy) || 1;
              const ux = dx / len;
              const uy = dy / len;
              const nx = -uy;
              const ny = ux;
              if (cap === 'square') {
                expand(px + (ux + nx) * half, py + (uy + ny) * half);
                expand(px + (ux - nx) * half, py + (uy - ny) * half);
              } else if (cap === 'butt') {
                expand(px + nx * half, py + ny * half);
                expand(px - nx * half, py - ny * half);
              } else {
                expand(px - half, py - half);
                expand(px + half, py + half);
              }
            } else {
              const prev = pts[(i - 1 + n) % n];
              const next = pts[(i + 1) % n];
              if (prev && next && (sp.closed || (i > 0 && i < n - 1))) {
                const v1x = px - prev.x;
                const v1y = py - prev.y;
                const v2x = next.x - px;
                const v2y = next.y - py;
                const l1 = Math.hypot(v1x, v1y);
                const l2 = Math.hypot(v2x, v2y);
                if (l1 > 1e-6 && l2 > 1e-6) {
                  const u1x = v1x / l1;
                  const u1y = v1y / l1;
                  const u2x = v2x / l2;
                  const u2y = v2y / l2;
                  const dot = Math.max(-1, Math.min(1, -u1x * u2x + -u1y * u2y));
                  const sinHalf = Math.sqrt(Math.max(0, (1 - dot) * 0.5));
                  if (join === 'miter' && sinHalf > 1e-4 && 1 / sinHalf <= ml) {
                    const miterLen = half / sinHalf;
                    const bx = u1x - u2x;
                    const by = u1y - u2y;
                    const bl = Math.hypot(bx, by);
                    if (bl > 1e-6) {
                      expand(px + (bx / bl) * miterLen, py + (by / bl) * miterLen);
                    }
                  }
                }
              }
              expand(px - half, py - half);
              expand(px + half, py + half);
            }
          }
        }
      };

      const ctx = {
        strokeStyle: '',
        fillStyle: '',
        globalAlpha: 1,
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
        save() {
          saveDepth += 1;
          stack.push({ tx, ty, lineWidth, lineCap, lineJoin, miterLimit });
        },
        restore() {
          saveDepth -= 1;
          const p = stack.pop();
          if (p) {
            tx = p.tx;
            ty = p.ty;
            lineWidth = p.lineWidth;
            lineCap = p.lineCap;
            lineJoin = p.lineJoin;
            miterLimit = p.miterLimit;
          }
        },
        translate(dx: number, dy: number) {
          tx += dx;
          ty += dy;
        },
        setLineDash() {},
        beginPath() {
          subpaths = [];
          active = null;
        },
        closePath() {
          if (active) active.closed = true;
        },
        moveTo(x: number, y: number) {
          active = { pts: [{ x: x + tx, y: y + ty }], closed: false };
          subpaths.push(active);
        },
        lineTo(x: number, y: number) {
          if (!active) {
            active = { pts: [], closed: false };
            subpaths.push(active);
          }
          active.pts.push({ x: x + tx, y: y + ty });
        },
        arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false) {
          const wx = x + tx;
          const wy = y + ty;
          let start = sa;
          let end = ea;
          if (!ccw) {
            while (end < start) end += Math.PI * 2;
          } else {
            while (end > start) end -= Math.PI * 2;
          }
          if (!active) {
            active = { pts: [], closed: false };
            subpaths.push(active);
          }
          for (let i = 0; i <= 48; i += 1) {
            const a = start + (end - start) * (i / 48);
            active.pts.push({ x: wx + Math.cos(a) * r, y: wy + Math.sin(a) * r });
          }
          if (Math.abs(end - start) >= Math.PI * 2 - 1e-4) {
            active.closed = true;
          }
        },
        quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
          if (!active || active.pts.length === 0) return;
          const p0 = active.pts[active.pts.length - 1]!;
          const p1 = { x: cpx + tx, y: cpy + ty };
          const p2 = { x: x + tx, y: y + ty };
          for (let i = 1; i <= 24; i += 1) {
            const t = i / 24;
            const u = 1 - t;
            active.pts.push({
              x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
              y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
            });
          }
        },
        bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
          if (!active || active.pts.length === 0) return;
          const p0 = active.pts[active.pts.length - 1]!;
          const p1 = { x: cp1x + tx, y: cp1y + ty };
          const p2 = { x: cp2x + tx, y: cp2y + ty };
          const p3 = { x: x + tx, y: y + ty };
          for (let i = 1; i <= 24; i += 1) {
            const t = i / 24;
            const u = 1 - t;
            active.pts.push({
              x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
              y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
            });
          }
        },
        fill(rule?: string) {
          for (const sp of subpaths) {
            for (const pt of sp.pts) expand(pt.x, pt.y);
          }
          shapes.push({
            type: 'fill',
            rule: rule ?? 'nonzero',
            subpaths: subpaths.map((s) => ({ pts: s.pts.slice(), closed: true })),
            lineWidth: 0,
          });
        },
        stroke() {
          expandStroke(subpaths, lineWidth, lineCap, lineJoin, miterLimit);
          shapes.push({
            type: 'stroke',
            subpaths: subpaths.map((s) => ({ pts: s.pts.slice(), closed: s.closed })),
            lineWidth,
          });
        },
        fillRect(x: number, y: number, w: number, h: number) {
          const x0 = x + tx;
          const y0 = y + ty;
          const x1 = x0 + w;
          const y1 = y0 + h;
          expand(x0, y0);
          expand(x1, y1);
          shapes.push({
            type: 'fill',
            rule: 'evenodd',
            subpaths: [{ pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], closed: true }],
            lineWidth: 0,
          });
        },
        strokeRect(x: number, y: number, w: number, h: number) {
          const x0 = x + tx;
          const y0 = y + ty;
          const x1 = x0 + w;
          const y1 = y0 + h;
          const sp: Subpath[] = [
            { pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], closed: true },
          ];
          expandStroke(sp, lineWidth, lineCap, lineJoin, miterLimit);
          shapes.push({ type: 'stroke', subpaths: sp, lineWidth });
        },
      } as unknown as CanvasRenderingContext2D;

      const rasterize = (cx: number, cy: number, size: number): Uint8Array => {
        const grid = new Uint8Array(size * size);
        const ox = cx - size * 0.5;
        const oy = cy - size * 0.5;
        for (let py = 0; py < size; py += 1) {
          for (let px = 0; px < size; px += 1) {
            let hits = 0;
            for (let sy = 0; sy < 2; sy += 1) {
              for (let sx = 0; sx < 2; sx += 1) {
                const x = ox + px + (sx + 0.5) * 0.5;
                const y = oy + py + (sy + 0.5) * 0.5;
                let hit = false;
                for (const sh of shapes) {
                  if (sh.type === 'fill') {
                    if (sh.rule === 'evenodd') {
                      let parity = false;
                      for (const sp of sh.subpaths) {
                        if (sp.pts.length >= 3 && pointInPoly(x, y, sp.pts)) parity = !parity;
                      }
                      if (parity) {
                        hit = true;
                        break;
                      }
                    } else {
                      for (const sp of sh.subpaths) {
                        if (sp.pts.length >= 3 && pointInPoly(x, y, sp.pts)) {
                          hit = true;
                          break;
                        }
                      }
                      if (hit) break;
                    }
                  } else {
                    const rSq = (sh.lineWidth * 0.5) ** 2;
                    for (const sp of sh.subpaths) {
                      const pts = sp.pts;
                      const n = pts.length;
                      const count = sp.closed ? n : n - 1;
                      for (let i = 0; i < count; i += 1) {
                        const a = pts[i]!;
                        const b = pts[(i + 1) % n]!;
                        if (distSegSq(x, y, a.x, a.y, b.x, b.y) <= rSq) {
                          hit = true;
                          break;
                        }
                      }
                      if (hit) break;
                    }
                    if (hit) break;
                  }
                }
                if (hit) hits += 1;
              }
            }
            grid[py * size + px] = hits >= 2 ? 1 : 0;
          }
        }
        return grid;
      };

      return {
        ctx,
        getSaveDepth: () => saveDepth,
        getMaxExtent: (cx: number, cy: number) =>
          Math.max(Math.abs(minX - cx), Math.abs(maxX - cx), Math.abs(minY - cy), Math.abs(maxY - cy)),
        rasterize,
      };
    };

    const clans: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
    const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    const roomMarkers: readonly Exclude<RoomMarker, 'none'>[] = [
      'entrance',
      'encounter',
      'relic',
      'sanctuary',
      'exit',
      'boss',
      'vault',
      'trap',
      'altar',
      'elite',
      'secret',
    ];
    const statuses: readonly StatusGlyphKind[] = ['shield', 'weakness', 'hostility', 'charge', 'ally', 'foe'];
    const relicCategories: readonly RelicCategory[] = ['combat', 'dungeon', 'pact'];

    const groups: ReadonlyArray<{
      readonly name: string;
      readonly ids: readonly string[];
      readonly draw: (ctx: CanvasRenderingContext2D, id: string, cx: number, cy: number, size: number, mono: boolean) => void;
    }> = [
      {
        name: 'clan',
        ids: clans,
        draw: (ctx, id, cx, cy, size, mono) =>
          drawClanEmblem(ctx, id as ClanId, cx, cy, size, { monochrome: mono, bypassCache: true }),
      },
      {
        name: 'element',
        ids: elements,
        draw: (ctx, id, cx, cy, size, mono) =>
          drawElementEmblem(ctx, id as ElementId, cx, cy, size, { monochrome: mono, bypassCache: true }),
      },
      {
        name: 'room',
        ids: roomMarkers,
        draw: (ctx, id, cx, cy, size, mono) =>
          drawRoomMarker(ctx, id as Exclude<RoomMarker, 'none'>, cx, cy, size, { monochrome: mono, bypassCache: true }),
      },
      {
        name: 'status',
        ids: statuses,
        draw: (ctx, id, cx, cy, size, mono) =>
          drawStatusGlyph(ctx, id as StatusGlyphKind, cx, cy, size, { monochrome: mono, bypassCache: true }),
      },
      {
        name: 'relic',
        ids: relicCategories,
        draw: (ctx, id, cx, cy, size, mono) =>
          drawRelicCategoryEmblem(ctx, id as RelicCategory, cx, cy, size, { monochrome: mono, bypassCache: true }),
      },
    ];

    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const cx = 64;
    const cy = 64;

    for (const size of [12, 16, 24, 32] as const) {
      const half = size * 0.5;
      for (const group of groups) {
        const bitmaps: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
        for (const id of group.ids) {
          for (const mono of [false, true]) {
            const rec = createBoundsAndRasterCtx();
            group.draw(rec.ctx, id, cx, cy, size, mono);
            expect(rec.getSaveDepth(), `${group.name}:${id}@${size} mono=${mono} saveDepth`).toBe(0);
            expect(
              rec.getMaxExtent(cx, cy),
              `${group.name}:${id}@${size} mono=${mono} must stay strictly within +/-${half}px`,
            ).toBeLessThanOrEqual(half + 1e-4);

            if (mono && (size === 12 || size === 16)) {
              const bm = rec.rasterize(cx, cy, size);
              let lit = 0;
              for (let k = 0; k < bm.length; k += 1) lit += bm[k]!;
              const fillRatio = lit / (size * size);
              expect(fillRatio, `${group.name}:${id}@${size} mono visible fill ratio`).toBeGreaterThan(0.08);
              expect(fillRatio, `${group.name}:${id}@${size} mono not overfilled`).toBeLessThan(0.65);
              bitmaps[id] = bm;
            }
          }
        }

        if (size === 12 || size === 16) {
          const minPct = size === 12 ? 0.12 : 0.15;
          for (let i = 0; i < group.ids.length; i += 1) {
            for (let j = i + 1; j < group.ids.length; j += 1) {
              const idA = group.ids[i]!;
              const idB = group.ids[j]!;
              const bmA = bitmaps[idA]!;
              const bmB = bitmaps[idB]!;
              let diff = 0;
              for (let k = 0; k < bmA.length; k += 1) {
                if (bmA[k] !== bmB[k]) diff += 1;
              }
              expect(
                diff / (size * size),
                `${group.name}@${size}px mono pairwise distinction (${idA} vs ${idB})`,
              ).toBeGreaterThanOrEqual(minPct);
            }
          }
        }
      }
    }

    // Full sweep across all 29 emblems x 4 sizes x (color + mono) = 232 renders emits 0 runtime withAlpha & 0 Map.set
    expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    expect(mapSetSpy).toHaveBeenCalledTimes(0);
  });

  it('[d1c1deba P2-1] guards throwing optional ctx/offCtx property getters (setLineDash, drawImage, getTransform, m.a..m.d, fillRect, strokeRect, bezierCurveTo, quadraticCurveTo, HiDPI offCtx.scale) without throwing, leaking save(), or leaking offCanvas', () => {
    const defineThrowingGetter = (target: object, prop: string): void => {
      Object.defineProperty(target, prop, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`hostile getter threw on ${prop}`);
        },
      });
    };

    const callAllFive = (
      ctx: CanvasRenderingContext2D,
      opts?: { readonly bypassCache?: boolean },
    ): void => {
      drawClanEmblem(ctx, 'seal', 32, 32, 24, opts);
      drawElementEmblem(ctx, 'water', 32, 32, 24, opts);
      drawElementEmblem(ctx, 'water', 32, 32, 16, opts);
      drawElementEmblem(ctx, 'fire', 32, 32, 24, opts);
      drawRoomMarker(ctx, 'vault', 32, 32, 24, opts);
      drawStatusGlyph(ctx, 'shield', 32, 32, 24, opts);
      drawRelicCategoryEmblem(ctx, 'dungeon', 32, 32, 24, opts);
    };

    // 1. Valid ctx with throwing getters on each optional ctx method (both cached and bypassCache paths)
    activeOffscreen = installOffscreenHarness();
    const throwingOptionalGetters = [
      'setLineDash',
      'drawImage',
      'getTransform',
      'fillRect',
      'strokeRect',
      'bezierCurveTo',
      'quadraticCurveTo',
    ] as const;

    for (const prop of throwingOptionalGetters) {
      disposeEmblemCaches();
      const rec = createEmblemAlphaRecorder();
      defineThrowingGetter(rec.ctx as unknown as object, prop);

      for (const bypassCache of [true, false]) {
        rec.reset();
        expect(
          () => callAllFive(rec.ctx, { bypassCache }),
          `throwing ctx.${prop} getter (bypassCache=${bypassCache})`,
        ).not.toThrow();
        expect(rec.getSaveDepth(), `ctx.${prop} bypass=${bypassCache}: saveDepth`).toBe(0);
        expect(rec.nonFiniteArgs, `ctx.${prop} bypass=${bypassCache}: nonFiniteArgs`).toEqual([]);
        if (bypassCache || prop === 'drawImage' || prop === 'getTransform') {
          expect(
            rec.paints.length,
            `ctx.${prop} bypass=${bypassCache}: rendered via vector fallback`,
          ).toBeGreaterThan(0);
        }
      }
    }

    // 2. Valid ctx whose getTransform() returns a DOMMatrix with throwing a/b/c/d getters -> safe fallback
    disposeEmblemCaches();
    const hostileMatrixRec = createEmblemAlphaRecorder();
    (hostileMatrixRec.ctx as unknown as Record<string, unknown>).getTransform = () => {
      const m: Record<string, unknown> = {};
      defineThrowingGetter(m, 'a');
      defineThrowingGetter(m, 'b');
      defineThrowingGetter(m, 'c');
      defineThrowingGetter(m, 'd');
      return m;
    };
    expect(() => callAllFive(hostileMatrixRec.ctx, { bypassCache: false })).not.toThrow();
    expect(hostileMatrixRec.getSaveDepth()).toBe(0);
    expect(hostileMatrixRec.nonFiniteArgs).toEqual([]);
    expect(hostileMatrixRec.paints.length).toBeGreaterThan(0);
    expect(getEmblemCacheStats().size).toBe(0);

    // 3. Valid ctx whose optional rect/curve methods themselves throw on invocation -> clean line/path fallback
    const throwingOptionalMethods = [
      'fillRect',
      'strokeRect',
      'bezierCurveTo',
      'quadraticCurveTo',
    ] as const;
    for (const prop of throwingOptionalMethods) {
      const rec = createEmblemAlphaRecorder();
      (rec.ctx as unknown as Record<string, unknown>)[prop] = () => {
        throw new Error(`hostile method ${prop}() threw`);
      };
      expect(() => callAllFive(rec.ctx, { bypassCache: true }), `throwing ctx.${prop}()`).not.toThrow();
      expect(rec.getSaveDepth(), `ctx.${prop}(): saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `ctx.${prop}(): nonFiniteArgs`).toEqual([]);
      expect(rec.paints.length, `ctx.${prop}(): fell back to path drawing`).toBeGreaterThan(0);
    }

    // 4. HiDPI ctx (scaleFactor=2) with throwing offCtx.scale getter MUST NOT throw, MUST release offCanvas & fall back to vector;
    //    1x DPR ctx (scaleFactor=1) MUST skip offCtx.scale entirely (0 reads on scale getter) and cache cleanly.
    activeOffscreen.restore();
    activeOffscreen = null;
    disposeEmblemCaches();

    const prevOffDesc = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    const createdCanvases: Array<{
      width: number;
      height: number;
      maxWidth: number;
      maxHeight: number;
      getOffSaveDepth: () => number;
    }> = [];
    let scaleGetterReads = 0;

    class HostileScaleOffscreenCanvas {
      public width: number;
      public height: number;
      public readonly maxWidth: number;
      public readonly maxHeight: number;
      private readonly offRec: ReturnType<typeof createEmblemAlphaRecorder>;

      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
        this.maxWidth = w;
        this.maxHeight = h;
        this.offRec = createEmblemAlphaRecorder();
        Object.defineProperty(this.offRec.ctx as unknown as object, 'scale', {
          configurable: true,
          enumerable: true,
          get() {
            scaleGetterReads += 1;
            throw new Error('hostile offCtx.scale getter threw');
          },
        });
        createdCanvases.push(this);
      }

      getOffSaveDepth(): number {
        return this.offRec.getSaveDepth();
      }

      getContext(type: string): CanvasRenderingContext2D | null {
        return type === '2d' ? this.offRec.ctx : null;
      }
    }

    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: HostileScaleOffscreenCanvas,
    });
    try {
      // 4a. HiDPI scaleFactor === 2 -> throwing offCtx.scale getter releases offCanvas & falls back to vector
      const hidpiRec = createEmblemAlphaRecorder();
      (hidpiRec.ctx as unknown as Record<string, unknown>).getTransform = () => ({
        a: 2,
        b: 0,
        c: 0,
        d: 2,
        e: 0,
        f: 0,
      });

      expect(() => drawClanEmblem(hidpiRec.ctx, 'corrode', 32, 32, 24)).not.toThrow();
      expect(hidpiRec.getSaveDepth()).toBe(0);
      expect(hidpiRec.paints.length).toBeGreaterThan(0);
      expect(createdCanvases.length).toBe(1);
      expect(createdCanvases[0]!.maxWidth).toBeGreaterThan(0);
      expect(createdCanvases[0]!.width).toBe(0);
      expect(createdCanvases[0]!.height).toBe(0);
      expect(createdCanvases[0]!.getOffSaveDepth()).toBe(0);
      expect(getEmblemCacheStats().size).toBe(0);
      expect(scaleGetterReads).toBe(1);

      // 4b. 1x DPR scaleFactor === 1 -> skips offCtx.scale(1, 1) completely (0 additional reads on scale getter) and caches cleanly
      disposeEmblemCaches();
      scaleGetterReads = 0;
      const dpr1Rec = createMockEmblemCtx();
      expect(() => drawElementEmblem(dpr1Rec.ctx, 'metal', 32, 32, 24)).not.toThrow();
      expect(scaleGetterReads).toBe(0);
      expect(dpr1Rec.getSaveDepth()).toBe(0);
      expect(dpr1Rec.drawImageSuccesses.length).toBe(1);
      expect(dpr1Rec.paintOps.length).toBe(0);
      expect(getEmblemCacheStats().size).toBe(1);
    } finally {
      if (prevOffDesc === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffDesc);
      }
    }
  });

  it('[d1c1deba P2-2] guards hostile throwing options getters (color, lineWidth, monochrome, bypassCache) and prevents TOCTOU multi-read NaN bypass on options.lineWidth & options.color', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');

    const callAllFive = (ctx: CanvasRenderingContext2D, opts: unknown): void => {
      const typedOpts = opts as Parameters<typeof drawClanEmblem>[5];
      drawClanEmblem(ctx, 'echo', 32, 32, 24, typedOpts);
      drawElementEmblem(ctx, 'metal', 32, 32, 24, typedOpts);
      drawRoomMarker(ctx, 'sanctuary', 32, 32, 24, typedOpts);
      drawStatusGlyph(ctx, 'ally', 32, 32, 24, typedOpts);
      drawRelicCategoryEmblem(ctx, 'combat', 32, 32, 24, typedOpts);
    };

    // 1. Individual throwing getters on color, lineWidth, monochrome, bypassCache + all-throwing options object
    const optionKeys = ['color', 'lineWidth', 'monochrome', 'bypassCache'] as const;
    for (const key of optionKeys) {
      const rec = createEmblemAlphaRecorder();
      const hostileOpts: Record<string, unknown> = { bypassCache: true };
      Object.defineProperty(hostileOpts, key, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`hostile options.${key} getter threw`);
        },
      });
      expect(() => callAllFive(rec.ctx, hostileOpts), `throwing options.${key}`).not.toThrow();
      expect(rec.getSaveDepth(), `options.${key}: saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `options.${key}: nonFiniteArgs`).toEqual([]);
      expect(rec.paints.length, `options.${key}: fell back to default render`).toBeGreaterThan(0);
    }

    const allThrowingOpts = new Proxy(
      {},
      {
        get() {
          throw new Error('hostile options Proxy getter threw');
        },
      },
    );
    const proxyRec = createEmblemAlphaRecorder();
    expect(() => callAllFive(proxyRec.ctx, allThrowingOpts)).not.toThrow();
    expect(proxyRec.getSaveDepth()).toBe(0);
    expect(proxyRec.nonFiniteArgs).toEqual([]);
    expect(proxyRec.paints.length).toBeGreaterThan(0);

    // 2. TOCTOU non-idempotent options.lineWidth getter (returns 2 on 1st read, NaN on 2nd+ read):
    //    MUST read lineWidth at most ONCE per draw call, emit 0 nonFiniteArgs, and apply finite lineWidth === 2.
    const entryPoints: ReadonlyArray<{
      readonly label: string;
      readonly draw: (ctx: CanvasRenderingContext2D, opts: Parameters<typeof drawClanEmblem>[5]) => void;
    }> = [
      { label: 'drawClanEmblem', draw: (ctx, opts) => drawClanEmblem(ctx, 'echo', 32, 32, 24, opts) },
      { label: 'drawElementEmblem', draw: (ctx, opts) => drawElementEmblem(ctx, 'metal', 32, 32, 24, opts) },
      { label: 'drawRoomMarker', draw: (ctx, opts) => drawRoomMarker(ctx, 'sanctuary', 32, 32, 24, opts) },
      { label: 'drawStatusGlyph', draw: (ctx, opts) => drawStatusGlyph(ctx, 'ally', 32, 32, 24, opts) },
      {
        label: 'drawRelicCategoryEmblem',
        draw: (ctx, opts) => drawRelicCategoryEmblem(ctx, 'combat', 32, 32, 24, opts),
      },
    ];

    for (const ep of entryPoints) {
      const rec = createEmblemAlphaRecorder();
      const recordedLineWidths: number[] = [];
      const origDesc = Object.getOwnPropertyDescriptor(rec.ctx as unknown as object, 'lineWidth')!;
      Object.defineProperty(rec.ctx as unknown as object, 'lineWidth', {
        configurable: true,
        enumerable: true,
        get: origDesc.get,
        set(v: number) {
          recordedLineWidths.push(v);
          origDesc.set!.call(this, v);
        },
      });

      let lwReads = 0;
      const toctouLwOpts = {
        bypassCache: true,
        get lineWidth(): number {
          lwReads += 1;
          return lwReads === 1 ? 2 : Number.NaN;
        },
      };

      expect(() => ep.draw(rec.ctx, toctouLwOpts), `${ep.label}: TOCTOU lineWidth`).not.toThrow();
      expect(lwReads, `${ep.label}: options.lineWidth read at most once`).toBe(1);
      expect(rec.getSaveDepth(), `${ep.label}: saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `${ep.label}: 0 nonFiniteArgs`).toEqual([]);
      expect(recordedLineWidths, `${ep.label}: applied finite lineWidth === 2`).toContain(2);
      for (const writtenLw of recordedLineWidths) {
        expect(Number.isFinite(writtenLw), `${ep.label}: every written lineWidth is finite`).toBe(true);
      }
      expect(rec.paints.length, `${ep.label}: rendered paints`).toBeGreaterThan(0);

      // Also verify TOCTOU non-idempotent options.color getter (returns '#D4A857' on 1st read, undefined on 2nd+)
      rec.reset();
      let colorReads = 0;
      const toctouColorOpts = {
        bypassCache: true,
        get color(): string | undefined {
          colorReads += 1;
          return colorReads === 1 ? '#D4A857' : undefined;
        },
      };
      expect(() => ep.draw(rec.ctx, toctouColorOpts as Parameters<typeof drawClanEmblem>[5]), `${ep.label}: TOCTOU color`).not.toThrow();
      expect(colorReads, `${ep.label}: options.color read at most once`).toBe(1);
      expect(rec.getSaveDepth(), `${ep.label}: TOCTOU color saveDepth`).toBe(0);
      expect(rec.paints.length, `${ep.label}: TOCTOU color paints`).toBeGreaterThan(0);
      expect(rec.paints[0]!.style, `${ep.label}: TOCTOU color applied`).toBe('#D4A857');
    }

    expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    expect(mapSetSpy).toHaveBeenCalledTimes(0);
  });
});
