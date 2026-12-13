import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';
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

const CORRUPTED_FLOOR_CASES: readonly CorruptedFloorCase[] = [
  { label: 'NaN', rawFloor: Number.NaN, expectedSanitizedFloor: 1 },
  { label: 'Infinity', rawFloor: Number.POSITIVE_INFINITY, expectedSanitizedFloor: 1 },
  { label: '-Infinity', rawFloor: Number.NEGATIVE_INFINITY, expectedSanitizedFloor: 1 },
  { label: 'zero (0)', rawFloor: 0, expectedSanitizedFloor: 1 },
  { label: 'negative (-5)', rawFloor: -5, expectedSanitizedFloor: 1 },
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
  {
    label: 'MAX_SAFE_INTEGER + 10',
    rawMaxFloors: Number.MAX_SAFE_INTEGER + 10,
    expectedForFloor: () => Number.MAX_SAFE_INTEGER,
  },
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
  expect(desc?.enumerable, `${context}: "${key}" must be enumerable`).toBe(true);
  expect(desc?.get, `${context}: "${key}" must not retain getter`).toBeUndefined();
}

function attachFlippingMaxFloorsGetter(base: RunState): RunState {
  const cloned: RunState = { ...base };
  let maxReads = 0;
  Object.defineProperty(cloned, 'maxFloors', {
    enumerable: true,
    configurable: true,
    get() {
      maxReads += 1;
      return maxReads === 1 ? 5 : Number.NaN;
    },
  });
  return cloned;
}

function attachFlippingFloorAndMaxGetters(base: RunState): RunState {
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
}

function buildExploreArenaRun(options: {
  readonly floor?: number;
  readonly maxFloors?: number;
  readonly withEncounter?: boolean;
  readonly encounterTier?: 'common' | 'elite' | 'boss';
  readonly encounterSpeciesId?: string;
  readonly encounterId?: string;
  readonly enemyChaseEngage?: boolean;
  readonly withPendingEliteTrial?: boolean;
  readonly withSteleMistTheme?: boolean;
  readonly battleRewardMode?: boolean;
  readonly seed?: number;
} = {}): RunState {
  const base = createRun(options.seed ?? 13901, {
    starterParty: DEFAULT_STARTERS,
    maxFloors: 5,
    eliteTrialMode: options.withPendingEliteTrial === true,
    floorThemeMode: options.withSteleMistTheme === true,
    battleRewardMode: options.battleRewardMode === true,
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
            id: options.encounterId ?? 'enc_r139_arena',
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
          id: 'trial_r139_audit',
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
    floor: options.floor ?? base.floor,
    maxFloors: options.maxFloors ?? base.maxFloors,
    phase: 'explore',
    battle: null,
    dungeon,
    ...(options.withPendingEliteTrial
      ? { eliteTrialMode: true, pendingEliteTrialId: 'trial_r139_audit' }
      : {}),
    ...(options.withSteleMistTheme
      ? { floorThemeMode: true, floorTheme: { ruleId: 'stele_mist' as const, turn: 1 } }
      : {}),
  };
}

function buildActiveBattleRun(options: {
  readonly floor?: number;
  readonly maxFloors?: number;
  readonly encounterTier?: 'common' | 'boss';
  readonly encounterId?: string;
  readonly encounterSpeciesId?: string;
  readonly battleRewardMode?: boolean;
  readonly seed?: number;
} = {}): RunState {
  const explore = buildExploreArenaRun({
    floor: 3,
    maxFloors: 5,
    withEncounter: true,
    encounterTier: options.encounterTier ?? 'common',
    encounterId: options.encounterId,
    encounterSpeciesId: options.encounterSpeciesId,
    battleRewardMode: options.battleRewardMode,
    seed: options.seed ?? 13902,
  });
  const entered = step(explore, { type: 'move', dir: 'right' }, CONTENT_PACK);
  expect(entered.phase).toBe('battle');
  expect(entered.battle).not.toBeNull();
  return {
    ...entered,
    floor: options.floor ?? entered.floor,
    maxFloors: options.maxFloors ?? entered.maxFloors,
  };
}

function makeOneShotNukeContent(): ContentPack {
  const nukeSkill: SkillDef = {
    id: 'test_r139_nuke',
    name: 'Test R139 Nuke',
    description: 'High-damage active skill to finish battle cleanly',
    element: 'earth',
    clan: 'seal',
    trigger: 'active',
    target: 'enemy_all',
    effect: 'damage',
    power: 9999,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 9999 }],
  };
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, nukeSkill],
  };
}

describe('[AUD-10V-1][P2] R139 maxFloors battle guard, choose_elite_trial leave, wait sanitize & BOSSES.md parity', () => {
  it('(a) sanitizes corrupted maxFloors and own-enumerable flipping getters across all battle actions (use_skill, attempt_pact, switch_active, flee)', () => {
    const battleInputs: readonly { readonly label: string; readonly input: Input }[] = [
      { label: 'use_skill', input: { type: 'use_skill', skillIndex: 0, targetIndex: 0 } },
      { label: 'attempt_pact', input: { type: 'attempt_pact' } },
      { label: 'switch_active', input: { type: 'switch_active', memberIndex: 1 } },
      { label: 'flee', input: { type: 'flee' } },
    ];

    for (const action of battleInputs) {
      // Valid baseline remains untouched
      const baseline = buildActiveBattleRun({ floor: 3, maxFloors: 5 });
      const baseNextA = step(baseline, action.input, CONTENT_PACK);
      const baseNextB = step(baseline, action.input, CONTENT_PACK);
      expect(baseNextA.floor, `${action.label} baseline floor`).toBe(3);
      expect(baseNextA.maxFloors, `${action.label} baseline maxFloors`).toBe(5);
      assertOwnDataProp(baseNextA, 'maxFloors', `${action.label} baseline`);
      assertValidDeterministicHash(baseNextA, baseNextB, `${action.label} baseline`);

      // Corrupted maxFloors values (including floor > maxFloors via 2.5 on floor 3, and 2.5 on floor 1)
      for (const floorVal of [1, 3]) {
        for (const mc of CORRUPTED_MAX_FLOORS_CASES) {
          const corrupted = buildActiveBattleRun({ floor: floorVal, maxFloors: mc.rawMaxFloors });
          const nextA = step(corrupted, action.input, CONTENT_PACK);
          const nextB = step(corrupted, action.input, CONTENT_PACK);
          const ctx = `${action.label} floor=${String(floorVal)} maxFloors=${mc.label}`;

          expect(Number.isSafeInteger(nextA.floor), `${ctx}: floor safe int`).toBe(true);
          expect(nextA.floor, `${ctx}: floor exact`).toBe(floorVal);
          expect(Number.isSafeInteger(nextA.maxFloors), `${ctx}: maxFloors safe int`).toBe(true);
          expect(nextA.maxFloors, `${ctx}: maxFloors exact`).toBe(mc.expectedForFloor(floorVal));
          expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
          assertOwnDataProp(nextA, 'floor', ctx);
          assertOwnDataProp(nextA, 'maxFloors', ctx);
          assertValidDeterministicHash(nextA, nextB, ctx);
        }
      }

      // floor > maxFloors integer case (floor: 4, maxFloors: 2 -> maxFloors clamped up to 4)
      const floorAboveMax = buildActiveBattleRun({ floor: 4, maxFloors: 2 });
      const clampNext = step(floorAboveMax, action.input, CONTENT_PACK);
      expect(clampNext.floor, `${action.label} floor>max floor`).toBe(4);
      expect(clampNext.maxFloors, `${action.label} floor>max maxFloors`).toBe(4);
      assertValidDeterministicHash(clampNext, step(floorAboveMax, action.input, CONTENT_PACK));

      // Own-enumerable flipping getter on maxFloors only
      const maxGetterState = attachFlippingMaxFloorsGetter(
        buildActiveBattleRun({ floor: 3, maxFloors: 5 }),
      );
      const mgNextA = step(maxGetterState, action.input, CONTENT_PACK);
      const mgNextB = step(maxGetterState, action.input, CONTENT_PACK);
      expect(mgNextA.floor, `${action.label} maxFloors getter floor`).toBe(3);
      expect(mgNextA.maxFloors, `${action.label} maxFloors getter maxFloors`).toBe(3);
      assertOwnDataProp(mgNextA, 'maxFloors', `${action.label} maxFloors getter`);
      assertValidDeterministicHash(mgNextA, mgNextB, `${action.label} maxFloors getter`);

      // Own-enumerable flipping getters on both floor and maxFloors
      const bothGettersState = attachFlippingFloorAndMaxGetters(
        buildActiveBattleRun({ floor: 3, maxFloors: 5 }),
      );
      const bgNextA = step(bothGettersState, action.input, CONTENT_PACK);
      const bgNextB = step(bothGettersState, action.input, CONTENT_PACK);
      expect(Number.isSafeInteger(bgNextA.floor) && bgNextA.floor >= 1).toBe(true);
      expect(Number.isSafeInteger(bgNextA.maxFloors) && bgNextA.floor <= bgNextA.maxFloors).toBe(
        true,
      );
      assertOwnDataProp(bgNextA, 'floor', `${action.label} both getters`);
      assertOwnDataProp(bgNextA, 'maxFloors', `${action.label} both getters`);
      assertValidDeterministicHash(bgNextA, bgNextB, `${action.label} both getters`);
    }

    // Boss victory via use_skill with battleRewardMode: true and corrupted maxFloors:
    // feeds sanitized maxFloors to maybeAttachBattleRewardOffer & disperseFinalFloorNonBossEncounters
    // instead of raw NaN / Infinity / getter.
    const nukeContent = makeOneShotNukeContent();
    const baseBossBattle = buildActiveBattleRun({
      floor: 3,
      maxFloors: Number.NaN,
      encounterTier: 'boss',
      encounterId: 'enc_r139_boss_custom',
      encounterSpeciesId: 'ember_candle',
      battleRewardMode: true,
    });
    const armedBossBattle: RunState = {
      ...baseBossBattle,
      party: {
        ...baseBossBattle.party,
        members: baseBossBattle.party.members.map((m, idx) =>
          idx === baseBossBattle.party.activeIndex
            ? { ...m, skillIds: ['test_r139_nuke', ...m.skillIds] }
            : m,
        ),
      },
      battle: {
        ...baseBossBattle.battle!,
        enemies: baseBossBattle.battle!.enemies.map((e) => ({ ...e, hp: 1, shield: 0 })),
      },
    };
    const bossWinA = step(
      armedBossBattle,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      nukeContent,
    );
    const bossWinB = step(
      armedBossBattle,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      nukeContent,
    );
    expect(bossWinA.phase).toBe('explore');
    expect(bossWinA.floor).toBe(3);
    expect(bossWinA.maxFloors).toBe(3);
    expect(bossWinA.pendingBattleReward).toBeUndefined();
    assertOwnDataProp(bossWinA, 'maxFloors', 'boss victory maxFloors');
    assertValidDeterministicHash(bossWinA, bossWinB, 'boss victory with NaN maxFloors');

    // Preserve handleDescend floor > maxFloors victory clamp when !isBattleActionInput
    const baseStairs = createRun(13903, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const stairsFloorAboveMax: RunState = {
      ...baseStairs,
      floor: 8,
      maxFloors: 5,
      dungeon: {
        ...baseStairs.dungeon,
        playerPos: baseStairs.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    };
    const descendWin = step(stairsFloorAboveMax, { type: 'descend' }, CONTENT_PACK);
    expect(descendWin.phase).toBe('victory');
    expect(descendWin.floor).toBe(5);
    expect(descendWin.maxFloors).toBe(5);
    assertValidDeterministicHash(descendWin);
  });

  it('(b) sanitizes corrupted floor, maxFloors, and flipping getters on choose_elite_trial leave branch', () => {
    const leaveInput: Input = { type: 'choose_elite_trial', choice: 'leave' };

    // Valid baseline
    const normal = buildExploreArenaRun({ floor: 3, maxFloors: 5, withPendingEliteTrial: true });
    const normalNextA = step(normal, leaveInput, CONTENT_PACK);
    const normalNextB = step(normal, leaveInput, CONTENT_PACK);
    expect(normalNextA.phase).toBe('explore');
    expect(normalNextA.pendingEliteTrialId).toBeUndefined();
    expect(normalNextA.floor).toBe(3);
    expect(normalNextA.maxFloors).toBe(5);
    expect(normalNextA.lastEvents).toEqual([
      {
        type: 'elite_trial_resolved',
        eliteTrialId: 'trial_r139_audit',
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        choice: 'leave',
      },
    ]);
    assertOwnDataProp(normalNextA, 'floor', 'leave baseline');
    assertOwnDataProp(normalNextA, 'maxFloors', 'leave baseline');
    assertValidDeterministicHash(normalNextA, normalNextB, 'leave baseline');

    // Corrupted floor x corrupted maxFloors matrix
    for (const fc of CORRUPTED_FLOOR_CASES) {
      for (const mc of [
        ...CORRUPTED_MAX_FLOORS_CASES,
        { label: 'valid (5)', rawMaxFloors: 5, expectedForFloor: (f: number) => Math.max(f, 5) },
      ]) {
        const corrupted = buildExploreArenaRun({
          floor: fc.rawFloor,
          maxFloors: mc.rawMaxFloors,
          withPendingEliteTrial: true,
        });
        const nextA = step(corrupted, leaveInput, CONTENT_PACK);
        const nextB = step(corrupted, leaveInput, CONTENT_PACK);
        const ctx = `choose_elite_trial(leave) floor=${fc.label} maxFloors=${mc.label}`;

        expect(nextA.phase, ctx).toBe('explore');
        expect(nextA.pendingEliteTrialId, ctx).toBeUndefined();
        expect(Number.isSafeInteger(nextA.floor), `${ctx}: floor safe int`).toBe(true);
        expect(nextA.floor, `${ctx}: floor exact`).toBe(fc.expectedSanitizedFloor);
        expect(Number.isSafeInteger(nextA.maxFloors), `${ctx}: maxFloors safe int`).toBe(true);
        expect(nextA.maxFloors, `${ctx}: maxFloors exact`).toBe(
          mc.expectedForFloor(fc.expectedSanitizedFloor),
        );
        expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
        assertOwnDataProp(nextA, 'floor', ctx);
        assertOwnDataProp(nextA, 'maxFloors', ctx);
        assertValidDeterministicHash(nextA, nextB, ctx);
      }
    }

    // floor > maxFloors (floor: 7, maxFloors: 5 -> floor: 7, maxFloors: 7)
    const highFloorLeave = buildExploreArenaRun({
      floor: 7,
      maxFloors: 5,
      withPendingEliteTrial: true,
    });
    const highNext = step(highFloorLeave, leaveInput, CONTENT_PACK);
    expect(highNext.floor).toBe(7);
    expect(highNext.maxFloors).toBe(7);
    assertValidDeterministicHash(highNext, step(highFloorLeave, leaveInput, CONTENT_PACK));

    // Own-enumerable flipping getters on floor & maxFloors
    const getterLeaveState = attachFlippingFloorAndMaxGetters(
      buildExploreArenaRun({ floor: 2, maxFloors: 5, withPendingEliteTrial: true }),
    );
    const glA = step(getterLeaveState, leaveInput, CONTENT_PACK);
    const glB = step(getterLeaveState, leaveInput, CONTENT_PACK);
    expect(glA.phase).toBe('explore');
    expect(glA.pendingEliteTrialId).toBeUndefined();
    expect(Number.isSafeInteger(glA.floor) && glA.floor >= 1).toBe(true);
    expect(Number.isSafeInteger(glA.maxFloors) && glA.floor <= glA.maxFloors).toBe(true);
    assertOwnDataProp(glA, 'floor', 'choose_elite_trial(leave) floor getter');
    assertOwnDataProp(glA, 'maxFloors', 'choose_elite_trial(leave) maxFloors getter');
    assertValidDeterministicHash(glA, glB, 'choose_elite_trial(leave) flipping getters');
  });

  it('(c) sanitizes corrupted floor, maxFloors, and flipping getters on explore wait (living party, non-engaging & floorTheme)', () => {
    const waitInput: Input = { type: 'wait' };

    // Valid baseline
    const normal = buildExploreArenaRun({ floor: 3, maxFloors: 5 });
    const normalNextA = step(normal, waitInput, CONTENT_PACK);
    const normalNextB = step(normal, waitInput, CONTENT_PACK);
    expect(normalNextA.phase).toBe('explore');
    expect(normalNextA.floor).toBe(3);
    expect(normalNextA.maxFloors).toBe(5);
    expect(normalNextA.lastEvents[0]?.type).toBe('waited');
    assertOwnDataProp(normalNextA, 'floor', 'wait baseline');
    assertOwnDataProp(normalNextA, 'maxFloors', 'wait baseline');
    assertValidDeterministicHash(normalNextA, normalNextB, 'wait baseline');

    // Corrupted floor x corrupted maxFloors matrix (plain explore + floorThemeMode active)
    for (const withSteleMistTheme of [false, true]) {
      for (const fc of CORRUPTED_FLOOR_CASES) {
        for (const mc of [
          ...CORRUPTED_MAX_FLOORS_CASES,
          { label: 'valid (5)', rawMaxFloors: 5, expectedForFloor: (f: number) => Math.max(f, 5) },
        ]) {
          const corrupted = buildExploreArenaRun({
            floor: fc.rawFloor,
            maxFloors: mc.rawMaxFloors,
            withSteleMistTheme,
          });
          const nextA = step(corrupted, waitInput, CONTENT_PACK);
          const nextB = step(corrupted, waitInput, CONTENT_PACK);
          const ctx = `wait(theme=${String(withSteleMistTheme)}) floor=${fc.label} maxFloors=${mc.label}`;

          expect(nextA.phase, ctx).toBe('explore');
          expect(nextA.lastEvents[0]?.type, `${ctx}: waited event`).toBe('waited');
          expect(Number.isSafeInteger(nextA.floor), `${ctx}: floor safe int`).toBe(true);
          expect(nextA.floor, `${ctx}: floor exact`).toBe(fc.expectedSanitizedFloor);
          expect(Number.isSafeInteger(nextA.maxFloors), `${ctx}: maxFloors safe int`).toBe(true);
          expect(nextA.maxFloors, `${ctx}: maxFloors exact`).toBe(
            mc.expectedForFloor(fc.expectedSanitizedFloor),
          );
          expect(nextA.floor <= nextA.maxFloors, `${ctx}: floor <= maxFloors`).toBe(true);
          assertOwnDataProp(nextA, 'floor', ctx);
          assertOwnDataProp(nextA, 'maxFloors', ctx);
          assertValidDeterministicHash(nextA, nextB, ctx);
        }
      }
    }

    // floor > maxFloors (floor: 7, maxFloors: 5 -> floor: 7, maxFloors: 7)
    const highFloorWait = buildExploreArenaRun({ floor: 7, maxFloors: 5 });
    const highWaitNext = step(highFloorWait, waitInput, CONTENT_PACK);
    expect(highWaitNext.floor).toBe(7);
    expect(highWaitNext.maxFloors).toBe(7);
    assertValidDeterministicHash(highWaitNext, step(highFloorWait, waitInput, CONTENT_PACK));

    // Own-enumerable flipping getters on floor & maxFloors (both plain wait and floorTheme wait)
    for (const withSteleMistTheme of [false, true]) {
      const getterWaitState = attachFlippingFloorAndMaxGetters(
        buildExploreArenaRun({ floor: 2, maxFloors: 5, withSteleMistTheme }),
      );
      const gwA = step(getterWaitState, waitInput, CONTENT_PACK);
      const gwB = step(getterWaitState, waitInput, CONTENT_PACK);
      const ctx = `wait(theme=${String(withSteleMistTheme)}) flipping getters`;
      expect(gwA.phase, ctx).toBe('explore');
      expect(Number.isSafeInteger(gwA.floor) && gwA.floor >= 1, ctx).toBe(true);
      expect(Number.isSafeInteger(gwA.maxFloors) && gwA.floor <= gwA.maxFloors, ctx).toBe(true);
      assertOwnDataProp(gwA, 'floor', ctx);
      assertOwnDataProp(gwA, 'maxFloors', ctx);
      assertValidDeterministicHash(gwA, gwB, ctx);
    }
  });

  it('(d) locks simApi public surface and verifies docs/BOSSES.md accurately matches live F5_ABYSS_FUME_SPEC phaseCharges', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const spec = BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume;
    expect(spec).toBeDefined();
    // Live engine ground truth in src/sim/boss/registry.ts:
    // - Phase 1 (line 345): chargeCadenceTurns: 2, firstChargeTurn: 1
    // - Phase 2 (line 361): chargeCadenceTurns: 2, firstChargeTurn: undefined (omitted intentionally)
    // - Phase 3 (line 377 & 409): chargeCadenceTurns: 2, firstChargeTurn: undefined, chargeOnEnter: true
    expect(spec!.phaseCharges[1]?.chargeCadenceTurns).toBe(2);
    expect(spec!.phaseCharges[1]?.firstChargeTurn).toBe(1);
    expect(spec!.phaseCharges[2]?.chargeCadenceTurns).toBe(2);
    expect(spec!.phaseCharges[2]?.firstChargeTurn).toBeUndefined();
    expect(spec!.phaseCharges[3]?.chargeCadenceTurns).toBe(2);
    expect(spec!.phaseCharges[3]?.firstChargeTurn).toBeUndefined();
    expect(spec!.phaseTransitions.find((t) => t.phase === 3)?.chargeOnEnter).toBe(true);

    const bossesDoc = fs.readFileSync(path.resolve(process.cwd(), 'docs/BOSSES.md'), 'utf8');
    const f5AbyssSectionIdx = bossesDoc.indexOf('## 6. 已上线首领：5F-B');
    expect(f5AbyssSectionIdx).toBeGreaterThan(-1);
    const f5AbyssSection = bossesDoc.slice(f5AbyssSectionIdx, f5AbyssSectionIdx + 2500);
    // Phase 1 documents firstChargeTurn=1 cadence ("第 1 回合末起每 2 回合")
    expect(f5AbyssSection).toContain('第 1 回合末起每 2 回合');
    // Phase 2 documents cadence 2 with NO firstChargeTurn: 1 (matches live registry.ts:353-368!)
    expect(f5AbyssSection).toContain('每 2 回合蓄力（无 `firstChargeTurn: 1` 强抢换人窗）');
    // Phase 3 documents chargeOnEnter: true + every 2 turns
    expect(f5AbyssSection).toContain('`chargeOnEnter: true`');
  });
});
