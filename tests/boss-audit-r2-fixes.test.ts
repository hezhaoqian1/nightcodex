/**
 * TDD reproduction & regression suite for independent 5-class Red Team Audit (`ab66b566`)
 * covering Findings #1..#6:
 *  - #1 [P1] Forced-switch boss interrupt passes `state.relicSynergyMode` (verified from `1254569`)
 *  - #2 [P1] `liveAdapter.ts` respects `state.relicSynergyMode` (breaker switch forecast, seal
 *            charge-strip damage parity, bond `[Tab]` pact projection + `high_bond_sigil`)
 *  - #3 [P1] `ExploreScene.ts` `clear_adds` / non-boss-hit ceremony delay fallback & `gameover`
 *            pending ceremony cleanup
 *  - #4 [P1] `f3_fume` HUD / whisper / coach accurate `clear_adds` instructions at 0 adds & >= 2 adds
 *  - #5 [P1] Floor 3 bosses cannot be brute-forced 100% by blind `[L->K->J]`, `echo_eave`-lead
 *            typical, or 0-relic `corrode_thorn` `[J]`-only spam (under both synergy false & true)
 *  - #6 [P2] `boss_ultimate_unleashed` carries exact `phase`/`targetRow` so Phase 2 single-target
 *            wipe whisper renders 「焦瘴覆阵」 instead of 「赤瘴狙阵」
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = { on: () => {}, off: () => {}, keyboard: { on: () => {}, off: () => {} } };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  BossStageDirector,
  formatInterruptInstruction,
} from '../src/render/bossStage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { createRun, step } from '../src/sim/index';
import type {
  BossSimEvent,
  CreatureInstance,
  Direction,
  EncounterNode,
  RunState,
  SimEvent,
  SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((s) => [s.id, s]),
);
const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function enterFloor3Boss(
  seed: number,
  leadSpeciesId: 'corrode_abyss' | 'ember_kiln' | 'corrode_fume',
  partySpeciesIds: readonly string[],
  relicIds: readonly string[] = [],
  relicSynergyMode = false,
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    startingRelicIds: relicIds,
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(relicSynergyMode ? { relicSynergyMode: true } : {}),
  });
  for (let floor = 1; floor < 3; floor += 1) {
    const encounters = state.dungeon.encounters.map((e) =>
      e.tier === 'boss' ? { ...e, resolved: true } : e,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No Floor 3 boss encounter for seed=${seed}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: leadSpeciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters,
          shrines,
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter ${leadSpeciesId} battle on seed=${seed}`);
}

function advanceToChargingBoss(state: RunState): RunState {
  let cur = state;
  for (let t = 0; t < 4; t += 1) {
    if (cur.battle?.bossState?.charge !== null && cur.battle?.bossState?.charge !== undefined) {
      return cur;
    }
    const active = cur.party.members[cur.party.activeIndex]!;
    const activeSkills = active.skillIds.flatMap((id, idx) =>
      (SKILL_BY_ID.get(id)?.trigger ?? 'active') === 'active' ? [idx] : [],
    );
    // Prefer a non-damaging/defensive skill if available so we don't kill the boss before T1 charge
    const safeIdx =
      activeSkills.find((idx) => {
        const def = SKILL_BY_ID.get(active.skillIds[idx] ?? '');
        return def?.target === 'self' || def?.target === 'ally_all';
      }) ?? activeSkills[0] ?? 0;
    cur = step(cur, { type: 'use_skill', skillIndex: safeIdx }, CONTENT_PACK);
  }
  return cur;
}

describe('Red Team 5-Class Audit (ab66b566) Regression Suite', () => {
  it('#1 [P1] forced-switch boss interrupt respects state.relicSynergyMode (breaker 2pc at cap 5/5 weakness)', () => {
    const base = enterFloor3Boss(
      20001,
      'ember_kiln',
      ['seal_stele', 'echo_chime', 'corrode_moss'],
      ['relic_ruin_pestle', 'relic_jade_pendant'],
      true,
    );
    const charging = advanceToChargingBoss(base);
    expect(charging.battle?.bossState?.charge).not.toBeNull();
    const forcedState: RunState = {
      ...charging,
      party: {
        ...charging.party,
        members: charging.party.members.map((m, idx) =>
          idx === charging.party.activeIndex ? { ...m, hp: 0, shield: 0 } : m,
        ),
      },
      battle: {
        ...charging.battle!,
        enemies: charging.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 4, weakness: 5 } : e,
        ),
      },
    };
    const afterForced = step(forcedState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterForced.lastEvents.some((e) => e.type === 'shield_broken')).toBe(true);
    expect(afterForced.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(true);
    expect(afterForced.battle?.bossState?.charge).toBeNull();
  });

  it('#2 [P1] liveAdapter respects state.relicSynergyMode in switch forecast, Charge Strip damage, and [Tab] pact preview + high_bond_sigil', () => {
    // 2a. Breaker 2pc switch-interrupt forecast matches real step() (0 dmg, NOT false lethal!)
    const kilnBase = enterFloor3Boss(
      20001,
      'ember_kiln',
      ['seal_stele', 'echo_chime', 'corrode_moss'],
      ['relic_ruin_pestle', 'relic_jade_pendant'],
      true,
    );
    const kilnCharging = advanceToChargingBoss(kilnBase);
    const kilnRelease: RunState = {
      ...kilnCharging,
      party: {
        ...kilnCharging.party,
        members: kilnCharging.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 28, shield: 0 } : m,
        ),
      },
      battle: {
        ...kilnCharging.battle!,
        enemies: kilnCharging.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, shield: 4, weakness: 1 }
            : { ...e, hp: 0, shield: 0 },
        ),
        enemyIntents: [
          {
            actorUid: kilnCharging.battle!.enemies[0]!.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 38,
          },
        ],
        bossState: {
          ...kilnCharging.battle!.bossState!,
          charge: {
            ...kilnCharging.battle!.bossState!.charge!,
            remainingTurns: 1,
          },
        },
      },
    };
    const realSwitched = step(kilnRelease, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(realSwitched.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(true);
    const realNetDmg = Math.max(0, 28 - realSwitched.party.members[1]!.hp);

    const switchVm = projectRunStateToViewModel(kilnRelease, { content: CONTENT_PACK });
    const chimeForecast = switchVm.party[1]?.switchForecast;
    expect(chimeForecast).toBeDefined();
    expect(chimeForecast!.estimatedNetDamage).toBe(realNetDmg);
    expect(chimeForecast!.lethalRisk).toBe(false);

    // 2b. Seal 3pc (-10% dmg taken) Charge Strip rem=2 matches sim rem=1 enemyIntent estimate!
    const abyssBase = enterFloor3Boss(
      20001,
      'corrode_abyss',
      ['seal_stele', 'corrode_moss', 'echo_well'],
      ['relic_ruin_pestle', 'relic_jade_pendant', 'relic_wither_staff'],
      true,
    );
    const abyssRem2 = advanceToChargingBoss(abyssBase);
    expect(abyssRem2.battle?.bossState?.charge?.remainingTurns).toBe(2);
    const vmRem2 = projectRunStateToViewModel(abyssRem2, { content: CONTENT_PACK });
    const estRem2 = vmRem2.battle?.bossStage?.charge?.estimatedPower;
    // Compare against rem=1 real step() intent (using seal_bulwark so active stays same unit)
    const abyssRem1 = step(abyssRem2, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    // Construct identical unit stats at rem=1 vs rem=2 to isolate pure defenseBp synergy math
    const sameStateAtRem2: RunState = {
      ...abyssRem1,
      battle: {
        ...abyssRem1.battle!,
        bossState: {
          ...abyssRem1.battle!.bossState!,
          charge: {
            ...abyssRem1.battle!.bossState!.charge!,
            remainingTurns: 2,
          },
        },
      },
    };
    const vmRem1Real = projectRunStateToViewModel(abyssRem1, { content: CONTENT_PACK });
    const vmRem2Same = projectRunStateToViewModel(sameStateAtRem2, { content: CONTENT_PACK });
    expect(estRem2).toBeGreaterThan(0);
    expect(vmRem2Same.battle?.bossStage?.charge?.estimatedPower).toBe(
      vmRem1Real.battle?.bossStage?.charge?.estimatedPower,
    );

    // 2c. Bond 2pc (+7%) + high_bond_sigil (+15%) reflected in [Tab] non-primary pact preview!
    const fumeBond = enterFloor3Boss(
      20001,
      'corrode_fume',
      ['seal_stele', 'corrode_moss', 'echo_well'],
      ['relic_hush_talisman', 'relic_seal_signet'],
      true,
    );
    const bondState: RunState = {
      ...fumeBond,
      battle: {
        ...fumeBond.battle!,
        enemies: fumeBond.battle!.enemies.map((e, idx) =>
          idx === 1 ? { ...e, weakness: 2, shield: 0 } : e,
        ),
      },
    };
    const tabVmBond = projectRunStateToViewModel(bondState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const pactAttemptBond = step(
      { ...bondState, battle: { ...bondState.battle!, pactTargetUid: bondState.battle!.enemies[1]!.uid } },
      { type: 'attempt_pact', targetIndex: 1 },
      CONTENT_PACK,
    );
    const pactEv = pactAttemptBond.lastEvents.find((e) => e.type === 'pact_resolved');
    expect(pactEv?.type).toBe('pact_resolved');
    const actualBondPct = Math.round(((pactEv?.type === 'pact_resolved' ? pactEv.chanceBp : 0) / 100));
    expect(tabVmBond.battle?.binding?.chancePct).toBe(actualBondPct);

    // Also verify high_bond_sigil (+1500 bp) on non-primary target in an Elite Trial battle
    const trialSigilState: RunState = {
      ...bondState,
      battle: {
        ...bondState.battle!,
        isBoss: false,
        bossState: undefined,
        eliteTrialId: 'trial_f3_01',
        eliteTrialRewardKind: 'high_bond_sigil',
      },
    };
    const tabVmSigil = projectRunStateToViewModel(trialSigilState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(tabVmSigil.battle?.binding?.chancePct).toBe(
      Math.min(95, actualBondPct + 15),
    );

    // 2d. Skill-bar impactPreview respects relicSynergyMode (breaker 2pc +4% offense & +1 break weakness)
    const breakerState: RunState = {
      ...kilnRelease,
      party: {
        ...kilnRelease.party,
        activeIndex: 0,
      },
      battle: {
        ...kilnRelease.battle!,
        enemies: kilnRelease.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: e.maxHp, shield: 4, weakness: 0 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const breakerVm = projectRunStateToViewModel(breakerState, { content: CONTENT_PACK });
    const breakerSlot0 = breakerVm.party[0]?.skills?.[0];
    const breakerStep = step(breakerState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const breakerAtkEv = breakerStep.lastEvents.find((e) => e.type === 'attack_resolved');
    expect(breakerAtkEv?.type).toBe('attack_resolved');
    const actualBreakerDmg =
      breakerAtkEv?.type === 'attack_resolved'
        ? breakerAtkEv.damage + breakerAtkEv.blockedByShield
        : 0;
    expect(breakerSlot0?.impactPreview?.effectSummary ?? '').toContain(`约 ${actualBreakerDmg} 伤`);
    expect(breakerSlot0?.impactPreview?.effectSummary ?? '').toContain('弱');

    // 2e. Ember 3pc (-2500 bp selfHpCostDeltaBp) hp_pct castable & costTag parity with real step()
    const emberBase = enterFloor3Boss(
      20001,
      'corrode_abyss',
      ['ember_kiln', 'seal_stele', 'echo_well'],
      ['relic_ember_wick', 'relic_moss_gourd', 'relic_abyss_inkstone'],
      true,
    );
    const emberLowHp: RunState = {
      ...emberBase,
      party: {
        ...emberBase.party,
        activeIndex: 0,
        members: emberBase.party.members.map((m, idx) =>
          idx === 0 ? { ...m, maxHp: 50, hp: 5, shield: 0 } : m,
        ),
      },
    };
    const emberStep = step(emberLowHp, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    // Under ember 3pc (-2500 bp), baseCost=5 -> adjusted hpCost=4, so hp=5 CAN cast skillIndex=1!
    expect(emberStep.lastEvents.some((e) => e.type === 'attack_resolved')).toBe(true);
    const emberVm = projectRunStateToViewModel(emberLowHp, { content: CONTENT_PACK });
    const kilnSkillK = emberVm.party[0]?.skills?.[1];
    expect(kilnSkillK?.castable).toBe(true);
    expect(kilnSkillK?.blockedReason).toBeNull();
    expect(kilnSkillK?.costTag).toBe('血-8%');
  });

  it('#3 [P1] ExploreScene delays clear_adds / non-boss-hit interrupts after enemy hit beat and clears pending ceremonies on gameover', () => {
    const base = enterFloor3Boss(20001, 'corrode_fume', ['seal_stele', 'echo_well', 'corrode_moss']);
    const charging = advanceToChargingBoss(base);
    const boss = charging.battle!.enemies[0]!;
    const add = charging.battle!.enemies[1]!;
    const player = charging.party.members[0]!;
    const prevVm = projectRunStateToViewModel(charging, { content: CONTENT_PACK });

    // Slower player takes enemy attack first (Beat 0), then kills escort add (Beat 1, motionDelayMs > 0)
    // triggering clear_adds interrupt on boss without ever hitting bossUid!
    const clearAddsState: RunState = {
      ...charging,
      tick: charging.tick + 1,
      battle: {
        ...charging.battle!,
        enemies: [
          boss,
          { ...add, hp: 0, shield: 0 },
        ],
        bossState: {
          ...charging.battle!.bossState!,
          charge: null,
        },
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: boss.uid,
          targetUid: player.uid,
          skillId: 'corrode_haze',
          damage: 8,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: player.uid,
          targetUid: add.uid,
          skillId: 'seal_etch',
          damage: 30,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'unit_fainted',
          uid: add.uid,
          speciesId: add.speciesId,
          side: 'enemy',
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: boss.uid,
          ultimateId: 'fume_blight',
          reason: 'clear_adds',
          selfDamage: 4,
          weaknessApplied: 2,
          vulnerableApplied: 1,
        } satisfies BossSimEvent,
      ] as readonly SimEvent[],
    };
    const nextVm = projectRunStateToViewModel(clearAddsState, { content: CONTENT_PACK });

    interface SceneAccess {
      bossStageDirector: BossStageDirector;
      pendingBossCeremonies: Array<{ remainingSec: number; run: () => void }>;
      triggerFeedbackForStep(s: RunState, v: UiViewModel, p: BattleView | null, flush?: boolean): void;
      scheduleBossCeremony(delayMs: number, run: () => void): void;
      dispose(): void;
    }
    const scene = new ExploreScene() as unknown as SceneAccess;
    try {
      const intSpy = vi.spyOn(scene.bossStageDirector, 'triggerChargeInterrupt');
      scene.triggerFeedbackForStep(clearAddsState, nextVm, prevVm.battle);
      // MUST NOT fire synchronously at t=0 before the Beat-1 escort-kill strike finishes!
      expect(intSpy).not.toHaveBeenCalled();
      expect(scene.pendingBossCeremonies.length).toBeGreaterThan(0);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeGreaterThan(0);

      // Now transition to gameover via boss_ultimate_unleashed — stale pending ceremonies MUST be cleared!
      const wipeState: RunState = {
        ...charging,
        tick: charging.tick + 2,
        phase: 'gameover',
        battle: null,
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: boss.uid,
            ultimateId: 'fume_blight',
            element: 'fire',
            totalDamage: 60,
            targetsHit: 1,
            phase: 2,
            targetRow: 'all',
          } satisfies BossSimEvent,
        ],
      };
      const wipeVm = projectRunStateToViewModel(wipeState, { content: CONTENT_PACK });
      scene.triggerFeedbackForStep(wipeState, wipeVm, nextVm.battle);
      expect(scene.pendingBossCeremonies).toHaveLength(0);
    } finally {
      scene.dispose();
    }
  });

  it('#4 [P1] f3_fume HUD, whisper, and tactical coach hide impossible clear_adds at 0 adds and do not falsely promise 1-hit clear_adds at 2 adds', () => {
    const base = enterFloor3Boss(20001, 'corrode_fume', ['echo_eave', 'echo_well', 'seal_jade']);
    const charging = advanceToChargingBoss(base);
    const boss = charging.battle!.enemies[0]!;
    const add1 = charging.battle!.enemies[1]!;

    // 4a. 0 living adds: HUD interruptLabel and charge_started whisper MUST omit 「清除护卫」
    expect(
      formatInterruptInstruction(['clear_adds', 'min_weakness', 'charge_lock'], 'fire', 2, false),
    ).not.toContain('清除护卫');
    expect(
      formatInterruptInstruction(['clear_adds', 'min_weakness', 'charge_lock'], 'fire', 2, false),
    ).toContain('施弱至≥2');

    const zeroAddsState: RunState = {
      ...charging,
      battle: {
        ...charging.battle!,
        enemies: [boss, { ...add1, hp: 0, shield: 0 }],
      },
      lastEvents: [
        {
          type: 'boss_charge_started',
          bossUid: boss.uid,
          ultimateId: 'fume_blight',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 18,
          interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
        } satisfies BossSimEvent,
      ],
    };
    const zeroAddsVm = projectRunStateToViewModel(zeroAddsState, { content: CONTENT_PACK });
    expect(zeroAddsVm.battle?.bossStage?.charge?.interruptLabel ?? '').not.toContain('清除护卫');
    expect(zeroAddsVm.latestEventLine ?? '').not.toContain('清除护卫');
    expect(zeroAddsVm.latestEventLine ?? '').toContain('施弱至≥2');

    // 4b. 2 living adds (Phase 2 with both corrode_thorn & summoned corrode_moss alive):
    // Coach MUST NOT falsely promise single-target hit on 1 escort will immediately interrupt!
    const add2: CreatureInstance = {
      ...add1,
      uid: 'enemy_summon_1_test',
      speciesId: 'corrode_moss',
      element: 'wood',
      hp: 36,
      maxHp: 36,
      shield: 0,
    };
    const twoAddsState: RunState = {
      ...charging,
      party: {
        ...charging.party,
        members: [
          { ...charging.party.members[0]!, speciesId: 'echo_eave', skillIds: ['echo_bell', 'echo_wave'] },
          ...charging.party.members.slice(1),
        ],
      },
      battle: {
        ...charging.battle!,
        enemies: [boss, { ...add1, hp: 36 }, add2],
        bossState: {
          ...charging.battle!.bossState!,
          phase: 2,
          summonCount: 1,
          charge: {
            ...charging.battle!.bossState!.charge!,
            targetRow: 'all',
            remainingTurns: 1,
          },
        },
      },
    };
    const twoAddsVm = projectRunStateToViewModel(twoAddsState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const twoAddsHint = resolveBossBattleTacticalHint(twoAddsState, twoAddsVm, CONTENT_PACK, true);
    expect(twoAddsHint?.text ?? '').toContain('2 名护卫');
    expect(twoAddsHint?.text ?? '').not.toContain('清除护卫「棘蚀兽」打断蓄力！');
  });

  it('#5 [P1] Floor 3 bosses punish blind [L->K->J], echo_eave-lead typical, and 0-relic corrode_thorn [J]-only spam (0% or low brute-force win rate)', () => {
    const runExploit = (
      lead: 'corrode_abyss' | 'ember_kiln' | 'corrode_fume',
      party: readonly string[],
      relics: readonly string[],
      mode: 'lkj' | 'spamJ',
      relicSynergyMode: boolean,
    ): number => {
      let wins = 0;
      for (let i = 0; i < 5; i += 1) {
        let s = enterFloor3Boss(20001 + i, lead, party, relics, relicSynergyMode);
        let t = 0;
        while (s.phase === 'battle' && s.battle !== null && t < 35) {
          t += 1;
          const active = s.party.members[s.party.activeIndex];
          let input:
            | { type: 'switch_active'; memberIndex: number }
            | { type: 'use_skill'; skillIndex: number };
          if (active === undefined || active.hp <= 0) {
            const idx = s.party.members.findIndex((m) => m.hp > 0);
            input = { type: 'switch_active', memberIndex: idx >= 0 ? idx : 0 };
          } else if (mode === 'spamJ') {
            input = { type: 'use_skill', skillIndex: 0 };
          } else {
            const slots = active.skillIds
              .flatMap((id, idx) => ((SKILL_BY_ID.get(id)?.trigger ?? 'active') === 'active' ? [idx] : []))
              .reverse();
            input = { type: 'use_skill', skillIndex: slots[slots.length - 1] ?? 0 };
            for (const si of slots) {
              const cand = { type: 'use_skill' as const, skillIndex: si };
              if (!step(s, cand, CONTENT_PACK).lastEvents.some((ev) => ev.type === 'action_ignored')) {
                input = cand;
                break;
              }
            }
          }
          s = step(s, input, CONTENT_PACK);
        }
        if (s.phase !== 'gameover' && s.phase !== 'battle') {
          wins += 1;
        }
      }
      return wins;
    };

    for (const lead of ['corrode_abyss', 'ember_kiln', 'corrode_fume'] as const) {
      for (const syn of [false, true]) {
        // Blind starter [L->K->J] MUST NOT sweep Floor 3 bosses
        expect(
          runExploit(lead, ['echo_eave', 'corrode_moss', 'ember_candle'], [], 'lkj', syn),
          `${lead} blind [L->K->J] (synergy=${String(syn)})`,
        ).toBeLessThanOrEqual(1);
        // Typical echo_eave-front [L->K->J] ignoring mechanics MUST NOT sweep
        expect(
          runExploit(
            lead,
            ['echo_eave', 'seal_stele', 'corrode_rust'],
            ['relic_watch_buckler', 'relic_jade_pendant'],
            'lkj',
            syn,
          ),
          `${lead} typical echo_eave [L->K->J] (synergy=${String(syn)})`,
        ).toBeLessThanOrEqual(1);
        // 0-relic corrode_thorn [J]-only spam MUST NOT sweep
        expect(
          runExploit(lead, ['corrode_thorn', 'corrode_moss', 'ember_candle'], [], 'spamJ', syn),
          `${lead} 0-relic corrode_thorn [J] spam (synergy=${String(syn)})`,
        ).toBeLessThanOrEqual(1);
      }
    }
  });

  it('#6 [P2] boss_ultimate_unleashed carries phase/targetRow so f3_fume P2 solo-survivor wipe whisper renders 「焦瘴覆阵」', () => {
    const base = enterFloor3Boss(20001, 'corrode_fume', ['corrode_moss', 'ember_candle', 'echo_eave']);
    const charging = advanceToChargingBoss(base);
    const boss = charging.battle!.enemies[0]!;
    // Build Phase 2 state where only 1 player is alive at 1 HP and fume_blight P2 (targetRow: 'all') fires!
    const p2WipeSetup: RunState = {
      ...charging,
      party: {
        ...charging.party,
        activeIndex: 0,
        members: charging.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 1, shield: 0 } : { ...m, hp: 0, shield: 0 },
        ),
      },
      battle: {
        ...charging.battle!,
        enemies: [
          { ...boss, hp: 25, shield: 22 },
          { ...charging.battle!.enemies[1]!, hp: 0, shield: 0 },
        ],
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'fume_blight',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 60,
          },
        ],
        bossState: {
          ...charging.battle!.bossState!,
          phase: 2,
          summonCount: 1,
          charge: {
            ...charging.battle!.bossState!.charge!,
            targetRow: 'all',
            remainingTurns: 1,
          },
        },
      },
    };
    // Player uses non-interrupting heal/self skill so Phase 2 fume_blight unleashes and wipes the sole survivor
    const afterWipe = step(p2WipeSetup, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterWipe.phase).toBe('gameover');
    expect(afterWipe.battle).toBeNull();
    const ultEv = afterWipe.lastEvents.find((e) => e.type === 'boss_ultimate_unleashed');
    expect(ultEv?.type).toBe('boss_ultimate_unleashed');
    if (ultEv?.type === 'boss_ultimate_unleashed') {
      expect(ultEv.targetsHit).toBe(1);
    }
    const wipeVm = projectRunStateToViewModel(afterWipe, { content: CONTENT_PACK });
    expect(wipeVm.latestEventLine ?? '').toContain('焦瘴覆阵');
    expect(wipeVm.latestEventLine ?? '').not.toContain('赤瘴狙阵');
  });
});
