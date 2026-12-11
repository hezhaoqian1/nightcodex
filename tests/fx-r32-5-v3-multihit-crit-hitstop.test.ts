import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { BattleVfxDirector, VFX_TIMING_MS } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface InternalPendingHitstop {
  delayRemainingMs: number;
  durationMs: number;
}

interface InternalMultiHitBurstState {
  readonly wave0Targets?: readonly string[];
  readonly claimed?: boolean;
}

interface DirectorHitstopInternals {
  pendingHitstops: InternalPendingHitstop[];
  multiHitCritHitstopBursts?: Map<string, InternalMultiHitBurstState>;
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
    value: 48,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

describe('R32-5 [P1] — Multi-Hit Crit Hitstop Cap (At Most 1 Crit-Tier Hitstop Per Cast)', () => {
  it('schedules hitstopCrit only on hit #0 for a 3-hit all-crit combo (0/80/160ms) with 0 follow-up freezes', () => {
    const dir = new BattleVfxDirector();
    const delays = [0, 80, 160] as const;

    for (let i = 0; i < delays.length; i += 1) {
      dir.trigger(
        makeEvent({ id: `r32_5_3hit_crit_${i}`, kind: 'crit', value: 52 + i * 4 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'heavy',
          delayMs: delays[i],
          multiHitIndex: i,
          multiHitTotal: 3,
        },
      );
    }

    const internals = getInternals(dir);
    expect(dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(internals.pendingHitstops.length).toBe(0);

    // Advance cleanly past hit #0's 75ms hitstop and across both 80ms and 160ms follow-up landings
    dir.update(0.075);
    expect(dir.getHitstopRemainingMs()).toBe(0);

    dir.update(0.005); // t = 80ms (hit #1 lands)
    expect(dir.getHitstopRemainingMs()).toBe(0);
    expect(internals.pendingHitstops.length).toBe(0);

    dir.update(0.02); // t = 100ms
    expect(dir.getHitstopRemainingMs()).toBe(0);

    dir.update(0.06); // t = 160ms (hit #2 lands)
    expect(dir.getHitstopRemainingMs()).toBe(0);
    expect(internals.pendingHitstops.length).toBe(0);

    dir.update(0.04); // t = 200ms
    expect(dir.getHitstopRemainingMs()).toBe(0);
  });

  it('prevents 165-210ms chain-freeze on 4-hit all-crit combos at 45ms gameplay stagger (0/45/90/135ms)', () => {
    const dir = new BattleVfxDirector();
    for (let i = 0; i < 4; i += 1) {
      dir.trigger(
        makeEvent({ id: `r32_5_4hit_crit_${i}`, kind: 'crit', value: 44 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'metal',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 4,
        },
      );
    }

    const internals = getInternals(dir);
    expect(dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(internals.pendingHitstops.length).toBe(0);

    // Step in 15ms frames up to 240ms: total frozen time must equal exactly 75ms (hit #0 only)
    let frozenMs = 0;
    for (let step = 0; step < 16; step += 1) {
      const before = dir.getHitstopRemainingMs();
      dir.update(0.015);
      frozenMs += Math.min(before, 15);
    }
    expect(frozenMs).toBeCloseTo(VFX_TIMING_MS.hitstopCrit, 4);
    expect(dir.getHitstopRemainingMs()).toBe(0);
  });

  it('preserves first earned follow-up crit hitstop (hit#0 -> crit#1) while suppressing subsequent crit#2/crit#3', () => {
    const dir = new BattleVfxDirector();
    // Hit #0: neutral hit (45ms light hitstop, NOT crit-tier)
    dir.trigger(
      makeEvent({ id: 'r32_5_mix_0', kind: 'hit', value: 20, effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 4,
      },
    );
    // Hit #1: first crit -> earns 1 crit hitstop at 45ms (preserves R6 contract)
    dir.trigger(
      makeEvent({ id: 'r32_5_mix_1', kind: 'crit', value: 48 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 4,
      },
    );
    // Hits #2 & #3: additional crits -> 0 extra hitstops
    for (const i of [2, 3] as const) {
      dir.trigger(
        makeEvent({ id: `r32_5_mix_${i}`, kind: 'crit', value: 48 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'metal',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 4,
        },
      );
    }

    const internals = getInternals(dir);
    expect(dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
    expect(internals.pendingHitstops.length).toBe(1);
    expect(internals.pendingHitstops[0]).toEqual({
      delayRemainingMs: 45,
      durationMs: VFX_TIMING_MS.hitstopCrit,
    });

    // Advance across 45ms (hit #1 crit freeze) and 90ms/135ms (hits #2/#3 must NOT re-freeze)
    dir.update(0.045); // t = 45ms -> hit #1 crit hitstop starts (75ms)
    expect(dir.getHitstopRemainingMs()).toBeCloseTo(VFX_TIMING_MS.hitstopCrit, 4);
    expect(internals.pendingHitstops.length).toBe(0);

    dir.update(0.075); // t = 120ms -> hit #1 crit hitstop expires cleanly (past 90ms)
    expect(dir.getHitstopRemainingMs()).toBe(0);

    dir.update(0.015); // t = 135ms -> hit #3 lands with 0 hitstop
    expect(dir.getHitstopRemainingMs()).toBe(0);
  });

  it('treats advantage hit #0 (already 75ms hitstopCrit) as claiming crit-tier hitstop so follow-up crits do not chain-freeze', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'r32_5_adv_0', kind: 'hit', value: 36, effectiveness: 'advantage' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'heavy',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 3,
      },
    );
    for (const i of [1, 2] as const) {
      dir.trigger(
        makeEvent({ id: `r32_5_adv_${i}`, kind: 'crit', value: 64, effectiveness: 'advantage' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'heavy',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
        },
      );
    }

    const internals = getInternals(dir);
    expect(dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(internals.pendingHitstops.length).toBe(0);
  });

  it('caps AoE multi-hit casts to at most 1 crit hitstop across all targets and waves without wave-0 neutral hits clearing wave-0 crit claims', () => {
    const foes = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { id: 'foe_3', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    ] as const;

    // Case A: Wave 0 has foe_1 crit, foe_2 neutral hit, foe_3 crit; Wave 1 all crit -> 0 pending hitstops
    const aoeDirA = new BattleVfxDirector();
    for (let wave = 0; wave < 2; wave += 1) {
      for (let t = 0; t < foes.length; t += 1) {
        const foe = foes[t]!;
        const kind: BattleEventKind = wave === 0 && t === 1 ? 'hit' : 'crit';
        aoeDirA.trigger(
          makeEvent({ id: `r32_5_aoeA_${wave}_${t}`, kind, sourceId: 'ally_1', targetId: foe.id }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foe.pos,
            element: 'wood',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetIndex: t,
            aoeTargetCount: foes.length,
            delayMs: wave * 45,
            multiHitIndex: wave,
            multiHitTotal: 2,
          },
        );
      }
    }
    expect(aoeDirA.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(getInternals(aoeDirA).pendingHitstops.length).toBe(0);

    // Case B: Wave 0 all neutral hits, Wave 1 all crits -> exactly 1 pending crit hitstop across all 3 foes
    const aoeDirB = new BattleVfxDirector();
    for (let wave = 0; wave < 2; wave += 1) {
      for (let t = 0; t < foes.length; t += 1) {
        const foe = foes[t]!;
        const kind: BattleEventKind = wave === 0 ? 'hit' : 'crit';
        aoeDirB.trigger(
          makeEvent({ id: `r32_5_aoeB_${wave}_${t}`, kind, sourceId: 'ally_1', targetId: foe.id }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foe.pos,
            element: 'wood',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetIndex: t,
            aoeTargetCount: foes.length,
            delayMs: wave * 45,
            multiHitIndex: wave,
            multiHitTotal: 2,
          },
        );
      }
    }
    expect(aoeDirB.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
    expect(getInternals(aoeDirB).pendingHitstops.length).toBe(1);
    expect(getInternals(aoeDirB).pendingHitstops[0]).toEqual({
      delayRemainingMs: 45,
      durationMs: VFX_TIMING_MS.hitstopCrit,
    });

    // Case C: Wave-outer AoE without explicit isAoe/aoeTargetCount still caps at 1 crit hitstop
    const waveOuterNoFlag = new BattleVfxDirector();
    for (let wave = 0; wave < 2; wave += 1) {
      for (let t = 0; t < foes.length; t += 1) {
        const foe = foes[t]!;
        const kind: BattleEventKind = wave === 0 && t === 1 ? 'hit' : 'crit';
        waveOuterNoFlag.trigger(
          makeEvent({
            id: `r32_5_aoe_noflag_${wave}_${t}`,
            kind,
            sourceId: 'ally_1',
            targetId: foe.id,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foe.pos,
            element: 'wood',
            skillTier: 'heavy',
            delayMs: wave * 45,
            multiHitIndex: wave,
            multiHitTotal: 2,
          },
        );
      }
    }
    expect(waveOuterNoFlag.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(getInternals(waveOuterNoFlag).pendingHitstops.length).toBe(0);
  });

  it('caps target-outer multi-hit AoE Beat-0 mixed cast (echo_toll order: foe_1[0] crit + foe_2[1]/foe_3[1] crits) to 1 crit hitstop', () => {
    const foes = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { id: 'foe_3', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    ] as const;

    const targetOuterA = new BattleVfxDirector();
    for (let t = 0; t < foes.length; t += 1) {
      const foe = foes[t]!;
      for (let hit = 0; hit < 2; hit += 1) {
        const kind: BattleEventKind = hit === 0 && t === 1 ? 'hit' : 'crit';
        targetOuterA.trigger(
          makeEvent({
            id: `r32_5_toA_${t}_${hit}`,
            kind,
            sourceId: 'ally_1',
            targetId: foe.id,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foe.pos,
            element: 'metal',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetIndex: t,
            aoeTargetCount: foes.length,
            delayMs: hit * 45,
            multiHitIndex: hit,
            multiHitTotal: 2,
          },
        );
      }
    }
    expect(targetOuterA.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(getInternals(targetOuterA).pendingHitstops.length).toBe(0);

    let frozenMsA = 0;
    for (let step = 0; step < 16; step += 1) {
      const before = targetOuterA.getHitstopRemainingMs();
      targetOuterA.update(0.015);
      frozenMsA += Math.min(before, 15);
    }
    expect(frozenMsA).toBeCloseTo(VFX_TIMING_MS.hitstopCrit, 4);
  });

  it('caps target-outer multi-hit AoE Beat-0 neutral wave-0 -> all-crit wave-1 across foe_1..3 to strictly 1 pendingHitstop', () => {
    const foes = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { id: 'foe_3', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    ] as const;

    const targetOuterB = new BattleVfxDirector();
    for (let t = 0; t < foes.length; t += 1) {
      const foe = foes[t]!;
      for (let hit = 0; hit < 2; hit += 1) {
        const kind: BattleEventKind = hit === 0 ? 'hit' : 'crit';
        targetOuterB.trigger(
          makeEvent({
            id: `r32_5_toB_${t}_${hit}`,
            kind,
            sourceId: 'ally_1',
            targetId: foe.id,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foe.pos,
            element: 'metal',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetIndex: t,
            aoeTargetCount: foes.length,
            delayMs: hit * 45,
            multiHitIndex: hit,
            multiHitTotal: 2,
          },
        );
      }
    }
    expect(targetOuterB.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
    expect(getInternals(targetOuterB).pendingHitstops.length).toBe(1);
    expect(getInternals(targetOuterB).pendingHitstops[0]).toEqual({
      delayRemainingMs: 45,
      durationMs: VFX_TIMING_MS.hitstopCrit,
    });
  });

  it('caps target-outer multi-hit AoE Beat-1 (delay=200/245) all-crit across foe_1..3 to strictly 1 {200, 75} pendingHitstop', () => {
    const foes = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { id: 'foe_3', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    ] as const;

    const targetOuterC = new BattleVfxDirector();
    for (let t = 0; t < foes.length; t += 1) {
      const foe = foes[t]!;
      for (let hit = 0; hit < 2; hit += 1) {
        targetOuterC.trigger(
          makeEvent({
            id: `r32_5_toC_${t}_${hit}`,
            kind: 'crit',
            sourceId: 'ally_1',
            targetId: foe.id,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foe.pos,
            element: 'metal',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetIndex: t,
            aoeTargetCount: foes.length,
            delayMs: 200 + hit * 45,
            multiHitIndex: hit,
            multiHitTotal: 2,
          },
        );
      }
    }
    expect(targetOuterC.getHitstopRemainingMs()).toBe(0);
    expect(getInternals(targetOuterC).pendingHitstops.length).toBe(1);
    expect(getInternals(targetOuterC).pendingHitstops[0]).toEqual({
      delayRemainingMs: 200,
      durationMs: VFX_TIMING_MS.hitstopCrit,
    });
  });

  it('resets immediate back-to-back single-target and AoE casts at t=0 when targeting different or already-seen foes', () => {
    // 1. Immediate back-to-back single-target casts at t=0 (foe_1 then foe_2, isAoe=false)
    const stDir = new BattleVfxDirector();
    for (let i = 0; i < 2; i += 1) {
      stDir.trigger(
        makeEvent({ id: `r32_5_st_c1_${i}`, kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 2,
        },
      );
    }
    expect(getInternals(stDir).pendingHitstops.length).toBe(0);

    // Immediate Cast 2 at t=0 against foe_2 (hit#0 neutral -> crit#1 must earn 1 pending hitstop)
    stDir.trigger(
      makeEvent({ id: 'r32_5_st_c2_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'fire',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    stDir.trigger(
      makeEvent({ id: 'r32_5_st_c2_1', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_2' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'fire',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    expect(getInternals(stDir).pendingHitstops.length).toBe(1);

    // 2. Immediate back-to-back AoE casts at t=0: Cast 2 starts on already-seen foe_2 (and also test foe_1)
    for (const cast2FirstTarget of ['foe_1', 'foe_2'] as const) {
      const aoeResetDir = new BattleVfxDirector();
      const cast1Targets = ['foe_1', 'foe_2'] as const;
      for (let t = 0; t < cast1Targets.length; t += 1) {
        for (let hit = 0; hit < 2; hit += 1) {
          aoeResetDir.trigger(
            makeEvent({
              id: `r32_5_aoe_r1_${cast2FirstTarget}_${t}_${hit}`,
              kind: 'crit',
              sourceId: 'ally_1',
              targetId: cast1Targets[t]!,
            }),
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeFront,
              element: 'water',
              isAoe: true,
              aoeTargetIndex: t,
              aoeTargetCount: 2,
              delayMs: hit * 45,
              multiHitIndex: hit,
              multiHitTotal: 2,
            },
          );
        }
      }
      expect(getInternals(aoeResetDir).pendingHitstops.length).toBe(0);

      // Immediate AoE Cast 2 at t=0: neutral wave-0 -> crit wave-1 across [cast2FirstTarget, foe_3]
      const cast2Targets = [cast2FirstTarget, 'foe_3'] as const;
      for (let t = 0; t < cast2Targets.length; t += 1) {
        for (let hit = 0; hit < 2; hit += 1) {
          aoeResetDir.trigger(
            makeEvent({
              id: `r32_5_aoe_r2_${cast2FirstTarget}_${t}_${hit}`,
              kind: hit === 0 ? 'hit' : 'crit',
              sourceId: 'ally_1',
              targetId: cast2Targets[t]!,
            }),
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeFront,
              element: 'water',
              isAoe: true,
              aoeTargetIndex: t,
              aoeTargetCount: 2,
              delayMs: hit * 45,
              multiHitIndex: hit,
              multiHitTotal: 2,
            },
          );
        }
      }
      expect(
        getInternals(aoeResetDir).pendingHitstops.length,
        `AoE Cast 2 starting on already-seen ${cast2FirstTarget} must reset and earn 1 crit hitstop`,
      ).toBe(1);
    }
  });

  it('handles orphan follow-up crits (multiHitIndex=1 without wave-0) on fresh director and after stale gap without beginTurnStep()', () => {
    // 1. Fresh director: orphan idx=1 earns 1 crit hitstop; idx=2 is suppressed
    const freshDir = new BattleVfxDirector();
    freshDir.trigger(makeEvent({ id: 'r32_5_orphan_fresh_1', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 45,
      multiHitIndex: 1,
      multiHitTotal: 3,
    });
    freshDir.trigger(makeEvent({ id: 'r32_5_orphan_fresh_2', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 90,
      multiHitIndex: 2,
      multiHitTotal: 3,
    });
    expect(getInternals(freshDir).pendingHitstops.length).toBe(1);
    expect(getInternals(freshDir).pendingHitstops[0]).toEqual({
      delayRemainingMs: 45,
      durationMs: VFX_TIMING_MS.hitstopCrit,
    });

    // 2. Stale previous cast (5s later without beginTurnStep()): orphan idx=1 must NOT be suppressed
    const staleDir = new BattleVfxDirector();
    for (let i = 0; i < 2; i += 1) {
      staleDir.trigger(makeEvent({ id: `r32_5_orphan_prev_${i}`, kind: 'crit' }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'earth',
        delayMs: i * 45,
        multiHitIndex: i,
        multiHitTotal: 2,
      });
    }
    expect(staleDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(getInternals(staleDir).pendingHitstops.length).toBe(0);

    // Advance 5 seconds WITHOUT calling beginTurnStep()
    staleDir.update(5);
    expect(staleDir.getHitstopRemainingMs()).toBe(0);

    staleDir.trigger(makeEvent({ id: 'r32_5_orphan_stale_1', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 45,
      multiHitIndex: 1,
      multiHitTotal: 3,
    });
    staleDir.trigger(makeEvent({ id: 'r32_5_orphan_stale_2', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 90,
      multiHitIndex: 2,
      multiHitTotal: 3,
    });
    expect(getInternals(staleDir).pendingHitstops.length).toBe(1);
    expect(getInternals(staleDir).pendingHitstops[0]).toEqual({
      delayRemainingMs: 45,
      durationMs: VFX_TIMING_MS.hitstopCrit,
    });

    // 3. Backward-clock orphan follow-up (hitStartClockMs < existing.startClockMs - 30) resets cleanly too
    const backwardDir = new BattleVfxDirector();
    backwardDir.trigger(makeEvent({ id: 'r32_5_orphan_bw_0', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 200,
      multiHitIndex: 0,
      multiHitTotal: 2,
    });
    expect(getInternals(backwardDir).pendingHitstops.length).toBe(1);
    backwardDir.trigger(makeEvent({ id: 'r32_5_orphan_bw_1', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 45,
      multiHitIndex: 1,
      multiHitTotal: 3,
    });
    backwardDir.trigger(makeEvent({ id: 'r32_5_orphan_bw_2', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 90,
      multiHitIndex: 2,
      multiHitTotal: 3,
    });
    expect(getInternals(backwardDir).pendingHitstops.length).toBe(2);
    expect(getInternals(backwardDir).pendingHitstops[1]).toEqual({
      delayRemainingMs: 45,
      durationMs: VFX_TIMING_MS.hitstopCrit,
    });
  });

  it('resets burst tracking across back-to-back multi-hit casts even without beginTurnStep(), and on beginTurnStep()/clear()', () => {
    const dir = new BattleVfxDirector();

    // Cast 1: 2-hit all-crit
    for (let i = 0; i < 2; i += 1) {
      dir.trigger(
        makeEvent({ id: `r32_5_c1_${i}`, kind: 'crit' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'earth',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 2,
        },
      );
    }
    expect(dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(getInternals(dir).pendingHitstops.length).toBe(0);

    // Advance 500ms WITHOUT calling beginTurnStep()
    dir.update(0.5);
    expect(dir.getHitstopRemainingMs()).toBe(0);

    // Cast 2: hit #0 (neutral) -> crit #1 -> crit #2: hit #0 must reset key so crit #1 earns 1 hitstop, crit #2 gets 0
    dir.trigger(
      makeEvent({ id: 'r32_5_c2_0', kind: 'hit', effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'earth',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 3,
      },
    );
    dir.trigger(
      makeEvent({ id: 'r32_5_c2_1', kind: 'crit' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'earth',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 3,
      },
    );
    dir.trigger(
      makeEvent({ id: 'r32_5_c2_2', kind: 'crit' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'earth',
        delayMs: 90,
        multiHitIndex: 2,
        multiHitTotal: 3,
      },
    );
    expect(dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
    expect(getInternals(dir).pendingHitstops.length).toBe(1);

    // Also works for immediate back-to-back Cast 3 WITHOUT update() or beginTurnStep()
    dir.beginTurnStep();
    expect(getInternals(dir).multiHitCritHitstopBursts?.size).toBe(0);

    dir.trigger(
      makeEvent({ id: 'r32_5_c3_a0', kind: 'crit' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    dir.trigger(
      makeEvent({ id: 'r32_5_c3_a1', kind: 'crit' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    expect(getInternals(dir).pendingHitstops.length).toBe(0);

    // Immediate next cast on same director at t=0 (sawFollowUp=true forces reset)
    dir.trigger(
      makeEvent({ id: 'r32_5_c3_b0', kind: 'hit', effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    dir.trigger(
      makeEvent({ id: 'r32_5_c3_b1', kind: 'crit' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    expect(getInternals(dir).pendingHitstops.length).toBe(1);

    dir.clear();
    expect(getInternals(dir).multiHitCritHitstopBursts?.size).toBe(0);
  });

  it('handles omitted sourceId and omitted sourceId+targetId via clean fallback keys', () => {
    for (const pair of [
      { label: 'targetId fallback', sourceId: null, targetId: 'foe_1' },
      { label: 'global fallback', sourceId: null, targetId: null },
    ] as const) {
      const dir = new BattleVfxDirector();
      for (let i = 0; i < 3; i += 1) {
        dir.trigger(
          makeEvent({
            id: `r32_5_anon_${pair.label}_${i}`,
            kind: 'crit',
            sourceId: pair.sourceId,
            targetId: pair.targetId,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'metal',
            delayMs: i * 80,
            multiHitIndex: i,
            multiHitTotal: 3,
          },
        );
      }
      expect(dir.getHitstopRemainingMs(), `${pair.label}: hit #0 crit hitstop`).toBe(
        VFX_TIMING_MS.hitstopCrit,
      );
      expect(getInternals(dir).pendingHitstops.length, `${pair.label}: 0 follow-up hitstops`).toBe(0);
    }
  });

  it('keeps single-hit crits (multiHitTotal omitted or 1) and multi-hit hit #0 scheduling full hitstopCrit', () => {
    // 1. Omitted multiHitTotal
    const singleOmitted = new BattleVfxDirector();
    singleOmitted.trigger(makeEvent({ id: 'r32_5_single_omit', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
    });
    expect(singleOmitted.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);

    // 2. Explicit multiHitTotal = 1
    const singleOne = new BattleVfxDirector();
    singleOne.trigger(makeEvent({ id: 'r32_5_single_1', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      multiHitIndex: 0,
      multiHitTotal: 1,
    });
    expect(singleOne.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);

    // 3. Single-hit delayed crit after a multi-hit crit on same caster still gets full hitstopCrit
    const mixedBeat = new BattleVfxDirector();
    mixedBeat.trigger(makeEvent({ id: 'r32_5_mh_0', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      delayMs: 0,
      multiHitIndex: 0,
      multiHitTotal: 3,
    });
    mixedBeat.trigger(makeEvent({ id: 'r32_5_single_beat1', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      delayMs: 200,
    });
    expect(mixedBeat.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(getInternals(mixedBeat).pendingHitstops.length).toBe(1);
    expect(getInternals(mixedBeat).pendingHitstops[0]).toEqual({
      delayRemainingMs: 200,
      durationMs: VFX_TIMING_MS.hitstopCrit,
    });
  });

  it('preserves 0 hitstop under reducedMotion and calm multi-hit (reducedStimulus)', () => {
    for (const mode of [
      { label: 'reducedMotion', opts: { reducedMotion: true, reducedStimulus: false } },
      { label: 'reducedStimulus', opts: { reducedMotion: false, reducedStimulus: true } },
    ] as const) {
      const dir = new BattleVfxDirector(mode.opts);
      for (let i = 0; i < 3; i += 1) {
        dir.trigger(
          makeEvent({ id: `r32_5_calm_${mode.label}_${i}`, kind: 'crit' }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            delayMs: i * 80,
            multiHitIndex: i,
            multiHitTotal: 3,
          },
        );
      }
      expect(dir.getHitstopRemainingMs(), `${mode.label}: immediate hitstop must be 0`).toBe(0);
      expect(
        getInternals(dir).pendingHitstops.length,
        `${mode.label}: pendingHitstops must be 0`,
      ).toBe(0);
      expect(
        getInternals(dir).multiHitCritHitstopBursts?.size,
        `${mode.label}: multiHitCritHitstopBursts must remain empty`,
      ).toBe(0);

      dir.update(0.08);
      expect(dir.getHitstopRemainingMs(), `${mode.label}: 80ms hitstop must be 0`).toBe(0);
      dir.update(0.08);
      expect(dir.getHitstopRemainingMs(), `${mode.label}: 160ms hitstop must be 0`).toBe(0);
    }
  });

  it('enforces a hard FIFO cap (<= 32) on tracked multi-hit burst keys and clears on setReducedMotion(true)', () => {
    const dir = new BattleVfxDirector();
    for (let i = 0; i < 60; i += 1) {
      dir.trigger(
        makeEvent({ id: `r32_5_cap_${i}`, kind: 'crit', sourceId: `caster_${i}`, targetId: 'foe_1' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 2,
        },
      );
    }

    const bursts = getInternals(dir).multiHitCritHitstopBursts;
    expect(bursts).toBeDefined();
    expect(bursts!.size).toBeLessThanOrEqual(32);
    expect(bursts!.size).toBe(32);

    // Also enforce hard <= 8 cap on tracked wave0Targets for a single AoE multi-hit burst
    const wideAoe = new BattleVfxDirector();
    for (let t = 0; t < 12; t += 1) {
      wideAoe.trigger(
        makeEvent({
          id: `r32_5_wide_${t}`,
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: `foe_${t}`,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          isAoe: true,
          aoeTargetIndex: t,
          aoeTargetCount: 12,
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 2,
        },
      );
    }
    const wideState = getInternals(wideAoe).multiHitCritHitstopBursts?.get('ally_1');
    expect(wideState?.wave0Targets?.length).toBeLessThanOrEqual(8);
    expect(wideState?.wave0Targets?.length).toBe(8);

    dir.setReducedMotion(true);
    expect(bursts!.size).toBe(0);
  });

  it('caps target-outer mixed AoE (foe_1[0]=neutral -> foe_1[1]=crit -> foe_2[0]=advantage) to <= 1 crit-tier hitstop on Beat-0, Beat-1, 80ms stagger, and 3-hit stagger', () => {
    const foes = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    ] as const;

    // 1. Beat-0 (0/45ms): foe_1[0]=neutral -> foe_1[1]=crit -> foe_2[0]=advantage -> foe_2[1]=advantage
    const beat0Dir = new BattleVfxDirector();
    beat0Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_b0_f1_0',
        kind: 'hit',
        effectiveness: 'neutral',
        sourceId: 'ally_1',
        targetId: foes[0].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[0].pos,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    beat0Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_b0_f1_1',
        kind: 'crit',
        effectiveness: 'neutral',
        sourceId: 'ally_1',
        targetId: foes[0].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[0].pos,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    beat0Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_b0_f2_0',
        kind: 'hit',
        effectiveness: 'advantage',
        sourceId: 'ally_1',
        targetId: foes[1].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[1].pos,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 1,
        aoeTargetCount: 2,
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    beat0Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_b0_f2_1',
        kind: 'hit',
        effectiveness: 'advantage',
        sourceId: 'ally_1',
        targetId: foes[1].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[1].pos,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 1,
        aoeTargetCount: 2,
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    expect(beat0Dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
    expect(getInternals(beat0Dir).pendingHitstops).toEqual([
      { delayRemainingMs: 45, durationMs: VFX_TIMING_MS.hitstopCrit },
    ]);

    // 2. Beat-1 (200/245ms): foe_1[0]=neutral -> foe_1[1]=crit -> foe_2[0]=advantage -> foe_2[1]=advantage
    const beat1Dir = new BattleVfxDirector();
    beat1Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_b1_f1_0',
        kind: 'hit',
        effectiveness: 'neutral',
        sourceId: 'ally_1',
        targetId: foes[0].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[0].pos,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 200,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    beat1Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_b1_f1_1',
        kind: 'crit',
        effectiveness: 'neutral',
        sourceId: 'ally_1',
        targetId: foes[0].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[0].pos,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 245,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    beat1Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_b1_f2_0',
        kind: 'hit',
        effectiveness: 'advantage',
        sourceId: 'ally_1',
        targetId: foes[1].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[1].pos,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 1,
        aoeTargetCount: 2,
        delayMs: 200,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    beat1Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_b1_f2_1',
        kind: 'hit',
        effectiveness: 'advantage',
        sourceId: 'ally_1',
        targetId: foes[1].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[1].pos,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 1,
        aoeTargetCount: 2,
        delayMs: 245,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    const beat1CritCount = getInternals(beat1Dir).pendingHitstops.filter(
      (h) => h.durationMs >= VFX_TIMING_MS.hitstopCrit,
    ).length;
    expect(beat1Dir.getHitstopRemainingMs()).toBe(0);
    expect(beat1CritCount).toBe(1);
    expect(getInternals(beat1Dir).pendingHitstops).toEqual([
      { delayRemainingMs: 200, durationMs: VFX_TIMING_MS.hitstopLight },
      { delayRemainingMs: 245, durationMs: VFX_TIMING_MS.hitstopCrit },
    ]);

    // 3. 80ms stagger (0/80ms): must NOT produce 150ms double-crit freeze
    const stagger80Dir = new BattleVfxDirector();
    stagger80Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_s80_f1_0',
        kind: 'hit',
        effectiveness: 'neutral',
        sourceId: 'ally_1',
        targetId: foes[0].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[0].pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    stagger80Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_s80_f1_1',
        kind: 'crit',
        effectiveness: 'neutral',
        sourceId: 'ally_1',
        targetId: foes[0].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[0].pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 80,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    stagger80Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_s80_f2_0',
        kind: 'hit',
        effectiveness: 'advantage',
        sourceId: 'ally_1',
        targetId: foes[1].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[1].pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 1,
        aoeTargetCount: 2,
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    stagger80Dir.trigger(
      makeEvent({
        id: 'r32_5_v3_s80_f2_1',
        kind: 'crit',
        effectiveness: 'advantage',
        sourceId: 'ally_1',
        targetId: foes[1].id,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foes[1].pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetIndex: 1,
        aoeTargetCount: 2,
        delayMs: 80,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    expect(stagger80Dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
    expect(getInternals(stagger80Dir).pendingHitstops).toEqual([
      { delayRemainingMs: 80, durationMs: VFX_TIMING_MS.hitstopCrit },
    ]);
    let frozen80Ms = 0;
    for (let step = 0; step < 20; step += 1) {
      const before = stagger80Dir.getHitstopRemainingMs();
      stagger80Dir.update(0.01);
      frozen80Ms += Math.min(before, 10);
    }
    expect(frozen80Ms).toBeCloseTo(VFX_TIMING_MS.hitstopLight + VFX_TIMING_MS.hitstopCrit, 4);

    // 4. 3-hit stagger (0/45/90ms): foe_1[0]=neutral, foe_1[1]=neutral, foe_1[2]=crit -> foe_2[0]=advantage
    const stagger3HitDir = new BattleVfxDirector();
    for (let hit = 0; hit < 3; hit += 1) {
      stagger3HitDir.trigger(
        makeEvent({
          id: `r32_5_v3_3h_f1_${hit}`,
          kind: hit === 2 ? 'crit' : 'hit',
          effectiveness: 'neutral',
          sourceId: 'ally_1',
          targetId: foes[0].id,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: foes[0].pos,
          element: 'fire',
          skillTier: 'heavy',
          isAoe: true,
          aoeTargetIndex: 0,
          aoeTargetCount: 2,
          delayMs: hit * 45,
          multiHitIndex: hit,
          multiHitTotal: 3,
        },
      );
    }
    for (let hit = 0; hit < 3; hit += 1) {
      stagger3HitDir.trigger(
        makeEvent({
          id: `r32_5_v3_3h_f2_${hit}`,
          kind: hit === 0 ? 'hit' : 'crit',
          effectiveness: 'advantage',
          sourceId: 'ally_1',
          targetId: foes[1].id,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: foes[1].pos,
          element: 'fire',
          skillTier: 'heavy',
          isAoe: true,
          aoeTargetIndex: 1,
          aoeTargetCount: 2,
          delayMs: hit * 45,
          multiHitIndex: hit,
          multiHitTotal: 3,
        },
      );
    }
    expect(stagger3HitDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
    expect(getInternals(stagger3HitDir).pendingHitstops).toEqual([
      { delayRemainingMs: 90, durationMs: VFX_TIMING_MS.hitstopCrit },
    ]);
    let frozen3HitMs = 0;
    for (let step = 0; step < 22; step += 1) {
      const before = stagger3HitDir.getHitstopRemainingMs();
      stagger3HitDir.update(0.01);
      frozen3HitMs += Math.min(before, 10);
    }
    expect(frozen3HitMs).toBeCloseTo(VFX_TIMING_MS.hitstopLight + VFX_TIMING_MS.hitstopCrit, 4);
  });

  it('suppresses redundant wave-0 Beat-1 (200/245ms) pendingHitstops on mixed target-outer AoE (foe_1[0]=crit, foe_2[0]=hit, foe_3[0]=hit)', () => {
    const foes = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { id: 'foe_3', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    ] as const;

    const mixedBeat1Dir = new BattleVfxDirector();
    for (let t = 0; t < foes.length; t += 1) {
      const foe = foes[t]!;
      for (let hit = 0; hit < 2; hit += 1) {
        const kind: BattleEventKind = t === 0 && hit === 0 ? 'crit' : 'hit';
        mixedBeat1Dir.trigger(
          makeEvent({
            id: `r32_5_v3_b1mix_${t}_${hit}`,
            kind,
            effectiveness: 'neutral',
            sourceId: 'ally_1',
            targetId: foe.id,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foe.pos,
            element: 'metal',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetIndex: t,
            aoeTargetCount: foes.length,
            delayMs: 200 + hit * 45,
            multiHitIndex: hit,
            multiHitTotal: 2,
          },
        );
      }
    }
    expect(mixedBeat1Dir.getHitstopRemainingMs()).toBe(0);
    expect(getInternals(mixedBeat1Dir).pendingHitstops.length).toBe(1);
    expect(getInternals(mixedBeat1Dir).pendingHitstops[0]).toEqual({
      delayRemainingMs: 200,
      durationMs: VFX_TIMING_MS.hitstopCrit,
    });

    // Also verify all-neutral Beat-1 AoE collapses 3 targets into 1 light pendingHitstop
    const neutralBeat1Dir = new BattleVfxDirector();
    for (let t = 0; t < foes.length; t += 1) {
      const foe = foes[t]!;
      for (let hit = 0; hit < 2; hit += 1) {
        neutralBeat1Dir.trigger(
          makeEvent({
            id: `r32_5_v3_b1neu_${t}_${hit}`,
            kind: 'hit',
            effectiveness: 'neutral',
            sourceId: 'ally_1',
            targetId: foe.id,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foe.pos,
            element: 'metal',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetIndex: t,
            aoeTargetCount: foes.length,
            delayMs: 200 + hit * 45,
            multiHitIndex: hit,
            multiHitTotal: 2,
          },
        );
      }
    }
    expect(neutralBeat1Dir.getHitstopRemainingMs()).toBe(0);
    expect(getInternals(neutralBeat1Dir).pendingHitstops.length).toBe(1);
    expect(getInternals(neutralBeat1Dir).pendingHitstops[0]).toEqual({
      delayRemainingMs: 200,
      durationMs: VFX_TIMING_MS.hitstopLight,
    });
  });

  it('caps target-outer advantage->crit and late-target wave-0 crit AoE cascades to exactly 1 crit-tier hitstop', () => {
    const foes = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { id: 'foe_3', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    ] as const;

    // 1. Target-outer foe_1[0]=advantage -> foe_2[0]=crit (with crit follow-ups) on Beat-0 & Beat-1
    for (const baseDelay of [0, 200] as const) {
      const advToCritDir = new BattleVfxDirector();
      for (let t = 0; t < 2; t += 1) {
        const foe = foes[t]!;
        for (let hit = 0; hit < 2; hit += 1) {
          const isWave0Adv = t === 0 && hit === 0;
          advToCritDir.trigger(
            makeEvent({
              id: `r32_5_v3_a2c_${baseDelay}_${t}_${hit}`,
              kind: isWave0Adv ? 'hit' : 'crit',
              effectiveness: isWave0Adv ? 'advantage' : 'neutral',
              sourceId: 'ally_1',
              targetId: foe.id,
            }),
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: foe.pos,
              element: 'water',
              skillTier: 'heavy',
              isAoe: true,
              aoeTargetIndex: t,
              aoeTargetCount: 2,
              delayMs: baseDelay + hit * 45,
              multiHitIndex: hit,
              multiHitTotal: 2,
            },
          );
        }
      }
      if (baseDelay === 0) {
        expect(advToCritDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
        expect(getInternals(advToCritDir).pendingHitstops.length).toBe(0);
      } else {
        expect(advToCritDir.getHitstopRemainingMs()).toBe(0);
        expect(getInternals(advToCritDir).pendingHitstops).toEqual([
          { delayRemainingMs: 200, durationMs: VFX_TIMING_MS.hitstopCrit },
        ]);
      }
    }

    // 2. Target-outer foe_1[0]=neutral, foe_1[1]=hit -> foe_2[0]=crit -> foe_2[1]/foe_3[0]/foe_3[1]=crit
    for (const baseDelay of [0, 200] as const) {
      const lateCritDir = new BattleVfxDirector();
      for (let t = 0; t < foes.length; t += 1) {
        const foe = foes[t]!;
        for (let hit = 0; hit < 2; hit += 1) {
          const kind: BattleEventKind = t === 0 ? 'hit' : 'crit';
          lateCritDir.trigger(
            makeEvent({
              id: `r32_5_v3_late_${baseDelay}_${t}_${hit}`,
              kind,
              effectiveness: 'neutral',
              sourceId: 'ally_1',
              targetId: foe.id,
            }),
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: foe.pos,
              element: 'fire',
              skillTier: 'heavy',
              isAoe: true,
              aoeTargetIndex: t,
              aoeTargetCount: foes.length,
              delayMs: baseDelay + hit * 45,
              multiHitIndex: hit,
              multiHitTotal: 2,
            },
          );
        }
      }
      if (baseDelay === 0) {
        expect(lateCritDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
        expect(getInternals(lateCritDir).pendingHitstops.length).toBe(0);
      } else {
        expect(lateCritDir.getHitstopRemainingMs()).toBe(0);
        const critEntries = getInternals(lateCritDir).pendingHitstops.filter(
          (h) => h.durationMs >= VFX_TIMING_MS.hitstopCrit,
        );
        expect(critEntries).toEqual([
          { delayRemainingMs: 200, durationMs: VFX_TIMING_MS.hitstopCrit },
        ]);
        let frozenMs = 0;
        for (let step = 0; step < 36; step += 1) {
          const before = lateCritDir.getHitstopRemainingMs();
          lateCritDir.update(0.01);
          frozenMs += Math.min(before, 10);
        }
        expect(frozenMs).toBeCloseTo(VFX_TIMING_MS.hitstopCrit, 4);
      }
    }
  });

  it('preserves claimed wave-0 crit on direct-API AoE with sourceId !== null and targetId === null while still resetting single-target targetId === null casts', () => {
    // 1. Wave-outer direct-API AoE: wave-0 crit -> wave-0 neutral -> wave-1 crit
    const aoeNullTargetWave = new BattleVfxDirector();
    aoeNullTargetWave.trigger(
      makeEvent({ id: 'r32_5_v3_null_w0_0', kind: 'crit', sourceId: 'ally_1', targetId: null }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'wood',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    aoeNullTargetWave.trigger(
      makeEvent({ id: 'r32_5_v3_null_w0_1', kind: 'hit', sourceId: 'ally_1', targetId: null }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        isAoe: true,
        aoeTargetIndex: 1,
        aoeTargetCount: 2,
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    expect(getInternals(aoeNullTargetWave).multiHitCritHitstopBursts?.get('ally_1')?.claimed).toBe(
      true,
    );
    aoeNullTargetWave.trigger(
      makeEvent({ id: 'r32_5_v3_null_w1_0', kind: 'crit', sourceId: 'ally_1', targetId: null }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'wood',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    expect(aoeNullTargetWave.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(getInternals(aoeNullTargetWave).pendingHitstops.length).toBe(0);

    // 2. Target-outer direct-API AoE with targetId === null: foe_A[0]=crit, foe_A[1]=crit -> foe_B[0]=hit, foe_B[1]=crit
    const aoeNullTargetOuter = new BattleVfxDirector();
    for (let t = 0; t < 2; t += 1) {
      for (let hit = 0; hit < 2; hit += 1) {
        aoeNullTargetOuter.trigger(
          makeEvent({
            id: `r32_5_v3_null_to_${t}_${hit}`,
            kind: t === 1 && hit === 0 ? 'hit' : 'crit',
            sourceId: 'ally_1',
            targetId: null,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: t === 0 ? BATTLE_STAGE_SLOTS.foeFront : BATTLE_STAGE_SLOTS.foeBackSlots[0],
            element: 'wood',
            isAoe: true,
            aoeTargetIndex: t,
            aoeTargetCount: 2,
            delayMs: hit * 45,
            multiHitIndex: hit,
            multiHitTotal: 2,
          },
        );
      }
    }
    expect(aoeNullTargetOuter.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(getInternals(aoeNullTargetOuter).multiHitCritHitstopBursts?.get('ally_1')?.claimed).toBe(
      true,
    );
    expect(getInternals(aoeNullTargetOuter).pendingHitstops.length).toBe(0);

    // 3. Single-target (isAoe=false) with targetId === null MUST still reset cleanly on immediate back-to-back casts
    const stNullTarget = new BattleVfxDirector();
    for (let i = 0; i < 2; i += 1) {
      stNullTarget.trigger(
        makeEvent({
          id: `r32_5_v3_stnull_c1_${i}`,
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: null,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 2,
        },
      );
    }
    expect(getInternals(stNullTarget).pendingHitstops.length).toBe(0);

    stNullTarget.trigger(
      makeEvent({
        id: 'r32_5_v3_stnull_c2_0',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: null,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    stNullTarget.trigger(
      makeEvent({
        id: 'r32_5_v3_stnull_c2_1',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: null,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    expect(getInternals(stNullTarget).pendingHitstops).toEqual([
      { delayRemainingMs: 45, durationMs: VFX_TIMING_MS.hitstopCrit },
    ]);
  });

  it('does not let an orphan multiHitIndex=1 follow-up suppress a real wave-0 light hit at the same clock', () => {
    // 1. Fresh orphan crit (idx=1, isAoe=true, targetId='foe_1', delay=45) -> real wave-0 light hit (targetId='foe_2', delay=45)
    const orphanCritDir = new BattleVfxDirector();
    orphanCritDir.trigger(
      makeEvent({
        id: 'r32_5_v3_orph_c1',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'earth',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    orphanCritDir.trigger(
      makeEvent({
        id: 'r32_5_v3_orph_w0',
        kind: 'hit',
        effectiveness: 'neutral',
        sourceId: 'ally_1',
        targetId: 'foe_2',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'earth',
        isAoe: true,
        aoeTargetIndex: 1,
        aoeTargetCount: 2,
        delayMs: 45,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    expect(getInternals(orphanCritDir).pendingHitstops).toEqual([
      { delayRemainingMs: 45, durationMs: VFX_TIMING_MS.hitstopCrit },
      { delayRemainingMs: 45, durationMs: VFX_TIMING_MS.hitstopLight },
    ]);

    // 2. Fresh orphan crit with targetId=null (idx=1, isAoe=true, delay=45) -> real wave-0 light hit (targetId=null, delay=45)
    const orphanNullDir = new BattleVfxDirector();
    orphanNullDir.trigger(
      makeEvent({
        id: 'r32_5_v3_orph_null_c1',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: null,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'earth',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    orphanNullDir.trigger(
      makeEvent({
        id: 'r32_5_v3_orph_null_w0',
        kind: 'hit',
        effectiveness: 'neutral',
        sourceId: 'ally_1',
        targetId: null,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'earth',
        isAoe: true,
        aoeTargetIndex: 1,
        aoeTargetCount: 2,
        delayMs: 45,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    expect(getInternals(orphanNullDir).pendingHitstops).toEqual([
      { delayRemainingMs: 45, durationMs: VFX_TIMING_MS.hitstopCrit },
      { delayRemainingMs: 45, durationMs: VFX_TIMING_MS.hitstopLight },
    ]);

    // 3. Stale-burst orphan non-crit (markMultiHitFollowUpSeen, idx=1, isAoe=true, delay=0) -> real wave-0 light hit at delay=0
    const orphanStaleHitDir = new BattleVfxDirector();
    orphanStaleHitDir.trigger(
      makeEvent({
        id: 'r32_5_v3_orph_prev',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'earth',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    orphanStaleHitDir.update(5);
    expect(orphanStaleHitDir.getHitstopRemainingMs()).toBe(0);

    orphanStaleHitDir.trigger(
      makeEvent({
        id: 'r32_5_v3_orph_stale_f1',
        kind: 'hit',
        effectiveness: 'neutral',
        sourceId: 'ally_1',
        targetId: 'foe_1',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'earth',
        isAoe: true,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        delayMs: 0,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    orphanStaleHitDir.trigger(
      makeEvent({
        id: 'r32_5_v3_orph_stale_w0',
        kind: 'hit',
        effectiveness: 'neutral',
        sourceId: 'ally_1',
        targetId: 'foe_2',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'earth',
        isAoe: true,
        aoeTargetIndex: 1,
        aoeTargetCount: 2,
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    expect(orphanStaleHitDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
  });
});
