import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  findPath,
  generateDungeonFloor,
  isWalkable,
  markEncounterResolved,
  markShrineClaimed,
  movePlayer,
  renderDungeonAscii,
  tileAt,
  updateFloorVisibility,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import type {
  Direction,
  DungeonFloor,
  DungeonRng,
  EncounterNode,
  Point,
  Room,
  TileKind,
} from '../src/sim/dungeon';

/** Self-contained deterministic Mulberry32 PRNG for isolated dungeon tests. */
function createTestRng(seed: number): DungeonRng {
  let state = seed >>> 0;
  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    nextFloat(): number {
      return nextUint32() / 0x1_0000_0000;
    },
    nextInt(min: number, maxInclusive: number): number {
      if (maxInclusive <= min) return min;
      const span = maxInclusive - min + 1;
      return min + (nextUint32() % span);
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const prop of Object.values(value as Record<string, unknown>)) {
      deepFreeze(prop);
    }
  }
  return value;
}

function pointKey(p: Point): string {
  return `${p.x},${p.y}`;
}

function directionBetween(from: Point, to: Point): Direction {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 1 && dy === 0) return 'right';
  if (dx === -1 && dy === 0) return 'left';
  if (dx === 0 && dy === 1) return 'down';
  if (dx === 0 && dy === -1) return 'up';
  throw new Error(`Points (${from.x},${from.y}) -> (${to.x},${to.y}) are not adjacent`);
}

function isPointInRoom(p: Point, room: Room): boolean {
  return (
    p.x >= room.x &&
    p.x < room.x + room.width &&
    p.y >= room.y &&
    p.y < room.y + room.height
  );
}

function makeTestEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'wild_corrode_01',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
  };
}

function makeSyntheticFloor(
  rows: readonly string[],
  playerPos: Point,
  visionRadius = 6,
  options?: { readonly isBossFloor?: boolean; readonly stairsUnlocked?: boolean },
): DungeonFloor {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];
  let stairsPos: Point = { x: playerPos.x, y: playerPos.y };

  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') {
        tiles.push('wall');
      } else if (ch === ',') {
        tiles.push('corridor');
      } else if (ch === '>') {
        tiles.push('stairs_down');
        stairsPos = { x, y };
      } else {
        tiles.push('floor');
      }
    }
  }

  const isBossFloor = options?.isBossFloor ?? false;
  const stairsUnlocked = options?.stairsUnlocked ?? !isBossFloor;
  const visible = computeVisible(width, height, tiles, playerPos, visionRadius);
  return {
    width,
    height,
    floorIndex: 1,
    isBossFloor,
    stairsUnlocked,
    tiles,
    rooms: [
      {
        id: 0,
        x: 1,
        y: 1,
        width: Math.max(1, width - 2),
        height: Math.max(1, height - 2),
        center: playerPos,
        kind: 'spawn',
      },
    ],
    playerPos,
    stairsPos,
    encounters: [],
    shrines: [],
    visionRadius,
    visible,
    explored: visible.slice(),
  };
}

/**
 * Checks whether a floor contains at least one genuine topological cycle
 * (i.e., a corridor tile on a shortest path between two distinct room centers
 * whose removal still leaves those rooms connected by an alternate route).
 */
function hasTacticalDetourLoop(floor: DungeonFloor): boolean {
  const { width, tiles, rooms } = floor;
  for (let i = 0; i < rooms.length; i++) {
    const ra = rooms[i];
    if (ra === undefined) continue;
    for (let j = i + 1; j < rooms.length; j++) {
      const rb = rooms[j];
      if (rb === undefined) continue;
      const shortest = findPath(floor, ra.center, rb.center);
      if (shortest === null || shortest.length < 4) continue;

      for (const pt of shortest) {
        const idx = pt.y * width + pt.x;
        if (tiles[idx] !== 'corridor') continue;

        const blockedTiles = tiles.slice();
        blockedTiles[idx] = 'wall';
        const modified: DungeonFloor = { ...floor, tiles: blockedTiles };
        const alt = findPath(modified, ra.center, rb.center);
        if (alt !== null && alt.length > shortest.length) {
          return true;
        }
      }
    }
  }
  return false;
}

describe('dungeon generator determinism & serialization', () => {
  it('produces byte-identical floors and ASCII output for identical seeds', () => {
    const a = generateDungeonFloor(createTestRng(20261128));
    const b = generateDungeonFloor(createTestRng(20261128));

    expect(a).toEqual(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(renderDungeonAscii(a, 'full')).toBe(renderDungeonAscii(b, 'full'));
    expect(renderDungeonAscii(a, 'fog')).toBe(renderDungeonAscii(b, 'fog'));
  });

  it('produces distinct layouts for different seeds and round-trips cleanly via JSON', () => {
    const a = generateDungeonFloor(createTestRng(101));
    const b = generateDungeonFloor(createTestRng(202));

    expect(renderDungeonAscii(a, 'full')).not.toBe(renderDungeonAscii(b, 'full'));
    const roundTripped = JSON.parse(JSON.stringify(a)) as DungeonFloor;
    expect(roundTripped).toEqual(a);
  });

  it('handles pathological constant RNG streams without hanging or breaking invariants', () => {
    const zeroRng: DungeonRng = {
      nextFloat: () => 0,
      nextInt: (min) => min,
    };
    const maxRng: DungeonRng = {
      nextFloat: () => 0.999999,
      nextInt: (_min, max) => max,
    };

    for (const rng of [zeroRng, maxRng]) {
      const floor = generateDungeonFloor(rng);
      expect(floor.rooms.length).toBeGreaterThanOrEqual(5);
      expect(isWalkable(floor, floor.playerPos.x, floor.playerPos.y)).toBe(true);
      expect(findPath(floor, floor.playerPos, floor.stairsPos)).not.toBeNull();
      for (const room of floor.rooms) {
        expect(findPath(floor, floor.playerPos, room.center)).not.toBeNull();
      }
      for (const enc of floor.encounters) {
        expect(findPath(floor, floor.playerPos, enc.pos)).not.toBeNull();
      }
      for (const shrine of floor.shrines) {
        expect(findPath(floor, floor.playerPos, shrine.pos)).not.toBeNull();
      }
    }
  });
});

describe('100-seed dungeon invariant fuzzing', () => {
  it('satisfies all structural, placement, and 100% reachability invariants across 100 seeds', () => {
    let floorsWithLoops = 0;

    for (let seed = 1; seed <= 100; seed++) {
      const floor = generateDungeonFloor(createTestRng(seed * 7919), {
        floorIndex: (seed % 5) + 1,
      });

      // Dimensions & array sizes
      expect(floor.width).toBe(44);
      expect(floor.height).toBe(28);
      expect(floor.tiles.length).toBe(floor.width * floor.height);
      expect(floor.visible.length).toBe(floor.tiles.length);
      expect(floor.explored.length).toBe(floor.tiles.length);

      // Solid outer border
      for (let x = 0; x < floor.width; x++) {
        expect(tileAt(floor, x, 0)).toBe('wall');
        expect(tileAt(floor, x, floor.height - 1)).toBe('wall');
      }
      for (let y = 0; y < floor.height; y++) {
        expect(tileAt(floor, 0, y)).toBe('wall');
        expect(tileAt(floor, floor.width - 1, y)).toBe('wall');
      }

      // Room count & role uniqueness
      expect(floor.rooms.length).toBeGreaterThanOrEqual(5);
      const spawnRooms = floor.rooms.filter((r) => r.kind === 'spawn');
      const stairsRooms = floor.rooms.filter((r) => r.kind === 'stairs');
      expect(spawnRooms.length).toBe(1);
      expect(stairsRooms.length).toBe(1);

      const spawnRoom = spawnRooms[0]!;
      const stairsRoom = stairsRooms[0]!;
      expect(stairsRoom.id).not.toBe(spawnRoom.id);

      // Player & stairs positions
      expect(isWalkable(floor, floor.playerPos.x, floor.playerPos.y)).toBe(true);
      expect(tileAt(floor, floor.stairsPos.x, floor.stairsPos.y)).toBe('stairs_down');
      expect(floor.playerPos).toEqual(spawnRoom.center);
      expect(floor.stairsPos).toEqual(stairsRoom.center);

      // Entity counts
      expect(floor.encounters.length).toBeGreaterThanOrEqual(3);
      expect(floor.encounters.length).toBeLessThanOrEqual(6);
      expect(floor.shrines.length).toBeGreaterThanOrEqual(1);
      expect(floor.shrines.length).toBeLessThanOrEqual(2);

      // Zero entity overlap & walkable placement
      const occupied = new Set<string>([
        pointKey(floor.playerPos),
        pointKey(floor.stairsPos),
      ]);
      expect(occupied.size).toBe(2);

      for (const shrine of floor.shrines) {
        expect(isWalkable(floor, shrine.pos.x, shrine.pos.y)).toBe(true);
        const key = pointKey(shrine.pos);
        expect(occupied.has(key)).toBe(false);
        occupied.add(key);
      }

      const defaultSpeciesPool = new Set<string>([
        'wild_corrode_01',
        'wild_seal_01',
        'wild_echo_01',
        'wild_ember_01',
      ]);

      for (const enc of floor.encounters) {
        expect(isWalkable(floor, enc.pos.x, enc.pos.y)).toBe(true);
        const key = pointKey(enc.pos);
        expect(occupied.has(key)).toBe(false);
        occupied.add(key);

        expect(enc.aiState).toBe('idle');
        expect(enc.resolved).toBe(false);
        if (enc.tier === 'boss') {
          expect(enc.speciesId).toBe('boss_ruin_warden');
          expect(enc.aggroRadius).toBe(7);
        } else {
          expect(defaultSpeciesPool.has(enc.speciesId)).toBe(true);
          expect(enc.aggroRadius).toBe(6);
        }
      }

      // Boss floors (every 3rd floor by default) lock stairs and spawn a boss encounter
      const expectedBossFloor = floor.floorIndex % 3 === 0;
      expect(floor.isBossFloor).toBe(expectedBossFloor);
      expect(floor.stairsUnlocked).toBe(!expectedBossFloor);
      if (expectedBossFloor) {
        expect(floor.encounters.some((e) => e.tier === 'boss')).toBe(true);
      } else {
        expect(floor.encounters.some((e) => e.tier === 'boss')).toBe(false);
      }

      // 100% BFS reachability from player spawn
      expect(findPath(floor, floor.playerPos, floor.stairsPos)).not.toBeNull();
      for (const room of floor.rooms) {
        expect(findPath(floor, floor.playerPos, room.center)).not.toBeNull();
      }
      for (const shrine of floor.shrines) {
        expect(findPath(floor, floor.playerPos, shrine.pos)).not.toBeNull();
      }
      for (const enc of floor.encounters) {
        expect(findPath(floor, floor.playerPos, enc.pos)).not.toBeNull();
      }

      if (hasTacticalDetourLoop(floor)) {
        floorsWithLoops++;
      }
    }

    // Vast majority of floors must provide genuine flanking/detour cycles.
    expect(floorsWithLoops).toBeGreaterThanOrEqual(90);
  });
});

describe('symmetric shadowcasting FOV & fog-of-war', () => {
  it('always reveals origin, blocks tiles behind walls, and reveals blocking walls', () => {
    const floor = makeSyntheticFloor(
      [
        '#########',
        '#.......#',
        '#...#...#',
        '#.......#',
        '#########',
      ],
      { x: 2, y: 2 },
      6,
    );

    const vis = (x: number, y: number): boolean =>
      floor.visible[y * floor.width + x] ?? false;

    expect(vis(2, 2)).toBe(true); // origin
    expect(vis(3, 2)).toBe(true); // open tile before pillar
    expect(vis(4, 2)).toBe(true); // pillar wall itself is visible
    expect(vis(5, 2)).toBe(false); // directly behind pillar is hidden
    expect(vis(6, 2)).toBe(false); // further behind pillar is hidden
  });

  it('handles edge cases: radius 0 and out-of-bounds origin', () => {
    const floor = makeSyntheticFloor(
      [
        '#####',
        '#...#',
        '#####',
      ],
      { x: 2, y: 1 },
      0,
    );

    const visibleCount = floor.visible.filter(Boolean).length;
    expect(visibleCount).toBe(1);
    expect(floor.visible[1 * floor.width + 2]).toBe(true);

    const oob = computeVisible(floor.width, floor.height, floor.tiles, { x: -1, y: 1 }, 5);
    expect(oob.every((v) => !v)).toBe(true);
  });

  it('is strictly symmetric across all walkable tile pairs on generated dungeons', () => {
    for (const seed of [7, 42, 1337, 9001]) {
      const floor = generateDungeonFloor(createTestRng(seed), {
        width: 30,
        height: 20,
        visionRadius: 6,
      });

      const walkable: Point[] = [];
      for (let y = 0; y < floor.height; y++) {
        for (let x = 0; x < floor.width; x++) {
          if (isWalkable(floor, x, y)) {
            walkable.push({ x, y });
          }
        }
      }

      const visFrom = walkable.map((p) =>
        computeVisible(floor.width, floor.height, floor.tiles, p, floor.visionRadius),
      );

      for (let i = 0; i < walkable.length; i++) {
        const a = walkable[i]!;
        const visA = visFrom[i]!;
        const aIdx = a.y * floor.width + a.x;

        for (let j = i + 1; j < walkable.length; j++) {
          const b = walkable[j]!;
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          if (dx * dx + dy * dy > floor.visionRadius * floor.visionRadius) {
            continue;
          }
          const bIdx = b.y * floor.width + b.x;
          const aSeesB = visA[bIdx] ?? false;
          const bSeesA = visFrom[j]![aIdx] ?? false;
          expect(aSeesB).toBe(bSeesA);
        }
      }
    }
  });

  it('preserves explored memory after moving out of sight and does not mutate input', () => {
    const startFloor = deepFreeze(
      makeSyntheticFloor(
        [
          '###############',
          '#.............#',
          '###############',
        ],
        { x: 1, y: 1 },
        3,
      ),
    );

    const startIdx = 1 * startFloor.width + 1;
    expect(startFloor.visible[startIdx]).toBe(true);
    expect(startFloor.explored[startIdx]).toBe(true);

    let current = startFloor;
    for (let step = 0; step < 6; step++) {
      const res = movePlayer(current, 'right');
      expect(res.moved).toBe(true);
      current = res.floor;
    }

    // Origin tile is now 6 tiles behind (radius 3) -> no longer visible, still explored.
    expect(current.playerPos).toEqual({ x: 7, y: 1 });
    expect(current.visible[startIdx]).toBe(false);
    expect(current.explored[startIdx]).toBe(true);

    // Pure updateFloorVisibility also respects immutability.
    const frozen = deepFreeze(current);
    const refreshed = updateFloorVisibility(frozen);
    expect(refreshed.visible).toEqual(frozen.visible);
    expect(refreshed.explored).toEqual(frozen.explored);
  });

  it('guards invalid grid dimensions and malformed tiles without throwing in computeVisible and updateFloorVisibility', () => {
    const baseFloor = deepFreeze(
      makeSyntheticFloor(
        [
          '#####',
          '#...#',
          '#####',
        ],
        { x: 2, y: 1 },
        4,
      ),
    );
    const expectedNumericKeys = (len: number): string[] =>
      Array.from({ length: len }, (_, i) => String(i));

    const badDims: ReadonlyArray<{ readonly width: number; readonly height: number }> = [
      { width: Number.NaN, height: 3 },
      { width: 5, height: Number.NaN },
      { width: Number.NaN, height: Number.NaN },
      { width: -4, height: 3 },
      { width: 5, height: -4 },
      { width: -4, height: -5 },
      { width: 0, height: 3 },
      { width: 5, height: 0 },
      { width: 0, height: 0 },
      { width: 10.5, height: 3 },
      { width: 5, height: 8.5 },
      { width: 2.5, height: 4 }, // fractional width with integer product 10
      { width: Number.POSITIVE_INFINITY, height: 3 },
      { width: 5, height: Number.POSITIVE_INFINITY },
      { width: Number.NEGATIVE_INFINITY, height: 3 },
      { width: 1_000_000, height: 1_000_000 },
    ];

    for (const dims of badDims) {
      const vis = computeVisible(
        dims.width,
        dims.height,
        baseFloor.tiles,
        { x: 1, y: 1 },
        4,
      );
      expect(vis).toEqual([]);
      expect(Object.keys(vis)).toEqual([]);

      const badFloor = deepFreeze({
        ...baseFloor,
        width: dims.width,
        height: dims.height,
      });
      const updated = updateFloorVisibility(badFloor);
      expect(updated).toBe(badFloor);
    }

    // Even when tiles.length numerically matches width * height, non-integer or negative dimensions must be rejected.
    const matchingProductCases: ReadonlyArray<{
      readonly width: number;
      readonly height: number;
      readonly tiles: readonly TileKind[];
    }> = [
      { width: 2.5, height: 4, tiles: new Array<TileKind>(10).fill('floor') },
      { width: -4, height: -5, tiles: new Array<TileKind>(20).fill('floor') },
    ];
    for (const c of matchingProductCases) {
      expect(computeVisible(c.width, c.height, c.tiles, { x: 1, y: 1 }, 4)).toEqual([]);
      const badFloor = deepFreeze({
        ...baseFloor,
        width: c.width,
        height: c.height,
        tiles: c.tiles,
      });
      expect(updateFloorVisibility(badFloor)).toBe(badFloor);
    }

    // Malformed tiles lengths (truncated or oversized) must not throw or alias stride.
    const badTileBuffers: ReadonlyArray<readonly TileKind[]> = [
      [],
      baseFloor.tiles.slice(0, 5),
      [...baseFloor.tiles, 'wall'],
    ];
    for (const badTiles of badTileBuffers) {
      const vis = computeVisible(
        baseFloor.width,
        baseFloor.height,
        badTiles,
        baseFloor.playerPos,
        baseFloor.visionRadius,
      );
      expect(vis).toEqual([]);

      const badTilesFloor = deepFreeze({
        ...baseFloor,
        tiles: badTiles,
      });
      expect(updateFloorVisibility(badTilesFloor)).toBe(badTilesFloor);
    }

    // Defensive explored normalization when floor.explored is shorter or longer than total.
    const total = baseFloor.width * baseFloor.height;
    const emptyExploredFloor = deepFreeze({
      ...baseFloor,
      explored: [],
    });
    const normalizedEmpty = updateFloorVisibility(emptyExploredFloor);
    expect(normalizedEmpty.visible).toEqual(baseFloor.visible);
    expect(normalizedEmpty.explored).toEqual(baseFloor.visible);
    expect(normalizedEmpty.explored.length).toBe(total);
    expect(Object.keys(normalizedEmpty.explored)).toEqual(expectedNumericKeys(total));

    const shortExploredFloor = deepFreeze({
      ...baseFloor,
      visionRadius: 0,
      explored: [true, false, true],
    });
    const normalizedShort = updateFloorVisibility(shortExploredFloor);
    expect(normalizedShort.explored.length).toBe(total);
    expect(normalizedShort.explored[0]).toBe(true);
    expect(normalizedShort.explored[2]).toBe(true);
    expect(normalizedShort.explored[1 * baseFloor.width + 2]).toBe(true);
    expect(normalizedShort.explored.every((v) => typeof v === 'boolean')).toBe(true);
    expect(Object.keys(normalizedShort.explored)).toEqual(expectedNumericKeys(total));

    const longExploredFloor = deepFreeze({
      ...baseFloor,
      explored: new Array<boolean>(total + 10).fill(true),
    });
    const normalizedLong = updateFloorVisibility(longExploredFloor);
    expect(normalizedLong.explored.length).toBe(total);
    expect(normalizedLong.explored.every((v) => v === true)).toBe(true);
    expect(Object.keys(normalizedLong.explored)).toEqual(expectedNumericKeys(total));
  });

  it('rejects fractional, NaN, and out-of-bounds origins without writing stray keys and handles degenerate radii deterministically', () => {
    // 10x6 grid: origin { x: 2.5, y: 3.5 } yields 3.5 * 10 + 2.5 = 37.5 (non-integer key bug).
    const grid10x6 = deepFreeze(
      makeSyntheticFloor(
        [
          '##########',
          '#........#',
          '#........#',
          '#........#',
          '#........#',
          '##########',
        ],
        { x: 2, y: 2 },
        5,
      ),
    );
    const total60 = grid10x6.width * grid10x6.height;
    const expectedKeys60 = Array.from({ length: total60 }, (_, i) => String(i));

    const badOrigins: readonly Point[] = [
      { x: 2.5, y: 3.5 },
      { x: 2.5, y: 2 },
      { x: 2, y: 3.5 },
      { x: Number.NaN, y: 2 },
      { x: 2, y: Number.NaN },
      { x: Number.NaN, y: Number.NaN },
      { x: Number.POSITIVE_INFINITY, y: 2 },
      { x: 2, y: Number.NEGATIVE_INFINITY },
      { x: -1, y: 2 },
      { x: 10, y: 2 },
      { x: 2, y: -1 },
      { x: 2, y: 6 },
    ];

    for (const origin of badOrigins) {
      const vis = computeVisible(
        grid10x6.width,
        grid10x6.height,
        grid10x6.tiles,
        origin,
        5,
      );
      expect(vis.length).toBe(total60);
      expect(vis.every((v) => v === false)).toBe(true);
      expect(Object.keys(vis)).toEqual(expectedKeys60);

      const updated = updateFloorVisibility(
        deepFreeze({
          ...grid10x6,
          playerPos: origin,
        }),
      );
      expect(updated.visible.length).toBe(total60);
      expect(updated.visible.every((v) => v === false)).toBe(true);
      expect(Object.keys(updated.visible)).toEqual(expectedKeys60);
      expect(updated.explored).toEqual(grid10x6.explored);
      expect(Object.keys(updated.explored)).toEqual(expectedKeys60);
    }

    // Odd-width 11x5 grid: { x: 1.5, y: 1.5 } aliases exact integer index 1.5 * 11 + 1.5 = 18.
    const grid11x5 = deepFreeze(
      makeSyntheticFloor(
        [
          '###########',
          '#.........#',
          '#.........#',
          '#.........#',
          '###########',
        ],
        { x: 2, y: 2 },
        5,
      ),
    );
    const total55 = grid11x5.width * grid11x5.height;
    const expectedKeys55 = Array.from({ length: total55 }, (_, i) => String(i));
    const aliased = computeVisible(
      grid11x5.width,
      grid11x5.height,
      grid11x5.tiles,
      { x: 1.5, y: 1.5 },
      5,
    );
    expect(aliased.length).toBe(total55);
    expect(aliased.every((v) => v === false)).toBe(true);
    expect(Object.keys(aliased)).toEqual(expectedKeys55);

    // Radius edge cases (NaN / -1 / 0 / -Infinity / fractional / +Infinity).
    const originIdx = 2 * grid10x6.width + 2;
    for (const r of [Number.NaN, -1, -0.5, 0, 0.9, Number.NEGATIVE_INFINITY]) {
      const vis = computeVisible(
        grid10x6.width,
        grid10x6.height,
        grid10x6.tiles,
        { x: 2, y: 2 },
        r,
      );
      expect(vis.length).toBe(total60);
      expect(vis.filter(Boolean).length).toBe(1);
      expect(vis[originIdx]).toBe(true);
      expect(Object.keys(vis)).toEqual(expectedKeys60);
    }

    // Invalid origin combined with NaN / negative / 0 radius still yields all-false cleanly.
    for (const r of [Number.NaN, -1, 0]) {
      const vis = computeVisible(
        grid10x6.width,
        grid10x6.height,
        grid10x6.tiles,
        { x: 2.5, y: 3.5 },
        r,
      );
      expect(vis.length).toBe(total60);
      expect(vis.every((v) => v === false)).toBe(true);
      expect(Object.keys(vis)).toEqual(expectedKeys60);
    }

    // Fractional positive radius floors cleanly; +Infinity clamps safely to full grid LOS.
    expect(
      computeVisible(grid10x6.width, grid10x6.height, grid10x6.tiles, { x: 2, y: 2 }, 2.7),
    ).toEqual(
      computeVisible(grid10x6.width, grid10x6.height, grid10x6.tiles, { x: 2, y: 2 }, 2),
    );
    expect(
      computeVisible(
        grid10x6.width,
        grid10x6.height,
        grid10x6.tiles,
        { x: 2, y: 2 },
        Number.POSITIVE_INFINITY,
      ),
    ).toEqual(
      computeVisible(
        grid10x6.width,
        grid10x6.height,
        grid10x6.tiles,
        { x: 2, y: 2 },
        grid10x6.width + grid10x6.height,
      ),
    );
  });

  it('handles runtime-corrupted floor, tiles, origin, radius, explored, null/sparse tiles, -0 origin, and 1x1 grids safely', () => {
    const baseFloor = deepFreeze(
      makeSyntheticFloor(
        [
          '#####',
          '#...#',
          '#####',
        ],
        { x: 2, y: 1 },
        4,
      ),
    );
    const total15 = baseFloor.width * baseFloor.height;
    const expectedKeys15 = Array.from({ length: total15 }, (_, i) => String(i));

    // Null, undefined, and array-shaped floor arguments must not throw in updateFloorVisibility.
    const nullFloor = null as unknown as DungeonFloor;
    const undefinedFloor = undefined as unknown as DungeonFloor;
    const arrayFloor = Object.assign([], {
      width: baseFloor.width,
      height: baseFloor.height,
      tiles: baseFloor.tiles,
      playerPos: baseFloor.playerPos,
      visionRadius: baseFloor.visionRadius,
      visible: baseFloor.visible,
      explored: baseFloor.explored,
    }) as unknown as DungeonFloor;
    expect(updateFloorVisibility(nullFloor)).toBe(nullFloor);
    expect(updateFloorVisibility(undefinedFloor)).toBe(undefinedFloor);
    expect(updateFloorVisibility(arrayFloor)).toBe(arrayFloor);

    // Non-array runtime tiles (null, undefined, array-like object, string of matching length) return [].
    const nonArrayTiles: readonly unknown[] = [
      null,
      undefined,
      { length: total15 },
      'f'.repeat(total15),
    ];
    for (const badTiles of nonArrayTiles) {
      expect(
        computeVisible(
          baseFloor.width,
          baseFloor.height,
          badTiles as readonly TileKind[],
          baseFloor.playerPos,
          baseFloor.visionRadius,
        ),
      ).toEqual([]);
      const badFloor = {
        ...baseFloor,
        tiles: badTiles as readonly TileKind[],
      };
      expect(updateFloorVisibility(badFloor)).toBe(badFloor);
    }

    // Null, undefined, primitive, and array-with-patched-x/y origins return all-false without stray keys.
    const badRuntimeOrigins: readonly unknown[] = [
      null,
      undefined,
      42,
      '2,1',
      [2, 1],
      Object.assign([], { x: 2, y: 1 }),
    ];
    for (const badOrigin of badRuntimeOrigins) {
      const vis = computeVisible(
        baseFloor.width,
        baseFloor.height,
        baseFloor.tiles,
        badOrigin as Point,
        baseFloor.visionRadius,
      );
      expect(vis.length).toBe(total15);
      expect(vis.every((v) => v === false)).toBe(true);
      expect(Object.keys(vis)).toEqual(expectedKeys15);
    }

    // Negative zero origin {-0, -0} normalizes cleanly to {0, 0} without a "-0" key.
    const negZeroVis = computeVisible(
      baseFloor.width,
      baseFloor.height,
      baseFloor.tiles,
      { x: -0, y: -0 },
      4,
    );
    const posZeroVis = computeVisible(
      baseFloor.width,
      baseFloor.height,
      baseFloor.tiles,
      { x: 0, y: 0 },
      4,
    );
    expect(negZeroVis).toEqual(posZeroVis);
    expect(Object.keys(negZeroVis)).toEqual(expectedKeys15);
    expect(Object.prototype.hasOwnProperty.call(negZeroVis, '-0')).toBe(false);

    // Null and sparse (hole) tile entries are treated as opaque walls consistently with tileAt/isWalkable.
    const nullTileRow: readonly TileKind[] = [
      'floor',
      'floor',
      null as unknown as TileKind,
      'floor',
      'floor',
    ];
    const sparseTileRow: TileKind[] = ['floor', 'floor', 'floor', 'floor', 'floor'];
    delete sparseTileRow[2];
    expect(computeVisible(5, 1, nullTileRow, { x: 0, y: 0 }, 5)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(computeVisible(5, 1, sparseTileRow, { x: 0, y: 0 }, 5)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);

    // Non-number runtime radii and -0 behave deterministically (clamped to 0 -> origin only).
    const centerIdx = 1 * baseFloor.width + 2;
    for (const badRadius of [undefined, null, '5', -0] as readonly unknown[]) {
      const vis = computeVisible(
        baseFloor.width,
        baseFloor.height,
        baseFloor.tiles,
        { x: 2, y: 1 },
        badRadius as number,
      );
      expect(vis.length).toBe(total15);
      expect(vis.filter(Boolean).length).toBe(1);
      expect(vis[centerIdx]).toBe(true);
      expect(Object.keys(vis)).toEqual(expectedKeys15);
    }

    // Degenerate floor.visionRadius in updateFloorVisibility does not throw and preserves explored memory.
    for (const r of [Number.NaN, -1, 0]) {
      const updated = updateFloorVisibility(
        deepFreeze({
          ...baseFloor,
          visionRadius: r,
        }),
      );
      expect(updated.visible.filter(Boolean).length).toBe(1);
      expect(updated.visible[centerIdx]).toBe(true);
      expect(updated.explored).toEqual(baseFloor.explored);
    }

    // Corrupted floor.explored (null, undefined, sparse, truthy non-booleans, stray keys) normalizes strictly.
    for (const badExplored of [null, undefined, { length: total15, 0: true }] as readonly unknown[]) {
      const updated = updateFloorVisibility({
        ...baseFloor,
        visionRadius: 0,
        explored: badExplored as readonly boolean[],
      });
      expect(updated.explored.length).toBe(total15);
      expect(updated.explored.filter(Boolean).length).toBe(1);
      expect(updated.explored[centerIdx]).toBe(true);
      expect(Object.keys(updated.explored)).toEqual(expectedKeys15);
    }

    const sparseExplored = new Array<boolean>(total15);
    sparseExplored[0] = true;
    const fromSparse = updateFloorVisibility({
      ...baseFloor,
      visionRadius: 0,
      explored: sparseExplored,
    });
    expect(fromSparse.explored.length).toBe(total15);
    expect(fromSparse.explored[0]).toBe(true);
    expect(fromSparse.explored[centerIdx]).toBe(true);
    expect(fromSparse.explored.filter(Boolean).length).toBe(2);
    expect(fromSparse.explored.every((v) => typeof v === 'boolean')).toBe(true);
    expect(Object.keys(fromSparse.explored)).toEqual(expectedKeys15);

    const pollutedExplored = [1, 'yes', {}, [], true, false] as unknown as boolean[];
    (pollutedExplored as unknown as Record<string, unknown>)['37.5'] = true;
    const fromPolluted = updateFloorVisibility({
      ...baseFloor,
      visionRadius: 0,
      explored: pollutedExplored,
    });
    expect(fromPolluted.explored.length).toBe(total15);
    expect(fromPolluted.explored[0]).toBe(false);
    expect(fromPolluted.explored[1]).toBe(false);
    expect(fromPolluted.explored[2]).toBe(false);
    expect(fromPolluted.explored[3]).toBe(false);
    expect(fromPolluted.explored[4]).toBe(true);
    expect(fromPolluted.explored[centerIdx]).toBe(true);
    expect(fromPolluted.explored.filter(Boolean).length).toBe(2);
    expect(fromPolluted.explored.every((v) => typeof v === 'boolean')).toBe(true);
    expect(Object.keys(fromPolluted.explored)).toEqual(expectedKeys15);

    // Minimal valid 1x1 grid boundary (both walkable floor and opaque wall).
    expect(computeVisible(1, 1, ['floor'], { x: 0, y: 0 }, 6)).toEqual([true]);
    expect(computeVisible(1, 1, ['wall'], { x: 0, y: 0 }, 6)).toEqual([true]);
  });
});

describe('grid movement & interactions', () => {
  it('never mutates a deeply frozen floor and blocks wall collisions', () => {
    const floor = deepFreeze(
      makeSyntheticFloor(
        [
          '#####',
          '#...#',
          '#####',
        ],
        { x: 1, y: 1 },
        4,
      ),
    );

    const blockedUp = movePlayer(floor, 'up');
    expect(blockedUp.moved).toBe(false);
    expect(blockedUp.outcome).toBe('blocked');
    expect(blockedUp.floor.playerPos).toEqual({ x: 1, y: 1 });

    const blockedLeft = movePlayer(floor, 'left');
    expect(blockedLeft.moved).toBe(false);
    expect(blockedLeft.outcome).toBe('blocked');

    const movedRight = movePlayer(floor, 'right');
    expect(movedRight.moved).toBe(true);
    expect(movedRight.outcome).toBe('moved');
    expect(movedRight.floor.playerPos).toEqual({ x: 2, y: 1 });
    expect(floor.playerPos).toEqual({ x: 1, y: 1 });
  });

  it('uses bump-to-engage for encounters and allows walking over resolved encounters', () => {
    const base = makeSyntheticFloor(
      [
        '######',
        '#....#',
        '######',
      ],
      { x: 1, y: 1 },
      4,
    );
    const withEncounter: DungeonFloor = deepFreeze({
      ...base,
      encounters: [
        makeTestEncounter({ id: 'enc-1-0', pos: { x: 2, y: 1 }, tier: 'common' }),
      ],
    });

    const bump = movePlayer(withEncounter, 'right');
    expect(bump.moved).toBe(false);
    expect(bump.outcome).toBe('encounter');
    expect(bump.encounterId).toBe('enc-1-0');
    expect(bump.floor.playerPos).toEqual({ x: 1, y: 1 });

    const resolvedFloor = deepFreeze(markEncounterResolved(withEncounter, 'enc-1-0'));
    const walkOver = movePlayer(resolvedFloor, 'right');
    expect(walkOver.moved).toBe(true);
    expect(walkOver.outcome).toBe('moved');
    expect(walkOver.floor.playerPos).toEqual({ x: 2, y: 1 });
  });

  it('triggers shrine and stairs outcomes on stepping onto those tiles', () => {
    const base = makeSyntheticFloor(
      [
        '######',
        '#..>.#',
        '######',
      ],
      { x: 1, y: 1 },
      4,
    );
    const floor: DungeonFloor = deepFreeze({
      ...base,
      shrines: [
        { id: 'shrine-1-0', pos: { x: 2, y: 1 }, claimed: false },
      ],
    });

    const stepShrine = movePlayer(floor, 'right');
    expect(stepShrine.moved).toBe(true);
    expect(stepShrine.outcome).toBe('shrine');
    expect(stepShrine.shrineId).toBe('shrine-1-0');
    expect(stepShrine.floor.playerPos).toEqual({ x: 2, y: 1 });

    // Claiming shrine makes re-entering it a normal move.
    const claimed = markShrineClaimed(stepShrine.floor, 'shrine-1-0');
    const stepBack = movePlayer(claimed, 'left');
    const stepClaimed = movePlayer(stepBack.floor, 'right');
    expect(stepClaimed.outcome).toBe('moved');

    // Stepping onto stairs triggers 'stairs'.
    const stepStairs = movePlayer(stepShrine.floor, 'right');
    expect(stepStairs.moved).toBe(true);
    expect(stepStairs.outcome).toBe('stairs');
    expect(stepStairs.floor.playerPos).toEqual({ x: 3, y: 1 });
  });

  it('can walk along a generated BFS path to stairs while keeping explored monotonic', () => {
    const floor = generateDungeonFloor(createTestRng(555));
    const path = findPath(floor, floor.playerPos, floor.stairsPos);
    expect(path).not.toBeNull();

    let current = floor;
    let prevExploredCount = current.explored.filter(Boolean).length;

    for (let i = 1; i < path!.length; i++) {
      const target = path![i]!;
      const dir = directionBetween(current.playerPos, target);
      let res = movePlayer(current, dir);
      if (res.outcome === 'encounter' && res.encounterId !== undefined) {
        current = markEncounterResolved(current, res.encounterId);
        res = movePlayer(current, dir);
      }
      expect(res.moved).toBe(true);
      current = res.floor;

      const exploredCount = current.explored.filter(Boolean).length;
      expect(exploredCount).toBeGreaterThanOrEqual(prevExploredCount);
      prevExploredCount = exploredCount;
    }

    expect(current.playerPos).toEqual(floor.stairsPos);
  });
});

describe('BFS pathfinding', () => {
  it('returns deterministic shortest walkable path and null when unreachable', () => {
    const floor = makeSyntheticFloor(
      [
        '#######',
        '#...#.#',
        '#.#.#.#',
        '#.....#',
        '#######',
      ],
      { x: 1, y: 1 },
      6,
    );

    const path = findPath(floor, { x: 1, y: 1 }, { x: 5, y: 1 });
    expect(path).not.toBeNull();
    expect(path![0]).toEqual({ x: 1, y: 1 });
    expect(path![path!.length - 1]).toEqual({ x: 5, y: 1 });
    // Must go down to y=3, across to x=5, then up to y=1 -> 9 tiles (8 steps)
    expect(path!.length).toBe(9);
    for (let i = 1; i < path!.length; i++) {
      const a = path![i - 1]!;
      const b = path![i]!;
      expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y)).toBe(1);
      expect(isWalkable(floor, b.x, b.y)).toBe(true);
    }

    // Same start and goal returns 1-point path
    expect(findPath(floor, { x: 1, y: 1 }, { x: 1, y: 1 })).toEqual([{ x: 1, y: 1 }]);

    // Wall or out-of-bounds endpoints return null
    expect(findPath(floor, { x: 0, y: 0 }, { x: 1, y: 1 })).toBeNull();
    expect(findPath(floor, { x: 1, y: 1 }, { x: 4, y: 1 })).toBeNull();
    expect(findPath(floor, { x: 1, y: 1 }, { x: 99, y: 99 })).toBeNull();

    // Sealed-off room returns null
    const sealed = makeSyntheticFloor(
      [
        '#######',
        '#..#..#',
        '#..#..#',
        '#######',
      ],
      { x: 1, y: 1 },
      5,
    );
    expect(findPath(sealed, { x: 1, y: 1 }, { x: 5, y: 1 })).toBeNull();
  });

  it('breaks ties deterministically with up, right, down, left neighbor priority', () => {
    const open = makeSyntheticFloor(
      [
        '#####',
        '#...#',
        '#...#',
        '#...#',
        '#####',
      ],
      { x: 1, y: 2 },
      5,
    );
    // From (1,2) to (2,1): both up->right and right->up have length 3.
    // Fixed order `up, right, down, left` visits (1,1) before (2,2).
    expect(findPath(open, { x: 1, y: 2 }, { x: 2, y: 1 })).toEqual([
      { x: 1, y: 2 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ]);
  });

  it('can avoid unresolved encounters when avoidEncounters option is set', () => {
    const base = makeSyntheticFloor(
      [
        '#######',
        '#.....#',
        '#.#.#.#',
        '#.....#',
        '#######',
      ],
      { x: 1, y: 1 },
      6,
    );
    const withGuard: DungeonFloor = {
      ...base,
      encounters: [
        makeTestEncounter({ id: 'enc-1-0', pos: { x: 3, y: 1 }, tier: 'elite' }),
      ],
    };

    const direct = findPath(withGuard, { x: 1, y: 1 }, { x: 5, y: 1 });
    expect(direct?.length).toBe(5);

    const detour = findPath(withGuard, { x: 1, y: 1 }, { x: 5, y: 1 }, {
      avoidEncounters: true,
    });
    expect(detour).not.toBeNull();
    expect(detour!.length).toBe(9);
    expect(detour!.some((p) => p.x === 3 && p.y === 1)).toBe(false);

    // Out-of-bounds encounter coordinates must never wrap onto walkable path tiles.
    // On width=7: (-4, 2) -> idx 10 -> (3, 1), (-2, 2) -> idx 12 -> (5, 1), (10, 0) -> idx 10 -> (3, 1).
    for (const badPos of [
      { x: -4, y: 2 },
      { x: -2, y: 2 },
      { x: 10, y: 0 },
    ]) {
      const withOob: DungeonFloor = {
        ...base,
        encounters: [
          makeTestEncounter({ id: 'enc-oob', pos: badPos, tier: 'common' }),
        ],
      };
      const unaffected = findPath(withOob, { x: 1, y: 1 }, { x: 5, y: 1 }, {
        avoidEncounters: true,
      });
      expect(unaffected?.length).toBe(5);
    }

    // Ignoring a specific encounter lets pathfinding pass through it while still
    // avoiding all other unresolved encounters.
    const withTwo: DungeonFloor = {
      ...base,
      encounters: [
        makeTestEncounter({ id: 'enc-self', pos: { x: 1, y: 1 }, tier: 'common' }),
        makeTestEncounter({ id: 'enc-other', pos: { x: 3, y: 1 }, tier: 'elite' }),
      ],
    };
    expect(
      findPath(withTwo, { x: 5, y: 1 }, { x: 1, y: 1 }, { avoidEncounters: true }),
    ).toBeNull();
    const ignored = findPath(withTwo, { x: 5, y: 1 }, { x: 1, y: 1 }, {
      avoidEncounters: true,
      ignoreEncounterId: 'enc-self',
    });
    expect(ignored).not.toBeNull();
    expect(ignored!.length).toBe(9);
    expect(ignored!.some((p) => p.x === 3 && p.y === 1)).toBe(false);
    expect(ignored![ignored!.length - 1]).toEqual({ x: 1, y: 1 });
  });
});

describe('boss floor stairs lock & species config', () => {
  it('locks stairs on boss floors until all boss encounters are resolved', () => {
    const bossFloor = deepFreeze(
      generateDungeonFloor(createTestRng(3030), { floorIndex: 3 }),
    );
    expect(bossFloor.isBossFloor).toBe(true);
    expect(bossFloor.stairsUnlocked).toBe(false);

    const boss = bossFloor.encounters.find((e) => e.tier === 'boss');
    const nonBoss = bossFloor.encounters.find((e) => e.tier !== 'boss');
    expect(boss).toBeDefined();
    expect(nonBoss).toBeDefined();

    // Resolving a non-boss encounter must NOT unlock stairs on a boss floor.
    const afterNonBoss = deepFreeze(markEncounterResolved(bossFloor, nonBoss!.id));
    expect(afterNonBoss.stairsUnlocked).toBe(false);
    expect(bossFloor.stairsUnlocked).toBe(false);

    // Resolving the boss encounter automatically flips stairsUnlocked to true.
    const afterBoss = markEncounterResolved(afterNonBoss, boss!.id);
    expect(afterBoss.stairsUnlocked).toBe(true);
    expect(afterNonBoss.stairsUnlocked).toBe(false);

    // Non-boss floors start unlocked.
    const normalFloor = generateDungeonFloor(createTestRng(3031), { floorIndex: 1 });
    expect(normalFloor.isBossFloor).toBe(false);
    expect(normalFloor.stairsUnlocked).toBe(true);

    // Multi-boss synthetic floor stays locked until every boss is resolved.
    const base = makeSyntheticFloor(
      [
        '#######',
        '#....>#',
        '#######',
      ],
      { x: 1, y: 1 },
      6,
      { isBossFloor: true, stairsUnlocked: false },
    );
    const twoBosses: DungeonFloor = deepFreeze({
      ...base,
      encounters: [
        makeTestEncounter({
          id: 'boss-a',
          speciesId: 'boss_ruin_warden',
          pos: { x: 2, y: 1 },
          tier: 'boss',
          aggroRadius: 7,
        }),
        makeTestEncounter({
          id: 'boss-b',
          speciesId: 'boss_ruin_warden',
          pos: { x: 4, y: 1 },
          tier: 'boss',
          aggroRadius: 7,
        }),
      ],
    });
    const afterFirstBoss = markEncounterResolved(twoBosses, 'boss-a');
    expect(afterFirstBoss.stairsUnlocked).toBe(false);
    const afterSecondBoss = markEncounterResolved(afterFirstBoss, 'boss-b');
    expect(afterSecondBoss.stairsUnlocked).toBe(true);
  });

  it('honors custom speciesPool and bossSpeciesId deterministically', () => {
    const config = {
      floorIndex: 3,
      isBossFloor: true,
      speciesPool: ['wild_night_alpha', 'wild_night_beta'] as const,
      bossSpeciesId: 'boss_custom_warden',
    };
    const a = generateDungeonFloor(createTestRng(8842), config);
    const b = generateDungeonFloor(createTestRng(8842), config);
    expect(a).toEqual(b);

    const bosses = a.encounters.filter((e) => e.tier === 'boss');
    const others = a.encounters.filter((e) => e.tier !== 'boss');
    expect(bosses.length).toBe(1);
    expect(bosses[0]!.speciesId).toBe('boss_custom_warden');
    expect(bosses[0]!.aggroRadius).toBe(7);
    expect(bosses[0]!.aiState).toBe('idle');

    for (const enc of others) {
      expect(['wild_night_alpha', 'wild_night_beta']).toContain(enc.speciesId);
      expect(enc.aggroRadius).toBe(6);
      expect(enc.aiState).toBe('idle');
    }
  });
});

describe('shrine guard & nearby encounter placement', () => {
  it('guards shrine rooms on >= 90% of generated floors across 100 seeds', () => {
    let floorsWithGuardedShrine = 0;
    let totalShrineRooms = 0;
    let guardedShrineRooms = 0;

    for (let seed = 1; seed <= 100; seed++) {
      const floor = generateDungeonFloor(createTestRng(seed * 6151), {
        floorIndex: (seed % 5) + 1,
      });
      const shrineRooms = floor.rooms.filter((r) => r.kind === 'shrine');
      expect(shrineRooms.length).toBeGreaterThanOrEqual(1);

      let floorHasGuard = false;
      for (const room of shrineRooms) {
        totalShrineRooms++;
        const hasGuard = floor.encounters.some(
          (enc) => !enc.resolved && isPointInRoom(enc.pos, room),
        );
        if (hasGuard) {
          guardedShrineRooms++;
          floorHasGuard = true;
        }
      }
      if (floorHasGuard) {
        floorsWithGuardedShrine++;
      }
    }

    expect(floorsWithGuardedShrine).toBeGreaterThanOrEqual(90);
    expect(guardedShrineRooms / totalShrineRooms).toBeGreaterThanOrEqual(0.9);
  });

  it('places a nearby wild encounter outside spawn that reliably chases the exploring player', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const floor = generateDungeonFloor(createTestRng(seed * 997), {
        floorIndex: (seed % 3) + 1,
      });
      const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn')!;

      for (const enc of floor.encounters) {
        expect(isPointInRoom(enc.pos, spawnRoom)).toBe(false);
      }

      let nearestPath: readonly Point[] | null = null;
      for (const enc of floor.encounters) {
        const path = findPath(floor, floor.playerPos, enc.pos);
        if (path !== null && (nearestPath === null || path.length < nearestPath.length)) {
          nearestPath = path;
        }
      }
      expect(nearestPath).not.toBeNull();

      let current = floor;
      let spottedAndChasing = false;
      for (let i = 1; i < nearestPath!.length; i++) {
        const target = nearestPath![i]!;
        const dir = directionBetween(current.playerPos, target);
        const moveRes = movePlayer(current, dir);
        current = moveRes.floor;
        const adv = advanceEncounters(current);
        current = adv.floor;

        if (
          adv.movedEncounters.some((step) => step.aiState === 'chasing') ||
          adv.triggeredEncounterId !== undefined ||
          current.encounters.some((enc) => !enc.resolved && enc.aiState === 'chasing')
        ) {
          spottedAndChasing = true;
          break;
        }
        if (!moveRes.moved && moveRes.outcome === 'encounter') {
          spottedAndChasing = true;
          break;
        }
      }

      expect(spottedAndChasing).toBe(true);
    }
  });
});

describe('chasing beast AI (advanceEncounters)', () => {
  it('spots player in LOS within aggroRadius, chases along BFS shortest path, triggers when adjacent, and never mutates frozen input', () => {
    const base = makeSyntheticFloor(
      [
        '#######',
        '#.....#',
        '#######',
      ],
      { x: 1, y: 1 },
      6,
    );
    const startFloor: DungeonFloor = deepFreeze({
      ...base,
      encounters: [
        makeTestEncounter({
          id: 'enc-chase',
          pos: { x: 5, y: 1 },
          aiState: 'idle',
          aggroRadius: 6,
        }),
      ],
    });

    // Step 1: idle beast spots player (dist 4 <= 6, visible) -> switches to chasing & steps to (4, 1).
    const step1 = advanceEncounters(startFloor);
    expect(step1.triggeredEncounterId).toBeUndefined();
    expect(step1.movedEncounters).toEqual([
      {
        encounterId: 'enc-chase',
        from: { x: 5, y: 1 },
        to: { x: 4, y: 1 },
        aiState: 'chasing',
      },
    ]);
    expect(step1.floor.encounters[0]!.aiState).toBe('chasing');
    expect(step1.floor.encounters[0]!.pos).toEqual({ x: 4, y: 1 });
    // Input floor remains completely unmodified.
    expect(startFloor.encounters[0]!.aiState).toBe('idle');
    expect(startFloor.encounters[0]!.pos).toEqual({ x: 5, y: 1 });

    // Step 2: (4, 1) -> (3, 1)
    const step2 = advanceEncounters(deepFreeze(step1.floor));
    expect(step2.triggeredEncounterId).toBeUndefined();
    expect(step2.movedEncounters).toEqual([
      {
        encounterId: 'enc-chase',
        from: { x: 4, y: 1 },
        to: { x: 3, y: 1 },
        aiState: 'chasing',
      },
    ]);
    expect(step2.floor.encounters[0]!.pos).toEqual({ x: 3, y: 1 });

    // Step 3: (3, 1) -> (2, 1) (adjacent to player)
    const step3 = advanceEncounters(deepFreeze(step2.floor));
    expect(step3.triggeredEncounterId).toBeUndefined();
    expect(step3.movedEncounters).toEqual([
      {
        encounterId: 'enc-chase',
        from: { x: 3, y: 1 },
        to: { x: 2, y: 1 },
        aiState: 'chasing',
      },
    ]);
    expect(step3.floor.encounters[0]!.pos).toEqual({ x: 2, y: 1 });

    // Step 4: Manhattan distance is 1 -> engages player without stepping onto playerPos.
    const step4 = advanceEncounters(deepFreeze(step3.floor));
    expect(step4.triggeredEncounterId).toBe('enc-chase');
    expect(step4.movedEncounters).toEqual([]);
    expect(step4.floor.encounters[0]!.pos).toEqual({ x: 2, y: 1 });
  });

  it('respects opaque walls and aggroRadius — never aggros through walls or beyond aggroRadius', () => {
    // Wall separates player (1, 1) and beast (3, 1): Manhattan dist 2 <= 6, but LOS blocked.
    const walledBase = makeSyntheticFloor(
      [
        '#######',
        '#.#...#',
        '#.#...#',
        '#.....#',
        '#######',
      ],
      { x: 1, y: 1 },
      6,
    );
    const walledFloor: DungeonFloor = deepFreeze({
      ...walledBase,
      encounters: [
        makeTestEncounter({
          id: 'enc-behind-wall',
          pos: { x: 3, y: 1 },
          aiState: 'idle',
          aggroRadius: 6,
        }),
      ],
    });
    expect(walledFloor.visible[1 * walledFloor.width + 3]).toBe(false);

    const wallRes = advanceEncounters(walledFloor);
    expect(wallRes.triggeredEncounterId).toBeUndefined();
    expect(wallRes.movedEncounters).toEqual([]);
    expect(wallRes.floor.encounters[0]!.aiState).toBe('idle');
    expect(wallRes.floor.encounters[0]!.pos).toEqual({ x: 3, y: 1 });

    // Open hallway: beast visible (visionRadius 8) but dist 7 > aggroRadius 6 -> stays idle.
    const hallwayBase = makeSyntheticFloor(
      [
        '##########',
        '#........#',
        '##########',
      ],
      { x: 1, y: 1 },
      8,
    );
    const hallwayFloor: DungeonFloor = deepFreeze({
      ...hallwayBase,
      encounters: [
        makeTestEncounter({
          id: 'enc-far',
          pos: { x: 8, y: 1 },
          aiState: 'idle',
          aggroRadius: 6,
        }),
      ],
    });
    expect(hallwayFloor.visible[1 * hallwayFloor.width + 8]).toBe(true);

    const tooFar = advanceEncounters(hallwayFloor);
    expect(tooFar.movedEncounters).toEqual([]);
    expect(tooFar.floor.encounters[0]!.aiState).toBe('idle');
    expect(tooFar.floor.encounters[0]!.pos).toEqual({ x: 8, y: 1 });

    // Stepping 1 tile closer puts beast at exact Manhattan dist 6 === aggroRadius -> aggros & chases.
    const stepped = movePlayer(hallwayFloor, 'right');
    expect(stepped.moved).toBe(true);
    const inRange = advanceEncounters(deepFreeze(stepped.floor));
    expect(inRange.floor.encounters[0]!.aiState).toBe('chasing');
    expect(inRange.floor.encounters[0]!.pos).toEqual({ x: 7, y: 1 });
    expect(inRange.movedEncounters).toEqual([
      {
        encounterId: 'enc-far',
        from: { x: 8, y: 1 },
        to: { x: 7, y: 1 },
        aiState: 'chasing',
      },
    ]);
  });

  it('routes chasing beasts around corners and never stacks two beasts on the same tile', () => {
    // Already-chasing beast behind a wall routes around via BFS shortest path.
    const cornerBase = makeSyntheticFloor(
      [
        '#######',
        '#.#...#',
        '#.#...#',
        '#.....#',
        '#######',
      ],
      { x: 1, y: 1 },
      6,
    );
    const cornerFloor: DungeonFloor = deepFreeze({
      ...cornerBase,
      encounters: [
        makeTestEncounter({
          id: 'enc-detour',
          pos: { x: 3, y: 1 },
          aiState: 'chasing',
          aggroRadius: 6,
        }),
      ],
    });
    const detourStep = advanceEncounters(cornerFloor);
    expect(detourStep.floor.encounters[0]!.pos).toEqual({ x: 3, y: 2 });

    // Two chasing beasts converging on a single bottleneck tile (3, 2) must never stack.
    const bottleneckBase = makeSyntheticFloor(
      [
        '#######',
        '###.###',
        '#.....#',
        '###.###',
        '#######',
      ],
      { x: 1, y: 2 },
      6,
    );
    let bottleFloor: DungeonFloor = deepFreeze({
      ...bottleneckBase,
      encounters: [
        makeTestEncounter({ id: 'enc-a', pos: { x: 3, y: 1 }, aiState: 'chasing' }),
        makeTestEncounter({ id: 'enc-b', pos: { x: 3, y: 3 }, aiState: 'chasing' }),
      ],
    });

    const b1 = advanceEncounters(bottleFloor);
    expect(b1.floor.encounters[0]!.pos).toEqual({ x: 3, y: 2 });
    expect(b1.floor.encounters[1]!.pos).toEqual({ x: 3, y: 3 });
    expect(b1.floor.encounters[0]!.pos).not.toEqual(b1.floor.encounters[1]!.pos);

    bottleFloor = deepFreeze(b1.floor);
    const b2 = advanceEncounters(bottleFloor);
    expect(b2.floor.encounters[0]!.pos).toEqual({ x: 2, y: 2 });
    expect(b2.floor.encounters[1]!.pos).toEqual({ x: 3, y: 2 });
    expect(b2.floor.encounters[0]!.pos).not.toEqual(b2.floor.encounters[1]!.pos);

    // Single-file corridor with back beast first in array order: no stacking on any step.
    const corridorBase = makeSyntheticFloor(
      [
        '#######',
        '#.....#',
        '#######',
      ],
      { x: 1, y: 1 },
      6,
    );
    let fileFloor: DungeonFloor = deepFreeze({
      ...corridorBase,
      encounters: [
        makeTestEncounter({ id: 'enc-back', pos: { x: 5, y: 1 }, aiState: 'chasing' }),
        makeTestEncounter({ id: 'enc-front', pos: { x: 4, y: 1 }, aiState: 'chasing' }),
      ],
    });

    const f1 = advanceEncounters(fileFloor);
    expect(f1.floor.encounters[0]!.pos).toEqual({ x: 5, y: 1 });
    expect(f1.floor.encounters[1]!.pos).toEqual({ x: 3, y: 1 });
    expect(f1.movedEncounters.map((m) => m.encounterId)).toEqual(['enc-front']);

    fileFloor = deepFreeze(f1.floor);
    const f2 = advanceEncounters(fileFloor);
    expect(f2.floor.encounters[0]!.pos).toEqual({ x: 4, y: 1 });
    expect(f2.floor.encounters[1]!.pos).toEqual({ x: 2, y: 1 });
    expect(f2.movedEncounters.map((m) => m.encounterId)).toEqual(['enc-back', 'enc-front']);

    fileFloor = deepFreeze(f2.floor);
    const f3 = advanceEncounters(fileFloor);
    // 2-pass order-invariant combat trigger (Audit 6abb5136 #5): enc-front engages at dist=1
    // before any beast moves, so enc-back does not receive a free chase step on the combat turn.
    expect(f3.floor.encounters[0]!.pos).toEqual({ x: 4, y: 1 });
    expect(f3.floor.encounters[1]!.pos).toEqual({ x: 2, y: 1 });
    expect(f3.movedEncounters).toEqual([]);
    expect(f3.triggeredEncounterId).toBe('enc-front');
  });

  it('stops advancing further encounters once an adjacent beast engages and skips resolved encounters', () => {
    const base = makeSyntheticFloor(
      [
        '#######',
        '#.....#',
        '#######',
      ],
      { x: 1, y: 1 },
      6,
    );
    const engageFirst: DungeonFloor = deepFreeze({
      ...base,
      encounters: [
        makeTestEncounter({ id: 'enc-0', pos: { x: 2, y: 1 }, aiState: 'chasing' }),
        makeTestEncounter({ id: 'enc-1', pos: { x: 5, y: 1 }, aiState: 'chasing' }),
      ],
    });
    const res = advanceEncounters(engageFirst);
    expect(res.triggeredEncounterId).toBe('enc-0');
    expect(res.movedEncounters).toEqual([]);
    expect(res.floor.encounters[1]!.pos).toEqual({ x: 5, y: 1 });

    // Resolved encounters never move and never block live chasing beasts.
    const withResolved: DungeonFloor = deepFreeze({
      ...base,
      encounters: [
        makeTestEncounter({
          id: 'enc-dead',
          pos: { x: 3, y: 1 },
          aiState: 'chasing',
          resolved: true,
        }),
        makeTestEncounter({
          id: 'enc-live',
          pos: { x: 4, y: 1 },
          aiState: 'chasing',
          resolved: false,
        }),
      ],
    });
    const resLive = advanceEncounters(withResolved);
    expect(resLive.triggeredEncounterId).toBeUndefined();
    expect(resLive.movedEncounters).toEqual([
      {
        encounterId: 'enc-live',
        from: { x: 4, y: 1 },
        to: { x: 3, y: 1 },
        aiState: 'chasing',
      },
    ]);
    expect(resLive.floor.encounters[0]!.pos).toEqual({ x: 3, y: 1 });
    expect(resLive.floor.encounters[1]!.pos).toEqual({ x: 3, y: 1 });
  });
});

describe('ASCII renderer', () => {
  it('renders exact grid dimensions and all legend symbols in full and fog modes', () => {
    const floor = generateDungeonFloor(createTestRng(12345));

    const full = renderDungeonAscii(floor, 'full');
    const fullLines = full.split('\n');
    expect(fullLines.length).toBe(floor.height);
    for (const line of fullLines) {
      expect(line.length).toBe(floor.width);
    }

    expect(full).toContain('@');
    expect(full).toContain('>');
    expect(full).toContain('#');
    expect(full).toContain('.');
    expect(full).toContain(',');
    expect(full).toContain('!');
    expect(full.includes('E') || full.includes('X')).toBe(true);

    // Fog mode at turn 0 hides unexplored space with spaces
    const fogStart = renderDungeonAscii(floor, 'fog');
    const fogLines = fogStart.split('\n');
    expect(fogLines.length).toBe(floor.height);
    for (const line of fogLines) {
      expect(line.length).toBe(floor.width);
    }
    expect(fogStart).toContain('@');
    expect(fogStart).toContain(' ');

    // After walking along path toward stairs, explored-but-unseen ':' and '+' appear
    const path = findPath(floor, floor.playerPos, floor.stairsPos);
    expect(path).not.toBeNull();
    let walked = floor;
    const steps = Math.min(path!.length - 1, 14);
    for (let i = 1; i <= steps; i++) {
      const nextPt = path![i]!;
      const dir = directionBetween(walked.playerPos, nextPt);
      let res = movePlayer(walked, dir);
      if (res.outcome === 'encounter' && res.encounterId !== undefined) {
        walked = markEncounterResolved(walked, res.encounterId);
        res = movePlayer(walked, dir);
      }
      walked = res.floor;
    }

    const fogWalked = renderDungeonAscii(walked, 'fog');
    expect(fogWalked).toContain(':');
    expect(fogWalked).toContain('+');
  });
});

interface CandidateVaultTile {
  readonly pos: Point;
  readonly safeFromEnc: boolean;
  readonly nonDoorway: boolean;
}

function pickCandidateVaultTileForRoom(
  floor: DungeonFloor,
  room: Room,
): CandidateVaultTile | undefined {
  const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
  const occupied = new Set<string>([
    pointKey(floor.playerPos),
    pointKey(floor.stairsPos),
    ...floor.shrines.map((s) => pointKey(s.pos)),
    ...(floor.sanctuaries ?? []).map((s) => pointKey(s.pos)),
    ...floor.encounters.map((e) => pointKey(e.pos)),
  ]);
  const isFree = (p: Point): boolean => {
    if (spawnRoom !== undefined && isPointInRoom(p, spawnRoom)) return false;
    const t = tileAt(floor, p.x, p.y);
    if (t === 'wall' || t === 'stairs_down') return false;
    return !occupied.has(pointKey(p));
  };
  const minEncDist = (p: Point): number => {
    let minDist = Number.MAX_SAFE_INTEGER;
    for (const enc of floor.encounters) {
      if (enc.resolved) continue;
      const d = Math.abs(p.x - enc.pos.x) + Math.abs(p.y - enc.pos.y);
      if (d < minDist) {
        minDist = d;
      }
    }
    return minDist;
  };
  const isDoorway = (p: Point): boolean =>
    tileAt(floor, p.x, p.y - 1) === 'corridor' ||
    tileAt(floor, p.x + 1, p.y) === 'corridor' ||
    tileAt(floor, p.x, p.y + 1) === 'corridor' ||
    tileAt(floor, p.x - 1, p.y) === 'corridor';

  if (
    isFree(room.center) &&
    minEncDist(room.center) >= 2 &&
    !isDoorway(room.center)
  ) {
    return {
      pos: { x: room.center.x, y: room.center.y },
      safeFromEnc: true,
      nonDoorway: true,
    };
  }

  let bestPos: Point | undefined;
  let bestSafe = false;
  let bestNonDoorway = false;
  let bestCenterDist = Number.MAX_SAFE_INTEGER;
  let bestEncDist = -1;
  for (let y = room.y; y < room.y + room.height; y++) {
    for (let x = room.x; x < room.x + room.width; x++) {
      const p: Point = { x, y };
      if (!isFree(p)) continue;
      const encDist = minEncDist(p);
      const safeFromEnc = encDist >= 2;
      const nonDoorway = !isDoorway(p);
      const centerDist = Math.abs(p.x - room.center.x) + Math.abs(p.y - room.center.y);
      if (
        bestPos === undefined ||
        (safeFromEnc && !bestSafe) ||
        (safeFromEnc === bestSafe &&
          ((nonDoorway && !bestNonDoorway) ||
            (nonDoorway === bestNonDoorway &&
              (centerDist < bestCenterDist ||
                (centerDist === bestCenterDist && encDist > bestEncDist)))))
      ) {
        bestSafe = safeFromEnc;
        bestNonDoorway = nonDoorway;
        bestCenterDist = centerDist;
        bestEncDist = encDist;
        bestPos = p;
      }
    }
  }
  if (bestPos === undefined) {
    return undefined;
  }
  return {
    pos: bestPos,
    safeFromEnc: bestSafe,
    nonDoorway: bestNonDoorway,
  };
}

describe('Step 9 Vault sentinel-aware candidate selection (Defect #5)', () => {
  function alertExternalGuardsForVault(floor: DungeonFloor): readonly string[] {
    const vault = floor.vaults?.[0];
    const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
    if (vault === undefined || vaultRoom === undefined) {
      return [];
    }
    const clearedEncounters = floor.encounters.map((enc) =>
      isPointInRoom(enc.pos, vaultRoom) ? { ...enc, resolved: true } : enc,
    );
    return alertEncountersNear(
      { ...floor, encounters: clearedEncounters },
      vault.pos,
      vault.alertRadius,
    ).alertedIds;
  }

  function hasExternalGuardNearRoom(
    floor: DungeonFloor,
    room: Room,
    alertRadius: number,
  ): boolean {
    const candidate = pickCandidateVaultTileForRoom(floor, room);
    if (candidate === undefined) {
      return false;
    }
    const clearedEncounters = floor.encounters.map((enc) =>
      isPointInRoom(enc.pos, room) ? { ...enc, resolved: true } : enc,
    );
    return (
      alertEncountersNear(
        { ...floor, encounters: clearedEncounters },
        candidate.pos,
        alertRadius,
      ).alertedIds.length > 0
    );
  }

  function rawAlertIdsForRoom(
    floor: DungeonFloor,
    room: Room,
    alertRadius: number,
  ): readonly string[] {
    const candidate = pickCandidateVaultTileForRoom(floor, room);
    if (candidate === undefined) {
      return [];
    }
    return alertEncountersNear(floor, candidate.pos, alertRadius).alertedIds;
  }

  function assertSafeRelocatedSentinel(
    floor: DungeonFloor,
    vaultRoom: Room,
    sentinel: DungeonFloor['encounters'][number],
    extAlertIds: readonly string[],
    label: string,
  ): void {
    expect(sentinel.tier, label).toBe('common');
    expect(isPointInRoom(sentinel.pos, vaultRoom), label).toBe(false);
    expect(extAlertIds.includes(sentinel.id), label).toBe(true);
    const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
    const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs');
    if (spawnRoom !== undefined) {
      expect(isPointInRoom(sentinel.pos, spawnRoom), label).toBe(false);
    }
    if (stairsRoom !== undefined) {
      expect(isPointInRoom(sentinel.pos, stairsRoom), label).toBe(false);
    }
    for (const s of floor.sanctuaries ?? []) {
      const dist = Math.abs(sentinel.pos.x - s.pos.x) + Math.abs(sentinel.pos.y - s.pos.y);
      expect(dist, label).toBeGreaterThanOrEqual(3);
    }
    const idx = sentinel.pos.y * floor.width + sentinel.pos.x;
    const distToPlayer =
      Math.abs(sentinel.pos.x - floor.playerPos.x) +
      Math.abs(sentinel.pos.y - floor.playerPos.y);
    expect(floor.visible[idx] === true && distToPlayer <= sentinel.aggroRadius, label).toBe(false);
  }

  it('eliminates turn-0 0-alert freebie vault on seed 47363556 by promoting a sentinel-relocatable candidate with zero extra RNG', () => {
    const cfg = {
      width: 26,
      height: 18,
      floorIndex: 5,
      useFloorProfile: true,
      includeVault: true,
    } as const;

    const rngWithout = createTestRng(47363556);
    const rngWith = createTestRng(47363556);
    const base = generateDungeonFloor(rngWithout, { ...cfg, includeVault: false });
    const floor = generateDungeonFloor(rngWith, cfg);
    const rerun = generateDungeonFloor(createTestRng(47363556), cfg);

    // Zero extra RNG consumed + strict determinism
    expect(rngWith.nextInt(0, 1_000_000)).toBe(rngWithout.nextInt(0, 1_000_000));
    expect(rngWith.nextFloat()).toBe(rngWithout.nextFloat());
    expect(JSON.stringify(rerun)).toBe(JSON.stringify(floor));
    expect(validateDungeonFloor(floor, { requireBossHall: true }).ok).toBe(true);

    const vault = floor.vaults?.[0];
    const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
    expect(vault).toBeDefined();
    expect(vaultRoom).toBeDefined();
    if (vault !== undefined && vaultRoom !== undefined) {
      // Non-vacuous proof: previously chosen Room #3 still exists as a normal room
      // in base and still yields 0 turn-0 alerts AND 0 external guards.
      const prevRoom = base.rooms.find((r) => r.id === 3);
      expect(prevRoom?.kind).toBe('normal');
      if (prevRoom !== undefined) {
        expect(rawAlertIdsForRoom(base, prevRoom, vault.alertRadius)).toEqual([]);
        expect(hasExternalGuardNearRoom(base, prevRoom, vault.alertRadius)).toBe(false);
      }

      // Previously committed Room #3 with 0 alerted encounters even at turn 0;
      // must promote Room #2 and relocate 1 common patrol sentinel outside Room #2.
      expect(vaultRoom.id).toBe(2);
      const rawAlert = alertEncountersNear(floor, vault.pos, vault.alertRadius);
      expect(rawAlert.alertedIds.length).toBeGreaterThanOrEqual(1);
      const extAlert = alertExternalGuardsForVault(floor);
      expect(extAlert.length).toBeGreaterThanOrEqual(1);
      for (const alertedId of rawAlert.alertedIds) {
        const enc = floor.encounters.find((e) => e.id === alertedId);
        expect(enc?.tier).not.toBe('boss');
      }

      // Exactly 1 common encounter moved outside Room #2 to become the external sentinel
      const movedEncs = floor.encounters.filter((enc, idx) => {
        const prev = base.encounters[idx];
        return prev !== undefined && (enc.pos.x !== prev.pos.x || enc.pos.y !== prev.pos.y);
      });
      expect(movedEncs.length).toBe(1);
      const sentinel = movedEncs[0];
      expect(sentinel).toBeDefined();
      if (sentinel !== undefined) {
        assertSafeRelocatedSentinel(floor, vaultRoom, sentinel, extAlert, 'seed 47363556');
      }
    }
  });

  it('promotes guardable non-sanctuary candidates via both existing external guards and sentinel relocation on standard and compact seeds', () => {
    const existingGuardRepros = [
      {
        label: '44x28 F5 boss (existing external guard)',
        seed: 1900577,
        opts: {
          floorIndex: 5,
          isBossFloor: true,
          includeSanctuary: true,
          includeVault: true,
        },
        previouslyUnguardedRoomId: 2,
        requireBossHall: false,
      },
      {
        label: '18x14 F5 profile (existing external guard)',
        seed: 2930047,
        opts: {
          width: 18,
          height: 14,
          floorIndex: 5,
          useFloorProfile: true,
          includeVault: true,
        },
        previouslyUnguardedRoomId: 4,
        requireBossHall: true,
      },
    ] as const;

    for (const c of existingGuardRepros) {
      const rngWithout = createTestRng(c.seed);
      const rngWith = createTestRng(c.seed);
      const base = generateDungeonFloor(rngWithout, { ...c.opts, includeVault: false });
      const floor = generateDungeonFloor(rngWith, c.opts);
      const rerun = generateDungeonFloor(createTestRng(c.seed), c.opts);

      expect(rngWith.nextInt(0, 1_000_000), c.label).toBe(rngWithout.nextInt(0, 1_000_000));
      expect(JSON.stringify(rerun), c.label).toBe(JSON.stringify(floor));
      expect(
        validateDungeonFloor(
          floor,
          c.requireBossHall ? { requireBossHall: true } : undefined,
        ).ok,
        c.label,
      ).toBe(true);

      const vault = floor.vaults?.[0];
      const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
      expect(vault, c.label).toBeDefined();
      expect(vaultRoom, c.label).toBeDefined();
      if (vault !== undefined && vaultRoom !== undefined) {
        // Non-vacuous proof: previously chosen room still exists in base with 0 external guards
        const prevRoom = base.rooms.find((r) => r.id === c.previouslyUnguardedRoomId);
        expect(prevRoom?.kind, c.label).toBe('normal');
        if (prevRoom !== undefined) {
          expect(hasExternalGuardNearRoom(base, prevRoom, vault.alertRadius), c.label).toBe(false);
        }

        expect(vaultRoom.id, c.label).not.toBe(c.previouslyUnguardedRoomId);
        expect(
          (floor.sanctuaries ?? []).some((s) => isPointInRoom(s.pos, vaultRoom)),
          c.label,
        ).toBe(false);
      }
      expect(alertExternalGuardsForVault(floor).length, c.label).toBeGreaterThanOrEqual(1);

      // Existing external guard path must move ZERO encounters
      expect(floor.encounters, c.label).toEqual(base.encounters);
    }

    const relocationRepros = [
      {
        label: '44x28 F3 legacy (sentinel relocation)',
        seed: 2478664,
        opts: {
          floorIndex: 3,
          includeSanctuary: true,
          includeVault: true,
        },
        previouslyUnguardedRoomId: 6,
        requireBossHall: false,
      },
      {
        label: '44x28 F3 profile (sentinel relocation)',
        seed: 974054,
        opts: {
          floorIndex: 3,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        },
        previouslyUnguardedRoomId: 6,
        requireBossHall: true,
      },
    ] as const;

    for (const c of relocationRepros) {
      const rngWithout = createTestRng(c.seed);
      const rngWith = createTestRng(c.seed);
      const base = generateDungeonFloor(rngWithout, { ...c.opts, includeVault: false });
      const floor = generateDungeonFloor(rngWith, c.opts);
      const rerun = generateDungeonFloor(createTestRng(c.seed), c.opts);

      expect(rngWith.nextInt(0, 1_000_000), c.label).toBe(rngWithout.nextInt(0, 1_000_000));
      expect(JSON.stringify(rerun), c.label).toBe(JSON.stringify(floor));
      expect(
        validateDungeonFloor(
          floor,
          c.requireBossHall ? { requireBossHall: true } : undefined,
        ).ok,
        c.label,
      ).toBe(true);

      const vault = floor.vaults?.[0];
      const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
      expect(vault, c.label).toBeDefined();
      expect(vaultRoom, c.label).toBeDefined();
      const extAlert = alertExternalGuardsForVault(floor);
      expect(extAlert.length, c.label).toBeGreaterThanOrEqual(1);
      if (vault !== undefined && vaultRoom !== undefined) {
        // Non-vacuous proof: previously chosen room still exists in base with 0 external guards
        const prevRoom = base.rooms.find((r) => r.id === c.previouslyUnguardedRoomId);
        expect(prevRoom?.kind, c.label).toBe('normal');
        if (prevRoom !== undefined) {
          expect(hasExternalGuardNearRoom(base, prevRoom, vault.alertRadius), c.label).toBe(false);
        }

        expect(vaultRoom.id, c.label).not.toBe(c.previouslyUnguardedRoomId);
        expect(
          (floor.sanctuaries ?? []).some((s) => isPointInRoom(s.pos, vaultRoom)),
          c.label,
        ).toBe(false);

        const movedEncs = floor.encounters.filter((enc, idx) => {
          const prev = base.encounters[idx];
          return prev !== undefined && (enc.pos.x !== prev.pos.x || enc.pos.y !== prev.pos.y);
        });
        expect(movedEncs.length, c.label).toBe(1);
        const sentinel = movedEncs[0];
        expect(sentinel, c.label).toBeDefined();
        if (sentinel !== undefined) {
          assertSafeRelocatedSentinel(floor, vaultRoom, sentinel, extAlert, c.label);
        }
      }
    }

    // Combined Step 9 + Step 9.5 interaction: on seed 1116596 (F1 legacy), Step 9
    // relocates a vault patrol sentinel into previously encounter-free Room #3 (which
    // Step 9.5 picks when includeVault is false). Step 9.5 must observe the post-relocation
    // encounter position and steer the Blood-Pact Altar to encounter-free Room #6.
    const noVaultAltarFloor = generateDungeonFloor(createTestRng(1116596), {
      floorIndex: 1,
      useFloorProfile: false,
      includeSanctuary: true,
      includeVault: false,
      includeAltar: true,
      includeTraps: true,
    });
    const combinedVaultAltarFloor = generateDungeonFloor(createTestRng(1116596), {
      floorIndex: 1,
      useFloorProfile: false,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeEliteTrial: true,
      includeTraps: true,
    });
    expect(validateDungeonFloor(combinedVaultAltarFloor).ok).toBe(true);
    const altarRoomWithoutVault = noVaultAltarFloor.rooms.find((r) => r.kind === 'altar');
    const altarRoomWithVault = combinedVaultAltarFloor.rooms.find((r) => r.kind === 'altar');
    const sentinelTargetRoom = combinedVaultAltarFloor.rooms.find((r) => r.id === 3);
    expect(altarRoomWithoutVault?.id).toBe(3);
    expect(sentinelTargetRoom).toBeDefined();
    if (sentinelTargetRoom !== undefined) {
      expect(
        combinedVaultAltarFloor.encounters.some(
          (e) => !e.resolved && isPointInRoom(e.pos, sentinelTargetRoom),
        ),
      ).toBe(true);
    }
    expect(altarRoomWithVault).toBeDefined();
    if (altarRoomWithVault !== undefined) {
      expect(altarRoomWithVault.id).toBe(6);
      expect(
        combinedVaultAltarFloor.encounters.some(
          (e) => !e.resolved && isPointInRoom(e.pos, altarRoomWithVault),
        ),
      ).toBe(false);
    }
  });

  it('maintains 0 preventable unguarded vaults, 0 avoidable sanctuary overlaps, and 100% fallback placement across standard and compact multi-seed sweeps', () => {
    let stdChecked = 0;
    let stdVaults = 0;
    let stdRawZeroAlerts = 0;
    let stdExternalZeroAlerts = 0;
    let stdAvoidableSanctuaryOverlaps = 0;
    let stdBossPulls = 0;

    // 1500 standard 44x28 floors: 500 legacy + 500 five-floor profile + 500 explicit 3F/5F boss
    for (let mode = 0; mode < 3; mode++) {
      for (let i = 0; i < 500; i++) {
        const seed = (i + 1) * 7919 + 17;
        const floorIndex = (i % 5) + 1;
        const useFloorProfile = mode === 1;
        const floor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile,
          ...(mode === 2 ? { isBossFloor: floorIndex === 3 || floorIndex === 5 } : {}),
          includeSanctuary: true,
          includeVault: true,
        });
        stdChecked++;
        expect(
          validateDungeonFloor(
            floor,
            useFloorProfile ? { requireBossHall: true } : undefined,
          ).ok,
        ).toBe(true);

        const vault = floor.vaults?.[0];
        const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
        expect(vault).toBeDefined();
        expect(vaultRoom).toBeDefined();
        if (vault === undefined || vaultRoom === undefined) continue;
        stdVaults++;

        const vaultHasSanctuary = (floor.sanctuaries ?? []).some((s) =>
          isPointInRoom(s.pos, vaultRoom),
        );
        const otherCleanNormal = floor.rooms.some(
          (r) =>
            r.kind === 'normal' &&
            !(floor.sanctuaries ?? []).some((s) => isPointInRoom(s.pos, r)),
        );
        if (vaultHasSanctuary && otherCleanNormal) {
          stdAvoidableSanctuaryOverlaps++;
        }

        const rawAlert = alertEncountersNear(floor, vault.pos, vault.alertRadius);
        if (rawAlert.alertedIds.length === 0) {
          stdRawZeroAlerts++;
        }
        for (const id of rawAlert.alertedIds) {
          if (floor.encounters.find((e) => e.id === id)?.tier === 'boss') {
            stdBossPulls++;
          }
        }
        if (alertExternalGuardsForVault(floor).length === 0) {
          stdExternalZeroAlerts++;
        }
      }
    }

    expect(stdChecked).toBe(1500);
    expect(stdVaults).toBe(1500);
    expect({
      stdRawZeroAlerts,
      stdExternalZeroAlerts,
      stdAvoidableSanctuaryOverlaps,
      stdBossPulls,
    }).toEqual({
      stdRawZeroAlerts: 0,
      stdExternalZeroAlerts: 0,
      stdAvoidableSanctuaryOverlaps: 0,
      stdBossPulls: 0,
    });

    // Compact 18x14 sweep (300 floors across legacy/profile + with/without sanctuary)
    let compactVaults = 0;
    let compactRawZeroAlerts = 0;
    let compactBossPulls = 0;
    let compactAvoidableSanctuaryOverlaps = 0;
    let compactMissedSameTierExternalGuard = 0;
    let compactMissedBetterSafetyTier = 0;
    for (let i = 0; i < 300; i++) {
      const seed = (i + 1) * 5381 + 19;
      const floorIndex = (i % 5) + 1;
      const useFloorProfile = i % 2 === 1;
      const includeSanctuary = i % 3 !== 0;
      const opts = {
        width: 18,
        height: 14,
        floorIndex,
        useFloorProfile,
        includeSanctuary,
        includeVault: true,
      } as const;
      const floor = generateDungeonFloor(createTestRng(seed), opts);
      expect(
        validateDungeonFloor(
          floor,
          useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
      ).toBe(true);

      const vault = floor.vaults?.[0];
      const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
      if (vault === undefined || vaultRoom === undefined) continue;
      compactVaults++;

      const rawAlert = alertEncountersNear(floor, vault.pos, vault.alertRadius);
      if (rawAlert.alertedIds.length === 0) {
        compactRawZeroAlerts++;
      }
      for (const id of rawAlert.alertedIds) {
        if (floor.encounters.find((e) => e.id === id)?.tier === 'boss') {
          compactBossPulls++;
        }
      }

      const vaultHasSanctuary = (floor.sanctuaries ?? []).some((s) =>
        isPointInRoom(s.pos, vaultRoom),
      );
      const otherCleanNormal = floor.rooms.some(
        (r) =>
          r.kind === 'normal' &&
          !(floor.sanctuaries ?? []).some((s) => isPointInRoom(s.pos, r)),
      );
      if (vaultHasSanctuary && otherCleanNormal) {
        compactAvoidableSanctuaryOverlaps++;
      }

      if (alertExternalGuardsForVault(floor).length === 0) {
        const base = generateDungeonFloor(createTestRng(seed), {
          ...opts,
          includeVault: false,
        });
        const baseVaultRoom = base.rooms.find((r) => r.id === vaultRoom.id);
        expect(baseVaultRoom).toBeDefined();
        const vaultCandidate =
          baseVaultRoom !== undefined
            ? pickCandidateVaultTileForRoom(base, baseVaultRoom)
            : undefined;
        expect(vaultCandidate).toBeDefined();
        expect(vaultCandidate?.pos).toEqual(vault.pos);
        if (vaultCandidate !== undefined) {
          for (const r of base.rooms) {
            if (r.kind !== 'normal' || r.id === vaultRoom.id) continue;
            const rHasSanctuary = (base.sanctuaries ?? []).some((s) =>
              isPointInRoom(s.pos, r),
            );
            if (rHasSanctuary !== vaultHasSanctuary) continue;
            const rCandidate = pickCandidateVaultTileForRoom(base, r);
            if (rCandidate === undefined) continue;
            const rHasStrictlyBetterSafety =
              (rCandidate.safeFromEnc && !vaultCandidate.safeFromEnc) ||
              (rCandidate.safeFromEnc === vaultCandidate.safeFromEnc &&
                rCandidate.nonDoorway &&
                !vaultCandidate.nonDoorway);
            if (rHasStrictlyBetterSafety) {
              compactMissedBetterSafetyTier++;
              continue;
            }
            if (
              rCandidate.safeFromEnc !== vaultCandidate.safeFromEnc ||
              rCandidate.nonDoorway !== vaultCandidate.nonDoorway
            ) {
              continue;
            }
            const cleared = base.encounters.map((enc) =>
              isPointInRoom(enc.pos, r) ? { ...enc, resolved: true } : enc,
            );
            if (
              alertEncountersNear(
                { ...base, encounters: cleared },
                rCandidate.pos,
                vault.alertRadius,
              ).alertedIds.length > 0
            ) {
              compactMissedSameTierExternalGuard++;
            }
          }
        }
      }
    }

    expect(compactVaults).toBe(300);
    expect({
      compactRawZeroAlerts,
      compactBossPulls,
      compactAvoidableSanctuaryOverlaps,
      compactMissedSameTierExternalGuard,
      compactMissedBetterSafetyTier,
    }).toEqual({
      compactRawZeroAlerts: 0,
      compactBossPulls: 0,
      compactAvoidableSanctuaryOverlaps: 0,
      compactMissedSameTierExternalGuard: 0,
      compactMissedBetterSafetyTier: 0,
    });

    // Edge case: when NO candidate is guardable (sole normal room #4 on compact seed 96877;
    // previously seed 6430245 before Defect #1's encDist tiebreak moved its vault 2 tiles
    // farther from the boss to (3,10) and unlocked a valid external sentinel at (6,9)),
    // fallback to candidates[0] must preserve 100% vault placement rate, zero extra RNG,
    // zero encounter mutations, and floor validity.
    const soleFallbackOpts = {
      width: 18,
      height: 14,
      floorIndex: 5,
      useFloorProfile: true,
      includeSanctuary: true,
      includeVault: true,
    } as const;
    const rngFallbackBase = createTestRng(96877);
    const rngFallbackVault = createTestRng(96877);
    const soleFallbackBase = generateDungeonFloor(rngFallbackBase, {
      ...soleFallbackOpts,
      includeVault: false,
    });
    const soleFallbackFloor = generateDungeonFloor(rngFallbackVault, soleFallbackOpts);
    expect(rngFallbackVault.nextInt(0, 1_000_000)).toBe(rngFallbackBase.nextInt(0, 1_000_000));
    expect(validateDungeonFloor(soleFallbackFloor, { requireBossHall: true }).ok).toBe(true);
    expect(soleFallbackBase.rooms.filter((r) => r.kind === 'normal').map((r) => r.id)).toEqual([4]);
    expect(soleFallbackFloor.vaults?.length).toBe(1);
    expect(soleFallbackFloor.rooms.find((r) => r.kind === 'vault')?.id).toBe(4);
    expect(alertExternalGuardsForVault(soleFallbackFloor)).toEqual([]);
    expect(soleFallbackFloor.encounters).toEqual(soleFallbackBase.encounters);

    // Seed 6430245: after Audit 43eced51 #4 eliminated the 2-wide Boss Hall west-wall gash at
    // (6,9)+(6,10), (6,9) is properly restored to wall and zero non-stairsRoom external tiles
    // remain within VAULT_ALERT_RADIUS of Vault (3,10). Compact Tier 4.6(b) (`stairs_room_floor`)
    // therefore places the relocated common sentinel on a safe non-doorway stairsRoom floor tile.
    const rng643Base = createTestRng(6430245);
    const rng643Vault = createTestRng(6430245);
    const base643 = generateDungeonFloor(rng643Base, {
      ...soleFallbackOpts,
      includeVault: false,
    });
    const floor643 = generateDungeonFloor(rng643Vault, soleFallbackOpts);
    expect(rng643Vault.nextInt(0, 1_000_000)).toBe(rng643Base.nextInt(0, 1_000_000));
    expect(validateDungeonFloor(floor643, { requireBossHall: true }).ok).toBe(true);
    expect(tileAt(floor643, 6, 9)).toBe('wall');
    const vaultRoom643 = floor643.rooms.find((r) => r.kind === 'vault');
    expect(vaultRoom643?.id).toBe(2);
    const extAlert643 = alertExternalGuardsForVault(floor643);
    expect(extAlert643.length).toBeGreaterThanOrEqual(1);
    const moved643 = floor643.encounters.filter((enc, idx) => {
      const prev = base643.encounters[idx];
      return prev !== undefined && (enc.pos.x !== prev.pos.x || enc.pos.y !== prev.pos.y);
    });
    expect(moved643.length).toBe(1);
    if (vaultRoom643 !== undefined && moved643[0] !== undefined) {
      const sentinel643 = moved643[0];
      const spawnRoom643 = floor643.rooms.find((r) => r.kind === 'spawn');
      const stairsRoom643 = floor643.rooms.find((r) => r.kind === 'stairs');
      const boss643 = floor643.encounters.find((e) => e.tier === 'boss');
      expect(sentinel643.tier, 'seed 6430245').toBe('common');
      expect(isPointInRoom(sentinel643.pos, vaultRoom643), 'seed 6430245').toBe(false);
      expect(extAlert643.includes(sentinel643.id), 'seed 6430245').toBe(true);
      if (spawnRoom643 !== undefined) {
        expect(isPointInRoom(sentinel643.pos, spawnRoom643), 'seed 6430245').toBe(false);
      }
      if (stairsRoom643 !== undefined) {
        expect(isPointInRoom(sentinel643.pos, stairsRoom643), 'seed 6430245').toBe(true);
      }
      const isDoorway643 =
        tileAt(floor643, sentinel643.pos.x, sentinel643.pos.y - 1) === 'corridor' ||
        tileAt(floor643, sentinel643.pos.x + 1, sentinel643.pos.y) === 'corridor' ||
        tileAt(floor643, sentinel643.pos.x, sentinel643.pos.y + 1) === 'corridor' ||
        tileAt(floor643, sentinel643.pos.x - 1, sentinel643.pos.y) === 'corridor';
      expect(isDoorway643, 'seed 6430245 non-doorway').toBe(false);
      expect(
        Math.abs(sentinel643.pos.x - floor643.stairsPos.x) +
          Math.abs(sentinel643.pos.y - floor643.stairsPos.y),
        'seed 6430245 stairs spacing',
      ).toBeGreaterThanOrEqual(2);
      if (boss643 !== undefined) {
        expect(
          Math.abs(sentinel643.pos.x - boss643.pos.x) +
            Math.abs(sentinel643.pos.y - boss643.pos.y),
          'seed 6430245 boss spacing',
        ).toBeGreaterThanOrEqual(3);
      }
      for (const s of floor643.sanctuaries ?? []) {
        const dist =
          Math.abs(sentinel643.pos.x - s.pos.x) + Math.abs(sentinel643.pos.y - s.pos.y);
        expect(dist, 'seed 6430245 sanctuary spacing').toBeGreaterThanOrEqual(3);
      }
      const idx643 = sentinel643.pos.y * floor643.width + sentinel643.pos.x;
      const pDist643 =
        Math.abs(sentinel643.pos.x - floor643.playerPos.x) +
        Math.abs(sentinel643.pos.y - floor643.playerPos.y);
      expect(floor643.visible[idx643], 'seed 6430245 Turn-0 invisible').toBe(false);
      expect(pDist643, 'seed 6430245 outside player aggro').toBeGreaterThan(sentinel643.aggroRadius);
    }

    // Compact 18x14 F5 sole-normal-room seed 231 preserves strict non-stairsRoom external sentinel
    // relocation through unmodified `assertSafeRelocatedSentinel` with zero Boss Hall gashes.
    const rng231Base = createTestRng(231);
    const rng231Vault = createTestRng(231);
    const base231 = generateDungeonFloor(rng231Base, {
      ...soleFallbackOpts,
      includeVault: false,
    });
    const floor231 = generateDungeonFloor(rng231Vault, soleFallbackOpts);
    expect(rng231Vault.nextInt(0, 1_000_000)).toBe(rng231Base.nextInt(0, 1_000_000));
    expect(validateDungeonFloor(floor231, { requireBossHall: true }).ok).toBe(true);
    expect(base231.rooms.filter((r) => r.kind === 'normal').length).toBe(1);
    const vaultRoom231 = floor231.rooms.find((r) => r.kind === 'vault');
    expect(vaultRoom231).toBeDefined();
    const extAlert231 = alertExternalGuardsForVault(floor231);
    expect(extAlert231.length).toBeGreaterThanOrEqual(1);
    const moved231 = floor231.encounters.filter((enc, idx) => {
      const prev = base231.encounters[idx];
      return prev !== undefined && (enc.pos.x !== prev.pos.x || enc.pos.y !== prev.pos.y);
    });
    expect(moved231.length).toBe(1);
    if (vaultRoom231 !== undefined && moved231[0] !== undefined) {
      assertSafeRelocatedSentinel(floor231, vaultRoom231, moved231[0], extAlert231, 'seed 231');
    }
  });
});

describe('Audit 48e3f3f2 Defect #1 (Step 9 Vault spacing & doorway avoidance) & Defect #3 (Step 8 Sanctuary priority & doorway avoidance)', () => {
  const CARDINAL_OFFSETS: readonly Point[] = [
    { x: 0, y: -1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ];

  function manhattanDist(a: Point, b: Point): number {
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }

  function minUnresolvedEncounterManhattan(floor: DungeonFloor, p: Point): number {
    let minDist = Number.MAX_SAFE_INTEGER;
    for (const enc of floor.encounters) {
      if (enc.resolved) continue;
      const d = manhattanDist(p, enc.pos);
      if (d < minDist) {
        minDist = d;
      }
    }
    return minDist;
  }

  function isAdjacentToCorridorTile(floor: DungeonFloor, p: Point): boolean {
    for (const d of CARDINAL_OFFSETS) {
      if (tileAt(floor, p.x + d.x, p.y + d.y) === 'corridor') {
        return true;
      }
    }
    return false;
  }

  function isFreeRoomTileIgnoring(
    floor: DungeonFloor,
    p: Point,
    ignorePos: Point,
  ): boolean {
    const t = tileAt(floor, p.x, p.y);
    if (t === 'wall' || t === 'stairs_down') return false;
    if (p.x === floor.playerPos.x && p.y === floor.playerPos.y) return false;
    if (p.x === floor.stairsPos.x && p.y === floor.stairsPos.y) return false;
    if (floor.shrines.some((s) => s.pos.x === p.x && s.pos.y === p.y)) return false;
    if (
      (floor.sanctuaries ?? []).some(
        (s) =>
          !(s.pos.x === ignorePos.x && s.pos.y === ignorePos.y) &&
          s.pos.x === p.x &&
          s.pos.y === p.y,
      )
    ) {
      return false;
    }
    if (
      (floor.vaults ?? []).some(
        (v) =>
          !(v.pos.x === ignorePos.x && v.pos.y === ignorePos.y) &&
          v.pos.x === p.x &&
          v.pos.y === p.y,
      )
    ) {
      return false;
    }
    if (floor.encounters.some((e) => !e.resolved && e.pos.x === p.x && e.pos.y === p.y)) {
      return false;
    }
    return true;
  }

  it('Defect #1 repro: places Step 9 vaults at manhattan >= 2 from unresolved encounters and off doorway thresholds with zero extra RNG', () => {
    const vaultRepros = [
      {
        label: 'seed 15855 std F2 legacy (encounter manhattan=1 from room.center)',
        seed: 15855,
        opts: { floorIndex: 2, includeSanctuary: true, includeVault: true },
        requireBossHall: false,
        expectedVaultRoomId: undefined,
      },
      {
        label: 'seed 190073 std F4 legacy (encounter sitting on room.center of Room #2)',
        seed: 190073,
        opts: { floorIndex: 4, isBossFloor: false, includeSanctuary: true, includeVault: true },
        requireBossHall: false,
        expectedVaultRoomId: 2,
      },
      {
        label: 'seed 15855 std F2 profile (encounter manhattan=1 from room.center)',
        seed: 15855,
        opts: {
          floorIndex: 2,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        },
        requireBossHall: true,
        expectedVaultRoomId: undefined,
      },
      {
        label: 'seed 609780 compact 18x14 F2 profile (previously BOTH manhattan=1 AND doorway)',
        seed: 609780,
        opts: {
          width: 18,
          height: 14,
          floorIndex: 2,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        },
        requireBossHall: true,
        expectedVaultRoomId: undefined,
      },
      {
        label: 'seed 1045325 compact 18x14 F2 profile (previously pinned on doorway threshold)',
        seed: 1045325,
        opts: {
          width: 18,
          height: 14,
          floorIndex: 2,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        },
        requireBossHall: true,
        expectedVaultRoomId: undefined,
      },
    ] as const;

    for (const c of vaultRepros) {
      const rngBase = createTestRng(c.seed);
      const rngVault = createTestRng(c.seed);
      generateDungeonFloor(rngBase, { ...c.opts, includeVault: false });
      const floor = generateDungeonFloor(rngVault, c.opts);
      const rerun = generateDungeonFloor(createTestRng(c.seed), c.opts);

      expect(rngVault.nextInt(0, 1_000_000), c.label).toBe(rngBase.nextInt(0, 1_000_000));
      expect(rngVault.nextFloat(), c.label).toBe(rngBase.nextFloat());
      expect(JSON.stringify(rerun), c.label).toBe(JSON.stringify(floor));
      expect(
        validateDungeonFloor(
          floor,
          c.requireBossHall ? { requireBossHall: true } : undefined,
        ).ok,
        c.label,
      ).toBe(true);

      const vault = floor.vaults?.[0];
      const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
      expect(vault, c.label).toBeDefined();
      expect(vaultRoom, c.label).toBeDefined();
      if (vault !== undefined && vaultRoom !== undefined) {
        if (c.expectedVaultRoomId !== undefined) {
          expect(vaultRoom.id, c.label).toBe(c.expectedVaultRoomId);
        }
        // Non-vacuous proof: vaultRoom.center is NOT an ideal safe interior tile on these repro seeds
        const centerIdeal =
          isFreeRoomTileIgnoring(floor, vaultRoom.center, vault.pos) &&
          minUnresolvedEncounterManhattan(floor, vaultRoom.center) >= 2 &&
          !isAdjacentToCorridorTile(floor, vaultRoom.center);
        expect(centerIdeal, c.label).toBe(false);

        expect(isPointInRoom(vault.pos, vaultRoom), c.label).toBe(true);
        expect(minUnresolvedEncounterManhattan(floor, vault.pos), c.label).toBeGreaterThanOrEqual(2);
        expect(isAdjacentToCorridorTile(floor, vault.pos), c.label).toBe(false);

        // Behavioral verification: opening the vault and alerting nearby encounters must NEVER
        // trigger immediate same-turn point-blank combat on the opening turn.
        const atVault: DungeonFloor = { ...floor, playerPos: vault.pos };
        const alerted = alertEncountersNear(atVault, vault.pos, vault.alertRadius).floor;
        const nextTurn = advanceEncounters(alerted);
        expect(nextTurn.triggeredEncounterId, c.label).toBeUndefined();
      }
    }
  });

  it('Defect #1 200-seed sweep: maintains 0 preventable manhattan=1 vaults, 0 preventable doorway vaults (in-room & cross-room), 0 same-turn point-blank combats, and optimal in-room tile selection across standard, compact, tight5, and all-features maps', () => {
    let stdChecked = 0;
    let stdDist1Vaults = 0;
    let stdDoorwayVaults = 0;
    let stdSameTurnCombats = 0;
    let stdSubOptimalVaultTiles = 0;

    for (const useFloorProfile of [false, true]) {
      for (let i = 0; i < 200; i++) {
        const seed = (i + 1) * 7919 + 17;
        const floorIndex = (i % 5) + 1;
        const opts = {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
        } as const;
        const base = generateDungeonFloor(createTestRng(seed), {
          ...opts,
          includeVault: false,
        });
        const floor = generateDungeonFloor(createTestRng(seed), opts);
        expect(
          validateDungeonFloor(
            floor,
            useFloorProfile ? { requireBossHall: true } : undefined,
          ).ok,
        ).toBe(true);

        const vault = floor.vaults?.[0];
        const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
        expect(vault).toBeDefined();
        expect(vaultRoom).toBeDefined();
        if (vault === undefined || vaultRoom === undefined) continue;
        stdChecked++;

        if (minUnresolvedEncounterManhattan(floor, vault.pos) < 2) {
          stdDist1Vaults++;
        }
        if (isAdjacentToCorridorTile(floor, vault.pos)) {
          stdDoorwayVaults++;
        }

        const atVault: DungeonFloor = { ...floor, playerPos: vault.pos };
        const alerted = alertEncountersNear(atVault, vault.pos, vault.alertRadius).floor;
        if (advanceEncounters(alerted).triggeredEncounterId !== undefined) {
          stdSameTurnCombats++;
        }

        // Verify Step 9 chose the optimal tile inside vaultRoom against pre-relocation `base`
        const vEncBase = minUnresolvedEncounterManhattan(base, vault.pos);
        const vSafeBase = vEncBase >= 2;
        const vNonDoorBase = !isAdjacentToCorridorTile(base, vault.pos);
        const vCenterDist = manhattanDist(vault.pos, vaultRoom.center);
        let hasStrictlyBetterTile = false;
        for (let y = vaultRoom.y; y < vaultRoom.y + vaultRoom.height && !hasStrictlyBetterTile; y++) {
          for (let x = vaultRoom.x; x < vaultRoom.x + vaultRoom.width && !hasStrictlyBetterTile; x++) {
            const p: Point = { x, y };
            if (!isFreeRoomTileIgnoring(base, p, { x: -1, y: -1 })) continue;
            const pEnc = minUnresolvedEncounterManhattan(base, p);
            const pSafe = pEnc >= 2;
            const pNonDoor = !isAdjacentToCorridorTile(base, p);
            const pCenterDist = manhattanDist(p, vaultRoom.center);
            if (
              (pSafe && !vSafeBase) ||
              (pSafe === vSafeBase &&
                ((pNonDoor && !vNonDoorBase) ||
                  (pNonDoor === vNonDoorBase &&
                    (pCenterDist < vCenterDist ||
                      (pCenterDist === vCenterDist && pEnc > vEncBase)))))
            ) {
              hasStrictlyBetterTile = true;
            }
          }
        }
        if (hasStrictlyBetterTile) {
          stdSubOptimalVaultTiles++;
        }
      }
    }

    expect(stdChecked).toBe(400);
    expect({
      stdDist1Vaults,
      stdDoorwayVaults,
      stdSameTurnCombats,
      stdSubOptimalVaultTiles,
    }).toEqual({
      stdDist1Vaults: 0,
      stdDoorwayVaults: 0,
      stdSameTurnCombats: 0,
      stdSubOptimalVaultTiles: 0,
    });

    // Compact 18x14 sweep (200 legacy + 200 profile): check BOTH in-room AND cross-room
    // across all normal rooms in the same or better sanctuary-avoidance tier!
    let compactChecked = 0;
    let compactPreventableDist1 = 0;
    let compactPreventableDoorway = 0;
    let compactCrossRoomPreventableDist1 = 0;
    let compactCrossRoomPreventableDoorway = 0;
    for (const useFloorProfile of [false, true]) {
      for (let i = 0; i < 200; i++) {
        const seed = (i + 1) * 7919 + 17;
        const floorIndex = (i % 5) + 1;
        const opts = {
          width: 18,
          height: 14,
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
        } as const;
        const base = generateDungeonFloor(createTestRng(seed), {
          ...opts,
          includeVault: false,
        });
        const floor = generateDungeonFloor(createTestRng(seed), opts);
        expect(
          validateDungeonFloor(
            floor,
            useFloorProfile ? { requireBossHall: true } : undefined,
          ).ok,
        ).toBe(true);

        const vault = floor.vaults?.[0];
        const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
        if (vault === undefined || vaultRoom === undefined) continue;
        compactChecked++;

        const vaultSafe = minUnresolvedEncounterManhattan(floor, vault.pos) >= 2;
        const vaultDoorway = isAdjacentToCorridorTile(floor, vault.pos);
        const vaultHasSanctuary = (base.sanctuaries ?? []).some((s) =>
          isPointInRoom(s.pos, vaultRoom),
        );

        let roomHasSafeTile = false;
        let roomHasNonDoorAtSameSafety = false;
        for (let y = vaultRoom.y; y < vaultRoom.y + vaultRoom.height; y++) {
          for (let x = vaultRoom.x; x < vaultRoom.x + vaultRoom.width; x++) {
            const p: Point = { x, y };
            if (!isFreeRoomTileIgnoring(floor, p, vault.pos)) continue;
            const pSafe = minUnresolvedEncounterManhattan(floor, p) >= 2;
            const pNonDoor = !isAdjacentToCorridorTile(floor, p);
            if (pSafe) roomHasSafeTile = true;
            if (pNonDoor && (!vaultSafe || pSafe)) {
              roomHasNonDoorAtSameSafety = true;
            }
          }
        }
        if (!vaultSafe && roomHasSafeTile) {
          compactPreventableDist1++;
        }
        if (vaultDoorway && roomHasNonDoorAtSameSafety) {
          compactPreventableDoorway++;
        }

        // Cross-room check on pre-Step-9 `base`: no normal room in the same or better
        // sanctuary-avoidance tier may offer strictly better (safeFromEnc, nonDoorway).
        const vaultSafeBase = minUnresolvedEncounterManhattan(base, vault.pos) >= 2;
        let floorHasSafeTile = false;
        let floorHasNonDoorAtSameSafety = false;
        for (const r of base.rooms) {
          if (r.kind !== 'normal') continue;
          const rHasSanctuary = (base.sanctuaries ?? []).some((s) => isPointInRoom(s.pos, r));
          if (!vaultHasSanctuary && rHasSanctuary) continue;
          for (let y = r.y; y < r.y + r.height; y++) {
            for (let x = r.x; x < r.x + r.width; x++) {
              const p: Point = { x, y };
              if (!isFreeRoomTileIgnoring(base, p, { x: -1, y: -1 })) continue;
              const pSafe = minUnresolvedEncounterManhattan(base, p) >= 2;
              const pNonDoor = !isAdjacentToCorridorTile(base, p);
              if (pSafe) floorHasSafeTile = true;
              if (pNonDoor && (!vaultSafeBase || pSafe)) {
                floorHasNonDoorAtSameSafety = true;
              }
            }
          }
        }
        if (!vaultSafeBase && floorHasSafeTile) {
          compactCrossRoomPreventableDist1++;
        }
        if (vaultDoorway && floorHasNonDoorAtSameSafety) {
          compactCrossRoomPreventableDoorway++;
        }
      }
    }

    expect(compactChecked).toBe(400);
    expect({
      compactPreventableDist1,
      compactPreventableDoorway,
      compactCrossRoomPreventableDist1,
      compactCrossRoomPreventableDoorway,
    }).toEqual({
      compactPreventableDist1: 0,
      compactPreventableDoorway: 0,
      compactCrossRoomPreventableDist1: 0,
      compactCrossRoomPreventableDoorway: 0,
    });

    // Tight5 (targetRooms: 5) 200-seed sweep (200 legacy + 200 profile): check in-room,
    // cross-room, optimal tile selection, and same-turn point-blank combat freedom.
    let tight5Checked = 0;
    let tight5Dist1Vaults = 0;
    let tight5DoorwayVaults = 0;
    let tight5SameTurnCombats = 0;
    let tight5SubOptimalVaultTiles = 0;
    let tight5CrossRoomPreventableDist1 = 0;
    let tight5CrossRoomPreventableDoorway = 0;
    for (const useFloorProfile of [false, true]) {
      for (let i = 0; i < 200; i++) {
        const seed = (i + 1) * 7919 + 17;
        const floorIndex = (i % 5) + 1;
        const opts = {
          targetRooms: 5,
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
        } as const;
        const base = generateDungeonFloor(createTestRng(seed), {
          ...opts,
          includeVault: false,
        });
        const floor = generateDungeonFloor(createTestRng(seed), opts);
        expect(
          validateDungeonFloor(
            floor,
            useFloorProfile ? { requireBossHall: true } : undefined,
          ).ok,
        ).toBe(true);
        expect(floor.rooms.length).toBe(5);

        const vault = floor.vaults?.[0];
        const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
        expect(vault).toBeDefined();
        expect(vaultRoom).toBeDefined();
        if (vault === undefined || vaultRoom === undefined) continue;
        tight5Checked++;

        if (minUnresolvedEncounterManhattan(floor, vault.pos) < 2) {
          tight5Dist1Vaults++;
        }
        if (isAdjacentToCorridorTile(floor, vault.pos)) {
          tight5DoorwayVaults++;
        }

        const atVault: DungeonFloor = { ...floor, playerPos: vault.pos };
        const alerted = alertEncountersNear(atVault, vault.pos, vault.alertRadius).floor;
        if (advanceEncounters(alerted).triggeredEncounterId !== undefined) {
          tight5SameTurnCombats++;
        }

        const vEncBase = minUnresolvedEncounterManhattan(base, vault.pos);
        const vSafeBase = vEncBase >= 2;
        const vNonDoorBase = !isAdjacentToCorridorTile(base, vault.pos);
        const vCenterDist = manhattanDist(vault.pos, vaultRoom.center);
        let hasStrictlyBetterTile = false;
        for (
          let y = vaultRoom.y;
          y < vaultRoom.y + vaultRoom.height && !hasStrictlyBetterTile;
          y++
        ) {
          for (
            let x = vaultRoom.x;
            x < vaultRoom.x + vaultRoom.width && !hasStrictlyBetterTile;
            x++
          ) {
            const p: Point = { x, y };
            if (!isFreeRoomTileIgnoring(base, p, { x: -1, y: -1 })) continue;
            const pEnc = minUnresolvedEncounterManhattan(base, p);
            const pSafe = pEnc >= 2;
            const pNonDoor = !isAdjacentToCorridorTile(base, p);
            const pCenterDist = manhattanDist(p, vaultRoom.center);
            if (
              (pSafe && !vSafeBase) ||
              (pSafe === vSafeBase &&
                ((pNonDoor && !vNonDoorBase) ||
                  (pNonDoor === vNonDoorBase &&
                    (pCenterDist < vCenterDist ||
                      (pCenterDist === vCenterDist && pEnc > vEncBase)))))
            ) {
              hasStrictlyBetterTile = true;
            }
          }
        }
        if (hasStrictlyBetterTile) {
          tight5SubOptimalVaultTiles++;
        }

        const vaultHasSanctuary = (base.sanctuaries ?? []).some((s) =>
          isPointInRoom(s.pos, vaultRoom),
        );
        let floorHasSafeTile = false;
        let floorHasNonDoorAtSameSafety = false;
        for (const r of base.rooms) {
          if (r.kind !== 'normal') continue;
          const rHasSanctuary = (base.sanctuaries ?? []).some((s) => isPointInRoom(s.pos, r));
          if (!vaultHasSanctuary && rHasSanctuary) continue;
          for (let y = r.y; y < r.y + r.height; y++) {
            for (let x = r.x; x < r.x + r.width; x++) {
              const p: Point = { x, y };
              if (!isFreeRoomTileIgnoring(base, p, { x: -1, y: -1 })) continue;
              const pSafe = minUnresolvedEncounterManhattan(base, p) >= 2;
              const pNonDoor = !isAdjacentToCorridorTile(base, p);
              if (pSafe) floorHasSafeTile = true;
              if (pNonDoor && (!vSafeBase || pSafe)) {
                floorHasNonDoorAtSameSafety = true;
              }
            }
          }
        }
        if (!vSafeBase && floorHasSafeTile) {
          tight5CrossRoomPreventableDist1++;
        }
        if (!vNonDoorBase && floorHasNonDoorAtSameSafety) {
          tight5CrossRoomPreventableDoorway++;
        }
      }
    }

    expect(tight5Checked).toBe(400);
    expect({
      tight5Dist1Vaults,
      tight5DoorwayVaults,
      tight5SameTurnCombats,
      tight5SubOptimalVaultTiles,
      tight5CrossRoomPreventableDist1,
      tight5CrossRoomPreventableDoorway,
    }).toEqual({
      tight5Dist1Vaults: 0,
      tight5DoorwayVaults: 0,
      tight5SameTurnCombats: 0,
      tight5SubOptimalVaultTiles: 0,
      tight5CrossRoomPreventableDist1: 0,
      tight5CrossRoomPreventableDoorway: 0,
    });

    // Combined all-features (Sanctuary + Vault + Altar + EliteTrial + Traps) + tight5 + constant-RNG check
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = {
      nextFloat: () => 0.9999999,
      nextInt: (min, max) => Math.max(min, max),
    };
    for (const [label, rngFactory] of [
      ['zeroRng', () => zeroRng],
      ['maxRng', () => maxRng],
    ] as const) {
      for (const [width, height, targetRooms] of [
        [44, 28, undefined],
        [18, 14, undefined],
        [44, 28, 5],
      ] as const) {
        for (const useFloorProfile of [false, true]) {
          for (const floorIndex of [2, 3, 5]) {
            const floor = generateDungeonFloor(rngFactory(), {
              width,
              height,
              ...(targetRooms !== undefined ? { targetRooms } : {}),
              floorIndex,
              useFloorProfile,
              includeSanctuary: true,
              includeVault: true,
              includeAltar: true,
              includeEliteTrial: true,
              includeTraps: true,
            });
            expect(
              validateDungeonFloor(
                floor,
                useFloorProfile ? { requireBossHall: true } : undefined,
              ).ok,
              `${label} ${width}x${height} t=${String(targetRooms ?? 'auto')} F${floorIndex} prof=${String(useFloorProfile)}`,
            ).toBe(true);
            if (targetRooms !== undefined) {
              expect(
                floor.rooms.length,
                `${label} ${width}x${height} t=${targetRooms} F${floorIndex} prof=${String(useFloorProfile)}`,
              ).toBe(targetRooms);
            }
            const vault = floor.vaults?.[0];
            if (vault !== undefined) {
              expect(
                minUnresolvedEncounterManhattan(floor, vault.pos),
                `${label} vault dist`,
              ).toBeGreaterThanOrEqual(2);
              expect(
                isAdjacentToCorridorTile(floor, vault.pos),
                `${label} vault doorway`,
              ).toBe(false);
            }
          }
        }
      }
    }
  });

  it('Defect #1 Step 9 break-clause regression: unguardable (safeFromEnc=true, nonDoorway=true) firstCandidate is never overridden by a guardable doorway-only candidate in the same sanctuary tier', () => {
    // Deterministic compact 26x14 (targetRooms=5) fixture: places 4 rooms at y=1/6/5/5
    // after relaxThreshold (padding=1) so placeRooms' deterministic fallback carves a 3x3
    // Room #4 at (9,1) sandwiched between corridors, while Room #3 at (17,5) sits beyond
    // alert/sentinel reach. At width=26, height=14, minRoomH===maxRoomH===4 consumes 0 draws.
    const roomSpecs = [
      { x: 1, y: 1, w: 7 },
      { x: 1, y: 6, w: 7 },
      { x: 9, y: 5, w: 6 },
      { x: 17, y: 5, w: 7 },
    ] as const;

    const makeCompactBreakFixtureRng = (tailSeed: number): DungeonRng => {
      const tailRng = createTestRng(tailSeed);
      const maxAttempts = 5 * 36;
      const relaxThreshold = Math.floor(maxAttempts / 2);
      const queue: number[] = [];
      for (let i = 0; i < maxAttempts; i++) {
        const spec =
          i === 0
            ? roomSpecs[0]
            : i >= relaxThreshold && i - relaxThreshold < roomSpecs.length - 1
              ? (roomSpecs[i - relaxThreshold + 1] ?? roomSpecs[0])
              : roomSpecs[0];
        queue.push(spec.w, spec.x, spec.y);
      }
      let qIdx = 0;
      return {
        nextFloat: () => tailRng.nextFloat(),
        nextInt: (min: number, max: number) => {
          if (qIdx < queue.length) {
            const scripted = queue[qIdx];
            qIdx++;
            if (scripted !== undefined) {
              return Math.max(min, Math.min(max, scripted));
            }
          }
          return tailRng.nextInt(min, max);
        },
      };
    };

    const externalAlertsForRoomPos = (
      floor: DungeonFloor,
      room: Room,
      pos: Point,
      alertRadius: number,
    ): readonly string[] => {
      const clearedEncounters = floor.encounters.map((enc) =>
        isPointInRoom(enc.pos, room) ? { ...enc, resolved: true } : enc,
      );
      return alertEncountersNear(
        { ...floor, encounters: clearedEncounters },
        pos,
        alertRadius,
      ).alertedIds;
    };

    for (const tailSeed of [9140, 29223] as const) {
      const label = `compact 26x14 break-clause fixture tailSeed=${tailSeed}`;
      const opts = {
        width: 26,
        height: 14,
        targetRooms: 5,
        floorIndex: 3,
        isBossFloor: false,
        includeSanctuary: false,
        includeVault: true,
      } as const;

      const rngBase = makeCompactBreakFixtureRng(tailSeed);
      const rngVault = makeCompactBreakFixtureRng(tailSeed);
      const base = generateDungeonFloor(rngBase, { ...opts, includeVault: false });
      const floor = generateDungeonFloor(rngVault, opts);
      const rerun = generateDungeonFloor(makeCompactBreakFixtureRng(tailSeed), opts);

      expect(rngVault.nextInt(0, 1_000_000), label).toBe(rngBase.nextInt(0, 1_000_000));
      expect(rngVault.nextFloat(), label).toBe(rngBase.nextFloat());
      expect(JSON.stringify(rerun), label).toBe(JSON.stringify(floor));
      expect(validateDungeonFloor(floor).ok, label).toBe(true);

      const vault = floor.vaults?.[0];
      const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
      expect(vault, label).toBeDefined();
      expect(vaultRoom, label).toBeDefined();
      if (vault === undefined || vaultRoom === undefined) continue;

      // Non-vacuous proof of Step 9 candidate ordering & break-clause trigger on `base`:
      // Room #3 (firstCandidate) and Room #4 share hasSanctuary=false. Room #3 has an ideal
      // (safeFromEnc=true, nonDoorway=true) tile with 0 external guards and 0 relocatable
      // sentinels, whereas Room #4 is doorway-only (nonDoorway=false) yet HAS >=1 external guard.
      const normalRoomsBase = base.rooms.filter((r) => r.kind === 'normal');
      expect(normalRoomsBase.map((r) => r.id), label).toEqual([3, 4]);
      expect(base.sanctuaries, label).toBeUndefined();

      const baseRoom3 = normalRoomsBase.find((r) => r.id === 3);
      const baseRoom4 = normalRoomsBase.find((r) => r.id === 4);
      expect(baseRoom3, label).toBeDefined();
      expect(baseRoom4, label).toBeDefined();
      if (baseRoom3 === undefined || baseRoom4 === undefined) continue;

      const cand3 = pickCandidateVaultTileForRoom(base, baseRoom3);
      const cand4 = pickCandidateVaultTileForRoom(base, baseRoom4);
      expect(cand3, label).toBeDefined();
      expect(cand4, label).toBeDefined();
      if (cand3 === undefined || cand4 === undefined) continue;

      expect(cand3.safeFromEnc, label).toBe(true);
      expect(cand3.nonDoorway, label).toBe(true);
      expect(externalAlertsForRoomPos(base, baseRoom3, cand3.pos, vault.alertRadius), label).toEqual(
        [],
      );

      expect(cand4.safeFromEnc, label).toBe(true);
      expect(cand4.nonDoorway, label).toBe(false);
      expect(
        externalAlertsForRoomPos(base, baseRoom4, cand4.pos, vault.alertRadius).length,
        label,
      ).toBeGreaterThanOrEqual(1);

      // Step 9's break clause must preserve unguardable top-tier Room #3 instead of
      // downgrading to guardable doorway-only Room #4, with zero encounter mutations.
      expect(vaultRoom.id, label).toBe(3);
      expect(vault.pos, label).toEqual(cand3.pos);
      expect(minUnresolvedEncounterManhattan(floor, vault.pos), label).toBeGreaterThanOrEqual(2);
      expect(isAdjacentToCorridorTile(floor, vault.pos), label).toBe(false);
      expect(externalAlertsForRoomPos(floor, vaultRoom, vault.pos, vault.alertRadius), label).toEqual(
        [],
      );
      expect(floor.encounters, label).toEqual(base.encounters);
    }
  });

  it('Defect #3 repro: Step 8 ranks encounter-free (dist >= 2) rooms above encounter-occupied (dist >= 3) rooms and avoids doorway thresholds in fallback scans with zero extra RNG', () => {
    // Part A: selectPreferredRoomCenters prefers encounter-free dist>=2 over encounter-occupied dist>=3
    const tierSwapRepros = [
      {
        label: 'seed 35532570 std 44x28 F4 profile (Room #6 free dist=2 vs Room #7 occupied dist=3)',
        seed: 35532570,
        opts: { floorIndex: 4, useFloorProfile: true, includeSanctuary: true },
        expectedRoomId: 6,
        previouslyChosenOccupiedRoomId: 7,
      },
      {
        label: 'seed 6620301 compact 18x14 F5 profile (Room #2 free dist=2 vs Room #1 occupied dist=3)',
        seed: 6620301,
        opts: {
          width: 18,
          height: 14,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
        },
        expectedRoomId: 2,
        previouslyChosenOccupiedRoomId: 1,
      },
      {
        // Replaced seed 981973 whose Boss Hall corridor gash was sealed by Audit 58015cfb #1;
        // seed 2385 exercises the identical tight5 44x28 F5 profile tier-swap (free dist=2 vs occupied dist>=3).
        label: 'seed 2385 tight5 44x28 F5 profile (Room #2 free dist=2 vs Room #3 occupied dist>=3)',
        seed: 2385,
        opts: {
          targetRooms: 5,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
        },
        expectedRoomId: 2,
        previouslyChosenOccupiedRoomId: 3,
      },
    ] as const;

    for (const c of tierSwapRepros) {
      const rngBase = createTestRng(c.seed);
      const rngSanc = createTestRng(c.seed);
      generateDungeonFloor(rngBase, { ...c.opts, includeSanctuary: false });
      const floor = generateDungeonFloor(rngSanc, c.opts);
      const rerun = generateDungeonFloor(createTestRng(c.seed), c.opts);

      expect(rngSanc.nextInt(0, 1_000_000), c.label).toBe(rngBase.nextInt(0, 1_000_000));
      expect(rngSanc.nextFloat(), c.label).toBe(rngBase.nextFloat());
      expect(JSON.stringify(rerun), c.label).toBe(JSON.stringify(floor));
      expect(validateDungeonFloor(floor, { requireBossHall: true }).ok, c.label).toBe(true);

      const sanctuary = floor.sanctuaries?.[0];
      expect(sanctuary, c.label).toBeDefined();
      if (sanctuary === undefined) continue;

      const sRoom = floor.rooms.find((r) => isPointInRoom(sanctuary.pos, r));
      const oldRoom = floor.rooms.find((r) => r.id === c.previouslyChosenOccupiedRoomId);
      expect(oldRoom?.kind, c.label).toBe('normal');
      if (oldRoom !== undefined) {
        // Non-vacuous proof: the previously chosen room IS encounter-occupied with center dist >= 3
        expect(
          floor.encounters.some((e) => !e.resolved && isPointInRoom(e.pos, oldRoom)),
          c.label,
        ).toBe(true);
        expect(minUnresolvedEncounterManhattan(floor, oldRoom.center), c.label).toBeGreaterThanOrEqual(3);
      }

      expect(sRoom?.id, c.label).toBe(c.expectedRoomId);
      if (sRoom !== undefined) {
        expect(
          floor.encounters.some((e) => !e.resolved && isPointInRoom(e.pos, sRoom)),
          c.label,
        ).toBe(false);
      }
      expect(minUnresolvedEncounterManhattan(floor, sanctuary.pos), c.label).toBeGreaterThanOrEqual(2);
      expect(isAdjacentToCorridorTile(floor, sanctuary.pos), c.label).toBe(false);
    }

    // Part B: scanRoomsForSanctuaryTile avoids doorway thresholds and prefers interior tiles close to center
    const doorwayFallbackRepros = [
      {
        label: 'seed 158397 tight5 44x28 F5 legacy (previously top-left doorway (32,5))',
        seed: 158397,
        opts: { targetRooms: 5, floorIndex: 5, includeSanctuary: true },
        requireBossHall: false,
      },
      {
        label: 'seed 815674 compact 18x14 F3 legacy (previously top-left doorway (6,7))',
        seed: 815674,
        opts: { width: 18, height: 14, floorIndex: 3, includeSanctuary: true },
        requireBossHall: false,
      },
      {
        // Replaced seed 261344 whose Boss Hall wild spawn was fixed by Audit 58015cfb #5;
        // seed 116 exercises the identical compact 18x14 F3 doorway-threshold fallback.
        label: 'seed 116 compact 18x14 F3 profile (previously doorway (2,5))',
        seed: 116,
        opts: {
          width: 18,
          height: 14,
          floorIndex: 3,
          useFloorProfile: true,
          includeSanctuary: true,
        },
        requireBossHall: true,
      },
      {
        label: 'seed 942378 compact 18x14 F4 profile (cross-room doorway avoidance: Room #4 beats doorway-only Room #3)',
        seed: 942378,
        opts: {
          width: 18,
          height: 14,
          floorIndex: 4,
          useFloorProfile: true,
          includeSanctuary: true,
        },
        requireBossHall: true,
      },
    ] as const;

    for (const c of doorwayFallbackRepros) {
      const rngBase = createTestRng(c.seed);
      const rngSanc = createTestRng(c.seed);
      const baseFloor = generateDungeonFloor(rngBase, { ...c.opts, includeSanctuary: false });
      const floor = generateDungeonFloor(rngSanc, c.opts);
      const rerun = generateDungeonFloor(createTestRng(c.seed), c.opts);

      expect(rngSanc.nextInt(0, 1_000_000), c.label).toBe(rngBase.nextInt(0, 1_000_000));
      expect(JSON.stringify(rerun), c.label).toBe(JSON.stringify(floor));
      expect(
        validateDungeonFloor(
          floor,
          c.requireBossHall ? { requireBossHall: true } : undefined,
        ).ok,
        c.label,
      ).toBe(true);

      const sanctuary = floor.sanctuaries?.[0];
      expect(sanctuary, c.label).toBeDefined();
      if (sanctuary === undefined) continue;

      // Non-vacuous proof against pre-Step-8 `baseFloor`: all normal room centers were unusable
      // (so Step 8 could not pick an already-clean center) AND the legacy top-left scanline first
      // dist>=3 tile IS a doorway.
      const baseNormalRooms = baseFloor.rooms.filter((r) => r.kind === 'normal');
      const hasUsableNormalCenter = baseNormalRooms.some(
        (r) =>
          isFreeRoomTileIgnoring(baseFloor, r.center, sanctuary.pos) &&
          minUnresolvedEncounterManhattan(baseFloor, r.center) >= 2,
      );
      expect(hasUsableNormalCenter, c.label).toBe(false);

      const prioritizedRooms = [
        ...baseNormalRooms.filter((r) =>
          baseFloor.encounters.every((e) => e.resolved || !isPointInRoom(e.pos, r)),
        ),
        ...baseNormalRooms.filter((r) =>
          baseFloor.encounters.some((e) => !e.resolved && isPointInRoom(e.pos, r)),
        ),
      ];
      let legacyFirstDist3: Point | undefined;
      for (const r of prioritizedRooms) {
        for (let y = r.y; y < r.y + r.height && legacyFirstDist3 === undefined; y++) {
          for (let x = r.x; x < r.x + r.width && legacyFirstDist3 === undefined; x++) {
            const p: Point = { x, y };
            if (
              isFreeRoomTileIgnoring(baseFloor, p, sanctuary.pos) &&
              minUnresolvedEncounterManhattan(baseFloor, p) >= 3
            ) {
              legacyFirstDist3 = p;
            }
          }
        }
      }
      expect(legacyFirstDist3, c.label).toBeDefined();
      if (legacyFirstDist3 !== undefined) {
        expect(isAdjacentToCorridorTile(baseFloor, legacyFirstDist3), c.label).toBe(true);
      }

      if (floor.width >= 24 && floor.height >= 18) {
        // Non-compact maps (seed 158397) evict resident wild encounters cleanly and place
        // the Sanctuary on a non-doorway normal room center with 0 residents and minDist >= 3.
        const sancRoom = floor.rooms.find((r) => isPointInRoom(sanctuary.pos, r));
        expect(sancRoom, c.label).toBeDefined();
        if (sancRoom !== undefined) {
          expect(sancRoom.kind, c.label).toBe('normal');
          const residents = floor.encounters.filter(
            (e) => !e.resolved && e.tier !== 'boss' && isPointInRoom(e.pos, sancRoom),
          );
          expect(residents.length, c.label).toBe(0);
          expect(sanctuary.pos, c.label).toEqual(sancRoom.center);
        }
      }

      expect(minUnresolvedEncounterManhattan(floor, sanctuary.pos), c.label).toBeGreaterThanOrEqual(3);
      expect(isAdjacentToCorridorTile(floor, sanctuary.pos), c.label).toBe(false);
    }
  });

  it('Defect #3 200-seed sweep: 0 occupied-room sanctuaries when encounter-free dist>=2 normal room exists, 0 avoidable doorway sanctuaries (in-room & cross-room), and optimal centerDist/encDist tile selection', () => {
    let checked = 0;
    let occupiedWhenFreeNormalCenterExists = 0;
    let occupiedWhenFreeNormalTileDist2Exists = 0;
    let avoidableDoorwayInSameRoom = 0;
    let avoidableDoorwayCrossRoom = 0;
    let subOptimalCenterDistInSameRoom = 0;
    let subOptimalEncDistTieBreakInSameRoom = 0;

    const suites = [
      (i: number) => ({ floorIndex: (i % 4) + 2, useFloorProfile: i % 2 === 1, includeSanctuary: true }),
      (i: number) => ({
        width: 18,
        height: 14,
        floorIndex: (i % 4) + 2,
        useFloorProfile: i % 2 === 1,
        includeSanctuary: true,
      }),
      (i: number) => ({
        targetRooms: 5,
        floorIndex: (i % 4) + 2,
        useFloorProfile: i % 2 === 1,
        includeSanctuary: true,
      }),
    ] as const;

    for (const makeOpts of suites) {
      for (let i = 0; i < 200; i++) {
        const seed = (i + 1) * 7919 + 17;
        const opts = makeOpts(i);
        const floor = generateDungeonFloor(createTestRng(seed), opts);
        expect(
          validateDungeonFloor(
            floor,
            opts.useFloorProfile ? { requireBossHall: true } : undefined,
          ).ok,
        ).toBe(true);

        const sanctuary = floor.sanctuaries?.[0];
        expect(sanctuary).toBeDefined();
        if (sanctuary === undefined) continue;
        checked++;

        const sRoom = floor.rooms.find((r) => isPointInRoom(sanctuary.pos, r));
        expect(sRoom).toBeDefined();
        if (sRoom === undefined) continue;

        const sRoomOccupied = floor.encounters.some(
          (e) => !e.resolved && isPointInRoom(e.pos, sRoom),
        );
        if (sRoomOccupied) {
          const hasFreeNormalCenterDist2 = floor.rooms.some(
            (r) =>
              r.kind === 'normal' &&
              isFreeRoomTileIgnoring(floor, r.center, sanctuary.pos) &&
              floor.encounters.every((e) => e.resolved || !isPointInRoom(e.pos, r)) &&
              minUnresolvedEncounterManhattan(floor, r.center) >= 2,
          );
          if (hasFreeNormalCenterDist2) {
            occupiedWhenFreeNormalCenterExists++;
          }
          const hasFreeNormalTileDist2 = floor.rooms.some((r) => {
            if (r.kind !== 'normal') return false;
            if (!floor.encounters.every((e) => e.resolved || !isPointInRoom(e.pos, r))) {
              return false;
            }
            for (let y = r.y; y < r.y + r.height; y++) {
              for (let x = r.x; x < r.x + r.width; x++) {
                const p: Point = { x, y };
                if (
                  isFreeRoomTileIgnoring(floor, p, sanctuary.pos) &&
                  minUnresolvedEncounterManhattan(floor, p) >= 2
                ) {
                  return true;
                }
              }
            }
            return false;
          });
          if (hasFreeNormalTileDist2) {
            occupiedWhenFreeNormalTileDist2Exists++;
          }
        }

        const sancMinDist = minUnresolvedEncounterManhattan(floor, sanctuary.pos);
        const tierMinDist = sancMinDist >= 3 ? 3 : sancMinDist >= 2 ? 2 : 0;
        const sancIsDoorway = isAdjacentToCorridorTile(floor, sanctuary.pos);
        const sancCenterDist = manhattanDist(sanctuary.pos, sRoom.center);

        let hasInteriorSameTier = false;
        let hasCloserInteriorSameTier = false;
        let hasEqualCenterFartherEncSameTier = false;
        for (let y = sRoom.y; y < sRoom.y + sRoom.height; y++) {
          for (let x = sRoom.x; x < sRoom.x + sRoom.width; x++) {
            const p: Point = { x, y };
            if (!isFreeRoomTileIgnoring(floor, p, sanctuary.pos)) continue;
            const pEncDist = minUnresolvedEncounterManhattan(floor, p);
            if (pEncDist < tierMinDist) continue;
            const pDoorway = isAdjacentToCorridorTile(floor, p);
            const pCenterDist = manhattanDist(p, sRoom.center);
            if (!pDoorway) {
              hasInteriorSameTier = true;
              if (pCenterDist < sancCenterDist) {
                hasCloserInteriorSameTier = true;
              } else if (pCenterDist === sancCenterDist && pEncDist > sancMinDist) {
                hasEqualCenterFartherEncSameTier = true;
              }
            }
          }
        }
        if (sancIsDoorway && hasInteriorSameTier) {
          avoidableDoorwayInSameRoom++;
        }
        if (!sancIsDoorway && hasCloserInteriorSameTier) {
          subOptimalCenterDistInSameRoom++;
        }
        if (!sancIsDoorway && hasEqualCenterFartherEncSameTier) {
          subOptimalEncDistTieBreakInSameRoom++;
        }

        // Cross-room doorway check within the same (encounterFree, tierMinDist) group
        if (sancIsDoorway && sRoom.kind === 'normal') {
          let crossRoomInteriorExists = false;
          for (const r of floor.rooms) {
            if (r.kind !== 'normal') continue;
            const rOccupied = floor.encounters.some((e) => !e.resolved && isPointInRoom(e.pos, r));
            if (rOccupied !== sRoomOccupied) continue;
            for (let y = r.y; y < r.y + r.height && !crossRoomInteriorExists; y++) {
              for (let x = r.x; x < r.x + r.width && !crossRoomInteriorExists; x++) {
                const p: Point = { x, y };
                if (
                  isFreeRoomTileIgnoring(floor, p, sanctuary.pos) &&
                  minUnresolvedEncounterManhattan(floor, p) >= tierMinDist &&
                  !isAdjacentToCorridorTile(floor, p)
                ) {
                  crossRoomInteriorExists = true;
                }
              }
            }
          }
          if (crossRoomInteriorExists) {
            avoidableDoorwayCrossRoom++;
          }
        }
      }
    }

    expect(checked).toBe(600);
    expect({
      occupiedWhenFreeNormalCenterExists,
      occupiedWhenFreeNormalTileDist2Exists,
      avoidableDoorwayInSameRoom,
      avoidableDoorwayCrossRoom,
      subOptimalCenterDistInSameRoom,
      subOptimalEncDistTieBreakInSameRoom,
    }).toEqual({
      occupiedWhenFreeNormalCenterExists: 0,
      occupiedWhenFreeNormalTileDist2Exists: 0,
      avoidableDoorwayInSameRoom: 0,
      avoidableDoorwayCrossRoom: 0,
      subOptimalCenterDistInSameRoom: 0,
      subOptimalEncDistTieBreakInSameRoom: 0,
    });
  });
});
