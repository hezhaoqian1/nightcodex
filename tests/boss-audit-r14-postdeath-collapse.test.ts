import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { buildEnemyIntents, createEnemyCreatureFromSlot } from '../src/sim/battle/combat';
import {
  STATUS_SEAL,
  STATUS_VULNERABLE,
  addStatusStacks,
  getStatusStacks,
} from '../src/sim/battle/statuses';
import { advanceBossTurnEnd, createInitialBossBattleState } from '../src/sim/boss/index';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type FloorEncounterEnemySlot,
  type Input,
  type RunState,
  type SimEvent,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((skill) => [skill.id, skill]),
);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function descendToFloor5(
  seed: number,
  party: readonly [string, string, string],
  startingRelicIds: readonly string[] = [],
): RunState {
  let state = createRun(seed, {
    starterParty: party.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(startingRelicIds.length > 0 ? { startingRelicIds } : {}),
  });
  for (let floor = 1; floor < 5; floor += 1) {
    const onStairs: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(onStairs, { type: 'interact' }, CONTENT_PACK);
    expect(state.floor).toBe(floor + 1);
  }
  return state;
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults, altars, eliteTrials } =
    state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
    ...(altars ?? []).filter((a) => !a.used).map((a) => `${a.pos.x},${a.pos.y}`),
    ...(eliteTrials ?? []).filter((t) => !t.resolved).map((t) => `${t.pos.x},${t.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blocked.has(`${px},${py}`)) continue;
    const preIdx = py * width + px;
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[preIdx] = true;
    nextExplored[preIdx] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle?.encounterId === encounter.id) {
      return next;
    }
  }
  throw new Error(`Could not enter encounter ${encounter.id}`);
}

function findFloor5WardenBrazierBattle(
  party: readonly [string, string, string] = ['seal_vermilion', 'echo_well', 'corrode_thorn'],
  startingRelicIds: readonly string[] = [],
): { readonly seed: number; readonly state: RunState } {
  for (let seed = 1; seed <= 400; seed += 1) {
    const f5 = descendToFloor5(seed, party, startingRelicIds);
    const bossNode = f5.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'ember_brazier',
    );
    if (bossNode !== undefined) {
      return { seed, state: stepIntoEncounter(f5, bossNode) };
    }
  }
  throw new Error('Could not find genuine Floor 5 ember_brazier Guardian Boss seed');
}

function enterF5WardenBrazierSeed(
  seed: number,
  party: readonly [string, string, string] = ['seal_vermilion', 'echo_well', 'corrode_thorn'],
  startingRelicIds: readonly string[] = [],
): RunState {
  const f5 = descendToFloor5(seed, party, startingRelicIds);
  const bossNode = f5.dungeon.encounters.find(
    (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'ember_brazier',
  );
  if (bossNode === undefined) {
    throw new Error(`Expected Floor 5 ember_brazier boss encounter for seed=${String(seed)}`);
  }
  return stepIntoEncounter(f5, bossNode);
}

/**
 * Plays a legitimate F5 enc_f5_elite_warden_brazier battle focusing ONLY single-target
 * attacks on ember_brazier (targetIndex: 0) until ember_brazier dies while seal_edict
 * still had shield > 0 entering the kill turn. Records every Input for deterministic replay.
 */
function fightUntilBossDiesWithShieldedEscort(): {
  readonly seed: number;
  readonly preKillState: RunState;
  readonly postKillState: RunState;
  readonly inputs: readonly Input[];
  readonly sealEdictUid: string;
} {
  const found = findFloor5WardenBrazierBattle();
  const seed = found.seed;
  let state = found.state;
  expect(state.phase).toBe('battle');
  expect(state.battle?.bossState?.archetypeId).toBe('f5_warden_brazier');
  const sealEdictStart = state.battle!.enemies.find((e) => e.speciesId === 'seal_edict');
  expect(sealEdictStart).toBeDefined();
  expect(sealEdictStart!.shield).toBeGreaterThan(0);
  const sealEdictUid = sealEdictStart!.uid;

  const inputs: Input[] = [];

  let lastSwitched = false;
  for (let turn = 0; turn < 40 && state.phase === 'battle' && state.battle !== null; turn += 1) {
    const battle = state.battle;
    const boss = battle.enemies[0]!;
    if (boss.hp <= 0) {
      throw new Error('Boss already dead before detecting kill turn');
    }

    const active = state.party.members[state.party.activeIndex];
    let chosenInput: Input;
    let chosenNext: RunState;
    if (active === undefined || active.hp <= 0) {
      const replacementIdx = state.party.members.findIndex((m) => m.hp > 0);
      if (replacementIdx < 0) {
        throw new Error('Party wiped before killing ember_brazier');
      }
      chosenInput = { type: 'switch_active', memberIndex: replacementIdx };
      chosenNext = step(state, chosenInput, CONTENT_PACK);
      lastSwitched = true;
    } else {
      const candidates: Input[] = [];
      active.skillIds.forEach((skId, skillIndex) => {
        const def = SKILL_BY_ID.get(skId);
        if ((def?.trigger ?? 'active') !== 'active') return;
        // Skip AoE skills so seal_edict keeps its shield intact until ember_brazier dies
        if (def?.target === 'enemy_all') return;
        if (def === undefined || def.target === 'enemy_active') {
          candidates.push({ type: 'use_skill', skillIndex, targetIndex: 0 });
        } else {
          candidates.push({ type: 'use_skill', skillIndex });
        }
      });
      if (!lastSwitched) {
        state.party.members.forEach((m, memberIndex) => {
          if (memberIndex !== state.party.activeIndex && m.hp > 0) {
            candidates.push({ type: 'switch_active', memberIndex });
          }
        });
      }

      let bestInput: Input = candidates[0] ?? { type: 'use_skill', skillIndex: 0, targetIndex: 0 };
      let bestNext: RunState = step(state, bestInput, CONTENT_PACK);
      let bestScore = -Infinity;
      const charging = battle.bossState?.charge ?? null;

      for (const cand of candidates) {
        const prev = step(state, cand, CONTENT_PACK);
        if (prev.lastEvents.some((ev) => ev.type === 'action_ignored')) continue;
        // Never select a candidate that breaks seal_edict's shield BEFORE the boss dies!
        const nextBoss = prev.battle?.enemies[0];
        const nextSeal = prev.battle?.enemies.find((e) => e.uid === sealEdictUid);
        if (nextBoss !== undefined && nextBoss.hp > 0 && (nextSeal === undefined || nextSeal.shield <= 0)) {
          continue;
        }
        let score = prev.phase === 'gameover' ? -10000 : prev.phase !== 'battle' ? 5000 : 0;
        for (const ev of prev.lastEvents) {
          if (ev.type === 'boss_charge_interrupted') score += 2500;
          else if (ev.type === 'boss_phase_changed') score += 800;
          else if (ev.type === 'boss_ultimate_unleashed') score -= 1500;
        }
        if (
          cand.type === 'switch_active' &&
          charging !== null &&
          charging.remainingTurns >= 2 &&
          prev.phase === 'battle'
        ) {
          const nextUnit = prev.party.members[prev.party.activeIndex];
          if (nextUnit !== undefined && nextUnit.hp > 0) {
            const canInt = nextUnit.skillIds.some((skId, skillIndex) => {
              const def = SKILL_BY_ID.get(skId);
              if ((def?.trigger ?? 'active') !== 'active' || def?.target === 'enemy_all') {
                return false;
              }
              const ni: Input =
                def === undefined || def.target === 'enemy_active'
                  ? { type: 'use_skill', skillIndex, targetIndex: 0 }
                  : { type: 'use_skill', skillIndex };
              return step(prev, ni, CONTENT_PACK).lastEvents.some(
                (ev) => ev.type === 'boss_charge_interrupted',
              );
            });
            if (canInt) score += 1500;
          }
        }
        score +=
          Math.max(0, boss.hp - (nextBoss?.hp ?? 0)) * 12 +
          Math.max(0, boss.shield - (nextBoss?.shield ?? 0)) * 8;
        if ((nextBoss?.hp ?? 1) <= 0) score += 1000;
        state.party.members.forEach((m, idx) => {
          const nhp = prev.party.members[idx]?.hp ?? 0;
          score -= Math.max(0, m.hp - nhp) * 2;
          score += Math.max(0, nhp - m.hp) * 3;
          if (m.hp > 0 && nhp <= 0) score -= 600;
        });
        if (score > bestScore) {
          bestScore = score;
          bestInput = cand;
          bestNext = prev;
        }
      }
      chosenInput = bestInput;
      chosenNext = bestNext;
      lastSwitched = chosenInput.type === 'switch_active';
    }

    inputs.push(chosenInput);
    if (
      chosenNext.phase === 'battle' &&
      chosenNext.battle !== null &&
      chosenNext.battle.enemies[0]!.hp <= 0
    ) {
      const sealPreKill = state.battle.enemies.find((e) => e.uid === sealEdictUid);
      expect(sealPreKill).toBeDefined();
      expect(sealPreKill!.hp).toBeGreaterThan(0);
      expect(sealPreKill!.shield).toBeGreaterThan(0);
      return { seed, preKillState: state, postKillState: chosenNext, inputs, sealEdictUid };
    }
    state = chosenNext;
  }

  throw new Error(`Failed to kill ember_brazier with shielded seal_edict alive (phase=${state.phase})`);
}

function buildF5WardenBrazierUnits(): {
  readonly boss: CreatureInstance;
  readonly escort: CreatureInstance;
} {
  const f5Entry = CONTENT_PACK.encounters.find(
    (enc) => enc.encounterId === 'enc_f5_elite_warden_brazier',
  );
  if (f5Entry === undefined || !Array.isArray(f5Entry.enemySlots) || f5Entry.enemySlots.length < 2) {
    throw new Error('Missing enc_f5_elite_warden_brazier in CONTENT_PACK');
  }
  const boss = createEnemyCreatureFromSlot(
    f5Entry.enemySlots[0] as FloorEncounterEnemySlot,
    5,
    0x78f60001,
    CONTENT_PACK,
  );
  const escort = createEnemyCreatureFromSlot(
    f5Entry.enemySlots[1] as FloorEncounterEnemySlot,
    5,
    0x78f60002,
    CONTENT_PACK,
  );
  return { boss, escort };
}

describe('R14 Commit 8 — Deep Audit 78f63259 #1 [P1]: Post-boss-death minion shield collapse events & pact unlock', () => {
  it('live 5F enc_f5_elite_warden_brazier: killing ember_brazier emits shield_broken + status_applied(vulnerable) for seal_edict, populates brokenEnemyUids, unlocks pact, passes save round-trip, projects cleanly, and replays deterministically', () => {
    const { seed, preKillState, postKillState, inputs, sealEdictUid } =
      fightUntilBossDiesWithShieldedEscort();

    const preSeal = preKillState.battle!.enemies.find((e) => e.uid === sealEdictUid)!;
    expect(preSeal.shield).toBeGreaterThan(0);

    const battle = postKillState.battle!;
    const deadBoss = battle.enemies[0]!;
    const sealEdict = battle.enemies.find((e) => e.uid === sealEdictUid)!;
    expect(deadBoss.hp).toBe(0);
    expect(sealEdict.hp).toBeGreaterThan(0);

    // 1. Escort shield collapsed to 0, vulnerable >= 2, and promoted to front row
    expect(sealEdict.shield).toBe(0);
    expect(getStatusStacks(sealEdict, STATUS_VULNERABLE)).toBeGreaterThanOrEqual(2);
    expect(sealEdict.row).toBe('front');

    // 2. lastEvents MUST emit exact shield_broken and status_applied(vulnerable) for seal_edict
    const preVuln = getStatusStacks(preSeal, STATUS_VULNERABLE);
    expect(postKillState.lastEvents).toContainEqual({
      type: 'shield_broken',
      targetUid: sealEdictUid,
    });
    if (preVuln < 2) {
      const vulnEvent = postKillState.lastEvents.find(
        (ev): ev is Extract<SimEvent, { readonly type: 'status_applied' }> =>
          ev.type === 'status_applied' &&
          ev.targetUid === sealEdictUid &&
          ev.statusId === STATUS_VULNERABLE,
      );
      expect(vulnEvent).toBeDefined();
      expect(vulnEvent!.stacks).toBeGreaterThanOrEqual(1);
      expect(vulnEvent!.stacks).toBeLessThanOrEqual(2);
      expect(Object.keys(vulnEvent!).sort()).toEqual(['stacks', 'statusId', 'targetUid', 'type']);
    }

    // 3. BattleState MUST mark enemyShieldBroken & brokenEnemyUids for seal_edict
    expect(battle.enemyShieldBroken).toBe(true);
    expect(battle.brokenEnemyUids).toBeDefined();
    expect(battle.brokenEnemyUids).toContain(sealEdictUid);

    // 4. seal_edict (promoted to primary pact target) MUST have pactFactors.conditionMet === true
    expect(battle.pactTargetUid).toBe(sealEdictUid);
    expect(battle.pactFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(battle.pactFactors.conditionMet).toBe(true);

    // 5. Attempting pact on seal_edict next turn MUST NOT be blocked by shield_broken condition
    const sealIdx = battle.enemies.findIndex((e) => e.uid === sealEdictUid);
    const afterPact = step(
      postKillState,
      { type: 'attempt_pact', targetIndex: sealIdx },
      CONTENT_PACK,
    );
    expect(
      afterPact.lastEvents.some(
        (ev) =>
          ev.type === 'action_ignored' &&
          (ev.reason === 'pact_condition_not_met' ||
            ev.reason === 'pact_condition_invalidated_mid_turn'),
      ),
    ).toBe(false);
    expect(afterPact.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'pact_attempted',
        speciesId: 'seal_edict',
        targetUid: sealEdictUid,
      }),
    );
    expect(afterPact.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'pact_resolved',
        speciesId: 'seal_edict',
      }),
    );

    // 6. Save -> Load round-trip right after boss dies & escort collapses MUST return status: 'ok'
    const storage = new MemoryStorage();
    const saveResult = saveRunState(postKillState, storage, undefined, { content: CONTENT_PACK });
    expect(saveResult.ok).toBe(true);
    const loadResult = loadRunSave(storage, { content: CONTENT_PACK });
    expect(loadResult.status).toBe('ok');
    if (loadResult.status === 'ok') {
      expect(stateHash(loadResult.data.state)).toBe(stateHash(postKillState));
    }

    // 7. UI projection (projectRunStateToViewModel) renders cleanly without error, forbidden terms, or whisper regression
    const vm = projectRunStateToViewModel(postKillState, { content: CONTENT_PACK });
    expect(vm.phase).toBe('battle');
    expect(vm.latestEventLine).toBeTruthy();
    expect(vm.latestEventLine!).toContain('护盾碎裂');
    expect(findForbiddenTerm(vm.latestEventLine!)).toBeNull();
    expect(
      vm.battle?.recentEvents.some(
        (ev) => ev.kind === 'shield_break' && ev.targetId === sealEdictUid,
      ),
    ).toBe(true);
    expect(
      vm.battle?.recentEvents.some(
        (ev) => ev.kind === 'weakness_add' && ev.targetId === sealEdictUid && ev.label.includes('易伤'),
      ),
    ).toBe(true);

    // 8. Deterministic replay from identical seed + inputs produces identical stateHash and lastEvents
    let replayState = enterF5WardenBrazierSeed(seed);
    for (const input of inputs) {
      replayState = step(replayState, input, CONTENT_PACK);
    }
    expect(stateHash(replayState)).toBe(stateHash(postKillState));
    expect(replayState.lastEvents).toEqual(postKillState.lastEvents);
  });

  it('whisper priority: post-death shield_broken & status_applied(vulnerable) do NOT override boss_defeated or pact_resolved headline whispers', () => {
    const startState = findFloor5WardenBrazierBattle().state;
    const boss = startState.battle!.enemies[0]!;
    const sealEdict = startState.battle!.enemies[1]!;

    const withBossDefeated: RunState = {
      ...startState,
      tick: 50,
      lastEvents: [
        {
          type: 'boss_defeated',
          bossUid: boss.uid,
          archetypeId: 'f5_warden_brazier',
          floor: 5,
          finalPhase: 3,
          outcome: 'slain',
          partyHealAmount: 0,
          relicRewardGranted: false,
        },
        { type: 'shield_broken', targetUid: sealEdict.uid },
        {
          type: 'status_applied',
          targetUid: sealEdict.uid,
          statusId: STATUS_VULNERABLE,
          stacks: 2,
        },
      ],
    };
    const vmBossDefeated = projectRunStateToViewModel(withBossDefeated, { content: CONTENT_PACK });
    expect(vmBossDefeated.latestEventLine).toBeTruthy();
    expect(vmBossDefeated.latestEventLine!).toContain('镇守');
    expect(vmBossDefeated.latestEventLine!).not.toContain('护盾碎裂');
    expect(findForbiddenTerm(vmBossDefeated.latestEventLine!)).toBeNull();

    const withBossPacted: RunState = {
      ...startState,
      tick: 51,
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: boss.speciesId,
          targetUid: boss.uid,
          chanceBp: 7200,
        },
        {
          type: 'pact_resolved',
          speciesId: boss.speciesId,
          succeeded: true,
          chanceBp: 7200,
          enraged: false,
        },
        { type: 'shield_broken', targetUid: sealEdict.uid },
        {
          type: 'status_applied',
          targetUid: sealEdict.uid,
          statusId: STATUS_VULNERABLE,
          stacks: 2,
        },
      ],
    };
    const vmBossPacted = projectRunStateToViewModel(withBossPacted, { content: CONTENT_PACK });
    expect(vmBossPacted.latestEventLine).toBeTruthy();
    expect(vmBossPacted.latestEventLine!).toContain('结契成功！');
    expect(vmBossPacted.latestEventLine!).not.toContain('护盾碎裂');
    expect(findForbiddenTerm(vmBossPacted.latestEventLine!)).toBeNull();
  });

  it('edge cases in advanceBossTurnEnd: shield=0+vuln=1 emits ONLY status_applied(1), shield=0+vuln>=2 emits [], shield=NaN+vuln=2 repairs shield to 0 with []', () => {
    const { boss, escort } = buildF5WardenBrazierUnits();
    const bossState = deepFreeze(
      createInitialBossBattleState(5, 'enc_f5_elite_warden_brazier', boss)!,
    );
    const deadBoss: CreatureInstance = { ...boss, hp: 0, shield: 0 };

    // Case 1: shield === 0, vulnerable === 1 -> ONLY status_applied (stacks: 1), NO shield_broken
    const vulnOneMinion = addStatusStacks(
      { ...escort, uid: 'enemy_vuln_one', hp: 50, shield: 0 },
      STATUS_VULNERABLE,
      1,
    ).updatedUnit;
    const res1 = advanceBossTurnEnd({
      bossState,
      enemies: deepFreeze([deadBoss, vulnOneMinion]),
      battleTurn: 6,
    });
    expect(res1.enemies[1]!.shield).toBe(0);
    expect(getStatusStacks(res1.enemies[1]!, STATUS_VULNERABLE)).toBe(2);
    expect(res1.events).toEqual([
      {
        type: 'status_applied',
        targetUid: 'enemy_vuln_one',
        statusId: STATUS_VULNERABLE,
        stacks: 1,
      },
    ]);

    // Case 2: shield === 0, vulnerable >= 2 -> emits [] and keeps immutable array reference
    const alreadyCollapsedMinion = addStatusStacks(
      { ...escort, uid: 'enemy_already_collapsed', hp: 50, shield: 0 },
      STATUS_VULNERABLE,
      2,
    ).updatedUnit;
    const frozenEnemies2 = deepFreeze([deadBoss, alreadyCollapsedMinion]);
    const res2 = advanceBossTurnEnd({
      bossState,
      enemies: frozenEnemies2,
      battleTurn: 7,
    });
    expect(res2.events).toEqual([]);
    expect(res2.enemies).toBe(frozenEnemies2);
    expect(res2.enemies[1]!.shield).toBe(0);
    expect(getStatusStacks(res2.enemies[1]!, STATUS_VULNERABLE)).toBe(2);

    // Case 3: shield: NaN, vulnerable: 2 -> repairs shield to 0, emits [] (no spurious shield_broken)
    const nanShieldMinion = addStatusStacks(
      { ...escort, uid: 'enemy_nan_shield', hp: 50, shield: Number.NaN },
      STATUS_VULNERABLE,
      2,
    ).updatedUnit;
    const res3 = advanceBossTurnEnd({
      bossState,
      enemies: deepFreeze([deadBoss, nanShieldMinion]),
      battleTurn: 8,
    });
    expect(res3.enemies[1]!.shield).toBe(0);
    expect(Number.isFinite(res3.enemies[1]!.shield)).toBe(true);
    expect(getStatusStacks(res3.enemies[1]!, STATUS_VULNERABLE)).toBe(2);
    expect(res3.events).toEqual([]);
  });

  it('combat edge case: living minion with shield === 0 and vulnerable === 1 at boss death does NOT set enemyShieldBroken or add to brokenEnemyUids', () => {
    const start = findFloor5WardenBrazierBattle().state;
    const boss = start.battle!.enemies[0]!;
    const escort = start.battle!.enemies[1]!;

    // Stage a Phase-3 1-HP boss (0 shield) and unshielded escort (shield=0, vuln=2 -> EOT decays 2->1 before collapse)
    const stagedBoss: CreatureInstance = {
      ...boss,
      hp: 1,
      shield: 0,
      element: 'earth',
    };
    const stagedEscort = addStatusStacks(
      { ...escort, hp: 90, shield: 0, charge: 0 },
      STATUS_VULNERABLE,
      2,
    ).updatedUnit;
    const stagedState: RunState = {
      ...start,
      battle: {
        ...start.battle!,
        turn: 5,
        enemyShieldBroken: false,
        brokenEnemyUids: undefined,
        bossState: {
          ...start.battle!.bossState!,
          phase: 3,
          charge: null,
          turnsSinceCharge: 1,
        },
        enemies: [stagedBoss, stagedEscort],
      },
    };

    const next = step(stagedState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(next.phase).toBe('battle');
    expect(next.battle!.enemies[0]!.hp).toBe(0);
    expect(next.battle!.enemies[1]!.shield).toBe(0);
    expect(getStatusStacks(next.battle!.enemies[1]!, STATUS_VULNERABLE)).toBe(2);
    expect(
      next.lastEvents.some(
        (ev) => ev.type === 'shield_broken' && ev.targetUid === stagedEscort.uid,
      ),
    ).toBe(false);
    expect(next.lastEvents).toContainEqual({
      type: 'status_applied',
      targetUid: stagedEscort.uid,
      statusId: STATUS_VULNERABLE,
      stacks: 1,
    });
    expect(next.battle!.enemyShieldBroken).toBe(false);
    expect(next.battle!.brokenEnemyUids).toBeUndefined();
    expect(next.battle!.pactFactors.conditionMet).toBe(false);
  });

  it('multi-turn seal_gavel regain: after boss dies, seal_edict casting seal_gavel regains shield mid-turn and collapses again at EOT emitting shield_broken + updating brokenEnemyUids', () => {
    const start = findFloor5WardenBrazierBattle().state;
    const boss = start.battle!.enemies[0]!;
    const escort = start.battle!.enemies[1]!;

    // Stage post-boss-death Turn N+1 where boss is already dead, seal_edict has charge=2 (will cast seal_gavel),
    // and player party has seal stacks so seal_gavel detonates them into positive shield mid-turn!
    // Use enemyShieldBroken=false & brokenEnemyUids=undefined to prove this EOT collapse alone sets them.
    const deadBoss: CreatureInstance = { ...boss, hp: 0, shield: 0, element: 'earth' };
    const frontEscort = addStatusStacks(
      { ...escort, row: 'front', hp: 110, shield: 0, charge: 2 },
      STATUS_VULNERABLE,
      2,
    ).updatedUnit;
    const sealedParty = start.party.members.map((m) =>
      addStatusStacks({ ...m, hp: m.maxHp, shield: 40 }, STATUS_SEAL, 2).updatedUnit,
    );

    const stagedBossState = {
      ...start.battle!.bossState!,
      phase: 3 as const,
      charge: null,
      turnsSinceCharge: 0,
    };
    const stagedEnemies: readonly CreatureInstance[] = [deadBoss, frontEscort];
    const stagedIntents = buildEnemyIntents(
      stagedEnemies,
      sealedParty[start.party.activeIndex],
      6,
      CONTENT_PACK,
      {},
      sealedParty.length,
      sealedParty,
      10000,
      stagedBossState,
    );
    expect(stagedIntents.find((intent) => intent.actorUid === frontEscort.uid)?.skillId).toBe(
      'seal_gavel',
    );

    const stagedState: RunState = {
      ...start,
      party: {
        ...start.party,
        members: sealedParty,
      },
      battle: {
        ...start.battle!,
        turn: 6,
        enemyShieldBroken: false,
        brokenEnemyUids: undefined,
        bossState: stagedBossState,
        enemies: stagedEnemies,
        enemyIntents: stagedIntents,
      },
    };

    // Player voluntarily switches active (no damage dealt to seal_edict) so seal_edict casts seal_gavel,
    // gains shield from seal detonation, and then advanceBossTurnEnd collapses that regained shield!
    const next = step(stagedState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(next.phase).toBe('battle');

    const gavelAttack = next.lastEvents.find(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === frontEscort.uid &&
        ev.skillId === 'seal_gavel',
    );
    expect(gavelAttack).toBeDefined();

    const postEscort = next.battle!.enemies.find((e) => e.uid === frontEscort.uid)!;
    expect(postEscort.hp).toBeGreaterThan(0);
    expect(postEscort.shield).toBe(0);
    expect(getStatusStacks(postEscort, STATUS_VULNERABLE)).toBeGreaterThanOrEqual(2);

    // Must emit shield_broken when seal_gavel's regained shield collapses at EOT
    expect(next.lastEvents).toContainEqual({
      type: 'shield_broken',
      targetUid: frontEscort.uid,
    });
    expect(next.battle!.enemyShieldBroken).toBe(true);
    expect(next.battle!.brokenEnemyUids).toContain(frontEscort.uid);
    expect(next.battle!.pactFactors.conditionMet).toBe(true);
  });

  it('R2 Audit [P1/P2]: guards blank/untrimmed/unsafe UIDs (no invalid events or legacy-fallback escalation), collapses blank-UID escort when bossUid is blank, and repairs -5/0.5/-0 shields cleanly', () => {
    const start = findFloor5WardenBrazierBattle().state;
    const boss = start.battle!.enemies[0]!;
    const escort = start.battle!.enemies[1]!;

    // 1. Blank/untrimmed/unsafe escort UIDs must STILL collapse shield & gain vulnerable >= 2
    //    WITHOUT emitting save-invalid events!
    const deadBoss: CreatureInstance = { ...boss, hp: 0, shield: 0 };
    const blankUidEscort: CreatureInstance = { ...escort, uid: '', row: 'front', hp: 90, shield: 18 };
    const untrimmedUidEscort: CreatureInstance = { ...escort, uid: ' esc_pad ', row: 'back', hp: 90, shield: 12 };
    const unsafeUidEscort: CreatureInstance = { ...escort, uid: '__proto__', row: 'back', hp: 90, shield: 10 };
    const resInvalidUids = advanceBossTurnEnd({
      bossState: start.battle!.bossState!,
      enemies: deepFreeze([deadBoss, blankUidEscort, untrimmedUidEscort, unsafeUidEscort]),
      battleTurn: 4,
    });
    expect(resInvalidUids.events).toEqual([]);
    for (let i = 1; i <= 3; i += 1) {
      expect(resInvalidUids.enemies[i]!.shield).toBe(0);
      expect(getStatusStacks(resInvalidUids.enemies[i]!, STATUS_VULNERABLE)).toBe(2);
    }

    // 2. b6766d9d blank-UID parity: dead boss with uid:'' + bossUid:'' must NOT skip living escort with uid:''
    const blankDeadBoss: CreatureInstance = { ...boss, uid: '', hp: 0, shield: 0 };
    const resBlankBoss = advanceBossTurnEnd({
      bossState: { ...start.battle!.bossState!, bossUid: '' },
      enemies: deepFreeze([blankDeadBoss, blankUidEscort]),
      battleTurn: 4,
    });
    expect(resBlankBoss.enemies[1]!.shield).toBe(0);
    expect(getStatusStacks(resBlankBoss.enemies[1]!, STATUS_VULNERABLE)).toBe(2);
    expect(resBlankBoss.events).toEqual([]);

    // 3. Malformed shields (-5, 0.5, -0) with vulnerable >= 2 repair to +0 with events: [] (no spurious shield_broken)
    const negShieldEscort = addStatusStacks({ ...escort, uid: 'esc_neg', shield: -5 }, STATUS_VULNERABLE, 2).updatedUnit;
    const fracShieldEscort = addStatusStacks({ ...escort, uid: 'esc_frac', shield: 0.5 }, STATUS_VULNERABLE, 2).updatedUnit;
    const negZeroEscort = addStatusStacks({ ...escort, uid: 'esc_neg0', shield: -0 }, STATUS_VULNERABLE, 2).updatedUnit;
    const resMalformed = advanceBossTurnEnd({
      bossState: start.battle!.bossState!,
      enemies: deepFreeze([deadBoss, negShieldEscort, fracShieldEscort, negZeroEscort]),
      battleTurn: 5,
    });
    expect(resMalformed.events).toEqual([]);
    for (let i = 1; i <= 3; i += 1) {
      expect(Object.is(resMalformed.enemies[i]!.shield, 0)).toBe(true);
    }

    // 4. End-to-end combat guard: collapsing a blank-UID escort must NOT escalate
    //    { enemyShieldBroken: false, brokenEnemyUids: undefined } into { enemyShieldBroken: true, brokenEnemyUids: undefined }
    //    (which would falsely unlock shield_broken bond on another unbroken valid-UID enemy!).
    const unbrokenValidEscort: CreatureInstance = { ...escort, uid: 'esc_unbroken_valid', row: 'back', hp: 100, shield: 0 };
    const stagedState: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m) => ({ ...m, hp: m.maxHp, shield: 60 })),
      },
      battle: {
        ...start.battle!,
        turn: 5,
        enemyShieldBroken: false,
        brokenEnemyUids: undefined,
        pactTargetUid: unbrokenValidEscort.uid,
        enemies: [deadBoss, blankUidEscort, unbrokenValidEscort],
        enemyIntents: [],
        bossState: { ...start.battle!.bossState!, phase: 3 as const, charge: null, turnsSinceCharge: 0 },
      },
    };
    const afterBlankTurn = step(stagedState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterBlankTurn.phase).toBe('battle');
    expect(afterBlankTurn.battle!.enemyShieldBroken).toBe(false);
    expect(afterBlankTurn.battle!.brokenEnemyUids).toBeUndefined();
    expect(
      afterBlankTurn.lastEvents.some(
        (ev) => ev.type === 'shield_broken' && ev.targetUid === '',
      ),
    ).toBe(false);
    expect(afterBlankTurn.battle!.pactFactors.conditionMet).toBe(false);
  });
});
