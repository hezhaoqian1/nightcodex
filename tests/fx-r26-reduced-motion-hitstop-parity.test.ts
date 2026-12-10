import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { BattleVfxDirector, VFX_TIMING_MS, type UnitVfxTransform } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface InternalPendingHitstop {
  delayRemainingMs: number;
  durationMs: number;
}

interface InternalUnitMotion {
  readonly unitId: string;
  readonly kind: string;
  ageMs: number;
  readonly delayMs: number;
  readonly freezeDuringHitstop: boolean;
}

interface InternalStageEffect {
  readonly kind: string;
  ageMs: number;
  readonly durationMs: number;
  readonly freezeDuringHitstop: boolean;
  readonly targetId: string | null;
}

interface DirectorHitstopInternals {
  pendingHitstops: InternalPendingHitstop[];
  unitMotions: InternalUnitMotion[];
  stageEffects: InternalStageEffect[];
}

function getInternals(director: BattleVfxDirector): DirectorHitstopInternals {
  return director as unknown as DirectorHitstopInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 32,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

function expectTransformsEqual(
  actual: UnitVfxTransform,
  expected: UnitVfxTransform,
  label: string,
): void {
  expect(actual.offsetX, `${label}: offsetX`).toBeCloseTo(expected.offsetX, 6);
  expect(actual.offsetY, `${label}: offsetY`).toBeCloseTo(expected.offsetY, 6);
  expect(actual.scaleX, `${label}: scaleX`).toBeCloseTo(expected.scaleX, 6);
  expect(actual.scaleY, `${label}: scaleY`).toBeCloseTo(expected.scaleY, 6);
  expect(actual.hitFlash, `${label}: hitFlash`).toBeCloseTo(expected.hitFlash, 6);
  expect(actual.alpha, `${label}: alpha`).toBeCloseTo(expected.alpha, 6);
  expect(actual.isFainting, `${label}: isFainting`).toBe(expected.isFainting);
}

interface SingleHitCase {
  readonly name: string;
  readonly event: BattleEventView;
  readonly expectedFullHitstopMs: number;
  readonly expectedEffectKind: string;
}

const SINGLE_HIT_CASES: readonly SingleHitCase[] = [
  {
    name: 'hit (neutral)',
    event: makeEvent({ id: 'r26_hit_neutral', kind: 'hit', value: 28, effectiveness: 'neutral' }),
    expectedFullHitstopMs: VFX_TIMING_MS.hitstopLight,
    expectedEffectKind: 'strike_arc',
  },
  {
    name: 'hit (advantage)',
    event: makeEvent({ id: 'r26_hit_adv', kind: 'hit', value: 44, effectiveness: 'advantage' }),
    expectedFullHitstopMs: VFX_TIMING_MS.hitstopCrit,
    expectedEffectKind: 'strike_arc',
  },
  {
    name: 'crit',
    event: makeEvent({ id: 'r26_crit', kind: 'crit', value: 68, effectiveness: 'neutral' }),
    expectedFullHitstopMs: VFX_TIMING_MS.hitstopCrit,
    expectedEffectKind: 'strike_arc',
  },
  {
    name: 'shield_break',
    event: makeEvent({ id: 'r26_break', kind: 'shield_break', value: null, effectiveness: null }),
    expectedFullHitstopMs: VFX_TIMING_MS.hitstopBreak,
    expectedEffectKind: 'frost_ring',
  },
  {
    name: 'echo_discharge',
    event: makeEvent({
      id: 'r26_echo',
      kind: 'echo_discharge',
      value: 18,
      effectiveness: null,
      label: '回声 18',
    }),
    expectedFullHitstopMs: VFX_TIMING_MS.hitstopLight,
    expectedEffectKind: 'echo_wave',
  },
];

describe('R26-2 [P1] — Steady-State reducedMotion Hitstop Suppression & Live-Toggle Parity', () => {
  it('suppresses immediate (delayMs: 0) and delayed (delayMs: 200) hitstops across all single-hit impact events in steady-state reducedMotion', () => {
    for (const c of SINGLE_HIT_CASES) {
      for (const delayMs of [0, 200] as const) {
        const dir = new BattleVfxDirector({ reducedMotion: true });
        const internals = getInternals(dir);

        dir.trigger(c.event, {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'heavy',
          delayMs,
        });

        expect(
          dir.getHitstopRemainingMs(),
          `${c.name} (delay=${delayMs}): steady-state reducedMotion must apply 0ms hitstop`,
        ).toBe(0);
        expect(
          internals.pendingHitstops.length,
          `${c.name} (delay=${delayMs}): steady-state reducedMotion must queue 0 pendingHitstops`,
        ).toBe(0);

        if (delayMs === 0) {
          dir.update(0.05);
          expect(dir.getHitstopRemainingMs(), `${c.name} (delay=0): hitstop stays 0 at 50ms`).toBe(0);
          expect(internals.pendingHitstops.length).toBe(0);

          const fx = internals.stageEffects.find(
            (e) => e.kind === c.expectedEffectKind && e.freezeDuringHitstop && e.targetId === 'foe_1',
          );
          expect(fx, `${c.name} (delay=0): ${c.expectedEffectKind} should exist`).toBeDefined();
          expect(
            fx!.ageMs,
            `${c.name} (delay=0): ${c.expectedEffectKind} must advance full 50ms without hitstop freeze`,
          ).toBeCloseTo(50, 2);

          const recoil = internals.unitMotions.find(
            (m) => m.unitId === 'foe_1' && m.kind === 'recoil' && m.freezeDuringHitstop,
          );
          expect(recoil, `${c.name} (delay=0): recoil motion should exist`).toBeDefined();
          expect(
            recoil!.ageMs,
            `${c.name} (delay=0): recoil must advance full 50ms without hitstop freeze`,
          ).toBeCloseTo(50, 2);
        } else {
          // Cross delayMs (200ms) cleanly and advance 50ms into active life
          dir.update(0.19);
          expect(dir.getHitstopRemainingMs(), `${c.name} (delay=200): 0ms hitstop at 190ms`).toBe(0);
          dir.update(0.01);
          expect(dir.getHitstopRemainingMs(), `${c.name} (delay=200): 0ms hitstop at 200ms landing`).toBe(0);
          expect(internals.pendingHitstops.length).toBe(0);
          dir.update(0.05);
          expect(dir.getHitstopRemainingMs(), `${c.name} (delay=200): 0ms hitstop at 250ms`).toBe(0);
          expect(internals.pendingHitstops.length).toBe(0);

          const fx = internals.stageEffects.find(
            (e) => e.kind === c.expectedEffectKind && e.freezeDuringHitstop && e.targetId === 'foe_1',
          );
          expect(fx, `${c.name} (delay=200): ${c.expectedEffectKind} should exist at 250ms`).toBeDefined();
          expect(
            fx!.ageMs,
            `${c.name} (delay=200): ${c.expectedEffectKind} must advance full 50ms past landing`,
          ).toBeCloseTo(50, 2);
        }
      }
    }
  });

  it('maintains exact steady-state vs live setReducedMotion(true) parity for lethal crit + triggerUnitDefeat and shield_break', () => {
    // 1. Lethal crit + triggerUnitDefeat parity
    const steadyCrit = new BattleVfxDirector({ reducedMotion: true });
    const toggledCrit = new BattleVfxDirector({ reducedMotion: false });
    const critEvent = makeEvent({
      id: 'r26_parity_lethal_crit',
      kind: 'crit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 96,
      effectiveness: 'advantage',
    });
    const critOpts = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire' as const,
      skillTier: 'heavy' as const,
      delayMs: 0,
    };

    steadyCrit.trigger(critEvent, critOpts);
    steadyCrit.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'fire' });

    toggledCrit.trigger(critEvent, critOpts);
    toggledCrit.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'fire' });
    toggledCrit.setReducedMotion(true);

    expect(steadyCrit.getHitstopRemainingMs()).toBe(0);
    expect(toggledCrit.getHitstopRemainingMs()).toBe(0);

    const steadyPoseAt0 = steadyCrit.getUnitTransform('foe_1');

    steadyCrit.update(0.05);
    toggledCrit.update(0.05);

    const steadyCritInt = getInternals(steadyCrit);
    const toggledCritInt = getInternals(toggledCrit);

    const steadyDefeat = steadyCritInt.unitMotions.find(
      (m) => m.unitId === 'foe_1' && m.kind === 'defeat_fade',
    );
    const toggledDefeat = toggledCritInt.unitMotions.find(
      (m) => m.unitId === 'foe_1' && m.kind === 'defeat_fade',
    );
    expect(steadyDefeat).toBeDefined();
    expect(toggledDefeat).toBeDefined();
    expect(steadyDefeat!.ageMs, 'steady defeat_fade must advance 50ms without freeze').toBeCloseTo(50, 2);
    expect(steadyDefeat!.ageMs).toBeCloseTo(toggledDefeat!.ageMs, 4);

    const steadyArc = steadyCritInt.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.freezeDuringHitstop && e.targetId === 'foe_1',
    );
    const toggledArc = toggledCritInt.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.freezeDuringHitstop && e.targetId === 'foe_1',
    );
    expect(steadyArc).toBeDefined();
    expect(toggledArc).toBeDefined();
    expect(steadyArc!.ageMs, 'steady strike_arc must advance 50ms without freeze').toBeCloseTo(50, 2);
    expect(steadyArc!.ageMs).toBeCloseTo(toggledArc!.ageMs, 4);

    const steadyFoeAt50 = steadyCrit.getUnitTransform('foe_1');
    const toggledFoeAt50 = toggledCrit.getUnitTransform('foe_1');
    expect(steadyFoeAt50.offsetY, 'steady defeat_fade must progress visibly past frame 0').not.toBeCloseTo(
      steadyPoseAt0.offsetY,
      3,
    );
    expectTransformsEqual(steadyFoeAt50, toggledFoeAt50, 'lethal crit foe_1 @ 50ms');
    expectTransformsEqual(
      steadyCrit.getUnitTransform('ally_1'),
      toggledCrit.getUnitTransform('ally_1'),
      'lethal crit ally_1 @ 50ms',
    );

    // 2. shield_break parity
    const steadyBreak = new BattleVfxDirector({ reducedMotion: true });
    const toggledBreak = new BattleVfxDirector({ reducedMotion: false });
    const breakEvent = makeEvent({
      id: 'r26_parity_shield_break',
      kind: 'shield_break',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: null,
      effectiveness: null,
    });
    const breakOpts = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 0,
    };

    steadyBreak.trigger(breakEvent, breakOpts);
    toggledBreak.trigger(breakEvent, breakOpts);
    toggledBreak.setReducedMotion(true);

    expect(steadyBreak.getHitstopRemainingMs()).toBe(0);
    expect(toggledBreak.getHitstopRemainingMs()).toBe(0);

    const breakPoseAt0 = steadyBreak.getUnitTransform('foe_1');

    steadyBreak.update(0.05);
    toggledBreak.update(0.05);

    const steadyFrost = getInternals(steadyBreak).stageEffects.find(
      (e) => e.kind === 'frost_ring' && e.freezeDuringHitstop && e.targetId === 'foe_1',
    );
    const toggledFrost = getInternals(toggledBreak).stageEffects.find(
      (e) => e.kind === 'frost_ring' && e.freezeDuringHitstop && e.targetId === 'foe_1',
    );
    expect(steadyFrost).toBeDefined();
    expect(toggledFrost).toBeDefined();
    expect(steadyFrost!.ageMs, 'steady frost_ring must advance 50ms without freeze').toBeCloseTo(50, 2);
    expect(steadyFrost!.ageMs).toBeCloseTo(toggledFrost!.ageMs, 4);

    const steadyBreakAt50 = steadyBreak.getUnitTransform('foe_1');
    const toggledBreakAt50 = toggledBreak.getUnitTransform('foe_1');
    expect(steadyBreakAt50.offsetX, 'steady shield_break recoil must progress past frame 0').not.toBeCloseTo(
      breakPoseAt0.offsetX,
      3,
    );
    expectTransformsEqual(steadyBreakAt50, toggledBreakAt50, 'shield_break foe_1 @ 50ms');
  });

  it('control: full-motion (reducedMotion: false) and reducedStimulus (!reducedMotion) still apply exact 45/75/95ms hitstop', () => {
    for (const mode of [
      { label: 'full-motion', opts: { reducedMotion: false, reducedStimulus: false } },
      { label: 'reducedStimulus-only', opts: { reducedMotion: false, reducedStimulus: true } },
    ] as const) {
      for (const c of SINGLE_HIT_CASES) {
        // Immediate (delayMs: 0)
        const immediateDir = new BattleVfxDirector(mode.opts);
        immediateDir.trigger(c.event, {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'heavy',
          delayMs: 0,
        });
        expect(
          immediateDir.getHitstopRemainingMs(),
          `${mode.label} ${c.name} (delay=0): exact VFX_TIMING_MS hitstop`,
        ).toBe(c.expectedFullHitstopMs);

        // Delayed (delayMs: 200)
        const delayedDir = new BattleVfxDirector(mode.opts);
        delayedDir.trigger(c.event, {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'heavy',
          delayMs: 200,
        });
        expect(delayedDir.getHitstopRemainingMs()).toBe(0);
        expect(
          getInternals(delayedDir).pendingHitstops.length,
          `${mode.label} ${c.name} (delay=200): queues 1 pendingHitstop`,
        ).toBe(1);

        delayedDir.update(0.2);
        expect(
          delayedDir.getHitstopRemainingMs(),
          `${mode.label} ${c.name} (delay=200): fires exact VFX_TIMING_MS hitstop at 200ms`,
        ).toBe(c.expectedFullHitstopMs);
      }
    }
  });
});
