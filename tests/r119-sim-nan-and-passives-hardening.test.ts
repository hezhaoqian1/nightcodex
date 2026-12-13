import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { resolveBossBattleDeathCause } from '../src/sim/battle/combat';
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
