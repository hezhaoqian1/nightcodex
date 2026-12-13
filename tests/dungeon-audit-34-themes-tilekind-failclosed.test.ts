import { describe, expect, it } from 'vitest';
import {
  applyPatrolLanternVisibility,
  applySteleBrazierVisibility,
  buildCorrodeTideMask,
  createPatrolLanterns,
  createSteleBraziers,
  evaluateCorrodeTide,
  findPath,
  generateDungeonFloor,
  igniteSteleBrazier,
  isWalkable,
  type DungeonFloor,
  type DungeonRng,
  type PatrolLanternNode,
  type Point,
  type Room,
  type SteleBrazierNode,
  type TileKind,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function makeRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function asTiles(value: readonly unknown[]): readonly TileKind[] {
  return value as unknown as readonly TileKind[];
}

function asFloor(value: unknown): DungeonFloor {
  return value as unknown as DungeonFloor;
}

const NON_NULLISH_CORRUPTED_TILES: readonly (readonly [string, unknown])[] = [
  ['corrupted_void string', 'corrupted_void'],
  ['empty string', ''],
  ['number 123', 123],
  ['boolean false', false],
  ['plain object', {}],
  ['boolean true', true],
  ['uppercase FLOOR', 'FLOOR'],
  ['padded corridor', ' corridor '],
];

const ALL_CORRUPTED_TILES: readonly (readonly [string, unknown])[] = [
  ...NON_NULLISH_CORRUPTED_TILES,
  ['null', null],
  ['undefined', undefined],
];

const VALID_WALKABLE_TILES: readonly TileKind[] = [
  'floor',
  'corridor',
  'stairs_down',
];

function makeThrowingTileArray(
  baseTiles: readonly unknown[],
  throwIdx: number,
  message = 'corrupted tile getter',
): readonly TileKind[] {
  const arr = baseTiles.slice();
  Object.defineProperty(arr, throwIdx, {
    configurable: true,
    enumerable: true,
    get() {
      throw new Error(message);
    },
  });
  return asTiles(arr);
}

function makeSparseTileArray(
  baseTiles: readonly unknown[],
  holeIdx: number,
): readonly TileKind[] {
  const arr = baseTiles.slice();
  delete arr[holeIdx];
  return asTiles(arr);
}

function makeFloorWithThrowingProperty(
  floorIndex: number,
  prop: 'tiles' | 'width' | 'height',
): DungeonFloor {
  const obj: Record<string, unknown> = {
    width: 5,
    height: 5,
    floorIndex,
    isBossFloor: floorIndex === 3 || floorIndex === 5,
    stairsUnlocked: true,
    tiles: new Array<TileKind>(25).fill('floor'),
    rooms: [],
    playerPos: { x: 1, y: 1 },
    stairsPos: { x: 3, y: 3 },
    encounters: [],
    shrines: [],
    visionRadius: 5,
    visible: new Array<boolean>(25).fill(false),
    explored: new Array<boolean>(25).fill(false),
  };
  Object.defineProperty(obj, prop, {
    configurable: true,
    enumerable: true,
    get() {
      throw new Error(`throwing floor.${prop}`);
    },
  });
  return asFloor(obj);
}

function carveRoom(
  tiles: unknown[],
  width: number,
  room: Room,
  kind: TileKind = 'floor',
): void {
  for (let y = room.y; y < room.y + room.height; y++) {
    for (let x = room.x; x < room.x + room.width; x++) {
      tiles[y * width + x] = kind;
    }
  }
}

function makeDryOnlyFloor(
  floor: DungeonFloor,
  floodedMask: readonly boolean[],
): DungeonFloor {
  const dryTiles: unknown[] = [];
  for (let i = 0; i < floor.width * floor.height; i++) {
    if (floodedMask[i] === true) {
      dryTiles.push('wall');
    } else {
      let raw: unknown;
      try {
        raw = floor.tiles[i];
      } catch {
        raw = 'wall';
      }
      dryTiles.push(raw);
    }
  }
  return asFloor({
    ...floor,
    tiles: asTiles(dryTiles),
  });
}

describe('R34 [WORLD-AUD-34.3] 4F buildCorrodeTideMask / evaluateCorrodeTide fail-closed on corrupted tiles', () => {
  const width = 9;
  const height = 7;
  const realBridgeIdx = 2 * width + 4; // (4, 2)
  const altBridgeIdx = 4 * width + 4; // (4, 4)

  function makeTwoBridge4FFloor(altBridgeTile: unknown, useCustomTiles?: readonly TileKind[]): DungeonFloor {
    const leftRoom: Room = {
      id: 0,
      x: 1,
      y: 1,
      width: 3,
      height: 5,
      center: { x: 2, y: 3 },
      kind: 'spawn',
    };
    const rightRoom: Room = {
      id: 1,
      x: 5,
      y: 1,
      width: 3,
      height: 5,
      center: { x: 6, y: 3 },
      kind: 'stairs',
    };
    const tiles: unknown[] = new Array<unknown>(width * height).fill('wall');
    carveRoom(tiles, width, leftRoom, 'floor');
    carveRoom(tiles, width, rightRoom, 'floor');
    tiles[3 * width + 6] = 'stairs_down';
    tiles[realBridgeIdx] = 'corridor';
    tiles[altBridgeIdx] = altBridgeTile;

    const total = width * height;
    return asFloor({
      width,
      height,
      floorIndex: 4,
      isBossFloor: false,
      stairsUnlocked: true,
      tiles: useCustomTiles ?? asTiles(tiles),
      rooms: [leftRoom, rightRoom],
      playerPos: { x: 2, y: 3 },
      stairsPos: { x: 6, y: 3 },
      encounters: [],
      shrines: [],
      visionRadius: 6,
      visible: new Array<boolean>(total).fill(false),
      explored: new Array<boolean>(total).fill(false),
    });
  }

  it('never floods the sole real corridor bridge when the alternate bridge is a corrupted tile, sparse hole, or throwing getter', () => {
    const wallBaselineFloor = makeTwoBridge4FFloor('wall');
    const wallBaselineMask = buildCorrodeTideMask(wallBaselineFloor);
    expect(wallBaselineMask[realBridgeIdx]).toBe(false);
    expect(wallBaselineMask[altBridgeIdx]).toBe(false);

    for (const [label, badTile] of ALL_CORRUPTED_TILES) {
      const floor = makeTwoBridge4FFloor(badTile);
      const mask = buildCorrodeTideMask(floor);

      expect(mask[realBridgeIdx], `sole real bridge must stay dry (${label})`).toBe(false);
      expect(mask[altBridgeIdx], `corrupted tile must not flood (${label})`).toBe(false);
      expect(mask, `full tide mask must match wall baseline (${label})`).toEqual(wallBaselineMask);

      const dryFloor = makeDryOnlyFloor(floor, mask);
      const dryPath = findPath(dryFloor, floor.playerPos, floor.stairsPos);
      expect(dryPath, `dry findPath(player -> stairs) must stay connected (${label})`).not.toBeNull();
    }

    // Sparse array hole at altBridgeIdx
    const baseTilesForSparse = makeTwoBridge4FFloor('wall').tiles.slice();
    const sparseFloor = makeTwoBridge4FFloor(
      'wall',
      makeSparseTileArray(baseTilesForSparse, altBridgeIdx),
    );
    const sparseMask = buildCorrodeTideMask(sparseFloor);
    expect(sparseMask[realBridgeIdx]).toBe(false);
    expect(sparseMask).toEqual(wallBaselineMask);
    expect(findPath(makeDryOnlyFloor(sparseFloor, sparseMask), sparseFloor.playerPos, sparseFloor.stairsPos)).not.toBeNull();

    // Throwing getter at altBridgeIdx must fail closed without throwing
    const throwingFloor = makeTwoBridge4FFloor(
      'wall',
      makeThrowingTileArray(baseTilesForSparse, altBridgeIdx, 'corrupted 4F bridge getter'),
    );
    expect(() => buildCorrodeTideMask(throwingFloor)).not.toThrow();
    const throwingMask = buildCorrodeTideMask(throwingFloor);
    expect(throwingMask[realBridgeIdx]).toBe(false);
    expect(throwingMask).toEqual(wallBaselineMask);
    expect(() => evaluateCorrodeTide(throwingFloor, 3)).not.toThrow();
    expect(evaluateCorrodeTide(throwingFloor, 3).floodedMask).toEqual(wallBaselineMask);
    expect(findPath(makeDryOnlyFloor(throwingFloor, throwingMask), throwingFloor.playerPos, throwingFloor.stairsPos)).not.toBeNull();
  });

  it('positive baseline: valid walkable alternate bridge allows flooding a redundant bridge while keeping dry findPath connected', () => {
    for (const validAlt of VALID_WALKABLE_TILES) {
      const floor = makeTwoBridge4FFloor(validAlt);
      const mask = buildCorrodeTideMask(floor);

      if (validAlt === 'corridor') {
        // Two symmetric corridor bridges: tide floods exactly one and preserves the other dry
        expect(
          mask[realBridgeIdx] !== mask[altBridgeIdx],
          'exactly one of the two valid corridor bridges floods',
        ).toBe(true);
      } else {
        // Non-corridor valid alternate bridge lets Pass 1 flood the redundant top corridor
        expect(mask[realBridgeIdx], `redundant corridor floods when alt is ${validAlt}`).toBe(true);
        expect(mask[altBridgeIdx], `alt bridge (${validAlt}) stays dry`).toBe(false);
      }

      const dryFloor = makeDryOnlyFloor(floor, mask);
      const dryPath = findPath(dryFloor, floor.playerPos, floor.stairsPos);
      expect(dryPath, `dry path across valid alt (${validAlt})`).not.toBeNull();
    }
  });

  it('fails closed without throwing when floor.tiles / width / height getters throw', () => {
    for (const prop of ['tiles', 'width', 'height'] as const) {
      const broken = makeFloorWithThrowingProperty(4, prop);
      expect(() => buildCorrodeTideMask(broken)).not.toThrow();
      expect(buildCorrodeTideMask(broken)).toEqual([]);
      expect(() => evaluateCorrodeTide(broken, 3)).not.toThrow();
      expect(evaluateCorrodeTide(broken, 3).floodedMask).toEqual([]);
    }
  });
});

describe('R34 [WORLD-AUD-34.3] 2F createSteleBraziers fail-closed on unreachable rooms behind corrupted tiles', () => {
  const width = 15;
  const height = 5;
  const corruptedBridgeIdx = 2 * width + 8; // (8, 2) between spawn and unreachable Room 2

  function make2FCorruptedReachFloor(
    bridgeToIsolatedRoom: unknown,
    includeReachableNormalRoom: boolean,
    customTiles?: readonly TileKind[],
  ): DungeonFloor {
    const reachableRoom: Room = {
      id: 1,
      x: 1,
      y: 1,
      width: 3,
      height: 3,
      center: { x: 2, y: 2 },
      kind: 'normal',
    };
    const spawnRoom: Room = {
      id: 0,
      x: 5,
      y: 1,
      width: 3,
      height: 3,
      center: { x: 6, y: 2 },
      kind: 'spawn',
    };
    const isolatedRoom: Room = {
      id: 2,
      x: 9,
      y: 1,
      width: 5,
      height: 3,
      center: { x: 11, y: 2 },
      kind: 'normal',
    };

    const tiles: unknown[] = new Array<unknown>(width * height).fill('wall');
    carveRoom(tiles, width, spawnRoom, 'floor');
    carveRoom(tiles, width, isolatedRoom, 'floor');
    tiles[1 * width + 5] = 'stairs_down';
    tiles[corruptedBridgeIdx] = bridgeToIsolatedRoom;

    const rooms: Room[] = [spawnRoom, isolatedRoom];
    if (includeReachableNormalRoom) {
      carveRoom(tiles, width, reachableRoom, 'floor');
      tiles[2 * width + 4] = 'corridor';
      rooms.push(reachableRoom);
    }

    const total = width * height;
    return asFloor({
      width,
      height,
      floorIndex: 2,
      isBossFloor: false,
      stairsUnlocked: true,
      tiles: customTiles ?? asTiles(tiles),
      rooms,
      playerPos: { x: 6, y: 2 },
      stairsPos: { x: 5, y: 1 },
      encounters: [],
      shrines: [],
      visionRadius: 5,
      visible: new Array<boolean>(total).fill(false),
      explored: new Array<boolean>(total).fill(false),
    });
  }

  it('never spawns braziers inside a room only connected through a corrupted tile, sparse hole, or throwing getter', () => {
    for (const [label, badTile] of ALL_CORRUPTED_TILES) {
      // Only spawn + corrupted-bridge room -> 0 braziers
      const soloFloor = make2FCorruptedReachFloor(badTile, false);
      expect(
        findPath(soloFloor, soloFloor.playerPos, { x: 11, y: 2 }),
        `isolated room unreachable by findPath (${label})`,
      ).toBeNull();
      expect(
        createSteleBraziers(soloFloor),
        `createSteleBraziers must not spawn in isolated room (${label})`,
      ).toEqual([]);

      // Spawn + real-bridge Room 1 + corrupted-bridge Room 2 -> only Room 1 gets a brazier
      const mixedFloor = make2FCorruptedReachFloor(badTile, true);
      const braziers = createSteleBraziers(mixedFloor);
      expect(braziers.length, `only reachable Room 1 brazier (${label})`).toBe(1);
      for (const b of braziers) {
        expect(b.roomId, `brazier must be in Room 1 (${label})`).toBe(1);
        expect(
          findPath(mixedFloor, mixedFloor.playerPos, b.pos),
          `every brazier must be reachable by findPath (${label})`,
        ).not.toBeNull();
      }
    }

    // Sparse hole bridge
    const baseMixed = make2FCorruptedReachFloor('wall', true);
    const sparseFloor = make2FCorruptedReachFloor(
      'wall',
      true,
      makeSparseTileArray(baseMixed.tiles, corruptedBridgeIdx),
    );
    const sparseBraziers = createSteleBraziers(sparseFloor);
    expect(sparseBraziers.length).toBe(1);
    expect(sparseBraziers[0]?.roomId).toBe(1);

    // Throwing getter bridge
    const throwingFloor = make2FCorruptedReachFloor(
      'wall',
      true,
      makeThrowingTileArray(baseMixed.tiles, corruptedBridgeIdx, 'corrupted 2F bridge getter'),
    );
    expect(() => createSteleBraziers(throwingFloor)).not.toThrow();
    const throwingBraziers = createSteleBraziers(throwingFloor);
    expect(throwingBraziers.length).toBe(1);
    expect(throwingBraziers[0]?.roomId).toBe(1);
  });

  it('positive baseline: spawns braziers in rooms connected by valid floor, corridor, or stairs_down bridges', () => {
    for (const validTile of VALID_WALKABLE_TILES) {
      const floor = make2FCorruptedReachFloor(validTile, false);
      expect(findPath(floor, floor.playerPos, { x: 11, y: 2 })).not.toBeNull();
      const braziers = createSteleBraziers(floor);
      expect(braziers.length, `valid ${validTile} bridge reaches Room 2`).toBe(1);
      expect(braziers[0]?.roomId).toBe(2);
      const firstPos = braziers[0]?.pos;
      expect(firstPos).toBeDefined();
      if (firstPos !== undefined) {
        expect(findPath(floor, floor.playerPos, firstPos)).not.toBeNull();
      }
    }
  });

  it('fails closed without throwing when floor.tiles / width / height getters throw', () => {
    for (const prop of ['tiles', 'width', 'height'] as const) {
      const broken = makeFloorWithThrowingProperty(2, prop);
      expect(() => createSteleBraziers(broken)).not.toThrow();
      expect(createSteleBraziers(broken)).toEqual([]);
    }
  });
});

describe('R34 [WORLD-AUD-34.3] 2F igniteSteleBrazier & applySteleBrazierVisibility fail-closed on corrupted tiles', () => {
  const width = 7;
  const height = 5;
  const barrierIdx = 2 * width + 2; // (2, 2)
  const brazierPos: Point = { x: 1, y: 2 };
  const enemyPos: Point = { x: 3, y: 2 };

  function makeBrazierNode(
    pos: Point,
    state: 'unlit' | 'lit' = 'unlit',
    turnsRemaining = 0,
  ): SteleBrazierNode {
    return {
      id: 'stele_brazier_f2_0',
      pos,
      roomId: 1,
      state,
      turnsRemaining,
      lightRadius: 6,
      alertRadius: 7,
    };
  }

  function makeBarrier2FFloor(
    midTile: unknown,
    customTiles?: readonly TileKind[],
  ): DungeonFloor {
    const tiles: unknown[] = new Array<unknown>(width * height).fill('wall');
    tiles[1 * width + 1] = 'floor'; // playerPos
    tiles[2 * width + 1] = 'floor'; // brazierPos
    tiles[barrierIdx] = midTile; // barrier between brazier and enemy
    tiles[2 * width + 3] = 'floor'; // enemyPos
    tiles[2 * width + 4] = 'floor'; // behind enemy
    tiles[3 * width + 5] = 'stairs_down'; // unrelated stairsPos

    const total = width * height;
    return asFloor({
      width,
      height,
      floorIndex: 2,
      isBossFloor: false,
      stairsUnlocked: true,
      tiles: customTiles ?? asTiles(tiles),
      rooms: [],
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 5, y: 3 },
      encounters: [
        {
          id: 'enc-behind-barrier',
          speciesId: 'ember_hound',
          pos: enemyPos,
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
      ],
      shrines: [],
      visionRadius: 1,
      visible: new Array<boolean>(total).fill(false),
      explored: new Array<boolean>(total).fill(false),
    });
  }

  it('igniteSteleBrazier does not alert encounters or leak light across corrupted, sparse, or throwing barrier tiles', () => {
    const wallFloor = makeBarrier2FFloor('wall');
    const wallIgnite = igniteSteleBrazier(
      wallFloor,
      [makeBrazierNode(brazierPos, 'unlit', 0)],
      brazierPos,
    );
    expect(wallIgnite.ignitedId).toBe('stele_brazier_f2_0');
    expect(wallIgnite.alertedIds).toEqual([]);
    expect(wallIgnite.floor.visible[2 * width + 3]).toBe(false);

    for (const [label, badTile] of ALL_CORRUPTED_TILES) {
      const floor = makeBarrier2FFloor(badTile);
      expect(
        findPath(floor, brazierPos, enemyPos),
        `findPath across corrupted barrier (${label})`,
      ).toBeNull();

      const res = igniteSteleBrazier(
        floor,
        [makeBrazierNode(brazierPos, 'unlit', 0)],
        brazierPos,
      );
      expect(res.ignitedId, `brazier still ignites on valid floor tile (${label})`).toBe('stele_brazier_f2_0');
      expect(res.alertedIds, `must not alert across corrupted barrier (${label})`).toEqual([]);
      expect(res.floor.encounters[0]?.aiState, `encounter stays idle (${label})`).toBe('idle');
      expect(res.floor.visible, `visibility mask matches wall (${label})`).toEqual(wallIgnite.floor.visible);
    }

    // Sparse hole barrier
    const sparseFloor = makeBarrier2FFloor(
      'wall',
      makeSparseTileArray(wallFloor.tiles, barrierIdx),
    );
    const sparseRes = igniteSteleBrazier(
      sparseFloor,
      [makeBrazierNode(brazierPos, 'unlit', 0)],
      brazierPos,
    );
    expect(sparseRes.alertedIds).toEqual([]);
    expect(sparseRes.floor.visible).toEqual(wallIgnite.floor.visible);

    // Throwing getter barrier must fail closed without throwing
    const throwingFloor = makeBarrier2FFloor(
      'wall',
      makeThrowingTileArray(wallFloor.tiles, barrierIdx, 'corrupted alert barrier getter'),
    );
    expect(() =>
      igniteSteleBrazier(throwingFloor, [makeBrazierNode(brazierPos, 'unlit', 0)], brazierPos),
    ).not.toThrow();
    const throwingRes = igniteSteleBrazier(
      throwingFloor,
      [makeBrazierNode(brazierPos, 'unlit', 0)],
      brazierPos,
    );
    expect(throwingRes.alertedIds).toEqual([]);
    expect(throwingRes.floor.encounters[0]?.aiState).toBe('idle');
    expect(throwingRes.floor.visible).toEqual(wallIgnite.floor.visible);
  });

  it('positive baseline: igniteSteleBrazier alerts encounters and illuminates across valid floor, corridor, and stairs_down tiles', () => {
    for (const validMid of VALID_WALKABLE_TILES) {
      const floor = makeBarrier2FFloor(validMid);
      expect(findPath(floor, brazierPos, enemyPos)).not.toBeNull();

      const res = igniteSteleBrazier(
        floor,
        [makeBrazierNode(brazierPos, 'unlit', 0)],
        brazierPos,
      );
      expect(res.ignitedId).toBe('stele_brazier_f2_0');
      expect(res.alertedIds, `valid ${validMid} allows alert`).toEqual(['enc-behind-barrier']);
      expect(res.floor.encounters[0]?.aiState).toBe('chasing');
      expect(res.floor.visible[2 * width + 3], `valid ${validMid} transmits brazier light`).toBe(true);
    }
  });

  it('refuses to ignite or illuminate from a brazier sitting on a corrupted or throwing tile', () => {
    const corruptedPos: Point = { x: 2, y: 2 };
    const wallFloor = makeBarrier2FFloor('wall');
    const wallVis = applySteleBrazierVisibility(wallFloor, [
      makeBrazierNode(corruptedPos, 'lit', 6),
    ]);
    expect(wallVis.visible[2 * width + 3]).toBe(false);
    expect(wallVis.visible[2 * width + 4]).toBe(false);

    for (const [label, badTile] of ALL_CORRUPTED_TILES) {
      const floor = makeBarrier2FFloor(badTile);
      const unlitList = [makeBrazierNode(corruptedPos, 'unlit', 0)];
      const igniteRes = igniteSteleBrazier(floor, unlitList, corruptedPos);
      expect(igniteRes.ignitedId, `cannot ignite on corrupted tile (${label})`).toBeUndefined();
      expect(igniteRes.alertedIds).toEqual([]);
      expect(igniteRes.floor).toBe(floor);
      expect(igniteRes.braziers).toBe(unlitList);

      const litVis = applySteleBrazierVisibility(floor, [
        makeBrazierNode(corruptedPos, 'lit', 6),
      ]);
      expect(litVis.visible[2 * width + 3], `corrupted brazier must not light (3,2) (${label})`).toBe(false);
      expect(litVis.visible, `lit visibility matches wall (${label})`).toEqual(wallVis.visible);
    }

    const throwingFloor = makeBarrier2FFloor(
      'wall',
      makeThrowingTileArray(wallFloor.tiles, barrierIdx, 'corrupted brazier pos getter'),
    );
    expect(() =>
      igniteSteleBrazier(throwingFloor, [makeBrazierNode(corruptedPos, 'unlit', 0)], corruptedPos),
    ).not.toThrow();
    expect(
      igniteSteleBrazier(throwingFloor, [makeBrazierNode(corruptedPos, 'unlit', 0)], corruptedPos)
        .ignitedId,
    ).toBeUndefined();
    expect(() =>
      applySteleBrazierVisibility(throwingFloor, [makeBrazierNode(corruptedPos, 'lit', 6)]),
    ).not.toThrow();
    expect(
      applySteleBrazierVisibility(throwingFloor, [makeBrazierNode(corruptedPos, 'lit', 6)])
        .visible,
    ).toEqual(wallVis.visible);
  });

  it('fails closed without throwing when floor.tiles / width / height getters throw', () => {
    for (const prop of ['tiles', 'width', 'height'] as const) {
      const broken = makeFloorWithThrowingProperty(2, prop);
      const braziers = [makeBrazierNode(brazierPos, 'unlit', 0)];
      expect(() => igniteSteleBrazier(broken, braziers, brazierPos)).not.toThrow();
      const res = igniteSteleBrazier(broken, braziers, brazierPos);
      expect(res.ignitedId).toBeUndefined();
      expect(res.alertedIds).toEqual([]);
      expect(() => applySteleBrazierVisibility(broken, braziers)).not.toThrow();
      expect(applySteleBrazierVisibility(broken, braziers)).toBe(broken);
    }
  });
});

describe('R34 [WORLD-AUD-34.3] 3F createPatrolLanterns & applyPatrolLanternVisibility fail-closed on corrupted tiles', () => {
  const width = 11;
  const height = 5;
  const bridgeIdx = 2 * width + 4; // (4, 2)

  function make3FBridgeFloor(
    bridgeTile: unknown,
    customTiles?: readonly TileKind[],
  ): DungeonFloor {
    const spawnRoom: Room = {
      id: 0,
      x: 1,
      y: 1,
      width: 3,
      height: 3,
      center: { x: 2, y: 2 },
      kind: 'spawn',
    };
    const otherRoom: Room = {
      id: 1,
      x: 5,
      y: 1,
      width: 5,
      height: 3,
      center: { x: 7, y: 2 },
      kind: 'normal',
    };
    const tiles: unknown[] = new Array<unknown>(width * height).fill('wall');
    carveRoom(tiles, width, spawnRoom, 'floor');
    carveRoom(tiles, width, otherRoom, 'floor');
    tiles[bridgeIdx] = bridgeTile;

    const total = width * height;
    return asFloor({
      width,
      height,
      floorIndex: 3,
      isBossFloor: false,
      stairsUnlocked: true,
      tiles: customTiles ?? asTiles(tiles),
      rooms: [spawnRoom, otherRoom],
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 9, y: 3 },
      encounters: [],
      shrines: [],
      visionRadius: 5,
      visible: new Array<boolean>(total).fill(false),
      explored: new Array<boolean>(total).fill(false),
    });
  }

  it('createPatrolLanterns never routes across or lands on corrupted, sparse, or throwing bridge tiles', () => {
    const wallFloor = make3FBridgeFloor('wall');
    const wallLanterns = createPatrolLanterns(wallFloor);

    for (const [label, badTile] of ALL_CORRUPTED_TILES) {
      const floor = make3FBridgeFloor(badTile);
      const lanterns = createPatrolLanterns(floor);

      expect(lanterns, `lanterns must match wall baseline (${label})`).toEqual(wallLanterns);
      for (const lantern of lanterns) {
        for (const pt of lantern.route) {
          expect(
            isWalkable(floor, pt.x, pt.y),
            `every route tile (${pt.x},${pt.y}) must be walkable (${label})`,
          ).toBe(true);
          expect(
            pt.x === 4 && pt.y === 2,
            `route must not step on corrupted bridge (${label})`,
          ).toBe(false);
          expect(
            findPath(floor, floor.playerPos, pt),
            `every route tile must be reachable from player (${label})`,
          ).not.toBeNull();
        }
      }
    }

    // Sparse hole bridge
    const sparseFloor = make3FBridgeFloor(
      'wall',
      makeSparseTileArray(wallFloor.tiles, bridgeIdx),
    );
    expect(createPatrolLanterns(sparseFloor)).toEqual(wallLanterns);

    // Throwing getter bridge must fail closed without throwing
    const throwingFloor = make3FBridgeFloor(
      'wall',
      makeThrowingTileArray(wallFloor.tiles, bridgeIdx, 'corrupted 3F bridge getter'),
    );
    expect(() => createPatrolLanterns(throwingFloor)).not.toThrow();
    expect(createPatrolLanterns(throwingFloor)).toEqual(wallLanterns);
  });

  it('createPatrolLanterns fallback component scan rejects corrupted tiles as impassable', () => {
    for (const [label, badTile] of NON_NULLISH_CORRUPTED_TILES) {
      // Roomless 5x3 grid: (1,1)=floor, (2,1)=corrupted, (3,1)=floor -> no size>=2 walkable component
      const tiles: unknown[] = new Array<unknown>(15).fill('wall');
      tiles[1 * 5 + 1] = 'floor';
      tiles[1 * 5 + 2] = badTile;
      tiles[1 * 5 + 3] = 'floor';
      const floor = asFloor({
        width: 5,
        height: 3,
        floorIndex: 3,
        isBossFloor: false,
        stairsUnlocked: true,
        tiles: asTiles(tiles),
        rooms: [],
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 3, y: 1 },
        encounters: [],
        shrines: [],
        visionRadius: 4,
        visible: new Array<boolean>(15).fill(false),
        explored: new Array<boolean>(15).fill(false),
      });

      expect(
        createPatrolLanterns(floor),
        `roomless fallback must not cross corrupted tile (${label})`,
      ).toEqual([]);
    }

    // Positive baseline: valid walkable bridge links the two rooms on 3F
    for (const validTile of VALID_WALKABLE_TILES) {
      const floor = make3FBridgeFloor(validTile);
      const lanterns = createPatrolLanterns(floor);
      expect(lanterns.length, `valid ${validTile} produces lantern`).toBeGreaterThanOrEqual(1);
      const crossesBridge = lanterns.some((l) =>
        l.route.some((pt) => pt.x === 4 && pt.y === 2),
      );
      expect(crossesBridge, `valid ${validTile} bridge is routable`).toBe(true);
      for (const lantern of lanterns) {
        for (const pt of lantern.route) {
          expect(isWalkable(floor, pt.x, pt.y)).toBe(true);
        }
      }
    }
  });

  it('applyPatrolLanternVisibility treats corrupted/throwing tiles as opaque walls and ignores lanterns standing on them', () => {
    const hw = 7;
    const hh = 3;
    const midIdx = 1 * hw + 3; // (3, 1)

    const makeHallFloor = (
      midTile: unknown,
      customTiles?: readonly TileKind[],
    ): DungeonFloor => {
      const tiles: unknown[] = new Array<unknown>(hw * hh).fill('wall');
      tiles[1 * hw + 1] = 'floor'; // player
      tiles[1 * hw + 2] = 'floor'; // lantern
      tiles[midIdx] = midTile; // barrier or corrupted lantern tile
      tiles[1 * hw + 4] = 'floor'; // behind barrier
      tiles[1 * hw + 5] = 'floor'; // far behind barrier
      return asFloor({
        width: hw,
        height: hh,
        floorIndex: 3,
        isBossFloor: false,
        stairsUnlocked: true,
        tiles: customTiles ?? asTiles(tiles),
        rooms: [],
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 5, y: 1 },
        encounters: [],
        shrines: [],
        visionRadius: 1,
        visible: new Array<boolean>(hw * hh).fill(false),
        explored: new Array<boolean>(hw * hh).fill(false),
      });
    };

    const lanternBeforeBarrier: PatrolLanternNode = {
      id: 'patrol_lantern_1',
      route: [
        { x: 2, y: 1 },
        { x: 1, y: 1 },
      ],
      routeIndex: 0,
      lightRadius: 4,
    };
    const lanternOnCorruptedTile: PatrolLanternNode = {
      id: 'patrol_lantern_bad',
      route: [
        { x: 3, y: 1 },
        { x: 4, y: 1 },
      ],
      routeIndex: 0,
      lightRadius: 4,
    };

    const wallFloor = makeHallFloor('wall');
    const wallBarrierVis = applyPatrolLanternVisibility(wallFloor, [lanternBeforeBarrier]);
    expect(wallBarrierVis.visible[1 * hw + 4]).toBe(false);
    expect(wallBarrierVis.visible[1 * hw + 5]).toBe(false);

    const wallOnBadPosVis = applyPatrolLanternVisibility(wallFloor, [lanternOnCorruptedTile]);
    expect(wallOnBadPosVis.visible[1 * hw + 4]).toBe(false);
    expect(wallOnBadPosVis.visible[1 * hw + 5]).toBe(false);

    for (const [label, badTile] of ALL_CORRUPTED_TILES) {
      const floor = makeHallFloor(badTile);

      const barrierVis = applyPatrolLanternVisibility(floor, [lanternBeforeBarrier]);
      expect(barrierVis.visible, `opaque corrupted barrier (${label})`).toEqual(wallBarrierVis.visible);

      const onBadPosVis = applyPatrolLanternVisibility(floor, [lanternOnCorruptedTile]);
      expect(onBadPosVis.visible[1 * hw + 4], `lantern on corrupted tile must not light (4,1) (${label})`).toBe(false);
      expect(onBadPosVis.visible, `lantern on corrupted tile matches wall (${label})`).toEqual(wallOnBadPosVis.visible);
    }

    // Throwing getter at (3, 1)
    const throwingFloor = makeHallFloor(
      'wall',
      makeThrowingTileArray(wallFloor.tiles, midIdx, 'corrupted lantern vis getter'),
    );
    expect(() => applyPatrolLanternVisibility(throwingFloor, [lanternBeforeBarrier])).not.toThrow();
    expect(applyPatrolLanternVisibility(throwingFloor, [lanternBeforeBarrier]).visible).toEqual(wallBarrierVis.visible);
    expect(() => applyPatrolLanternVisibility(throwingFloor, [lanternOnCorruptedTile])).not.toThrow();
    expect(applyPatrolLanternVisibility(throwingFloor, [lanternOnCorruptedTile]).visible).toEqual(wallOnBadPosVis.visible);

    // Positive baseline: valid walkable tiles stay transparent & valid lantern perches
    for (const validTile of VALID_WALKABLE_TILES) {
      const floor = makeHallFloor(validTile);
      const barrierVis = applyPatrolLanternVisibility(floor, [lanternBeforeBarrier]);
      expect(barrierVis.visible[1 * hw + 4], `light passes valid ${validTile}`).toBe(true);
      expect(barrierVis.visible[1 * hw + 5], `far light passes valid ${validTile}`).toBe(true);

      const onValidPosVis = applyPatrolLanternVisibility(floor, [lanternOnCorruptedTile]);
      expect(onValidPosVis.visible[1 * hw + 4], `lantern on valid ${validTile} lights (4,1)`).toBe(true);
      expect(onValidPosVis.visible[1 * hw + 5], `lantern on valid ${validTile} lights (5,1)`).toBe(true);
    }
  });

  it('fails closed without throwing when floor.tiles / width / height getters throw', () => {
    const sampleLantern: PatrolLanternNode = {
      id: 'patrol_lantern_1',
      route: [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
      ],
      routeIndex: 0,
      lightRadius: 4,
    };
    for (const prop of ['tiles', 'width', 'height'] as const) {
      const broken = makeFloorWithThrowingProperty(3, prop);
      expect(() => createPatrolLanterns(broken)).not.toThrow();
      expect(createPatrolLanterns(broken)).toEqual([]);
      expect(() => applyPatrolLanternVisibility(broken, [sampleLantern])).not.toThrow();
      expect(applyPatrolLanternVisibility(broken, [sampleLantern])).toBe(broken);
    }
  });
});

describe('[WORLD-AUD-34.3 R2] Proxy/TOCTOU single-snapshot & floor.floorIndex hardening', () => {
  it('fails closed without throwing on revoked Proxy floor / tiles and tiles Proxy throwing on .length', () => {
    const baseFloor = generateDungeonFloor(makeRng(4001), {
      floorIndex: 4,
      width: 44,
      height: 28,
      isBossFloor: false,
    });
    const sampleBrazier: SteleBrazierNode = {
      id: 'brazier_revoked',
      roomId: 0,
      pos: { x: 1, y: 1 },
      state: 'unlit',
      turnsRemaining: 0,
      lightRadius: 6,
      alertRadius: 7,
    };
    const sampleLantern: PatrolLanternNode = {
      id: 'lantern_revoked',
      route: [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
      ],
      routeIndex: 0,
      lightRadius: 4,
    };

    const revokedFloorPair = Proxy.revocable(baseFloor, {});
    revokedFloorPair.revoke();
    const revokedFloor = revokedFloorPair.proxy;

    expect(() => buildCorrodeTideMask(revokedFloor)).not.toThrow();
    expect(buildCorrodeTideMask(revokedFloor)).toEqual([]);
    expect(() => evaluateCorrodeTide(revokedFloor, 0)).not.toThrow();
    expect(evaluateCorrodeTide(revokedFloor, 0)).toEqual({
      period: 0,
      turn: 0,
      phase: 'calm',
      floodedMask: [],
    });
    expect(() => createSteleBraziers(revokedFloor)).not.toThrow();
    expect(createSteleBraziers(revokedFloor)).toEqual([]);
    expect(() => createPatrolLanterns(revokedFloor)).not.toThrow();
    expect(createPatrolLanterns(revokedFloor)).toEqual([]);
    expect(() => applySteleBrazierVisibility(revokedFloor, [sampleBrazier])).not.toThrow();
    expect(applySteleBrazierVisibility(revokedFloor, [sampleBrazier])).toBe(revokedFloor);
    expect(() => applyPatrolLanternVisibility(revokedFloor, [sampleLantern])).not.toThrow();
    expect(applyPatrolLanternVisibility(revokedFloor, [sampleLantern])).toBe(revokedFloor);

    const revokedTilesPair = Proxy.revocable(baseFloor.tiles.slice(), {});
    revokedTilesPair.revoke();
    const floorWithRevokedTiles = asFloor({ ...baseFloor, tiles: revokedTilesPair.proxy });

    expect(() => buildCorrodeTideMask(floorWithRevokedTiles)).not.toThrow();
    expect(buildCorrodeTideMask(floorWithRevokedTiles)).toEqual([]);
    expect(() => evaluateCorrodeTide(floorWithRevokedTiles, 0)).not.toThrow();
    expect(evaluateCorrodeTide(floorWithRevokedTiles, 0).floodedMask).toEqual([]);
    expect(() => createSteleBraziers(floorWithRevokedTiles)).not.toThrow();
    expect(createSteleBraziers(floorWithRevokedTiles)).toEqual([]);
    expect(() => createPatrolLanterns(floorWithRevokedTiles)).not.toThrow();
    expect(createPatrolLanterns(floorWithRevokedTiles)).toEqual([]);

    const throwingLenTiles = new Proxy(baseFloor.tiles.slice(), {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('throwing tiles.length');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const floorWithThrowingLen = asFloor({ ...baseFloor, tiles: throwingLenTiles });

    expect(() => buildCorrodeTideMask(floorWithThrowingLen)).not.toThrow();
    expect(buildCorrodeTideMask(floorWithThrowingLen)).toEqual([]);
    expect(() => evaluateCorrodeTide(floorWithThrowingLen, 0)).not.toThrow();
    expect(evaluateCorrodeTide(floorWithThrowingLen, 0).floodedMask).toEqual([]);
    expect(() => createSteleBraziers(floorWithThrowingLen)).not.toThrow();
    expect(createSteleBraziers(floorWithThrowingLen)).toEqual([]);
    expect(() => createPatrolLanterns(floorWithThrowingLen)).not.toThrow();
    expect(createPatrolLanterns(floorWithThrowingLen)).toEqual([]);
  });

  it('fails closed on throwing and flipping TOCTOU floor.floorIndex across evaluateCorrodeTide, buildCorrodeTideMask, createSteleBraziers, and createPatrolLanterns', () => {
    const real4F = generateDungeonFloor(makeRng(4001), {
      floorIndex: 4,
      width: 44,
      height: 28,
      isBossFloor: false,
    });
    const total = real4F.width * real4F.height;

    // 1. Throwing floor.floorIndex getter on an otherwise valid 4F grid
    const throwingIdxFloor = { ...real4F };
    Object.defineProperty(throwingIdxFloor, 'floorIndex', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('throwing floor.floorIndex');
      },
    });
    const brokenIdxFloor = asFloor(throwingIdxFloor);

    expect(() => evaluateCorrodeTide(brokenIdxFloor, 3)).not.toThrow();
    const evalRes = evaluateCorrodeTide(brokenIdxFloor, 3);
    expect(evalRes.period).toBe(0);
    expect(evalRes.phase).toBe('calm');
    expect(evalRes.floodedMask.length).toBe(total);
    expect(evalRes.floodedMask.every((v) => v === false)).toBe(true);

    expect(() => buildCorrodeTideMask(brokenIdxFloor)).not.toThrow();
    const maskRes = buildCorrodeTideMask(brokenIdxFloor);
    expect(maskRes.length).toBe(total);
    expect(maskRes.every((v) => v === false)).toBe(true);

    expect(() => createSteleBraziers(brokenIdxFloor)).not.toThrow();
    expect(createSteleBraziers(brokenIdxFloor)).toEqual([]);
    expect(() => createPatrolLanterns(brokenIdxFloor)).not.toThrow();
    expect(createPatrolLanterns(brokenIdxFloor)).toEqual([]);

    // 2. Flipping TOCTOU floor.floorIndex getter (1 -> 4): non-tide read #1 must never produce flooded tiles
    let flipReads = 0;
    const flippingIdxFloor = { ...real4F };
    Object.defineProperty(flippingIdxFloor, 'floorIndex', {
      configurable: true,
      enumerable: true,
      get() {
        flipReads += 1;
        return flipReads === 1 ? 1 : 4;
      },
    });
    const evalFlip = evaluateCorrodeTide(asFloor(flippingIdxFloor), 3);
    expect(flipReads).toBe(1);
    expect(evalFlip.period).toBe(0);
    expect(evalFlip.phase).toBe('calm');
    expect(evalFlip.floodedMask.length).toBe(total);
    expect(evalFlip.floodedMask.every((v) => v === false)).toBe(true);
  });

  it('snapshots floor.width, floor.height, floor.tiles, and floor.floorIndex exactly once per entry call (TOCTOU read-count === 1)', () => {
    const cases = [
      {
        name: 'buildCorrodeTideMask (4F)',
        floorIndex: 4,
        run: (f: DungeonFloor) => buildCorrodeTideMask(f),
      },
      {
        name: 'evaluateCorrodeTide (4F)',
        floorIndex: 4,
        run: (f: DungeonFloor) => evaluateCorrodeTide(f, 3),
      },
      {
        name: 'createSteleBraziers (2F)',
        floorIndex: 2,
        run: (f: DungeonFloor) => createSteleBraziers(f),
      },
      {
        name: 'createPatrolLanterns (3F)',
        floorIndex: 3,
        run: (f: DungeonFloor) => createPatrolLanterns(f),
      },
    ] as const;

    for (const c of cases) {
      const base = generateDungeonFloor(makeRng(4001 + c.floorIndex), {
        floorIndex: c.floorIndex,
        width: 44,
        height: 28,
        isBossFloor: c.floorIndex === 3,
      });
      const counts = { width: 0, height: 0, tiles: 0, floorIndex: 0 };
      const tracked: Record<string, unknown> = { ...base };
      for (const prop of ['width', 'height', 'tiles', 'floorIndex'] as const) {
        const val = base[prop];
        Object.defineProperty(tracked, prop, {
          configurable: true,
          enumerable: true,
          get() {
            counts[prop] += 1;
            return val;
          },
        });
      }
      c.run(asFloor(tracked));
      expect(counts, c.name).toEqual({
        width: 1,
        height: 1,
        tiles: 1,
        floorIndex: 1,
      });
    }
  });
});
