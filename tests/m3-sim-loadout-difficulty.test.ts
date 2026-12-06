import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import { findPath } from '../src/sim/dungeon';
import * as simIndex from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type DifficultyDef,
  type Direction,
  type EncounterNode,
  type RelicDef,
  type RunState,
} from '../src/sim/index';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function walkToFirstEncounter(initial: RunState, content?: ContentPack): RunState {
  let state = initial;
  const targetEnc =
    state.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common') ??
    state.dungeon.encounters.find((e) => !e.resolved);
  if (targetEnc === undefined) {
    throw new Error('Expected at least one unresolved encounter on floor');
  }
  const targetId = targetEnc.id;
  for (let i = 0; i < 120 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => e.id === targetId && !e.resolved);
    if (enc === undefined) {
      break;
    }
    const path = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (path === null || path.length < 2) {
      state = step(state, { type: 'wait' }, content);
      continue;
    }
    const next = path[1]!;
    const dx = next.x - state.dungeon.playerPos.x;
    const dy = next.y - state.dungeon.playerPos.y;
    const dir: Direction = dx > 0 ? 'right' : dx < 0 ? 'left' : dy > 0 ? 'down' : 'up';
    state = step(state, { type: 'move', dir }, content);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle while walking to encounter');
  }
  return state;
}

function withPinnedFloor1Encounter(
  pack: ContentPack,
  encounterId = 'enc_f1_moss_candle',
): ContentPack {
  const matched = pack.encounters.find(
    (e) => e.floorMin === 1 && e.tier === 'common' && e.encounterId === encounterId,
  );
  if (matched === undefined) {
    throw new Error(`Expected Floor 1 encounter ${encounterId}`);
  }
  return {
    ...pack,
    encounters: [matched],
  };
}

function stepIntoEncounterNode(
  state: RunState,
  encounter: EncounterNode,
  content?: ContentPack,
): RunState {
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall') continue;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        encounters: [{ ...encounter, resolved: false }],
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id} (${encounter.speciesId})`);
}

function descendOnce(state: RunState, content?: ContentPack): RunState {
  const onStairs: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: state.dungeon.stairsPos,
      stairsUnlocked: true,
    },
  };
  return step(onStairs, { type: 'descend' }, content);
}

function reachFloor(
  seed: number,
  targetFloor: number,
  opts?: {
    readonly maxFloors?: number;
    readonly difficultyId?: string;
    readonly startingRelicIds?: readonly string[];
    readonly content?: ContentPack;
  },
): RunState {
  const content = opts?.content ?? CONTENT_PACK;
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content,
    ...(opts?.maxFloors !== undefined ? { maxFloors: opts.maxFloors } : {}),
    ...(opts?.difficultyId !== undefined ? { difficultyId: opts.difficultyId } : {}),
    ...(opts?.startingRelicIds !== undefined ? { startingRelicIds: opts.startingRelicIds } : {}),
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
    state = descendOnce(state, content);
    expect(state.floor).toBe(floor + 1);
  }
  return state;
}

function makeCustomRelic(partial: Partial<RelicDef> & { readonly id: string }): RelicDef {
  return {
    id: partial.id,
    name: partial.name ?? partial.id,
    description: partial.description ?? 'test relic',
    category: partial.category ?? 'combat',
    rarity: partial.rarity ?? 'common',
    synergyTags: partial.synergyTags ?? ['test'],
    upsideSummary: partial.upsideSummary ?? 'up',
    downsideSummary: partial.downsideSummary ?? 'down',
    effects: partial.effects ?? [],
    ...(partial.dungeonMod !== undefined ? { dungeonMod: partial.dungeonMod } : {}),
    ...(partial.downside !== undefined ? { downside: partial.downside } : {}),
  };
}

describe('M3 Sim Surface & Zero-Drift Guard', () => {
  it('keeps src/sim/index.ts runtime exports strictly locked to [createRun, stateHash, step]', () => {
    expect(Object.keys(simIndex).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });
});

describe('M3 Deliverable 1: Loadout.startingRelicIds execution', () => {
  it('omits RunState.startingRelicIds and preserves bit-identical stateHash when empty, undefined, or all invalid/unknown', () => {
    const baseline = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const withEmpty = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      startingRelicIds: [],
    });
    const withGarbage = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      startingRelicIds: ['', '   ', '__proto__', 'constructor', 'prototype', 'relic_does_not_exist'],
    });

    expect('startingRelicIds' in baseline).toBe(false);
    expect('startingRelicIds' in withEmpty).toBe(false);
    expect('startingRelicIds' in withGarbage).toBe(false);
    expect(withEmpty.relics).toEqual([]);
    expect(withGarbage.relics).toEqual([]);
    expect(stateHash(withEmpty)).toBe(stateHash(baseline));
    expect(stateHash(withGarbage)).toBe(stateHash(baseline));
  });

  it('sanitizes, trims, dedupes, filters against content.relics, caps at 4, and creates fresh RelicInstances', () => {
    const run = createRun(77, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      startingRelicIds: [
        '  __proto__  ',
        'constructor',
        'prototype',
        '',
        'unknown_relic_id',
        '  relic_bronze_ruler  ',
        'relic_vermilion_cord',
        'relic_bronze_ruler', // duplicate
        'relic_moss_gourd',
        'relic_night_lantern',
        'relic_corrode_censer', // 5th valid -> capped at 4
        'relic_seal_tablet', // 6th valid -> capped at 4
      ],
    });

    const expectedIds = [
      'relic_bronze_ruler',
      'relic_vermilion_cord',
      'relic_moss_gourd',
      'relic_night_lantern',
    ];
    expect(run.startingRelicIds).toEqual(expectedIds);
    expect(run.relics).toEqual(
      expectedIds.map((id) => ({
        id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
    );
  });

  it('sanitizes and caps at 4 when content is omitted', () => {
    const run = createRun(88, {
      starterParty: [{ speciesId: 'starter_echo' }],
      startingRelicIds: [
        '__proto__',
        '  custom_a ',
        'custom_b',
        'custom_a',
        'custom_c',
        'custom_d',
        'custom_e',
      ],
    });

    expect(run.startingRelicIds).toEqual(['custom_a', 'custom_b', 'custom_c', 'custom_d']);
    expect(run.relics.map((r) => r.id)).toEqual(['custom_a', 'custom_b', 'custom_c', 'custom_d']);
  });

  it('applies both negative and positive modify_max_hp_bp at createRun with full hp === maxHp and >= 1 clamping', () => {
    const base = createRun(101, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });

    // Negative modify_max_hp_bp: relic_scorched_tallies (-800 bp -> 0.92x)
    const negRun = createRun(101, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
      startingRelicIds: ['relic_scorched_tallies'],
    });
    for (let i = 0; i < base.party.members.length; i += 1) {
      const baseMax = base.party.members[i]!.maxHp;
      const expectedMax = Math.max(1, Math.floor((baseMax * 9200 + 5000) / 10000));
      expect(negRun.party.members[i]!.maxHp).toBe(expectedMax);
      expect(negRun.party.members[i]!.hp).toBe(expectedMax);
      expect(negRun.party.members[i]!.maxHp).toBeLessThan(baseMax);
    }

    // Positive modify_max_hp_bp: custom +1500 bp -> 1.15x
    const positiveHpRelic = makeCustomRelic({
      id: 'relic_test_vitality',
      effects: [{ hook: 'on_floor_enter', op: { op: 'modify_max_hp_bp', value: 1500 } }],
    });
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, positiveHpRelic],
    };
    const posRun = createRun(101, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: customPack,
      startingRelicIds: ['relic_test_vitality'],
    });
    for (let i = 0; i < base.party.members.length; i += 1) {
      const baseMax = base.party.members[i]!.maxHp;
      const expectedMax = Math.floor((baseMax * 11500 + 5000) / 10000);
      expect(posRun.party.members[i]!.maxHp).toBe(expectedMax);
      expect(posRun.party.members[i]!.hp).toBe(expectedMax);
      expect(posRun.party.members[i]!.maxHp).toBeGreaterThan(baseMax);
    }
  });

  it('applies dungeonMod.visionRadiusDelta and non-double-counted floorHostilityDelta on Floor 1 and descend', () => {
    const base = createRun(55, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    expect(base.dungeon.visionRadius).toBe(7);
    expect(base.floorHostility).toBe(0);

    // relic_shadow_compass has visionRadiusDelta: +2 -> Floor 1 visionRadius === 9
    const compassRun = createRun(55, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      startingRelicIds: ['relic_shadow_compass'],
    });
    expect(compassRun.dungeon.visionRadius).toBe(9);
    expect(compassRun.floorHostility).toBe(0);

    // relic_night_lantern declares BOTH on_battle_start modify_hostility (+5) AND dungeonMod.floorHostilityDelta (+5)
    // Non-double-counting helper must keep floorHostility === 0 (hostility applies at battle start to enemy hostility!)
    const lanternPack = withPinnedFloor1Encounter(CONTENT_PACK);
    const lanternRun = createRun(55, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: lanternPack,
      startingRelicIds: ['relic_night_lantern'],
    });
    expect(lanternRun.dungeon.visionRadius).toBe(8);
    expect(lanternRun.floorHostility).toBe(0);
    const lanternBattle = walkToFirstEncounter(lanternRun, lanternPack);
    const baseBattle = walkToFirstEncounter(
      createRun(55, { starterParty: [{ speciesId: 'echo_eave' }], content: lanternPack }),
      lanternPack,
    );
    expect(lanternBattle.battle!.enemies[0]!.hostility).toBe(
      baseBattle.battle!.enemies[0]!.hostility + 5,
    );

    // Custom relic with dungeonMod.floorHostilityDelta ONLY (no on_battle_start modify_hostility) applies to Floor 1 & descend
    const dungeonOnlyRelic = makeCustomRelic({
      id: 'relic_test_floor_hostility',
      dungeonMod: { visionRadiusDelta: -1, floorHostilityDelta: 7 },
    });
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, dungeonOnlyRelic],
    };
    const customRun = createRun(55, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: customPack,
      startingRelicIds: ['relic_test_floor_hostility'],
    });
    expect(customRun.dungeon.visionRadius).toBe(6);
    expect(customRun.floorHostility).toBe(7);
    const descended = descendOnce(customRun, customPack);
    expect(descended.dungeon.visionRadius).toBe(6);
    expect(descended.floorHostility).toBe(7);
  });

  it('fires starting relic battle hooks (on_battle_start, on_pact_calc, on_hit, on_damaged, on_floor_enter) in Floor 1+ battles & descend', () => {
    const pinnedPack = withPinnedFloor1Encounter(CONTENT_PACK, 'enc_f1_moss_candle');

    // 1. on_battle_start (shield +14 from relic_bronze_ruler, charge +2 from relic_scorched_tallies) + on_pact_calc (+1800 bp from relic_vermilion_cord)
    const baseRun = createRun(42, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: pinnedPack,
    });
    const relicRun = createRun(42, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: pinnedPack,
      startingRelicIds: ['relic_bronze_ruler', 'relic_scorched_tallies', 'relic_vermilion_cord'],
    });
    const baseBattle = walkToFirstEncounter(baseRun, pinnedPack);
    const relicBattle = walkToFirstEncounter(relicRun, pinnedPack);

    expect(relicBattle.party.members[0]!.shield).toBe(baseBattle.party.members[0]!.shield + 14);
    expect(relicBattle.party.members[0]!.charge).toBe(Math.min(4, baseBattle.party.members[0]!.charge + 2));
    expect(relicBattle.battle!.pactFactors.chanceBp).toBeGreaterThan(
      baseBattle.battle!.pactFactors.chanceBp,
    );

    // 2. on_hit (+1 corrode from relic_corrode_censer) & on_damaged (+16% incoming damage)
    const censerRun = createRun(42, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: pinnedPack,
      startingRelicIds: ['relic_corrode_censer'],
    });
    const censerBattle = walkToFirstEncounter(censerRun, pinnedPack);
    const afterBaseHit = step(baseBattle, { type: 'use_skill', skillIndex: 0 }, pinnedPack);
    const afterCenserHit = step(censerBattle, { type: 'use_skill', skillIndex: 0 }, pinnedPack);
    const baseCorrodeEvents = afterBaseHit.lastEvents
      .filter((e) => e.type === 'status_applied' && e.statusId === 'corrode' && e.targetUid === baseBattle.battle!.enemies[0]!.uid)
      .reduce((sum, e) => sum + (e.type === 'status_applied' ? e.stacks : 0), 0);
    const censerCorrodeEvents = afterCenserHit.lastEvents
      .filter((e) => e.type === 'status_applied' && e.statusId === 'corrode' && e.targetUid === censerBattle.battle!.enemies[0]!.uid)
      .reduce((sum, e) => sum + (e.type === 'status_applied' ? e.stacks : 0), 0);
    expect(censerCorrodeEvents).toBe(baseCorrodeEvents + 1);
    expect(censerBattle.battle!.enemyIntents[0]!.estimatedDamage).toBeGreaterThan(
      baseBattle.battle!.enemyIntents[0]!.estimatedDamage,
    );

    // 3. on_floor_enter (relic_moss_gourd +10% floor heal on descend)
    const gourdRun = createRun(42, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: pinnedPack,
      startingRelicIds: ['relic_moss_gourd'],
    });
    const injuredBase: RunState = {
      ...baseRun,
      party: {
        ...baseRun.party,
        members: [{ ...baseRun.party.members[0]!, hp: 20 }],
      },
    };
    const injuredGourd: RunState = {
      ...gourdRun,
      party: {
        ...gourdRun.party,
        members: [{ ...gourdRun.party.members[0]!, hp: 20 }],
      },
    };
    const descendedBase = descendOnce(injuredBase, pinnedPack);
    const descendedGourd = descendOnce(injuredGourd, pinnedPack);
    expect(descendedGourd.party.members[0]!.hp).toBeGreaterThan(
      descendedBase.party.members[0]!.hp,
    );
  });

  it('preserves startingRelicIds and cleanly re-applies fresh relics, maxHp mod, visionRadiusDelta, and floorHostilityDelta across restart', () => {
    const customHostilityRelic = makeCustomRelic({
      id: 'relic_test_restart_hostility',
      dungeonMod: { visionRadiusDelta: 1, floorHostilityDelta: 4 },
    });
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, customHostilityRelic],
    };

    const startingRelicIds = ['relic_scorched_tallies', 'relic_test_restart_hostility'];
    const initial = createRun(123, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: customPack,
      maxFloors: 5,
      startingRelicIds,
    });

    // Simulate mid-run drift: descended floor, acquired extra shrine relic, bumped triggeredCount, damaged party
    const descended = descendOnce(initial, customPack);
    const dirtyState: RunState = {
      ...descended,
      floorHostility: 42,
      relics: [
        ...descended.relics.map((r) => ({ ...r, triggeredCount: 7 })),
        { id: 'relic_bronze_ruler', active: true, charges: 0, maxCharges: null, triggeredCount: 2 },
      ],
      party: {
        ...descended.party,
        members: descended.party.members.map((m) => ({ ...m, hp: 10 })),
      },
    };

    const restarted = step(dirtyState, { type: 'restart', seed: 999 }, customPack);
    const fresh999 = createRun(999, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: customPack,
      maxFloors: 5,
      startingRelicIds,
    });

    expect(restarted.startingRelicIds).toEqual(startingRelicIds);
    expect(restarted.relics).toEqual([
      { id: 'relic_scorched_tallies', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: 'relic_test_restart_hostility', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ]);
    // No double maxHp reduction on restart; starters are back at exact full scaled maxHp
    expect(restarted.party.members.map((m) => ({ maxHp: m.maxHp, hp: m.hp }))).toEqual(
      fresh999.party.members.map((m) => ({ maxHp: m.maxHp, hp: m.hp })),
    );
    expect(restarted.dungeon.visionRadius).toBe(fresh999.dungeon.visionRadius);
    expect(restarted.dungeon.visionRadius).toBe(8);
    expect(restarted.floorHostility).toBe(4);
  });
});

describe('M3 Deliverable 2: Loadout.difficultyId execution', () => {
  it('omits RunState.difficultyId and keeps bit-identical stateHash for standard, empty, whitespace, unsafe, and unknown IDs', () => {
    const baseline = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    for (const rawId of [undefined, '', '   ', 'standard', '  standard  ', 'nonexistent_diff', '__proto__']) {
      const run = createRun(42, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        ...(rawId !== undefined ? { difficultyId: rawId } : {}),
      });
      expect('difficultyId' in run).toBe(false);
      expect(run.floorHostility).toBe(0);
      expect(stateHash(run)).toBe(stateHash(baseline));
    }
  });

  it('executes built-in ashen and abyssal fallback profiles on createRun, descend, restart, and enterBattle (explicitSlots) with zero RNG drift', () => {
    const pinnedPack = withPinnedFloor1Encounter(CONTENT_PACK, 'enc_f1_moss_candle');
    const stdRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: pinnedPack,
      maxFloors: 5,
      difficultyId: 'standard',
    });
    const ashenRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: pinnedPack,
      maxFloors: 5,
      difficultyId: 'ashen',
    });
    const abyssalRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: pinnedPack,
      maxFloors: 5,
      difficultyId: 'abyssal',
    });

    expect('difficultyId' in stdRun).toBe(false);
    expect(ashenRun.difficultyId).toBe('ashen');
    expect(abyssalRun.difficultyId).toBe('abyssal');
    expect(stdRun.floorHostility).toBe(0);
    expect(ashenRun.floorHostility).toBe(5);
    expect(abyssalRun.floorHostility).toBe(10);

    // Zero RNG drift on createRun
    expect(ashenRun.rngState).toEqual(stdRun.rngState);
    expect(abyssalRun.rngState).toEqual(stdRun.rngState);

    // Preserved across descend & restart
    const ashenDescended = descendOnce({ ...ashenRun, floorHostility: 25 }, pinnedPack);
    expect(ashenDescended.difficultyId).toBe('ashen');
    expect(ashenDescended.floorHostility).toBe(5);

    const abyssalRestarted = step(
      { ...abyssalRun, floorHostility: 30 },
      { type: 'restart', seed: 42 },
      pinnedPack,
    );
    expect(abyssalRestarted.difficultyId).toBe('abyssal');
    expect(abyssalRestarted.floorHostility).toBe(10);

    // Explicit enemySlots scaling: enc_f1_moss_candle has slots 4700 (corrode_moss) and 4000 (ember_candle), extraShield 0
    const stdBattle = walkToFirstEncounter(stdRun, pinnedPack);
    const ashenBattle = walkToFirstEncounter(ashenRun, pinnedPack);
    const abyssalBattle = walkToFirstEncounter(abyssalRun, pinnedPack);

    // Zero RNG drift after enterBattle
    expect(ashenBattle.rngState).toEqual(stdBattle.rngState);
    expect(abyssalBattle.rngState).toEqual(stdBattle.rngState);

    // Expected scaled levelScaleBp:
    // Ashen (11200): front = floor((4700*11200 + 5000)/10000) = 5264, back = floor((4000*11200 + 5000)/10000) = 4480
    // Abyssal (12500): front = floor((4700*12500 + 5000)/10000) = 5875, back = floor((4000*12500 + 5000)/10000) = 5000
    expect(stdBattle.battle!.enemies[0]!.powerScaleBp).toBe(4700);
    expect(stdBattle.battle!.enemies[1]!.powerScaleBp).toBe(4000);
    expect(ashenBattle.battle!.enemies[0]!.powerScaleBp).toBe(5264);
    expect(ashenBattle.battle!.enemies[1]!.powerScaleBp).toBe(4480);
    expect(abyssalBattle.battle!.enemies[0]!.powerScaleBp).toBe(5875);
    expect(abyssalBattle.battle!.enemies[1]!.powerScaleBp).toBe(5000);

    // Every enemy receives +3 shield (ashen) and +6 shield (abyssal), and strictly higher maxHp
    for (const idx of [0, 1] as const) {
      const stdE = stdBattle.battle!.enemies[idx]!;
      const ashE = ashenBattle.battle!.enemies[idx]!;
      const abyE = abyssalBattle.battle!.enemies[idx]!;
      expect(ashE.maxHp).toBeGreaterThan(stdE.maxHp);
      expect(abyE.maxHp).toBeGreaterThan(ashE.maxHp);
      expect(ashE.shield).toBeGreaterThanOrEqual(stdE.shield + 3);
      expect(abyE.shield).toBeGreaterThanOrEqual(stdE.shield + 6);
    }
  });

  it('scales fallback createEnemyCreature path (no explicit enemySlots) for both lead and partner enemies with zero RNG drift', () => {
    const noSlotsPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'corrode_moss',
          partnerSpeciesId: 'ember_candle',
          weight: 10,
          tier: 'common',
        },
      ],
    };

    const stdBattle = walkToFirstEncounter(
      createRun(61, { starterParty: [{ speciesId: 'echo_eave' }], content: noSlotsPack }),
      noSlotsPack,
    );
    const abyssalBattle = walkToFirstEncounter(
      createRun(61, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: noSlotsPack,
        difficultyId: 'abyssal',
      }),
      noSlotsPack,
    );

    expect(abyssalBattle.rngState).toEqual(stdBattle.rngState);
    expect(abyssalBattle.battle!.enemies.length).toBe(2);
    for (const idx of [0, 1] as const) {
      const stdE = stdBattle.battle!.enemies[idx]!;
      const abyE = abyssalBattle.battle!.enemies[idx]!;
      expect(abyE.maxHp).toBe(Math.max(1, Math.floor((stdE.maxHp * 12500 + 5000) / 10000)));
      expect(abyE.hp).toBe(abyE.maxHp);
      expect(abyE.atk).toBe(Math.max(1, Math.floor((stdE.atk * 12500 + 5000) / 10000)));
      expect(abyE.def).toBe(Math.max(0, Math.floor((stdE.def * 12500 + 5000) / 10000)));
      expect(abyE.shield).toBe(Math.floor((stdE.shield * 12500 + 5000) / 10000) + 6);
    }
  });

  it('prefers content.difficulties definitions, applies clamped difficulty.maxFloors only when loadout.maxFloors is omitted, and combines hostility with relic floorHostilityDelta', () => {
    const customDifficulties: readonly DifficultyDef[] = [
      {
        id: 'ashen',
        order: 1,
        name: 'Custom Ashen',
        description: 'override test',
        enemyScaleBp: 12000,
        enemyExtraShield: 4,
        floorHostilityStart: 8,
        maxFloors: 7,
      },
      {
        id: 'extreme_clamp',
        order: 2,
        name: 'Clamp Test',
        description: 'clamp test',
        enemyScaleBp: 99999,
        enemyExtraShield: 10,
        floorHostilityStart: 5,
        maxFloors: 99,
      },
    ];
    const calmingRelic = makeCustomRelic({
      id: 'relic_test_calm_floor',
      dungeonMod: { floorHostilityDelta: -3 },
    });
    const customPack: ContentPack = {
      ...withPinnedFloor1Encounter(CONTENT_PACK, 'enc_f1_moss_candle'),
      difficulties: customDifficulties,
      relics: [...CONTENT_PACK.relics, calmingRelic],
    };

    // Uses content.difficulties override for 'ashen' + maxFloors=7 when loadout.maxFloors omitted
    const runDefaultMax = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: customPack,
      difficultyId: 'ashen',
      startingRelicIds: ['relic_test_calm_floor'],
    });
    expect(runDefaultMax.difficultyId).toBe('ashen');
    expect(runDefaultMax.maxFloors).toBe(7);
    // 8 (difficulty) + (-3) (relic) = 5
    expect(runDefaultMax.floorHostility).toBe(5);

    const descended = descendOnce(runDefaultMax, customPack);
    expect(descended.floorHostility).toBe(5);

    const battle = walkToFirstEncounter(runDefaultMax, customPack);
    // Front 4700 * 12000 / 10000 = 5640
    expect(battle.battle!.enemies[0]!.powerScaleBp).toBe(5640);
    expect(battle.battle!.enemies[0]!.shield).toBe(4);

    // Explicit loadout.maxFloors overrides difficulty.maxFloors
    const runExplicitMax = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: customPack,
      difficultyId: 'ashen',
      maxFloors: 4,
    });
    expect(runExplicitMax.maxFloors).toBe(4);

    // Out-of-range difficulty.maxFloors clamps to 12 and enemyScaleBp clamps to 30000
    const clampedRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: customPack,
      difficultyId: 'extreme_clamp',
    });
    expect(clampedRun.maxFloors).toBe(12);
    const clampedBattle = walkToFirstEncounter(clampedRun, customPack);
    expect(clampedBattle.battle!.enemies[0]!.powerScaleBp).toBe(
      Math.floor((4700 * 30000 + 5000) / 10000),
    );
  });
});

describe('M3 Deliverable 3 (R15 #1): alignEncounterSlotsToLead swaps frontline/backline scale & extraShield', () => {
  it('Floor 5 Boss corrode_abyss (promoted from slots[1] in enc_f5_elite_abyss_fume) gets frontline 6100/sh+6 (stronger than Floor 3 Boss 5900/sh+6), while demoted corrode_fume gets backline 5200/sh+3', () => {
    const floor3 = reachFloor(42, 3, { maxFloors: 5 });
    const floor5 = reachFloor(42, 5, { maxFloors: 5 });
    const f3Anchor = floor3.dungeon.encounters[0]?.pos ?? floor3.dungeon.stairsPos;
    const f5Anchor = floor5.dungeon.encounters[0]?.pos ?? floor5.dungeon.stairsPos;

    const f3BossBattle = stepIntoEncounterNode(
      floor3,
      {
        id: 'enc_verify_f3_abyss',
        speciesId: 'corrode_abyss',
        pos: f3Anchor,
        tier: 'boss',
        aiState: 'idle',
        aggroRadius: 5,
        resolved: false,
      },
      CONTENT_PACK,
    );
    const f5BossBattle = stepIntoEncounterNode(
      floor5,
      {
        id: 'enc_verify_f5_abyss',
        speciesId: 'corrode_abyss',
        pos: f5Anchor,
        tier: 'boss',
        aiState: 'idle',
        aggroRadius: 5,
        resolved: false,
      },
      CONTENT_PACK,
    );

    const f3Abyss = f3BossBattle.battle!.enemies[0]!;
    const f5Lead = f5BossBattle.battle!.enemies[0]!;
    const f5Back = f5BossBattle.battle!.enemies[1]!;

    // With 100% 5F Boss archetype coverage (f5_abyss_fume + f5_warden_brazier), entering
    // enc_f5_elite_abyss_fume with escort speciesId='corrode_abyss' canonicalizes the registered
    // front Boss lead (`corrode_fume` @ 6100bp) and keeps `corrode_abyss` in back (`5200bp`) with
    // active 3-phase `f5_abyss_fume` bossState.
    expect(f5BossBattle.battle!.bossState?.archetypeId).toBe('f5_abyss_fume');
    expect(f5Lead.speciesId).toBe('corrode_fume');
    expect(f5Lead.row).toBe('front');
    expect(f5Lead.powerScaleBp).toBe(6100);
    expect(f5Back.speciesId).toBe('corrode_abyss');
    expect(f5Back.row).toBe('back');
    expect(f5Back.powerScaleBp).toBe(5200);

    // Unregistered F5 encounter (front species not registered in F5 BOSS_ARCHETYPE_REGISTRY) still
    // promotes secondary lead `corrode_abyss` to front (6100bp > F3) and demotes `corrode_moss` to back (5200bp + extraShield 3).
    const unregisteredF5Pack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        ...CONTENT_PACK.encounters.filter(
          (e) => !((e.tier === 'boss' || e.tier === 'elite') && e.floorMin <= 5 && e.floorMax >= 5),
        ),
        {
          encounterId: 'enc_f5_unregistered_abyss_scale',
          floorMin: 5,
          floorMax: 5,
          speciesId: 'corrode_abyss',
          partnerSpeciesId: 'corrode_moss',
          tier: 'elite',
          weight: 20,
          allowEvade: false,
          enemySlots: [
            { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 6100, extraShield: 6 },
            { speciesId: 'corrode_abyss', row: 'back', levelScaleBp: 5200, extraShield: 3 },
          ],
        },
      ],
    };
    const unregisteredF5Battle = stepIntoEncounterNode(
      floor5,
      {
        id: 'enc_verify_f5_abyss_unreg',
        speciesId: 'corrode_abyss',
        pos: f5Anchor,
        tier: 'boss',
        aiState: 'idle',
        aggroRadius: 5,
        resolved: false,
      },
      unregisteredF5Pack,
    );
    const f5Abyss = unregisteredF5Battle.battle!.enemies[0]!;
    const f5Demoted = unregisteredF5Battle.battle!.enemies[1]!;

    expect(f5Abyss.speciesId).toBe('corrode_abyss');
    expect(f5Abyss.row).toBe('front');
    expect(f5Abyss.powerScaleBp).toBe(6100);
    expect(f5Abyss.maxHp).toBeGreaterThan(f3Abyss.maxHp);
    expect(f5Abyss.atk).toBeGreaterThanOrEqual(f3Abyss.atk);
    expect(f5Abyss.shield).toBeGreaterThanOrEqual(f3Abyss.shield);

    expect(f5Demoted.speciesId).toBe('corrode_moss');
    expect(f5Demoted.row).toBe('back');
    expect(f5Demoted.powerScaleBp).toBe(5200);
    const demotedSpecies = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!;
    const expectedDemotedShield =
      Math.floor(((demotedSpecies.startingShield ?? 0) * 5200 + 5000) / 10000) + 3;
    expect(f5Demoted.shield).toBe(expectedDemotedShield);
  });

  it('Floor 5 Boss (seed 42 enc-5-0) aligns with explicit kind:"boss" or elite-fallback pool and preserves frontline 6100/sh+6 & backline 5200/sh+3 scaling', () => {
    // Director sign-off (2026-12-01): Decoupled live CONTENT_PACK assertion from hardcoding
    // `seal_edict`/`ember_brazier` so `mon-content` and `mon-boss` can add explicit Floor 5
    // `tier: 'boss'` encounters. Both live F5 boss invariants AND the exact `seal_edict` 6100/sh+6
    // + `on_enter` shield arithmetic remain fully verified below.
    const floor5 = reachFloor(42, 5, { maxFloors: 5 });
    const bossNode = floor5.dungeon.encounters.find((e) => e.id === 'enc-5-0');
    expect(bossNode).toBeDefined();
    expect(bossNode?.tier).toBe('boss');

    const explicitF5Bosses = CONTENT_PACK.encounters.filter(
      (e) => e.floorMin <= 5 && e.floorMax >= 5 && e.tier === 'boss' && e.weight > 0,
    );
    const livePool =
      explicitF5Bosses.length > 0
        ? explicitF5Bosses
        : CONTENT_PACK.encounters.filter(
            (e) => e.floorMin <= 5 && e.floorMax >= 5 && e.tier === 'elite' && e.weight > 0,
          );
    expect(livePool.some((e) => e.speciesId === bossNode!.speciesId)).toBe(true);

    const inLiveBoss = stepIntoEncounterNode(floor5, bossNode!, CONTENT_PACK);
    expect(inLiveBoss.battle!.enemies[0]!.speciesId).toBe(bossNode!.speciesId);
    expect(inLiveBoss.battle!.enemies[0]!.row).toBe('front');
    expect(inLiveBoss.battle!.enemies[0]!.powerScaleBp).toBeGreaterThanOrEqual(5900);
    if (inLiveBoss.battle!.enemies.length >= 2) {
      expect(inLiveBoss.battle!.enemies[1]!.row).toBe('back');
      expect(inLiveBoss.battle!.enemies[1]!.powerScaleBp).toBeGreaterThanOrEqual(5000);
    }

    // Preserve exact arithmetic pin for seal_edict (6100/sh+6 + on_enter seal_decree) & ember_brazier (5200/sh+3)
    // using an explicit Floor 5 `tier: 'boss'` encounter so this formula guard stays intact even after
    // CONTENT_PACK adds new Floor 5 `kind: 'boss'` rosters.
    const pinnedF5BossPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        ...CONTENT_PACK.encounters.filter((e) => !(e.tier === 'boss' && e.floorMin <= 5 && e.floorMax >= 5)),
        {
          encounterId: 'enc_f5_boss_seal_edict_pinned',
          floorMin: 5,
          floorMax: 5,
          speciesId: 'seal_edict',
          partnerSpeciesId: 'ember_brazier',
          tier: 'boss',
          weight: 1,
          enemySlots: [
            { speciesId: 'seal_edict', row: 'front', levelScaleBp: 6100, extraShield: 6 },
            { speciesId: 'ember_brazier', row: 'back', levelScaleBp: 5200, extraShield: 3 },
          ],
        },
      ],
    };
    const pinnedFloor5 = reachFloor(42, 5, { maxFloors: 5, content: pinnedF5BossPack });
    const pinnedBossNode = pinnedFloor5.dungeon.encounters.find((e) => e.id === 'enc-5-0');
    expect(pinnedBossNode?.speciesId).toBe('seal_edict');

    const inBoss = stepIntoEncounterNode(pinnedFloor5, pinnedBossNode!, pinnedF5BossPack);
    const boss = inBoss.battle!.enemies[0]!;
    const partner = inBoss.battle!.enemies[1]!;

    expect(boss.speciesId).toBe('seal_edict');
    expect(boss.row).toBe('front');
    expect(boss.powerScaleBp).toBe(6100);
    const edictDef = CONTENT_PACK.species.find((s) => s.id === 'seal_edict')!;
    // Base scaled startingShield (26 * 0.61 -> 16) + frontline extraShield (6) + on_enter seal_decree shield (8 * 0.61 -> 5) = 27
    const expectedEdictShield =
      Math.floor(((edictDef.startingShield ?? 0) * 6100 + 5000) / 10000) +
      6 +
      Math.floor((8 * 6100 + 5000) / 10000);
    expect(boss.shield).toBe(expectedEdictShield);

    expect(partner.speciesId).toBe('ember_brazier');
    expect(partner.row).toBe('back');
    expect(partner.powerScaleBp).toBe(5200);
    const brazierDef = CONTENT_PACK.species.find((s) => s.id === 'ember_brazier')!;
    const expectedBrazierShield =
      Math.floor(((brazierDef.startingShield ?? 0) * 5200 + 5000) / 10000) + 3;
    expect(partner.shield).toBe(expectedBrazierShield);
  });

  it('cleanly swaps asymmetric extraShield (defined vs undefined) without leaking frontline shield to demoted backline', () => {
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'ember_candle',
          weight: 10,
          tier: 'common',
          enemySlots: [
            { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 5400, extraShield: 5 },
            { speciesId: 'ember_candle', row: 'back', levelScaleBp: 4600 },
          ],
        },
      ],
    };
    const run = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: customPack,
    });
    const anchor = run.dungeon.encounters[0]?.pos ?? run.dungeon.stairsPos;
    const battle = stepIntoEncounterNode(
      run,
      {
        id: 'enc_verify_asym_shield',
        speciesId: 'ember_candle',
        pos: anchor,
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 5,
        resolved: false,
      },
      customPack,
    );
    const lead = battle.battle!.enemies[0]!;
    const back = battle.battle!.enemies[1]!;

    expect(lead.speciesId).toBe('ember_candle');
    expect(lead.row).toBe('front');
    expect(lead.powerScaleBp).toBe(5400);
    expect(lead.shield).toBe(5);

    expect(back.speciesId).toBe('corrode_moss');
    expect(back.row).toBe('back');
    expect(back.powerScaleBp).toBe(4600);
    expect(back.shield).toBe(0);
  });
});

describe('M3 Deliverable 4 (R15 #3): estimateStructuredSkillDamage deducts hp_pct self-cost before Ember missing-HP ATK scaling', () => {
  function verifyEnemyHpPctIntentMatchesActualStep(opts: {
    readonly enemySpeciesId: string;
    readonly skillId: string;
    readonly enemyAtk: number;
    readonly enemyMaxHp: number;
    readonly enemyHp: number;
    readonly enemyEmberStacks?: number;
    readonly playerElement: CreatureInstance['element'];
    readonly playerDef: number;
  }): void {
    const pinnedPack = withPinnedFloor1Encounter(CONTENT_PACK, 'enc_f1_moss_candle');
    const baseRun = createRun(42, {
      starterParty: [{ speciesId: 'seal_stele' }],
      content: pinnedPack,
    });
    const baseBattle = walkToFirstEncounter(baseRun, pinnedPack);
    const activePlayer: CreatureInstance = {
      ...baseBattle.party.members[0]!,
      element: opts.playerElement,
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: opts.playerDef,
      spd: 5, // slower than enemy so enemy acts FIRST at exact tested HP
      skillIds: ['seal_bulwark'],
      statuses: [],
    };
    const enemySpecies = CONTENT_PACK.species.find((s) => s.id === opts.enemySpeciesId)!;
    const enemy: CreatureInstance = {
      ...baseBattle.battle!.enemies[0]!,
      uid: `enemy_${opts.skillId}`,
      speciesId: opts.enemySpeciesId,
      element: enemySpecies.element,
      clan: 'ember',
      row: 'front',
      hp: opts.enemyHp,
      maxHp: opts.enemyMaxHp,
      shield: 0,
      atk: opts.enemyAtk,
      def: 10,
      spd: 25,
      charge: 1,
      weakness: 0,
      skillIds: [opts.skillId],
      statuses:
        opts.enemyEmberStacks !== undefined && opts.enemyEmberStacks > 0
          ? [{ id: 'ember', stacks: opts.enemyEmberStacks, duration: 3 }]
          : [],
      powerScaleBp: 10000,
    };

    const intents = buildEnemyIntents(
      [enemy],
      activePlayer,
      1,
      CONTENT_PACK,
      {},
      1,
      [activePlayer],
    );
    expect(intents.length).toBe(1);
    expect(intents[0]!.skillId).toBe(opts.skillId);

    const battleState: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [activePlayer],
      },
      battle: {
        ...baseBattle.battle!,
        turn: 1,
        enemies: [enemy],
        enemyIntents: intents,
        skillCooldowns: {},
      },
    };

    const afterTurn = step(battleState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const actualDamage = afterTurn.lastEvents
      .filter(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.actorUid === enemy.uid &&
          ev.skillId === opts.skillId &&
          ev.targetUid === activePlayer.uid,
      )
      .reduce((sum, ev) => sum + (ev.type === 'attack_resolved' ? ev.damage + ev.blockedByShield : 0), 0);

    expect(actualDamage).toBeGreaterThan(0);
    expect(intents[0]!.estimatedDamage).toBe(actualDamage);
  }

  it('ember_candle (ember_sear, 10% hp_pct) intent estimatedDamage matches live step() damage bit-for-bit', () => {
    verifyEnemyHpPctIntentMatchesActualStep({
      enemySpeciesId: 'ember_candle',
      skillId: 'ember_sear',
      enemyAtk: 24,
      enemyMaxHp: 100,
      enemyHp: 100,
      playerElement: 'wood', // fire > wood (1.35x) amplifies the 2.5% missing-HP diff clearly
      playerDef: 8,
    });
  });

  it('ember_kiln (ember_furnace, 11% hp_pct) intent estimatedDamage matches live step() damage bit-for-bit', () => {
    verifyEnemyHpPctIntentMatchesActualStep({
      enemySpeciesId: 'ember_kiln',
      skillId: 'ember_furnace',
      enemyAtk: 28,
      enemyMaxHp: 120,
      enemyHp: 120,
      playerElement: 'water', // earth > water (1.35x)
      playerDef: 8,
    });
  });

  it('ember_phosphor (ember_chill, 8% hp_pct) intent estimatedDamage matches live step() damage bit-for-bit (0 ember & stacked ember)', () => {
    verifyEnemyHpPctIntentMatchesActualStep({
      enemySpeciesId: 'ember_phosphor',
      skillId: 'ember_chill',
      enemyAtk: 26,
      enemyMaxHp: 100,
      enemyHp: 100,
      enemyEmberStacks: 0,
      playerElement: 'fire', // water > fire (1.35x)
      playerDef: 8,
    });

    verifyEnemyHpPctIntentMatchesActualStep({
      enemySpeciesId: 'ember_phosphor',
      skillId: 'ember_chill',
      enemyAtk: 26,
      enemyMaxHp: 100,
      enemyHp: 100,
      enemyEmberStacks: 3,
      playerElement: 'fire',
      playerDef: 8,
    });
  });
});

describe('RedTeam R1 Regression Tests (P1 + P2 + Nits)', () => {
  it('[P1] standard/default difficulty short-circuits before content.difficulties so standard runs never drift when content defines a standard entry', () => {
    const standardOverridePack: ContentPack = {
      ...withPinnedFloor1Encounter(CONTENT_PACK, 'enc_f1_moss_candle'),
      difficulties: [
        {
          id: 'standard',
          order: 0,
          name: 'Authored Standard',
          description: 'must not mutate canonical zero-drift standard behavior',
          enemyScaleBp: 10800,
          enemyExtraShield: 4,
          floorHostilityStart: 7,
          maxFloors: 5,
        },
        {
          id: 'ashen',
          order: 1,
          name: 'Authored Ashen',
          description: 'non-standard still customizable via content.difficulties',
          enemyScaleBp: 11500,
          enemyExtraShield: 4,
          floorHostilityStart: 6,
          maxFloors: 7,
        },
      ],
    };

    const baselinePack = withPinnedFloor1Encounter(CONTENT_PACK, 'enc_f1_moss_candle');
    const baselineRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: baselinePack,
    });

    for (const rawDiffId of [undefined, '', '   ', 'standard', '  standard  ', 'unknown_diff', '__proto__']) {
      const stdRun = createRun(42, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: standardOverridePack,
        ...(rawDiffId !== undefined ? { difficultyId: rawDiffId } : {}),
      });
      expect('difficultyId' in stdRun).toBe(false);
      expect(stdRun.maxFloors).toBe(6); // DEFAULT_MAX_FLOORS, NOT standardOverridePack's maxFloors: 5
      expect(stdRun.floorHostility).toBe(0);
      expect(stateHash(stdRun)).toBe(stateHash(baselineRun));

      const stdBattle = walkToFirstEncounter(stdRun, standardOverridePack);
      const baseBattle = walkToFirstEncounter(baselineRun, baselinePack);
      expect(stdBattle.battle!.enemies[0]!.powerScaleBp).toBe(
        baseBattle.battle!.enemies[0]!.powerScaleBp,
      );
      expect(stdBattle.battle!.enemies[0]!.shield).toBe(baseBattle.battle!.enemies[0]!.shield);
    }

    // Non-standard difficulty STILL reads content.difficulties customization
    const ashenRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: standardOverridePack,
      difficultyId: 'ashen',
    });
    expect(ashenRun.difficultyId).toBe('ashen');
    expect(ashenRun.maxFloors).toBe(7);
    expect(ashenRun.floorHostility).toBe(6);
  });

  it('[P2] repeated restarts never compound modify_max_hp_bp starting relics on fallback species or CONTENT_PACK species', () => {
    const positiveHpRelic = makeCustomRelic({
      id: 'relic_test_r1_hp_boost',
      effects: [{ hook: 'on_floor_enter', op: { op: 'modify_max_hp_bp', value: 1500 } }],
    });
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, positiveHpRelic],
    };

    // Mixed party: CONTENT_PACK species ('echo_eave') + fallback species ('starter_echo', absent from CONTENT_PACK.species)
    const run0 = createRun(301, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'starter_echo' }],
      content: customPack,
      startingRelicIds: ['relic_test_r1_hp_boost'],
    });
    const expectedEchoMaxHp = run0.party.members[0]!.maxHp;
    const expectedFallbackMaxHp = run0.party.members[1]!.maxHp;
    expect(expectedFallbackMaxHp).toBe(Math.floor((36 * 11500 + 5000) / 10000)); // 41

    // Run 3 consecutive restarts (including descending to Floor 2 before restart #2)
    const r1 = step(run0, { type: 'restart', seed: 302 }, customPack);
    const r1Floor2 = descendOnce(r1, customPack);
    const r2 = step(r1Floor2, { type: 'restart', seed: 303 }, customPack);
    const r3 = step(r2, { type: 'restart', seed: 304 }, customPack);

    for (const restarted of [r1, r2, r3]) {
      expect(restarted.party.members[0]!.maxHp).toBe(expectedEchoMaxHp);
      expect(restarted.party.members[0]!.hp).toBe(expectedEchoMaxHp);
      expect(restarted.party.members[1]!.maxHp).toBe(expectedFallbackMaxHp);
      expect(restarted.party.members[1]!.hp).toBe(expectedFallbackMaxHp);
    }

    // Also verify negative modify_max_hp_bp does not compound downward across 3 restarts on fallback species
    const negRun0 = createRun(401, {
      starterParty: [{ speciesId: 'starter_echo' }],
      content: CONTENT_PACK,
      startingRelicIds: ['relic_scorched_tallies'], // -800 bp -> 36 -> 33
    });
    expect(negRun0.party.members[0]!.maxHp).toBe(33);
    const nr1 = step(negRun0, { type: 'restart', seed: 402 }, CONTENT_PACK);
    const nr2 = step(nr1, { type: 'restart', seed: 403 }, CONTENT_PACK);
    const nr3 = step(nr2, { type: 'restart', seed: 404 }, CONTENT_PACK);
    expect(nr1.party.members[0]!.maxHp).toBe(33);
    expect(nr2.party.members[0]!.maxHp).toBe(33);
    expect(nr3.party.members[0]!.maxHp).toBe(33);
  });

  it('[P2] applyDifficultyToEncounterSlot upper-clamps huge slot.levelScaleBp and extraShield before multiplying so 1e308 never overflows to Infinity', () => {
    const hugeSlotPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'corrode_moss',
          weight: 10,
          tier: 'common',
          enemySlots: [
            {
              speciesId: 'corrode_moss',
              row: 'front',
              levelScaleBp: 1e308,
              extraShield: 1e308,
            },
          ],
        },
      ],
    };

    const run = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: hugeSlotPack,
      difficultyId: 'ashen',
    });
    const anchor = run.dungeon.encounters[0]?.pos ?? run.dungeon.stairsPos;
    const battle = stepIntoEncounterNode(
      run,
      {
        id: 'enc_verify_overflow',
        speciesId: 'corrode_moss',
        pos: anchor,
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 5,
        resolved: false,
      },
      hugeSlotPack,
    );

    const foe = battle.battle!.enemies[0]!;
    expect(Number.isFinite(foe.maxHp)).toBe(true);
    expect(Number.isFinite(foe.atk)).toBe(true);
    expect(Number.isFinite(foe.def)).toBe(true);
    expect(Number.isFinite(foe.shield)).toBe(true);
    expect(foe.powerScaleBp).toBe(50000);
    expect(foe.shield).toBe(100000);
    // stateHash must also succeed (throws on non-finite numbers)
    expect(() => stateHash(battle)).not.toThrow();
  });

  it('[Nit] estimateStructuredSkillDamage keeps ember/corrode stacks synced when detonate_status precedes damage in effects[]', () => {
    const customSkillPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        {
          id: 'test_detonate_then_damage',
          name: 'Detonate Then Strike',
          description: 'test',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 160,
          cost: { type: 'hp_pct', amount: 1000 },
          effects: [
            {
              kind: 'detonate_status',
              statusId: 'ember',
              from: 'self',
              consumeAll: true,
              powerPerStack: 8,
              bonusEffect: 'damage',
            },
            {
              kind: 'damage',
              power: 24,
            },
          ],
        },
      ],
    };

    const pinnedPack = withPinnedFloor1Encounter(customSkillPack, 'enc_f1_moss_candle');
    const baseRun = createRun(42, {
      starterParty: [{ speciesId: 'seal_stele' }],
      content: pinnedPack,
    });
    const baseBattle = walkToFirstEncounter(baseRun, pinnedPack);
    const activePlayer: CreatureInstance = {
      ...baseBattle.party.members[0]!,
      element: 'wood',
      row: 'front',
      hp: 300,
      maxHp: 300,
      shield: 0,
      def: 8,
      spd: 5,
      skillIds: ['seal_bulwark'],
      statuses: [],
    };
    const enemy: CreatureInstance = {
      ...baseBattle.battle!.enemies[0]!,
      uid: 'enemy_det_before_dmg',
      speciesId: 'ember_candle',
      element: 'fire',
      clan: 'ember',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 24,
      def: 10,
      spd: 25,
      charge: 1,
      weakness: 0,
      skillIds: ['test_detonate_then_damage'],
      statuses: [{ id: 'ember', stacks: 4, duration: 3 }],
      powerScaleBp: 10000,
    };

    const intents = buildEnemyIntents(
      [enemy],
      activePlayer,
      1,
      customSkillPack,
      {},
      1,
      [activePlayer],
    );
    expect(intents[0]!.skillId).toBe('test_detonate_then_damage');

    const battleState: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activePlayer] },
      battle: {
        ...baseBattle.battle!,
        turn: 1,
        enemies: [enemy],
        enemyIntents: intents,
        skillCooldowns: {},
      },
    };
    const afterTurn = step(battleState, { type: 'use_skill', skillIndex: 0 }, customSkillPack);
    const actualDamage = afterTurn.lastEvents
      .filter(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.actorUid === enemy.uid &&
          ev.skillId === 'test_detonate_then_damage' &&
          ev.targetUid === activePlayer.uid,
      )
      .reduce((sum, ev) => sum + (ev.type === 'attack_resolved' ? ev.damage + ev.blockedByShield : 0), 0);

    expect(intents[0]!.estimatedDamage).toBe(actualDamage);
  });
});
