import { describe, expect, it } from 'vitest';
import {
  advanceCourtyardHearths,
  advancePatrolLanterns,
  advanceSteleBraziers,
  applyCourtyardHearthVisibility,
  applyPatrolLanternVisibility,
  applySteleBrazierVisibility,
  COURTYARD_HEARTH_MAX_COUNT,
  createCourtyardHearths,
  igniteSteleBrazier,
  kindleCourtyardHearth,
  updateFloorVisibility,
  validateCourtyardHearths,
  type AltarNode,
  type CourtyardHearthNode,
  type DungeonFloor,
  type EliteTrialNode,
  type EncounterNode,
  type PatrolLanternNode,
  type Point,
  type Room,
  type SanctuaryNode,
  type SecretRoomNode,
  type ShrineNode,
  type SteleBrazierNode,
  type TileKind,
  type TrapNode,
  type VaultNode,
} from '../src/sim/dungeon';

const SPARSE_HUGE_LEN = 100_000_000;
const SPARSE_TRACKED_LEN = 100_000_000;
const OVER_COLLECTION_CAP_LEN = 65_537;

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

function buildSynthetic1FFloor(): {
  readonly floor: DungeonFloor;
  readonly hearths: readonly CourtyardHearthNode[];
  readonly firstHearth: CourtyardHearthNode;
} {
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
    visionRadius: 3,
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
  const floor = updateFloorVisibility(rawFloor);
  const hearths = createCourtyardHearths(floor);
  const firstHearth = hearths[0];
  if (firstHearth === undefined) {
    throw new Error('Expected at least 1 generated courtyard hearth on synthetic 1F floor');
  }
  return { floor, hearths, firstHearth };
}

describe('[AUD-11E-1][P2] Tracked sparse-array cap hardening (0 indexed reads before business/safe cap)', () => {
  it('validateCourtyardHearths rejects over-cap hearths (4, 65_537, 100_000_000) with 0 indexed reads and preserves hearthCount', () => {
    const { floor } = buildSynthetic1FFloor();

    for (const len of [COURTYARD_HEARTH_MAX_COUNT + 1, OVER_COLLECTION_CAP_LEN, SPARSE_TRACKED_LEN]) {
      const sparseHearths = makeTrackedSparseArrayProxy<CourtyardHearthNode>(len);
      const res = validateCourtyardHearths(floor, sparseHearths.proxy);
      expect(res.ok, `hearths len=${len} must fail validation`).toBe(false);
      expect(res.hearthCount, `hearths len=${len} hearthCount`).toBe(len);
      expect(
        res.errors.some((err) => err.includes(`exceeds maximum ${COURTYARD_HEARTH_MAX_COUNT}`)),
        `hearths len=${len} error mentions max count`,
      ).toBe(true);
      expect(sparseHearths.getIndexReads(), `hearths len=${len} index reads`).toBe(0);
    }
  });

  it('validateCourtyardHearths rejects mismatched, oversized-grid, and invalid-dimension sparse floor.tiles with 0 indexed reads', () => {
    const { floor, hearths } = buildSynthetic1FFloor();

    // 1. Valid 24x9 dimensions, mismatched sparse tiles length
    const mismatchTiles = makeTrackedSparseArrayProxy<TileKind>(SPARSE_TRACKED_LEN);
    const mismatchRes = validateCourtyardHearths(
      { ...floor, tiles: mismatchTiles.proxy },
      hearths,
    );
    expect(mismatchRes.ok).toBe(false);
    expect(
      mismatchRes.errors.some((err) => err.includes('does not match width * height')),
    ).toBe(true);
    expect(mismatchTiles.getIndexReads()).toBe(0);

    // 2. Oversized 10_000 x 10_000 dimensions matching sparse tiles length (100_000_000 > 1_000_000 cap)
    const hugeGridTiles = makeTrackedSparseArrayProxy<TileKind>(SPARSE_HUGE_LEN);
    const hugeGridRes = validateCourtyardHearths(
      { ...floor, width: 10_000, height: 10_000, tiles: hugeGridTiles.proxy },
      hearths,
    );
    expect(hugeGridRes.ok).toBe(false);
    expect(
      hugeGridRes.errors.some((err) => err.includes('exceed maximum supported grid size')),
    ).toBe(true);
    expect(hugeGridTiles.getIndexReads()).toBe(0);

    // 3. Invalid floor width = 0 with sparse tiles length
    const invalidDimTiles = makeTrackedSparseArrayProxy<TileKind>(SPARSE_TRACKED_LEN);
    const invalidDimRes = validateCourtyardHearths(
      { ...floor, width: 0, tiles: invalidDimTiles.proxy },
      hearths,
    );
    expect(invalidDimRes.ok).toBe(false);
    expect(invalidDimTiles.getIndexReads()).toBe(0);
  });

  it('validateCourtyardHearths rejects over-cap sparse floor collections (rooms/shrines/sanctuaries/vaults/altars/eliteTrials/traps/secretRooms/chamberTiles/encounters) with 0 indexed reads', () => {
    const { floor, hearths } = buildSynthetic1FFloor();

    const sparseRooms = makeTrackedSparseArrayProxy<Room>(SPARSE_TRACKED_LEN);
    expect(validateCourtyardHearths({ ...floor, rooms: sparseRooms.proxy }, hearths).ok).toBe(false);
    expect(sparseRooms.getIndexReads()).toBe(0);

    const sparseShrines = makeTrackedSparseArrayProxy<ShrineNode>(SPARSE_TRACKED_LEN);
    expect(validateCourtyardHearths({ ...floor, shrines: sparseShrines.proxy }, hearths).ok).toBe(false);
    expect(sparseShrines.getIndexReads()).toBe(0);

    const sparseSanctuaries = makeTrackedSparseArrayProxy<SanctuaryNode>(SPARSE_TRACKED_LEN);
    expect(
      validateCourtyardHearths({ ...floor, sanctuaries: sparseSanctuaries.proxy }, hearths).ok,
    ).toBe(false);
    expect(sparseSanctuaries.getIndexReads()).toBe(0);

    const sparseVaults = makeTrackedSparseArrayProxy<VaultNode>(SPARSE_TRACKED_LEN);
    expect(validateCourtyardHearths({ ...floor, vaults: sparseVaults.proxy }, hearths).ok).toBe(false);
    expect(sparseVaults.getIndexReads()).toBe(0);

    const sparseAltars = makeTrackedSparseArrayProxy<AltarNode>(SPARSE_TRACKED_LEN);
    expect(validateCourtyardHearths({ ...floor, altars: sparseAltars.proxy }, hearths).ok).toBe(false);
    expect(sparseAltars.getIndexReads()).toBe(0);

    const sparseEliteTrials = makeTrackedSparseArrayProxy<EliteTrialNode>(SPARSE_TRACKED_LEN);
    expect(
      validateCourtyardHearths({ ...floor, eliteTrials: sparseEliteTrials.proxy }, hearths).ok,
    ).toBe(false);
    expect(sparseEliteTrials.getIndexReads()).toBe(0);

    const sparseTraps = makeTrackedSparseArrayProxy<TrapNode>(SPARSE_TRACKED_LEN);
    expect(validateCourtyardHearths({ ...floor, traps: sparseTraps.proxy }, hearths).ok).toBe(false);
    expect(sparseTraps.getIndexReads()).toBe(0);

    const sparseSecretRooms = makeTrackedSparseArrayProxy<SecretRoomNode>(SPARSE_TRACKED_LEN);
    expect(
      validateCourtyardHearths({ ...floor, secretRooms: sparseSecretRooms.proxy }, hearths).ok,
    ).toBe(false);
    expect(sparseSecretRooms.getIndexReads()).toBe(0);

    const sparseChamberTiles = makeTrackedSparseArrayProxy<Point>(SPARSE_TRACKED_LEN);
    const srWithSparseChambers: readonly SecretRoomNode[] = [
      {
        id: 'sr_sparse_chambers',
        pos: { x: 1, y: 1 },
        crackedWallPos: { x: 2, y: 1 },
        chamberTiles: sparseChamberTiles.proxy,
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
      },
    ];
    expect(
      validateCourtyardHearths({ ...floor, secretRooms: srWithSparseChambers }, hearths).ok,
    ).toBe(false);
    expect(sparseChamberTiles.getIndexReads()).toBe(0);

    const sparseEncounters = makeTrackedSparseArrayProxy<EncounterNode>(SPARSE_TRACKED_LEN);
    expect(
      validateCourtyardHearths({ ...floor, encounters: sparseEncounters.proxy }, hearths).ok,
    ).toBe(false);
    expect(sparseEncounters.getIndexReads()).toBe(0);
  });

  it('kindleCourtyardHearth, advanceCourtyardHearths, applyCourtyardHearthVisibility, createCourtyardHearths, and sibling 2F/3F theme helpers reject sparse arrays with 0 indexed reads', () => {
    const { floor, firstHearth } = buildSynthetic1FFloor();

    // 1. kindleCourtyardHearth & advanceCourtyardHearths enforce COURTYARD_HEARTH_MAX_COUNT (<= 3)
    for (const len of [COURTYARD_HEARTH_MAX_COUNT + 1, OVER_COLLECTION_CAP_LEN, SPARSE_TRACKED_LEN]) {
      const sparseKindle = makeTrackedSparseArrayProxy<CourtyardHearthNode>(len);
      const kindleRes = kindleCourtyardHearth(floor, sparseKindle.proxy, firstHearth.pos);
      expect(kindleRes.floor).toBe(floor);
      expect(kindleRes.hearths).toBe(sparseKindle.proxy);
      expect(kindleRes.kindledId).toBeUndefined();
      expect(kindleRes.newlyRevealedTiles).toBe(0);
      expect(kindleRes.revealedCrackedWallIds).toEqual([]);
      expect(sparseKindle.getIndexReads(), `kindle len=${len} index reads`).toBe(0);

      const sparseAdvance = makeTrackedSparseArrayProxy<CourtyardHearthNode>(len);
      expect(advanceCourtyardHearths(sparseAdvance.proxy)).toEqual([]);
      expect(sparseAdvance.getIndexReads(), `advance len=${len} index reads`).toBe(0);
    }

    // 2. applyCourtyardHearthVisibility enforces COURTYARD_HEARTH_MAX_COUNT (<= 3) and fails closed
    //    preserving active hearth light (strictly non-vacuous against kindledFloor!)
    const kindledSetup = kindleCourtyardHearth(floor, [firstHearth], firstHearth.pos);
    expect(kindledSetup.kindledId).toBe(firstHearth.id);
    const kindledFloor = kindledSetup.floor;
    const hIdx = firstHearth.pos.y * floor.width + firstHearth.pos.x;
    expect(floor.visible[hIdx]).toBe(false);
    expect(kindledFloor.visible[hIdx]).toBe(true);

    for (const len of [COURTYARD_HEARTH_MAX_COUNT + 1, OVER_COLLECTION_CAP_LEN, SPARSE_TRACKED_LEN]) {
      const sparseVisHearths = makeTrackedSparseArrayProxy<CourtyardHearthNode>(len);
      const resVis = applyCourtyardHearthVisibility(kindledFloor, sparseVisHearths.proxy);
      expect(resVis, `applyVis len=${len} fails closed`).toBe(kindledFloor);
      expect(resVis.visible[hIdx], `applyVis len=${len} preserves active hearth light`).toBe(true);
      expect(sparseVisHearths.getIndexReads(), `applyVis len=${len} index reads`).toBe(0);
    }

    const sparseVisible = makeTrackedSparseArrayProxy<boolean>(SPARSE_HUGE_LEN);
    const sparseVisFloor: DungeonFloor = { ...floor, visible: sparseVisible.proxy };
    expect(applyCourtyardHearthVisibility(sparseVisFloor, [firstHearth])).toBe(sparseVisFloor);
    expect(sparseVisible.getIndexReads()).toBe(0);

    // 3. Oversized grid (10_000 x 10_000) + sparse tiles fails closed with 0 indexed reads
    const hugeTiles = makeTrackedSparseArrayProxy<TileKind>(SPARSE_HUGE_LEN);
    const hugeFloor: DungeonFloor = {
      ...floor,
      width: 10_000,
      height: 10_000,
      tiles: hugeTiles.proxy,
    };
    expect(applyCourtyardHearthVisibility(hugeFloor, [firstHearth])).toBe(hugeFloor);
    expect(kindleCourtyardHearth(hugeFloor, [firstHearth], firstHearth.pos).floor).toBe(hugeFloor);
    expect(createCourtyardHearths(hugeFloor)).toEqual([]);
    expect(hugeTiles.getIndexReads()).toBe(0);

    // 4. createCourtyardHearths rejects sparse rooms / encounters / secretRooms with 0 indexed reads
    const sparseRooms = makeTrackedSparseArrayProxy<Room>(SPARSE_TRACKED_LEN);
    expect(createCourtyardHearths({ ...floor, rooms: sparseRooms.proxy })).toEqual([]);
    expect(sparseRooms.getIndexReads()).toBe(0);

    const sparseEnc = makeTrackedSparseArrayProxy<EncounterNode>(SPARSE_TRACKED_LEN);
    expect(createCourtyardHearths({ ...floor, encounters: sparseEnc.proxy })).toEqual([]);
    expect(sparseEnc.getIndexReads()).toBe(0);

    // 5. Sibling 2F Stele Braziers & 3F Patrol Lanterns fail CLOSED on over-cap sparse arrays
    //    preserving active brazier / lantern light (strictly non-vacuous!) with 0 indexed reads
    const activeBrazier: SteleBrazierNode = {
      id: 'brazier-far',
      pos: { x: firstHearth.pos.x, y: firstHearth.pos.y },
      roomId: firstHearth.roomId,
      state: 'lit',
      turnsRemaining: 5,
      lightRadius: 4,
      alertRadius: 5,
    };
    const litBrazierFloor = applySteleBrazierVisibility(floor, [activeBrazier]);
    expect(litBrazierFloor.visible[hIdx]).toBe(true);
    const sparseBraziersVis = makeTrackedSparseArrayProxy<SteleBrazierNode>(SPARSE_TRACKED_LEN);
    const resBrazierVis = applySteleBrazierVisibility(litBrazierFloor, sparseBraziersVis.proxy);
    expect(resBrazierVis, 'applySteleBrazierVisibility over-cap fails closed').toBe(litBrazierFloor);
    expect(resBrazierVis.visible[hIdx], 'active brazier light preserved').toBe(true);
    expect(sparseBraziersVis.getIndexReads()).toBe(0);

    const sparseBraziersIgnite = makeTrackedSparseArrayProxy<SteleBrazierNode>(SPARSE_TRACKED_LEN);
    const igniteRes = igniteSteleBrazier(floor, sparseBraziersIgnite.proxy, firstHearth.pos);
    expect(igniteRes.floor).toBe(floor);
    expect(igniteRes.ignitedId).toBeUndefined();
    expect(sparseBraziersIgnite.getIndexReads()).toBe(0);

    const sparseBraziersAdv = makeTrackedSparseArrayProxy<SteleBrazierNode>(SPARSE_TRACKED_LEN);
    expect(advanceSteleBraziers(sparseBraziersAdv.proxy)).toEqual([]);
    expect(sparseBraziersAdv.getIndexReads()).toBe(0);

    const activeLantern: PatrolLanternNode = {
      id: 'lantern-far',
      route: [{ x: firstHearth.pos.x, y: firstHearth.pos.y }],
      routeIndex: 0,
      lightRadius: 4,
    };
    const litLanternFloor = applyPatrolLanternVisibility(floor, [activeLantern]);
    expect(litLanternFloor.visible[hIdx]).toBe(true);
    const sparseLanternsVis = makeTrackedSparseArrayProxy<PatrolLanternNode>(SPARSE_TRACKED_LEN);
    const resLanternVis = applyPatrolLanternVisibility(litLanternFloor, sparseLanternsVis.proxy);
    expect(resLanternVis, 'applyPatrolLanternVisibility over-cap fails closed').toBe(litLanternFloor);
    expect(resLanternVis.visible[hIdx], 'active patrol lantern light preserved').toBe(true);
    expect(sparseLanternsVis.getIndexReads()).toBe(0);

    const sparseLanternsAdv = makeTrackedSparseArrayProxy<PatrolLanternNode>(SPARSE_TRACKED_LEN);
    expect(advancePatrolLanterns(sparseLanternsAdv.proxy)).toEqual([]);
    expect(sparseLanternsAdv.getIndexReads()).toBe(0);
  });
});

describe('[AUD-11E-1][P2] Real unproxied sparse arrays (length = 100_000_000) complete in < 50ms with 0 OOM', () => {
  it('handles length = 100_000_000 plain sparse arrays across all 1F/2F/3F entry points in < 50ms', () => {
    const { floor, hearths, firstHearth } = buildSynthetic1FFloor();
    const sparseHearths = makeSparseArray<CourtyardHearthNode>(SPARSE_HUGE_LEN);
    const sparseTiles = makeSparseArray<TileKind>(SPARSE_HUGE_LEN);
    const sparseRooms = makeSparseArray<Room>(SPARSE_HUGE_LEN);
    const sparseEncounters = makeSparseArray<EncounterNode>(SPARSE_HUGE_LEN);
    const sparseBraziers = makeSparseArray<SteleBrazierNode>(SPARSE_HUGE_LEN);
    const sparseLanterns = makeSparseArray<PatrolLanternNode>(SPARSE_HUGE_LEN);

    const t0 = performance.now();

    const valHearths = validateCourtyardHearths(floor, sparseHearths);
    expect(valHearths.ok).toBe(false);
    expect(valHearths.hearthCount).toBe(SPARSE_HUGE_LEN);

    const valTiles = validateCourtyardHearths({ ...floor, tiles: sparseTiles }, hearths);
    expect(valTiles.ok).toBe(false);

    const valHugeGrid = validateCourtyardHearths(
      { ...floor, width: 10_000, height: 10_000, tiles: sparseTiles },
      hearths,
    );
    expect(valHugeGrid.ok).toBe(false);

    const valRooms = validateCourtyardHearths({ ...floor, rooms: sparseRooms }, hearths);
    expect(valRooms.ok).toBe(false);

    const valEncounters = validateCourtyardHearths(
      { ...floor, encounters: sparseEncounters },
      hearths,
    );
    expect(valEncounters.ok).toBe(false);

    const kindled = kindleCourtyardHearth(floor, sparseHearths, firstHearth.pos);
    expect(kindled.floor).toBe(floor);
    expect(kindled.kindledId).toBeUndefined();

    expect(advanceCourtyardHearths(sparseHearths)).toEqual([]);
    expect(applyCourtyardHearthVisibility(floor, sparseHearths)).toBe(floor);

    expect(applySteleBrazierVisibility(floor, sparseBraziers)).toBe(floor);
    expect(advanceSteleBraziers(sparseBraziers)).toEqual([]);
    expect(igniteSteleBrazier(floor, sparseBraziers, firstHearth.pos).ignitedId).toBeUndefined();

    expect(applyPatrolLanternVisibility(floor, sparseLanterns)).toBe(floor);
    expect(advancePatrolLanterns(sparseLanterns)).toEqual([]);

    const elapsedMs = performance.now() - t0;
    expect(elapsedMs, `all 100M sparse-array calls took ${elapsedMs.toFixed(2)}ms`).toBeLessThan(50);
  });
});

describe('[AUD-11E-1][P2] Positive baseline parity for valid 0..3 hearths', () => {
  it('preserves full validation, kindling, advancement, and visibility semantics for valid 1F hearths', () => {
    const { floor, hearths, firstHearth } = buildSynthetic1FFloor();
    expect(hearths.length).toBeGreaterThanOrEqual(1);
    expect(hearths.length).toBeLessThanOrEqual(COURTYARD_HEARTH_MAX_COUNT);

    const val0 = validateCourtyardHearths(floor, hearths);
    expect(val0.ok).toBe(true);
    expect(val0.hearthCount).toBe(hearths.length);
    expect(val0.dimCount).toBe(hearths.length);

    const kindled = kindleCourtyardHearth(floor, hearths, firstHearth.pos);
    expect(kindled.kindledId).toBe(firstHearth.id);
    expect(kindled.floor).not.toBe(floor);
    expect(validateCourtyardHearths(kindled.floor, kindled.hearths).ok).toBe(true);

    const ticked = advanceCourtyardHearths(kindled.hearths);
    expect(ticked[0]?.state).toBe('kindled');
    expect(ticked[0]?.turnsRemaining).toBe(7);

    const vis = applyCourtyardHearthVisibility(kindled.floor, ticked);
    expect(vis).toBe(kindled.floor);
    expect(validateCourtyardHearths(vis, ticked).ok).toBe(true);
  });
});
