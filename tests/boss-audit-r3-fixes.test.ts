/**
 * TDD reproduction & regression suite for independent 5-class Red-Team Audit (`154ad7f1`)
 * covering ALL 7 verified real findings (#1..#7):
 *  - #1 [P1] Class 4: `liveAdapter.ts:11360` (`party: null`) & `sceneHelpers.ts:1379,1529,1943`
 *            (`party: null` / sparse `enemies` / sparse `members`) crash guards
 *  - #2 [P1] Class 2: `ember_kiln` (`f3_kiln`) Phase-1 `hp_pct` self-recoil (`ember_furnace`)
 *            clamps to 50% `bossHpFloor` instead of leaking past threshold (`36 -> 29`)
 *  - #3 [P1] Class 1 & 3: multi-phase bosses reject Phase-1 Pact cheese (0% Run-1 starter skip on
 *            `f3_abyss`) and 0-relic pure `[J]` spam loses on `f3_kiln` & `f3_fume` with 0 interrupts
 *  - #4 [P1] Class 3: `tools/playtest/boss-capture.ts` `prepareFloor3BossCheckpoint` succeeds on
 *            `f3_abyss`, `f3_kiln`, and `f3_fume` with `dryRunInterrupted === true`
 *  - #5 [P2] Class 2 & 3: `formatLatestWhisper` does not suppress `boss_ultimate_unleashed`
 *            (including `gameover` wipe) or `boss_charge_interrupted` on phase-transition turns,
 *            and `boss_charge_interrupted` carries exact `phase`
 *  - #6 [P2] Class 3: `f3_kiln` release-turn enemy intent surfaces `穿盾` in `label` & `shortLabel`
 *  - #7 [P2] Class 5: `storage.ts` rejects impossible Turn-2 `remainingTurns: 1` boss charge tamper
 */

import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { createRun, step } from '../src/sim/index';
import type {
  BossSimEvent,
  Direction,
  EncounterNode,
  RunState,
  SimEvent,
  SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { prepareFloor3BossCheckpoint } from '../tools/playtest/boss-capture';

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((s) => [s.id, s]),
);
const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

function enterFloor3Boss(
  seed: number,
  leadSpeciesId: 'corrode_abyss' | 'ember_kiln' | 'corrode_fume',
  partySpeciesIds: readonly string[],
  relicIds: readonly string[] = [],
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    startingRelicIds: relicIds,
    content: CONTENT_PACK,
    maxFloors: 5,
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
    const safeIdx =
      activeSkills.find((idx) => {
        const def = SKILL_BY_ID.get(active.skillIds[idx] ?? '');
        return def?.target === 'self' || def?.target === 'ally_all';
      }) ??
      activeSkills[0] ??
      0;
    cur = step(cur, { type: 'use_skill', skillIndex: safeIdx }, CONTENT_PACK);
  }
  return cur;
}

describe('Red Team 5-Class Audit R3 (154ad7f1) Regression Suite', () => {
  it('#1 [P1] liveAdapter and resolveBossBattleTacticalHint survive null party and sparse enemies/members without throwing', () => {
    const b1 = enterFloor3Boss(18, 'ember_kiln', ['echo_eave', 'corrode_moss', 'seal_jade']);
    const b2 = advanceToChargingBoss(b1);
    const vm2 = projectRunStateToViewModel(b2, { content: CONTENT_PACK });

    // 1a. liveAdapter with party: null during boss battle
    const nullPartyState = { ...b2, party: null } as unknown as RunState;
    expect(() => projectRunStateToViewModel(nullPartyState, { content: CONTENT_PACK })).not.toThrow();

    // 1b. resolveBossBattleTacticalHint with party: null
    expect(() => resolveBossBattleTacticalHint(nullPartyState, vm2, CONTENT_PACK)).not.toThrow();

    // 1c. resolveBossBattleTacticalHint with sparse enemies array
    const sparseEnemiesState = {
      ...b2,
      battle: {
        ...b2.battle!,
        enemies: [b2.battle!.enemies[0]!, undefined],
      },
    } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(sparseEnemiesState, vm2, CONTENT_PACK)).not.toThrow();

    // 1d. resolveBossBattleTacticalHint with sparse members/enemies arrays (including JSON null slots)
    const sparseMembersState = {
      ...b2,
      party: {
        ...b2.party,
        members: [b2.party.members[0]!, undefined, null, b2.party.members[2]!],
      },
    } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(sparseMembersState, vm2, CONTENT_PACK)).not.toThrow();

    const nullBossSlotState = {
      ...b2,
      battle: { ...b2.battle!, enemies: [null, b2.battle!.enemies[1]!] },
    } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(nullBossSlotState, vm2, CONTENT_PACK)).not.toThrow();

    const nullAddSlotState = {
      ...b2,
      battle: { ...b2.battle!, enemies: [b2.battle!.enemies[0]!, null] },
    } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(nullAddSlotState, vm2, CONTENT_PACK)).not.toThrow();

    const fumeBack = advanceToChargingBoss(
      enterFloor3Boss(20001, 'corrode_fume', ['seal_stele', 'echo_well', 'corrode_moss']),
    );
    const fumeBackVm = projectRunStateToViewModel(fumeBack, { content: CONTENT_PACK });
    const fumeNullBench = {
      ...fumeBack,
      party: { ...fumeBack.party, members: [fumeBack.party.members[0]!, null, fumeBack.party.members[2]!] },
    } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(fumeNullBench, fumeBackVm, CONTENT_PACK)).not.toThrow();
  });

  it('#2 [P1] ember_kiln Phase-1 hp_pct self-recoil (ember_furnace) clamps to 50% bossHpFloor instead of bypassing threshold', () => {
    const base = enterFloor3Boss(20001, 'ember_kiln', ['seal_stele', 'corrode_moss', 'echo_well']);
    const boss = base.battle!.enemies[0]!;
    const thresholdHp = Math.floor((boss.maxHp * 5000) / 10000);
    // Force boss to Phase 1 at thresholdHp + 1, give boss enough charge & pick a turn where boss uses ember_furnace (hp_pct 11%)
    // Also set player spd low and cast defensive skill (0 damage to boss) so only boss self-recoil can drop boss HP!
    const primed: RunState = {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m, idx) =>
          idx === 0 ? { ...m, spd: 1, hp: 200, maxHp: 200, shield: 100 } : m,
        ),
      },
      battle: {
        ...base.battle!,
        enemies: [
          {
            ...boss,
            hp: thresholdHp + 1,
            shield: 0,
            spd: 50,
            charge: 4,
            skillIds: ['ember_furnace'],
          },
          ...base.battle!.enemies.slice(1).map((e) => ({ ...e, hp: 0, shield: 0 })),
        ],
      },
    };
    // seal_stele skillIndex 1 is seal_bulwark (self shield, 0 damage to boss)
    const after = step(primed, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const recoilEv = after.lastEvents.find(
      (ev) => ev.type === 'status_damage' && ev.targetUid === boss.uid && ev.statusId === 'ember_recoil',
    );
    expect(recoilEv?.type).toBe('status_damage');
    if (recoilEv?.type === 'status_damage') {
      // Must clamp at exact thresholdHp (35), NOT leak down to 29!
      expect(recoilEv.remainingHp).toBe(thresholdHp);
      expect(recoilEv.damage).toBe(1);
    }
    expect(after.battle?.enemies[0]?.hp).toBe(thresholdHp);
    expect(after.battle?.bossState?.phase).toBe(2);
  });

  it('#3 [P1] multi-phase bosses block Phase-1 Pact cheese and punish 0-relic [J]-only spam on f3_kiln and f3_fume', () => {
    // 3a. Multi-phase boss in Phase 1 rejects attempt_pact even at weakness=5, shield=0, hostility=0
    const abyssStart = enterFloor3Boss(20001, 'corrode_abyss', ['corrode_moss', 'echo_eave', 'ember_candle']);
    const boss0 = abyssStart.battle!.enemies[0]!;
    const p1MaxWeak: RunState = {
      ...abyssStart,
      floorHostility: 0,
      battle: {
        ...abyssStart.battle!,
        enemies: [
          { ...boss0, weakness: 5, hostility: 0, shield: 0 },
          ...abyssStart.battle!.enemies.slice(1),
        ],
        pactFactors: {
          ...abyssStart.battle!.pactFactors,
          weakness: 5,
          hostility: 0,
          conditionMet: false,
        },
      },
    };
    const p1PactAttempt = step(p1MaxWeak, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
    expect(
      p1PactAttempt.lastEvents.some(
        (e) => e.type === 'action_ignored' && e.inputType === 'attempt_pact' && e.reason === 'pact_condition_not_met',
      ),
    ).toBe(true);
    const p1Vm = projectRunStateToViewModel(p1MaxWeak, { content: CONTENT_PACK });
    expect(p1Vm.battle?.binding?.conditionMet).toBe(false);
    expect(p1Vm.battle?.binding?.bondConditionLabel).toContain('终阶');

    // Real Phase-1 boss meeting species bondCondition (e.g. f3_fume interrupted -> weakness >= 2 in Phase 1)
    // MUST save & load cleanly with pactFactors.conditionMet === false (no storage.ts invalid_run_fields regression)!
    const fumeP1 = advanceToChargingBoss(
      enterFloor3Boss(20001, 'corrode_fume', ['corrode_moss', 'echo_well', 'seal_jade']),
    );
    const fumeP1Weak = step(fumeP1, { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, CONTENT_PACK);
    expect(fumeP1Weak.battle?.bossState?.phase).toBe(1);
    expect(fumeP1Weak.battle?.enemies[0]!.weakness).toBeGreaterThanOrEqual(2);
    expect(fumeP1Weak.battle?.pactFactors.conditionMet).toBe(false);
    const p1SaveStore = new MemoryStorage();
    expect(saveRunState(fumeP1Weak, p1SaveStore)).toEqual({ ok: true });
    expect(loadRunSave(p1SaveStore).status).toBe('ok');

    // Forged Phase-1 bossPacted: true tamper on f3_abyss / f3_fume MUST be rejected by storage.ts!
    const forgedP1Pacted: RunState = {
      ...fumeP1Weak,
      battle: {
        ...fumeP1Weak.battle!,
        enemies: fumeP1Weak.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, hp: 0, shield: 0 } : e)),
        bossState: { ...fumeP1Weak.battle!.bossState!, bossPacted: true, charge: null },
      },
    };
    expect(saveRunState(forgedP1Pacted, new MemoryStorage()).ok).toBe(false);

    // 3b. Run-1 starter team [corrode_moss, echo_eave, ember_candle] (0 relics) spamming [L] -> [P]
    // MUST achieve 0% Phase-1 pact wins across 10 seeds on f3_abyss!
    let p1PactWins = 0;
    for (let i = 0; i < 10; i += 1) {
      let cur = enterFloor3Boss(20001 + i, 'corrode_abyss', ['corrode_moss', 'echo_eave', 'ember_candle']);
      for (let t = 0; t < 15 && cur.phase === 'battle'; t += 1) {
        const active = cur.party.members[cur.party.activeIndex]!;
        if (active.hp <= 0) {
          const bench = cur.party.members.findIndex((m, idx) => idx !== cur.party.activeIndex && m.hp > 0);
          if (bench < 0) break;
          cur = step(cur, { type: 'switch_active', memberIndex: bench }, CONTENT_PACK);
          continue;
        }
        if (cur.battle?.pactFactors.conditionMet && (cur.battle.pactAttempts < cur.battle.maxPactAttempts)) {
          cur = step(cur, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
        } else {
          // Cast [L] uni_moss_dew if available else [J]
          const actSlots = active.skillIds.flatMap((id, idx) =>
            (SKILL_BY_ID.get(id)?.trigger ?? 'active') === 'active' ? [idx] : [],
          );
          const tryIdx = actSlots[2] ?? actSlots[0] ?? 0;
          const next = step(cur, { type: 'use_skill', skillIndex: tryIdx }, CONTENT_PACK);
          cur = next.lastEvents.some((e) => e.type === 'action_ignored')
            ? step(cur, { type: 'use_skill', skillIndex: actSlots[0] ?? 0 }, CONTENT_PACK)
            : next;
        }
      }
      if (cur.lastEvents.some((e) => e.type === 'boss_defeated' && e.outcome === 'pacted' && e.finalPhase === 1)) {
        p1PactWins += 1;
      }
    }
    expect(p1PactWins).toBe(0);

    // 3c. 0-relic pure [J]-only spam MUST lose on f3_fume & f3_kiln (the 3 audited brute-force teams)
    const runPureJSpam = (
      bossId: 'corrode_fume' | 'ember_kiln',
      party: readonly string[],
      seed: number,
    ): RunState => {
      let cur = enterFloor3Boss(seed, bossId, party);
      for (let t = 0; t < 25 && cur.phase === 'battle'; t += 1) {
        const active = cur.party.members[cur.party.activeIndex]!;
        if (active.hp <= 0) {
          const bench = cur.party.members.findIndex((m, idx) => idx !== cur.party.activeIndex && m.hp > 0);
          if (bench < 0) break;
          cur = step(cur, { type: 'switch_active', memberIndex: bench }, CONTENT_PACK);
          continue;
        }
        cur = step(cur, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      }
      return cur;
    };

    expect(runPureJSpam('corrode_fume', ['corrode_thorn', 'echo_eave', 'ember_candle'], 20001).phase).toBe('gameover');
    expect(runPureJSpam('ember_kiln', ['corrode_thorn', 'seal_vermilion', 'ember_candle'], 20001).phase).toBe('gameover');
    expect(runPureJSpam('ember_kiln', ['seal_stele', 'corrode_salt', 'echo_well'], 20001).phase).toBe('gameover');
  });

  it('#4 [P1] boss-capture prepareFloor3BossCheckpoint succeeds for f3_abyss, f3_kiln, and f3_fume with interrupt', () => {
    const abyssCp = prepareFloor3BossCheckpoint(null, 'f3_abyss');
    expect(abyssCp.seed).toBeGreaterThan(0);
    expect(abyssCp.dryRunInterrupted).toBe(true);
    expect(abyssCp.dryRunTurns).toBeGreaterThan(0);

    const kilnCp = prepareFloor3BossCheckpoint(null, 'f3_kiln');
    expect(kilnCp.seed).toBeGreaterThan(0);
    expect(kilnCp.dryRunInterrupted).toBe(true);
    expect(kilnCp.dryRunTurns).toBeGreaterThan(0);

    const fumeCp = prepareFloor3BossCheckpoint(null, 'f3_fume');
    expect(fumeCp.seed).toBeGreaterThan(0);
    expect(fumeCp.dryRunInterrupted).toBe(true);
    expect(fumeCp.dryRunTurns).toBeGreaterThan(0);
  }, 20_000);

  it('#5 [P2] formatLatestWhisper surfaces boss_ultimate_unleashed & boss_charge_interrupted alongside phase transitions and boss_charge_interrupted carries phase', () => {
    const base = enterFloor3Boss(20001, 'corrode_fume', ['seal_stele', 'echo_well', 'corrode_moss']);
    const charging = advanceToChargingBoss(base);
    const boss = charging.battle!.enemies[0]!;

    // 5a. Phase transition + summon + ultimate wipe -> whisper MUST mention the ultimate, NOT suppress it!
    const phaseThenUltWipe: RunState = {
      ...charging,
      tick: charging.tick + 1,
      phase: 'gameover',
      battle: null,
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid: boss.uid,
          archetypeId: 'f3_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 58,
          spdDelta: 1,
        } satisfies BossSimEvent,
        {
          type: 'boss_summoned',
          bossUid: boss.uid,
          summonedUid: 'enemy_summon_1_x',
          speciesId: 'corrode_moss',
          row: 'back',
          scaleBp: 4320,
        } satisfies BossSimEvent,
        {
          type: 'boss_ultimate_unleashed',
          bossUid: boss.uid,
          ultimateId: 'fume_blight',
          element: 'fire',
          totalDamage: 62,
          targetsHit: 3,
          phase: 2,
          targetRow: 'all',
        } satisfies BossSimEvent,
      ] as readonly SimEvent[],
    };
    const wipeVm = projectRunStateToViewModel(phaseThenUltWipe, { content: CONTENT_PACK });
    expect(wipeVm.latestEventLine ?? '').toContain('焦瘴覆阵');
    expect(wipeVm.latestEventLine ?? '').toContain('62');

    // 5b. Real step() boss_charge_interrupted emits exact phase field
    const interruptReady: RunState = {
      ...charging,
      party: {
        ...charging.party,
        activeIndex: 1, // echo_well has uni_night_tide (charge_lock)
        members: charging.party.members.map((m, idx) => (idx === 1 ? { ...m, charge: 4 } : m)),
      },
    };
    const afterInt = step(interruptReady, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    const intEv = afterInt.lastEvents.find((e) => e.type === 'boss_charge_interrupted');
    expect(intEv?.type).toBe('boss_charge_interrupted');
    if (intEv?.type === 'boss_charge_interrupted') {
      expect(intEv.phase).toBe(1);
    }

    // 5c. Interrupt + phase change + summon in same turn -> whisper MUST include interrupt info too!
    const intAndPhase: RunState = {
      ...charging,
      tick: charging.tick + 1,
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: boss.uid,
          ultimateId: 'fume_blight',
          reason: 'charge_lock',
          selfDamage: 7,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 1,
        } satisfies BossSimEvent,
        {
          type: 'boss_phase_changed',
          bossUid: boss.uid,
          archetypeId: 'f3_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 58,
          spdDelta: 1,
        } satisfies BossSimEvent,
        {
          type: 'boss_summoned',
          bossUid: boss.uid,
          summonedUid: 'enemy_summon_1_y',
          speciesId: 'corrode_moss',
          row: 'back',
          scaleBp: 4320,
        } satisfies BossSimEvent,
      ] as readonly SimEvent[],
    };
    const intPhaseVm = projectRunStateToViewModel(intAndPhase, { content: CONTENT_PACK });
    expect(intPhaseVm.latestEventLine ?? '').toContain('打断');
    expect(intPhaseVm.latestEventLine ?? '').toContain('焦瘴合围');
  });

  it('#6 [P2] f3_kiln release-turn enemy intent explicitly warns 穿盾 in both label and shortLabel', () => {
    const base = enterFloor3Boss(18, 'ember_kiln', ['echo_eave', 'corrode_moss', 'seal_jade']);
    const turn2 = advanceToChargingBoss(base);
    expect(turn2.battle?.bossState?.charge?.remainingTurns).toBe(2);
    // Advance 1 turn without interrupting (switch to member 2) to reach rem=1 release turn
    const turn3 = step(
      turn2,
      { type: 'switch_active', memberIndex: 2 },
      CONTENT_PACK,
    );
    expect(turn3.battle?.bossState?.charge?.remainingTurns).toBe(1);
    expect(turn3.battle?.bossState?.charge?.pierceShield).toBe(true);
    const vm3 = projectRunStateToViewModel(turn3, { content: CONTENT_PACK });
    const kilnIntent = vm3.battle?.enemyIntents?.find(
      (it) => it.actorUid === turn3.battle!.enemies[0]!.uid,
    );
    expect(kilnIntent).toBeDefined();
    expect(kilnIntent!.label).toContain('穿盾');
    expect(kilnIntent!.shortLabel).toContain('穿盾');
  });

  it('#7 [P2] storage.ts rejects impossible Turn-2 remainingTurns=1 boss charge save tamper', () => {
    const base = enterFloor3Boss(18, 'ember_kiln', ['echo_eave', 'corrode_moss', 'seal_jade']);
    const turn2 = advanceToChargingBoss(base);
    expect(turn2.battle?.turn).toBe(2);
    expect(turn2.battle?.bossState?.charge?.remainingTurns).toBe(2);

    // Valid Turn-2 remainingTurns=2 saves & loads cleanly
    const goodMem = new MemoryStorage();
    expect(saveRunState(turn2, goodMem)).toEqual({ ok: true });
    expect(loadRunSave(goodMem).status).toBe('ok');

    // Tampered Turn-2 remainingTurns=1 MUST be rejected by saveRunState!
    const tampered: RunState = {
      ...turn2,
      battle: {
        ...turn2.battle!,
        enemyIntents: turn2.battle!.enemyIntents.map((it, idx) =>
          idx === 0 ? { ...it, estimatedDamage: 25 } : it,
        ),
        bossState: {
          ...turn2.battle!.bossState!,
          charge: {
            ...turn2.battle!.bossState!.charge!,
            remainingTurns: 1,
          },
        },
      },
    };
    const badMem = new MemoryStorage();
    const res = saveRunState(tampered, badMem);
    expect(res.ok).toBe(false);
  });
});
