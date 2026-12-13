import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  handleAttemptPact,
  handleBattleSwitch,
  handleUseSkill,
  resolveBossBattleDeathCause,
} from '../src/sim/battle/combat';
import {
  triggerHitAndBreakPassives,
  triggerUnitPassives,
  type PassiveExecutionState,
} from '../src/sim/battle/passives';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SkillDef,
} from '../src/sim/index';

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function enterFirstBattle(seed = 11901): RunState {
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const enc = base.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  if (enc === undefined) {
    throw new Error('Expected at least one unresolved non-boss encounter');
  }
  const { width, height, tiles } = base.dungeon;
  for (const d of DIRS) {
    const px = enc.pos.x - d.dx;
    const py = enc.pos.y - d.dy;
    if (
      px >= 0 &&
      py >= 0 &&
      px < width &&
      py < height &&
      tiles[py * width + px] !== 'wall'
    ) {
      const positioned: RunState = {
        ...base,
        dungeon: {
          ...base.dungeon,
          playerPos: { x: px, y: py },
          encounters: base.dungeon.encounters.map((e) =>
            e.id === enc.id ? e : { ...e, resolved: true },
          ),
        },
      };
      const entered = step(positioned, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (entered.phase === 'battle' && entered.battle !== null) {
        return entered;
      }
    }
  }
  throw new Error('Failed to enter battle');
}

function makeUnit(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return {
    uid: 'u_player_0',
    speciesId: 'echo_eave',
    element: 'water',
    clan: 'echo',
    row: 'front',
    level: 3,
    hp: 60,
    maxHp: 60,
    shield: 10,
    atk: 16,
    def: 8,
    spd: 14,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: ['echo_toll'],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

function makePassiveState(
  partyMembers: readonly CreatureInstance[],
  enemies: readonly CreatureInstance[],
  activeIndex = 0,
): PassiveExecutionState {
  return {
    partyMembers,
    activeIndex,
    enemies,
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    damageDealt: 0,
    damageTaken: 0,
    creaturesLost: 0,
    activeFainted: false,
    events: [],
    onHitTriggeredUids: new Set<string>(),
    relics: [],
    battleTurn: 1,
    triggeredOnceKeys: new Set<string>(),
    brokenEnemyUids: new Set<string>(),
    enemyAdvantageHitsByUid: new Map<string, number>(),
    hostilityReliefByUid: new Map<string, number>(),
    weaknessAttemptedUids: new Set<string>(),
  };
}

function makePactReadyBattleState(seed = 11902): RunState {
  const inBattle = enterFirstBattle(seed);
  const battle = inBattle.battle!;
  const target = battle.enemies[0]!;
  // Ensure pact condition is unequivocally satisfied (low HP, broken shield, high weakness).
  const readyEnemy: CreatureInstance = {
    ...target,
    hp: Math.max(1, Math.floor(target.maxHp / 5)),
    shield: 0,
    weakness: 3,
    hostility: 0,
  };
  return {
    ...inBattle,
    floorHostility: 0,
    battle: {
      ...battle,
      enemies: [readyEnemy, ...battle.enemies.slice(1)],
      enemyShieldBroken: true,
      brokenEnemyUids: [readyEnemy.uid],
      enemyAdvantageHits: 3,
      enemyAdvantageHitsByUid: { [readyEnemy.uid]: 3 },
    },
  };
}

describe('[R119-1][P1] NaN/non-finite battle & stats counters hardening', () => {
  it('rejects attempt_pact with pact_attempts_exhausted and keeps stateHash safe when pactAttempts is NaN/Infinity', () => {
    const ready = makePactReadyBattleState(11903);
    for (const badAttempts of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const corrupted: RunState = {
        ...ready,
        battle: {
          ...ready.battle!,
          pactAttempts: badAttempts,
          maxPactAttempts: 3,
        },
      };
      const next = step(corrupted, { type: 'attempt_pact' }, CONTENT_PACK);
      expect(next.lastEvents).toContainEqual({
        type: 'action_ignored',
        inputType: 'attempt_pact',
        reason: 'pact_attempts_exhausted',
      });
      expect(next.battle).not.toBeNull();
      expect(Number.isFinite(next.battle!.pactAttempts)).toBe(true);
      expect(next.battle!.pactAttempts).toBe(3);
      expect(next.battle!.maxPactAttempts).toBe(3);
      expect(() => stateHash(next)).not.toThrow();
      expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
    }
  });

  it('rejects attempt_pact with pact_attempts_exhausted and keeps stateHash safe when maxPactAttempts is NaN/Infinity', () => {
    const ready = makePactReadyBattleState(11904);
    for (const badMax of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const corrupted: RunState = {
        ...ready,
        battle: {
          ...ready.battle!,
          pactAttempts: 0,
          maxPactAttempts: badMax,
        },
      };
      const next = step(corrupted, { type: 'attempt_pact' }, CONTENT_PACK);
      expect(next.lastEvents).toContainEqual({
        type: 'action_ignored',
        inputType: 'attempt_pact',
        reason: 'pact_attempts_exhausted',
      });
      expect(next.battle).not.toBeNull();
      expect(Number.isFinite(next.battle!.maxPactAttempts)).toBe(true);
      expect(next.battle!.maxPactAttempts).toBe(0);
      expect(next.battle!.pactAttempts).toBe(0);
      expect(() => stateHash(next)).not.toThrow();
      expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
    }
  });

  it('sanitizes NaN/non-finite battle.turn, enrage/advantage/pact counters, and stats counters in resolveSpeedOrderedBattleTurn without crashing stateHash', () => {
    const inBattle = enterFirstBattle(11905);
    const battle = inBattle.battle!;
    const beefyEnemies = battle.enemies.map((e) => ({ ...e, hp: 500, maxHp: 500 }));
    const corrupted: RunState = {
      ...inBattle,
      battle: {
        ...battle,
        turn: Number.NaN,
        enemies: beefyEnemies,
        enemyEnrageStacks: Number.NaN,
        enemyAdvantageHits: Number.NaN,
        pactAttempts: Number.NaN,
        maxPactAttempts: 3,
      },
      stats: {
        ...inBattle.stats,
        damageDealt: Number.NaN,
        damageTaken: Number.POSITIVE_INFINITY,
        creaturesLost: Number.NaN,
        pactsAttempted: Number.NaN,
        pactsSucceeded: Number.NaN,
      },
    };

    const next = step(corrupted, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(next.phase).toBe('battle');
    expect(next.battle).not.toBeNull();
    expect(next.battle!.turn).toBe(2);
    expect(next.battle!.enemyEnrageStacks).toBe(0);
    expect(Number.isInteger(next.battle!.enemyAdvantageHits)).toBe(true);
    expect(next.battle!.enemyAdvantageHits).toBeGreaterThanOrEqual(0);
    // Fail-closed: corrupted pactAttempts=NaN stays exhausted at safeMaxPactAttempts (3), cannot reset to 0 via use_skill
    expect(next.battle!.pactAttempts).toBe(3);
    expect(next.battle!.maxPactAttempts).toBe(3);
    expect(Number.isInteger(next.stats.damageDealt)).toBe(true);
    expect(next.stats.damageDealt).toBeGreaterThan(0);
    expect(Number.isInteger(next.stats.damageTaken)).toBe(true);
    expect(next.stats.damageTaken).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(next.stats.creaturesLost)).toBe(true);
    expect(next.stats.creaturesLost).toBeGreaterThanOrEqual(0);
    expect(next.stats.pactsAttempted).toBe(0);
    expect(next.stats.pactsSucceeded).toBe(0);
    expect(() => stateHash(next)).not.toThrow();
    expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);

    // Subsequent pact attempt must STILL be exhausted (no bypass via use_skill turn)
    const afterPact = step(next, { type: 'attempt_pact' }, CONTENT_PACK);
    expect(afterPact.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'attempt_pact',
      reason: 'pact_attempts_exhausted',
    });
    expect(() => stateHash(afterPact)).not.toThrow();
  });

  it('sanitizes maxPactAttempts=NaN on nextBattle and battlesWon=NaN on battle victory so stateHash never crashes', () => {
    const inBattle = enterFirstBattle(11906);
    const battle = inBattle.battle!;
    const beefyEnemies = battle.enemies.map((e) => ({ ...e, hp: 500, maxHp: 500 }));
    const corruptedMid: RunState = {
      ...inBattle,
      battle: {
        ...battle,
        turn: Number.POSITIVE_INFINITY,
        enemies: beefyEnemies,
        maxPactAttempts: Number.NaN,
      },
      stats: {
        ...inBattle.stats,
        damageDealt: Number.NaN,
        battlesWon: Number.NaN,
      },
    };
    const nextMid = step(corruptedMid, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(nextMid.battle).not.toBeNull();
    expect(nextMid.battle!.turn).toBe(2);
    expect(nextMid.battle!.maxPactAttempts).toBe(0);
    expect(Number.isFinite(nextMid.stats.battlesWon)).toBe(true);
    expect(() => stateHash(nextMid)).not.toThrow();

    // Victory branch: kill 1-HP enemy with battlesWon=NaN & damageDealt=NaN
    const oneHpEnemy: CreatureInstance = { ...battle.enemies[0]!, hp: 1, shield: 0 };
    const corruptedWin: RunState = {
      ...inBattle,
      battle: {
        ...battle,
        turn: Number.NaN,
        enemies: [oneHpEnemy],
      },
      stats: {
        ...inBattle.stats,
        battlesWon: Number.NaN,
        damageDealt: Number.NaN,
        damageTaken: Number.NaN,
        creaturesLost: Number.NaN,
        pactsAttempted: Number.NaN,
        pactsSucceeded: Number.NaN,
      },
    };
    const nextWin = step(corruptedWin, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(nextWin.phase).toBe('explore');
    expect(nextWin.stats.battlesWon).toBe(1);
    expect(nextWin.stats.damageDealt).toBeGreaterThan(0);
    expect(() => stateHash(nextWin)).not.toThrow();
  });
});

describe('[R119-2][P1] passives & resolveBossBattleDeathCause null/sparse/missing-skillIds hardening', () => {
  it('triggerUnitPassives handles partyMembers=[validActive, null], [null], sparse [, validActive], and missing skillIds without crashing', () => {
    const active = makeUnit({ uid: 'p_0', skillIds: ['echo_toll'] });
    const enemy = makeUnit({ uid: 'e_0', speciesId: 'corrode_moss', skillIds: ['ember_flare'] });

    // 1) [validActive, null] — executes passive cleanly on index 0 and ignores null index 1
    const resMixed = triggerUnitPassives({
      state: makePassiveState([active, null as unknown as CreatureInstance], [enemy], 0),
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_enter',
      depth: 0,
      content: CONTENT_PACK,
    });
    expect(resMixed.events.length).toBeGreaterThan(0);

    const resNullOwner = triggerUnitPassives({
      state: makePassiveState([active, null as unknown as CreatureInstance], [enemy], 0),
      ownerSide: 'player',
      ownerIndex: 1,
      trigger: 'on_enter',
      depth: 0,
      content: CONTENT_PACK,
    });
    expect(resNullOwner.events).toEqual([]);

    // 2) [null] — returns safely without crashing for both sides
    const resOnlyNullPlayer = triggerUnitPassives({
      state: makePassiveState([null as unknown as CreatureInstance], [enemy], 0),
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_enter',
      depth: 0,
      content: CONTENT_PACK,
    });
    expect(resOnlyNullPlayer.events).toEqual([]);

    const resOnlyNullPartyEnemyOwner = triggerUnitPassives({
      state: makePassiveState([null as unknown as CreatureInstance], [makeUnit({ uid: 'e_1', skillIds: ['echo_toll'] })], 0),
      ownerSide: 'enemy',
      ownerIndex: 0,
      trigger: 'on_enter',
      depth: 0,
      content: CONTENT_PACK,
    });
    expect(resOnlyNullPartyEnemyOwner.events).toEqual([]);

    // 3) True JS sparse array [, validActive] (hole at index 0) and sparse enemies [, enemy]
    const sparseParty: CreatureInstance[] = [];
    sparseParty[1] = active;
    const sparseEnemies: CreatureInstance[] = [];
    sparseEnemies[1] = enemy;

    const resHoleOwner = triggerUnitPassives({
      state: makePassiveState(sparseParty, sparseEnemies, 1),
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_enter',
      depth: 0,
      content: CONTENT_PACK,
    });
    expect(resHoleOwner.events).toEqual([]);

    const resSparseValid = triggerUnitPassives({
      state: makePassiveState(sparseParty, sparseEnemies, 1),
      ownerSide: 'player',
      ownerIndex: 1,
      trigger: 'on_enter',
      depth: 0,
      content: CONTENT_PACK,
    });
    expect(resSparseValid.events.length).toBeGreaterThan(0);

    // 4) Missing / non-array skillIds
    const missingSkillsUnit = {
      ...active,
      skillIds: undefined as unknown as readonly string[],
    };
    const resMissingSkills = triggerUnitPassives({
      state: makePassiveState([missingSkillsUnit], [enemy], 0),
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_enter',
      depth: 0,
      content: CONTENT_PACK,
    });
    expect(resMissingSkills.events).toEqual([]);

    // 5) content.skills with null/sparse entries + passive chargeGain with null neighbor
    const chargePassive: SkillDef = {
      id: 'test_enter_charge',
      name: 'Test Enter Charge',
      description: 'Test passive',
      element: 'water',
      clan: 'echo',
      trigger: 'on_enter',
      target: 'self',
      effect: 'shield',
      power: 8,
      chargeGain: 1,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 8 }],
    };
    const sparseSkills: SkillDef[] = [];
    sparseSkills[0] = null as unknown as SkillDef;
    sparseSkills[2] = chargePassive;
    const customContent: ContentPack = {
      ...CONTENT_PACK,
      skills: sparseSkills,
    };
    const chargeOwner = makeUnit({ uid: 'p_chg', charge: 1, maxCharge: 4, skillIds: ['test_enter_charge'] });
    const resCharge = triggerUnitPassives({
      state: makePassiveState([chargeOwner, null as unknown as CreatureInstance], [enemy], 0),
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_enter',
      depth: 0,
      content: customContent,
    });
    expect(resCharge.partyMembers[0]?.charge).toBe(2);
  });

  it('triggerHitAndBreakPassives handles null and true sparse entries in partyMembers and enemies without crashing', () => {
    const breaker = makeUnit({ uid: 'p_break', skillIds: ['uni_iron_break'] });
    const enemyOnHit = makeUnit({ uid: 'e_hit', speciesId: 'ember_candle', skillIds: ['ember_flare'] });

    // Null entries in both partyMembers and enemies, including damagedTargetIndices pointing at null
    const resNulls = triggerHitAndBreakPassives({
      state: makePassiveState(
        [breaker, null as unknown as CreatureInstance],
        [null as unknown as CreatureInstance, enemyOnHit],
        0,
      ),
      attackerSide: 'player',
      attackerIndex: 0,
      brokenTargetIndices: [0, 1],
      damagedTargetIndices: [0, 1],
      depth: 0,
      content: CONTENT_PACK,
    });
    expect(resNulls.onHitTriggeredUids.has('e_hit')).toBe(true);
    expect(resNulls.events.length).toBeGreaterThan(0);

    // True JS sparse holes [, breaker] and [, enemyOnHit]
    const sparseParty: CreatureInstance[] = [];
    sparseParty[1] = breaker;
    const sparseEnemies: CreatureInstance[] = [];
    sparseEnemies[1] = enemyOnHit;

    const resSparse = triggerHitAndBreakPassives({
      state: makePassiveState(sparseParty, sparseEnemies, 1),
      attackerSide: 'player',
      attackerIndex: 1,
      brokenTargetIndices: [0, 1],
      damagedTargetIndices: [0, 1],
      depth: 0,
      content: CONTENT_PACK,
    });
    expect(resSparse.onHitTriggeredUids.has('e_hit')).toBe(true);

    // All-null enemies stops cleanly without throwing
    const resAllNullEnemies = triggerHitAndBreakPassives({
      state: makePassiveState([breaker], [null as unknown as CreatureInstance], 0),
      attackerSide: 'player',
      attackerIndex: 0,
      brokenTargetIndices: [0],
      damagedTargetIndices: [0],
      depth: 0,
      content: CONTENT_PACK,
    });
    expect(resAllNullEnemies.events).toEqual([]);
  });

  it('resolveBossBattleDeathCause handles null, true sparse, and non-array enemies without crashing', () => {
    const boss = makeUnit({ uid: 'boss_uid_1', speciesId: 'corrode_abyss' });

    // Null entry before boss with explicit bossUid
    expect(
      resolveBossBattleDeathCause(
        true,
        [null as unknown as CreatureInstance, boss],
        'party_defeated',
        'boss_uid_1',
      ),
    ).toBe('corrode_abyss');

    // True sparse array [, boss] with explicit bossUid
    const sparseBossEnemies: CreatureInstance[] = [];
    sparseBossEnemies[1] = boss;
    expect(
      resolveBossBattleDeathCause(true, sparseBossEnemies, 'party_defeated', 'boss_uid_1'),
    ).toBe('corrode_abyss');

    // Null/sparse leading entry without bossUid falls back to first non-null enemy
    expect(
      resolveBossBattleDeathCause(
        true,
        [null as unknown as CreatureInstance, boss],
        'party_defeated',
      ),
    ).toBe('corrode_abyss');
    expect(resolveBossBattleDeathCause(true, sparseBossEnemies, 'party_defeated')).toBe(
      'corrode_abyss',
    );

    // All-null or non-array enemies returns fallbackCause
    expect(
      resolveBossBattleDeathCause(
        true,
        [null as unknown as CreatureInstance],
        'party_defeated',
        'boss_uid_1',
      ),
    ).toBe('party_defeated');
    expect(
      resolveBossBattleDeathCause(
        true,
        null as unknown as readonly CreatureInstance[],
        'party_defeated',
        'boss_uid_1',
      ),
    ).toBe('party_defeated');

    // Empty array [] and empty-slot sparse array new Array(2) return fallbackCause
    expect(resolveBossBattleDeathCause(true, [], 'party_defeated', 'boss_uid_1')).toBe(
      'party_defeated',
    );
    expect(resolveBossBattleDeathCause(true, [], 'party_defeated')).toBe('party_defeated');
    expect(
      resolveBossBattleDeathCause(
        true,
        new Array<CreatureInstance>(2),
        'party_defeated',
        'boss_uid_1',
      ),
    ).toBe('party_defeated');
    expect(
      resolveBossBattleDeathCause(true, new Array<CreatureInstance>(2), 'party_defeated'),
    ).toBe('party_defeated');
  });

  it('preserves exact 0-line shift on all 12 docs/PARITY.md §6 anchors in src/sim/battle/combat.ts', () => {
    const lines = readFileSync(resolve(process.cwd(), 'src/sim/battle/combat.ts'), 'utf8').split(
      /\r?\n/,
    );
    const expectedAnchors: readonly [number, string][] = [
      [145, 'resolveEnemyTargetRow'],
      [198, 'ignoreAction'],
      [206, 'syncPartyRows'],
      [253, 'applyDamageToUnit'],
      [1245, 'scaleEnemyStat'],
      [1390, 'createEnemyCreatureFromSlot'],
      [1723, 'computePactFactors'],
      [1853, 'createInitialBattleState'],
      [1908, 'applyWeaknessToUnit'],
      [1988, 'resolveSpeedOrderedBattleTurn'],
      [3849, 'handleUseSkill'],
      [3949, 'handleAttemptPact'],
    ];
    for (const [lineNo, sym] of expectedAnchors) {
      expect(lines[lineNo - 1], `Anchor line ${String(lineNo)} must define ${sym}`).toMatch(
        new RegExp(`function\\s+${sym}\\b`),
      );
    }
  });
});

describe('[R119-RT-1..5] Red-Team R2 hardening regressions', () => {
  it('[R119-RT-1 & RT-3] fainted-active handleBattleSwitch sanitizes pactsAttempted, pactsSucceeded, battlesWon, and floorHostility across continuing, victory, and gameover returns', () => {
    const base = enterFirstBattle(11910);
    const battle = base.battle!;
    const faintedLead: CreatureInstance = { ...base.party.members[0]!, hp: 0, shield: 0 };
    const switchBench: CreatureInstance = {
      ...base.party.members[1]!,
      hp: 50,
      maxHp: 50,
      shield: 0,
      skillIds: ['echo_toll'],
    };
    const corruptedStats = {
      ...base.stats,
      battlesWon: Number.NaN,
      pactsAttempted: Number.NaN,
      pactsSucceeded: Number.POSITIVE_INFINITY,
      damageDealt: Number.NaN,
      damageTaken: Number.NEGATIVE_INFINITY,
      creaturesLost: Number.NaN,
    };

    // 1) Continuing-battle return (enemy survives on_enter)
    const beefyEnemy: CreatureInstance = { ...battle.enemies[0]!, hp: 500, maxHp: 500, shield: 0 };
    const continuingState: RunState = {
      ...base,
      floorHostility: Number.NaN,
      party: { ...base.party, activeIndex: 0, members: [faintedLead, switchBench] },
      battle: {
        ...battle,
        turn: Number.NaN,
        enemies: [beefyEnemy],
        pactAttempts: Number.NaN,
        maxPactAttempts: 3,
        enemyEnrageStacks: Number.NaN,
        enemyAdvantageHits: Number.NaN,
      },
      stats: corruptedStats,
    };
    const nextContinue = handleBattleSwitch(continuingState, 1, base.tick + 1, CONTENT_PACK);
    expect(nextContinue.phase).toBe('battle');
    expect(nextContinue.floorHostility).toBe(0);
    expect(nextContinue.stats.battlesWon).toBe(0);
    expect(nextContinue.stats.pactsAttempted).toBe(0);
    expect(nextContinue.stats.pactsSucceeded).toBe(0);
    expect(nextContinue.battle!.pactAttempts).toBe(3);
    expect(() => stateHash(nextContinue)).not.toThrow();

    // 2) Victory return (on_enter kills 1-HP enemy)
    const fragileEnemy: CreatureInstance = { ...battle.enemies[0]!, hp: 1, maxHp: 50, shield: 0 };
    const victoryState: RunState = {
      ...continuingState,
      battle: { ...continuingState.battle!, enemies: [fragileEnemy] },
    };
    const nextVictory = handleBattleSwitch(victoryState, 1, base.tick + 1, CONTENT_PACK);
    expect(nextVictory.phase).toBe('explore');
    expect(nextVictory.floorHostility).toBe(0);
    expect(nextVictory.stats.battlesWon).toBe(1);
    expect(nextVictory.stats.pactsAttempted).toBe(0);
    expect(nextVictory.stats.pactsSucceeded).toBe(0);
    expect(() => stateHash(nextVictory)).not.toThrow();

    // 3) Gameover return (enemy on_hit lethal counter kills last incoming ally during on_enter)
    const lethalCounterSkill: SkillDef = {
      id: 'test_lethal_on_hit_counter',
      name: 'Test Lethal Counter',
      description: 'Counter damage on hit',
      element: 'fire',
      clan: 'ember',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 500,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 500 }],
    };
    const counterContent: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, lethalCounterSkill],
    };
    const fragileBench: CreatureInstance = { ...switchBench, hp: 1, shield: 0 };
    const counterEnemy: CreatureInstance = {
      ...beefyEnemy,
      skillIds: ['test_lethal_on_hit_counter'],
    };
    const gameoverState: RunState = {
      ...continuingState,
      party: { ...base.party, activeIndex: 0, members: [faintedLead, fragileBench] },
      battle: { ...continuingState.battle!, enemies: [counterEnemy] },
    };
    const nextGameover = handleBattleSwitch(gameoverState, 1, base.tick + 1, counterContent);
    expect(nextGameover.phase).toBe('gameover');
    expect(nextGameover.floorHostility).toBe(0);
    expect(nextGameover.stats.battlesWon).toBe(0);
    expect(nextGameover.stats.pactsAttempted).toBe(0);
    expect(nextGameover.stats.pactsSucceeded).toBe(0);
    expect(() => stateHash(nextGameover)).not.toThrow();
  });

  it('[R119-RT-2] early ignoreAction and transitionBattleToPartyDefeated returns sanitize battle.*, stats.*, and floorHostility so stateHash never throws', () => {
    const base = enterFirstBattle(11911);
    const battle = base.battle!;
    const multiBadBattle = {
      ...battle,
      turn: Number.NaN,
      pactAttempts: Number.NaN,
      maxPactAttempts: 3,
      enemyEnrageStacks: Number.POSITIVE_INFINITY,
      enemyAdvantageHits: Number.NaN,
    };
    const multiBadStats = {
      ...base.stats,
      stepsTaken: Number.NaN,
      battlesWon: Number.NaN,
      pactsAttempted: Number.NaN,
      pactsSucceeded: Number.NaN,
      encountersAvoided: Number.NaN,
      creaturesLost: Number.NaN,
      damageDealt: Number.NaN,
      damageTaken: Number.POSITIVE_INFINITY,
      maxFloorReached: Number.NaN,
    };

    // 1) handleAttemptPact -> no_active_creature (BEFORE line 3968)
    const faintedActive: CreatureInstance = { ...base.party.members[0]!, hp: 0 };
    const noActiveState: RunState = {
      ...base,
      floorHostility: Number.NaN,
      party: { ...base.party, activeIndex: 0, members: [faintedActive, base.party.members[1]!] },
      battle: multiBadBattle,
      stats: multiBadStats,
    };
    const resPactNoActive = handleAttemptPact(
      noActiveState,
      { type: 'attempt_pact' },
      base.tick + 1,
      CONTENT_PACK,
    );
    expect(resPactNoActive.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'attempt_pact',
      reason: 'no_active_creature',
    });
    expect(resPactNoActive.battle!.pactAttempts).toBe(3);
    expect(resPactNoActive.battle!.turn).toBe(1);
    expect(resPactNoActive.floorHostility).toBe(0);
    expect(() => stateHash(resPactNoActive)).not.toThrow();

    // 2) handleAttemptPact -> pact_attempts_exhausted with multi-field NaN
    const exhaustedState: RunState = {
      ...base,
      floorHostility: Number.NaN,
      battle: multiBadBattle,
      stats: multiBadStats,
    };
    const resPactExhausted = handleAttemptPact(
      exhaustedState,
      { type: 'attempt_pact' },
      base.tick + 1,
      CONTENT_PACK,
    );
    expect(resPactExhausted.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'attempt_pact',
      reason: 'pact_attempts_exhausted',
    });
    expect(() => stateHash(resPactExhausted)).not.toThrow();

    // 3) handleAttemptPact -> pact_condition_not_met with multi-field NaN
    const unreadyEnemy: CreatureInstance = {
      ...battle.enemies[0]!,
      speciesId: 'ember_kiln',
      hp: battle.enemies[0]!.maxHp,
      shield: 20,
      weakness: 0,
      hostility: 80,
    };
    const unmetState: RunState = {
      ...base,
      floorHostility: Number.NaN,
      battle: { ...multiBadBattle, enemies: [unreadyEnemy], pactAttempts: 0, maxPactAttempts: 3 },
      stats: multiBadStats,
    };
    const resPactUnmet = handleAttemptPact(
      unmetState,
      { type: 'attempt_pact' },
      base.tick + 1,
      CONTENT_PACK,
    );
    expect(resPactUnmet.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'attempt_pact',
      reason: 'pact_condition_not_met',
    });
    expect(resPactUnmet.floorHostility).toBe(0);
    expect(() => stateHash(resPactUnmet)).not.toThrow();

    // 4) handleUseSkill -> skill_index_out_of_bounds & no_active_creature with multi-field NaN
    const resSkillOob = handleUseSkill(
      exhaustedState,
      { type: 'use_skill', skillIndex: 99 },
      base.tick + 1,
      CONTENT_PACK,
    );
    expect(resSkillOob.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'use_skill',
      reason: 'skill_index_out_of_bounds',
    });
    expect(resSkillOob.battle!.pactAttempts).toBe(3);
    expect(resSkillOob.battle!.turn).toBe(1);
    expect(() => stateHash(resSkillOob)).not.toThrow();

    const resSkillNoActive = handleUseSkill(
      noActiveState,
      { type: 'use_skill', skillIndex: 0 },
      base.tick + 1,
      CONTENT_PACK,
    );
    expect(resSkillNoActive.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'use_skill',
      reason: 'no_active_creature',
    });
    expect(() => stateHash(resSkillNoActive)).not.toThrow();

    // 5) handleBattleSwitch -> no_active_creature early ignore with multi-field NaN
    const resSwitchIgnored = handleBattleSwitch(noActiveState, 0, base.tick + 1, CONTENT_PACK);
    expect(resSwitchIgnored.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'switch_active',
      reason: 'no_active_creature',
    });
    expect(resSwitchIgnored.battle!.pactAttempts).toBe(3);
    expect(resSwitchIgnored.floorHostility).toBe(0);
    expect(() => stateHash(resSwitchIgnored)).not.toThrow();

    // 6) transitionBattleToPartyDefeated via handleUseSkill / handleAttemptPact / handleBattleSwitch
    const deadPartyState: RunState = {
      ...base,
      floorHostility: Number.NaN,
      party: {
        ...base.party,
        members: base.party.members.map((m) => ({ ...m, hp: 0 })),
      },
      battle: multiBadBattle,
      stats: multiBadStats,
    };
    for (const nextOver of [
      handleUseSkill(deadPartyState, { type: 'use_skill', skillIndex: 0 }, base.tick + 1, CONTENT_PACK),
      handleAttemptPact(deadPartyState, { type: 'attempt_pact' }, base.tick + 1, CONTENT_PACK),
      handleBattleSwitch(deadPartyState, 1, base.tick + 1, CONTENT_PACK),
    ]) {
      expect(nextOver.phase).toBe('gameover');
      expect(nextOver.battle).toBeNull();
      expect(nextOver.floorHostility).toBe(0);
      expect(nextOver.stats.damageDealt).toBe(0);
      expect(nextOver.stats.pactsAttempted).toBe(0);
      expect(nextOver.stats.battlesWon).toBe(0);
      expect(() => stateHash(nextOver)).not.toThrow();
    }
  });

  it('[R119-RT-4] fainted-active handleBattleSwitch coerces enemyShieldBroken BEFORE preserveLegacySwitchShieldFallback so truthy non-boolean 1 does not drop brokenEnemyUids', () => {
    const base = enterFirstBattle(11912);
    const battle = base.battle!;
    const faintedLead: CreatureInstance = { ...base.party.members[0]!, hp: 0, shield: 0 };
    const breakerBench: CreatureInstance = {
      ...base.party.members[1]!,
      hp: 60,
      maxHp: 60,
      atk: 25,
      skillIds: ['echo_toll'],
    };
    const shieldedEnemy: CreatureInstance = {
      ...battle.enemies[0]!,
      hp: 200,
      maxHp: 200,
      shield: 1,
    };
    const { brokenEnemyUids: _omitBroken, ...battleWithoutBroken } = battle;
    void _omitBroken;
    const tampered: RunState = {
      ...base,
      party: { ...base.party, activeIndex: 0, members: [faintedLead, breakerBench] },
      battle: {
        ...battleWithoutBroken,
        enemies: [shieldedEnemy],
        enemyShieldBroken: 1 as unknown as boolean,
      },
    };
    const next = handleBattleSwitch(tampered, 1, base.tick + 1, CONTENT_PACK);
    expect(next.phase).toBe('battle');
    expect(next.battle!.enemyShieldBroken).toBe(true);
    // Must record the newly broken enemy UID rather than dropping brokenEnemyUids via stale legacy fallback
    expect(next.battle!.brokenEnemyUids).toEqual([shieldedEnemy.uid]);
    expect(() => stateHash(next)).not.toThrow();

    // Also when incoming ally has no on_enter break, enemyShieldBroken: 1 normalizes strictly to false
    const passiveFreeBench: CreatureInstance = { ...breakerBench, skillIds: ['basic_strike'] };
    const tamperedNoBreak: RunState = {
      ...tampered,
      party: { ...base.party, activeIndex: 0, members: [faintedLead, passiveFreeBench] },
    };
    const nextNoBreak = handleBattleSwitch(tamperedNoBreak, 1, base.tick + 1, CONTENT_PACK);
    expect(nextNoBreak.battle!.enemyShieldBroken).toBe(false);
    expect(nextNoBreak.battle!.brokenEnemyUids).toBeUndefined();
    expect(() => stateHash(nextNoBreak)).not.toThrow();
  });

  it('[R119-RT-5] triggerUnitPassives and triggerHitAndBreakPassives reject non-finite/negative depth (NaN, -Infinity, -1) instead of bypassing MAX_PASSIVE_DEPTH', () => {
    const active = makeUnit({ uid: 'p_depth', skillIds: ['echo_toll', 'uni_iron_break'] });
    const enemy = makeUnit({ uid: 'e_depth', speciesId: 'ember_candle', skillIds: ['ember_flare'] });

    for (const badDepth of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]) {
      const unitRes = triggerUnitPassives({
        state: makePassiveState([active], [enemy], 0),
        ownerSide: 'player',
        ownerIndex: 0,
        trigger: 'on_enter',
        depth: badDepth,
        content: CONTENT_PACK,
      });
      expect(unitRes.events, `triggerUnitPassives must reject depth=${String(badDepth)}`).toEqual(
        [],
      );

      const cascadeRes = triggerHitAndBreakPassives({
        state: makePassiveState([active], [enemy], 0),
        attackerSide: 'player',
        attackerIndex: 0,
        brokenTargetIndices: [0],
        damagedTargetIndices: [0],
        depth: badDepth,
        content: CONTENT_PACK,
      });
      expect(
        cascadeRes.events,
        `triggerHitAndBreakPassives must reject depth=${String(badDepth)}`,
      ).toEqual([]);
      expect(cascadeRes.onHitTriggeredUids.size).toBe(0);
    }
  });
});
