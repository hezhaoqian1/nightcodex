import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createInitialBattleState,
  handleAttemptPact,
  handleBattleSwitch,
  handleUseSkill,
  isBossTargetEnemy,
} from '../src/sim/battle/combat';
import {
  isBossPhaseLockedForPact,
  type BossBattleState,
  type BossChargeState,
} from '../src/sim/boss/index';
import {
  createRun,
  step,
  type BattleState,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import {
  formatBondConditionLabel,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

function findUnboundNoCondSpecies() {
  const species = CONTENT_PACK.species.find(
    (s) =>
      s.bondCondition === undefined &&
      s.id !== 'echo_eave' &&
      s.id !== 'corrode_moss',
  );
  if (species === undefined) {
    throw new Error('Expected at least one unbound species without explicit bondCondition');
  }
  return species;
}

function makeEnemy(
  speciesId: string,
  overrides: Partial<CreatureInstance> & { readonly uid: string },
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (species === undefined) {
    throw new Error(`Unknown species: ${speciesId}`);
  }
  return {
    uid: overrides.uid,
    speciesId: species.id,
    clan: overrides.clan ?? species.clan,
    element: overrides.element ?? species.element,
    row: overrides.row ?? 'front',
    hp: overrides.hp ?? 120,
    maxHp: overrides.maxHp ?? 120,
    atk: overrides.atk ?? 10,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 8,
    shield: overrides.shield ?? 25,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 1,
    maxCharge: overrides.maxCharge ?? 3,
    skillIds: overrides.skillIds ?? [...species.skillIds],
    statuses: overrides.statuses ?? [],
    affixes: overrides.affixes ?? [],
    level: overrides.level ?? 3,
  };
}

function makeBossState(
  bossUid: string,
  overrides?: Partial<BossBattleState>,
): BossBattleState {
  return {
    archetypeId: 'f3_kiln',
    bossUid,
    phase: 2,
    maxPhases: 2,
    phaseThresholdsBp: [5000],
    turnsSinceCharge: 0,
    summonCount: 0,
    charge: null,
    ...overrides,
  };
}

const TAP_SKILL: SkillDef = {
  id: 'test_r100_4_tap',
  name: 'Test Tap',
  clan: 'echo',
  element: 'water',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 5,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 5 }],
  description: 'Low-damage probe skill.',
};

const ON_ENTER_NUKE_PASSIVE: SkillDef = {
  id: 'test_r100_4_enter_nuke',
  name: 'Test Enter Nuke',
  clan: 'echo',
  element: 'water',
  trigger: 'on_enter',
  target: 'enemy_all',
  effect: 'damage',
  power: 800,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 800 }],
  description: 'High-damage on-enter probe passive to force boss phase transition on entry.',
};

const TEST_CONTENT = {
  ...CONTENT_PACK,
  skills: [...CONTENT_PACK.skills, TAP_SKILL, ON_ENTER_NUKE_PASSIVE],
};

function makeBattleRunState(params: {
  readonly seed?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly bossState?: BossBattleState;
  readonly isBoss?: boolean;
  readonly activeFainted?: boolean;
  readonly pactTargetUid?: string | null;
  readonly overrideBattleBossState?: BossBattleState;
}): RunState {
  const baseRun = createRun(params.seed ?? 10041, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: TEST_CONTENT,
    maxFloors: 5,
  });
  const members = baseRun.party.members.map((member, idx) => ({
    ...member,
    hp: idx === 0 && params.activeFainted === true ? 0 : 600,
    maxHp: 600,
    atk: 50,
    spd: 999,
    skillIds: [TAP_SKILL.id],
  }));
  const party = {
    ...baseRun.party,
    activeIndex: 0,
    members,
  };
  const encounter: EncounterNode = {
    id: 'enc_r100_4_parity',
    speciesId: params.enemies[0]?.speciesId ?? 'ember_kiln',
    pos: { x: 1, y: 1 },
    tier: params.isBoss === false ? 'common' : 'boss',
    aiState: 'idle',
    aggroRadius: 0,
    resolved: false,
  };
  const initBattle = createInitialBattleState(
    encounter,
    params.enemies,
    party,
    baseRun.floorHostility,
    TEST_CONTENT,
    baseRun.relics,
    false,
    0,
    params.bossState,
  );
  const battle: BattleState = {
    ...initBattle,
    turn: 2,
    ...(params.pactTargetUid !== undefined ? { pactTargetUid: params.pactTargetUid } : {}),
    ...(params.overrideBattleBossState !== undefined
      ? { bossState: params.overrideBattleBossState }
      : {}),
  };
  return {
    ...baseRun,
    floor: 3,
    phase: 'battle',
    party,
    dungeon: {
      ...baseRun.dungeon,
      encounters: [encounter],
    },
    battle,
    lastEvents: [],
  };
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function descendToFloor(seed: number, targetFloor: number): RunState {
  let state = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: TEST_CONTENT,
    maxFloors: 5,
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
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
    state = step(onStairs, { type: 'interact' }, TEST_CONTENT);
    expect(state.floor).toBe(floor + 1);
  }
  return state;
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults, altars } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
    ...(altars ?? []).filter((a) => !a.used).map((a) => `${a.pos.x},${a.pos.y}`),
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
    const entered = step(pre, { type: 'move', dir: d.dir }, TEST_CONTENT);
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Failed to step into encounter ${encounter.id}`);
}

describe('[R100-4][P1] Sim<->UI Boss-target parity on missing/stale/blank bossUid + enterBattle call sites', () => {
  const noCondSpecies = findUnboundNoCondSpecies();

  it('aligns combat.ts and liveAdapter 1:1 when bossState exists with stale/absent bossUid (zero add-hijack across init, attempt_pact, turn-end, and switch)', () => {
    const escort0 = makeEnemy(noCondSpecies.id, {
      uid: 'escort_stale_0',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 30,
    });
    const escort1 = makeEnemy(noCondSpecies.id, {
      uid: 'escort_stale_1',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 20,
    });
    const staleBossState = makeBossState('missing_boss', { phase: 2, maxPhases: 2 });

    // Direct helper contract: hasBossState=true forbids lead-enemy hijack when bossUid is absent from enemies
    expect(isBossTargetEnemy(true, [escort0], escort0, 'missing_boss', true)).toBe(false);
    expect(
      isBossTargetEnemy(
        true,
        [null as unknown as CreatureInstance, escort0],
        escort0,
        'missing_boss',
        true,
      ),
    ).toBe(false);

    // Single surviving escort with unbroken shield > 0 & stale bossUid
    const singleState = makeBattleRunState({
      enemies: [escort0],
      bossState: staleBossState,
    });

    // 1. createInitialBattleState must NOT assign Boss shield_broken condition to escort0
    expect(singleState.battle?.pactFactors.bondCondition).toBeNull();
    expect(singleState.battle?.pactFactors.conditionMet).toBe(true);

    // 2. liveAdapter ViewModel must match combat 1:1
    const vmSingle = projectRunStateToViewModel(singleState, {
      content: TEST_CONTENT,
      selectedTargetIndex: 0,
    });
    expect(vmSingle.battle?.foes[0]?.isBoss).toBe(false);
    expect(vmSingle.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmSingle.battle?.binding?.conditionMet).toBe(true);

    // 3. handleAttemptPact must execute pact_attempted (NOT reject with pact_condition_not_met)
    const pactRes = handleAttemptPact(
      singleState,
      { type: 'attempt_pact', targetIndex: 0 },
      singleState.tick + 1,
      TEST_CONTENT,
    );
    expect(
      pactRes.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
      ),
    ).toBe(false);
    expect(
      pactRes.lastEvents.some(
        (ev) => ev.type === 'pact_attempted' && ev.targetUid === escort0.uid,
      ),
    ).toBe(true);

    // 4. Explicit non-default target selection with two escorts [escort0, escort1]
    const duoState = makeBattleRunState({
      enemies: [escort0, escort1],
      bossState: staleBossState,
      pactTargetUid: escort1.uid,
    });
    const vmDuoSelect0 = projectRunStateToViewModel(duoState, {
      content: TEST_CONTENT,
      selectedTargetIndex: 0,
    });
    expect(vmDuoSelect0.battle?.foes[0]?.isBoss).toBe(false);
    expect(vmDuoSelect0.battle?.foes[1]?.isBoss).toBe(false);
    expect(vmDuoSelect0.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmDuoSelect0.battle?.binding?.conditionMet).toBe(true);

    const duoPact0 = handleAttemptPact(
      duoState,
      { type: 'attempt_pact', targetIndex: 0 },
      duoState.tick + 1,
      TEST_CONTENT,
    );
    expect(
      duoPact0.lastEvents.some(
        (ev) => ev.type === 'pact_attempted' && ev.targetUid === escort0.uid,
      ),
    ).toBe(true);

    // 5. Turn-end pactFactors after non-lethal tap keep escort0 non-boss
    const afterTap = handleUseSkill(
      singleState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      singleState.tick + 1,
      TEST_CONTENT,
    );
    expect(afterTap.battle?.pactFactors.bondCondition).toBeNull();
    expect(afterTap.battle?.pactFactors.conditionMet).toBe(true);

    // 6. Forced switch pactFactors keep escort0 non-boss
    const faintedState = makeBattleRunState({
      enemies: [escort0],
      bossState: staleBossState,
      activeFainted: true,
    });
    const afterSwitch = handleBattleSwitch(
      faintedState,
      1,
      faintedState.tick + 1,
      TEST_CONTENT,
    );
    expect(afterSwitch.battle?.pactFactors.bondCondition).toBeNull();
    expect(afterSwitch.battle?.pactFactors.conditionMet).toBe(true);
  });

  it('aligns combat.ts, isBossPhaseLockedForPact, and liveAdapter 1:1 on blank/empty/whitespace/undefined bossUid (including matching blank enemy UIDs)', () => {
    const blankBossUids: ReadonlyArray<string | undefined> = ['', '   ', '\t\n', '\u3000', undefined];

    for (const badUid of blankBossUids) {
      const escortNormal = makeEnemy(noCondSpecies.id, {
        uid: 'escort_normal_uid',
        row: 'front',
        hp: 100,
        maxHp: 100,
        shield: 25,
      });
      const escortMatchingBlank = makeEnemy(noCondSpecies.id, {
        uid: badUid as unknown as string,
        row: 'front',
        hp: 100,
        maxHp: 100,
        shield: 25,
      });
      const blankBossState = makeBossState(badUid as unknown as string, {
        phase: 1,
        maxPhases: 2,
      });

      // Strict hasBossState=true returns false for both normal and blank-UID escorts
      expect(isBossTargetEnemy(true, [escortNormal], escortNormal, badUid, true)).toBe(false);
      expect(
        isBossTargetEnemy(true, [escortMatchingBlank], escortMatchingBlank, badUid, true),
      ).toBe(false);

      // Phase lock must NEVER match "" === "" or "   " === "   " or undefined === undefined
      expect(isBossPhaseLockedForPact(blankBossState, escortNormal)).toBe(false);
      expect(isBossPhaseLockedForPact(blankBossState, escortMatchingBlank)).toBe(false);

      for (const targetEscort of [escortNormal, escortMatchingBlank]) {
        const state = makeBattleRunState({
          enemies: [targetEscort],
          bossState: blankBossState,
        });
        expect(state.battle?.pactFactors.bondCondition).toBeNull();
        expect(state.battle?.pactFactors.conditionMet).toBe(true);

        const vm = projectRunStateToViewModel(state, {
          content: TEST_CONTENT,
          selectedTargetIndex: 0,
        });
        expect(vm.battle?.foes[0]?.isBoss).toBe(false);
        expect(vm.battle?.binding?.bondConditionLabel).toBeNull();
        expect(vm.battle?.binding?.conditionMet).toBe(true);

        const pactRes = handleAttemptPact(
          state,
          { type: 'attempt_pact', targetIndex: 0 },
          state.tick + 1,
          TEST_CONTENT,
        );
        expect(
          pactRes.lastEvents.some(
            (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
          ),
          `badUid=${JSON.stringify(badUid)} targetUid=${JSON.stringify(targetEscort.uid)} must not reject pact`,
        ).toBe(false);
        expect(pactRes.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(true);
      }
    }
  });

  it('preserves positive non-first/dead bossUid matching, legacy bossState-less fallback, malformed non-record bossState parity, and 3/4-arg helper compatibility', () => {
    const escort = makeEnemy(noCondSpecies.id, {
      uid: 'pos_escort_0',
      row: 'front',
      hp: 95,
      maxHp: 95,
      shield: 20,
    });
    const livingBoss = makeEnemy(noCondSpecies.id, {
      uid: 'pos_boss_1',
      row: 'back',
      hp: 240,
      maxHp: 240,
      shield: 35,
    });
    const deadBoss = makeEnemy(noCondSpecies.id, {
      uid: 'pos_boss_dead_1',
      row: 'back',
      hp: 0,
      maxHp: 240,
      shield: 0,
    });

    // 1. Valid non-first bossUid (living and dead): boss is true, escort is false in BOTH sim & UI
    for (const boss of [livingBoss, deadBoss]) {
      const bossState = makeBossState(boss.uid, { phase: 2, maxPhases: 2 });
      expect(isBossTargetEnemy(true, [escort, boss], escort, boss.uid, true)).toBe(false);
      expect(isBossTargetEnemy(true, [escort, boss], boss, boss.uid, true)).toBe(true);

      const state = makeBattleRunState({
        enemies: [escort, boss],
        bossState,
      });
      const vm0 = projectRunStateToViewModel(state, {
        content: TEST_CONTENT,
        selectedTargetIndex: 0,
      });
      expect(vm0.battle?.foes[0]?.isBoss).toBe(false);
      expect(vm0.battle?.foes[1]?.isBoss).toBe(true);
      expect(vm0.battle?.binding?.bondConditionLabel).toBeNull();
      expect(vm0.battle?.binding?.conditionMet).toBe(true);

      const escortPact = handleAttemptPact(
        state,
        { type: 'attempt_pact', targetIndex: 0 },
        state.tick + 1,
        TEST_CONTENT,
      );
      expect(
        escortPact.lastEvents.some(
          (ev) => ev.type === 'pact_attempted' && ev.targetUid === escort.uid,
        ),
      ).toBe(true);
    }

    // 2. Legacy boss battle WITHOUT bossState: enemies[0] IS boss in BOTH sim & UI
    const legacyState = makeBattleRunState({
      enemies: [escort, livingBoss],
      bossState: undefined,
    });
    expect(legacyState.battle?.bossState).toBeUndefined();
    expect(legacyState.battle?.pactFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(legacyState.battle?.pactFactors.conditionMet).toBe(false);

    const vmLegacy = projectRunStateToViewModel(legacyState, {
      content: TEST_CONTENT,
      selectedTargetIndex: 0,
    });
    expect(vmLegacy.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmLegacy.battle?.foes[1]?.isBoss).toBe(false);
    expect(vmLegacy.battle?.binding?.bondConditionLabel).toBe(
      formatBondConditionLabel({ kind: 'shield_broken' }),
    );
    expect(vmLegacy.battle?.binding?.conditionMet).toBe(false);

    const legacyPact0 = handleAttemptPact(
      legacyState,
      { type: 'attempt_pact', targetIndex: 0 },
      legacyState.tick + 1,
      TEST_CONTENT,
    );
    expect(
      legacyPact0.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
      ),
    ).toBe(true);

    // 3. Malformed non-record bossState (array) matches liveAdapter isRecord() fallback 1:1
    const malformedState = makeBattleRunState({
      enemies: [escort, livingBoss],
      bossState: undefined,
      overrideBattleBossState: [] as unknown as BossBattleState,
    });
    const vmMalformed = projectRunStateToViewModel(malformedState, {
      content: TEST_CONTENT,
      selectedTargetIndex: 0,
    });
    expect(vmMalformed.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmMalformed.battle?.binding?.conditionMet).toBe(false);
    const malformedPact = handleAttemptPact(
      malformedState,
      { type: 'attempt_pact', targetIndex: 0 },
      malformedState.tick + 1,
      TEST_CONTENT,
    );
    expect(
      malformedPact.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
      ),
    ).toBe(true);

    // 4. Direct 3-arg and 4-arg isBossTargetEnemy legacy fallback (no 5th arg) remains intact
    expect(isBossTargetEnemy(true, [escort, livingBoss], escort)).toBe(true);
    expect(isBossTargetEnemy(true, [escort, livingBoss], escort, 'nonexistent_boss_uid')).toBe(
      true,
    );
    expect(isBossTargetEnemy(true, [escort, livingBoss], escort, '')).toBe(true);
    expect(isBossTargetEnemy(true, [escort, livingBoss], livingBoss, 'nonexistent_boss_uid')).toBe(
      false,
    );
  });

  it('wires bossState into createInitialBattleState and bossState.bossUid/hasBossState into isBossTargetEnemy inside src/sim/index.ts enterBattle', () => {
    // 1. Behavioral proof: createInitialBattleState with bossState (active charge + non-first bossUid)
    //    emits the boss ultimate intent AND computes non-boss pactFactors for escort[0]
    const escort = makeEnemy(noCondSpecies.id, {
      uid: 'init_escort_0',
      row: 'front',
      hp: 90,
      maxHp: 90,
      shield: 20,
    });
    const boss = makeEnemy('ember_kiln', {
      uid: 'init_boss_1',
      row: 'back',
      hp: 260,
      maxHp: 260,
      shield: 35,
    });
    const activeCharge: BossChargeState = {
      ultimateId: 'kiln_inferno',
      element: 'fire',
      targetRow: 'all',
      basePower: 220,
      pierceShield: true,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['shield_break'],
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
    };
    const chargedBossState = makeBossState(boss.uid, {
      phase: 2,
      maxPhases: 2,
      charge: activeCharge,
    });
    const baseRun = createRun(10042, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: TEST_CONTENT,
      maxFloors: 5,
    });
    const bossEnc: EncounterNode = {
      id: 'enc_init_charged_boss',
      speciesId: boss.speciesId,
      pos: { x: 1, y: 1 },
      tier: 'boss',
      aiState: 'idle',
      aggroRadius: 0,
      resolved: false,
    };
    const battleWithBossState = createInitialBattleState(
      bossEnc,
      [escort, boss],
      baseRun.party,
      baseRun.floorHostility,
      TEST_CONTENT,
      baseRun.relics,
      false,
      0,
      chargedBossState,
    );
    const bossIntentWithState = battleWithBossState.enemyIntents.find(
      (it) => it.actorUid === boss.uid,
    );
    expect(bossIntentWithState?.skillId).toBe(activeCharge.ultimateId);
    expect(battleWithBossState.pactTargetUid).toBe(escort.uid);
    expect(battleWithBossState.pactFactors.bondCondition).toBeNull();
    expect(battleWithBossState.pactFactors.conditionMet).toBe(true);

    // 2. End-to-end enterBattle on Floor 3 Boss encounter with on_enter passive triggering phase transition on entry
    const f3Explore = descendToFloor(10043, 3);
    const f3BossEnc = f3Explore.dungeon.encounters.find((enc) => enc.tier === 'boss');
    expect(f3BossEnc).toBeDefined();
    const boostedExplore: RunState = {
      ...f3Explore,
      party: {
        ...f3Explore.party,
        members: f3Explore.party.members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                atk: 300,
                skillIds: [...m.skillIds, ON_ENTER_NUKE_PASSIVE.id],
              }
            : m,
        ),
      },
    };
    const enteredBoss = stepIntoEncounter(boostedExplore, f3BossEnc!);
    expect(enteredBoss.phase).toBe('battle');
    expect(enteredBoss.battle?.isBoss).toBe(true);
    expect(enteredBoss.battle?.bossState).toBeDefined();
    expect(enteredBoss.battle?.bossState?.phase).toBe(2);
    expect(
      enteredBoss.lastEvents.some((ev) => ev.type === 'boss_phase_changed' && ev.toPhase === 2),
    ).toBe(true);
    const enteredLivingCount = enteredBoss.battle!.enemies.filter((e) => e.hp > 0).length;
    expect(enteredBoss.battle!.enemyIntents.length).toBe(enteredLivingCount);

    const vmEntered = projectRunStateToViewModel(enteredBoss, { content: TEST_CONTENT });
    expect(vmEntered.battle?.bossStage?.phase).toBe(2);
    expect(vmEntered.battle?.foes[0]?.isBoss).toBe(true);

    // 3. Exact source-wiring check for src/sim/index.ts enterBattle call sites (missed in dbddfd13)
    const simIndexSrc = readFileSync(resolve(process.cwd(), 'src/sim/index.ts'), 'utf8');
    const enterBattleIdx = simIndexSrc.indexOf('function enterBattle(');
    expect(enterBattleIdx).toBeGreaterThan(0);
    const enterBattleBody = simIndexSrc.slice(enterBattleIdx, enterBattleIdx + 30000);

    const initCallMatch = /const\s+baseBattle\s*=\s*createInitialBattleState\(([\s\S]*?)\);/.exec(
      enterBattleBody,
    );
    expect(initCallMatch, 'enterBattle must call createInitialBattleState(...)').not.toBeNull();
    const initArgs = initCallMatch![1]!
      .split(',')
      .map((arg) => arg.trim())
      .filter((arg) => arg.length > 0);
    expect(
      initArgs.length,
      `createInitialBattleState in enterBattle must pass 9 args including bossState (got: ${initArgs.join(', ')})`,
    ).toBe(9);
    expect(initArgs[8]).toBe('bossState');

    const bossTargetCallMatch = /isBossTargetEnemy\(([^)]+)\)/.exec(enterBattleBody);
    expect(bossTargetCallMatch, 'enterBattle must call isBossTargetEnemy(...)').not.toBeNull();
    const bossTargetArgs = bossTargetCallMatch![1]!
      .split(',')
      .map((arg) => arg.trim())
      .filter((arg) => arg.length > 0);
    expect(
      bossTargetArgs.length,
      `isBossTargetEnemy in enterBattle must pass 5 args including bossState?.bossUid and bossState != null (got: ${bossTargetArgs.join(', ')})`,
    ).toBe(5);
    expect(bossTargetArgs[3]).toBe('bossState?.bossUid');
    expect(bossTargetArgs[4]).toMatch(/^bossState\s*!==?\s*(?:null|undefined)$/);
  });
});
