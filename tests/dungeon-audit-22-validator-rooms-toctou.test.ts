import { describe, expect, it } from 'vitest';
import {
  computeVisible,
  generateDungeonFloor,
  validateDungeonFloor,
  type AltarNode,
  type DungeonConfig,
  type DungeonFloor,
  type EliteTrialNode,
  type EncounterNode,
  type Point,
  type Room,
  type RoomKind,
  type TileKind,
  type TrapNode,
  type VaultNode,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

function makeGrid(rows: readonly string[]): {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
} {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') tiles.push('wall');
      else if (ch === '>') tiles.push('stairs_down');
      else if (ch === ',') tiles.push('corridor');
      else tiles.push('floor');
    }
  }
  return { width, height, tiles };
}

function makeEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'night_hound',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
  };
}

function buildFloorFromAscii(
  rows: readonly string[],
  playerPos: Point,
  stairsPos: Point,
  rooms: readonly Room[],
  overrides: Partial<DungeonFloor> = {},
): DungeonFloor {
  const { width, height, tiles } = makeGrid(rows);
  const visionRadius = overrides.visionRadius ?? 7;
  const visible =
    overrides.visible ?? computeVisible(width, height, tiles, playerPos, visionRadius);
  const explored = overrides.explored ?? visible.slice();
  return {
    width,
    height,
    floorIndex: overrides.floorIndex ?? 1,
    isBossFloor: overrides.isBossFloor ?? false,
    stairsUnlocked: overrides.stairsUnlocked ?? true,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    encounters: overrides.encounters ?? [],
    shrines: overrides.shrines ?? [],
    ...(overrides.sanctuaries !== undefined ? { sanctuaries: overrides.sanctuaries } : {}),
    ...(overrides.vaults !== undefined ? { vaults: overrides.vaults } : {}),
    ...(overrides.altars !== undefined ? { altars: overrides.altars } : {}),
    ...(overrides.eliteTrials !== undefined ? { eliteTrials: overrides.eliteTrials } : {}),
    ...(overrides.traps !== undefined ? { traps: overrides.traps } : {}),
    ...(overrides.secretRooms !== undefined ? { secretRooms: overrides.secretRooms } : {}),
    visionRadius,
    visible,
    explored,
  };
}

function cloneWithGetter<T extends object, K extends keyof T>(
  target: T,
  key: K,
  getter: () => T[K],
): T {
  const copy = { ...target };
  Object.defineProperty(copy, key, {
    enumerable: true,
    configurable: true,
    get: getter,
  });
  return copy;
}

function makePointWithGetters(getX: () => number, getY: () => number): Point {
  const pt = {} as { x: number; y: number };
  Object.defineProperty(pt, 'x', {
    enumerable: true,
    configurable: true,
    get: getX,
  });
  Object.defineProperty(pt, 'y', {
    enumerable: true,
    configurable: true,
    get: getY,
  });
  return pt;
}

describe('[WORLD-AUD-2.2][P2] Validator floor.rooms single-snapshot TOCTOU safety, crash guards & Step 10 floorIndexValid gate', () => {
  const simpleRows = [
    '#############',
    '#...#####...#',
    '#...,,,,,.>.#',
    '#...#####...#',
    '#############',
  ] as const;

  const simpleRooms: readonly Room[] = [
    { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
    { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
  ];

  describe('1. Crash guards: non-array rooms, invalid room elements, and invalid room.center never throw TypeError', () => {
    it('rejects null, undefined, primitive, and plain-object floor.rooms cleanly with { ok: false } and zero TypeError', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      expect(validateDungeonFloor(base).ok).toBe(true);

      const badRoomArrays: ReadonlyArray<{ readonly label: string; readonly value: unknown }> = [
        { label: 'null', value: null },
        { label: 'undefined', value: undefined },
        { label: 'number 42', value: 42 },
        { label: 'string "rooms"', value: 'rooms' },
        { label: 'plain object {}', value: {} },
      ];

      for (const { label, value } of badRoomArrays) {
        let threw: unknown = null;
        let res: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          res = validateDungeonFloor({
            ...base,
            rooms: value as readonly Room[],
          });
        } catch (err) {
          threw = err;
        }
        expect(threw, `rooms=${label} must not throw`).toBeNull();
        expect(res?.ok, `rooms=${label} must fail validation`).toBe(false);
        expect(res?.metrics.roomCount, `rooms=${label} roomCount`).toBe(0);
        expect(
          res?.errors.some((e) => e.includes('Invalid rooms: expected array')),
          `rooms=${label} must report invalid rooms array, got: ${res?.errors.join(' | ') ?? ''}`,
        ).toBe(true);
      }
    });

    it('rejects null, undefined, sparse holes, primitives, and nested arrays inside floor.rooms cleanly with zero TypeError', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );

      const badElements: ReadonlyArray<{ readonly label: string; readonly value: unknown }> = [
        { label: 'null', value: null },
        { label: 'undefined', value: undefined },
        { label: 'number 42', value: 42 },
        { label: 'string "room"', value: 'room' },
        { label: 'nested array []', value: [] },
      ];

      for (const { label, value } of badElements) {
        // Standalone single invalid element
        let threwSingle: unknown = null;
        let resSingle: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          resSingle = validateDungeonFloor({
            ...base,
            rooms: [value as Room],
          });
        } catch (err) {
          threwSingle = err;
        }
        expect(threwSingle, `rooms=[${label}] must not throw`).toBeNull();
        expect(resSingle?.ok, `rooms=[${label}] must fail`).toBe(false);
        expect(
          resSingle?.errors.some((e) => e.includes('Room at index 0 is invalid')),
          `rooms=[${label}] expected invalid room error, got: ${resSingle?.errors.join(' | ') ?? ''}`,
        ).toBe(true);

        // Mixed with otherwise valid spawn & stairs rooms (must NOT silently skip!)
        let threwMixed: unknown = null;
        let resMixed: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          resMixed = validateDungeonFloor({
            ...base,
            rooms: [simpleRooms[0] as Room, value as Room, simpleRooms[1] as Room],
          });
        } catch (err) {
          threwMixed = err;
        }
        expect(threwMixed, `mixed rooms with ${label} must not throw`).toBeNull();
        expect(resMixed?.ok, `mixed rooms with ${label} must fail`).toBe(false);
        expect(
          resMixed?.errors.some((e) => e.includes('Room at index 1 is invalid')),
          `mixed rooms with ${label} expected index 1 error, got: ${resMixed?.errors.join(' | ') ?? ''}`,
        ).toBe(true);
      }

      // Sparse array hole
      const sparseRooms = new Array<Room>(2);
      sparseRooms[0] = simpleRooms[0] as Room;
      // index 1 intentionally left as sparse hole
      const sparseRes = validateDungeonFloor({
        ...base,
        rooms: sparseRooms,
      });
      expect(sparseRes.ok).toBe(false);
      expect(
        sparseRes.errors.some((e) => e.includes('Room at index 1 is invalid')),
        `sparse room hole expected error, got: ${sparseRes.errors.join(' | ')}`,
      ).toBe(true);
    });

    it('rejects null, undefined, primitive, and array room.center cleanly with zero TypeError across Steps 3-10 (including traps + elite bypass)', () => {
      // Floor with active trap + elite room so Steps 3, 5, 6 (trap-free bypass), 9 (elite bypass), and 10 all run.
      const richRows = [
        '###############',
        '#...#######...#',
        '#...,,,,,,,.>.#',
        '#...###,###...#',
        '##,####,#######',
        '##,,,#...######',
        '####,#...######',
        '####,#...######',
        '####,,,,,,,####',
        '###############',
      ] as const;

      const richRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        { id: 2, x: 6, y: 5, width: 3, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
      ];

      const trap: TrapNode = {
        id: 'trap_1',
        pos: { x: 4, y: 5 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: true,
      };
      const trial: EliteTrialNode = {
        id: 'trial_1',
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        pos: { x: 7, y: 6 },
        resolved: false,
      };

      const base = buildFloorFromAscii(
        richRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        richRooms,
        { traps: [trap], eliteTrials: [trial] },
      );

      const badCenters: ReadonlyArray<{ readonly label: string; readonly value: unknown }> = [
        { label: 'null', value: null },
        { label: 'undefined', value: undefined },
        { label: 'number 42', value: 42 },
        { label: 'string "2,2"', value: '2,2' },
        { label: 'empty array []', value: [] },
      ];

      for (const { label, value } of badCenters) {
        const mutatedRooms = richRooms.map((r) => ({
          ...r,
          center: value as Point,
        }));
        let threw: unknown = null;
        let res: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          res = validateDungeonFloor({
            ...base,
            rooms: mutatedRooms,
          });
        } catch (err) {
          threw = err;
        }
        expect(threw, `room.center=${label} must not throw`).toBeNull();
        expect(res?.ok, `room.center=${label} must fail`).toBe(false);
        expect(
          res?.errors.some((e) => e.includes('Room #0 center is invalid')),
          `room.center=${label} must report Room #0 center is invalid, got: ${res?.errors.join(' | ') ?? ''}`,
        ).toBe(true);
      }

      // Preserve exact error format when room.center IS a plain object outside room bounds
      const outsideCenterRes = validateDungeonFloor({
        ...base,
        rooms: [
          { ...(richRooms[0] as Room), center: { x: 99, y: 99 } },
          richRooms[1] as Room,
          richRooms[2] as Room,
        ],
      });
      expect(outsideCenterRes.ok).toBe(false);
      expect(outsideCenterRes.errors).toContain(
        'Room #0 center (99, 99) lies outside room bounds',
      );
    });

    it('handles Symbol room.id and room.kind without throwing TypeError during error formatting', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      const symRoom: Room = {
        id: Symbol('room_id') as unknown as number,
        x: 1,
        y: 1,
        width: 3,
        height: 3,
        center: null as unknown as Point,
        kind: Symbol('room_kind') as unknown as RoomKind,
      };
      let threw: unknown = null;
      let res: ReturnType<typeof validateDungeonFloor> | undefined;
      try {
        res = validateDungeonFloor({
          ...base,
          rooms: [symRoom, simpleRooms[1] as Room],
        });
      } catch (err) {
        threw = err;
      }
      expect(threw).toBeNull();
      expect(res?.ok).toBe(false);
      expect(res?.errors.some((e) => e.includes('non-integer id'))).toBe(true);
      expect(res?.errors.some((e) => e.includes('invalid kind'))).toBe(true);
      expect(res?.errors.some((e) => e.includes('center is invalid'))).toBe(true);
    });
  });

  describe('2. Adversarial getter TOCTOU blocking across Steps 3-10', () => {
    it('reads floor.rooms and rooms[i] once so swapping an overlapping room out before the overlap loop cannot bypass Step 3 overlap detection', () => {
      const wideRows = [
        '#############',
        '#...........#',
        '#.........>.#',
        '#...........#',
        '#############',
      ] as const;

      const room0: Room = {
        id: 0,
        x: 1,
        y: 1,
        width: 5,
        height: 3,
        center: { x: 2, y: 2 },
        kind: 'spawn',
      };
      // Overlaps room0 on x=4..5
      const overlappingRoom1: Room = {
        id: 1,
        x: 4,
        y: 1,
        width: 8,
        height: 3,
        center: { x: 10, y: 2 },
        kind: 'stairs',
      };
      // Disjoint from room0
      const disjointRoom1: Room = {
        id: 1,
        x: 8,
        y: 1,
        width: 4,
        height: 3,
        center: { x: 10, y: 2 },
        kind: 'stairs',
      };

      const base = buildFloorFromAscii(
        wideRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        [room0, disjointRoom1],
      );
      expect(validateDungeonFloor(base).ok).toBe(true);
      expect(
        validateDungeonFloor({ ...base, rooms: [room0, overlappingRoom1] }).errors.some(
          (e) => e.includes('Room #0 overlaps room #1'),
        ),
      ).toBe(true);

      let roomsTopCalls = 0;
      let idx1Calls = 0;
      const sneakyRooms: Room[] = [room0, overlappingRoom1];
      Object.defineProperty(sneakyRooms, '1', {
        enumerable: true,
        configurable: true,
        get: () => {
          idx1Calls++;
          // Read #1 (Step 3 first loop) returns overlappingRoom1; reads #2+ (Step 3 overlap loop) swap to disjointRoom1!
          return idx1Calls === 1 ? overlappingRoom1 : disjointRoom1;
        },
      });

      const toctouFloor = cloneWithGetter(base, 'rooms', () => {
        roomsTopCalls++;
        return sneakyRooms;
      });

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('Room #0 overlaps room #1')),
        `rooms[1] TOCTOU swap must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(roomsTopCalls).toBe(1);
      expect(idx1Calls).toBe(1);
    });

    it('reads room.width once so shrinking spawnRoom.width after Step 3/4 cannot bypass Step 6 spawn-room trap prohibition', () => {
      // Two-corridor loop so a trap at (3,2) is only invalid because (3,2) lies inside spawnRoom (x=1..3).
      const loopRows = [
        '#############',
        '#...#####...#',
        '#...,,,,,.>.#',
        '#...#####...#',
        '##,#######,##',
        '##,,,,,,,,,##',
        '#############',
      ] as const;

      const trapInSpawnEdge: TrapNode = {
        id: 'trap_spawn_edge',
        pos: { x: 3, y: 2 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: true,
      };

      const base = buildFloorFromAscii(
        loopRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
        { traps: [trapInSpawnEdge] },
      );

      // Sanity: trap at (3,2) inside width=3 spawnRoom fails ONLY on spawn-room trap prohibition.
      const baseline = validateDungeonFloor(base);
      expect(baseline.ok).toBe(false);
      expect(
        baseline.errors.some((e) => e.includes('cannot be placed inside the spawn room')),
      ).toBe(true);

      let widthCalls = 0;
      const sneakySpawnRoom = cloneWithGetter<Room, 'width'>(
        simpleRooms[0] as Room,
        'width',
        () => {
          widthCalls++;
          // Returns 3 during Step 3 & Step 4, then shrinks to 2 before Step 6 trap check!
          return widthCalls <= 6 ? 3 : 2;
        },
      );

      const res = validateDungeonFloor({
        ...base,
        rooms: [sneakySpawnRoom, simpleRooms[1] as Room],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('cannot be placed inside the spawn room')),
        `spawnRoom.width TOCTOU shrink must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(widthCalls).toBe(1);
    });

    it('reads room.x once so shifting stairsRoom.x after Step 3 cannot bypass Step 4 stairsPos containment', () => {
      const corridorStairsRows = [
        '#############',
        '#...#####...#',
        '#...,,,,>...#',
        '#...#####...#',
        '#############',
      ] as const;

      // stairsPos is at (8, 2) in the corridor outside stairs room (9..11, 1..3).
      const base = buildFloorFromAscii(
        corridorStairsRows,
        { x: 2, y: 2 },
        { x: 8, y: 2 },
        simpleRooms,
      );
      const baseline = validateDungeonFloor(base);
      expect(baseline.ok).toBe(false);
      expect(
        baseline.errors.some((e) => e.includes('stairsPos (8, 2) is outside stairs room')),
      ).toBe(true);

      let xCalls = 0;
      const sneakyStairsRoom = cloneWithGetter<Room, 'x'>(
        simpleRooms[1] as Room,
        'x',
        () => {
          xCalls++;
          // Returns 9 during Step 3 (bounds/center/overlap), then shifts to 8 for Step 4 stairsPos check!
          return xCalls <= 6 ? 9 : 8;
        },
      );

      const res = validateDungeonFloor({
        ...base,
        rooms: [simpleRooms[0] as Room, sneakyStairsRoom],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('stairsPos (8, 2) is outside stairs room')),
        `stairsRoom.x TOCTOU shift must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(xCalls).toBe(1);
    });

    it('reads room.height once so expanding altarRoom.height after Step 3 cannot bypass Step 9 altar-room containment', () => {
      // Altar room is (5..7, 5..7); AltarNode is placed south at (6, 8) outside altarRoom.
      const altarRows = [
        '#############',
        '#...#####...#',
        '#...,,,,,.>.#',
        '#...##,##...#',
        '######,######',
        '#####...#####',
        '#####...#####',
        '#####...#####',
        '######,######',
        '#############',
      ] as const;

      const altarRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
        { id: 2, x: 5, y: 5, width: 3, height: 3, center: { x: 6, y: 6 }, kind: 'altar' },
      ];
      const outsideAltar: AltarNode = {
        id: 'altar_1',
        kind: 'vitality_pact',
        pos: { x: 6, y: 8 },
        used: false,
        hpCostPct: 20,
      };

      const base = buildFloorFromAscii(
        altarRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        altarRooms,
        { altars: [outsideAltar] },
      );
      const baseline = validateDungeonFloor(base);
      expect(baseline.ok).toBe(false);
      expect(
        baseline.errors.some((e) => e.includes('is not placed inside any altar room')),
      ).toBe(true);

      let heightCalls = 0;
      const sneakyAltarRoom = cloneWithGetter<Room, 'height'>(
        altarRooms[2] as Room,
        'height',
        () => {
          heightCalls++;
          // Returns 3 in Step 3 (within wall border y=5..7), then expands to 4 in Step 9 so (6,8) looks inside!
          return heightCalls <= 6 ? 3 : 4;
        },
      );

      const res = validateDungeonFloor({
        ...base,
        rooms: [altarRooms[0] as Room, altarRooms[1] as Room, sneakyAltarRoom],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('is not placed inside any altar room')),
        `altarRoom.height TOCTOU expand must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(heightCalls).toBe(1);
    });

    it('reads room.y once so shifting an elite room away before Step 9 cannot bypass elite critical-path blocking detection', () => {
      // Elite room (5..7, 1..3) sits directly on the sole bridge between spawn (1..3,1..3) and stairs (9..11,1..3).
      const eliteChokeRows = [
        '#############',
        '#...#...#...#',
        '#...,...,.>.#',
        '#...#...#...#',
        '#############',
      ] as const;

      const eliteChokeRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
        { id: 2, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'elite' },
      ];
      const trial: EliteTrialNode = {
        id: 'trial_choke',
        kind: 'echo_duel',
        rewardKind: 'high_bond_sigil',
        pos: { x: 6, y: 2 },
        resolved: false,
      };

      const base = buildFloorFromAscii(
        eliteChokeRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        eliteChokeRooms,
        { eliteTrials: [trial] },
      );
      const baseline = validateDungeonFloor(base);
      expect(baseline.ok).toBe(false);
      expect(
        baseline.errors.some((e) => e.includes('Elite room #2 blocks the critical path')),
      ).toBe(true);

      let yCalls = 0;
      const sneakyEliteRoom = cloneWithGetter<Room, 'y'>(
        eliteChokeRooms[2] as Room,
        'y',
        () => {
          yCalls++;
          // Returns y=1 during Step 3 & Step 9 containment checks, then shifts to y=10 when markRoomOnMask runs!
          return yCalls <= 10 ? 1 : 10;
        },
      );

      const res = validateDungeonFloor({
        ...base,
        rooms: [eliteChokeRooms[0] as Room, eliteChokeRooms[1] as Room, sneakyEliteRoom],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('Elite room #2 blocks the critical path')),
        `eliteRoom.y TOCTOU shift must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(yCalls).toBe(1);
    });

    it('reads room.kind once so flipping "elite" -> "normal" inside Step 3 cannot evade eliteRooms registration and missing EliteTrialNode check', () => {
      const sideRoomRows = [
        '#############',
        '#...#####...#',
        '#...,,,,,.>.#',
        '#...##,##...#',
        '######,######',
        '#####...#####',
        '#####...#####',
        '#####...#####',
        '#############',
      ] as const;

      const roomsWithOrphanElite: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
        { id: 2, x: 5, y: 5, width: 3, height: 3, center: { x: 6, y: 6 }, kind: 'elite' },
      ];

      // Floor has an elite room with NO EliteTrialNode -> must fail!
      const base = buildFloorFromAscii(
        sideRoomRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        roomsWithOrphanElite,
      );
      expect(validateDungeonFloor(base).ok).toBe(false);

      let kindCalls = 0;
      const sneakyEliteRoom = cloneWithGetter<Room, 'kind'>(
        roomsWithOrphanElite[2] as Room,
        'kind',
        () => {
          kindCalls++;
          // Returns 'elite' on initial Step 3 reads (1..2), then flips to 'normal' before `if (room.kind === 'elite')`!
          return kindCalls <= 2 ? 'elite' : 'normal';
        },
      );

      const res = validateDungeonFloor({
        ...base,
        rooms: [roomsWithOrphanElite[0] as Room, roomsWithOrphanElite[1] as Room, sneakyEliteRoom],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) =>
          e.includes('Elite room #2 has no corresponding EliteTrialNode inside its bounds'),
        ),
        `room.kind TOCTOU flip must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(kindCalls).toBe(1);
    });

    it('reads room.center and room.center.x / room.center.y once so flipping off a wall center tile cannot bypass Step 3 walkability', () => {
      // Stairs room (9..11, 1..3) has a wall pillar at (10, 2); walkable stairs at (11, 2).
      const pillarCenterRows = [
        '#############',
        '#...#####...#',
        '#...,,,,,.#>#',
        '#...#####...#',
        '#############',
      ] as const;

      const base = buildFloorFromAscii(
        pillarCenterRows,
        { x: 2, y: 2 },
        { x: 11, y: 2 },
        simpleRooms,
      );

      // Baseline sanity: center (10, 2) is a wall -> fails; center (9, 2) is floor -> passes.
      expect(
        validateDungeonFloor({
          ...base,
          rooms: [
            simpleRooms[0] as Room,
            { ...(simpleRooms[1] as Room), center: { x: 9, y: 2 } },
          ],
        }).ok,
      ).toBe(true);
      const baseline = validateDungeonFloor(base);
      expect(baseline.ok).toBe(false);
      expect(baseline.errors).toContain('Room #1 center (10, 2) is not walkable');

      // Case A: room.center getter flips { x: 10, y: 2 } -> { x: 9, y: 2 } after isPointInRoom!
      let centerPropCalls = 0;
      const sneakyCenterObjRoom = cloneWithGetter<Room, 'center'>(
        simpleRooms[1] as Room,
        'center',
        () => {
          centerPropCalls++;
          return centerPropCalls === 1 ? { x: 10, y: 2 } : { x: 9, y: 2 };
        },
      );
      const resA = validateDungeonFloor({
        ...base,
        rooms: [simpleRooms[0] as Room, sneakyCenterObjRoom],
      });
      expect(resA.ok).toBe(false);
      expect(resA.errors).toContain('Room #1 center (10, 2) is not walkable');
      expect(centerPropCalls).toBe(1);

      // Case B: room.center.x getter flips 10 -> 9 on the same Point object before walkability check!
      let cxCalls = 0;
      let cyCalls = 0;
      const sneakyCenterX = makePointWithGetters(
        () => {
          cxCalls++;
          return cxCalls <= 2 ? 10 : 9;
        },
        () => {
          cyCalls++;
          return 2;
        },
      );
      const resB = validateDungeonFloor({
        ...base,
        rooms: [
          simpleRooms[0] as Room,
          { ...(simpleRooms[1] as Room), center: sneakyCenterX },
        ],
      });
      expect(resB.ok).toBe(false);
      expect(resB.errors).toContain('Room #1 center (10, 2) is not walkable');
      expect(cxCalls).toBe(1);
      expect(cyCalls).toBe(1);

      // Case C: room.center.y getter flips 2 -> 1 on the same Point object before walkability check!
      let cxCalls2 = 0;
      let cyCalls2 = 0;
      const sneakyCenterY = makePointWithGetters(
        () => {
          cxCalls2++;
          return 10;
        },
        () => {
          cyCalls2++;
          return cyCalls2 <= 2 ? 2 : 1;
        },
      );
      const resC = validateDungeonFloor({
        ...base,
        rooms: [
          simpleRooms[0] as Room,
          { ...(simpleRooms[1] as Room), center: sneakyCenterY },
        ],
      });
      expect(resC.ok).toBe(false);
      expect(resC.errors).toContain('Room #1 center (10, 2) is not walkable');
      expect(cxCalls2).toBe(1);
      expect(cyCalls2).toBe(1);
    });

    it('reads room.id once so flipping a duplicate id (0 -> 1) inside Step 3 cannot bypass duplicate-id detection', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );

      // Baseline sanity: duplicate room id 0 fails validation.
      const dupBaseline = validateDungeonFloor({
        ...base,
        rooms: [
          simpleRooms[0] as Room,
          { ...(simpleRooms[1] as Room), id: 0 },
        ],
      });
      expect(dupBaseline.ok).toBe(false);
      expect(dupBaseline.errors).toContain('Duplicate room id: 0');

      let idCalls = 0;
      const sneakyDupIdRoom = cloneWithGetter<Room, 'id'>(
        simpleRooms[1] as Room,
        'id',
        () => {
          idCalls++;
          // Returns duplicate 0 on read #1 (Number.isInteger), then flips to unique 1 on reads #2+ (seenRoomIds.has)!
          return idCalls === 1 ? 0 : 1;
        },
      );

      const res = validateDungeonFloor({
        ...base,
        rooms: [simpleRooms[0] as Room, sneakyDupIdRoom],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.includes('Duplicate room id: 0'),
        `room.id TOCTOU flip must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(idCalls).toBe(1);
    });

    it('reads vault room dimensions once so expanding vaultRoom.width after Step 3 cannot mask an orphan VaultNode', () => {
      const vaultRows = [
        '#############',
        '#...#####...#',
        '#...,,,,,.>.#',
        '#...##,##...#',
        '######,######',
        '##...,,,...##',
        '##...,,,...##',
        '##...,,,...##',
        '#############',
      ] as const;

      const vaultRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
        { id: 2, x: 2, y: 5, width: 3, height: 3, center: { x: 3, y: 6 }, kind: 'vault' },
        { id: 3, x: 8, y: 5, width: 3, height: 3, center: { x: 9, y: 6 }, kind: 'normal' },
      ];
      const orphanVault: VaultNode = {
        id: 'vault_1',
        pos: { x: 6, y: 6 },
        opened: false,
        alertRadius: 5,
      };
      const guard = makeEncounter({
        id: 'enc_guard',
        pos: { x: 9, y: 6 },
        aggroRadius: 6,
      });

      const base = buildFloorFromAscii(
        vaultRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        vaultRooms,
        { vaults: [orphanVault], encounters: [guard] },
      );
      const baseline = validateDungeonFloor(base);
      expect(baseline.ok).toBe(false);
      expect(
        baseline.errors.some((e) => e.includes('is not placed inside any vault room')),
      ).toBe(true);

      let vaultWidthCalls = 0;
      const sneakyVaultRoom = cloneWithGetter<Room, 'width'>(
        vaultRooms[2] as Room,
        'width',
        () => {
          vaultWidthCalls++;
          // Returns 3 in Step 3 (disjoint from room #3 at x=8..10), then expands to 5 in Step 9 so (6,6) looks inside!
          return vaultWidthCalls <= 6 ? 3 : 5;
        },
      );

      const res = validateDungeonFloor({
        ...base,
        rooms: [
          vaultRooms[0] as Room,
          vaultRooms[1] as Room,
          sneakyVaultRoom,
          vaultRooms[3] as Room,
        ],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('is not placed inside any vault room')),
        `vaultRoom.width TOCTOU expand must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(vaultWidthCalls).toBe(1);
    });
  });

  describe('3. Recursive Proxy single-read sweep across real generated F1..F5 floors', () => {
    function instrumentRoomsTree(floor: DungeonFloor): {
      readonly instrumented: DungeonFloor;
      readonly getRoomsTopReads: () => number;
      readonly nestedReads: Map<string, number>;
    } {
      let roomsTopReads = 0;
      const nestedReads = new Map<string, number>();

      const wrapRecursive = <T extends object>(value: T, path: string): T =>
        new Proxy(value, {
          get(target, prop, receiver): unknown {
            if (typeof prop === 'string') {
              const key = `${path}.${prop}`;
              nestedReads.set(key, (nestedReads.get(key) ?? 0) + 1);
            }
            const out: unknown = Reflect.get(target, prop, receiver);
            if (typeof prop === 'string' && out !== null && typeof out === 'object') {
              return wrapRecursive(out, `${path}.${prop}`);
            }
            return out;
          },
        });

      const roomsProxy = wrapRecursive(floor.rooms, 'rooms');
      const instrumented: DungeonFloor = cloneWithGetter(floor, 'rooms', () => {
        roomsTopReads++;
        return roomsProxy;
      });

      return {
        instrumented,
        getRoomsTopReads: () => roomsTopReads,
        nestedReads,
      };
    }

    it('reads floor.rooms, rooms.length, rooms[i], and every room field (id/kind/x/y/width/height/center/center.x/center.y) <= 1 time across F1..F5', () => {
      const seeds = [101, 2026, 7777] as const;

      for (const seed of seeds) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
          for (const useFloorProfile of [true, false] as const) {
            const rng = createRngCursor(
              createRngState(seed * 97 + floorIndex * 31 + (useFloorProfile ? 7 : 0)),
            );
            const floor = generateDungeonFloor(rng, {
              ...ALL_SIX_FLAGS,
              floorIndex,
              useFloorProfile,
            });

            const uninstrumentedRes = validateDungeonFloor(floor, {
              requireBossHall: useFloorProfile,
              requireTrapSafeVaultGuard: true,
            });
            expect(
              uninstrumentedRes.errors,
              `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} baseline failed`,
            ).toEqual([]);
            expect(uninstrumentedRes.ok).toBe(true);

            // Turn-0 strict validation
            const turn0Spy = instrumentRoomsTree(floor);
            const turn0Res = validateDungeonFloor(turn0Spy.instrumented, {
              requireBossHall: useFloorProfile,
              requireTrapSafeVaultGuard: true,
            });
            expect(turn0Res.ok, turn0Res.errors.join(' | ')).toBe(true);
            expect(turn0Res.metrics).toEqual(uninstrumentedRes.metrics);
            expect(turn0Spy.getRoomsTopReads()).toBe(1);

            const repeatedTurn0: string[] = [];
            for (const [key, count] of turn0Spy.nestedReads.entries()) {
              if (count > 1) {
                repeatedTurn0.push(`${key}=${count}`);
              }
            }
            expect(
              repeatedTurn0,
              `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} Turn-0 repeated room reads`,
            ).toEqual([]);

            // Explicitly verify every room element and all 9 room properties were read <= 1 time
            expect(turn0Spy.nestedReads.get('rooms.length') ?? 0).toBeLessThanOrEqual(1);
            for (let i = 0; i < floor.rooms.length; i++) {
              expect(turn0Spy.nestedReads.get(`rooms.${i}`) ?? 0).toBeLessThanOrEqual(1);
              for (const prop of ['id', 'kind', 'x', 'y', 'width', 'height', 'center'] as const) {
                expect(
                  turn0Spy.nestedReads.get(`rooms.${i}.${prop}`) ?? 0,
                  `seed=${seed} F${floorIndex} rooms.${i}.${prop}`,
                ).toBeLessThanOrEqual(1);
              }
              expect(
                turn0Spy.nestedReads.get(`rooms.${i}.center.x`) ?? 0,
                `seed=${seed} F${floorIndex} rooms.${i}.center.x`,
              ).toBeLessThanOrEqual(1);
              expect(
                turn0Spy.nestedReads.get(`rooms.${i}.center.y`) ?? 0,
                `seed=${seed} F${floorIndex} rooms.${i}.center.y`,
              ).toBeLessThanOrEqual(1);
            }

            // Mid-run validation (allowPlayerOutsideSpawn: true)
            const midRunSpy = instrumentRoomsTree(floor);
            const midRunRes = validateDungeonFloor(midRunSpy.instrumented, {
              allowPlayerOutsideSpawn: true,
              requireBossHall: useFloorProfile,
            });
            expect(midRunRes.ok, midRunRes.errors.join(' | ')).toBe(true);
            expect(midRunSpy.getRoomsTopReads()).toBe(1);

            const repeatedMidRun: string[] = [];
            for (const [key, count] of midRunSpy.nestedReads.entries()) {
              if (count > 1) {
                repeatedMidRun.push(`${key}=${count}`);
              }
            }
            expect(
              repeatedMidRun,
              `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} mid-run repeated room reads`,
            ).toEqual([]);
          }
        }
      }
    });
  });

  describe('4. Step 10 Boss Hall floorIndexValid gate (8718cb1c Nit)', () => {
    // 15x11 grid (>= 9+4 by 7+4 so 3F bossHall spec applies when floorIndex is valid),
    // but stairs room is only 3x3 -> triggers Boss Hall error on valid floorIndex=3.
    const smallHallRows = [
      '###############',
      '#...###########',
      '#...,,,,#######',
      '#...###,#######',
      '#######,#######',
      '#######,#######',
      '#######,#######',
      '#######,###...#',
      '#######,,,,.>.#',
      '###########...#',
      '###############',
    ] as const;

    const smallHallRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 11, y: 7, width: 3, height: 3, center: { x: 12, y: 8 }, kind: 'stairs' },
    ];

    it('fails Step 1 without emitting spurious secondary Boss Hall errors when floorIndex is non-integer (e.g., 3.5, 5.2, NaN)', () => {
      const base3F = buildFloorFromAscii(
        smallHallRows,
        { x: 2, y: 2 },
        { x: 12, y: 8 },
        smallHallRooms,
        {
          floorIndex: 3,
          visionRadius: 7,
          isBossFloor: true,
          stairsUnlocked: false,
          encounters: [
            makeEncounter({
              id: 'boss_hall_guard',
              speciesId: 'boss_ruin_warden',
              pos: { x: 13, y: 8 },
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 7,
            }),
          ],
        },
      );

      // Baseline sanity: valid integer floorIndex=3 DOES emit Boss Hall error.
      const valid3F = validateDungeonFloor(base3F, { requireBossHall: true });
      expect(valid3F.ok).toBe(false);
      expect(valid3F.errors.some((e) => e.includes('Boss hall'))).toBe(true);

      // Invalid floorIndex values (3.5, 5.2, NaN, 0, -3) fail Step 1 ONLY — zero Boss Hall errors.
      for (const badFloorIndex of [3.5, 5.2, Number.NaN, 0, -3] as const) {
        const res = validateDungeonFloor(
          { ...base3F, floorIndex: badFloorIndex },
          { requireBossHall: true },
        );
        expect(res.ok, `floorIndex=${String(badFloorIndex)} must fail Step 1`).toBe(false);
        expect(
          res.errors.some((e) => e.includes('Invalid floorIndex')),
          `floorIndex=${String(badFloorIndex)} must report Invalid floorIndex, got: ${res.errors.join(' | ')}`,
        ).toBe(true);
        expect(
          res.errors.some((e) => e.includes('Boss hall')),
          `floorIndex=${String(badFloorIndex)} must NOT emit spurious Boss hall error, got: ${res.errors.join(' | ')}`,
        ).toBe(false);
      }
    });
  });
});
