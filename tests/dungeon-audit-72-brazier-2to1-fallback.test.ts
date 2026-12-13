import { describe, expect, it } from 'vitest';
import {
  createSteleBraziers,
  findPath,
  generateDungeonFloor,
  igniteSteleBrazier,
  STELE_BRAZIER_ALERT_RADIUS,
  STELE_BRAZIER_MAX_COUNT,
  updateFloorVisibility,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
  type EncounterNode,
  type Point,
  type Room,
  type TileKind,
  type TrapNode,
} from '../src/sim/dungeon';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

function createTestRng(seed: number): DungeonRng {
  let state = seed >>> 0 || 1;
  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    nextFloat: () => nextUint32() / 0x100000000,
    nextInt: (min: number, maxInclusive: number) => {
      if (maxInclusive <= min) return min;
      return min + (nextUint32() % (maxInclusive - min + 1));
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
        deepFreeze(child);
      }
    }
  }
  return value;
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function makeEncounter(
  id: string,
  x: number,
  y: number,
  overrides?: Partial<EncounterNode>,
): EncounterNode {
  return {
    id,
    speciesId: 'wild_seal_01',
    pos: { x, y },
    tier: 'common',
    aiState: 'idle',
    aggroRadius: 6,
    resolved: false,
    ...overrides,
  };
}

function makeTrap(id: string, x: number, y: number): TrapNode {
  return {
    id,
    pos: { x, y },
    kind: 'spike_plate',
    triggered: false,
    disarmed: false,
    visible: true,
  };
}

function isDoorwayTileInRoom(
  floor: DungeonFloor,
  room: Room,
  x: number,
  y: number,
): boolean {
  const minX = room.x;
  const maxX = room.x + room.width - 1;
  const minY = room.y;
  const maxY = room.y + room.height - 1;
  const dirs: readonly (readonly [number, number])[] = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ];
  for (const [dx, dy] of dirs) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || nx >= floor.width || ny < 0 || ny >= floor.height) {
      continue;
    }
    const tile = floor.tiles[ny * floor.width + nx];
    if (tile === 'corridor') {
      return true;
    }
    const outsideRoom = nx < minX || nx > maxX || ny < minY || ny > maxY;
    if (outsideRoom && tile !== undefined && tile !== 'wall') {
      return true;
    }
  }
  return false;
}

function buildCustom2FFloor(options: {
  readonly width: number;
  readonly height: number;
  readonly rooms: readonly Room[];
  readonly carve?: (setTile: (x: number, y: number, kind: TileKind) => void) => void;
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly encounters?: readonly EncounterNode[];
  readonly traps?: readonly TrapNode[];
}): DungeonFloor {
  const { width, height } = options;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const setTile = (x: number, y: number, kind: TileKind): void => {
    if (x >= 0 && x < width && y >= 0 && y < height) {
      tiles[y * width + x] = kind;
    }
  };
  for (const room of options.rooms) {
    for (let y = room.y; y < room.y + room.height; y++) {
      for (let x = room.x; x < room.x + room.width; x++) {
        setTile(x, y, 'floor');
      }
    }
  }
  if (options.carve !== undefined) {
    options.carve(setTile);
  }
  setTile(options.stairsPos.x, options.stairsPos.y, 'stairs_down');

  const base: DungeonFloor = {
    width,
    height,
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: options.rooms,
    playerPos: options.playerPos,
    stairsPos: options.stairsPos,
    encounters: options.encounters ?? [],
    shrines: [],
    ...(options.traps !== undefined ? { traps: options.traps } : {}),
    visionRadius: 5,
    visible: new Array<boolean>(width * height).fill(false),
    explored: new Array<boolean>(width * height).fill(false),
  };
  return updateFloorVisibility(base);
}

function assertRoomOrderInvariance(floor: DungeonFloor): ReturnType<typeof createSteleBraziers> {
  const forward = createSteleBraziers(floor);
  const reversed = createSteleBraziers(
    deepFreeze({
      ...floor,
      rooms: [...floor.rooms].reverse(),
    }),
  );
  expect(reversed).toEqual(forward);
  return forward;
}

/**
 * Helper building a horizontal grid of `eligibleCount` 5x5 normal rooms (IDs 1..eligibleCount),
 * all connected by a central corridor spine with spawn at left and stairs at right.
 * `riskedRoomIds` receive an idle common encounter at the room's top-center perimeter tile
 * (manhattan 2 from center, strictly interior non-doorway center tile).
 */
function buildLinearMultiRoom2FFloor(
  eligibleCount: number,
  riskedRoomIds: ReadonlySet<number>,
  spacingX = 12,
): DungeonFloor {
  const colsPerRow = 10;
  const rowStride = 12;
  const totalSlots = eligibleCount + 2; // spawn + eligible + stairs
  const rows = Math.ceil(totalSlots / colsPerRow);
  const width = colsPerRow * spacingX + 4;
  const height = rows * rowStride + 4;

  const rooms: Room[] = [];
  const encounters: EncounterNode[] = [];

  // Slot 0: spawn
  rooms.push({
    id: 0,
    x: 2,
    y: 2,
    width: 3,
    height: 3,
    center: { x: 3, y: 3 },
    kind: 'spawn',
  });

  // Slots 1..eligibleCount: normal rooms
  for (let i = 1; i <= eligibleCount; i++) {
    const col = i % colsPerRow;
    const row = Math.floor(i / colsPerRow);
    const rx = 2 + col * spacingX;
    const ry = 2 + row * rowStride;
    rooms.push({
      id: i,
      x: rx,
      y: ry,
      width: 5,
      height: 5,
      center: { x: rx + 2, y: ry + 2 },
      kind: 'normal',
    });
    if (riskedRoomIds.has(i)) {
      encounters.push(makeEncounter(`enc_r${i}`, rx + 2, ry));
    }
  }

  // Last slot: stairs
  const stairsSlot = eligibleCount + 1;
  const sCol = stairsSlot % colsPerRow;
  const sRow = Math.floor(stairsSlot / colsPerRow);
  const sx = 2 + sCol * spacingX;
  const sy = 2 + sRow * rowStride;
  rooms.push({
    id: stairsSlot,
    x: sx,
    y: sy,
    width: 3,
    height: 3,
    center: { x: sx + 1, y: sy + 1 },
    kind: 'stairs',
  });

  return deepFreeze(
    buildCustom2FFloor({
      width,
      height,
      rooms,
      carve: (setTile) => {
        // Connect each consecutive room i-1 -> i via simple orthogonal corridor without cutting across rooms
        for (let i = 1; i < rooms.length; i++) {
          const prev = rooms[i - 1];
          const curr = rooms[i];
          if (prev === undefined || curr === undefined) continue;
          if (prev.y === curr.y) {
            const cy = prev.y + 2;
            const startX = prev.x + prev.width;
            const endX = curr.x - 1;
            for (let x = startX; x <= endX; x++) {
              setTile(x, cy, 'corridor');
            }
          } else {
            // Vertical drop at x = 1 from previous row's left room to current row's left room
            const prevRowY = prev.y + 2;
            const currRowY = curr.y + 2;
            // Connect prevRow col 0 left edge (x=1) to currRow col 0 left edge (x=1)
            for (let y = prevRowY; y <= currRowY; y++) {
              setTile(1, y, 'corridor');
            }
            // Ensure col 0 of prev row and col 0 of curr row connect to x=1
            setTile(1, prevRowY, 'corridor');
            setTile(1, currRowY, 'corridor');
          }
        }
      },
      playerPos: { x: 3, y: 3 },
      stairsPos: { x: sx + 1, y: sy + 1 },
      encounters,
    }),
  );
}

describe('[WORLD-AUD-7.2][P1] 2F Stele Mist-Brazier 2->1 Flaw-Reduction Fallback & count=1 Subset Fix', () => {
  describe('Case A: roomCandidates.length === 2 with 1 clean risky room + 1 freebie room', () => {
    it('downgrades 2->1 to the clean risky room even when the freebie room is farther from spawn', () => {
      const floor = deepFreeze(
        buildCustom2FFloor({
          width: 36,
          height: 12,
          rooms: [
            { id: 0, x: 1, y: 3, width: 3, height: 3, center: { x: 2, y: 4 }, kind: 'spawn' },
            // R1 closer to spawn, clean risky interior tile
            { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
            // R2 far from spawn (higher spawnDist), 0-risk freebie
            { id: 2, x: 22, y: 2, width: 5, height: 5, center: { x: 24, y: 4 }, kind: 'normal' },
            { id: 3, x: 31, y: 3, width: 3, height: 3, center: { x: 32, y: 4 }, kind: 'stairs' },
          ],
          carve: (setTile) => {
            for (let x = 4; x <= 6; x++) setTile(x, 4, 'corridor');
            for (let x = 12; x <= 21; x++) setTile(x, 4, 'corridor');
            for (let x = 27; x <= 30; x++) setTile(x, 4, 'corridor');
          },
          playerPos: { x: 2, y: 4 },
          stairsPos: { x: 32, y: 4 },
          encounters: [makeEncounter('enc_r1', 9, 2)],
        }),
      );

      const braziers = assertRoomOrderInvariance(floor);
      expect(braziers).toHaveLength(1);
      const b0 = braziers[0];
      expect(b0).toBeDefined();
      if (b0 === undefined) return;
      expect(b0.roomId).toBe(1);
      expect(b0.id).toBe('stele_brazier_f2_0');

      const ignited = igniteSteleBrazier({ ...floor, playerPos: b0.pos }, braziers, b0.pos);
      expect(ignited.ignitedId).toBe('stele_brazier_f2_0');
      expect(ignited.alertedIds).toEqual(['enc_r1']);
    });

    it('prefers a special risked room over a normal freebie room when downgrading 2->1', () => {
      const floor = deepFreeze(
        buildCustom2FFloor({
          width: 36,
          height: 12,
          rooms: [
            { id: 0, x: 1, y: 3, width: 3, height: 3, center: { x: 2, y: 4 }, kind: 'spawn' },
            { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'vault' },
            { id: 2, x: 22, y: 2, width: 5, height: 5, center: { x: 24, y: 4 }, kind: 'normal' },
            { id: 3, x: 31, y: 3, width: 3, height: 3, center: { x: 32, y: 4 }, kind: 'stairs' },
          ],
          carve: (setTile) => {
            for (let x = 4; x <= 6; x++) setTile(x, 4, 'corridor');
            for (let x = 12; x <= 21; x++) setTile(x, 4, 'corridor');
            for (let x = 27; x <= 30; x++) setTile(x, 4, 'corridor');
          },
          playerPos: { x: 2, y: 4 },
          stairsPos: { x: 32, y: 4 },
          encounters: [makeEncounter('enc_vault', 9, 2)],
        }),
      );

      const braziers = assertRoomOrderInvariance(floor);
      expect(braziers).toHaveLength(1);
      expect(braziers[0]?.roomId).toBe(1);
    });
  });

  describe('Case B: roomCandidates.length === 2 with doorway-only or adjacent-ambush 2nd room', () => {
    const roomsB: readonly Room[] = [
      { id: 0, x: 1, y: 3, width: 3, height: 3, center: { x: 2, y: 4 }, kind: 'spawn' },
      { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
      // R2 is a tight 3x3 chamber at (22..24, 3..5) entered from west corridor at (21, 4)
      { id: 2, x: 22, y: 3, width: 3, height: 3, center: { x: 23, y: 4 }, kind: 'normal' },
      { id: 3, x: 29, y: 3, width: 3, height: 3, center: { x: 30, y: 4 }, kind: 'stairs' },
    ];
    const carveB = (setTile: (x: number, y: number, kind: TileKind) => void): void => {
      for (let x = 4; x <= 6; x++) setTile(x, 4, 'corridor');
      for (let x = 12; x <= 21; x++) setTile(x, 4, 'corridor');
      // Small alcove off corridor so an alertable encounter is within alertRadius of R2 without overlapping R2
      setTile(21, 5, 'corridor');
      setTile(21, 6, 'corridor');
      // Route to stairs along north corridor so stairs stay reachable without entering R2
      for (let y = 1; y <= 3; y++) setTile(14, y, 'corridor');
      for (let x = 14; x <= 30; x++) setTile(x, 1, 'corridor');
      setTile(30, 2, 'corridor');
    };

    const doorwayOnlyTraps: readonly TrapNode[] = [
      makeTrap('t0', 22, 3),
      makeTrap('t1', 23, 3),
      makeTrap('t2', 24, 3),
      makeTrap('t3', 23, 4),
      makeTrap('t4', 24, 4),
      makeTrap('t5', 22, 5),
      makeTrap('t6', 23, 5),
      makeTrap('t7', 24, 5),
    ];

    it('downgrades 2->1 when R2 only exposes a doorway tile (tileTier=4), both with and without encounters', () => {
      // With alertable encounter near R2 (alertableCount >= 1) so downgrade is driven strictly by doorwayCount
      const doorwayRiskedFloor = deepFreeze(
        buildCustom2FFloor({
          width: 34,
          height: 9,
          rooms: roomsB,
          carve: carveB,
          playerPos: { x: 2, y: 4 },
          stairsPos: { x: 30, y: 4 },
          traps: doorwayOnlyTraps,
          encounters: [
            makeEncounter('enc_r1', 9, 2),
            makeEncounter('enc_r2_alert', 21, 6),
          ],
        }),
      );

      const braziers = assertRoomOrderInvariance(doorwayRiskedFloor);
      expect(braziers).toHaveLength(1);
      const b0 = braziers[0];
      expect(b0).toBeDefined();
      if (b0 === undefined) return;
      expect(b0.roomId).toBe(1);
      const r1 = roomsB[1];
      expect(r1).toBeDefined();
      if (r1 !== undefined) {
        expect(isDoorwayTileInRoom(doorwayRiskedFloor, r1, b0.pos.x, b0.pos.y)).toBe(false);
      }

      // On a 0-encounter floor (hasAlertableEncounters === false), doorway-only R2 must STILL downgrade 2->1
      const doorwayZeroEncFloor = deepFreeze(
        buildCustom2FFloor({
          width: 34,
          height: 9,
          rooms: roomsB,
          carve: carveB,
          playerPos: { x: 2, y: 4 },
          stairsPos: { x: 30, y: 4 },
          traps: doorwayOnlyTraps,
          encounters: [],
        }),
      );
      const zeroEncBraziers = assertRoomOrderInvariance(doorwayZeroEncFloor);
      expect(zeroEncBraziers).toHaveLength(1);
      expect(zeroEncBraziers[0]?.roomId).toBe(1);
    });

    it('downgrades 2->1 when R2 only exposes an encounter-adjacent ambush tile (tileTier=2), both with and without alertable encounters', () => {
      const ambushTraps: readonly TrapNode[] = [
        makeTrap('a0', 22, 3),
        makeTrap('a1', 23, 3),
        makeTrap('a2', 24, 3),
        makeTrap('a3', 22, 5),
        makeTrap('a4', 23, 5),
        makeTrap('a5', 24, 5),
      ];

      // R2's only non-doorway unoccupied tile is (23, 4), adjacent (manhattan 1) to enc_r2_adj at (24, 4) -> tileTier=2 ambush.
      // enc_r2_alert at (21, 6) keeps alertableCount >= 1 so downgrade is driven strictly by ambushCount.
      const ambushFloor = deepFreeze(
        buildCustom2FFloor({
          width: 34,
          height: 9,
          rooms: roomsB,
          carve: carveB,
          playerPos: { x: 2, y: 4 },
          stairsPos: { x: 30, y: 4 },
          traps: ambushTraps,
          encounters: [
            makeEncounter('enc_r1', 9, 2),
            makeEncounter('enc_r2_alert', 21, 6),
            makeEncounter('enc_r2_adj', 24, 4),
          ],
        }),
      );

      const braziers = assertRoomOrderInvariance(ambushFloor);
      expect(braziers).toHaveLength(1);
      const b0 = braziers[0];
      expect(b0).toBeDefined();
      if (b0 === undefined) return;
      expect(b0.roomId).toBe(1);
      for (const enc of ambushFloor.encounters) {
        if (!enc.resolved) {
          expect(manhattan(b0.pos, enc.pos)).toBeGreaterThanOrEqual(2);
        }
      }

      // Even when hasAlertableEncounters === false (only a non-alertable boss encounter adjacent to R2),
      // ambushCount === 1 still triggers 2->1 downgrade to clean R1!
      const bossAmbushFloor = deepFreeze(
        buildCustom2FFloor({
          width: 34,
          height: 9,
          rooms: roomsB,
          carve: carveB,
          playerPos: { x: 2, y: 4 },
          stairsPos: { x: 30, y: 4 },
          traps: ambushTraps,
          encounters: [
            makeEncounter('enc_boss_adj', 24, 4, { tier: 'boss' }),
          ],
        }),
      );
      const bossAmbushBraziers = assertRoomOrderInvariance(bossAmbushFloor);
      expect(bossAmbushBraziers).toHaveLength(1);
      expect(bossAmbushBraziers[0]?.roomId).toBe(1);
    });
  });

  describe('Case C: roomCandidates.length >= 3 (L5145 3->2->1, L5150 minPairDist < 7, and n = 3, 5, 20, 26)', () => {
    it('downgrades 3->2->1 via L5145 when 3 well-separated rooms (minPairDist >= 7) contain only 1 clean risky room', () => {
      const floor = deepFreeze(
        buildCustom2FFloor({
          width: 38,
          height: 22,
          rooms: [
            { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
            { id: 1, x: 8, y: 1, width: 5, height: 5, center: { x: 10, y: 3 }, kind: 'normal' },
            { id: 2, x: 8, y: 13, width: 5, height: 5, center: { x: 10, y: 15 }, kind: 'normal' },
            { id: 3, x: 26, y: 13, width: 5, height: 5, center: { x: 28, y: 15 }, kind: 'normal' },
            { id: 4, x: 26, y: 1, width: 4, height: 4, center: { x: 27, y: 2 }, kind: 'stairs' },
          ],
          carve: (setTile) => {
            for (let x = 4; x <= 7; x++) setTile(x, 2, 'corridor');
            setTile(7, 3, 'corridor');
            for (let y = 6; y <= 12; y++) setTile(10, y, 'corridor');
            for (let x = 13; x <= 25; x++) setTile(x, 15, 'corridor');
            for (let x = 13; x <= 25; x++) setTile(x, 3, 'corridor');
            setTile(25, 2, 'corridor');
          },
          playerPos: { x: 2, y: 2 },
          stairsPos: { x: 27, y: 2 },
          // Only Room 1 has an alertable encounter; Rooms 2 and 3 are freebies, all pairwise >= 12
          encounters: [makeEncounter('enc_r1_only', 10, 1)],
        }),
      );

      const braziers = assertRoomOrderInvariance(floor);
      expect(braziers).toHaveLength(1);
      expect(braziers[0]?.roomId).toBe(1);
      const b0 = braziers[0];
      if (b0 !== undefined) {
        const ignited = igniteSteleBrazier({ ...floor, playerPos: b0.pos }, braziers, b0.pos);
        expect(ignited.alertedIds).toEqual(['enc_r1_only']);
      }
    });

    it('downgrades cleanly via L5150 (minPairDist < 7 fallback) when only 1 of 3 clustered rooms is clean risky', () => {
      // Three rooms placed so pairwise distance between R2 and R3 is 6 (< 7) -> triple fails minPairDist >= 7 and enters L5150.
      // R1 is clean risky at (8, 3); R2 at (22, 3) and R3 at (22, 9) are freebies (d(R2, R3) = 6 < 7).
      const floor = deepFreeze(
        buildCustom2FFloor({
          width: 34,
          height: 16,
          rooms: [
            { id: 0, x: 1, y: 2, width: 3, height: 3, center: { x: 2, y: 3 }, kind: 'spawn' },
            { id: 1, x: 6, y: 1, width: 5, height: 5, center: { x: 8, y: 3 }, kind: 'normal' },
            { id: 2, x: 20, y: 1, width: 5, height: 5, center: { x: 22, y: 3 }, kind: 'normal' },
            { id: 3, x: 20, y: 7, width: 5, height: 5, center: { x: 22, y: 9 }, kind: 'normal' },
            { id: 4, x: 28, y: 2, width: 3, height: 3, center: { x: 29, y: 3 }, kind: 'stairs' },
          ],
          carve: (setTile) => {
            setTile(4, 3, 'corridor');
            setTile(5, 3, 'corridor');
            for (let x = 11; x <= 19; x++) setTile(x, 3, 'corridor');
            setTile(22, 6, 'corridor');
            for (let x = 25; x <= 27; x++) setTile(x, 3, 'corridor');
          },
          playerPos: { x: 2, y: 3 },
          stairsPos: { x: 29, y: 3 },
          // Only Room 1 has an alertable encounter (at (8, 1), dist 2 from center (8, 3))
          encounters: [makeEncounter('enc_clustered_r1', 8, 1)],
        }),
      );

      const braziers = assertRoomOrderInvariance(floor);
      expect(braziers).toHaveLength(1);
      expect(braziers[0]?.roomId).toBe(1);
      const b0 = braziers[0];
      if (b0 !== undefined) {
        const ignited = igniteSteleBrazier({ ...floor, playerPos: b0.pos }, braziers, b0.pos);
        expect(ignited.alertedIds).toEqual(['enc_clustered_r1']);
      }
    });

    it('selectBestSteleBrazierSubset(candidates, 1) selects the single clean risky room across n = 3, 5, 20, and 26 (> exact limit) rooms', () => {
      const testCases: readonly { readonly n: number; readonly riskedRoomId: number }[] = [
        { n: 3, riskedRoomId: 2 },
        { n: 5, riskedRoomId: 3 },
        { n: 20, riskedRoomId: 11 },
        { n: 26, riskedRoomId: 17 },
      ];

      for (const tc of testCases) {
        const floor = buildLinearMultiRoom2FFloor(tc.n, new Set([tc.riskedRoomId]));
        const braziers = assertRoomOrderInvariance(floor);
        expect(
          braziers,
          `n=${tc.n} with single risked room ${tc.riskedRoomId} must select exactly 1 brazier`,
        ).toHaveLength(1);
        const b0 = braziers[0];
        expect(b0).toBeDefined();
        if (b0 === undefined) continue;
        expect(b0.roomId).toBe(tc.riskedRoomId);
        expect(findPath(floor, floor.playerPos, b0.pos)).not.toBeNull();
        const ignited = igniteSteleBrazier({ ...floor, playerPos: b0.pos }, braziers, b0.pos);
        expect(ignited.alertedIds).toEqual([`enc_r${tc.riskedRoomId}`]);
      }
    });
  });

  describe('Case D: Controls — MUST NOT over-downgrade clean or 0-alertable floors', () => {
    it('keeps 2 braziers on 2 clean risky rooms and keeps 3 braziers on 3 clean well-separated risky rooms', () => {
      const twoClean = buildLinearMultiRoom2FFloor(2, new Set([1, 2]));
      const twoBraziers = assertRoomOrderInvariance(twoClean);
      expect(twoBraziers).toHaveLength(2);
      expect(new Set(twoBraziers.map((b) => b.roomId))).toEqual(new Set([1, 2]));

      const threeClean = buildLinearMultiRoom2FFloor(3, new Set([1, 2, 3]));
      const threeBraziers = assertRoomOrderInvariance(threeClean);
      expect(threeBraziers).toHaveLength(3);
      expect(new Set(threeBraziers.map((b) => b.roomId))).toEqual(new Set([1, 2, 3]));

      // 2 clean risky + 1 freebie -> downgrades 3->2 and STOPS at 2 (never over-downgrades to 1)
      const twoCleanOneFreebie = buildLinearMultiRoom2FFloor(3, new Set([1, 3]));
      const stoppedAtTwo = assertRoomOrderInvariance(twoCleanOneFreebie);
      expect(stoppedAtTwo).toHaveLength(2);
      expect(new Set(stoppedAtTwo.map((b) => b.roomId))).toEqual(new Set([1, 3]));
    });

    it('keeps 2 clean risky braziers via L5150 when 3 clustered rooms (minPairDist < 7) have 2 clean risky + 1 freebie', () => {
      const floor = deepFreeze(
        buildCustom2FFloor({
          width: 34,
          height: 16,
          rooms: [
            { id: 0, x: 1, y: 2, width: 3, height: 3, center: { x: 2, y: 3 }, kind: 'spawn' },
            { id: 1, x: 6, y: 1, width: 5, height: 5, center: { x: 8, y: 3 }, kind: 'normal' },
            { id: 2, x: 20, y: 1, width: 5, height: 5, center: { x: 22, y: 3 }, kind: 'normal' },
            { id: 3, x: 20, y: 7, width: 5, height: 5, center: { x: 22, y: 9 }, kind: 'normal' },
            { id: 4, x: 28, y: 2, width: 3, height: 3, center: { x: 29, y: 3 }, kind: 'stairs' },
          ],
          carve: (setTile) => {
            setTile(4, 3, 'corridor');
            setTile(5, 3, 'corridor');
            for (let x = 11; x <= 19; x++) setTile(x, 3, 'corridor');
            setTile(22, 6, 'corridor');
            for (let x = 25; x <= 27; x++) setTile(x, 3, 'corridor');
          },
          playerPos: { x: 2, y: 3 },
          stairsPos: { x: 29, y: 3 },
          encounters: [
            makeEncounter('enc_r1', 8, 1),
            makeEncounter('enc_r3', 22, 11),
          ],
        }),
      );

      const braziers = assertRoomOrderInvariance(floor);
      expect(braziers).toHaveLength(2);
      expect(new Set(braziers.map((b) => b.roomId))).toEqual(new Set([1, 3]));
    });

    it('keeps 2 clean non-doorway/non-ambush braziers when floor has 0 alertable encounters (empty or only boss/resolved/chasing)', () => {
      const zeroEncTwoRooms = buildLinearMultiRoom2FFloor(2, new Set());
      const zeroBraziers = assertRoomOrderInvariance(zeroEncTwoRooms);
      expect(zeroBraziers).toHaveLength(2);
      expect(new Set(zeroBraziers.map((b) => b.roomId))).toEqual(new Set([1, 2]));

      // Non-alertable encounters only (resolved + chasing + boss, all at safe distance >= 2 from room centers)
      const r1 = zeroEncTwoRooms.rooms[1];
      const r2 = zeroEncTwoRooms.rooms[2];
      expect(r1).toBeDefined();
      expect(r2).toBeDefined();
      if (r1 === undefined || r2 === undefined) return;
      const nonAlertableFloor = deepFreeze({
        ...zeroEncTwoRooms,
        encounters: [
          makeEncounter('enc_resolved', r1.center.x, r1.y, { resolved: true }),
          makeEncounter('enc_chasing', r2.center.x, r2.y, { aiState: 'chasing' }),
          makeEncounter('enc_boss', r1.center.x, r1.y + r1.height - 1, { tier: 'boss' }),
        ],
      });
      const nonAlertableBraziers = assertRoomOrderInvariance(nonAlertableFloor);
      expect(nonAlertableBraziers).toHaveLength(2);
      expect(new Set(nonAlertableBraziers.map((b) => b.roomId))).toEqual(new Set([1, 2]));
    });

    it('reduces flaw count cleanly when both rooms are flawed (2->1 removes an extra freebie/doorway/ambush brazier)', () => {
      // Subcase D1: hasAlertableEncounters === true (idle common encounter in spawn room, far out of range of both R1 and R2),
      // so both R1 and R2 have freebieCount = 1. Downgrading 2->1 reduces freebieCount 2 -> 1 (removes a pure-freebie brazier)
      // and keeps the single farthest-from-spawn room (R2).
      const bothFreebieWithFloorEnemy = deepFreeze(
        buildCustom2FFloor({
          width: 44,
          height: 12,
          rooms: [
            { id: 0, x: 1, y: 2, width: 5, height: 5, center: { x: 3, y: 4 }, kind: 'spawn' },
            { id: 1, x: 18, y: 2, width: 5, height: 5, center: { x: 20, y: 4 }, kind: 'normal' },
            { id: 2, x: 29, y: 2, width: 5, height: 5, center: { x: 31, y: 4 }, kind: 'normal' },
            { id: 3, x: 39, y: 3, width: 3, height: 3, center: { x: 40, y: 4 }, kind: 'stairs' },
          ],
          carve: (setTile) => {
            for (let x = 6; x <= 17; x++) setTile(x, 4, 'corridor');
            for (let x = 23; x <= 28; x++) setTile(x, 4, 'corridor');
            for (let x = 34; x <= 38; x++) setTile(x, 4, 'corridor');
          },
          playerPos: { x: 3, y: 4 },
          stairsPos: { x: 40, y: 4 },
          // Alertable encounter sits in spawn room at (1, 2), dist >= 17 from both R1 and R2
          encounters: [makeEncounter('enc_spawn_far', 1, 2)],
        }),
      );
      const reducedFreebie = assertRoomOrderInvariance(bothFreebieWithFloorEnemy);
      expect(reducedFreebie).toHaveLength(1);
      expect(reducedFreebie[0]?.roomId).toBe(2);

      // Subcase D2: R1 is ambush-only (D=0, A=1) and R2 is doorway-only (D=1, A=0) ->
      // downgrades 2->1 to eliminate the doorway blocker (doorwayCount 1 -> 0, ambushCount 1 <= 1), keeping R1!
      const mixedFlawFloor = deepFreeze(
        buildCustom2FFloor({
          width: 30,
          height: 9,
          rooms: [
            { id: 0, x: 1, y: 3, width: 3, height: 3, center: { x: 2, y: 4 }, kind: 'spawn' },
            { id: 1, x: 7, y: 3, width: 3, height: 3, center: { x: 8, y: 4 }, kind: 'normal' },
            { id: 2, x: 16, y: 3, width: 3, height: 3, center: { x: 17, y: 4 }, kind: 'normal' },
            { id: 3, x: 24, y: 3, width: 3, height: 3, center: { x: 25, y: 4 }, kind: 'stairs' },
          ],
          carve: (setTile) => {
            for (let x = 4; x <= 6; x++) setTile(x, 4, 'corridor');
            for (let y = 1; y <= 3; y++) setTile(5, y, 'corridor');
            for (let x = 5; x <= 25; x++) setTile(x, 1, 'corridor');
            for (let y = 2; y <= 4; y++) setTile(15, y, 'corridor');
            setTile(25, 2, 'corridor');
          },
          playerPos: { x: 2, y: 4 },
          stairsPos: { x: 25, y: 4 },
          traps: [
            // R1: only non-doorway tile is (8,4), adjacent to enc at (9,4) -> ambush (tier 2)
            makeTrap('r1_0', 7, 3),
            makeTrap('r1_1', 8, 3),
            makeTrap('r1_2', 9, 3),
            makeTrap('r1_3', 7, 5),
            makeTrap('r1_4', 8, 5),
            makeTrap('r1_5', 9, 5),
            // R2: only unoccupied tile is west doorway (16,4) -> doorway (tier 4)
            makeTrap('r2_0', 16, 3),
            makeTrap('r2_1', 17, 3),
            makeTrap('r2_2', 18, 3),
            makeTrap('r2_3', 17, 4),
            makeTrap('r2_4', 18, 4),
            makeTrap('r2_5', 16, 5),
            makeTrap('r2_6', 17, 5),
            makeTrap('r2_7', 18, 5),
          ],
          encounters: [makeEncounter('enc_r1_adj', 9, 4)],
        }),
      );
      const mixedBraziers = assertRoomOrderInvariance(mixedFlawFloor);
      expect(mixedBraziers).toHaveLength(1);
      expect(mixedBraziers[0]?.roomId).toBe(1);

      // Subcase D3: Both rooms doorway-only (doorwayCount 2 -> 1) -> removes 1 doorway-blocking brazier, keeping farthest room R2
      const bothDoorwayFloor = deepFreeze({
        ...mixedFlawFloor,
        traps: [
          ...(mixedFlawFloor.traps ?? []),
          makeTrap('r1_center', 8, 4),
          makeTrap('r1_east', 9, 4),
        ],
        encounters: [],
      });
      const reducedDoorway = assertRoomOrderInvariance(bothDoorwayFloor);
      expect(reducedDoorway).toHaveLength(1);
      expect(reducedDoorway[0]?.roomId).toBe(2);
    });
  });

  describe('Case E: 300-floor real procedurally generated 2F sweep', () => {
    it('maintains 0 preventable freebies, 0 doorway/ambush regressions, healthy 2-3 brazier distribution, determinism, and deepFreeze purity', () => {
      let stdTwoToThree = 0;
      let stdTotal = 0;
      let compactOneToThree = 0;
      let compactTotal = 0;
      let totalBraziers = 0;
      let totalFreebies = 0;

      const configs: readonly {
        readonly label: string;
        readonly width: number;
        readonly height: number;
        readonly seedCount: number;
        readonly seedBase: number;
        readonly isCompact: boolean;
      }[] = [
        { label: '44x28', width: 44, height: 28, seedCount: 200, seedBase: 1000, isCompact: false },
        { label: '28x20', width: 28, height: 20, seedCount: 50, seedBase: 5000, isCompact: true },
        { label: '24x18', width: 24, height: 18, seedCount: 50, seedBase: 7000, isCompact: true },
      ];

      for (const cfg of configs) {
        for (let i = 0; i < cfg.seedCount; i++) {
          const seed = cfg.seedBase + i * 37 + 13;
          const floor = deepFreeze(
            generateDungeonFloor(createTestRng(seed), {
              width: cfg.width,
              height: cfg.height,
              floorIndex: 2,
              useFloorProfile: true,
              ...ALL_SIX_FLAGS,
            }),
          );

          const braziers = assertRoomOrderInvariance(floor);
          expect(createSteleBraziers(floor)).toEqual(braziers);
          expect(braziers.length).toBeLessThanOrEqual(STELE_BRAZIER_MAX_COUNT);

          if (cfg.isCompact) {
            compactTotal++;
            if (braziers.length >= 1 && braziers.length <= 3) {
              compactOneToThree++;
            }
          } else {
            stdTotal++;
            if (braziers.length >= 2 && braziers.length <= 3) {
              stdTwoToThree++;
            }
          }

          const hasAlertableOnFloor = floor.encounters.some(
            (e) => !e.resolved && e.aiState === 'idle' && e.tier !== 'boss',
          );

          for (const b of braziers) {
            totalBraziers++;
            const room = floor.rooms.find((r) => r.id === b.roomId);
            expect(room).toBeDefined();
            if (room !== undefined) {
              expect(
                isDoorwayTileInRoom(floor, room, b.pos.x, b.pos.y),
                `${cfg.label} seed=${seed} ${b.id} must not be placed on a doorway`,
              ).toBe(false);
            }
            for (const enc of floor.encounters) {
              if (!enc.resolved) {
                expect(
                  manhattan(b.pos, enc.pos),
                  `${cfg.label} seed=${seed} ${b.id} must stay manhattan >= 2 from ${enc.id}`,
                ).toBeGreaterThanOrEqual(2);
              }
            }
            const ignited = igniteSteleBrazier({ ...floor, playerPos: b.pos }, braziers, b.pos);
            expect(ignited.ignitedId).toBe(b.id);
            if (hasAlertableOnFloor && ignited.alertedIds.length === 0) {
              totalFreebies++;
            }
            // Verify alertRadius invariant consistency
            expect(b.alertRadius).toBe(STELE_BRAZIER_ALERT_RADIUS);
          }
        }
      }

      expect(stdTotal).toBe(200);
      expect(compactTotal).toBe(100);
      expect(totalBraziers).toBeGreaterThan(500);
      expect(stdTwoToThree / stdTotal).toBeGreaterThanOrEqual(0.95);
      expect(compactOneToThree / compactTotal).toBeGreaterThanOrEqual(0.95);
      expect(totalFreebies).toBe(0);
    });
  });
});
