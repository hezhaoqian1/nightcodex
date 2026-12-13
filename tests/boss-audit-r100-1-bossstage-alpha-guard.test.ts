import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  BOSS_STAGE_PREWARM_SLICE_COUNT,
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  prewarmBossStageGraphics,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';

type HostileAlphaMode =
  | 'normal-non-snapshotting'
  | 'throwing-getter'
  | 'throwing-setter-always'
  | 'throwing-setter-after-first'
  | 'throwing-setter-on-restore'
  | 'readonly-writable-false'
  | 'readonly-getter-only';

interface MockCanvasOptions {
  readonly mode: HostileAlphaMode;
  readonly initialAlpha?: unknown;
  readonly throwOnLineDash?: boolean;
  readonly throwOnOpAfterAlphaWrite?: 'fill' | 'stroke' | 'fillText' | 'strokeRect';
  readonly requireDashedForThrow?: boolean;
}

interface MockCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly alphaWrites: number[];
  readonly events: string[];
  getSaveCalls(): number;
  getRestoreCalls(): number;
  getSaveDepth(): number;
  getMinSaveDepth(): number;
  getPaintOps(): number;
  getCurrentAlpha(): number;
  getCurrentLineDash(): readonly number[];
  getSimulatedDrawThrowCount(): number;
}

function createMockBossCanvas(options: MockCanvasOptions): MockCanvasRecorder {
  const initialAlpha = options.initialAlpha !== undefined ? options.initialAlpha : 0.72;
  const numericInitial =
    typeof initialAlpha === 'number' && Number.isFinite(initialAlpha) ? initialAlpha : 0.72;

  let alphaValue = numericInitial;
  let alphaWriteCount = 0;
  let sawMutatedAlpha = false;
  let sawNonEmptyDash = false;
  let simulatedDrawThrowCount = 0;
  let saveCalls = 0;
  let restoreCalls = 0;
  let saveDepth = 0;
  let minSaveDepth = 0;
  let paintOps = 0;
  let currentDash: number[] = [];
  let font = '600 12px sans-serif';

  const alphaWrites: number[] = [];
  const events: string[] = [];
  const noop = (): void => {};

  const maybeThrowDrawOp = (op: 'fill' | 'stroke' | 'fillText' | 'strokeRect'): void => {
    if (
      options.throwOnOpAfterAlphaWrite === op &&
      sawMutatedAlpha &&
      (!options.requireDashedForThrow || sawNonEmptyDash) &&
      simulatedDrawThrowCount === 0
    ) {
      simulatedDrawThrowCount += 1;
      events.push(`throw:${op}`);
      throw new Error(`simulated ${op} failure`);
    }
  };

  const raw: Record<string, unknown> = {
    fillStyle: '#0E1422',
    strokeStyle: '#0E1422',
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    get font(): string {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    save(): void {
      saveCalls += 1;
      saveDepth += 1;
      events.push('save');
    },
    restore(): void {
      restoreCalls += 1;
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      events.push('restore');
    },
    setLineDash(segs: number[]): void {
      events.push(`setLineDash:${segs.length}`);
      if (segs.length > 0) {
        sawNonEmptyDash = true;
      }
      if (options.throwOnLineDash) {
        throw new TypeError('setLineDash denied');
      }
      currentDash = [...segs];
    },
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    rect: noop,
    clip: noop,
    fill(): void {
      maybeThrowDrawOp('fill');
      paintOps += 1;
    },
    stroke(): void {
      maybeThrowDrawOp('stroke');
      paintOps += 1;
    },
    fillRect(): void {
      paintOps += 1;
    },
    strokeRect(): void {
      maybeThrowDrawOp('strokeRect');
      paintOps += 1;
    },
    fillText(): void {
      maybeThrowDrawOp('fillText');
      paintOps += 1;
    },
    strokeText(): void {
      paintOps += 1;
    },
    measureText(text: string): { readonly width: number } {
      return { width: text.length * 10 };
    },
  };

  if (options.mode === 'readonly-writable-false') {
    Object.defineProperty(raw, 'globalAlpha', {
      value: initialAlpha,
      writable: false,
      enumerable: true,
      configurable: true,
    });
  } else if (options.mode === 'readonly-getter-only') {
    Object.defineProperty(raw, 'globalAlpha', {
      enumerable: true,
      configurable: true,
      get() {
        return initialAlpha;
      },
    });
  } else if (options.mode === 'throwing-getter') {
    Object.defineProperty(raw, 'globalAlpha', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('globalAlpha getter denied');
      },
      set(v: number) {
        alphaWriteCount += 1;
        alphaValue = v;
        alphaWrites.push(v);
        events.push(`alphaWrite:${v.toFixed(3)}`);
        if (Math.abs(v - 1) > 1e-4) {
          sawMutatedAlpha = true;
        }
      },
    });
  } else if (options.mode === 'throwing-setter-always') {
    Object.defineProperty(raw, 'globalAlpha', {
      enumerable: true,
      configurable: true,
      get() {
        return initialAlpha;
      },
      set(v: number) {
        alphaWriteCount += 1;
        alphaWrites.push(v);
        events.push(`alphaWriteThrow:${v.toFixed(3)}`);
        sawMutatedAlpha = true;
        throw new TypeError('globalAlpha setter denied');
      },
    });
  } else if (options.mode === 'throwing-setter-after-first') {
    Object.defineProperty(raw, 'globalAlpha', {
      enumerable: true,
      configurable: true,
      get() {
        return alphaValue;
      },
      set(v: number) {
        alphaWriteCount += 1;
        alphaWrites.push(v);
        if (alphaWriteCount >= 2) {
          events.push(`alphaWriteThrow:${v.toFixed(3)}`);
          throw new TypeError(`globalAlpha setter denied on write #${alphaWriteCount}`);
        }
        alphaValue = v;
        events.push(`alphaWrite:${v.toFixed(3)}`);
        if (Math.abs(v - numericInitial) > 1e-4) {
          sawMutatedAlpha = true;
        }
      },
    });
  } else if (options.mode === 'throwing-setter-on-restore') {
    Object.defineProperty(raw, 'globalAlpha', {
      enumerable: true,
      configurable: true,
      get() {
        return alphaValue;
      },
      set(v: number) {
        alphaWriteCount += 1;
        alphaWrites.push(v);
        if (sawMutatedAlpha && Math.abs(v - numericInitial) <= 1e-4) {
          events.push(`alphaRestoreThrow:${v.toFixed(3)}`);
          throw new TypeError('globalAlpha restore write denied');
        }
        alphaValue = v;
        events.push(`alphaWrite:${v.toFixed(3)}`);
        if (Math.abs(v - numericInitial) > 1e-4) {
          sawMutatedAlpha = true;
        }
      },
    });
  } else {
    Object.defineProperty(raw, 'globalAlpha', {
      enumerable: true,
      configurable: true,
      get() {
        return alphaWriteCount === 0 ? initialAlpha : alphaValue;
      },
      set(v: number) {
        alphaWriteCount += 1;
        alphaValue = v;
        alphaWrites.push(v);
        events.push(`alphaWrite:${v.toFixed(3)}`);
        if (Math.abs(v - numericInitial) > 1e-4) {
          sawMutatedAlpha = true;
        }
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    alphaWrites,
    events,
    getSaveCalls: () => saveCalls,
    getRestoreCalls: () => restoreCalls,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getPaintOps: () => paintOps,
    getCurrentAlpha: () => alphaValue,
    getCurrentLineDash: () => currentDash,
    getSimulatedDrawThrowCount: () => simulatedDrawThrowCount,
  };
}

function makeHudViewWithCharge(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '双瘴渊主 · 瘴蚀兽',
    clan: 'corrode',
    element: 'wood',
    hp: 95,
    maxHp: 220,
    shield: 42,
    phase: 3,
    maxPhases: 3,
    phaseTitle: '终夜归瘴',
    phaseThresholdsBp: [7000, 4500],
    weakness: 2,
    enrageStacks: 1,
    effectiveHostility: 28,
    statuses: [
      { id: 'vulnerable', label: '易伤', stacks: 2 },
      { id: 'charge_lock', label: '封能', stacks: 1 },
      { id: 'ember', label: '烬', stacks: 3 },
      { id: 'corrode', label: '蚀', stacks: 1 },
    ],
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'abyss_fume_cataclysm',
      ultimateName: '破晓毒渊',
      element: 'wood',
      remainingTurns: 1,
      interruptLabel: '任一打断：金行命中 或 击破护盾 或 清除护卫',
      targetSummary: '后排',
      targetRow: 'back',
      estimatedPower: 48,
      pierceShield: true,
    },
    intentSummary: null,
    ...overrides,
  };
}

function makeActiveDirectorPass1(options?: {
  readonly reducedMotion?: boolean;
  readonly reducedStimulus?: boolean;
  readonly targetRow?: 'all' | 'back';
  readonly advanceMs?: number;
}): BossStageDirector {
  const dir = new BossStageDirector({
    reducedMotion: options?.reducedMotion ?? false,
    reducedStimulus: options?.reducedStimulus ?? false,
  });
  dir.beginStep();
  dir.triggerPhaseChange({
    fromPhase: 1,
    toPhase: 2,
    phaseTitle: '浊潮返噬',
    detailTag: '护盾 +40 · 速度 +2',
    bossPos: BATTLE_STAGE_SLOTS.foeFront,
    viewportWidth: 1280,
    viewportHeight: 720,
    seed: 11,
  });
  dir.triggerElementShift({
    fromElement: 'fire',
    toElement: 'water',
    bossPos: BATTLE_STAGE_SLOTS.foeFront,
    seed: 13,
  });
  dir.triggerSummonArrival({
    speciesName: '淤蚀兽',
    slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
  });
  dir.triggerChargeInterrupt({
    ultimateName: '破晓毒渊',
    selfDamage: 18,
    vulnerableApplied: 2,
    bossPos: BATTLE_STAGE_SLOTS.foeFront,
    seed: 17,
  });
  dir.triggerUltimateUnleashed({
    archetypeId: 'f5_abyss_fume',
    ultimateId: 'abyss_fume_cataclysm',
    phase: 2,
    element: 'water',
    totalDamage: 44,
    targetsHit: 3,
    targetRow: options?.targetRow ?? 'all',
  });
  // At 200ms: elemShift t=200/820=0.244 hits BOTH t<0.48 AND tt>0.01 (dashed ring); shards, summon, interrupt, unleash, phase all active.
  dir.update(options?.advanceMs ?? 200);
  return dir;
}

function makeActiveDirectorDefeat(outcome: 'slain' | 'pacted' = 'slain'): BossStageDirector {
  const dir = new BossStageDirector({ reducedMotion: false });
  dir.beginStep();
  dir.triggerBossDefeated({
    isFinalBoss: true,
    archetypeId: 'f5_abyss_fume',
    maxPhases: 3,
    outcome,
    bossName: '双瘴渊主 · 瘴蚀兽',
    rewardSummary: '全队回血 +24 · 获赠遗物',
    viewportWidth: 1280,
    viewportHeight: 720,
  });
  dir.update(180);
  return dir;
}

const HOSTILE_MODES: readonly HostileAlphaMode[] = [
  'throwing-getter',
  'throwing-setter-always',
  'throwing-setter-after-first',
  'throwing-setter-on-restore',
  'readonly-writable-false',
  'readonly-getter-only',
];

function assertBalancedContext(rec: MockCanvasRecorder, label: string): void {
  expect(rec.getSaveCalls(), `${label}: must enter draw save/restore`).toBeGreaterThan(0);
  expect(rec.getSaveCalls(), `${label}: saveCount === restoreCount`).toBe(rec.getRestoreCalls());
  expect(rec.getSaveDepth(), `${label}: saveDepth must return to 0`).toBe(0);
  expect(rec.getMinSaveDepth(), `${label}: saveDepth must never underflow`).toBe(0);
  expect(rec.getPaintOps(), `${label}: must still emit paint operations`).toBeGreaterThan(0);
}

describe('Commit 22 [R100-1][P1] — bossStage.ts globalAlpha exception & save/restore stack-balance hardening', () => {
  describe('Hostile globalAlpha modes never throw or leak ctx.save() across all exported draw paths', () => {
    for (const mode of HOSTILE_MODES) {
      it(`drawBossHudBar (with active charge strip, shield, debuffs, intent) survives mode=${mode}`, () => {
        const recCharge = createMockBossCanvas({ mode, initialAlpha: 0.72 });
        expect(
          () => drawBossHudBar(recCharge.ctx, makeHudViewWithCharge(), 1.25, false, 1280),
          `drawBossHudBar charge strip (${mode})`,
        ).not.toThrow();
        assertBalancedContext(recCharge, `drawBossHudBar charge (${mode})`);

        const recIntent = createMockBossCanvas({ mode, initialAlpha: 0.72 });
        expect(
          () =>
            drawBossHudBar(
              recIntent.ctx,
              makeHudViewWithCharge({ charge: null, intentSummary: '下回合施放浊潮' }),
              1.25,
              false,
              1280,
            ),
          `drawBossHudBar intent (${mode})`,
        ).not.toThrow();
        assertBalancedContext(recIntent, `drawBossHudBar intent (${mode})`);
      });

      it(`drawBossEntranceWarning survives mode=${mode}`, () => {
        const rec = createMockBossCanvas({ mode, initialAlpha: 0.72 });
        expect(
          () => drawBossEntranceWarning(rec.ctx, 'f5_abyss_fume', 0.85, false, 1280, 720, 0.9),
          `drawBossEntranceWarning (${mode})`,
        ).not.toThrow();
        assertBalancedContext(rec, `drawBossEntranceWarning (${mode})`);
      });

      it(`BossStageDirector.drawOverlay (phase + element-shift rings/badge + summon + interrupt + unleash + shards) survives mode=${mode}`, () => {
        // Normal mode (full animated wave, both element-shift rings + dashed ring, shards, cards)
        const dirFull = makeActiveDirectorPass1({ targetRow: 'all' });
        const recFull = createMockBossCanvas({ mode, initialAlpha: 0.72 });
        expect(
          () => dirFull.drawOverlay(recFull.ctx, 1280, 720),
          `drawOverlay full (${mode})`,
        ).not.toThrow();
        assertBalancedContext(recFull, `drawOverlay full (${mode})`);

        // Reduced stimulus mode (single calm element-shift ring + calmRing unleash + capped shards)
        const dirCalm = makeActiveDirectorPass1({ reducedStimulus: true, targetRow: 'back' });
        const recCalm = createMockBossCanvas({ mode, initialAlpha: 0.72 });
        expect(
          () => dirCalm.drawOverlay(recCalm.ctx, 1280, 720),
          `drawOverlay reducedStimulus (${mode})`,
        ).not.toThrow();
        assertBalancedContext(recCalm, `drawOverlay reducedStimulus (${mode})`);

        // Reduced motion mode (reducedMotion unleash frame + static cards)
        const dirReduced = makeActiveDirectorPass1({ reducedMotion: true });
        const recReduced = createMockBossCanvas({ mode, initialAlpha: 0.72 });
        expect(
          () => dirReduced.drawOverlay(recReduced.ctx, 1280, 720),
          `drawOverlay reducedMotion (${mode})`,
        ).not.toThrow();
        assertBalancedContext(recReduced, `drawOverlay reducedMotion (${mode})`);

        // Defeat ceremony (slain + pacted + victory shards)
        const dirDefeat = makeActiveDirectorDefeat('slain');
        const recDefeat = createMockBossCanvas({ mode, initialAlpha: 0.72 });
        expect(
          () => dirDefeat.drawOverlay(recDefeat.ctx, 1280, 720),
          `drawOverlay defeat (${mode})`,
        ).not.toThrow();
        assertBalancedContext(recDefeat, `drawOverlay defeat (${mode})`);
      });

      it(`prewarmBossStageGraphics (full & all slices) survives mode=${mode}`, () => {
        const rec = createMockBossCanvas({ mode, initialAlpha: 0.72 });
        expect(
          () => prewarmBossStageGraphics(rec.ctx, 1280, 720),
          `prewarmBossStageGraphics full (${mode})`,
        ).not.toThrow();
        assertBalancedContext(rec, `prewarmBossStageGraphics full (${mode})`);

        for (let s = 0; s < BOSS_STAGE_PREWARM_SLICE_COUNT; s += 1) {
          const sliceRec = createMockBossCanvas({ mode, initialAlpha: 0.72 });
          expect(
            () => prewarmBossStageGraphics(sliceRec.ctx, 1280, 720, s),
            `prewarmBossStageGraphics slice=${s} (${mode})`,
          ).not.toThrow();
          assertBalancedContext(sliceRec, `prewarmBossStageGraphics slice=${s} (${mode})`);
        }
      });
    }
  });

  describe('Plain-object non-snapshotting mock stub restores globalAlpha to baseAlpha and resets lineDash', () => {
    const baseAlpha = 0.64;

    it('drawBossHudBar with active charge strip modulates alpha and restores exact baseAlpha', () => {
      const rec = createMockBossCanvas({ mode: 'normal-non-snapshotting', initialAlpha: baseAlpha });
      expect(() =>
        drawBossHudBar(rec.ctx, makeHudViewWithCharge(), 0.75, false, 1280),
      ).not.toThrow();
      assertBalancedContext(rec, 'plain stub drawBossHudBar');
      expect(rec.alphaWrites.some((a) => Math.abs(a - baseAlpha) > 1e-4)).toBe(true);
      expect(rec.getCurrentAlpha()).toBeCloseTo(baseAlpha, 6);
      expect(rec.getCurrentLineDash()).toEqual([]);
    });

    it('drawBossEntranceWarning modulates alpha and restores exact baseAlpha', () => {
      const rec = createMockBossCanvas({ mode: 'normal-non-snapshotting', initialAlpha: baseAlpha });
      expect(() =>
        drawBossEntranceWarning(rec.ctx, 'f3_abyss', 0.4, false, 1280, 720, 0.8),
      ).not.toThrow();
      assertBalancedContext(rec, 'plain stub drawBossEntranceWarning');
      expect(rec.alphaWrites.some((a) => Math.abs(a - baseAlpha) > 1e-4)).toBe(true);
      expect(rec.getCurrentAlpha()).toBeCloseTo(baseAlpha, 6);
      expect(rec.getCurrentLineDash()).toEqual([]);
    });

    it('BossStageDirector.drawOverlay restores exact baseAlpha and empty lineDash across all ceremony modes', () => {
      const scenarios: readonly { readonly label: string; readonly dir: BossStageDirector }[] = [
        { label: 'full Pass 1', dir: makeActiveDirectorPass1({ targetRow: 'all' }) },
        { label: 'reducedStimulus', dir: makeActiveDirectorPass1({ reducedStimulus: true, targetRow: 'back' }) },
        { label: 'reducedMotion', dir: makeActiveDirectorPass1({ reducedMotion: true, advanceMs: 40 }) },
        { label: 'defeat slain', dir: makeActiveDirectorDefeat('slain') },
        { label: 'defeat pacted', dir: makeActiveDirectorDefeat('pacted') },
      ];

      for (const sc of scenarios) {
        const rec = createMockBossCanvas({ mode: 'normal-non-snapshotting', initialAlpha: baseAlpha });
        expect(() => sc.dir.drawOverlay(rec.ctx, 1280, 720), sc.label).not.toThrow();
        assertBalancedContext(rec, `plain stub ${sc.label}`);
        expect(rec.alphaWrites.some((a) => Math.abs(a - baseAlpha) > 1e-4), sc.label).toBe(true);
        expect(rec.getCurrentAlpha(), `${sc.label}: globalAlpha restored`).toBeCloseTo(baseAlpha, 6);
        expect(rec.getCurrentLineDash(), `${sc.label}: lineDash restored`).toEqual([]);
      }
    });

    it('clamps / sanitizes non-finite or out-of-range initial globalAlpha without writing invalid values', () => {
      for (const badInitial of [Number.NaN, Number.POSITIVE_INFINITY, -0.5, 2.5, 'bad'] as const) {
        const rec = createMockBossCanvas({ mode: 'normal-non-snapshotting', initialAlpha: badInitial });
        const dir = makeActiveDirectorPass1();
        expect(() => dir.drawOverlay(rec.ctx, 1280, 720)).not.toThrow();
        assertBalancedContext(rec, `badInitial=${String(badInitial)}`);
        for (const w of rec.alphaWrites) {
          expect(Number.isFinite(w), `alpha write must be finite for ${String(badInitial)}`).toBe(true);
          expect(w).toBeGreaterThanOrEqual(0);
          expect(w).toBeLessThanOrEqual(1);
        }
        const expectedRestored =
          typeof badInitial === 'number' && Number.isFinite(badInitial)
            ? Math.min(1, Math.max(0, badInitial))
            : 1;
        expect(rec.getCurrentAlpha()).toBeCloseTo(expectedRestored, 6);
      }
    });
  });

  describe('finally blocks invoke ctx.restore() BEFORE alpha/dash cleanup and preserve stack balance on draw errors', () => {
    it('executes ctx.restore() before writeBaseAlphaSafe/setDash when a mid-draw op throws alongside throwing globalAlpha/setLineDash', () => {
      const cases: readonly {
        readonly name: string;
        readonly op: 'fill' | 'stroke' | 'fillText' | 'strokeRect';
        readonly requireDashedForThrow?: boolean;
        readonly run: (ctx: CanvasRenderingContext2D) => void;
      }[] = [
        {
          name: 'drawBossChargeStrip',
          op: 'fill',
          run: (ctx) => drawBossHudBar(ctx, makeHudViewWithCharge(), 0.7, false, 1280),
        },
        {
          name: 'drawBossEntranceWarning',
          op: 'fill',
          run: (ctx) => drawBossEntranceWarning(ctx, 'f3_abyss', 0.5, false, 1280, 720, 0.85),
        },
        {
          name: 'drawShards',
          op: 'fill',
          run: (ctx) => {
            const dir = makeActiveDirectorDefeat('slain');
            dir.drawOverlay(ctx, 1280, 720);
          },
        },
        {
          name: 'drawCard',
          op: 'fill',
          run: (ctx) => {
            const dir = new BossStageDirector({ reducedMotion: true });
            dir.triggerBossDefeated({
              isFinalBoss: true,
              archetypeId: 'f5_abyss_fume',
              maxPhases: 3,
              outcome: 'pacted',
              bossName: '双瘴渊主 · 瘴蚀兽',
              rewardSummary: '全队回血 +24',
            });
            dir.update(60);
            dir.drawOverlay(ctx, 1280, 720);
          },
        },
        {
          name: 'drawElementShiftRings (dashed)',
          op: 'stroke',
          requireDashedForThrow: true,
          run: (ctx) => {
            const dir = new BossStageDirector({ reducedMotion: false });
            dir.triggerElementShift({
              fromElement: 'earth',
              toElement: 'fire',
              bossPos: BATTLE_STAGE_SLOTS.foeFront,
              seed: 9,
            });
            dir.update(420);
            dir.drawOverlay(ctx, 1280, 720);
          },
        },
        {
          name: 'drawElementShiftBadge',
          op: 'fill',
          run: (ctx) => {
            const dir = new BossStageDirector({ reducedMotion: true });
            dir.triggerElementShift({
              fromElement: 'earth',
              toElement: 'fire',
              bossPos: BATTLE_STAGE_SLOTS.foeFront,
              seed: 9,
            });
            dir.update(720);
            dir.drawOverlay(ctx, 1280, 720);
          },
        },
        {
          name: 'drawSummon (dashed)',
          op: 'stroke',
          requireDashedForThrow: true,
          run: (ctx) => {
            const dir = new BossStageDirector({ reducedMotion: false });
            dir.triggerSummonArrival({
              speciesName: '淤蚀兽',
              slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
            });
            dir.update(50);
            dir.drawOverlay(ctx, 1280, 720);
          },
        },
        {
          name: 'drawUnleash (reducedMotion)',
          op: 'strokeRect',
          run: (ctx) => {
            const dir = new BossStageDirector({ reducedMotion: true });
            dir.triggerUltimateUnleashed({
              archetypeId: 'f3_abyss',
              element: 'water',
              totalDamage: 30,
              targetsHit: 3,
            });
            dir.update(30);
            dir.drawOverlay(ctx, 1280, 720);
          },
        },
        {
          name: 'drawUnleash (calmRing)',
          op: 'stroke',
          run: (ctx) => {
            const dir = new BossStageDirector({ reducedStimulus: true });
            dir.triggerUltimateUnleashed({
              archetypeId: 'f3_abyss',
              element: 'water',
              totalDamage: 30,
              targetsHit: 3,
            });
            dir.update(120);
            dir.drawOverlay(ctx, 1280, 720);
          },
        },
        {
          name: 'drawUnleash (full wave)',
          op: 'fill',
          run: (ctx) => {
            const dir = new BossStageDirector({ reducedMotion: false });
            dir.triggerUltimateUnleashed({
              archetypeId: 'f3_abyss',
              element: 'water',
              totalDamage: 30,
              targetsHit: 3,
            });
            dir.update(120);
            dir.drawOverlay(ctx, 1280, 720);
          },
        },
      ];

      for (const c of cases) {
        const rec = createMockBossCanvas({
          mode: 'throwing-setter-on-restore',
          initialAlpha: 0.72,
          throwOnLineDash: true,
          throwOnOpAfterAlphaWrite: c.op,
          requireDashedForThrow: c.requireDashedForThrow,
        });

        let caught: unknown = null;
        try {
          c.run(rec.ctx);
        } catch (err) {
          caught = err;
        }

        expect(rec.getSimulatedDrawThrowCount(), `${c.name}: draw op should have thrown`).toBe(1);
        expect(caught, `${c.name}: original draw error must propagate, not be masked by alpha setter`).toBeInstanceOf(
          Error,
        );
        expect((caught as Error).message, `${c.name}: original draw error message`).toBe(
          `simulated ${c.op} failure`,
        );
        expect(rec.getSaveCalls(), `${c.name}: saveCount === restoreCount on error unwind`).toBe(
          rec.getRestoreCalls(),
        );
        expect(rec.getSaveDepth(), `${c.name}: saveDepth === 0 on error unwind`).toBe(0);
        expect(rec.getMinSaveDepth(), `${c.name}: no restore underflow`).toBe(0);

        const throwIdx = rec.events.indexOf(`throw:${c.op}`);
        expect(throwIdx, `${c.name}: throw event recorded`).toBeGreaterThanOrEqual(0);
        const postThrowEvents = rec.events.slice(throwIdx + 1);
        expect(
          postThrowEvents[0],
          `${c.name}: ctx.restore() must be the VERY FIRST cleanup op in finally`,
        ).toBe('restore');
      }
    });
  });

  describe('Source audit invariant on src/render/bossStage.ts', () => {
    it('routes every ctx.globalAlpha write through writeBaseAlphaSafe and never restores globalAlpha before ctx.restore()', () => {
      const srcPath = resolve(process.cwd(), 'src/render/bossStage.ts');
      const src = readFileSync(srcPath, 'utf8');

      const directAlphaWrites = src.match(/ctx\.globalAlpha\s*=(?!=)/g) ?? [];
      expect(
        directAlphaWrites.length,
        'Only writeBaseAlphaSafe may assign ctx.globalAlpha directly',
      ).toBe(1);

      expect(src).toMatch(/function\s+writeBaseAlphaSafe\b|const\s+writeBaseAlphaSafe\s*=/);
      expect(src).not.toMatch(/finally\s*\{[^}]*writeBaseAlphaSafe[^}]*ctx\.restore\s*\(/s);
      expect(src).not.toMatch(/finally\s*\{[^}]*setDash[^}]*ctx\.restore\s*\(/s);
      expect(src).not.toMatch(/finally\s*\{[^}]*ctx\.globalAlpha[^}]*ctx\.restore\s*\(/s);
    });
  });
});
