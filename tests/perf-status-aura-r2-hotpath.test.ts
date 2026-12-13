import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const withAlphaProbe = vi.hoisted(() => ({
  calls: 0,
}));

vi.mock('../src/render/palette', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/palette')>();
  return {
    ...actual,
    withAlpha: (hex: string, alpha: number): string => {
      withAlphaProbe.calls += 1;
      return actual.withAlpha(hex, alpha);
    },
  };
});

import { findForbiddenTerm } from '../src/data/index';
import { hexToRgb, PALETTE } from '../src/render/palette';
import {
  drawUnitStatusAuras,
  hasVisibleStatusAura,
  type StatusAuraLayer,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import type { StatusEffectView, UnitClanTelemetryView } from '../src/ui/viewModel';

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

function makeInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  const isFront = overrides.isFront ?? true;
  const size = overrides.size ?? (isFront ? 128 : 86);
  const x = overrides.x ?? 420;
  const y = overrides.y ?? 320;
  return {
    x,
    y,
    plinthX: overrides.plinthX ?? x,
    plinthY: overrides.plinthY ?? y + size * 0.37,
    size,
    isFront,
    shield: overrides.shield ?? 0,
    maxHp: overrides.maxHp ?? 100,
    weakness: overrides.weakness ?? 0,
    statuses: overrides.statuses,
    clanTelemetry: overrides.clanTelemetry,
    animTimeSec: overrides.animTimeSec ?? 0.45,
    reducedMotion: overrides.reducedMotion ?? false,
    reducedStimulus: overrides.reducedStimulus ?? false,
    layer: overrides.layer ?? 'all',
  };
}

function makeAllEightInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  return makeInput({
    shield: 40,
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
    ...overrides,
  });
}

interface InstrumentedMetrics {
  saveCalls: number;
  restoreCalls: number;
  setLineDashCalls: number;
  setLineDashPropReads: number;
  ellipsePropReads: number;
  quadToPropReads: number;
  globalAlphaReads: number;
  globalAlphaWrites: number;
  lineDashOffsetWrites: number;
  lineCapWrites: number;
  lineJoinWrites: number;
  lineWidthWrites: number;
  fillStyleWrites: number;
  strokeStyleWrites: number;
  totalPropertyOps: number;
  paintCalls: number;
}

interface InstrumentedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly metrics: InstrumentedMetrics;
  readonly nonFinite: string[];
  readonly lastDash: () => readonly number[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
  readonly styles: string[];
  resetMetrics(): void;
}

function createInstrumentedCanvas(options?: {
  readonly omitSetLineDash?: boolean;
  readonly omitEllipse?: boolean;
  readonly omitQuadTo?: boolean;
  readonly initialGlobalAlpha?: number;
  readonly initialDashOffset?: number;
  readonly throwOnPaintIndex?: number;
}): InstrumentedCanvas {
  const metrics: InstrumentedMetrics = {
    saveCalls: 0,
    restoreCalls: 0,
    setLineDashCalls: 0,
    setLineDashPropReads: 0,
    ellipsePropReads: 0,
    quadToPropReads: 0,
    globalAlphaReads: 0,
    globalAlphaWrites: 0,
    lineDashOffsetWrites: 0,
    lineCapWrites: 0,
    lineJoinWrites: 0,
    lineWidthWrites: 0,
    fillStyleWrites: 0,
    strokeStyleWrites: 0,
    totalPropertyOps: 0,
    paintCalls: 0,
  };
  const nonFinite: string[] = [];
  const styles: string[] = [];

  let fillStyle = PALETTE.inkDeep as string;
  let strokeStyle = PALETTE.inkDeep as string;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = options?.initialGlobalAlpha ?? 1;
  let lineDash: number[] = [];
  let lineDashOffset = options?.initialDashOffset ?? 0;

  let depth = 0;
  let minDepth = 0;

  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    globalAlpha: number;
    lineDash: number[];
    lineDashOffset: number;
  }> = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFinite.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const setLineDashFn = (segments: number[]): void => {
    checkFinite('setLineDash', segments);
    metrics.setLineDashCalls += 1;
    metrics.totalPropertyOps += 1;
    lineDash = segments.slice();
  };

  const ellipseFn = (
    x: number,
    y: number,
    rx: number,
    ry: number,
    rot: number,
    start: number,
    end: number,
  ): void => {
    checkFinite('ellipse', [x, y, rx, ry, rot, start, end]);
  };

  const quadToFn = (cpx: number, cpy: number, x: number, y: number): void => {
    checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
  };

  const maybeThrowOnPaint = (): void => {
    metrics.paintCalls += 1;
    if (
      options?.throwOnPaintIndex !== undefined &&
      metrics.paintCalls === options.throwOnPaintIndex
    ) {
      throw new Error(`Injected mid-draw failure at paint #${metrics.paintCalls}`);
    }
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      metrics.totalPropertyOps += 1;
      return fillStyle;
    },
    set fillStyle(v: string) {
      metrics.fillStyleWrites += 1;
      metrics.totalPropertyOps += 1;
      fillStyle = v;
    },
    get strokeStyle(): string {
      metrics.totalPropertyOps += 1;
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      metrics.strokeStyleWrites += 1;
      metrics.totalPropertyOps += 1;
      strokeStyle = v;
    },
    get lineWidth(): number {
      metrics.totalPropertyOps += 1;
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      metrics.lineWidthWrites += 1;
      metrics.totalPropertyOps += 1;
      lineWidth = v;
    },
    get lineCap(): string {
      metrics.totalPropertyOps += 1;
      return lineCap;
    },
    set lineCap(v: string) {
      metrics.lineCapWrites += 1;
      metrics.totalPropertyOps += 1;
      lineCap = v;
    },
    get lineJoin(): string {
      metrics.totalPropertyOps += 1;
      return lineJoin;
    },
    set lineJoin(v: string) {
      metrics.lineJoinWrites += 1;
      metrics.totalPropertyOps += 1;
      lineJoin = v;
    },
    get miterLimit(): number {
      metrics.totalPropertyOps += 1;
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      metrics.totalPropertyOps += 1;
      miterLimit = v;
    },
    get globalAlpha(): number {
      metrics.globalAlphaReads += 1;
      metrics.totalPropertyOps += 1;
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      metrics.globalAlphaWrites += 1;
      metrics.totalPropertyOps += 1;
      globalAlpha = v;
    },
    get lineDashOffset(): number {
      metrics.totalPropertyOps += 1;
      return lineDashOffset;
    },
    set lineDashOffset(v: number) {
      checkFinite('lineDashOffset', [v]);
      metrics.lineDashOffsetWrites += 1;
      metrics.totalPropertyOps += 1;
      lineDashOffset = v;
    },
    save(): void {
      metrics.saveCalls += 1;
      depth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        globalAlpha,
        lineDash: lineDash.slice(),
        lineDashOffset,
      });
    },
    restore(): void {
      metrics.restoreCalls += 1;
      depth -= 1;
      if (depth < minDepth) {
        minDepth = depth;
      }
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        globalAlpha = prev.globalAlpha;
        lineDash = prev.lineDash;
        lineDashOffset = prev.lineDashOffset;
      }
    },
    beginPath(): void {},
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
    },
    arc(x: number, y: number, r: number, start: number, end: number): void {
      checkFinite('arc', [x, y, r, start, end]);
    },
    fill(): void {
      styles.push(fillStyle);
      maybeThrowOnPaint();
    },
    stroke(): void {
      styles.push(strokeStyle);
      maybeThrowOnPaint();
    },
  };

  Object.defineProperty(ctxObj, 'setLineDash', {
    configurable: true,
    enumerable: true,
    get() {
      metrics.setLineDashPropReads += 1;
      return options?.omitSetLineDash ? undefined : setLineDashFn;
    },
  });
  Object.defineProperty(ctxObj, 'ellipse', {
    configurable: true,
    enumerable: true,
    get() {
      metrics.ellipsePropReads += 1;
      return options?.omitEllipse ? undefined : ellipseFn;
    },
  });
  Object.defineProperty(ctxObj, 'quadraticCurveTo', {
    configurable: true,
    enumerable: true,
    get() {
      metrics.quadToPropReads += 1;
      return options?.omitQuadTo ? undefined : quadToFn;
    },
  });

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    metrics,
    nonFinite,
    lastDash: () => lineDash.slice(),
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
    styles,
    resetMetrics(): void {
      metrics.saveCalls = 0;
      metrics.restoreCalls = 0;
      metrics.setLineDashCalls = 0;
      metrics.setLineDashPropReads = 0;
      metrics.ellipsePropReads = 0;
      metrics.quadToPropReads = 0;
      metrics.globalAlphaReads = 0;
      metrics.globalAlphaWrites = 0;
      metrics.lineDashOffsetWrites = 0;
      metrics.lineCapWrites = 0;
      metrics.lineJoinWrites = 0;
      metrics.lineWidthWrites = 0;
      metrics.fillStyleWrites = 0;
      metrics.strokeStyleWrites = 0;
      metrics.totalPropertyOps = 0;
      metrics.paintCalls = 0;
      styles.length = 0;
    },
  };
}

function buildSixUnitBattlePasses(
  animTimeSec: number,
  motion: { readonly reducedMotion: boolean; readonly reducedStimulus: boolean },
): readonly UnitStatusAuraInput[] {
  const units: readonly UnitStatusAuraInput[] = [
    makeInput({
      x: 340,
      y: 350,
      isFront: true,
      size: 128,
      shield: 36,
      maxHp: 120,
      clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 8, sealStacks: 3, sealSlow: 1 },
      animTimeSec,
      ...motion,
    }),
    makeInput({
      x: 220,
      y: 280,
      isFront: false,
      size: 86,
      weakness: 3,
      clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 3, emberBonusPct: 24 },
      statuses: [makeStatus('vulnerable', 2)],
      animTimeSec,
      ...motion,
    }),
    makeInput({
      x: 190,
      y: 390,
      isFront: false,
      size: 86,
      clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 3, pendingEcho: 10 },
      statuses: [makeStatus('charge_lock', 1)],
      animTimeSec,
      ...motion,
    }),
    makeAllEightInput({ x: 680, y: 350, isFront: true, size: 128, animTimeSec, ...motion }),
    makeInput({
      x: 800,
      y: 280,
      isFront: false,
      size: 86,
      weakness: 4,
      clanTelemetry: {
        ...ZERO_TELEMETRY,
        corrodeStacks: 3,
        sealStacks: 4,
        sealSlow: 2,
        echoStacks: 2,
        pendingEcho: 8,
        emberStacks: 3,
        emberBonusPct: 24,
      },
      statuses: [makeStatus('vulnerable', 2)],
      animTimeSec,
      ...motion,
    }),
    makeInput({
      x: 820,
      y: 390,
      isFront: false,
      size: 86,
      weakness: 5,
      statuses: [makeStatus('vulnerable', 2), makeStatus('charge_lock', 1)],
      animTimeSec,
      ...motion,
    }),
  ];

  const passes: UnitStatusAuraInput[] = [];
  for (const u of units) {
    passes.push({ ...u, layer: 'underlay' });
    passes.push({ ...u, layer: 'overlay' });
  }
  return passes;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Perf R2: StatusAura zero-withAlpha LUTs, layer fast-exit, DOM-state & trig elimination', () => {
  it('eliminates 100% of runtime withAlpha() and Map.prototype.get calls across all 8 statuses, motion modes, and 60-frame animated battle sweeps', () => {
    const rec = createInstrumentedCanvas();
    const mapGetSpy = vi.spyOn(Map.prototype, 'get');

    // Every individual status + dense + all-8 across normal, reducedStimulus, and reducedMotion
    const scenarios: readonly UnitStatusAuraInput[] = [
      makeInput({ shield: 15, maxHp: 100, animTimeSec: 0.31 }),
      makeInput({ shield: 60, maxHp: 100, animTimeSec: 0.77, reducedMotion: true }),
      makeInput({ clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 5 }, animTimeSec: 0.41 }),
      makeInput({ clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 5 }, animTimeSec: 0.41, reducedStimulus: true }),
      makeInput({ clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 4, emberBonusPct: 36 }, animTimeSec: 0.59 }),
      makeInput({ clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 4, emberBonusPct: 36 }, animTimeSec: 0.59, reducedMotion: true }),
      makeInput({ clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 5, sealSlow: 2 }, animTimeSec: 0.83 }),
      makeInput({ clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 3, pendingEcho: 14 }, animTimeSec: 0.91 }),
      makeInput({ weakness: 5, animTimeSec: 0.23 }),
      makeInput({ statuses: [makeStatus('vulnerable', 2)], animTimeSec: 0.67 }),
      makeInput({ statuses: [makeStatus('charge_lock', 1)], animTimeSec: 0.19 }),
      makeAllEightInput({ animTimeSec: 0.52, reducedMotion: false, reducedStimulus: false }),
      makeAllEightInput({ animTimeSec: 0.52, reducedMotion: false, reducedStimulus: true }),
      makeAllEightInput({ animTimeSec: 0.52, reducedMotion: true, reducedStimulus: false }),
    ];

    withAlphaProbe.calls = 0;
    mapGetSpy.mockClear();

    for (const sc of scenarios) {
      drawUnitStatusAuras(rec.ctx, sc);
    }

    // 60-frame sustained animated 6-unit dual-pass battle sweep
    for (let f = 0; f < 60; f += 1) {
      const passes = buildSixUnitBattlePasses(f * (1 / 60), {
        reducedMotion: false,
        reducedStimulus: false,
      });
      for (const pass of passes) {
        drawUnitStatusAuras(rec.ctx, pass);
      }
    }

    expect(withAlphaProbe.calls).toBe(0);
    expect(mapGetSpy.mock.calls.length).toBe(0);
    expect(rec.nonFinite).toEqual([]);
    expect(rec.saveDepth()).toBe(0);
    expect(rec.metrics.saveCalls).toBe(rec.metrics.restoreCalls);
  });

  it('short-circuits single-layer units before ctx.save() with 0 ctx calls/property writes and skips irrelevant overlay field reads on underlay', () => {
    const overlayOnlyCases: readonly { readonly label: string; readonly input: UnitStatusAuraInput }[] = [
      { label: 'shield-only', input: makeInput({ shield: 40, layer: 'underlay' }) },
      { label: 'weakness-only', input: makeInput({ weakness: 3, layer: 'underlay' }) },
      {
        label: 'echo-only',
        input: makeInput({
          clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 10 },
          layer: 'underlay',
        }),
      },
      {
        label: 'seal-tablets-no-slow',
        input: makeInput({
          clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 4, sealSlow: 0 },
          layer: 'underlay',
        }),
      },
      {
        label: 'vulnerable-only',
        input: makeInput({ statuses: [makeStatus('vulnerable', 2)], layer: 'underlay' }),
      },
      {
        label: 'charge-lock-only',
        input: makeInput({ statuses: [makeStatus('charge_lock', 1)], layer: 'underlay' }),
      },
    ];

    for (const c of overlayOnlyCases) {
      const rec = createInstrumentedCanvas();
      drawUnitStatusAuras(rec.ctx, c.input);
      expect(rec.metrics.saveCalls, `${c.label}: 0 save()`).toBe(0);
      expect(rec.metrics.restoreCalls, `${c.label}: 0 restore()`).toBe(0);
      expect(rec.metrics.setLineDashCalls, `${c.label}: 0 setLineDash()`).toBe(0);
      expect(rec.metrics.totalPropertyOps, `${c.label}: 0 property reads/writes`).toBe(0);
      expect(rec.metrics.paintCalls, `${c.label}: 0 paints`).toBe(0);
    }

    // Underlay-only unit (sealSlow > 0, zero overlay statuses) emits 0 ctx ops on layer="overlay"
    const overlayRec = createInstrumentedCanvas();
    drawUnitStatusAuras(
      overlayRec.ctx,
      makeInput({ clanTelemetry: { ...ZERO_TELEMETRY, sealSlow: 2 }, layer: 'overlay' }),
    );
    expect(overlayRec.metrics.saveCalls).toBe(0);
    expect(overlayRec.metrics.restoreCalls).toBe(0);
    expect(overlayRec.metrics.setLineDashCalls).toBe(0);
    expect(overlayRec.metrics.totalPropertyOps).toBe(0);
    expect(overlayRec.metrics.paintCalls).toBe(0);

    // Underlay-only fast-path skips reading overlay-only shield/weakness/sealStacks/echoStacks getters
    let overlayFieldReads = 0;
    const shieldOnlyUnderlayInput: UnitStatusAuraInput = {
      x: 420,
      y: 320,
      plinthX: 420,
      plinthY: 367,
      size: 128,
      isFront: true,
      get shield(): number {
        overlayFieldReads += 1;
        return 45;
      },
      maxHp: 100,
      get weakness(): number {
        overlayFieldReads += 1;
        return 2;
      },
      animTimeSec: 0.5,
      reducedMotion: false,
      layer: 'underlay',
    };
    const fastRec = createInstrumentedCanvas();
    drawUnitStatusAuras(fastRec.ctx, shieldOnlyUnderlayInput);
    expect(fastRec.metrics.saveCalls).toBe(0);
    expect(overlayFieldReads).toBe(0);
  });

  it('slashes redundant Canvas2D DOM feature probes, state writes, and trig calls on hot draw paths', () => {
    // 1. All-8 unit: verify DOM getter/setter budgets drop sharply vs unoptimized baseline
    const rec = createInstrumentedCanvas({ initialGlobalAlpha: 1, initialDashOffset: 0 });
    drawUnitStatusAuras(rec.ctx, makeAllEightInput({ animTimeSec: 0.45, layer: 'all' }));

    // globalAlpha read ONCE (baseline was 7 reads across drawUnitStatusAuras + drawVulnerableBreachMarks)
    expect(rec.metrics.globalAlphaReads).toBe(1);
    expect(rec.metrics.globalAlphaWrites).toBe(0);
    // lineDashOffset already 0 -> 0 redundant writes (baseline was 1 write per call)
    expect(rec.metrics.lineDashOffsetWrites).toBe(0);
    // lineCap + lineJoin writes <= 7 (baseline was 20 writes per all-8 unit!)
    expect(rec.metrics.lineCapWrites + rec.metrics.lineJoinWrites).toBeLessThanOrEqual(7);
    // Feature probes checked at most ONCE each before actual invocations:
    // ellipse: 1 probe + 9 calls = 10 reads (baseline had 18 reads!)
    expect(rec.metrics.ellipsePropReads).toBeLessThanOrEqual(10);
    // quadraticCurveTo: 1 probe + 2*4 (drops) + 2*5 (flames) = 19 reads (baseline had 36 reads!)
    expect(rec.metrics.quadToPropReads).toBeLessThanOrEqual(19);
    // setLineDash: 1 probe + 10 calls = 11 reads (baseline had 20 reads — 1 probe per call!)
    expect(rec.metrics.setLineDashCalls).toBe(10);
    expect(rec.metrics.setLineDashPropReads).toBe(rec.metrics.setLineDashCalls + 1);

    // 2. Stale non-zero caller lineDashOffset IS still reset to 0!
    const staleRec = createInstrumentedCanvas({ initialDashOffset: 12 });
    drawUnitStatusAuras(staleRec.ctx, makeInput({ shield: 30, layer: 'overlay' }));
    expect(staleRec.metrics.lineDashOffsetWrites).toBe(1);

    // 3. Calm-motion weakness-5 + echo(pendingEcho) triggers ZERO Math.cos / Math.sin calls
    //    (baseline called Math.cos 6 times and Math.sin 6 times!)
    const cosSpy = vi.spyOn(Math, 'cos');
    const sinSpy = vi.spyOn(Math, 'sin');
    const trigRec = createInstrumentedCanvas();
    drawUnitStatusAuras(
      trigRec.ctx,
      makeInput({
        weakness: 5,
        clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 3, pendingEcho: 12 },
        reducedMotion: true,
        layer: 'overlay',
      }),
    );
    expect(cosSpy).not.toHaveBeenCalled();
    expect(sinSpy).not.toHaveBeenCalled();

    // 4. Loop-invariant style/lineWidth hoisting on non-dense ember (4 tongues) & seal (5 tablets)
    const emberRec = createInstrumentedCanvas();
    drawUnitStatusAuras(
      emberRec.ctx,
      makeInput({
        clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 4, emberBonusPct: 36 },
        reducedMotion: true,
        layer: 'overlay',
      }),
    );
    // 4 flame tongues share 1 hoisted strokeStyle + 1 hoisted lineWidth; 5 calm cinders share 1 hoisted strokeStyle + 1 hoisted lineWidth
    expect(emberRec.metrics.strokeStyleWrites).toBe(2);
    expect(emberRec.metrics.lineWidthWrites).toBe(2);

    const sealRec = createInstrumentedCanvas();
    drawUnitStatusAuras(
      sealRec.ctx,
      makeInput({
        clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 5, sealSlow: 0 },
        reducedMotion: true,
        layer: 'overlay',
      }),
    );
    // 5 seal tablets share 1 hoisted fillStyle (baseline wrote fillStyle 5 times!)
    expect(sealRec.metrics.fillStyleWrites).toBe(1);
  });

  it('maintains balanced saveDepth === 0, clean dash reset on mid-draw throw, and exact LUT color locking under degenerate inputs', () => {
    // 1. Mid-draw exception in try/finally must ALWAYS restore saveDepth === 0 and clear lineDash
    const layers: readonly StatusAuraLayer[] = ['underlay', 'overlay', 'all'];
    for (const layer of layers) {
      const throwRec = createInstrumentedCanvas({ throwOnPaintIndex: 2 });
      expect(() =>
        drawUnitStatusAuras(throwRec.ctx, makeAllEightInput({ layer, animTimeSec: 0.45 })),
      ).toThrow(/Injected mid-draw failure/);
      expect(throwRec.saveDepth(), `${layer}: saveDepth restored after throw`).toBe(0);
      expect(throwRec.minSaveDepth()).toBeGreaterThanOrEqual(0);
      expect(throwRec.metrics.saveCalls).toBe(throwRec.metrics.restoreCalls);
      expect(throwRec.lastDash()).toEqual([]);
    }

    // 2. Degenerate & boundary inputs never throw, never emit non-finite values, and lock to PALETTE
    const allowedRgbs = new Set<string>(
      Object.values(PALETTE).map((hex) => {
        const { r, g, b } = hexToRgb(hex);
        return `${r},${g},${b}`;
      }),
    );
    const badCases: readonly UnitStatusAuraInput[] = [
      makeAllEightInput({ size: 0 }),
      makeAllEightInput({ size: -12 }),
      makeAllEightInput({ size: Number.NaN }),
      makeAllEightInput({ x: Number.POSITIVE_INFINITY }),
      makeAllEightInput({ y: Number.NEGATIVE_INFINITY }),
      makeAllEightInput({ plinthX: Number.NaN, plinthY: Number.POSITIVE_INFINITY }),
      makeAllEightInput({ animTimeSec: Number.NaN, maxHp: Number.NaN }),
      makeAllEightInput({ animTimeSec: 1e308 }),
      makeInput({
        shield: 0,
        weakness: 0,
        clanTelemetry: null as unknown as UnitClanTelemetryView,
        statuses: null as unknown as readonly StatusEffectView[],
      }),
      makeInput({
        shield: 12.345,
        maxHp: 45,
        animTimeSec: 0.1455,
        layer: 'all',
      }),
    ];

    for (const omitMethods of [false, true]) {
      for (const c of badCases) {
        const rec = createInstrumentedCanvas({
          omitEllipse: omitMethods,
          omitSetLineDash: omitMethods,
          omitQuadTo: omitMethods,
          initialGlobalAlpha: Number.NaN,
        });
        expect(() => drawUnitStatusAuras(rec.ctx, c)).not.toThrow();
        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
        for (const s of rec.styles) {
          const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(s);
          if (m !== null) {
            expect(allowedRgbs.has(`${m[1]},${m[2]},${m[3]}`)).toBe(true);
          } else {
            const { r, g, b } = hexToRgb(s);
            expect(allowedRgbs.has(`${r},${g},${b}`)).toBe(true);
          }
        }
      }
    }

    // 3. hasVisibleStatusAura boundary parity
    expect(hasVisibleStatusAura({ shield: 0, weakness: 0 })).toBe(false);
    expect(hasVisibleStatusAura({ shield: Number.POSITIVE_INFINITY, weakness: Number.NaN })).toBe(false);
    expect(hasVisibleStatusAura({ shield: 0.1, weakness: 0 })).toBe(true);

    // 4. [Audit-M1] Throwing ctx.setLineDash must STILL execute ctx.restore() across underlay/overlay/all (saveDepth === 0)
    for (const layer of ['underlay', 'overlay', 'all'] as const) {
      const rec = createInstrumentedCanvas();
      Object.defineProperty(rec.ctx, 'setLineDash', {
        value: () => {
          throw new Error('injected setLineDash failure');
        },
        configurable: true,
      });
      const input = makeInput({
        layer,
        shield: 30,
        weakness: 2,
        clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 2, corrodeStacks: 2, sealSlow: 1 },
      });
      expect(() => drawUnitStatusAuras(rec.ctx, input)).toThrow('injected setLineDash failure');
      expect(rec.saveDepth(), `[M1] ${layer}: saveDepth must return to 0 on throwing setLineDash`).toBe(0);
      expect(rec.metrics.saveCalls, `[M1] ${layer}: saveCalls === restoreCalls`).toBe(
        rec.metrics.restoreCalls,
      );
    }

    // 5. [Audit-M1 hygiene] Non-number size ('128' / true) must be rejected without drawing
    for (const badSize of ['128', true] as unknown as readonly number[]) {
      const rec = createInstrumentedCanvas();
      drawUnitStatusAuras(
        rec.ctx,
        makeInput({
          size: badSize,
          shield: 40,
          clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 2 },
        }),
      );
      expect(rec.metrics.saveCalls, `[M1] non-number size=${String(badSize)} must early-exit`).toBe(0);
    }
  });

  it('enforces strict static redlines and zero withAlpha() calls inside the entire draw region of src/render/statusAura.ts', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/statusAura.ts'), 'utf8');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toContain('@ts-ignore');
    expect(src).not.toContain('@ts-expect-error');
    expect(src).not.toContain('eslint-disable');
    expect(src).not.toContain('Math.random');
    expect(src).not.toContain('shadowBlur');
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
    expect(src).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
    expect(src).not.toMatch(/rgba?\(\s*(?:255\s*,\s*255\s*,\s*255|0\s*,\s*0\s*,\s*0)\b/i);
    expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);

    // Zero runtime withAlpha() calls anywhere in the draw helpers or drawUnitStatusAuras
    const drawRegionStart = src.indexOf('function drawEmberPlinthHalo(');
    expect(drawRegionStart).toBeGreaterThan(0);
    const drawRegion = src.slice(drawRegionStart);
    expect(drawRegion).not.toContain('withAlpha(');
  });
});
