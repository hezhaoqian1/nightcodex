import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import {
  buildCorrodeTideMask,
  evaluateCorrodeTide,
  generateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type Point,
  type Room,
  type SecretRoomNode,
  type TileKind,
  type TrapNode,
} from '../src/sim/dungeon/index';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

function measureWarmMinMs<T>(
  fn: () => T,
  runs = 3,
): { readonly result: T; readonly bestMs: number } {
  const result = fn();
  let bestMs = Number.POSITIVE_INFINITY;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    const elapsed = performance.now() - t0;
    if (elapsed < bestMs) {
      bestMs = elapsed;
    }
  }
  return { result, bestMs };
}

function maskToBits(mask: readonly boolean[]): string {
  let out = '';
  for (let i = 0; i < mask.length; i++) {
    out += mask[i] ? '1' : '0';
  }
  return out;
}

function make4FFloor(options: {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
  readonly rooms: readonly Room[];
  readonly playerPos?: Point;
  readonly stairsPos?: Point;
  readonly traps?: readonly TrapNode[];
  readonly secretRooms?: readonly SecretRoomNode[];
}): DungeonFloor {
  const { width, height } = options;
  const total = width * height;
  const playerPos = options.playerPos ?? { x: 1, y: 1 };
  const stairsPos = options.stairsPos ?? { x: width - 2, y: height - 2 };
  return {
    floorIndex: 4,
    width,
    height,
    tiles: options.tiles,
    rooms: options.rooms,
    playerPos,
    stairsPos,
    encounters: [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: options.traps ?? [],
    secretRooms: options.secretRooms ?? [],
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
    visionRadius: 7,
    isBossFloor: false,
    stairsUnlocked: true,
  };
}

function makeOpenFloorTiles(width: number, height: number): TileKind[] {
  const tiles = new Array<TileKind>(width * height).fill('floor');
  for (let x = 0; x < width; x++) {
    tiles[x] = 'wall';
    tiles[(height - 1) * width + x] = 'wall';
  }
  for (let y = 0; y < height; y++) {
    tiles[y * width] = 'wall';
    tiles[y * width + (width - 1)] = 'wall';
  }
  tiles[1 * width + 1] = 'floor';
  tiles[(height - 2) * width + (width - 2)] = 'stairs_down';
  return tiles;
}

function makeCorridorLatticeTiles(width: number, height: number): TileKind[] {
  const tiles = new Array<TileKind>(width * height).fill('wall');
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (x % 2 === 1 || y % 2 === 1) {
        tiles[y * width + x] = 'corridor';
      }
    }
  }
  tiles[1 * width + 1] = 'floor';
  tiles[(height - 2) * width + (width - 2)] = 'stairs_down';
  return tiles;
}

function countConnectedComponents4(
  width: number,
  height: number,
  active: Uint8Array,
): number {
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let comps = 0;
  for (let i = 0; i < active.length; i++) {
    if (active[i] !== 1 || visited[i] === 1) {
      continue;
    }
    comps++;
    visited[i] = 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    while (head < tail) {
      const cur = queue[head++] ?? 0;
      const cx = cur % width;
      const cy = (cur - cx) / width;
      if (cy > 0) {
        const nxt = cur - width;
        if (active[nxt] === 1 && visited[nxt] === 0) {
          visited[nxt] = 1;
          queue[tail++] = nxt;
        }
      }
      if (cx + 1 < width) {
        const nxt = cur + 1;
        if (active[nxt] === 1 && visited[nxt] === 0) {
          visited[nxt] = 1;
          queue[tail++] = nxt;
        }
      }
      if (cy + 1 < height) {
        const nxt = cur + width;
        if (active[nxt] === 1 && visited[nxt] === 0) {
          visited[nxt] = 1;
          queue[tail++] = nxt;
        }
      }
      if (cx > 0) {
        const nxt = cur - 1;
        if (active[nxt] === 1 && visited[nxt] === 0) {
          visited[nxt] = 1;
          queue[tail++] = nxt;
        }
      }
    }
  }
  return comps;
}

function buildMaskFromFloor(
  floor: DungeonFloor,
  flooded: readonly boolean[] | null,
  excludeTraps: boolean,
  excludeEliteRooms: readonly Room[],
): Uint8Array {
  const { width, height } = floor;
  const total = width * height;
  const active = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const t = floor.tiles[i];
    if (t === 'floor' || t === 'corridor' || t === 'stairs_down') {
      if (flooded === null || flooded[i] !== true) {
        active[i] = 1;
      }
    }
  }
  if (excludeTraps && floor.traps !== undefined) {
    for (const trap of floor.traps) {
      if (!trap.triggered && !trap.disarmed) {
        active[trap.pos.y * width + trap.pos.x] = 0;
      }
    }
  }
  for (const room of excludeEliteRooms) {
    for (let y = room.y; y < room.y + room.height; y++) {
      for (let x = room.x; x < room.x + room.width; x++) {
        active[y * width + x] = 0;
      }
    }
  }
  return active;
}

function countRoomWalkableAndDry(
  floor: DungeonFloor,
  mask: readonly boolean[],
  room: Room,
): { readonly walkable: number; readonly dry: number } {
  let walkable = 0;
  let dry = 0;
  for (let y = room.y; y < room.y + room.height; y++) {
    for (let x = room.x; x < room.x + room.width; x++) {
      const idx = y * floor.width + x;
      const t = floor.tiles[idx];
      if (t === 'floor' || t === 'corridor' || t === 'stairs_down') {
        walkable++;
        if (mask[idx] !== true) {
          dry++;
        }
      }
    }
  }
  return { walkable, dry };
}

function buildMultiEliteBypassFixture(
  eliteCount: number,
  includeTrappedAltBypass: boolean,
  includeSecretDoorway = true,
): {
  readonly floor: DungeonFloor;
  readonly elites: readonly Room[];
  readonly secretDoorwayNeighbors: readonly Point[];
} {
  // Layout on 50 x 36:
  // - Main hub H = floor block at (1..4, 1..4) with spawn at (2, 2).
  // - Elite E0 at (6..8, 1..3), connected to H via floor bridge at (5, 2).
  // - Elite E1 at (10..12, 1..3), connected to E0 via floor bridge at (9, 2).
  // - Single-elite bypass corridor `corr3`: (2, 5) -> (2, 6) -> (3..11, 6) -> (11, 5) -> (11, 4)
  //   touching H at (2, 4) and E1 at (11, 3). Notice (11, 4) is 4-adjacent to E1!
  //   In G \ E_all, (11, 4) has degree 1 (dead-end touching excluded E1).
  //   In G \ E0, `corr3` is the SOLE dry bridge from H to E1 (or sole trap-free bridge when
  //   trapped alt bypass `corr4` exists at y=8).
  // - Optional trapped alt bypass `corr4`: (3, 5) -> ... -> (12, 4) with an active trap at (7, 8).
  // - Unrevealed secret room behind cracked wall at (16, 2) with chamber at (17, 2) and TWO
  //   corridor main-side neighbors:
  //     A = (16, 1) inside E2 = (14..16, 1..1) [connected to E1 via (13, 1)]
  //     B = (16, 3) inside E3 = (14..16, 3..3) [connected to E1 via (13, 3)]
  //   In G, A and B are connected via E1; in G \ E_all, NEITHER A nor B is active;
  //   in G \ E2, ONLY B is active; in G \ E3, ONLY A is active!
  // - Remaining elite rooms E4 .. E_{eliteCount-1} placed cleanly on rows y >= 12.
  const w = 50;
  const h = 36;
  const tiles = new Array<TileKind>(w * h).fill('wall');
  const carveRect = (
    x0: number,
    y0: number,
    rw: number,
    rh: number,
    kind: TileKind = 'floor',
  ): void => {
    for (let y = y0; y < y0 + rh; y++) {
      for (let x = x0; x < x0 + rw; x++) {
        tiles[y * w + x] = kind;
      }
    }
  };

  // Hub H (1..4, 1..4)
  carveRect(1, 1, 4, 4, 'floor');
  // E0 (6..8, 1..3) and E1 (10..12, 1..3)
  carveRect(6, 1, 3, 3, 'floor');
  carveRect(10, 1, 3, 3, 'floor');
  // Bridges H <-> E0 <-> E1 as 'floor' so `corr3` is the primary corridor segment
  tiles[2 * w + 5] = 'floor';
  tiles[2 * w + 9] = 'floor';

  // Single-elite bypass corridor `corr3` connecting H (3, 4) to E1 (10, 3)
  tiles[5 * w + 3] = 'corridor';
  tiles[6 * w + 3] = 'corridor';
  for (let x = 3; x <= 10; x++) {
    tiles[6 * w + x] = 'corridor';
  }
  tiles[5 * w + 10] = 'corridor';
  tiles[4 * w + 10] = 'corridor';

  const traps: TrapNode[] = [];
  if (includeTrappedAltBypass) {
    // Secondary disjoint bypass `corr4` connecting H (1, 4) to E1 (12, 3) via active trap at (7, 8)
    for (let y = 5; y <= 8; y++) {
      tiles[y * w + 1] = 'floor';
    }
    for (let x = 1; x <= 12; x++) {
      tiles[8 * w + x] = 'floor';
    }
    for (let y = 4; y <= 8; y++) {
      tiles[y * w + 12] = 'floor';
    }
    traps.push({
      id: 'trap_alt_bypass',
      kind: 'spike_plate',
      pos: { x: 7, y: 8 },
      triggered: false,
      disarmed: false,
      visible: true,
    });
  }

  // Secret room setup: E2 = (14..16, 1..1) and E3 = (14..16, 3..3) connected to E1 via (13, 1) & (13, 3)
  const doorwayTileKind: TileKind = includeSecretDoorway ? 'corridor' : 'floor';
  carveRect(14, 1, 3, 1, doorwayTileKind);
  carveRect(14, 3, 3, 1, doorwayTileKind);
  tiles[1 * w + 13] = 'floor';
  tiles[3 * w + 13] = 'floor';
  if (includeSecretDoorway) {
    // Cracked wall at (16, 2) stays 'wall'; secret chamber at (17, 2)
    tiles[2 * w + 17] = 'floor';
  }

  const spawnRoom: Room = {
    id: 0,
    x: 1,
    y: 1,
    width: 4,
    height: 4,
    center: { x: 2, y: 2 },
    kind: 'spawn',
  };
  const elites: Room[] = [
    {
      id: 1,
      x: 6,
      y: 1,
      width: 3,
      height: 3,
      center: { x: 7, y: 2 },
      kind: 'elite',
    },
    {
      id: 2,
      x: 10,
      y: 1,
      width: 3,
      height: 3,
      center: { x: 11, y: 2 },
      kind: 'elite',
    },
    {
      id: 3,
      x: 14,
      y: 1,
      width: 3,
      height: 1,
      center: { x: 15, y: 1 },
      kind: 'elite',
    },
    {
      id: 4,
      x: 14,
      y: 3,
      width: 3,
      height: 1,
      center: { x: 15, y: 3 },
      kind: 'elite',
    },
  ];

  // Add remaining distinct elite rooms E4..E_{eliteCount-1} connected to a lower hall at y=10
  for (let x = 1; x <= 46; x++) {
    tiles[10 * w + x] = 'floor';
  }
  tiles[9 * w + 1] = 'floor';
  if (!includeTrappedAltBypass) {
    for (let y = 5; y <= 9; y++) {
      tiles[y * w + 1] = 'floor';
    }
  }
  tiles[10 * w + 46] = 'stairs_down';

  for (let i = 4; i < eliteCount; i++) {
    const idx = i - 4;
    const col = idx % 10;
    const row = Math.floor(idx / 10);
    const rx = 2 + col * 4;
    const ry = 12 + row * 5;
    carveRect(rx, ry, 3, 3, 'floor');
    // Connect each extra elite room to the lower hall via vertical floor links
    if (row === 0) {
      tiles[(ry - 1) * w + (rx + 1)] = 'floor';
    } else {
      tiles[(ry - 1) * w + (rx + 1)] = 'floor';
      tiles[(ry - 2) * w + (rx + 1)] = 'floor';
    }
    elites.push({
      id: i + 1,
      x: rx,
      y: ry,
      width: 3,
      height: 3,
      center: { x: rx + 1, y: ry + 1 },
      kind: 'elite',
    });
  }

  const secretRooms: SecretRoomNode[] = includeSecretDoorway
    ? [
        {
          id: 'sec_elite_doorway',
          pos: { x: 17, y: 2 },
          crackedWallPos: { x: 16, y: 2 },
          chamberTiles: [{ x: 17, y: 2 }],
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
      ]
    : [];

  const floor = make4FFloor({
    width: w,
    height: h,
    tiles,
    rooms: [spawnRoom, ...elites],
    playerPos: { x: 2, y: 2 },
    stairsPos: { x: 46, y: 10 },
    traps,
    secretRooms,
  });

  return {
    floor,
    elites,
    secretDoorwayNeighbors: [
      { x: 16, y: 1 },
      { x: 16, y: 3 },
    ],
  };
}

describe('[WORLD-AUD-55.1 & 55.2][P1] 4F corrode-tide fail-closed hardening', () => {
  it('1a. [WORLD-AUD-55.1] preserves >= 60% dry quota on unassigned 2x2 room id=99 when 59 overlapping 30x38 rooms exhaust roomAssignScanBudget (forward & reversed order)', () => {
    const w = 40;
    const h = 40;
    const tiles = makeOpenFloorTiles(w, h);
    const rooms: Room[] = [];
    for (let i = 0; i < 59; i++) {
      rooms.push({
        id: i + 1,
        x: 1,
        y: 1,
        width: 30,
        height: 38,
        center: { x: 16, y: 20 },
        kind: i === 0 ? 'spawn' : 'normal',
      });
    }
    const room99: Room = {
      id: 99,
      x: 32,
      y: 34,
      width: 2,
      height: 2,
      center: { x: 33, y: 35 },
      kind: 'normal',
    };
    rooms.push(room99);

    const floor = make4FFloor({
      width: w,
      height: h,
      tiles,
      rooms,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 38, y: 38 },
    });

    const mask = buildCorrodeTideMask(floor);
    const room99Stats = countRoomWalkableAndDry(floor, mask, room99);
    expect(room99Stats.walkable).toBe(4);
    expect(
      room99Stats.dry,
      `Room 99 dry tiles (${room99Stats.dry}/4) violated >= 60% dry quota (>= 3)!`,
    ).toBeGreaterThanOrEqual(Math.ceil(room99Stats.walkable * 0.6));

    // Assigned room 0 must also preserve its >= 60% dry quota.
    const room0 = rooms[0];
    if (room0 !== undefined) {
      const room0Stats = countRoomWalkableAndDry(floor, mask, room0);
      expect(room0Stats.dry).toBeGreaterThanOrEqual(
        Math.ceil(room0Stats.walkable * 0.6),
      );
    }

    // Room-permutation invariance must remain exact.
    const reversedMask = buildCorrodeTideMask({
      ...floor,
      rooms: floor.rooms.slice().reverse(),
    });
    expect(reversedMask).toEqual(mask);

    // Dry graph connectivity preserved.
    const beforeComps = countConnectedComponents4(
      w,
      h,
      buildMaskFromFloor(floor, null, false, []),
    );
    const afterComps = countConnectedComponents4(
      w,
      h,
      buildMaskFromFloor(floor, mask, false, []),
    );
    expect(afterComps).toBe(beforeComps);
  });

  it('1b. [WORLD-AUD-55.1] blocks Pass 1, Pass 2, Pass 2b, and Pass 3 from bypassing >= 60% dry quota on unassigned floor & corridor rooms', () => {
    const w = 40;
    const h = 40;
    // Wall off the 30x38 overlapping region except protected spawn/stairs so Pass 1 + Pass 2
    // flood 0 tiles in rooms 1..59, forcing Pass 2b and Pass 3 to execute against unassigned rooms!
    const tiles = new Array<TileKind>(w * h).fill('wall');
    tiles[1 * w + 1] = 'floor';
    tiles[1 * w + 2] = 'stairs_down';
    // Unassigned floor room 99 at (32..33, 34..35) [contains odd,odd tile (33,35) for Pass 3]
    for (let y = 34; y <= 35; y++) {
      for (let x = 32; x <= 33; x++) {
        tiles[y * w + x] = 'floor';
      }
    }
    // Unassigned corridor room 100 at (35..36, 34..35) [Pass 1 corridor target]
    for (let y = 34; y <= 35; y++) {
      for (let x = 35; x <= 36; x++) {
        tiles[y * w + x] = 'corridor';
      }
    }
    // Bridge rooms 99 and 100
    tiles[34 * w + 34] = 'floor';

    const rooms: Room[] = [];
    for (let i = 0; i < 59; i++) {
      rooms.push({
        id: i + 1,
        x: 1,
        y: 1,
        width: 30,
        height: 38,
        center: { x: 1, y: 1 },
        kind: i === 0 ? 'spawn' : 'normal',
      });
    }
    const room99: Room = {
      id: 99,
      x: 32,
      y: 34,
      width: 2,
      height: 2,
      center: { x: 32, y: 34 },
      kind: 'normal',
    };
    const room100: Room = {
      id: 100,
      x: 35,
      y: 34,
      width: 2,
      height: 2,
      center: { x: 35, y: 34 },
      kind: 'normal',
    };
    rooms.push(room99, room100);

    const floor = make4FFloor({
      width: w,
      height: h,
      tiles,
      rooms,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 2, y: 1 },
    });

    const mask = buildCorrodeTideMask(floor);
    const r99 = countRoomWalkableAndDry(floor, mask, room99);
    const r100 = countRoomWalkableAndDry(floor, mask, room100);
    expect(r99.dry).toBeGreaterThanOrEqual(Math.ceil(r99.walkable * 0.6));
    expect(r100.dry).toBeGreaterThanOrEqual(Math.ceil(r100.walkable * 0.6));
    // Fail-closed: unassigned tiles must not be flooded at all when budget is exhausted.
    expect(r99.dry).toBe(4);
    expect(r100.dry).toBe(4);
  });

  it('2a. [WORLD-AUD-55.2] preserves exact single-elite connectivity G \\ (E_i U flooded) for 16, 17, and 24 elite rooms', () => {
    for (const eliteCount of [16, 17, 24]) {
      const { floor, elites } = buildMultiEliteBypassFixture(
        eliteCount,
        false,
        false,
      );
      const mask = buildCorrodeTideMask(floor);

      // Global graphs: G and G \ E_all
      for (const excluded of [[] as readonly Room[], elites] as const) {
        const before = countConnectedComponents4(
          floor.width,
          floor.height,
          buildMaskFromFloor(floor, null, false, excluded),
        );
        const after = countConnectedComponents4(
          floor.width,
          floor.height,
          buildMaskFromFloor(floor, mask, false, excluded),
        );
        expect(after).toBe(before);
      }

      // Every SINGLE elite room exclusion: G \ (E_i U flooded)
      for (let i = 0; i < elites.length; i++) {
        const elite = elites[i];
        if (elite === undefined) continue;
        const before = countConnectedComponents4(
          floor.width,
          floor.height,
          buildMaskFromFloor(floor, null, false, [elite]),
        );
        const after = countConnectedComponents4(
          floor.width,
          floor.height,
          buildMaskFromFloor(floor, mask, false, [elite]),
        );
        expect(
          after,
          `Single-elite E_${i} (elites=${eliteCount}): comps ${before} -> ${after}`,
        ).toBe(before);
      }

      // Room-permutation invariance.
      const reversedMask = buildCorrodeTideMask({
        ...floor,
        rooms: floor.rooms.slice().reverse(),
      });
      expect(reversedMask).toEqual(mask);
    }
  });

  it('2b. [WORLD-AUD-55.2] preserves trap-free single-elite connectivity G \\ (E_i U traps U flooded) for 16, 17, and 24 elite rooms', () => {
    for (const eliteCount of [16, 17, 24]) {
      const { floor, elites } = buildMultiEliteBypassFixture(
        eliteCount,
        true,
        false,
      );
      const mask = buildCorrodeTideMask(floor);

      // Global graphs with and without traps
      for (const [excludeTraps, excluded] of [
        [false, [] as readonly Room[]],
        [true, [] as readonly Room[]],
        [false, elites],
        [true, elites],
      ] as const) {
        const before = countConnectedComponents4(
          floor.width,
          floor.height,
          buildMaskFromFloor(floor, null, excludeTraps, excluded),
        );
        const after = countConnectedComponents4(
          floor.width,
          floor.height,
          buildMaskFromFloor(floor, mask, excludeTraps, excluded),
        );
        expect(after).toBe(before);
      }

      // Every SINGLE elite room exclusion with traps excluded: G \ (E_i U traps U flooded)
      for (let i = 0; i < elites.length; i++) {
        const elite = elites[i];
        if (elite === undefined) continue;
        for (const excludeTraps of [false, true]) {
          const before = countConnectedComponents4(
            floor.width,
            floor.height,
            buildMaskFromFloor(floor, null, excludeTraps, [elite]),
          );
          const after = countConnectedComponents4(
            floor.width,
            floor.height,
            buildMaskFromFloor(floor, mask, excludeTraps, [elite]),
          );
          expect(
            after,
            `Trap-free single-elite E_${i} (elites=${eliteCount}, excludeTraps=${excludeTraps}): comps ${before} -> ${after}`,
          ).toBe(before);
        }
      }

      expect(
        buildCorrodeTideMask({
          ...floor,
          rooms: floor.rooms.slice().reverse(),
        }),
      ).toEqual(mask);
    }
  });

  it('2c. [WORLD-AUD-55.2] preserves unrevealed secret-room elite-adjacent doorways for 16, 17, and 24 elite rooms', () => {
    for (const eliteCount of [16, 17, 24]) {
      const { floor, elites, secretDoorwayNeighbors } =
        buildMultiEliteBypassFixture(eliteCount, true, true);
      const mask = buildCorrodeTideMask(floor);

      // Unrevealed secret room behind elite-adjacent doorway: both A (in E2) and B (in E3)
      // must stay dry so G \ E2 still has dry B and G \ E3 still has dry A!
      for (const pt of secretDoorwayNeighbors) {
        expect(
          mask[pt.y * floor.width + pt.x],
          `Secret doorway neighbor (${pt.x},${pt.y}) flooded at elites=${eliteCount}`,
        ).toBe(false);
      }

      // Verify every single-elite connectivity invariant also holds here.
      for (let i = 0; i < elites.length; i++) {
        const elite = elites[i];
        if (elite === undefined) continue;
        for (const excludeTraps of [false, true]) {
          expect(
            countConnectedComponents4(
              floor.width,
              floor.height,
              buildMaskFromFloor(floor, mask, excludeTraps, [elite]),
            ),
          ).toBe(
            countConnectedComponents4(
              floor.width,
              floor.height,
              buildMaskFromFloor(floor, null, excludeTraps, [elite]),
            ),
          );
        }
      }

      expect(
        buildCorrodeTideMask({
          ...floor,
          rooms: floor.rooms.slice().reverse(),
        }),
      ).toEqual(mask);
    }
  });

  it('2d. [WORLD-AUD-55.2] preserves ALL 400 single-elite connectivity graphs on 120x120 and bounds 300x300 x 5,000 elite rooms to < 100ms (warm min-of-3)', () => {
    // Part 1: 120x120 with 400 elite rooms + active trap + corridor lattice (check EVERY single E_i!)
    const w1 = 120;
    const h1 = 120;
    const tiles1 = makeCorridorLatticeTiles(w1, h1);
    const elites400: Room[] = [];
    for (let i = 0; i < 400; i++) {
      const rx = 2 + (i % 20) * 5;
      const ry = 2 + Math.floor(i / 20) * 5;
      elites400.push({
        id: i + 1,
        x: rx,
        y: ry,
        width: 3,
        height: 3,
        center: { x: rx + 1, y: ry + 1 },
        kind: 'elite',
      });
      for (let y = ry; y < ry + 3; y++) {
        for (let x = rx; x < rx + 3; x++) {
          tiles1[y * w1 + x] = 'floor';
        }
      }
    }
    const floor400 = make4FFloor({
      width: w1,
      height: h1,
      tiles: tiles1,
      rooms: elites400,
      traps: [
        {
          id: 'trap_400',
          kind: 'spike_plate',
          pos: { x: 1, y: 3 },
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
    });

    const { result: mask400, bestMs: ms400 } = measureWarmMinMs(() =>
      buildCorrodeTideMask(floor400),
    );
    expect(
      ms400,
      `120x120 x 400 elite rooms took ${ms400.toFixed(2)}ms`,
    ).toBeLessThan(100);

    // Verify all 400 single-elite graphs (with and without traps)
    const baseClean1 = buildMaskFromFloor(floor400, null, true, []);
    const floodClean1 = buildMaskFromFloor(floor400, mask400, true, []);
    const baseWalk1 = buildMaskFromFloor(floor400, null, false, []);
    const floodWalk1 = buildMaskFromFloor(floor400, mask400, false, []);
    for (let i = 0; i < elites400.length; i++) {
      const elite = elites400[i];
      if (elite === undefined) continue;
      for (const [bSrc, fSrc] of [
        [baseClean1, floodClean1],
        [baseWalk1, floodWalk1],
      ] as const) {
        const bCopy = bSrc.slice();
        const fCopy = fSrc.slice();
        for (let y = elite.y; y < elite.y + elite.height; y++) {
          for (let x = elite.x; x < elite.x + elite.width; x++) {
            bCopy[y * w1 + x] = 0;
            fCopy[y * w1 + x] = 0;
          }
        }
        expect(countConnectedComponents4(w1, h1, fCopy)).toBe(
          countConnectedComponents4(w1, h1, bCopy),
        );
      }
    }
    expect(
      buildCorrodeTideMask({
        ...floor400,
        rooms: floor400.rooms.slice().reverse(),
      }),
    ).toEqual(mask400);

    // Part 2: 300x300 with 5,000 elite rooms + active trap (< 100ms warm min-of-3, < 15 MB ArrayBuffer)
    const w2 = 300;
    const h2 = 300;
    const tiles2 = makeCorridorLatticeTiles(w2, h2);
    const elites5k: Room[] = [];
    for (let i = 0; i < 5_000; i++) {
      const rx = 2 + (i % 70) * 4;
      const ry = 2 + Math.floor(i / 70) * 4;
      if (rx + 3 >= w2 || ry + 3 >= h2) {
        continue;
      }
      elites5k.push({
        id: i + 1,
        x: rx,
        y: ry,
        width: 3,
        height: 3,
        center: { x: rx + 1, y: ry + 1 },
        kind: 'elite',
      });
    }
    const floor5k = make4FFloor({
      width: w2,
      height: h2,
      tiles: tiles2,
      rooms: elites5k,
      traps: [
        {
          id: 'trap_5k',
          kind: 'spike_plate',
          pos: { x: 1, y: 3 },
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
    });

    const runs = 3;
    const bufBefore = process.memoryUsage().arrayBuffers;
    const { result: mask5k, bestMs: ms5k } = measureWarmMinMs(
      () => buildCorrodeTideMask(floor5k),
      runs,
    );
    const deltaMB =
      (process.memoryUsage().arrayBuffers - bufBefore) /
      (1024 * 1024 * (1 + runs));
    expect(
      ms5k,
      `300x300 x ${elites5k.length} elite rooms took ${ms5k.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(deltaMB).toBeLessThan(15);

    // Verify room-permutation invariance and sampled single-elite connectivity on 300x300
    expect(
      buildCorrodeTideMask({
        ...floor5k,
        rooms: floor5k.rooms.slice().reverse(),
      }),
    ).toEqual(mask5k);
    for (const idx of [0, 17, 500, elites5k.length - 1]) {
      const elite = elites5k[idx];
      if (elite === undefined) continue;
      expect(
        countConnectedComponents4(
          w2,
          h2,
          buildMaskFromFloor(floor5k, mask5k, true, [elite]),
        ),
      ).toBe(
        countConnectedComponents4(
          w2,
          h2,
          buildMaskFromFloor(floor5k, null, true, [elite]),
        ),
      );
    }
  });

  it('3. preserves 90-floor 4F SHA-256 zero-drift lock and fail-closed Proxy/sparse contracts', () => {
    const lockHasher = createHash('sha256');
    let lockCount = 0;
    const dims90: readonly (readonly [number, number, number])[] = [
      [44, 28, 40],
      [56, 36, 15],
      [64, 44, 10],
      [28, 20, 15],
      [24, 18, 10],
    ];
    for (const [w, h, count] of dims90) {
      for (let i = 0; i < count; i++) {
        const seed = 52000 + w * 131 + h * 17 + i * 997;
        const base = generateDungeonFloor(createRngCursor(createRngState(seed)), {
          width: w,
          height: h,
          floorIndex: 4,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        });
        let floor = base;
        if (i % 6 === 5) {
          let promoted = 0;
          const rooms: Room[] = base.rooms.map((r) => {
            if (
              r.kind !== 'spawn' &&
              r.kind !== 'stairs' &&
              r.kind !== 'elite' &&
              promoted < 2
            ) {
              promoted++;
              return { ...r, kind: 'elite' };
            }
            return r;
          });
          floor = { ...base, rooms };
        }
        const mask = buildCorrodeTideMask(floor);
        const st = evaluateCorrodeTide(floor, 3);
        lockHasher.update(
          `f${lockCount}_${w}x${h}_s${seed}:${maskToBits(mask)}|${st.period},${st.phase},${maskToBits(st.floodedMask)}\n`,
        );
        lockCount++;
      }
    }
    expect(lockCount).toBe(90);
    expect(lockHasher.digest('hex')).toBe(
      '5493734113e0db17547f45656c0824749b03e2340d6edc258e49595252e31243',
    );

    // Fail-closed Proxy & sparse guards
    const base = make4FFloor({
      width: 12,
      height: 10,
      tiles: makeOpenFloorTiles(12, 10),
      rooms: [
        {
          id: 0,
          x: 1,
          y: 1,
          width: 4,
          height: 4,
          center: { x: 2, y: 2 },
          kind: 'spawn',
        },
      ],
    });
    const proxyFloor: DungeonFloor = {
      ...base,
      rooms: new Proxy([] as Room[], {
        get() {
          throw new Error('hostile proxy');
        },
      }),
    };
    expect(buildCorrodeTideMask(proxyFloor).every((v) => v === false)).toBe(
      true,
    );

    const sparseTiles = makeOpenFloorTiles(12, 10);
    delete sparseTiles[4 * 12 + 4];
    const sparseMask = buildCorrodeTideMask({ ...base, tiles: sparseTiles });
    expect(sparseMask.length).toBe(120);
    expect(sparseMask[4 * 12 + 4]).toBe(false);
  });
});
