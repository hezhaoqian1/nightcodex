import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  computeVisible,
  findPath,
  generateDungeonFloor,
  isWalkable,
  movePlayer,
  tileAt,
  updateFloorVisibility,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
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

function asConfig(value: unknown): DungeonConfig {
  return value as unknown as DungeonConfig;
}

function makeMinimalFloor(
  width: number,
  height: number,
  tiles: readonly unknown[],
  playerPos = { x: 1, y: 1 },
  visionRadius = 6,
): DungeonFloor {
  const total = width * height;
  return asFloor({
    width,
    height,
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles: asTiles(tiles),
    rooms: [],
    playerPos,
    stairsPos: { x: Math.max(0, width - 2), y: Math.max(0, height - 2) },
    encounters: [],
    shrines: [],
    visionRadius,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  });
}

const CORRUPTED_TILE_CASES: readonly (readonly [string, unknown])[] = [
  ['garbage string', 'garbage'],
  ['empty string', ''],
  ['number zero', 0],
  ['boolean false', false],
  ['null', null],
  ['undefined', undefined],
  ['plain object', {}],
  ['boolean true', true],
  ['uppercase FLOOR', 'FLOOR'],
  ['padded floor', ' floor '],
];

const VALID_WALKABLE_TILES: readonly TileKind[] = [
  'floor',
  'corridor',
  'stairs_down',
];

describe('R33 [WORLD-AUD-33.5] tileAt / isWalkable / findPath / FOV fail closed on non-TileKind corrupted tiles', () => {
  it('tileAt and isWalkable fail closed to wall/false on all corrupted tile values while preserving valid TileKind values', () => {
    for (const [label, badTile] of CORRUPTED_TILE_CASES) {
      const tiles: unknown[] = new Array<unknown>(9).fill('wall');
      tiles[4] = badTile; // (1, 1)
      const floor = makeMinimalFloor(3, 3, tiles);

      expect(tileAt(floor, 1, 1), `tileAt(${label})`).toBe('wall');
      expect(isWalkable(floor, 1, 1), `isWalkable(${label})`).toBe(false);
    }

    // Sparse array hole at (1, 1)
    const sparseTiles: unknown[] = new Array<unknown>(9).fill('wall');
    delete sparseTiles[4];
    const sparseFloor = makeMinimalFloor(3, 3, sparseTiles);
    expect(tileAt(sparseFloor, 1, 1)).toBe('wall');
    expect(isWalkable(sparseFloor, 1, 1)).toBe(false);

    // Throwing getter on tiles[4] fails closed without throwing
    const throwingTiles: unknown[] = new Array<unknown>(9).fill('wall');
    Object.defineProperty(throwingTiles, 4, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('corrupted tile getter');
      },
    });
    const throwingFloor = makeMinimalFloor(3, 3, throwingTiles);
    expect(() => tileAt(throwingFloor, 1, 1)).not.toThrow();
    expect(tileAt(throwingFloor, 1, 1)).toBe('wall');
    expect(isWalkable(throwingFloor, 1, 1)).toBe(false);

    // Valid TileKind baseline preserved
    for (const valid of VALID_WALKABLE_TILES) {
      const tiles: TileKind[] = new Array<TileKind>(9).fill('wall');
      tiles[4] = valid;
      const floor = makeMinimalFloor(3, 3, tiles);
      expect(tileAt(floor, 1, 1)).toBe(valid);
      expect(isWalkable(floor, 1, 1)).toBe(true);
    }
    const wallFloor = makeMinimalFloor(3, 3, new Array<TileKind>(9).fill('wall'));
    expect(tileAt(wallFloor, 1, 1)).toBe('wall');
    expect(isWalkable(wallFloor, 1, 1)).toBe(false);
  });

  it('findPath and movePlayer fail closed when start/goal or step target is a corrupted tile, while routing across valid tiles', () => {
    for (const [label, badTile] of CORRUPTED_TILE_CASES) {
      // 5x3 corridor: (1,1) floor, (2,1) corrupted, (3,1) floor
      const tiles: unknown[] = new Array<unknown>(15).fill('wall');
      tiles[1 * 5 + 1] = 'floor';
      tiles[1 * 5 + 2] = badTile;
      tiles[1 * 5 + 3] = 'floor';
      const floor = makeMinimalFloor(5, 3, tiles, { x: 1, y: 1 });

      // Goal on corrupted tile -> null
      expect(
        findPath(floor, { x: 1, y: 1 }, { x: 2, y: 1 }),
        `findPath to corrupted (${label})`,
      ).toBeNull();

      // Start on corrupted tile -> null
      expect(
        findPath(floor, { x: 2, y: 1 }, { x: 1, y: 1 }),
        `findPath from corrupted (${label})`,
      ).toBeNull();

      // Self-path on corrupted tile -> null
      expect(
        findPath(floor, { x: 2, y: 1 }, { x: 2, y: 1 }),
        `findPath self corrupted (${label})`,
      ).toBeNull();

      // movePlayer right onto corrupted tile -> blocked
      const moved = movePlayer(floor, 'right');
      expect(moved.outcome, `movePlayer onto corrupted (${label})`).toBe('blocked');
      expect(moved.floor.playerPos).toEqual({ x: 1, y: 1 });
    }

    // Valid tiles ('floor', 'corridor', 'stairs_down') remain walkable & routable
    for (const midTile of VALID_WALKABLE_TILES) {
      const tiles: TileKind[] = new Array<TileKind>(15).fill('wall');
      tiles[1 * 5 + 1] = 'floor';
      tiles[1 * 5 + 2] = midTile;
      tiles[1 * 5 + 3] = 'stairs_down';
      const floor = makeMinimalFloor(5, 3, tiles, { x: 1, y: 1 });

      const path = findPath(floor, { x: 1, y: 1 }, { x: 3, y: 1 });
      expect(path).toEqual([
        { x: 1, y: 1 },
        { x: 2, y: 1 },
        { x: 3, y: 1 },
      ]);
      const stepPath = findPath(floor, { x: 1, y: 1 }, { x: 2, y: 1 });
      expect(stepPath).toEqual([
        { x: 1, y: 1 },
        { x: 2, y: 1 },
      ]);
    }
  });

  it('findPath and computeWalkDistances (via alertEncountersNear) refuse to traverse intermediate corrupted tiles including throwing getters', () => {
    const makeBridgeFloor = (midTile: unknown): DungeonFloor =>
      asFloor({
        width: 3,
        height: 1,
        floorIndex: 1,
        isBossFloor: false,
        stairsUnlocked: true,
        tiles: asTiles(['floor', midTile, 'floor']),
        rooms: [],
        playerPos: { x: 0, y: 0 },
        stairsPos: { x: 2, y: 0 },
        encounters: [
          {
            id: 'enc-bridge',
            speciesId: 'ember_hound',
            pos: { x: 2, y: 0 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 4,
            resolved: false,
          },
        ],
        shrines: [],
        visionRadius: 5,
        visible: [true, false, false],
        explored: [true, false, false],
      });

    for (const [label, badTile] of CORRUPTED_TILE_CASES) {
      const floor = makeBridgeFloor(badTile);
      expect(
        findPath(floor, { x: 0, y: 0 }, { x: 2, y: 0 }),
        `findPath across intermediate corrupted (${label})`,
      ).toBeNull();

      const alertRes = alertEncountersNear(floor, { x: 0, y: 0 }, 5);
      expect(
        alertRes.alertedIds,
        `alertEncountersNear BFS across intermediate corrupted (${label})`,
      ).toEqual([]);
    }

    // Sparse array hole at intermediate index 1
    const sparseTiles: unknown[] = ['floor', 'wall', 'floor'];
    delete sparseTiles[1];
    const sparseFloor = asFloor({
      ...makeBridgeFloor('wall'),
      tiles: asTiles(sparseTiles),
    });
    expect(findPath(sparseFloor, { x: 0, y: 0 }, { x: 2, y: 0 })).toBeNull();
    expect(alertEncountersNear(sparseFloor, { x: 0, y: 0 }, 5).alertedIds).toEqual([]);

    // Throwing getter at intermediate index 1 must fail closed without throwing
    const throwingTiles: unknown[] = ['floor', 'wall', 'floor'];
    Object.defineProperty(throwingTiles, 1, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('corrupted bridge tile getter');
      },
    });
    const throwingFloor = asFloor({
      ...makeBridgeFloor('wall'),
      tiles: asTiles(throwingTiles),
    });
    expect(() => findPath(throwingFloor, { x: 0, y: 0 }, { x: 2, y: 0 })).not.toThrow();
    expect(findPath(throwingFloor, { x: 0, y: 0 }, { x: 2, y: 0 })).toBeNull();
    expect(() => alertEncountersNear(throwingFloor, { x: 0, y: 0 }, 5)).not.toThrow();
    expect(alertEncountersNear(throwingFloor, { x: 0, y: 0 }, 5).alertedIds).toEqual([]);

    // Positive baseline: valid walkable intermediate tiles ('floor' | 'corridor' | 'stairs_down')
    for (const validMid of VALID_WALKABLE_TILES) {
      const floor = makeBridgeFloor(validMid);
      expect(findPath(floor, { x: 0, y: 0 }, { x: 2, y: 0 })).toEqual([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 2, y: 0 },
      ]);
      expect(alertEncountersNear(floor, { x: 0, y: 0 }, 5).alertedIds).toEqual([
        'enc-bridge',
      ]);
    }
  });

  it('computeVisible and updateFloorVisibility treat corrupted tiles as opaque walls while keeping valid non-wall tiles transparent', () => {
    const width = 7;
    const height = 3;
    const makeHallway = (midTile: unknown): unknown[] => {
      const tiles: unknown[] = new Array<unknown>(width * height).fill('wall');
      // Row 1: (1,1) floor, (2,1) floor, (3,1) midTile, (4,1) floor, (5,1) floor
      tiles[1 * width + 1] = 'floor';
      tiles[1 * width + 2] = 'floor';
      tiles[1 * width + 3] = midTile;
      tiles[1 * width + 4] = 'floor';
      tiles[1 * width + 5] = 'floor';
      return tiles;
    };

    const wallMask = computeVisible(
      width,
      height,
      asTiles(makeHallway('wall')),
      { x: 1, y: 1 },
      5,
    );
    // Sanity check: wall at (3,1) is revealed itself, while (4,1) and (5,1) behind it are hidden
    expect(wallMask[1 * width + 1]).toBe(true);
    expect(wallMask[1 * width + 2]).toBe(true);
    expect(wallMask[1 * width + 3]).toBe(true);
    expect(wallMask[1 * width + 4]).toBe(false);
    expect(wallMask[1 * width + 5]).toBe(false);

    for (const [label, badTile] of CORRUPTED_TILE_CASES) {
      const corruptedTiles = makeHallway(badTile);
      const mask = computeVisible(
        width,
        height,
        asTiles(corruptedTiles),
        { x: 1, y: 1 },
        5,
      );
      expect(mask[1 * width + 4], `tile behind (${label}) must be hidden`).toBe(false);
      expect(mask[1 * width + 5], `far tile behind (${label}) must be hidden`).toBe(false);
      expect(mask, `full FOV mask for (${label}) must match wall`).toEqual(wallMask);

      const updated = updateFloorVisibility(
        makeMinimalFloor(width, height, corruptedTiles, { x: 1, y: 1 }, 5),
      );
      expect(updated.visible, `updateFloorVisibility (${label})`).toEqual(wallMask);
    }

    // Throwing getter inside tiles array fails closed to opaque without throwing
    const throwingHall = makeHallway('wall');
    Object.defineProperty(throwingHall, 1 * width + 3, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('corrupted fov tile getter');
      },
    });
    expect(() =>
      computeVisible(width, height, asTiles(throwingHall), { x: 1, y: 1 }, 5),
    ).not.toThrow();
    expect(
      computeVisible(width, height, asTiles(throwingHall), { x: 1, y: 1 }, 5),
    ).toEqual(wallMask);

    // Valid non-wall TileKind values remain transparent so tiles behind (3,1) are visible
    for (const validTile of VALID_WALKABLE_TILES) {
      const openMask = computeVisible(
        width,
        height,
        asTiles(makeHallway(validTile)),
        { x: 1, y: 1 },
        5,
      );
      expect(openMask[1 * width + 3], `${validTile} tile visible`).toBe(true);
      expect(openMask[1 * width + 4], `tile behind ${validTile} visible`).toBe(true);
      expect(openMask[1 * width + 5], `far tile behind ${validTile} visible`).toBe(true);
    }
  });
});

describe('R33 [WORLD-AUD-33.6] generateDungeonFloor non-boolean isBossFloor guard', () => {
  const INVALID_BOSS_FLAGS: readonly (readonly [string, unknown])[] = [
    ['string yes', 'yes'],
    ['number 1', 1],
    ['number 0', 0],
    ['null', null],
    ['NaN', Number.NaN],
    ['plain object', {}],
  ];

  it('ignores non-boolean config.isBossFloor in legacy mode and falls back to floorIndex % 3 === 0', () => {
    const cases: readonly (readonly [number, boolean])[] = [
      [1, false],
      [3, true],
    ];

    for (const [floorIndex, expectedBoss] of cases) {
      const baseline = generateDungeonFloor(makeRng(700 + floorIndex), {
        floorIndex,
        useFloorProfile: false,
      });
      expect(baseline.isBossFloor).toBe(expectedBoss);

      for (const [label, badFlag] of INVALID_BOSS_FLAGS) {
        const floor = generateDungeonFloor(
          makeRng(700 + floorIndex),
          asConfig({
            floorIndex,
            useFloorProfile: false,
            isBossFloor: badFlag,
          }),
        );

        expect(typeof floor.isBossFloor, `F${floorIndex} (${label})`).toBe('boolean');
        expect(floor.isBossFloor, `F${floorIndex} (${label})`).toBe(expectedBoss);
        expect(floor.stairsUnlocked, `F${floorIndex} (${label})`).toBe(!expectedBoss);

        const validation = validateDungeonFloor(floor);
        expect(
          validation.ok,
          `F${floorIndex} (${label}): ${validation.errors.join('; ')}`,
        ).toBe(true);
        expect(validation.errors).toEqual([]);

        // Bit-identical to omitted isBossFloor
        expect(floor).toEqual(baseline);
      }
    }
  });

  it('ignores non-boolean config.isBossFloor in profiled mode and falls back to profile.bossHall !== null', () => {
    const cases: readonly (readonly [number, boolean])[] = [
      [1, false],
      [3, true],
      [5, true], // F5 has bossHall !== null in profile even though 5 % 3 !== 0
    ];

    for (const [floorIndex, expectedBoss] of cases) {
      const baseline = generateDungeonFloor(makeRng(900 + floorIndex), {
        floorIndex,
        useFloorProfile: true,
      });
      expect(baseline.isBossFloor).toBe(expectedBoss);

      for (const [label, badFlag] of INVALID_BOSS_FLAGS) {
        const floor = generateDungeonFloor(
          makeRng(900 + floorIndex),
          asConfig({
            floorIndex,
            useFloorProfile: true,
            isBossFloor: badFlag,
          }),
        );

        expect(typeof floor.isBossFloor, `profile F${floorIndex} (${label})`).toBe('boolean');
        expect(floor.isBossFloor, `profile F${floorIndex} (${label})`).toBe(expectedBoss);
        expect(floor.stairsUnlocked, `profile F${floorIndex} (${label})`).toBe(!expectedBoss);

        const validation = validateDungeonFloor(floor, {
          requireBossHall: expectedBoss,
        });
        expect(
          validation.ok,
          `profile F${floorIndex} (${label}): ${validation.errors.join('; ')}`,
        ).toBe(true);
        expect(validation.errors).toEqual([]);

        // Bit-identical to omitted isBossFloor
        expect(floor).toEqual(baseline);
      }
    }
  });

  it('preserves explicit boolean true and false overrides for config.isBossFloor', () => {
    // Explicit true on F1 (normally non-boss)
    for (const useFloorProfile of [false, true]) {
      const forcedBoss = generateDungeonFloor(makeRng(1201), {
        floorIndex: 1,
        useFloorProfile,
        isBossFloor: true,
      });
      expect(forcedBoss.isBossFloor).toBe(true);
      expect(forcedBoss.stairsUnlocked).toBe(false);
      expect(forcedBoss.encounters.some((e) => e.tier === 'boss')).toBe(true);
      const val = validateDungeonFloor(forcedBoss);
      expect(val.ok, `forced true (profile=${String(useFloorProfile)}): ${val.errors.join('; ')}`).toBe(true);
    }

    // Explicit false on F3 (normally boss in both legacy & profile) and F5 (boss in profile)
    const suppressCases: readonly (readonly [number, boolean])[] = [
      [3, false],
      [3, true],
      [5, true],
    ];
    for (const [floorIndex, useFloorProfile] of suppressCases) {
      const forcedNonBoss = generateDungeonFloor(makeRng(1300 + floorIndex), {
        floorIndex,
        useFloorProfile,
        isBossFloor: false,
      });
      expect(forcedNonBoss.isBossFloor).toBe(false);
      expect(forcedNonBoss.stairsUnlocked).toBe(true);
      expect(forcedNonBoss.encounters.some((e) => e.tier === 'boss')).toBe(false);
      const val = validateDungeonFloor(forcedNonBoss);
      expect(
        val.ok,
        `forced false F${floorIndex} (profile=${String(useFloorProfile)}): ${val.errors.join('; ')}`,
      ).toBe(true);
    }
  });

  it('snapshots config.isBossFloor once inside try/catch against flipping TOCTOU, throwing getters, and null/primitive configs (R2 P2-1)', () => {
    // Flipping getter: read #1 returns boolean true, read #2 returns non-boolean 'yes'
    let reads = 0;
    const flippingConfig = {
      floorIndex: 1,
      useFloorProfile: false,
      get isBossFloor(): unknown {
        reads += 1;
        return reads === 1 ? true : 'yes';
      },
    };
    const flippedFloor = generateDungeonFloor(makeRng(1401), asConfig(flippingConfig));
    expect(reads).toBe(1);
    expect(flippedFloor.isBossFloor).toBe(true);
    expect(validateDungeonFloor(flippedFloor).ok).toBe(true);

    // Throwing isBossFloor getter fails closed to profile/default fallback
    const throwingConfig = {
      floorIndex: 1,
      useFloorProfile: false,
      get isBossFloor(): unknown {
        throw new Error('boom-isBossFloor');
      },
    };
    let thrownFloor: DungeonFloor | undefined;
    expect(() => {
      thrownFloor = generateDungeonFloor(makeRng(1402), asConfig(throwingConfig));
    }).not.toThrow();
    expect(thrownFloor?.isBossFloor).toBe(false);
    expect(thrownFloor !== undefined && validateDungeonFloor(thrownFloor).ok).toBe(true);

    // Null / primitive / array configs produce valid boolean isBossFloor
    for (const badCfg of [null, undefined, 42, 'bad', []]) {
      const floor = generateDungeonFloor(makeRng(1403), asConfig(badCfg));
      expect(typeof floor.isBossFloor).toBe('boolean');
      expect(validateDungeonFloor(floor).ok).toBe(true);
    }
  });

  it('snapshots floor grid once in findPath / alertEncountersNear and guards Proxy/throwing lengths in tileAt + sparse holes in computeVisible (R2 P2-2 & P2-3)', () => {
    // P2-3: tileAt / isWalkable on Proxy-wrapped Array throwing on .length, throwing floor getters, non-array tiles, OOB/non-finite coords
    const proxyThrowingLen = new Proxy(['floor', 'floor', 'floor'], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('boom-tiles-length');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const proxyFloor = asFloor({ width: 3, height: 1, tiles: proxyThrowingLen });
    expect(() => tileAt(proxyFloor, 1, 0)).not.toThrow();
    expect(tileAt(proxyFloor, 1, 0)).toBe('wall');
    expect(isWalkable(proxyFloor, 1, 0)).toBe(false);

    const { proxy: revokedProxy, revoke } = Proxy.revocable({ width: 1, height: 1, tiles: ['floor'] }, {});
    revoke();
    expect(() => tileAt(asFloor(revokedProxy), 0, 0)).not.toThrow();
    expect(tileAt(asFloor(revokedProxy), 0, 0)).toBe('wall');

    const throwingWidthFloor = asFloor({
      get width(): number {
        throw new Error('boom-width');
      },
      height: 1,
      tiles: ['floor'],
    });
    expect(tileAt(throwingWidthFloor, 0, 0)).toBe('wall');
    expect(tileAt(asFloor({ width: 1, height: 1, tiles: 'not-array' }), 0, 0)).toBe('wall');
    expect(tileAt(makeMinimalFloor(3, 1, ['floor', 'floor', 'floor']), Number.NaN, 0)).toBe('wall');
    expect(tileAt(makeMinimalFloor(3, 1, ['floor', 'floor', 'floor']), 3, 0)).toBe('wall');

    // Sparse hole in computeVisible fails closed to opaque
    const sparseHall: unknown[] = new Array<unknown>(7 * 3).fill('wall');
    for (let x = 1; x <= 5; x += 1) {
      sparseHall[1 * 7 + x] = 'floor';
    }
    delete sparseHall[1 * 7 + 3];
    const sparseMask = computeVisible(7, 3, asTiles(sparseHall), { x: 1, y: 1 }, 5);
    expect(sparseMask[1 * 7 + 4]).toBe(false);
    expect(sparseMask[1 * 7 + 5]).toBe(false);

    // P2-2: findPath single-snapshot TOCTOU on floor.tiles (read #1 is valid open corridor, read #2 is all walls)
    let pathTilesReads = 0;
    const toctouPathFloor = makeMinimalFloor(3, 1, ['floor', 'floor', 'floor'], { x: 0, y: 0 });
    Object.defineProperty(toctouPathFloor, 'tiles', {
      configurable: true,
      get(): readonly TileKind[] {
        pathTilesReads += 1;
        return pathTilesReads === 1
          ? ['floor', 'floor', 'floor']
          : ['wall', 'wall', 'wall'];
      },
    });
    const toctouPath = findPath(toctouPathFloor, { x: 0, y: 0 }, { x: 2, y: 0 });
    expect(pathTilesReads).toBe(1);
    expect(toctouPath).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ]);

    // P2-2: throwing floor.tiles getter in findPath & alertEncountersNear does not throw
    const throwingGridFloor = makeMinimalFloor(3, 1, ['floor', 'floor', 'floor'], { x: 0, y: 0 });
    Object.defineProperty(throwingGridFloor, 'tiles', {
      configurable: true,
      get(): readonly TileKind[] {
        throw new Error('boom-floor-tiles');
      },
    });
    expect(() => findPath(throwingGridFloor, { x: 0, y: 0 }, { x: 2, y: 0 })).not.toThrow();
    expect(findPath(throwingGridFloor, { x: 0, y: 0 }, { x: 2, y: 0 })).toBeNull();
    expect(() => alertEncountersNear(throwingGridFloor, { x: 0, y: 0 }, 3)).not.toThrow();
  });
});
