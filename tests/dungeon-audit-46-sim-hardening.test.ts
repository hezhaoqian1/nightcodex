import { describe, expect, it } from 'vitest';
import {
  generateDungeonFloor,
  renderDungeonAscii,
  updateFloorVisibility,
  validateDungeonFloor,
  type AltarNode,
  type DungeonFloor,
  type EliteTrialNode,
  type EncounterNode,
  type Point,
  type Room,
  type SanctuaryNode,
  type SecretRoomNode,
  type ShrineNode,
  type TileKind,
  type TrapNode,
  type VaultNode,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

const OVER_COLLECTION_CAP_LEN = 65_537;
const MEDIUM_OVER_CAP_LEN = 200_000;
const HUGE_SPARSE_LEN = 100_000_000;
const OVER_GRID_CELLS_LEN = 1_000_001;
const MAX_RECORDED_ROOM_OVERLAPS = 64;

function makeSparseArray<T>(length: number): T[] {
  const arr: T[] = [];
  arr.length = length;
  return arr;
}

function makeTrackedSparseArrayProxy<T>(length: number): {
  readonly proxy: readonly T[];
  readonly getIndexReads: () => number;
  readonly getLengthReads: () => number;
} {
  const backing: T[] = [];
  backing.length = length;
  let indexReads = 0;
  let lengthReads = 0;
  const proxy = new Proxy(backing, {
    get(target, prop, receiver): unknown {
      if (prop === 'length') {
        lengthReads += 1;
        return length;
      }
      if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) {
        indexReads += 1;
        throw new Error(`sparse-runaway-index-read:${prop}`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    proxy,
    getIndexReads: () => indexReads,
    getLengthReads: () => lengthReads,
  };
}

function buildSyntheticValidFloor(): DungeonFloor {
  const width = 24;
  const height = 9;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const setTile = (x: number, y: number, kind: TileKind): void => {
    tiles[y * width + x] = kind;
  };
  const rooms: readonly Room[] = [
    { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
    { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
    { id: 2, x: 14, y: 2, width: 5, height: 5, center: { x: 16, y: 4 }, kind: 'normal' },
    { id: 3, x: 20, y: 2, width: 3, height: 5, center: { x: 21, y: 4 }, kind: 'stairs' },
  ];
  for (const r of rooms) {
    for (let y = r.y; y < r.y + r.height; y++) {
      for (let x = r.x; x < r.x + r.width; x++) {
        setTile(x, y, 'floor');
      }
    }
  }
  setTile(5, 4, 'corridor');
  setTile(6, 4, 'corridor');
  setTile(12, 4, 'corridor');
  setTile(13, 4, 'corridor');
  setTile(19, 4, 'corridor');
  setTile(21, 4, 'stairs_down');

  const rawFloor: DungeonFloor = {
    floorIndex: 1,
    width,
    height,
    tiles,
    visible: new Array<boolean>(width * height).fill(false),
    explored: new Array<boolean>(width * height).fill(false),
    rooms,
    playerPos: { x: 2, y: 4 },
    stairsPos: { x: 21, y: 4 },
    visionRadius: 5,
    encounters: [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
    isBossFloor: false,
    stairsUnlocked: true,
  };
  return updateFloorVisibility(rawFloor);
}

function bruteForceOverlapPairs(rooms: readonly Room[]): readonly string[] {
  const pairs: string[] = [];
  for (let i = 0; i < rooms.length; i++) {
    const a = rooms[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < rooms.length; j++) {
      const b = rooms[j];
      if (b === undefined) continue;
      const overlaps = !(
        a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y
      );
      if (overlaps) {
        pairs.push(`Room #${a.id} overlaps room #${b.id}`);
      }
    }
  }
  return pairs;
}

describe('[WORLD-AUD-46.1][P1] renderDungeonAscii upfront grid (<= 1_000_000) & sparse collection (<= 65_536) caps', () => {
  it('rejects oversized grids (1001x1000, 1e10x1e10) before reading tiles.length and over-cap tiles/visible/explored (> 1_000_000) with 0 indexed reads', () => {
    const floor = buildSyntheticValidFloor();

    // 1. Oversized grid 1001x1000 (> 1_000_000) must return '' with 0 tiles.length & 0 indexed reads
    const overGridTiles = makeTrackedSparseArrayProxy<TileKind>(1_001 * 1_000);
    const overGridFloor: DungeonFloor = {
      ...floor,
      width: 1_001,
      height: 1_000,
      tiles: overGridTiles.proxy,
    };
    const tGrid0 = performance.now();
    expect(renderDungeonAscii(overGridFloor, 'full')).toBe('');
    expect(renderDungeonAscii(overGridFloor, 'fog')).toBe('');
    expect(performance.now() - tGrid0).toBeLessThan(50);
    expect(overGridTiles.getLengthReads(), '1001x1000 must fail before reading tiles.length').toBe(0);
    expect(overGridTiles.getIndexReads(), '1001x1000 tiles index reads').toBe(0);

    // 2. Non-safe-integer grid 1e10x1e10 must return '' before reading tiles.length
    const unsafeGridTiles = makeTrackedSparseArrayProxy<TileKind>(10);
    const unsafeGridFloor: DungeonFloor = {
      ...floor,
      width: 1e10,
      height: 1e10,
      tiles: unsafeGridTiles.proxy,
    };
    expect(renderDungeonAscii(unsafeGridFloor, 'full')).toBe('');
    expect(renderDungeonAscii(unsafeGridFloor, 'fog')).toBe('');
    expect(unsafeGridTiles.getLengthReads(), '1e10x1e10 must fail before reading tiles.length').toBe(0);
    expect(unsafeGridTiles.getIndexReads(), '1e10x1e10 tiles index reads').toBe(0);

    // 3. Valid 24x9 grid with over-cap sparse tiles, visible, explored (> 1_000_000) -> 0 indexed reads
    const overTiles = makeTrackedSparseArrayProxy<TileKind>(OVER_GRID_CELLS_LEN);
    expect(renderDungeonAscii({ ...floor, tiles: overTiles.proxy }, 'full')).toBe('');
    expect(overTiles.getIndexReads(), 'over-cap tiles index reads').toBe(0);

    const overVisible = makeTrackedSparseArrayProxy<boolean>(OVER_GRID_CELLS_LEN);
    const overExplored = makeTrackedSparseArrayProxy<boolean>(OVER_GRID_CELLS_LEN);
    const fogOverVis = renderDungeonAscii(
      { ...floor, visible: overVisible.proxy, explored: overExplored.proxy },
      'fog',
    );
    expect(fogOverVis.split('\n').length).toBe(floor.height);
    expect(overVisible.getIndexReads(), 'over-cap visible index reads').toBe(0);
    expect(overExplored.getIndexReads(), 'over-cap explored index reads').toBe(0);
  });

  it('rejects over-cap sparse collections (65_537, 200_000) across all 8 entity layers and chamberTiles with 0 indexed reads', () => {
    const floor = buildSyntheticValidFloor();
    const tColl0 = performance.now();
    for (const len of [OVER_COLLECTION_CAP_LEN, MEDIUM_OVER_CAP_LEN] as const) {
      const sparseEnc = makeTrackedSparseArrayProxy<EncounterNode>(len);
      const sparseShr = makeTrackedSparseArrayProxy<ShrineNode>(len);
      const sparseSan = makeTrackedSparseArrayProxy<SanctuaryNode>(len);
      const sparseVlt = makeTrackedSparseArrayProxy<VaultNode>(len);
      const sparseAlt = makeTrackedSparseArrayProxy<AltarNode>(len);
      const sparseElt = makeTrackedSparseArrayProxy<EliteTrialNode>(len);
      const sparseSec = makeTrackedSparseArrayProxy<SecretRoomNode>(len);
      const sparseTrp = makeTrackedSparseArrayProxy<TrapNode>(len);

      const overCollFloor: DungeonFloor = {
        ...floor,
        encounters: sparseEnc.proxy,
        shrines: sparseShr.proxy,
        sanctuaries: sparseSan.proxy,
        vaults: sparseVlt.proxy,
        altars: sparseAlt.proxy,
        eliteTrials: sparseElt.proxy,
        secretRooms: sparseSec.proxy,
        traps: sparseTrp.proxy,
      };
      const outFull = renderDungeonAscii(overCollFloor, 'full');
      const outFog = renderDungeonAscii(overCollFloor, 'fog');
      expect(outFull.split('\n').length).toBe(floor.height);
      expect(outFog.split('\n').length).toBe(floor.height);

      expect(sparseEnc.getIndexReads(), `encounters len=${len}`).toBe(0);
      expect(sparseShr.getIndexReads(), `shrines len=${len}`).toBe(0);
      expect(sparseSan.getIndexReads(), `sanctuaries len=${len}`).toBe(0);
      expect(sparseVlt.getIndexReads(), `vaults len=${len}`).toBe(0);
      expect(sparseAlt.getIndexReads(), `altars len=${len}`).toBe(0);
      expect(sparseElt.getIndexReads(), `eliteTrials len=${len}`).toBe(0);
      expect(sparseSec.getIndexReads(), `secretRooms len=${len}`).toBe(0);
      expect(sparseTrp.getIndexReads(), `traps len=${len}`).toBe(0);

      // Secret room with over-cap chamberTiles must also have 0 indexed reads
      const sparseChambers = makeTrackedSparseArrayProxy<Point>(len);
      const srFloor: DungeonFloor = {
        ...floor,
        secretRooms: [
          {
            id: 'sr_chamber_cap',
            crackedWallPos: { x: 6, y: 3 },
            pos: { x: 7, y: 3 },
            chamberTiles: sparseChambers.proxy,
            kind: 'relic_cache',
            revealed: false,
            claimed: false,
          },
        ],
      };
      expect(renderDungeonAscii(srFloor, 'full').split('\n')[3]?.[6]).toBe('?');
      expect(sparseChambers.getIndexReads(), `chamberTiles len=${len}`).toBe(0);
    }
    expect(performance.now() - tColl0).toBeLessThan(50);
  });

  it('handles 10_000x10_000 oversized grid and 100_000_000-length tracked & unproxied sparse collections in < 50ms with 0 indexed reads', () => {
    const floor = buildSyntheticValidFloor();
    const t0 = performance.now();

    // 10_000 x 10_000 grid with tracked proxy tiles
    const hugeGridTiles = makeTrackedSparseArrayProxy<TileKind>(HUGE_SPARSE_LEN);
    const hugeGridFloor: DungeonFloor = {
      ...floor,
      width: 10_000,
      height: 10_000,
      tiles: hugeGridTiles.proxy,
    };
    expect(renderDungeonAscii(hugeGridFloor, 'full')).toBe('');
    expect(renderDungeonAscii(hugeGridFloor, 'fog')).toBe('');
    expect(hugeGridTiles.getLengthReads()).toBe(0);
    expect(hugeGridTiles.getIndexReads()).toBe(0);

    // 100_000_000 tracked proxies on all optional layers + tiles
    const sparseTiles = makeTrackedSparseArrayProxy<TileKind>(HUGE_SPARSE_LEN);
    expect(renderDungeonAscii({ ...floor, tiles: sparseTiles.proxy }, 'full')).toBe('');
    expect(sparseTiles.getIndexReads()).toBe(0);

    const sparseVisible = makeTrackedSparseArrayProxy<boolean>(HUGE_SPARSE_LEN);
    const sparseExplored = makeTrackedSparseArrayProxy<boolean>(HUGE_SPARSE_LEN);
    const sparseEnc = makeTrackedSparseArrayProxy<EncounterNode>(HUGE_SPARSE_LEN);
    const sparseShr = makeTrackedSparseArrayProxy<ShrineNode>(HUGE_SPARSE_LEN);
    const sparseSan = makeTrackedSparseArrayProxy<SanctuaryNode>(HUGE_SPARSE_LEN);
    const sparseVlt = makeTrackedSparseArrayProxy<VaultNode>(HUGE_SPARSE_LEN);
    const sparseAlt = makeTrackedSparseArrayProxy<AltarNode>(HUGE_SPARSE_LEN);
    const sparseElt = makeTrackedSparseArrayProxy<EliteTrialNode>(HUGE_SPARSE_LEN);
    const sparseSec = makeTrackedSparseArrayProxy<SecretRoomNode>(HUGE_SPARSE_LEN);
    const sparseTrp = makeTrackedSparseArrayProxy<TrapNode>(HUGE_SPARSE_LEN);

    const tracked100MFloor: DungeonFloor = {
      ...floor,
      visible: sparseVisible.proxy,
      explored: sparseExplored.proxy,
      encounters: sparseEnc.proxy,
      shrines: sparseShr.proxy,
      sanctuaries: sparseSan.proxy,
      vaults: sparseVlt.proxy,
      altars: sparseAlt.proxy,
      eliteTrials: sparseElt.proxy,
      secretRooms: sparseSec.proxy,
      traps: sparseTrp.proxy,
    };
    expect(renderDungeonAscii(tracked100MFloor, 'fog').split('\n').length).toBe(floor.height);
    expect(renderDungeonAscii(tracked100MFloor, 'full').split('\n').length).toBe(floor.height);

    expect(sparseVisible.getIndexReads()).toBe(0);
    expect(sparseExplored.getIndexReads()).toBe(0);
    expect(sparseEnc.getIndexReads()).toBe(0);
    expect(sparseShr.getIndexReads()).toBe(0);
    expect(sparseSan.getIndexReads()).toBe(0);
    expect(sparseVlt.getIndexReads()).toBe(0);
    expect(sparseAlt.getIndexReads()).toBe(0);
    expect(sparseElt.getIndexReads()).toBe(0);
    expect(sparseSec.getIndexReads()).toBe(0);
    expect(sparseTrp.getIndexReads()).toBe(0);

    // Unproxied plain 100M sparse arrays
    const plain100MFloor: DungeonFloor = {
      ...floor,
      visible: makeSparseArray<boolean>(HUGE_SPARSE_LEN),
      explored: makeSparseArray<boolean>(HUGE_SPARSE_LEN),
      encounters: makeSparseArray<EncounterNode>(HUGE_SPARSE_LEN),
      shrines: makeSparseArray<ShrineNode>(HUGE_SPARSE_LEN),
      sanctuaries: makeSparseArray<SanctuaryNode>(HUGE_SPARSE_LEN),
      vaults: makeSparseArray<VaultNode>(HUGE_SPARSE_LEN),
      altars: makeSparseArray<AltarNode>(HUGE_SPARSE_LEN),
      eliteTrials: makeSparseArray<EliteTrialNode>(HUGE_SPARSE_LEN),
      secretRooms: makeSparseArray<SecretRoomNode>(HUGE_SPARSE_LEN),
      traps: makeSparseArray<TrapNode>(HUGE_SPARSE_LEN),
    };
    expect(renderDungeonAscii(plain100MFloor, 'fog').split('\n').length).toBe(floor.height);
    expect(renderDungeonAscii(plain100MFloor, 'full').split('\n').length).toBe(floor.height);

    const elapsedMs = performance.now() - t0;
    expect(elapsedMs, `100M sparse ascii suite took ${elapsedMs.toFixed(2)}ms`).toBeLessThan(50);
  });

  it('preserves full happy-path ASCII parity including generated 6-feature floors and 300x300 (90_000-cell) grids', () => {
    const gen = generateDungeonFloor(createRngCursor(createRngState(4601)), {
      width: 40,
      height: 26,
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeEliteTrial: true,
      includeTraps: true,
      includeSecretRoom: true,
    });
    const fullLines = renderDungeonAscii(gen, 'full').split('\n');
    const fogLines = renderDungeonAscii(gen, 'fog').split('\n');
    expect(fullLines.length).toBe(gen.height);
    expect(fogLines.length).toBe(gen.height);
    expect(fullLines[gen.playerPos.y]?.[gen.playerPos.x]).toBe('@');
    expect(fogLines[gen.playerPos.y]?.[gen.playerPos.x]).toBe('@');
    expect(fullLines[gen.stairsPos.y]?.[gen.stairsPos.x]).toBe('>');

    // 300x300 = 90_000 cells (> 65_536 collection cap, <= 1_000_000 grid cap) works cleanly
    const largeW = 300;
    const largeH = 300;
    const largeTiles: TileKind[] = new Array<TileKind>(largeW * largeH).fill('wall');
    for (let y = 1; y <= 3; y++) {
      for (let x = 1; x <= 4; x++) {
        largeTiles[y * largeW + x] = 'floor';
      }
    }
    largeTiles[2 * largeW + 4] = 'stairs_down';
    const largeFloor = updateFloorVisibility({
      floorIndex: 1,
      width: largeW,
      height: largeH,
      tiles: largeTiles,
      visible: new Array<boolean>(largeW * largeH).fill(false),
      explored: new Array<boolean>(largeW * largeH).fill(false),
      rooms: [],
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 4, y: 2 },
      visionRadius: 3,
      encounters: [],
      shrines: [{ id: 'sh_large', pos: { x: 3, y: 2 }, claimed: false }],
      isBossFloor: false,
      stairsUnlocked: true,
    });
    const largeFull = renderDungeonAscii(largeFloor, 'full').split('\n');
    expect(largeFull.length).toBe(largeH);
    expect(largeFull[2]?.slice(1, 5)).toBe('.@!>');
    const largeFog = renderDungeonAscii(largeFloor, 'fog').split('\n');
    expect(largeFog.length).toBe(largeH);
    expect(largeFog[2]?.slice(1, 5)).toBe('.@!>');
    expect(largeFog[299]?.[299]).toBe(' ');
  });
});

describe('[WORLD-AUD-46.2][P1] validateDungeonFloor O(N log N) sweep-line room-overlap & bounded-error hardening', () => {
  it('caps 2,500 overlapping rooms to <= 80 total errors (64 overlap pairs + 1 truncation summary) in < 100ms instead of 3,123,750 O(N^2) strings', () => {
    const base = buildSyntheticValidFloor();
    const overlappingRooms: Room[] = new Array<Room>(2_500);
    for (let i = 0; i < 2_500; i++) {
      overlappingRooms[i] = {
        id: i,
        x: 1,
        y: 2,
        width: 22,
        height: 5,
        center: { x: 2, y: 4 },
        kind: i === 0 ? 'spawn' : i === 1 ? 'stairs' : 'normal',
      };
    }

    const t0 = performance.now();
    const res = validateDungeonFloor({ ...base, rooms: overlappingRooms });
    const elapsedMs = performance.now() - t0;

    expect(res.ok).toBe(false);
    expect(
      res.errors.length,
      `expected bounded errors (<= 80), got ${res.errors.length}`,
    ).toBeLessThanOrEqual(80);
    const pairErrors = res.errors.filter((e) => e.includes(' overlaps room #'));
    const truncErrors = res.errors.filter((e) =>
      e.includes(`truncated after ${MAX_RECORDED_ROOM_OVERLAPS} overlaps`),
    );
    expect(pairErrors.length).toBe(MAX_RECORDED_ROOM_OVERLAPS);
    expect(truncErrors.length).toBe(1);
    expect(elapsedMs, `2,500 overlapping rooms took ${elapsedMs.toFixed(2)}ms`).toBeLessThan(100);
  });

  it('handles 20,000 disjoint horizontal, 20,000 disjoint vertical-column, 20,000 nested concentric, and 65,536 disjoint edge-touching rooms in < 500ms each with 0 false overlaps and 0 OOM', () => {
    const base = buildSyntheticValidFloor();

    // 1. 20,000 disjoint horizontal rooms
    const horizRooms: Room[] = new Array<Room>(20_000);
    for (let i = 0; i < 20_000; i++) {
      const rx = 1 + i * 3;
      horizRooms[i] = {
        id: i,
        x: rx,
        y: 2,
        width: 3,
        height: 3,
        center: { x: rx + 1, y: 3 },
        kind: i === 0 ? 'spawn' : i === 1 ? 'stairs' : 'normal',
      };
    }
    const tHoriz = performance.now();
    const resHoriz = validateDungeonFloor({ ...base, rooms: horizRooms });
    const horizMs = performance.now() - tHoriz;
    expect(resHoriz.errors.filter((e) => e.includes('overlaps room #'))).toEqual([]);
    expect(resHoriz.errors.filter((e) => e.includes('truncated after'))).toEqual([]);
    expect(horizMs, `20,000 horizontal rooms took ${horizMs.toFixed(2)}ms`).toBeLessThan(500);

    // 2. 20,000 disjoint vertical-column rooms (identical x=1..4, stacked along y — defeats x-only sweep!)
    const vertRooms: Room[] = new Array<Room>(20_000);
    for (let i = 0; i < 20_000; i++) {
      const ry = 2 + i * 3;
      vertRooms[i] = {
        id: i,
        x: 1,
        y: ry,
        width: 3,
        height: 3,
        center: { x: 2, y: ry + 1 },
        kind: i === 0 ? 'spawn' : i === 1 ? 'stairs' : 'normal',
      };
    }
    const tVert = performance.now();
    const resVert = validateDungeonFloor({ ...base, rooms: vertRooms });
    const vertMs = performance.now() - tVert;
    expect(resVert.errors.filter((e) => e.includes('overlaps room #'))).toEqual([]);
    expect(resVert.errors.filter((e) => e.includes('truncated after'))).toEqual([]);
    expect(vertMs, `20,000 vertical-column rooms took ${vertMs.toFixed(2)}ms`).toBeLessThan(500);

    // 3. 20,000 nested concentric overlapping rooms -> bounded at 64 + 1 truncation notice
    const nestedRooms: Room[] = new Array<Room>(20_000);
    for (let i = 0; i < 20_000; i++) {
      nestedRooms[i] = {
        id: i,
        x: 100_000 - i,
        y: 100_000 - i,
        width: 2 * i + 2,
        height: 2 * i + 2,
        center: { x: 100_000, y: 100_000 },
        kind: i === 0 ? 'spawn' : i === 1 ? 'stairs' : 'normal',
      };
    }
    const tNested = performance.now();
    const resNested = validateDungeonFloor({ ...base, rooms: nestedRooms });
    const nestedMs = performance.now() - tNested;
    expect(resNested.ok).toBe(false);
    expect(resNested.errors.filter((e) => e.includes(' overlaps room #')).length).toBe(
      MAX_RECORDED_ROOM_OVERLAPS,
    );
    expect(resNested.errors.filter((e) => e.includes('truncated after')).length).toBe(1);
    expect(nestedMs, `20,000 nested concentric rooms took ${nestedMs.toFixed(2)}ms`).toBeLessThan(500);

    // 4. 65,536 disjoint edge-touching 2x2 rooms packed in a 256x256 grid inside a valid 514x514 floor!
    const gridW = 514;
    const gridH = 514;
    const totalCells = gridW * gridH;
    const gridTiles: TileKind[] = new Array<TileKind>(totalCells).fill('wall');
    for (let y = 1; y < gridH - 1; y++) {
      const rowOffset = y * gridW;
      for (let x = 1; x < gridW - 1; x++) {
        gridTiles[rowOffset + x] = 'floor';
      }
    }
    gridTiles[512 * gridW + 512] = 'stairs_down';

    const maxRooms: Room[] = new Array<Room>(65_536);
    for (let i = 0; i < 65_536; i++) {
      const gx = i & 255;
      const gy = i >>> 8;
      const rx = 1 + gx * 2;
      const ry = 1 + gy * 2;
      maxRooms[i] = {
        id: i,
        x: rx,
        y: ry,
        width: 2,
        height: 2,
        center: { x: rx, y: ry },
        kind: i === 0 ? 'spawn' : i === 65_535 ? 'stairs' : 'normal',
      };
    }
    const maxFloor = updateFloorVisibility({
      floorIndex: 1,
      width: gridW,
      height: gridH,
      tiles: gridTiles,
      visible: new Array<boolean>(totalCells).fill(false),
      explored: new Array<boolean>(totalCells).fill(false),
      rooms: maxRooms,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 512, y: 512 },
      visionRadius: 2,
      encounters: [],
      shrines: [],
      isBossFloor: false,
      stairsUnlocked: true,
    });

    const tMax = performance.now();
    const resMax = validateDungeonFloor(maxFloor);
    const maxMs = performance.now() - tMax;
    expect(resMax.errors).toEqual([]);
    expect(resMax.ok).toBe(true);
    expect(resMax.metrics.roomCount).toBe(65_536);
    expect(maxMs, `65,536 valid disjoint rooms took ${maxMs.toFixed(2)}ms`).toBeLessThan(500);
  });

  it('preserves exact overlap messages on small/touching floors, exact 64 vs 65 truncation boundary, degenerate huge coords, and 100% fuzz parity between sweep-line (N=200) and brute-force oracle', () => {
    const base = buildSyntheticValidFloor();

    // 1. Small overlapping rooms preserve exact "Room #A overlaps room #B" order
    const smallOverlapRooms: readonly Room[] = [
      { id: 10, x: 1, y: 2, width: 5, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
      { id: 20, x: 5, y: 2, width: 5, height: 5, center: { x: 7, y: 4 }, kind: 'normal' },
      { id: 30, x: 10, y: 2, width: 4, height: 5, center: { x: 11, y: 4 }, kind: 'normal' }, // touches #20 at x=10 (no overlap!)
      { id: 40, x: 20, y: 2, width: 3, height: 5, center: { x: 21, y: 4 }, kind: 'stairs' },
    ];
    const smallRes = validateDungeonFloor({ ...base, rooms: smallOverlapRooms });
    expect(smallRes.ok).toBe(false);
    expect(smallRes.errors.filter((e) => e.includes('overlaps room #'))).toEqual([
      'Room #10 overlaps room #20',
    ]);
    expect(smallRes.errors.filter((e) => e.includes('truncated after'))).toEqual([]);

    // 2. Exact 64 overlaps vs 65 overlaps boundary on BOTH direct (N <= 128) and sweep-line (N > 128) paths
    for (const totalRooms of [80, 160] as const) {
      // Build 1 anchor room [1..20, 2..5] + K rooms overlapping ONLY anchor (pairwise disjoint among themselves? No, make 64 disjoint 1x1 rooms inside anchor [1..65, 2..3]!)
      const makeExactK = (k: number): readonly Room[] => {
        const list: Room[] = [
          { id: 0, x: 1, y: 2, width: k, height: 1, center: { x: 1, y: 2 }, kind: 'spawn' },
        ];
        for (let i = 0; i < k; i++) {
          list.push({
            id: i + 1,
            x: 1 + i,
            y: 2,
            width: 1,
            height: 1,
            center: { x: 1 + i, y: 2 },
            kind: i === 0 ? 'stairs' : 'normal',
          });
        }
        // Pad remaining rooms far away and disjoint so totalRooms hits direct vs sweep-line path
        while (list.length < totalRooms) {
          const idx = list.length;
          list.push({
            id: idx,
            x: 1_000 + idx * 3,
            y: 100,
            width: 2,
            height: 2,
            center: { x: 1_000 + idx * 3, y: 100 },
            kind: 'normal',
          });
        }
        return list;
      };

      const res64 = validateDungeonFloor({ ...base, rooms: makeExactK(64) });
      expect(
        res64.errors.filter((e) => e.includes(' overlaps room #')).length,
        `N=${totalRooms} exact 64 overlaps`,
      ).toBe(64);
      expect(
        res64.errors.filter((e) => e.includes('truncated after')).length,
        `N=${totalRooms} exact 64 must NOT truncate`,
      ).toBe(0);

      const res65 = validateDungeonFloor({ ...base, rooms: makeExactK(65) });
      expect(
        res65.errors.filter((e) => e.includes(' overlaps room #')).length,
        `N=${totalRooms} 65 overlaps caps at 64`,
      ).toBe(64);
      expect(
        res65.errors.filter((e) => e.includes('truncated after')).length,
        `N=${totalRooms} 65 overlaps emits 1 truncation notice`,
      ).toBe(1);
    }

    // 3. Randomized deterministic fuzz parity: N = 200 (sweep-line path) vs brute-force oracle across 15 seeds
    for (let seed = 1; seed <= 15; seed++) {
      const rng = createRngCursor(createRngState(46_200 + seed * 97));
      const rooms: Room[] = [];
      const count = 200;
      // Sparse wide range yields 0..40 overlaps; narrow range yields > 64 overlaps
      const range = seed <= 10 ? 120 : 28;
      for (let i = 0; i < count; i++) {
        const rx = rng.nextInt(-20, range);
        const ry = rng.nextInt(-20, range);
        const rw = rng.nextInt(1, 4);
        const rh = rng.nextInt(1, 4);
        rooms.push({
          id: i,
          x: rx,
          y: ry,
          width: rw,
          height: rh,
          center: { x: rx, y: ry },
          kind: i === 0 ? 'spawn' : i === 1 ? 'stairs' : 'normal',
        });
      }

      const expected = bruteForceOverlapPairs(rooms);
      const res = validateDungeonFloor({ ...base, rooms });
      const actualPairs = res.errors.filter((e) => e.includes(' overlaps room #'));
      const actualTrunc = res.errors.filter((e) => e.includes('truncated after'));

      if (expected.length <= MAX_RECORDED_ROOM_OVERLAPS) {
        expect(actualTrunc.length, `seed=${seed} no truncation`).toBe(0);
        expect(actualPairs.slice().sort(), `seed=${seed} exact pair set parity`).toEqual(
          expected.slice().sort(),
        );
      } else {
        expect(actualTrunc.length, `seed=${seed} must truncate`).toBe(1);
        expect(actualPairs.length, `seed=${seed} capped at 64`).toBe(MAX_RECORDED_ROOM_OVERLAPS);
        const expectedSet = new Set<string>(expected);
        const uniqueActual = new Set<string>(actualPairs);
        expect(uniqueActual.size, `seed=${seed} zero duplicate reported pairs`).toBe(
          MAX_RECORDED_ROOM_OVERLAPS,
        );
        for (const msg of actualPairs) {
          expect(expectedSet.has(msg), `seed=${seed} valid overlap pair: ${msg}`).toBe(true);
        }
      }
    }

    // 4. Degenerate float64 precision-loss coordinates (|x| > 2^53 where x + width === x) on sweep-line path (N > 128)
    const hugeCoordRooms: Room[] = [
      { id: 0, x: 0, y: 0, width: 2e16, height: 10, center: { x: 1, y: 1 }, kind: 'spawn' },
      { id: 1, x: 1e16, y: 2, width: 1, height: 2, center: { x: 1e16, y: 2 }, kind: 'stairs' },
    ];
    for (let i = 2; i < 140; i++) {
      hugeCoordRooms.push({
        id: i,
        x: -100 - i * 4,
        y: -100,
        width: 2,
        height: 2,
        center: { x: -100 - i * 4, y: -100 },
        kind: 'normal',
      });
    }
    const hugeCoordRes = validateDungeonFloor({ ...base, rooms: hugeCoordRooms });
    expect(hugeCoordRes.errors.filter((e) => e.includes(' overlaps room #'))).toEqual([
      'Room #0 overlaps room #1',
    ]);
  });
});
