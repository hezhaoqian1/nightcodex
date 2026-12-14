import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type AltarNode,
  type ContentPack,
  type DungeonFloor,
  type Point,
  type RunState,
  type SteleBrazierNode,
  type TileKind,
  type TrapNode,
} from '../src/sim/index';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

class TrackingStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public setCalls = 0;
  public removeCalls = 0;

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.setCalls += 1;
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.removeCalls += 1;
    this.store.delete(key);
  }

  public resetCounters(): void {
    this.setCalls = 0;
    this.removeCalls = 0;
  }
}

function assertDeterministicHash(stateA: RunState, stateB?: RunState, label = 'state'): string {
  let hashA = '';
  expect(() => {
    hashA = stateHash(stateA);
  }, `${label}: stateHash must not throw`).not.toThrow();
  expect(hashA, `${label}: hash must be 32-char lowercase hex`).toMatch(/^[0-9a-f]{32}$/);
  if (stateB !== undefined) {
    expect(stateHash(stateB), `${label}: deterministic hash`).toBe(hashA);
  }
  return hashA;
}

function assertOwnDataProp(obj: object, key: string, label: string): void {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  expect(desc, `${label}: descriptor for ${key}`).toBeDefined();
  expect(desc !== undefined && 'value' in desc, `${label}: ${key} must be plain data prop`).toBe(
    true,
  );
  expect(desc?.enumerable, `${label}: ${key} must be enumerable`).toBe(true);
  expect(desc?.get, `${label}: ${key} must not retain getter`).toBeUndefined();
}

function buildArenaFloor(options: {
  readonly width?: number;
  readonly height?: number;
  readonly floorIndex?: number;
  readonly playerPos?: Point;
  readonly stairsPos?: Point;
  readonly visionRadius?: number;
  readonly explored?: readonly boolean[] | unknown;
  readonly tilesOverride?: readonly TileKind[];
  readonly traps?: readonly TrapNode[];
  readonly altars?: readonly AltarNode[];
} = {}): DungeonFloor {
  const width = options.width ?? 9;
  const height = options.height ?? 7;
  const total = width * height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  for (let y = 1; y <= height - 2; y += 1) {
    for (let x = 1; x <= width - 2; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  const playerPos: Point = options.playerPos ?? { x: 3, y: 3 };
  const stairsPos: Point = options.stairsPos ?? { x: 7, y: 1 };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';

  const baseFloor: DungeonFloor = {
    width,
    height,
    floorIndex: options.floorIndex ?? 2,
    tiles: options.tilesOverride ?? tiles,
    rooms: [{ id: 0, x: 1, y: 1, width: width - 2, height: height - 2, center: playerPos, kind: 'spawn' }],
    explored:
      'explored' in options
        ? (options.explored as readonly boolean[])
        : new Array<boolean>(total).fill(false),
    visible: new Array<boolean>(total).fill(false),
    stairsPos,
    stairsUnlocked: true,
    isBossFloor: false,
    playerPos,
    visionRadius: options.visionRadius ?? 5,
    encounters: [],
    shrines: [
      {
        id: 'shrine_r143_1',
        pos: { x: 6, y: 5 },
        claimed: false,
      },
    ],
    ...(options.traps !== undefined ? { traps: options.traps } : {}),
    ...(options.altars !== undefined ? { altars: options.altars } : {}),
  };
  return baseFloor;
}

describe('R143 Core Sim & Save P1 Audit Fixes ([AUD-11F-1..4])', () => {
  it('preserves strict simApi public surface (createRun, stateHash, step)', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  describe('[AUD-11F-1] advanceFloorThemeStep sparse/null steleBraziers ignition guard', () => {
    it('ignites a valid unlit stele brazier without throwing when null/undefined/sparse slots precede it (move & interact)', () => {
      const base = createRun(14301, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        floorThemeMode: true,
        content: CONTENT_PACK,
      });

      const brazierPos: Point = { x: 4, y: 3 };
      const validBrazier: SteleBrazierNode = {
        id: 'brazier_r143_valid',
        pos: brazierPos,
        roomId: 0,
        state: 'unlit',
        turnsRemaining: 0,
        lightRadius: 7,
        alertRadius: 4,
      };

      const sparseBraziers: SteleBrazierNode[] = [];
      sparseBraziers[1] = validBrazier;

      const malformedLists: readonly {
        readonly label: string;
        readonly list: readonly SteleBrazierNode[];
      }[] = [
        {
          label: 'leading null slot',
          list: [null as unknown as SteleBrazierNode, validBrazier],
        },
        {
          label: 'leading undefined slot',
          list: [undefined as unknown as SteleBrazierNode, validBrazier],
        },
        {
          label: 'sparse hole before valid brazier',
          list: sparseBraziers,
        },
      ];

      for (const tc of malformedLists) {
        // 1. Trigger via move onto the unlit brazier
        const moveFloor = buildArenaFloor({
          floorIndex: 2,
          playerPos: { x: 3, y: 3 },
        });
        const moveRun: RunState = {
          ...base,
          floor: 2,
          phase: 'explore',
          battle: null,
          dungeon: moveFloor,
          floorThemeMode: true,
          floorTheme: {
            ruleId: 'stele_mist',
            turn: 1,
            steleBraziers: tc.list,
          },
        };

        let nextMoveA!: RunState;
        expect(() => {
          nextMoveA = step(moveRun, { type: 'move', dir: 'right' }, CONTENT_PACK);
        }, `move (${tc.label}) must not throw`).not.toThrow();
        const nextMoveB = step(moveRun, { type: 'move', dir: 'right' }, CONTENT_PACK);

        const moveIgniteEv = nextMoveA.lastEvents.find((e) => e.type === 'stele_brazier_ignited');
        expect(moveIgniteEv, `move (${tc.label}): stele_brazier_ignited event`).toBeDefined();
        if (moveIgniteEv !== undefined && moveIgniteEv.type === 'stele_brazier_ignited') {
          expect(moveIgniteEv.brazierId).toBe('brazier_r143_valid');
          expect(moveIgniteEv.lightRadius).toBe(7);
          expect(moveIgniteEv.durationTurns).toBeGreaterThan(0);
        }
        assertDeterministicHash(nextMoveA, nextMoveB, `move (${tc.label})`);

        // 2. Trigger via interact while standing on the unlit brazier
        const interactFloor = buildArenaFloor({
          floorIndex: 2,
          playerPos: brazierPos,
        });
        const interactRun: RunState = {
          ...base,
          floor: 2,
          phase: 'explore',
          battle: null,
          dungeon: interactFloor,
          floorThemeMode: true,
          floorTheme: {
            ruleId: 'stele_mist',
            turn: 1,
            steleBraziers: tc.list,
          },
        };

        let nextInteractA!: RunState;
        expect(() => {
          nextInteractA = step(interactRun, { type: 'interact' }, CONTENT_PACK);
        }, `interact (${tc.label}) must not throw`).not.toThrow();
        const nextInteractB = step(interactRun, { type: 'interact' }, CONTENT_PACK);

        const interactIgniteEv = nextInteractA.lastEvents.find(
          (e) => e.type === 'stele_brazier_ignited',
        );
        expect(interactIgniteEv, `interact (${tc.label}): stele_brazier_ignited event`).toBeDefined();
        if (interactIgniteEv !== undefined && interactIgniteEv.type === 'stele_brazier_ignited') {
          expect(interactIgniteEv.brazierId).toBe('brazier_r143_valid');
          expect(interactIgniteEv.lightRadius).toBe(7);
        }
        assertDeterministicHash(nextInteractA, nextInteractB, `interact (${tc.label})`);
      }
    });
  });

  describe('[AUD-11F-2] handleChooseAltar sight_pact unguarded explored/grid reads', () => {
    function buildSightAltarState(options: {
      readonly explored: unknown;
      readonly tilesOverride?: readonly TileKind[];
      readonly width?: number;
      readonly height?: number;
      readonly visionRadius?: number;
      readonly floorThemeMode?: boolean;
      readonly altarKind?: AltarNode['kind'];
    }): RunState {
      const base = createRun(14302, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        altarMode: true,
        trapMode: true,
        floorThemeMode: options.floorThemeMode === true,
        content: CONTENT_PACK,
      });
      const playerPos: Point = { x: 3, y: 3 };
      const altar: AltarNode = {
        id: 'altar_r143_sight',
        pos: playerPos,
        kind: options.altarKind ?? 'sight_pact',
        used: false,
        hpCostPct: 20,
      };
      const trap: TrapNode = {
        id: 'trap_r143_hidden',
        pos: { x: 5, y: 4 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: false,
      };
      const floor = buildArenaFloor({
        width: options.width ?? 9,
        height: options.height ?? 7,
        floorIndex: 2,
        playerPos,
        stairsPos: { x: 7, y: 1 },
        visionRadius: options.visionRadius ?? 5,
        explored: options.explored,
        tilesOverride: options.tilesOverride,
        traps: [trap],
        altars: [altar],
      });
      return {
        ...base,
        floor: 2,
        phase: 'explore',
        battle: null,
        altarMode: true,
        trapMode: true,
        pendingAltarId: altar.id,
        dungeon: floor,
        ...(options.floorThemeMode === true
          ? {
              floorThemeMode: true,
              floorTheme: {
                ruleId: 'stele_mist' as const,
                turn: 1,
                steleBraziers: [],
              },
            }
          : {}),
      };
    }

    it('never throws on sight_pact when dungeon.explored is missing, null, non-array, or short on a valid grid', () => {
      const exploredCases: readonly { readonly label: string; readonly value: unknown }[] = [
        { label: 'undefined', value: undefined },
        { label: 'null', value: null },
        { label: 'non-array object', value: { 0: true } },
        { label: 'number', value: 42 },
        { label: 'short array (len 2)', value: [true, false] },
      ];

      for (const floorThemeMode of [false, true]) {
        for (const ec of exploredCases) {
          const state = buildSightAltarState({
            explored: ec.value,
            floorThemeMode,
          });
          let nextA!: RunState;
          expect(() => {
            nextA = step(state, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
          }, `sight_pact theme=${String(floorThemeMode)} explored=${ec.label} must not throw`).not.toThrow();
          const nextB = step(state, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);

          const resolvedEv = nextA.lastEvents.find((e) => e.type === 'altar_resolved');
          expect(resolvedEv, `explored=${ec.label}: altar_resolved emitted`).toBeDefined();
          expect(Array.isArray(nextA.dungeon.explored)).toBe(true);
          expect(nextA.dungeon.explored.length).toBe(9 * 7);
          for (let i = 0; i < nextA.dungeon.explored.length; i += 1) {
            expect(Object.prototype.hasOwnProperty.call(nextA.dungeon.explored, i)).toBe(true);
            expect(typeof nextA.dungeon.explored[i]).toBe('boolean');
          }
          assertDeterministicHash(
            nextA,
            nextB,
            `sight_pact theme=${String(floorThemeMode)} explored=${ec.label}`,
          );
        }
      }
    });

    it('never throws on sight_pact when tiles.length !== width * height AND explored is missing/non-array/short', () => {
      const mismatchedCases: readonly {
        readonly label: string;
        readonly explored: unknown;
        readonly visionRadius: number;
      }[] = [
        { label: 'undefined explored + vision gain', explored: undefined, visionRadius: 5 },
        { label: 'null explored + max vision', explored: null, visionRadius: 10 },
        { label: 'non-array explored + max vision', explored: 'bad', visionRadius: 10 },
        { label: 'short explored + vision gain', explored: [false], visionRadius: 5 },
      ];

      for (const mc of mismatchedCases) {
        const state = buildSightAltarState({
          explored: mc.explored,
          tilesOverride: ['floor', 'floor'], // length 2 !== 9 * 7 (63)
          visionRadius: mc.visionRadius,
        });
        let nextA!: RunState;
        expect(() => {
          nextA = step(state, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
        }, `sight_pact mismatched tiles (${mc.label}) must not throw`).not.toThrow();
        const nextB = step(state, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
        assertDeterministicHash(nextA, nextB, `sight_pact mismatched tiles (${mc.label})`);
      }
    });

    it('keeps sibling altar branches (vitality_pact, charge_pact, leave) safe with missing explored', () => {
      for (const kind of ['vitality_pact', 'charge_pact'] as const) {
        const state = buildSightAltarState({
          explored: undefined,
          altarKind: kind,
        });
        const offered = step(state, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
        expect(offered.lastEvents.some((e) => e.type === 'altar_resolved')).toBe(true);
        assertDeterministicHash(offered, undefined, `altar ${kind} offer`);

        const left = step(state, { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
        expect(left.lastEvents.some((e) => e.type === 'altar_resolved')).toBe(true);
        assertDeterministicHash(left, undefined, `altar ${kind} leave`);
      }
    });
  });

  describe('[AUD-11F-3] interact floor/maxFloors sanitization & advanceFloorThemeStep corrupted ruleId fallback', () => {
    it('sanitizes corrupted floor, maxFloors, and flipping getters on interact so stateHash never throws', () => {
      const base = createRun(14303, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const openFloor = buildArenaFloor({
        floorIndex: 1,
        playerPos: { x: 3, y: 3 },
        stairsPos: { x: 7, y: 1 },
      });
      const openRun: RunState = {
        ...base,
        phase: 'explore',
        battle: null,
        dungeon: openFloor,
      };

      const corruptedFloorCases: readonly {
        readonly label: string;
        readonly rawFloor: number;
        readonly rawMaxFloors: number;
        readonly expectedFloor: number;
        readonly expectedMaxFloors: number;
      }[] = [
        { label: 'floor=NaN maxFloors=5', rawFloor: Number.NaN, rawMaxFloors: 5, expectedFloor: 1, expectedMaxFloors: 5 },
        { label: 'floor=Infinity maxFloors=NaN', rawFloor: Number.POSITIVE_INFINITY, rawMaxFloors: Number.NaN, expectedFloor: 1, expectedMaxFloors: 1 },
        { label: 'floor=-Infinity maxFloors=-3', rawFloor: Number.NEGATIVE_INFINITY, rawMaxFloors: -3, expectedFloor: 1, expectedMaxFloors: 1 },
        { label: 'floor=0 maxFloors=0', rawFloor: 0, rawMaxFloors: 0, expectedFloor: 1, expectedMaxFloors: 1 },
        { label: 'floor=2.5 maxFloors=1.5', rawFloor: 2.5, rawMaxFloors: 1.5, expectedFloor: 2, expectedMaxFloors: 2 },
        { label: 'floor=4 maxFloors=2', rawFloor: 4, rawMaxFloors: 2, expectedFloor: 4, expectedMaxFloors: 4 },
      ];

      for (const tc of corruptedFloorCases) {
        const corrupted: RunState = {
          ...openRun,
          floor: tc.rawFloor,
          maxFloors: tc.rawMaxFloors,
        };
        const nextA = step(corrupted, { type: 'interact' }, CONTENT_PACK);
        const nextB = step(corrupted, { type: 'interact' }, CONTENT_PACK);

        expect(nextA.floor, tc.label).toBe(tc.expectedFloor);
        expect(nextA.maxFloors, tc.label).toBe(tc.expectedMaxFloors);
        expect(nextA.floor <= nextA.maxFloors, tc.label).toBe(true);
        assertOwnDataProp(nextA, 'floor', tc.label);
        assertOwnDataProp(nextA, 'maxFloors', tc.label);

        const interactEv = nextA.lastEvents.find((e) => e.type === 'interacted');
        expect(interactEv, `${tc.label}: interacted event`).toBeDefined();
        if (interactEv !== undefined && interactEv.type === 'interacted') {
          expect(interactEv.floor, `${tc.label}: event floor sanitized`).toBe(tc.expectedFloor);
        }
        assertDeterministicHash(nextA, nextB, `interact ${tc.label}`);
      }

      // Flipping own-enumerable getters on floor & maxFloors
      const getterRun: RunState = { ...openRun };
      let floorReads = 0;
      let maxReads = 0;
      Object.defineProperty(getterRun, 'floor', {
        enumerable: true,
        configurable: true,
        get() {
          floorReads += 1;
          return floorReads === 1 ? 2 : Number.NaN;
        },
      });
      Object.defineProperty(getterRun, 'maxFloors', {
        enumerable: true,
        configurable: true,
        get() {
          maxReads += 1;
          return maxReads === 1 ? 5 : Number.POSITIVE_INFINITY;
        },
      });
      const getterNextA = step(getterRun, { type: 'interact' }, CONTENT_PACK);
      const getterNextB = step(getterRun, { type: 'interact' }, CONTENT_PACK);
      expect(Number.isSafeInteger(getterNextA.floor) && getterNextA.floor >= 1).toBe(true);
      expect(
        Number.isSafeInteger(getterNextA.maxFloors) &&
          getterNextA.floor <= getterNextA.maxFloors,
      ).toBe(true);
      assertOwnDataProp(getterNextA, 'floor', 'interact getter');
      assertOwnDataProp(getterNextA, 'maxFloors', 'interact getter');
      assertDeterministicHash(getterNextA, getterNextB, 'interact getter');

      // Also verify interact on POI tiles (sanctuary, vault, altar, eliteTrial) sanitizes NaN floor/maxFloors
      const poiPos: Point = { x: 3, y: 3 };
      const sanctuaryRun: RunState = {
        ...openRun,
        floor: Number.NaN,
        maxFloors: Number.NaN,
        sanctuaryMode: true,
        dungeon: {
          ...openFloor,
          playerPos: poiPos,
          sanctuaries: [{ id: 'sanc_r143', pos: poiPos, used: false }],
        },
      };
      const sancNext = step(sanctuaryRun, { type: 'interact' }, CONTENT_PACK);
      expect(sancNext.floor).toBe(1);
      expect(sancNext.maxFloors).toBe(1);
      expect(sancNext.pendingSanctuaryId).toBe('sanc_r143');
      assertDeterministicHash(sancNext, undefined, 'interact sanctuary with NaN floor');
    });

    it('sanitizes corrupted floorTheme.ruleId in advanceFloorThemeStep instead of echoing arbitrary/non-string values', () => {
      const base = createRun(14304, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        floorThemeMode: true,
        content: CONTENT_PACK,
      });
      const floor = buildArenaFloor({ floorIndex: 1, playerPos: { x: 3, y: 3 } });

      const corruptedRuleIds: readonly { readonly label: string; readonly value: unknown }[] = [
        { label: 'NaN', value: Number.NaN },
        { label: 'Infinity', value: Number.POSITIVE_INFINITY },
        { label: 'null', value: null },
        { label: 'undefined', value: undefined },
        { label: 'number 999', value: 999 },
        { label: 'Date instance', value: new Date(1700000000000) },
        { label: 'arbitrary injected string', value: 'corrupted_unknown_rule' },
      ];

      for (const tc of corruptedRuleIds) {
        const corrupted: RunState = {
          ...base,
          phase: 'explore',
          battle: null,
          dungeon: floor,
          floorThemeMode: true,
          floorTheme: {
            ruleId: tc.value as 'standard_lantern',
            turn: 2,
          },
        };
        const nextA = step(corrupted, { type: 'wait' }, CONTENT_PACK);
        const nextB = step(corrupted, { type: 'wait' }, CONTENT_PACK);

        expect(nextA.floorTheme?.ruleId, `ruleId=${tc.label}`).toBe('standard_lantern');
        expect(nextA.floorTheme?.turn, `ruleId=${tc.label}`).toBe(3);
        assertDeterministicHash(nextA, nextB, `corrupted ruleId=${tc.label}`);
      }

      // Valid bell_echo and standard_lantern remain preserved
      for (const validRule of ['standard_lantern', 'bell_echo'] as const) {
        const validRun: RunState = {
          ...base,
          phase: 'explore',
          battle: null,
          dungeon: floor,
          floorThemeMode: true,
          floorTheme: { ruleId: validRule, turn: 4 },
        };
        const next = step(validRun, { type: 'wait' }, CONTENT_PACK);
        expect(next.floorTheme?.ruleId).toBe(validRule);
        expect(next.floorTheme?.turn).toBe(5);
        assertDeterministicHash(next, undefined, `valid ruleId=${validRule}`);
      }
    });
  });

  describe('[AUD-11F-4] saveRunState, saveMetaProgress, commitSettledRunToStorage proxy/getter hardening & TOCTOU immunity', () => {
    it('never throws and writes nothing on revoked Proxies or throwing getters in saveRunState', () => {
      const storage = new TrackingStorage();
      const validRun = createRun(14305, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      // Seed a valid save first to verify invalid/throwing attempts do NOT clobber or clear it
      expect(saveRunState(validRun, storage, () => 1796300000000)).toEqual({ ok: true });
      const existingRaw = storage.getItem(RUN_STORAGE_KEY);
      storage.resetCounters();

      // 1. Revoked Proxy as state
      const revokedState = Proxy.revocable(validRun, {});
      revokedState.revoke();
      expect(() => saveRunState(revokedState.proxy, storage)).not.toThrow();
      expect(saveRunState(revokedState.proxy, storage)).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      // 2. Throwing getter on state.floorHostility
      const throwingHostility: RunState = { ...validRun };
      Object.defineProperty(throwingHostility, 'floorHostility', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('hostility getter boom');
        },
      });
      expect(() => saveRunState(throwingHostility, storage)).not.toThrow();
      expect(saveRunState(throwingHostility, storage)).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      // 3. Throwing getter nested inside party.members[0].hp
      const throwingMember = { ...validRun.party.members[0]! };
      Object.defineProperty(throwingMember, 'hp', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('nested hp getter boom');
        },
      });
      const nestedThrowingRun: RunState = {
        ...validRun,
        party: { ...validRun.party, members: [throwingMember, ...validRun.party.members.slice(1)] },
      };
      expect(() => saveRunState(nestedThrowingRun, storage)).not.toThrow();
      expect(saveRunState(nestedThrowingRun, storage)).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      // 4. Revoked Proxy as options & throwing getter on options.content
      const revokedOpts = Proxy.revocable<{ readonly content?: ContentPack }>({}, {});
      revokedOpts.revoke();
      expect(() => saveRunState(validRun, storage, undefined, revokedOpts.proxy)).not.toThrow();
      expect(saveRunState(validRun, storage, undefined, revokedOpts.proxy)).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      const throwingOpts: { readonly content?: ContentPack } = {};
      Object.defineProperty(throwingOpts, 'content', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('options.content boom');
        },
      });
      expect(() => saveRunState(validRun, storage, undefined, throwingOpts)).not.toThrow();
      expect(saveRunState(validRun, storage, undefined, throwingOpts)).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      // 5. NaN on nullable field `battle` must NEVER be silently coerced to `null` by JSON.stringify
      const nanBattleRun = {
        ...validRun,
        battle: Number.NaN,
      } as unknown as RunState;
      expect(saveRunState(nanBattleRun, storage)).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      // 6. Undefined on required field `floorHostility` and circular reference rejected cleanly
      const undefHostilityRun = {
        ...validRun,
        floorHostility: undefined,
      } as unknown as RunState;
      expect(saveRunState(undefHostilityRun, storage)).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      const cyclicRun = { ...validRun } as unknown as Record<string, unknown>;
      cyclicRun['dungeon'] = cyclicRun;
      expect(() => saveRunState(cyclicRun as unknown as RunState, storage)).not.toThrow();
      expect(saveRunState(cyclicRun as unknown as RunState, storage)).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      // ZERO storage mutations across all rejected calls; prior valid run save untouched
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(storage.getItem(RUN_STORAGE_KEY)).toBe(existingRaw);
    });

    it('eliminates multi-read TOCTOU in saveRunState so flipping getters on floorHostility/phase/hp round-trip with zero state_hash_mismatch', () => {
      const base = createRun(14306, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
      });

      // Case A: Flipping getter on state.floorHostility (read 1 -> 0, read 2+ -> 7)
      {
        const storage = new TrackingStorage();
        const flipping: RunState = { ...base };
        let reads = 0;
        Object.defineProperty(flipping, 'floorHostility', {
          enumerable: true,
          configurable: true,
          get() {
            reads += 1;
            return reads === 1 ? 0 : 7;
          },
        });
        const writeRes = saveRunState(flipping, storage, () => 1796300100000);
        expect(writeRes).toEqual({ ok: true });
        expect(reads).toBe(1);

        const loaded = loadRunSave(storage);
        expect(loaded.status).toBe('ok');
        if (loaded.status === 'ok') {
          expect(loaded.data.state.floorHostility).toBe(0);
          expect(stateHash(loaded.data.state)).toBe(loaded.data.stateHash);
        }
      }

      // Case B: Flipping getter on state.phase (read 1 -> 'explore', read 2+ -> 'victory')
      {
        const storage = new TrackingStorage();
        const flipping: RunState = { ...base };
        let reads = 0;
        Object.defineProperty(flipping, 'phase', {
          enumerable: true,
          configurable: true,
          get() {
            reads += 1;
            return reads === 1 ? 'explore' : 'victory';
          },
        });
        const writeRes = saveRunState(flipping, storage, () => 1796300200000);
        expect(writeRes).toEqual({ ok: true });
        expect(reads).toBe(1);

        const loaded = loadRunSave(storage);
        expect(loaded.status).toBe('ok');
        if (loaded.status === 'ok') {
          expect(loaded.data.state.phase).toBe('explore');
          expect(stateHash(loaded.data.state)).toBe(loaded.data.stateHash);
        }
      }

      // Case C: Flipping getter on nested party.members[0].hp (read 1 -> initial hp, read 2+ -> 0)
      {
        const storage = new TrackingStorage();
        const initialHp = base.party.members[0]!.hp;
        const member0 = { ...base.party.members[0]! };
        let hpReads = 0;
        Object.defineProperty(member0, 'hp', {
          enumerable: true,
          configurable: true,
          get() {
            hpReads += 1;
            return hpReads === 1 ? initialHp : 0;
          },
        });
        const flipping: RunState = {
          ...base,
          party: { ...base.party, members: [member0, ...base.party.members.slice(1)] },
        };
        const writeRes = saveRunState(flipping, storage, () => 1796300300000);
        expect(writeRes).toEqual({ ok: true });
        expect(hpReads).toBe(1);

        const loaded = loadRunSave(storage);
        expect(loaded.status).toBe('ok');
        if (loaded.status === 'ok') {
          expect(loaded.data.state.party.members[0]!.hp).toBe(initialHp);
          expect(stateHash(loaded.data.state)).toBe(loaded.data.stateHash);
        }
      }

      // Case D: Late-flipping getter (returns 0 on reads 1..3, 7 on read 4+ to target stateHash vs JSON.stringify)
      {
        const storage = new TrackingStorage();
        const flipping: RunState = { ...base };
        let reads = 0;
        Object.defineProperty(flipping, 'floorHostility', {
          enumerable: true,
          configurable: true,
          get() {
            reads += 1;
            return reads <= 3 ? 0 : 7;
          },
        });
        const writeRes = saveRunState(flipping, storage, () => 1796300350000);
        expect(writeRes).toEqual({ ok: true });
        expect(reads).toBe(1);

        const loaded = loadRunSave(storage);
        expect(loaded.status).toBe('ok');
        if (loaded.status === 'ok') {
          expect(loaded.data.state.floorHostility).toBe(0);
          expect(stateHash(loaded.data.state)).toBe(loaded.data.stateHash);
        }
      }
    });

    it('never throws and writes nothing on revoked Proxies or throwing getters in saveMetaProgress', () => {
      const storage = new TrackingStorage();
      const validMeta = createDefaultMetaProgress(CONTENT_PACK);
      expect(saveMetaProgress(validMeta, storage, () => 1796300400000)).toEqual({ ok: true });
      const existingRaw = storage.getItem(META_STORAGE_KEY);
      storage.resetCounters();

      // 1. Revoked Proxy as meta
      const revokedMeta = Proxy.revocable(validMeta, {});
      revokedMeta.revoke();
      expect(() => saveMetaProgress(revokedMeta.proxy, storage)).not.toThrow();
      expect(saveMetaProgress(revokedMeta.proxy, storage)).toEqual({
        ok: false,
        reason: 'invalid_meta_fields',
      });

      // 2. Throwing getter on meta.codex
      const throwingCodex: MetaProgress = { ...validMeta };
      Object.defineProperty(throwingCodex, 'codex', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('meta.codex boom');
        },
      });
      expect(() => saveMetaProgress(throwingCodex, storage)).not.toThrow();
      expect(saveMetaProgress(throwingCodex, storage)).toEqual({
        ok: false,
        reason: 'invalid_meta_fields',
      });

      // 3. Throwing getter on meta.unlockedRelicIds
      const throwingRelics: MetaProgress = { ...validMeta };
      Object.defineProperty(throwingRelics, 'unlockedRelicIds', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('meta.unlockedRelicIds boom');
        },
      });
      expect(() => saveMetaProgress(throwingRelics, storage)).not.toThrow();
      expect(saveMetaProgress(throwingRelics, storage)).toEqual({
        ok: false,
        reason: 'invalid_meta_fields',
      });

      // 4. Revoked Proxy options & throwing options.content
      const revokedOpts = Proxy.revocable<{ readonly content?: ContentPack }>({}, {});
      revokedOpts.revoke();
      expect(() => saveMetaProgress(validMeta, storage, undefined, revokedOpts.proxy)).not.toThrow();
      expect(saveMetaProgress(validMeta, storage, undefined, revokedOpts.proxy)).toEqual({
        ok: false,
        reason: 'invalid_meta_fields',
      });

      const throwingOpts: { readonly content?: ContentPack } = {};
      Object.defineProperty(throwingOpts, 'content', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('meta options.content boom');
        },
      });
      expect(() => saveMetaProgress(validMeta, storage, undefined, throwingOpts)).not.toThrow();
      expect(saveMetaProgress(validMeta, storage, undefined, throwingOpts)).toEqual({
        ok: false,
        reason: 'invalid_meta_fields',
      });

      // ZERO storage writes; existing meta slot remains valid and intact
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(storage.getItem(META_STORAGE_KEY)).toBe(existingRaw);
      expect(loadMetaSave(storage).status).toBe('ok');
    });

    it('never throws and performs zero storage mutations on revoked Proxies or throwing getters in commitSettledRunToStorage', () => {
      const storage = new TrackingStorage();
      const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
      const baseRun = createRun(14307, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveMetaProgress(baseMeta, storage, () => 1796300500000)).toEqual({ ok: true });
      expect(saveRunState(baseRun, storage, () => 1796300500000)).toEqual({ ok: true });
      const existingMetaRaw = storage.getItem(META_STORAGE_KEY);
      const existingRunRaw = storage.getItem(RUN_STORAGE_KEY);
      storage.resetCounters();

      // 1. Revoked Proxy as terminalState
      const revokedTerminal = Proxy.revocable(baseRun, {});
      revokedTerminal.revoke();
      let res1!: ReturnType<typeof commitSettledRunToStorage>;
      expect(() => {
        res1 = commitSettledRunToStorage(baseMeta, revokedTerminal.proxy, CONTENT_PACK, storage);
      }).not.toThrow();
      expect(res1.metaWrite.ok).toBe(false);
      expect(['invalid_run_fields', 'invalid_meta_fields']).toContain(res1.metaWrite.reason);

      // 2. Throwing getter on terminalState.phase
      const throwingPhase: RunState = { ...baseRun };
      Object.defineProperty(throwingPhase, 'phase', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('terminal.phase boom');
        },
      });
      let res2!: ReturnType<typeof commitSettledRunToStorage>;
      expect(() => {
        res2 = commitSettledRunToStorage(baseMeta, throwingPhase, CONTENT_PACK, storage);
      }).not.toThrow();
      expect(res2.metaWrite.ok).toBe(false);
      expect(['invalid_run_fields', 'invalid_meta_fields']).toContain(res2.metaWrite.reason);

      // 3. Throwing getter on terminalState.codex (after phase === 'victory')
      const throwingCodexTerminal: RunState = { ...baseRun, phase: 'victory' };
      Object.defineProperty(throwingCodexTerminal, 'codex', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('terminal.codex boom');
        },
      });
      let res3!: ReturnType<typeof commitSettledRunToStorage>;
      expect(() => {
        res3 = commitSettledRunToStorage(baseMeta, throwingCodexTerminal, CONTENT_PACK, storage);
      }).not.toThrow();
      expect(res3.metaWrite.ok).toBe(false);
      expect(['invalid_run_fields', 'invalid_meta_fields']).toContain(res3.metaWrite.reason);

      // 4. Revoked Proxy as prevMeta and revoked Proxy as content
      const revokedMeta = Proxy.revocable(baseMeta, {});
      revokedMeta.revoke();
      const validVictory: RunState = { ...baseRun, phase: 'victory' };
      let res4!: ReturnType<typeof commitSettledRunToStorage>;
      expect(() => {
        res4 = commitSettledRunToStorage(revokedMeta.proxy, validVictory, CONTENT_PACK, storage);
      }).not.toThrow();
      expect(res4.metaWrite.ok).toBe(false);
      expect(['invalid_run_fields', 'invalid_meta_fields']).toContain(res4.metaWrite.reason);

      const revokedContent = Proxy.revocable(CONTENT_PACK, {});
      revokedContent.revoke();
      let res5!: ReturnType<typeof commitSettledRunToStorage>;
      expect(() => {
        res5 = commitSettledRunToStorage(baseMeta, validVictory, revokedContent.proxy, storage);
      }).not.toThrow();
      expect(res5.metaWrite.ok).toBe(false);
      expect(['invalid_run_fields', 'invalid_meta_fields']).toContain(res5.metaWrite.reason);

      // ZERO storage mutations across all throwing/revoked cases
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(storage.getItem(META_STORAGE_KEY)).toBe(existingMetaRaw);
      expect(storage.getItem(RUN_STORAGE_KEY)).toBe(existingRunRaw);
    });

    it('prevents post-clone TOCTOU corruption in saveMetaProgress for flipping getters on meta.chronicle and meta.difficultyRecords', () => {
      const baseMeta: MetaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        bestFloor: 3,
        runsCompleted: 1,
        runsAttempted: 2,
      };

      const makeBaseChronicleEntry = (): Record<string, unknown> => ({
        runNumber: 1,
        seed: 14308,
        difficulty: 'standard',
        outcome: 'victory',
        maxFloor: 1,
        turns: 10,
        defeatedCount: 2,
        bondedCount: 1,
        partySpeciesIds: ['echo_eave'],
        relicIds: [],
      });

      // 1. Flipping getters on meta.chronicle[0]
      const chronicleFlipCases: readonly {
        readonly label: string;
        readonly field: string;
        readonly validReads: number;
        readonly validValue: unknown;
        readonly poisonedValue: unknown;
      }[] = [
        { label: 'chronicle[0].maxFloor 1 -> 999', field: 'maxFloor', validReads: 2, validValue: 1, poisonedValue: 999 },
        { label: 'chronicle[0].difficulty standard -> abyss', field: 'difficulty', validReads: 2, validValue: 'standard', poisonedValue: 'abyss' },
        { label: 'chronicle[0].turns 10 -> -5', field: 'turns', validReads: 1, validValue: 10, poisonedValue: -5 },
      ];

      for (const tc of chronicleFlipCases) {
        const storage = new TrackingStorage();
        expect(saveMetaProgress(baseMeta, storage, () => 1796300600000)).toEqual({ ok: true });

        const entry = makeBaseChronicleEntry();
        let reads = 0;
        Object.defineProperty(entry, tc.field, {
          enumerable: true,
          configurable: true,
          get() {
            reads += 1;
            return reads <= tc.validReads ? tc.validValue : tc.poisonedValue;
          },
        });

        const poisonedMeta = {
          ...baseMeta,
          chronicle: [entry],
        } as unknown as MetaProgress;

        const writeRes = saveMetaProgress(poisonedMeta, storage, () => 1796300601000);
        const reloaded = loadMetaSave(storage);
        expect(reloaded.status, `${tc.label}: loadMetaSave must never be corrupted`).toBe('ok');
        if (writeRes.ok && reloaded.status === 'ok') {
          expect(reloaded.data.chronicle ?? [], `${tc.label}: poisoned entry dropped`).toHaveLength(0);
        }
      }

      // 2. Flipping getters on meta.difficultyRecords.standard
      const diffRecordFlipCases: readonly {
        readonly label: string;
        readonly field: 'fastestVictoryTurns' | 'runs';
        readonly validReads: number;
        readonly validValue: number;
        readonly poisonedValue: unknown;
      }[] = [
        { label: 'difficultyRecords.standard.fastestVictoryTurns 20 -> -5', field: 'fastestVictoryTurns', validReads: 2, validValue: 20, poisonedValue: -5 },
        { label: 'difficultyRecords.standard.fastestVictoryTurns 20 -> 1.5', field: 'fastestVictoryTurns', validReads: 2, validValue: 20, poisonedValue: 1.5 },
        { label: 'difficultyRecords.standard.fastestVictoryTurns 20 -> "bad"', field: 'fastestVictoryTurns', validReads: 2, validValue: 20, poisonedValue: 'bad' },
        { label: 'difficultyRecords.standard.runs 1 -> 1.5', field: 'runs', validReads: 1, validValue: 1, poisonedValue: 1.5 },
      ];

      for (const tc of diffRecordFlipCases) {
        const storage = new TrackingStorage();
        expect(saveMetaProgress(baseMeta, storage, () => 1796300610000)).toEqual({ ok: true });

        const stdRecord: Record<string, unknown> = {
          runs: 1,
          victories: 1,
          currentStreak: 1,
          bestStreak: 1,
          bestFloor: 3,
          fastestVictoryTurns: 20,
        };
        let reads = 0;
        Object.defineProperty(stdRecord, tc.field, {
          enumerable: true,
          configurable: true,
          get() {
            reads += 1;
            return reads <= tc.validReads ? tc.validValue : tc.poisonedValue;
          },
        });

        const poisonedMeta = {
          ...baseMeta,
          difficultyRecords: { standard: stdRecord },
        } as unknown as MetaProgress;

        const writeRes = saveMetaProgress(poisonedMeta, storage, () => 1796300611000);
        const reloaded = loadMetaSave(storage);
        expect(reloaded.status, `${tc.label}: loadMetaSave must never be corrupted`).toBe('ok');
        if (writeRes.ok && reloaded.status === 'ok') {
          expect(
            reloaded.data.difficultyRecords?.standard,
            `${tc.label}: poisoned record dropped`,
          ).toBeUndefined();
        }
      }
    });

    it('reads terminalState.phase strictly once in commitSettledRunToStorage so a valid victory getter throwing on read #2 still settles cleanly', () => {
      const storage = new TrackingStorage();
      const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
      const baseRun = createRun(14309, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveMetaProgress(baseMeta, storage, () => 1796300700000)).toEqual({ ok: true });
      expect(saveRunState(baseRun, storage, () => 1796300700000)).toEqual({ ok: true });

      const singleReadVictory: RunState = { ...baseRun, floor: 5 };
      let phaseReads = 0;
      Object.defineProperty(singleReadVictory, 'phase', {
        enumerable: true,
        configurable: true,
        get() {
          phaseReads += 1;
          if (phaseReads > 1) {
            throw new Error('terminalState.phase must not be read more than once');
          }
          return 'victory';
        },
      });

      const committed = commitSettledRunToStorage(
        baseMeta,
        singleReadVictory,
        CONTENT_PACK,
        storage,
        () => 1796300701000,
      );
      expect(phaseReads).toBe(1);
      expect(committed.metaWrite).toEqual({ ok: true });
      expect(committed.meta.runsCompleted).toBe(1);
      expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();

      const reloaded = loadMetaSave(storage);
      expect(reloaded.status).toBe('ok');
      if (reloaded.status === 'ok') {
        expect(reloaded.data.runsCompleted).toBe(1);
      }
    });
  });
});
