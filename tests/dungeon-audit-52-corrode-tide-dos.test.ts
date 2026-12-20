import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import {
  buildCorrodeTideMask,
  evaluateCorrodeTide,
  generateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type Point,
  type Room,
  type SecretRoomNode,
  type TileKind,
  type TrapNode,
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

function measureWarmMinMs<T>(
  fn: () => T,
  runs = 3,
): { readonly result: T; readonly bestMs: number } {
  const result = fn();
  let bestMs = Number.POSITIVE_INFINITY;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    const elapsed = performance.now() - t0;
    if (elapsed < bestMs) {
      bestMs = elapsed;
    }
  }
  return { result, bestMs };
}

function maskToBits(mask: readonly boolean[]): string {
  let out = '';
  for (let i = 0; i < mask.length; i++) {
    out += mask[i] ? '1' : '0';
  }
  return out;
}

function make4FFloor(options: {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
  readonly rooms: readonly Room[];
  readonly playerPos?: Point;
  readonly stairsPos?: Point;
  readonly traps?: readonly TrapNode[];
  readonly secretRooms?: readonly SecretRoomNode[];
}): DungeonFloor {
  const { width, height } = options;
  const total = width * height;
  const playerPos = options.playerPos ?? { x: 1, y: 1 };
  const stairsPos = options.stairsPos ?? { x: width - 2, y: height - 2 };
  return {
    floorIndex: 4,
    width,
    height,
    tiles: options.tiles,
    rooms: options.rooms,
    playerPos,
    stairsPos,
    encounters: [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: options.traps ?? [],
    secretRooms: options.secretRooms ?? [],
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
    visionRadius: 7,
    isBossFloor: false,
    stairsUnlocked: true,
  };
}

function makeOpenFloorTiles(width: number, height: number): TileKind[] {
  const tiles = new Array<TileKind>(width * height).fill('floor');
  for (let x = 0; x < width; x++) {
    tiles[x] = 'wall';
    tiles[(height - 1) * width + x] = 'wall';
  }
  for (let y = 0; y < height; y++) {
    tiles[y * width] = 'wall';
    tiles[y * width + (width - 1)] = 'wall';
  }
  tiles[1 * width + 1] = 'floor';
  tiles[(height - 2) * width + (width - 2)] = 'stairs_down';
  return tiles;
}

function makeCorridorLatticeTiles(width: number, height: number): TileKind[] {
  const tiles = new Array<TileKind>(width * height).fill('wall');
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (x % 2 === 1 || y % 2 === 1) {
        tiles[y * width + x] = 'corridor';
      }
    }
  }
  tiles[1 * width + 1] = 'floor';
  tiles[(height - 2) * width + (width - 2)] = 'stairs_down';
  return tiles;
}

function makeSerpentineCorridorTiles(width: number, height: number): TileKind[] {
  const tiles = new Array<TileKind>(width * height).fill('wall');
  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x++) {
      tiles[y * width + x] = 'corridor';
    }
    if (y + 2 < height - 1) {
      const turnX = ((y - 1) / 2) % 2 === 0 ? width - 2 : 1;
      tiles[(y + 1) * width + turnX] = 'corridor';
    }
  }
  tiles[1 * width + 1] = 'floor';
  const lastRow = height - 2 - ((height - 2) % 2 === 0 ? 1 : 0);
  tiles[lastRow * width + (width - 2)] = 'stairs_down';
  return tiles;
}

function countConnectedComponents4(
  width: number,
  height: number,
  active: Uint8Array,
): number {
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let comps = 0;
  for (let i = 0; i < active.length; i++) {
    if (active[i] !== 1 || visited[i] === 1) {
      continue;
    }
    comps++;
    visited[i] = 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    while (head < tail) {
      const cur = queue[head++] ?? 0;
      const cx = cur % width;
      const cy = (cur - cx) / width;
      if (cy > 0) {
        const nxt = cur - width;
        if (active[nxt] === 1 && visited[nxt] === 0) {
          visited[nxt] = 1;
          queue[tail++] = nxt;
        }
      }
      if (cx + 1 < width) {
        const nxt = cur + 1;
        if (active[nxt] === 1 && visited[nxt] === 0) {
          visited[nxt] = 1;
          queue[tail++] = nxt;
        }
      }
      if (cy + 1 < height) {
        const nxt = cur + width;
        if (active[nxt] === 1 && visited[nxt] === 0) {
          visited[nxt] = 1;
          queue[tail++] = nxt;
        }
      }
      if (cx > 0) {
        const nxt = cur - 1;
        if (active[nxt] === 1 && visited[nxt] === 0) {
          visited[nxt] = 1;
          queue[tail++] = nxt;
        }
      }
    }
  }
  return comps;
}

function buildMaskFromFloor(
  floor: DungeonFloor,
  flooded: readonly boolean[] | null,
  excludeTraps: boolean,
  excludeEliteRooms: readonly Room[],
): Uint8Array {
  const { width, height } = floor;
  const total = width * height;
  const active = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const t = floor.tiles[i];
    if (t === 'floor' || t === 'corridor' || t === 'stairs_down') {
      if (flooded === null || flooded[i] !== true) {
        active[i] = 1;
      }
    }
  }
  if (excludeTraps && floor.traps !== undefined) {
    for (const trap of floor.traps) {
      if (!trap.triggered && !trap.disarmed) {
        active[trap.pos.y * width + trap.pos.x] = 0;
      }
    }
  }
  for (const room of excludeEliteRooms) {
    for (let y = room.y; y < room.y + room.height; y++) {
      for (let x = room.x; x < room.x + room.width; x++) {
        active[y * width + x] = 0;
      }
    }
  }
  return active;
}

describe('[WORLD-AUD-52.2][P1] 4F buildCorrodeTideMask / evaluateCorrodeTide DoS & OOM hardening', () => {
  it('1. bounds 100x100 (5,000 x 90x90) and 200x200 (5,000 x 180x180) overlapping rooms to < 100ms (warm min-of-3) with room-permutation invariance', () => {
    for (const [w, h, rw, rh] of [
      [100, 100, 90, 90],
      [200, 200, 180, 180],
    ] as const) {
      const tiles = makeOpenFloorTiles(w, h);
      const rooms: Room[] = [];
      for (let i = 0; i < 5_000; i++) {
        const rx = 2 + (i % 7);
        const ry = 2 + (Math.floor(i / 7) % 7);
        rooms.push({
          id: i + 1,
          x: rx,
          y: ry,
          width: rw,
          height: rh,
          center: { x: rx + Math.floor(rw / 2), y: ry + Math.floor(rh / 2) },
          kind: 'normal',
        });
      }
      const floor = make4FFloor({ width: w, height: h, tiles, rooms });

      const { result: state, bestMs: elapsedMs } = measureWarmMinMs(() =>
        evaluateCorrodeTide(floor, 3),
      );
      expect(
        elapsedMs,
        `evaluateCorrodeTide(${w}x${h}, 5000x ${rw}x${rh} overlapping rooms) took ${elapsedMs.toFixed(2)}ms`,
      ).toBeLessThan(100);
      expect(state.period).toBe(4);
      expect(state.phase).toBe('surge');
      expect(state.floodedMask.length).toBe(w * h);

      // Room-permutation invariance must remain exact even under budget capping.
      const reversedMask = buildCorrodeTideMask({
        ...floor,
        rooms: floor.rooms.slice().reverse(),
      });
      expect(reversedMask).toEqual(state.floodedMask);

      // Dry graph must remain connected.
      const beforeComps = countConnectedComponents4(
        w,
        h,
        buildMaskFromFloor(floor, null, false, []),
      );
      const afterComps = countConnectedComponents4(
        w,
        h,
        buildMaskFromFloor(floor, state.floodedMask, false, []),
      );
      expect(afterComps).toBe(beforeComps);
    }
  });

  it('2. bounds 120x120 with 400 elite rooms + active trap + corridor lattice to < 100ms (warm min-of-3)', () => {
    const w = 120;
    const h = 120;
    const tiles = makeCorridorLatticeTiles(w, h);
    const rooms: Room[] = [];
    for (let i = 0; i < 400; i++) {
      const rx = 2 + (i % 20) * 5;
      const ry = 2 + Math.floor(i / 20) * 5;
      rooms.push({
        id: i + 1,
        x: rx,
        y: ry,
        width: 3,
        height: 3,
        center: { x: rx + 1, y: ry + 1 },
        kind: 'elite',
      });
      for (let y = ry; y < ry + 3; y++) {
        for (let x = rx; x < rx + 3; x++) {
          tiles[y * w + x] = 'floor';
        }
      }
    }
    const floor = make4FFloor({
      width: w,
      height: h,
      tiles,
      rooms,
      traps: [
        {
          id: 'trap_1',
          kind: 'spike_plate',
          pos: { x: 1, y: 3 },
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
    });

    const { result: mask, bestMs: elapsedMs } = measureWarmMinMs(() =>
      buildCorrodeTideMask(floor),
    );
    expect(
      elapsedMs,
      `buildCorrodeTideMask(120x120, 400 elite rooms + trap + corridor lattice) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(mask.length).toBe(w * h);

    // Dry, trap-free, and non-elite connectivity must all remain preserved.
    for (const [excludeTraps, excludeElites] of [
      [false, [] as readonly Room[]],
      [true, [] as readonly Room[]],
      [false, rooms],
      [true, rooms],
    ] as const) {
      const beforeComps = countConnectedComponents4(
        w,
        h,
        buildMaskFromFloor(floor, null, excludeTraps, excludeElites),
      );
      const afterComps = countConnectedComponents4(
        w,
        h,
        buildMaskFromFloor(floor, mask, excludeTraps, excludeElites),
      );
      expect(afterComps).toBe(beforeComps);
    }

    // Room-permutation invariance.
    expect(
      buildCorrodeTideMask({ ...floor, rooms: floor.rooms.slice().reverse() }),
    ).toEqual(mask);
  });

  it('3. bounds 300x300 with 500 and 5,000 elite rooms + active trap to < 100ms without per-elite Uint8Array RAM blowup', () => {
    const w = 300;
    const h = 300;
    for (const [eliteCount, stepX, stepY, cols] of [
      [500, 11, 11, 25],
      [5_000, 4, 4, 70],
    ] as const) {
      const tiles = makeCorridorLatticeTiles(w, h);
      const rooms: Room[] = [];
      for (let i = 0; i < eliteCount; i++) {
        const rx = 2 + (i % cols) * stepX;
        const ry = 2 + Math.floor(i / cols) * stepY;
        if (rx + 3 >= w || ry + 3 >= h) {
          continue;
        }
        rooms.push({
          id: i + 1,
          x: rx,
          y: ry,
          width: 3,
          height: 3,
          center: { x: rx + 1, y: ry + 1 },
          kind: 'elite',
        });
        if (eliteCount <= 500) {
          for (let y = ry; y < ry + 3; y++) {
            for (let x = rx; x < rx + 3; x++) {
              tiles[y * w + x] = 'floor';
            }
          }
        }
      }
      const floor = make4FFloor({
        width: w,
        height: h,
        tiles,
        rooms,
        traps: [
          {
            id: 'trap_1',
            kind: 'spike_plate',
            pos: { x: 1, y: 3 },
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      });

      const runs = 2;
      const arrayBufBefore = process.memoryUsage().arrayBuffers;
      const { result: mask, bestMs: elapsedMs } = measureWarmMinMs(
        () => buildCorrodeTideMask(floor),
        runs,
      );
      const arrayBufDeltaPerCallMB =
        (process.memoryUsage().arrayBuffers - arrayBufBefore) /
        (1024 * 1024 * (1 + runs));

      expect(
        elapsedMs,
        `buildCorrodeTideMask(300x300, ${rooms.length} elite rooms + trap) took ${elapsedMs.toFixed(2)}ms`,
      ).toBeLessThan(100);
      expect(
        arrayBufDeltaPerCallMB,
        `Per-call ArrayBuffer growth (${rooms.length} elite rooms) was ${arrayBufDeltaPerCallMB.toFixed(1)} MB`,
      ).toBeLessThan(15);
      expect(mask.length).toBe(w * h);

      // Dry & non-elite connectivity preserved.
      const beforeNonElite = countConnectedComponents4(
        w,
        h,
        buildMaskFromFloor(floor, null, true, rooms),
      );
      const afterNonElite = countConnectedComponents4(
        w,
        h,
        buildMaskFromFloor(floor, mask, true, rooms),
      );
      expect(afterNonElite).toBe(beforeNonElite);
    }
  });

  it('4a. bounds 100x100 and 300x300 corridor lattices (+ active trap) to < 100ms', () => {
    for (const [w, h] of [
      [100, 100],
      [300, 300],
    ] as const) {
      const tiles = makeCorridorLatticeTiles(w, h);
      const floor = make4FFloor({
        width: w,
        height: h,
        tiles,
        rooms: [],
        traps: [
          {
            id: 'trap_lattice',
            kind: 'spike_plate',
            pos: { x: 1, y: 3 },
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      });

      const { result: mask, bestMs: elapsedMs } = measureWarmMinMs(
        () => buildCorrodeTideMask(floor),
        w === 300 ? 2 : 3,
      );
      expect(
        elapsedMs,
        `buildCorrodeTideMask(${w}x${h} corridor lattice + trap) took ${elapsedMs.toFixed(2)}ms`,
      ).toBeLessThan(100);
      expect(mask.length).toBe(w * h);
      expect(mask.some(Boolean)).toBe(true);

      const beforeComps = countConnectedComponents4(
        w,
        h,
        buildMaskFromFloor(floor, null, true, []),
      );
      const afterComps = countConnectedComponents4(
        w,
        h,
        buildMaskFromFloor(floor, mask, true, []),
      );
      expect(afterComps).toBe(beforeComps);
    }
  });

  it('4b. bounds 300x300 serpentine cut-vertex corridor (0 loops, pure bridges) to < 100ms', () => {
    const w = 300;
    const h = 300;
    const tiles = makeSerpentineCorridorTiles(w, h);
    const lastRow = h - 2 - ((h - 2) % 2 === 0 ? 1 : 0);
    const floor = make4FFloor({
      width: w,
      height: h,
      tiles,
      rooms: [],
      stairsPos: { x: w - 2, y: lastRow },
    });

    const { result: mask, bestMs: elapsedMs } = measureWarmMinMs(
      () => buildCorrodeTideMask(floor),
      2,
    );
    expect(
      elapsedMs,
      `buildCorrodeTideMask(300x300 serpentine cut-vertex corridor) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(100);
    // Every interior corridor tile on a 1-wide serpentine is a cut-vertex -> 0 flooded.
    expect(mask.every((v) => v === false)).toBe(true);
  });

  it('4c. bounds 100x100 overlapping 5,000 spawn/elite rooms & Pass-2b fallback to < 100ms', () => {
    const w = 100;
    const h = 100;
    // Walled centers + all walkable tiles covered by overlapping spawn + elite rooms
    // to stress findSpawnRoomProtectedTile, elite box union, Pass 2, and Pass 2b.
    const tiles = new Array<TileKind>(w * h).fill('wall');
    tiles[1 * w + 1] = 'floor';
    tiles[1 * w + 2] = 'stairs_down';
    const rooms: Room[] = [];
    for (let i = 0; i < 2_500; i++) {
      const rx = 2 + (i % 7);
      const ry = 2 + (Math.floor(i / 7) % 7);
      rooms.push({
        id: i + 1,
        x: rx,
        y: ry,
        width: 90,
        height: 90,
        center: { x: rx + 45, y: ry + 45 },
        kind: i % 2 === 0 ? 'spawn' : 'elite',
      });
    }
    const floor = make4FFloor({
      width: w,
      height: h,
      tiles,
      rooms,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 2, y: 1 },
    });

    const { result: mask, bestMs: elapsedMs } = measureWarmMinMs(() =>
      buildCorrodeTideMask(floor),
    );
    expect(
      elapsedMs,
      `buildCorrodeTideMask(100x100, 2500x 90x90 spawn/elite walled Pass-2b) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(mask.every((v) => v === false)).toBe(true);
  });

  it('4d. bounds 300x300 with 5,000 unrevealed secret rooms + 16 elite rooms to < 100ms', () => {
    const w = 300;
    const h = 300;
    const tiles = makeCorridorLatticeTiles(w, h);
    const rooms: Room[] = [];
    for (let i = 0; i < 16; i++) {
      const rx = 2 + (i % 4) * 70;
      const ry = 2 + Math.floor(i / 4) * 70;
      rooms.push({
        id: i + 1,
        x: rx,
        y: ry,
        width: 3,
        height: 3,
        center: { x: rx + 1, y: ry + 1 },
        kind: 'elite',
      });
    }
    const secretRooms: SecretRoomNode[] = [];
    for (let i = 0; i < 5_000; i++) {
      const sx = 2 + (i % 140) * 2;
      const sy = 2 + Math.floor(i / 140) * 2;
      if (sx < w - 2 && sy < h - 2) {
        secretRooms.push({
          id: `sec_${i}`,
          pos: { x: sx + 1, y: sy },
          crackedWallPos: { x: sx, y: sy },
          chamberTiles: [{ x: sx + 1, y: sy }],
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        });
      }
    }
    const floor = make4FFloor({ width: w, height: h, tiles, rooms, secretRooms });

    const { result: mask, bestMs: elapsedMs } = measureWarmMinMs(
      () => buildCorrodeTideMask(floor),
      2,
    );
    expect(
      elapsedMs,
      `buildCorrodeTideMask(300x300, 5000 secret rooms + 16 elite) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(mask.length).toBe(w * h);

    const beforeComps = countConnectedComponents4(
      w,
      h,
      buildMaskFromFloor(floor, null, false, []),
    );
    const afterComps = countConnectedComponents4(
      w,
      h,
      buildMaskFromFloor(floor, mask, false, []),
    );
    expect(afterComps).toBe(beforeComps);
  });

  it('5. matches pre-optimization 90-floor 4F SHA-256 lock bit-for-bit (all mature modes ON + multi-elite)', () => {
    const lockHasher = createHash('sha256');
    let lockCount = 0;
    const dims90: readonly (readonly [number, number, number])[] = [
      [44, 28, 40],
      [56, 36, 15],
      [64, 44, 10],
      [28, 20, 15],
      [24, 18, 10],
    ];
    for (const [w, h, count] of dims90) {
      for (let i = 0; i < count; i++) {
        const seed = 52000 + w * 131 + h * 17 + i * 997;
        const base = generateDungeonFloor(createRngCursor(createRngState(seed)), {
          width: w,
          height: h,
          floorIndex: 4,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        });
        let floor = base;
        if (i % 6 === 5) {
          let promoted = 0;
          const rooms: Room[] = base.rooms.map((r) => {
            if (
              r.kind !== 'spawn' &&
              r.kind !== 'stairs' &&
              r.kind !== 'elite' &&
              promoted < 2
            ) {
              promoted++;
              return { ...r, kind: 'elite' };
            }
            return r;
          });
          floor = { ...base, rooms };
        }
        const mask = buildCorrodeTideMask(floor);
        const st = evaluateCorrodeTide(floor, 3);
        lockHasher.update(
          `f${lockCount}_${w}x${h}_s${seed}:${maskToBits(mask)}|${st.period},${st.phase},${maskToBits(st.floodedMask)}\n`,
        );
        lockCount++;
      }
    }
    expect(lockCount).toBe(90);
    expect(lockHasher.digest('hex')).toBe(
      '5493734113e0db17547f45656c0824749b03e2340d6edc258e49595252e31243',
    );
  });

  it('6. preserves exact single-elite bypass & unrevealed secret-room doorway connectivity for multi-elite floors', () => {
    // Construct a 19x11 floor with 3 distinct elite rooms where a bridge corridor
    // is the ONLY path to elite room E2 when E1 is excluded (G \ E1).
    const w = 19;
    const h = 11;
    const tiles = new Array<TileKind>(w * h).fill('wall');
    const carveRect = (x0: number, y0: number, rw: number, rh: number): void => {
      for (let y = y0; y < y0 + rh; y++) {
        for (let x = x0; x < x0 + rw; x++) {
          tiles[y * w + x] = 'floor';
        }
      }
    };
    // Spawn (1..3, 1..3), E1 (7..9, 1..3), E2 (13..15, 1..3), E3 (7..9, 7..9)
    carveRect(1, 1, 3, 3);
    carveRect(7, 1, 3, 3);
    carveRect(13, 1, 3, 3);
    carveRect(7, 7, 3, 3);
    // Top corridor: Spawn -> E1 -> E2
    for (let x = 4; x <= 6; x++) tiles[2 * w + x] = 'corridor';
    for (let x = 10; x <= 12; x++) tiles[2 * w + x] = 'corridor';
    // South bypass corridor: Spawn -> E3 -> E2 (sole bypass around E1!)
    for (let y = 4; y <= 8; y++) tiles[y * w + 2] = 'corridor';
    for (let x = 3; x <= 6; x++) tiles[8 * w + x] = 'corridor';
    for (let x = 10; x <= 14; x++) tiles[8 * w + x] = 'corridor';
    for (let y = 4; y <= 7; y++) tiles[y * w + 14] = 'corridor';
    // Outer non-elite bypass connecting Spawn (y=5) around E1 & E3 to E2
    for (let x = 3; x <= 13; x++) tiles[5 * w + x] = 'corridor';
    tiles[2 * w + 15] = 'stairs_down';

    // Unrevealed secret room behind cracked wall at (16, 2) with chamber at (17, 2)
    tiles[2 * w + 17] = 'floor';

    const elite1: Room = { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'elite' };
    const elite2: Room = { id: 2, x: 13, y: 1, width: 3, height: 3, center: { x: 14, y: 2 }, kind: 'elite' };
    const elite3: Room = { id: 3, x: 7, y: 7, width: 3, height: 3, center: { x: 8, y: 8 }, kind: 'elite' };
    const spawnRoom: Room = { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' };

    const floor = make4FFloor({
      width: w,
      height: h,
      tiles,
      rooms: [spawnRoom, elite1, elite2, elite3],
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 15, y: 2 },
      traps: [
        {
          id: 'trap_mid',
          kind: 'spike_plate',
          pos: { x: 5, y: 5 },
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
      secretRooms: [
        {
          id: 'sec_1',
          pos: { x: 17, y: 2 },
          crackedWallPos: { x: 16, y: 2 },
          chamberTiles: [{ x: 17, y: 2 }],
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
      ],
    });

    const mask = buildCorrodeTideMask(floor);
    const elites = [elite1, elite2, elite3];

    // Check dry, walkableDry, nonEliteDry, nonEliteWalkableDry, AND every single-elite graph!
    const checks: readonly (readonly [boolean, readonly Room[]])[] = [
      [false, []],
      [true, []],
      [false, elites],
      [true, elites],
      [false, [elite1]],
      [true, [elite1]],
      [false, [elite2]],
      [true, [elite2]],
      [false, [elite3]],
      [true, [elite3]],
    ];
    for (const [excludeTraps, excluded] of checks) {
      const before = countConnectedComponents4(
        w,
        h,
        buildMaskFromFloor(floor, null, excludeTraps, excluded),
      );
      const after = countConnectedComponents4(
        w,
        h,
        buildMaskFromFloor(floor, mask, excludeTraps, excluded),
      );
      expect(after).toBe(before);
    }

    // Room-permutation invariance.
    expect(
      buildCorrodeTideMask({ ...floor, rooms: [elite3, elite1, spawnRoom, elite2] }),
    ).toEqual(mask);
  });

  it('7. preserves fail-closed Proxy, throwing getter, and sparse-array contracts', () => {
    const base = make4FFloor({
      width: 12,
      height: 10,
      tiles: makeOpenFloorTiles(12, 10),
      rooms: [
        { id: 0, x: 1, y: 1, width: 4, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' },
      ],
    });

    // Throwing Proxy on rooms fails closed with all-false mask.
    const throwingRoomsFloor: DungeonFloor = {
      ...base,
      rooms: new Proxy([] as Room[], {
        get() {
          throw new Error('hostile rooms proxy');
        },
      }),
    };
    const proxyMask = buildCorrodeTideMask(throwingRoomsFloor);
    expect(proxyMask.length).toBe(120);
    expect(proxyMask.every((v) => v === false)).toBe(true);

    // Sparse tiles array treats holes as wall/unwalkable without throwing.
    const sparseTiles = makeOpenFloorTiles(12, 10);
    delete sparseTiles[3 * 12 + 3];
    const sparseMask = buildCorrodeTideMask({
      ...base,
      tiles: sparseTiles,
    });
    expect(sparseMask.length).toBe(120);
    expect(sparseMask[3 * 12 + 3]).toBe(false);
  });
});
