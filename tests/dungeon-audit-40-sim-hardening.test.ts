import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  applyCourtyardHearthVisibility,
  applyPatrolLanternVisibility,
  applySteleBrazierVisibility,
  computeVisible,
  COURTYARD_HEARTH_EMBER_RADIUS,
  COURTYARD_HEARTH_KINDLED_RADIUS,
  COURTYARD_HEARTH_KINDLED_TURNS,
  createCourtyardHearths,
  createPatrolLanterns,
  createSteleBraziers,
  findPath,
  igniteSteleBrazier,
  kindleCourtyardHearth,
  revealSecretRoom,
  STELE_BRAZIER_ALERT_RADIUS,
  STELE_BRAZIER_DURATION_TURNS,
  STELE_BRAZIER_LIGHT_RADIUS,
  type CourtyardHearthNode,
  type DungeonFloor,
  type EncounterNode,
  type PatrolLanternNode,
  type Point,
  type SecretRoomNode,
  type SteleBrazierNode,
  type TileKind,
  type TrapNode,
} from '../src/sim/dungeon';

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
    ...(overrides.traps !== undefined ? { traps: overrides.traps } : {}),
    ...(overrides.secretRooms !== undefined
      ? { secretRooms: overrides.secretRooms }
      : {}),
    visionRadius,
    visible,
    explored,
  };
}

function makeEncounter(
  overrides: Partial<EncounterNode> & {
    readonly id: string;
    readonly pos: Point;
  },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'night_hound',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
    ...(overrides.disengageGraceSteps !== undefined
      ? { disengageGraceSteps: overrides.disengageGraceSteps }
      : {}),
  };
}

function makeSecretRoom(
  overrides: Partial<SecretRoomNode> & {
    readonly id: string;
    readonly crackedWallPos: Point;
    readonly pos: Point;
  },
): SecretRoomNode {
  return {
    id: overrides.id,
    crackedWallPos: overrides.crackedWallPos,
    pos: overrides.pos,
    chamberTiles: overrides.chamberTiles ?? [overrides.pos],
    kind: overrides.kind ?? 'relic_cache',
    revealed: overrides.revealed ?? false,
    claimed: overrides.claimed ?? false,
  };
}

function makeBrazier(
  overrides: Partial<SteleBrazierNode> & {
    readonly id: string;
    readonly pos: Point;
  },
): SteleBrazierNode {
  return {
    id: overrides.id,
    pos: overrides.pos,
    roomId: overrides.roomId ?? 0,
    state: overrides.state ?? 'unlit',
    turnsRemaining: overrides.turnsRemaining ?? 0,
    lightRadius: overrides.lightRadius ?? STELE_BRAZIER_LIGHT_RADIUS,
    alertRadius: overrides.alertRadius ?? STELE_BRAZIER_ALERT_RADIUS,
  };
}

function makeLantern(
  overrides: Partial<PatrolLanternNode> & {
    readonly id: string;
    readonly route: readonly Point[];
  },
): PatrolLanternNode {
  return {
    id: overrides.id,
    route: overrides.route,
    routeIndex: overrides.routeIndex ?? 0,
    lightRadius: overrides.lightRadius ?? 4,
  };
}

function makeHearth(
  overrides: Partial<CourtyardHearthNode> & {
    readonly id: string;
    readonly pos: Point;
  },
): CourtyardHearthNode {
  return {
    id: overrides.id,
    pos: overrides.pos,
    roomId: overrides.roomId ?? 0,
    state: overrides.state ?? 'dim',
    turnsRemaining: overrides.turnsRemaining ?? 0,
    kindledRadius: overrides.kindledRadius ?? COURTYARD_HEARTH_KINDLED_RADIUS,
    emberRadius: overrides.emberRadius ?? COURTYARD_HEARTH_EMBER_RADIUS,
  };
}

function makeReadCountingTilesProxy(
  source: readonly TileKind[],
  reader?: (idx: number, readNum: number, baseTile: TileKind) => TileKind,
): {
  readonly proxy: readonly TileKind[];
  readonly readCounts: number[];
} {
  const readCounts = new Array<number>(source.length).fill(0);
  const proxy = new Proxy(source, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        const idx = Number(prop);
        if (idx >= 0 && idx < source.length) {
          const nextCount = (readCounts[idx] ?? 0) + 1;
          readCounts[idx] = nextCount;
          const baseTile = target[idx] ?? 'wall';
          if (reader !== undefined) {
            return reader(idx, nextCount, baseTile);
          }
          return baseTile;
        }
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, readCounts };
}

function makeOneShotTilesProxy(source: readonly TileKind[], label: string): {
  readonly proxy: readonly TileKind[];
  readonly readCounts: number[];
} {
  return makeReadCountingTilesProxy(source, (idx, readNum, baseTile) => {
    if (readNum >= 2) {
      throw new Error(`unexpected-second-read-${label}-tiles[${idx}]`);
    }
    return baseTile;
  });
}

function expectEveryTileReadAtMostOnce(
  readCounts: readonly number[],
  label: string,
): void {
  for (let i = 0; i < readCounts.length; i++) {
    expect(readCounts[i], `${label} readCounts[${i}]`).toBeLessThanOrEqual(1);
  }
}

describe('[WORLD-AUD-40.1][P1] Tri-state walkCache & single-read tiles across findPath, alertEncountersNear, and advanceEncounters', () => {
  const openHallRows = [
    '###########',
    '#.........#',
    '#...#.#...#',
    '#.........#',
    '###########',
  ] as const;

  it('findPath reads every tiles[idx] <= 1x: 1-shot goal/start Proxy succeeds (both from!==to and from===to) and blocked trap/POI tiles are not re-read', () => {
    const trap: TrapNode = {
      id: 'trap-center',
      kind: 'spike_plate',
      pos: { x: 5, y: 2 },
      triggered: false,
      disarmed: false,
      visible: true,
    };
    const baseFloor = makeFloorFromAscii(
      openHallRows,
      { x: 1, y: 2 },
      { traps: [trap], stairsPos: { x: 9, y: 3 } },
    );
    const from: Point = { x: 1, y: 2 };
    const to: Point = { x: 9, y: 2 };
    const baseline = findPath(baseFloor, from, to, {
      avoidTraps: true,
      avoidStaticPois: true,
    });
    expect(baseline).not.toBeNull();
    expect(baseline?.[0]).toEqual(from);
    expect(baseline?.[baseline.length - 1]).toEqual(to);

    const oneShot = makeOneShotTilesProxy(baseFloor.tiles, 'findPath');
    const proxyFloor: DungeonFloor = { ...baseFloor, tiles: oneShot.proxy };
    const actual = findPath(proxyFloor, from, to, {
      avoidTraps: true,
      avoidStaticPois: true,
    });
    expect(actual).toEqual(baseline);
    expectEveryTileReadAtMostOnce(oneShot.readCounts, 'findPath');
    const goalIdx = to.y * baseFloor.width + to.x;
    const trapIdx = trap.pos.y * baseFloor.width + trap.pos.x;
    expect(oneShot.readCounts[goalIdx]).toBe(1);
    expect(oneShot.readCounts[trapIdx]).toBeLessThanOrEqual(1);

    // Same-tile start===goal must read tiles[startIdx] strictly 1x (not 2x)
    const oneShotSame = makeOneShotTilesProxy(baseFloor.tiles, 'findPath-same');
    const sameRes = findPath(
      { ...baseFloor, tiles: oneShotSame.proxy },
      from,
      from,
    );
    expect(sameRes).toEqual([from]);
    expect(oneShotSame.readCounts[from.y * baseFloor.width + from.x]).toBe(1);
    expectEveryTileReadAtMostOnce(oneShotSame.readCounts, 'findPath-same');
  });

  it('findPath resists TOCTOU wall flip (wall -> floor on read #2) without tunneling through solid walls', () => {
    // Corner-wall layout: tile (4, 2) is a solid wall separating left & right chambers that
    // borders walkable (4, 1) and (3, 2) on the left side -> BFS probes (4, 2) twice and,
    // without walkCache, tunnels straight into the sealed right chamber on read #2!
    const cornerSealedRows = [
      '#########',
      '#....#..#',
      '#...#...#',
      '#..##...#',
      '#########',
    ] as const;
    const baseFloor = makeFloorFromAscii(cornerSealedRows, { x: 3, y: 1 });
    const from: Point = { x: 3, y: 1 };
    const to: Point = { x: 6, y: 2 };
    expect(findPath(baseFloor, from, to)).toBeNull();

    const barrierFlip = makeReadCountingTilesProxy(
      baseFloor.tiles,
      (_idx, readNum, baseTile) => {
        if (baseTile === 'wall' && readNum >= 2) {
          return 'floor';
        }
        return baseTile;
      },
    );
    const result = findPath({ ...baseFloor, tiles: barrierFlip.proxy }, from, to);
    expect(result).toBeNull();
    expectEveryTileReadAtMostOnce(barrierFlip.readCounts, 'findPath-wall-flip');
    expect(barrierFlip.readCounts[2 * baseFloor.width + 4]).toBe(1);

    // Also verify detour wall-pinch room where wall cell borders 3+ walkable tiles on same side:
    const pillarDetourRows = [
      '#########',
      '#.......#',
      '#...#...#',
      '#...#...#',
      '#...#...#',
      '#.......#',
      '#########',
    ] as const;
    const detourBase = makeFloorFromAscii(pillarDetourRows, { x: 3, y: 3 });
    const dFrom: Point = { x: 3, y: 3 };
    const dTo: Point = { x: 5, y: 3 };
    const expectedDetour = findPath(detourBase, dFrom, dTo);
    expect(expectedDetour).not.toBeNull();
    // True shortest detour goes around (4, 2..4) -> length >= 7 (6 steps), NEVER 3 (2 steps through (4,3))
    expect(expectedDetour?.length ?? 0).toBeGreaterThanOrEqual(7);

    const detourFlip = makeReadCountingTilesProxy(
      detourBase.tiles,
      (_idx, readNum, baseTile) => {
        if (baseTile === 'wall' && readNum >= 2) {
          return 'floor';
        }
        return baseTile;
      },
    );
    const actualDetour = findPath(
      { ...detourBase, tiles: detourFlip.proxy },
      dFrom,
      dTo,
    );
    expect(actualDetour).toEqual(expectedDetour);
    expectEveryTileReadAtMostOnce(detourFlip.readCounts, 'findPath-detour-flip');
  });

  it('alertEncountersNear (computeWalkDistances) blocks wall TOCTOU tunneling and handles 1-shot tiles Proxy', () => {
    // Wall pillar at (4, 2..4) borders walkable tiles on BOTH left and right and top/bottom;
    // solid barrier rows seal right chamber completely from origin (3, 3) with a 1-tile wall at x=4
    // whose top/bottom cells border walkable cells in a U-pocket so BFS probes wall cells >= 2x!
    const uPocketRows = [
      '#########',
      '#...#...#',
      '#.#.#...#',
      '#...#...#',
      '#########',
    ] as const;
    const sealedEnc = makeEncounter({
      id: 'enc-behind-wall',
      pos: { x: 5, y: 2 },
      aiState: 'idle',
    });
    const baseSealed = makeFloorFromAscii(
      uPocketRows,
      { x: 1, y: 1 },
      { encounters: [sealedEnc], stairsPos: { x: 7, y: 3 } },
    );
    // Wall (2, 2) borders walkable (1, 2), (2, 1), (3, 2), (2, 3) -> 4 walkable neighbors!
    // Wall (4, 2) borders walkable (3, 2) and on the other side (5, 2) — and wall (4, 1) borders (3, 1), etc.
    // Let's also test an L-bend where a solid separating wall borders 2 walkable tiles on the origin side!
    const lBendSealedRows = [
      '#########',
      '#....#..#',
      '#...##..#',
      '#...#...#',
      '#########',
    ] as const;
    const lBendEnc = makeEncounter({
      id: 'enc-behind-lbend-wall',
      pos: { x: 6, y: 2 },
      aiState: 'idle',
    });
    const lBendBase = makeFloorFromAscii(
      lBendSealedRows,
      { x: 1, y: 1 },
      { encounters: [lBendEnc], stairsPos: { x: 7, y: 3 } },
    );
    // Wall at (4, 2) borders walkable (3, 2) AND (4, 1) on the origin side (2 walkable neighbors)!
    // If (4, 2) flips 'wall' -> 'floor' on read #2, BFS tunnels into (4, 2) -> (5, 2)... wait (5, 2) is wall,
    // so let's make (4, 2) the thin 1-tile corner wall between origin side {(4, 1), (3, 2)} and right chamber {(5, 2), (4, 3)}!
    const cornerTunnelRows = [
      '#########',
      '#....#..#',
      '#...#...#',
      '#..##...#',
      '#########',
    ] as const;
    // Look at tile (4, 2): left=(3,2) is floor, up=(4,1) is floor (BOTH reachable from origin (3,1)!),
    // right=(5,2) is floor (right chamber where encounter sits at (6,2)!), down=(4,3) is floor (right chamber!).
    // So (4, 2) is a solid corner wall separating left & right chambers that gets probed from BOTH (4, 1) and (3, 2)!
    const tunnelEnc = makeEncounter({
      id: 'enc-corner-sealed',
      pos: { x: 6, y: 2 },
      aiState: 'idle',
    });
    const tunnelBase = makeFloorFromAscii(
      cornerTunnelRows,
      { x: 1, y: 1 },
      { encounters: [tunnelEnc], stairsPos: { x: 7, y: 3 } },
    );
    const origin: Point = { x: 3, y: 1 };
    expect(alertEncountersNear(tunnelBase, origin, 5).alertedIds).toEqual([]);

    const wallFlipProxy = makeReadCountingTilesProxy(
      tunnelBase.tiles,
      (_idx, readNum, baseTile) => {
        if (baseTile === 'wall' && readNum >= 2) {
          return 'floor';
        }
        return baseTile;
      },
    );
    const flipRes = alertEncountersNear(
      { ...tunnelBase, tiles: wallFlipProxy.proxy },
      origin,
      5,
    );
    expect(flipRes.alertedIds).toEqual([]);
    expectEveryTileReadAtMostOnce(
      wallFlipProxy.readCounts,
      'alertEncountersNear-wall-flip',
    );
    // Non-vacuity: separating corner wall (4, 2) WAS probed exactly once
    expect(wallFlipProxy.readCounts[2 * tunnelBase.width + 4]).toBe(1);

    // Reachable encounter with 1-shot Proxy on every tile alerts cleanly and preserves tiles ref
    const reachableEnc = makeEncounter({
      id: 'enc-reachable',
      pos: { x: 3, y: 3 },
      aiState: 'idle',
    });
    const openBase = makeFloorFromAscii(
      openHallRows,
      { x: 1, y: 1 },
      { encounters: [reachableEnc], stairsPos: { x: 9, y: 3 } },
    );
    const baselineAlert = alertEncountersNear(openBase, { x: 5, y: 2 }, 5);
    expect(baselineAlert.alertedIds).toEqual(['enc-reachable']);

    const oneShotAlert = makeOneShotTilesProxy(openBase.tiles, 'alertEncountersNear');
    const proxyOpenFloor: DungeonFloor = {
      ...openBase,
      tiles: oneShotAlert.proxy,
    };
    const actualAlert = alertEncountersNear(proxyOpenFloor, { x: 5, y: 2 }, 5);
    expect(actualAlert.alertedIds).toEqual(['enc-reachable']);
    expect(actualAlert.floor.tiles).toBe(oneShotAlert.proxy);
    expectEveryTileReadAtMostOnce(
      oneShotAlert.readCounts,
      'alertEncountersNear-1shot',
    );

    // Silence unused base helpers check by asserting sealed baselines remain 0
    expect(alertEncountersNear(baseSealed, { x: 1, y: 2 }, 5).alertedIds).toEqual([]);
    expect(alertEncountersNear(lBendBase, { x: 3, y: 2 }, 5).alertedIds).toEqual([]);
  });

  it('advanceEncounters reads every floor.tiles[idx] <= 1x across playerLos, echoPlayerLos, fullLos, and multiple findPathInternal calls', () => {
    // 5F floor (baseVisionRadius = 7, aggroRadiusDelta = +1 -> echoLosRadius = 8)
    // Exercises:
    //  1. enc-idle-spot: idle within visionRadius 7 (triggers playerLos)
    //  2. enc-idle-echo: idle at dist 8 (> visionRadius 7, <= echoLosRadius 8, triggers echoPlayerLos)
    //  3. enc-chasing-1 & enc-chasing-2: chasing (triggers multiple findPathInternal calls + reroute)
    //  4. enc-leash-deaggro: chasing beyond leashRadius behind a wall (triggers fullLos + leashPath)
    const arenaRows = [
      '########################',
      '#......................#',
      '#................#.....#',
      '#................#.....#',
      '#................#.....#',
      '########################',
    ] as const;
    const playerPos: Point = { x: 2, y: 2 };
    const encIdleSpot = makeEncounter({
      id: 'enc-idle-spot',
      pos: { x: 6, y: 2 },
      aiState: 'idle',
      aggroRadius: 6,
    });
    const encIdleEcho = makeEncounter({
      id: 'enc-idle-echo',
      pos: { x: 10, y: 2 },
      aiState: 'idle',
      aggroRadius: 8,
    });
    const encChasing1 = makeEncounter({
      id: 'enc-chasing-1',
      pos: { x: 5, y: 3 },
      aiState: 'chasing',
      aggroRadius: 6,
    });
    const encChasing2 = makeEncounter({
      id: 'enc-chasing-2',
      pos: { x: 6, y: 3 },
      aiState: 'chasing',
      aggroRadius: 6,
    });
    const encLeash = makeEncounter({
      id: 'enc-leash-deaggro',
      pos: { x: 21, y: 3 },
      aiState: 'chasing',
      aggroRadius: 6,
    });

    const baseFloor = makeFloorFromAscii(arenaRows, playerPos, {
      floorIndex: 5,
      visionRadius: 7,
      stairsPos: { x: 22, y: 4 },
      encounters: [
        encIdleSpot,
        encIdleEcho,
        encChasing1,
        encChasing2,
        encLeash,
      ],
    });
    const baseline = advanceEncounters(baseFloor);
    expect(baseline.movedEncounters.length).toBeGreaterThanOrEqual(2);
    expect(
      baseline.floor.encounters.find((e) => e.id === 'enc-idle-spot')?.aiState,
    ).toBe('chasing');
    expect(
      baseline.floor.encounters.find((e) => e.id === 'enc-idle-echo')?.aiState,
    ).toBe('chasing');
    expect(
      baseline.floor.encounters.find((e) => e.id === 'enc-leash-deaggro')
        ?.aiState,
    ).toBe('idle');

    // 1-shot Proxy on every floor.tiles[idx]: throws if ANY index is read >= 2x
    const oneShot = makeOneShotTilesProxy(baseFloor.tiles, 'advanceEncounters');
    const proxyFloor: DungeonFloor = { ...baseFloor, tiles: oneShot.proxy };
    const actual = advanceEncounters(proxyFloor);
    expect(actual.movedEncounters).toEqual(baseline.movedEncounters);
    expect(actual.floor.encounters).toEqual(baseline.floor.encounters);
    expect(actual.floor.tiles).toBe(oneShot.proxy);
    expectEveryTileReadAtMostOnce(oneShot.readCounts, 'advanceEncounters-1shot');

    // Wall-flip TOCTOU Proxy on advanceEncounters: separating wall flipping to floor on read #2
    // must NOT let the chasing encounter behind a solid wall tunnel or wake!
    const sealedChaseRows = [
      '#########',
      '#....#..#',
      '#...#...#',
      '#..##...#',
      '#########',
    ] as const;
    const encChasingBehindWall = makeEncounter({
      id: 'enc-chasing-sealed',
      pos: { x: 6, y: 2 },
      aiState: 'chasing',
      aggroRadius: 6,
    });
    const sealedChaseBase = makeFloorFromAscii(
      sealedChaseRows,
      { x: 3, y: 1 },
      { encounters: [encChasingBehindWall], stairsPos: { x: 1, y: 3 } },
    );
    expect(advanceEncounters(sealedChaseBase).movedEncounters).toEqual([]);

    const flipChase = makeReadCountingTilesProxy(
      sealedChaseBase.tiles,
      (_idx, readNum, baseTile) => {
        if (baseTile === 'wall' && readNum >= 2) {
          return 'floor';
        }
        return baseTile;
      },
    );
    const flipChaseRes = advanceEncounters({
      ...sealedChaseBase,
      tiles: flipChase.proxy,
    });
    expect(flipChaseRes.movedEncounters).toEqual([]);
    expectEveryTileReadAtMostOnce(
      flipChase.readCounts,
      'advanceEncounters-wall-flip',
    );
  });
});

describe('[WORLD-AUD-40.2][P1] revealSecretRoom reads every gridTiles[i] <= 1x, avoids 1-shot wall lock, and blocks sr0 TOCTOU soft-lock', () => {
  const twoSecretRows = [
    '###########',
    '#..#......#',
    '#..#......#',
    '#..#......#',
    '###########',
  ] as const;

  it('1-shot Proxy on all floor.tiles[i] does not lock sr1 when revealing by id or by crackedWallPos', () => {
    const sr0 = makeSecretRoom({
      id: 'sr-0',
      crackedWallPos: { x: 3, y: 1 },
      pos: { x: 5, y: 1 },
      chamberTiles: [{ x: 4, y: 1 }, { x: 5, y: 1 }],
      revealed: false,
      claimed: false,
    });
    const sr1 = makeSecretRoom({
      id: 'sr-1',
      crackedWallPos: { x: 3, y: 3 },
      pos: { x: 5, y: 3 },
      chamberTiles: [{ x: 4, y: 3 }, { x: 5, y: 3 }],
      revealed: false,
      claimed: false,
    });
    const baseFloor = makeFloorFromAscii(
      twoSecretRows,
      { x: 1, y: 2 },
      { secretRooms: [sr0, sr1], stairsPos: { x: 9, y: 2 } },
    );
    const wallIdx0 = 1 * baseFloor.width + 3;
    const wallIdx1 = 3 * baseFloor.width + 3;

    const baselineById = revealSecretRoom(baseFloor, 'sr-1');
    expect(baselineById.revealed).toBe(true);
    expect(baselineById.secretRoomId).toBe('sr-1');

    // Reveal sr-1 by ID under 1-shot Proxy on every tile
    const oneShotId = makeOneShotTilesProxy(baseFloor.tiles, 'reveal-byId');
    const resById = revealSecretRoom(
      { ...baseFloor, tiles: oneShotId.proxy },
      'sr-1',
    );
    expect(resById.revealed).toBe(true);
    expect(resById.secretRoomId).toBe('sr-1');
    expect(resById.floor.tiles[wallIdx1]).toBe('floor');
    expect(resById.floor.tiles[wallIdx0]).toBe('wall');
    expect(resById.floor.tiles).toEqual(baselineById.floor.tiles);
    expect(resById.floor.visible).toEqual(baselineById.floor.visible);
    expect(oneShotId.readCounts[wallIdx1]).toBe(1);
    expect(oneShotId.readCounts[wallIdx0]).toBe(1);
    expectEveryTileReadAtMostOnce(oneShotId.readCounts, 'reveal-byId');

    // Reveal sr-1 by crackedWallPos Point under 1-shot Proxy on every tile
    const oneShotPos = makeOneShotTilesProxy(baseFloor.tiles, 'reveal-byPos');
    const resByPos = revealSecretRoom(
      { ...baseFloor, tiles: oneShotPos.proxy },
      { x: 3, y: 3 },
    );
    expect(resByPos.revealed).toBe(true);
    expect(resByPos.secretRoomId).toBe('sr-1');
    expect(resByPos.floor.tiles[wallIdx1]).toBe('floor');
    expect(resByPos.floor.tiles[wallIdx0]).toBe('wall');
    expect(resByPos.floor.tiles).toEqual(baselineById.floor.tiles);
    expect(oneShotPos.readCounts[wallIdx1]).toBe(1);
    expect(oneShotPos.readCounts[wallIdx0]).toBe(1);
    expectEveryTileReadAtMostOnce(oneShotPos.readCounts, 'reveal-byPos');
  });

  it('TOCTOU wall -> floor flip on earlier non-matching sr0 crackedWallPos does NOT soft-lock sr0', () => {
    const sr0 = makeSecretRoom({
      id: 'sr-0',
      crackedWallPos: { x: 3, y: 1 },
      pos: { x: 5, y: 1 },
      revealed: false,
      claimed: false,
    });
    const sr1 = makeSecretRoom({
      id: 'sr-1',
      crackedWallPos: { x: 3, y: 3 },
      pos: { x: 5, y: 3 },
      revealed: false,
      claimed: false,
    });
    const baseFloor = makeFloorFromAscii(
      twoSecretRows,
      { x: 1, y: 2 },
      { secretRooms: [sr0, sr1], stairsPos: { x: 9, y: 2 } },
    );
    const wallIdx0 = 1 * baseFloor.width + 3;
    const wallIdx1 = 3 * baseFloor.width + 3;

    const toctouTiles = makeReadCountingTilesProxy(
      baseFloor.tiles,
      (idx, readNum, baseTile) => {
        if (idx === wallIdx0 && readNum >= 2) {
          return 'floor';
        }
        if (idx === wallIdx1 && readNum >= 2) {
          throw new Error('boom-sr1-second-read');
        }
        return baseTile;
      },
    );
    const res1 = revealSecretRoom(
      { ...baseFloor, tiles: toctouTiles.proxy },
      'sr-1',
    );
    expect(res1.revealed).toBe(true);
    expect(res1.secretRoomId).toBe('sr-1');
    expect(res1.floor.tiles[wallIdx1]).toBe('floor');
    // sr0's cracked wall MUST stay 'wall' (not flipped to 'floor')
    expect(res1.floor.tiles[wallIdx0]).toBe('wall');
    expect(toctouTiles.readCounts[wallIdx0]).toBe(1);
    expect(toctouTiles.readCounts[wallIdx1]).toBe(1);
    expectEveryTileReadAtMostOnce(toctouTiles.readCounts, 'reveal-sr0-toctou');

    // Follow-up reveal of sr-0 MUST succeed (proving sr-0 was NOT permanently soft-locked)
    const res0 = revealSecretRoom(res1.floor, 'sr-0');
    expect(res0.revealed).toBe(true);
    expect(res0.secretRoomId).toBe('sr-0');
    expect(res0.floor.tiles[wallIdx0]).toBe('floor');
  });

  it('memoizes duplicate-matching non-wall tile reads and fails closed on throwing tile without re-reading', () => {
    const srDupNonWall = makeSecretRoom({
      id: 'sr-dup',
      crackedWallPos: { x: 2, y: 1 }, // floor tile, not wall
      pos: { x: 5, y: 1 },
      revealed: false,
      claimed: false,
    });
    const srDupValid = makeSecretRoom({
      id: 'sr-dup',
      crackedWallPos: { x: 3, y: 3 },
      pos: { x: 5, y: 3 },
      revealed: false,
      claimed: false,
    });
    const baseFloor = makeFloorFromAscii(
      twoSecretRows,
      { x: 1, y: 2 },
      { secretRooms: [srDupNonWall, srDupValid], stairsPos: { x: 9, y: 2 } },
    );
    const nonWallIdx = 1 * baseFloor.width + 2;
    const validWallIdx = 3 * baseFloor.width + 3;

    const dupProxy = makeReadCountingTilesProxy(
      baseFloor.tiles,
      (idx, readNum, baseTile) => {
        if (idx === nonWallIdx) {
          return readNum === 1 ? 'corridor' : 'wall';
        }
        if (readNum >= 2) {
          throw new Error(`unexpected-second-read-dup[${idx}]`);
        }
        return baseTile;
      },
    );
    const resDup = revealSecretRoom(
      { ...baseFloor, tiles: dupProxy.proxy },
      'sr-dup',
    );
    expect(resDup.revealed).toBe(true);
    expect(resDup.floor.tiles[nonWallIdx]).toBe('corridor');
    expect(resDup.floor.tiles[validWallIdx]).toBe('floor');
    expect(dupProxy.readCounts[nonWallIdx]).toBe(1);
    expect(dupProxy.readCounts[validWallIdx]).toBe(1);
    expectEveryTileReadAtMostOnce(dupProxy.readCounts, 'reveal-dup-memo');

    // Throwing read on earlier matching non-wall slot fails closed without re-reading
    const throwProxy = makeReadCountingTilesProxy(
      baseFloor.tiles,
      (idx, readNum, baseTile) => {
        if (idx === nonWallIdx) {
          throw new Error('boom-nonwall');
        }
        if (readNum >= 2) {
          throw new Error(`unexpected-second-read-throw[${idx}]`);
        }
        return baseTile;
      },
    );
    const throwFloor: DungeonFloor = { ...baseFloor, tiles: throwProxy.proxy };
    const resThrow = revealSecretRoom(throwFloor, 'sr-dup');
    expect(resThrow.revealed).toBe(false);
    expect(resThrow.floor).toBe(throwFloor);
    expect(throwProxy.readCounts[nonWallIdx]).toBe(1);
    expectEveryTileReadAtMostOnce(throwProxy.readCounts, 'reveal-throw-memo');
  });
});

describe('[WORLD-AUD-40.3][P1] Single-read tiles snapshot across themes.ts visibility, ignition, and kindling functions', () => {
  const visionArenaRows = [
    '#############',
    '#.....#.....#',
    '#.....#.....#',
    '#...........#',
    '#.....#.....#',
    '#.....#.....#',
    '#############',
  ] as const;

  it('applySteleBrazierVisibility reads every floor.tiles[idx] <= 1x, prevents 1-shot vision erasure, and blocks wall TOCTOU leak', () => {
    const playerPos: Point = { x: 2, y: 3 };
    const b1 = makeBrazier({
      id: 'brazier-1',
      pos: { x: 5, y: 3 }, // inside player's visionRadius=5 -> read in player FOV AND isWalkableAt + brazier FOV!
      state: 'lit',
      turnsRemaining: STELE_BRAZIER_DURATION_TURNS,
      lightRadius: 4,
    });
    const b2 = makeBrazier({
      id: 'brazier-2',
      pos: { x: 8, y: 3 },
      state: 'lit',
      turnsRemaining: STELE_BRAZIER_DURATION_TURNS,
      lightRadius: 4,
    });
    const baseFloor = makeFloorFromAscii(visionArenaRows, playerPos, {
      floorIndex: 2,
      visionRadius: 5,
      visible: new Array<boolean>(13 * 7).fill(false),
      explored: new Array<boolean>(13 * 7).fill(false),
    });
    const baseline = applySteleBrazierVisibility(baseFloor, [b1, b2]);
    // (9, 3) is distance 7 from playerPos (outside player visionRadius=5) and illuminated by b1 (dist 4)
    const b1OnlyTileIdx = 3 * baseFloor.width + 9;
    const b2FarTileIdx = 1 * baseFloor.width + 10;
    expect(baseline.visible[b1OnlyTileIdx]).toBe(true);
    expect(baseline.visible[b2FarTileIdx]).toBe(true);

    // 1-shot Proxy on b1's tile ONLY (plus all tiles) must NOT erase b1's illumination!
    const oneShotSolo = makeOneShotTilesProxy(
      baseFloor.tiles,
      'applySteleBrazierVisibility-solo',
    );
    const soloBaseline = applySteleBrazierVisibility(baseFloor, [b1]);
    expect(soloBaseline.visible[b1OnlyTileIdx]).toBe(true);
    const soloActual = applySteleBrazierVisibility(
      { ...baseFloor, tiles: oneShotSolo.proxy },
      [b1],
    );
    expect(soloActual.visible[b1OnlyTileIdx]).toBe(true);
    expect(soloActual.visible).toEqual(soloBaseline.visible);
    expectEveryTileReadAtMostOnce(
      oneShotSolo.readCounts,
      'applySteleBrazierVisibility-solo',
    );

    const oneShot = makeOneShotTilesProxy(
      baseFloor.tiles,
      'applySteleBrazierVisibility',
    );
    const proxyFloor: DungeonFloor = { ...baseFloor, tiles: oneShot.proxy };
    const actual = applySteleBrazierVisibility(proxyFloor, [b1, b2]);
    expect(actual.visible).toEqual(baseline.visible);
    expect(actual.explored).toEqual(baseline.explored);
    expect(actual.tiles).toBe(oneShot.proxy);
    expectEveryTileReadAtMostOnce(
      oneShot.readCounts,
      'applySteleBrazierVisibility-1shot',
    );

    // Wall-flip TOCTOU on separating wall (6, 1..2): must NOT bleed brazier light through wall
    const sealedVisRows = [
      '###########',
      '#....#....#',
      '#....#....#',
      '#....#....#',
      '###########',
    ] as const;
    const sealedFloor = makeFloorFromAscii(
      sealedVisRows,
      { x: 1, y: 2 },
      {
        floorIndex: 2,
        visionRadius: 4,
        visible: new Array<boolean>(11 * 5).fill(false),
        explored: new Array<boolean>(11 * 5).fill(false),
      },
    );
    const bLeft = makeBrazier({
      id: 'b-left',
      pos: { x: 3, y: 2 },
      state: 'lit',
      turnsRemaining: STELE_BRAZIER_DURATION_TURNS,
      lightRadius: 5,
    });
    const sealedBaseline = applySteleBrazierVisibility(sealedFloor, [bLeft]);
    expect(sealedBaseline.visible[2 * sealedFloor.width + 7]).toBe(false);

    const wallFlip = makeReadCountingTilesProxy(
      sealedFloor.tiles,
      (_idx, readNum, baseTile) => {
        if (baseTile === 'wall' && readNum >= 2) {
          return 'floor';
        }
        return baseTile;
      },
    );
    const flipActual = applySteleBrazierVisibility(
      { ...sealedFloor, tiles: wallFlip.proxy },
      [bLeft],
    );
    expect(flipActual.visible).toEqual(sealedBaseline.visible);
    expect(flipActual.visible[2 * sealedFloor.width + 7]).toBe(false);
    expectEveryTileReadAtMostOnce(
      wallFlip.readCounts,
      'applySteleBrazierVisibility-wall-flip',
    );
  });

  it('igniteSteleBrazier reads every floor.tiles[idx] <= 1x, blocks 1-shot 0-alert freebie & vision erasure, and blocks alert wall tunneling', () => {
    // Clean sealed-corner layout so right chamber is 100% sealed from left:
    const igniteSealedRows = [
      '#############',
      '#......#....#',
      '#.....#.....#',
      '#....##.....#',
      '#....#......#',
      '#############',
    ] as const;
    // Tile (6, 2) is a corner wall bordering walkable (5, 2) and (6, 1) on left side,
    // and walkable (7, 2) on right side!
    const targetBrazier = makeBrazier({
      id: 'b-target',
      pos: { x: 4, y: 2 },
      state: 'unlit',
      turnsRemaining: 0,
      lightRadius: 4,
      alertRadius: 6,
    });
    const litSibling = makeBrazier({
      id: 'b-lit-sibling',
      pos: { x: 2, y: 4 },
      state: 'lit',
      turnsRemaining: 4,
      lightRadius: 3,
      alertRadius: 6,
    });
    const encReachable = makeEncounter({
      id: 'enc-reachable',
      pos: { x: 3, y: 1 },
      aiState: 'idle',
    });
    const encWallSealed = makeEncounter({
      id: 'enc-wall-sealed',
      pos: { x: 8, y: 2 }, // Manhattan 4 <= alertRadius 6, behind sealed corner wall!
      aiState: 'idle',
    });
    const baseFloor = makeFloorFromAscii(
      igniteSealedRows,
      { x: 1, y: 4 },
      {
        floorIndex: 2,
        visionRadius: 4,
        encounters: [encReachable, encWallSealed],
        stairsPos: { x: 11, y: 4 },
        visible: new Array<boolean>(13 * 6).fill(false),
        explored: new Array<boolean>(13 * 6).fill(false),
      },
    );
    const baseline = igniteSteleBrazier(
      baseFloor,
      [targetBrazier, litSibling],
      targetBrazier.pos,
    );
    expect(baseline.ignitedId).toBe('b-target');
    expect(baseline.alertedIds).toEqual(['enc-reachable']);
    const bFarVisIdx = 1 * baseFloor.width + 6; // illuminated by ignited b-target (not player)
    expect(baseline.floor.visible[bFarVisIdx]).toBe(true);
    expect(baseline.floor.visible[2 * baseFloor.width + 8]).toBe(false);

    // 1-shot Proxy on every floor.tiles[idx]: MUST alert enc-reachable AND apply full vision
    const oneShot = makeOneShotTilesProxy(baseFloor.tiles, 'igniteSteleBrazier');
    const proxyFloor: DungeonFloor = { ...baseFloor, tiles: oneShot.proxy };
    const actual = igniteSteleBrazier(
      proxyFloor,
      [targetBrazier, litSibling],
      targetBrazier.pos,
    );
    expect(actual.ignitedId).toBe('b-target');
    expect(actual.alertedIds).toEqual(['enc-reachable']);
    expect(actual.floor.encounters).toEqual(baseline.floor.encounters);
    expect(actual.floor.visible).toEqual(baseline.floor.visible);
    expect(actual.floor.explored).toEqual(baseline.floor.explored);
    expect(actual.floor.tiles).toBe(oneShot.proxy);
    expectEveryTileReadAtMostOnce(
      oneShot.readCounts,
      'igniteSteleBrazier-1shot',
    );

    // Wall-flip TOCTOU Proxy: separating corner wall flipping to 'floor' on read #2
    // MUST NOT tunnel alert into enc-wall-sealed OR leak vision into right chamber!
    const wallFlip = makeReadCountingTilesProxy(
      baseFloor.tiles,
      (_idx, readNum, baseTile) => {
        if (baseTile === 'wall' && readNum >= 2) {
          return 'floor';
        }
        return baseTile;
      },
    );
    const flipActual = igniteSteleBrazier(
      { ...baseFloor, tiles: wallFlip.proxy },
      [targetBrazier, litSibling],
      targetBrazier.pos,
    );
    expect(flipActual.ignitedId).toBe('b-target');
    expect(flipActual.alertedIds).toEqual(['enc-reachable']);
    expect(flipActual.floor.visible).toEqual(baseline.floor.visible);
    expect(flipActual.floor.visible[2 * baseFloor.width + 8]).toBe(false);
    expectEveryTileReadAtMostOnce(
      wallFlip.readCounts,
      'igniteSteleBrazier-wall-flip',
    );
  });

  it('applyPatrolLanternVisibility reads every floor.tiles[idx] <= 1x, prevents 1-shot lantern erasure, and blocks wall TOCTOU leak', () => {
    const playerPos: Point = { x: 2, y: 3 };
    const l1 = makeLantern({
      id: 'lantern-1',
      route: [{ x: 5, y: 3 }, { x: 6, y: 3 }],
      routeIndex: 0,
      lightRadius: 4,
    });
    const l2 = makeLantern({
      id: 'lantern-2',
      route: [{ x: 8, y: 3 }, { x: 9, y: 3 }],
      routeIndex: 0,
      lightRadius: 4,
    });
    const baseFloor = makeFloorFromAscii(visionArenaRows, playerPos, {
      floorIndex: 3,
      visionRadius: 5,
      visible: new Array<boolean>(13 * 7).fill(false),
      explored: new Array<boolean>(13 * 7).fill(false),
    });
    const l1OnlyTileIdx = 3 * baseFloor.width + 9;
    const soloBaseline = applyPatrolLanternVisibility(baseFloor, [l1]);
    expect(soloBaseline.visible[l1OnlyTileIdx]).toBe(true);
    const oneShotSolo = makeOneShotTilesProxy(
      baseFloor.tiles,
      'applyPatrolLanternVisibility-solo',
    );
    const soloActual = applyPatrolLanternVisibility(
      { ...baseFloor, tiles: oneShotSolo.proxy },
      [l1],
    );
    expect(soloActual.visible[l1OnlyTileIdx]).toBe(true);
    expect(soloActual.visible).toEqual(soloBaseline.visible);
    expectEveryTileReadAtMostOnce(
      oneShotSolo.readCounts,
      'applyPatrolLanternVisibility-solo',
    );

    const baseline = applyPatrolLanternVisibility(baseFloor, [l1, l2]);
    expect(baseline.visible[1 * baseFloor.width + 10]).toBe(true);

    const oneShot = makeOneShotTilesProxy(
      baseFloor.tiles,
      'applyPatrolLanternVisibility',
    );
    const proxyFloor: DungeonFloor = { ...baseFloor, tiles: oneShot.proxy };
    const actual = applyPatrolLanternVisibility(proxyFloor, [l1, l2]);
    expect(actual.visible).toEqual(baseline.visible);
    expect(actual.explored).toEqual(baseline.explored);
    expect(actual.tiles).toBe(oneShot.proxy);
    expectEveryTileReadAtMostOnce(
      oneShot.readCounts,
      'applyPatrolLanternVisibility-1shot',
    );

    // Non-vacuous sealed-wall TOCTOU check: wall at x=5 sits inside BOTH player (2,2) r=4 AND lantern (3,2) r=4 FOV,
    // sealing off right chamber (7,2) so a wall->floor flip on read #2 would genuinely bleed light pre-patch!
    const sealedLanternRows = [
      '###########',
      '#....#....#',
      '#....#....#',
      '#....#....#',
      '###########',
    ] as const;
    const sealedLanternFloor = makeFloorFromAscii(
      sealedLanternRows,
      { x: 2, y: 2 },
      {
        floorIndex: 3,
        visionRadius: 4,
        stairsPos: { x: 1, y: 1 },
        visible: new Array<boolean>(11 * 5).fill(false),
        explored: new Array<boolean>(11 * 5).fill(false),
      },
    );
    const sealedLantern: PatrolLanternNode = {
      id: 'pl-sealed',
      route: [{ x: 3, y: 2 }, { x: 3, y: 1 }],
      routeIndex: 0,
      lightRadius: 4,
    };
    const sealedBaseline = applyPatrolLanternVisibility(sealedLanternFloor, [sealedLantern]);
    expect(sealedBaseline.visible[2 * sealedLanternFloor.width + 7]).toBe(false);

    const wallFlip = makeReadCountingTilesProxy(
      sealedLanternFloor.tiles,
      (_idx, readNum, baseTile) => {
        if (baseTile === 'wall' && readNum >= 2) {
          return 'floor';
        }
        return baseTile;
      },
    );
    const flipActual = applyPatrolLanternVisibility(
      { ...sealedLanternFloor, tiles: wallFlip.proxy },
      [sealedLantern],
    );
    expect(flipActual.visible).toEqual(sealedBaseline.visible);
    expect(flipActual.visible[2 * sealedLanternFloor.width + 7]).toBe(false);
    expectEveryTileReadAtMostOnce(
      wallFlip.readCounts,
      'applyPatrolLanternVisibility-wall-flip',
    );
  });

  it('applyCourtyardHearthVisibility and kindleCourtyardHearth read every floor.tiles[idx] <= 1x, preserve full hearth vision/banking/cracked-wall reveal, and block wall TOCTOU leak', () => {
    const courtyardRows = [
      '###############',
      '#.........#...#',
      '#.........#...#',
      '#.........#...#',
      '#.........#...#',
      '#.........#...#',
      '###############',
    ] as const;
    const secretRoom = makeSecretRoom({
      id: 'sr-courtyard',
      crackedWallPos: { x: 10, y: 3 },
      pos: { x: 12, y: 3 },
      chamberTiles: [{ x: 11, y: 3 }, { x: 12, y: 3 }],
      revealed: false,
      claimed: false,
    });
    const dimTarget = makeHearth({
      id: 'hearth-dim-target',
      pos: { x: 7, y: 3 },
      state: 'dim',
      turnsRemaining: 0,
      kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
      emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
    });
    const kindledSibling = makeHearth({
      id: 'hearth-prev-kindled',
      pos: { x: 3, y: 3 },
      state: 'kindled',
      turnsRemaining: COURTYARD_HEARTH_KINDLED_TURNS,
      kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
      emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
    });
    const emberSibling = makeHearth({
      id: 'hearth-embers',
      pos: { x: 5, y: 1 },
      state: 'embers',
      turnsRemaining: 0,
      kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
      emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
    });
    const baseFloor = makeFloorFromAscii(
      courtyardRows,
      { x: 2, y: 3 },
      {
        floorIndex: 1,
        visionRadius: 4,
        secretRooms: [secretRoom],
        stairsPos: { x: 8, y: 5 },
        visible: new Array<boolean>(15 * 7).fill(false),
        explored: new Array<boolean>(15 * 7).fill(false),
      },
    );

    // 1. applyCourtyardHearthVisibility under 1-shot Proxy & wall-flip TOCTOU
    const visBaseline = applyCourtyardHearthVisibility(baseFloor, [
      kindledSibling,
      emberSibling,
    ]);
    expect(visBaseline.visible[3 * baseFloor.width + 7]).toBe(true);
    expect(visBaseline.visible[3 * baseFloor.width + 12]).toBe(false);

    const oneShotVis = makeOneShotTilesProxy(
      baseFloor.tiles,
      'applyCourtyardHearthVisibility',
    );
    const visProxyFloor: DungeonFloor = {
      ...baseFloor,
      tiles: oneShotVis.proxy,
    };
    const visActual = applyCourtyardHearthVisibility(visProxyFloor, [
      kindledSibling,
      emberSibling,
    ]);
    expect(visActual.visible).toEqual(visBaseline.visible);
    expect(visActual.explored).toEqual(visBaseline.explored);
    expect(visActual.tiles).toBe(oneShotVis.proxy);
    expectEveryTileReadAtMostOnce(
      oneShotVis.readCounts,
      'applyCourtyardHearthVisibility-1shot',
    );

    // 2. kindleCourtyardHearth under 1-shot Proxy (full banking + cracked-wall reveal + ref identity)
    const kindleBaseline = kindleCourtyardHearth(
      baseFloor,
      [kindledSibling, dimTarget, emberSibling],
      dimTarget.pos,
    );
    expect(kindleBaseline.kindledId).toBe('hearth-dim-target');
    expect(kindleBaseline.bankedId).toBe('hearth-prev-kindled');
    expect(kindleBaseline.revealedCrackedWallIds).toEqual(['sr-courtyard']);
    expect(kindleBaseline.newlyRevealedTiles).toBeGreaterThan(0);
    expect(kindleBaseline.hearths[0]?.state).toBe('embers');
    expect(kindleBaseline.hearths[1]?.state).toBe('kindled');
    expect(kindleBaseline.floor.visible[3 * baseFloor.width + 10]).toBe(true);
    expect(kindleBaseline.floor.visible[3 * baseFloor.width + 12]).toBe(false);

    const oneShotKindle = makeOneShotTilesProxy(
      baseFloor.tiles,
      'kindleCourtyardHearth',
    );
    const kindleActual = kindleCourtyardHearth(
      { ...baseFloor, tiles: oneShotKindle.proxy },
      [kindledSibling, dimTarget, emberSibling],
      dimTarget.pos,
    );
    expect(kindleActual.kindledId).toBe(kindleBaseline.kindledId);
    expect(kindleActual.bankedId).toBe(kindleBaseline.bankedId);
    expect(kindleActual.revealedCrackedWallIds).toEqual(
      kindleBaseline.revealedCrackedWallIds,
    );
    expect(kindleActual.newlyRevealedTiles).toBe(
      kindleBaseline.newlyRevealedTiles,
    );
    expect(kindleActual.hearths).toEqual(kindleBaseline.hearths);
    expect(kindleActual.floor.visible).toEqual(kindleBaseline.floor.visible);
    expect(kindleActual.floor.explored).toEqual(kindleBaseline.floor.explored);
    expect(kindleActual.floor.tiles).toBe(oneShotKindle.proxy);
    expectEveryTileReadAtMostOnce(
      oneShotKindle.readCounts,
      'kindleCourtyardHearth-1shot',
    );

    // 3. Non-vacuous sealed-wall TOCTOU check for BOTH applyCourtyardHearthVisibility and kindleCourtyardHearth:
    // unmasked right chamber behind wall x=5 sits inside player (2,2) r=4 (reaches x=6) AND hearth (3,2) r=5 (reaches x=7) FOV!
    const sealedHearthRows = [
      '###########',
      '#....#....#',
      '#....#....#',
      '#....#....#',
      '###########',
    ] as const;
    const sealedHearthFloor = makeFloorFromAscii(
      sealedHearthRows,
      { x: 2, y: 2 },
      {
        floorIndex: 1,
        visionRadius: 4,
        stairsPos: { x: 1, y: 1 },
        visible: new Array<boolean>(11 * 5).fill(false),
        explored: new Array<boolean>(11 * 5).fill(false),
      },
    );
    const sealedKindled = makeHearth({
      id: 'sealed-kindled',
      pos: { x: 3, y: 2 },
      state: 'kindled',
      turnsRemaining: COURTYARD_HEARTH_KINDLED_TURNS,
      kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
      emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
    });
    const sealedDim = makeHearth({
      id: 'sealed-dim',
      pos: { x: 3, y: 2 },
      state: 'dim',
      turnsRemaining: 0,
      kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
      emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
    });
    const sealedVisBaseline = applyCourtyardHearthVisibility(sealedHearthFloor, [sealedKindled]);
    expect(sealedVisBaseline.visible[2 * sealedHearthFloor.width + 6]).toBe(false);
    expect(sealedVisBaseline.visible[2 * sealedHearthFloor.width + 7]).toBe(false);

    const flipVis = makeReadCountingTilesProxy(
      sealedHearthFloor.tiles,
      (_idx, readNum, baseTile) => {
        if (baseTile === 'wall' && readNum >= 2) {
          return 'floor';
        }
        return baseTile;
      },
    );
    const visFlipActual = applyCourtyardHearthVisibility(
      { ...sealedHearthFloor, tiles: flipVis.proxy },
      [sealedKindled],
    );
    expect(visFlipActual.visible).toEqual(sealedVisBaseline.visible);
    expect(visFlipActual.visible[2 * sealedHearthFloor.width + 6]).toBe(false);
    expect(visFlipActual.visible[2 * sealedHearthFloor.width + 7]).toBe(false);
    expectEveryTileReadAtMostOnce(
      flipVis.readCounts,
      'applyCourtyardHearthVisibility-wall-flip',
    );

    const sealedKindleBaseline = kindleCourtyardHearth(
      sealedHearthFloor,
      [sealedDim],
      sealedDim.pos,
    );
    expect(sealedKindleBaseline.kindledId).toBe('sealed-dim');
    expect(sealedKindleBaseline.floor.visible[2 * sealedHearthFloor.width + 6]).toBe(false);
    expect(sealedKindleBaseline.floor.visible[2 * sealedHearthFloor.width + 7]).toBe(false);

    const flipKindle = makeReadCountingTilesProxy(
      sealedHearthFloor.tiles,
      (_idx, readNum, baseTile) => {
        if (baseTile === 'wall' && readNum >= 2) {
          return 'floor';
        }
        return baseTile;
      },
    );
    const kindleFlipActual = kindleCourtyardHearth(
      { ...sealedHearthFloor, tiles: flipKindle.proxy },
      [sealedDim],
      sealedDim.pos,
    );
    expect(kindleFlipActual.floor.visible).toEqual(sealedKindleBaseline.floor.visible);
    expect(kindleFlipActual.floor.visible[2 * sealedHearthFloor.width + 6]).toBe(false);
    expect(kindleFlipActual.floor.visible[2 * sealedHearthFloor.width + 7]).toBe(false);
    expectEveryTileReadAtMostOnce(
      flipKindle.readCounts,
      'kindleCourtyardHearth-wall-flip',
    );
  });

  it('R2 [P1-1/P1-2]: createSteleBraziers, createPatrolLanterns, and createCourtyardHearths snapshot tiles once (<= 1x reads under 1-shot & wall-flip Proxies)', () => {
    const multiRoomRows = [
      '#####################',
      '#....#....#....#....#',
      '#....,,,,,.....,....#',
      '#....#....#....#....#',
      '#####################',
    ] as const;
    const rooms = [
      { id: 0, x: 1, y: 1, width: 4, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' as const },
      { id: 1, x: 6, y: 1, width: 4, height: 3, center: { x: 8, y: 2 }, kind: 'normal' as const },
      { id: 2, x: 11, y: 1, width: 4, height: 3, center: { x: 13, y: 2 }, kind: 'normal' as const },
      { id: 3, x: 16, y: 1, width: 4, height: 3, center: { x: 18, y: 2 }, kind: 'stairs' as const },
    ];
    const farEnemy = makeEncounter({ id: 'enc-far', pos: { x: 14, y: 1 }, aiState: 'idle' });
    const flipWallOnRead2: Parameters<typeof makeReadCountingTilesProxy>[1] = (
      _idx,
      readNum,
      baseTile,
    ) => (baseTile === 'wall' && readNum >= 2 ? 'floor' : baseTile);

    // 1. 2F createSteleBraziers (exercises countAlertableEncountersAt -> computeObstacleSafeAlertDistancesWithMask)
    const f2Base = makeFloorFromAscii(multiRoomRows, { x: 2, y: 2 }, {
      floorIndex: 2,
      rooms,
      stairsPos: { x: 18, y: 2 },
      encounters: [farEnemy],
    });
    const f2Expected = createSteleBraziers(f2Base);
    expect(f2Expected.length).toBeGreaterThan(0);
    const f2OneShot = makeOneShotTilesProxy(f2Base.tiles, 'createSteleBraziers');
    expect(createSteleBraziers({ ...f2Base, tiles: f2OneShot.proxy })).toEqual(f2Expected);
    expectEveryTileReadAtMostOnce(f2OneShot.readCounts, 'createSteleBraziers-1shot');
    const f2Flip = makeReadCountingTilesProxy(f2Base.tiles, flipWallOnRead2);
    expect(createSteleBraziers({ ...f2Base, tiles: f2Flip.proxy })).toEqual(f2Expected);
    expectEveryTileReadAtMostOnce(f2Flip.readCounts, 'createSteleBraziers-wall-flip');

    // 2. 3F createPatrolLanterns (exercises isWalkableAt + runWalkableBfs + illuminatesBossOrSpawn computeVisible)
    const f3Base = makeFloorFromAscii(multiRoomRows, { x: 2, y: 2 }, {
      floorIndex: 3,
      rooms,
      stairsPos: { x: 18, y: 2 },
    });
    const f3Expected = createPatrolLanterns(f3Base);
    expect(f3Expected.length).toBeGreaterThan(0);
    const f3OneShot = makeOneShotTilesProxy(f3Base.tiles, 'createPatrolLanterns');
    expect(createPatrolLanterns({ ...f3Base, tiles: f3OneShot.proxy })).toEqual(f3Expected);
    expectEveryTileReadAtMostOnce(f3OneShot.readCounts, 'createPatrolLanterns-1shot');
    const f3Flip = makeReadCountingTilesProxy(f3Base.tiles, flipWallOnRead2);
    expect(createPatrolLanterns({ ...f3Base, tiles: f3Flip.proxy })).toEqual(f3Expected);
    expectEveryTileReadAtMostOnce(f3Flip.readCounts, 'createPatrolLanterns-wall-flip');

    // 3. 1F createCourtyardHearths (exercises isWalkableAt + runWalkableBfs + computeVisible + doorway/bottleneck)
    const f1Base = makeFloorFromAscii(multiRoomRows, { x: 2, y: 2 }, {
      floorIndex: 1,
      rooms,
      stairsPos: { x: 18, y: 2 },
      encounters: [farEnemy],
    });
    const f1Expected = createCourtyardHearths(f1Base);
    expect(f1Expected.length).toBeGreaterThan(0);
    const f1OneShot = makeOneShotTilesProxy(f1Base.tiles, 'createCourtyardHearths');
    expect(createCourtyardHearths({ ...f1Base, tiles: f1OneShot.proxy })).toEqual(f1Expected);
    expectEveryTileReadAtMostOnce(f1OneShot.readCounts, 'createCourtyardHearths-1shot');
    const f1Flip = makeReadCountingTilesProxy(f1Base.tiles, flipWallOnRead2);
    expect(createCourtyardHearths({ ...f1Base, tiles: f1Flip.proxy })).toEqual(f1Expected);
    expectEveryTileReadAtMostOnce(f1Flip.readCounts, 'createCourtyardHearths-wall-flip');
  });
});
