import { describe, expect, it } from 'vitest';
import * as dungeonModule from '../src/sim/dungeon';
import {
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  findPath,
  generateDungeonFloor,
  markEncounterResolved,
  markTrapDisarmed,
  markTrapTriggered,
  movePlayer,
  renderDungeonAscii,
  validateDungeonBatch,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import type {
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  EncounterNode,
  Point,
  Room,
  SanctuaryNode,
  ShrineNode,
  TileKind,
  TrapKind,
  TrapNode,
  VaultNode,
} from '../src/sim/dungeon';

/** Self-contained deterministic Mulberry32 PRNG for isolated trap tests. */
function createTestRng(seed: number): DungeonRng {
  let state = seed >>> 0;
  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    nextFloat(): number {
      return nextUint32() / 0x1_0000_0000;
    },
    nextInt(min: number, maxInclusive: number): number {
      if (maxInclusive <= min) return min;
      const span = maxInclusive - min + 1;
      return min + (nextUint32() % span);
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const prop of Object.values(value as Record<string, unknown>)) {
      if (prop !== null && typeof prop === 'object' && !Object.isFrozen(prop)) {
        deepFreeze(prop);
      }
    }
  }
  return value;
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function pointInRoom(p: Point, r: Room): boolean {
  return (
    p.x >= r.x &&
    p.x < r.x + r.width &&
    p.y >= r.y &&
    p.y < r.y + r.height
  );
}

function countWalkableCardinalNeighbors(floor: DungeonFloor, p: Point): number {
  const dirs: readonly Point[] = [
    { x: 0, y: -1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ];
  let count = 0;
  for (const d of dirs) {
    const nx = p.x + d.x;
    const ny = p.y + d.y;
    if (nx >= 0 && nx < floor.width && ny >= 0 && ny < floor.height) {
      const t = floor.tiles[ny * floor.width + nx];
      if (t !== undefined && t !== 'wall') {
        count++;
      }
    }
  }
  return count;
}

/**
 * Independent BFS reachability oracle over walkable tiles avoiding every active trap.
 */
function computeIndependentTrapFreeReachable(floor: DungeonFloor): Uint8Array {
  const { width, height, tiles } = floor;
  const total = width * height;
  const blocked = new Uint8Array(total);
  for (const trap of floor.traps ?? []) {
    if (!trap.triggered && !trap.disarmed) {
      blocked[trap.pos.y * width + trap.pos.x] = 1;
    }
  }

  const visited = new Uint8Array(total);
  const startIdx = floor.playerPos.y * width + floor.playerPos.x;
  if (tiles[startIdx] === undefined || tiles[startIdx] === 'wall' || blocked[startIdx] === 1) {
    return visited;
  }

  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  const dx = [0, 1, 0, -1] as const;
  const dy = [-1, 0, 1, 0] as const;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) break;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);
    for (let dir = 0; dir < 4; dir++) {
      const nx = cx + (dx[dir] ?? 0);
      const ny = cy + (dy[dir] ?? 0);
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1 || blocked[nIdx] === 1) continue;
      const nt = tiles[nIdx];
      if (nt === undefined || nt === 'wall') continue;
      visited[nIdx] = 1;
      queue[tail++] = nIdx;
    }
  }

  return visited;
}

function makeSyntheticFloor(
  rows: readonly string[],
  playerPos: Point,
  options?: {
    readonly floorIndex?: number;
    readonly visionRadius?: number;
    readonly rooms?: readonly Room[];
    readonly encounters?: readonly EncounterNode[];
    readonly shrines?: readonly ShrineNode[];
    readonly sanctuaries?: readonly SanctuaryNode[];
    readonly vaults?: readonly VaultNode[];
    readonly traps?: readonly TrapNode[];
    readonly isBossFloor?: boolean;
    readonly stairsUnlocked?: boolean;
  },
): DungeonFloor {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];
  let stairsPos: Point = { x: Math.max(1, width - 2), y: Math.max(1, height - 2) };

  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') {
        tiles.push('wall');
      } else if (ch === ',') {
        tiles.push('corridor');
      } else if (ch === '>') {
        tiles.push('stairs_down');
        stairsPos = { x, y };
      } else {
        tiles.push('floor');
      }
    }
  }

  const visionRadius = options?.visionRadius ?? 6;
  const isBossFloor = options?.isBossFloor ?? false;
  const stairsUnlocked = options?.stairsUnlocked ?? !isBossFloor;
  const visible = computeVisible(width, height, tiles, playerPos, visionRadius);
  const rooms: readonly Room[] = options?.rooms ?? [
    {
      id: 0,
      x: 1,
      y: 1,
      width: Math.max(1, width - 2),
      height: Math.max(1, height - 2),
      center: playerPos,
      kind: 'spawn',
    },
  ];

  return {
    width,
    height,
    floorIndex: options?.floorIndex ?? 1,
    isBossFloor,
    stairsUnlocked,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    encounters: options?.encounters ?? [],
    shrines: options?.shrines ?? [],
    ...(options?.sanctuaries !== undefined ? { sanctuaries: options.sanctuaries } : {}),
    ...(options?.vaults !== undefined ? { vaults: options.vaults } : {}),
    ...(options?.traps !== undefined ? { traps: options.traps } : {}),
    visionRadius,
    visible,
    explored: visible.slice(),
  };
}

function makeTrap(
  overrides: Partial<TrapNode> & { readonly id: string; readonly pos: Point },
): TrapNode {
  return {
    id: overrides.id,
    pos: overrides.pos,
    kind: overrides.kind ?? 'spike_plate',
    triggered: overrides.triggered ?? false,
    disarmed: overrides.disarmed ?? false,
    visible: overrides.visible ?? true,
  };
}

const VALID_TRAP_KINDS: ReadonlySet<TrapKind> = new Set<TrapKind>([
  'spike_plate',
  'ember_vent',
  'corrode_snare',
]);

function isCardinallyAdjacentToRoom(p: Point, r: Room): boolean {
  const dirs: readonly Point[] = [
    { x: 0, y: -1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ];
  for (const d of dirs) {
    const nx = p.x + d.x;
    const ny = p.y + d.y;
    if (nx >= r.x && nx < r.x + r.width && ny >= r.y && ny < r.y + r.height) {
      return true;
    }
  }
  return false;
}

function isDoorwayCorridorTile(floor: DungeonFloor, p: Point): boolean {
  const dirs: readonly Point[] = [
    { x: 0, y: -1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ];
  for (const d of dirs) {
    const nx = p.x + d.x;
    const ny = p.y + d.y;
    if (nx >= 0 && nx < floor.width && ny >= 0 && ny < floor.height) {
      if (floor.tiles[ny * floor.width + nx] === 'floor') {
        return true;
      }
    }
  }
  return false;
}

/**
 * Independent pure-BFS oracle (no short-circuits) computing both max and min
 * pairwise distances among `trapPos`'s walkable non-blocked cardinal neighbors
 * in `G \ T` (all active traps blocked).
 * Returns `{ maxDist: -1, minDist: -1 }` if `< 2` neighbors or any pair is disconnected.
 */
function computeIndependentTrapDetourSpan(
  floor: DungeonFloor,
  trapPos: Point,
): { readonly maxDist: number; readonly minDist: number } {
  const { width, height, tiles } = floor;
  const total = width * height;
  const blocked = new Uint8Array(total);
  for (const trap of floor.traps ?? []) {
    if (!trap.triggered && !trap.disarmed) {
      blocked[trap.pos.y * width + trap.pos.x] = 1;
    }
  }
  blocked[trapPos.y * width + trapPos.x] = 1;

  const dx = [0, 1, 0, -1] as const;
  const dy = [-1, 0, 1, 0] as const;
  const neighbors: number[] = [];
  for (let dir = 0; dir < 4; dir++) {
    const nx = trapPos.x + (dx[dir] ?? 0);
    const ny = trapPos.y + (dy[dir] ?? 0);
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
    const nIdx = ny * width + nx;
    const nt = tiles[nIdx];
    if (nt !== undefined && nt !== 'wall' && blocked[nIdx] === 0) {
      neighbors.push(nIdx);
    }
  }
  if (neighbors.length < 2) {
    return { maxDist: -1, minDist: -1 };
  }

  let maxPairwise = 0;
  let minPairwise = Number.MAX_SAFE_INTEGER;
  const dist = new Int32Array(total);
  const queue = new Int32Array(total);

  for (let i = 0; i < neighbors.length - 1; i++) {
    const startIdx = neighbors[i]!;
    dist.fill(-1);
    let head = 0;
    let tail = 0;
    dist[startIdx] = 0;
    queue[tail++] = startIdx;

    while (head < tail) {
      const cur = queue[head++];
      if (cur === undefined) break;
      const curDist = dist[cur]!;
      const cx = cur % width;
      const cy = Math.trunc(cur / width);
      for (let dir = 0; dir < 4; dir++) {
        const nx = cx + (dx[dir] ?? 0);
        const ny = cy + (dy[dir] ?? 0);
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (dist[nIdx] !== -1 || blocked[nIdx] === 1) continue;
        const nt = tiles[nIdx];
        if (nt === undefined || nt === 'wall') continue;
        dist[nIdx] = curDist + 1;
        queue[tail++] = nIdx;
      }
    }

    for (let j = i + 1; j < neighbors.length; j++) {
      const targetDist = dist[neighbors[j]!]!;
      if (targetDist < 0) {
        return { maxDist: -1, minDist: -1 };
      }
      if (targetDist > maxPairwise) {
        maxPairwise = targetDist;
      }
      if (targetDist < minPairwise) {
        minPairwise = targetDist;
      }
    }
  }

  return { maxDist: maxPairwise, minDist: minPairwise };
}

describe('default-mode backward compatibility & zero RNG drift', () => {
  it('re-exports markTrapTriggered and markTrapDisarmed from the dungeon barrel', () => {
    expect(typeof dungeonModule.markTrapTriggered).toBe('function');
    expect(typeof dungeonModule.markTrapDisarmed).toBe('function');
  });

  it('omits floor.traps and produces byte-identical JSON when includeTraps is omitted or false', () => {
    const seeds = Array.from({ length: 30 }, (_, i) => (i + 1) * 4099 + 11);

    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i]!;
      const floorIndex = (i % 5) + 1;
      const defaultFloor = generateDungeonFloor(createTestRng(seed), { floorIndex });
      const explicitFalseFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        includeTraps: false,
      });

      expect(JSON.stringify(defaultFloor)).toBe(JSON.stringify(explicitFalseFloor));
      expect('traps' in defaultFloor).toBe(false);
      expect(defaultFloor.traps).toBeUndefined();
      expect('traps' in explicitFalseFloor).toBe(false);
      expect(explicitFalseFloor.traps).toBeUndefined();

      const res = validateDungeonFloor(defaultFloor);
      expect(res.ok).toBe(true);
      expect(res.metrics.trapCount).toBe(0);
    }

    const batch = validateDungeonBatch(seeds, (seed, idx) =>
      generateDungeonFloor(createTestRng(seed), { floorIndex: (idx % 5) + 1 }),
    );
    expect(batch.failedSeeds).toBe(0);
    expect(batch.trapCount).toEqual({ min: 0, max: 0, avg: 0 });
  });

  it('consumes ZERO extra RNG and leaves all non-trap floor state bit-identical when includeTraps: true', () => {
    for (const useFloorProfile of [false, true]) {
      for (let i = 0; i < 25; i++) {
        const seed = (i + 1) * 3571 + 29;
        const floorIndex = (i % 5) + 1;
        const rngWithout = createTestRng(seed);
        const rngWith = createTestRng(seed);

        const withoutTraps = generateDungeonFloor(rngWithout, {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
        });
        const withTraps = generateDungeonFloor(rngWith, {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
        });

        // Exact RNG stream position preserved after generation
        expect(rngWith.nextInt(0, 1_000_000)).toBe(rngWithout.nextInt(0, 1_000_000));
        expect(rngWith.nextFloat()).toBe(rngWithout.nextFloat());

        // Stripping `traps` yields a bit-identical floor
        const { traps, ...restWithTraps } = withTraps;
        expect(Array.isArray(traps)).toBe(true);
        expect(JSON.stringify(restWithTraps)).toBe(JSON.stringify(withoutTraps));
      }
    }
  });
});

describe('1000-seed risk-choice trap corridor validation (500 legacy + 500 five-floor profiles)', () => {
  const LEGACY_SEEDS: readonly number[] = Array.from(
    { length: 500 },
    (_, i) => (i + 1) * 7919 + 17,
  );
  const PROFILE_SEEDS: readonly number[] = Array.from(
    { length: 500 },
    (_, i) => (i + 501) * 7919 + 31,
  );

  it('passes 1000/1000 floors with >=980/1000 placing >=1 telegraphed corridor trap, 100% trap-free bypass, 0 overlaps, and strict determinism', () => {
    let totalFloorsChecked = 0;
    let floorsWithTraps = 0;
    let totalTrapsPlaced = 0;
    const trapSignatureSet = new Set<string>();
    const observedKinds = new Set<TrapKind>();

    const verifyBatch = (
      seeds: readonly number[],
      useFloorProfile: boolean,
    ): void => {
      const generate = (seed: number, index: number): DungeonFloor =>
        generateDungeonFloor(createTestRng(seed), {
          floorIndex: (index % 5) + 1,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
        });

      const validationOpts = useFloorProfile ? { requireBossHall: true } : undefined;
      const report = validateDungeonBatch(seeds, generate, validationOpts);

      expect(report.totalSeeds).toBe(500);
      expect(report.failedSeeds).toBe(0);
      expect(report.passedSeeds).toBe(500);
      expect(report.firstFailures).toEqual([]);
      expect(report.trapCount.max).toBeLessThanOrEqual(3);

      for (let i = 0; i < seeds.length; i++) {
        const seed = seeds[i]!;
        const floorIndex = (i % 5) + 1;
        const floor = generate(seed, i);
        totalFloorsChecked++;

        // Strict per-seed determinism on first 25 seeds of each batch
        if (i < 25) {
          const rerun = generate(seed, i);
          expect(JSON.stringify(rerun)).toBe(JSON.stringify(floor));
        }

        const traps = floor.traps;
        expect(traps).toBeDefined();
        if (traps === undefined) continue;

        const maxExpected = floorIndex >= 3 ? 3 : 2;
        expect(traps.length).toBeLessThanOrEqual(maxExpected);

        if (traps.length >= 1) {
          floorsWithTraps++;
          totalTrapsPlaced += traps.length;
          trapSignatureSet.add(
            traps.map((t) => `${t.pos.x},${t.pos.y}:${t.kind}`).join('|'),
          );
        }

        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn')!;
        const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs')!;

        // Build full occupancy set of all non-trap entities
        const occupiedKeys = new Set<string>([
          `${floor.playerPos.x},${floor.playerPos.y}`,
          `${floor.stairsPos.x},${floor.stairsPos.y}`,
        ]);
        for (const s of floor.shrines) occupiedKeys.add(`${s.pos.x},${s.pos.y}`);
        for (const s of floor.sanctuaries ?? []) occupiedKeys.add(`${s.pos.x},${s.pos.y}`);
        for (const v of floor.vaults ?? []) occupiedKeys.add(`${v.pos.x},${v.pos.y}`);
        for (const e of floor.encounters) occupiedKeys.add(`${e.pos.x},${e.pos.y}`);

        const trapKeys = new Set<string>();
        for (let tIdx = 0; tIdx < traps.length; tIdx++) {
          const trap = traps[tIdx]!;
          expect(trap.id).toBe(`trap_f${floorIndex}_${tIdx}`);
          expect(VALID_TRAP_KINDS.has(trap.kind)).toBe(true);
          expect(trap.visible).toBe(true);
          expect(trap.triggered).toBe(false);
          expect(trap.disarmed).toBe(false);
          observedKinds.add(trap.kind);

          // Strictly corridor tile
          expect(floor.tiles[trap.pos.y * floor.width + trap.pos.x]).toBe('corridor');

          // Never inside spawnRoom or stairsRoom
          expect(pointInRoom(trap.pos, spawnRoom)).toBe(false);
          expect(pointInRoom(trap.pos, stairsRoom)).toBe(false);

          // Never a 1-neighbor dead-end stub
          expect(countWalkableCardinalNeighbors(floor, trap.pos)).toBeGreaterThanOrEqual(2);

          // Zero overlap with any POI, encounter, or other trap
          const key = `${trap.pos.x},${trap.pos.y}`;
          expect(occupiedKeys.has(key)).toBe(false);
          expect(trapKeys.has(key)).toBe(false);
          trapKeys.add(key);

          // Pairwise Manhattan spacing >= 4
          for (let prevIdx = 0; prevIdx < tIdx; prevIdx++) {
            const prev = traps[prevIdx]!;
            expect(manhattan(trap.pos, prev.pos)).toBeGreaterThanOrEqual(4);
          }
        }

        // Independent trap-free bypass verification: stairs, every shrine, sanctuary,
        // vault, unresolved encounter (including bosses), room, and every walkable
        // non-trap tile on the floor must remain 100% reachable without stepping on any trap.
        const trapFreeReachable = computeIndependentTrapFreeReachable(floor);
        expect(trapFreeReachable[floor.stairsPos.y * floor.width + floor.stairsPos.x]).toBe(1);
        for (const s of floor.shrines) {
          expect(trapFreeReachable[s.pos.y * floor.width + s.pos.x]).toBe(1);
        }
        for (const s of floor.sanctuaries ?? []) {
          expect(trapFreeReachable[s.pos.y * floor.width + s.pos.x]).toBe(1);
        }
        for (const v of floor.vaults ?? []) {
          expect(trapFreeReachable[v.pos.y * floor.width + v.pos.x]).toBe(1);
        }
        for (const e of floor.encounters) {
          if (!e.resolved) {
            expect(trapFreeReachable[e.pos.y * floor.width + e.pos.x]).toBe(1);
          }
        }
        for (const room of floor.rooms) {
          expect(trapFreeReachable[room.center.y * floor.width + room.center.x]).toBe(1);
        }
        const activeTrapIdxSet = new Set<number>(
          traps
            .filter((t) => !t.triggered && !t.disarmed)
            .map((t) => t.pos.y * floor.width + t.pos.x),
        );
        for (let idx = 0; idx < floor.tiles.length; idx++) {
          if (floor.tiles[idx] !== 'wall' && !activeTrapIdxSet.has(idx)) {
            expect(trapFreeReachable[idx]).toBe(1);
          }
        }
      }
    };

    verifyBatch(LEGACY_SEEDS, false);
    verifyBatch(PROFILE_SEEDS, true);

    expect(totalFloorsChecked).toBe(1000);
    expect(floorsWithTraps).toBeGreaterThanOrEqual(980);
    expect(totalTrapsPlaced).toBeGreaterThanOrEqual(1800);
    expect(trapSignatureSet.size).toBeGreaterThanOrEqual(800);
    expect(observedKinds).toEqual(
      new Set<TrapKind>(['spike_plate', 'ember_vent', 'corrode_snare']),
    );
  });

  it('passes 1000/1000 five-floor useFloorProfile floors with validateDungeonFloor({ requireBossHall: true })', () => {
    const seeds1000 = Array.from({ length: 1000 }, (_, i) => (i + 1) * 6151 + 43);
    const report = validateDungeonBatch(
      seeds1000,
      (seed, idx) =>
        generateDungeonFloor(createTestRng(seed), {
          floorIndex: (idx % 5) + 1,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
        }),
      { requireBossHall: true },
    );

    expect(report.totalSeeds).toBe(1000);
    expect(report.passedSeeds).toBe(1000);
    expect(report.failedSeeds).toBe(0);
    expect(report.firstFailures).toEqual([]);
    expect(report.trapCount.avg).toBeGreaterThanOrEqual(1.8);
  });
});

describe('compact 18x14, out-of-range floors, and pathological constant-RNG resilience', () => {
  it('passes 100% on compact 18x14 maps with constant 0 / 0.999999 RNG under both legacy and five-floor profiles', () => {
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };

    for (const useFloorProfile of [false, true]) {
      for (const rng of [zeroRng, maxRng]) {
        for (const floorIndex of [1, 2, 3, 4, 5]) {
          const floor = generateDungeonFloor(rng, {
            width: 18,
            height: 14,
            floorIndex,
            useFloorProfile,
            includeSanctuary: true,
            includeVault: true,
            includeTraps: true,
          });
          const res = validateDungeonFloor(
            floor,
            useFloorProfile ? { requireBossHall: true } : undefined,
          );
          expect(res.ok).toBe(true);
          expect(res.errors).toEqual([]);
          expect(Array.isArray(floor.traps)).toBe(true);
        }
      }
    }

    // Out-of-range / non-finite floorIndex values safely clamp TrapKind mapping and remain valid
    for (const fi of [0, -3, Number.NaN, 6, 99]) {
      const floor = generateDungeonFloor(createTestRng(98765), {
        floorIndex: fi,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
        includeTraps: true,
      });
      const res = validateDungeonFloor(floor, { requireBossHall: true });
      expect(res.ok).toBe(true);
      expect(res.errors).toEqual([]);
      for (const trap of floor.traps ?? []) {
        expect(['spike_plate', 'ember_vent', 'corrode_snare']).toContain(trap.kind);
      }
    }
  });
});

describe('trap movement interaction & pure immutable state transitions', () => {
  it('triggers outcome="trap" on stepping onto active trap, and becomes "moved" after markTrapTriggered / markTrapDisarmed without mutating frozen inputs', () => {
    // Two parallel corridors between spawn room (left) and stairs room (right):
    // top corridor has two active traps, bottom corridor is trap-free bypass!
    const base = makeSyntheticFloor(
      [
        '###########',
        '#...,,,...#',
        '#...###.>.#',
        '#...,,,...#',
        '###########',
      ],
      { x: 3, y: 1 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        traps: [
          makeTrap({ id: 'trap_f1_0', pos: { x: 4, y: 1 }, kind: 'spike_plate' }),
          makeTrap({ id: 'trap_f1_1', pos: { x: 6, y: 1 }, kind: 'ember_vent' }),
        ],
      },
    );
    const frozen = deepFreeze(base);
    expect(validateDungeonFloor(frozen).ok).toBe(true);

    // Stepping right onto trap_f1_0 returns moved: true, outcome: 'trap', trapId: 'trap_f1_0'
    const stepOnTrap = movePlayer(frozen, 'right');
    expect(stepOnTrap.moved).toBe(true);
    expect(stepOnTrap.outcome).toBe('trap');
    expect(stepOnTrap.trapId).toBe('trap_f1_0');
    expect(stepOnTrap.floor.playerPos).toEqual({ x: 4, y: 1 });
    expect(stepOnTrap.floor.visible[1 * base.width + 4]).toBe(true);
    expect(stepOnTrap.floor.explored[1 * base.width + 4]).toBe(true);
    expect(frozen.playerPos).toEqual({ x: 3, y: 1 });

    // Mid-run validation passes with allowPlayerOutsideSpawn: true even before markTrapTriggered
    expect(
      validateDungeonFloor(stepOnTrap.floor, { allowPlayerOutsideSpawn: true }).ok,
    ).toBe(true);

    // markTrapTriggered is pure, immutable, and updates only the matching trap
    const afterStepFrozen = deepFreeze(stepOnTrap.floor);
    const triggeredFloor = markTrapTriggered(afterStepFrozen, 'trap_f1_0');
    expect(triggeredFloor).not.toBe(afterStepFrozen);
    expect(triggeredFloor.traps?.[0]?.triggered).toBe(true);
    expect(triggeredFloor.traps?.[0]?.disarmed).toBe(false);
    expect(triggeredFloor.traps?.[1]?.triggered).toBe(false);
    expect(afterStepFrozen.traps?.[0]?.triggered).toBe(false);

    // Idempotent no-ops return exact same reference
    const triggeredFrozen = deepFreeze(triggeredFloor);
    expect(markTrapTriggered(triggeredFrozen, 'trap_f1_0')).toBe(triggeredFrozen);
    expect(markTrapTriggered(triggeredFrozen, 'trap_unknown')).toBe(triggeredFrozen);

    const noTrapsFloor = deepFreeze(
      makeSyntheticFloor(['#####', '#..>#', '#####'], { x: 1, y: 1 }),
    );
    expect(markTrapTriggered(noTrapsFloor, 'trap_f1_0')).toBe(noTrapsFloor);
    expect(markTrapDisarmed(noTrapsFloor, 'trap_f1_0')).toBe(noTrapsFloor);

    // Walking off and back onto triggered trap yields normal 'moved' (no trapId)
    const stepLeft = movePlayer(triggeredFrozen, 'left');
    expect(stepLeft.outcome).toBe('moved');
    const reenterTriggered = movePlayer(deepFreeze(stepLeft.floor), 'right');
    expect(reenterTriggered.moved).toBe(true);
    expect(reenterTriggered.outcome).toBe('moved');
    expect(reenterTriggered.trapId).toBeUndefined();

    // markTrapDisarmed is pure, immutable, idempotent, and lets player cross freely
    const disarmedFloor = markTrapDisarmed(
      deepFreeze(reenterTriggered.floor),
      'trap_f1_1',
    );
    expect(disarmedFloor).not.toBe(reenterTriggered.floor);
    expect(disarmedFloor.traps?.[1]?.disarmed).toBe(true);
    expect(disarmedFloor.traps?.[1]?.triggered).toBe(false);

    const disarmedFrozen = deepFreeze(disarmedFloor);
    expect(markTrapDisarmed(disarmedFrozen, 'trap_f1_1')).toBe(disarmedFrozen);
    expect(markTrapDisarmed(disarmedFrozen, 'trap_missing')).toBe(disarmedFrozen);

    // Cross (5,1) then (6,1) where trap_f1_1 was disarmed -> both return 'moved'
    const stepMid = movePlayer(disarmedFrozen, 'right');
    expect(stepMid.outcome).toBe('moved');
    const stepOverDisarmed = movePlayer(deepFreeze(stepMid.floor), 'right');
    expect(stepOverDisarmed.moved).toBe(true);
    expect(stepOverDisarmed.outcome).toBe('moved');
    expect(stepOverDisarmed.trapId).toBeUndefined();
    expect(stepOverDisarmed.floor.playerPos).toEqual({ x: 6, y: 1 });
  });

  it('respects outcome priority (encounter/shrine/sanctuary/vault/stairs beat trap) and still triggers active hidden traps', () => {
    const base = makeSyntheticFloor(
      [
        '##########',
        '#.,,,,,,>#',
        '##########',
      ],
      { x: 1, y: 1 },
      {
        shrines: [{ id: 'shrine_0', pos: { x: 2, y: 1 }, claimed: false }],
        sanctuaries: [{ id: 'sanc_0', pos: { x: 3, y: 1 }, used: false }],
        vaults: [{ id: 'vault_0', pos: { x: 4, y: 1 }, opened: false, alertRadius: 5 }],
        encounters: [
          {
            id: 'enc_0',
            speciesId: 'wild_corrode_01',
            pos: { x: 6, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 5,
            resolved: false,
          },
        ],
        traps: [
          makeTrap({ id: 't_shrine', pos: { x: 2, y: 1 } }),
          makeTrap({ id: 't_sanc', pos: { x: 3, y: 1 } }),
          makeTrap({ id: 't_vault', pos: { x: 4, y: 1 } }),
          makeTrap({ id: 't_hidden', pos: { x: 5, y: 1 }, visible: false }),
          makeTrap({ id: 't_enc', pos: { x: 6, y: 1 } }),
          makeTrap({ id: 't_stairs', pos: { x: 8, y: 1 } }),
        ],
      },
    );

    const r1 = movePlayer(base, 'right');
    expect(r1.outcome).toBe('shrine');
    const r2 = movePlayer(r1.floor, 'right');
    expect(r2.outcome).toBe('sanctuary');
    const r3 = movePlayer(r2.floor, 'right');
    expect(r3.outcome).toBe('vault');
    const r4 = movePlayer(r3.floor, 'right');
    expect(r4.outcome).toBe('trap');
    expect(r4.trapId).toBe('t_hidden');
    const r5 = movePlayer(r4.floor, 'right');
    expect(r5.moved).toBe(false);
    expect(r5.outcome).toBe('encounter');

    const atSeven: DungeonFloor = { ...base, playerPos: { x: 7, y: 1 } };
    const rStairs = movePlayer(atSeven, 'right');
    expect(rStairs.outcome).toBe('stairs');
  });
});

describe('ASCII rendering for traps ("^")', () => {
  it('renders "^" for active visible traps in full, visible fog, and explored fog; hides in hidden fog, invisible traps, or once triggered/disarmed', () => {
    const base = makeSyntheticFloor(
      [
        '############',
        '#.,,,,,,,,>#',
        '############',
      ],
      { x: 1, y: 1 },
      {
        visionRadius: 2,
        traps: [
          makeTrap({ id: 'trap_vis', pos: { x: 5, y: 1 }, visible: true }),
          makeTrap({ id: 'trap_invis', pos: { x: 7, y: 1 }, visible: false }),
        ],
      },
    );

    // Full mode: visible active trap -> '^', invisible active trap -> ','
    const fullAscii = renderDungeonAscii(base, 'full');
    expect(fullAscii.split('\n')[1]?.[5]).toBe('^');
    expect(fullAscii.split('\n')[1]?.[7]).toBe(',');

    // Fog mode when trap_vis at (5,1) is beyond visionRadius 2 -> hidden (' ')
    const fogHidden = renderDungeonAscii(base, 'fog');
    expect(fogHidden).not.toContain('^');
    expect(fogHidden.split('\n')[1]?.[5]).toBe(' ');

    // Move right twice to (3,1): trap_vis at (5,1) is now visible -> '^'
    let cur = movePlayer(base, 'right').floor;
    cur = movePlayer(cur, 'right').floor;
    expect(cur.visible[1 * cur.width + 5]).toBe(true);
    expect(renderDungeonAscii(cur, 'fog').split('\n')[1]?.[5]).toBe('^');

    // Move left back to (1,1): trap_vis is explored but not currently visible -> '^'
    cur = movePlayer(cur, 'left').floor;
    cur = movePlayer(cur, 'left').floor;
    expect(cur.visible[1 * cur.width + 5]).toBe(false);
    expect(cur.explored[1 * cur.width + 5]).toBe(true);
    expect(renderDungeonAscii(cur, 'fog').split('\n')[1]?.[5]).toBe('^');

    // Triggering hides '^' in both explored fog (':') and full mode (',')
    const triggered = markTrapTriggered(cur, 'trap_vis');
    expect(renderDungeonAscii(triggered, 'fog').split('\n')[1]?.[5]).toBe(':');
    expect(renderDungeonAscii(triggered, 'full').split('\n')[1]?.[5]).toBe(',');

    // Disarming also hides '^'
    const disarmed = markTrapDisarmed(cur, 'trap_vis');
    expect(renderDungeonAscii(disarmed, 'fog').split('\n')[1]?.[5]).toBe(':');
    expect(renderDungeonAscii(disarmed, 'full').split('\n')[1]?.[5]).toBe(',');
  });

  it('never lets "^" obscure player, encounters, shrines, vaults, or stairs', () => {
    const floor = makeSyntheticFloor(
      [
        '#########',
        '#.,,,,,>#',
        '#########',
      ],
      { x: 1, y: 1 },
      {
        encounters: [
          {
            id: 'e0',
            speciesId: 'wild_corrode_01',
            pos: { x: 2, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 5,
            resolved: false,
          },
        ],
        shrines: [{ id: 's0', pos: { x: 3, y: 1 }, claimed: false }],
        vaults: [{ id: 'v0', pos: { x: 4, y: 1 }, opened: false, alertRadius: 5 }],
        traps: [
          makeTrap({ id: 't_p', pos: { x: 1, y: 1 } }),
          makeTrap({ id: 't_e', pos: { x: 2, y: 1 } }),
          makeTrap({ id: 't_s', pos: { x: 3, y: 1 } }),
          makeTrap({ id: 't_v', pos: { x: 4, y: 1 } }),
          makeTrap({ id: 't_clear', pos: { x: 5, y: 1 } }),
          makeTrap({ id: 't_stairs', pos: { x: 7, y: 1 } }),
        ],
      },
    );

    const row = renderDungeonAscii(floor, 'full').split('\n')[1]!;
    expect(row[1]).toBe('@');
    expect(row[2]).toBe('E');
    expect(row[3]).toBe('!');
    expect(row[4]).toBe('$');
    expect(row[5]).toBe('^');
    expect(row[7]).toBe('>');
  });
});

describe('validator negative tests for traps', () => {
  it('rejects a trap blocking the sole bridge to stairs, passes with allowTrapOnCriticalPath: true, and passes once triggered/disarmed', () => {
    const singleBridge = makeSyntheticFloor(
      [
        '###########',
        '#...#.....#',
        '#...,...>.#',
        '#...#.....#',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        traps: [makeTrap({ id: 'trap_bridge', pos: { x: 4, y: 2 } })],
      },
    );

    const blockedRes = validateDungeonFloor(deepFreeze(singleBridge));
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.metrics.trapCount).toBe(1);
    expect(
      blockedRes.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('stairsPos'),
      ),
    ).toBe(true);

    // Explicit opt-out allows critical-path trap
    expect(
      validateDungeonFloor(singleBridge, { allowTrapOnCriticalPath: true }).ok,
    ).toBe(true);

    // Once triggered or disarmed, the bridge is no longer blocked by an active trap
    expect(validateDungeonFloor(markTrapTriggered(singleBridge, 'trap_bridge')).ok).toBe(
      true,
    );
    expect(validateDungeonFloor(markTrapDisarmed(singleBridge, 'trap_bridge')).ok).toBe(
      true,
    );
  });

  it('rejects a trap blocking the sole access to a shrine, vault, sanctuary, or side room (including center-pillar rooms)', () => {
    // Spawn (left) <-> Stairs (middle) via 2 corridors (top & bottom loop);
    // Side branch behind single bridge (8,2)-(9,2) with active trap at (9,2) holds:
    // - room #2 (vault) with center pillar at (11,3), vault at (10,2), sanctuary at (13,4)
    // - room #3 (shrine) connected to room #2 via (14,2), shrine at (16,3)
    const sideBranch = makeSyntheticFloor(
      [
        '###################',
        '#...#...###########',
        '#...,...,,....,...#',
        '#...#.>.##.#..#...#',
        '#...,...##....#...#',
        '###################',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 4, center: { x: 6, y: 3 }, kind: 'stairs' },
          { id: 2, x: 10, y: 2, width: 4, height: 3, center: { x: 11, y: 3 }, kind: 'vault' },
          { id: 3, x: 15, y: 2, width: 3, height: 3, center: { x: 16, y: 3 }, kind: 'shrine' },
        ],
        shrines: [{ id: 'shrine_side', pos: { x: 16, y: 3 }, claimed: false }],
        sanctuaries: [{ id: 'sanc_side', pos: { x: 13, y: 4 }, used: false }],
        vaults: [{ id: 'vault_side', pos: { x: 10, y: 2 }, opened: false, alertRadius: 5 }],
        traps: [makeTrap({ id: 'trap_side_bridge', pos: { x: 9, y: 2 } })],
      },
    );

    const res = validateDungeonFloor(deepFreeze(sideBranch));
    expect(res.ok).toBe(false);
    expect(
      res.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('shrine'),
      ),
    ).toBe(true);
    expect(
      res.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('sanctuary'),
      ),
    ).toBe(true);
    expect(
      res.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('vault'),
      ),
    ).toBe(true);
    expect(
      res.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('room #2'),
      ),
    ).toBe(true);
    expect(
      res.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('room #3'),
      ),
    ).toBe(true);
    expect(
      res.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('stairsPos'),
      ),
    ).toBe(false);

    // Once the bridge trap is triggered or disarmed, zero trap-free bypass violations remain
    // (only the intentional non-walkable center pillar error on room #2).
    const triggeredRes = validateDungeonFloor(
      markTrapTriggered(sideBranch, 'trap_side_bridge'),
    );
    expect(triggeredRes.errors).toEqual(['Room #2 center (11, 3) is not walkable']);
    const disarmedRes = validateDungeonFloor(
      markTrapDisarmed(sideBranch, 'trap_side_bridge'),
    );
    expect(disarmedRes.errors).toEqual(['Room #2 center (11, 3) is not walkable']);
  });

  it('rejects an active trap blocking the sole path to an unresolved boss encounter, and passes once resolved or trap inactive', () => {
    // Case A: Multi-room boss floor with unresolved boss in a corridor alcove ({ allowBossOutsideStairs: true }).
    // Stairs remain trap-free reachable via the 2-corridor loop, while the boss is sealed behind trap_boss_path.
    const bossCorridorFloor = makeSyntheticFloor(
      [
        '##############',
        '#...#...######',
        '#...,...,,,,.#',
        '#...#.>.######',
        '#...,...######',
        '##############',
      ],
      { x: 2, y: 2 },
      {
        floorIndex: 3,
        isBossFloor: true,
        stairsUnlocked: false,
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 4, center: { x: 6, y: 3 }, kind: 'stairs' },
        ],
        encounters: [
          {
            id: 'boss_corridor',
            speciesId: 'boss_ruin_warden',
            pos: { x: 12, y: 2 },
            tier: 'boss',
            aiState: 'idle',
            aggroRadius: 7,
            resolved: false,
          },
        ],
        traps: [makeTrap({ id: 'trap_boss_path', pos: { x: 9, y: 2 } })],
      },
    );

    const corridorBlocked = validateDungeonFloor(deepFreeze(bossCorridorFloor), {
      allowBossOutsideStairs: true,
    });
    expect(corridorBlocked.ok).toBe(false);
    expect(
      corridorBlocked.errors.some(
        (e) =>
          e.includes('Trap-free bypass violation') &&
          e.includes('unresolved boss encounter "boss_corridor"'),
      ),
    ).toBe(true);

    // Passes with explicit critical-path opt-out, once boss is resolved, or once trap is triggered/disarmed.
    expect(
      validateDungeonFloor(bossCorridorFloor, {
        allowBossOutsideStairs: true,
        allowTrapOnCriticalPath: true,
      }).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markEncounterResolved(bossCorridorFloor, 'boss_corridor')).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markTrapTriggered(bossCorridorFloor, 'trap_boss_path'), {
        allowBossOutsideStairs: true,
      }).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markTrapDisarmed(bossCorridorFloor, 'trap_boss_path'), {
        allowBossOutsideStairs: true,
      }).ok,
    ).toBe(true);

    // Case B: Default options (no allowBossOutsideStairs) on a 1-room floor with a partitioned boss alcove.
    const bossAlcoveFloor = makeSyntheticFloor(
      [
        '##########',
        '#....#####',
        '#.>..,,,.#',
        '#....#####',
        '##########',
      ],
      { x: 3, y: 2 },
      {
        floorIndex: 3,
        isBossFloor: true,
        stairsUnlocked: false,
        rooms: [
          { id: 0, x: 1, y: 1, width: 4, height: 3, center: { x: 3, y: 2 }, kind: 'spawn' },
        ],
        encounters: [
          {
            id: 'boss_alcove',
            speciesId: 'boss_ruin_warden',
            pos: { x: 8, y: 2 },
            tier: 'boss',
            aiState: 'idle',
            aggroRadius: 7,
            resolved: false,
          },
        ],
        traps: [makeTrap({ id: 'trap_alcove', pos: { x: 6, y: 2 } })],
      },
    );

    const alcoveBlocked = validateDungeonFloor(deepFreeze(bossAlcoveFloor));
    expect(alcoveBlocked.ok).toBe(false);
    expect(alcoveBlocked.errors).toEqual([
      'Trap-free bypass violation: unresolved boss encounter "boss_alcove" at (8, 2) is unreachable without stepping on an active trap',
    ]);
    expect(
      validateDungeonFloor(markEncounterResolved(bossAlcoveFloor, 'boss_alcove')).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markTrapTriggered(bossAlcoveFloor, 'trap_alcove')).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markTrapDisarmed(bossAlcoveFloor, 'trap_alcove')).ok,
    ).toBe(true);

    // Case C: Multiple unresolved bosses where only one is sealed behind an active trap.
    const twinBossFloor: DungeonFloor = {
      ...bossCorridorFloor,
      encounters: [
        {
          id: 'boss_open',
          speciesId: 'boss_ruin_warden',
          pos: { x: 5, y: 1 },
          tier: 'boss',
          aiState: 'idle',
          aggroRadius: 7,
          resolved: false,
        },
        ...bossCorridorFloor.encounters,
      ],
    };
    const twinBlocked = validateDungeonFloor(deepFreeze(twinBossFloor), {
      allowBossOutsideStairs: true,
    });
    expect(twinBlocked.ok).toBe(false);
    expect(twinBlocked.errors).toEqual([
      'Trap-free bypass violation: unresolved boss encounter "boss_corridor" at (12, 2) is unreachable without stepping on an active trap',
    ]);
    expect(
      validateDungeonFloor(markEncounterResolved(twinBossFloor, 'boss_corridor'), {
        allowBossOutsideStairs: true,
      }).ok,
    ).toBe(true);
  });

  it('rejects two active traps jointly cutting a 2-corridor loop, and passes when either is triggered or disarmed', () => {
    const dualLoop = makeSyntheticFloor(
      [
        '###########',
        '#...,,,...#',
        '#...###.>.#',
        '#...,,,...#',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        traps: [
          makeTrap({ id: 'trap_top', pos: { x: 5, y: 1 }, kind: 'spike_plate' }),
          makeTrap({ id: 'trap_bot', pos: { x: 5, y: 3 }, kind: 'ember_vent' }),
        ],
      },
    );

    const bothActive = validateDungeonFloor(deepFreeze(dualLoop));
    expect(bothActive.ok).toBe(false);
    expect(
      bothActive.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('stairsPos'),
      ),
    ).toBe(true);
    expect(
      bothActive.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('room #1'),
      ),
    ).toBe(true);

    expect(validateDungeonFloor(markTrapTriggered(dualLoop, 'trap_top')).ok).toBe(true);
    expect(validateDungeonFloor(markTrapDisarmed(dualLoop, 'trap_top')).ok).toBe(true);
    expect(validateDungeonFloor(markTrapTriggered(dualLoop, 'trap_bot')).ok).toBe(true);
    expect(validateDungeonFloor(markTrapDisarmed(dualLoop, 'trap_bot')).ok).toBe(true);
  });

  it('rejects traps overlapping shrine, sanctuary, vault, unresolved encounter, stairs, player, or another trap', () => {
    const base = generateDungeonFloor(createTestRng(20261130), {
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
      includeTraps: true,
    });
    expect(validateDungeonFloor(base).ok).toBe(true);
    const shrine0 = base.shrines[0]!;
    const sanctuary0 = base.sanctuaries![0]!;
    const vault0 = base.vaults![0]!;
    const enc0 = base.encounters[0]!;
    const trap0 = base.traps![0]!;

    for (const [label, pos, expectedSubstr] of [
      ['shrine', shrine0.pos, 'shrine'],
      ['sanctuary', sanctuary0.pos, 'sanctuary'],
      ['vault', vault0.pos, 'vault'],
      ['encounter', enc0.pos, 'encounter'],
      ['stairs', base.stairsPos, 'stairs'],
      ['player', base.playerPos, 'player'],
    ] as const) {
      const bad = validateDungeonFloor(
        deepFreeze({
          ...base,
          traps: [makeTrap({ id: `trap_on_${label}`, pos })],
        }),
        { allowTrapOnCriticalPath: true },
      );
      expect(bad.ok).toBe(false);
      expect(
        bad.errors.some(
          (e) => e.includes('Entity overlap') && e.includes(expectedSubstr),
        ),
      ).toBe(true);
    }

    // Overlapping two traps at the same coordinate fails
    const dupPosRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        traps: [
          trap0,
          makeTrap({ id: 'trap_dup_pos', pos: { ...trap0.pos } }),
        ],
      }),
    );
    expect(dupPosRes.ok).toBe(false);
    expect(
      dupPosRes.errors.some((e) => e.includes('Entity overlap') && e.includes('trap')),
    ).toBe(true);

    // Two traps on playerPos even with allowPlayerOutsideSpawn: true STILL fails trap-vs-trap overlap
    const twoTrapsOnPlayer = validateDungeonFloor(
      deepFreeze({
        ...base,
        playerPos: { ...trap0.pos },
        visible: computeVisible(
          base.width,
          base.height,
          base.tiles,
          trap0.pos,
          base.visionRadius,
        ),
        explored: base.tiles.map(() => true),
        traps: [
          trap0,
          makeTrap({ id: 'trap_second_on_player', pos: { ...trap0.pos } }),
        ],
      }),
      { allowPlayerOutsideSpawn: true },
    );
    expect(twoTrapsOnPlayer.ok).toBe(false);
    expect(
      twoTrapsOnPlayer.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('trap_second_on_player'),
      ),
    ).toBe(true);
  });

  it('rejects traps placed inside spawnRoom or stairsRoom, invalid/prototype TrapKind, duplicate/empty/untrimmed IDs, non-boolean flags, and non-array traps', () => {
    const base = generateDungeonFloor(createTestRng(88421), {
      floorIndex: 1,
      includeTraps: true,
    });
    expect(validateDungeonFloor(base).ok).toBe(true);
    const spawnRoom = base.rooms.find((r) => r.kind === 'spawn')!;
    const stairsRoom = base.rooms.find((r) => r.kind === 'stairs')!;
    const trap0 = base.traps![0]!;

    const pickFreeInRoom = (room: Room, avoid: Point): Point =>
      room.x !== avoid.x || room.y !== avoid.y
        ? { x: room.x, y: room.y }
        : { x: room.x + 1, y: room.y };

    // 1. Trap in spawnRoom
    const inSpawnRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        traps: [makeTrap({ id: 'trap_in_spawn', pos: pickFreeInRoom(spawnRoom, base.playerPos) })],
      }),
    );
    expect(inSpawnRes.ok).toBe(false);
    expect(inSpawnRes.errors.some((e) => e.includes('inside the spawn room'))).toBe(true);

    // 2. Trap in stairsRoom
    const inStairsRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        traps: [
          makeTrap({ id: 'trap_in_stairs', pos: pickFreeInRoom(stairsRoom, base.stairsPos) }),
        ],
      }),
    );
    expect(inStairsRes.ok).toBe(false);
    expect(inStairsRes.errors.some((e) => e.includes('inside the stairs room'))).toBe(true);

    // 3. Invalid & prototype-key TrapKind ('__proto__', 'constructor', 'toString', 'pit')
    for (const badKind of ['__proto__', 'constructor', 'toString', 'pit']) {
      const badKindRes = validateDungeonFloor(
        deepFreeze({
          ...base,
          traps: [{ ...trap0, kind: badKind as unknown as TrapKind }],
        }),
      );
      expect(badKindRes.ok).toBe(false);
      expect(badKindRes.errors.some((e) => e.includes('invalid kind'))).toBe(true);
    }

    // 4. Duplicate, empty, whitespace, and untrimmed trap IDs
    const dupIdRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        traps: [
          trap0,
          { ...trap0, pos: base.traps![1]?.pos ?? { x: trap0.pos.x, y: trap0.pos.y } },
        ],
      }),
    );
    expect(dupIdRes.ok).toBe(false);
    expect(dupIdRes.errors.some((e) => e.includes('Duplicate trap id'))).toBe(true);

    for (const badId of ['', '   ', ' trap_padded ']) {
      const badIdRes = validateDungeonFloor(
        deepFreeze({
          ...base,
          traps: [{ ...trap0, id: badId }],
        }),
      );
      expect(badIdRes.ok).toBe(false);
      expect(badIdRes.errors.some((e) => e.includes('empty or untrimmed id'))).toBe(true);
    }

    // 5. Non-boolean triggered / disarmed / visible + wall/out-of-bounds pos
    const badFieldsRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        traps: [
          {
            ...trap0,
            pos: { x: 0, y: 0 }, // outer wall
            triggered: 'yes' as unknown as boolean,
            disarmed: 0 as unknown as boolean,
            visible: null as unknown as boolean,
          },
        ],
      }),
    );
    expect(badFieldsRes.ok).toBe(false);
    expect(badFieldsRes.errors.some((e) => e.includes('non-boolean triggered'))).toBe(true);
    expect(badFieldsRes.errors.some((e) => e.includes('non-boolean disarmed'))).toBe(true);
    expect(badFieldsRes.errors.some((e) => e.includes('non-boolean visible'))).toBe(true);
    expect(badFieldsRes.errors.some((e) => e.includes('not on a walkable tile'))).toBe(true);

    // 6. Non-array floor.traps fails cleanly without throwing
    const nonArrayRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        traps: {} as unknown as readonly TrapNode[],
      }),
    );
    expect(nonArrayRes.ok).toBe(false);
    expect(nonArrayRes.errors.some((e) => e.includes('must be an array'))).toBe(true);
  });

  it('rejects non-integer/out-of-bounds trap.pos, null/non-object trap & pos entries, and boxed-in allowPlayerOutsideSpawn players (including 1-room masked spawn center)', () => {
    const base = generateDungeonFloor(createTestRng(88421), {
      floorIndex: 1,
      includeTraps: true,
    });
    const trap0 = base.traps![0]!;

    // 1. Non-integer & out-of-bounds trap.pos
    for (const badPos of [
      { x: 1.5, y: 2 },
      { x: -1, y: 1 },
      { x: base.width, y: 1 },
      { x: 1, y: -1 },
      { x: 1, y: base.height },
      { x: Number.NaN, y: 1 },
    ]) {
      const oobRes = validateDungeonFloor(
        deepFreeze({
          ...base,
          traps: [{ ...trap0, pos: badPos }],
        }),
      );
      expect(oobRes.ok).toBe(false);
      expect(oobRes.errors.some((e) => e.includes('out of bounds'))).toBe(true);
    }

    // 2. Null / non-object / array trap entries and null / non-object / array trap.pos
    for (const badEntry of [null, undefined, 'bad_trap', 42, []]) {
      const badEntryRes = validateDungeonFloor(
        deepFreeze({
          ...base,
          traps: [badEntry as unknown as TrapNode],
        }),
      );
      expect(badEntryRes.ok).toBe(false);
      expect(badEntryRes.errors.some((e) => e.includes('not a valid object'))).toBe(true);
    }

    for (const badPosObj of [null, undefined, '1,2', 123, [1, 2]]) {
      const badPosRes = validateDungeonFloor(
        deepFreeze({
          ...base,
          traps: [{ ...trap0, pos: badPosObj as unknown as Point }],
        }),
      );
      expect(badPosRes.ok).toBe(false);
      expect(badPosRes.errors.some((e) => e.includes('invalid pos'))).toBe(true);
    }

    // 3. allowPlayerOutsideSpawn: player standing on active trap boxed in behind a second active trap
    const boxedSpurFloor = makeSyntheticFloor(
      [
        '###########',
        '#...,,,...#',
        '#...###.>.#',
        '#...,,,...#',
        '#####,#####',
        '#####,#####',
        '###########',
      ],
      { x: 5, y: 5 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        traps: [
          makeTrap({ id: 'trap_blocker', pos: { x: 5, y: 4 } }),
          makeTrap({ id: 'trap_under_player', pos: { x: 5, y: 5 } }),
        ],
      },
    );

    const boxedRes = validateDungeonFloor(deepFreeze(boxedSpurFloor), {
      allowPlayerOutsideSpawn: true,
    });
    expect(boxedRes.ok).toBe(false);
    expect(
      boxedRes.errors.some(
        (e) =>
          e.includes('Trap-free bypass violation') &&
          e.includes('playerPos (5, 5) has no trap-free exit'),
      ),
    ).toBe(true);

    // Once the blocking trap is triggered or disarmed, player has a trap-free exit even while on trap_under_player
    expect(
      validateDungeonFloor(markTrapTriggered(boxedSpurFloor, 'trap_blocker'), {
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markTrapDisarmed(boxedSpurFloor, 'trap_blocker'), {
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);

    // 4. 1-room floor where spawnRoom.center is masked by an active trap under playerPos:
    // valid when player has a trap-free exit, rejected when boxed in behind a second active trap.
    const oneRoomCenterMasked = makeSyntheticFloor(
      [
        '#######',
        '#.....#',
        '#..#..#',
        '#...#>#',
        '#..#..#',
        '#.....#',
        '#######',
      ],
      { x: 3, y: 3 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 5, height: 5, center: { x: 3, y: 3 }, kind: 'spawn' },
        ],
        traps: [
          makeTrap({ id: 'trap_center', pos: { x: 3, y: 3 } }),
          makeTrap({ id: 'trap_gate', pos: { x: 2, y: 3 } }),
        ],
      },
    );

    const oneRoomBoxed = validateDungeonFloor(deepFreeze(oneRoomCenterMasked), {
      allowPlayerOutsideSpawn: true,
    });
    expect(oneRoomBoxed.ok).toBe(false);
    expect(
      oneRoomBoxed.errors.some(
        (e) =>
          e.includes('Trap-free bypass violation') &&
          e.includes('playerPos (3, 3) has no trap-free exit'),
      ),
    ).toBe(true);

    // Once trap_gate is disarmed or triggered, spawnRoom.center is STILL masked by trap_center,
    // and bypassOrigin falls back cleanly to scanning spawnRoom bounds -> valid!
    expect(
      validateDungeonFloor(markTrapDisarmed(oneRoomCenterMasked, 'trap_gate'), {
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markTrapTriggered(oneRoomCenterMasked, 'trap_gate'), {
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);

    // 5. 1-room floor where playerPos stands on trap at spawnRoom.center (not boxed in),
    // yet a second trap seals off stairsPos -> must still reject via stairsPos!
    const oneRoomStairsSplit = makeSyntheticFloor(
      [
        '#########',
        '#...#...#',
        '#...#...#',
        '#.......#',
        '#...#...#',
        '#...#..>#',
        '#########',
      ],
      { x: 2, y: 3 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 7, height: 5, center: { x: 2, y: 3 }, kind: 'spawn' },
        ],
        traps: [
          makeTrap({ id: 'trap_on_center', pos: { x: 2, y: 3 } }),
          makeTrap({ id: 'trap_split_door', pos: { x: 4, y: 3 } }),
        ],
      },
    );
    const splitRes = validateDungeonFloor(deepFreeze(oneRoomStairsSplit), {
      allowPlayerOutsideSpawn: true,
    });
    expect(splitRes.ok).toBe(false);
    expect(
      splitRes.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('stairsPos'),
      ),
    ).toBe(true);
    expect(
      validateDungeonFloor(markTrapDisarmed(oneRoomStairsSplit, 'trap_split_door'), {
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);

    // 6. Non-spawn room with active trap on room.center: valid when accessible around center,
    // rejected when the room is sealed behind a bridge trap.
    const normalCenterTrapFloor = makeSyntheticFloor(
      [
        '###############',
        '#...,,,...#...#',
        '#...###.>.#...#',
        '#...,,,...,...#',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'normal' },
        ],
        traps: [makeTrap({ id: 'trap_normal_center', pos: { x: 12, y: 2 } })],
      },
    );
    expect(validateDungeonFloor(deepFreeze(normalCenterTrapFloor)).ok).toBe(true);
    const normalCenterBlocked = validateDungeonFloor(
      deepFreeze({
        ...normalCenterTrapFloor,
        traps: [
          ...(normalCenterTrapFloor.traps ?? []),
          makeTrap({ id: 'trap_normal_bridge', pos: { x: 10, y: 3 } }),
        ],
      }),
    );
    expect(normalCenterBlocked.ok).toBe(false);
    expect(
      normalCenterBlocked.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('room #2'),
      ),
    ).toBe(true);

    // 7. Malformed spawnRoom with walled-off unreachable tile (1,1) + masked center:
    // bypassOrigin scan skips unreachable tiles so no spurious trap-free bypass errors cascade.
    const malformedSpawnPocket = makeSyntheticFloor(
      [
        '#########',
        '#.#.....#',
        '###.....#',
        '#.......#',
        '#.......#',
        '#......>#',
        '#########',
      ],
      { x: 5, y: 3 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 7, height: 5, center: { x: 5, y: 3 }, kind: 'spawn' },
        ],
        traps: [makeTrap({ id: 'trap_masked_center', pos: { x: 5, y: 3 } })],
      },
    );
    const pocketRes = validateDungeonFloor(deepFreeze(malformedSpawnPocket), {
      allowPlayerOutsideSpawn: true,
    });
    expect(pocketRes.ok).toBe(false);
    expect(pocketRes.errors.some((e) => e.includes('Unreachable walkable pocket'))).toBe(true);
    expect(pocketRes.errors.some((e) => e.includes('Trap-free bypass violation'))).toBe(false);
  });
});

describe('findPath avoidTraps & advanceEncounters trap avoidance', () => {
  const MID_RUN_VALIDATE_OPTS = {
    allowPlayerOutsideSpawn: true,
    allowEncountersInSpawn: true,
    allowBossOutsideStairs: true,
  } as const;

  it('routes findPath({ avoidTraps: true }) and advanceEncounters around active traps via the y=3 bypass, and walks straight across once triggered or disarmed', () => {
    const loopFloor = makeSyntheticFloor(
      [
        '###########',
        '#...,,,...#',
        '#...###.>.#',
        '#...,,,...#',
        '###########',
      ],
      { x: 3, y: 1 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        encounters: [
          {
            id: 'enc_loop',
            speciesId: 'wild_corrode_01',
            pos: { x: 6, y: 1 },
            tier: 'common',
            aiState: 'chasing',
            aggroRadius: 6,
            resolved: false,
          },
        ],
        traps: [makeTrap({ id: 'trap_top', pos: { x: 5, y: 1 }, kind: 'spike_plate' })],
      },
    );

    expect(validateDungeonFloor(loopFloor, MID_RUN_VALIDATE_OPTS).ok).toBe(true);

    // Default findPath takes the direct y=1 corridor across (5,1)
    const directPath = findPath(loopFloor, { x: 6, y: 1 }, { x: 3, y: 1 });
    expect(directPath).toEqual([
      { x: 6, y: 1 },
      { x: 5, y: 1 },
      { x: 4, y: 1 },
      { x: 3, y: 1 },
    ]);

    // findPath(..., { avoidTraps: true }) strictly avoids (5,1) and routes via the y=3 bypass
    const bypassPath = findPath(loopFloor, { x: 6, y: 1 }, { x: 3, y: 1 }, {
      avoidTraps: true,
    });
    expect(bypassPath).not.toBeNull();
    expect(bypassPath!.some((p) => p.x === 5 && p.y === 1)).toBe(false);
    expect(bypassPath!.some((p) => p.y === 3)).toBe(true);
    expect(bypassPath![0]).toEqual({ x: 6, y: 1 });
    expect(bypassPath![bypassPath!.length - 1]).toEqual({ x: 3, y: 1 });

    // Out-of-bounds and non-integer trap coordinates must never wrap onto valid tiles in avoidTraps mode
    for (const badTrapPos of [
      { x: -6, y: 2 }, // (-6) + 2*11 = 16 -> (5, 1) if unchecked
      { x: 16, y: 0 }, // 16 -> (5, 1) if unchecked
      { x: 5.5, y: 1 },
      { x: Number.NaN, y: 1 },
    ]) {
      const oobTrapFloor: DungeonFloor = {
        ...loopFloor,
        traps: [makeTrap({ id: 'trap_bad', pos: badTrapPos })],
      };
      const unaffected = findPath(oobTrapFloor, { x: 6, y: 1 }, { x: 3, y: 1 }, {
        avoidTraps: true,
      });
      expect(unaffected).toEqual(directPath);
    }

    // advanceEncounters on deeply frozen floor routes E around (5,1) onto y=3 bypass
    // and passes validateDungeonFloor on every single tick.
    let current: DungeonFloor = deepFreeze(loopFloor);
    let visitedBypassRow = false;
    let engaged = false;

    for (let tick = 0; tick < 12; tick++) {
      const res = advanceEncounters(deepFreeze(current));
      const enc = res.floor.encounters[0]!;
      expect(enc.pos).not.toEqual({ x: 5, y: 1 });
      if (enc.pos.y === 3) {
        visitedBypassRow = true;
      }

      const val = validateDungeonFloor(res.floor, MID_RUN_VALIDATE_OPTS);
      expect(val.errors).toEqual([]);
      expect(val.ok).toBe(true);

      current = res.floor;
      if (res.triggeredEncounterId !== undefined) {
        expect(res.triggeredEncounterId).toBe('enc_loop');
        expect(res.movedEncounters).toEqual([]);
        engaged = true;
        break;
      }
    }

    expect(visitedBypassRow).toBe(true);
    expect(engaged).toBe(true);
    // Original frozen input remains completely unchanged
    expect(loopFloor.encounters[0]!.pos).toEqual({ x: 6, y: 1 });

    // Once the trap at (5,1) is triggered, both findPath({ avoidTraps: true }) and
    // advanceEncounters freely walk straight across (5,1).
    const triggeredFloor = deepFreeze(markTrapTriggered(loopFloor, 'trap_top'));
    expect(
      findPath(triggeredFloor, { x: 6, y: 1 }, { x: 3, y: 1 }, { avoidTraps: true }),
    ).toEqual(directPath);
    const afterTriggeredStep = advanceEncounters(triggeredFloor);
    expect(afterTriggeredStep.floor.encounters[0]!.pos).toEqual({ x: 5, y: 1 });
    expect(afterTriggeredStep.movedEncounters).toEqual([
      {
        encounterId: 'enc_loop',
        from: { x: 6, y: 1 },
        to: { x: 5, y: 1 },
        aiState: 'chasing',
      },
    ]);

    // Same when disarmed via markTrapDisarmed.
    const disarmedFloor = deepFreeze(markTrapDisarmed(loopFloor, 'trap_top'));
    expect(
      findPath(disarmedFloor, { x: 6, y: 1 }, { x: 3, y: 1 }, { avoidTraps: true }),
    ).toEqual(directPath);
    const afterDisarmedStep = advanceEncounters(disarmedFloor);
    expect(afterDisarmedStep.floor.encounters[0]!.pos).toEqual({ x: 5, y: 1 });
    expect(afterDisarmedStep.movedEncounters).toEqual([
      {
        encounterId: 'enc_loop',
        from: { x: 6, y: 1 },
        to: { x: 5, y: 1 },
        aiState: 'chasing',
      },
    ]);
  });

  it('allows chasing encounters to approach and engage a player standing directly on an active trap without ever overlapping the trap', () => {
    const playerOnTrapFloor = makeSyntheticFloor(
      [
        '###########',
        '#...,,,...#',
        '#...###.>.#',
        '#...,,,...#',
        '###########',
      ],
      { x: 5, y: 1 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        encounters: [
          {
            id: 'enc_approach',
            speciesId: 'wild_corrode_01',
            pos: { x: 7, y: 1 },
            tier: 'common',
            aiState: 'chasing',
            aggroRadius: 6,
            resolved: false,
          },
        ],
        traps: [makeTrap({ id: 'trap_under_player', pos: { x: 5, y: 1 } })],
      },
    );

    expect(validateDungeonFloor(playerOnTrapFloor, MID_RUN_VALIDATE_OPTS).ok).toBe(true);

    // Goal tile on active trap remains reachable so enemy can step to adjacent (6,1)
    expect(
      findPath(playerOnTrapFloor, { x: 7, y: 1 }, { x: 5, y: 1 }, { avoidTraps: true }),
    ).toEqual([
      { x: 7, y: 1 },
      { x: 6, y: 1 },
      { x: 5, y: 1 },
    ]);

    // Tick 1: E steps from (7,1) to (6,1) (adjacent dist === 1)
    const tick1 = advanceEncounters(deepFreeze(playerOnTrapFloor));
    expect(tick1.triggeredEncounterId).toBeUndefined();
    expect(tick1.floor.encounters[0]!.pos).toEqual({ x: 6, y: 1 });
    expect(tick1.movedEncounters).toEqual([
      {
        encounterId: 'enc_approach',
        from: { x: 7, y: 1 },
        to: { x: 6, y: 1 },
        aiState: 'chasing',
      },
    ]);
    expect(validateDungeonFloor(tick1.floor, MID_RUN_VALIDATE_OPTS).ok).toBe(true);

    // Tick 2: E triggers combat from (6,1) without overlapping (5,1) and preserves ref identity on no-op
    const tick1Frozen = deepFreeze(tick1.floor);
    const tick2 = advanceEncounters(tick1Frozen);
    expect(tick2.triggeredEncounterId).toBe('enc_approach');
    expect(tick2.movedEncounters).toEqual([]);
    expect(tick2.floor.encounters[0]!.pos).toEqual({ x: 6, y: 1 });
    expect(tick2.floor).toBe(tick1Frozen);
    expect(validateDungeonFloor(tick2.floor, MID_RUN_VALIDATE_OPTS).ok).toBe(true);

    // Sub-case: a second active trap at (6,1) guards the direct approach while player stands on (5,1) ->
    // E routes around via y=3 to (4,1) and engages without ever touching (6,1) or (5,1).
    const doubleTrapApproach: DungeonFloor = {
      ...playerOnTrapFloor,
      traps: [
        makeTrap({ id: 'trap_under_player', pos: { x: 5, y: 1 } }),
        makeTrap({ id: 'trap_guard', pos: { x: 6, y: 1 } }),
      ],
    };
    let cur = deepFreeze(doubleTrapApproach);
    let engagedFromWest = false;
    for (let tick = 0; tick < 12; tick++) {
      const res = advanceEncounters(deepFreeze(cur));
      const pos = res.floor.encounters[0]!.pos;
      expect(pos).not.toEqual({ x: 6, y: 1 });
      expect(pos).not.toEqual({ x: 5, y: 1 });
      expect(validateDungeonFloor(res.floor, MID_RUN_VALIDATE_OPTS).ok).toBe(true);
      cur = res.floor;
      if (res.triggeredEncounterId === 'enc_approach') {
        expect(pos).toEqual({ x: 4, y: 1 });
        engagedFromWest = true;
        break;
      }
    }
    expect(engagedFromWest).toBe(true);
  });

  it('holds position cleanly when boxed behind an active trap with no bypass (and never uses fallback to walk onto a trap when bypass is blocked by another encounter)', () => {
    const boxedBridge = makeSyntheticFloor(
      [
        '###########',
        '#...#.....#',
        '#...,...>.#',
        '#...#.....#',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        encounters: [
          {
            id: 'enc_boxed',
            speciesId: 'wild_corrode_01',
            pos: { x: 5, y: 2 },
            tier: 'common',
            aiState: 'chasing',
            aggroRadius: 6,
            resolved: false,
          },
        ],
        traps: [makeTrap({ id: 'trap_sole_bridge', pos: { x: 4, y: 2 } })],
      },
    );

    expect(
      validateDungeonFloor(boxedBridge, {
        allowTrapOnCriticalPath: true,
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);

    // Default findPath sees the bridge, avoidTraps returns null
    expect(findPath(boxedBridge, { x: 5, y: 2 }, { x: 2, y: 2 })).not.toBeNull();
    expect(
      findPath(boxedBridge, { x: 5, y: 2 }, { x: 2, y: 2 }, { avoidTraps: true }),
    ).toBeNull();

    // advanceEncounters holds position cleanly with zero mutation and exact reference identity
    const frozenBoxed = deepFreeze(boxedBridge);
    const held = advanceEncounters(frozenBoxed);
    expect(held.movedEncounters).toEqual([]);
    expect(held.triggeredEncounterId).toBeUndefined();
    expect(held.floor.encounters[0]!.pos).toEqual({ x: 5, y: 2 });
    expect(held.floor).toBe(frozenBoxed);
    expect(
      validateDungeonFloor(held.floor, {
        allowTrapOnCriticalPath: true,
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);

    // Fallback check: two chasing encounters on a loop where enc_blocker occupies the narrow
    // bypass while trap_top guards y=1 -> enc_waiter must NOT fall back onto trap_top!
    const congestedLoop = makeSyntheticFloor(
      [
        '#########',
        '#..,.,..#',
        '#..###..#',
        '#..,,,..#',
        '#########',
      ],
      { x: 1, y: 1 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 2, height: 3, center: { x: 1, y: 2 }, kind: 'spawn' },
          { id: 1, x: 6, y: 1, width: 2, height: 3, center: { x: 7, y: 2 }, kind: 'stairs' },
        ],
        encounters: [
          {
            id: 'enc_waiter',
            speciesId: 'wild_corrode_01',
            pos: { x: 5, y: 1 },
            tier: 'common',
            aiState: 'chasing',
            aggroRadius: 6,
            resolved: false,
          },
          {
            id: 'enc_blocker',
            speciesId: 'wild_seal_01',
            pos: { x: 5, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
        traps: [makeTrap({ id: 'trap_top_narrow', pos: { x: 4, y: 1 } })],
      },
    );
    const resCongested = advanceEncounters(deepFreeze(congestedLoop));
    expect(resCongested.floor.encounters[0]!.pos).not.toEqual({ x: 4, y: 1 });
    // It should step right toward the y=3 bypass (to (6,1)), never left onto the active trap (4,1)
    expect(resCongested.floor.encounters[0]!.pos).toEqual({ x: 6, y: 1 });
  });

  it('maintains 0 encounter-on-active-trap overlaps and zero trap/collision validator errors across 25 procedural 4F/3F/2F floors over 15 advanceEncounters ticks each', () => {
    const floorCycle = [4, 3, 2] as const;
    // advanceEncounters intentionally permits encounters to cross floor POIs (stairs/shrines/
    // sanctuaries/vaults) to remain bit-identical on legacy non-trap floors, whereas
    // validateDungeonFloor checks static-POI non-overlap as an initial-placement invariant.
    const staticPoiOverlapPattern =
      /^Entity overlap at \(\d+, \d+\): (?:unresolved boss )?encounter "[^"]+" collides with (?:stairs|shrine "[^"]+"|sanctuary "[^"]+"|vault "[^"]+")$/;

    let totalTicksChecked = 0;
    let strictOkTicks = 0;
    let totalEncounterMoves = 0;
    let floorsWithActiveTraps = 0;
    let rawDefaultPathsCrossingTraps = 0;

    for (let i = 0; i < 25; i++) {
      const floorIndex = floorCycle[i % floorCycle.length]!;
      const seed = (i + 1) * 9137 + floorIndex * 101;
      const generated = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
        includeTraps: true,
      });

      expect(validateDungeonFloor(generated, { requireBossHall: true }).ok).toBe(true);
      if ((generated.traps?.length ?? 0) > 0) {
        floorsWithActiveTraps++;
      }

      const activeTrapKeys = new Set<string>(
        (generated.traps ?? [])
          .filter((t) => !t.triggered && !t.disarmed)
          .map((t) => `${t.pos.x},${t.pos.y}`),
      );
      const staticPoiKeys = new Set<string>([
        `${generated.stairsPos.x},${generated.stairsPos.y}`,
        ...generated.shrines.map((s) => `${s.pos.x},${s.pos.y}`),
        ...(generated.sanctuaries ?? []).map((s) => `${s.pos.x},${s.pos.y}`),
        ...(generated.vaults ?? []).map((v) => `${v.pos.x},${v.pos.y}`),
      ]);

      // Confirm non-vacuous coverage: default shortest paths without avoidTraps would hit traps
      for (const enc of generated.encounters) {
        const rawPath = findPath(generated, enc.pos, generated.playerPos);
        if (rawPath !== null && rawPath.some((p) => activeTrapKeys.has(`${p.x},${p.y}`))) {
          rawDefaultPathsCrossingTraps++;
        }
        const safePath = findPath(generated, enc.pos, generated.playerPos, {
          avoidTraps: true,
        });
        expect(safePath).not.toBeNull();
        expect(safePath!.some((p) => activeTrapKeys.has(`${p.x},${p.y}`))).toBe(false);
      }

      // Wake all encounters on the floor with full-grid aggroRadius so the synthetic
      // trap-avoidance fuzzer keeps all encounters actively chasing (>500 moves)
      // under the distance leash.
      const fuzzFullMapAggroRadius = generated.width + generated.height;
      let current: DungeonFloor = {
        ...generated,
        encounters: generated.encounters.map((enc) => ({
          ...enc,
          aiState: 'chasing' as const,
          aggroRadius: fuzzFullMapAggroRadius,
        })),
      };

      for (let tick = 0; tick < 15; tick++) {
        const res = advanceEncounters(deepFreeze(current));
        totalTicksChecked++;
        totalEncounterMoves += res.movedEncounters.length;
        current = res.floor;

        // Zero unresolved encounters may ever occupy an active trap tile, player tile,
        // or stack on another unresolved encounter.
        const seenEncounterKeys = new Set<string>();
        let anyEncounterOnStaticPoi = false;
        for (const enc of current.encounters) {
          if (enc.resolved) continue;
          const key = `${enc.pos.x},${enc.pos.y}`;
          expect(activeTrapKeys.has(key)).toBe(false);
          expect(enc.pos).not.toEqual(current.playerPos);
          expect(seenEncounterKeys.has(key)).toBe(false);
          seenEncounterKeys.add(key);
          if (staticPoiKeys.has(key)) {
            anyEncounterOnStaticPoi = true;
          }
        }

        const val = validateDungeonFloor(current, MID_RUN_VALIDATE_OPTS);
        // Zero trap-related or unexpected validator errors on ANY tick
        expect(val.errors.some((e) => e.toLowerCase().includes('trap'))).toBe(false);
        const unexpectedErrors = val.errors.filter(
          (e) => !staticPoiOverlapPattern.test(e),
        );
        expect(unexpectedErrors).toEqual([]);
        if (!anyEncounterOnStaticPoi) {
          expect(val.errors).toEqual([]);
          expect(val.ok).toBe(true);
          strictOkTicks++;
        }

        if (res.triggeredEncounterId !== undefined) {
          current = markEncounterResolved(current, res.triggeredEncounterId);
        }
      }
    }

    expect(totalTicksChecked).toBe(25 * 15);
    expect(floorsWithActiveTraps).toBeGreaterThanOrEqual(24);
    expect(rawDefaultPathsCrossingTraps).toBeGreaterThanOrEqual(20);
    expect(totalEncounterMoves).toBeGreaterThan(500);
    expect(strictOkTicks).toBeGreaterThan(300);
  });

  it('preserves identical behavior on no-trap/empty-trap floors, handles start-on-trap escapes, goal-encounter precedence, and idle->chasing same-tick trap avoidance', () => {
    // 1. Legacy no-trap (traps: undefined) vs empty-trap (traps: []) produce bit-identical results
    for (const seed of [101, 202, 303, 404, 505]) {
      const noTraps = generateDungeonFloor(createTestRng(seed), { floorIndex: 2 });
      expect(noTraps.traps).toBeUndefined();
      const emptyTraps: DungeonFloor = { ...noTraps, traps: [] };

      expect(
        findPath(noTraps, noTraps.playerPos, noTraps.stairsPos, { avoidTraps: true }),
      ).toEqual(findPath(noTraps, noTraps.playerPos, noTraps.stairsPos));
      expect(
        findPath(emptyTraps, emptyTraps.playerPos, emptyTraps.stairsPos, {
          avoidTraps: true,
        }),
      ).toEqual(findPath(noTraps, noTraps.playerPos, noTraps.stairsPos));

      // No-op advanceEncounters preserves exact object reference identity
      const frozenNoTraps = deepFreeze(noTraps);
      const frozenEmptyTraps = deepFreeze(emptyTraps);
      expect(advanceEncounters(frozenNoTraps).floor).toBe(frozenNoTraps);
      expect(advanceEncounters(frozenEmptyTraps).floor).toBe(frozenEmptyTraps);

      // Active chase produces bit-identical encounter positions & step events
      const wakeNoTraps: DungeonFloor = {
        ...noTraps,
        encounters: noTraps.encounters.map((e) => ({ ...e, aiState: 'chasing' as const })),
      };
      const wakeEmptyTraps: DungeonFloor = { ...wakeNoTraps, traps: [] };
      const advA = advanceEncounters(deepFreeze(wakeNoTraps));
      const advB = advanceEncounters(deepFreeze(wakeEmptyTraps));
      expect(advB.movedEncounters).toEqual(advA.movedEncounters);
      expect(advB.triggeredEncounterId).toBe(advA.triggeredEncounterId);
      expect(advB.floor.encounters).toEqual(advA.floor.encounters);
    }

    // 2. findPath({ avoidTraps: true }) when start === goal on an active trap or escaping from an active trap
    const escapeFloor = makeSyntheticFloor(
      [
        '###########',
        '#...,,,...#',
        '#...###.>.#',
        '#...,,,...#',
        '###########',
      ],
      { x: 2, y: 1 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        encounters: [
          {
            id: 'enc_goal_blocker',
            speciesId: 'wild_corrode_01',
            pos: { x: 3, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
        traps: [
          makeTrap({ id: 'trap_start', pos: { x: 6, y: 1 } }),
          makeTrap({ id: 'trap_mid', pos: { x: 5, y: 1 } }),
          makeTrap({ id: 'trap_goal', pos: { x: 3, y: 1 } }),
        ],
      },
    );

    // start === goal on active trap returns single-point path
    expect(
      findPath(escapeFloor, { x: 6, y: 1 }, { x: 6, y: 1 }, { avoidTraps: true }),
    ).toEqual([{ x: 6, y: 1 }]);

    // Starting on trap_start (6,1) still escapes via y=3 while avoiding trap_mid (5,1)
    const escapePath = findPath(
      escapeFloor,
      { x: 6, y: 1 },
      { x: 2, y: 1 },
      { avoidTraps: true },
    );
    expect(escapePath).not.toBeNull();
    expect(escapePath![0]).toEqual({ x: 6, y: 1 });
    expect(escapePath!.some((p) => p.x === 5 && p.y === 1)).toBe(false);
    expect(escapePath!.some((p) => p.y === 3)).toBe(true);

    // avoidEncounters + avoidTraps together still returns null when another encounter occupies goalIdx
    expect(
      findPath(escapeFloor, { x: 6, y: 1 }, { x: 3, y: 1 }, {
        avoidEncounters: true,
        avoidTraps: true,
      }),
    ).toBeNull();

    // 3. Idle encounter spotting player on the same tick transitions to 'chasing' AND routes around trap
    const idleAggroFloor = makeSyntheticFloor(
      [
        '###########',
        '#...,,,...#',
        '#...###.>.#',
        '#...,,,...#',
        '###########',
      ],
      { x: 3, y: 1 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        encounters: [
          {
            id: 'enc_idle_spot',
            speciesId: 'wild_corrode_01',
            pos: { x: 6, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
        ],
        traps: [makeTrap({ id: 'trap_corridor', pos: { x: 5, y: 1 } })],
      },
    );
    const aggroRes = advanceEncounters(deepFreeze(idleAggroFloor));
    expect(aggroRes.floor.encounters[0]!.aiState).toBe('chasing');
    expect(aggroRes.floor.encounters[0]!.pos).toEqual({ x: 7, y: 1 });
    expect(aggroRes.floor.encounters[0]!.pos).not.toEqual({ x: 5, y: 1 });
    expect(validateDungeonFloor(aggroRes.floor, MID_RUN_VALIDATE_OPTS).ok).toBe(true);
  });
});

describe('audit #4 & #5 regressions: real shortcut step-savings, key-doorway & encounter avoidance, and per-seed TrapKind variety', () => {
  it('places 0 protected-room doorway traps, 0 grazing-corner (detourDist <= 2) traps, 0 encounter-adjacent traps, and predominantly genuine mid-corridor shortcuts (detourDist >= 4) across 1000 procedural floors (500 legacy + 500 profiles)', () => {
    const legacySeeds = Array.from({ length: 500 }, (_, i) => (i + 1) * 7919 + 17);
    const profileSeeds = Array.from({ length: 500 }, (_, i) => (i + 501) * 7919 + 31);

    let floorsWithTraps = 0;
    let totalTraps = 0;
    let protectedDoorwayTraps = 0;
    let grazingCornerTraps = 0;
    let sideLaneGrazerTraps = 0;
    let disconnectedTraps = 0;
    let encounterAdjacentTraps = 0;
    let genuineShortcutTraps = 0;
    let nonDoorwayTraps = 0;
    let doorwayTraps = 0;
    let midCorridorShortcutTraps = 0;

    const inspectBatch = (seeds: readonly number[], useFloorProfile: boolean): void => {
      for (let i = 0; i < seeds.length; i++) {
        const seed = seeds[i]!;
        const floorIndex = (i % 5) + 1;
        const floor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
        });

        const traps = floor.traps ?? [];
        if (traps.length > 0) {
          floorsWithTraps++;
        }

        const protectedRooms: Room[] = [];
        for (const room of floor.rooms) {
          const hasShrine = floor.shrines.some((s) => pointInRoom(s.pos, room));
          const hasVault = (floor.vaults ?? []).some((v) => pointInRoom(v.pos, room));
          const hasSanctuary = (floor.sanctuaries ?? []).some((s) =>
            pointInRoom(s.pos, room),
          );
          if (
            room.kind === 'spawn' ||
            room.kind === 'stairs' ||
            room.kind === 'shrine' ||
            room.kind === 'vault' ||
            hasShrine ||
            hasVault ||
            hasSanctuary
          ) {
            protectedRooms.push(room);
          }
        }

        for (const trap of traps) {
          totalTraps++;

          if (protectedRooms.some((r) => isCardinallyAdjacentToRoom(trap.pos, r))) {
            protectedDoorwayTraps++;
          }

          if (
            floor.encounters.some(
              (enc) => !enc.resolved && manhattan(trap.pos, enc.pos) === 1,
            )
          ) {
            encounterAdjacentTraps++;
          }

          const detourSpan = computeIndependentTrapDetourSpan(floor, trap.pos);
          if (detourSpan.maxDist < 0) {
            disconnectedTraps++;
          } else if (detourSpan.maxDist <= 2) {
            grazingCornerTraps++;
          } else if (detourSpan.maxDist <= 4 && detourSpan.minDist <= 2) {
            sideLaneGrazerTraps++;
          } else if (detourSpan.maxDist >= 4) {
            genuineShortcutTraps++;
          }

          const isDoorway = isDoorwayCorridorTile(floor, trap.pos);
          if (isDoorway) {
            doorwayTraps++;
          } else {
            nonDoorwayTraps++;
            if (
              detourSpan.maxDist >= 4 &&
              !(detourSpan.maxDist <= 4 && detourSpan.minDist <= 2)
            ) {
              midCorridorShortcutTraps++;
            }
          }
        }
      }
    };

    inspectBatch(legacySeeds, false);
    inspectBatch(profileSeeds, true);

    expect(floorsWithTraps).toBeGreaterThanOrEqual(980);
    expect(totalTraps).toBeGreaterThanOrEqual(1800);
    expect(protectedDoorwayTraps).toBe(0);
    expect(disconnectedTraps).toBe(0);
    expect(grazingCornerTraps).toBe(0);
    expect(sideLaneGrazerTraps).toBe(0);
    expect(encounterAdjacentTraps).toBe(0);
    expect(genuineShortcutTraps).toBe(totalTraps);
    expect(nonDoorwayTraps).toBeGreaterThan(doorwayTraps);
    expect(midCorridorShortcutTraps / totalTraps).toBeGreaterThan(0.85);
  });

  it('never places traps on protected-room doorways, detourDist <= 2 grazing corners, sanctuary-adjacent tiles, or encounter-adjacent (manhattan === 1) tiles even on compact 18x14 maps', () => {
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };
    const rngFactories: readonly (() => DungeonRng)[] = [
      () => zeroRng,
      () => maxRng,
      // Include specific seeds previously triggering compact Pass 3 ambush stacking
      () => createTestRng(46726),
      () => createTestRng(453719),
      () => createTestRng(1135881),
      ...Array.from({ length: 40 }, (_, i) => () => createTestRng((i + 1) * 5381 + 19)),
    ];

    let protectedDoorwayTraps = 0;
    let sanctuaryAdjacentTraps = 0;
    let encounterAdjacentTraps = 0;
    let grazingCornerTraps = 0;
    let sideLaneGrazerTraps = 0;
    let disconnectedTraps = 0;
    let proceduralFloors = 0;
    let proceduralFloorsWithTraps = 0;
    let missedEligibleCompactFloors = 0;

    for (const useFloorProfile of [false, true]) {
      for (let fIdx = 0; fIdx < rngFactories.length; fIdx++) {
        const makeRng = rngFactories[fIdx]!;
        const isProcedural = fIdx >= 2;
        for (const floorIndex of [1, 2, 3, 4, 5]) {
          const floor = generateDungeonFloor(makeRng(), {
            width: 18,
            height: 14,
            floorIndex,
            useFloorProfile,
            includeSanctuary: true,
            includeVault: true,
            includeTraps: true,
          });
          const res = validateDungeonFloor(
            floor,
            useFloorProfile ? { requireBossHall: true } : undefined,
          );
          expect(res.ok).toBe(true);

          const protectedRooms = floor.rooms.filter(
            (room) =>
              room.kind === 'spawn' ||
              room.kind === 'stairs' ||
              room.kind === 'shrine' ||
              room.kind === 'vault' ||
              floor.shrines.some((s) => pointInRoom(s.pos, room)) ||
              (floor.vaults ?? []).some((v) => pointInRoom(v.pos, room)) ||
              (floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, room)),
          );

          if (isProcedural) {
            proceduralFloors++;
            if ((floor.traps?.length ?? 0) > 0) {
              proceduralFloorsWithTraps++;
            } else {
              // Independent oracle: verify 0 mathematically eligible compact floors were skipped.
              const occupied = new Uint8Array(floor.width * floor.height);
              occupied[floor.playerPos.y * floor.width + floor.playerPos.x] = 1;
              occupied[floor.stairsPos.y * floor.width + floor.stairsPos.x] = 1;
              for (const s of floor.shrines) occupied[s.pos.y * floor.width + s.pos.x] = 1;
              for (const s of floor.sanctuaries ?? []) occupied[s.pos.y * floor.width + s.pos.x] = 1;
              for (const v of floor.vaults ?? []) occupied[v.pos.y * floor.width + v.pos.x] = 1;
              for (const e of floor.encounters) occupied[e.pos.y * floor.width + e.pos.x] = 1;

              let hasEligibleTile = false;
              for (let y = 1; y < floor.height - 1 && !hasEligibleTile; y++) {
                for (let x = 1; x < floor.width - 1 && !hasEligibleTile; x++) {
                  const idx = y * floor.width + x;
                  if (floor.tiles[idx] !== 'corridor' || occupied[idx] !== 0) continue;
                  const p: Point = { x, y };
                  if (protectedRooms.some((r) => isCardinallyAdjacentToRoom(p, r))) continue;
                  if ((floor.sanctuaries ?? []).some((s) => manhattan(p, s.pos) < 2)) continue;
                  if (
                    floor.encounters.some(
                      (enc) => !enc.resolved && manhattan(p, enc.pos) < 2,
                    )
                  ) {
                    continue;
                  }
                  const span = computeIndependentTrapDetourSpan(floor, p);
                  if (span.maxDist < 4 || (span.maxDist <= 4 && span.minDist <= 2)) continue;
                  const pathFromSpawn = findPath(floor, floor.playerPos, p);
                  if (pathFromSpawn !== null && pathFromSpawn.length - 1 >= 3) {
                    // Audit 6b89 #1: on profiled floors, Step 10 intentionally rejects
                    // corridor tiles that sever the last alerted sentinel of a Vault
                    // with 0 in-room sentinels (beyond alertRadius + 4 walk steps).
                    let breaksSoleVaultSentinel = false;
                    if (useFloorProfile && (floor.vaults?.length ?? 0) > 0) {
                      const blockedFloor: DungeonFloor = {
                        ...floor,
                        tiles: floor.tiles.map((t, ti) => (ti === idx ? 'wall' : t)),
                      };
                      for (const v of floor.vaults ?? []) {
                        const vr = floor.rooms.find((r) => pointInRoom(v.pos, r));
                        const alert = alertEncountersNear(floor, v.pos, v.alertRadius);
                        const sentinels = alert.alertedIds
                          .map((id) => floor.encounters.find((e) => e.id === id))
                          .filter(
                            (e): e is EncounterNode =>
                              e !== undefined && !e.resolved && e.tier !== 'boss',
                          );
                        if (sentinels.length === 0) continue;
                        const inRoomCount =
                          vr !== undefined
                            ? sentinels.filter((e) => pointInRoom(e.pos, vr)).length
                            : 0;
                        if (inRoomCount > 0) continue;
                        const maxWalk = v.alertRadius + 4;
                        const remainingReachable = sentinels.filter((e) => {
                          const pTrap = findPath(blockedFloor, e.pos, v.pos);
                          return pTrap !== null && pTrap.length - 1 <= maxWalk;
                        }).length;
                        if (remainingReachable === 0) {
                          breaksSoleVaultSentinel = true;
                          break;
                        }
                      }
                    }
                    if (!breaksSoleVaultSentinel) {
                      hasEligibleTile = true;
                    }
                  }
                }
              }
              if (hasEligibleTile) {
                missedEligibleCompactFloors++;
              }
            }
          }

          for (const trap of floor.traps ?? []) {
            if (protectedRooms.some((r) => isCardinallyAdjacentToRoom(trap.pos, r))) {
              protectedDoorwayTraps++;
            }
            if ((floor.sanctuaries ?? []).some((s) => manhattan(trap.pos, s.pos) < 2)) {
              sanctuaryAdjacentTraps++;
            }
            if (
              floor.encounters.some(
                (enc) => !enc.resolved && manhattan(trap.pos, enc.pos) === 1,
              )
            ) {
              encounterAdjacentTraps++;
            }
            const detourSpan = computeIndependentTrapDetourSpan(floor, trap.pos);
            if (detourSpan.maxDist < 0) {
              disconnectedTraps++;
            } else if (detourSpan.maxDist <= 2) {
              grazingCornerTraps++;
            } else if (detourSpan.maxDist <= 4 && detourSpan.minDist <= 2) {
              sideLaneGrazerTraps++;
            }
          }
        }
      }
    }

    expect(protectedDoorwayTraps).toBe(0);
    expect(sanctuaryAdjacentTraps).toBe(0);
    expect(encounterAdjacentTraps).toBe(0);
    expect(disconnectedTraps).toBe(0);
    expect(grazingCornerTraps).toBe(0);
    expect(sideLaneGrazerTraps).toBe(0);
    expect(missedEligibleCompactFloors).toBe(0);
    // With Relic Shrine rooms now also protected on 5-room compact 18x14 maps
    // (550a4c11 Defect #5b), 99/430 floors have zero non-protected corridor tiles,
    // 4/430 have only articulation/grazing tiles, and 17/430 have only occupied or
    // encounter-adjacent ones (exact mathematical ceiling 310/430 = 72.09%);
    // generator achieves 310/310 (100.0% of mathematically eligible compact floors).
    expect(proceduralFloorsWithTraps / proceduralFloors).toBeGreaterThan(0.71);
  });

  it('delivers genuine per-seed TrapKind variety & thematic floor dominance on EVERY floor 1..5 while remaining 100% deterministic and zero-RNG-drift', () => {
    for (const useFloorProfile of [false, true]) {
      for (const floorIndex of [1, 2, 3, 4, 5] as const) {
        const firstTrapKinds = new Set<TrapKind>();
        const secondTrapKinds = new Set<TrapKind>();
        const trapTuples = new Set<string>();
        let multiTrapFloors = 0;
        let multiKindFloors = 0;
        const counts: Record<TrapKind, number> = {
          spike_plate: 0,
          ember_vent: 0,
          corrode_snare: 0,
        };

        for (let i = 0; i < 100; i++) {
          const seed = (i + 1) * 4817 + floorIndex * 997 + (useFloorProfile ? 50000 : 0);
          const rngWith = createTestRng(seed);
          const rngWithout = createTestRng(seed);

          const floor = generateDungeonFloor(rngWith, {
            floorIndex,
            useFloorProfile,
            includeSanctuary: true,
            includeVault: true,
            includeTraps: true,
          });
          const withoutTraps = generateDungeonFloor(rngWithout, {
            floorIndex,
            useFloorProfile,
            includeSanctuary: true,
            includeVault: true,
          });

          // Zero RNG drift and bit-identical non-trap floor state
          expect(rngWith.nextInt(0, 1_000_000)).toBe(rngWithout.nextInt(0, 1_000_000));
          const { traps, ...rest } = floor;
          expect(JSON.stringify(rest)).toBe(JSON.stringify(withoutTraps));

          // 100% determinism on spot-checked seeds
          if (i < 10) {
            const rerun = generateDungeonFloor(createTestRng(seed), {
              floorIndex,
              useFloorProfile,
              includeSanctuary: true,
              includeVault: true,
              includeTraps: true,
            });
            expect(rerun.traps).toEqual(traps);
          }

          if (traps !== undefined && traps.length > 0) {
            firstTrapKinds.add(traps[0]!.kind);
            if (traps.length >= 2) {
              secondTrapKinds.add(traps[1]!.kind);
              multiTrapFloors++;
              if (new Set(traps.map((t) => t.kind)).size >= 2) {
                multiKindFloors++;
              }
            }
            trapTuples.add(traps.map((t) => t.kind).join(','));
            for (const trap of traps) {
              expect(VALID_TRAP_KINDS.has(trap.kind)).toBe(true);
              counts[trap.kind]++;
            }
          }
        }

        // Genuine per-seed variety on EVERY floor (including 1F!)
        expect(firstTrapKinds.size).toBeGreaterThanOrEqual(2);
        expect(secondTrapKinds.size).toBeGreaterThanOrEqual(2);
        expect(trapTuples.size).toBeGreaterThanOrEqual(3);
        expect(multiTrapFloors).toBeGreaterThanOrEqual(50);
        expect(multiKindFloors / multiTrapFloors).toBeGreaterThanOrEqual(0.35);

        // Floor thematic identity
        if (floorIndex === 1) {
          expect(counts.spike_plate).toBeGreaterThan(counts.ember_vent);
          expect(counts.spike_plate).toBeGreaterThan(counts.corrode_snare);
        } else if (floorIndex === 2) {
          expect(counts.spike_plate).toBeGreaterThan(counts.ember_vent);
          expect(counts.corrode_snare).toBeGreaterThan(counts.ember_vent);
        } else if (floorIndex === 3) {
          expect(counts.ember_vent).toBeGreaterThan(counts.spike_plate);
          expect(counts.ember_vent).toBeGreaterThan(counts.corrode_snare);
        } else if (floorIndex === 4) {
          expect(counts.corrode_snare).toBeGreaterThan(counts.spike_plate);
          expect(counts.corrode_snare).toBeGreaterThan(counts.ember_vent);
        } else {
          expect(counts.ember_vent).toBeGreaterThan(counts.spike_plate);
          expect(counts.corrode_snare).toBeGreaterThan(counts.spike_plate);
        }
      }
    }
  });

  it('enforces all shortcut, doorway, and encounter-spacing invariants with includeTraps alone, on asymmetric wide/tall maps (44x18, 24x28, 60x18), and on max-size 120x80 floors', () => {
    const cases: readonly (readonly [string, DungeonConfig | undefined])[] = [
      ['default_solo', undefined],
      ['wide_44x18', { width: 44, height: 18 }],
      ['tall_24x28', { width: 24, height: 28 }],
      ['wide_60x18', { width: 60, height: 18 }],
      ['max_120x80', { width: 120, height: 80 }],
    ];
    for (const [label, dims] of cases) {
      const count = label === 'max_120x80' ? 10 : 40;
      const isAsymmetricLarge =
        label.startsWith('wide_') || label.startsWith('tall_');
      let floorsWithTraps = 0;
      let multiTrapFloors = 0;

      for (let i = 0; i < count; i++) {
        const useFloorProfile = isAsymmetricLarge ? false : i % 2 === 1;
        const floorIndex = (i % 5) + 1;
        const floor = generateDungeonFloor(createTestRng((i + 1) * 9973 + 7), {
          ...(dims ?? {}),
          floorIndex,
          useFloorProfile,
          includeSanctuary: label !== 'default_solo',
          includeVault: label !== 'default_solo',
          includeTraps: true,
        });
        const res = validateDungeonFloor(
          floor,
          useFloorProfile ? { requireBossHall: true } : undefined,
        );
        expect(res.ok).toBe(true);
        const protectedRooms = floor.rooms.filter(
          (room) =>
            room.kind === 'spawn' ||
            room.kind === 'stairs' ||
            room.kind === 'shrine' ||
            room.kind === 'vault' ||
            floor.shrines.some((s) => pointInRoom(s.pos, room)) ||
            (floor.vaults ?? []).some((v) => pointInRoom(v.pos, room)) ||
            (floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, room)),
        );
        const traps = floor.traps ?? [];
        if (traps.length > 0) {
          floorsWithTraps++;
        }
        if (traps.length >= 2) {
          multiTrapFloors++;
        }
        for (const trap of traps) {
          expect(
            protectedRooms.some((r) => isCardinallyAdjacentToRoom(trap.pos, r)),
          ).toBe(false);
          expect(
            (floor.sanctuaries ?? []).some((s) => manhattan(trap.pos, s.pos) < 2),
          ).toBe(false);
          expect(
            floor.encounters.some(
              (enc) => !enc.resolved && manhattan(trap.pos, enc.pos) === 1,
            ),
          ).toBe(false);
          const detourSpan = computeIndependentTrapDetourSpan(floor, trap.pos);
          expect(detourSpan.maxDist).toBeGreaterThanOrEqual(4);
          expect(detourSpan.maxDist <= 4 && detourSpan.minDist <= 2).toBe(false);
          // Asymmetric large maps must NOT be misclassified as compact (|| vs &&):
          // when Pass 1 places >= 1 trap, Pass 2 must not run to stuff extra traps at BFS spawnDist <= 4;
          // and even if Pass 1 places 0 traps, Pass 2 caps emergency fallback at 1 trap.
          if (isAsymmetricLarge && traps.length >= 2) {
            const walkPath = findPath(floor, floor.playerPos, trap.pos);
            expect(walkPath).not.toBeNull();
            expect((walkPath?.length ?? 0) - 1).toBeGreaterThanOrEqual(5);
          }
        }
      }

      // Non-vacuous coverage guarantees so empty-trap regressions cannot pass silently.
      expect(floorsWithTraps, `${label} floorsWithTraps`).toBeGreaterThanOrEqual(
        Math.ceil(count * 0.8),
      );
      if (isAsymmetricLarge) {
        expect(multiTrapFloors, `${label} multiTrapFloors`).toBeGreaterThan(0);
      }
    }
  });
});

describe('[R33-3] hidden trap visibility, mutual exclusion, defensive guards & validator parity', () => {
  function makeTwoCorridorTrapFloor(
    traps: readonly TrapNode[],
    playerPos: Point = { x: 3, y: 1 },
  ): DungeonFloor {
    return makeSyntheticFloor(
      [
        '###########',
        '#...,,,...#',
        '#...###.>.#',
        '#...,,,...#',
        '###########',
      ],
      playerPos,
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        traps,
      },
    );
  }

  it('reveals hidden traps (visible: true) when triggered via markTrapTriggered or disarmed via markTrapDisarmed without mutating frozen inputs or sibling traps, and passes validation', () => {
    const base = makeTwoCorridorTrapFloor([
      makeTrap({ id: 'trap_hidden_a', pos: { x: 4, y: 1 }, kind: 'spike_plate', visible: false }),
      makeTrap({ id: 'trap_hidden_b', pos: { x: 6, y: 1 }, kind: 'ember_vent', visible: false }),
    ]);
    const frozenBase = deepFreeze(base);
    expect(validateDungeonFloor(frozenBase).ok).toBe(true);

    // Step player onto hidden trap_hidden_a
    const stepped = movePlayer(frozenBase, 'right');
    expect(stepped.moved).toBe(true);
    expect(stepped.outcome).toBe('trap');
    expect(stepped.trapId).toBe('trap_hidden_a');
    expect(stepped.floor.playerPos).toEqual({ x: 4, y: 1 });

    // markTrapTriggered flips BOTH triggered: true AND visible: true without mutating input or sibling
    const frozenStepped = deepFreeze(stepped.floor);
    const afterTrigger = markTrapTriggered(frozenStepped, 'trap_hidden_a');
    expect(afterTrigger).not.toBe(frozenStepped);
    expect(afterTrigger.traps?.[0]).toEqual({
      id: 'trap_hidden_a',
      pos: { x: 4, y: 1 },
      kind: 'spike_plate',
      triggered: true,
      disarmed: false,
      visible: true,
    });
    expect(afterTrigger.traps?.[1]).toBe(frozenStepped.traps?.[1]);
    expect(afterTrigger.traps?.[1]?.visible).toBe(false);
    expect(afterTrigger.traps?.[1]?.triggered).toBe(false);
    expect(frozenStepped.traps?.[0]?.triggered).toBe(false);
    expect(frozenStepped.traps?.[0]?.visible).toBe(false);

    const triggeredVal = validateDungeonFloor(afterTrigger, {
      allowPlayerOutsideSpawn: true,
    });
    expect(triggeredVal.errors).toEqual([]);
    expect(triggeredVal.ok).toBe(true);

    // markTrapDisarmed flips BOTH disarmed: true AND visible: true without mutating input or sibling
    const frozenAfterTrigger = deepFreeze(afterTrigger);
    const afterDisarm = markTrapDisarmed(frozenAfterTrigger, 'trap_hidden_b');
    expect(afterDisarm).not.toBe(frozenAfterTrigger);
    expect(afterDisarm.traps?.[1]).toEqual({
      id: 'trap_hidden_b',
      pos: { x: 6, y: 1 },
      kind: 'ember_vent',
      triggered: false,
      disarmed: true,
      visible: true,
    });
    expect(afterDisarm.traps?.[0]).toBe(frozenAfterTrigger.traps?.[0]);
    expect(frozenAfterTrigger.traps?.[1]?.disarmed).toBe(false);
    expect(frozenAfterTrigger.traps?.[1]?.visible).toBe(false);

    const disarmedVal = validateDungeonFloor(afterDisarm, {
      allowPlayerOutsideSpawn: true,
    });
    expect(disarmedVal.errors).toEqual([]);
    expect(disarmedVal.ok).toBe(true);
  });

  it('enforces mutual exclusion between triggered and disarmed as reference-identical no-ops', () => {
    const base = deepFreeze(
      makeTwoCorridorTrapFloor([
        makeTrap({ id: 'trap_active', pos: { x: 4, y: 1 }, visible: false }),
      ]),
    );

    // Triggering then attempting to disarm must return the exact same floor reference
    const triggered = deepFreeze(markTrapTriggered(base, 'trap_active'));
    expect(triggered.traps?.[0]?.triggered).toBe(true);
    expect(triggered.traps?.[0]?.disarmed).toBe(false);
    expect(triggered.traps?.[0]?.visible).toBe(true);
    expect(markTrapDisarmed(triggered, 'trap_active')).toBe(triggered);

    // Disarming then attempting to trigger must return the exact same floor reference
    const disarmed = deepFreeze(markTrapDisarmed(base, 'trap_active'));
    expect(disarmed.traps?.[0]?.triggered).toBe(false);
    expect(disarmed.traps?.[0]?.disarmed).toBe(true);
    expect(disarmed.traps?.[0]?.visible).toBe(true);
    expect(markTrapTriggered(disarmed, 'trap_active')).toBe(disarmed);

    // Hidden legacy/corrupted states also respect mutual exclusion
    const mixedStates = deepFreeze(
      makeTwoCorridorTrapFloor([
        makeTrap({ id: 't_trig_hidden', pos: { x: 4, y: 1 }, triggered: true, disarmed: false, visible: false }),
        makeTrap({ id: 't_dis_hidden', pos: { x: 5, y: 1 }, triggered: false, disarmed: true, visible: false }),
        makeTrap({ id: 't_both', pos: { x: 6, y: 1 }, triggered: true, disarmed: true, visible: false }),
      ]),
    );
    expect(markTrapDisarmed(mixedStates, 't_trig_hidden')).toBe(mixedStates);
    expect(markTrapTriggered(mixedStates, 't_dis_hidden')).toBe(mixedStates);
    expect(markTrapTriggered(mixedStates, 't_both')).toBe(mixedStates);
    expect(markTrapDisarmed(mixedStates, 't_both')).toBe(mixedStates);
  });

  it('heals corrupted/legacy hidden triggered or disarmed traps to visible: true and becomes strictly idempotent afterwards', () => {
    const legacyTrigFloor = deepFreeze(
      makeTwoCorridorTrapFloor([
        makeTrap({ id: 'trap_legacy_trig', pos: { x: 4, y: 1 }, triggered: true, disarmed: false, visible: false }),
        makeTrap({ id: 'trap_sibling', pos: { x: 6, y: 1 }, triggered: false, disarmed: false, visible: false }),
      ]),
    );
    expect(validateDungeonFloor(legacyTrigFloor).ok).toBe(false);

    const healedTrig = markTrapTriggered(legacyTrigFloor, 'trap_legacy_trig');
    expect(healedTrig).not.toBe(legacyTrigFloor);
    expect(healedTrig.traps?.[0]).toEqual({
      id: 'trap_legacy_trig',
      pos: { x: 4, y: 1 },
      kind: 'spike_plate',
      triggered: true,
      disarmed: false,
      visible: true,
    });
    expect(healedTrig.traps?.[1]).toBe(legacyTrigFloor.traps?.[1]);
    expect(validateDungeonFloor(healedTrig).ok).toBe(true);

    const healedTrigFrozen = deepFreeze(healedTrig);
    expect(markTrapTriggered(healedTrigFrozen, 'trap_legacy_trig')).toBe(healedTrigFrozen);

    const legacyDisFloor = deepFreeze(
      makeTwoCorridorTrapFloor([
        makeTrap({ id: 'trap_legacy_dis', pos: { x: 4, y: 1 }, triggered: false, disarmed: true, visible: false }),
        makeTrap({ id: 'trap_sibling', pos: { x: 6, y: 1 }, triggered: false, disarmed: false, visible: false }),
      ]),
    );
    expect(validateDungeonFloor(legacyDisFloor).ok).toBe(false);

    const healedDis = markTrapDisarmed(legacyDisFloor, 'trap_legacy_dis');
    expect(healedDis).not.toBe(legacyDisFloor);
    expect(healedDis.traps?.[0]).toEqual({
      id: 'trap_legacy_dis',
      pos: { x: 4, y: 1 },
      kind: 'spike_plate',
      triggered: false,
      disarmed: true,
      visible: true,
    });
    expect(healedDis.traps?.[1]).toBe(legacyDisFloor.traps?.[1]);
    expect(validateDungeonFloor(healedDis).ok).toBe(true);

    const healedDisFrozen = deepFreeze(healedDis);
    expect(markTrapDisarmed(healedDisFrozen, 'trap_legacy_dis')).toBe(healedDisFrozen);
  });

  it('safely handles malformed inputs (non-array floor.traps, sparse/null/non-object entries, non-string trapId) without throwing', () => {
    const base = makeTwoCorridorTrapFloor([
      makeTrap({ id: 'trap_0', pos: { x: 4, y: 1 }, visible: false }),
    ]);

    // 1. Non-array floor.traps
    for (const badTraps of [undefined, null, {}, 'traps', 42]) {
      const malformed: DungeonFloor = deepFreeze({
        ...base,
        traps: badTraps as unknown as readonly TrapNode[],
      });
      expect(markTrapTriggered(malformed, 'trap_0')).toBe(malformed);
      expect(markTrapDisarmed(malformed, 'trap_0')).toBe(malformed);
    }

    // 2. Non-string trapId (even when a corrupted trap entry has non-string id)
    const floorWithBadIdTrap: DungeonFloor = deepFreeze({
      ...base,
      traps: [
        { ...makeTrap({ id: 'trap_0', pos: { x: 4, y: 1 } }), id: undefined as unknown as string },
        makeTrap({ id: 'trap_real', pos: { x: 6, y: 1 }, visible: false }),
      ],
    });
    for (const badId of [undefined, null, 123, {}, []]) {
      expect(markTrapTriggered(floorWithBadIdTrap, badId as unknown as string)).toBe(
        floorWithBadIdTrap,
      );
      expect(markTrapDisarmed(floorWithBadIdTrap, badId as unknown as string)).toBe(
        floorWithBadIdTrap,
      );
    }

    // 3. Sparse / null / undefined / primitive / array entries in floor.traps
    const sparseTraps = new Array<TrapNode>(7);
    // Index 0 left as a sparse hole
    sparseTraps[1] = null as unknown as TrapNode;
    sparseTraps[2] = undefined as unknown as TrapNode;
    sparseTraps[3] = 42 as unknown as TrapNode;
    sparseTraps[4] = 'bad_entry' as unknown as TrapNode;
    sparseTraps[5] = [] as unknown as TrapNode;
    sparseTraps[6] = makeTrap({ id: 'trap_sparse_valid', pos: { x: 4, y: 1 }, visible: false });

    const sparseFloor: DungeonFloor = deepFreeze({
      ...base,
      traps: sparseTraps,
    });
    expect(markTrapTriggered(sparseFloor, 'trap_missing')).toBe(sparseFloor);
    expect(markTrapDisarmed(sparseFloor, 'trap_missing')).toBe(sparseFloor);

    const sparseTriggered = markTrapTriggered(sparseFloor, 'trap_sparse_valid');
    expect(sparseTriggered).not.toBe(sparseFloor);
    expect(sparseTriggered.traps?.[6]).toEqual({
      id: 'trap_sparse_valid',
      pos: { x: 4, y: 1 },
      kind: 'spike_plate',
      triggered: true,
      disarmed: false,
      visible: true,
    });

    const sparseDisarmed = markTrapDisarmed(sparseFloor, 'trap_sparse_valid');
    expect(sparseDisarmed).not.toBe(sparseFloor);
    expect(sparseDisarmed.traps?.[6]).toEqual({
      id: 'trap_sparse_valid',
      pos: { x: 4, y: 1 },
      kind: 'spike_plate',
      triggered: false,
      disarmed: true,
      visible: true,
    });

    // 4. Non-object floor fails closed without throwing
    expect(markTrapTriggered(null as unknown as DungeonFloor, 'trap_0')).toBeNull();
    expect(markTrapDisarmed(undefined as unknown as DungeonFloor, 'trap_0')).toBeUndefined();
    const arrayFloor = [] as unknown as DungeonFloor;
    expect(markTrapTriggered(arrayFloor, 'trap_0')).toBe(arrayFloor);
    expect(markTrapDisarmed(arrayFloor, 'trap_0')).toBe(arrayFloor);
    for (const primitiveFloor of [42, 'floor', true]) {
      expect(
        markTrapTriggered(primitiveFloor as unknown as DungeonFloor, 'trap_0'),
      ).toBe(primitiveFloor);
      expect(
        markTrapDisarmed(primitiveFloor as unknown as DungeonFloor, 'trap_0'),
      ).toBe(primitiveFloor);
    }

    // 5. All-sparse floor.traps safely returns floor
    const allSparseFloor: DungeonFloor = deepFreeze({
      ...base,
      traps: new Array<TrapNode>(3),
    });
    expect(markTrapTriggered(allSparseFloor, 'trap_0')).toBe(allSparseFloor);
    expect(markTrapDisarmed(allSparseFloor, 'trap_0')).toBe(allSparseFloor);

    // 6. Corrupted non-boolean triggered/disarmed flags fail closed (never produce
    //    truthy triggered && disarmed or silently coerce non-boolean status flags)
    for (const badFlag of ['yes', 1, 0, undefined, null, {}]) {
      const badDisarmedFloor: DungeonFloor = deepFreeze(
        makeTwoCorridorTrapFloor([
          {
            ...makeTrap({ id: 'trap_bad_dis', pos: { x: 4, y: 1 }, visible: false }),
            disarmed: badFlag as unknown as boolean,
          },
        ]),
      );
      expect(
        markTrapTriggered(badDisarmedFloor, 'trap_bad_dis'),
        `markTrapTriggered should fail closed when disarmed=${String(badFlag)}`,
      ).toBe(badDisarmedFloor);
      expect(
        markTrapDisarmed(badDisarmedFloor, 'trap_bad_dis'),
        `markTrapDisarmed should fail closed when disarmed=${String(badFlag)}`,
      ).toBe(badDisarmedFloor);

      const badTriggeredFloor: DungeonFloor = deepFreeze(
        makeTwoCorridorTrapFloor([
          {
            ...makeTrap({ id: 'trap_bad_trig', pos: { x: 4, y: 1 }, visible: false }),
            triggered: badFlag as unknown as boolean,
          },
        ]),
      );
      expect(
        markTrapDisarmed(badTriggeredFloor, 'trap_bad_trig'),
        `markTrapDisarmed should fail closed when triggered=${String(badFlag)}`,
      ).toBe(badTriggeredFloor);
      expect(
        markTrapTriggered(badTriggeredFloor, 'trap_bad_trig'),
        `markTrapTriggered should fail closed when triggered=${String(badFlag)}`,
      ).toBe(badTriggeredFloor);
    }

    // 7. Legacy trap missing visible (undefined) with valid boolean triggered/disarmed still heals cleanly
    const legacyMissingVisTrig: DungeonFloor = deepFreeze(
      makeTwoCorridorTrapFloor([
        {
          ...makeTrap({ id: 'trap_undef_vis_trig', pos: { x: 4, y: 1 }, triggered: true, disarmed: false }),
          visible: undefined as unknown as boolean,
        },
      ]),
    );
    const healedUndefVisTrig = markTrapTriggered(legacyMissingVisTrig, 'trap_undef_vis_trig');
    expect(healedUndefVisTrig).not.toBe(legacyMissingVisTrig);
    expect(healedUndefVisTrig.traps?.[0]?.visible).toBe(true);
    expect(validateDungeonFloor(healedUndefVisTrig).ok).toBe(true);
    expect(markTrapTriggered(deepFreeze(healedUndefVisTrig), 'trap_undef_vis_trig')).toBe(
      healedUndefVisTrig,
    );

    const legacyMissingVisDis: DungeonFloor = deepFreeze(
      makeTwoCorridorTrapFloor([
        {
          ...makeTrap({ id: 'trap_undef_vis_dis', pos: { x: 4, y: 1 }, triggered: false, disarmed: true }),
          visible: undefined as unknown as boolean,
        },
      ]),
    );
    const healedUndefVisDis = markTrapDisarmed(legacyMissingVisDis, 'trap_undef_vis_dis');
    expect(healedUndefVisDis).not.toBe(legacyMissingVisDis);
    expect(healedUndefVisDis.traps?.[0]?.visible).toBe(true);
    expect(validateDungeonFloor(healedUndefVisDis).ok).toBe(true);
    expect(markTrapDisarmed(deepFreeze(healedUndefVisDis), 'trap_undef_vis_dis')).toBe(
      healedUndefVisDis,
    );
  });

  it('validateDungeonFloor rejects triggered && disarmed and (triggered || disarmed) && !visible in both fresh and mid-run modes while accepting all valid trap states', () => {
    const validStates: ReadonlyArray<{
      readonly label: string;
      readonly triggered: boolean;
      readonly disarmed: boolean;
      readonly visible: boolean;
    }> = [
      { label: 'active visible', triggered: false, disarmed: false, visible: true },
      { label: 'active hidden', triggered: false, disarmed: false, visible: false },
      { label: 'triggered visible', triggered: true, disarmed: false, visible: true },
      { label: 'disarmed visible', triggered: false, disarmed: true, visible: true },
    ];

    for (const s of validStates) {
      const freshFloor = deepFreeze(
        makeTwoCorridorTrapFloor([
          makeTrap({
            id: 'trap_valid',
            pos: { x: 4, y: 1 },
            triggered: s.triggered,
            disarmed: s.disarmed,
            visible: s.visible,
          }),
        ]),
      );
      const midRunFloor = deepFreeze(
        makeTwoCorridorTrapFloor(
          [
            makeTrap({
              id: 'trap_valid',
              pos: { x: 4, y: 1 },
              triggered: s.triggered,
              disarmed: s.disarmed,
              visible: s.visible,
            }),
          ],
          { x: 4, y: 1 },
        ),
      );
      expect(validateDungeonFloor(freshFloor).errors, `fresh ${s.label}`).toEqual([]);
      expect(
        validateDungeonFloor(midRunFloor, { allowPlayerOutsideSpawn: true }).errors,
        `mid-run ${s.label}`,
      ).toEqual([]);
    }

    const invalidCases: ReadonlyArray<{
      readonly label: string;
      readonly triggered: boolean;
      readonly disarmed: boolean;
      readonly visible: boolean;
      readonly expectedSubstrings: readonly string[];
    }> = [
      {
        label: 'triggered && disarmed && visible',
        triggered: true,
        disarmed: true,
        visible: true,
        expectedSubstrings: ['cannot be both triggered and disarmed'],
      },
      {
        label: 'triggered && !disarmed && !visible',
        triggered: true,
        disarmed: false,
        visible: false,
        expectedSubstrings: ['must be visible once triggered or disarmed'],
      },
      {
        label: '!triggered && disarmed && !visible',
        triggered: false,
        disarmed: true,
        visible: false,
        expectedSubstrings: ['must be visible once triggered or disarmed'],
      },
      {
        label: 'triggered && disarmed && !visible',
        triggered: true,
        disarmed: true,
        visible: false,
        expectedSubstrings: [
          'cannot be both triggered and disarmed',
          'must be visible once triggered or disarmed',
        ],
      },
    ];

    for (const c of invalidCases) {
      const freshFloor = deepFreeze(
        makeTwoCorridorTrapFloor([
          makeTrap({
            id: 'trap_bad_state',
            pos: { x: 4, y: 1 },
            triggered: c.triggered,
            disarmed: c.disarmed,
            visible: c.visible,
          }),
        ]),
      );
      const midRunFloor = deepFreeze(
        makeTwoCorridorTrapFloor(
          [
            makeTrap({
              id: 'trap_bad_state',
              pos: { x: 4, y: 1 },
              triggered: c.triggered,
              disarmed: c.disarmed,
              visible: c.visible,
            }),
          ],
          { x: 4, y: 1 },
        ),
      );

      for (const [mode, res] of [
        ['fresh', validateDungeonFloor(freshFloor)],
        ['mid-run', validateDungeonFloor(midRunFloor, { allowPlayerOutsideSpawn: true })],
        [
          'allowTrapOnCriticalPath',
          validateDungeonFloor(midRunFloor, {
            allowPlayerOutsideSpawn: true,
            allowTrapOnCriticalPath: true,
          }),
        ],
      ] as const) {
        expect(res.ok, `${mode} ${c.label} should fail`).toBe(false);
        for (const substr of c.expectedSubstrings) {
          expect(
            res.errors.some((e) => e.includes('"trap_bad_state"') && e.includes(substr)),
            `${mode} ${c.label} errors missing "${substr}": ${res.errors.join(' | ')}`,
          ).toBe(true);
        }
      }
    }

    // Non-boolean flags must not trigger spurious state-consistency errors
    const nonBoolDisarmed = validateDungeonFloor(
      deepFreeze(
        makeTwoCorridorTrapFloor([
          {
            ...makeTrap({ id: 'trap_nonbool_dis', pos: { x: 4, y: 1 }, triggered: true, visible: true }),
            disarmed: 'bogus' as unknown as boolean,
          },
        ]),
      ),
    );
    expect(nonBoolDisarmed.ok).toBe(false);
    expect(nonBoolDisarmed.errors.some((e) => e.includes('non-boolean disarmed'))).toBe(true);
    expect(
      nonBoolDisarmed.errors.some((e) => e.includes('cannot be both triggered and disarmed')),
    ).toBe(false);

    const nonBoolTriggered = validateDungeonFloor(
      deepFreeze(
        makeTwoCorridorTrapFloor([
          {
            ...makeTrap({ id: 'trap_nonbool_trig', pos: { x: 4, y: 1 }, disarmed: true, visible: true }),
            triggered: 'bogus' as unknown as boolean,
          },
        ]),
      ),
    );
    expect(nonBoolTriggered.ok).toBe(false);
    expect(nonBoolTriggered.errors.some((e) => e.includes('non-boolean triggered'))).toBe(true);
    expect(
      nonBoolTriggered.errors.some((e) => e.includes('cannot be both triggered and disarmed')),
    ).toBe(false);

    for (const badVis of [0, null, undefined, '']) {
      const nonBoolVisible = validateDungeonFloor(
        deepFreeze(
          makeTwoCorridorTrapFloor([
            {
              ...makeTrap({ id: 'trap_nonbool_vis', pos: { x: 4, y: 1 }, triggered: true, disarmed: false }),
              visible: badVis as unknown as boolean,
            },
          ]),
        ),
      );
      expect(nonBoolVisible.ok).toBe(false);
      expect(nonBoolVisible.errors.some((e) => e.includes('non-boolean visible'))).toBe(true);
      expect(
        nonBoolVisible.errors.some((e) => e.includes('must be visible once triggered or disarmed')),
      ).toBe(false);
    }
  });

  it('maintains exact storage.ts isValidTrapNode key & state parity on hidden procedural traps across floors 1..5', () => {
    const validTrapNodeKeys = new Set(['id', 'pos', 'kind', 'triggered', 'disarmed', 'visible']);
    const matchesStorageTrapState = (trap: TrapNode): boolean => {
      const keys = Object.keys(trap);
      if (keys.length !== validTrapNodeKeys.size || !keys.every((k) => validTrapNodeKeys.has(k))) {
        return false;
      }
      if (
        typeof trap.triggered !== 'boolean' ||
        typeof trap.disarmed !== 'boolean' ||
        typeof trap.visible !== 'boolean'
      ) {
        return false;
      }
      if (trap.triggered && trap.disarmed) {
        return false;
      }
      if ((trap.triggered || trap.disarmed) && !trap.visible) {
        return false;
      }
      return true;
    };

    for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
      let generated: DungeonFloor | undefined;
      for (let seed = 700 + floorIndex * 31; seed < 760 + floorIndex * 31; seed++) {
        const cand = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile: true,
          includeTraps: true,
        });
        if ((cand.traps?.length ?? 0) > 0) {
          generated = cand;
          break;
        }
      }
      expect(generated, `floor ${floorIndex} should produce at least one trap`).toBeDefined();
      if (generated === undefined || generated.traps === undefined) {
        continue;
      }
      const targetTrap = generated.traps[0];
      expect(targetTrap).toBeDefined();
      if (targetTrap === undefined) {
        continue;
      }

      // Hide trap 0 (simulating a hidden/unrevealed corridor trap)
      const hiddenFloor: DungeonFloor = deepFreeze({
        ...generated,
        traps: generated.traps.map((t, i) => (i === 0 ? { ...t, visible: false } : t)),
      });
      expect(validateDungeonFloor(hiddenFloor).ok).toBe(true);

      const triggeredFloor = markTrapTriggered(hiddenFloor, targetTrap.id);
      const triggeredTrap = triggeredFloor.traps?.[0];
      expect(triggeredTrap).toBeDefined();
      if (triggeredTrap !== undefined) {
        expect(triggeredTrap.triggered).toBe(true);
        expect(triggeredTrap.disarmed).toBe(false);
        expect(triggeredTrap.visible).toBe(true);
        expect(matchesStorageTrapState(triggeredTrap)).toBe(true);
      }
      expect(validateDungeonFloor(triggeredFloor).errors).toEqual([]);
      expect(markTrapDisarmed(deepFreeze(triggeredFloor), targetTrap.id)).toBe(triggeredFloor);

      const disarmedFloor = markTrapDisarmed(hiddenFloor, targetTrap.id);
      const disarmedTrap = disarmedFloor.traps?.[0];
      expect(disarmedTrap).toBeDefined();
      if (disarmedTrap !== undefined) {
        expect(disarmedTrap.triggered).toBe(false);
        expect(disarmedTrap.disarmed).toBe(true);
        expect(disarmedTrap.visible).toBe(true);
        expect(matchesStorageTrapState(disarmedTrap)).toBe(true);
      }
      expect(validateDungeonFloor(disarmedFloor).errors).toEqual([]);
      expect(markTrapTriggered(deepFreeze(disarmedFloor), targetTrap.id)).toBe(disarmedFloor);
    }
  });
});

describe('550a4c11 Defect #5b: Step 10 protectedRooms includes Relic Shrine rooms', () => {
  it('places 0 corridor traps on Relic Shrine room doorways across concrete repro seeds and 1200 standard/compact floors with zero RNG drift and healthy trap rates', () => {
    const concreteRepros: readonly {
      readonly label: string;
      readonly seed: number;
      readonly config: DungeonConfig;
    }[] = [
      {
        label: '44x28 F5 legacy seed=514766',
        seed: 514766,
        config: {
          floorIndex: 5,
          useFloorProfile: false,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        },
      },
      {
        label: '44x28 F2 legacy seed=1718454',
        seed: 1718454,
        config: {
          floorIndex: 2,
          useFloorProfile: false,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        },
      },
      {
        label: '44x28 F3 profile seed=4102073',
        seed: 4102073,
        config: {
          floorIndex: 3,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        },
      },
      {
        label: '44x28 F2 profile seed=4212939',
        seed: 4212939,
        config: {
          floorIndex: 2,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        },
      },
      {
        label: '18x14 F4 legacy seed=48448',
        seed: 48448,
        config: {
          width: 18,
          height: 14,
          floorIndex: 4,
          useFloorProfile: false,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        },
      },
      {
        label: '18x14 F1 legacy seed=59210',
        seed: 59210,
        config: {
          width: 18,
          height: 14,
          floorIndex: 1,
          useFloorProfile: false,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        },
      },
      {
        label: '18x14 F2 legacy seed=91496',
        seed: 91496,
        config: {
          width: 18,
          height: 14,
          floorIndex: 2,
          useFloorProfile: false,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        },
      },
    ];

    let shrineDoorwayTrapHits = 0;
    let shrineAdjacentTrapHits = 0;
    let stdFloorsWithTraps = 0;
    let stdTotalTraps = 0;
    let compactFloorsWithTraps = 0;
    const hitSamples: string[] = [];

    const checkFloor = (
      label: string,
      seed: number,
      cfg: DungeonConfig,
      checkZeroRngDrift: boolean,
    ): number => {
      const rngWith = createTestRng(seed);
      const floor = generateDungeonFloor(rngWith, cfg);
      if (checkZeroRngDrift) {
        const rngWithout = createTestRng(seed);
        const withoutTraps = generateDungeonFloor(rngWithout, { ...cfg, includeTraps: false });
        expect(rngWith.nextInt(0, 1_000_000), label).toBe(rngWithout.nextInt(0, 1_000_000));
        const { traps: _traps, ...rest } = floor;
        expect(JSON.stringify(rest), label).toBe(JSON.stringify(withoutTraps));
      }

      const val = validateDungeonFloor(
        floor,
        cfg.useFloorProfile === true ? { requireBossHall: true } : undefined,
      );
      expect(val.errors, label).toEqual([]);

      const shrineRooms = floor.rooms.filter(
        (r) => r.kind === 'shrine' || floor.shrines.some((s) => pointInRoom(s.pos, r)),
      );
      const traps = floor.traps ?? [];
      for (const trap of traps) {
        if (shrineRooms.some((r) => isCardinallyAdjacentToRoom(trap.pos, r))) {
          shrineDoorwayTrapHits++;
          if (hitSamples.length < 10) {
            hitSamples.push(`${label} trap=(${trap.pos.x},${trap.pos.y})`);
          }
        }
        if (floor.shrines.some((s) => manhattan(trap.pos, s.pos) < 2)) {
          shrineAdjacentTrapHits++;
        }
      }
      return traps.length;
    };

    for (const tc of concreteRepros) {
      checkFloor(tc.label, tc.seed, tc.config, true);
    }

    // 1000 standard 44x28 floors (500 legacy + 500 five-floor profiles, all features enabled)
    for (let i = 0; i < 1000; i++) {
      const seed = (i + 1) * 7919 + 31;
      const floorIndex = (i % 5) + 1;
      const useFloorProfile = i >= 500;
      const count = checkFloor(
        `std seed=${seed} F${floorIndex} profile=${String(useFloorProfile)}`,
        seed,
        {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        },
        i < 20,
      );
      if (count > 0) {
        stdFloorsWithTraps++;
        stdTotalTraps += count;
      }
    }

    // 200 compact 18x14 floors (100 legacy + 100 five-floor profiles, all features enabled)
    for (let i = 0; i < 200; i++) {
      const seed = (i + 1) * 5381 + 19;
      const floorIndex = (i % 5) + 1;
      const useFloorProfile = i >= 100;
      const count = checkFloor(
        `compact seed=${seed} F${floorIndex} profile=${String(useFloorProfile)}`,
        seed,
        {
          width: 18,
          height: 14,
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        },
        i < 10,
      );
      if (count > 0) {
        compactFloorsWithTraps++;
      }
    }

    // 200 traps-only floors (100 standard + 100 compact, without vault/sanctuary/altar/elite)
    for (let i = 0; i < 100; i++) {
      const seed = (i + 1) * 6133 + 7;
      const floorIndex = (i % 5) + 1;
      const useFloorProfile = i >= 50;
      checkFloor(
        `std-trapsOnly seed=${seed} F${floorIndex} profile=${String(useFloorProfile)}`,
        seed,
        {
          floorIndex,
          useFloorProfile,
          includeTraps: true,
        },
        i < 5,
      );
      checkFloor(
        `compact-trapsOnly seed=${seed} F${floorIndex} profile=${String(useFloorProfile)}`,
        seed,
        {
          width: 18,
          height: 14,
          floorIndex,
          useFloorProfile,
          includeTraps: true,
        },
        i < 5,
      );
    }

    expect(
      { shrineDoorwayTrapHits, shrineAdjacentTrapHits },
      `Shrine doorway traps found: ${hitSamples.join('; ')}`,
    ).toEqual({
      shrineDoorwayTrapHits: 0,
      shrineAdjacentTrapHits: 0,
    });
    expect(stdFloorsWithTraps).toBeGreaterThanOrEqual(980);
    expect(stdTotalTraps).toBeGreaterThanOrEqual(1800);
    expect(compactFloorsWithTraps).toBeGreaterThanOrEqual(50);
  });
});
