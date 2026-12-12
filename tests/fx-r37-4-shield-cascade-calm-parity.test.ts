import { describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS, type Point2D } from '../src/render/coords';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  targetId: string | null;
  sourceId?: string | null;
  isMultiHitFollowUpShield?: boolean;
}

interface InternalParticleSlot {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  isMultiHitFollowUp?: boolean;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticleSlot[];
  activeParticleCount: number;
  multiHitShieldBurstCount?: number;
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function getActiveParticles(dir: BattleVfxDirector): InternalParticleSlot[] {
  return getInternals(dir).particles.filter((p) => p !== undefined && p.active);
}

function countActiveParticlesByKind(dir: BattleVfxDirector, kind: string): number {
  return getActiveParticles(dir).filter((p) => p.kind === kind).length;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 18,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

function evictShieldOverlaysVia24Cap(dir: BattleVfxDirector): void {
  // Priority 4 (`bind_attempt`) strictly outranks priority 3 (`shield_absorb` / `shield_pierce`)
  // in `pushStageEffect`, genuinely evicting Hit #0's shield overlay at the 24-slot cap.
  for (let i = 0; i < 24; i += 1) {
    dir.trigger(
      makeEvent({
        id: `r37_4_cap_evict_${i}`,
        kind: 'bind_attempt',
        sourceId: 'ally_evict',
        targetId: `evict_target_${i}`,
        value: 0,
      }),
      {
        targetPos: { x: 200 + (i % 6) * 140, y: 180 + Math.floor(i / 6) * 90 },
        bindChancePct: 45,
        delayMs: 0,
      },
    );
  }
}

describe('[R37-4][P1] Calm-mode multi-hit shield particle parity across >180ms staggers, 24-cap eviction, expiry, and live toggle', () => {
  it('Scenario A: caps reducedStimulus >180ms staggered 3-hit shield_absorb & shield_pierce (0/220/440ms) to 4 shield particles (12 total)', () => {
    const calmOpts = { reducedMotion: false, reducedStimulus: true, maxParticles: 96 } as const;
    const delays = [0, 220, 440] as const;

    // 1. shield_absorb across 0 / 220 / 440ms (mixed hit/crit)
    const absDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < delays.length; i += 1) {
      absDir.trigger(
        makeEvent({
          id: `r37_4_a_abs_${i}`,
          kind: i === 2 ? 'crit' : 'hit',
          value: 0,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: delays[i],
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: 20,
        },
      );
    }
    expect(
      countActiveParticlesByKind(absDir, 'shard'),
      'reducedStimulus 0/220/440ms shield_absorb must emit strictly 4 shard particles (not 12)',
    ).toBe(4);
    expect(
      absDir.getActiveParticleCount(),
      'reducedStimulus 0/220/440ms shield_absorb total active particles must stay 12 (8 elemental + 4 shard)',
    ).toBe(12);

    // 2. shield_pierce across 0 / 220 / 440ms
    const prcDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < delays.length; i += 1) {
      prcDir.trigger(
        makeEvent({
          id: `r37_4_a_prc_${i}`,
          kind: 'hit',
          value: 24,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: delays[i],
          multiHitIndex: i,
          multiHitTotal: 3,
          piercesShield: true,
        },
      );
    }
    expect(
      countActiveParticlesByKind(prcDir, 'metal_gleam'),
      'reducedStimulus 0/220/440ms shield_pierce must emit strictly 4 metal_gleam particles (not 12)',
    ).toBe(4);
    expect(
      prcDir.getActiveParticleCount(),
      'reducedStimulus 0/220/440ms shield_pierce total active particles must stay 12 (8 elemental + 4 metal_gleam)',
    ).toBe(12);

    // 3. Locked uni_rubble_ward contract (Hit #0 unshielded -> Hit #1 & #2 shielded) at BOTH 0ms AND 0/220/440ms
    for (const wardDelays of [
      [0, 0, 0],
      [0, 220, 440],
    ] as const) {
      const wardDir = new BattleVfxDirector(calmOpts);
      for (let i = 0; i < 3; i += 1) {
        wardDir.trigger(
          makeEvent({
            id: `r37_4_a_ward_${wardDelays[1]}_${i}`,
            kind: 'hit',
            value: i === 0 ? 14 : 6,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            delayMs: wardDelays[i],
            multiHitIndex: i,
            multiHitTotal: 3,
            shieldAbsorbed: i === 0 ? 0 : 7,
          },
        );
      }
      expect(
        countActiveParticlesByKind(wardDir, 'shard'),
        `uni_rubble_ward (${wardDelays.join('/')}ms): Hit #1 first shield emits 4 shards, Hit #2 emits 0`,
      ).toBe(4);
      expect(wardDir.getActiveParticleCount()).toBe(12);
    }
  });

  it('Scenario B: suppresses duplicate shield particles after 24-cap eviction or after Hit #0 finishes and expires', () => {
    const calmOpts = { reducedMotion: false, reducedStimulus: true, maxParticles: 96 } as const;

    // B-1a. Genuine 24-cap eviction for shield_absorb
    const evictAbsDir = new BattleVfxDirector(calmOpts);
    evictAbsDir.trigger(
      makeEvent({ id: 'r37_4_b_evict_abs_0', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 3,
        shieldAbsorbed: 20,
      },
    );
    expect(countActiveParticlesByKind(evictAbsDir, 'shard')).toBe(4);
    evictShieldOverlaysVia24Cap(evictAbsDir);
    expect(
      getInternals(evictAbsDir).stageEffects.filter((fx) => fx.kind === 'shield_absorb'),
      'Hit #0 shield_absorb genuinely evicted at 24-slot cap',
    ).toHaveLength(0);
    const shardsBeforeEvictFollow = countActiveParticlesByKind(evictAbsDir, 'shard');

    for (let i = 1; i <= 2; i += 1) {
      evictAbsDir.trigger(
        makeEvent({ id: `r37_4_b_evict_abs_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: 20,
        },
      );
    }
    expect(
      countActiveParticlesByKind(evictAbsDir, 'shard') - shardsBeforeEvictFollow,
      'follow-up Hit #1/#2 after 24-cap eviction must emit 0 duplicate shard particles',
    ).toBe(0);

    // B-1b. Genuine 24-cap eviction for shield_pierce
    const evictPrcDir = new BattleVfxDirector(calmOpts);
    evictPrcDir.trigger(
      makeEvent({ id: 'r37_4_b_evict_prc_0', kind: 'hit', value: 24 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
        piercesShield: true,
      },
    );
    expect(countActiveParticlesByKind(evictPrcDir, 'metal_gleam')).toBe(4);
    evictShieldOverlaysVia24Cap(evictPrcDir);
    expect(
      getInternals(evictPrcDir).stageEffects.filter((fx) => fx.kind === 'shield_pierce'),
      'Hit #0 shield_pierce genuinely evicted at 24-slot cap',
    ).toHaveLength(0);
    const sparksBeforeEvictFollow = countActiveParticlesByKind(evictPrcDir, 'metal_gleam');

    evictPrcDir.trigger(
      makeEvent({ id: 'r37_4_b_evict_prc_1', kind: 'hit', value: 24 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
        piercesShield: true,
      },
    );
    expect(
      countActiveParticlesByKind(evictPrcDir, 'metal_gleam') - sparksBeforeEvictFollow,
      'follow-up shield_pierce after 24-cap eviction must emit 0 duplicate metal_gleam particles',
    ).toBe(0);

    // B-2a. Hit #0 shield_absorb expires via update(0.35) (> 320ms duration) before same-cast Hit #1 arrives
    const expAbsDir = new BattleVfxDirector(calmOpts);
    expAbsDir.trigger(
      makeEvent({ id: 'r37_4_b_exp_abs_0', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
        shieldAbsorbed: 20,
      },
    );
    expect(countActiveParticlesByKind(expAbsDir, 'shard')).toBe(4);
    expAbsDir.update(0.35);
    expect(
      getInternals(expAbsDir).stageEffects.filter((fx) => fx.kind === 'shield_absorb'),
      'Hit #0 shield_absorb finished & expired after 350ms (> 320ms)',
    ).toHaveLength(0);
    const shardsBeforeExpiredFollow = countActiveParticlesByKind(expAbsDir, 'shard');

    expAbsDir.trigger(
      makeEvent({ id: 'r37_4_b_exp_abs_1', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 1,
        multiHitTotal: 2,
        shieldAbsorbed: 20,
      },
    );
    expect(
      countActiveParticlesByKind(expAbsDir, 'shard') - shardsBeforeExpiredFollow,
      'same-cast Hit #1 after Hit #0 shield_absorb expired must emit 0 duplicate shards',
    ).toBe(0);

    // B-2b. Hit #0 shield_pierce expires via update(0.40) (> 360ms duration) before same-cast Hit #1 arrives
    const expPrcDir = new BattleVfxDirector(calmOpts);
    expPrcDir.trigger(
      makeEvent({ id: 'r37_4_b_exp_prc_0', kind: 'hit', value: 24 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
        piercesShield: true,
      },
    );
    expect(countActiveParticlesByKind(expPrcDir, 'metal_gleam')).toBe(4);
    expPrcDir.update(0.4);
    expect(
      getInternals(expPrcDir).stageEffects.filter((fx) => fx.kind === 'shield_pierce'),
      'Hit #0 shield_pierce finished & expired after 400ms (> 360ms)',
    ).toHaveLength(0);
    const sparksBeforeExpiredFollow = countActiveParticlesByKind(expPrcDir, 'metal_gleam');

    expPrcDir.trigger(
      makeEvent({ id: 'r37_4_b_exp_prc_1', kind: 'hit', value: 24 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 1,
        multiHitTotal: 2,
        piercesShield: true,
      },
    );
    expect(
      countActiveParticlesByKind(expPrcDir, 'metal_gleam') - sparksBeforeExpiredFollow,
      'same-cast Hit #1 after Hit #0 shield_pierce expired must emit 0 duplicate metal_gleam sparks',
    ).toBe(0);
  });

  it('Scenario C: live setReducedStimulus(true) matches steady-state 1:1 on 0/220/440ms bursts while protecting uni_rubble_ward Hit #1 and independent casts', () => {
    const delays = [0, 220, 440] as const;

    // C-1a. shield_absorb live toggle parity (0 / 220 / 440ms)
    const steadyAbs = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 96 });
    const liveAbs = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 96 });
    for (let i = 0; i < delays.length; i += 1) {
      const ev = makeEvent({ id: `r37_4_c_abs_${i}`, kind: 'hit', value: 0 });
      const ctx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: delays[i],
        multiHitIndex: i,
        multiHitTotal: 3,
        shieldAbsorbed: 20,
      };
      steadyAbs.trigger(ev, ctx);
      liveAbs.trigger(ev, ctx);
    }
    expect(countActiveParticlesByKind(liveAbs, 'shard')).toBe(12);
    expect(liveAbs.getActiveParticleCount()).toBe(28);

    liveAbs.setReducedStimulus(true);
    expect(
      countActiveParticlesByKind(liveAbs, 'shard'),
      'live setReducedStimulus(true) must prune queued 220/440ms follow-up shards to match steady-state 4',
    ).toBe(countActiveParticlesByKind(steadyAbs, 'shard'));
    expect(countActiveParticlesByKind(liveAbs, 'shard')).toBe(4);
    expect(liveAbs.getActiveParticleCount()).toBe(steadyAbs.getActiveParticleCount());
    expect(liveAbs.getActiveParticleCount()).toBe(12);

    // Idempotent second call + toggle-back never resurrects pruned particles
    liveAbs.setReducedStimulus(true);
    expect(countActiveParticlesByKind(liveAbs, 'shard')).toBe(4);
    liveAbs.setReducedStimulus(false);
    expect(countActiveParticlesByKind(liveAbs, 'shard')).toBe(4);
    expect(liveAbs.getActiveParticleCount()).toBe(12);

    // C-1b. shield_pierce live toggle parity (0 / 220 / 440ms)
    const steadyPrc = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 96 });
    const livePrc = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 96 });
    for (let i = 0; i < delays.length; i += 1) {
      const ev = makeEvent({ id: `r37_4_c_prc_${i}`, kind: 'hit', value: 24 });
      const ctx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: delays[i],
        multiHitIndex: i,
        multiHitTotal: 3,
        piercesShield: true,
      };
      steadyPrc.trigger(ev, ctx);
      livePrc.trigger(ev, ctx);
    }
    expect(countActiveParticlesByKind(livePrc, 'metal_gleam')).toBe(12);
    livePrc.setReducedStimulus(true);
    expect(countActiveParticlesByKind(livePrc, 'metal_gleam')).toBe(
      countActiveParticlesByKind(steadyPrc, 'metal_gleam'),
    );
    expect(countActiveParticlesByKind(livePrc, 'metal_gleam')).toBe(4);
    expect(livePrc.getActiveParticleCount()).toBe(steadyPrc.getActiveParticleCount());

    // C-2. uni_rubble_ward (0 / 220 / 440ms): Hit #1 first shield particles MUST survive live toggle, Hit #2 pruned!
    const steadyWard = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 96 });
    const liveWard = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 96 });
    for (let i = 0; i < delays.length; i += 1) {
      const ev = makeEvent({
        id: `r37_4_c_ward_${i}`,
        kind: 'hit',
        value: i === 0 ? 14 : 6,
      });
      const ctx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: delays[i],
        multiHitIndex: i,
        multiHitTotal: 3,
        shieldAbsorbed: i === 0 ? 0 : 7,
      };
      steadyWard.trigger(ev, ctx);
      liveWard.trigger(ev, ctx);
    }
    expect(countActiveParticlesByKind(liveWard, 'shard')).toBe(8);
    liveWard.setReducedStimulus(true);
    expect(
      countActiveParticlesByKind(liveWard, 'shard'),
      'live setReducedStimulus(true) must preserve uni_rubble_ward Hit #1 first 4 shards while pruning Hit #2',
    ).toBe(4);
    expect(liveWard.getActiveParticleCount()).toBe(steadyWard.getActiveParticleCount());
    expect(liveWard.getActiveParticleCount()).toBe(12);

    // C-3. Independent second cast queued in the same frame MUST preserve its own 4 shield particles on live toggle
    const dualCastDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 96 });
    for (let i = 0; i < 3; i += 1) {
      dualCastDir.trigger(
        makeEvent({ id: `r37_4_c_cast1_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 220,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: 20,
        },
      );
    }
    // Independent Cast 2 by same caster at delayMs = 520 / 740
    for (let i = 0; i < 2; i += 1) {
      dualCastDir.trigger(
        makeEvent({ id: `r37_4_c_cast2_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 520 + i * 220,
          multiHitIndex: i,
          multiHitTotal: 2,
          shieldAbsorbed: 20,
        },
      );
    }
    expect(countActiveParticlesByKind(dualCastDir, 'shard')).toBe(20);
    dualCastDir.setReducedStimulus(true);
    expect(
      countActiveParticlesByKind(dualCastDir, 'shard'),
      'live toggle keeps Cast 1 Hit #0 (4) + Cast 2 Hit #0 (4) = 8 shards and prunes follow-ups',
    ).toBe(8);

    // C-4. Non-uniform stagger (0 / 220 / 265ms): Hit #2 merges into Hit #1 overlay while both Hit #1/#2 queued shards prune cleanly
    const steadyNonUni = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 96,
    });
    const liveNonUni = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: false,
      maxParticles: 96,
    });
    const nonUniDelays = [0, 220, 265] as const;
    for (let i = 0; i < nonUniDelays.length; i += 1) {
      const ev = makeEvent({ id: `r37_4_c_nonuni_${i}`, kind: 'hit', value: 0 });
      const ctx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: nonUniDelays[i],
        multiHitIndex: i,
        multiHitTotal: 3,
        shieldAbsorbed: 20,
      };
      steadyNonUni.trigger(ev, ctx);
      liveNonUni.trigger(ev, ctx);
    }
    liveNonUni.setReducedStimulus(true);
    const steadyNonUniAbs = getInternals(steadyNonUni).stageEffects.filter(
      (fx) => fx.kind === 'shield_absorb',
    );
    const liveNonUniAbs = getInternals(liveNonUni).stageEffects.filter(
      (fx) => fx.kind === 'shield_absorb',
    );
    expect(liveNonUniAbs).toHaveLength(steadyNonUniAbs.length);
    expect(liveNonUniAbs).toHaveLength(2);
    expect(liveNonUniAbs[1]!.durationMs).toBe(365);
    expect(countActiveParticlesByKind(liveNonUni, 'shard')).toBe(4);
    expect(liveNonUni.getActiveParticleCount()).toBe(steadyNonUni.getActiveParticleCount());
  });

  it('Scenario D: preserves zero-starvation independence across next casts, AoE targets, distinct casters, mixed absorb/pierce, and lifecycle resets', () => {
    const calmOpts = { reducedMotion: false, reducedStimulus: true, maxParticles: 96 } as const;

    // D-1. Same caster, sequential multi-hit casts (Cast 1 @0/220/440 -> Cast 2 @0/220/440 with multiHitIndex=0 reset)
    const seqDir = new BattleVfxDirector(calmOpts);
    for (let cast = 0; cast < 2; cast += 1) {
      for (let i = 0; i < 3; i += 1) {
        seqDir.trigger(
          makeEvent({ id: `r37_4_d_seq_${cast}_${i}`, kind: 'hit', value: 0 }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            delayMs: i * 220,
            multiHitIndex: i,
            multiHitTotal: 3,
            shieldAbsorbed: 20,
          },
        );
      }
    }
    expect(
      countActiveParticlesByKind(seqDir, 'shard'),
      'two independent casts by same caster earn 4 + 4 = 8 shards (never starved)',
    ).toBe(8);

    // D-2. AoE 2 targets across 0 / 220 / 440ms: 4 shards per target (8 total, not 4 and not 24)
    const aoeTargets: ReadonlyArray<{ readonly id: string; readonly pos: Point2D }> = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    ];
    const aoeDir = new BattleVfxDirector(calmOpts);
    for (let hitIdx = 0; hitIdx < 3; hitIdx += 1) {
      for (let t = 0; t < aoeTargets.length; t += 1) {
        aoeDir.trigger(
          makeEvent({
            id: `r37_4_d_aoe_${hitIdx}_${t}`,
            kind: 'hit',
            targetId: aoeTargets[t]!.id,
            value: 0,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: aoeTargets[t]!.pos,
            element: 'water',
            skillTier: 'light',
            isAoe: true,
            delayMs: hitIdx * 220,
            multiHitIndex: hitIdx,
            multiHitTotal: 3,
            aoeTargetIndex: t,
            aoeTargetCount: 2,
            aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
            shieldAbsorbed: 18,
          },
        );
      }
    }
    expect(
      countActiveParticlesByKind(aoeDir, 'shard'),
      'calm AoE 2 targets x 3 long-stagger hits emits 4 shards per target = 8 total',
    ).toBe(8);

    // D-3. Distinct casters (ally_1 & ally_2) hitting same foe_1 across 0 / 220 / 440ms
    const casterDir = new BattleVfxDirector(calmOpts);
    const casters = [
      { id: 'ally_1', pos: BATTLE_STAGE_SLOTS.allyFront },
      { id: 'ally_2', pos: BATTLE_STAGE_SLOTS.allyBack },
    ] as const;
    for (const c of casters) {
      for (let i = 0; i < 3; i += 1) {
        casterDir.trigger(
          makeEvent({
            id: `r37_4_d_caster_${c.id}_${i}`,
            kind: 'hit',
            sourceId: c.id,
            targetId: 'foe_1',
            value: 0,
          }),
          {
            sourcePos: c.pos,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            delayMs: i * 220,
            multiHitIndex: i,
            multiHitTotal: 3,
            shieldAbsorbed: 20,
          },
        );
      }
    }
    expect(
      countActiveParticlesByKind(casterDir, 'shard'),
      'two distinct casters each earn 4 shards = 8 total',
    ).toBe(8);

    // D-4. Mixed shield_absorb (Hit #0) + shield_pierce (Hit #1 @220ms, Hit #2 @440ms)
    const mixDir = new BattleVfxDirector(calmOpts);
    mixDir.trigger(
      makeEvent({ id: 'r37_4_d_mix_0', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 3,
        shieldAbsorbed: 20,
      },
    );
    for (let i = 1; i <= 2; i += 1) {
      mixDir.trigger(
        makeEvent({ id: `r37_4_d_mix_${i}`, kind: 'hit', value: 24 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 220,
          multiHitIndex: i,
          multiHitTotal: 3,
          piercesShield: true,
        },
      );
    }
    expect(countActiveParticlesByKind(mixDir, 'shard')).toBe(4);
    expect(countActiveParticlesByKind(mixDir, 'metal_gleam')).toBe(4);

    // D-5. Null sourceId with distinct sourcePos (allyFront vs allyBack) across 0 / 220 / 440ms stays independent
    const nullSrcDir = new BattleVfxDirector(calmOpts);
    for (const pos of [BATTLE_STAGE_SLOTS.allyFront, BATTLE_STAGE_SLOTS.allyBack] as const) {
      for (let i = 0; i < 3; i += 1) {
        nullSrcDir.trigger(
          makeEvent({
            id: `r37_4_d_nullsrc_${pos.x}_${i}`,
            kind: 'hit',
            sourceId: null,
            targetId: 'foe_1',
            value: 0,
          }),
          {
            sourcePos: pos,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            delayMs: i * 220,
            multiHitIndex: i,
            multiHitTotal: 3,
            shieldAbsorbed: 20,
          },
        );
      }
    }
    expect(countActiveParticlesByKind(nullSrcDir, 'shard')).toBe(8);

    // D-6. Cast 1 shielded (0/220/440ms) -> Cast 2 uni_rubble_ward (Hit #0 unshielded, Hit #1/#2 shielded @0/220/440ms)
    const seqWardDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 3; i += 1) {
      seqWardDir.trigger(
        makeEvent({ id: `r37_4_d_sw1_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 220,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: 20,
        },
      );
    }
    expect(countActiveParticlesByKind(seqWardDir, 'shard')).toBe(4);
    for (let i = 0; i < 3; i += 1) {
      seqWardDir.trigger(
        makeEvent({ id: `r37_4_d_sw2_${i}`, kind: 'hit', value: i === 0 ? 14 : 6 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 220,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: i === 0 ? 0 : 7,
        },
      );
    }
    expect(
      countActiveParticlesByKind(seqWardDir, 'shard'),
      'Cast 2 uni_rubble_ward Hit #1 earns fresh 4 shards after Cast 1 (total 8, Hit #2 emits 0)',
    ).toBe(8);
  });

  it('Scenario E: reducedMotion strictly emits 0 particles across >180ms staggers, 24-cap eviction, and post-expiry follow-ups', () => {
    const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false, maxParticles: 96 });
    for (let i = 0; i < 3; i += 1) {
      rmDir.trigger(
        makeEvent({ id: `r37_4_e_abs_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 220,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: 20,
        },
      );
      rmDir.trigger(
        makeEvent({ id: `r37_4_e_prc_${i}`, kind: 'crit', value: 24 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 220,
          multiHitIndex: i,
          multiHitTotal: 3,
          piercesShield: true,
        },
      );
    }
    expect(rmDir.getActiveParticleCount()).toBe(0);
    evictShieldOverlaysVia24Cap(rmDir);
    rmDir.update(0.4);
    rmDir.trigger(
      makeEvent({ id: 'r37_4_e_after', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 1,
        multiHitTotal: 3,
        shieldAbsorbed: 20,
      },
    );
    expect(rmDir.getActiveParticleCount()).toBe(0);
  });

  it('Long-battle 100-cast stress: strictly bounded zero-leak ledger (<= 32 slots), exact 4 shield particles per cast, and clean beginTurnStep()/clear() reset', () => {
    const stressDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 96,
    });
    const internals = getInternals(stressDir);

    for (let cast = 0; cast < 100; cast += 1) {
      const sourceId = `ally_${cast % 50}`;
      const targetId = `foe_${cast % 40}`;
      const isPierce = cast % 2 === 1;
      const particleKind = isPierce ? 'metal_gleam' : 'shard';
      const beforeKindCount = countActiveParticlesByKind(stressDir, particleKind);

      for (let hitIdx = 0; hitIdx < 3; hitIdx += 1) {
        stressDir.trigger(
          makeEvent({
            id: `r37_4_stress_${cast}_${hitIdx}`,
            kind: hitIdx === 2 ? 'crit' : 'hit',
            sourceId,
            targetId,
            value: isPierce ? 22 : 0,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            delayMs: hitIdx * 220,
            multiHitIndex: hitIdx,
            multiHitTotal: 3,
            shieldAbsorbed: isPierce ? 0 : 18,
            piercesShield: isPierce,
          },
        );
      }

      const deltaKindCount = countActiveParticlesByKind(stressDir, particleKind) - beforeKindCount;
      expect(
        deltaKindCount,
        `cast #${cast} (${particleKind}) must emit strictly 4 shield particles`,
      ).toBe(4);
      if (internals.multiHitShieldBurstCount !== undefined) {
        expect(
          internals.multiHitShieldBurstCount,
          `cast #${cast}: ledger occupancy must stay strictly bounded <= 32`,
        ).toBeLessThanOrEqual(32);
      }

      // Advance 1.0s so all queued overlays/particles of this cast expire cleanly before next cast
      for (let step = 0; step < 10; step += 1) {
        stressDir.update(0.1);
      }
      expect(stressDir.getActiveParticleCount()).toBe(0);
    }

    expect(internals.multiHitShieldBurstCount).toBeDefined();
    expect(internals.multiHitShieldBurstCount).toBeGreaterThan(0);
    expect(internals.multiHitShieldBurstCount).toBeLessThanOrEqual(32);

    stressDir.beginTurnStep();
    expect(internals.multiHitShieldBurstCount).toBe(0);

    // Re-populate and verify clear() also resets to 0
    stressDir.trigger(
      makeEvent({ id: 'r37_4_stress_post_step', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
        shieldAbsorbed: 20,
      },
    );
    expect(internals.multiHitShieldBurstCount).toBe(1);

    stressDir.clear();
    expect(internals.multiHitShieldBurstCount).toBe(0);
    expect(stressDir.getActiveParticleCount()).toBe(0);
  });
});
