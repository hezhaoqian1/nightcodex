import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  findPath,
  generateDungeonFloor,
  markAltarUsed,
  markEliteTrialResolved,
  markEncounterResolved,
  markSanctuaryUsed,
  markSecretRoomClaimed,
  markShrineClaimed,
  markTrapDisarmed,
  markTrapTriggered,
  markVaultOpened,
  movePlayer,
  revealSecretRoom,
  updateFloorVisibility,
  validateDungeonBatch,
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

const SPARSE_HUGE_LEN = 100_000_000;
const OVER_COLLECTION_CAP_LEN = 65_537;
const OVER_BATCH_CAP_LEN = 200_000;
const OVER_GRID_DIM_W = 1_001;
const OVER_GRID_DIM_H = 1_000;
const HUGE_GRID_DIM = 10_000;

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

function makeEncounter(
  id: string,
  pos: Point,
  aiState: EncounterNode['aiState'] = 'idle',
): EncounterNode {
  return {
    id,
    speciesId: 'night_hound',
    pos,
    tier: 'common',
    aiState,
    aggroRadius: 6,
    resolved: false,
  };
}

function makeSecretFloor(): {
  readonly floor: DungeonFloor;
  readonly secretRoom: SecretRoomNode;
} {
  const width = 9;
  const height = 5;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  for (let y = 1; y <= 3; y++) {
    for (let x = 1; x <= 3; x++) {
      tiles[y * width + x] = 'floor';
    }
    for (let x = 5; x <= 7; x++) {
      tiles[y * width + x] = 'floor';
    }
  }
  tiles[2 * width + 3] = 'stairs_down';
  const secretRoom: SecretRoomNode = {
    id: 'sr_test',
    crackedWallPos: { x: 4, y: 2 },
    pos: { x: 6, y: 2 },
    chamberTiles: [
      { x: 5, y: 1 },
      { x: 6, y: 1 },
      { x: 7, y: 1 },
      { x: 5, y: 2 },
      { x: 6, y: 2 },
      { x: 7, y: 2 },
      { x: 5, y: 3 },
      { x: 6, y: 3 },
      { x: 7, y: 3 },
    ],
    kind: 'relic_cache',
    revealed: false,
    claimed: false,
  };
  const floor = updateFloorVisibility({
    floorIndex: 1,
    width,
    height,
    tiles,
    visible: new Array<boolean>(width * height).fill(false),
    explored: new Array<boolean>(width * height).fill(false),
    rooms: [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
    ],
    playerPos: { x: 2, y: 2 },
    stairsPos: { x: 3, y: 2 },
    visionRadius: 4,
    encounters: [],
    shrines: [],
    secretRooms: [secretRoom],
    isBossFloor: false,
    stairsUnlocked: true,
  });
  return { floor, secretRoom };
}

describe('[WORLD-AUD-44.1][P1] Tracked sparse-array & grid-size caps (0 indexed reads)', () => {
  it('validateDungeonFloor rejects oversized grid dimensions and over-cap/mismatched tiles, visible, and explored with 0 indexed reads', () => {
    const floor = buildSyntheticValidFloor();
    expect(validateDungeonFloor(floor).ok).toBe(true);

    // 1. Oversized dimensions (1_001 x 1_000 and 10_000 x 10_000) matching sparse arrays
    for (const [w, h] of [
      [OVER_GRID_DIM_W, OVER_GRID_DIM_H],
      [HUGE_GRID_DIM, HUGE_GRID_DIM],
    ] as const) {
      const len = w * h;
      const sparseTiles = makeTrackedSparseArrayProxy<TileKind>(len);
      const sparseVisible = makeTrackedSparseArrayProxy<boolean>(len);
      const sparseExplored = makeTrackedSparseArrayProxy<boolean>(len);
      const res = validateDungeonFloor({
        ...floor,
        width: w,
        height: h,
        tiles: sparseTiles.proxy,
        visible: sparseVisible.proxy,
        explored: sparseExplored.proxy,
      });
      expect(res.ok, `${w}x${h} must fail`).toBe(false);
      expect(
        res.errors.some((e) => e.includes('exceed maximum supported grid size')),
        `${w}x${h} error must report grid size cap`,
      ).toBe(true);
      expect(sparseTiles.getIndexReads(), `${w}x${h} tiles index reads`).toBe(0);
      expect(sparseVisible.getIndexReads(), `${w}x${h} visible index reads`).toBe(0);
      expect(sparseExplored.getIndexReads(), `${w}x${h} explored index reads`).toBe(0);
    }

    // 2. Valid 24x9 grid with over-cap / mismatched sparse tiles, visible, explored
    for (const len of [OVER_GRID_DIM_W * OVER_GRID_DIM_H, SPARSE_HUGE_LEN] as const) {
      const sparseTiles = makeTrackedSparseArrayProxy<TileKind>(len);
      const resTiles = validateDungeonFloor({ ...floor, tiles: sparseTiles.proxy });
      expect(resTiles.ok, `tiles len=${len} must fail`).toBe(false);
      expect(sparseTiles.getIndexReads(), `tiles len=${len} index reads`).toBe(0);

      const sparseVisible = makeTrackedSparseArrayProxy<boolean>(len);
      const resVisible = validateDungeonFloor({ ...floor, visible: sparseVisible.proxy });
      expect(resVisible.ok, `visible len=${len} must fail`).toBe(false);
      expect(sparseVisible.getIndexReads(), `visible len=${len} index reads`).toBe(0);

      const sparseExplored = makeTrackedSparseArrayProxy<boolean>(len);
      const resExplored = validateDungeonFloor({ ...floor, explored: sparseExplored.proxy });
      expect(resExplored.ok, `explored len=${len} must fail`).toBe(false);
      expect(sparseExplored.getIndexReads(), `explored len=${len} index reads`).toBe(0);
    }

    // 3. Invalid floor width = 0 with huge sparse tiles/visible/explored
    const invalidDimTiles = makeTrackedSparseArrayProxy<TileKind>(SPARSE_HUGE_LEN);
    const invalidDimVisible = makeTrackedSparseArrayProxy<boolean>(SPARSE_HUGE_LEN);
    const invalidDimExplored = makeTrackedSparseArrayProxy<boolean>(SPARSE_HUGE_LEN);
    const resInvalidDims = validateDungeonFloor({
      ...floor,
      width: 0,
      tiles: invalidDimTiles.proxy,
      visible: invalidDimVisible.proxy,
      explored: invalidDimExplored.proxy,
    });
    expect(resInvalidDims.ok).toBe(false);
    expect(invalidDimTiles.getIndexReads()).toBe(0);
    expect(invalidDimVisible.getIndexReads()).toBe(0);
    expect(invalidDimExplored.getIndexReads()).toBe(0);
  });

  it('validateDungeonFloor rejects over-cap sparse collections (rooms, shrines, sanctuaries, vaults, altars, eliteTrials, encounters, traps, secretRooms, chamberTiles, cumulative chamberTiles) with 0 indexed reads', () => {
    const floor = buildSyntheticValidFloor();

    for (const len of [OVER_COLLECTION_CAP_LEN, SPARSE_HUGE_LEN] as const) {
      const sparseRooms = makeTrackedSparseArrayProxy<Room>(len);
      expect(validateDungeonFloor({ ...floor, rooms: sparseRooms.proxy }).ok).toBe(false);
      expect(sparseRooms.getIndexReads(), `rooms len=${len}`).toBe(0);

      const sparseShrines = makeTrackedSparseArrayProxy<ShrineNode>(len);
      expect(validateDungeonFloor({ ...floor, shrines: sparseShrines.proxy }).ok).toBe(false);
      expect(sparseShrines.getIndexReads(), `shrines len=${len}`).toBe(0);

      const sparseSanctuaries = makeTrackedSparseArrayProxy<SanctuaryNode>(len);
      expect(validateDungeonFloor({ ...floor, sanctuaries: sparseSanctuaries.proxy }).ok).toBe(false);
      expect(sparseSanctuaries.getIndexReads(), `sanctuaries len=${len}`).toBe(0);

      const sparseVaults = makeTrackedSparseArrayProxy<VaultNode>(len);
      expect(validateDungeonFloor({ ...floor, vaults: sparseVaults.proxy }).ok).toBe(false);
      expect(sparseVaults.getIndexReads(), `vaults len=${len}`).toBe(0);

      const sparseAltars = makeTrackedSparseArrayProxy<AltarNode>(len);
      expect(validateDungeonFloor({ ...floor, altars: sparseAltars.proxy }).ok).toBe(false);
      expect(sparseAltars.getIndexReads(), `altars len=${len}`).toBe(0);

      const sparseEliteTrials = makeTrackedSparseArrayProxy<EliteTrialNode>(len);
      expect(validateDungeonFloor({ ...floor, eliteTrials: sparseEliteTrials.proxy }).ok).toBe(false);
      expect(sparseEliteTrials.getIndexReads(), `eliteTrials len=${len}`).toBe(0);

      const sparseEncounters = makeTrackedSparseArrayProxy<EncounterNode>(len);
      expect(validateDungeonFloor({ ...floor, encounters: sparseEncounters.proxy }).ok).toBe(false);
      expect(sparseEncounters.getIndexReads(), `encounters len=${len}`).toBe(0);

      const sparseTraps = makeTrackedSparseArrayProxy<TrapNode>(len);
      expect(validateDungeonFloor({ ...floor, traps: sparseTraps.proxy }).ok).toBe(false);
      expect(sparseTraps.getIndexReads(), `traps len=${len}`).toBe(0);

      const sparseSecretRooms = makeTrackedSparseArrayProxy<SecretRoomNode>(len);
      const resSr = validateDungeonFloor({ ...floor, secretRooms: sparseSecretRooms.proxy });
      expect(resSr.ok).toBe(false);
      expect(
        resSr.errors.some((e) => e.includes('exceeds maximum')),
        `secretRooms len=${len} error mentions cap`,
      ).toBe(true);
      expect(sparseSecretRooms.getIndexReads(), `secretRooms len=${len}`).toBe(0);

      const sparseChamberTiles = makeTrackedSparseArrayProxy<Point>(len);
      const srWithSparseChambers: readonly SecretRoomNode[] = [
        {
          id: 'sr_over_cap',
          pos: { x: 1, y: 1 },
          crackedWallPos: { x: 2, y: 1 },
          chamberTiles: sparseChamberTiles.proxy,
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
      ];
      const resCh = validateDungeonFloor({ ...floor, secretRooms: srWithSparseChambers });
      expect(resCh.ok).toBe(false);
      expect(sparseChamberTiles.getIndexReads(), `chamberTiles len=${len}`).toBe(0);
    }

    // Cumulative chamberTiles across multiple secret rooms (> 65_536 total)
    const firstChambers: Point[] = new Array<Point>(40_000).fill({ x: 1, y: 1 });
    const secondChambers = makeTrackedSparseArrayProxy<Point>(30_000);
    const cumulativeRes = validateDungeonFloor({
      ...floor,
      secretRooms: [
        {
          id: 'sr_cum_0',
          pos: { x: 1, y: 1 },
          crackedWallPos: { x: 2, y: 1 },
          chamberTiles: firstChambers,
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
        {
          id: 'sr_cum_1',
          pos: { x: 3, y: 1 },
          crackedWallPos: { x: 4, y: 1 },
          chamberTiles: secondChambers.proxy,
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
      ],
    });
    expect(cumulativeRes.ok).toBe(false);
    expect(
      cumulativeRes.errors.some((e) => e.includes('cumulative chamberTiles total')),
    ).toBe(true);
    expect(secondChambers.getIndexReads()).toBe(0);
  });

  it('validateDungeonBatch enforces upfront seeds cap (<= 65_536) with 0 indexed reads and 0 generator calls', () => {
    for (const len of [OVER_COLLECTION_CAP_LEN, OVER_BATCH_CAP_LEN, SPARSE_HUGE_LEN] as const) {
      const sparseSeeds = makeTrackedSparseArrayProxy<number>(len);
      let genCalls = 0;
      const report = validateDungeonBatch(sparseSeeds.proxy, (seed) => {
        genCalls += 1;
        return generateDungeonFloor(createRngCursor(createRngState(seed)), {
          width: 20,
          height: 14,
          floorIndex: 1,
        });
      });
      expect(report.totalSeeds, `batch len=${len} totalSeeds`).toBe(0);
      expect(report.passedSeeds, `batch len=${len} passedSeeds`).toBe(0);
      expect(report.failedSeeds, `batch len=${len} failedSeeds`).toBe(0);
      expect(genCalls, `batch len=${len} genCalls`).toBe(0);
      expect(sparseSeeds.getIndexReads(), `batch len=${len} index reads`).toBe(0);
    }
  });

  it('movement.ts (movePlayer, revealSecretRoom, advanceEncounters, findPath, alertEncountersNear, mark*) enforces grid & collection caps with 0 indexed reads', () => {
    const floor = buildSyntheticValidFloor();
    const { floor: secretFloor, secretRoom } = makeSecretFloor();

    // 1. Oversized grid (1_001 x 1_000 and 10_000 x 10_000) fails closed across all grid entry points
    for (const [w, h] of [
      [OVER_GRID_DIM_W, OVER_GRID_DIM_H],
      [HUGE_GRID_DIM, HUGE_GRID_DIM],
    ] as const) {
      const hugeTiles = makeTrackedSparseArrayProxy<TileKind>(w * h);
      const hugeFloor: DungeonFloor = {
        ...floor,
        width: w,
        height: h,
        tiles: hugeTiles.proxy,
      };
      const moveRes = movePlayer(hugeFloor, 'right');
      expect(moveRes.floor).toBe(hugeFloor);
      expect(moveRes.moved).toBe(false);
      expect(moveRes.outcome).toBe('blocked');

      const revRes = revealSecretRoom(hugeFloor, 'sr_test');
      expect(revRes.floor).toBe(hugeFloor);
      expect(revRes.revealed).toBe(false);

      const advRes = advanceEncounters(hugeFloor);
      expect(advRes.floor).toBe(hugeFloor);
      expect(advRes.movedEncounters).toEqual([]);

      expect(findPath(hugeFloor, { x: 2, y: 4 }, { x: 3, y: 4 })).toBeNull();

      const alertRes = alertEncountersNear(hugeFloor, { x: 2, y: 4 }, 4);
      expect(alertRes.floor).toBe(hugeFloor);
      expect(alertRes.alertedIds).toEqual([]);

      expect(hugeTiles.getIndexReads(), `${w}x${h} tiles index reads`).toBe(0);
    }

    // 2. movePlayer: over-cap throwing sparse encounters + POI arrays complete with 0 indexed reads (no try/catch hang!)
    for (const len of [OVER_COLLECTION_CAP_LEN, SPARSE_HUGE_LEN] as const) {
      const sparseEnc = makeTrackedSparseArrayProxy<EncounterNode>(len);
      const moveEnc = movePlayer({ ...floor, encounters: sparseEnc.proxy }, 'right');
      expect(sparseEnc.getIndexReads(), `movePlayer encounters len=${len}`).toBe(0);
      expect(moveEnc.moved).toBe(true);

      const sparseShrines = makeTrackedSparseArrayProxy<ShrineNode>(len);
      const sparseTraps = makeTrackedSparseArrayProxy<TrapNode>(len);
      movePlayer(
        { ...floor, shrines: sparseShrines.proxy, traps: sparseTraps.proxy },
        'right',
      );
      expect(sparseShrines.getIndexReads(), `movePlayer shrines len=${len}`).toBe(0);
      expect(sparseTraps.getIndexReads(), `movePlayer traps len=${len}`).toBe(0);
    }

    // 3. revealSecretRoom: over-cap secretRooms AND over-cap chamberTiles fail closed with 0 indexed reads
    for (const len of [OVER_COLLECTION_CAP_LEN, SPARSE_HUGE_LEN] as const) {
      const sparseSr = makeTrackedSparseArrayProxy<SecretRoomNode>(len);
      const srFloor: DungeonFloor = { ...secretFloor, secretRooms: sparseSr.proxy };
      const revSr = revealSecretRoom(srFloor, secretRoom.id);
      expect(revSr.revealed, `revealSecretRoom secretRooms len=${len}`).toBe(false);
      expect(revSr.floor).toBe(srFloor);
      expect(sparseSr.getIndexReads(), `revealSecretRoom secretRooms len=${len} reads`).toBe(0);

      const sparseChambers = makeTrackedSparseArrayProxy<Point>(len);
      const chFloor: DungeonFloor = {
        ...secretFloor,
        secretRooms: [{ ...secretRoom, chamberTiles: sparseChambers.proxy }],
      };
      const revCh = revealSecretRoom(chFloor, secretRoom.id);
      expect(revCh.revealed, `revealSecretRoom chamberTiles len=${len}`).toBe(false);
      expect(revCh.floor).toBe(chFloor);
      expect(sparseChambers.getIndexReads(), `revealSecretRoom chamberTiles len=${len} reads`).toBe(0);
    }

    // 4. advanceEncounters: over-cap encounters + over-cap visible + over-cap obstacle collections
    for (const len of [OVER_COLLECTION_CAP_LEN, SPARSE_HUGE_LEN] as const) {
      const sparseEnc = makeTrackedSparseArrayProxy<EncounterNode>(len);
      const advFloor: DungeonFloor = { ...floor, encounters: sparseEnc.proxy };
      const advRes = advanceEncounters(advFloor);
      expect(advRes.floor).toBe(advFloor);
      expect(advRes.movedEncounters).toEqual([]);
      expect(sparseEnc.getIndexReads(), `advanceEncounters encounters len=${len}`).toBe(0);

      const chaser = makeEncounter('enc_chaser', { x: 9, y: 4 }, 'chasing');
      const sparseTraps = makeTrackedSparseArrayProxy<TrapNode>(len);
      const sparseVaults = makeTrackedSparseArrayProxy<VaultNode>(len);
      const sparseShrines = makeTrackedSparseArrayProxy<ShrineNode>(len);
      advanceEncounters({
        ...floor,
        encounters: [chaser],
        traps: sparseTraps.proxy,
        vaults: sparseVaults.proxy,
        shrines: sparseShrines.proxy,
      });
      expect(sparseTraps.getIndexReads(), `advanceEncounters traps len=${len}`).toBe(0);
      expect(sparseVaults.getIndexReads(), `advanceEncounters vaults len=${len}`).toBe(0);
      expect(sparseShrines.getIndexReads(), `advanceEncounters shrines len=${len}`).toBe(0);
    }

    const hugeVisible = makeTrackedSparseArrayProxy<boolean>(SPARSE_HUGE_LEN);
    const idleSpotter = makeEncounter('enc_idle', { x: 3, y: 4 }, 'idle');
    advanceEncounters({
      ...floor,
      encounters: [idleSpotter],
      visible: hugeVisible.proxy,
    });
    expect(hugeVisible.getIndexReads()).toBe(0);

    // 5. findPath & alertEncountersNear: over-cap encounters/traps/POIs -> 0 indexed reads
    for (const len of [OVER_COLLECTION_CAP_LEN, SPARSE_HUGE_LEN] as const) {
      const sparseEnc = makeTrackedSparseArrayProxy<EncounterNode>(len);
      const sparseTraps = makeTrackedSparseArrayProxy<TrapNode>(len);
      const sparseShrines = makeTrackedSparseArrayProxy<ShrineNode>(len);
      findPath(
        {
          ...floor,
          encounters: sparseEnc.proxy,
          traps: sparseTraps.proxy,
          shrines: sparseShrines.proxy,
        },
        { x: 2, y: 4 },
        { x: 9, y: 4 },
        { avoidEncounters: true, avoidTraps: true, avoidStaticPois: true },
      );
      expect(sparseEnc.getIndexReads(), `findPath encounters len=${len}`).toBe(0);
      expect(sparseTraps.getIndexReads(), `findPath traps len=${len}`).toBe(0);
      expect(sparseShrines.getIndexReads(), `findPath shrines len=${len}`).toBe(0);

      const sparseAlertEnc = makeTrackedSparseArrayProxy<EncounterNode>(len);
      const alertFloor: DungeonFloor = { ...floor, encounters: sparseAlertEnc.proxy };
      const alertRes = alertEncountersNear(alertFloor, { x: 4, y: 4 }, 6);
      expect(alertRes.floor).toBe(alertFloor);
      expect(alertRes.alertedIds).toEqual([]);
      expect(sparseAlertEnc.getIndexReads(), `alertEncountersNear encounters len=${len}`).toBe(0);
    }

    // 6. All 9 mark* helpers reject over-cap sparse arrays with 0 indexed reads
    for (const len of [OVER_COLLECTION_CAP_LEN, SPARSE_HUGE_LEN] as const) {
      const encProxy = makeTrackedSparseArrayProxy<EncounterNode>(len);
      const fEnc = { ...floor, encounters: encProxy.proxy };
      expect(markEncounterResolved(fEnc, 'e1')).toBe(fEnc);
      expect(encProxy.getIndexReads()).toBe(0);

      const shrProxy = makeTrackedSparseArrayProxy<ShrineNode>(len);
      const fShr = { ...floor, shrines: shrProxy.proxy };
      expect(markShrineClaimed(fShr, 's1')).toBe(fShr);
      expect(shrProxy.getIndexReads()).toBe(0);

      const sanProxy = makeTrackedSparseArrayProxy<SanctuaryNode>(len);
      const fSan = { ...floor, sanctuaries: sanProxy.proxy };
      expect(markSanctuaryUsed(fSan, 'sa1')).toBe(fSan);
      expect(sanProxy.getIndexReads()).toBe(0);

      const vltProxy = makeTrackedSparseArrayProxy<VaultNode>(len);
      const fVlt = { ...floor, vaults: vltProxy.proxy };
      expect(markVaultOpened(fVlt, 'v1')).toBe(fVlt);
      expect(vltProxy.getIndexReads()).toBe(0);

      const altProxy = makeTrackedSparseArrayProxy<AltarNode>(len);
      const fAlt = { ...floor, altars: altProxy.proxy };
      expect(markAltarUsed(fAlt, 'a1')).toBe(fAlt);
      expect(altProxy.getIndexReads()).toBe(0);

      const eltProxy = makeTrackedSparseArrayProxy<EliteTrialNode>(len);
      const fElt = { ...floor, eliteTrials: eltProxy.proxy };
      expect(markEliteTrialResolved(fElt, 'et1')).toBe(fElt);
      expect(eltProxy.getIndexReads()).toBe(0);

      const secProxy = makeTrackedSparseArrayProxy<SecretRoomNode>(len);
      const fSec = { ...floor, secretRooms: secProxy.proxy };
      expect(markSecretRoomClaimed(fSec, 'sr1')).toBe(fSec);
      expect(secProxy.getIndexReads()).toBe(0);

      const trpProxy = makeTrackedSparseArrayProxy<TrapNode>(len);
      const fTrp = { ...floor, traps: trpProxy.proxy };
      expect(markTrapTriggered(fTrp, 't1')).toBe(fTrp);
      expect(markTrapDisarmed(fTrp, 't1')).toBe(fTrp);
      expect(trpProxy.getIndexReads()).toBe(0);
    }
  });

  it('fov.ts (computeVisible & updateFloorVisibility) enforces <= 1_000_000 grid & explored caps with 0 indexed reads', () => {
    const floor = buildSyntheticValidFloor();

    for (const [w, h] of [
      [OVER_GRID_DIM_W, OVER_GRID_DIM_H],
      [HUGE_GRID_DIM, HUGE_GRID_DIM],
    ] as const) {
      const len = w * h;
      const hugeTiles = makeTrackedSparseArrayProxy<TileKind>(len);
      const hugeExplored = makeTrackedSparseArrayProxy<boolean>(len);

      expect(computeVisible(w, h, hugeTiles.proxy, { x: 1, y: 1 }, 5)).toEqual([]);
      expect(hugeTiles.getIndexReads(), `computeVisible ${w}x${h} tiles reads`).toBe(0);

      const hugeFloor: DungeonFloor = {
        ...floor,
        width: w,
        height: h,
        tiles: hugeTiles.proxy,
        explored: hugeExplored.proxy,
      };
      expect(updateFloorVisibility(hugeFloor)).toBe(hugeFloor);
      expect(hugeTiles.getIndexReads(), `updateFloorVisibility ${w}x${h} tiles reads`).toBe(0);
      expect(hugeExplored.getIndexReads(), `updateFloorVisibility ${w}x${h} explored reads`).toBe(0);
    }

    // Mismatched 100M sparse tiles on valid 24x9 grid
    const mismatchTiles = makeTrackedSparseArrayProxy<TileKind>(SPARSE_HUGE_LEN);
    expect(computeVisible(floor.width, floor.height, mismatchTiles.proxy, floor.playerPos, 5)).toEqual([]);
    const mismatchFloor: DungeonFloor = { ...floor, tiles: mismatchTiles.proxy };
    expect(updateFloorVisibility(mismatchFloor)).toBe(mismatchFloor);
    expect(mismatchTiles.getIndexReads()).toBe(0);

    // Over-cap 100M sparse explored on valid 24x9 grid -> 0 indexed reads on explored
    const sparseExplored = makeTrackedSparseArrayProxy<boolean>(SPARSE_HUGE_LEN);
    const visOut = updateFloorVisibility({ ...floor, explored: sparseExplored.proxy });
    expect(sparseExplored.getIndexReads()).toBe(0);
    expect(visOut.explored.length).toBe(floor.width * floor.height);
  });
});

describe('[WORLD-AUD-44.1][P1] Unproxied 100_000_000-length plain sparse arrays complete in < 100ms with 0 OOM', () => {
  it('handles length = 100_000_000 unproxied sparse arrays across validator, movement, and fov in < 100ms', () => {
    const floor = buildSyntheticValidFloor();
    const { floor: secretFloor, secretRoom } = makeSecretFloor();

    const sparseTiles = makeSparseArray<TileKind>(SPARSE_HUGE_LEN);
    const sparseBools = makeSparseArray<boolean>(SPARSE_HUGE_LEN);
    const sparseRooms = makeSparseArray<Room>(SPARSE_HUGE_LEN);
    const sparseEncounters = makeSparseArray<EncounterNode>(SPARSE_HUGE_LEN);
    const sparseSecrets = makeSparseArray<SecretRoomNode>(SPARSE_HUGE_LEN);
    const sparsePoints = makeSparseArray<Point>(SPARSE_HUGE_LEN);
    const sparseTraps = makeSparseArray<TrapNode>(SPARSE_HUGE_LEN);
    const sparseSeeds = makeSparseArray<number>(SPARSE_HUGE_LEN);

    const t0 = performance.now();

    // Validator
    expect(
      validateDungeonFloor({
        ...floor,
        width: HUGE_GRID_DIM,
        height: HUGE_GRID_DIM,
        tiles: sparseTiles,
        visible: sparseBools,
        explored: sparseBools,
      }).ok,
    ).toBe(false);
    expect(validateDungeonFloor({ ...floor, tiles: sparseTiles }).ok).toBe(false);
    expect(validateDungeonFloor({ ...floor, visible: sparseBools }).ok).toBe(false);
    expect(validateDungeonFloor({ ...floor, explored: sparseBools }).ok).toBe(false);
    expect(validateDungeonFloor({ ...floor, rooms: sparseRooms }).ok).toBe(false);
    expect(validateDungeonFloor({ ...floor, encounters: sparseEncounters }).ok).toBe(false);
    expect(validateDungeonFloor({ ...floor, secretRooms: sparseSecrets }).ok).toBe(false);
    expect(
      validateDungeonFloor({
        ...floor,
        secretRooms: [{ ...secretRoom, chamberTiles: sparsePoints }],
      }).ok,
    ).toBe(false);
    expect(
      validateDungeonBatch(sparseSeeds, () => floor).totalSeeds,
    ).toBe(0);

    // Movement
    const hugeGridFloor: DungeonFloor = {
      ...floor,
      width: HUGE_GRID_DIM,
      height: HUGE_GRID_DIM,
      tiles: sparseTiles,
    };
    expect(movePlayer(hugeGridFloor, 'right').moved).toBe(false);
    expect(movePlayer({ ...floor, encounters: sparseEncounters }, 'right').moved).toBe(true);
    expect(
      revealSecretRoom({ ...secretFloor, secretRooms: sparseSecrets }, secretRoom.id).revealed,
    ).toBe(false);
    expect(
      revealSecretRoom(
        { ...secretFloor, secretRooms: [{ ...secretRoom, chamberTiles: sparsePoints }] },
        secretRoom.id,
      ).revealed,
    ).toBe(false);
    expect(
      advanceEncounters({ ...floor, encounters: sparseEncounters }).movedEncounters,
    ).toEqual([]);
    expect(
      findPath(
        { ...floor, encounters: sparseEncounters, traps: sparseTraps },
        { x: 2, y: 4 },
        { x: 9, y: 4 },
        { avoidEncounters: true, avoidTraps: true },
      ),
    ).not.toBeNull();
    expect(
      alertEncountersNear({ ...floor, encounters: sparseEncounters }, { x: 4, y: 4 }, 6).alertedIds,
    ).toEqual([]);
    expect(markEncounterResolved({ ...floor, encounters: sparseEncounters }, 'e1').encounters).toBe(
      sparseEncounters,
    );

    // FOV
    expect(computeVisible(HUGE_GRID_DIM, HUGE_GRID_DIM, sparseTiles, { x: 1, y: 1 }, 5)).toEqual([]);
    expect(updateFloorVisibility(hugeGridFloor)).toBe(hugeGridFloor);
    expect(updateFloorVisibility({ ...floor, explored: sparseBools }).explored.length).toBe(
      floor.width * floor.height,
    );

    const elapsedMs = performance.now() - t0;
    expect(elapsedMs, `all 100M unproxied sparse calls took ${elapsedMs.toFixed(2)}ms`).toBeLessThan(
      100,
    );
  });
});

describe('[WORLD-AUD-44.1][P1] Positive baseline parity (valid floors & grids > 65_536 cells <= 1_000_000)', () => {
  it('preserves full happy-path semantics across generated floors and large grids (300x300 = 90_000 cells)', () => {
    const generated = generateDungeonFloor(createRngCursor(createRngState(4401)), {
      width: 36,
      height: 24,
      floorIndex: 1,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeEliteTrial: true,
      includeTraps: true,
      includeSecretRoom: true,
    });
    expect(validateDungeonFloor(generated).ok).toBe(true);

    const batch = validateDungeonBatch([4401, 4402, 4403], (seed) =>
      generateDungeonFloor(createRngCursor(createRngState(seed)), {
        width: 32,
        height: 22,
        floorIndex: 1,
      }),
    );
    expect(batch.totalSeeds).toBe(3);
    expect(batch.passedSeeds).toBe(3);
    expect(batch.failedSeeds).toBe(0);

    const { floor: secretFloor, secretRoom } = makeSecretFloor();
    const rev = revealSecretRoom(secretFloor, secretRoom.id);
    expect(rev.revealed).toBe(true);
    expect(rev.secretRoomId).toBe(secretRoom.id);

    // Grid with 90_000 cells (> 65_536 collection cap, <= 1_000_000 grid cap) works cleanly
    const largeW = 300;
    const largeH = 300;
    const largeTiles: TileKind[] = new Array<TileKind>(largeW * largeH).fill('wall');
    for (let y = 1; y <= 5; y++) {
      for (let x = 1; x <= 5; x++) {
        largeTiles[y * largeW + x] = 'floor';
      }
    }
    const vis = computeVisible(largeW, largeH, largeTiles, { x: 2, y: 2 }, 2);
    expect(vis.length).toBe(largeW * largeH);
    expect(vis[2 * largeW + 2]).toBe(true);
    expect(vis[2 * largeW + 3]).toBe(true);

    const largeFloor = updateFloorVisibility({
      floorIndex: 1,
      width: largeW,
      height: largeH,
      tiles: largeTiles,
      visible: new Array<boolean>(largeW * largeH).fill(false),
      explored: new Array<boolean>(largeW * largeH).fill(false),
      rooms: [],
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 5, y: 5 },
      visionRadius: 2,
      encounters: [makeEncounter('enc_large', { x: 4, y: 2 }, 'idle')],
      shrines: [],
      isBossFloor: false,
      stairsUnlocked: true,
    });
    expect(largeFloor.visible[2 * largeW + 4]).toBe(true);
    const advLarge = advanceEncounters(largeFloor);
    expect(advLarge.floor.encounters[0]?.aiState).toBe('chasing');
  });
});
