import { describe, expect, it } from 'vitest';
import {
  generateDungeonFloor,
  updateFloorVisibility,
  validateDungeonFloor,
  type AltarNode,
  type DungeonFloor,
  type EliteTrialNode,
  type EncounterNode,
  type Point,
  type Room,
  type SecretRoomNode,
  type ShrineNode,
  type TileKind,
  type TrapNode,
  type VaultNode,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function buildOpenFloor(width: number, height: number): {
  readonly tiles: TileKind[];
  readonly visible: boolean[];
  readonly explored: boolean[];
} {
  const total = width * height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  for (let y = 1; y < height - 1; y++) {
    const rowOffset = y * width;
    for (let x = 1; x < width - 1; x++) {
      tiles[rowOffset + x] = 'floor';
    }
  }
  const visible = new Array<boolean>(total).fill(true);
  const explored = new Array<boolean>(total).fill(true);
  return { tiles, visible, explored };
}

function makeBaseFloor(
  width: number,
  height: number,
  overrides: Partial<DungeonFloor> = {},
): DungeonFloor {
  const { tiles, visible, explored } = buildOpenFloor(width, height);
  const stairsPos = overrides.stairsPos ?? { x: width - 2, y: height - 2 };
  if (overrides.tiles === undefined) {
    tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';
  }
  const playerPos = overrides.playerPos ?? { x: 1, y: 1 };
  const rooms: readonly Room[] = overrides.rooms ?? [
    { id: 0, x: 1, y: 1, width: 2, height: 2, center: { x: 1, y: 1 }, kind: 'spawn' },
    {
      id: 1,
      x: width - 3,
      y: height - 3,
      width: 2,
      height: 2,
      center: { x: stairsPos.x, y: stairsPos.y },
      kind: 'stairs',
    },
  ];

  return {
    floorIndex: 2,
    width,
    height,
    tiles: overrides.tiles ?? tiles,
    visible: overrides.visible ?? visible,
    explored: overrides.explored ?? explored,
    rooms,
    playerPos,
    stairsPos,
    visionRadius: overrides.visionRadius ?? 5,
    encounters: overrides.encounters ?? [],
    shrines: overrides.shrines ?? [],
    sanctuaries: overrides.sanctuaries ?? [],
    vaults: overrides.vaults ?? [],
    altars: overrides.altars ?? [],
    eliteTrials: overrides.eliteTrials ?? [],
    traps: overrides.traps ?? [],
    secretRooms: overrides.secretRooms ?? [],
    isBossFloor: overrides.isBossFloor ?? false,
    stairsUnlocked: overrides.stairsUnlocked ?? true,
  };
}

function bruteForcePointInAnyRoom(p: Point, rooms: readonly Room[]): boolean {
  for (const r of rooms) {
    if (
      r.width >= 1 &&
      r.height >= 1 &&
      p.x >= r.x &&
      p.x < r.x + r.width &&
      p.y >= r.y &&
      p.y < r.y + r.height
    ) {
      return true;
    }
  }
  return false;
}

describe('[WORLD-AUD-47.1][P1] validateDungeonFloor O(N^2) & O(N*W*H) algorithmic DoS hardening', () => {
  it('Vector 1 (detectDetourLoop): rejects 4,000 overlapping full-grid rooms on 300x300 (90,000 tiles) in < 150ms instead of O(R*W*H) 355M pixel-paints', () => {
    const width = 300;
    const height = 300;
    const roomCount = 4_000;
    const rooms: Room[] = new Array<Room>(roomCount);
    for (let i = 0; i < roomCount; i++) {
      rooms[i] = {
        id: i,
        x: 1,
        y: 1,
        width: width - 2,
        height: height - 2,
        center: { x: 2, y: 2 },
        kind: i === 0 ? 'spawn' : i === 1 ? 'stairs' : 'normal',
      };
    }

    const floor = makeBaseFloor(width, height, { rooms });
    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.ok).toBe(false);
    expect(res.errors.filter((e) => e.includes(' overlaps room #')).length).toBe(64);
    expect(res.errors.filter((e) => e.includes('truncated after 64 overlaps')).length).toBe(1);
    expect(
      elapsedMs,
      `Vector 1 (4,000 overlapping full-grid rooms on 300x300) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(150);
  });

  it('Vector 2a (bidirectional shrine/vault/altar/elite rooms): validates 4,000 disjoint shrineRooms x 4,000 shrines in < 150ms with 0 errors', () => {
    // 64 x 64 grid of disjoint 2x2 rooms inside a 132x132 floor (4,096 slots).
    const width = 132;
    const height = 132;
    const rooms: Room[] = [];
    const shrines: ShrineNode[] = [];

    // Slot (0,0) = spawn, slot (63,63) = stairs, 4,000 slots = shrine rooms
    rooms.push({ id: 0, x: 1, y: 1, width: 2, height: 2, center: { x: 1, y: 1 }, kind: 'spawn' });
    let nextId = 1;
    for (let gy = 0; gy < 64 && shrines.length < 4_000; gy++) {
      for (let gx = 0; gx < 64 && shrines.length < 4_000; gx++) {
        if ((gx === 0 && gy === 0) || (gx === 63 && gy === 63)) continue;
        const rx = 1 + gx * 2;
        const ry = 1 + gy * 2;
        rooms.push({
          id: nextId,
          x: rx,
          y: ry,
          width: 2,
          height: 2,
          center: { x: rx, y: ry },
          kind: 'shrine',
        });
        shrines.push({
          id: `sh_${nextId}`,
          pos: { x: rx, y: ry },
          claimed: false,
        });
        nextId++;
      }
    }
    const stairsX = 1 + 63 * 2;
    const stairsY = 1 + 63 * 2;
    rooms.push({
      id: nextId,
      x: stairsX,
      y: stairsY,
      width: 2,
      height: 2,
      center: { x: stairsX, y: stairsY },
      kind: 'stairs',
    });

    const floor = makeBaseFloor(width, height, {
      rooms,
      shrines,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: stairsX, y: stairsY },
    });

    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.metrics.shrineCount).toBe(4_000);
    expect(
      elapsedMs,
      `Vector 2a (4,000 disjoint shrineRooms x 4,000 shrines) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(150);
  });

  it('Vector 2b (secretRooms chamberTiles x rooms): validates 4,000 disjoint rooms x 4,000 secret chamberTiles in < 150ms', () => {
    const width = 200;
    const height = 160;
    const { tiles, visible, explored } = buildOpenFloor(width, height);

    // Top half y=1..128: 4,000 disjoint 2x2 rooms
    const rooms: Room[] = [];
    rooms.push({ id: 0, x: 1, y: 1, width: 2, height: 2, center: { x: 1, y: 1 }, kind: 'spawn' });
    let nextId = 1;
    for (let gy = 0; gy < 62 && rooms.length < 4_000; gy++) {
      for (let gx = 0; gx < 96 && rooms.length < 4_000; gx++) {
        if (gx === 0 && gy === 0) continue;
        const rx = 1 + gx * 2;
        const ry = 1 + gy * 2;
        rooms.push({
          id: nextId,
          x: rx,
          y: ry,
          width: 2,
          height: 2,
          center: { x: rx, y: ry },
          kind: nextId === 1 ? 'stairs' : 'normal',
        });
        nextId++;
      }
    }
    const stairsPos: Point = { x: 3, y: 1 };
    tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';

    // Seal bottom strip y=130..158 with wall at y=130, crackedWallPos at (2, 130),
    // and 4,000 contiguous unrevealed secret chamberTiles in y=131..155, x=2..161 (160 * 25 = 4,000).
    for (let y = 130; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        tiles[y * width + x] = 'wall';
        visible[y * width + x] = false;
        explored[y * width + x] = false;
      }
    }
    const chamberTiles: Point[] = [];
    for (let y = 131; y < 156; y++) {
      for (let x = 2; x < 162; x++) {
        tiles[y * width + x] = 'floor';
        chamberTiles.push({ x, y });
      }
    }
    expect(chamberTiles.length).toBe(4_000);

    const secretRooms: readonly SecretRoomNode[] = [
      {
        id: 'sr_big_4k',
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
        crackedWallPos: { x: 2, y: 130 },
        pos: { x: 2, y: 131 },
        chamberTiles,
      },
    ];

    const floor = makeBaseFloor(width, height, {
      tiles,
      visible,
      explored,
      rooms,
      playerPos: { x: 1, y: 1 },
      stairsPos,
      secretRooms,
    });

    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(
      elapsedMs,
      `Vector 2b (4,000 disjoint rooms x 4,000 secret chamberTiles) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(150);
  });

  it('Vector 2c (overlapping rooms fallback): handles 4,000 overlapping shrine/altar/vault/spawn rooms x 4,000 nodes & 4,000 secret chamberTiles in < 250ms with bounded errors', () => {
    const width = 100;
    const height = 100;
    const rooms: Room[] = [];
    const shrines: ShrineNode[] = [];
    const altars: AltarNode[] = [];
    const vaults: VaultNode[] = [];
    const eliteTrials: EliteTrialNode[] = [];

    for (let i = 0; i < 4_000; i++) {
      const kind =
        i === 0
          ? 'spawn'
          : i === 1
            ? 'stairs'
            : i < 1_000
              ? 'shrine'
              : i < 2_000
                ? 'altar'
                : i < 3_000
                  ? 'vault'
                  : 'elite';
      rooms.push({
        id: i,
        x: 2 + (i % 10),
        y: 2 + ((i * 3) % 10),
        width: 40,
        height: 40,
        center: { x: 20, y: 20 },
        kind,
      });
    }
    for (let i = 0; i < 1_000; i++) {
      const px = 2 + (i % 90);
      const py = 2 + Math.floor(i / 90);
      shrines.push({ id: `sh_${i}`, pos: { x: px, y: py }, claimed: false });
      altars.push({
        id: `al_${i}`,
        kind: 'vitality_pact',
        hpCostPct: 20,
        pos: { x: px, y: py + 15 },
        used: false,
      });
      vaults.push({
        id: `vl_${i}`,
        pos: { x: px, y: py + 30 },
        opened: true,
        alertRadius: 6,
      });
      eliteTrials.push({
        id: `et_${i}`,
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        pos: { x: px, y: py + 45 },
        resolved: false,
      });
    }
    const chamberTiles: Point[] = [];
    for (let y = 10; y < 50; y++) {
      for (let x = 10; x < 60; x++) {
        chamberTiles.push({ x, y });
      }
    }
    const secretRooms: readonly SecretRoomNode[] = [
      {
        id: 'sr_overlap_2k',
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
        crackedWallPos: { x: 9, y: 10 },
        pos: { x: 10, y: 10 },
        chamberTiles,
      },
    ];

    const floor = makeBaseFloor(width, height, {
      rooms,
      shrines,
      altars,
      vaults,
      eliteTrials,
      secretRooms,
    });

    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('overlaps room #'))).toBe(true);
    expect(res.errors.length).toBeLessThan(20_000);
    expect(
      elapsedMs,
      `Vector 2c (4,000 overlapping rooms x 4,000 POI nodes + 2,000 secret chamberTiles) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(250);
  });

  it('Vector 3a (vault guardability DoS - worst-case unreachable sentinel): bounds 250 unopened vaults with alertRadius=1000 on 300x300 in < 150ms fail-closed', () => {
    const width = 300;
    const height = 300;
    const { tiles, visible, explored } = buildOpenFloor(width, height);

    // Seal a 3x3 pocket at bottom-right (296..298, 296..298) with wall border so sentinel is unreachable
    for (let x = 295; x <= 298; x++) tiles[295 * width + x] = 'wall';
    for (let y = 295; y <= 298; y++) tiles[y * width + 295] = 'wall';

    const rooms: Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 290, y: 1, width: 3, height: 3, center: { x: 291, y: 2 }, kind: 'stairs' },
    ];
    tiles[2 * width + 291] = 'stairs_down';

    const vaults: VaultNode[] = [];
    for (let i = 0; i < 250; i++) {
      const rx = 6 + (i % 50) * 5;
      const ry = 6 + Math.floor(i / 50) * 5;
      rooms.push({
        id: i + 2,
        x: rx,
        y: ry,
        width: 3,
        height: 3,
        center: { x: rx + 1, y: ry + 1 },
        kind: 'vault',
      });
      vaults.push({
        id: `v_dos_${i}`,
        pos: { x: rx + 1, y: ry + 1 },
        opened: false,
        alertRadius: 1_000,
      });
    }

    const encounters: readonly EncounterNode[] = [
      {
        id: 'enc_trapped_sentinel',
        speciesId: 'corrode_moss',
        pos: { x: 297, y: 297 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 4,
        resolved: false,
      },
    ];

    const floor = makeBaseFloor(width, height, {
      tiles,
      visible,
      explored,
      rooms,
      vaults,
      encounters,
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 291, y: 2 },
    });

    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('Unguarded vault'))).toBe(true);
    expect(
      elapsedMs,
      `Vector 3a (250 unguarded vaults alertRadius=1000 on 300x300) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(150);
  });

  it('Vector 3b (vault guardability early-exit happy path): validates 250 properly guarded vaults with alertRadius=1000 on 300x300 in < 150ms with ok=true', () => {
    const width = 300;
    const height = 300;
    const { tiles, visible, explored } = buildOpenFloor(width, height);

    // Separate spawn room with a wall + 1-tile door so turn-0 LOS never sees sentinels
    for (let y = 1; y <= 5; y++) tiles[y * width + 5] = 'wall';
    for (let x = 1; x <= 5; x++) tiles[5 * width + x] = 'wall';
    tiles[5 * width + 3] = 'corridor';

    const rooms: Room[] = [
      { id: 0, x: 1, y: 1, width: 4, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 290, y: 290, width: 4, height: 4, center: { x: 291, y: 291 }, kind: 'stairs' },
    ];
    tiles[291 * width + 291] = 'stairs_down';

    const vaults: VaultNode[] = [];
    const encounters: EncounterNode[] = [];
    for (let i = 0; i < 250; i++) {
      const rx = 10 + (i % 25) * 10;
      const ry = 10 + Math.floor(i / 25) * 10;
      rooms.push({
        id: i + 2,
        x: rx,
        y: ry,
        width: 4,
        height: 4,
        center: { x: rx + 1, y: ry + 1 },
        kind: 'vault',
      });
      vaults.push({
        id: `v_ok_${i}`,
        pos: { x: rx + 1, y: ry + 1 },
        opened: false,
        alertRadius: 1_000,
      });
      encounters.push({
        id: `enc_guard_${i}`,
        speciesId: 'corrode_moss',
        pos: { x: rx + 3, y: ry + 1 }, // manhattan = 2, walk = 2
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 4,
        resolved: false,
      });
    }

    const floor = updateFloorVisibility(
      makeBaseFloor(width, height, {
        tiles,
        visible,
        explored,
        rooms,
        vaults,
        encounters,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 291, y: 291 },
        visionRadius: 4,
      }),
    );

    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(
      elapsedMs,
      `Vector 3b (250 guarded vaults alertRadius=1000 on 300x300) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(150);
  });

  it('Vector 4a (elite bypass - 900 non-blocking interior elite rooms x 400 shrines on 160x160 open floor): validates in < 150ms with ok=true', () => {
    const width = 160;
    const height = 160;
    const rooms: Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 155, y: 155, width: 3, height: 3, center: { x: 156, y: 156 }, kind: 'stairs' },
    ];
    const eliteTrials: EliteTrialNode[] = [];
    const shrines: ShrineNode[] = [];

    // 900 interior 2x2 elite rooms spaced by 1 walkable tile on all sides (30 x 30 grid in x=6..95, y=6..95)
    let nextId = 2;
    for (let gy = 0; gy < 30; gy++) {
      for (let gx = 0; gx < 30; gx++) {
        const rx = 6 + gx * 3;
        const ry = 6 + gy * 3;
        rooms.push({
          id: nextId,
          x: rx,
          y: ry,
          width: 2,
          height: 2,
          center: { x: rx, y: ry },
          kind: 'elite',
        });
        eliteTrials.push({
          id: `et_open_${nextId}`,
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          pos: { x: rx, y: ry },
          resolved: false,
        });
        nextId++;
      }
    }

    // 400 shrine rooms + shrines in bottom strip y=105..125 (40 x 10 grid of 2x2 rooms)
    for (let gy = 0; gy < 10; gy++) {
      for (let gx = 0; gx < 40; gx++) {
        const rx = 6 + gx * 2;
        const ry = 105 + gy * 2;
        rooms.push({
          id: nextId,
          x: rx,
          y: ry,
          width: 2,
          height: 2,
          center: { x: rx, y: ry },
          kind: 'shrine',
        });
        shrines.push({
          id: `sh_open_${nextId}`,
          pos: { x: rx, y: ry },
          claimed: false,
        });
        nextId++;
      }
    }

    const floor = makeBaseFloor(width, height, {
      rooms,
      eliteTrials,
      shrines,
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 156, y: 156 },
    });

    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(
      elapsedMs,
      `Vector 4a (900 interior non-blocking elite rooms x 400 shrines on 160x160) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(150);
  });

  it('Vector 4b (elite bypass DoS - 400 bridge cut-elite rooms in a serpentine chain x 400 targets on 300x300): finishes fail-closed in < 150ms with bounded errors', () => {
    // Serpentine corridor through 400 cut-vertex elite rooms on a 300x300 grid!
    // Every single elite room genuinely blocks all downstream rooms & shrines (defeats local ring skip!).
    const width = 300;
    const height = 300;
    const total = width * height;
    const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
    const visible = new Array<boolean>(total).fill(true);
    const explored = new Array<boolean>(total).fill(true);

    const carve = (x: number, y: number, k: TileKind = 'floor'): void => {
      tiles[y * width + x] = k;
    };

    const rooms: Room[] = [];
    const eliteTrials: EliteTrialNode[] = [];
    const shrines: ShrineNode[] = [];

    // Spawn at (2, 2)
    carve(2, 2);
    rooms.push({ id: 0, x: 2, y: 2, width: 1, height: 1, center: { x: 2, y: 2 }, kind: 'spawn' });

    // 400 elite rooms arranged in 10 serpentine rows of 40 rooms (spaced 4 in x, 4 in y)
    let prevX = 2;
    let prevY = 2;
    let nextId = 1;
    for (let row = 0; row < 10; row++) {
      const ry = 2 + row * 4;
      for (let col = 0; col < 40; col++) {
        const effectiveCol = row % 2 === 0 ? col : 39 - col;
        const rx = 6 + effectiveCol * 6;
        // Connect (prevX, prevY) to (rx, ry) via corridor
        let cx = prevX;
        let cy = prevY;
        while (cy !== ry) {
          cy += cy < ry ? 1 : -1;
          carve(cx, cy, 'corridor');
        }
        while (cx !== rx) {
          cx += cx < rx ? 1 : -1;
          carve(cx, cy, 'corridor');
        }
        carve(rx, ry, 'floor');
        rooms.push({
          id: nextId,
          x: rx,
          y: ry,
          width: 1,
          height: 1,
          center: { x: rx, y: ry },
          kind: 'elite',
        });
        eliteTrials.push({
          id: `et_chain_${nextId}`,
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          pos: { x: rx, y: ry },
          resolved: false,
        });
        nextId++;
        prevX = rx;
        prevY = ry;
      }
    }

    // Connect end of elite chain into a large open chamber y=50..298, x=2..297 (~74,000 walkable tiles!)
    while (prevY < 50) {
      prevY++;
      carve(prevX, prevY, 'corridor');
    }
    for (let y = 50; y < height - 1; y++) {
      const rowOffset = y * width;
      for (let x = 2; x < width - 1; x++) {
        tiles[rowOffset + x] = 'floor';
      }
    }

    // Place 400 shrine rooms + shrines and 1 stairs room inside the large downstream chamber
    for (let i = 0; i < 400; i++) {
      const rx = 4 + (i % 40) * 6;
      const ry = 54 + Math.floor(i / 40) * 6;
      rooms.push({
        id: nextId,
        x: rx,
        y: ry,
        width: 2,
        height: 2,
        center: { x: rx, y: ry },
        kind: 'shrine',
      });
      shrines.push({
        id: `sh_down_${nextId}`,
        pos: { x: rx, y: ry },
        claimed: false,
      });
      nextId++;
    }
    const stairsPos: Point = { x: 290, y: 290 };
    carve(stairsPos.x, stairsPos.y, 'stairs_down');
    rooms.push({
      id: nextId,
      x: 290,
      y: 290,
      width: 2,
      height: 2,
      center: { x: 290, y: 290 },
      kind: 'stairs',
    });

    const floor = makeBaseFloor(width, height, {
      tiles,
      visible,
      explored,
      rooms,
      eliteTrials,
      shrines,
      playerPos: { x: 2, y: 2 },
      stairsPos,
    });

    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('blocks the critical path'))).toBe(true);
    expect(res.errors.some((e) => e.includes('truncated'))).toBe(true);
    expect(res.errors.length).toBeLessThanOrEqual(200);
    expect(
      elapsedMs,
      `Vector 4b (400 bridge cut-elite rooms x 400 targets on 300x300) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(150);
  });

  it('Exact validation parity: matches brute-force room containment oracle across randomized overlapping/disjoint multi-POI floors (>2,048 pairs exercising AVL + Fenwick BIT + extreme coords), corrupted room centers, and generated 6-feature floors 1..5', () => {
    // 1. Randomized fuzz parity for overlapping shrine/altar rooms + extreme/degenerate boundary coords vs brute-force oracle
    // Ensures kindRooms.length * nodes.length > 2_048 so BOTH findFirstContainingRoomBatch (AVL interval tree)
    // and markRoomsContainingAnyPoint (coordinate-compressed Fenwick BIT) execute on every seed.
    const base = makeBaseFloor(60, 60);
    for (let seed = 1; seed <= 6; seed++) {
      const rng = createRngCursor(createRngState(47_100 + seed * 131));
      const rooms: Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 55, y: 55, width: 3, height: 3, center: { x: 56, y: 56 }, kind: 'stairs' },
      ];
      const shrineRooms: Room[] = [];
      const altarRooms: Room[] = [];

      // Extreme/degenerate boundary rooms (guaranteed overlap on id 2/3 -> tileRoomIndex === null)
      const extremeRooms: readonly Omit<Room, 'id'>[] = [
        { x: 10, y: 10, width: 5, height: 5, center: { x: 12, y: 12 }, kind: 'shrine' },
        { x: 10, y: 10, width: 5, height: 5, center: { x: 12, y: 12 }, kind: 'altar' },
        { x: -1_000_000, y: -500_000, width: 3, height: 3, center: { x: -1_000_000, y: -500_000 }, kind: 'shrine' },
        { x: -1_000_000, y: -500_000, width: 3, height: 3, center: { x: -1_000_000, y: -500_000 }, kind: 'altar' },
        // Degenerate IEEE-754 1e16 + 1 === 1e16 (empty interval) & non-degenerate 1e16 + 4 > 1e16
        { x: 1e16, y: 1e16, width: 1, height: 1, center: { x: 1e16, y: 1e16 }, kind: 'shrine' },
        { x: 1e16, y: 1e16, width: 4, height: 4, center: { x: 1e16, y: 1e16 }, kind: 'shrine' },
        { x: 1e16, y: 1e16, width: 1, height: 1, center: { x: 1e16, y: 1e16 }, kind: 'altar' },
        { x: 1e16, y: 1e16, width: 4, height: 4, center: { x: 1e16, y: 1e16 }, kind: 'altar' },
      ];
      let nextRoomId = 2;
      for (const er of extremeRooms) {
        const r: Room = { id: nextRoomId++, ...er };
        rooms.push(r);
        if (r.kind === 'shrine') shrineRooms.push(r);
        else altarRooms.push(r);
      }

      // Fill up to 60 shrine rooms and 60 altar rooms (60 * 60 = 3,600 > 2,048!)
      while (shrineRooms.length < 60 || altarRooms.length < 60) {
        const kind = shrineRooms.length <= altarRooms.length ? 'shrine' : 'altar';
        const rx = rng.nextInt(-10, 70);
        const ry = rng.nextInt(-10, 70);
        const rw = rng.nextInt(1, 8);
        const rh = rng.nextInt(1, 8);
        const r: Room = {
          id: nextRoomId++,
          x: rx,
          y: ry,
          width: rw,
          height: rh,
          center: { x: rx, y: ry },
          kind,
        };
        rooms.push(r);
        if (kind === 'shrine') shrineRooms.push(r);
        else altarRooms.push(r);
      }

      // Exact boundary probes: x0-1, x0, x1-1, x1, y0-1, y0, y1-1, y1, negative, 1e16
      const boundaryProbes: readonly Point[] = [
        { x: 9, y: 10 },
        { x: 10, y: 9 },
        { x: 10, y: 10 },
        { x: 14, y: 14 },
        { x: 15, y: 14 },
        { x: 14, y: 15 },
        { x: -1_000_001, y: -500_000 },
        { x: -1_000_000, y: -500_000 },
        { x: -999_998, y: -499_998 },
        { x: -999_997, y: -499_998 },
        { x: 1e16 - 2, y: 1e16 },
        { x: 1e16, y: 1e16 },
        { x: 1e16 + 2, y: 1e16 + 2 },
        { x: 1e16 + 4, y: 1e16 + 2 },
      ];
      const shrines: ShrineNode[] = [];
      const altars: AltarNode[] = [];
      for (let i = 0; i < boundaryProbes.length; i++) {
        const bp = boundaryProbes[i];
        if (bp === undefined) continue;
        shrines.push({ id: `s_b_${i}`, pos: bp, claimed: false });
        altars.push({ id: `a_b_${i}`, kind: 'vitality_pact', hpCostPct: 15, pos: bp, used: false });
      }
      while (shrines.length < 60) {
        const idx = shrines.length;
        const refRoom = shrineRooms[idx % shrineRooms.length];
        const sp =
          idx % 3 === 0 && refRoom !== undefined
            ? {
                x: idx % 2 === 0 ? refRoom.x : refRoom.x + refRoom.width - (idx % 4 === 0 ? 0 : 1),
                y: idx % 2 === 0 ? refRoom.y - 1 : refRoom.y + refRoom.height - 1,
              }
            : { x: rng.nextInt(-10, 70), y: rng.nextInt(-10, 70) };
        shrines.push({ id: `s_${idx}`, pos: sp, claimed: false });
      }
      while (altars.length < 60) {
        const idx = altars.length;
        const refRoom = altarRooms[idx % altarRooms.length];
        const ap =
          idx % 3 === 0 && refRoom !== undefined
            ? {
                x: idx % 2 === 0 ? refRoom.x - 1 : refRoom.x + refRoom.width - 1,
                y: idx % 2 === 0 ? refRoom.y : refRoom.y + refRoom.height - (idx % 4 === 0 ? 0 : 1),
              }
            : { x: rng.nextInt(-10, 70), y: rng.nextInt(-10, 70) };
        altars.push({ id: `a_${idx}`, kind: 'vitality_pact', hpCostPct: 15, pos: ap, used: false });
      }

      expect(shrineRooms.length * shrines.length).toBeGreaterThan(2_048);
      expect(altarRooms.length * altars.length).toBeGreaterThan(2_048);

      const res = validateDungeonFloor({
        ...base,
        rooms,
        shrines,
        altars,
      });

      // Exact bidirectional oracle parity for shrines & altars!
      for (const sr of shrineRooms) {
        const expectedHas = shrines.some((s) => bruteForcePointInAnyRoom(s.pos, [sr]));
        const hasErr = res.errors.some((e) =>
          e.includes(`Shrine room #${sr.id} has no corresponding ShrineNode`),
        );
        expect(hasErr, `seed=${seed} shrineRoom #${sr.id}`).toBe(!expectedHas);
      }
      for (const s of shrines) {
        const expectedIn = bruteForcePointInAnyRoom(s.pos, shrineRooms);
        const hasErr = res.errors.some((e) =>
          e.includes(`Shrine "${s.id}" at (${s.pos.x}, ${s.pos.y}) is not placed inside any shrine room`),
        );
        expect(hasErr, `seed=${seed} shrine ${s.id}`).toBe(!expectedIn);
      }
      for (const ar of altarRooms) {
        const expectedHas = altars.some((a) => bruteForcePointInAnyRoom(a.pos, [ar]));
        const hasErr = res.errors.some((e) =>
          e.includes(`Altar room #${ar.id} has no corresponding AltarNode`),
        );
        expect(hasErr, `seed=${seed} altarRoom #${ar.id}`).toBe(!expectedHas);
      }
      for (const a of altars) {
        const expectedIn = bruteForcePointInAnyRoom(a.pos, altarRooms);
        const hasErr = res.errors.some((e) =>
          e.includes(`Altar "${a.id}" at (${a.pos.x}, ${a.pos.y}) is not placed inside any altar room`),
        );
        expect(hasErr, `seed=${seed} altar ${a.id}`).toBe(!expectedIn);
      }
    }

    // 2. Corrupted room center placed inside an open non-blocking elite room MUST still be flagged as blocked!
    const corruptedCenterFloor = makeBaseFloor(20, 20, {
      rooms: [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 15, y: 15, width: 3, height: 3, center: { x: 16, y: 16 }, kind: 'stairs' },
        { id: 2, x: 6, y: 6, width: 3, height: 3, center: { x: 7, y: 7 }, kind: 'elite' },
        // Normal room #3 has a corrupted center pointing inside elite room #2!
        { id: 3, x: 11, y: 1, width: 3, height: 3, center: { x: 7, y: 7 }, kind: 'normal' },
      ],
      eliteTrials: [
        {
          id: 'et_corrupt_center',
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          pos: { x: 7, y: 7 },
          resolved: false,
        },
      ],
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 16, y: 16 },
    });
    const corruptRes = validateDungeonFloor(corruptedCenterFloor);
    expect(corruptRes.ok).toBe(false);
    expect(
      corruptRes.errors.some(
        (e) =>
          e.includes('Elite room #2 blocks the critical path') &&
          e.includes('room #3 (normal)'),
      ),
    ).toBe(true);

    // 3. Multiple spawnRooms (4,000 spawn rooms x 1,000 traps) completes fast & fail-closed
    const spawnRooms: Room[] = [];
    const traps: TrapNode[] = [];
    for (let i = 0; i < 4_000; i++) {
      spawnRooms.push({
        id: i,
        x: 1,
        y: 1,
        width: 4,
        height: 4,
        center: { x: 2, y: 2 },
        kind: i === 1 ? 'stairs' : 'spawn',
      });
    }
    for (let i = 0; i < 1_000; i++) {
      traps.push({
        id: `tr_${i}`,
        kind: 'spike_plate',
        pos: { x: 2 + (i % 2), y: 2 + Math.floor((i % 4) / 2) },
        triggered: false,
        disarmed: false,
        visible: false,
      });
    }
    const tSpawn0 = performance.now();
    const spawnTrapRes = validateDungeonFloor({
      ...base,
      rooms: spawnRooms,
      traps,
    });
    const spawnTrapMs = performance.now() - tSpawn0;
    expect(spawnTrapRes.ok).toBe(false);
    expect(
      spawnTrapRes.errors.some((e) => e.includes('cannot be placed inside the spawn room')),
    ).toBe(true);
    expect(
      spawnTrapMs,
      `4,000 spawn rooms x 1,000 traps took ${spawnTrapMs.toFixed(2)}ms`,
    ).toBeLessThan(150);

    // 4. Vault guardability exact parity: guarded (md>=2), point-blank unguarded (md===1),
    // obstacle-blocked unguarded, and out-of-radius unguarded vaults
    {
      const w = 13;
      const h = 7;
      const { tiles, visible, explored } = buildOpenFloor(w, h);
      // Separate spawn room (x=1..3, y=1..5) from vault room (x=5..11, y=1..5) with 1 doorway at (4,3)
      for (let y = 1; y <= 5; y++) tiles[y * w + 4] = 'wall';
      tiles[3 * w + 4] = 'corridor';
      tiles[1 * w + 11] = 'stairs_down';
      const vRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 5, center: { x: 2, y: 3 }, kind: 'spawn' },
        { id: 1, x: 5, y: 1, width: 5, height: 5, center: { x: 7, y: 3 }, kind: 'vault' },
        { id: 2, x: 10, y: 1, width: 2, height: 5, center: { x: 11, y: 1 }, kind: 'stairs' },
      ];
      const makeVaultFloor = (encPos: Point, alertRadius: number): DungeonFloor =>
        updateFloorVisibility(
          makeBaseFloor(w, h, {
            tiles: tiles.slice(),
            visible: visible.slice(),
            explored: explored.slice(),
            rooms: vRooms,
            playerPos: { x: 1, y: 1 },
            stairsPos: { x: 11, y: 1 },
            visionRadius: 3,
            vaults: [{ id: 'v_par', pos: { x: 7, y: 3 }, opened: false, alertRadius }],
            encounters: [
              {
                id: 'enc_par',
                speciesId: 'corrode_moss',
                pos: encPos,
                tier: 'common',
                aiState: 'idle',
                aggroRadius: 4,
                resolved: false,
              },
            ],
          }),
        );

      // (a) md=2, walk=2 <= 6 -> GUARDED (ok=true)
      expect(validateDungeonFloor(makeVaultFloor({ x: 9, y: 3 }, 2)).errors).toEqual([]);
      // (b) md=1 (point-blank blind corner) -> UNGUARDED
      expect(
        validateDungeonFloor(makeVaultFloor({ x: 8, y: 3 }, 5)).errors.some((e) =>
          e.includes('Unguarded vault "v_par"'),
        ),
      ).toBe(true);
      // (c) md=3 > alertRadius=2 -> UNGUARDED
      expect(
        validateDungeonFloor(makeVaultFloor({ x: 10, y: 3 }, 2)).errors.some((e) =>
          e.includes('Unguarded vault "v_par"'),
        ),
      ).toBe(true);
    }

    // 5. Full generated 6-feature Floors 1..5 (with useFloorProfile: true) pass cleanly with 0 regressions
    for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
      for (let s = 0; s < 5; s++) {
        const floor = generateDungeonFloor(
          createRngCursor(createRngState(47_000 + floorIndex * 100 + s)),
          {
            floorIndex,
            useFloorProfile: true,
            includeSanctuary: true,
            includeVault: true,
            includeAltar: true,
            includeEliteTrial: true,
            includeTraps: true,
            includeSecretRoom: true,
          },
        );
        const res = validateDungeonFloor(floor, { requireBossHall: true });
        expect(res.errors, `floor=${floorIndex} seed=${s}`).toEqual([]);
        expect(res.ok).toBe(true);
      }
    }
  });

  it('Vector 4c (2-doorway non-blocking elite rooms with global detour - defeats Ring skip & error cap): caps BFS work fail-closed in < 150ms', () => {
    // 150 elite rooms in rows where each elite room has a north door AND a south door separated by walls
    // (2 disconnected doorway arcs on its 1-tile ring!), yet a west bypass highway connects everything
    // so 0 blocking errors are emitted. Must still hit MAX_ELITE_BYPASS_BFS_CHECKS fail-closed in < 150ms!
    const width = 180;
    const height = 180;
    const total = width * height;
    const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
    const visible = new Array<boolean>(total).fill(true);
    const explored = new Array<boolean>(total).fill(true);

    // West bypass highway x=2, y=2..177
    for (let y = 2; y <= 177; y++) tiles[y * width + 2] = 'corridor';
    // Horizontal main corridors at y=2, 10, 18, ..., 170 (spaced by 8)
    for (let row = 0; row <= 21; row++) {
      const cy = 2 + row * 8;
      for (let x = 2; x <= 177; x++) tiles[cy * width + x] = 'corridor';
    }

    const rooms: Room[] = [
      { id: 0, x: 2, y: 2, width: 1, height: 1, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 176, y: 170, width: 1, height: 1, center: { x: 176, y: 170 }, kind: 'stairs' },
    ];
    tiles[2 * width + 2] = 'floor';
    tiles[170 * width + 176] = 'stairs_down';

    const eliteTrials: EliteTrialNode[] = [];
    let nextId = 2;
    // Place 150 3x3 elite rooms straddling between horizontal corridor cy and cy+8 via 1-tile north & south doors
    for (let band = 0; band < 10 && eliteTrials.length < 150; band++) {
      const topCorridorY = 2 + band * 8;
      for (let col = 0; col < 15 && eliteTrials.length < 150; col++) {
        const rx = 6 + col * 10;
        const ry = topCorridorY + 3; // y in [cy+3 .. cy+5]
        for (let y = ry; y < ry + 3; y++) {
          for (let x = rx; x < rx + 3; x++) {
            tiles[y * width + x] = 'floor';
          }
        }
        // North door at (rx+1, cy+1..cy+2) and South door at (rx+1, cy+6..cy+7)
        tiles[(topCorridorY + 1) * width + (rx + 1)] = 'corridor';
        tiles[(topCorridorY + 2) * width + (rx + 1)] = 'corridor';
        tiles[(topCorridorY + 6) * width + (rx + 1)] = 'corridor';
        tiles[(topCorridorY + 7) * width + (rx + 1)] = 'corridor';

        rooms.push({
          id: nextId,
          x: rx,
          y: ry,
          width: 3,
          height: 3,
          center: { x: rx + 1, y: ry + 1 },
          kind: 'elite',
        });
        eliteTrials.push({
          id: `et_2door_${nextId}`,
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          pos: { x: rx + 1, y: ry + 1 },
          resolved: false,
        });
        nextId++;
      }
    }

    const floor = makeBaseFloor(width, height, {
      tiles,
      visible,
      explored,
      rooms,
      eliteTrials,
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 176, y: 170 },
    });

    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('Elite room bypass checks truncated'))).toBe(true);
    expect(
      elapsedMs,
      `Vector 4c (150 2-doorway non-blocking elite rooms on 180x180) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(150);
  });

  it('[P1-1a] Overlapping room reachability DoS (300x300, 1,000 overlapping normal rooms x 30 elites): O(1) 2D prefix sum & scan budget finishes fail-closed in < 100ms', () => {
    const width = 300;
    const height = 300;
    const total = width * height;
    const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
    const visible = new Array<boolean>(total).fill(true);
    const explored = new Array<boolean>(total).fill(true);
    // Perimeter corridor along x=1 (y=1..H-2) and y=H-2 (x=1..W-2)
    for (let y = 1; y <= height - 2; y++) tiles[y * width + 1] = 'corridor';
    for (let x = 1; x <= width - 2; x++) tiles[(height - 2) * width + x] = 'corridor';
    // Dead-end (3,2) reachable via (1,1) -> (2,1) -> (3,1) -> (3,2)
    tiles[1 * width + 1] = 'floor';
    tiles[1 * width + 2] = 'corridor';
    tiles[1 * width + 3] = 'corridor';
    tiles[2 * width + 3] = 'floor';
    tiles[(height - 2) * width + 1] = 'stairs_down';

    // 30 overlapping 1x1 elite rooms at (2,1) with distinct walkable centers along x=1
    // + 1,000 overlapping normal rooms covering [3..W-2] x [2..H-2] with unwalkable center (150,150).
    const rooms: Room[] = [
      { id: 0, x: 1, y: 1, width: 1, height: 1, center: { x: 1, y: 1 }, kind: 'spawn' },
      {
        id: 1,
        x: 1,
        y: height - 2,
        width: 1,
        height: 1,
        center: { x: 1, y: height - 2 },
        kind: 'stairs',
      },
    ];
    const eliteTrials: EliteTrialNode[] = [];
    let nextId = 2;
    for (let i = 0; i < 30; i++) {
      rooms.push({
        id: nextId,
        x: 2,
        y: 1,
        width: 1,
        height: 1,
        center: { x: 1, y: 2 + i },
        kind: 'elite',
      });
      eliteTrials.push({
        id: `et_p1_1_${i}`,
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        pos: { x: 2, y: 1 },
        resolved: false,
      });
      nextId++;
    }
    for (let i = 0; i < 1_000; i++) {
      rooms.push({
        id: nextId++,
        x: 3,
        y: 2,
        width: width - 4,
        height: height - 3,
        center: { x: 150, y: 150 },
        kind: 'normal',
      });
    }

    const floor = makeBaseFloor(width, height, {
      tiles,
      visible,
      explored,
      rooms,
      eliteTrials,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 1, y: height - 2 },
    });

    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.ok).toBe(false);
    expect(
      res.errors.some((e) => e.includes('blocks the critical path')),
    ).toBe(false);
    expect(
      res.errors.some((e) => e.includes('Elite room bypass checks truncated')),
    ).toBe(true);
    expect(
      elapsedMs,
      `[P1-1a] 300x300 1,000 overlapping normal rooms x 30 elites took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(100);
  });

  it('[P1-1b] Overlapping room reachability trap variant (300x300, 1,000 overlapping rooms, joint trap+elite & hasReachableRoomTile): finishes fail-closed in < 100ms', () => {
    const width = 300;
    const height = 300;
    const total = width * height;
    const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
    const visible = new Array<boolean>(total).fill(true);
    const explored = new Array<boolean>(total).fill(true);
    for (let y = 1; y <= height - 2; y++) tiles[y * width + 1] = 'corridor';
    for (let x = 1; x <= width - 2; x++) tiles[(height - 2) * width + x] = 'corridor';
    tiles[1 * width + 1] = 'floor';
    tiles[1 * width + 2] = 'corridor';
    tiles[1 * width + 3] = 'corridor';
    tiles[2 * width + 3] = 'floor';
    tiles[(height - 2) * width + 1] = 'stairs_down';

    // Active traps cut off BOTH (3,2) and (2,298) while 1 elite room at (1,5)
    // leaves (3,2) reachable individually (blockedByElite is empty) and Step 6 truncates after 22 rooms
    // (trapBlockedTargets misses rooms 22..999), hitting BOTH isTargetReachableInEpoch AND hasReachableRoomTile
    // in the joint trap+elite loop across all remaining 978 full-grid rooms!
    const rooms: Room[] = [
      { id: 0, x: 1, y: 1, width: 1, height: 1, center: { x: 1, y: 1 }, kind: 'spawn' },
      {
        id: 1,
        x: 1,
        y: height - 2,
        width: 1,
        height: 1,
        center: { x: 1, y: height - 2 },
        kind: 'stairs',
      },
      {
        id: 2,
        x: 1,
        y: 5,
        width: 1,
        height: 1,
        center: { x: 1, y: 5 },
        kind: 'elite',
      },
    ];
    let nextId = 3;
    for (let i = 0; i < 1_000; i++) {
      rooms.push({
        id: nextId++,
        x: 3,
        y: 2,
        width: width - 4,
        height: height - 3,
        center: { x: 150, y: 150 },
        kind: 'normal',
      });
    }
    const eliteTrials: readonly EliteTrialNode[] = [
      {
        id: 'et_p1_1_trap',
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        pos: { x: 1, y: 5 },
        resolved: false,
      },
    ];
    const traps: readonly TrapNode[] = [
      {
        id: 'tr_p1_1_top',
        kind: 'spike_plate',
        pos: { x: 2, y: 1 },
        triggered: false,
        disarmed: false,
        visible: false,
      },
      {
        id: 'tr_p1_1_bot',
        kind: 'spike_plate',
        pos: { x: 2, y: height - 2 },
        triggered: false,
        disarmed: false,
        visible: false,
      },
    ];

    const floor = makeBaseFloor(width, height, {
      tiles,
      visible,
      explored,
      rooms,
      eliteTrials,
      traps,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 1, y: height - 2 },
    });

    const t0 = performance.now();
    const res = validateDungeonFloor(floor);
    const elapsedMs = performance.now() - t0;

    expect(res.ok).toBe(false);
    expect(
      elapsedMs,
      `[P1-1b] trap variant (300x300, 1,000 overlapping rooms, joint trap+elite) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(100);

    // Parity check on overlapping geometry (40x40, 100 overlapping rooms of 36x37=1,332 tiles > promote threshold 400):
    // removing the bottom trap makes (3,38) trap-only reachable while elite (1,5) + top trap (2,1) jointly block
    // all 100 overlapping normal rooms -> 2D prefix sums must accurately report the joint violation!
    {
      const pw = 40;
      const ph = 40;
      const pTiles: TileKind[] = new Array<TileKind>(pw * ph).fill('wall');
      const pVisible = new Array<boolean>(pw * ph).fill(true);
      const pExplored = new Array<boolean>(pw * ph).fill(true);
      for (let y = 1; y <= ph - 2; y++) pTiles[y * pw + 1] = 'corridor';
      for (let x = 1; x <= pw - 2; x++) pTiles[(ph - 2) * pw + x] = 'corridor';
      pTiles[1 * pw + 1] = 'floor';
      pTiles[1 * pw + 2] = 'corridor';
      pTiles[1 * pw + 3] = 'corridor';
      pTiles[2 * pw + 3] = 'floor';
      pTiles[(ph - 2) * pw + 1] = 'stairs_down';

      const pRooms: Room[] = [
        { id: 0, x: 1, y: 1, width: 1, height: 1, center: { x: 1, y: 1 }, kind: 'spawn' },
        { id: 1, x: 1, y: ph - 2, width: 1, height: 1, center: { x: 1, y: ph - 2 }, kind: 'stairs' },
        { id: 2, x: 1, y: 5, width: 1, height: 1, center: { x: 1, y: 5 }, kind: 'elite' },
      ];
      for (let i = 0; i < 100; i++) {
        pRooms.push({
          id: i + 3,
          x: 3,
          y: 2,
          width: pw - 4,
          height: ph - 3,
          center: { x: 20, y: 20 },
          kind: 'normal',
        });
      }
      const jointBlockedFloor = makeBaseFloor(pw, ph, {
        tiles: pTiles,
        visible: pVisible,
        explored: pExplored,
        rooms: pRooms,
        eliteTrials,
        traps: traps.slice(0, 1),
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 1, y: ph - 2 },
      });
      const resJoint = validateDungeonFloor(jointBlockedFloor);
      expect(resJoint.ok).toBe(false);
      expect(
        resJoint.errors.some((e) =>
          e.includes('Trap-free & non-elite bypass violation'),
        ),
      ).toBe(true);
    }
  });

  it('[P2-1] Disjoint walled-off room with corrupted room.center inside an elite room is admitted to bypassTargets and reports elite-bypass violation', () => {
    const width = 20;
    const height = 20;
    const { tiles, visible, explored } = buildOpenFloor(width, height);
    // Wall off every tile inside disjoint room #3 ([11..13] x [1..3]) so baseRoomReached[3] === 0
    for (let y = 1; y <= 3; y++) {
      for (let x = 11; x <= 13; x++) {
        tiles[y * width + x] = 'wall';
      }
    }
    tiles[16 * width + 16] = 'stairs_down';

    const floor = makeBaseFloor(width, height, {
      tiles,
      visible,
      explored,
      rooms: [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 15, y: 15, width: 3, height: 3, center: { x: 16, y: 16 }, kind: 'stairs' },
        { id: 2, x: 6, y: 6, width: 3, height: 3, center: { x: 7, y: 7 }, kind: 'elite' },
        // Disjoint walled-off room #3 whose corrupted center points to base-reachable (7,7) inside elite room #2
        { id: 3, x: 11, y: 1, width: 3, height: 3, center: { x: 7, y: 7 }, kind: 'normal' },
      ],
      eliteTrials: [
        {
          id: 'et_p2_1',
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          pos: { x: 7, y: 7 },
          resolved: false,
        },
      ],
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 16, y: 16 },
    });

    const res = validateDungeonFloor(floor);
    expect(res.ok).toBe(false);
    expect(
      res.errors.some(
        (e) =>
          e.includes('Elite room #2 blocks the critical path') &&
          e.includes('room #3 (normal)'),
      ),
    ).toBe(true);
  });

  it('[P2-2] Individual elite paint & spawn-scan area cap: 64 overlapping full-grid elite rooms on 300x300 (2 exterior walkable tiles) truncates fail-closed in < 50ms', () => {
    const width = 300;
    const height = 300;
    const total = width * height;

    // (a) Pure markRoomOnMask / clearRoomOnMask isolation: 64 overlapping full-grid elite rooms
    // covering [1..298] x [1..297] (all walls) + 2 exterior walkable tiles (1,298) & (2,298).
    // Zero blocking violations and only 2 BFS visits per check -> must truncate in the individual loop!
    {
      const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
      const visible = new Array<boolean>(total).fill(true);
      const explored = new Array<boolean>(total).fill(true);
      tiles[(height - 2) * width + 1] = 'floor';
      tiles[(height - 2) * width + 2] = 'stairs_down';

      const rooms: Room[] = [
        {
          id: 0,
          x: 1,
          y: height - 2,
          width: 1,
          height: 1,
          center: { x: 1, y: height - 2 },
          kind: 'spawn',
        },
        {
          id: 1,
          x: 2,
          y: height - 2,
          width: 1,
          height: 1,
          center: { x: 2, y: height - 2 },
          kind: 'stairs',
        },
      ];
      const eliteTrials: EliteTrialNode[] = [];
      for (let i = 0; i < 64; i++) {
        rooms.push({
          id: i + 2,
          x: 1,
          y: 1,
          width: width - 2,
          height: height - 3,
          center: { x: 150, y: 150 },
          kind: 'elite',
        });
        eliteTrials.push({
          id: `et_p2_2_${i}`,
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          pos: { x: 2, y: 2 },
          resolved: false,
        });
      }

      const floor = makeBaseFloor(width, height, {
        tiles,
        visible,
        explored,
        rooms,
        eliteTrials,
        playerPos: { x: 1, y: height - 2 },
        stairsPos: { x: 2, y: height - 2 },
      });

      const t0 = performance.now();
      const res = validateDungeonFloor(floor);
      const elapsedMs = performance.now() - t0;

      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('Elite room bypass checks truncated')),
      ).toBe(true);
      expect(
        elapsedMs,
        `[P2-2a] 64 overlapping full-grid elite rooms on 300x300 took ${elapsedMs.toFixed(2)}ms`,
      ).toBeLessThan(50);
    }

    // (b) findSpawnOriginForMask full-spawn-room scan isolation: 64 overlapping 1x1 elite rooms
    // masking unmaskedSpawnOrigin (1,1) while spawnRoom covers [2..298]x[1..298] (rows 1..297 all wall,
    // first unmasked walkable tile at row 298), forcing ~88k scanned cells per elite iteration!
    {
      const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
      const visible = new Array<boolean>(total).fill(true);
      const explored = new Array<boolean>(total).fill(true);
      for (let y = 1; y <= height - 2; y++) tiles[y * width + 1] = 'corridor';
      for (let x = 1; x <= width - 2; x++) tiles[(height - 2) * width + x] = 'corridor';
      tiles[1 * width + 1] = 'floor';
      tiles[(height - 2) * width + 2] = 'floor';
      tiles[(height - 2) * width + (width - 2)] = 'stairs_down';

      const rooms: Room[] = [
        {
          id: 0,
          x: 2,
          y: 1,
          width: width - 3,
          height: height - 2,
          center: { x: 1, y: 1 },
          kind: 'spawn',
        },
        {
          id: 1,
          x: width - 2,
          y: height - 2,
          width: 1,
          height: 1,
          center: { x: width - 2, y: height - 2 },
          kind: 'stairs',
        },
      ];
      const eliteTrials: EliteTrialNode[] = [];
      for (let i = 0; i < 64; i++) {
        rooms.push({
          id: i + 2,
          x: 1,
          y: 1,
          width: 1,
          height: 1,
          center: { x: 1, y: 2 },
          kind: 'elite',
        });
        eliteTrials.push({
          id: `et_p2_2b_${i}`,
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          pos: { x: 1, y: 1 },
          resolved: false,
        });
      }

      const floor = makeBaseFloor(width, height, {
        tiles,
        visible,
        explored,
        rooms,
        eliteTrials,
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: width - 2, y: height - 2 },
      });

      const t0 = performance.now();
      const res = validateDungeonFloor(floor);
      const elapsedMs = performance.now() - t0;

      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('Elite room bypass checks truncated')),
      ).toBe(true);
      expect(
        elapsedMs,
        `[P2-2b] 64 overlapping elites forcing full spawn-room scan took ${elapsedMs.toFixed(2)}ms`,
      ).toBeLessThan(50);
    }
  });
});
