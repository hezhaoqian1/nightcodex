import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { BossStageDirector } from '../src/render/bossStage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type BossSimEvent, type RunState, type SimEvent } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

interface SceneInterruptAccess {
  bossStageDirector: BossStageDirector;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattle: BattleView | null,
    flush?: boolean,
  ): void;
  dispose(): void;
}

type TestedBossArch = 'f5_abyss_fume' | 'f3_fume' | 'f5_warden_brazier';

function makeBossState(opts: {
  readonly archetypeId: TestedBossArch;
  readonly bossUid: string;
  readonly phase: 1 | 2 | 3;
  readonly tick: number;
  readonly lastEvents: readonly SimEvent[];
  readonly noBattle?: boolean;
}): RunState {
  const base = createRun(2103, {
    starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'echo_well' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const template = base.party.members[0]!;
  const isF5 = opts.archetypeId !== 'f3_fume';
  const speciesId =
    opts.archetypeId === 'f5_warden_brazier' ? 'ember_brazier' : 'corrode_fume';
  const element =
    opts.archetypeId === 'f5_warden_brazier'
      ? opts.phase === 3
        ? ('earth' as const)
        : opts.phase === 2
          ? ('fire' as const)
          : ('metal' as const)
      : opts.archetypeId === 'f5_abyss_fume'
        ? opts.phase === 3
          ? ('wood' as const)
          : opts.phase === 2
            ? ('water' as const)
            : ('fire' as const)
        : ('fire' as const);
  const boss = {
    ...template,
    uid: opts.bossUid,
    speciesId,
    clan: (opts.archetypeId === 'f5_warden_brazier' ? 'ember' : 'corrode') as 'ember' | 'corrode',
    element,
    row: 'front' as const,
    hp: 96,
    maxHp: 220,
    shield: 0,
    weakness: 2,
    statuses: [],
  };

  if (opts.noBattle === true) {
    return {
      ...base,
      floor: isF5 ? 5 : 3,
      tick: opts.tick,
      phase: isF5 ? 'victory' : 'explore',
      battle: null,
      lastEvents: [...opts.lastEvents],
    };
  }

  return {
    ...base,
    floor: isF5 ? 5 : 3,
    tick: opts.tick,
    phase: 'battle',
    battle: {
      encounterId: `enc_${opts.archetypeId}`,
      isBoss: true,
      turn: 4,
      enemies: [boss],
      enemyIntents: [],
      pactTargetUid: boss.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyEnrageStacks: 0,
      skillCooldowns: {},
      awaitingAction: 'player',
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      pactFactors: {
        weakness: 2,
        sameClanCount: 0,
        hostility: 20,
        bondCondition: { kind: 'min_weakness', value: 2 },
        chanceBp: 2400,
        conditionMet: true,
        breakdown: {
          baseBp: 1500,
          weaknessBp: 1400,
          sameClanBp: 0,
          hostilityPenaltyBp: 500,
        },
      },
      bossState: {
        archetypeId: opts.archetypeId,
        bossUid: boss.uid,
        phase: opts.phase,
        maxPhases: isF5 ? 3 : 2,
        phaseThresholdsBp: isF5 ? [7000, 4500] : [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: null,
      },
    },
    lastEvents: [...opts.lastEvents],
  };
}

function triggerInterruptUltimateName(
  scene: SceneInterruptAccess,
  state: RunState,
  prevBattle: BattleView | null,
): string {
  const spy = vi.spyOn(scene.bossStageDirector, 'triggerChargeInterrupt');
  try {
    scene.bossStageDirector.reset();
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    scene.triggerFeedbackForStep(state, vm, prevBattle, true);
    expect(spy).toHaveBeenCalledTimes(1);
    const payload = spy.mock.calls[0]?.[0];
    expect(payload).toBeDefined();
    return payload!.ultimateName;
  } finally {
    spy.mockRestore();
  }
}

describe('R21 #3 [P2]: ExploreScene legacy boss_charge_interrupted .phase fallback parity with liveAdapter', () => {
  it('1) simultaneous [P1->P2, interrupt(no .phase)] without boss_charge_started preserves pre-transition Phase 1 ultimate name (f5_abyss_fume, f3_fume, and f5_warden_brazier P2->P3)', () => {
    const scene = new ExploreScene() as unknown as SceneInterruptAccess;
    try {
      // 1a. f5_abyss_fume: [P1->P2, interrupt(no .phase)] -> Phase 1 「双瘴狙渊」 (NOT Phase 2 「冥渊覆潮」)
      const fumeEvents: SimEvent[] = [
        {
          type: 'boss_phase_changed',
          bossUid: 'boss_f5_fume',
          archetypeId: 'f5_abyss_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 2,
        } satisfies BossSimEvent,
        {
          type: 'boss_charge_interrupted',
          bossUid: 'boss_f5_fume',
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'counter_element',
          selfDamage: 24,
          weaknessApplied: 2,
          vulnerableApplied: 0,
        } satisfies BossSimEvent,
      ];
      const prevP1Vm = projectRunStateToViewModel(
        makeBossState({
          archetypeId: 'f5_abyss_fume',
          bossUid: 'boss_f5_fume',
          phase: 1,
          tick: 10,
          lastEvents: [],
        }),
        { content: CONTENT_PACK },
      );
      const fumeState = makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_f5_fume',
        phase: 2,
        tick: 11,
        lastEvents: fumeEvents,
      });
      expect(triggerInterruptUltimateName(scene, fumeState, null)).toBe('双瘴狙渊');
      expect(triggerInterruptUltimateName(scene, fumeState, prevP1Vm.battle)).toBe('双瘴狙渊');

      // 1b. f3_fume: [P1->P2, interrupt(no .phase)] -> Phase 1 「赤瘴狙阵」 (matches boss-stage-render:1806)
      const f3FumeState = makeBossState({
        archetypeId: 'f3_fume',
        bossUid: 'boss_f3_fume',
        phase: 2,
        tick: 12,
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f3_fume',
            archetypeId: 'f3_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 22,
            spdDelta: 1,
          } satisfies BossSimEvent,
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f3_fume',
            ultimateId: 'fume_blight',
            reason: 'charge_lock',
            selfDamage: 0,
            weaknessApplied: 2,
            vulnerableApplied: 1,
          } satisfies BossSimEvent,
        ],
      });
      expect(triggerInterruptUltimateName(scene, f3FumeState, null)).toBe('赤瘴狙阵');

      // 1c. f5_warden_brazier: [P2->P3, interrupt(no .phase)] -> Phase 2 「焚渊赤炉」 (matches boss-stage-render:2450)
      const brazierState = makeBossState({
        archetypeId: 'f5_warden_brazier',
        bossUid: 'boss_f5_brazier',
        phase: 3,
        tick: 13,
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_brazier',
            archetypeId: 'f5_warden_brazier',
            fromPhase: 2,
            toPhase: 3,
            shieldGained: 36,
            spdDelta: 2,
          } satisfies BossSimEvent,
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f5_brazier',
            ultimateId: 'brazier_cataclysm',
            reason: 'counter_element',
            selfDamage: 16,
            weaknessApplied: 2,
            vulnerableApplied: 2,
          } satisfies BossSimEvent,
        ],
      });
      expect(triggerInterruptUltimateName(scene, brazierState, null)).toBe('焚渊赤炉');

      // 1d. A boss_charge_started AFTER interrupt or BEFORE P1->P2 does NOT promote to toPhase
      const postInterruptChargeState = makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_f5_fume',
        phase: 2,
        tick: 14,
        lastEvents: [
          ...fumeEvents,
          {
            type: 'boss_charge_started',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            element: 'water',
            remainingTurns: 2,
            shieldGained: 44,
            interruptKinds: ['counter_element', 'shield_break'],
          } satisfies BossSimEvent,
        ],
      });
      expect(triggerInterruptUltimateName(scene, postInterruptChargeState, null)).toBe('双瘴狙渊');

      const prePhaseChargeState = makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_f5_fume',
        phase: 2,
        tick: 15,
        lastEvents: [
          {
            type: 'boss_charge_started',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            element: 'fire',
            remainingTurns: 2,
            shieldGained: 30,
            interruptKinds: ['clear_adds'],
          } satisfies BossSimEvent,
          ...fumeEvents,
        ],
      });
      expect(triggerInterruptUltimateName(scene, prePhaseChargeState, null)).toBe('双瘴狙渊');
    } finally {
      scene.dispose();
    }
  });

  it('2) [P1->P2, boss_charge_started, interrupt(no .phase)] resolves Phase 2 ultimate name 「冥渊覆潮」', () => {
    const scene = new ExploreScene() as unknown as SceneInterruptAccess;
    try {
      const prevP1Vm = projectRunStateToViewModel(
        makeBossState({
          archetypeId: 'f5_abyss_fume',
          bossUid: 'boss_f5_fume',
          phase: 1,
          tick: 20,
          lastEvents: [],
        }),
        { content: CONTENT_PACK },
      );
      const state = makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_f5_fume',
        phase: 2,
        tick: 21,
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_fume',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 40,
            spdDelta: 2,
          } satisfies BossSimEvent,
          {
            type: 'boss_charge_started',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            element: 'water',
            remainingTurns: 2,
            shieldGained: 44,
            interruptKinds: ['counter_element', 'shield_break'],
          } satisfies BossSimEvent,
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            reason: 'counter_element',
            selfDamage: 24,
            weaknessApplied: 2,
            vulnerableApplied: 0,
          } satisfies BossSimEvent,
        ],
      });
      expect(triggerInterruptUltimateName(scene, state, null)).toBe('冥渊覆潮');
      expect(triggerInterruptUltimateName(scene, state, prevP1Vm.battle)).toBe('冥渊覆潮');
    } finally {
      scene.dispose();
    }
  });

  it('3) interleaved [P1->P2, interrupt(no .phase), P2->P3] resolves Phase 2 ultimate name 「冥渊覆潮」', () => {
    const scene = new ExploreScene() as unknown as SceneInterruptAccess;
    try {
      const state = makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_f5_fume',
        phase: 3,
        tick: 31,
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_fume',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 40,
            spdDelta: 2,
          } satisfies BossSimEvent,
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            reason: 'shield_break',
            selfDamage: 28,
            weaknessApplied: 2,
            vulnerableApplied: 0,
          } satisfies BossSimEvent,
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_fume',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 2,
            toPhase: 3,
            shieldGained: 24,
            spdDelta: 2,
          } satisfies BossSimEvent,
        ],
      });
      expect(triggerInterruptUltimateName(scene, state, null)).toBe('冥渊覆潮');
    } finally {
      scene.dispose();
    }
  });

  it('4) post-double-phase [P1->P2, P2->P3, interrupt(no .phase)] resolves Phase 3 ultimate name 「破晓毒渊」', () => {
    const scene = new ExploreScene() as unknown as SceneInterruptAccess;
    try {
      const state = makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_f5_fume',
        phase: 3,
        tick: 41,
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_fume',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 40,
            spdDelta: 2,
          } satisfies BossSimEvent,
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_fume',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 2,
            toPhase: 3,
            shieldGained: 24,
            spdDelta: 2,
          } satisfies BossSimEvent,
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            reason: 'counter_element',
            selfDamage: 20,
            weaknessApplied: 2,
            vulnerableApplied: 0,
          } satisfies BossSimEvent,
        ],
      });
      expect(triggerInterruptUltimateName(scene, state, null)).toBe('破晓毒渊');
    } finally {
      scene.dispose();
    }
  });

  it('5) pre-phase [interrupt(no .phase), P1->P2] resolves Phase 1 ultimate name 「双瘴狙渊」', () => {
    const scene = new ExploreScene() as unknown as SceneInterruptAccess;
    try {
      const staleP2Vm = projectRunStateToViewModel(
        makeBossState({
          archetypeId: 'f5_abyss_fume',
          bossUid: 'boss_f5_fume',
          phase: 2,
          tick: 50,
          lastEvents: [],
        }),
        { content: CONTENT_PACK },
      );
      const state = makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_f5_fume',
        phase: 2,
        tick: 51,
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            reason: 'shield_break',
            selfDamage: 18,
            weaknessApplied: 2,
            vulnerableApplied: 0,
          } satisfies BossSimEvent,
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_fume',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 40,
            spdDelta: 2,
          } satisfies BossSimEvent,
        ],
      });
      expect(triggerInterruptUltimateName(scene, state, null)).toBe('双瘴狙渊');
      expect(triggerInterruptUltimateName(scene, state, staleP2Vm.battle)).toBe('双瘴狙渊');
    } finally {
      scene.dispose();
    }
  });

  it('6) explicit ev.phase ALWAYS overrides fallback regardless of phase-change ordering', () => {
    const scene = new ExploreScene() as unknown as SceneInterruptAccess;
    try {
      // Explicit phase: 2 overrides simultaneous [P1->P2, interrupt] Phase-1 fallback
      const explicitP2 = makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_f5_fume',
        phase: 2,
        tick: 61,
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_fume',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 40,
            spdDelta: 2,
          } satisfies BossSimEvent,
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            phase: 2,
            reason: 'counter_element',
            selfDamage: 24,
            weaknessApplied: 2,
            vulnerableApplied: 0,
          } satisfies BossSimEvent,
        ],
      });
      expect(triggerInterruptUltimateName(scene, explicitP2, null)).toBe('冥渊覆潮');

      // Explicit phase: 1 overrides [P1->P2, boss_charge_started, interrupt] Phase-2 fallback
      const explicitP1 = makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_f5_fume',
        phase: 2,
        tick: 62,
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_fume',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 40,
            spdDelta: 2,
          } satisfies BossSimEvent,
          {
            type: 'boss_charge_started',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            element: 'water',
            remainingTurns: 2,
            shieldGained: 44,
            interruptKinds: ['counter_element', 'shield_break'],
          } satisfies BossSimEvent,
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            phase: 1,
            reason: 'counter_element',
            selfDamage: 24,
            weaknessApplied: 2,
            vulnerableApplied: 0,
          } satisfies BossSimEvent,
        ],
      });
      expect(triggerInterruptUltimateName(scene, explicitP1, null)).toBe('双瘴狙渊');

      // No phase-change events: falls back to boss_defeated.finalPhase / bossState.phase
      const lethalP3 = makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_f5_fume',
        phase: 3,
        tick: 63,
        noBattle: true,
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f5_fume',
            ultimateId: 'abyss_fume_cataclysm',
            reason: 'counter_element',
            selfDamage: 24,
            weaknessApplied: 2,
            vulnerableApplied: 0,
          } satisfies BossSimEvent,
          {
            type: 'boss_defeated',
            bossUid: 'boss_f5_fume',
            archetypeId: 'f5_abyss_fume',
            floor: 5,
            finalPhase: 3,
            outcome: 'slain',
            partyHealAmount: 30,
            relicRewardGranted: false,
          } satisfies BossSimEvent,
        ],
      });
      expect(triggerInterruptUltimateName(scene, lethalP3, null)).toBe('破晓毒渊');
    } finally {
      scene.dispose();
    }
  });
});
