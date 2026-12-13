import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type DungeonFloor,
  type Input,
  type Point,
  type RunState,
  type SkillDef,
  type TileKind,
} from '../src/sim/index';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

type CorruptedFloorCase = {
  readonly label: string;
  readonly rawFloor: number;
  readonly expectedSanitizedFloor: number;
};

const CORRUPTED_DESCEND_FLOOR_CASES: readonly CorruptedFloorCase[] = [
  { label: 'NaN', rawFloor: Number.NaN, expectedSanitizedFloor: 1 },
  { label: 'Infinity', rawFloor: Number.POSITIVE_INFINITY, expectedSanitizedFloor: 1 },
  { label: '-Infinity', rawFloor: Number.NEGATIVE_INFINITY, expectedSanitizedFloor: 1 },
  { label: 'zero (0)', rawFloor: 0, expectedSanitizedFloor: 1 },
  { label: 'negative (-5)', rawFloor: -5, expectedSanitizedFloor: 1 },
  { label: 'fractional (2.5)', rawFloor: 2.5, expectedSanitizedFloor: 2 },
];

const CORRUPTED_DEATH_FLOOR_CASES: readonly CorruptedFloorCase[] = [
  { label: 'NaN', rawFloor: Number.NaN, expectedSanitizedFloor: 1 },
  { label: 'Infinity', rawFloor: Number.POSITIVE_INFINITY, expectedSanitizedFloor: 1 },
  { label: '-Infinity', rawFloor: Number.NEGATIVE_INFINITY, expectedSanitizedFloor: 1 },
  { label: 'zero (0)', rawFloor: 0, expectedSanitizedFloor: 1 },
  { label: 'negative (-3)', rawFloor: -3, expectedSanitizedFloor: 1 },
  { label: 'fractional (2.5)', rawFloor: 2.5, expectedSanitizedFloor: 2 },
];

type CorruptedMaxFloorsCase = {
  readonly label: string;
  readonly rawMaxFloors: number;
  readonly expectedForFloor: (safeFloor: number) => number;
};

const CORRUPTED_MAX_FLOORS_CASES: readonly CorruptedMaxFloorsCase[] = [
  { label: 'NaN', rawMaxFloors: Number.NaN, expectedForFloor: (f) => f },
  { label: 'Infinity', rawMaxFloors: Number.POSITIVE_INFINITY, expectedForFloor: (f) => f },
  { label: '-Infinity', rawMaxFloors: Number.NEGATIVE_INFINITY, expectedForFloor: (f) => f },
  { label: 'zero (0)', rawMaxFloors: 0, expectedForFloor: (f) => f },
  { label: 'negative (-5)', rawMaxFloors: -5, expectedForFloor: (f) => f },
  { label: 'sub-1 fractional (0.5)', rawMaxFloors: 0.5, expectedForFloor: (f) => f },
  { label: 'fractional (2.5)', rawMaxFloors: 2.5, expectedForFloor: (f) => Math.max(f, 2) },
];

function assertValidDeterministicHash(
  stateA: RunState,
  stateB?: RunState,
  context = 'state',
): string {
  let hashA = '';
  expect(() => {
    hashA = stateHash(stateA);
  }, `${context}: stateHash must not throw`).not.toThrow();
  expect(hashA, `${context}: stateHash must be 32-char lowercase hex`).toMatch(/^[0-9a-f]{32}$/);
  if (stateB !== undefined) {
    expect(stateHash(stateB), `${context}: repeated step must produce identical hash`).toBe(hashA);
  }
  return hashA;
}

function assertOwnDataProp(obj: object, key: string, context: string): void {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  expect(desc, `${context}: descriptor for "${key}" must exist`).toBeDefined();
  expect(desc !== undefined && 'value' in desc, `${context}: "${key}" must be plain data prop`).toBe(
    true,
  );
  expect(desc?.get, `${context}: "${key}" must not retain getter`).toBeUndefined();
}

function buildStairsRun(options: {
  readonly floor?: number;
  readonly maxFloors?: number;
  readonly dedupeFloorEncounters?: boolean;
  readonly seed?: number;
  readonly maxFloorReached?: number;
} = {}): RunState {
  const base = createRun(options.seed ?? 13701, {
    starterParty: DEFAULT_STARTERS,
    maxFloors: 5,
    dedupeFloorEncounters: options.dedupeFloorEncounters ?? false,
    content: CONTENT_PACK,
  });
  return {
    ...base,
    floor: options.floor ?? base.floor,
    maxFloors: options.maxFloors ?? base.maxFloors,
    dungeon: {
      ...base.dungeon,
      playerPos: base.dungeon.stairsPos,
      stairsUnlocked: true,
    },
    stats: {
      ...base.stats,
      maxFloorReached: options.maxFloorReached ?? base.stats.maxFloorReached,
    },
  };
}

function buildExploreArenaRun(options: {
  readonly floor: number;
  readonly maxFloors?: number;
  readonly withEncounter?: boolean;
  readonly encounterTier?: 'common' | 'elite' | 'boss';
  readonly encounterSpeciesId?: string;
  readonly encounterId?: string;
  readonly enemyChaseEngage?: boolean;
  readonly withPendingEliteTrial?: boolean;
  readonly allPartyFainted?: boolean;
  readonly seed?: number;
}): RunState {
  const base = createRun(options.seed ?? 13702, {
    starterParty: DEFAULT_STARTERS,
    maxFloors: 5,
    eliteTrialMode: options.withPendingEliteTrial === true,
    content: CONTENT_PACK,
  });

  const width = 9;
  const height = 7;
  const total = width * height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  for (let y = 1; y <= 5; y += 1) {
    for (let x = 1; x <= 7; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  const playerPos: Point = options.enemyChaseEngage ? { x: 2, y: 3 } : { x: 3, y: 3 };
  const targetPos: Point = { x: 4, y: 3 };
  tiles[1 * width + 7] = 'stairs_down';

  const encounters =
    options.withEncounter || options.enemyChaseEngage
      ? [
          {
            id: options.encounterId ?? 'enc_r137_arena',
            speciesId: options.encounterSpeciesId ?? 'ember_candle',
            pos: targetPos,
            tier: options.encounterTier ?? ('common' as const),
            aiState: options.enemyChaseEngage ? ('chasing' as const) : ('idle' as const),
            aggroRadius: options.enemyChaseEngage ? 5 : 3,
            resolved: false,
          },
        ]
      : [];

  const eliteTrials = options.withPendingEliteTrial
    ? [
        {
          id: 'trial_r137_audit',
          pos: playerPos,
          kind: 'iron_gauntlet' as const,
          rewardKind: 'rare_relic' as const,
          resolved: false,
        },
      ]
    : [];

  const dungeon: DungeonFloor = {
    width,
    height,
    floorIndex: 1,
    tiles,
    rooms: [{ id: 0, x: 1, y: 1, width: 7, height: 5, center: playerPos, kind: 'spawn' }],
    explored: new Array<boolean>(total).fill(true),
    visible: new Array<boolean>(total).fill(true),
    stairsPos: { x: 7, y: 1 },
    stairsUnlocked: true,
    isBossFloor: options.encounterTier === 'boss',
    playerPos,
    visionRadius: 6,
    encounters,
    shrines: [],
    ...(options.withPendingEliteTrial ? { eliteTrials } : {}),
  };

  return {
    ...base,
    floor: options.floor,
    maxFloors: options.maxFloors ?? base.maxFloors,
    phase: 'explore',
    battle: null,
    dungeon,
    ...(options.withPendingEliteTrial
      ? { eliteTrialMode: true, pendingEliteTrialId: 'trial_r137_audit' }
      : {}),
    party: options.allPartyFainted
      ? {
          ...base.party,
          members: base.party.members.map((m) => ({ ...m, hp: 0, shield: 0 })),
        }
      : base.party,
  };
}

function makeEnemyLethalOnEnterContent(): ContentPack {
  const lethalEnemyOnEnterSkill: SkillDef = {
    id: 'test_r137_enemy_wipe_on_enter',
    name: 'Test R137 Enemy On-Enter Wipe',
    description: 'Lethal enemy on_enter damage skill to trigger enterBattle on-enter defeat',
    element: 'fire',
    clan: 'ember',
    trigger: 'on_enter',
    target: 'enemy_all',
    effect: 'damage',
    power: 9999,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 9999 }],
  };

  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, lethalEnemyOnEnterSkill],
    species: CONTENT_PACK.species.map((sp) =>
      sp.id === 'ember_candle'
        ? { ...sp, skillIds: ['test_r137_enemy_wipe_on_enter', ...sp.skillIds] }
        : sp,
    ),
  };
}

function makeBossOnEnterVictoryContent(): ContentPack {
  const playerLethalOnEnterSkill: SkillDef = {
    id: 'test_r137_player_boss_nuke_on_enter',
    name: 'Test R137 Player Boss Nuke On Enter',
    description: 'High-power player on_enter damage skill to clear boss phases on enter',
    element: 'fire',
    clan: 'ember',
    trigger: 'on_enter',
    target: 'enemy_all',
    effect: 'damage',
    power: 9999,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 9999 }],
  };
  const bossLeadKoOnEnterSkill: SkillDef = {
    id: 'test_r137_boss_ko_lead_on_enter',
    name: 'Test R137 Boss KO Lead On Enter',
    description: 'KOs fragile player lead on enter so replacement promotes and triggers phase 2 kill',
    element: 'water',
    clan: 'corrode',
    trigger: 'on_enter',
    target: 'enemy_active',
    effect: 'damage',
    power: 9999,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 9999 }],
  };

  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, playerLethalOnEnterSkill, bossLeadKoOnEnterSkill],
    species: CONTENT_PACK.species.map((sp) =>
      sp.id === 'corrode_abyss'
        ? { ...sp, skillIds: ['test_r137_boss_ko_lead_on_enter', ...sp.skillIds] }
        : sp,
    ),
  };
}

describe('[R137-1][P2] handleDescend floor/nextFloor & explore/on-enter deathFloor sanitization', () => {
  it('keeps simApi public exports strictly [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('preserves normal Floor 1 -> 2 -> 3 -> 4 -> 5 -> victory progression across descend and interact', () => {
    const inputs: readonly Input[] = [
      { type: 'descend' },
      { type: 'interact' },
      { type: 'descend' },
      { type: 'interact' },
      { type: 'descend' },
    ];
    let current = createRun(13710, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(current.floor).toBe(1);
    expect(current.stats.maxFloorReached).toBe(1);

    for (let idx = 0; idx < 4; idx += 1) {
      const expectedFloor = idx + 2;
      const ready: RunState = {
        ...current,
        dungeon: {
          ...current.dungeon,
          playerPos: current.dungeon.stairsPos,
          stairsUnlocked: true,
        },
      };
      const input = inputs[idx]!;
      const nextA = step(ready, input, CONTENT_PACK);
      const nextB = step(ready, input, CONTENT_PACK);
      expect(nextA.phase).toBe('explore');
      expect(nextA.floor).toBe(expectedFloor);
      expect(nextA.dungeon.floorIndex).toBe(expectedFloor);
      expect(nextA.stats.maxFloorReached).toBe(expectedFloor);
      const descendEv = nextA.lastEvents.find((e) => e.type === 'floor_descended');
      expect(descendEv).toEqual({
        type: 'floor_descended',
        floor: expectedFloor,
        isBossFloor: expectedFloor === 3 || expectedFloor === 5,
      });
      assertValidDeterministicHash(nextA, nextB, `normal floor -> ${String(expectedFloor)}`);
      current = nextA;
    }

    const readyVictory: RunState = {
      ...current,
      dungeon: {
        ...current.dungeon,
        playerPos: current.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    };
    const victoryA = step(readyVictory, inputs[4]!, CONTENT_PACK);
    const victoryB = step(readyVictory, inputs[4]!, CONTENT_PACK);
    expect(victoryA.phase).toBe('victory');
    expect(victoryA.floor).toBe(5);
    expect(victoryA.maxFloors).toBe(5);
    expect(victoryA.stats.maxFloorReached).toBe(5);
    expect(victoryA.lastEvents).toEqual([
      { type: 'phase_changed', from: 'explore', to: 'victory' },
    ]);
    assertValidDeterministicHash(victoryA, victoryB, 'normal floor 5 -> victory');
  });

  const stairsInputs: readonly Input[] = [{ type: 'descend' }, { type: 'interact' }];

  for (const input of stairsInputs) {
    it(`sanitizes corrupted state.floor (NaN/±Infinity/0/-5/2.5) on ${input.type} with unlocked stairs`, () => {
      for (const dedupeFloorEncounters of [false, true]) {
        for (const c of CORRUPTED_DESCEND_FLOOR_CASES) {
          const state = buildStairsRun({
            floor: c.rawFloor,
            maxFloors: 5,
            dedupeFloorEncounters,
            maxFloorReached: 1,
          });
          const nextA = step(state, input, CONTENT_PACK);
          const nextB = step(state, input, CONTENT_PACK);
          const expectedNextFloor = c.expectedSanitizedFloor + 1;
          const ctx = `${input.type} dedupe=${String(dedupeFloorEncounters)} floor=${c.label}`;

          expect(nextA.phase, ctx).toBe('explore');
          expect(Number.isSafeInteger(nextA.floor), `${ctx}: floor must be safe int`).toBe(true);
          expect(nextA.floor, `${ctx}: floor >= 1`).toBeGreaterThanOrEqual(1);
          expect(nextA.floor, `${ctx}: floor exact`).toBe(expectedNextFloor);
          expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
          expect(
            Number.isSafeInteger(nextA.stats.maxFloorReached),
            `${ctx}: maxFloorReached must be safe int`,
          ).toBe(true);
          expect(
            nextA.floor <= nextA.stats.maxFloorReached,
            `${ctx}: floor <= maxFloorReached`,
          ).toBe(true);
          expect(nextA.dungeon.floorIndex, `${ctx}: dungeon.floorIndex`).toBe(expectedNextFloor);

          const descendEv = nextA.lastEvents.find((e) => e.type === 'floor_descended');
          expect(descendEv, `${ctx}: floor_descended event`).toBeDefined();
          if (descendEv !== undefined && descendEv.type === 'floor_descended') {
            expect(descendEv.floor, `${ctx}: floor_descended.floor`).toBe(nextA.floor);
          }

          assertValidDeterministicHash(nextA, nextB, ctx);
        }
      }
    });

    it(`clamps MAX_SAFE_INTEGER / corrupted maxFloors / floor > maxFloors on ${input.type} preserving floor <= maxFloorReached <= maxFloors`, () => {
      const corruptedMaxFloorsCases: readonly { readonly label: string; readonly maxFloors: number }[] =
        [
          { label: 'Infinity', maxFloors: Number.POSITIVE_INFINITY },
          { label: '-Infinity', maxFloors: Number.NEGATIVE_INFINITY },
          { label: 'NaN', maxFloors: Number.NaN },
          { label: 'zero (0)', maxFloors: 0 },
          { label: 'MAX_SAFE_INTEGER + 10', maxFloors: Number.MAX_SAFE_INTEGER + 10 },
        ];

      for (const mc of corruptedMaxFloorsCases) {
        const state = buildStairsRun({
          floor: Number.MAX_SAFE_INTEGER,
          maxFloors: mc.maxFloors,
          maxFloorReached: 1,
        });
        const nextA = step(state, input, CONTENT_PACK);
        const nextB = step(state, input, CONTENT_PACK);
        const ctx = `${input.type} floor=MAX_SAFE_INTEGER maxFloors=${mc.label}`;

        expect(nextA.phase, ctx).toBe('victory');
        expect(Number.isSafeInteger(nextA.floor), `${ctx}: floor safe int`).toBe(true);
        expect(nextA.floor, `${ctx}: floor >= 1`).toBeGreaterThanOrEqual(1);
        expect(nextA.floor, `${ctx}: floor exact`).toBe(Number.MAX_SAFE_INTEGER);
        expect(Number.isSafeInteger(nextA.maxFloors), `${ctx}: maxFloors safe int`).toBe(true);
        expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
        expect(
          Number.isSafeInteger(nextA.stats.maxFloorReached),
          `${ctx}: maxFloorReached safe int`,
        ).toBe(true);
        expect(
          nextA.floor <= nextA.stats.maxFloorReached,
          `${ctx}: floor <= maxFloorReached`,
        ).toBe(true);
        expect(
          nextA.stats.maxFloorReached <= nextA.maxFloors,
          `${ctx}: maxFloorReached <= maxFloors`,
        ).toBe(true);
        expect(nextA.lastEvents, ctx).toEqual([
          { type: 'phase_changed', from: 'explore', to: 'victory' },
        ]);

        assertValidDeterministicHash(nextA, nextB, ctx);
      }

      // Adjacent boundary: MAX_SAFE_INTEGER - 1 -> MAX_SAFE_INTEGER descends cleanly as a safe int.
      const penultState = buildStairsRun({
        floor: Number.MAX_SAFE_INTEGER - 1,
        maxFloors: Number.MAX_SAFE_INTEGER,
        maxFloorReached: Number.MAX_SAFE_INTEGER - 1,
      });
      const penultNextA = step(penultState, input, CONTENT_PACK);
      const penultNextB = step(penultState, input, CONTENT_PACK);
      expect(penultNextA.phase).toBe('explore');
      expect(Number.isSafeInteger(penultNextA.floor)).toBe(true);
      expect(penultNextA.floor).toBe(Number.MAX_SAFE_INTEGER);
      expect(penultNextA.floor <= penultNextA.stats.maxFloorReached).toBe(true);
      const penultEv = penultNextA.lastEvents.find((e) => e.type === 'floor_descended');
      expect(penultEv).toBeDefined();
      if (penultEv !== undefined && penultEv.type === 'floor_descended') {
        expect(penultEv.floor).toBe(Number.MAX_SAFE_INTEGER);
      }
      assertValidDeterministicHash(penultNextA, penultNextB, `${input.type} MAX_SAFE_INTEGER - 1`);

      // [P2-4] Corrupted maxFloors (NaN/±Infinity/0/-3/0.5), fractional victory floor (5.5 vs 5),
      // and floor > maxFloors (8 vs 5, including oversized maxFloorReached) must satisfy
      // 1 <= floor <= maxFloorReached <= maxFloors.
      const victorySanitizeCases: readonly {
        readonly label: string;
        readonly floor: number;
        readonly maxFloors: number;
        readonly maxFloorReached: number;
        readonly expectedFloor: number;
        readonly expectedMaxFloors: number;
      }[] = [
        {
          label: 'floor=5.5 maxFloors=5',
          floor: 5.5,
          maxFloors: 5,
          maxFloorReached: 1,
          expectedFloor: 5,
          expectedMaxFloors: 5,
        },
        {
          label: 'floor=8 maxFloors=5 (floor > maxFloors)',
          floor: 8,
          maxFloors: 5,
          maxFloorReached: 10,
          expectedFloor: 5,
          expectedMaxFloors: 5,
        },
        {
          label: 'floor=2 maxFloors=NaN',
          floor: 2,
          maxFloors: Number.NaN,
          maxFloorReached: 1,
          expectedFloor: 2,
          expectedMaxFloors: 2,
        },
        {
          label: 'floor=2 maxFloors=Infinity',
          floor: 2,
          maxFloors: Number.POSITIVE_INFINITY,
          maxFloorReached: 1,
          expectedFloor: 2,
          expectedMaxFloors: 2,
        },
        {
          label: 'floor=2 maxFloors=-Infinity',
          floor: 2,
          maxFloors: Number.NEGATIVE_INFINITY,
          maxFloorReached: 1,
          expectedFloor: 2,
          expectedMaxFloors: 2,
        },
        {
          label: 'floor=2 maxFloors=0',
          floor: 2,
          maxFloors: 0,
          maxFloorReached: 1,
          expectedFloor: 2,
          expectedMaxFloors: 2,
        },
        {
          label: 'floor=2 maxFloors=-3',
          floor: 2,
          maxFloors: -3,
          maxFloorReached: 1,
          expectedFloor: 2,
          expectedMaxFloors: 2,
        },
        {
          label: 'floor=2 maxFloors=0.5',
          floor: 2,
          maxFloors: 0.5,
          maxFloorReached: 1,
          expectedFloor: 2,
          expectedMaxFloors: 2,
        },
      ];
      for (const vc of victorySanitizeCases) {
        const vState = buildStairsRun({
          floor: vc.floor,
          maxFloors: vc.maxFloors,
          maxFloorReached: vc.maxFloorReached,
        });
        const vNextA = step(vState, input, CONTENT_PACK);
        const vNextB = step(vState, input, CONTENT_PACK);
        const vCtx = `${input.type} ${vc.label}`;
        expect(vNextA.phase, vCtx).toBe('victory');
        expect(Number.isSafeInteger(vNextA.floor), `${vCtx}: floor safe int`).toBe(true);
        expect(vNextA.floor, `${vCtx}: floor exact`).toBe(vc.expectedFloor);
        expect(Number.isSafeInteger(vNextA.maxFloors), `${vCtx}: maxFloors safe int`).toBe(true);
        expect(vNextA.maxFloors, `${vCtx}: maxFloors exact`).toBe(vc.expectedMaxFloors);
        expect(vNextA.floor <= vNextA.maxFloors, `${vCtx}: floor <= maxFloors`).toBe(true);
        expect(
          vNextA.floor <= vNextA.stats.maxFloorReached,
          `${vCtx}: floor <= maxFloorReached`,
        ).toBe(true);
        expect(
          vNextA.stats.maxFloorReached <= vNextA.maxFloors,
          `${vCtx}: maxFloorReached <= maxFloors`,
        ).toBe(true);
        assertValidDeterministicHash(vNextA, vNextB, vCtx);
      }
    });
  }

  it('sanitizes deathFloor, floor, and maxFloors in transitionExploreToPartyDefeated across wait and move', () => {
    const exploreInputs: readonly Input[] = [{ type: 'wait' }, { type: 'move', dir: 'right' }];

    for (const input of exploreInputs) {
      // Valid baseline
      const normalState = buildExploreArenaRun({ floor: 3, maxFloors: 5, allPartyFainted: true });
      const normalNext = step(normalState, input, CONTENT_PACK);
      expect(normalNext.phase).toBe('gameover');
      expect(normalNext.stats.deathFloor).toBe(3);
      expect(normalNext.maxFloors).toBe(5);
      expect(normalNext.stats.deathCause).toBe('party_defeated');
      assertValidDeterministicHash(normalNext, step(normalState, input, CONTENT_PACK));

      // Corrupted state.floor cases
      for (const c of CORRUPTED_DEATH_FLOOR_CASES) {
        const corrupted = buildExploreArenaRun({ floor: c.rawFloor, allPartyFainted: true });
        const nextA = step(corrupted, input, CONTENT_PACK);
        const nextB = step(corrupted, input, CONTENT_PACK);
        const ctx = `party_defeated(${input.type}) floor=${c.label}`;

        expect(nextA.phase, ctx).toBe('gameover');
        expect(nextA.stats.deathCause, ctx).toBe('party_defeated');
        expect(
          Number.isSafeInteger(nextA.stats.deathFloor),
          `${ctx}: deathFloor must be safe int`,
        ).toBe(true);
        expect(nextA.stats.deathFloor, `${ctx}: deathFloor >= 1`).toBeGreaterThanOrEqual(1);
        expect(nextA.stats.deathFloor, `${ctx}: deathFloor exact`).toBe(c.expectedSanitizedFloor);
        expect(Number.isSafeInteger(nextA.floor), `${ctx}: floor must be safe int`).toBe(true);
        expect(nextA.floor, `${ctx}: floor matches deathFloor`).toBe(c.expectedSanitizedFloor);
        expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
        assertValidDeterministicHash(nextA, nextB, ctx);
      }

      // [P2-1] Corrupted state.maxFloors cases
      for (const mc of CORRUPTED_MAX_FLOORS_CASES) {
        const corrupted = buildExploreArenaRun({
          floor: 3,
          maxFloors: mc.rawMaxFloors,
          allPartyFainted: true,
        });
        const nextA = step(corrupted, input, CONTENT_PACK);
        const nextB = step(corrupted, input, CONTENT_PACK);
        const ctx = `party_defeated(${input.type}) maxFloors=${mc.label}`;

        expect(nextA.phase, ctx).toBe('gameover');
        expect(Number.isSafeInteger(nextA.maxFloors), `${ctx}: maxFloors safe int`).toBe(true);
        expect(nextA.maxFloors, `${ctx}: maxFloors exact`).toBe(mc.expectedForFloor(3));
        expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
        expect(nextA.stats.deathFloor, `${ctx}: deathFloor`).toBe(3);
        assertValidDeterministicHash(nextA, nextB, ctx);
      }
    }
  });

  it('sanitizes deathFloor, floor, and maxFloors on enterBattle on-enter wipe across corrupted floor and maxFloors', () => {
    const lethalContent = makeEnemyLethalOnEnterContent();

    const triggerEnterWipe = (rawFloor: number, rawMaxFloors = 5): RunState => {
      const base = buildExploreArenaRun({
        floor: rawFloor,
        maxFloors: rawMaxFloors,
        withEncounter: true,
      });
      const fragileParty: RunState = {
        ...base,
        party: {
          ...base.party,
          members: base.party.members.map((m) => ({ ...m, hp: 1, shield: 0 })),
        },
      };
      return step(fragileParty, { type: 'move', dir: 'right' }, lethalContent);
    };

    // Normal baseline
    const normalWipe = triggerEnterWipe(3, 5);
    expect(normalWipe.phase).toBe('gameover');
    expect(normalWipe.battle).toBeNull();
    expect(normalWipe.stats.deathFloor).toBe(3);
    expect(normalWipe.maxFloors).toBe(5);
    expect(normalWipe.stats.deathCause).toBe('ember_candle');
    expect(normalWipe.lastEvents).toContainEqual({
      type: 'phase_changed',
      from: 'battle',
      to: 'gameover',
    });
    assertValidDeterministicHash(normalWipe, triggerEnterWipe(3, 5), 'enterBattle wipe normal');

    // Corrupted state.floor cases
    for (const c of CORRUPTED_DEATH_FLOOR_CASES) {
      const nextA = triggerEnterWipe(c.rawFloor, 5);
      const nextB = triggerEnterWipe(c.rawFloor, 5);
      const ctx = `enterBattle on-enter wipe floor=${c.label}`;

      expect(nextA.phase, ctx).toBe('gameover');
      expect(nextA.battle, ctx).toBeNull();
      expect(nextA.stats.deathCause, ctx).toBe('ember_candle');
      expect(
        Number.isSafeInteger(nextA.stats.deathFloor),
        `${ctx}: deathFloor must be safe int`,
      ).toBe(true);
      expect(nextA.stats.deathFloor, `${ctx}: deathFloor >= 1`).toBeGreaterThanOrEqual(1);
      expect(nextA.stats.deathFloor, `${ctx}: deathFloor exact`).toBe(c.expectedSanitizedFloor);
      expect(Number.isSafeInteger(nextA.floor), `${ctx}: floor must be safe int`).toBe(true);
      expect(nextA.floor, `${ctx}: floor matches deathFloor`).toBe(c.expectedSanitizedFloor);
      expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
      assertValidDeterministicHash(nextA, nextB, ctx);
    }

    // [P2-1] Corrupted state.maxFloors cases
    for (const mc of CORRUPTED_MAX_FLOORS_CASES) {
      const nextA = triggerEnterWipe(3, mc.rawMaxFloors);
      const nextB = triggerEnterWipe(3, mc.rawMaxFloors);
      const ctx = `enterBattle on-enter wipe maxFloors=${mc.label}`;

      expect(nextA.phase, ctx).toBe('gameover');
      expect(Number.isSafeInteger(nextA.maxFloors), `${ctx}: maxFloors safe int`).toBe(true);
      expect(nextA.maxFloors, `${ctx}: maxFloors exact`).toBe(mc.expectedForFloor(3));
      expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
      assertValidDeterministicHash(nextA, nextB, ctx);
    }
  });

  it('[P2-1] sanitizes floor, maxFloors, and boss_appeared.floor on normal enterBattle and on-enter boss victory', () => {
    // 1) Normal boss battle entry with corrupted floor & maxFloors
    for (const c of CORRUPTED_DEATH_FLOOR_CASES) {
      for (const mc of CORRUPTED_MAX_FLOORS_CASES) {
        const state = buildExploreArenaRun({
          floor: c.rawFloor,
          maxFloors: mc.rawMaxFloors,
          withEncounter: true,
          encounterTier: 'boss',
          encounterId: 'enc_f3_boss_abyss',
          encounterSpeciesId: 'corrode_abyss',
        });
        const nextA = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
        const nextB = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
        const ctx = `normal boss enterBattle floor=${c.label} maxFloors=${mc.label}`;

        expect(nextA.phase, ctx).toBe('battle');
        expect(Number.isSafeInteger(nextA.floor), `${ctx}: floor safe int`).toBe(true);
        expect(nextA.floor, `${ctx}: floor exact`).toBe(c.expectedSanitizedFloor);
        expect(Number.isSafeInteger(nextA.maxFloors), `${ctx}: maxFloors safe int`).toBe(true);
        expect(nextA.maxFloors, `${ctx}: maxFloors exact`).toBe(
          mc.expectedForFloor(c.expectedSanitizedFloor),
        );
        expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
        const bossEv = nextA.lastEvents.find((e) => e.type === 'boss_appeared');
        expect(bossEv, `${ctx}: boss_appeared event`).toBeDefined();
        if (bossEv !== undefined && bossEv.type === 'boss_appeared') {
          expect(bossEv.floor, `${ctx}: boss_appeared.floor`).toBe(nextA.floor);
        }
        assertValidDeterministicHash(nextA, nextB, ctx);
      }
    }

    // 2) On-enter boss victory (exercises resolveBossVictoryRewards with sanitized floor & maxFloors)
    const bossWinContent = makeBossOnEnterVictoryContent();
    const runBossOnEnterVictory = (rawFloor: number, rawMaxFloors: number): RunState => {
      const base = buildExploreArenaRun({
        floor: rawFloor,
        maxFloors: rawMaxFloors,
        withEncounter: true,
        encounterTier: 'boss',
        encounterId: 'enc_f3_boss_abyss',
        encounterSpeciesId: 'corrode_abyss',
      });
      const armed: RunState = {
        ...base,
        party: {
          ...base.party,
          members: base.party.members.map((m, idx) =>
            idx === 0
              ? {
                  ...m,
                  hp: 1,
                  shield: 0,
                  skillIds: ['test_r137_player_boss_nuke_on_enter', ...m.skillIds],
                }
              : {
                  ...m,
                  hp: m.maxHp,
                  skillIds: ['test_r137_player_boss_nuke_on_enter', ...m.skillIds],
                },
          ),
        },
      };
      return step(armed, { type: 'move', dir: 'right' }, bossWinContent);
    };

    // Normal Floor 3 of 5: mid-run boss grants bonus trophy relic
    const normalBossWin = runBossOnEnterVictory(3, 5);
    expect(normalBossWin.phase).toBe('explore');
    expect(normalBossWin.battle).toBeNull();
    expect(normalBossWin.floor).toBe(3);
    expect(normalBossWin.maxFloors).toBe(5);
    expect(normalBossWin.relics.length).toBeGreaterThan(0);
    assertValidDeterministicHash(normalBossWin, runBossOnEnterVictory(3, 5), 'boss on-enter win F3/5');

    // Corrupted maxFloors on Floor 3: fails closed (safeMaxFloors = 3, no spurious mid-run trophy, valid hash)
    for (const mc of CORRUPTED_MAX_FLOORS_CASES) {
      const nextA = runBossOnEnterVictory(3, mc.rawMaxFloors);
      const nextB = runBossOnEnterVictory(3, mc.rawMaxFloors);
      const ctx = `boss on-enter win floor=3 maxFloors=${mc.label}`;

      expect(nextA.phase, ctx).toBe('explore');
      expect(nextA.battle, ctx).toBeNull();
      expect(nextA.floor, ctx).toBe(3);
      expect(Number.isSafeInteger(nextA.maxFloors), `${ctx}: maxFloors safe int`).toBe(true);
      expect(nextA.maxFloors, `${ctx}: maxFloors exact`).toBe(mc.expectedForFloor(3));
      expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
      expect(nextA.relics.length, `${ctx}: no spurious mid-run trophy on corrupted maxFloors`).toBe(
        0,
      );
      assertValidDeterministicHash(nextA, nextB, ctx);
    }
  });

  it('[P2-2] sanitizes moved priorEvent.floor on enemy-initiated move -> enterBattle so lastEvents[0].floor === next.floor', () => {
    for (const rawMaxFloors of [5, Number.POSITIVE_INFINITY]) {
      for (const c of CORRUPTED_DESCEND_FLOOR_CASES) {
        const state = buildExploreArenaRun({
          floor: c.rawFloor,
          maxFloors: rawMaxFloors,
          enemyChaseEngage: true,
        });
        const nextA = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
        const nextB = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
        const ctx = `enemy-initiated move -> enterBattle floor=${c.label} maxFloors=${String(rawMaxFloors)}`;

        expect(nextA.phase, ctx).toBe('battle');
        const firstEv = nextA.lastEvents[0];
        expect(firstEv?.type, `${ctx}: lastEvents[0] must be moved`).toBe('moved');
        if (firstEv !== undefined && firstEv.type === 'moved') {
          expect(Number.isSafeInteger(firstEv.floor), `${ctx}: moved.floor safe int`).toBe(true);
          expect(firstEv.floor, `${ctx}: moved.floor === next.floor`).toBe(nextA.floor);
        }
        expect(nextA.floor, `${ctx}: next.floor`).toBe(c.expectedSanitizedFloor);
        const expectedMax = Number.isFinite(rawMaxFloors) ? rawMaxFloors : c.expectedSanitizedFloor;
        expect(nextA.maxFloors, `${ctx}: next.maxFloors`).toBe(expectedMax);
        expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
        const encEv = nextA.lastEvents.find((e) => e.type === 'encounter_triggered');
        expect(
          encEv !== undefined && encEv.type === 'encounter_triggered' && encEv.initiatedBy === 'enemy',
          `${ctx}: must be enemy-initiated battle`,
        ).toBe(true);
        assertValidDeterministicHash(nextA, nextB, ctx);
      }
    }
  });

  it('[P2-3] sanitizes floor & maxFloors once in handleChooseEliteTrial before resolveEliteTrialEnemyPair and enterBattle', () => {
    for (const c of CORRUPTED_DESCEND_FLOOR_CASES) {
      for (const mc of [
        { label: 'NaN', rawMaxFloors: Number.NaN },
        { label: '-Infinity', rawMaxFloors: Number.NEGATIVE_INFINITY },
        { label: '0', rawMaxFloors: 0 },
        { label: '5', rawMaxFloors: 5 },
      ]) {
        const state = buildExploreArenaRun({
          floor: c.rawFloor,
          maxFloors: mc.rawMaxFloors,
          withPendingEliteTrial: true,
        });
        const nextA = step(state, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
        const nextB = step(state, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
        const ctx = `choose_elite_trial floor=${c.label} maxFloors=${mc.label}`;

        expect(nextA.phase, ctx).toBe('battle');
        expect(Number.isSafeInteger(nextA.floor), `${ctx}: floor safe int`).toBe(true);
        expect(nextA.floor, `${ctx}: floor exact`).toBe(c.expectedSanitizedFloor);
        expect(Number.isSafeInteger(nextA.maxFloors), `${ctx}: maxFloors safe int`).toBe(true);
        expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
        expect(nextA.battle?.enemies[0]?.level, `${ctx}: enemy level sanitized`).toBe(
          c.expectedSanitizedFloor,
        );
        assertValidDeterministicHash(nextA, nextB, ctx);
      }
    }

    // Preserve floor > maxFloors scaling (e.g. floor: 7, maxFloors: 5 -> floor: 7, maxFloors: 7)
    const highFloorTrial = buildExploreArenaRun({
      floor: 7,
      maxFloors: 5,
      withPendingEliteTrial: true,
    });
    const highLaunched = step(
      highFloorTrial,
      { type: 'choose_elite_trial', choice: 'accept' },
      CONTENT_PACK,
    );
    expect(highLaunched.phase).toBe('battle');
    expect(highLaunched.floor).toBe(7);
    expect(highLaunched.maxFloors).toBe(7);
    expect(highLaunched.battle?.enemies[0]?.level).toBe(7);
    assertValidDeterministicHash(highLaunched);
  });

  it('[P2-4][P2-5] neutralizes own-enumerable TOCTOU getters on state.floor, state.maxFloors, and state.stats.maxFloorReached', () => {
    // 1) TOCTOU getter on state.stats.maxFloorReached during handleDescend victory (returns 5, 5, then NaN)
    let mfrReads = 0;
    const victoryWithMfrGetter = buildStairsRun({ floor: 5, maxFloors: 5, maxFloorReached: 5 });
    const getterStats = { ...victoryWithMfrGetter.stats };
    Object.defineProperty(getterStats, 'maxFloorReached', {
      enumerable: true,
      configurable: true,
      get() {
        mfrReads += 1;
        return mfrReads <= 2 ? 5 : Number.NaN;
      },
    });
    const stateMfrGetter: RunState = { ...victoryWithMfrGetter, stats: getterStats };
    const winA = step(stateMfrGetter, { type: 'descend' }, CONTENT_PACK);
    const winB = step(stateMfrGetter, { type: 'descend' }, CONTENT_PACK);
    expect(winA.phase).toBe('victory');
    expect(winA.stats.maxFloorReached).toBe(5);
    assertOwnDataProp(winA.stats, 'maxFloorReached', 'victory maxFloorReached getter');
    assertValidDeterministicHash(winA, winB, 'victory maxFloorReached TOCTOU getter');

    // 2) TOCTOU flipping getters on state.floor & state.maxFloors across descend, move->enterBattle,
    // choose_elite_trial, and transitionExploreToPartyDefeated
    const attachFlippingFloorAndMaxGetters = (base: RunState): RunState => {
      const cloned: RunState = { ...base };
      let floorReads = 0;
      let maxReads = 0;
      Object.defineProperty(cloned, 'floor', {
        enumerable: true,
        configurable: true,
        get() {
          floorReads += 1;
          return floorReads === 1 ? 2 : Number.NaN;
        },
      });
      Object.defineProperty(cloned, 'maxFloors', {
        enumerable: true,
        configurable: true,
        get() {
          maxReads += 1;
          return maxReads === 1 ? 5 : Number.POSITIVE_INFINITY;
        },
      });
      return cloned;
    };

    // 2a) handleDescend
    const descendGetterState = attachFlippingFloorAndMaxGetters(buildStairsRun({ floor: 2, maxFloors: 5 }));
    const descA = step(descendGetterState, { type: 'descend' }, CONTENT_PACK);
    const descB = step(descendGetterState, { type: 'descend' }, CONTENT_PACK);
    expect(Number.isSafeInteger(descA.floor) && descA.floor >= 1).toBe(true);
    expect(Number.isSafeInteger(descA.maxFloors) && descA.floor <= descA.maxFloors).toBe(true);
    assertOwnDataProp(descA, 'floor', 'descend floor getter');
    assertOwnDataProp(descA, 'maxFloors', 'descend maxFloors getter');
    assertValidDeterministicHash(descA, descB, 'descend floor/maxFloors TOCTOU getters');

    // 2b) enemy-initiated move -> enterBattle
    const moveBattleGetterState = attachFlippingFloorAndMaxGetters(
      buildExploreArenaRun({ floor: 2, maxFloors: 5, enemyChaseEngage: true }),
    );
    const mvA = step(moveBattleGetterState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const mvB = step(moveBattleGetterState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(mvA.phase).toBe('battle');
    expect(Number.isSafeInteger(mvA.floor) && mvA.floor >= 1).toBe(true);
    expect(Number.isSafeInteger(mvA.maxFloors) && mvA.floor <= mvA.maxFloors).toBe(true);
    assertOwnDataProp(mvA, 'floor', 'move->enterBattle floor getter');
    assertOwnDataProp(mvA, 'maxFloors', 'move->enterBattle maxFloors getter');
    expect(mvA.lastEvents[0]?.type).toBe('moved');
    if (mvA.lastEvents[0]?.type === 'moved') {
      expect(mvA.lastEvents[0].floor).toBe(mvA.floor);
    }
    assertValidDeterministicHash(mvA, mvB, 'move->enterBattle TOCTOU getters');

    // 2c) choose_elite_trial -> enterBattle
    const trialGetterState = attachFlippingFloorAndMaxGetters(
      buildExploreArenaRun({ floor: 2, maxFloors: 5, withPendingEliteTrial: true }),
    );
    const trA = step(trialGetterState, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
    const trB = step(trialGetterState, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
    expect(trA.phase).toBe('battle');
    expect(Number.isSafeInteger(trA.floor) && trA.floor >= 1).toBe(true);
    expect(Number.isSafeInteger(trA.maxFloors) && trA.floor <= trA.maxFloors).toBe(true);
    assertOwnDataProp(trA, 'floor', 'choose_elite_trial floor getter');
    assertOwnDataProp(trA, 'maxFloors', 'choose_elite_trial maxFloors getter');
    assertValidDeterministicHash(trA, trB, 'choose_elite_trial TOCTOU getters');

    // 2d) transitionExploreToPartyDefeated
    const defeatGetterState = attachFlippingFloorAndMaxGetters(
      buildExploreArenaRun({ floor: 2, maxFloors: 5, allPartyFainted: true }),
    );
    const dfA = step(defeatGetterState, { type: 'wait' }, CONTENT_PACK);
    const dfB = step(defeatGetterState, { type: 'wait' }, CONTENT_PACK);
    expect(dfA.phase).toBe('gameover');
    expect(Number.isSafeInteger(dfA.floor) && dfA.floor >= 1).toBe(true);
    expect(Number.isSafeInteger(dfA.maxFloors) && dfA.floor <= dfA.maxFloors).toBe(true);
    expect(dfA.stats.deathFloor).toBe(dfA.floor);
    assertOwnDataProp(dfA, 'floor', 'party_defeated floor getter');
    assertOwnDataProp(dfA, 'maxFloors', 'party_defeated maxFloors getter');
    assertValidDeterministicHash(dfA, dfB, 'party_defeated TOCTOU getters');
  });
});
