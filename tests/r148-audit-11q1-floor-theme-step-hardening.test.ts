import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CorrodeTidePhase,
  type Direction,
  type FloorThemeRuntimeState,
  type PatrolLanternNode,
  type Point,
  type RunState,
  type SteleBrazierNode,
} from '../src/sim/index';

const STARTER_PARTY = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function createThemedRun(seed: number): RunState {
  return createRun(seed, {
    starterParty: STARTER_PARTY,
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    trapMode: true,
  });
}

function descendToFloor(initial: RunState, targetFloor: number): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    state = step(ready, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

function clearFloorHazards(state: RunState, playerPos?: Point): RunState {
  const pos = playerPos ?? state.dungeon.playerPos;
  return {
    ...state,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...state.dungeon,
      playerPos: { x: pos.x, y: pos.y },
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
      ...(state.dungeon.traps !== undefined
        ? { traps: state.dungeon.traps.map((t) => ({ ...t, disarmed: true })) }
        : {}),
      ...(state.dungeon.sanctuaries !== undefined
        ? { sanctuaries: state.dungeon.sanctuaries.map((s) => ({ ...s, used: true })) }
        : {}),
      ...(state.dungeon.vaults !== undefined
        ? { vaults: state.dungeon.vaults.map((v) => ({ ...v, opened: true })) }
        : {}),
      ...(state.dungeon.altars !== undefined
        ? { altars: state.dungeon.altars.map((a) => ({ ...a, used: true })) }
        : {}),
      ...(state.dungeon.eliteTrials !== undefined
        ? { eliteTrials: state.dungeon.eliteTrials.map((t) => ({ ...t, resolved: true })) }
        : {}),
    },
  };
}

function findAdjacentWalkableStep(
  state: RunState,
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const { width, height, tiles } = state.dungeon;
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  for (const d of dirs) {
    const fx = target.x - d.dx;
    const fy = target.y - d.dy;
    if (fx < 0 || fy < 0 || fx >= width || fy >= height) continue;
    if (tiles[fy * width + fx] === 'wall') continue;
    return { from: { x: fx, y: fy }, dir: d.dir };
  }
  throw new Error(`No walkable adjacent tile for (${target.x},${target.y})`);
}

function findWalkableTileMatching(
  state: RunState,
  predicate: (x: number, y: number) => boolean,
): Point {
  const { width, height, tiles } = state.dungeon;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (tiles[y * width + x] !== 'wall' && predicate(x, y)) {
        return { x, y };
      }
    }
  }
  throw new Error('Failed to locate matching walkable tile');
}

function withOwnProtoAndThrowingGetter(
  base: RunState,
  options: { readonly proto?: boolean; readonly throwingGetter?: boolean },
): RunState {
  const mutated: RunState = { ...base };
  if (options.proto === true) {
    Object.defineProperty(mutated, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  if (options.throwingGetter === true) {
    Object.defineProperty(mutated, 'hostileProp', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('hostile own getter on RunState');
      },
    });
  }
  return mutated;
}

describe('[R148][AUD-11Q-1] advanceFloorThemeStep full floor-theme hardening', () => {
  it('preserves strict simApi public exports', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  describe('3F patrol_lantern: single-read, throwing getter, revoked Proxy, and O(1) <= 64 length cap', () => {
    it('reads floorTheme.patrolLanterns strictly once on a flipping getter and advances lanterns deterministically', () => {
      const f3 = clearFloorHazards(descendToFloor(createThemedRun(14801), 3));
      const baseLanterns = f3.floorTheme!.patrolLanterns!;
      expect(baseLanterns.length).toBeGreaterThanOrEqual(1);

      let readCount = 0;
      const flippingTheme: FloorThemeRuntimeState = {
        ruleId: 'patrol_lantern',
        turn: f3.floorTheme!.turn,
      };
      Object.defineProperty(flippingTheme, 'patrolLanterns', {
        enumerable: true,
        configurable: true,
        get() {
          readCount += 1;
          if (readCount === 1) {
            return baseLanterns;
          }
          throw new Error('second read of patrolLanterns must never occur');
        },
      });

      const hostileState: RunState = { ...f3, floorTheme: flippingTheme };
      let next!: RunState;
      expect(() => {
        next = step(hostileState, { type: 'wait' }, CONTENT_PACK);
      }).not.toThrow();
      expect(readCount).toBe(1);
      expect(next.floorTheme?.ruleId).toBe('patrol_lantern');
      expect(next.floorTheme?.turn).toBe(1);
      expect(next.floorTheme?.patrolLanterns?.length).toBe(baseLanterns.length);
      for (let i = 0; i < baseLanterns.length; i += 1) {
        expect(next.floorTheme!.patrolLanterns![i]!.routeIndex).toBe(
          (baseLanterns[i]!.routeIndex + 1) % baseLanterns[i]!.route.length,
        );
      }

      const cleanNext = step(f3, { type: 'wait' }, CONTENT_PACK);
      expect(stateHash(next)).toBe(stateHash(cleanNext));
    });

    it('fails closed deterministically without throwing when floorTheme.patrolLanterns getter throws or is a revoked Proxy', () => {
      const f3 = clearFloorHazards(descendToFloor(createThemedRun(14802), 3));

      const makeThrowingState = (): RunState => {
        const theme: FloorThemeRuntimeState = { ruleId: 'patrol_lantern', turn: 0 };
        Object.defineProperty(theme, 'patrolLanterns', {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error('boom patrolLanterns getter');
          },
        });
        return { ...f3, floorTheme: theme };
      };

      let nextA!: RunState;
      let nextB!: RunState;
      expect(() => {
        nextA = step(makeThrowingState(), { type: 'wait' }, CONTENT_PACK);
        nextB = step(makeThrowingState(), { type: 'wait' }, CONTENT_PACK);
      }).not.toThrow();
      expect(nextA.floorTheme).toEqual({
        ruleId: 'patrol_lantern',
        turn: 1,
        patrolLanterns: [],
      });
      expect(stateHash(nextA)).toBe(stateHash(nextB));

      const revoked = Proxy.revocable<PatrolLanternNode[]>([], {});
      revoked.revoke();
      const revokedState: RunState = {
        ...f3,
        floorTheme: {
          ruleId: 'patrol_lantern',
          turn: 0,
          patrolLanterns: revoked.proxy,
        },
      };
      let afterRevoked!: RunState;
      expect(() => {
        afterRevoked = step(revokedState, { type: 'wait' }, CONTENT_PACK);
      }).not.toThrow();
      expect(afterRevoked.floorTheme).toEqual({
        ruleId: 'patrol_lantern',
        turn: 1,
        patrolLanterns: [],
      });
      expect(stateHash(afterRevoked)).toBe(stateHash(nextA));
    });

    it('bounds sparse 100_000_000 and >64 patrolLanterns arrays in O(1) without hanging or escaping MAX_SAFE_FLOOR_THEME_NODES', () => {
      const f3 = clearFloorHazards(descendToFloor(createThemedRun(14803), 3));
      const baseLantern = f3.floorTheme!.patrolLanterns![0]!;

      // 1. Sparse 100_000_000 array -> O(1) fail-closed to []
      const sparseHuge = new Array<PatrolLanternNode>(100_000_000);
      sparseHuge[0] = baseLantern;
      const startMs = performance.now();
      let afterHuge!: RunState;
      expect(() => {
        afterHuge = step(
          {
            ...f3,
            floorTheme: {
              ruleId: 'patrol_lantern',
              turn: 0,
              patrolLanterns: sparseHuge,
            },
          },
          { type: 'wait' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      const elapsedMs = performance.now() - startMs;
      expect(elapsedMs).toBeLessThan(1000);
      expect(afterHuge.floorTheme?.patrolLanterns).toEqual([]);
      expect(() => stateHash(afterHuge)).not.toThrow();

      // 2. 65-element array (> MAX_SAFE_FLOOR_THEME_NODES = 64) -> capped upfront to []
      const oversized65: PatrolLanternNode[] = Array.from({ length: 65 }, (_, idx) => ({
        ...baseLantern,
        id: `lantern_over_${idx}`,
      }));
      let after65!: RunState;
      expect(() => {
        after65 = step(
          {
            ...f3,
            floorTheme: {
              ruleId: 'patrol_lantern',
              turn: 0,
              patrolLanterns: oversized65,
            },
          },
          { type: 'wait' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(after65.floorTheme?.patrolLanterns).toEqual([]);
      expect(stateHash(after65)).toBe(stateHash(afterHuge));
    });
  });

  describe('4F corrode_tide: single-read, throwing/revoked getters, mask guards, and valid tide parity', () => {
    it('fails closed deterministically without throwing when floorTheme.corrodeTide getter throws or is a revoked Proxy', () => {
      const f4 = clearFloorHazards(descendToFloor(createThemedRun(14804), 4));
      const expectedTiles = f4.dungeon.width * f4.dungeon.height;

      const makeThrowingTideState = (): RunState => {
        const theme: FloorThemeRuntimeState = { ruleId: 'corrode_tide', turn: 0 };
        Object.defineProperty(theme, 'corrodeTide', {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error('boom corrodeTide getter');
          },
        });
        return { ...f4, floorTheme: theme };
      };

      let nextA!: RunState;
      let nextB!: RunState;
      expect(() => {
        nextA = step(makeThrowingTideState(), { type: 'wait' }, CONTENT_PACK);
        nextB = step(makeThrowingTideState(), { type: 'wait' }, CONTENT_PACK);
      }).not.toThrow();
      expect(nextA.floorTheme?.ruleId).toBe('corrode_tide');
      expect(nextA.floorTheme?.turn).toBe(1);
      expect(nextA.floorTheme?.corrodeTide?.period).toBe(4);
      expect(nextA.floorTheme?.corrodeTide?.turn).toBe(1);
      expect(nextA.floorTheme?.corrodeTide?.phase).toBe('calm');
      expect(nextA.floorTheme?.corrodeTide?.floodedMask.length).toBe(expectedTiles);
      expect(stateHash(nextA)).toBe(stateHash(nextB));

      const revoked = Proxy.revocable<Record<string, unknown>>({}, {});
      revoked.revoke();
      let afterRevoked!: RunState;
      expect(() => {
        afterRevoked = step(
          {
            ...f4,
            floorTheme: {
              ruleId: 'corrode_tide',
              turn: 0,
              corrodeTide: revoked.proxy as unknown as NonNullable<
                FloorThemeRuntimeState['corrodeTide']
              >,
            },
          },
          { type: 'wait' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(afterRevoked.floorTheme?.corrodeTide?.period).toBe(4);
      expect(stateHash(afterRevoked)).toBe(stateHash(nextA));
    });

    it('reads corrodeTide, period, and floodedMask strictly once on flipping getters and catches throwing sub-properties/masks', () => {
      const f4 = clearFloorHazards(descendToFloor(createThemedRun(14805), 4));
      const baseTide = f4.floorTheme!.corrodeTide!;
      const validMask = baseTide.floodedMask;

      // 1. Flipping getters on corrodeTide, period, and floodedMask: each read strictly once
      let tideReads = 0;
      let periodReads = 0;
      let maskReads = 0;
      const singleReadTide: Record<string, unknown> = {
        turn: baseTide.turn,
        phase: baseTide.phase,
      };
      Object.defineProperty(singleReadTide, 'period', {
        enumerable: true,
        configurable: true,
        get() {
          periodReads += 1;
          if (periodReads === 1) return baseTide.period;
          throw new Error('corrodeTide.period read more than once');
        },
      });
      Object.defineProperty(singleReadTide, 'floodedMask', {
        enumerable: true,
        configurable: true,
        get() {
          maskReads += 1;
          if (maskReads === 1) return validMask;
          throw new Error('corrodeTide.floodedMask read more than once');
        },
      });
      const singleReadTheme: FloorThemeRuntimeState = {
        ruleId: 'corrode_tide',
        turn: f4.floorTheme!.turn,
      };
      Object.defineProperty(singleReadTheme, 'corrodeTide', {
        enumerable: true,
        configurable: true,
        get() {
          tideReads += 1;
          if (tideReads === 1) return singleReadTide;
          throw new Error('floorTheme.corrodeTide read more than once');
        },
      });

      let afterFlip!: RunState;
      expect(() => {
        afterFlip = step({ ...f4, floorTheme: singleReadTheme }, { type: 'wait' }, CONTENT_PACK);
      }).not.toThrow();
      expect(tideReads).toBe(1);
      expect(periodReads).toBe(1);
      expect(maskReads).toBe(1);
      expect(afterFlip.floorTheme?.corrodeTide?.floodedMask).toBe(validMask);
      expect(stateHash(afterFlip)).toBe(stateHash(step(f4, { type: 'wait' }, CONTENT_PACK)));

      // 2. Throwing period getter, throwing floodedMask getter, throwing floodedMask[0] getter, revoked floodedMask Proxy
      const throwingPeriodTide: Record<string, unknown> = {
        turn: 0,
        phase: 'calm',
        floodedMask: validMask,
      };
      Object.defineProperty(throwingPeriodTide, 'period', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom period');
        },
      });

      const throwingFloodedMaskTide: Record<string, unknown> = {
        period: 4,
        turn: 0,
        phase: 'calm',
      };
      Object.defineProperty(throwingFloodedMaskTide, 'floodedMask', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom floodedMask');
        },
      });

      const throwingMaskElem = [...validMask];
      Object.defineProperty(throwingMaskElem, 0, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom floodedMask[0]');
        },
      });

      const revokedMask = Proxy.revocable<boolean[]>([], {});
      revokedMask.revoke();

      const hostileTides: readonly { readonly label: string; readonly tide: unknown }[] = [
        { label: 'throwing period', tide: throwingPeriodTide },
        { label: 'throwing floodedMask getter', tide: throwingFloodedMaskTide },
        {
          label: 'throwing floodedMask[0]',
          tide: { period: 4, turn: 0, phase: 'calm', floodedMask: throwingMaskElem },
        },
        {
          label: 'revoked floodedMask Proxy',
          tide: { period: 4, turn: 0, phase: 'calm', floodedMask: revokedMask.proxy },
        },
      ];

      for (const tc of hostileTides) {
        let out!: RunState;
        expect(() => {
          out = step(
            {
              ...f4,
              floorTheme: {
                ruleId: 'corrode_tide',
                turn: 0,
                corrodeTide: tc.tide as NonNullable<FloorThemeRuntimeState['corrodeTide']>,
              },
            },
            { type: 'wait' },
            CONTENT_PACK,
          );
        }, `${tc.label} must not throw`).not.toThrow();
        expect(out.floorTheme?.corrodeTide?.period, tc.label).toBe(4);
        expect(out.floorTheme?.corrodeTide?.floodedMask.length, tc.label).toBe(validMask.length);
        expect(() => stateHash(out), tc.label).not.toThrow();
      }
    });

    it('keeps valid 4F corrode_tide progression, mask identity, and surge damage completely intact', () => {
      const f4Raw = descendToFloor(createThemedRun(14806), 4);
      const mask = f4Raw.floorTheme!.corrodeTide!.floodedMask;
      const width = f4Raw.dungeon.width;
      const dryTile = findWalkableTileMatching(f4Raw, (x, y) => mask[y * width + x] === false);
      const floodedTile = findWalkableTileMatching(f4Raw, (x, y) => mask[y * width + x] === true);

      let dryState = clearFloorHazards(f4Raw, dryTile);
      const expectedPhases: readonly CorrodeTidePhase[] = ['calm', 'warning', 'surge', 'calm'];
      for (let i = 0; i < expectedPhases.length; i += 1) {
        dryState = step(dryState, { type: 'wait' }, CONTENT_PACK);
        expect(dryState.floorTheme?.turn).toBe(i + 1);
        expect(dryState.floorTheme?.corrodeTide?.phase).toBe(expectedPhases[i]);
        expect(dryState.floorTheme?.corrodeTide?.floodedMask).toBe(mask);
        expect(dryState.lastEvents.some((ev) => ev.type === 'corrode_tide_surge')).toBe(false);
      }

      // Surge damage on flooded tile at turn 2 -> 3
      let floodedWarning = clearFloorHazards(f4Raw, floodedTile);
      floodedWarning = step(floodedWarning, { type: 'wait' }, CONTENT_PACK);
      floodedWarning = step(floodedWarning, { type: 'wait' }, CONTENT_PACK);
      const hpBefore = floodedWarning.party.members[0]!.hp;
      const afterSurge = step(floodedWarning, { type: 'wait' }, CONTENT_PACK);
      expect(afterSurge.floorTheme?.corrodeTide?.phase).toBe('surge');
      expect(afterSurge.party.members[0]!.hp).toBe(hpBefore - 6);
      expect(afterSurge.lastEvents.some((ev) => ev.type === 'corrode_tide_surge')).toBe(true);
    });
  });

  describe('__proto__ prototype-mutation and throwing-getter isolation across 2F, 3F, 4F, and 5F', () => {
    it('strips own enumerable __proto__ and catches throwing own getters across 2F (empty/tick/ignite), 3F, 4F (calm/surge), and 5F', () => {
      const f1 = createThemedRun(14807);
      const f2Base = clearFloorHazards(descendToFloor(f1, 2));
      const f3Base = clearFloorHazards(descendToFloor(f2Base, 3));
      const f4Base = clearFloorHazards(descendToFloor(f3Base, 4));
      const f5Base = clearFloorHazards(descendToFloor(f4Base, 5));

      // Prepare 2F variants: (a) empty steleBraziers, (b) normal tick, (c) ignition on move
      const b0 = f2Base.floorTheme!.steleBraziers![0]!;
      const bApproach = findAdjacentWalkableStep(f2Base, b0.pos);
      const f2Empty: RunState = {
        ...f2Base,
        floorTheme: { ruleId: 'stele_mist', turn: 0, steleBraziers: [] },
      };
      const f2Tick: RunState = clearFloorHazards(f2Base, bApproach.from);
      const f2IgniteBase: RunState = clearFloorHazards(f2Base, bApproach.from);

      // Prepare 4F surge variant (turn 2 on flooded tile -> wait triggers surge)
      const mask4 = f4Base.floorTheme!.corrodeTide!.floodedMask;
      const width4 = f4Base.dungeon.width;
      const dry4 = findWalkableTileMatching(f4Base, (x, y) => mask4[y * width4 + x] === false);
      const flooded4 = findWalkableTileMatching(f4Base, (x, y) => mask4[y * width4 + x] === true);
      const f4Calm = clearFloorHazards(f4Base, dry4);
      let f4SurgeReady = clearFloorHazards(f4Base, flooded4);
      f4SurgeReady = step(f4SurgeReady, { type: 'wait' }, CONTENT_PACK);
      f4SurgeReady = step(f4SurgeReady, { type: 'wait' }, CONTENT_PACK);

      const scenarios: readonly {
        readonly label: string;
        readonly state: RunState;
        readonly input: Parameters<typeof step>[1];
      }[] = [
        { label: '2F stele_mist (empty braziers)', state: f2Empty, input: { type: 'wait' } },
        { label: '2F stele_mist (tick braziers)', state: f2Tick, input: { type: 'wait' } },
        {
          label: '2F stele_mist (ignite brazier)',
          state: f2IgniteBase,
          input: { type: 'move', dir: bApproach.dir },
        },
        { label: '3F patrol_lantern', state: f3Base, input: { type: 'wait' } },
        { label: '4F corrode_tide (non-surge)', state: f4Calm, input: { type: 'wait' } },
        { label: '4F corrode_tide (surge)', state: f4SurgeReady, input: { type: 'wait' } },
        { label: '5F bell_echo', state: f5Base, input: { type: 'wait' } },
      ];

      for (const sc of scenarios) {
        const cleanNext = step(sc.state, sc.input, CONTENT_PACK);
        const cleanHash = stateHash(cleanNext);

        // (a) Own enumerable '__proto__' alone (no throwing getter)
        const protoOnly = withOwnProtoAndThrowingGetter(sc.state, { proto: true });
        const nextProto = step(protoOnly, sc.input, CONTENT_PACK);
        expect(Object.getPrototypeOf(nextProto), `${sc.label} (proto-only): prototype`).toBe(
          Object.prototype,
        );
        expect(
          Object.prototype.hasOwnProperty.call(nextProto, '__proto__'),
          `${sc.label} (proto-only): own __proto__ must be stripped`,
        ).toBe(false);
        expect('polluted' in nextProto, `${sc.label} (proto-only): no polluted prop`).toBe(false);
        const assignedProto = Object.assign({}, nextProto);
        expect(
          Object.getPrototypeOf(assignedProto),
          `${sc.label} (proto-only): Object.assign prototype`,
        ).toBe(Object.prototype);
        expect(
          'polluted' in assignedProto,
          `${sc.label} (proto-only): Object.assign no polluted prop`,
        ).toBe(false);
        expect(stateHash(nextProto), `${sc.label} (proto-only): hash parity`).toBe(cleanHash);

        // (b) Own enumerable '__proto__' + throwing own getter on state
        const hostile = withOwnProtoAndThrowingGetter(sc.state, {
          proto: true,
          throwingGetter: true,
        });
        let next!: RunState;
        expect(() => {
          next = step(hostile, sc.input, CONTENT_PACK);
        }, `${sc.label}: step with __proto__ and throwing getter must not throw`).not.toThrow();

        expect(Object.getPrototypeOf(next), `${sc.label}: prototype`).toBe(Object.prototype);
        expect(
          Object.prototype.hasOwnProperty.call(next, '__proto__'),
          `${sc.label}: own __proto__ must be stripped`,
        ).toBe(false);
        expect('polluted' in next, `${sc.label}: no polluted prop`).toBe(false);

        const assigned = Object.assign({}, next);
        expect(Object.getPrototypeOf(assigned), `${sc.label}: Object.assign prototype`).toBe(
          Object.prototype,
        );
        expect('polluted' in assigned, `${sc.label}: Object.assign no polluted prop`).toBe(false);

        expect(() => stateHash(next), `${sc.label}: stateHash must not throw`).not.toThrow();
        expect(stateHash(next), `${sc.label}: hash parity with clean state`).toBe(cleanHash);
      }
    });
  });

  describe('2F stele_mist interact single-read & safe sibling brazier lookup', () => {
    it('reads floorTheme.steleBraziers strictly once on interact and tolerates a throwing .id getter on a spent sibling brazier', () => {
      const f2Base = clearFloorHazards(descendToFloor(createThemedRun(14808), 2));
      const b0 = f2Base.floorTheme!.steleBraziers![0]!;
      const standing = clearFloorHazards(f2Base, b0.pos);

      const spentSibling: SteleBrazierNode = {
        ...b0,
        id: 'spent_sibling',
        pos: { x: 1, y: 1 },
        state: 'spent',
        turnsRemaining: 0,
      };
      Object.defineProperty(spentSibling, 'id', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('throwing sibling brazier id');
        },
      });

      const listWithHostileSibling: readonly SteleBrazierNode[] = [spentSibling, b0];
      let readCount = 0;
      const flippingTheme: FloorThemeRuntimeState = {
        ruleId: 'stele_mist',
        turn: 0,
      };
      Object.defineProperty(flippingTheme, 'steleBraziers', {
        enumerable: true,
        configurable: true,
        get() {
          readCount += 1;
          if (readCount === 1) {
            return listWithHostileSibling;
          }
          throw new Error('steleBraziers read more than once during interact');
        },
      });

      let afterInteract!: RunState;
      expect(() => {
        afterInteract = step(
          { ...standing, floorTheme: flippingTheme },
          { type: 'interact' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(readCount).toBe(1);
      const igniteEv = afterInteract.lastEvents.find((ev) => ev.type === 'stele_brazier_ignited');
      expect(igniteEv).toBeDefined();
      if (igniteEv?.type === 'stele_brazier_ignited') {
        expect(igniteEv.brazierId).toBe(b0.id);
        expect(igniteEv.lightRadius).toBe(b0.lightRadius);
      }
      expect(() => stateHash(afterInteract)).not.toThrow();
    });
  });

  describe('[R2][P1-1] 2F stele_mist duplicate-ID spent sibling isolation & strict finite-integer lightRadius/turnsRemaining', () => {
    it('ignores a duplicate-ID spent sibling ahead of the ignited unlit brazier on both move and interact', () => {
      const f2Base = clearFloorHazards(descendToFloor(createThemedRun(14811), 2));
      const b0 = f2Base.floorTheme!.steleBraziers![0]!;
      const approach = findAdjacentWalkableStep(f2Base, b0.pos);

      const dupSpentSibling: SteleBrazierNode = {
        ...b0,
        id: b0.id,
        pos: { x: 1, y: 1 },
        state: 'spent',
        turnsRemaining: 0,
        lightRadius: 2,
      };
      const dupList: readonly SteleBrazierNode[] = [dupSpentSibling, b0];

      // 1) Move onto b0
      const moveStart: RunState = {
        ...clearFloorHazards(f2Base, approach.from),
        floorTheme: {
          ruleId: 'stele_mist',
          turn: 0,
          steleBraziers: dupList,
        },
      };
      const afterMove = step(moveStart, { type: 'move', dir: approach.dir }, CONTENT_PACK);
      const moveEv = afterMove.lastEvents.find((ev) => ev.type === 'stele_brazier_ignited');
      expect(moveEv).toBeDefined();
      if (moveEv?.type === 'stele_brazier_ignited') {
        expect(moveEv.brazierId).toBe(b0.id);
        expect(moveEv.lightRadius).toBe(b0.lightRadius);
        expect(moveEv.durationTurns).toBe(6);
      }
      expect(() => stateHash(afterMove)).not.toThrow();

      // 2) Interact while standing on b0 with a throwing lightRadius/turnsRemaining duplicate-ID spent sibling
      const throwingDupSpent: SteleBrazierNode = {
        ...b0,
        id: b0.id,
        pos: { x: 1, y: 1 },
        state: 'spent',
        turnsRemaining: 0,
        lightRadius: 2,
      };
      Object.defineProperty(throwingDupSpent, 'lightRadius', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom duplicate spent lightRadius');
        },
      });
      Object.defineProperty(throwingDupSpent, 'turnsRemaining', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom duplicate spent turnsRemaining');
        },
      });
      const interactStart: RunState = {
        ...clearFloorHazards(f2Base, b0.pos),
        floorTheme: {
          ruleId: 'stele_mist',
          turn: 0,
          steleBraziers: [throwingDupSpent, b0],
        },
      };
      let afterInteract!: RunState;
      expect(() => {
        afterInteract = step(interactStart, { type: 'interact' }, CONTENT_PACK);
      }).not.toThrow();
      const interactEv = afterInteract.lastEvents.find((ev) => ev.type === 'stele_brazier_ignited');
      expect(interactEv).toBeDefined();
      if (interactEv?.type === 'stele_brazier_ignited') {
        expect(interactEv.brazierId).toBe(b0.id);
        expect(interactEv.lightRadius).toBe(b0.lightRadius);
        expect(interactEv.durationTurns).toBe(6);
      }
      expect(() => stateHash(afterInteract)).not.toThrow();
    });

    it('normalizes float 4.5 / NaN lightRadius and turnsRemaining to strict finite integers on ignite and tick', () => {
      const f2Base = clearFloorHazards(descendToFloor(createThemedRun(14812), 2));
      const b0 = f2Base.floorTheme!.steleBraziers![0]!;

      // 1) Float 4.5 lightRadius on ignite -> integer 4, zero float smuggling
      const floatBrazier: SteleBrazierNode = {
        ...b0,
        lightRadius: 4.5,
        alertRadius: 5.5,
      };
      const afterIgnite = step(
        {
          ...clearFloorHazards(f2Base, b0.pos),
          floorTheme: {
            ruleId: 'stele_mist',
            turn: 0,
            steleBraziers: [floatBrazier],
          },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
      const igniteEv = afterIgnite.lastEvents.find((ev) => ev.type === 'stele_brazier_ignited');
      expect(igniteEv).toBeDefined();
      if (igniteEv?.type === 'stele_brazier_ignited') {
        expect(Number.isInteger(igniteEv.lightRadius)).toBe(true);
        expect(igniteEv.lightRadius).toBe(4);
        expect(Number.isInteger(igniteEv.durationTurns)).toBe(true);
        expect(igniteEv.durationTurns).toBe(6);
      }
      const storedIgnited = afterIgnite.floorTheme?.steleBraziers?.[0];
      expect(storedIgnited).toBeDefined();
      expect(Number.isInteger(storedIgnited?.lightRadius)).toBe(true);
      expect(storedIgnited?.lightRadius).toBe(4);
      expect(Number.isInteger(storedIgnited?.alertRadius)).toBe(true);
      expect(storedIgnited?.alertRadius).toBe(5);
      expect(() => stateHash(afterIgnite)).not.toThrow();

      // 2) Float turnsRemaining/lightRadius & NaN fields on lit brazier tick -> strict integers, zero NaN/float
      const litFloatAndNan: readonly SteleBrazierNode[] = [
        {
          ...b0,
          state: 'lit',
          turnsRemaining: 4.5,
          lightRadius: 4.5,
          alertRadius: Number.NaN,
          roomId: 2.7,
        },
        {
          ...b0,
          id: `${b0.id}_nan`,
          pos: { x: b0.pos.x + 1, y: b0.pos.y },
          state: 'lit',
          turnsRemaining: Number.NaN,
          lightRadius: Number.NaN,
          alertRadius: -3,
        },
      ];
      const afterTick = step(
        {
          ...clearFloorHazards(f2Base),
          floorTheme: {
            ruleId: 'stele_mist',
            turn: 1,
            steleBraziers: litFloatAndNan,
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      const ticked = afterTick.floorTheme?.steleBraziers ?? [];
      expect(ticked.length).toBe(2);
      for (const node of ticked) {
        expect(Number.isInteger(node.turnsRemaining)).toBe(true);
        expect(Number.isInteger(node.lightRadius)).toBe(true);
        expect(Number.isInteger(node.alertRadius)).toBe(true);
        expect(Number.isInteger(node.roomId)).toBe(true);
      }
      expect(ticked[0]?.turnsRemaining).toBe(3);
      expect(ticked[0]?.lightRadius).toBe(4);
      expect(ticked[0]?.alertRadius).toBe(7);
      expect(ticked[1]?.state).toBe('spent');
      expect(ticked[1]?.turnsRemaining).toBe(0);
      expect(ticked[1]?.lightRadius).toBe(6);
      expect(() => stateHash(afterTick)).not.toThrow();
    });
  });

  describe('[R2][P1-2] 4F corrode_tide element getters, stray own keys, Proxy length-flip, and single-pass surge check', () => {
    it('rejects element getters on floodedMask without invoking them, preventing surge skip and stateHash crash', () => {
      const f4Raw = descendToFloor(createThemedRun(14813), 4);
      const validMask = f4Raw.floorTheme!.corrodeTide!.floodedMask;
      const width = f4Raw.dungeon.width;
      const floodedTile = findWalkableTileMatching(
        f4Raw,
        (x, y) => validMask[y * width + x] === true,
      );
      const playerIdx = floodedTile.y * width + floodedTile.x;

      let f4Warning = clearFloorHazards(f4Raw, floodedTile);
      f4Warning = step(f4Warning, { type: 'wait' }, CONTENT_PACK);
      f4Warning = step(f4Warning, { type: 'wait' }, CONTENT_PACK);
      expect(f4Warning.floorTheme?.turn).toBe(2);
      const hpBefore = f4Warning.party.members[0]!.hp;

      // 1) Element getter at playerIdx that flips true -> false on 2nd read (would skip surge if accepted!)
      let playerGetterCalls = 0;
      const flippingGetterMask = [...validMask];
      Object.defineProperty(flippingGetterMask, playerIdx, {
        enumerable: true,
        configurable: true,
        get() {
          playerGetterCalls += 1;
          return playerGetterCalls === 1;
        },
      });
      const afterFlipGetter = step(
        {
          ...f4Warning,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 2,
            corrodeTide: {
              period: 4,
              turn: 2,
              phase: 'warning',
              floodedMask: flippingGetterMask,
            },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(playerGetterCalls).toBe(0);
      expect(afterFlipGetter.floorTheme?.corrodeTide?.phase).toBe('surge');
      expect(afterFlipGetter.floorTheme?.corrodeTide?.floodedMask).not.toBe(flippingGetterMask);
      expect(afterFlipGetter.party.members[0]!.hp).toBe(hpBefore - 6);
      expect(afterFlipGetter.lastEvents.some((ev) => ev.type === 'corrode_tide_surge')).toBe(true);
      expect(() => stateHash(afterFlipGetter)).not.toThrow();

      // 2) Element getter at index 0 that returns false on read 1 and throws on read 2 (would crash stateHash!)
      let throwGetterCalls = 0;
      const secondReadThrowMask = [...validMask];
      Object.defineProperty(secondReadThrowMask, 0, {
        enumerable: true,
        configurable: true,
        get() {
          throwGetterCalls += 1;
          if (throwGetterCalls === 1) return false;
          throw new Error('boom on 2nd read of floodedMask[0]');
        },
      });
      const afterSecondThrow = step(
        {
          ...f4Warning,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 2,
            corrodeTide: {
              period: 4,
              turn: 2,
              phase: 'warning',
              floodedMask: secondReadThrowMask,
            },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(throwGetterCalls).toBe(0);
      expect(afterSecondThrow.floorTheme?.corrodeTide?.floodedMask).not.toBe(secondReadThrowMask);
      expect(() => stateHash(afterSecondThrow)).not.toThrow();
    });

    it('rejects stray own keys on floodedMask and recovers from Proxy length-flip / lying get trap without floodedMask: [] corruption', () => {
      const f4 = clearFloorHazards(descendToFloor(createThemedRun(14814), 4));
      const validMask = f4.floorTheme!.corrodeTide!.floodedMask;
      const expectedTiles = validMask.length;

      // 1) Stray enumerable key on floodedMask
      const strayKeyMask = [...validMask] as boolean[] & { extra?: number };
      strayKeyMask.extra = 1;
      const afterStray = step(
        {
          ...f4,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 0,
            corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: strayKeyMask },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      const strayOutMask = afterStray.floorTheme?.corrodeTide?.floodedMask;
      expect(strayOutMask).not.toBe(strayKeyMask);
      expect(strayOutMask?.length).toBe(expectedTiles);
      expect(Object.keys(strayOutMask!).length).toBe(expectedTiles);
      expect(() => stateHash(afterStray)).not.toThrow();

      // 2) Proxy whose length flips from expectedTiles -> 100_000_000 on 2nd read (would corrupt floodedMask to []!)
      let lenReads = 0;
      const lengthFlipProxy = new Proxy([...validMask], {
        get(target, prop, receiver) {
          if (prop === 'length') {
            lenReads += 1;
            return lenReads === 1 ? target.length : 100_000_000;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const afterLenFlip = step(
        {
          ...f4,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 0,
            corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: lengthFlipProxy },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      const lenFlipMask = afterLenFlip.floorTheme?.corrodeTide?.floodedMask;
      expect(lenFlipMask).not.toBe(lengthFlipProxy);
      expect(lenFlipMask?.length).toBe(expectedTiles);
      expect(lenFlipMask?.every((v) => v === true || v === false)).toBe(true);
      expect(() => stateHash(afterLenFlip)).not.toThrow();

      // 3) Proxy whose [[Get]] throws on index 0 while getOwnPropertyDescriptor returns valid data prop
      const lyingGetProxy = new Proxy([...validMask], {
        get(target, prop, receiver) {
          if (prop === '0') {
            throw new Error('boom on Proxy [[Get]] 0');
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const afterLyingGet = step(
        {
          ...f4,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 0,
            corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: lyingGetProxy },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(afterLyingGet.floorTheme?.corrodeTide?.floodedMask !== lyingGetProxy).toBe(true);
      expect(afterLyingGet.floorTheme?.corrodeTide?.floodedMask.length).toBe(expectedTiles);
      expect(() => stateHash(afterLyingGet)).not.toThrow();

      // 4) Positive control: clean non-hostile dense boolean array preserves exact reference identity
      const cleanNext = step(f4, { type: 'wait' }, CONTENT_PACK);
      expect(cleanNext.floorTheme?.corrodeTide?.floodedMask).toBe(validMask);
    });
  });

  describe('[R2][P1-3] 2F steleBraziers & 3F patrolLanterns snapshotting and single-read .length in interact', () => {
    it('strips revoked/sparse/NaN/corrupt 2F steleBraziers entries and reads .length strictly once during interact', () => {
      const f2Base = clearFloorHazards(descendToFloor(createThemedRun(14815), 2));
      const b0 = f2Base.floorTheme!.steleBraziers![0]!;

      // 1) Mixed array with revoked Proxy, sparse hole, null, NaN pos, and valid b0 -> clean snapshot, stateHash succeeds
      const revokedEntry = Proxy.revocable<Record<string, unknown>>({}, {});
      revokedEntry.revoke();
      const dirtyBraziers = new Array<unknown>(5);
      dirtyBraziers[0] = revokedEntry.proxy;
      // index 1 intentionally sparse hole
      dirtyBraziers[2] = null;
      dirtyBraziers[3] = { ...b0, id: 'bad_nan_pos', pos: { x: Number.NaN, y: 1 } };
      dirtyBraziers[4] = b0;

      let afterWait!: RunState;
      expect(() => {
        afterWait = step(
          {
            ...clearFloorHazards(f2Base),
            floorTheme: {
              ruleId: 'stele_mist',
              turn: 0,
              steleBraziers: dirtyBraziers as readonly SteleBrazierNode[],
            },
          },
          { type: 'wait' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(afterWait.floorTheme?.steleBraziers?.length).toBe(1);
      expect(afterWait.floorTheme?.steleBraziers?.[0]?.id).toBe(b0.id);
      expect(() => stateHash(afterWait)).not.toThrow();

      // 2) Single-read .length Proxy on steleBraziers during case 'interact' (prevents 5x .length TOCTOU)
      let lengthReads = 0;
      const singleLenBraziers = new Proxy<SteleBrazierNode[]>([b0], {
        get(target, prop, receiver) {
          if (prop === 'length') {
            lengthReads += 1;
            if (lengthReads > 1) {
              throw new Error(`steleBraziers.length read ${lengthReads} times during interact`);
            }
            return target.length;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      let afterInteract!: RunState;
      expect(() => {
        afterInteract = step(
          {
            ...clearFloorHazards(f2Base, b0.pos),
            floorTheme: {
              ruleId: 'stele_mist',
              turn: 0,
              steleBraziers: singleLenBraziers,
            },
          },
          { type: 'interact' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(lengthReads).toBe(1);
      expect(afterInteract.lastEvents.some((ev) => ev.type === 'stele_brazier_ignited')).toBe(true);
      expect(() => stateHash(afterInteract)).not.toThrow();
    });

    it('snapshots 3F patrolLanterns cleanly: drops revoked/sparse/null/corrupt/huge-route entries and normalizes float/NaN fields', () => {
      const f3 = clearFloorHazards(descendToFloor(createThemedRun(14816), 3));
      const baseLantern = f3.floorTheme!.patrolLanterns![0]!;

      const revokedLantern = Proxy.revocable<Record<string, unknown>>({}, {});
      revokedLantern.revoke();
      const hugeSparseRoute = new Array<Point>(100_000_000);
      hugeSparseRoute[0] = baseLantern.route[0]!;

      const dirtyLanterns = new Array<unknown>(7);
      dirtyLanterns[0] = revokedLantern.proxy;
      // index 1 intentionally sparse hole
      dirtyLanterns[2] = null;
      dirtyLanterns[3] = { id: 'bad_empty_route', route: [], routeIndex: Number.NaN, lightRadius: Number.NaN };
      dirtyLanterns[4] = { id: 'bad_huge_route', route: hugeSparseRoute, routeIndex: 0, lightRadius: 3 };
      dirtyLanterns[5] = {
        ...baseLantern,
        id: 'normalized_float_nan',
        routeIndex: Number.NaN,
        lightRadius: 4.5,
      };
      dirtyLanterns[6] = baseLantern;

      const startMs = performance.now();
      let afterWait!: RunState;
      expect(() => {
        afterWait = step(
          {
            ...f3,
            floorTheme: {
              ruleId: 'patrol_lantern',
              turn: 0,
              patrolLanterns: dirtyLanterns as readonly PatrolLanternNode[],
            },
          },
          { type: 'wait' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(performance.now() - startMs).toBeLessThan(1000);

      const outLanterns = afterWait.floorTheme?.patrolLanterns ?? [];
      expect(outLanterns.length).toBe(2);
      expect(outLanterns[0]?.id).toBe('normalized_float_nan');
      expect(outLanterns[0]?.routeIndex).toBe(1 % baseLantern.route.length);
      expect(outLanterns[0]?.lightRadius).toBe(4);
      expect(outLanterns[1]?.id).toBe(baseLantern.id);
      expect(outLanterns[1]?.routeIndex).toBe((baseLantern.routeIndex + 1) % baseLantern.route.length);
      expect(() => stateHash(afterWait)).not.toThrow();
    });
  });

  describe('[R2][P2-1] advanceFloorThemeStep currentTheme === null early-return hardening', () => {
    it('strips a revoked-Proxy data property floorTheme and unsafe own keys when floorThemeMode === true', () => {
      const f2 = clearFloorHazards(descendToFloor(createThemedRun(14817), 2));

      // 1) Revoked Proxy as a plain DATA property on state.floorTheme
      const revokedTheme = Proxy.revocable<Record<string, unknown>>({}, {});
      revokedTheme.revoke();
      const withRevokedDataTheme: RunState = {
        ...f2,
        floorThemeMode: true,
        floorTheme: revokedTheme.proxy as unknown as FloorThemeRuntimeState,
      };
      for (const input of [{ type: 'wait' }, { type: 'interact' }] as const) {
        let next!: RunState;
        expect(() => {
          next = step(withRevokedDataTheme, input, CONTENT_PACK);
        }, `revoked data floorTheme on ${input.type}`).not.toThrow();
        expect(next.floorTheme, `revoked data floorTheme stripped on ${input.type}`).toBeUndefined();
        expect(
          Object.prototype.hasOwnProperty.call(next, 'floorTheme'),
          `no own floorTheme key after strip on ${input.type}`,
        ).toBe(false);
        expect(() => stateHash(next), `stateHash after ${input.type}`).not.toThrow();
      }

      // 2) currentTheme === null (floorTheme: undefined) with own __proto__ and throwing own getter on state
      const hostileNullThemeState = withOwnProtoAndThrowingGetter(
        { ...f2, floorThemeMode: true, floorTheme: undefined },
        { proto: true, throwingGetter: true },
      );
      let afterNullTheme!: RunState;
      expect(() => {
        afterNullTheme = step(hostileNullThemeState, { type: 'wait' }, CONTENT_PACK);
      }).not.toThrow();
      expect(Object.getPrototypeOf(afterNullTheme)).toBe(Object.prototype);
      expect(Object.prototype.hasOwnProperty.call(afterNullTheme, '__proto__')).toBe(false);
      expect(Object.getPrototypeOf(Object.assign({}, afterNullTheme))).toBe(Object.prototype);
      expect(() => stateHash(afterNullTheme)).not.toThrow();
    });
  });

  describe('[R3][P1-1] 4F corrode_tide transparent Proxy isolation (A1–A6) with sim-owned WeakSet identity preservation', () => {
    it('isolates all 6 transparent Proxy floodedMask exploits (A1–A6) while preserving sim-owned validMask identity', () => {
      const f4Raw = descendToFloor(createThemedRun(14818), 4);
      const validMask = f4Raw.floorTheme!.corrodeTide!.floodedMask;
      const expectedTiles = validMask.length;
      const width = f4Raw.dungeon.width;
      const floodedTile = findWalkableTileMatching(
        f4Raw,
        (x, y) => validMask[y * width + x] === true,
      );
      const playerIdx = floodedTile.y * width + floodedTile.x;

      const f4Base = clearFloorHazards(f4Raw, floodedTile);
      let f4Warning = step(f4Base, { type: 'wait' }, CONTENT_PACK);
      f4Warning = step(f4Warning, { type: 'wait' }, CONTENT_PACK);
      expect(f4Warning.floorTheme?.turn).toBe(2);

      // (A1) get('0') throws on read #2 -> stateHash(next) must not throw
      let a1Reads = 0;
      const a1Proxy = new Proxy([...validMask], {
        get(target, prop, receiver) {
          if (prop === '0') {
            a1Reads += 1;
            if (a1Reads >= 2) {
              throw new Error('A1 boom on read #2');
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const afterA1 = step(
        {
          ...f4Base,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 0,
            corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: a1Proxy },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(afterA1.floorTheme?.corrodeTide?.floodedMask !== a1Proxy).toBe(true);
      expect(afterA1.floorTheme?.corrodeTide?.floodedMask.length).toBe(expectedTiles);
      expect(() => stateHash(afterA1)).not.toThrow();

      // (A2) Proxy.revocable revokes itself on 3rd .length read -> stateHash(next) must not throw
      let a2LenReads = 0;
      const a2Rev = Proxy.revocable([...validMask], {
        get(target, prop, receiver) {
          if (prop === 'length') {
            a2LenReads += 1;
            if (a2LenReads === 3) {
              a2Rev.revoke();
              return target.length;
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const afterA2 = step(
        {
          ...f4Base,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 0,
            corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: a2Rev.proxy },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(afterA2.floorTheme?.corrodeTide?.floodedMask !== a2Rev.proxy).toBe(true);
      expect(afterA2.floorTheme?.corrodeTide?.floodedMask.length).toBe(expectedTiles);
      expect(() => stateHash(afterA2)).not.toThrow();

      // (A3) get('0') alternates false/true after read #1 -> stateHash(next) must stay deterministic
      let a3Reads = 0;
      const a3Proxy = new Proxy([...validMask], {
        get(target, prop, receiver) {
          if (prop === '0') {
            a3Reads += 1;
            if (a3Reads >= 2) {
              return a3Reads % 2 === 0;
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const afterA3 = step(
        {
          ...f4Base,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 0,
            corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: a3Proxy },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(afterA3.floorTheme?.corrodeTide?.floodedMask !== a3Proxy).toBe(true);
      expect(stateHash(afterA3)).toBe(stateHash(afterA3));

      // (A4) get('length') returns 1e8 on 4th read -> stateHash(next) must not throw RangeError
      let a4LenReads = 0;
      const a4Proxy = new Proxy([...validMask], {
        get(target, prop, receiver) {
          if (prop === 'length') {
            a4LenReads += 1;
            if (a4LenReads >= 4) {
              return 100_000_000;
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const afterA4 = step(
        {
          ...f4Base,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 0,
            corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: a4Proxy },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(afterA4.floorTheme?.corrodeTide?.floodedMask !== a4Proxy).toBe(true);
      expect(afterA4.floorTheme?.corrodeTide?.floodedMask.length).toBe(expectedTiles);
      expect(() => stateHash(afterA4)).not.toThrow();

      // (A5) get('0') returns NaN on read #2 -> stateHash(next) must not throw RangeError
      let a5Reads = 0;
      const a5Proxy = new Proxy([...validMask], {
        get(target, prop, receiver) {
          if (prop === '0') {
            a5Reads += 1;
            if (a5Reads >= 2) {
              return Number.NaN;
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const afterA5 = step(
        {
          ...f4Base,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 0,
            corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: a5Proxy },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(afterA5.floorTheme?.corrodeTide?.floodedMask !== a5Proxy).toBe(true);
      expect(() => stateHash(afterA5)).not.toThrow();

      // (A6) get(String(playerIdx)) mutates target[playerIdx] = false after returning true on surge turn
      const a6Target = [...validMask];
      expect(a6Target[playerIdx]).toBe(true);
      const a6Proxy = new Proxy(a6Target, {
        get(target, prop, receiver) {
          if (prop === String(playerIdx)) {
            const val = target[playerIdx];
            target[playerIdx] = false;
            return val;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const hpBeforeA6 = f4Warning.party.members[0]!.hp;
      const afterA6 = step(
        {
          ...f4Warning,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 2,
            corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: a6Proxy },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(afterA6.floorTheme?.corrodeTide?.floodedMask !== a6Proxy).toBe(true);
      expect(afterA6.floorTheme?.corrodeTide?.phase).toBe('surge');
      expect(afterA6.lastEvents.some((ev) => ev.type === 'corrode_tide_surge')).toBe(true);
      expect(afterA6.party.members[0]!.hp).toBe(hpBeforeA6 - 6);
      expect(afterA6.floorTheme?.corrodeTide?.floodedMask[playerIdx]).toBe(true);
      expect(() => stateHash(afterA6)).not.toThrow();

      // Positive control: sim-owned validMask preserves exact reference identity (r77:448),
      // while wrapping that exact sim-owned validMask in a Proxy is still cloned/isolated!
      const cleanNext = step(f4Base, { type: 'wait' }, CONTENT_PACK);
      expect(cleanNext.floorTheme?.corrodeTide?.floodedMask).toBe(validMask);

      const wrappedSimOwnedProxy = new Proxy(validMask, {});
      const afterWrapped = step(
        {
          ...f4Base,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 0,
            corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: wrappedSimOwnedProxy },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(afterWrapped.floorTheme?.corrodeTide?.floodedMask !== wrappedSimOwnedProxy).toBe(true);
      expect(afterWrapped.floorTheme?.corrodeTide?.floodedMask).toEqual(validMask);
      expect(stateHash(afterWrapped)).toBe(stateHash(cleanNext));
    });
  });

  describe('[R3][P2-1] case interact fallthrough self-revoking floorTheme Proxy isolation', () => {
    it('strips a Proxy floorTheme that revokes itself during ruleId/steleBraziers/courtyardHearths reads on no-op interact', () => {
      const f2 = clearFloorHazards(descendToFloor(createThemedRun(14819), 2));
      const f1 = clearFloorHazards(createThemedRun(14820));

      // (B1) Revokes itself AND throws on ruleId read during interact
      const b1Rev = Proxy.revocable<Record<string, unknown>>(
        { ruleId: 'stele_mist', turn: 0 },
        {
          get(target, prop, receiver) {
            if (prop === 'ruleId') {
              b1Rev.revoke();
              throw new Error('B1 revoked on ruleId');
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      );
      let afterB1!: RunState;
      expect(() => {
        afterB1 = step(
          {
            ...f2,
            floorThemeMode: true,
            floorTheme: b1Rev.proxy as unknown as FloorThemeRuntimeState,
          },
          { type: 'interact' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(afterB1.floorTheme).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(afterB1, 'floorTheme')).toBe(false);
      expect(() => stateHash(afterB1)).not.toThrow();

      // (B2) Revokes itself WITHOUT throwing when returning 'stele_mist' on ruleId read
      const b2Rev = Proxy.revocable<Record<string, unknown>>(
        { ruleId: 'stele_mist', turn: 0, steleBraziers: [] },
        {
          get(target, prop, receiver) {
            if (prop === 'ruleId') {
              b2Rev.revoke();
              return 'stele_mist';
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      );
      let afterB2!: RunState;
      expect(() => {
        afterB2 = step(
          {
            ...f2,
            floorThemeMode: true,
            floorTheme: b2Rev.proxy as unknown as FloorThemeRuntimeState,
          },
          { type: 'interact' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(afterB2.floorTheme).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(afterB2, 'floorTheme')).toBe(false);
      expect(() => stateHash(afterB2)).not.toThrow();

      // (B3) Revokes itself WITHOUT throwing when returning [] on courtyardHearths read (1F fallthrough)
      const b3Rev = Proxy.revocable<Record<string, unknown>>(
        { ruleId: 'standard_lantern', turn: 0, courtyardHearths: [] },
        {
          get(target, prop, receiver) {
            if (prop === 'courtyardHearths') {
              b3Rev.revoke();
              return [];
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      );
      let afterB3!: RunState;
      expect(() => {
        afterB3 = step(
          {
            ...f1,
            floorThemeMode: true,
            floorTheme: b3Rev.proxy as unknown as FloorThemeRuntimeState,
          },
          { type: 'interact' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(afterB3.floorTheme).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(afterB3, 'floorTheme')).toBe(false);
      expect(() => stateHash(afterB3)).not.toThrow();
    });
  });

  describe('Normal valid 1F–5F step parity (0 drift)', () => {
    it('maintains bit-for-bit determinism and JSON round-trip stateHash invariance across all 5 floor themes', () => {
      let runA = createThemedRun(14809);
      let runB = createThemedRun(14809);
      const expectedRules = [
        'standard_lantern',
        'stele_mist',
        'patrol_lantern',
        'corrode_tide',
        'bell_echo',
      ] as const;

      for (let floor = 1; floor <= 5; floor += 1) {
        if (floor > 1) {
          runA = descendToFloor(runA, floor);
          runB = descendToFloor(runB, floor);
        }
        runA = clearFloorHazards(runA);
        runB = clearFloorHazards(runB);

        expect(runA.floorTheme?.ruleId).toBe(expectedRules[floor - 1]);
        expect(stateHash(runA)).toBe(stateHash(runB));

        for (let t = 0; t < 4; t += 1) {
          runA = step(runA, { type: 'wait' }, CONTENT_PACK);
          runB = step(runB, { type: 'wait' }, CONTENT_PACK);
          expect(runA.floorTheme?.turn).toBe(t + 1);
          expect(stateHash(runA)).toBe(stateHash(runB));
          expect(stateHash(JSON.parse(JSON.stringify(runA)) as RunState)).toBe(stateHash(runA));
        }
      }
    });
  });
});
