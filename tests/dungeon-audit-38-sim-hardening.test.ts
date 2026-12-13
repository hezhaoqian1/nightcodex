import { describe, expect, it } from 'vitest';
import {
  computeVisible,
  findPath,
  generateDungeonFloor,
  movePlayer,
  updateFloorVisibility,
  validateDungeonBatch,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
  type EncounterNode,
  type Point,
  type TileKind,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function makeRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function asConfig(value: unknown): DungeonConfig {
  return value as unknown as DungeonConfig;
}

function asSeeds(value: unknown): readonly number[] {
  return value as unknown as readonly number[];
}

function makeGridFromAscii(rows: readonly string[]): {
  readonly width: number;
  readonly height: number;
  readonly tiles: TileKind[];
} {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') {
        tiles.push('wall');
      } else if (ch === '>') {
        tiles.push('stairs_down');
      } else if (ch === ',') {
        tiles.push('corridor');
      } else {
        tiles.push('floor');
      }
    }
  }
  return { width, height, tiles };
}

function makeFloorFromAscii(
  rows: readonly string[],
  playerPos: Point,
  overrides: Partial<DungeonFloor> = {},
): DungeonFloor {
  const { width, height, tiles } = makeGridFromAscii(rows);
  const visionRadius = overrides.visionRadius ?? 7;
  const visible =
    overrides.visible ??
    computeVisible(width, height, tiles, playerPos, visionRadius);
  const explored = overrides.explored ?? visible.slice();
  return {
    width,
    height,
    floorIndex: overrides.floorIndex ?? 1,
    isBossFloor: overrides.isBossFloor ?? false,
    stairsUnlocked: overrides.stairsUnlocked ?? true,
    tiles,
    rooms: overrides.rooms ?? [],
    playerPos,
    stairsPos: overrides.stairsPos ?? { x: width - 2, y: height - 2 },
    encounters: overrides.encounters ?? [],
    shrines: overrides.shrines ?? [],
    visionRadius,
    visible,
    explored,
  };
}

function makeTrackedEncounter(options: {
  readonly id: string;
  readonly pos: Point;
  readonly tier: EncounterNode['tier'] | 'throw';
  readonly disengageGraceSteps?: number | 'throw';
  readonly resolved?: boolean;
}): {
  readonly enc: EncounterNode;
  readonly getResolvedReads: () => number;
} {
  let resolvedReads = 0;
  const resolvedValue = options.resolved ?? false;
  const enc: Record<string, unknown> = {
    id: options.id,
    speciesId: options.tier === 'boss' ? 'void_sovereign' : 'night_hound',
    pos: { x: options.pos.x, y: options.pos.y },
    aiState: 'idle',
    aggroRadius: 6,
  };
  Object.defineProperty(enc, 'resolved', {
    configurable: true,
    enumerable: true,
    get(): boolean {
      resolvedReads += 1;
      if (resolvedReads >= 2) {
        throw new Error(`unexpected second read of resolved on ${options.id}`);
      }
      return resolvedValue;
    },
  });
  if (options.tier === 'throw') {
    Object.defineProperty(enc, 'tier', {
      configurable: true,
      enumerable: true,
      get(): never {
        throw new Error(`boom-tier-${options.id}`);
      },
    });
  } else {
    enc['tier'] = options.tier;
  }
  if (options.disengageGraceSteps === 'throw') {
    Object.defineProperty(enc, 'disengageGraceSteps', {
      configurable: true,
      enumerable: true,
      get(): never {
        throw new Error(`boom-grace-${options.id}`);
      },
    });
  } else if (options.disengageGraceSteps !== undefined) {
    enc['disengageGraceSteps'] = options.disengageGraceSteps;
  }
  return {
    enc: enc as unknown as EncounterNode,
    getResolvedReads: () => resolvedReads,
  };
}

function makeHostileLengthArrayProxy<T>(
  fakeLength: unknown,
  slot0Value?: T,
  throwAfterReads = 16,
): {
  readonly proxy: readonly T[];
  readonly getIndexReads: () => number;
  readonly getOverflowed: () => boolean;
} {
  let indexReads = 0;
  let overflowed = false;
  const backing: T[] = slot0Value !== undefined ? [slot0Value] : [];
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      if (prop === 'length') {
        return fakeLength;
      }
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        indexReads += 1;
        if (indexReads > throwAfterReads) {
          overflowed = true;
          throw new Error(`hostile-length-runaway:${String(fakeLength)}`);
        }
        return prop === '0' ? slot0Value : undefined;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    proxy,
    getIndexReads: () => indexReads,
    getOverflowed: () => overflowed,
  };
}

function makeReadCountingTilesProxy(
  source: readonly TileKind[],
  overrideReader?: (idx: number, readNum: number, baseTile: TileKind) => TileKind,
): {
  readonly proxy: readonly TileKind[];
  readonly readCounts: Int32Array;
} {
  const readCounts = new Int32Array(source.length);
  const proxy = new Proxy(source, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        const idx = Number(prop);
        if (idx >= 0 && idx < source.length) {
          const nextCount = (readCounts[idx] ?? 0) + 1;
          readCounts[idx] = nextCount;
          const baseTile = target[idx] ?? 'wall';
          if (overrideReader !== undefined) {
            return overrideReader(idx, nextCount, baseTile);
          }
          return baseTile;
        }
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, readCounts };
}

describe('[WORLD-AUD-38.1-move-findpath][P1] movePlayer and findPath fail closed on throwing disengageGraceSteps/tier without double-reading resolved', () => {
  const corridorRows = ['#####', '#...#', '#####'] as const;

  it('movePlayer still engages unresolved boss and common encounters when disengageGraceSteps or tier throws, reading resolved exactly once', () => {
    const cases: readonly {
      readonly label: string;
      readonly id: string;
      readonly tier: EncounterNode['tier'] | 'throw';
      readonly disengageGraceSteps?: number | 'throw';
    }[] = [
      {
        label: 'boss with throwing disengageGraceSteps',
        id: 'boss-throw-grace',
        tier: 'boss',
        disengageGraceSteps: 'throw',
      },
      {
        label: 'boss with throwing tier and forged grace=3',
        id: 'boss-throw-tier',
        tier: 'throw',
        disengageGraceSteps: 3,
      },
      {
        label: 'common with throwing disengageGraceSteps',
        id: 'common-throw-grace',
        tier: 'common',
        disengageGraceSteps: 'throw',
      },
      {
        label: 'common with throwing tier and grace=3',
        id: 'common-throw-tier',
        tier: 'throw',
        disengageGraceSteps: 3,
      },
      {
        label: 'boss with forged numeric grace=3',
        id: 'boss-forged-grace',
        tier: 'boss',
        disengageGraceSteps: 3,
      },
    ];

    for (const tc of cases) {
      const tracked = makeTrackedEncounter({
        id: tc.id,
        pos: { x: 2, y: 1 },
        tier: tc.tier,
        disengageGraceSteps: tc.disengageGraceSteps,
      });
      const floor = makeFloorFromAscii(
        corridorRows,
        { x: 1, y: 1 },
        {
          isBossFloor: true,
          stairsUnlocked: false,
          encounters: [tracked.enc],
        },
      );
      const res = movePlayer(floor, 'right');
      expect(res.moved, `${tc.label}: moved`).toBe(false);
      expect(res.outcome, `${tc.label}: outcome`).toBe('encounter');
      expect(res.encounterId, `${tc.label}: encounterId`).toBe(tc.id);
      expect(res.floor, `${tc.label}: floor unchanged`).toBe(floor);
      expect(tracked.getResolvedReads(), `${tc.label}: resolved reads`).toBe(1);
    }

    // Positive baseline: valid disengaged common encounter still allows pass-through with resolved read === 1
    const disengaged = makeTrackedEncounter({
      id: 'common-grace-ok',
      pos: { x: 2, y: 1 },
      tier: 'common',
      disengageGraceSteps: 3,
    });
    const passFloor = makeFloorFromAscii(
      corridorRows,
      { x: 1, y: 1 },
      { encounters: [disengaged.enc] },
    );
    const passRes = movePlayer(passFloor, 'right');
    expect(passRes.moved).toBe(true);
    expect(passRes.outcome).toBe('moved');
    expect(passRes.encounterId).toBeUndefined();
    expect(passRes.floor.playerPos).toEqual({ x: 2, y: 1 });
    expect(disengaged.getResolvedReads()).toBe(1);
  });

  it('findPath with allowDisengagedPassThrough fails closed in BOTH loops (from !== to and from === to) when disengageGraceSteps or tier throws, reading resolved exactly once', () => {
    const cases: readonly {
      readonly label: string;
      readonly id: string;
      readonly tier: EncounterNode['tier'] | 'throw';
      readonly disengageGraceSteps?: number | 'throw';
    }[] = [
      {
        label: 'boss with throwing disengageGraceSteps',
        id: 'fp-boss-throw-grace',
        tier: 'boss',
        disengageGraceSteps: 'throw',
      },
      {
        label: 'boss with throwing tier and grace=3',
        id: 'fp-boss-throw-tier',
        tier: 'throw',
        disengageGraceSteps: 3,
      },
      {
        label: 'common with throwing disengageGraceSteps',
        id: 'fp-common-throw-grace',
        tier: 'common',
        disengageGraceSteps: 'throw',
      },
      {
        label: 'common with throwing tier and grace=3',
        id: 'fp-common-throw-tier',
        tier: 'throw',
        disengageGraceSteps: 3,
      },
      {
        label: 'boss with forged numeric grace=3',
        id: 'fp-boss-forged-grace',
        tier: 'boss',
        disengageGraceSteps: 3,
      },
    ];

    const opts = {
      avoidEncounters: true,
      allowDisengagedPassThrough: true,
    } as const;

    for (const tc of cases) {
      // Loop 2 (from !== to): encounter blocks only corridor tile between (1,1) and (3,1)
      const trackedBfs = makeTrackedEncounter({
        id: tc.id,
        pos: { x: 2, y: 1 },
        tier: tc.tier,
        disengageGraceSteps: tc.disengageGraceSteps,
      });
      const floorBfs = makeFloorFromAscii(
        corridorRows,
        { x: 1, y: 1 },
        { encounters: [trackedBfs.enc] },
      );
      const pathThrough = findPath(
        floorBfs,
        { x: 1, y: 1 },
        { x: 3, y: 1 },
        opts,
      );
      expect(pathThrough, `${tc.label}: BFS path through`).toBeNull();
      expect(
        trackedBfs.getResolvedReads(),
        `${tc.label}: BFS resolved reads`,
      ).toBe(1);

      // Loop 1 (startIdx === goalIdx): querying encounter tile directly
      const trackedSelf = makeTrackedEncounter({
        id: `${tc.id}-self`,
        pos: { x: 2, y: 1 },
        tier: tc.tier,
        disengageGraceSteps: tc.disengageGraceSteps,
      });
      const floorSelf = makeFloorFromAscii(
        corridorRows,
        { x: 1, y: 1 },
        { encounters: [trackedSelf.enc] },
      );
      const pathSelf = findPath(
        floorSelf,
        { x: 2, y: 1 },
        { x: 2, y: 1 },
        opts,
      );
      expect(pathSelf, `${tc.label}: start===goal path`).toBeNull();
      expect(
        trackedSelf.getResolvedReads(),
        `${tc.label}: start===goal resolved reads`,
      ).toBe(1);
    }

    // Positive baseline: valid disengaged common encounter passes in BOTH loops
    const okBfs = makeTrackedEncounter({
      id: 'fp-common-grace-bfs',
      pos: { x: 2, y: 1 },
      tier: 'common',
      disengageGraceSteps: 3,
    });
    const floorOkBfs = makeFloorFromAscii(
      corridorRows,
      { x: 1, y: 1 },
      { encounters: [okBfs.enc] },
    );
    expect(
      findPath(floorOkBfs, { x: 1, y: 1 }, { x: 3, y: 1 }, opts),
    ).toEqual([
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ]);
    expect(okBfs.getResolvedReads()).toBe(1);

    const okSelf = makeTrackedEncounter({
      id: 'fp-common-grace-self',
      pos: { x: 2, y: 1 },
      tier: 'common',
      disengageGraceSteps: 3,
    });
    const floorOkSelf = makeFloorFromAscii(
      corridorRows,
      { x: 1, y: 1 },
      { encounters: [okSelf.enc] },
    );
    expect(
      findPath(floorOkSelf, { x: 2, y: 1 }, { x: 2, y: 1 }, opts),
    ).toEqual([{ x: 2, y: 1 }]);
    expect(okSelf.getResolvedReads()).toBe(1);
  });
});

describe('[WORLD-AUD-38.3-gen-pool][P1] generateDungeonFloor bounds speciesPool/eliteSpeciesPool and validateDungeonBatch guards revoked/throwing seeds', () => {
  it('generateDungeonFloor rejects oversized/hostile/revoked speciesPool and eliteSpeciesPool fail-closed with 0 indexed reads', () => {
    const hostileLengths: readonly unknown[] = [
      4097,
      50_000,
      0x100000000,
      Number.MAX_SAFE_INTEGER,
      Infinity,
      -1,
      1.5,
      '5',
    ];

    for (const poolKey of ['speciesPool', 'eliteSpeciesPool'] as const) {
      for (const fakeLen of hostileLengths) {
        const hostile = makeHostileLengthArrayProxy<string>(
          fakeLen,
          'ember_hound',
        );
        const floor = generateDungeonFloor(
          makeRng(3803),
          asConfig({
            width: 28,
            height: 20,
            floorIndex: 2,
            useFloorProfile: true,
            [poolKey]: hostile.proxy,
          }),
        );
        expect(
          hostile.getIndexReads(),
          `${poolKey} len=${String(fakeLen)} indexReads`,
        ).toBe(0);
        expect(
          hostile.getOverflowed(),
          `${poolKey} len=${String(fakeLen)} overflowed`,
        ).toBe(false);
        expect(validateDungeonFloor(floor).ok).toBe(true);
      }

      const revocable = Proxy.revocable(['custom_beast'], {});
      revocable.revoke();
      const revokedFloor = generateDungeonFloor(
        makeRng(3804),
        asConfig({
          width: 28,
          height: 20,
          floorIndex: 2,
          useFloorProfile: true,
          [poolKey]: revocable.proxy,
        }),
      );
      expect(validateDungeonFloor(revokedFloor).ok).toBe(true);
    }

    // Positive baseline: valid pool up to the 4096 cap is still accepted cleanly
    const boundaryPool = new Array<string>(4096).fill('capped_hound');
    const boundaryFloor = generateDungeonFloor(makeRng(3805), {
      width: 28,
      height: 20,
      floorIndex: 1,
      speciesPool: boundaryPool,
    });
    expect(validateDungeonFloor(boundaryFloor).ok).toBe(true);
    expect(boundaryFloor.encounters.length).toBeGreaterThan(0);
    for (const enc of boundaryFloor.encounters) {
      expect(enc.speciesId).toBe('capped_hound');
    }
  });

  it('validateDungeonBatch handles revoked Proxy seeds, hostile lengths, throwing seeds[i], and mid-batch revocation without throwing uncaught errors', () => {
    const gen = (seed: number): DungeonFloor =>
      generateDungeonFloor(makeRng(seed), {
        width: 20,
        height: 14,
        floorIndex: 1,
      });

    // 1. Revoked Proxy seeds -> fails closed to empty report without uncaught TypeError
    const revocableSeeds = Proxy.revocable([101, 102], {});
    revocableSeeds.revoke();
    const revokedReport = validateDungeonBatch(
      asSeeds(revocableSeeds.proxy),
      gen,
    );
    expect(revokedReport.totalSeeds).toBe(0);
    expect(revokedReport.passedSeeds).toBe(0);
    expect(revokedReport.failedSeeds).toBe(0);
    expect(revokedReport.firstFailures).toEqual([]);

    // 2. Hostile length / throwing length Proxy seeds -> 0 indexed reads
    for (const fakeLen of [
      0x100000000,
      Number.MAX_SAFE_INTEGER,
      Infinity,
      -1,
      1.5,
      '5',
    ] as const) {
      const hostile = makeHostileLengthArrayProxy<number>(fakeLen, 101);
      const report = validateDungeonBatch(hostile.proxy, gen);
      expect(report.totalSeeds).toBe(0);
      expect(hostile.getIndexReads()).toBe(0);
    }

    // 3. Throwing seeds[i] element getter -> no uncaught throw, fails closed with failedSeeds > 0
    const throwingMiddleSeeds: number[] = [101, 0, 103];
    Object.defineProperty(throwingMiddleSeeds, 1, {
      configurable: true,
      enumerable: true,
      get(): never {
        throw new Error('boom-seed-index-1');
      },
    });
    const middleReport = validateDungeonBatch(throwingMiddleSeeds, gen);
    expect(middleReport.totalSeeds).toBe(3);
    expect(middleReport.passedSeeds).toBe(2);
    expect(middleReport.failedSeeds).toBe(1);
    expect(middleReport.passedSeeds + middleReport.failedSeeds).toBe(
      middleReport.totalSeeds,
    );
    expect(middleReport.firstFailures.length).toBe(1);
    expect(middleReport.firstFailures[0]?.errors[0]).toContain('seeds[1]');

    // 3b. Single throwing element -> fails closed with totalSeeds=1, failedSeeds=1
    const singleThrowing: number[] = [0];
    Object.defineProperty(singleThrowing, 0, {
      configurable: true,
      enumerable: true,
      get(): never {
        throw new Error('boom-seed-index-0');
      },
    });
    const singleReport = validateDungeonBatch(singleThrowing, gen);
    expect(singleReport.totalSeeds).toBe(1);
    expect(singleReport.passedSeeds).toBe(0);
    expect(singleReport.failedSeeds).toBe(1);
    expect(singleReport.firstFailures.length).toBe(1);
    expect(singleReport.firstFailures[0]?.errors[0]).toContain('seeds[0]');

    // 4. Proxy seeds revoked mid-batch during generateForSeed -> remaining indices fail closed without uncaught TypeError
    const midRevocable = Proxy.revocable([201, 202, 203], {});
    const midReport = validateDungeonBatch(midRevocable.proxy, (seed, idx) => {
      if (idx === 0) {
        midRevocable.revoke();
      }
      return gen(seed);
    });
    expect(midReport.totalSeeds).toBe(3);
    expect(midReport.passedSeeds).toBe(1);
    expect(midReport.failedSeeds).toBe(2);
    expect(midReport.passedSeeds + midReport.failedSeeds).toBe(
      midReport.totalSeeds,
    );
    expect(midReport.firstFailures.length).toBe(2);
  });
});

describe('[WORLD-AUD-38.5-fov-mask][P2] computeVisible and updateFloorVisibility memoize tile reads (<=1x), resist TOCTOU flips, and harden __proto__', () => {
  const pillaredRoomRows = [
    '###########',
    '#.........#',
    '#..#...#..#',
    '#.........#',
    '#.........#',
    '#.........#',
    '#.........#',
    '#.........#',
    '#..#...#..#',
    '#.........#',
    '###########',
  ] as const;

  it('computeVisible and updateFloorVisibility read every tiles[idx] at most once across all 4 quadrants and split rows', () => {
    const { width, height, tiles } = makeGridFromAscii(pillaredRoomRows);
    const origin: Point = { x: 5, y: 5 };
    const radius = 5;
    const expectedVisible = computeVisible(width, height, tiles, origin, radius);

    const countedDirect = makeReadCountingTilesProxy(tiles);
    const actualVisible = computeVisible(
      width,
      height,
      countedDirect.proxy,
      origin,
      radius,
    );
    expect(actualVisible).toEqual(expectedVisible);

    // Every tile in the grid must be read at most ONCE
    for (let idx = 0; idx < tiles.length; idx++) {
      expect(
        countedDirect.readCounts[idx],
        `computeVisible readCounts[${idx}]`,
      ).toBeLessThanOrEqual(1);
    }
    // Non-vacuity: the 4 diagonal neighbor tiles shared by adjacent quadrants WERE read exactly once
    const sharedDiagonals: readonly Point[] = [
      { x: 6, y: 4 },
      { x: 4, y: 4 },
      { x: 6, y: 6 },
      { x: 4, y: 6 },
    ];
    for (const pt of sharedDiagonals) {
      expect(countedDirect.readCounts[pt.y * width + pt.x]).toBe(1);
    }

    // Same guarantee through updateFloorVisibility
    const countedFloor = makeReadCountingTilesProxy(tiles);
    const baseFloor = makeFloorFromAscii(pillaredRoomRows, origin, {
      visionRadius: radius,
    });
    const proxyFloor: DungeonFloor = {
      ...baseFloor,
      tiles: countedFloor.proxy,
      explored: new Array<boolean>(tiles.length).fill(false),
    };
    const updated = updateFloorVisibility(proxyFloor);
    expect(updated.visible).toEqual(expectedVisible);
    for (let idx = 0; idx < tiles.length; idx++) {
      expect(
        countedFloor.readCounts[idx],
        `updateFloorVisibility readCounts[${idx}]`,
      ).toBeLessThanOrEqual(1);
    }
    for (const pt of sharedDiagonals) {
      expect(countedFloor.readCounts[pt.y * width + pt.x]).toBe(1);
    }
  });

  it('resists TOCTOU flipping tiles Proxy on shared quadrant diagonal (and throwing tiles getter) with bit-exact first-read parity and symmetric LOS', () => {
    const openRows = [
      '#########',
      '#.......#',
      '#.......#',
      '#.......#',
      '#.......#',
      '#.......#',
      '#.......#',
      '#.......#',
      '#########',
    ] as const;
    const { width, height, tiles } = makeGridFromAscii(openRows);
    const origin: Point = { x: 4, y: 4 };
    const radius = 4;
    const neDiagIdx = 3 * width + 5; // (5, 3) visited by both North (q0) and East (q2)
    const behindNeIdx = 2 * width + 6; // (6, 2) behind (5, 3) along NE diagonal

    // Case 1: First read returns 'wall', any 2nd read would flip to 'floor'
    const staticWallTiles = tiles.slice();
    staticWallTiles[neDiagIdx] = 'wall';
    const expectedWallMask = computeVisible(
      width,
      height,
      staticWallTiles,
      origin,
      radius,
    );
    expect(expectedWallMask[behindNeIdx]).toBe(false);

    const flipWallToFloor = makeReadCountingTilesProxy(
      tiles,
      (idx, readNum, baseTile) => {
        if (idx === neDiagIdx) {
          return readNum === 1 ? 'wall' : 'floor';
        }
        return baseTile;
      },
    );
    const maskWallToFloor = computeVisible(
      width,
      height,
      flipWallToFloor.proxy,
      origin,
      radius,
    );
    expect(flipWallToFloor.readCounts[neDiagIdx]).toBe(1);
    expect(maskWallToFloor[behindNeIdx]).toBe(false);
    expect(maskWallToFloor).toEqual(expectedWallMask);

    // Case 2: First read returns 'floor', any 2nd read would flip to 'wall'
    const expectedFloorMask = computeVisible(
      width,
      height,
      tiles,
      origin,
      radius,
    );
    expect(expectedFloorMask[behindNeIdx]).toBe(true);

    const flipFloorToWall = makeReadCountingTilesProxy(
      tiles,
      (idx, readNum, baseTile) => {
        if (idx === neDiagIdx) {
          return readNum === 1 ? 'floor' : 'wall';
        }
        return baseTile;
      },
    );
    const maskFloorToWall = computeVisible(
      width,
      height,
      flipFloorToWall.proxy,
      origin,
      radius,
    );
    expect(flipFloorToWall.readCounts[neDiagIdx]).toBe(1);
    expect(maskFloorToWall[behindNeIdx]).toBe(true);
    expect(maskFloorToWall).toEqual(expectedFloorMask);

    // Case 3: Throwing getter on shared diagonal tile is read once and cached opaque
    const throwingDiag = makeReadCountingTilesProxy(
      tiles,
      (idx, _readNum, baseTile) => {
        if (idx === neDiagIdx) {
          throw new Error('boom-diag-tile');
        }
        return baseTile;
      },
    );
    const maskThrowingDiag = computeVisible(
      width,
      height,
      throwingDiag.proxy,
      origin,
      radius,
    );
    expect(throwingDiag.readCounts[neDiagIdx]).toBe(1);
    expect(maskThrowingDiag).toEqual(expectedWallMask);

    // Case 4: Full mathematical LOS symmetry on a real generated floor
    const genFloor = generateDungeonFloor(makeRng(3805), {
      width: 24,
      height: 18,
      floorIndex: 1,
    });
    const walkablePts: Point[] = [];
    for (let y = 0; y < genFloor.height; y++) {
      for (let x = 0; x < genFloor.width; x++) {
        const t = genFloor.tiles[y * genFloor.width + x];
        if (t === 'floor' || t === 'corridor' || t === 'stairs_down') {
          walkablePts.push({ x, y });
        }
      }
    }
    const sample = walkablePts.slice(0, 35);
    const masks = sample.map((pt) =>
      computeVisible(
        genFloor.width,
        genFloor.height,
        genFloor.tiles,
        pt,
        genFloor.visionRadius,
      ),
    );
    for (let a = 0; a < sample.length; a++) {
      const ptA = sample[a];
      const maskA = masks[a];
      if (ptA === undefined || maskA === undefined) continue;
      for (let b = a + 1; b < sample.length; b++) {
        const ptB = sample[b];
        const maskB = masks[b];
        if (ptB === undefined || maskB === undefined) continue;
        const aSeesB = maskA[ptB.y * genFloor.width + ptB.x] === true;
        const bSeesA = maskB[ptA.y * genFloor.width + ptA.x] === true;
        expect(aSeesB).toBe(bSeesA);
      }
    }
  });

  it('updateFloorVisibility (fov.ts:cloneFloorSafe) preserves own __proto__ without prototype pollution', () => {
    const baseFloor = makeFloorFromAscii(
      ['#####', '#...#', '#####'],
      { x: 1, y: 1 },
      { visionRadius: 4 },
    );
    const pollutedFloor: Record<string, unknown> = {
      ...(baseFloor as unknown as Record<string, unknown>),
    };
    const protoPayload = { polluted: true };
    Object.defineProperty(pollutedFloor, '__proto__', {
      value: protoPayload,
      writable: true,
      enumerable: true,
      configurable: true,
    });

    const next = updateFloorVisibility(
      pollutedFloor as unknown as DungeonFloor,
    );
    const ownProto = Object.prototype.hasOwnProperty.call(next, '__proto__');
    const inheritedPolluted = 'polluted' in (next as unknown as object);
    expect(ownProto).toBe(true);
    expect(inheritedPolluted).toBe(false);
    expect(Object.getPrototypeOf(next)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(next, '__proto__')?.value).toBe(
      protoPayload,
    );
  });
});
