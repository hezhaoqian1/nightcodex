import { describe, expect, it } from 'vitest';

import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import { generateDungeonFloor } from '../src/sim/dungeon/generator';
import {
  advancePatrolLanterns,
  applyPatrolLanternVisibility,
  createPatrolLanterns,
  getPatrolLanternPosition,
} from '../src/sim/dungeon/themes';
import type {
  DungeonFloor,
  Point,
  Room,
  RoomKind,
  SecretRoomNode,
  TileKind,
} from '../src/sim/dungeon/types';
import { createRngCursor, createRngState } from '../src/sim/rng';

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    const child = (value as Record<string, unknown>)[key];
    if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
      deepFreeze(child);
    }
  }
  return value;
}

function pointKey(pt: Point): string {
  return `${pt.x},${pt.y}`;
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function buildSynthetic3FFloor(opts: {
  readonly width: number;
  readonly height: number;
  readonly walkableTiles: readonly Point[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly secretRooms?: readonly SecretRoomNode[];
  readonly visionRadius?: number;
}): DungeonFloor {
  const total = opts.width * opts.height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  for (const pt of opts.walkableTiles) {
    tiles[pt.y * opts.width + pt.x] = 'floor';
  }
  const baseFloor: DungeonFloor = {
    width: opts.width,
    height: opts.height,
    floorIndex: 3,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: [],
    playerPos: opts.playerPos,
    stairsPos: opts.stairsPos,
    encounters: [],
    shrines: [],
    ...(opts.secretRooms !== undefined ? { secretRooms: opts.secretRooms } : {}),
    visionRadius: opts.visionRadius ?? 2,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  };
  return updateFloorVisibility(baseFloor);
}

function collectUnrevealedSecretKeys(floor: DungeonFloor): Set<string> {
  const keys = new Set<string>();
  if (!Array.isArray(floor.secretRooms)) {
    return keys;
  }
  for (const sr of floor.secretRooms) {
    if (sr.revealed) {
      continue;
    }
    keys.add(pointKey(sr.pos));
    for (const ct of sr.chamberTiles) {
      keys.add(pointKey(ct));
    }
  }
  return keys;
}

function countVisible(mask: readonly boolean[]): number {
  let count = 0;
  for (const flag of mask) {
    if (flag) {
      count += 1;
    }
  }
  return count;
}

describe('[WORLD-AUD-5.4] 3F Patrol Lantern fallback excludes unrevealed secret chambers', () => {
  it('routes patrol_lantern_1 into the smaller playable pocket (<=5 tiles) instead of a larger 2x3 unrevealed secret chamber and illuminates playable tiles', () => {
    // 15x9 floor with rooms: []:
    // - Isolated 1-tile playerPos at (1, 1) -> forces largest-component scan in findFallbackWalkableRoute
    // - Small playable pocket of 4 tiles (<= 5): (4,1), (5,1), (6,1), (7,1)
    // - Larger unrevealed secret chamber of 2x3 = 6 tiles: (10..12, 4..5)
    const playablePocket: readonly Point[] = [
      { x: 4, y: 1 },
      { x: 5, y: 1 },
      { x: 6, y: 1 },
      { x: 7, y: 1 },
    ];
    const secretChamber: readonly Point[] = [
      { x: 10, y: 4 },
      { x: 11, y: 4 },
      { x: 12, y: 4 },
      { x: 10, y: 5 },
      { x: 11, y: 5 },
      { x: 12, y: 5 },
    ];
    const secretRoom: SecretRoomNode = {
      id: 'secret_aud54_larger',
      crackedWallPos: { x: 9, y: 4 },
      pos: { x: 12, y: 5 },
      chamberTiles: secretChamber,
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    const floor = deepFreeze(
      buildSynthetic3FFloor({
        width: 15,
        height: 9,
        walkableTiles: [{ x: 1, y: 1 }, ...playablePocket, ...secretChamber],
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 7, y: 1 },
        secretRooms: [secretRoom],
        visionRadius: 2,
      }),
    );

    const playableKeys = new Set(playablePocket.map(pointKey));
    const secretKeys = new Set(secretChamber.map(pointKey));

    const lanterns = createPatrolLanterns(floor);
    expect(lanterns.length).toBe(1);
    const l1 = lanterns[0];
    expect(l1).toBeDefined();
    if (l1 === undefined) {
      return;
    }
    expect(l1.id).toBe('patrol_lantern_1');
    expect(l1.route.length).toBeGreaterThanOrEqual(2);

    // Every waypoint must stay strictly inside the playable pocket, never in secretChamber.
    for (let i = 0; i < l1.route.length; i += 1) {
      const pt = l1.route[i];
      const nextPt = l1.route[(i + 1) % l1.route.length];
      expect(pt).toBeDefined();
      expect(nextPt).toBeDefined();
      if (pt !== undefined && nextPt !== undefined) {
        expect(secretKeys.has(pointKey(pt))).toBe(false);
        expect(playableKeys.has(pointKey(pt))).toBe(true);
        expect(manhattan(pt, nextPt)).toBe(1);
      }
    }

    // applyPatrolLanternVisibility must illuminate playable pocket tiles beyond baseline player FOV,
    // while keeping all unrevealed secret chamber tiles dark.
    const baseVisibleCount = countVisible(floor.visible);
    const litFloor = applyPatrolLanternVisibility(floor, lanterns);
    expect(countVisible(litFloor.visible)).toBeGreaterThan(baseVisibleCount);

    const l1Pos = getPatrolLanternPosition(l1);
    expect(l1Pos).not.toBeNull();
    if (l1Pos !== null) {
      const l1Idx = l1Pos.y * floor.width + l1Pos.x;
      expect(litFloor.visible[l1Idx]).toBe(true);
      expect(litFloor.explored[l1Idx]).toBe(true);
    }

    let litPlayableCount = 0;
    for (const pt of playablePocket) {
      const idx = pt.y * floor.width + pt.x;
      if (litFloor.visible[idx] === true) {
        litPlayableCount += 1;
      }
    }
    expect(litPlayableCount).toBeGreaterThan(0);

    for (const pt of secretChamber) {
      const idx = pt.y * floor.width + pt.x;
      expect(litFloor.visible[idx]).toBe(false);
      expect(litFloor.explored[idx]).toBe(false);
    }
  });

  it('returns [] cleanly when only unrevealed secret chamber tiles form a >=2-tile walkable component', () => {
    const secretChamber: readonly Point[] = [
      { x: 5, y: 3 },
      { x: 6, y: 3 },
      { x: 7, y: 3 },
      { x: 5, y: 4 },
      { x: 6, y: 4 },
      { x: 7, y: 4 },
    ];
    const secretRoom: SecretRoomNode = {
      id: 'secret_aud54_only_walkable',
      crackedWallPos: { x: 4, y: 3 },
      pos: { x: 7, y: 4 },
      chamberTiles: secretChamber,
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };

    // Case A: isolated 1-tile playerPos + 6-tile unrevealed secret chamber, 0 playable >=2 components.
    const floorIsolatedPlayer = deepFreeze(
      buildSynthetic3FFloor({
        width: 11,
        height: 8,
        walkableTiles: [{ x: 1, y: 1 }, ...secretChamber],
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 1, y: 1 },
        secretRooms: [secretRoom],
      }),
    );
    expect(createPatrolLanterns(floorIsolatedPlayer)).toEqual([]);

    // Case B: playerPos itself sits on an unrevealed secret chamber tile, no other playable tiles.
    const floorPlayerInSecret = deepFreeze(
      buildSynthetic3FFloor({
        width: 11,
        height: 8,
        walkableTiles: [...secretChamber],
        playerPos: { x: 5, y: 3 },
        stairsPos: { x: 7, y: 4 },
        secretRooms: [secretRoom],
      }),
    );
    expect(createPatrolLanterns(floorPlayerInSecret)).toEqual([]);
  });

  it('treats revealed secret room chamber tiles (revealed: true) as eligible normally', () => {
    const playablePocket: readonly Point[] = [
      { x: 4, y: 1 },
      { x: 5, y: 1 },
      { x: 6, y: 1 },
      { x: 7, y: 1 },
    ];
    const revealedChamber: readonly Point[] = [
      { x: 10, y: 4 },
      { x: 11, y: 4 },
      { x: 12, y: 4 },
      { x: 10, y: 5 },
      { x: 11, y: 5 },
      { x: 12, y: 5 },
    ];
    const revealedSecretRoom: SecretRoomNode = {
      id: 'secret_aud54_revealed',
      crackedWallPos: { x: 9, y: 4 },
      pos: { x: 12, y: 5 },
      chamberTiles: revealedChamber,
      kind: 'relic_cache',
      revealed: true,
      claimed: false,
    };

    // With revealed: true, the 6-tile chamber beats the 4-tile pocket in the largest-component scan.
    const floorWithPocket = deepFreeze(
      buildSynthetic3FFloor({
        width: 15,
        height: 9,
        walkableTiles: [{ x: 1, y: 1 }, ...playablePocket, ...revealedChamber],
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 7, y: 1 },
        secretRooms: [revealedSecretRoom],
        visionRadius: 2,
      }),
    );

    const chamberKeys = new Set(revealedChamber.map(pointKey));
    const lanterns = createPatrolLanterns(floorWithPocket);
    expect(lanterns.length).toBe(1);
    const l1 = lanterns[0];
    expect(l1).toBeDefined();
    if (l1 !== undefined) {
      expect(l1.route.length).toBeGreaterThanOrEqual(2);
      for (const pt of l1.route) {
        expect(chamberKeys.has(pointKey(pt))).toBe(true);
      }
      const lit = applyPatrolLanternVisibility(floorWithPocket, lanterns);
      const pos = getPatrolLanternPosition(l1);
      expect(pos).not.toBeNull();
      if (pos !== null) {
        const idx = pos.y * floorWithPocket.width + pos.x;
        expect(lit.visible[idx]).toBe(true);
        expect(lit.explored[idx]).toBe(true);
      }
    }

    // Also when ONLY the revealed secret chamber has >= 2 walkable tiles, a lantern spawns there normally.
    const floorOnlyRevealed = deepFreeze(
      buildSynthetic3FFloor({
        width: 15,
        height: 9,
        walkableTiles: [{ x: 1, y: 1 }, ...revealedChamber],
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 1, y: 1 },
        secretRooms: [revealedSecretRoom],
      }),
    );
    const onlyRevealedLanterns = createPatrolLanterns(floorOnlyRevealed);
    expect(onlyRevealedLanterns.length).toBe(1);
    const onlyL1 = onlyRevealedLanterns[0];
    expect(onlyL1).toBeDefined();
    if (onlyL1 !== undefined) {
      for (const pt of onlyL1.route) {
        expect(chamberKeys.has(pointKey(pt))).toBe(true);
      }
    }
  });

  it('prevents BFS and playerPos seeding from bleeding into an unrevealed secret chamber even with no wall barrier', () => {
    // Sub-case A: playable corridor (2,3)-(3,3)-(4,3) directly touching an unsealed unrevealed
    // secret chamber (5..7, 3..4) with NO wall barrier between (4,3) and (5,3).
    const playableCorridor: readonly Point[] = [
      { x: 2, y: 3 },
      { x: 3, y: 3 },
      { x: 4, y: 3 },
    ];
    const unsealedSecret: readonly Point[] = [
      { x: 5, y: 3 },
      { x: 6, y: 3 },
      { x: 7, y: 3 },
      { x: 5, y: 4 },
      { x: 6, y: 4 },
      { x: 7, y: 4 },
    ];
    const floorNoBarrier = deepFreeze(
      buildSynthetic3FFloor({
        width: 10,
        height: 8,
        walkableTiles: [...playableCorridor, ...unsealedSecret],
        playerPos: { x: 2, y: 3 },
        stairsPos: { x: 4, y: 3 },
        secretRooms: [
          {
            id: 'secret_aud54_unsealed_adj',
            crackedWallPos: { x: 4, y: 4 },
            pos: { x: 7, y: 4 },
            chamberTiles: unsealedSecret,
            kind: 'shrine_alcove',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );

    const playableCorridorKeys = new Set(playableCorridor.map(pointKey));
    const unsealedSecretKeys = new Set(unsealedSecret.map(pointKey));
    const lanternsA = createPatrolLanterns(floorNoBarrier);
    expect(lanternsA.length).toBe(1);
    const lA = lanternsA[0];
    expect(lA).toBeDefined();
    if (lA !== undefined) {
      expect(lA.route.length).toBeGreaterThanOrEqual(2);
      for (const pt of lA.route) {
        expect(unsealedSecretKeys.has(pointKey(pt))).toBe(false);
        expect(playableCorridorKeys.has(pointKey(pt))).toBe(true);
      }
    }

    // Sub-case B: playerPos (2,3)'s ONLY cardinal neighbor is unrevealed secret tile (3,3),
    // with a separate valid playable pocket at (2..4, 6).
    // playerPos must NOT be seeded into the secret chamber; fallback must select (2..4, 6).
    const adjacentSecret: readonly Point[] = [
      { x: 3, y: 3 },
      { x: 4, y: 3 },
      { x: 5, y: 3 },
      { x: 6, y: 3 },
    ];
    const separatePlayablePocket: readonly Point[] = [
      { x: 2, y: 6 },
      { x: 3, y: 6 },
      { x: 4, y: 6 },
    ];
    const floorSoleSecretNeighbor = deepFreeze(
      buildSynthetic3FFloor({
        width: 10,
        height: 9,
        walkableTiles: [{ x: 2, y: 3 }, ...adjacentSecret, ...separatePlayablePocket],
        playerPos: { x: 2, y: 3 },
        stairsPos: { x: 4, y: 6 },
        secretRooms: [
          {
            id: 'secret_aud54_sole_neighbor',
            crackedWallPos: { x: 2, y: 2 },
            pos: { x: 6, y: 3 },
            chamberTiles: adjacentSecret,
            kind: 'relic_cache',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );

    const separateKeys = new Set(separatePlayablePocket.map(pointKey));
    const adjSecretKeys = new Set(adjacentSecret.map(pointKey));
    const lanternsB = createPatrolLanterns(floorSoleSecretNeighbor);
    expect(lanternsB.length).toBe(1);
    const lB = lanternsB[0];
    expect(lB).toBeDefined();
    if (lB !== undefined) {
      expect(lB.route.length).toBeGreaterThanOrEqual(2);
      for (const pt of lB.route) {
        expect(adjSecretKeys.has(pointKey(pt))).toBe(false);
        expect(separateKeys.has(pointKey(pt))).toBe(true);
      }
    }

    // Sub-case C: playerPos (2,3)'s ONLY cardinal neighbor is unrevealed secret tile (3,3)
    // and NO other playable >= 2-tile pocket exists -> must return [].
    const floorSoleSecretNeighborEmpty = deepFreeze(
      buildSynthetic3FFloor({
        width: 10,
        height: 8,
        walkableTiles: [{ x: 2, y: 3 }, ...adjacentSecret],
        playerPos: { x: 2, y: 3 },
        stairsPos: { x: 2, y: 3 },
        secretRooms: [
          {
            id: 'secret_aud54_sole_neighbor_none',
            crackedWallPos: { x: 2, y: 2 },
            pos: { x: 6, y: 3 },
            chamberTiles: adjacentSecret,
            kind: 'relic_cache',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );
    expect(createPatrolLanterns(floorSoleSecretNeighborEmpty)).toEqual([]);

    // Sub-case D: playerPos itself sits on an unrevealed secret tile while a separate playable
    // pocket exists at (2..4, 6) -> must reject playerPos and select (2..4, 6).
    const floorPlayerOnSecretWithPocket = deepFreeze(
      buildSynthetic3FFloor({
        width: 10,
        height: 9,
        walkableTiles: [...adjacentSecret, ...separatePlayablePocket],
        playerPos: { x: 3, y: 3 },
        stairsPos: { x: 4, y: 6 },
        secretRooms: [
          {
            id: 'secret_aud54_player_on_secret',
            crackedWallPos: { x: 2, y: 3 },
            pos: { x: 6, y: 3 },
            chamberTiles: adjacentSecret,
            kind: 'lore_vault',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );
    const lanternsD = createPatrolLanterns(floorPlayerOnSecretWithPocket);
    expect(lanternsD.length).toBe(1);
    const lD = lanternsD[0];
    expect(lD).toBeDefined();
    if (lD !== undefined) {
      expect(lD.route.length).toBeGreaterThanOrEqual(2);
      for (const pt of lD.route) {
        expect(adjSecretKeys.has(pointKey(pt))).toBe(false);
        expect(separateKeys.has(pointKey(pt))).toBe(true);
      }
    }
  });

  it('keeps 0 patrol lantern tiles inside unrevealed secret chambers across a real generated 3F sweep (normal + fallback mode) with full determinism', () => {
    const dims: readonly (readonly [number, number])[] = [
      [44, 28],
      [28, 20],
      [18, 14],
    ];
    let floorsChecked = 0;
    let floorsWithUnrevealedSecret = 0;

    for (const [width, height] of dims) {
      for (let s = 1; s <= 20; s += 1) {
        const seed = s * 7919 + width * 31 + height * 17 + 3;
        const floor = deepFreeze(
          generateDungeonFloor(createRngCursor(createRngState(seed)), {
            width,
            height,
            floorIndex: 3,
            useFloorProfile: true,
            includeSanctuary: true,
            includeVault: true,
            includeAltar: true,
            includeEliteTrial: true,
            includeTraps: true,
            includeSecretRoom: true,
          }),
        );
        floorsChecked += 1;

        const unrevealedKeys = collectUnrevealedSecretKeys(floor);
        if (unrevealedKeys.size > 0) {
          floorsWithUnrevealedSecret += 1;
        }

        // 1. Standard 3F patrol lanterns + determinism check
        const lanterns1 = createPatrolLanterns(floor);
        const lanterns2 = createPatrolLanterns(floor);
        expect(lanterns2).toEqual(lanterns1);
        expect(lanterns1.length).toBeGreaterThanOrEqual(1);

        for (const lantern of lanterns1) {
          expect(lantern.route.length).toBeGreaterThanOrEqual(2);
          for (let i = 0; i < lantern.route.length; i += 1) {
            const pt = lantern.route[i];
            const nextPt = lantern.route[(i + 1) % lantern.route.length];
            expect(pt).toBeDefined();
            expect(nextPt).toBeDefined();
            if (pt !== undefined && nextPt !== undefined) {
              expect(floor.tiles[pt.y * floor.width + pt.x]).not.toBe('wall');
              expect(
                unrevealedKeys.has(pointKey(pt)),
                `3F ${width}x${height} seed=${seed} normal lantern route leaked into unrevealed secret at (${pt.x},${pt.y})`,
              ).toBe(false);
              expect(manhattan(pt, nextPt)).toBe(1);
            }
          }
        }

        // Verify unrevealed secret chambers stay dark across lantern movement turns
        let movingLanterns = lanterns1;
        const sampleTurns = Math.min(8, lanterns1[0]?.route.length ?? 0);
        for (let step = 0; step < sampleTurns; step += 1) {
          const lit = applyPatrolLanternVisibility(floor, movingLanterns);
          for (const key of unrevealedKeys) {
            const parts = key.split(',');
            const sx = Number(parts[0]);
            const sy = Number(parts[1]);
            const sIdx = sy * floor.width + sx;
            expect(lit.visible[sIdx]).toBe(false);
            expect(lit.explored[sIdx]).toBe(false);
          }
          movingLanterns = advancePatrolLanterns(movingLanterns, 1);
        }

        // 2. Forced fallback mode on real generated 3F floor (rooms: [] + secretRooms preserved)
        const fallbackFloor = deepFreeze({
          ...floor,
          rooms: [],
        });
        const fbLanterns1 = createPatrolLanterns(fallbackFloor);
        const fbLanterns2 = createPatrolLanterns(fallbackFloor);
        expect(fbLanterns2).toEqual(fbLanterns1);
        expect(fbLanterns1.length).toBe(1);
        const fbL1 = fbLanterns1[0];
        expect(fbL1).toBeDefined();
        if (fbL1 !== undefined) {
          for (const pt of fbL1.route) {
            expect(fallbackFloor.tiles[pt.y * fallbackFloor.width + pt.x]).not.toBe('wall');
            expect(
              unrevealedKeys.has(pointKey(pt)),
              `3F ${width}x${height} seed=${seed} fallback lantern route leaked into unrevealed secret at (${pt.x},${pt.y})`,
            ).toBe(false);
          }
        }
      }
    }

    expect(floorsChecked).toBe(60);
    expect(floorsWithUnrevealedSecret).toBeGreaterThan(0);
  });
});

function makeRoom(
  id: number,
  x: number,
  y: number,
  width: number,
  height: number,
  kind: RoomKind = 'normal',
  center?: Point,
): Room {
  return {
    id,
    x,
    y,
    width,
    height,
    center: center ?? {
      x: x + Math.floor(width / 2),
      y: y + Math.floor(height / 2),
    },
    kind,
  };
}

function linePoints(x1: number, y1: number, x2: number, y2: number): Point[] {
  const pts: Point[] = [];
  let x = x1;
  let y = y1;
  pts.push({ x, y });
  while (x !== x2 || y !== y2) {
    if (x !== x2) {
      x += x < x2 ? 1 : -1;
    } else if (y !== y2) {
      y += y < y2 ? 1 : -1;
    }
    pts.push({ x, y });
  }
  return pts;
}

function rectPoints(x: number, y: number, w: number, h: number): Point[] {
  const pts: Point[] = [];
  for (let py = y; py < y + h; py += 1) {
    for (let px = x; px < x + w; px += 1) {
      pts.push({ x: px, y: py });
    }
  }
  return pts;
}

function buildSynthetic3FRoomFloor(opts: {
  readonly width: number;
  readonly height: number;
  readonly rooms: readonly Room[];
  readonly corridorTiles?: readonly Point[];
  readonly extraFloorTiles?: readonly Point[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly isBossFloor?: boolean;
  readonly secretRooms?: readonly SecretRoomNode[];
  readonly visionRadius?: number;
}): DungeonFloor {
  const total = opts.width * opts.height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  for (const room of opts.rooms) {
    for (let y = room.y; y < room.y + room.height; y += 1) {
      for (let x = room.x; x < room.x + room.width; x += 1) {
        tiles[y * opts.width + x] = 'floor';
      }
    }
  }
  if (opts.corridorTiles !== undefined) {
    for (const pt of opts.corridorTiles) {
      tiles[pt.y * opts.width + pt.x] = 'corridor';
    }
  }
  if (opts.extraFloorTiles !== undefined) {
    for (const pt of opts.extraFloorTiles) {
      tiles[pt.y * opts.width + pt.x] = 'floor';
    }
  }
  const baseFloor: DungeonFloor = {
    width: opts.width,
    height: opts.height,
    floorIndex: 3,
    isBossFloor: opts.isBossFloor ?? false,
    stairsUnlocked: true,
    tiles,
    rooms: opts.rooms,
    playerPos: opts.playerPos,
    stairsPos: opts.stairsPos,
    encounters: [],
    shrines: [],
    ...(opts.secretRooms !== undefined ? { secretRooms: opts.secretRooms } : {}),
    visionRadius: opts.visionRadius ?? 2,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  };
  return updateFloorVisibility(baseFloor);
}

function assertLanternRoutesValidAndSecretFree(
  floor: DungeonFloor,
  lanterns: ReturnType<typeof createPatrolLanterns>,
  label: string,
): void {
  const unrevealedKeys = collectUnrevealedSecretKeys(floor);
  for (const lantern of lanterns) {
    expect(lantern.route.length, `${label} ${lantern.id} route length`).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < lantern.route.length; i += 1) {
      const pt = lantern.route[i];
      const nextPt = lantern.route[(i + 1) % lantern.route.length];
      expect(pt).toBeDefined();
      expect(nextPt).toBeDefined();
      if (pt !== undefined && nextPt !== undefined) {
        expect(floor.tiles[pt.y * floor.width + pt.x]).not.toBe('wall');
        expect(
          unrevealedKeys.has(pointKey(pt)),
          `${label} ${lantern.id} leaked into unrevealed secret tile (${pt.x},${pt.y})`,
        ).toBe(false);
        expect(manhattan(pt, nextPt)).toBe(1);
      }
    }
  }
  // Ensure unrevealed secret tiles remain strictly invisible and gain zero new exploration
  const lit = applyPatrolLanternVisibility(floor, lanterns);
  for (const key of unrevealedKeys) {
    const parts = key.split(',');
    const sx = Number(parts[0]);
    const sy = Number(parts[1]);
    const idx = sy * floor.width + sx;
    expect(lit.visible[idx], `${label} secret tile (${sx},${sy}) became visible`).toBe(false);
    expect(
      lit.explored[idx],
      `${label} secret tile (${sx},${sy}) gained new exploration from patrol lantern`,
    ).toBe(floor.explored[idx]);
  }
}

describe('[WORLD-AUD-5.4 R2] 3F Patrol Lantern rooms.length >= 2 paths exclude unrevealed secret chambers', () => {
  it('(a) rejects playerPos inside or sole-neighbor-adjacent to an unrevealed secret chamber so >= 2 playable rooms are routed instead', () => {
    const roomA = makeRoom(1, 2, 2, 3, 3, 'normal');
    const roomB = makeRoom(2, 10, 2, 3, 3, 'normal');
    const playableCorridor = linePoints(5, 3, 9, 3);
    const secretChamber = rectPoints(2, 8, 4, 2); // (2..5, 8..9)
    const secretRoom: SecretRoomNode = {
      id: 'secret_r2_a',
      crackedWallPos: { x: 2, y: 7 },
      pos: { x: 5, y: 9 },
      chamberTiles: secretChamber,
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    // Sub-case A1: playerPos sits inside the unrevealed secret chamber while Room A & Room B exist.
    const floorPlayerInside = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 16,
        height: 12,
        rooms: [roomA, roomB],
        corridorTiles: playableCorridor,
        extraFloorTiles: secretChamber,
        playerPos: { x: 3, y: 8 },
        stairsPos: { x: 11, y: 3 },
        secretRooms: [secretRoom],
      }),
    );
    const lanternsInside = createPatrolLanterns(floorPlayerInside);
    expect(lanternsInside.length).toBe(1);
    assertLanternRoutesValidAndSecretFree(floorPlayerInside, lanternsInside, 'case A1 player-in-secret');
    const lInside = lanternsInside[0];
    expect(lInside).toBeDefined();
    if (lInside !== undefined) {
      const keys = new Set(lInside.route.map(pointKey));
      expect(keys.has(pointKey(roomA.center))).toBe(true);
      expect(keys.has(pointKey(roomB.center))).toBe(true);
    }

    // Sub-case A2: playerPos is a non-secret walkable tile whose SOLE walkable cardinal neighbor
    // is inside the unrevealed secret chamber.
    const floorSoleNeighbor = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 16,
        height: 12,
        rooms: [roomA, roomB],
        corridorTiles: playableCorridor,
        extraFloorTiles: [{ x: 1, y: 8 }, ...secretChamber],
        playerPos: { x: 1, y: 8 },
        stairsPos: { x: 11, y: 3 },
        secretRooms: [secretRoom],
      }),
    );
    const lanternsSole = createPatrolLanterns(floorSoleNeighbor);
    expect(lanternsSole.length).toBe(1);
    assertLanternRoutesValidAndSecretFree(floorSoleNeighbor, lanternsSole, 'case A2 sole-secret-neighbor');
    const lSole = lanternsSole[0];
    expect(lSole).toBeDefined();
    if (lSole !== undefined) {
      const keys = new Set(lSole.route.map(pointKey));
      expect(keys.has(pointKey(roomA.center))).toBe(true);
      expect(keys.has(pointKey(roomB.center))).toBe(true);
    }
  });

  it('(b1) selectLongestConnectedAnchorPair without Boss/Spawn avoidance routes around an unsealed unrevealed secret chamber shortcut (Lantern 1 + Lantern 2)', () => {
    // 4 normal rooms (NO spawn/boss rooms -> !hasAvoidedBossAndSpawn):
    // - Room 1 (2..4, 2..4) and Room 2 (10..12, 2..4) connected by:
    //   * Short unsealed unrevealed secret bridge: (5..9, 3) [8 steps between centers]
    //   * Longer playable corridor detour around south: (3,5..8) -> (3..11,8) -> (11,5..8) [18 steps]
    // - Room 3 (2..4, 11..13) and Room 4 (10..12, 11..13) connected to Room 1/2 by a vertical corridor
    //   and connected to EACH OTHER by:
    //   * Short unsealed unrevealed secret bridge: (5..9, 12) [8 steps]
    //   * Longer playable corridor detour around south: (3,14..16) -> (3..11,16) -> (11,14..16) [16 steps]
    const room1 = makeRoom(1, 2, 2, 3, 3, 'normal');
    const room2 = makeRoom(2, 10, 2, 3, 3, 'normal');
    const room3 = makeRoom(3, 2, 11, 3, 3, 'normal');
    const room4 = makeRoom(4, 10, 11, 3, 3, 'normal');

    const secretBridgeTop = linePoints(5, 3, 9, 3);
    const secretBridgeBot = linePoints(5, 12, 9, 12);

    const playableCorridors: Point[] = [
      // Top playable detour between Room 1 and Room 2
      ...linePoints(3, 5, 3, 8),
      ...linePoints(3, 8, 11, 8),
      ...linePoints(11, 8, 11, 5),
      // Connect upper wing to lower wing so playerPos reaches all 4 rooms
      ...linePoints(3, 8, 3, 10),
      // Bottom playable detour between Room 3 and Room 4
      ...linePoints(3, 14, 3, 16),
      ...linePoints(3, 16, 11, 16),
      ...linePoints(11, 16, 11, 14),
    ];

    const floor = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 16,
        height: 19,
        rooms: [room1, room2, room3, room4],
        corridorTiles: playableCorridors,
        extraFloorTiles: [...secretBridgeTop, ...secretBridgeBot],
        playerPos: { x: 3, y: 3 },
        stairsPos: { x: 11, y: 3 },
        secretRooms: [
          {
            id: 'secret_r2_b1_top',
            crackedWallPos: { x: 7, y: 2 },
            pos: { x: 7, y: 3 },
            chamberTiles: secretBridgeTop,
            kind: 'relic_cache',
            revealed: false,
            claimed: false,
          },
          {
            id: 'secret_r2_b1_bot',
            crackedWallPos: { x: 7, y: 11 },
            pos: { x: 7, y: 12 },
            chamberTiles: secretBridgeBot,
            kind: 'lore_vault',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );

    const lanterns = createPatrolLanterns(floor);
    expect(lanterns.length).toBe(2);
    assertLanternRoutesValidAndSecretFree(floor, lanterns, 'case B1 no-boss-spawn L1+L2');
  });

  it('(b2) selectLongestConnectedAnchorPair with Boss/Spawn avoidance (light-safe AND avoidedBoth fallback) excludes unsealed unrevealed secret bridges', () => {
    // Sub-case B2a: avoidedLightAndRooms path (Spawn & Boss far from Rooms 2 & 3).
    const spawnRoomA = makeRoom(1, 1, 1, 3, 3, 'spawn');
    const bossRoomA = makeRoom(4, 19, 1, 3, 3, 'stairs');
    const room2A = makeRoom(2, 2, 9, 3, 3, 'normal');
    const room3A = makeRoom(3, 14, 9, 3, 3, 'normal');
    const secretBridgeA = linePoints(5, 10, 13, 10);
    const corridorsA: Point[] = [
      ...linePoints(2, 4, 2, 8),
      ...linePoints(20, 4, 20, 10),
      ...linePoints(17, 10, 20, 10),
      // Longer playable southern detour between Room 2 and Room 3
      ...linePoints(3, 12, 3, 14),
      ...linePoints(3, 14, 15, 14),
      ...linePoints(15, 14, 15, 12),
    ];
    const floorA = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 24,
        height: 17,
        rooms: [spawnRoomA, room2A, room3A, bossRoomA],
        corridorTiles: corridorsA,
        extraFloorTiles: secretBridgeA,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 20, y: 2 },
        isBossFloor: true,
        secretRooms: [
          {
            id: 'secret_r2_b2a',
            crackedWallPos: { x: 9, y: 9 },
            pos: { x: 9, y: 10 },
            chamberTiles: secretBridgeA,
            kind: 'relic_cache',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );
    const lanternsA = createPatrolLanterns(floorA);
    expect(lanternsA.length).toBe(1);
    assertLanternRoutesValidAndSecretFree(floorA, lanternsA, 'case B2a avoidedLightAndRooms');
    const lA = lanternsA[0];
    expect(lA).toBeDefined();
    if (lA !== undefined) {
      // Must route via southern playable detour (y=14), not secret bridge (y=10)
      expect(lA.route.some((pt) => pt.y === 14)).toBe(true);
    }
  });

  it('(b2b) selectLongestConnectedAnchorPair avoidedBoth fallback excludes unsealed unrevealed secret bridges', () => {
    // Spawn Room sits at (8..10, 7..9) with clear sightline to BOTH the short secret bridge (y=6)
    // AND the playable detour (y=11), forcing `avoidedLightAndRooms` -> null and exercising `avoidedBoth`.
    const spawnRoomB = makeRoom(1, 8, 7, 3, 3, 'spawn');
    const room2B = makeRoom(2, 2, 5, 3, 3, 'normal');
    const room3B = makeRoom(3, 14, 5, 3, 3, 'normal');
    const secretBridgeB = linePoints(5, 6, 13, 6);
    const corridorsB: Point[] = [
      // Connect Spawn to both north (secret bridge) & south (playable detour) so both illuminate Spawn
      { x: 9, y: 10 },
      // Longer playable detour south of Spawn: (3,8..11) -> (3..15,11) -> (15,8..11)
      ...linePoints(3, 8, 3, 11),
      ...linePoints(3, 11, 15, 11),
      ...linePoints(15, 11, 15, 8),
      // Connect Spawn west to playable detour at (9,10) -> (9,11)
      { x: 9, y: 11 },
    ];
    const floorB = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 19,
        height: 14,
        rooms: [spawnRoomB, room2B, room3B],
        corridorTiles: corridorsB,
        extraFloorTiles: secretBridgeB,
        playerPos: { x: 9, y: 8 },
        stairsPos: { x: 15, y: 6 },
        isBossFloor: false,
        secretRooms: [
          {
            id: 'secret_r2_b2b',
            crackedWallPos: { x: 9, y: 5 },
            pos: { x: 9, y: 6 },
            chamberTiles: secretBridgeB,
            kind: 'shrine_alcove',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );
    const lanternsB = createPatrolLanterns(floorB);
    expect(lanternsB.length).toBe(1);
    assertLanternRoutesValidAndSecretFree(floorB, lanternsB, 'case B2b avoidedBoth');
    const lB = lanternsB[0];
    expect(lB).toBeDefined();
    if (lB !== undefined) {
      expect(lB.route.some((pt) => pt.y === 11)).toBe(true);
    }
  });

  it('(b3) selectSingleComponentNonSpawnRoute excludes unsealed unrevealed secret chamber shortcuts while keeping Boss/Spawn adjacency pure', () => {
    // Spawn Room separates Room 2 and Room 3 so avoidedLightAndRooms and avoidedBoth both return null.
    // Room 3 has no branch >= 4 steps; Room 2 has a playable western corridor loop to Junction (3,8)
    // and a long southern playable tail (3,8..13), PLUS a short 3-tile unsealed secret shortcut
    // (3,5..7) straight down from Room 2 to Junction (3,8).
    const spawnRoom = makeRoom(1, 10, 2, 3, 3, 'spawn');
    const room2 = makeRoom(2, 2, 2, 3, 3, 'normal');
    const room3 = makeRoom(3, 14, 2, 3, 3, 'normal');

    const secretShortcut = linePoints(3, 5, 3, 7);
    const corridors: Point[] = [
      // Connect Room 2 <-> Spawn <-> Room 3 (Spawn is the sole bridge)
      ...linePoints(5, 3, 9, 3),
      { x: 13, y: 3 },
      // Longer playable western loop from Room 2 (2,3) -> (1,3..8) -> (2,8) -> (3,8)
      ...linePoints(1, 3, 1, 8),
      { x: 2, y: 8 },
      // Playable southern tail from Junction (3,8) down to (3,13)
      ...linePoints(3, 8, 3, 13),
    ];

    const floor = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 19,
        height: 16,
        rooms: [spawnRoom, room2, room3],
        corridorTiles: corridors,
        extraFloorTiles: secretShortcut,
        playerPos: { x: 11, y: 3 },
        stairsPos: { x: 15, y: 3 },
        secretRooms: [
          {
            id: 'secret_r2_b3_single_comp',
            crackedWallPos: { x: 4, y: 6 },
            pos: { x: 3, y: 6 },
            chamberTiles: secretShortcut,
            kind: 'relic_cache',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );

    const lanterns = createPatrolLanterns(floor);
    expect(lanterns.length).toBe(1);
    assertLanternRoutesValidAndSecretFree(floor, lanterns, 'case B3 singleComponent');
    const l1 = lanterns[0];
    expect(l1).toBeDefined();
    if (l1 !== undefined) {
      // Must route around the western playable loop (x=1) to reach the tail (3,13)
      expect(l1.route.some((pt) => pt.x === 1)).toBe(true);
      expect(l1.route.some((pt) => pt.x === 3 && pt.y === 13)).toBe(true);
    }
  });

  it('(b4) selectSpawnPenalizedAnchorPair excludes unsealed unrevealed secret chamber bypasses (both without and with Boss Hall)', () => {
    // Spawn Room (6..11, 4..6) is the sole bridge between small Room 2 (2..4, 4..6) and small Room 3 (13..15, 4..6).
    // Neither Room 2 nor Room 3 has a non-spawn component of diameter >= 4, so selectSingleComponentNonSpawnRoute
    // returns null and selectSpawnPenalizedAnchorPair runs.
    // An unsealed unrevealed secret chamber (6..11, 3) hugs the north wall of Spawn Room (6..11, 4):
    // without secret blocking, skirting through (6..11, 3) avoids 4 Spawn-penalty tiles (cost 17 each)!
    const spawnRoom = makeRoom(1, 6, 4, 6, 3, 'spawn');
    const room2 = makeRoom(2, 2, 4, 3, 3, 'normal');
    const room3 = makeRoom(3, 13, 4, 3, 3, 'normal');
    const secretBypass = linePoints(6, 3, 11, 3);
    const secretNode: SecretRoomNode = {
      id: 'secret_r2_b4_spawn_bypass',
      crackedWallPos: { x: 8, y: 2 },
      pos: { x: 9, y: 3 },
      chamberTiles: secretBypass,
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };

    // Sub-case B4a: !hasAvoidedBossOnly (isBossFloor: false)
    const floorNoBoss = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 18,
        height: 10,
        rooms: [spawnRoom, room2, room3],
        corridorTiles: [{ x: 5, y: 5 }, { x: 12, y: 5 }],
        extraFloorTiles: secretBypass,
        playerPos: { x: 8, y: 5 },
        stairsPos: { x: 14, y: 5 },
        isBossFloor: false,
        secretRooms: [secretNode],
      }),
    );
    const lanternsNoBoss = createPatrolLanterns(floorNoBoss);
    expect(lanternsNoBoss.length).toBe(1);
    assertLanternRoutesValidAndSecretFree(floorNoBoss, lanternsNoBoss, 'case B4a spawnPenalized no-boss');
    const lNoBoss = lanternsNoBoss[0];
    expect(lNoBoss).toBeDefined();
    if (lNoBoss !== undefined) {
      const keys = new Set(lNoBoss.route.map(pointKey));
      // Route connects Room 2 (2..4, 4..6) <-> Spawn Room (6..11, 4..6) <-> Room 3 (13..15, 4..6)
      expect(lNoBoss.route.some((pt) => pt.x >= 2 && pt.x <= 4 && pt.y >= 4 && pt.y <= 6)).toBe(true);
      expect(lNoBoss.route.some((pt) => pt.x >= 6 && pt.x <= 11 && pt.y >= 4 && pt.y <= 6)).toBe(true);
      expect(lNoBoss.route.some((pt) => pt.x >= 13 && pt.x <= 15 && pt.y >= 4 && pt.y <= 6)).toBe(true);
      expect(keys.has('8,5')).toBe(false); // still skirts around playerPos
    }
  });

  it('(b4b) selectSpawnPenalizedAnchorPair excludes unsealed unrevealed secret chamber bypasses WITH Boss Hall', () => {
    const spawnRoom = makeRoom(1, 6, 4, 6, 3, 'spawn');
    const room2 = makeRoom(2, 2, 4, 3, 3, 'normal');
    const room3 = makeRoom(3, 13, 4, 3, 3, 'normal');
    const secretBypass = linePoints(6, 3, 11, 3);
    const secretNode: SecretRoomNode = {
      id: 'secret_r2_b4_spawn_bypass_boss',
      crackedWallPos: { x: 8, y: 2 },
      pos: { x: 9, y: 3 },
      chamberTiles: secretBypass,
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };
    const bossRoom = makeRoom(4, 7, 9, 3, 3, 'stairs');
    const floorWithBoss = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 18,
        height: 14,
        rooms: [spawnRoom, room2, room3, bossRoom],
        corridorTiles: [
          { x: 5, y: 5 },
          { x: 12, y: 5 },
          { x: 8, y: 7 },
          { x: 8, y: 8 },
        ],
        extraFloorTiles: secretBypass,
        playerPos: { x: 8, y: 5 },
        stairsPos: { x: 8, y: 10 },
        isBossFloor: true,
        secretRooms: [secretNode],
      }),
    );
    const lanternsWithBoss = createPatrolLanterns(floorWithBoss);
    expect(lanternsWithBoss.length).toBe(1);
    assertLanternRoutesValidAndSecretFree(floorWithBoss, lanternsWithBoss, 'case B4b spawnPenalized with-boss');
    const lWithBoss = lanternsWithBoss[0];
    expect(lWithBoss).toBeDefined();
    if (lWithBoss !== undefined) {
      const keys = new Set(lWithBoss.route.map(pointKey));
      expect(lWithBoss.route.some((pt) => pt.x >= 2 && pt.x <= 4 && pt.y >= 4 && pt.y <= 6)).toBe(true);
      expect(lWithBoss.route.some((pt) => pt.x >= 6 && pt.x <= 11 && pt.y >= 4 && pt.y <= 6)).toBe(true);
      expect(lWithBoss.route.some((pt) => pt.x >= 13 && pt.x <= 15 && pt.y >= 4 && pt.y <= 6)).toBe(true);
      // Must avoid Boss Hall (7..9, 9..11) and skirt around playerPos (8,5)
      expect(lWithBoss.route.some((pt) => pt.x >= 7 && pt.x <= 9 && pt.y >= 9 && pt.y <= 11)).toBe(false);
      expect(keys.has('8,5')).toBe(false);
    }
  });

  it('(b5) selectSecondaryLanternRoute excludes unsealed unrevealed secret chamber shortcuts (both WITH and WITHOUT Boss/Spawn avoidance)', () => {
    // Sub-case B5a: WITH Boss/Spawn avoidance (6 rooms total: Spawn + Boss + 4 normal rooms).
    // - Lantern 1 patrols between Room 1 and Room 2 in the upper wing.
    // - Spawn Room separates the upper wing from Room 3 (left lower wing), and Boss Hall
    //   separates Room 4 (right lower wing) from Room 3, so selectWithRoomAvoidance for Lantern 2
    //   returns null and selectSecondaryLanternRoute runs with Room 3 & Room 4 in `outsideL1Comp`!
    // - Room 3 has a playable western corridor loop to Junction (3,19) + tail down to (3,24),
    //   PLUS a short unsealed unrevealed secret shortcut (3,16..18) straight down to Junction (3,19).
    const room1A = makeRoom(1, 2, 2, 3, 3, 'normal');
    const room2A = makeRoom(2, 14, 2, 3, 3, 'normal');
    const spawnA = makeRoom(3, 8, 8, 3, 3, 'spawn');
    const bossA = makeRoom(4, 14, 13, 3, 3, 'stairs');
    const room3A = makeRoom(5, 2, 13, 3, 3, 'normal');
    const room4A = makeRoom(6, 20, 13, 3, 3, 'normal');

    const secretShortcutA = linePoints(3, 16, 3, 18);
    const corridorsA: Point[] = [
      // Upper wing connecting Room 1 and Room 2 (far from Spawn/Boss)
      ...linePoints(5, 3, 13, 3),
      // Connect upper wing down into Spawn
      ...linePoints(9, 4, 9, 7),
      // Connect Spawn west to Room 3 (sole connection)
      ...linePoints(3, 9, 7, 9),
      ...linePoints(3, 10, 3, 12),
      // Connect Spawn east to Boss and Boss east to Room 4
      ...linePoints(11, 9, 15, 9),
      ...linePoints(15, 10, 15, 12),
      ...linePoints(17, 14, 19, 14),
      // Playable western loop + long tail off Room 3: (2,14) -> (1,14..19) -> (2,19) -> (3,19..24)
      ...linePoints(1, 14, 1, 19),
      { x: 2, y: 19 },
      ...linePoints(3, 19, 3, 24),
    ];

    const floorWithBossSpawn = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 25,
        height: 27,
        rooms: [room1A, room2A, spawnA, bossA, room3A, room4A],
        corridorTiles: corridorsA,
        extraFloorTiles: secretShortcutA,
        playerPos: { x: 9, y: 9 },
        stairsPos: { x: 15, y: 14 },
        isBossFloor: true,
        secretRooms: [
          {
            id: 'secret_r2_b5_with_bs',
            crackedWallPos: { x: 4, y: 17 },
            pos: { x: 3, y: 17 },
            chamberTiles: secretShortcutA,
            kind: 'relic_cache',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );

    const lanternsA = createPatrolLanterns(floorWithBossSpawn);
    expect(lanternsA.length).toBe(2);
    assertLanternRoutesValidAndSecretFree(floorWithBossSpawn, lanternsA, 'case B5a secondary with Boss/Spawn');
    const l2A = lanternsA[1];
    expect(l2A).toBeDefined();
    if (l2A !== undefined) {
      // Lantern 2 must route via western playable corridor (x=1) to tail end (3,24)
      expect(l2A.route.some((pt) => pt.x === 1)).toBe(true);
      expect(l2A.route.some((pt) => pt.x === 3 && pt.y === 24)).toBe(true);
    }
  });

  it('(b5b) selectSecondaryLanternRoute excludes unsealed unrevealed secret chamber shortcuts WITHOUT Boss/Spawn avoidance', () => {
    // WITHOUT Boss/Spawn avoidance (!hasAvoidedBossAndSpawn, 5 normal rooms).
    // - Room 1 (2..4, 2..4) and Room 2 (20..22, 2..4) are far apart along y=3 -> Lantern 1 patrols
    //   (3,3)..(21,3), occupying all of (3..21, 3).
    // - Room 3 (8..10, 2..4), Room 4 (12..14, 2..4), Room 5 (16..18, 2..4) sit right along y=3:
    //   every pairwise route among {Room 3, Room 4, Room 5} lies entirely on occupied y=3
    //   (0 unique tiles < MIN_LANTERN2_UNIQUE_TILES), so selectWithRoomAvoidance returns null
    //   and selectSecondaryLanternRoute runs with `avoidBossAndSpawnMask === undefined`!
    // - Room 5 has a playable eastern loop (19,3..8)->(18,8)->(17,8..13) AND a short unsealed
    //   unrevealed secret bridge (17,5..7) straight down from Room 5 to Junction (17,8).
    const r1 = makeRoom(1, 2, 2, 3, 3, 'normal');
    const r2 = makeRoom(2, 20, 2, 3, 3, 'normal');
    const r3 = makeRoom(3, 8, 2, 3, 3, 'normal');
    const r4 = makeRoom(4, 12, 2, 3, 3, 'normal');
    const r5 = makeRoom(5, 16, 2, 3, 3, 'normal');

    const secretShortcutB = linePoints(17, 5, 17, 7);
    const corridorsB: Point[] = [
      // Straight spine connecting all 5 rooms along y=3
      ...linePoints(5, 3, 7, 3),
      { x: 11, y: 3 },
      { x: 15, y: 3 },
      { x: 19, y: 3 },
      // Playable eastern detour around secretShortcutB from Room 5 (18,4)->(19,4..8)->(18,8)->(17,8..13)
      ...linePoints(19, 4, 19, 8),
      { x: 18, y: 8 },
      ...linePoints(17, 8, 17, 13),
    ];

    const floorNoBossSpawn = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 24,
        height: 16,
        rooms: [r1, r2, r3, r4, r5],
        corridorTiles: corridorsB,
        extraFloorTiles: secretShortcutB,
        playerPos: { x: 3, y: 3 },
        stairsPos: { x: 21, y: 3 },
        isBossFloor: false,
        secretRooms: [
          {
            id: 'secret_r2_b5_no_bs',
            crackedWallPos: { x: 16, y: 6 },
            pos: { x: 17, y: 6 },
            chamberTiles: secretShortcutB,
            kind: 'shrine_alcove',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );

    const lanternsB = createPatrolLanterns(floorNoBossSpawn);
    expect(lanternsB.length).toBe(2);
    assertLanternRoutesValidAndSecretFree(floorNoBossSpawn, lanternsB, 'case B5b secondary without Boss/Spawn');
    const l2B = lanternsB[1];
    expect(l2B).toBeDefined();
    if (l2B !== undefined) {
      expect(l2B.route.some((pt) => pt.x === 19 && pt.y === 6)).toBe(true);
      expect(l2B.route.some((pt) => pt.x === 17 && pt.y === 13)).toBe(true);
    }
  });

  it('(c) !hasPlayablePlayerComponent (isolated playerPos) with >= 2 rooms skips unrevealed secret tiles in findRoomWalkableAnchor and routes strictly through playable tiles', () => {
    // Isolated 1-tile playerPos at (1,1) -> hasPlayablePlayerComponent === false, playerDist === null.
    // Room 1 (3..7, 2..4, center 5,3): its center (5,3) and right half (5..7, 2..4) overlap an
    // unrevealed secret chamber, while left tiles (3..4, 2..4) are playable!
    // Room 2 (12..14, 2..4, center 13,3): completely playable.
    // Room 3 (12..14, 9..11, center 13,10): ENTIRELY covered by a second unrevealed secret chamber.
    // Playable corridor connects Room 1's playable side (3,5..7) -> (3..13,7) -> (13,5..7) to Room 2.
    // Unsealed shortcut (8..11,3) also connects Room 1's secret half directly to Room 2.
    const room1 = makeRoom(1, 3, 2, 5, 3, 'normal', { x: 5, y: 3 });
    const room2 = makeRoom(2, 12, 2, 3, 3, 'normal', { x: 13, y: 3 });
    const room3FullySecret = makeRoom(3, 12, 9, 3, 3, 'normal', { x: 13, y: 10 });

    const secretOverlapR1 = rectPoints(5, 2, 3, 3); // (5..7, 2..4), includes room1.center (5,3)
    const secretFullR3 = rectPoints(12, 9, 3, 3); // covers all of room3

    const corridors: Point[] = [
      // Playable detour connecting Room 1's unmasked left side to Room 2
      ...linePoints(3, 5, 3, 7),
      ...linePoints(3, 7, 13, 7),
      ...linePoints(13, 7, 13, 5),
      // Extra walkable bridge adjacent to Room 1's secret half
      ...linePoints(8, 3, 11, 3),
    ];

    const floor = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 17,
        height: 14,
        rooms: [room1, room2, room3FullySecret],
        corridorTiles: corridors,
        extraFloorTiles: [{ x: 1, y: 1 }],
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 13, y: 3 },
        secretRooms: [
          {
            id: 'secret_r2_c_overlap',
            crackedWallPos: { x: 4, y: 1 },
            pos: { x: 6, y: 3 },
            chamberTiles: secretOverlapR1,
            kind: 'relic_cache',
            revealed: false,
            claimed: false,
          },
          {
            id: 'secret_r2_c_full_room',
            crackedWallPos: { x: 11, y: 10 },
            pos: { x: 13, y: 10 },
            chamberTiles: secretFullR3,
            kind: 'lore_vault',
            revealed: false,
            claimed: false,
          },
        ],
      }),
    );

    const lanterns = createPatrolLanterns(floor);
    expect(lanterns.length).toBe(1);
    assertLanternRoutesValidAndSecretFree(floor, lanterns, 'case C isolated-player room-overlap');
    const l1 = lanterns[0];
    expect(l1).toBeDefined();
    if (l1 !== undefined) {
      const keys = new Set(l1.route.map(pointKey));
      // Room 1 anchor must fall back from secret center (5,3) to playable (4,3)
      expect(keys.has('4,3')).toBe(true);
      expect(keys.has('5,3')).toBe(false);
      expect(keys.has('13,3')).toBe(true);
      // Route must take playable southern corridor (y=7)
      expect(l1.route.some((pt) => pt.y === 7)).toBe(true);
    }
  });

  it('(b6) reachableAllAnchors and allAnchors fallback calls to selectLongestConnectedAnchorPair exclude unsealed unrevealed secret bridges', () => {
    // Only 1 spawn room + 1 normal room (nonSpawnAnchors.length === 1 -> selectWithRoomAvoidance returns null,
    // forcing fallback to selectLongestConnectedAnchorPair on reachableAllAnchors / allAnchors).
    const spawnRoom = makeRoom(1, 2, 2, 3, 3, 'spawn');
    const normalRoom = makeRoom(2, 10, 2, 3, 3, 'normal');
    const secretBridge = linePoints(5, 3, 9, 3);
    const playableDetour: Point[] = [
      ...linePoints(3, 5, 3, 8),
      ...linePoints(3, 8, 11, 8),
      ...linePoints(11, 8, 11, 5),
    ];
    const secretNode: SecretRoomNode = {
      id: 'secret_r2_b6_all_anchors',
      crackedWallPos: { x: 7, y: 2 },
      pos: { x: 7, y: 3 },
      chamberTiles: secretBridge,
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    // Sub-case 1: hasPlayablePlayerComponent === true -> hits reachableAllAnchors fallback
    const floorReachable = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 15,
        height: 11,
        rooms: [spawnRoom, normalRoom],
        corridorTiles: playableDetour,
        extraFloorTiles: secretBridge,
        playerPos: { x: 3, y: 3 },
        stairsPos: { x: 11, y: 3 },
        secretRooms: [secretNode],
      }),
    );
    const lanternsReachable = createPatrolLanterns(floorReachable);
    expect(lanternsReachable.length).toBe(1);
    assertLanternRoutesValidAndSecretFree(floorReachable, lanternsReachable, 'case B6a reachableAllAnchors');
    expect(lanternsReachable[0]?.route.some((pt) => pt.y === 8)).toBe(true);

    // Sub-case 2: hasPlayablePlayerComponent === false (isolated playerPos) -> hits allAnchors fallback
    const floorIsolated = deepFreeze(
      buildSynthetic3FRoomFloor({
        width: 15,
        height: 11,
        rooms: [spawnRoom, normalRoom],
        corridorTiles: playableDetour,
        extraFloorTiles: [{ x: 1, y: 10 }, ...secretBridge],
        playerPos: { x: 1, y: 10 },
        stairsPos: { x: 11, y: 3 },
        secretRooms: [secretNode],
      }),
    );
    const lanternsIsolated = createPatrolLanterns(floorIsolated);
    expect(lanternsIsolated.length).toBe(1);
    assertLanternRoutesValidAndSecretFree(floorIsolated, lanternsIsolated, 'case B6b allAnchors');
    expect(lanternsIsolated[0]?.route.some((pt) => pt.y === 8)).toBe(true);
  });
});
