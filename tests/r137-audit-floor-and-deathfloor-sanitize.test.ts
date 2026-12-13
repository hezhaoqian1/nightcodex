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
  { label: 'negative (-5)', rawFloor: -5, expectedSanitizedFloor: 1 },
  { label: 'fractional (2.5)', rawFloor: 2.5, expectedSanitizedFloor: 2 },
];

const CORRUPTED_DEATH_FLOOR_CASES: readonly CorruptedFloorCase[] = [
  { label: 'NaN', rawFloor: Number.NaN, expectedSanitizedFloor: 1 },
  { label: 'Infinity', rawFloor: Number.POSITIVE_INFINITY, expectedSanitizedFloor: 1 },
  { label: 'negative (-3)', rawFloor: -3, expectedSanitizedFloor: 1 },
  { label: 'fractional (2.5)', rawFloor: 2.5, expectedSanitizedFloor: 2 },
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
  readonly withEncounter?: boolean;
  readonly allPartyFainted?: boolean;
  readonly seed?: number;
}): RunState {
  const base = createRun(options.seed ?? 13702, {
    starterParty: DEFAULT_STARTERS,
    maxFloors: 5,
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
  const playerPos: Point = { x: 3, y: 3 };
  const targetPos: Point = { x: 4, y: 3 };
  tiles[1 * width + 7] = 'stairs_down';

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
    isBossFloor: false,
    playerPos,
    visionRadius: 6,
    encounters: options.withEncounter
      ? [
          {
            id: 'enc_r137_wipe',
            speciesId: 'ember_candle',
            pos: targetPos,
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
        ]
      : [],
    shrines: [],
  };

  return {
    ...base,
    floor: options.floor,
    phase: 'explore',
    battle: null,
    dungeon,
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
    it(`sanitizes corrupted state.floor (NaN/Infinity/-5/2.5) on ${input.type} with unlocked stairs`, () => {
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

    it(`clamps MAX_SAFE_INTEGER floor with corrupted maxFloors (Infinity/NaN/unsafe) on ${input.type} without overflow or hash crash`, () => {
      const corruptedMaxFloorsCases: readonly { readonly label: string; readonly maxFloors: number }[] =
        [
          { label: 'Infinity', maxFloors: Number.POSITIVE_INFINITY },
          { label: 'NaN', maxFloors: Number.NaN },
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
        expect(
          Number.isSafeInteger(nextA.stats.maxFloorReached),
          `${ctx}: maxFloorReached safe int`,
        ).toBe(true);
        expect(
          nextA.floor <= nextA.stats.maxFloorReached,
          `${ctx}: floor <= maxFloorReached`,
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

      // Corrupted maxFloors (NaN/Infinity/0/-3) & fractional victory floor (5.5 vs 5)
      const victorySanitizeCases: readonly {
        readonly label: string;
        readonly floor: number;
        readonly maxFloors: number;
        readonly expectedFloor: number;
        readonly expectedMaxFloors: number;
      }[] = [
        { label: 'floor=5.5 maxFloors=5', floor: 5.5, maxFloors: 5, expectedFloor: 5, expectedMaxFloors: 5 },
        { label: 'floor=2 maxFloors=NaN', floor: 2, maxFloors: Number.NaN, expectedFloor: 2, expectedMaxFloors: 2 },
        { label: 'floor=2 maxFloors=Infinity', floor: 2, maxFloors: Number.POSITIVE_INFINITY, expectedFloor: 2, expectedMaxFloors: 2 },
        { label: 'floor=2 maxFloors=0', floor: 2, maxFloors: 0, expectedFloor: 2, expectedMaxFloors: 1 },
        { label: 'floor=2 maxFloors=-3', floor: 2, maxFloors: -3, expectedFloor: 2, expectedMaxFloors: 1 },
      ];
      for (const vc of victorySanitizeCases) {
        const vState = buildStairsRun({
          floor: vc.floor,
          maxFloors: vc.maxFloors,
          maxFloorReached: 1,
        });
        const vNextA = step(vState, input, CONTENT_PACK);
        const vNextB = step(vState, input, CONTENT_PACK);
        const vCtx = `${input.type} ${vc.label}`;
        expect(vNextA.phase, vCtx).toBe('victory');
        expect(Number.isSafeInteger(vNextA.floor), `${vCtx}: floor safe int`).toBe(true);
        expect(vNextA.floor, `${vCtx}: floor exact`).toBe(vc.expectedFloor);
        expect(Number.isSafeInteger(vNextA.maxFloors), `${vCtx}: maxFloors safe int`).toBe(true);
        expect(vNextA.maxFloors, `${vCtx}: maxFloors exact`).toBe(vc.expectedMaxFloors);
        expect(vNextA.floor <= vNextA.stats.maxFloorReached, `${vCtx}: floor <= maxFloorReached`).toBe(
          true,
        );
        assertValidDeterministicHash(vNextA, vNextB, vCtx);
      }
    });
  }

  it('sanitizes deathFloor and floor in transitionExploreToPartyDefeated across wait and move', () => {
    const exploreInputs: readonly Input[] = [{ type: 'wait' }, { type: 'move', dir: 'right' }];

    for (const input of exploreInputs) {
      // Valid baseline
      const normalState = buildExploreArenaRun({ floor: 3, allPartyFainted: true });
      const normalNext = step(normalState, input, CONTENT_PACK);
      expect(normalNext.phase).toBe('gameover');
      expect(normalNext.stats.deathFloor).toBe(3);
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
        assertValidDeterministicHash(nextA, nextB, ctx);
      }
    }
  });

  it('sanitizes deathFloor and floor on enterBattle on-enter wipe across NaN/Infinity/-3/2.5', () => {
    const lethalContent = makeEnemyLethalOnEnterContent();

    const triggerEnterWipe = (rawFloor: number): RunState => {
      const base = buildExploreArenaRun({ floor: rawFloor, withEncounter: true });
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
    const normalWipe = triggerEnterWipe(3);
    expect(normalWipe.phase).toBe('gameover');
    expect(normalWipe.battle).toBeNull();
    expect(normalWipe.stats.deathFloor).toBe(3);
    expect(normalWipe.stats.deathCause).toBe('ember_candle');
    expect(normalWipe.lastEvents).toContainEqual({
      type: 'phase_changed',
      from: 'battle',
      to: 'gameover',
    });
    assertValidDeterministicHash(normalWipe, triggerEnterWipe(3), 'enterBattle wipe normal');

    // Corrupted state.floor cases
    for (const c of CORRUPTED_DEATH_FLOOR_CASES) {
      const nextA = triggerEnterWipe(c.rawFloor);
      const nextB = triggerEnterWipe(c.rawFloor);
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
      assertValidDeterministicHash(nextA, nextB, ctx);
    }
  });
});
