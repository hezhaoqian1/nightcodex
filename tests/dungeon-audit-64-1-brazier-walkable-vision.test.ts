import { describe, expect, it } from 'vitest';
import {
  computeVisible,
  createSteleBraziers,
  findPath,
  generateDungeonFloor,
  igniteSteleBrazier,
  STELE_BRAZIER_ALERT_RADIUS,
  STELE_BRAZIER_LIGHT_RADIUS,
  updateFloorVisibility,
  type DungeonConfig,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type Room,
  type TileKind,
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

const CARDINAL_DIRS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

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

function makeOneShotTilesProxy(
  tiles: readonly TileKind[],
  label: string,
): {
  readonly proxy: readonly TileKind[];
  readonly readCounts: Int32Array;
} {
  const readCounts = new Int32Array(tiles.length);
  const proxy = new Proxy(tiles, {
    get(target, prop, receiver) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0 && idx < target.length) {
          const nextCount = (readCounts[idx] ?? 0) + 1;
          readCounts[idx] = nextCount;
          if (nextCount > 1) {
            throw new Error(`${label}: floor.tiles[${idx}] read ${nextCount}x (> 1x)`);
          }
          return target[idx];
        }
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, readCounts };
}

function expectEveryTileReadAtMostOnce(readCounts: Int32Array, label: string): void {
  let maxReads = 0;
  for (let i = 0; i < readCounts.length; i++) {
    const c = readCounts[i] ?? 0;
    if (c > maxReads) {
      maxReads = c;
    }
  }
  expect(maxReads, `${label}: max reads per floor.tiles[i]`).toBeLessThanOrEqual(1);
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

function buildCustom2FFloor(options: {
  readonly width: number;
  readonly height: number;
  readonly visionRadius?: number;
  readonly rooms: readonly Room[];
  readonly carve?: (setTile: (x: number, y: number, kind: TileKind) => void) => void;
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly encounters?: readonly EncounterNode[];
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
    visionRadius: options.visionRadius ?? 5,
    visible: new Array<boolean>(width * height).fill(false),
    explored: new Array<boolean>(width * height).fill(false),
  };
  return updateFloorVisibility(base);
}

function buildUnrevealedSecretSet(floor: DungeonFloor): ReadonlySet<number> {
  const secret = new Set<number>();
  for (const sr of floor.secretRooms ?? []) {
    if (!sr.revealed) {
      secret.add(sr.pos.y * floor.width + sr.pos.x);
      for (const ct of sr.chamberTiles) {
        secret.add(ct.y * floor.width + ct.x);
      }
    }
  }
  return secret;
}

function isWalkableTile(tile: TileKind | undefined): boolean {
  return tile === 'floor' || tile === 'corridor' || tile === 'stairs_down';
}

function countWalkableVisionGainOnIgnite(
  floor: DungeonFloor,
  pos: Point,
  visionRadius: number,
): {
  readonly walkableGain: number;
  readonly wallGain: number;
  readonly alertedCount: number;
  readonly lightRadius: number;
} {
  const braziers = createSteleBraziers(floor);
  const floorAtPos = updateFloorVisibility({
    ...floor,
    playerPos: pos,
    visionRadius,
  });
  const baseVisible = computeVisible(
    floor.width,
    floor.height,
    floor.tiles,
    pos,
    visionRadius,
  );
  const ignited = igniteSteleBrazier(floorAtPos, braziers, pos);
  const litNode = ignited.braziers.find((b) => b.id === ignited.ignitedId);
  const secretSet = buildUnrevealedSecretSet(floor);
  let walkableGain = 0;
  let wallGain = 0;
  for (let i = 0; i < ignited.floor.visible.length; i++) {
    if (
      ignited.floor.visible[i] === true &&
      baseVisible[i] !== true &&
      !secretSet.has(i)
    ) {
      if (isWalkableTile(floor.tiles[i])) {
        walkableGain += 1;
      } else {
        wallGain += 1;
      }
    }
  }
  return {
    walkableGain,
    wallGain,
    alertedCount: ignited.alertedIds.length,
    lightRadius: litNode?.lightRadius ?? -1,
  };
}

interface WalkableRings {
  readonly r5: number;
  readonly r6: number;
  readonly r7: number;
}

function measureWalkableRings(
  floor: DungeonFloor,
  origin: Point,
  secretSet: ReadonlySet<number>,
): WalkableRings {
  const lit = computeVisible(floor.width, floor.height, floor.tiles, origin, 8);
  let r5 = 0;
  let r6 = 0;
  let r7 = 0;
  const minY = Math.max(0, origin.y - 8);
  const maxY = Math.min(floor.height - 1, origin.y + 8);
  const minX = Math.max(0, origin.x - 8);
  const maxX = Math.min(floor.width - 1, origin.x + 8);
  for (let y = minY; y <= maxY; y++) {
    const dy = y - origin.y;
    const dySq = dy * dy;
    const row = y * floor.width;
    for (let x = minX; x <= maxX; x++) {
      const idx = row + x;
      if (lit[idx] !== true || secretSet.has(idx) || !isWalkableTile(floor.tiles[idx])) {
        continue;
      }
      const dx = x - origin.x;
      const dSq = dx * dx + dySq;
      if (dSq <= 25) {
        continue;
      }
      if (dSq <= 36) {
        r5 += 1;
      } else if (dSq <= 49) {
        r6 += 1;
      } else if (dSq <= 64) {
        r7 += 1;
      }
    }
  }
  return { r5, r6, r7 };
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
  for (const [dx, dy] of CARDINAL_DIRS) {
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
    if (outsideRoom && isWalkableTile(tile)) {
      return true;
    }
  }
  return false;
}

function collectOccupiedIndices(floor: DungeonFloor): ReadonlySet<number> {
  const w = floor.width;
  const occ = new Set<number>();
  const mark = (pt: Point | undefined): void => {
    if (pt !== undefined) {
      occ.add(pt.y * w + pt.x);
    }
  };
  mark(floor.playerPos);
  mark(floor.stairsPos);
  for (const s of floor.shrines) mark(s.pos);
  for (const s of floor.sanctuaries ?? []) mark(s.pos);
  for (const v of floor.vaults ?? []) mark(v.pos);
  for (const a of floor.altars ?? []) mark(a.pos);
  for (const t of floor.eliteTrials ?? []) mark(t.pos);
  for (const t of floor.traps ?? []) mark(t.pos);
  for (const sr of floor.secretRooms ?? []) {
    mark(sr.pos);
    mark(sr.crackedWallPos);
    for (const ct of sr.chamberTiles) mark(ct);
  }
  for (const e of floor.encounters) {
    if (!e.resolved) {
      mark(e.pos);
    }
  }
  return occ;
}

function roomHasSafeWalkableGainTile(
  floor: DungeonFloor,
  room: Room,
  radius: 5 | 6 | 7,
  requireAlertable: boolean,
  secretSet: ReadonlySet<number>,
): boolean {
  const occupied = collectOccupiedIndices(floor);
  for (let y = room.y; y < room.y + room.height; y++) {
    for (let x = room.x; x < room.x + room.width; x++) {
      const idx = y * floor.width + x;
      if (floor.tiles[idx] !== 'floor' || occupied.has(idx)) {
        continue;
      }
      if (isDoorwayTileInRoom(floor, room, x, y)) {
        continue;
      }
      let adjToEnc = false;
      for (const enc of floor.encounters) {
        if (!enc.resolved && Math.abs(enc.pos.x - x) + Math.abs(enc.pos.y - y) < 2) {
          adjToEnc = true;
          break;
        }
      }
      if (adjToEnc) {
        continue;
      }
      if (findPath(floor, floor.playerPos, { x, y }) === null) {
        continue;
      }
      const rings = measureWalkableRings(floor, { x, y }, secretSet);
      const hasGain =
        radius === 5 ? rings.r5 > 0 : radius === 6 ? rings.r6 > 0 : rings.r7 > 0;
      if (!hasGain) {
        continue;
      }
      if (requireAlertable) {
        const probeBrazier = {
          id: 'probe',
          pos: { x, y },
          roomId: room.id,
          state: 'unlit' as const,
          turnsRemaining: 0,
          lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
          alertRadius: STELE_BRAZIER_ALERT_RADIUS,
        };
        const ign = igniteSteleBrazier(
          { ...floor, playerPos: { x, y } },
          [probeBrazier],
          { x, y },
        );
        if (ign.alertedIds.length === 0) {
          continue;
        }
      }
      return true;
    }
  }
  return false;
}

describe('[R64-64.1][P1] 2F Stele Brazier Walkable-Tile Vision Payoff & Room Selection', () => {
  it('1. Concrete repros (1646, 1655, 1626, plus 1601, 1615, 1620, 1641, 1700) reveal >= 1 walkable tile at r=5 (and r=6/r=7 where room geometry permits) with lightRadius === 6 and <= 1x floor.tiles reads', () => {
    const cases: readonly {
      readonly label: string;
      readonly seed: number;
      readonly config: DungeonConfig;
    }[] = [
      {
        label: 'full-prof seed=1646',
        seed: 1646,
        config: { width: 44, height: 28, floorIndex: 2, useFloorProfile: true, ...ALL_SIX_FLAGS },
      },
      {
        label: 'full-default seed=1646',
        seed: 1646,
        config: { width: 44, height: 28, floorIndex: 2, ...ALL_SIX_FLAGS },
      },
      {
        label: 'full-prof seed=1655',
        seed: 1655,
        config: { width: 44, height: 28, floorIndex: 2, useFloorProfile: true, ...ALL_SIX_FLAGS },
      },
      {
        label: 'base-prof seed=1626',
        seed: 1626,
        config: { width: 44, height: 28, floorIndex: 2, useFloorProfile: true },
      },
      {
        label: 'full-prof seed=1601',
        seed: 1601,
        config: { width: 44, height: 28, floorIndex: 2, useFloorProfile: true, ...ALL_SIX_FLAGS },
      },
      {
        label: 'full-prof seed=1620',
        seed: 1620,
        config: { width: 44, height: 28, floorIndex: 2, useFloorProfile: true, ...ALL_SIX_FLAGS },
      },
      {
        label: 'full-prof seed=1700',
        seed: 1700,
        config: { width: 44, height: 28, floorIndex: 2, useFloorProfile: true, ...ALL_SIX_FLAGS },
      },
      {
        label: 'base-prof seed=1641',
        seed: 1641,
        config: { width: 44, height: 28, floorIndex: 2, useFloorProfile: true },
      },
      {
        label: 'full-default seed=1615',
        seed: 1615,
        config: { width: 44, height: 28, floorIndex: 2, ...ALL_SIX_FLAGS },
      },
    ];

    for (const tc of cases) {
      const rng = createRngCursor(createRngState(tc.seed));
      const floor = deepFreeze(generateDungeonFloor(rng, tc.config));
      const rngStateAfterGen = rng.getState();

      const oneShot = makeOneShotTilesProxy(floor.tiles, tc.label);
      const braziers = createSteleBraziers({ ...floor, tiles: oneShot.proxy });
      expectEveryTileReadAtMostOnce(oneShot.readCounts, tc.label);
      expect(rng.getState()).toEqual(rngStateAfterGen);
      expect(braziers.length).toBeGreaterThanOrEqual(1);

      // Room-order permutation invariance
      const reversed = createSteleBraziers(
        deepFreeze({ ...floor, rooms: floor.rooms.slice().reverse() }),
      );
      expect(reversed, `${tc.label} room-order invariance`).toEqual(braziers);

      const secretSet = buildUnrevealedSecretSet(floor);
      for (const b of braziers) {
        expect(b.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
        const room = floor.rooms.find((r) => r.id === b.roomId);
        expect(room).toBeDefined();

        const g5 = countWalkableVisionGainOnIgnite(floor, b.pos, 5);
        expect(g5.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
        expect(g5.alertedCount, `${tc.label} ${b.id} preserves alertable risk`).toBeGreaterThan(0);
        expect(
          g5.walkableGain,
          `${tc.label} ${b.id} at (${b.pos.x},${b.pos.y}) must reveal >= 1 walkable tile at r=5 (got 0 walkable, ${g5.wallGain} wall-only)`,
        ).toBeGreaterThan(0);

        const g6 = countWalkableVisionGainOnIgnite(floor, b.pos, 6);
        if (
          room !== undefined &&
          roomHasSafeWalkableGainTile(floor, room, 6, true, secretSet)
        ) {
          expect(
            g6.walkableGain,
            `${tc.label} ${b.id} at (${b.pos.x},${b.pos.y}) must reveal >= 1 walkable tile at r=6 when room geometry permits`,
          ).toBeGreaterThan(0);
        }
      }
    }
  });

  it('2. In-room Pass 3 rejects wall-only distance-6/7/8 sightlines and relocates to a safe tile with genuine walkable vision payoff', () => {
    // Room 1 is a 9x5 chamber (x=6..14, y=6..10) with center (10, 8):
    // - At center (10, 8), a narrow 1-tile south notch opens only onto opaque walls at distance 6/7/8
    //   Wait: even simpler — center (10, 8) sees a 1-tile recessed wall chimney at distance 6, 7, 8
    //   with pillars blocking the East gallery, while (12, 8) looks straight East down a long walkable corridor!
    // Actually, make center (10, 8) have ONLY opaque walls at dSq in (25, 36], (36, 49], (49, 64]
    // by placing walls at (11, 7), (11, 8), (11, 9) blocking East from center, while North at x=10
    // has floor/corridor tiles up to y=3 (dist=5, inside r=5!) followed by a solid wall at y=2 (dist=6),
    // and diagonal walls visible at dist 6, 7, 8 — ZERO walkable tiles beyond r=5 from (10,8)!
    // Meanwhile eastern interior tile (12, 8) looks straight East down corridor x=15..25 at y=8 (walkable at d=6,7,8!).
    const floor = deepFreeze(
      buildCustom2FFloor({
        width: 28,
        height: 15,
        visionRadius: 5,
        rooms: [
          { id: 0, x: 1, y: 6, width: 3, height: 5, center: { x: 2, y: 8 }, kind: 'spawn' },
          { id: 1, x: 6, y: 6, width: 9, height: 5, center: { x: 10, y: 8 }, kind: 'normal' },
          { id: 2, x: 24, y: 6, width: 3, height: 5, center: { x: 25, y: 8 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          // West dogleg from spawn to Room 1 north-west edge so center (10,8) sees no West walkable tiles beyond r=5
          setTile(2, 5, 'corridor');
          setTile(2, 4, 'corridor');
          for (let x = 2; x <= 6; x++) {
            setTile(x, 4, 'corridor');
          }
          setTile(6, 5, 'corridor');
          // Plug (5,4) -> wait: move horizontal dogleg to y=3 so (5,3) is hidden behind (6,4..5) wall!
          setTile(2, 3, 'corridor');
          for (let x = 2; x <= 6; x++) {
            setTile(x, 3, 'corridor');
          }
          for (let x = 3; x <= 5; x++) {
            setTile(x, 4, 'wall');
          }
          setTile(6, 4, 'corridor');
          // Long East walkable gallery from Room 1 to stairs (x=15..23 at y=8)
          for (let x = 15; x <= 23; x++) {
            setTile(x, 8, 'corridor');
          }
          // Internal baffle wall separating center (10,8) from East gallery while leaving (11,10) passable
          setTile(11, 6, 'wall');
          setTile(11, 7, 'wall');
          setTile(11, 8, 'wall');
          setTile(11, 9, 'wall');
          // South alcove extending exactly 5 tiles from (10,8) -> walkable at y=11,12,13 (dist 3,4,5),
          // opaque wall at y=14 (dist=6 -> dSq=36, wall-only!)
          setTile(10, 11, 'corridor');
          setTile(10, 12, 'corridor');
          setTile(10, 13, 'corridor');
        },
        playerPos: { x: 2, y: 8 },
        stairsPos: { x: 25, y: 8 },
        encounters: [makeEncounter('enc_mid', 12, 10)],
      }),
    );

    // Sanity check: center (10, 8) has 0 walkable gain at r=5, 6, 7 while seeing opaque walls at r=5->6!
    const secretSet = buildUnrevealedSecretSet(floor);
    const centerRings = measureWalkableRings(floor, { x: 10, y: 8 }, secretSet);
    expect(centerRings).toEqual({ r5: 0, r6: 0, r7: 0 });
    const centerBaseVis = computeVisible(floor.width, floor.height, floor.tiles, { x: 10, y: 8 }, 5);
    const centerLit6 = computeVisible(floor.width, floor.height, floor.tiles, { x: 10, y: 8 }, 6);
    let centerWallGain56 = 0;
    for (let i = 0; i < centerLit6.length; i++) {
      if (centerLit6[i] === true && centerBaseVis[i] !== true && floor.tiles[i] === 'wall') {
        centerWallGain56 += 1;
      }
    }
    expect(centerWallGain56, 'center (10,8) must see wall-only tiles at r=6 to reproduce the bug').toBeGreaterThan(0);

    const oneShot = makeOneShotTilesProxy(floor.tiles, 'wall-only-baffle-room');
    const braziers = createSteleBraziers({ ...floor, tiles: oneShot.proxy });
    expectEveryTileReadAtMostOnce(oneShot.readCounts, 'wall-only-baffle-room');
    expect(braziers).toHaveLength(1);
    const placed = braziers[0];
    expect(placed).toBeDefined();
    if (placed === undefined) {
      return;
    }
    expect(placed.pos).not.toEqual({ x: 10, y: 8 });
    const g5 = countWalkableVisionGainOnIgnite(floor, placed.pos, 5);
    const g6 = countWalkableVisionGainOnIgnite(floor, placed.pos, 6);
    const g7 = countWalkableVisionGainOnIgnite(floor, placed.pos, 7);
    expect(g5.alertedCount).toBeGreaterThan(0);
    expect(g5.walkableGain).toBeGreaterThan(0);
    expect(g6.walkableGain).toBeGreaterThan(0);
    expect(g7.walkableGain).toBeGreaterThan(0);
  });

  it('3. Room subset selection (roomCandidates / hasPreventableSteleBrazierFlaw) prefers open walkable-vision rooms over a closed 3x3 pure-trap room (alerted=1) and downgrades 3->2 / 2->1 cleanly', () => {
    // 3a. 4 eligible normal rooms:
    //   Rooms 1, 2, 3: open 5x5 rooms with long straight corridor sightlines (visionTier = 3, alerted >= 1)
    //   Room 4: closed 3x3 pocket far from spawn (higher spawnDist & spread!), entered via a 1-tile bent dogleg
    //           so EVERY tile in Room 4 has 0 walkable vision gain at r=5/6/7, yet alerts enc_r4 (alerted = 1).
    //   Without visionTier in SteleBrazierRoomCandidate, spatial spread picks Room 4 over Room 1!
    //   With visionTier, subset selection MUST pick {1, 2, 3} and exclude closed Room 4!
    const fourRoomFloor = deepFreeze(
      buildCustom2FFloor({
        width: 44,
        height: 26,
        visionRadius: 5,
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          // R1 close to spawn, open sightline East along y=3
          { id: 1, x: 7, y: 1, width: 5, height: 5, center: { x: 9, y: 3 }, kind: 'normal' },
          // R2 top-right, open sightline West along y=3
          { id: 2, x: 23, y: 1, width: 5, height: 5, center: { x: 25, y: 3 }, kind: 'normal' },
          // R3 bottom-left, open sightline East along y=19
          { id: 3, x: 7, y: 17, width: 5, height: 5, center: { x: 9, y: 19 }, kind: 'normal' },
          // R4 far bottom-right: closed 3x3 chamber (38..40, 21..23) reached via bent dogleg
          { id: 4, x: 38, y: 21, width: 3, height: 3, center: { x: 39, y: 22 }, kind: 'normal' },
          { id: 5, x: 23, y: 17, width: 3, height: 5, center: { x: 24, y: 19 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          // Spawn -> R1 -> R2 horizontal gallery (long straight walkable sightline)
          for (let x = 4; x <= 6; x++) setTile(x, 2, 'corridor');
          setTile(6, 3, 'corridor');
          for (let x = 12; x <= 22; x++) setTile(x, 3, 'corridor');
          // R1 -> R3 vertical gallery
          for (let y = 6; y <= 16; y++) setTile(9, y, 'corridor');
          // R3 -> Stairs horizontal gallery
          for (let x = 12; x <= 22; x++) setTile(x, 19, 'corridor');
          // Stairs -> bent U-turn dogleg into closed 3x3 Room 4 (38..40, 21..23)
          // Path: (26..41, 17) -> (41, 18..19) -> (40, 19) -> (39, 19..20) -> R4
          for (let x = 26; x <= 41; x++) setTile(x, 17, 'corridor');
          setTile(41, 18, 'corridor');
          setTile(41, 19, 'corridor');
          setTile(40, 19, 'corridor');
          setTile(39, 19, 'corridor');
          setTile(39, 20, 'corridor');
        },
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 24, y: 19 },
        encounters: [
          makeEncounter('enc_r1', 9, 1),
          makeEncounter('enc_r2', 25, 1),
          makeEncounter('enc_r3', 9, 21),
          // Alertable encounter near R4 (at (39, 19), manhattan 3 from R4 center (39, 22))
          makeEncounter('enc_r4', 39, 19),
        ],
      }),
    );

    // Sanity check: EVERY floor tile in Room 4 has 0 walkable vision gain at r=5!
    const sec4 = buildUnrevealedSecretSet(fourRoomFloor);
    const r4 = fourRoomFloor.rooms.find((r) => r.id === 4);
    expect(r4).toBeDefined();
    if (r4 !== undefined) {
      for (let y = r4.y; y < r4.y + r4.height; y++) {
        for (let x = r4.x; x < r4.x + r4.width; x++) {
          const rings = measureWalkableRings(fourRoomFloor, { x, y }, sec4);
          expect(rings.r5, `R4 tile (${x},${y}) must have 0 walkable gain at r=5`).toBe(0);
        }
      }
    }

    const picked4 = createSteleBraziers(fourRoomFloor);
    const picked4Rev = createSteleBraziers(
      deepFreeze({ ...fourRoomFloor, rooms: fourRoomFloor.rooms.slice().reverse() }),
    );
    expect(picked4Rev).toEqual(picked4);
    expect(picked4).toHaveLength(3);
    expect(
      new Set(picked4.map((b) => b.roomId)),
      'Must pick open rooms {1, 2, 3} over closed 0-walkable-gain Room 4',
    ).toEqual(new Set([1, 2, 3]));

    // 3b. Only 3 eligible rooms (R1 open, R2 open, R4 closed 3x3 pure-trap) -> downgrades 3 -> 2 dropping R4!
    const threeRoomFloor = deepFreeze(
      buildCustom2FFloor({
        width: 44,
        height: 26,
        visionRadius: 5,
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 5, height: 5, center: { x: 9, y: 3 }, kind: 'normal' },
          { id: 2, x: 23, y: 1, width: 5, height: 5, center: { x: 25, y: 3 }, kind: 'normal' },
          { id: 4, x: 38, y: 21, width: 3, height: 3, center: { x: 39, y: 22 }, kind: 'normal' },
          { id: 5, x: 23, y: 17, width: 3, height: 5, center: { x: 24, y: 19 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          for (let x = 4; x <= 6; x++) setTile(x, 2, 'corridor');
          setTile(6, 3, 'corridor');
          for (let x = 12; x <= 22; x++) setTile(x, 3, 'corridor');
          for (let y = 6; y <= 16; y++) setTile(24, y, 'corridor');
          for (let x = 26; x <= 41; x++) setTile(x, 17, 'corridor');
          setTile(41, 18, 'corridor');
          setTile(41, 19, 'corridor');
          setTile(40, 19, 'corridor');
          setTile(39, 19, 'corridor');
          setTile(39, 20, 'corridor');
        },
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 24, y: 19 },
        encounters: [
          makeEncounter('enc_r1', 9, 1),
          makeEncounter('enc_r2', 25, 1),
          makeEncounter('enc_r4', 39, 19),
        ],
      }),
    );

    const picked3 = createSteleBraziers(threeRoomFloor);
    expect(picked3).toHaveLength(2);
    expect(new Set(picked3.map((b) => b.roomId))).toEqual(new Set([1, 2]));

    // 3c. Only 2 eligible rooms (R1 open, R4 closed 3x3 pure-trap) -> downgrades 2 -> 1 dropping R4!
    const twoRoomFloor = deepFreeze(
      buildCustom2FFloor({
        width: 44,
        height: 26,
        visionRadius: 5,
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 5, height: 5, center: { x: 9, y: 3 }, kind: 'normal' },
          { id: 4, x: 38, y: 21, width: 3, height: 3, center: { x: 39, y: 22 }, kind: 'normal' },
          { id: 5, x: 23, y: 17, width: 3, height: 5, center: { x: 24, y: 19 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          for (let x = 4; x <= 6; x++) setTile(x, 2, 'corridor');
          setTile(6, 3, 'corridor');
          for (let x = 12; x <= 24; x++) setTile(x, 3, 'corridor');
          for (let y = 4; y <= 16; y++) setTile(24, y, 'corridor');
          for (let x = 26; x <= 41; x++) setTile(x, 17, 'corridor');
          setTile(41, 18, 'corridor');
          setTile(41, 19, 'corridor');
          setTile(40, 19, 'corridor');
          setTile(39, 19, 'corridor');
          setTile(39, 20, 'corridor');
        },
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 24, y: 19 },
        encounters: [
          makeEncounter('enc_r1', 9, 1),
          makeEncounter('enc_r4', 39, 19),
        ],
      }),
    );

    const picked2 = createSteleBraziers(twoRoomFloor);
    expect(picked2).toHaveLength(1);
    expect(picked2[0]?.roomId).toBe(1);
  });

  it('4. Multi-seed sweep (seeds 1601..1700 + 1..500, full-feature + base) achieves 0 avoidable 0-walkable-tile pure-trap braziers at r=5, collapses r=6/r=7 traps, and preserves alertable risk, 0 RNG drift, and <= 1x TOCTOU reads', () => {
    const sweeps: readonly {
      readonly label: string;
      readonly lo: number;
      readonly hi: number;
      readonly extra: DungeonConfig;
    }[] = [
      { label: '1601..1700 full', lo: 1601, hi: 1700, extra: { useFloorProfile: true, ...ALL_SIX_FLAGS } },
      { label: '1601..1700 base', lo: 1601, hi: 1700, extra: { useFloorProfile: true } },
      { label: '1..500 full', lo: 1, hi: 500, extra: { useFloorProfile: true, ...ALL_SIX_FLAGS } },
      { label: '1..500 base', lo: 1, hi: 500, extra: { useFloorProfile: true } },
    ];

    for (const sw of sweeps) {
      let totalBraziers = 0;
      let zeroWalk5 = 0;
      let avoidableWalk5 = 0;
      let zeroWalk6 = 0;
      let avoidableWalk6 = 0;
      let zeroWalk7 = 0;
      let avoidableWalk7 = 0;
      let freebies = 0;

      for (let seed = sw.lo; seed <= sw.hi; seed++) {
        const rng = createRngCursor(createRngState(seed));
        const floor = generateDungeonFloor(rng, {
          width: 44,
          height: 28,
          floorIndex: 2,
          ...sw.extra,
        });
        const rngAfterGen = rng.getState();

        let braziers;
        if (seed <= sw.lo + 4) {
          const oneShot = makeOneShotTilesProxy(floor.tiles, `${sw.label} s=${seed}`);
          braziers = createSteleBraziers({ ...floor, tiles: oneShot.proxy });
          expectEveryTileReadAtMostOnce(oneShot.readCounts, `${sw.label} s=${seed}`);
        } else {
          braziers = createSteleBraziers(floor);
        }
        expect(rng.getState()).toEqual(rngAfterGen);
        expect(braziers.length).toBeGreaterThanOrEqual(1);
        expect(braziers.length).toBeLessThanOrEqual(3);

        const hasAlertableOnFloor = floor.encounters.some(
          (e) => !e.resolved && e.aiState === 'idle' && e.tier !== 'boss',
        );
        const secretSet = buildUnrevealedSecretSet(floor);

        for (const b of braziers) {
          totalBraziers += 1;
          expect(b.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);

          const ignited = igniteSteleBrazier(
            { ...floor, playerPos: b.pos, visionRadius: 5 },
            braziers,
            b.pos,
          );
          expect(ignited.ignitedId).toBe(b.id);
          const risked = ignited.alertedIds.length > 0;
          if (hasAlertableOnFloor && !risked) {
            freebies += 1;
          }

          const rings = measureWalkableRings(floor, b.pos, secretSet);
          const room = floor.rooms.find((r) => r.id === b.roomId);

          if (rings.r5 === 0) {
            zeroWalk5 += 1;
            if (room !== undefined && roomHasSafeWalkableGainTile(floor, room, 5, risked, secretSet)) {
              avoidableWalk5 += 1;
            }
          }
          if (rings.r6 === 0) {
            zeroWalk6 += 1;
            if (room !== undefined && roomHasSafeWalkableGainTile(floor, room, 6, risked, secretSet)) {
              avoidableWalk6 += 1;
            }
          }
          if (rings.r7 === 0) {
            zeroWalk7 += 1;
            if (room !== undefined && roomHasSafeWalkableGainTile(floor, room, 7, risked, secretSet)) {
              avoidableWalk7 += 1;
            }
          }
        }
      }

      expect(totalBraziers, `${sw.label} brazier count`).toBeGreaterThanOrEqual(
        (sw.hi - sw.lo + 1) * 2,
      );
      expect(freebies, `${sw.label} zero freebie regressions`).toBe(0);
      expect(avoidableWalk5, `${sw.label} 0 avoidable r=5 0-walkable traps`).toBe(0);
      expect(zeroWalk5, `${sw.label} 0 total r=5 0-walkable pure traps`).toBe(0);
      expect(avoidableWalk6, `${sw.label} 0 avoidable r=6 0-walkable traps`).toBe(0);
      expect(zeroWalk6, `${sw.label} r=6 0-walkable traps collapsed`).toBeLessThanOrEqual(2);
      expect(zeroWalk7, `${sw.label} r=7 0-walkable traps collapsed`).toBeLessThanOrEqual(
        Math.ceil(totalBraziers * 0.12),
      );
    }
  });

  it('5. [R1 P1-2] Budget reservation & non-elevated exhaustion sentinel prevent 15+ baffled rooms from starving later rooms or awarding fake max visionTier to closed 3x3 pure-trap rooms', () => {
    // 56x48 2F floor with 16 normal 5x5 rooms (id=1..16), each entered via a 2-step L-dogleg on its West wall
    // (corridor at (rx-1, ry+2) -> (rx-2, ry+2) -> North to hallway) so every room has genuine walkable gain at r=5
    // (r5 > 0) while r6 === 0 & r7 === 0 (never reaching max tier, forcing Pass 3 across ~17 safe tiles/room ->
    // 16 * 17 = 272 > 256 MAX_STELE_VISION_GAIN_PROBES), PLUS 1 closed 3x3 pure-trap room #17 at bottom-right.
    const rooms: Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
    ];
    const encounters: EncounterNode[] = [];
    let rid = 1;
    // 16 normal 5x5 rooms in a 4x4 grid (spacing 12x9, x=4..44, y=6..37)
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const rx = 4 + col * 12;
        const ry = 6 + row * 9;
        rooms.push({
          id: rid,
          x: rx,
          y: ry,
          width: 5,
          height: 5,
          center: { x: rx + 2, y: ry + 2 },
          kind: 'normal',
        });
        encounters.push(makeEncounter(`enc_r${rid}`, rx + 4, ry));
        rid += 1;
      }
    }
    // Closed 3x3 pure-trap room #17 far at bottom-right (51..53, 43..45)
    rooms.push({
      id: 17,
      x: 51,
      y: 43,
      width: 3,
      height: 3,
      center: { x: 52, y: 44 },
      kind: 'normal',
    });
    encounters.push(makeEncounter('enc_r17', 52, 41));
    rooms.push({
      id: 18,
      x: 1,
      y: 43,
      width: 3,
      height: 3,
      center: { x: 2, y: 44 },
      kind: 'stairs',
    });

    const floor = deepFreeze(
      buildCustom2FFloor({
        width: 56,
        height: 48,
        visionRadius: 5,
        rooms,
        carve: (setTile) => {
          // Spine at x=1 from spawn to stairs
          for (let y = 4; y <= 42; y++) setTile(1, y, 'corridor');
          for (let row = 0; row < 4; row++) {
            const hallwayY = 4 + row * 9;
            for (let x = 1; x <= 48; x++) setTile(x, hallwayY, 'corridor');
            for (let col = 0; col < 4; col++) {
              const rx = 4 + col * 12;
              const ry = 6 + row * 9;
              // L-dogleg: (rx-2, hallwayY..ry+2) -> (rx-1, ry+2) -> room West edge (rx, ry+2)
              // Max straight sightline from room east wall (rx+4, ry+2) to (rx-2, ry+2) is dx=6 (dSq=36, r5 > 0),
              // while solid wall at (rx-1, ry+1) & (rx-1, ry+3) prevents any r6/r7 sightline!
              for (let y = hallwayY; y <= ry + 2; y++) setTile(rx - 2, y, 'corridor');
              setTile(rx - 1, ry + 2, 'corridor');
            }
          }
          // Stairs -> bent U-turn dogleg into closed 3x3 Room 17 (51..53, 43..45), solid wall along y=40
          for (let x = 4; x <= 54; x++) setTile(x, 39, 'corridor');
          setTile(54, 40, 'corridor');
          setTile(54, 41, 'corridor');
          setTile(53, 41, 'corridor');
          setTile(52, 41, 'corridor');
          setTile(52, 42, 'corridor');
        },
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 2, y: 44 },
        encounters,
      }),
    );

    const secretSet = buildUnrevealedSecretSet(floor);
    // Sanity check Room 17 has 0 walkable gain across all 9 tiles
    for (let y = 43; y <= 45; y++) {
      for (let x = 51; x <= 53; x++) {
        expect(measureWalkableRings(floor, { x, y }, secretSet).r5).toBe(0);
      }
    }
    const r16 = rooms.find((r) => r.id === 16);
    expect(r16).toBeDefined();
    if (r16 !== undefined) {
      expect(roomHasSafeWalkableGainTile(floor, r16, 5, true, secretSet)).toBe(true);
    }

    const braziers = createSteleBraziers(floor);
    expect(braziers).toHaveLength(3);
    for (const b of braziers) {
      expect(b.roomId, 'Closed 3x3 pure-trap Room 17 must NEVER be selected').not.toBe(17);
      const rings = measureWalkableRings(floor, b.pos, secretSet);
      expect(
        rings.r5,
        `Selected brazier ${b.id} in room ${b.roomId} must have r5 walkable gain`,
      ).toBeGreaterThan(0);
    }
  });
});
