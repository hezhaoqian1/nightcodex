import { describe, expect, it } from 'vitest';
import * as dungeonModule from '../src/sim/dungeon';
import {
  advanceEncounters,
  buildCorrodeTideMask,
  computeVisible,
  generateDungeonFloor,
  markAltarUsed,
  markTrapDisarmed,
  markTrapTriggered,
  movePlayer,
  renderDungeonAscii,
  validateDungeonBatch,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import type {
  AltarKind,
  AltarNode,
  DungeonFloor,
  DungeonRng,
  EncounterNode,
  Point,
  Room,
  SanctuaryNode,
  ShrineNode,
  TileKind,
  TrapNode,
  VaultNode,
} from '../src/sim/dungeon';

/** Self-contained deterministic Mulberry32 PRNG for isolated altar tests. */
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

function pointInRoom(p: Point, r: Room): boolean {
  return (
    p.x >= r.x &&
    p.x < r.x + r.width &&
    p.y >= r.y &&
    p.y < r.y + r.height
  );
}

function hasAltarEncounterEvictionParity(
  before: DungeonFloor,
  after: DungeonFloor,
  altarRooms: readonly Room[],
): boolean {
  if (before.encounters.length !== after.encounters.length) {
    return false;
  }
  for (let i = 0; i < before.encounters.length; i++) {
    const b = before.encounters[i];
    const a = after.encounters[i];
    if (b === undefined || a === undefined) return false;
    if (
      a.id !== b.id ||
      a.speciesId !== b.speciesId ||
      a.tier !== b.tier ||
      a.aggroRadius !== b.aggroRadius ||
      a.aiState !== b.aiState ||
      a.resolved !== b.resolved
    ) {
      return false;
    }
    const wasResident =
      !b.resolved &&
      b.tier !== 'boss' &&
      altarRooms.some((r) => pointInRoom(b.pos, r));
    if (!wasResident && (a.pos.x !== b.pos.x || a.pos.y !== b.pos.y)) {
      return false;
    }
    if (
      !a.resolved &&
      a.tier !== 'boss' &&
      altarRooms.some((r) => pointInRoom(a.pos, r))
    ) {
      return false;
    }
  }
  return true;
}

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

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function isAdjacentToCorridorTile(floor: DungeonFloor, p: Point): boolean {
  const dirs: readonly Point[] = [
    { x: 0, y: -1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ];
  for (const d of dirs) {
    const nx = p.x + d.x;
    const ny = p.y + d.y;
    if (nx < 0 || nx >= floor.width || ny < 0 || ny >= floor.height) continue;
    if (floor.tiles[ny * floor.width + nx] === 'corridor') {
      return true;
    }
  }
  return false;
}

function minUnresolvedEncounterManhattan(floor: DungeonFloor, p: Point): number {
  let minDist = Number.MAX_SAFE_INTEGER;
  for (const enc of floor.encounters) {
    if (enc.resolved) continue;
    const d = manhattan(p, enc.pos);
    if (d < minDist) {
      minDist = d;
    }
  }
  return minDist;
}

function inspectEligibleAltarTiles(floor: DungeonFloor): {
  readonly hasSafeTile: boolean;
  readonly hasSafeNonDoorwayTile: boolean;
  readonly hasNonDoorwayTile: boolean;
  readonly hasCleanSafeRoom: boolean;
} {
  const { width, height, tiles, playerPos } = floor;
  const total = width * height;
  const reachable = new Uint8Array(total);
  const startIdx = playerPos.y * width + playerPos.x;
  if (tiles[startIdx] !== undefined && tiles[startIdx] !== 'wall') {
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    reachable[startIdx] = 1;
    queue[tail++] = startIdx;
    const dirs: readonly Point[] = [
      { x: 0, y: -1 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: -1, y: 0 },
    ];
    while (head < tail) {
      const cur = queue[head++];
      if (cur === undefined) break;
      const cx = cur % width;
      const cy = Math.trunc(cur / width);
      for (const d of dirs) {
        const nx = cx + d.x;
        const ny = cy + d.y;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (reachable[nIdx] === 1) continue;
        const nt = tiles[nIdx];
        if (nt === undefined || nt === 'wall') continue;
        reachable[nIdx] = 1;
        queue[tail++] = nIdx;
      }
    }
  }

  const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
  const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs');
  const preAltarOccupiedKeys = new Set<string>([
    `${floor.playerPos.x},${floor.playerPos.y}`,
    `${floor.stairsPos.x},${floor.stairsPos.y}`,
  ]);
  for (const s of floor.shrines) preAltarOccupiedKeys.add(`${s.pos.x},${s.pos.y}`);
  for (const s of floor.sanctuaries ?? []) preAltarOccupiedKeys.add(`${s.pos.x},${s.pos.y}`);
  for (const v of floor.vaults ?? []) preAltarOccupiedKeys.add(`${v.pos.x},${v.pos.y}`);
  for (const e of floor.encounters) preAltarOccupiedKeys.add(`${e.pos.x},${e.pos.y}`);

  let hasSafeTile = false;
  let hasSafeNonDoorwayTile = false;
  let hasNonDoorwayTile = false;
  let hasCleanSafeRoom = false;

  for (const room of floor.rooms) {
    // Step 9.5 runs before Step 9.6 (Elite Trial), so 'elite' rooms were 'normal' during Step 9.5.
    if (room.kind !== 'normal' && room.kind !== 'altar' && room.kind !== 'elite') continue;
    if (
      (spawnRoom !== undefined && room.id === spawnRoom.id) ||
      (stairsRoom !== undefined && room.id === stairsRoom.id)
    ) {
      continue;
    }
    if (
      floor.shrines.some((s) => pointInRoom(s.pos, room)) ||
      (floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, room)) ||
      (floor.vaults ?? []).some((v) => pointInRoom(v.pos, room))
    ) {
      continue;
    }
    const roomHasEncounter = floor.encounters.some(
      (e) => !e.resolved && pointInRoom(e.pos, room),
    );

    for (let y = room.y; y < room.y + room.height; y++) {
      for (let x = room.x; x < room.x + room.width; x++) {
        const p: Point = { x, y };
        if (
          (spawnRoom !== undefined && pointInRoom(p, spawnRoom)) ||
          (stairsRoom !== undefined && pointInRoom(p, stairsRoom))
        ) {
          continue;
        }
        const idx = y * width + x;
        if (tiles[idx] !== 'floor' || reachable[idx] !== 1) continue;
        if (preAltarOccupiedKeys.has(`${x},${y}`)) continue;
        const nonDoorway = !isAdjacentToCorridorTile(floor, p);
        if (nonDoorway) {
          hasNonDoorwayTile = true;
        }
        if (minUnresolvedEncounterManhattan(floor, p) >= 2) {
          hasSafeTile = true;
          if (!roomHasEncounter) {
            hasCleanSafeRoom = true;
          }
          if (nonDoorway) {
            hasSafeNonDoorwayTile = true;
          }
        }
      }
    }
  }

  return {
    hasSafeTile,
    hasSafeNonDoorwayTile,
    hasNonDoorwayTile,
    hasCleanSafeRoom,
  };
}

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
  if (
    tiles[startIdx] === undefined ||
    tiles[startIdx] === 'wall' ||
    blocked[startIdx] === 1
  ) {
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
    readonly altars?: readonly AltarNode[];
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
    ...(options?.altars !== undefined ? { altars: options.altars } : {}),
    ...(options?.traps !== undefined ? { traps: options.traps } : {}),
    visionRadius,
    visible,
    explored: visible.slice(),
  };
}

function makeAltar(
  overrides: Partial<AltarNode> & { readonly id: string; readonly pos: Point },
): AltarNode {
  return {
    id: overrides.id,
    pos: overrides.pos,
    kind: overrides.kind ?? 'vitality_pact',
    used: overrides.used ?? false,
    hpCostPct: overrides.hpCostPct ?? 20,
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

const EXPECTED_HP_COST_BY_KIND: Readonly<Record<AltarKind, number>> = {
  charge_pact: 15,
  vitality_pact: 20,
  sight_pact: 25,
};

describe('default-mode backward compatibility & zero RNG drift for Blood-Pact Altar', () => {
  it('re-exports markAltarUsed from the dungeon barrel', () => {
    expect(typeof dungeonModule.markAltarUsed).toBe('function');
  });

  it('omits floor.altars, assigns zero altar rooms, and produces byte-identical JSON when includeAltar is omitted or false', () => {
    const seeds = Array.from({ length: 30 }, (_, i) => (i + 1) * 4099 + 13);

    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i]!;
      const floorIndex = (i % 5) + 1;
      const defaultFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        includeSanctuary: true,
        includeVault: true,
        includeTraps: true,
      });
      const explicitFalseFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        includeSanctuary: true,
        includeVault: true,
        includeTraps: true,
        includeAltar: false,
      });

      expect(JSON.stringify(defaultFloor)).toBe(JSON.stringify(explicitFalseFloor));
      expect('altars' in defaultFloor).toBe(false);
      expect(defaultFloor.altars).toBeUndefined();
      expect('altars' in explicitFalseFloor).toBe(false);
      expect(explicitFalseFloor.altars).toBeUndefined();
      expect(defaultFloor.rooms.some((r) => r.kind === 'altar')).toBe(false);

      const res = validateDungeonFloor(defaultFloor);
      expect(res.ok).toBe(true);
      expect(res.metrics.altarCount).toBe(0);
      expect(res.metrics.roomKindCounts.altar).toBe(0);
    }

    const batch = validateDungeonBatch(seeds, (seed, idx) =>
      generateDungeonFloor(createTestRng(seed), { floorIndex: (idx % 5) + 1 }),
    );
    expect(batch.failedSeeds).toBe(0);
    expect(batch.altarCount).toEqual({ min: 0, max: 0, avg: 0 });
    expect(batch.roomKindTotals.altar).toBe(0);
  });

  it('consumes ZERO extra RNG and leaves all non-altar fields bit-identical when includeAltar: true (except chosen normal->altar room kind)', () => {
    for (const useFloorProfile of [false, true]) {
      for (let i = 0; i < 25; i++) {
        const seed = (i + 1) * 3571 + 41;
        const floorIndex = (i % 5) + 1;
        const rngWithout = createTestRng(seed);
        const rngWith = createTestRng(seed);

        const withoutAltar = generateDungeonFloor(rngWithout, {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
        });
        const withAltar = generateDungeonFloor(rngWith, {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
        });

        // Exact RNG stream position preserved after generation
        expect(rngWith.nextInt(0, 1_000_000)).toBe(rngWithout.nextInt(0, 1_000_000));
        expect(rngWith.nextFloat()).toBe(rngWithout.nextFloat());

        expect(Array.isArray(withAltar.altars)).toBe(true);

        // Stripping `altars` and reverting the single 'altar' room kind -> 'normal' yields a bit-identical floor
        const altarRooms = withAltar.rooms.filter((r) => r.kind === 'altar');
        expect(altarRooms.length).toBe(withAltar.altars?.length ?? 0);

        const {
          altars: _altars,
          rooms: withAltarRooms,
          encounters: _encWithAltar,
          ...restWithAltar
        } = withAltar;
        const {
          rooms: withoutAltarRooms,
          encounters: _encWithoutAltar,
          ...restWithoutAltar
        } = withoutAltar;
        expect(JSON.stringify(restWithAltar)).toBe(JSON.stringify(restWithoutAltar));
        expect(
          hasAltarEncounterEvictionParity(withoutAltar, withAltar, altarRooms),
        ).toBe(true);

        const normalizedRooms = withAltarRooms.map((r) =>
          r.kind === 'altar' ? { ...r, kind: 'normal' as const } : r,
        );
        expect(JSON.stringify(normalizedRooms)).toBe(JSON.stringify(withoutAltarRooms));

        // Also verify zero extra RNG and bit-identical non-altar/non-trap fields when includeTraps: true is enabled simultaneously
        const rngTrapsWithout = createTestRng(seed);
        const rngTrapsWith = createTestRng(seed);
        const trappedWithoutAltar = generateDungeonFloor(rngTrapsWithout, {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
        });
        const trappedWithAltar = generateDungeonFloor(rngTrapsWith, {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeTraps: true,
        });
        expect(rngTrapsWith.nextInt(0, 1_000_000)).toBe(
          rngTrapsWithout.nextInt(0, 1_000_000),
        );
        expect(rngTrapsWith.nextFloat()).toBe(rngTrapsWithout.nextFloat());
        const {
          altars: _ta,
          traps: _ttWith,
          rooms: trRoomsWith,
          encounters: _trEncWith,
          ...trRestWith
        } = trappedWithAltar;
        const {
          traps: _ttWithout,
          rooms: trRoomsWithout,
          encounters: _trEncWithout,
          ...trRestWithout
        } = trappedWithoutAltar;
        expect(JSON.stringify(trRestWith)).toBe(JSON.stringify(trRestWithout));
        expect(
          hasAltarEncounterEvictionParity(
            trappedWithoutAltar,
            trappedWithAltar,
            trRoomsWith.filter((r) => r.kind === 'altar'),
          ),
        ).toBe(true);
        expect(
          JSON.stringify(
            trRoomsWith.map((r) =>
              r.kind === 'altar' ? { ...r, kind: 'normal' as const } : r,
            ),
          ),
        ).toBe(JSON.stringify(trRoomsWithout));

        // Standalone includeAltar: true (without sanctuary/vault/traps) also uses 0 extra RNG
        const rngSoloWithout = createTestRng(seed);
        const rngSoloWith = createTestRng(seed);
        const soloWithout = generateDungeonFloor(rngSoloWithout, {
          floorIndex,
          useFloorProfile,
        });
        const soloWith = generateDungeonFloor(rngSoloWith, {
          floorIndex,
          useFloorProfile,
          includeAltar: true,
        });
        expect(rngSoloWith.nextInt(0, 1_000_000)).toBe(
          rngSoloWithout.nextInt(0, 1_000_000),
        );
        expect(rngSoloWith.nextFloat()).toBe(rngSoloWithout.nextFloat());
        const {
          altars: _sa,
          rooms: soloRoomsWith,
          encounters: _soloEncWith,
          ...soloRestWith
        } = soloWith;
        const {
          rooms: soloRoomsWithout,
          encounters: _soloEncWithout,
          ...soloRestWithout
        } = soloWithout;
        expect(JSON.stringify(soloRestWith)).toBe(JSON.stringify(soloRestWithout));
        expect(
          hasAltarEncounterEvictionParity(
            soloWithout,
            soloWith,
            soloRoomsWith.filter((r) => r.kind === 'altar'),
          ),
        ).toBe(true);
        expect(
          JSON.stringify(
            soloRoomsWith.map((r) =>
              r.kind === 'altar' ? { ...r, kind: 'normal' as const } : r,
            ),
          ),
        ).toBe(JSON.stringify(soloRoomsWithout));
      }
    }
  });

  it('spaces off-center Tier 2/3 fallback altars at manhattan >= 2 from encounters and off doorway thresholds when room.center is occupied by an encounter', () => {
    // Real procedural seeds where every eligible normal room has an encounter on room.center
    for (const [seed, floorIndex, useFloorProfile] of [
      [3840732, 5, false],
      [15, 3, true],
    ] as const) {
      const preAltarFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeTraps: true,
      });
      const floor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      expect(
        validateDungeonFloor(
          floor,
          useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
      ).toBe(true);
      const altar = floor.altars?.[0];
      expect(altar).toBeDefined();
      const altarRoom = floor.rooms.find((r) => r.kind === 'altar');
      expect(altarRoom).toBeDefined();
      if (altar !== undefined && altarRoom !== undefined) {
        expect(
          preAltarFloor.encounters.some(
            (e) =>
              !e.resolved &&
              e.pos.x === altarRoom.center.x &&
              e.pos.y === altarRoom.center.y,
          ),
        ).toBe(true);
        expect(
          floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, altarRoom)),
        ).toBe(false);
        for (const enc of floor.encounters) {
          if (!enc.resolved) {
            expect(manhattan(altar.pos, enc.pos)).toBeGreaterThanOrEqual(2);
          }
        }
        expect(isAdjacentToCorridorTile(floor, altar.pos)).toBe(false);
      }
    }
  });

  it('avoids manhattan === 1 encounter ambush when room.center is free by shifting off-center (legacy) or centering post-eviction (profiled) or choosing an encounter-spaced non-doorway room', () => {
    // 1. Sole eligible normal room has room.center FREE while an unresolved encounter
    // sits at manhattan === 1 from room.center: Step 9.5 must NOT leave a point-blank
    // ambush; legacy mode (useFloorProfile: false) shifts off-center to a manhattan >= 2
    // non-doorway tile, while profiled floors (Audit 7384 #5) evaluate centering
    // post-eviction and center on room.center once the sole in-room resident is evicted.
    for (const [seed, floorIndex, useFloorProfile] of [
      [166316, 2, false],
      [744403, 5, true],
    ] as const) {
      const preAltarFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeTraps: true,
      });
      const floor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      expect(
        validateDungeonFloor(
          floor,
          useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
      ).toBe(true);
      const altar = floor.altars?.[0];
      expect(altar).toBeDefined();
      const altarRoom = floor.rooms.find((r) => r.kind === 'altar');
      expect(altarRoom).toBeDefined();
      if (altar !== undefined && altarRoom !== undefined) {
        // Non-vacuous proof that room.center was unoccupied and orthogonally adjacent to an encounter
        expect(
          preAltarFloor.encounters.some(
            (e) =>
              !e.resolved &&
              e.pos.x === altarRoom.center.x &&
              e.pos.y === altarRoom.center.y,
          ),
        ).toBe(false);
        expect(
          preAltarFloor.encounters.some(
            (e) => !e.resolved && manhattan(altarRoom.center, e.pos) === 1,
          ),
        ).toBe(true);
        expect(
          floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, altarRoom)),
        ).toBe(false);

        if (useFloorProfile) {
          // Audit 7384 #5: when the only manhattan === 1 encounter was an evicted in-room
          // resident, profiled floors reclaim room.center cleanly with zero ambush.
          expect(
            preAltarFloor.encounters.every(
              (e) =>
                e.resolved ||
                manhattan(altarRoom.center, e.pos) !== 1 ||
                pointInRoom(e.pos, altarRoom),
            ),
          ).toBe(true);
          expect(altar.pos).toEqual(altarRoom.center);
        } else {
          // Legacy mode: placed altar must shift off room.center to a safe non-doorway tile
          expect(
            altar.pos.x !== altarRoom.center.x || altar.pos.y !== altarRoom.center.y,
          ).toBe(true);
        }
        for (const enc of floor.encounters) {
          if (!enc.resolved) {
            expect(manhattan(altar.pos, enc.pos)).toBeGreaterThanOrEqual(2);
          }
        }
        expect(isAdjacentToCorridorTile(floor, altar.pos)).toBe(false);
      }
    }

    // 2. Multi-room floor where room #3 has a free room.center at manhattan === 1 from an
    // encounter (and better targetDistDiff than room #2) while room #2 has a centerIdeal
    // encounter-safe non-doorway center: Step 9.5 must demote room #3 from Tier 0/1 to
    // Tier 2/3 and select an encounter-spaced centerIdeal room instead of staying in room #3.
    const multiRoomFloor = generateDungeonFloor(createTestRng(126721), {
      floorIndex: 1,
      useFloorProfile: false,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeTraps: true,
    });
    expect(validateDungeonFloor(multiRoomFloor).ok).toBe(true);
    const room3 = multiRoomFloor.rooms.find((r) => r.id === 3);
    expect(room3).toBeDefined();
    if (room3 !== undefined) {
      expect(room3.kind).toBe('normal');
      expect(
        multiRoomFloor.encounters.some(
          (e) =>
            !e.resolved &&
            e.pos.x === room3.center.x &&
            e.pos.y === room3.center.y,
        ),
      ).toBe(false);
      expect(
        multiRoomFloor.encounters.some(
          (e) => !e.resolved && manhattan(room3.center, e.pos) === 1,
        ),
      ).toBe(true);
    }
    const multiAltar = multiRoomFloor.altars?.[0];
    const multiAltarRoom = multiRoomFloor.rooms.find((r) => r.kind === 'altar');
    expect(multiAltar).toBeDefined();
    expect(multiAltarRoom).toBeDefined();
    if (multiAltar !== undefined && multiAltarRoom !== undefined) {
      expect(multiAltarRoom.id).not.toBe(3);
      expect(multiAltar.pos).toEqual(multiAltarRoom.center);
      for (const enc of multiRoomFloor.encounters) {
        if (!enc.resolved) {
          expect(manhattan(multiAltar.pos, enc.pos)).toBeGreaterThanOrEqual(2);
        }
      }
      expect(isAdjacentToCorridorTile(multiRoomFloor, multiAltar.pos)).toBe(false);
    }
  });

  it('enforces strict candidate priority: safeFromEnc > nonDoorway > tier/targetDistDiff on tight 18x14 rooms', () => {
    // 1. safeFromEnc strictly outranks nonDoorway & centerDist=0 inside a tight 3x3 room:
    // On seed 4477, sole eligible room #4 has room.center FREE & nonDoorway=true yet at
    // manhattan === 1 from encounters, while its only encDist >= 2 tiles touch corridors.
    // Step 9.5 must pick an encDist >= 2 tile rather than the manhattan-1 room.center.
    const preSafeBeatsDoorwayFloor = generateDungeonFloor(createTestRng(4477), {
      width: 18,
      height: 14,
      targetRooms: 6,
      floorIndex: 3,
      useFloorProfile: false,
    });
    const safeBeatsDoorwayFloor = generateDungeonFloor(createTestRng(4477), {
      width: 18,
      height: 14,
      targetRooms: 6,
      floorIndex: 3,
      useFloorProfile: false,
      includeAltar: true,
    });
    expect(validateDungeonFloor(safeBeatsDoorwayFloor).ok).toBe(true);
    const altar4477 = safeBeatsDoorwayFloor.altars?.[0];
    const room4477 = safeBeatsDoorwayFloor.rooms.find((r) => r.kind === 'altar');
    expect(altar4477).toBeDefined();
    expect(room4477).toBeDefined();
    if (altar4477 !== undefined && room4477 !== undefined) {
      // Non-vacuous proof: before Step 9.5 eviction, room.center was free and non-doorway, yet
      // encounter-adjacent (manhattan === 1), and no encounter-safe non-doorway tile existed.
      expect(
        preSafeBeatsDoorwayFloor.encounters.some(
          (e) =>
            !e.resolved &&
            e.pos.x === room4477.center.x &&
            e.pos.y === room4477.center.y,
        ),
      ).toBe(false);
      expect(isAdjacentToCorridorTile(safeBeatsDoorwayFloor, room4477.center)).toBe(false);
      expect(
        minUnresolvedEncounterManhattan(preSafeBeatsDoorwayFloor, room4477.center),
      ).toBe(1);
      const preTileInfo = inspectEligibleAltarTiles(preSafeBeatsDoorwayFloor);
      expect(preTileInfo.hasSafeTile).toBe(true);
      expect(preTileInfo.hasSafeNonDoorwayTile).toBe(false);

      // Placed altar must shift off room.center to a manhattan >= 2 tile and evict resident encounters
      expect(altar4477.pos).not.toEqual(room4477.center);
      expect(minUnresolvedEncounterManhattan(safeBeatsDoorwayFloor, altar4477.pos)).toBeGreaterThanOrEqual(2);
      expect(
        safeBeatsDoorwayFloor.encounters.some(
          (e) => !e.resolved && pointInRoom(e.pos, room4477),
        ),
      ).toBe(false);
    }

    // 2. Cross-room nonDoorway strictly outranks targetDistDiff in altarCandidates.sort:
    // On seed 155221, both eligible normal rooms (#0 and #4) are flankable Tier 2 off-center
    // candidates; room #4 has better targetDistDiff (12 vs 18) but ONLY doorway-adjacent
    // encDist >= 2 tiles, while room #0 has an encounter-safe non-doorway interior tile.
    const crossRoomNonDoorFloor = generateDungeonFloor(createTestRng(155221), {
      width: 18,
      height: 14,
      targetRooms: 5,
      floorIndex: 1,
      useFloorProfile: true,
      includeAltar: true,
    });
    expect(
      validateDungeonFloor(crossRoomNonDoorFloor, { requireBossHall: true }).ok,
    ).toBe(true);
    const room4 = crossRoomNonDoorFloor.rooms.find((r) => r.id === 4);
    const altar155 = crossRoomNonDoorFloor.altars?.[0];
    const altarRoom155 = crossRoomNonDoorFloor.rooms.find((r) => r.kind === 'altar');
    expect(room4).toBeDefined();
    expect(altar155).toBeDefined();
    expect(altarRoom155).toBeDefined();
    if (room4 !== undefined && altar155 !== undefined && altarRoom155 !== undefined) {
      // Non-vacuous proof that room #4 has safe tiles ONLY adjacent to corridors
      const preOcc = new Set<string>([
        `${crossRoomNonDoorFloor.playerPos.x},${crossRoomNonDoorFloor.playerPos.y}`,
        `${crossRoomNonDoorFloor.stairsPos.x},${crossRoomNonDoorFloor.stairsPos.y}`,
        ...crossRoomNonDoorFloor.shrines.map((s) => `${s.pos.x},${s.pos.y}`),
        ...crossRoomNonDoorFloor.encounters.map((e) => `${e.pos.x},${e.pos.y}`),
      ]);
      let room4SafeCount = 0;
      let room4SafeNonDoorCount = 0;
      for (let y = room4.y; y < room4.y + room4.height; y++) {
        for (let x = room4.x; x < room4.x + room4.width; x++) {
          if (
            crossRoomNonDoorFloor.tiles[y * crossRoomNonDoorFloor.width + x] !== 'floor' ||
            preOcc.has(`${x},${y}`)
          ) {
            continue;
          }
          const pt: Point = { x, y };
          if (minUnresolvedEncounterManhattan(crossRoomNonDoorFloor, pt) >= 2) {
            room4SafeCount++;
            if (!isAdjacentToCorridorTile(crossRoomNonDoorFloor, pt)) {
              room4SafeNonDoorCount++;
            }
          }
        }
      }
      expect(room4SafeCount).toBeGreaterThan(0);
      expect(room4SafeNonDoorCount).toBe(0);
      expect(room4.kind).toBe('normal');

      // Step 9.5 must pick room #0's encounter-safe non-doorway interior tile over room #4
      expect(altarRoom155.id).toBe(0);
      expect(minUnresolvedEncounterManhattan(crossRoomNonDoorFloor, altar155.pos)).toBeGreaterThanOrEqual(2);
      expect(isAdjacentToCorridorTile(crossRoomNonDoorFloor, altar155.pos)).toBe(false);
    }
  });

  it('prefers encounter-free normal rooms over enemy-occupied rooms whenever an encounter-free eligible room exists (Defect #2)', () => {
    // Concrete procedural seeds across both legacy and five-floor profiles where
    // an enemy-occupied normal room previously outranked an encounter-free normal
    // room on tier/targetDistDiff/spatialHash before Step 9.5 checked hasEncounter:
    // - seed 7936   F1 legacy:  occupied room #7 (enc dist 3) beat encounter-free room #3
    // - seed 63369  F3 legacy:  occupied room #6 (enc dist 2) beat an encounter-free room
    // - seed 3975369 F2 profile: occupied room #3 (enc dist 4) beat an encounter-free room
    // - seed 4046640 F1 profile: occupied room #1 (enc dist 2) beat an encounter-free room
    const reproCases: ReadonlyArray<{
      readonly seed: number;
      readonly floorIndex: number;
      readonly useFloorProfile: boolean;
      readonly previouslyOccupiedRoomId: number;
    }> = [
      { seed: 7936, floorIndex: 1, useFloorProfile: false, previouslyOccupiedRoomId: 7 },
      { seed: 63369, floorIndex: 3, useFloorProfile: false, previouslyOccupiedRoomId: 6 },
      { seed: 3975369, floorIndex: 2, useFloorProfile: true, previouslyOccupiedRoomId: 3 },
      { seed: 4046640, floorIndex: 1, useFloorProfile: true, previouslyOccupiedRoomId: 1 },
    ];

    for (const c of reproCases) {
      const opts = {
        floorIndex: c.floorIndex,
        useFloorProfile: c.useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      } as const;
      const rngWithout = createTestRng(c.seed);
      const rngWith = createTestRng(c.seed);
      const base = generateDungeonFloor(rngWithout, { ...opts, includeAltar: false });
      const floor = generateDungeonFloor(rngWith, opts);
      const rerun = generateDungeonFloor(createTestRng(c.seed), opts);

      // Zero extra RNG consumed + strict determinism + zero entity/tile drift
      expect(rngWith.nextInt(0, 1_000_000)).toBe(rngWithout.nextInt(0, 1_000_000));
      expect(rngWith.nextFloat()).toBe(rngWithout.nextFloat());
      expect(JSON.stringify(rerun)).toBe(JSON.stringify(floor));
      expect(floor.tiles).toEqual(base.tiles);
      expect(floor.encounters).toEqual(base.encounters);
      expect(floor.shrines).toEqual(base.shrines);
      expect(floor.sanctuaries).toEqual(base.sanctuaries);
      expect(floor.vaults).toEqual(base.vaults);
      expect(
        validateDungeonFloor(
          floor,
          c.useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
      ).toBe(true);

      const altar = floor.altars?.[0];
      const altarRoom = floor.rooms.find((r) => r.kind === 'altar');
      expect(altar).toBeDefined();
      expect(altarRoom).toBeDefined();

      // Non-vacuous proof: the previously chosen enemy-occupied room STILL contains
      // an unresolved encounter AND an encounter-free safe normal room exists.
      const prevRoom = floor.rooms.find((r) => r.id === c.previouslyOccupiedRoomId);
      expect(prevRoom).toBeDefined();
      if (prevRoom !== undefined) {
        expect(
          floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, prevRoom)),
        ).toBe(true);
      }
      expect(inspectEligibleAltarTiles(floor).hasCleanSafeRoom).toBe(true);

      if (altar !== undefined && altarRoom !== undefined) {
        expect(altarRoom.id).not.toBe(c.previouslyOccupiedRoomId);
        expect(
          floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, altarRoom)),
        ).toBe(false);
        expect(minUnresolvedEncounterManhattan(floor, altar.pos)).toBeGreaterThanOrEqual(2);
        expect(isAdjacentToCorridorTile(floor, altar.pos)).toBe(false);
      }
    }

    // All-rooms-occupied fallback: when EVERY eligible normal room contains an unresolved
    // encounter (`hasCleanSafeRoom === false`), Step 9.5 must STILL place 1 valid altar
    // on an encounter-safe (`manhattan >= 2`) non-doorway tile rather than dropping it.
    const allOccupiedFallbacks = [
      {
        label: 'compact 18x14 seed 155221 F1 profile',
        seed: 155221,
        opts: {
          width: 18,
          height: 14,
          targetRooms: 5,
          floorIndex: 1,
          useFloorProfile: true,
          includeAltar: true,
        },
        requireBossHall: true,
      },
      {
        label: 'standard 44x28 seed 1900577 F5 boss',
        seed: 1900577,
        opts: {
          floorIndex: 5,
          isBossFloor: true,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeTraps: true,
        },
        requireBossHall: false,
      },
    ] as const;

    for (const c of allOccupiedFallbacks) {
      const preAltar = generateDungeonFloor(createTestRng(c.seed), {
        ...c.opts,
        includeAltar: false,
      });
      const floor = generateDungeonFloor(createTestRng(c.seed), c.opts);
      expect(
        validateDungeonFloor(
          floor,
          c.requireBossHall ? { requireBossHall: true } : undefined,
        ).ok,
        c.label,
      ).toBe(true);
      const preTileInfo = inspectEligibleAltarTiles(preAltar);
      expect(preTileInfo.hasCleanSafeRoom, c.label).toBe(false);
      expect(preTileInfo.hasSafeNonDoorwayTile, c.label).toBe(true);

      const altar = floor.altars?.[0];
      const altarRoom = floor.rooms.find((r) => r.kind === 'altar');
      expect(altar, c.label).toBeDefined();
      expect(altarRoom, c.label).toBeDefined();
      if (altar !== undefined && altarRoom !== undefined) {
        // Before Step 9.5 eviction, altarRoom held an encounter; after Step 9.5 eviction,
        // the resident wild encounter is safely relocated out of altarRoom (0 co-located residents).
        expect(
          preAltar.encounters.some((e) => !e.resolved && pointInRoom(e.pos, altarRoom)),
          c.label,
        ).toBe(true);
        expect(
          floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, altarRoom)),
          c.label,
        ).toBe(false);
        expect(
          minUnresolvedEncounterManhattan(floor, altar.pos),
          c.label,
        ).toBeGreaterThanOrEqual(2);
        expect(isAdjacentToCorridorTile(floor, altar.pos), c.label).toBe(false);
      }
    }
  });
});

describe('1000-seed Blood-Pact Altar sweep (500 legacy + 500 five-floor profiles, all features combined)', () => {
  const LEGACY_SEEDS: readonly number[] = Array.from(
    { length: 500 },
    (_, i) => (i + 1) * 7919 + 17,
  );
  const PROFILE_SEEDS: readonly number[] = Array.from(
    { length: 500 },
    (_, i) => (i + 501) * 7919 + 31,
  );

  it('passes 1000/1000 floors with >=950/1000 placing an altar, 0 overlaps, 0 spawn/stairs violations, 0 altar-doorway traps, 0 encounter-adjacent, encounter-occupied, or doorway-threshold altars when clean safe tiles exist, 100% trap-free bypass, determinism, and >=2 AltarKinds per floor 1..5', () => {
    let totalFloorsChecked = 0;
    let floorsWithAltar = 0;
    let altarDoorwayTraps = 0;
    let encounterAdjacentAltars = 0;
    let doorwayThresholdAltars = 0;
    let encounterOccupiedAltarRoomsWhenCleanExists = 0;
    const altarSignatures = new Set<string>();
    const kindsByFloor: Record<number, Set<AltarKind>> = {
      1: new Set<AltarKind>(),
      2: new Set<AltarKind>(),
      3: new Set<AltarKind>(),
      4: new Set<AltarKind>(),
      5: new Set<AltarKind>(),
    };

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
          includeAltar: true,
          includeTraps: true,
        });

      const validationOpts = useFloorProfile ? { requireBossHall: true } : undefined;
      const report = validateDungeonBatch(seeds, generate, validationOpts);

      expect(report.totalSeeds).toBe(500);
      expect(report.failedSeeds).toBe(0);
      expect(report.passedSeeds).toBe(500);
      expect(report.firstFailures).toEqual([]);
      expect(report.altarCount.max).toBeLessThanOrEqual(1);
      expect(report.roomKindTotals.altar).toBeGreaterThanOrEqual(475);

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

        const altars = floor.altars;
        expect(altars).toBeDefined();
        if (altars === undefined) continue;
        expect(altars.length).toBeLessThanOrEqual(1);

        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn')!;
        const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs')!;
        const altarRooms = floor.rooms.filter((r) => r.kind === 'altar');
        expect(altarRooms.length).toBe(altars.length);

        const occupiedKeys = new Set<string>([
          `${floor.playerPos.x},${floor.playerPos.y}`,
          `${floor.stairsPos.x},${floor.stairsPos.y}`,
        ]);
        for (const s of floor.shrines) occupiedKeys.add(`${s.pos.x},${s.pos.y}`);
        for (const s of floor.sanctuaries ?? []) occupiedKeys.add(`${s.pos.x},${s.pos.y}`);
        for (const v of floor.vaults ?? []) occupiedKeys.add(`${v.pos.x},${v.pos.y}`);
        for (const e of floor.encounters) occupiedKeys.add(`${e.pos.x},${e.pos.y}`);
        for (const t of floor.traps ?? []) occupiedKeys.add(`${t.pos.x},${t.pos.y}`);

        const trapFreeReachable = computeIndependentTrapFreeReachable(floor);
        const {
          hasSafeTile,
          hasSafeNonDoorwayTile,
          hasNonDoorwayTile,
          hasCleanSafeRoom,
        } = inspectEligibleAltarTiles(floor);

        for (const altar of altars) {
          floorsWithAltar++;
          expect(altar.id).toBe(`altar_f${floorIndex}_0`);
          expect(altar.used).toBe(false);
          expect(altar.hpCostPct).toBe(EXPECTED_HP_COST_BY_KIND[altar.kind]);
          expect(floor.tiles[altar.pos.y * floor.width + altar.pos.x]).toBe('floor');
          expect(pointInRoom(altar.pos, spawnRoom)).toBe(false);
          expect(pointInRoom(altar.pos, stairsRoom)).toBe(false);
          expect(occupiedKeys.has(`${altar.pos.x},${altar.pos.y}`)).toBe(false);

          if (hasSafeTile && minUnresolvedEncounterManhattan(floor, altar.pos) < 2) {
            encounterAdjacentAltars++;
          }
          if (
            (hasSafeNonDoorwayTile || (!hasSafeTile && hasNonDoorwayTile)) &&
            isAdjacentToCorridorTile(floor, altar.pos)
          ) {
            doorwayThresholdAltars++;
          }

          const enclosingRoom = altarRooms.find((r) => pointInRoom(altar.pos, r));
          expect(enclosingRoom).toBeDefined();
          if (enclosingRoom !== undefined) {
            if (
              hasCleanSafeRoom &&
              floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, enclosingRoom))
            ) {
              encounterOccupiedAltarRoomsWhenCleanExists++;
            }
            expect(
              (floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, enclosingRoom)),
            ).toBe(false);
            expect(
              (floor.vaults ?? []).some((v) => pointInRoom(v.pos, enclosingRoom)),
            ).toBe(false);
            expect(
              floor.shrines.some((s) => pointInRoom(s.pos, enclosingRoom)),
            ).toBe(false);
            for (const trap of floor.traps ?? []) {
              if (isCardinallyAdjacentToRoom(trap.pos, enclosingRoom)) {
                altarDoorwayTraps++;
              }
            }
          }

          // 100% trap-free bypass reachability to altar
          expect(trapFreeReachable[altar.pos.y * floor.width + altar.pos.x]).toBe(1);

          kindsByFloor[floorIndex]!.add(altar.kind);
          altarSignatures.add(`${altar.pos.x},${altar.pos.y}:${altar.kind}`);
        }
      }
    };

    verifyBatch(LEGACY_SEEDS, false);
    verifyBatch(PROFILE_SEEDS, true);

    expect(totalFloorsChecked).toBe(1000);
    expect(floorsWithAltar).toBeGreaterThanOrEqual(950);
    expect({
      altarDoorwayTraps,
      encounterAdjacentAltars,
      doorwayThresholdAltars,
      encounterOccupiedAltarRoomsWhenCleanExists,
    }).toEqual({
      altarDoorwayTraps: 0,
      encounterAdjacentAltars: 0,
      doorwayThresholdAltars: 0,
      encounterOccupiedAltarRoomsWhenCleanExists: 0,
    });
    expect(altarSignatures.size).toBeGreaterThanOrEqual(500);

    for (const fi of [1, 2, 3, 4, 5]) {
      expect(kindsByFloor[fi]!.size).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('compact 18x14, out-of-range floors, and pathological constant-RNG resilience', () => {
  it('passes 100% on compact 18x14 maps with constant zeroRng / maxRng under both legacy and five-floor profiles', () => {
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };
    let compactEncounterAdjacent = 0;
    let compactDoorwayThreshold = 0;
    let compactEncounterOccupiedWhenCleanExists = 0;

    const checkCompactSpacing = (floor: DungeonFloor): void => {
      const {
        hasSafeTile,
        hasSafeNonDoorwayTile,
        hasNonDoorwayTile,
        hasCleanSafeRoom,
      } = inspectEligibleAltarTiles(floor);
      for (const altar of floor.altars ?? []) {
        if (hasSafeTile && minUnresolvedEncounterManhattan(floor, altar.pos) < 2) {
          compactEncounterAdjacent++;
        }
        if (
          (hasSafeNonDoorwayTile || (!hasSafeTile && hasNonDoorwayTile)) &&
          isAdjacentToCorridorTile(floor, altar.pos)
        ) {
          compactDoorwayThreshold++;
        }
        const enclosingRoom = floor.rooms.find(
          (r) => r.kind === 'altar' && pointInRoom(altar.pos, r),
        );
        if (
          hasCleanSafeRoom &&
          enclosingRoom !== undefined &&
          floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, enclosingRoom))
        ) {
          compactEncounterOccupiedWhenCleanExists++;
        }
      }
    };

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
            includeAltar: true,
            includeTraps: true,
          });
          const res = validateDungeonFloor(
            floor,
            useFloorProfile ? { requireBossHall: true } : undefined,
          );
          expect(res.ok).toBe(true);
          expect(res.errors).toEqual([]);
          expect(Array.isArray(floor.altars)).toBe(true);
          checkCompactSpacing(floor);
        }
      }
    }

    // Procedural 18x14 sweep (25 seeds x 5 floors x 2 modes = 250 compact floors)
    for (const useFloorProfile of [false, true]) {
      for (let i = 0; i < 25; i++) {
        const seed = (i + 1) * 5381 + 19;
        for (const floorIndex of [1, 2, 3, 4, 5]) {
          const floor = generateDungeonFloor(createTestRng(seed), {
            width: 18,
            height: 14,
            floorIndex,
            useFloorProfile,
            includeSanctuary: true,
            includeVault: true,
            includeAltar: true,
            includeTraps: true,
          });
          const res = validateDungeonFloor(
            floor,
            useFloorProfile ? { requireBossHall: true } : undefined,
          );
          expect(res.ok).toBe(true);
          expect(res.errors).toEqual([]);
          expect(Array.isArray(floor.altars)).toBe(true);
          checkCompactSpacing(floor);
        }
      }
    }

    // Standalone compact 18x14 sweep (200 floors) so tight 3x3/4x4 rooms heavily place altars
    let standaloneCompactPlaced = 0;
    for (let i = 0; i < 200; i++) {
      const useFloorProfile = i % 2 === 1;
      const floorIndex = (i % 5) + 1;
      const floor = generateDungeonFloor(createTestRng((i + 1) * 3571 + 19), {
        width: 18,
        height: 14,
        floorIndex,
        useFloorProfile,
        includeAltar: true,
      });
      const res = validateDungeonFloor(
        floor,
        useFloorProfile ? { requireBossHall: true } : undefined,
      );
      expect(res.ok).toBe(true);
      expect(res.errors).toEqual([]);
      if ((floor.altars?.length ?? 0) > 0) {
        standaloneCompactPlaced++;
      }
      checkCompactSpacing(floor);
    }
    expect(standaloneCompactPlaced).toBeGreaterThanOrEqual(180);

    // All 5 optional features combined (including Step 9.6 includeEliteTrial): Step 9.5 altar
    // output must remain bit-identical to includeEliteTrial: false and satisfy full spacing checks.
    for (let i = 0; i < 50; i++) {
      const seed = (i + 1) * 6133 + 7;
      const useFloorProfile = i % 2 === 1;
      const floorIndex = (i % 5) + 1;
      const withoutElite = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      const withElite = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
        includeTraps: true,
      });
      expect(
        validateDungeonFloor(
          withElite,
          useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
      ).toBe(true);
      expect(withElite.altars).toEqual(withoutElite.altars);
      checkCompactSpacing(withElite);
    }

    expect({
      compactEncounterAdjacent,
      compactDoorwayThreshold,
      compactEncounterOccupiedWhenCleanExists,
    }).toEqual({
      compactEncounterAdjacent: 0,
      compactDoorwayThreshold: 0,
      compactEncounterOccupiedWhenCleanExists: 0,
    });

    // Out-of-range / non-finite floorIndex values safely clamp AltarKind pools and remain valid
    for (const fi of [0, -3, Number.NaN, 6, 99]) {
      const floor = generateDungeonFloor(createTestRng(98765), {
        floorIndex: fi,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      const res = validateDungeonFloor(floor, { requireBossHall: true });
      expect(res.ok).toBe(true);
      expect(res.errors).toEqual([]);
      for (const altar of floor.altars ?? []) {
        expect(['vitality_pact', 'charge_pact', 'sight_pact']).toContain(altar.kind);
        expect(altar.hpCostPct).toBe(EXPECTED_HP_COST_BY_KIND[altar.kind]);
      }
    }
  });
});

describe('movePlayer altar interaction, priority ordering, and pure immutable markAltarUsed', () => {
  it('triggers outcome="altar" with altarId on stepping onto unused altar, validates mid-run, and becomes "moved" after markAltarUsed without mutating frozen inputs', () => {
    const base = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'altar' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        altars: [
          makeAltar({
            id: 'altar_f1_0',
            pos: { x: 7, y: 2 },
            kind: 'sight_pact',
            hpCostPct: 25,
          }),
        ],
      },
    );
    expect(validateDungeonFloor(deepFreeze(base)).ok).toBe(true);

    // Walk to (6, 2) just left of the altar
    let cur = base;
    for (let s = 0; s < 4; s++) {
      const step = movePlayer(deepFreeze(cur), 'right');
      expect(step.moved).toBe(true);
      expect(step.outcome).toBe('moved');
      cur = step.floor;
    }
    expect(cur.playerPos).toEqual({ x: 6, y: 2 });

    // Step onto unused altar at (7, 2)
    const beforeAltarFrozen = deepFreeze(cur);
    const stepOnAltar = movePlayer(beforeAltarFrozen, 'right');
    expect(stepOnAltar.moved).toBe(true);
    expect(stepOnAltar.outcome).toBe('altar');
    expect(stepOnAltar.altarId).toBe('altar_f1_0');
    expect(stepOnAltar.floor.playerPos).toEqual({ x: 7, y: 2 });
    expect(stepOnAltar.floor.visible[2 * base.width + 7]).toBe(true);
    expect(stepOnAltar.floor.explored[2 * base.width + 7]).toBe(true);
    expect(beforeAltarFrozen.playerPos).toEqual({ x: 6, y: 2 });

    // Default-mode validation rejects player standing on altar (outside spawn + player overlap);
    // mid-run allowPlayerOutsideSpawn: true passes cleanly!
    const defaultVal = validateDungeonFloor(stepOnAltar.floor);
    expect(defaultVal.ok).toBe(false);
    expect(
      defaultVal.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('altar') && e.includes('player'),
      ),
    ).toBe(true);
    expect(
      validateDungeonFloor(stepOnAltar.floor, { allowPlayerOutsideSpawn: true }).ok,
    ).toBe(true);

    // Pure immutable markAltarUsed
    const onAltarFrozen = deepFreeze(stepOnAltar.floor);
    const usedFloor = markAltarUsed(onAltarFrozen, 'altar_f1_0');
    expect(usedFloor).not.toBe(onAltarFrozen);
    expect(usedFloor.altars?.[0]?.used).toBe(true);
    expect(onAltarFrozen.altars?.[0]?.used).toBe(false);

    // Idempotent no-ops return exact reference identity
    const usedFrozen = deepFreeze(usedFloor);
    expect(markAltarUsed(usedFrozen, 'altar_f1_0')).toBe(usedFrozen);
    expect(markAltarUsed(usedFrozen, 'altar_unknown')).toBe(usedFrozen);

    const noAltarsFloor = deepFreeze(
      makeSyntheticFloor(['#####', '#..>#', '#####'], { x: 1, y: 1 }),
    );
    expect(markAltarUsed(noAltarsFloor, 'altar_f1_0')).toBe(noAltarsFloor);

    // Walking off and back onto the used altar returns 'moved' (no altarId)
    const stepOff = movePlayer(usedFrozen, 'left');
    expect(stepOff.outcome).toBe('moved');
    const reenterUsed = movePlayer(deepFreeze(stepOff.floor), 'right');
    expect(reenterUsed.moved).toBe(true);
    expect(reenterUsed.outcome).toBe('moved');
    expect(reenterUsed.altarId).toBeUndefined();
    expect(reenterUsed.floor.playerPos).toEqual({ x: 7, y: 2 });
  });

  it('enforces exact outcome priority: encounter/shrine/sanctuary/vault beat altar; altar beats stairs and trap; used altar falls through', () => {
    const base = makeSyntheticFloor(
      [
        '###########',
        '#.,,,,,,,>#',
        '###########',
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
            pos: { x: 7, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 5,
            resolved: false,
          },
        ],
        altars: [
          makeAltar({ id: 'a_shrine', pos: { x: 2, y: 1 } }),
          makeAltar({ id: 'a_sanc', pos: { x: 3, y: 1 } }),
          makeAltar({ id: 'a_vault', pos: { x: 4, y: 1 } }),
          makeAltar({ id: 'a_vs_trap', pos: { x: 5, y: 1 } }),
          makeAltar({ id: 'a_used_vs_trap', pos: { x: 6, y: 1 }, used: true }),
          makeAltar({ id: 'a_enc', pos: { x: 7, y: 1 } }),
          makeAltar({ id: 'a_vs_stairs', pos: { x: 9, y: 1 } }),
        ],
        traps: [
          makeTrap({ id: 't_5', pos: { x: 5, y: 1 } }),
          makeTrap({ id: 't_6', pos: { x: 6, y: 1 } }),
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
    expect(r4.outcome).toBe('altar');
    expect(r4.altarId).toBe('a_vs_trap');
    const r5 = movePlayer(r4.floor, 'right');
    expect(r5.outcome).toBe('trap');
    expect(r5.trapId).toBe('t_6');
    const r6 = movePlayer(r5.floor, 'right');
    expect(r6.moved).toBe(false);
    expect(r6.outcome).toBe('encounter');

    // Unused altar beats stairs_down; once used, stepping onto stairs returns 'stairs'
    const beforeStairs: DungeonFloor = { ...base, playerPos: { x: 8, y: 1 } };
    const rAltarStairs = movePlayer(beforeStairs, 'right');
    expect(rAltarStairs.outcome).toBe('altar');
    expect(rAltarStairs.altarId).toBe('a_vs_stairs');

    const usedOnStairs = markAltarUsed(beforeStairs, 'a_vs_stairs');
    const rUsedStairs = movePlayer(usedOnStairs, 'right');
    expect(rUsedStairs.outcome).toBe('stairs');
  });
});

describe('ASCII rendering for Blood-Pact Altars ("&")', () => {
  it('renders "&" for unused altars in full, visible fog, and explored fog; hides in hidden fog or once used', () => {
    const base = makeSyntheticFloor(
      [
        '############',
        '#..........#',
        '#.........>#',
        '############',
      ],
      { x: 1, y: 1 },
      {
        visionRadius: 2,
        altars: [makeAltar({ id: 'altar_vis', pos: { x: 5, y: 1 } })],
      },
    );

    // Full mode -> '&'
    expect(renderDungeonAscii(base, 'full').split('\n')[1]?.[5]).toBe('&');

    // Fog mode beyond visionRadius 2 -> hidden ' '
    const fogHidden = renderDungeonAscii(base, 'fog');
    expect(fogHidden).not.toContain('&');
    expect(fogHidden.split('\n')[1]?.[5]).toBe(' ');

    // Move right twice to (3, 1): altar at (5, 1) is now visible -> '&'
    let cur = movePlayer(base, 'right').floor;
    cur = movePlayer(cur, 'right').floor;
    expect(cur.visible[1 * cur.width + 5]).toBe(true);
    expect(renderDungeonAscii(cur, 'fog').split('\n')[1]?.[5]).toBe('&');

    // Move left back to (1, 1): altar at (5, 1) is explored but not visible -> '&'
    cur = movePlayer(cur, 'left').floor;
    cur = movePlayer(cur, 'left').floor;
    expect(cur.visible[1 * cur.width + 5]).toBe(false);
    expect(cur.explored[1 * cur.width + 5]).toBe(true);
    expect(renderDungeonAscii(cur, 'fog').split('\n')[1]?.[5]).toBe('&');

    // Marking altar used hides '&' in both explored fog (':') and full mode ('.')
    const used = markAltarUsed(cur, 'altar_vis');
    expect(renderDungeonAscii(used, 'fog').split('\n')[1]?.[5]).toBe(':');
    expect(renderDungeonAscii(used, 'full').split('\n')[1]?.[5]).toBe('.');
  });

  it('respects ASCII precedence: player/encounter/shrine/vault/stairs beat "&"; "&" beats "^", ".", ","', () => {
    const floor = makeSyntheticFloor(
      [
        '###########',
        '#.....,,,>#',
        '###########',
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
        altars: [
          makeAltar({ id: 'a_p', pos: { x: 1, y: 1 } }),
          makeAltar({ id: 'a_e', pos: { x: 2, y: 1 } }),
          makeAltar({ id: 'a_s', pos: { x: 3, y: 1 } }),
          makeAltar({ id: 'a_v', pos: { x: 4, y: 1 } }),
          makeAltar({ id: 'a_floor', pos: { x: 5, y: 1 } }),
          makeAltar({ id: 'a_corridor', pos: { x: 6, y: 1 } }),
          makeAltar({ id: 'a_trap', pos: { x: 7, y: 1 } }),
          makeAltar({ id: 'a_stairs', pos: { x: 9, y: 1 } }),
        ],
        traps: [makeTrap({ id: 't_7', pos: { x: 7, y: 1 } })],
      },
    );

    const row = renderDungeonAscii(floor, 'full').split('\n')[1]!;
    expect(row[1]).toBe('@');
    expect(row[2]).toBe('E');
    expect(row[3]).toBe('!');
    expect(row[4]).toBe('$');
    expect(row[5]).toBe('&');
    expect(row[6]).toBe('&');
    expect(row[7]).toBe('&');
    expect(row[8]).toBe(',');
    expect(row[9]).toBe('>');

    // Explored-but-not-currently-visible fog mode: static landmarks remain ('!'/'$'/'&'/'>'),
    // encounters stay hidden so an altar underneath an encounter shows '&', and '&' beats '^'/':'.
    const exploredOnlyFloor: DungeonFloor = {
      ...floor,
      visible: floor.tiles.map(() => false),
      explored: floor.tiles.map(() => true),
    };
    const fogRow = renderDungeonAscii(exploredOnlyFloor, 'fog').split('\n')[1]!;
    expect(fogRow[1]).toBe('&');
    expect(fogRow[2]).toBe('&');
    expect(fogRow[3]).toBe('!');
    expect(fogRow[4]).toBe('$');
    expect(fogRow[5]).toBe('&');
    expect(fogRow[6]).toBe('&');
    expect(fogRow[7]).toBe('&');
    expect(fogRow[8]).toBe(':');
    expect(fogRow[9]).toBe('>');
  });
});

describe('4F Corrode Tide altar protection (themes.ts)', () => {
  it('never floods any altar tile across 200 4F aqueduct floors with altars + traps + vaults + sanctuaries enabled', () => {
    let totalAltarsChecked = 0;
    let floodedAltars = 0;

    for (let i = 0; i < 200; i++) {
      const seed = (i + 1) * 5107 + 77;
      const floor = generateDungeonFloor(createTestRng(seed), {
        floorIndex: 4,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      expect(validateDungeonFloor(floor).ok).toBe(true);

      const tideMask = buildCorrodeTideMask(floor);
      expect(tideMask.length).toBe(floor.width * floor.height);

      for (const altar of floor.altars ?? []) {
        totalAltarsChecked++;
        if (tideMask[altar.pos.y * floor.width + altar.pos.x] === true) {
          floodedAltars++;
        }
      }
    }

    expect(totalAltarsChecked).toBeGreaterThanOrEqual(190);
    expect(floodedAltars).toBe(0);
  });

  it('actively switches an otherwise-flooded 4F tile to dry when an AltarNode is placed on it (non-vacuous proof)', () => {
    let verifiedNonVacuous = false;
    for (let i = 0; i < 20 && !verifiedNonVacuous; i++) {
      const floor = generateDungeonFloor(createTestRng((i + 1) * 3313 + 9), {
        floorIndex: 4,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
        includeTraps: true,
      });
      const baseMask = buildCorrodeTideMask(floor);
      const normalRoom = floor.rooms.find((r) => r.kind === 'normal');
      if (normalRoom === undefined) continue;

      const roomX: number = normalRoom.x;
      const roomY: number = normalRoom.y;
      const roomEndX: number = roomX + normalRoom.width;
      const roomEndY: number = roomY + normalRoom.height;
      for (let ty: number = roomY; ty < roomEndY; ty++) {
        for (let tx: number = roomX; tx < roomEndX; tx++) {
          const idx = ty * floor.width + tx;
          if (floor.tiles[idx] === 'floor' && baseMask[idx] === true) {
            const withAltar: DungeonFloor = {
              ...floor,
              rooms: floor.rooms.map((r) =>
                r.id === normalRoom.id ? { ...r, kind: 'altar' as const } : r,
              ),
              altars: [makeAltar({ id: 'altar_f4_probe', pos: { x: tx, y: ty } })],
            };
            const protectedMask = buildCorrodeTideMask(withAltar);
            expect(protectedMask[idx]).toBe(false);
            verifiedNonVacuous = true;
            break;
          }
        }
        if (verifiedNonVacuous) break;
      }
    }
    expect(verifiedNonVacuous).toBe(true);
  });
});

describe('validator negative tests for Blood-Pact Altars', () => {
  it('rejects non-array altars, null/non-object entries & pos, bad/prototype AltarKind, bad hpCostPct (0/9/41/15.5/NaN), empty/untrimmed/duplicate ids, non-boolean used, OOB/fractional/wall pos', () => {
    const base = generateDungeonFloor(createTestRng(77321), {
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeTraps: true,
    });
    expect(validateDungeonFloor(base).ok).toBe(true);
    const altar0 = base.altars![0]!;

    // 1. Non-array floor.altars
    const nonArrayRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        altars: {} as unknown as readonly AltarNode[],
      }),
    );
    expect(nonArrayRes.ok).toBe(false);
    expect(nonArrayRes.metrics.altarCount).toBe(0);
    expect(nonArrayRes.errors.some((e) => e.includes('must be an array'))).toBe(true);

    // 2. Null / non-object / array altar entries
    for (const badEntry of [null, undefined, 'bad_altar', 42, []]) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          altars: [badEntry as unknown as AltarNode],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.metrics.altarCount).toBe(0);
      expect(res.errors.some((e) => e.includes('not a valid object'))).toBe(true);
    }

    // 3. Invalid & prototype-key AltarKind
    for (const badKind of ['__proto__', 'constructor', 'toString', 'blood_pact', '']) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          altars: [{ ...altar0, kind: badKind as unknown as AltarKind }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('invalid kind'))).toBe(true);
    }

    // 4. Invalid hpCostPct (0, 9, 41, 15.5, NaN, Infinity) vs valid boundary (10, 40)
    for (const badPct of [0, 9, 41, 15.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          altars: [{ ...altar0, hpCostPct: badPct }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('invalid hpCostPct'))).toBe(true);
    }
    for (const okPct of [10, 40]) {
      expect(
        validateDungeonFloor(
          deepFreeze({
            ...base,
            altars: [{ ...altar0, hpCostPct: okPct }],
          }),
        ).ok,
      ).toBe(true);
    }

    // 5. Empty, whitespace, untrimmed, and duplicate IDs
    for (const badId of ['', '   ', ' altar_pad ']) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          altars: [{ ...altar0, id: badId }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('empty or untrimmed id'))).toBe(true);
    }

    const altarRoom = base.rooms.find((r) => r.kind === 'altar')!;
    const secondAltarPos: Point =
      altarRoom.x !== altar0.pos.x || altarRoom.y !== altar0.pos.y
        ? { x: altarRoom.x, y: altarRoom.y }
        : { x: altarRoom.x + 1, y: altarRoom.y };
    const dupIdRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        altars: [altar0, { ...altar0, pos: secondAltarPos }],
      }),
    );
    expect(dupIdRes.ok).toBe(false);
    expect(dupIdRes.errors.some((e) => e.includes('Duplicate altar id'))).toBe(true);

    // 6. Non-boolean used
    for (const badUsed of ['yes', 0, null, undefined]) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          altars: [{ ...altar0, used: badUsed as unknown as boolean }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('non-boolean used'))).toBe(true);
    }

    // 7. Null / non-object pos, OOB, fractional, and wall pos
    for (const badPosObj of [null, undefined, '1,2', 123, [1, 2]]) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          altars: [{ ...altar0, pos: badPosObj as unknown as Point }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('invalid pos'))).toBe(true);
    }

    for (const badPos of [
      { x: 1.5, y: 2 },
      { x: -1, y: 1 },
      { x: base.width, y: 1 },
      { x: 1, y: -1 },
      { x: 1, y: base.height },
      { x: Number.NaN, y: 1 },
    ]) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          altars: [{ ...altar0, pos: badPos }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('out of bounds'))).toBe(true);
    }

    const wallRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        altars: [{ ...altar0, pos: { x: 0, y: 0 } }],
      }),
    );
    expect(wallRes.ok).toBe(false);
    expect(wallRes.errors.some((e) => e.includes('not on a walkable tile'))).toBe(true);

    // 8. Walkable-but-unreachable altar tile
    const unreachableAltarFloor = makeSyntheticFloor(
      [
        '###############',
        '#...#...###...#',
        '#...,..>###...#',
        '#...#...###...#',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'altar' },
        ],
        altars: [makeAltar({ id: 'altar_unreachable', pos: { x: 12, y: 2 } })],
      },
    );
    const unreachRes = validateDungeonFloor(deepFreeze(unreachableAltarFloor));
    expect(unreachRes.ok).toBe(false);
    expect(
      unreachRes.errors.some(
        (e) => e.includes('altar "altar_unreachable"') && e.includes('unreachable from playerPos'),
      ),
    ).toBe(true);
  });

  it('rejects altars in spawnRoom/stairsRoom, overlapping shrine/vault/sanctuary/stairs/encounter/trap/altar, empty altar rooms, and orphan altars', () => {
    const base = generateDungeonFloor(createTestRng(20261130), {
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeTraps: true,
    });
    expect(validateDungeonFloor(base).ok).toBe(true);

    const spawnRoom = base.rooms.find((r) => r.kind === 'spawn')!;
    const stairsRoom = base.rooms.find((r) => r.kind === 'stairs')!;
    const shrine0 = base.shrines[0]!;
    const sanctuary0 = base.sanctuaries![0]!;
    const vault0 = base.vaults![0]!;
    const enc0 = base.encounters[0]!;
    const trap0 = base.traps![0]!;
    const altar0 = base.altars![0]!;

    const pickFreeInRoom = (room: Room, avoid: Point): Point =>
      room.x !== avoid.x || room.y !== avoid.y
        ? { x: room.x, y: room.y }
        : { x: room.x + 1, y: room.y };

    // 1. Altar in spawnRoom
    const inSpawnRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        altars: [makeAltar({ id: 'altar_in_spawn', pos: pickFreeInRoom(spawnRoom, base.playerPos) })],
      }),
    );
    expect(inSpawnRes.ok).toBe(false);
    expect(inSpawnRes.errors.some((e) => e.includes('inside the spawn room'))).toBe(true);

    // 2. Altar in stairsRoom
    const inStairsRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        altars: [makeAltar({ id: 'altar_in_stairs', pos: pickFreeInRoom(stairsRoom, base.stairsPos) })],
      }),
    );
    expect(inStairsRes.ok).toBe(false);
    expect(inStairsRes.errors.some((e) => e.includes('inside the stairs room'))).toBe(true);

    // 3. Overlaps with shrine, sanctuary, vault, stairs, encounter, trap, player
    for (const [label, pos, expectedSubstr] of [
      ['shrine', shrine0.pos, 'shrine'],
      ['sanctuary', sanctuary0.pos, 'sanctuary'],
      ['vault', vault0.pos, 'vault'],
      ['stairs', base.stairsPos, 'stairs'],
      ['encounter', enc0.pos, 'encounter'],
      ['trap', trap0.pos, 'trap'],
      ['player', base.playerPos, 'player'],
    ] as const) {
      const bad = validateDungeonFloor(
        deepFreeze({
          ...base,
          altars: [makeAltar({ id: `altar_on_${label}`, pos })],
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

    // 4. Two altars overlapping at same coordinate (and still caught even on playerPos with allowPlayerOutsideSpawn: true)
    const dupPosRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        altars: [altar0, makeAltar({ id: 'altar_dup_pos', pos: { ...altar0.pos } })],
      }),
    );
    expect(dupPosRes.ok).toBe(false);
    expect(
      dupPosRes.errors.some((e) => e.includes('Entity overlap') && e.includes('altar')),
    ).toBe(true);

    const twoAltarsOnPlayer = validateDungeonFloor(
      deepFreeze({
        ...base,
        playerPos: { ...altar0.pos },
        visible: computeVisible(
          base.width,
          base.height,
          base.tiles,
          altar0.pos,
          base.visionRadius,
        ),
        explored: base.tiles.map(() => true),
        altars: [altar0, makeAltar({ id: 'altar_second_on_player', pos: { ...altar0.pos } })],
      }),
      { allowPlayerOutsideSpawn: true },
    );
    expect(twoAltarsOnPlayer.ok).toBe(false);
    expect(
      twoAltarsOnPlayer.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('altar_second_on_player'),
      ),
    ).toBe(true);

    // 5. 'altar' room without AltarNode (empty altars or undefined altars)
    const emptyAltarRoomRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        altars: [],
      }),
    );
    expect(emptyAltarRoomRes.ok).toBe(false);
    expect(
      emptyAltarRoomRes.errors.some((e) => e.includes('no corresponding AltarNode')),
    ).toBe(true);

    const { altars: _omitted, ...withoutAltarsField } = base;
    const missingAltarsFieldRes = validateDungeonFloor(deepFreeze(withoutAltarsField));
    expect(missingAltarsFieldRes.ok).toBe(false);
    expect(
      missingAltarsFieldRes.errors.some((e) => e.includes('no corresponding AltarNode')),
    ).toBe(true);

    // 6. Orphan AltarNode placed outside any 'altar' room
    const noAltarRoomKinds = base.rooms.map((r) =>
      r.kind === 'altar' ? { ...r, kind: 'normal' as const } : r,
    );
    const orphanAltarRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        rooms: noAltarRoomKinds,
      }),
    );
    expect(orphanAltarRes.ok).toBe(false);
    expect(
      orphanAltarRes.errors.some((e) => e.includes('not placed inside any altar room')),
    ).toBe(true);
  });

  it('rejects an active trap blocking the sole path to an unused altar, and passes once the altar is used or the trap is disarmed/triggered', () => {
    // Room #2 ('altar') spans x=10..16, y=1..3 with center (11,2) reachable trap-free,
    // while an internal wall partition with sole doorway (13,2) holds an active trap sealing
    // off the unused altar at (15,2).
    const partitionedAltarFloor = makeSyntheticFloor(
      [
        '##################',
        '#...#...##...#...#',
        '#...,...,,...,...#',
        '#...#.>.##...#...#',
        '#...,...##########',
        '##################',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 4, center: { x: 6, y: 3 }, kind: 'stairs' },
          { id: 2, x: 10, y: 1, width: 7, height: 3, center: { x: 11, y: 2 }, kind: 'altar' },
        ],
        altars: [makeAltar({ id: 'altar_sealed', pos: { x: 15, y: 2 }, used: false })],
        traps: [makeTrap({ id: 'trap_altar_gate', pos: { x: 13, y: 2 } })],
      },
    );

    const blockedRes = validateDungeonFloor(deepFreeze(partitionedAltarFloor));
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.metrics.altarCount).toBe(1);
    expect(blockedRes.errors).toEqual([
      'Trap-free bypass violation: unused altar "altar_sealed" at (15, 2) is unreachable without stepping on an active trap',
    ]);

    // Passes once the altar is marked used (even while trap_altar_gate remains active)
    expect(
      validateDungeonFloor(markAltarUsed(partitionedAltarFloor, 'altar_sealed')).ok,
    ).toBe(true);

    // Passes once the trap is disarmed or triggered (even while altar remains unused)
    expect(
      validateDungeonFloor(markTrapDisarmed(partitionedAltarFloor, 'trap_altar_gate')).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markTrapTriggered(partitionedAltarFloor, 'trap_altar_gate')).ok,
    ).toBe(true);

    // Passes with explicit allowTrapOnCriticalPath: true opt-out
    expect(
      validateDungeonFloor(partitionedAltarFloor, { allowTrapOnCriticalPath: true }).ok,
    ).toBe(true);

    // Mid-run switched bypassOrigin: when playerPos stands on another active trap with
    // allowPlayerOutsideSpawn: true, the validator still catches trap_altar_gate sealing the altar!
    const playerOnOtherTrap: DungeonFloor = {
      ...partitionedAltarFloor,
      playerPos: { x: 8, y: 2 },
      visible: computeVisible(
        partitionedAltarFloor.width,
        partitionedAltarFloor.height,
        partitionedAltarFloor.tiles,
        { x: 8, y: 2 },
        partitionedAltarFloor.visionRadius,
      ),
      explored: partitionedAltarFloor.tiles.map(() => true),
      traps: [
        ...(partitionedAltarFloor.traps ?? []),
        makeTrap({ id: 'trap_under_player', pos: { x: 8, y: 2 } }),
      ],
    };
    const switchedBypassRes = validateDungeonFloor(deepFreeze(playerOnOtherTrap), {
      allowPlayerOutsideSpawn: true,
    });
    expect(switchedBypassRes.ok).toBe(false);
    expect(
      switchedBypassRes.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('altar_sealed'),
      ),
    ).toBe(true);
  });

  it('handles validator structural edge cases: multiple altars in one room, empty second altar room, corridor tile inside altar room, 1-room floor, string/negative hpCostPct', () => {
    const base = generateDungeonFloor(createTestRng(12345), {
      floorIndex: 2,
      includeAltar: true,
    });
    expect(validateDungeonFloor(base).ok).toBe(true);
    const altarRoom = base.rooms.find((r) => r.kind === 'altar')!;
    const altar0 = base.altars![0]!;

    // 1. Multiple distinct valid altars inside the same 'altar' room -> ok: true, altarCount: 2
    const secondPos: Point =
      altarRoom.x !== altar0.pos.x || altarRoom.y !== altar0.pos.y
        ? { x: altarRoom.x, y: altarRoom.y }
        : { x: altarRoom.x + 1, y: altarRoom.y };
    const twoInOneRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        encounters: base.encounters.filter(
          (e) => e.pos.x !== secondPos.x || e.pos.y !== secondPos.y,
        ),
        altars: [altar0, { ...altar0, id: 'altar_f2_1', pos: secondPos }],
      }),
    );
    expect(twoInOneRes.ok).toBe(true);
    expect(twoInOneRes.metrics.altarCount).toBe(2);

    // 2. Multiple 'altar' rooms where only one has an AltarNode -> ok: false
    const normalRoom = base.rooms.find((r) => r.kind === 'normal')!;
    const secondEmptyRoomRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        rooms: base.rooms.map((r) =>
          r.id === normalRoom.id ? { ...r, kind: 'altar' as const } : r,
        ),
      }),
    );
    expect(secondEmptyRoomRes.ok).toBe(false);
    expect(
      secondEmptyRoomRes.errors.some(
        (e) => e.includes(`Altar room #${normalRoom.id}`) && e.includes('no corresponding AltarNode'),
      ),
    ).toBe(true);

    // 3. Altar on a walkable 'corridor' tile inside an 'altar' room -> ok: true
    const corridorAltarFloor = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,..,..,.>.#',
        '#...#.....#...#',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'altar' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        altars: [makeAltar({ id: 'altar_on_corridor_tile', pos: { x: 7, y: 2 } })],
      },
    );
    expect(corridorAltarFloor.tiles[2 * corridorAltarFloor.width + 7]).toBe('corridor');
    expect(validateDungeonFloor(deepFreeze(corridorAltarFloor)).ok).toBe(true);

    // 4. Single-room ('spawn') floor with an altar -> rejected as orphan altar
    const oneRoomFloor = makeSyntheticFloor(
      [
        '#######',
        '#.....#',
        '#.....#',
        '#....>#',
        '#######',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 5, height: 3, center: { x: 3, y: 2 }, kind: 'spawn' },
        ],
        altars: [makeAltar({ id: 'altar_one_room', pos: { x: 4, y: 2 } })],
      },
    );
    const oneRoomRes = validateDungeonFloor(deepFreeze(oneRoomFloor));
    expect(oneRoomRes.ok).toBe(false);
    expect(
      oneRoomRes.errors.some((e) => e.includes('not placed inside any altar room')),
    ).toBe(true);

    // 5. String and negative hpCostPct rejected
    for (const badPct of ['20' as unknown as number, -20]) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          altars: [{ ...altar0, hpCostPct: badPct }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('invalid hpCostPct'))).toBe(true);
    }
  });
});

describe('runtime resilience & 500-seed 4F Corrode Tide + Altar + Trap invariants', () => {
  it('survives malformed runtime floor.altars in renderDungeonAscii, buildCorrodeTideMask, movePlayer, and markAltarUsed without throwing, and keeps advanceEncounters pure', () => {
    const base = generateDungeonFloor(createTestRng(4242), {
      floorIndex: 4,
      useFloorProfile: true,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeTraps: true,
    });

    const malformedAltarLists: readonly unknown[] = [
      {},
      [null],
      [{ id: 'bad_pos', pos: null, kind: 'vitality_pact', used: false, hpCostPct: 20 }],
      [{ id: 'oob_altar', pos: { x: -3, y: 999 }, kind: 'vitality_pact', used: false, hpCostPct: 20 }],
      [{ id: 'used_altar', pos: { x: base.playerPos.x, y: base.playerPos.y }, kind: 'vitality_pact', used: true, hpCostPct: 20 }],
    ];

    for (const malformed of malformedAltarLists) {
      const badFloor = {
        ...base,
        altars: malformed as unknown as readonly AltarNode[],
      };
      expect(() => renderDungeonAscii(badFloor, 'full')).not.toThrow();
      expect(() => renderDungeonAscii(badFloor, 'fog')).not.toThrow();
      const mask = buildCorrodeTideMask(badFloor);
      expect(mask.length).toBe(base.width * base.height);
      expect(() => movePlayer(badFloor, 'right')).not.toThrow();
      expect(() => markAltarUsed(badFloor, 'altar_f4_0')).not.toThrow();
    }

    // advanceEncounters preserves frozen floor.altars untouched while chasing encounters step
    const chasingFloor = deepFreeze({
      ...base,
      encounters: base.encounters.map((e, i) =>
        i === 0 ? { ...e, aiState: 'chasing' as const } : e,
      ),
    });
    const adv = advanceEncounters(chasingFloor);
    expect(adv.floor.altars).toBe(chasingFloor.altars);
  });

  it('preserves 4F dry+trap-free connectivity, room dry quotas, room-permutation invariance, and zero flooded altars/active-traps across 500 seeds with all features enabled', () => {
    let totalAltars = 0;
    let floodedAltars = 0;
    let floodedActiveTraps = 0;
    let disconnectedSafeFloors = 0;
    let disconnectedDryFloors = 0;
    let quotaViolations = 0;
    let permMismatches = 0;

    for (let seed = 1; seed <= 500; seed++) {
      const floor = generateDungeonFloor(createTestRng(seed * 6131 + 19), {
        floorIndex: 4,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      const mask = buildCorrodeTideMask(floor);
      if (seed <= 25) {
        const revMask = buildCorrodeTideMask({
          ...floor,
          rooms: [...floor.rooms].reverse(),
        });
        if (JSON.stringify(revMask) !== JSON.stringify(mask)) {
          permMismatches++;
        }
      }

      const w = floor.width;
      const h = floor.height;
      const activeTrapMask = new Uint8Array(w * h);
      for (const trap of floor.traps ?? []) {
        if (!trap.triggered && !trap.disarmed) {
          const idx = trap.pos.y * w + trap.pos.x;
          activeTrapMask[idx] = 1;
          if (mask[idx] === true) floodedActiveTraps++;
        }
      }
      for (const altar of floor.altars ?? []) {
        totalAltars++;
        if (mask[altar.pos.y * w + altar.pos.x] === true) floodedAltars++;
      }

      const checkConnected = (blockTraps: boolean): boolean => {
        const start = floor.playerPos.y * w + floor.playerPos.x;
        const vis = new Uint8Array(w * h);
        const queue = new Int32Array(w * h);
        let head = 0;
        let tail = 0;
        vis[start] = 1;
        queue[tail++] = start;
        const dx = [0, 1, 0, -1] as const;
        const dy = [-1, 0, 1, 0] as const;
        while (head < tail) {
          const c = queue[head++];
          if (c === undefined) break;
          const cx = c % w;
          const cy = Math.trunc(c / w);
          for (let d = 0; d < 4; d++) {
            const nx = cx + (dx[d] ?? 0);
            const ny = cy + (dy[d] ?? 0);
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
            const ni = ny * w + nx;
            if (
              vis[ni] === 1 ||
              floor.tiles[ni] === 'wall' ||
              mask[ni] === true ||
              (blockTraps && activeTrapMask[ni] === 1)
            ) {
              continue;
            }
            vis[ni] = 1;
            queue[tail++] = ni;
          }
        }
        for (let i = 0; i < w * h; i++) {
          if (
            floor.tiles[i] !== 'wall' &&
            mask[i] !== true &&
            !(blockTraps && activeTrapMask[i] === 1) &&
            vis[i] !== 1
          ) {
            return false;
          }
        }
        return true;
      };

      if (!checkConnected(true)) disconnectedSafeFloors++;
      if (!checkConnected(false)) disconnectedDryFloors++;

      for (const room of floor.rooms) {
        let walkable = 0;
        let dry = 0;
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            const idx = y * w + x;
            if (floor.tiles[idx] !== 'wall') {
              walkable++;
              if (mask[idx] !== true) dry++;
            }
          }
        }
        if (dry < Math.max(1, Math.ceil(walkable * 0.6))) {
          quotaViolations++;
        }
      }
    }

    expect(totalAltars).toBeGreaterThanOrEqual(480);
    expect({
      floodedAltars,
      floodedActiveTraps,
      disconnectedSafeFloors,
      disconnectedDryFloors,
      quotaViolations,
      permMismatches,
    }).toEqual({
      floodedAltars: 0,
      floodedActiveTraps: 0,
      disconnectedSafeFloors: 0,
      disconnectedDryFloors: 0,
      quotaViolations: 0,
      permMismatches: 0,
    });
  });
});
