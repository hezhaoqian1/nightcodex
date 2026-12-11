import crypto from 'node:crypto';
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
import { PALETTE } from '../src/render/palette';
import {
  drawUnitStatusAuras,
  type StatusAuraLayer,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import type { StatusEffectView, UnitClanTelemetryView } from '../src/ui/viewModel';

// =============================================================================
// Bit-Exact Canvas2D Command & Style Stream Recorder
// =============================================================================

interface BitExactRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly stream: string[];
  readonly dashArrays: number[][];
  readonly nonFinite: string[];
  saveCount: number;
  restoreCount: number;
  getSaveDepth(): number;
  getMinSaveDepth(): number;
  digest(): string;
}

function fmtExact(n: number): string {
  if (!Number.isFinite(n)) {
    return String(n);
  }
  return Object.is(n, -0) ? '0' : String(n);
}

function createBitExactRecorder(options?: {
  readonly omitEllipse?: boolean;
  readonly omitSetLineDash?: boolean;
  readonly omitQuadraticCurveTo?: boolean;
}): BitExactRecorder {
  const stream: string[] = [];
  const dashArrays: number[][] = [];
  const nonFinite: string[] = [];

  let fillStyle = PALETTE.inkDeep as string;
  let strokeStyle = PALETTE.inkDeep as string;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let lineDash: number[] = [];
  let lineDashOffset = 0;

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

  const recorder: BitExactRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    stream,
    dashArrays,
    nonFinite,
    saveCount: 0,
    restoreCount: 0,
    getSaveDepth: () => depth,
    getMinSaveDepth: () => minDepth,
    digest: () => crypto.createHash('sha256').update(stream.join('\n')).digest('hex'),
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap(): string {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin(): string {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      miterLimit = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      globalAlpha = v;
    },
    get lineDashOffset(): number {
      return lineDashOffset;
    },
    set lineDashOffset(v: number) {
      checkFinite('lineDashOffset', [v]);
      lineDashOffset = v;
    },
    save(): void {
      recorder.saveCount += 1;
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
      stream.push('save');
    },
    restore(): void {
      recorder.restoreCount += 1;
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
      stream.push('restore');
    },
    beginPath(): void {
      stream.push('beginPath');
    },
    closePath(): void {
      stream.push('closePath');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      stream.push(`M ${fmtExact(x)} ${fmtExact(y)}`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      stream.push(`L ${fmtExact(x)} ${fmtExact(y)}`);
    },
    arc(x: number, y: number, r: number, start: number, end: number): void {
      checkFinite('arc', [x, y, r, start, end]);
      stream.push(`A ${fmtExact(x)} ${fmtExact(y)} ${fmtExact(r)} ${fmtExact(start)} ${fmtExact(end)}`);
    },
    fill(): void {
      stream.push(`FILL style=${fillStyle} ga=${fmtExact(globalAlpha)}`);
    },
    stroke(): void {
      stream.push(
        `STROKE style=${strokeStyle} lw=${fmtExact(lineWidth)} cap=${lineCap} join=${lineJoin} ml=${fmtExact(miterLimit)} ga=${fmtExact(globalAlpha)} dash=[${lineDash.join(',')}] off=${fmtExact(lineDashOffset)}`,
      );
    },
  };

  if (!options?.omitEllipse) {
    ctxObj.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number,
    ): void => {
      checkFinite('ellipse', [x, y, rx, ry, rot, start, end]);
      stream.push(
        `E ${fmtExact(x)} ${fmtExact(y)} ${fmtExact(rx)} ${fmtExact(ry)} ${fmtExact(rot)} ${fmtExact(start)} ${fmtExact(end)}`,
      );
    };
  }

  if (!options?.omitSetLineDash) {
    ctxObj.setLineDash = (segments: number[]): void => {
      checkFinite('setLineDash', segments);
      dashArrays.push(segments);
      lineDash = segments.slice();
      stream.push(`DASH [${segments.join(',')}]`);
    };
    ctxObj.getLineDash = (): number[] => lineDash.slice();
  }

  if (!options?.omitQuadraticCurveTo) {
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number): void => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      stream.push(`Q ${fmtExact(cpx)} ${fmtExact(cpy)} ${fmtExact(x)} ${fmtExact(y)}`);
    };
  }

  (recorder as { ctx: CanvasRenderingContext2D }).ctx =
    ctxObj as unknown as CanvasRenderingContext2D;
  return recorder;
}

// =============================================================================
// Test Fixtures covering all 8 statuses, density tiers, rows, motion, layers
// =============================================================================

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

function makeVeryDenseSixInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  return makeInput({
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
    ...overrides,
  });
}

function buildComprehensiveParityCorpus(): readonly UnitStatusAuraInput[] {
  const cases: UnitStatusAuraInput[] = [];

  const statusArchetypes: readonly Partial<UnitStatusAuraInput>[] = [
    // Individual 8 statuses + boundary stack variants
    { shield: 12, maxHp: 100 },
    { shield: 45, maxHp: 100 },
    { clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 1 } },
    { clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 5 } },
    { clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 2, emberBonusPct: 12 } },
    { clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 4, emberBonusPct: 36 } },
    { clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 3, sealSlow: 0 } },
    { clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 5, sealSlow: 2 } },
    { clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 1, pendingEcho: 0 } },
    { clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 0 } },
    { clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 3, pendingEcho: 10 } },
    { weakness: 1 },
    { weakness: 2 },
    { weakness: 3 },
    { weakness: 4 },
    { weakness: 5 },
    { statuses: [makeStatus('vulnerable', 1)] },
    { statuses: [makeStatus('vulnerable', 2)] },
    { statuses: [makeStatus('charge_lock', 1)] },
    // Dense 3-status combinations
    {
      shield: 36,
      maxHp: 100,
      clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 3, emberBonusPct: 24 },
      statuses: [makeStatus('charge_lock', 1)],
    },
    {
      clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 4, emberStacks: 3 },
      statuses: [makeStatus('vulnerable', 2)],
    },
    {
      weakness: 3,
      clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 3, pendingEcho: 10, sealStacks: 4, sealSlow: 0 },
    },
    {
      weakness: 5,
      clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 4, sealSlow: 2 },
      statuses: [makeStatus('vulnerable', 1)],
    },
    // VeryDense 6-status
    {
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
    },
    // All-8 status overload
    {
      shield: 40,
      maxHp: 100,
      weakness: 3,
      clanTelemetry: {
        ...ZERO_TELEMETRY,
        corrodeStacks: 3,
        sealStacks: 4,
        sealSlow: 2,
        echoStacks: 2,
        pendingEcho: 12,
        emberStacks: 3,
        emberBonusPct: 24,
      },
      statuses: [makeStatus('vulnerable', 2), makeStatus('charge_lock', 1)],
    },
  ];

  const rows: readonly { isFront: boolean; size: number }[] = [
    { isFront: true, size: 128 },
    { isFront: false, size: 86 },
  ];
  const motionModes: readonly { reducedMotion: boolean; reducedStimulus: boolean }[] = [
    { reducedMotion: false, reducedStimulus: false },
    { reducedMotion: false, reducedStimulus: true },
    { reducedMotion: true, reducedStimulus: false },
  ];
  const layers: readonly StatusAuraLayer[] = ['underlay', 'overlay', 'all'];
  const times: readonly number[] = [0.25, 1.37];

  for (let a = 0; a < statusArchetypes.length; a += 1) {
    const archetype = statusArchetypes[a]!;
    for (const row of rows) {
      for (const motion of motionModes) {
        const animTimeSec = times[(a + (row.isFront ? 0 : 1)) % times.length]!;
        for (const layer of layers) {
          cases.push(
            makeInput({
              ...archetype,
              isFront: row.isFront,
              size: row.size,
              reducedMotion: motion.reducedMotion,
              reducedStimulus: motion.reducedStimulus,
              layer,
              animTimeSec,
            }),
          );
        }
      }
    }
  }

  return cases;
}

function buildSixUnitBattleFrame(
  animTimeSec: number,
  motion: { readonly reducedMotion: boolean; readonly reducedStimulus: boolean },
): readonly UnitStatusAuraInput[] {
  const unitSpecs: readonly UnitStatusAuraInput[] = [
    // Ally front: dense 3-status (shield + echo + seal)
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
    // Ally back-1: dense 3-status (ember + weakness + vulnerable)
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
    // Ally back-2: 2-status (echo + charge_lock)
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
    // Foe front boss: all-8 status load
    makeAllEightInput({
      x: 680,
      y: 350,
      isFront: true,
      size: 128,
      animTimeSec,
      ...motion,
    }),
    // Foe back-1: veryDense 6-status
    makeVeryDenseSixInput({
      x: 800,
      y: 280,
      isFront: false,
      size: 86,
      animTimeSec,
      ...motion,
    }),
    // Foe back-2: dense 3-status (weakness + vulnerable + charge_lock)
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

  // ExploreScene draws dual-pass underlay + overlay per status-bearing unit
  const passes: UnitStatusAuraInput[] = [];
  for (const unit of unitSpecs) {
    passes.push({ ...unit, layer: 'underlay' });
    passes.push({ ...unit, layer: 'overlay' });
  }
  return passes;
}

// Golden SHA-256 digests captured on unmodified src/render/statusAura.ts
const GOLDEN_CORPUS_DIGEST = 'ff5ceb56cbc4d59c9494710c974f61b42fc7a84a88139cd2f624e560adb9a0e0';
const GOLDEN_FALLBACK_DIGEST = '95c9af2cf5c57085033353125555ce80033ea592b03071723b154c93e0964004';
const GOLDEN_CORPUS_DASH_COUNT = 1176;

// Pre-optimization baseline steady-state per-frame withAlpha() call counts
const BASELINE_ALL_EIGHT_NORMAL_CALLS = 43;
const BASELINE_ALL_EIGHT_CALM_CALLS = 43;
const BASELINE_SIX_UNIT_BATTLE_NORMAL_CALLS = 137;
const BASELINE_SIX_UNIT_BATTLE_CALM_CALLS = 135;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Perf: StatusAura invariant withAlpha() hoisting (src/render/statusAura.ts)', () => {
  it('preserves 100% bit-identical Canvas2D command & style stream across all 8 statuses, density tiers, rows, motion modes, and layers', () => {
    const corpus = buildComprehensiveParityCorpus();
    expect(corpus.length).toBe(25 * 2 * 3 * 3);

    const rec = createBitExactRecorder();
    for (const input of corpus) {
      drawUnitStatusAuras(rec.ctx, input);
    }

    expect(rec.nonFinite).toEqual([]);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getMinSaveDepth()).toBeGreaterThanOrEqual(0);
    expect(rec.saveCount).toBe(rec.restoreCount);

    const digest = rec.digest();
    expect(rec.stream.length).toBe(26636);
    expect(rec.dashArrays.length).toBe(GOLDEN_CORPUS_DASH_COUNT);
    expect(digest).toBe(GOLDEN_CORPUS_DIGEST);

    // Fallback path parity (contexts omitting ellipse / setLineDash / quadraticCurveTo)
    const fbRec = createBitExactRecorder({
      omitEllipse: true,
      omitSetLineDash: true,
      omitQuadraticCurveTo: true,
    });
    drawUnitStatusAuras(fbRec.ctx, makeAllEightInput({ animTimeSec: 0.45, layer: 'all' }));
    drawUnitStatusAuras(
      fbRec.ctx,
      makeAllEightInput({ animTimeSec: 0.45, isFront: false, size: 86, reducedMotion: true }),
    );
    expect(fbRec.nonFinite).toEqual([]);
    expect(fbRec.getSaveDepth()).toBe(0);
    expect(fbRec.stream.length).toBe(960);
    expect(fbRec.digest()).toBe(GOLDEN_FALLBACK_DIGEST);
  });

  it('reduces steady-state per-frame withAlpha() and Map.prototype.get calls by >= 65% on multi-status battle rendering', () => {
    const rec = createBitExactRecorder();
    const allEightNormal = makeAllEightInput({ animTimeSec: 0.52, layer: 'all' });
    const allEightCalm = makeAllEightInput({
      animTimeSec: 0.52,
      layer: 'all',
      reducedStimulus: true,
    });
    const battleNormalPasses = buildSixUnitBattleFrame(0.73, {
      reducedMotion: false,
      reducedStimulus: false,
    });
    const battleCalmPasses = buildSixUnitBattleFrame(0.73, {
      reducedMotion: false,
      reducedStimulus: true,
    });

    // Warm up Tier-1 PALETTE_ALPHA_TABLES slots before measuring steady-state calls
    drawUnitStatusAuras(rec.ctx, allEightNormal);
    drawUnitStatusAuras(rec.ctx, allEightCalm);
    for (const p of battleNormalPasses) drawUnitStatusAuras(rec.ctx, p);
    for (const p of battleCalmPasses) drawUnitStatusAuras(rec.ctx, p);

    const mapGetSpy = vi.spyOn(Map.prototype, 'get');

    // 1. All-8 single unit (normal motion)
    withAlphaProbe.calls = 0;
    mapGetSpy.mockClear();
    drawUnitStatusAuras(rec.ctx, allEightNormal);
    const allEightNormalAlphaCalls = withAlphaProbe.calls;
    const allEightNormalMapGets = mapGetSpy.mock.calls.length;

    // 2. All-8 single unit (calmMotion / reducedStimulus)
    withAlphaProbe.calls = 0;
    mapGetSpy.mockClear();
    drawUnitStatusAuras(rec.ctx, allEightCalm);
    const allEightCalmAlphaCalls = withAlphaProbe.calls;
    const allEightCalmMapGets = mapGetSpy.mock.calls.length;

    // 3. Full 6-unit multi-status dual-pass battle frame (normal motion)
    withAlphaProbe.calls = 0;
    mapGetSpy.mockClear();
    for (const p of battleNormalPasses) {
      drawUnitStatusAuras(rec.ctx, p);
    }
    const battleNormalAlphaCalls = withAlphaProbe.calls;
    const battleNormalMapGets = mapGetSpy.mock.calls.length;

    // 4. Full 6-unit multi-status dual-pass battle frame (calmMotion)
    withAlphaProbe.calls = 0;
    mapGetSpy.mockClear();
    for (const p of battleCalmPasses) {
      drawUnitStatusAuras(rec.ctx, p);
    }
    const battleCalmAlphaCalls = withAlphaProbe.calls;
    const battleCalmMapGets = mapGetSpy.mock.calls.length;

    // 5. Pure-hoisted individual statuses (echo, weakness, vulnerable) + charge_lock
    withAlphaProbe.calls = 0;
    mapGetSpy.mockClear();
    drawUnitStatusAuras(
      rec.ctx,
      makeInput({ clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 3, pendingEcho: 10 } }),
    );
    drawUnitStatusAuras(rec.ctx, makeInput({ weakness: 5 }));
    drawUnitStatusAuras(rec.ctx, makeInput({ statuses: [makeStatus('vulnerable', 2)] }));
    const pureHoistedAlphaCalls = withAlphaProbe.calls;
    const pureHoistedMapGets = mapGetSpy.mock.calls.length;

    withAlphaProbe.calls = 0;
    mapGetSpy.mockClear();
    drawUnitStatusAuras(rec.ctx, makeInput({ statuses: [makeStatus('charge_lock', 1)] }));
    const chargeLockAlphaCalls = withAlphaProbe.calls;

    const allEightNormalDropPct =
      ((BASELINE_ALL_EIGHT_NORMAL_CALLS - allEightNormalAlphaCalls) /
        BASELINE_ALL_EIGHT_NORMAL_CALLS) *
      100;
    const allEightCalmDropPct =
      ((BASELINE_ALL_EIGHT_CALM_CALLS - allEightCalmAlphaCalls) / BASELINE_ALL_EIGHT_CALM_CALLS) *
      100;
    const battleNormalDropPct =
      ((BASELINE_SIX_UNIT_BATTLE_NORMAL_CALLS - battleNormalAlphaCalls) /
        BASELINE_SIX_UNIT_BATTLE_NORMAL_CALLS) *
      100;

    const battleCalmDropPct =
      ((BASELINE_SIX_UNIT_BATTLE_CALM_CALLS - battleCalmAlphaCalls) /
        BASELINE_SIX_UNIT_BATTLE_CALM_CALLS) *
      100;

    // 60-frame sustained animated battle sweep verifies steady-state drop holds across animTimeSec
    withAlphaProbe.calls = 0;
    mapGetSpy.mockClear();
    for (let f = 0; f < 60; f += 1) {
      const framePasses = buildSixUnitBattleFrame(f * (1 / 60), {
        reducedMotion: false,
        reducedStimulus: false,
      });
      for (const p of framePasses) {
        drawUnitStatusAuras(rec.ctx, p);
      }
    }
    const sixtyFrameAlphaCalls = withAlphaProbe.calls;
    const sixtyFrameMapGets = mapGetSpy.mock.calls.length;
    const sixtyFrameBaseline = BASELINE_SIX_UNIT_BATTLE_NORMAL_CALLS * 60;
    const sixtyFrameDropPct = ((sixtyFrameBaseline - sixtyFrameAlphaCalls) / sixtyFrameBaseline) * 100;

    // Every steady-state metric must drop by >= 65% against pre-optimization baseline
    expect(allEightNormalDropPct).toBeGreaterThanOrEqual(65);
    expect(allEightNormalMapGets).toBeLessThanOrEqual(
      Math.floor(BASELINE_ALL_EIGHT_NORMAL_CALLS * 0.35),
    );
    expect(allEightCalmDropPct).toBeGreaterThanOrEqual(65);
    expect(allEightCalmMapGets).toBeLessThanOrEqual(
      Math.floor(BASELINE_ALL_EIGHT_CALM_CALLS * 0.35),
    );
    expect(battleNormalDropPct).toBeGreaterThanOrEqual(65);
    expect(battleNormalMapGets).toBeLessThanOrEqual(
      Math.floor(BASELINE_SIX_UNIT_BATTLE_NORMAL_CALLS * 0.35),
    );
    expect(battleCalmDropPct).toBeGreaterThanOrEqual(65);
    expect(battleCalmMapGets).toBeLessThanOrEqual(
      Math.floor(BASELINE_SIX_UNIT_BATTLE_CALM_CALLS * 0.35),
    );
    expect(sixtyFrameDropPct).toBeGreaterThanOrEqual(65);
    expect(sixtyFrameMapGets).toBe(sixtyFrameAlphaCalls);
    expect(pureHoistedAlphaCalls).toBe(0);
    expect(pureHoistedMapGets).toBe(0);
    expect(chargeLockAlphaCalls).toBeLessThanOrEqual(1);
  });

  it('keeps setLineDash array reuse intact and enforces static redlines in src/render/statusAura.ts', () => {
    // 1. Verify setLineDash calls reuse exact module-level dash arrays with zero per-frame allocations
    const f1 = createBitExactRecorder();
    const f2 = createBitExactRecorder();
    drawUnitStatusAuras(f1.ctx, makeAllEightInput({ animTimeSec: 0.15 }));
    drawUnitStatusAuras(f2.ctx, makeAllEightInput({ animTimeSec: 1.85 }));
    expect(f1.dashArrays.length).toBeGreaterThan(0);
    expect(f1.dashArrays.length).toBe(f2.dashArrays.length);
    for (let i = 0; i < f1.dashArrays.length; i += 1) {
      expect(f1.dashArrays[i]).toBe(f2.dashArrays[i]);
    }

    // 2. Static redlines on src/render/statusAura.ts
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

    // 3. No constant-literal or constant-ternary withAlpha() calls remain inside draw functions
    const drawRegionStart = src.indexOf('function drawEmberPlinthHalo(');
    expect(drawRegionStart).toBeGreaterThan(0);
    const drawRegion = src.slice(drawRegionStart);
    expect(drawRegion).not.toMatch(/withAlpha\(\s*PALETTE\.[a-zA-Z0-9_]+\s*,\s*0?\.\d+\s*\)/);
    expect(drawRegion).not.toMatch(
      /withAlpha\(\s*PALETTE\.[a-zA-Z0-9_]+\s*,\s*[^)]*\?\s*0?\.\d+\s*:\s*0?\.\d+\s*\)/,
    );

    // 4. Fully hoisted helpers must contain zero runtime withAlpha() calls
    for (const fnName of [
      'drawCorrodePlinthArc',
      'drawEchoAura',
      'drawFlameTongue',
      'drawSealTablets',
      'drawVulnerableBreachMarks',
      'drawWeaknessCrown',
    ] as const) {
      const start = src.indexOf(`function ${fnName}(`);
      expect(start, `missing ${fnName}`).toBeGreaterThan(0);
      const nextFn = src.indexOf('\nfunction ', start + 1);
      const nextExport = src.indexOf('\nexport function ', start + 1);
      const candidates = [nextFn, nextExport].filter((n) => n > start);
      const end = candidates.length > 0 ? Math.min(...candidates) : src.length;
      const body = src.slice(start, end);
      expect(body, `${fnName} must have zero runtime withAlpha() calls`).not.toContain(
        'withAlpha(',
      );
    }
  });
});
