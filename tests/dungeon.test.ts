import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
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
    expect(f3.floor.encounters[0]!.pos).toEqual({ x: 3, y: 1 });
    expect(f3.floor.encounters[1]!.pos).toEqual({ x: 2, y: 1 });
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
