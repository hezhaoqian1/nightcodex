import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  handleAttemptPact,
  handleBattleSwitch,
  handleUseSkill,
} from '../src/sim/battle/combat';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type RunStats,
  type SkillDef,
} from '../src/sim/index';

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function enterFirstBattle(seed = 12301): RunState {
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

function makePactReadyBattleState(seed = 12302): RunState {
  const inBattle = enterFirstBattle(seed);
  const battle = inBattle.battle!;
  const target = battle.enemies[0]!;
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
      pactAttempts: 0,
      maxPactAttempts: 3,
    },
  };
}

function makeLethalCounterContent(): ContentPack {
  const lethalCounterSkill: SkillDef = {
    id: 'test_r123_lethal_on_hit_counter',
    name: 'Test Lethal Counter',
    description: 'Lethal on-hit counter for gameover testing',
    element: 'fire',
    clan: 'ember',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'damage',
    power: 500,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 500 }],
  };
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, lethalCounterSkill],
  };
}

function assertValidStatsShape(stats: RunStats): void {
  expect(stats).not.toBeNull();
  expect(typeof stats).toBe('object');
  expect(Array.isArray(stats)).toBe(false);
  expect(Number.isInteger(stats.stepsTaken) && stats.stepsTaken >= 0).toBe(true);
  expect(Number.isInteger(stats.battlesWon) && stats.battlesWon >= 0).toBe(true);
  expect(Number.isInteger(stats.pactsAttempted) && stats.pactsAttempted >= 0).toBe(true);
  expect(Number.isInteger(stats.pactsSucceeded) && stats.pactsSucceeded >= 0).toBe(true);
  expect(Array.isArray(stats.newlyPactedSpeciesIds)).toBe(true);
  expect(Number.isInteger(stats.encountersAvoided) && stats.encountersAvoided >= 0).toBe(true);
  expect(Number.isInteger(stats.creaturesLost) && stats.creaturesLost >= 0).toBe(true);
  expect(Number.isInteger(stats.damageDealt) && stats.damageDealt >= 0).toBe(true);
  expect(Number.isInteger(stats.damageTaken) && stats.damageTaken >= 0).toBe(true);
  expect(Number.isInteger(stats.maxFloorReached) && stats.maxFloorReached >= 1).toBe(true);
  expect(
    stats.deathFloor === null || (Number.isInteger(stats.deathFloor) && stats.deathFloor >= 1),
  ).toBe(true);
  expect(stats.deathCause === null || typeof stats.deathCause === 'string').toBe(true);
}

const MALFORMED_STATS_CASES: readonly { readonly label: string; readonly value: unknown }[] = [
  { label: 'null', value: null },
  { label: 'undefined', value: undefined },
  { label: 'array', value: [] },
];

describe('[R122-1][P1] Null/malformed state.stats battle handler hardening', () => {
  it('handleUseSkill materializes default stats for null, undefined, and [] without TypeError and hashes cleanly', () => {
    const inBattle = enterFirstBattle(12310);
    const beefyEnemies = inBattle.battle!.enemies.map((e) => ({ ...e, hp: 400, maxHp: 400 }));
    const battleBase: RunState = {
      ...inBattle,
      floor: 3,
      battle: { ...inBattle.battle!, enemies: beefyEnemies },
    };

    for (const bad of MALFORMED_STATS_CASES) {
      const corrupted: RunState = {
        ...battleBase,
        stats: bad.value as RunStats,
      };
      const next = handleUseSkill(
        corrupted,
        { type: 'use_skill', skillIndex: 0 },
        battleBase.tick + 1,
        CONTENT_PACK,
      );
      expect(next.phase, `stats=${bad.label}`).toBe('battle');
      assertValidStatsShape(next.stats);
      expect(next.stats.maxFloorReached, `stats=${bad.label}`).toBe(3);
      expect(next.stats.damageDealt, `stats=${bad.label}`).toBeGreaterThan(0);
      expect(() => stateHash(next)).not.toThrow();
      expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
    }
  });

  it('handleAttemptPact materializes default stats for null, undefined, and [] on both execution and early ignore paths', () => {
    const ready = makePactReadyBattleState(12311);

    for (const bad of MALFORMED_STATS_CASES) {
      // 1) Pact condition met -> executes resolveSpeedOrderedBattleTurn
      const corruptedReady: RunState = {
        ...ready,
        stats: bad.value as RunStats,
      };
      const nextExec = handleAttemptPact(
        corruptedReady,
        { type: 'attempt_pact' },
        ready.tick + 1,
        CONTENT_PACK,
      );
      assertValidStatsShape(nextExec.stats);
      expect(nextExec.stats.pactsAttempted, `stats=${bad.label}`).toBe(1);
      expect(() => stateHash(nextExec)).not.toThrow();
      expect(stateHash(nextExec)).toMatch(/^[0-9a-f]{32}$/);

      // 2) Pact attempts exhausted -> early ignoreAction path
      const corruptedExhausted: RunState = {
        ...ready,
        battle: { ...ready.battle!, pactAttempts: 3, maxPactAttempts: 3 },
        stats: bad.value as RunStats,
      };
      const nextIgnored = handleAttemptPact(
        corruptedExhausted,
        { type: 'attempt_pact' },
        ready.tick + 1,
        CONTENT_PACK,
      );
      assertValidStatsShape(nextIgnored.stats);
      expect(nextIgnored.lastEvents).toContainEqual({
        type: 'action_ignored',
        inputType: 'attempt_pact',
        reason: 'pact_attempts_exhausted',
      });
      expect(() => stateHash(nextIgnored)).not.toThrow();
    }
  });

  it('handleBattleSwitch materializes default stats for null, undefined, and [] across living-active and fainted-active switches', () => {
    const inBattle = enterFirstBattle(12312);
    const beefyEnemies = inBattle.battle!.enemies.map((e) => ({ ...e, hp: 400, maxHp: 400 }));
    const faintedLead: CreatureInstance = { ...inBattle.party.members[0]!, hp: 0, shield: 0 };
    const bench: CreatureInstance = {
      ...inBattle.party.members[1]!,
      hp: 60,
      maxHp: 60,
      skillIds: ['echo_toll'],
    };

    for (const bad of MALFORMED_STATS_CASES) {
      // 1) Living-active tactical switch -> resolveSpeedOrderedBattleTurn
      const livingCorrupted: RunState = {
        ...inBattle,
        battle: { ...inBattle.battle!, enemies: beefyEnemies },
        stats: bad.value as RunStats,
      };
      const nextLiving = handleBattleSwitch(livingCorrupted, 1, inBattle.tick + 1, CONTENT_PACK);
      assertValidStatsShape(nextLiving.stats);
      expect(() => stateHash(nextLiving)).not.toThrow();

      // 2) Fainted-active forced switch -> combat.ts:4076-4080 (continuing, victory, gameover)
      const faintedCorrupted: RunState = {
        ...inBattle,
        party: { ...inBattle.party, activeIndex: 0, members: [faintedLead, bench] },
        battle: { ...inBattle.battle!, enemies: beefyEnemies },
        stats: bad.value as RunStats,
      };
      const nextFainted = handleBattleSwitch(faintedCorrupted, 1, inBattle.tick + 1, CONTENT_PACK);
      expect(nextFainted.phase, `stats=${bad.label}`).toBe('battle');
      expect(nextFainted.party.activeIndex, `stats=${bad.label}`).toBe(1);
      assertValidStatsShape(nextFainted.stats);
      expect(() => stateHash(nextFainted)).not.toThrow();

      const fragileEnemy: CreatureInstance = { ...inBattle.battle!.enemies[0]!, hp: 1, shield: 0 };
      const nextFaintedWin = handleBattleSwitch(
        {
          ...faintedCorrupted,
          battle: { ...inBattle.battle!, enemies: [fragileEnemy] },
        },
        1,
        inBattle.tick + 1,
        CONTENT_PACK,
      );
      expect(nextFaintedWin.phase, `fainted victory stats=${bad.label}`).toBe('explore');
      assertValidStatsShape(nextFaintedWin.stats);
      expect(nextFaintedWin.stats.battlesWon, `fainted victory stats=${bad.label}`).toBe(1);
      expect(() => stateHash(nextFaintedWin)).not.toThrow();

      const counterContent = makeLethalCounterContent();
      const fragileBench: CreatureInstance = { ...bench, hp: 1, shield: 0 };
      const counterEnemy: CreatureInstance = {
        ...beefyEnemies[0]!,
        shield: 0,
        skillIds: ['test_r123_lethal_on_hit_counter'],
      };
      const nextFaintedOver = handleBattleSwitch(
        {
          ...faintedCorrupted,
          party: { ...inBattle.party, activeIndex: 0, members: [faintedLead, fragileBench] },
          battle: { ...inBattle.battle!, enemies: [counterEnemy] },
        },
        1,
        inBattle.tick + 1,
        counterContent,
      );
      expect(nextFaintedOver.phase, `fainted gameover stats=${bad.label}`).toBe('gameover');
      assertValidStatsShape(nextFaintedOver.stats);
      expect(() => stateHash(nextFaintedOver)).not.toThrow();
    }
  });

  it('handles non-plain stats (Date/Map), empty stats {}, and non-string newlyPactedSpeciesIds without throwing in stateHash', () => {
    const inBattle = enterFirstBattle(12314);
    const beefyEnemies = inBattle.battle!.enemies.map((e) => ({ ...e, hp: 400, maxHp: 400 }));
    const battleBase: RunState = {
      ...inBattle,
      battle: { ...inBattle.battle!, enemies: beefyEnemies },
    };

    for (const weirdStats of [
      new Date(0),
      new Map(),
      {},
      {
        ...inBattle.stats,
        newlyPactedSpeciesIds: ['echo_eave', Number.NaN, null],
        deathCause: Number.NaN,
      },
    ]) {
      const nextSkill = handleUseSkill(
        { ...battleBase, stats: weirdStats as unknown as RunStats },
        { type: 'use_skill', skillIndex: 0 },
        battleBase.tick + 1,
        CONTENT_PACK,
      );
      assertValidStatsShape(nextSkill.stats);
      expect(() => stateHash(nextSkill)).not.toThrow();

      const nextFlee = step(
        { ...battleBase, stats: weirdStats as unknown as RunStats },
        { type: 'flee' },
        CONTENT_PACK,
      );
      expect(nextFlee.phase).toBe('explore');
      assertValidStatsShape(nextFlee.stats);
      expect(() => stateHash(nextFlee)).not.toThrow();
    }
  });

  it('step() handles stats: null, undefined, and [] across use_skill, attempt_pact, switch_active, and flee without crashing stateHash', () => {
    const ready = makePactReadyBattleState(12313);
    const beefyEnemies = ready.battle!.enemies.map((e) => ({ ...e, hp: 400, maxHp: 400 }));
    const battleBeefy: RunState = {
      ...ready,
      battle: { ...ready.battle!, enemies: beefyEnemies },
    };

    for (const bad of MALFORMED_STATS_CASES) {
      const nextSkill = step(
        { ...battleBeefy, stats: bad.value as RunStats },
        { type: 'use_skill', skillIndex: 0 },
        CONTENT_PACK,
      );
      assertValidStatsShape(nextSkill.stats);
      expect(nextSkill.stats.damageDealt, `use_skill stats=${bad.label}`).toBeGreaterThan(0);
      expect(() => stateHash(nextSkill)).not.toThrow();

      const nextPact = step(
        { ...ready, stats: bad.value as RunStats },
        { type: 'attempt_pact' },
        CONTENT_PACK,
      );
      assertValidStatsShape(nextPact.stats);
      expect(nextPact.stats.pactsAttempted, `attempt_pact stats=${bad.label}`).toBe(1);
      expect(() => stateHash(nextPact)).not.toThrow();

      const nextSwitch = step(
        { ...battleBeefy, stats: bad.value as RunStats },
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      assertValidStatsShape(nextSwitch.stats);
      expect(() => stateHash(nextSwitch)).not.toThrow();

      const nextFlee = step(
        { ...battleBeefy, stats: bad.value as RunStats },
        { type: 'flee' },
        CONTENT_PACK,
      );
      expect(nextFlee.phase, `flee stats=${bad.label}`).toBe('explore');
      assertValidStatsShape(nextFlee.stats);
      expect(nextFlee.stats.encountersAvoided, `flee stats=${bad.label}`).toBe(1);
      expect(() => stateHash(nextFlee)).not.toThrow();
    }
  });
});

describe('[R122-2][P1] Non-finite state.floor & flee counters hardening', () => {
  const BAD_FLOORS: readonly number[] = [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -5,
    0,
  ];

  it('Path 1 (transitionBattleToPartyDefeated): sanitizes floor and deathFloor across NaN/Infinity/-5 so stateHash succeeds', () => {
    const inBattle = enterFirstBattle(12320);
    const deadParty = inBattle.party.members.map((m) => ({ ...m, hp: 0, shield: 0 }));

    for (const badFloor of BAD_FLOORS) {
      const corrupted: RunState = {
        ...inBattle,
        floor: badFloor,
        party: { ...inBattle.party, members: deadParty },
      };

      for (const next of [
        handleUseSkill(corrupted, { type: 'use_skill', skillIndex: 0 }, inBattle.tick + 1, CONTENT_PACK),
        handleAttemptPact(corrupted, { type: 'attempt_pact' }, inBattle.tick + 1, CONTENT_PACK),
        handleBattleSwitch(corrupted, 1, inBattle.tick + 1, CONTENT_PACK),
        step(corrupted, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK),
      ]) {
        expect(next.phase).toBe('gameover');
        expect(next.floor).toBe(1);
        expect(next.stats.deathFloor).toBe(1);
        expect(() => stateHash(next)).not.toThrow();
        expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
      }
    }
  });

  it('Path 2 (makeGameoverState in resolveSpeedOrderedBattleTurn): sanitizes floor and deathFloor across NaN/Infinity/-5 and fractional floor', () => {
    const inBattle = enterFirstBattle(12321);
    const fragileSolo: CreatureInstance = {
      ...inBattle.party.members[0]!,
      hp: 1,
      shield: 0,
      spd: 1,
    };
    const lethalEnemy: CreatureInstance = {
      ...inBattle.battle!.enemies[0]!,
      hp: 500,
      maxHp: 500,
      atk: 200,
      spd: 99,
    };

    for (const [badFloor, expectedFloor] of [
      [Number.NaN, 1],
      [Number.POSITIVE_INFINITY, 1],
      [Number.NEGATIVE_INFINITY, 1],
      [-5, 1],
      [2.7, 2],
    ] as const) {
      const corrupted: RunState = {
        ...inBattle,
        floor: badFloor,
        party: { ...inBattle.party, activeIndex: 0, members: [fragileSolo] },
        battle: { ...inBattle.battle!, enemies: [lethalEnemy] },
      };
      const next = handleUseSkill(
        corrupted,
        { type: 'use_skill', skillIndex: 0 },
        inBattle.tick + 1,
        CONTENT_PACK,
      );
      expect(next.phase, `floor=${String(badFloor)}`).toBe('gameover');
      expect(next.floor, `floor=${String(badFloor)}`).toBe(expectedFloor);
      expect(next.stats.deathFloor, `floor=${String(badFloor)}`).toBe(expectedFloor);
      expect(() => stateHash(next)).not.toThrow();
      expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
    }
  });

  it('Path 3 (forced-switch wipeout in handleBattleSwitch): sanitizes floor and deathFloor across NaN/Infinity/-5', () => {
    const inBattle = enterFirstBattle(12322);
    const counterContent = makeLethalCounterContent();
    const faintedLead: CreatureInstance = { ...inBattle.party.members[0]!, hp: 0, shield: 0 };
    const fragileBench: CreatureInstance = {
      ...inBattle.party.members[1]!,
      hp: 1,
      maxHp: 50,
      shield: 0,
      skillIds: ['echo_toll'],
    };
    const counterEnemy: CreatureInstance = {
      ...inBattle.battle!.enemies[0]!,
      hp: 500,
      maxHp: 500,
      shield: 0,
      skillIds: ['test_r123_lethal_on_hit_counter'],
    };

    for (const badFloor of BAD_FLOORS) {
      const corrupted: RunState = {
        ...inBattle,
        floor: badFloor,
        party: { ...inBattle.party, activeIndex: 0, members: [faintedLead, fragileBench] },
        battle: { ...inBattle.battle!, enemies: [counterEnemy] },
      };
      const next = handleBattleSwitch(corrupted, 1, inBattle.tick + 1, counterContent);
      expect(next.phase, `floor=${String(badFloor)}`).toBe('gameover');
      expect(next.floor, `floor=${String(badFloor)}`).toBe(1);
      expect(next.stats.deathFloor, `floor=${String(badFloor)}`).toBe(1);
      expect(() => stateHash(next)).not.toThrow();
      expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
    }
  });

  it('step(..., { type: "flee" }) sanitizes floor, floorHostility, encountersAvoided, and null/malformed stats across success, gameover, and blocked branches', () => {
    const inBattle = enterFirstBattle(12323);

    // 1) Successful flee with floor=NaN, floorHostility=NaN, encountersAvoided=NaN, stats=valid-object
    const fleeNanStats: RunState = {
      ...inBattle,
      floor: Number.NaN,
      floorHostility: Number.NaN,
      stats: {
        ...inBattle.stats,
        encountersAvoided: Number.NaN,
        damageDealt: Number.POSITIVE_INFINITY,
        maxFloorReached: Number.NaN,
      },
    };
    const nextFleeNan = step(fleeNanStats, { type: 'flee' }, CONTENT_PACK);
    expect(nextFleeNan.phase).toBe('explore');
    expect(nextFleeNan.battle).toBeNull();
    expect(nextFleeNan.floor).toBe(1);
    expect(Number.isFinite(nextFleeNan.floorHostility)).toBe(true);
    expect(nextFleeNan.floorHostility).toBeGreaterThanOrEqual(0);
    expect(nextFleeNan.stats.encountersAvoided).toBe(1);
    expect(nextFleeNan.stats.damageDealt).toBe(0);
    expect(nextFleeNan.stats.maxFloorReached).toBe(1);
    expect(() => stateHash(nextFleeNan)).not.toThrow();
    expect(stateHash(nextFleeNan)).toMatch(/^[0-9a-f]{32}$/);

    // 2) Successful flee with floor=NaN, floorHostility=NaN, stats=null / undefined / []
    for (const bad of MALFORMED_STATS_CASES) {
      const fleeNullStats: RunState = {
        ...inBattle,
        floor: Number.NaN,
        floorHostility: Number.NaN,
        stats: bad.value as RunStats,
      };
      const next = step(fleeNullStats, { type: 'flee' }, CONTENT_PACK);
      expect(next.phase, `flee stats=${bad.label}`).toBe('explore');
      expect(next.battle, `flee stats=${bad.label}`).toBeNull();
      expect(next.floor, `flee stats=${bad.label}`).toBe(1);
      expect(Number.isFinite(next.floorHostility)).toBe(true);
      assertValidStatsShape(next.stats);
      expect(next.stats.encountersAvoided, `flee stats=${bad.label}`).toBe(1);
      expect(() => stateHash(next)).not.toThrow();
      expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
    }

    // 3) Flee with dead party -> gameover with floor=Infinity/-5 and stats=null
    const deadParty = inBattle.party.members.map((m) => ({ ...m, hp: 0, shield: 0 }));
    for (const badFloor of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      const deadFlee: RunState = {
        ...inBattle,
        floor: badFloor,
        floorHostility: Number.NaN,
        party: { ...inBattle.party, members: deadParty },
        stats: null as unknown as RunStats,
      };
      const nextOver = step(deadFlee, { type: 'flee' }, CONTENT_PACK);
      expect(nextOver.phase).toBe('gameover');
      expect(nextOver.floor).toBe(1);
      expect(nextOver.floorHostility).toBe(0);
      expect(nextOver.stats.deathFloor).toBe(1);
      expect(nextOver.stats.deathCause).toBe('party_defeated');
      expect(() => stateHash(nextOver)).not.toThrow();
    }

    // 4) Flee blocked on boss battle with floor=NaN, floorHostility=NaN, stats=null
    const bossFlee: RunState = {
      ...inBattle,
      floor: Number.NaN,
      floorHostility: Number.NaN,
      battle: { ...inBattle.battle!, isBoss: true },
      stats: null as unknown as RunStats,
    };
    const nextBossFlee = step(bossFlee, { type: 'flee' }, CONTENT_PACK);
    expect(nextBossFlee.phase).toBe('battle');
    expect(nextBossFlee.floor).toBe(1);
    expect(nextBossFlee.floorHostility).toBe(0);
    assertValidStatsShape(nextBossFlee.stats);
    expect(nextBossFlee.lastEvents).toContainEqual({
      type: 'fled',
      succeeded: false,
      hostilityDelta: 0,
    });
    expect(() => stateHash(nextBossFlee)).not.toThrow();
  });
});

describe('R123 Strict Redlines (0-line shift & strict sim exports)', () => {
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

  it('preserves strict simApi exports (createRun, stateHash, step)', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });
});

describe('[R123-R2] Red-Team Defects 1, 2, 3 hardening regressions', () => {
  it('[Defect 1][P1] strips extra corrupt own keys (NaN, Date, null-proto bad key) from state.stats across battle handlers and flee', () => {
    const inBattle = enterFirstBattle(12340);
    const beefyEnemies = inBattle.battle!.enemies.map((e) => ({ ...e, hp: 400, maxHp: 400 }));
    const battleBase: RunState = {
      ...inBattle,
      battle: { ...inBattle.battle!, enemies: beefyEnemies },
    };

    const extraNanStats = { ...inBattle.stats, extra: Number.NaN };
    const extraDateStats = { ...inBattle.stats, extra: new Date(0) };
    const nullProtoBadStats = Object.assign(Object.create(null), inBattle.stats, {
      bad: Number.NaN,
    });
    const extraArrayKey = ['echo_eave'] as string[] & { extra?: unknown };
    extraArrayKey.extra = Number.NaN;
    const statsWithExtraArrProp = { ...inBattle.stats, newlyPactedSpeciesIds: extraArrayKey };

    for (const badStats of [
      extraNanStats,
      extraDateStats,
      nullProtoBadStats,
      statsWithExtraArrProp,
    ]) {
      const nextSkill = handleUseSkill(
        { ...battleBase, stats: badStats as unknown as RunStats },
        { type: 'use_skill', skillIndex: 0 },
        battleBase.tick + 1,
        CONTENT_PACK,
      );
      expect(Object.keys(nextSkill.stats).sort()).toHaveLength(12);
      expect('extra' in nextSkill.stats).toBe(false);
      expect('bad' in nextSkill.stats).toBe(false);
      expect(() => stateHash(nextSkill)).not.toThrow();

      const nextFlee = step(
        { ...battleBase, stats: badStats as unknown as RunStats },
        { type: 'flee' },
        CONTENT_PACK,
      );
      expect(nextFlee.phase).toBe('explore');
      expect(Object.keys(nextFlee.stats).sort()).toHaveLength(12);
      expect('extra' in nextFlee.stats).toBe(false);
      expect('bad' in nextFlee.stats).toBe(false);
      expect(() => stateHash(nextFlee)).not.toThrow();
    }
  });

  it('[Defect 1][P1] rejects throwing getters, TOCTOU getters, element getters, and Array.prototype/Object.prototype pollution without invoking getters', () => {
    const inBattle = enterFirstBattle(12341);
    const beefyEnemies = inBattle.battle!.enemies.map((e) => ({ ...e, hp: 400, maxHp: 400 }));
    const battleBase: RunState = {
      ...inBattle,
      battle: { ...inBattle.battle!, enemies: beefyEnemies },
    };

    // 1) Throwing own getter on stepsTaken
    let throwingGetterCalls = 0;
    const throwingStats = { ...inBattle.stats };
    Object.defineProperty(throwingStats, 'stepsTaken', {
      enumerable: true,
      configurable: true,
      get() {
        throwingGetterCalls += 1;
        throw new Error('throwing stepsTaken getter');
      },
    });
    const resThrowSkill = handleUseSkill(
      { ...battleBase, stats: throwingStats },
      { type: 'use_skill', skillIndex: 0 },
      battleBase.tick + 1,
      CONTENT_PACK,
    );
    const resThrowFlee = step(
      { ...battleBase, stats: throwingStats },
      { type: 'flee' },
      CONTENT_PACK,
    );
    expect(throwingGetterCalls).toBe(0);
    expect(resThrowSkill.stats.stepsTaken).toBe(0);
    expect(resThrowFlee.stats.stepsTaken).toBe(0);
    expect(() => stateHash(resThrowSkill)).not.toThrow();
    expect(() => stateHash(resThrowFlee)).not.toThrow();

    // 2) Non-idempotent TOCTOU getter on stepsTaken (0 then NaN) and newlyPactedSpeciesIds (['echo_eave'] then null)
    let toctouStepCalls = 0;
    let toctouArrCalls = 0;
    const toctouStats = { ...inBattle.stats };
    Object.defineProperty(toctouStats, 'stepsTaken', {
      enumerable: true,
      configurable: true,
      get() {
        toctouStepCalls += 1;
        return toctouStepCalls === 1 ? 0 : Number.NaN;
      },
    });
    Object.defineProperty(toctouStats, 'newlyPactedSpeciesIds', {
      enumerable: true,
      configurable: true,
      get() {
        toctouArrCalls += 1;
        return toctouArrCalls === 1 ? ['echo_eave'] : null;
      },
    });
    const resToctouSkill = handleUseSkill(
      { ...battleBase, stats: toctouStats },
      { type: 'use_skill', skillIndex: 0 },
      battleBase.tick + 1,
      CONTENT_PACK,
    );
    const resToctouFlee = step(
      { ...battleBase, stats: toctouStats },
      { type: 'flee' },
      CONTENT_PACK,
    );
    expect(toctouStepCalls).toBe(0);
    expect(toctouArrCalls).toBe(0);
    expect(resToctouSkill.stats.stepsTaken).toBe(0);
    expect(resToctouSkill.stats.newlyPactedSpeciesIds).toEqual([]);
    expect(resToctouFlee.stats.stepsTaken).toBe(0);
    expect(resToctouFlee.stats.newlyPactedSpeciesIds).toEqual([]);
    expect(() => stateHash(resToctouSkill)).not.toThrow();
    expect(() => stateHash(resToctouFlee)).not.toThrow();

    // 3) Element getter + sparse hole with Array.prototype[1] polluted
    let elemGetterCalls = 0;
    const arrWithGetter: unknown[] = ['echo_eave', undefined, 'ember_candle'];
    Object.defineProperty(arrWithGetter, 1, {
      enumerable: true,
      configurable: true,
      get() {
        elemGetterCalls += 1;
        throw new Error('throwing element getter');
      },
    });
    const resElemGetterSkill = handleUseSkill(
      {
        ...battleBase,
        stats: {
          ...inBattle.stats,
          newlyPactedSpeciesIds: arrWithGetter as unknown as readonly string[],
        },
      },
      { type: 'use_skill', skillIndex: 0 },
      battleBase.tick + 1,
      CONTENT_PACK,
    );
    const resElemGetterFlee = step(
      {
        ...battleBase,
        stats: {
          ...inBattle.stats,
          newlyPactedSpeciesIds: arrWithGetter as unknown as readonly string[],
        },
      },
      { type: 'flee' },
      CONTENT_PACK,
    );
    expect(elemGetterCalls).toBe(0);
    expect(resElemGetterSkill.stats.newlyPactedSpeciesIds).toEqual(['echo_eave', 'ember_candle']);
    expect(resElemGetterFlee.stats.newlyPactedSpeciesIds).toEqual(['echo_eave', 'ember_candle']);
    expect(() => stateHash(resElemGetterSkill)).not.toThrow();
    expect(() => stateHash(resElemGetterFlee)).not.toThrow();

    const sparseArr: unknown[] = [];
    sparseArr[0] = 'echo_eave';
    sparseArr[2] = 'ember_candle';
    Object.defineProperty(Array.prototype, 1, {
      value: Number.NaN,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    try {
      const resSparseSkill = handleUseSkill(
        {
          ...battleBase,
          stats: {
            ...inBattle.stats,
            newlyPactedSpeciesIds: sparseArr as unknown as readonly string[],
          },
        },
        { type: 'use_skill', skillIndex: 0 },
        battleBase.tick + 1,
        CONTENT_PACK,
      );
      const resSparseFlee = step(
        {
          ...battleBase,
          stats: {
            ...inBattle.stats,
            newlyPactedSpeciesIds: sparseArr as unknown as readonly string[],
          },
        },
        { type: 'flee' },
        CONTENT_PACK,
      );
      expect(resSparseSkill.stats.newlyPactedSpeciesIds).toEqual(['echo_eave', 'ember_candle']);
      expect(resSparseFlee.stats.newlyPactedSpeciesIds).toEqual(['echo_eave', 'ember_candle']);
      expect(() => stateHash(resSparseSkill)).not.toThrow();
      expect(() => stateHash(resSparseFlee)).not.toThrow();
    } finally {
      delete (Array.prototype as unknown as Record<number, unknown>)[1];
    }

    // 4) Inherited-only Object.prototype.stepsTaken must NOT be accepted
    const { stepsTaken: _omitSteps, ...missingStepsStats } = inBattle.stats;
    void _omitSteps;
    Object.defineProperty(Object.prototype, 'stepsTaken', {
      value: 777,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    try {
      const resProtoSkill = handleUseSkill(
        { ...battleBase, stats: missingStepsStats as unknown as RunStats },
        { type: 'use_skill', skillIndex: 0 },
        battleBase.tick + 1,
        CONTENT_PACK,
      );
      const resProtoFlee = step(
        { ...battleBase, stats: missingStepsStats as unknown as RunStats },
        { type: 'flee' },
        CONTENT_PACK,
      );
      expect(Object.prototype.hasOwnProperty.call(resProtoSkill.stats, 'stepsTaken')).toBe(true);
      expect(resProtoSkill.stats.stepsTaken).toBe(0);
      expect(Object.prototype.hasOwnProperty.call(resProtoFlee.stats, 'stepsTaken')).toBe(true);
      expect(resProtoFlee.stats.stepsTaken).toBe(0);
      expect(() => stateHash(resProtoSkill)).not.toThrow();
      expect(() => stateHash(resProtoFlee)).not.toThrow();
    } finally {
      delete (Object.prototype as unknown as Record<string, unknown>).stepsTaken;
    }
  });

  it('[Defect 2][P1] clamps extreme floorHostility (1e307, Number.MAX_VALUE) to [0, 1_000_000] across handleUseSkill, handleAttemptPact, and handleBattleSwitch so computePactFactors never overflows to Infinity', () => {
    const ready = makePactReadyBattleState(12342);
    const beefyEnemies = ready.battle!.enemies.map((e) => ({ ...e, hp: 400, maxHp: 400 }));
    const faintedLead: CreatureInstance = { ...ready.party.members[0]!, hp: 0, shield: 0 };
    const bench: CreatureInstance = { ...ready.party.members[1]!, hp: 60, maxHp: 60 };

    for (const extremeHostility of [1e307, Number.MAX_VALUE]) {
      const skillRes = handleUseSkill(
        {
          ...ready,
          floorHostility: extremeHostility,
          battle: { ...ready.battle!, enemies: beefyEnemies },
        },
        { type: 'use_skill', skillIndex: 0 },
        ready.tick + 1,
        CONTENT_PACK,
      );
      expect(skillRes.floorHostility).toBeLessThanOrEqual(1_000_000);
      expect(Number.isFinite(skillRes.battle!.pactFactors.breakdown.hostilityPenaltyBp)).toBe(true);
      expect(() => stateHash(skillRes)).not.toThrow();

      const pactRes = handleAttemptPact(
        { ...ready, floorHostility: extremeHostility },
        { type: 'attempt_pact' },
        ready.tick + 1,
        CONTENT_PACK,
      );
      expect(pactRes.floorHostility).toBeLessThanOrEqual(1_000_000);
      expect(() => stateHash(pactRes)).not.toThrow();

      const switchLivingRes = handleBattleSwitch(
        {
          ...ready,
          floorHostility: extremeHostility,
          battle: { ...ready.battle!, enemies: beefyEnemies },
        },
        1,
        ready.tick + 1,
        CONTENT_PACK,
      );
      expect(switchLivingRes.floorHostility).toBeLessThanOrEqual(1_000_000);
      expect(() => stateHash(switchLivingRes)).not.toThrow();

      const switchFaintedRes = handleBattleSwitch(
        {
          ...ready,
          floorHostility: extremeHostility,
          party: { ...ready.party, activeIndex: 0, members: [faintedLead, bench] },
          battle: { ...ready.battle!, enemies: beefyEnemies },
        },
        1,
        ready.tick + 1,
        CONTENT_PACK,
      );
      expect(switchFaintedRes.floorHostility).toBeLessThanOrEqual(1_000_000);
      expect(
        Number.isFinite(switchFaintedRes.battle!.pactFactors.breakdown.hostilityPenaltyBp),
      ).toBe(true);
      expect(() => stateHash(switchFaintedRes)).not.toThrow();
    }
  });

  it('[Defect 3][P2] clamps floor and stats.* counters to Number.MAX_SAFE_INTEGER and saturates flee encountersAvoided increment', () => {
    const inBattle = enterFirstBattle(12343);
    const deadParty = inBattle.party.members.map((m) => ({ ...m, hp: 0, shield: 0 }));
    const hugeValues: readonly number[] = [Number.MAX_SAFE_INTEGER + 2, Number.MAX_VALUE];

    for (const huge of hugeValues) {
      const hugeStats: RunStats = {
        ...inBattle.stats,
        stepsTaken: huge,
        battlesWon: huge,
        pactsAttempted: huge,
        pactsSucceeded: huge,
        encountersAvoided: Number.MAX_SAFE_INTEGER,
        creaturesLost: huge,
        damageDealt: huge,
        damageTaken: huge,
        maxFloorReached: huge,
        deathFloor: huge,
      };

      const nextOver = handleUseSkill(
        {
          ...inBattle,
          floor: huge,
          party: { ...inBattle.party, members: deadParty },
          stats: hugeStats,
        },
        { type: 'use_skill', skillIndex: 0 },
        inBattle.tick + 1,
        CONTENT_PACK,
      );
      expect(nextOver.phase).toBe('gameover');
      expect(nextOver.floor).toBe(Number.MAX_SAFE_INTEGER);
      expect(Number.isSafeInteger(nextOver.floor)).toBe(true);
      expect(nextOver.stats.deathFloor).toBe(Number.MAX_SAFE_INTEGER);
      expect(nextOver.stats.maxFloorReached).toBe(Number.MAX_SAFE_INTEGER);
      expect(nextOver.stats.stepsTaken).toBe(Number.MAX_SAFE_INTEGER);
      expect(nextOver.stats.battlesWon).toBe(Number.MAX_SAFE_INTEGER);
      expect(nextOver.stats.encountersAvoided).toBe(Number.MAX_SAFE_INTEGER);
      expect(() => stateHash(nextOver)).not.toThrow();

      const nextFlee = step(
        {
          ...inBattle,
          floor: huge,
          stats: hugeStats,
        },
        { type: 'flee' },
        CONTENT_PACK,
      );
      expect(nextFlee.phase).toBe('explore');
      expect(nextFlee.floor).toBe(Number.MAX_SAFE_INTEGER);
      expect(Number.isSafeInteger(nextFlee.floor)).toBe(true);
      expect(nextFlee.stats.encountersAvoided).toBe(Number.MAX_SAFE_INTEGER);
      expect(Number.isSafeInteger(nextFlee.stats.encountersAvoided)).toBe(true);
      expect(nextFlee.stats.stepsTaken).toBe(Number.MAX_SAFE_INTEGER);
      expect(nextFlee.stats.maxFloorReached).toBe(Number.MAX_SAFE_INTEGER);
      expect(() => stateHash(nextFlee)).not.toThrow();
    }
  });

  it('covers flee not_in_battle_phase, eliteTrialId, allowEvade=false branches and preserves r65 explore wait/move stats=null reference identity', () => {
    const exploreBase = createRun(12344, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const inBattle = enterFirstBattle(12345);

    // 1) flee in explore phase -> not_in_battle_phase with sanitized floor/stats
    const fleeNotInBattle = step(
      {
        ...exploreBase,
        floor: Number.NaN,
        floorHostility: Number.NaN,
        stats: null as unknown as RunStats,
      },
      { type: 'flee' },
      CONTENT_PACK,
    );
    expect(fleeNotInBattle.floor).toBe(1);
    expect(fleeNotInBattle.floorHostility).toBe(0);
    assertValidStatsShape(fleeNotInBattle.stats);
    expect(fleeNotInBattle.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'flee',
      reason: 'not_in_battle_phase',
    });
    expect(() => stateHash(fleeNotInBattle)).not.toThrow();

    // 2) flee blocked by eliteTrialId
    const fleeElite = step(
      {
        ...inBattle,
        floor: Number.NaN,
        floorHostility: Number.NaN,
        battle: { ...inBattle.battle!, eliteTrialId: 'trial_r123' },
        stats: null as unknown as RunStats,
      },
      { type: 'flee' },
      CONTENT_PACK,
    );
    expect(fleeElite.floor).toBe(1);
    expect(fleeElite.floorHostility).toBe(0);
    assertValidStatsShape(fleeElite.stats);
    expect(fleeElite.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'flee',
      reason: 'cannot_flee_elite_trial',
    });
    expect(() => stateHash(fleeElite)).not.toThrow();

    // 3) flee blocked by allowEvade: false
    const fleeNoEvade = step(
      {
        ...inBattle,
        floor: Number.NaN,
        floorHostility: Number.NaN,
        battle: { ...inBattle.battle!, allowEvade: false },
        stats: null as unknown as RunStats,
      },
      { type: 'flee' },
      CONTENT_PACK,
    );
    expect(fleeNoEvade.floor).toBe(1);
    expect(fleeNoEvade.floorHostility).toBe(0);
    assertValidStatsShape(fleeNoEvade.stats);
    expect(fleeNoEvade.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'flee',
      reason: 'cannot_flee_encounter',
    });
    expect(() => stateHash(fleeNoEvade)).not.toThrow();

    // 4) r65-core-audit-fixes contract: explore wait/move with stats: null returns exact same reference
    const nullExploreStats: RunState = { ...exploreBase, stats: null as unknown as RunStats };
    expect(step(nullExploreStats, { type: 'wait' }, CONTENT_PACK)).toBe(nullExploreStats);
    expect(step(nullExploreStats, { type: 'move', dir: 'right' }, CONTENT_PACK)).toBe(
      nullExploreStats,
    );
  });

  it('[R123-R3][P1] strips own Symbol throwing getters on state.stats and custom [Symbol.iterator] on newlyPactedSpeciesIds without invoking them', () => {
    const inBattle = enterFirstBattle(12346);
    const beefyEnemies = inBattle.battle!.enemies.map((e) => ({ ...e, hp: 400, maxHp: 400 }));
    const battleBase: RunState = {
      ...inBattle,
      battle: { ...inBattle.battle!, enemies: beefyEnemies },
    };

    // 1) Own enumerable Symbol throwing getter on state.stats
    const boomSym = Symbol('boom');
    let symGetterCalls = 0;
    const symStats = { ...inBattle.stats };
    Object.defineProperty(symStats, boomSym, {
      enumerable: true,
      configurable: true,
      get() {
        symGetterCalls += 1;
        throw new Error('throwing symbol getter on stats');
      },
    });

    const symSkill = handleUseSkill(
      { ...battleBase, stats: symStats },
      { type: 'use_skill', skillIndex: 0 },
      battleBase.tick + 1,
      CONTENT_PACK,
    );
    const symFlee = step(
      { ...battleBase, stats: symStats },
      { type: 'flee' },
      CONTENT_PACK,
    );
    expect(symGetterCalls).toBe(0);
    expect(Object.getOwnPropertySymbols(symSkill.stats)).toEqual([]);
    expect(Object.getOwnPropertySymbols(symFlee.stats)).toEqual([]);
    expect(() => stateHash(symSkill)).not.toThrow();
    expect(() => stateHash(symFlee)).not.toThrow();

    // 2) Custom [Symbol.iterator] (throwing & NaN-yielding) on newlyPactedSpeciesIds
    let iterCalls = 0;
    const throwingIterArr: string[] = ['echo_eave'];
    Object.defineProperty(throwingIterArr, Symbol.iterator, {
      enumerable: false,
      configurable: true,
      value() {
        iterCalls += 1;
        throw new Error('throwing custom iterator');
      },
    });

    const poisonedIterArr: string[] = ['echo_eave'];
    Object.defineProperty(poisonedIterArr, Symbol.iterator, {
      enumerable: false,
      configurable: true,
      value: function* () {
        yield Number.NaN;
      },
    });

    for (const badArr of [throwingIterArr, poisonedIterArr]) {
      const statsWithBadArr: RunStats = {
        ...inBattle.stats,
        newlyPactedSpeciesIds: badArr,
      };
      const iterSkill = handleUseSkill(
        { ...battleBase, stats: statsWithBadArr },
        { type: 'use_skill', skillIndex: 0 },
        battleBase.tick + 1,
        CONTENT_PACK,
      );
      const iterFlee = step(
        { ...battleBase, stats: statsWithBadArr },
        { type: 'flee' },
        CONTENT_PACK,
      );
      expect(Object.getOwnPropertySymbols(iterSkill.stats.newlyPactedSpeciesIds)).toEqual([]);
      expect(Object.getOwnPropertySymbols(iterFlee.stats.newlyPactedSpeciesIds)).toEqual([]);
      expect([...iterSkill.stats.newlyPactedSpeciesIds]).toEqual(['echo_eave']);
      expect([...iterFlee.stats.newlyPactedSpeciesIds]).toEqual(['echo_eave']);
      expect(() => stateHash(iterSkill)).not.toThrow();
      expect(() => stateHash(iterFlee)).not.toThrow();
    }
    expect(iterCalls).toBe(0);
  });
});
