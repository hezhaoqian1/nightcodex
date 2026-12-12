import { describe, expect, it } from 'vitest';
import * as dungeonModule from '../src/sim/dungeon';
import {
  advanceEncounters,
  alertEncountersNear,
  buildCorrodeTideMask,
  computeVisible,
  generateDungeonFloor,
  markEliteTrialResolved,
  markTrapDisarmed,
  markTrapTriggered,
  movePlayer,
  renderDungeonAscii,
  validateDungeonBatch,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import {
  countRoomDoorways,
  isBetterUnguardedVaultFallback,
  isBetterVaultSentinelDest,
} from '../src/sim/dungeon/generator';
import type {
  AltarNode,
  DungeonFloor,
  DungeonRng,
  EliteTrialKind,
  EliteTrialNode,
  EliteTrialRewardKind,
  EncounterNode,
  Point,
  Room,
  SanctuaryNode,
  ShrineNode,
  TileKind,
  TrapNode,
  VaultNode,
} from '../src/sim/dungeon';

/** Self-contained deterministic Mulberry32 PRNG for isolated elite trial tests. */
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

/**
 * Verifies Audit 98eef05c Defect 4 encounter eviction parity across Step 9.5 / 9.6 toggles:
 * exact encounter count & metadata preservation, bit-identical positions for every encounter
 * outside `evictedRooms`, and zero remaining unresolved non-boss residents inside `evictedRooms`.
 */
function hasEncounterEvictionParity(
  before: DungeonFloor,
  after: DungeonFloor,
  evictedRooms: readonly Room[],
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
      evictedRooms.some(
        (r) =>
          pointInRoom(b.pos, r) ||
          (before.tiles[b.pos.y * before.width + b.pos.x] === 'corridor' &&
            isCardinallyAdjacentToRoom(b.pos, r) &&
            countRoomDoorways(before.tiles, before.width, before.height, r) === 1),
      );
    if (!wasResident && (a.pos.x !== b.pos.x || a.pos.y !== b.pos.y)) {
      return false;
    }
    if (
      !a.resolved &&
      a.tier !== 'boss' &&
      evictedRooms.some((r) => pointInRoom(a.pos, r))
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

/**
 * Independently verifies that removing ALL interior tiles of `excludedRoom`
 * from `floor.tiles` still keeps `floor.playerPos` connected to `stairsPos`,
 * every shrine/sanctuary/vault/altar, and every other room's reachable tile.
 */
function isRoomIndependentlyStrictlyOptional(
  floor: DungeonFloor,
  excludedRoom: Room,
): boolean {
  const { width, height, tiles } = floor;
  const total = width * height;
  const blocked = new Uint8Array(total);
  for (let y = excludedRoom.y; y < excludedRoom.y + excludedRoom.height; y++) {
    for (let x = excludedRoom.x; x < excludedRoom.x + excludedRoom.width; x++) {
      blocked[y * width + x] = 1;
    }
  }

  const startIdx = floor.playerPos.y * width + floor.playerPos.x;
  if (blocked[startIdx] === 1 || tiles[startIdx] === undefined || tiles[startIdx] === 'wall') {
    return false;
  }

  const visited = new Uint8Array(total);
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

  const checkPt = (p: Point): boolean => visited[p.y * width + p.x] === 1;
  if (!checkPt(floor.stairsPos)) return false;
  for (const s of floor.shrines) if (!checkPt(s.pos)) return false;
  for (const s of floor.sanctuaries ?? []) if (!checkPt(s.pos)) return false;
  for (const v of floor.vaults ?? []) if (!checkPt(v.pos)) return false;
  for (const a of floor.altars ?? []) if (!checkPt(a.pos)) return false;

  for (const other of floor.rooms) {
    if (other.id === excludedRoom.id) continue;
    let reachedOther = false;
    for (let y = other.y; y < other.y + other.height && !reachedOther; y++) {
      for (let x = other.x; x < other.x + other.width && !reachedOther; x++) {
        const idx = y * width + x;
        if (tiles[idx] !== 'wall' && visited[idx] === 1) {
          reachedOther = true;
        }
      }
    }
    if (!reachedOther) return false;
  }

  return true;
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

/**
 * Independently verifies that removing BOTH all active traps AND all interior
 * tiles of every `'elite'` room still keeps `floor.playerPos` connected to
 * `stairsPos`, all non-elite mandatory POIs, and all non-elite rooms.
 */
function preservesIndependentJointTrapAndEliteBypass(floor: DungeonFloor): boolean {
  const { width, height, tiles } = floor;
  const total = width * height;
  const blocked = new Uint8Array(total);
  for (const trap of floor.traps ?? []) {
    if (!trap.triggered && !trap.disarmed) {
      blocked[trap.pos.y * width + trap.pos.x] = 1;
    }
  }
  const eliteRooms = floor.rooms.filter((r) => r.kind === 'elite');
  for (const room of eliteRooms) {
    for (let y = room.y; y < room.y + room.height; y++) {
      for (let x = room.x; x < room.x + room.width; x++) {
        blocked[y * width + x] = 1;
      }
    }
  }

  const startIdx = floor.playerPos.y * width + floor.playerPos.x;
  if (
    blocked[startIdx] === 1 ||
    tiles[startIdx] === undefined ||
    tiles[startIdx] === 'wall'
  ) {
    return false;
  }

  const visited = new Uint8Array(total);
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

  const checkPt = (p: Point): boolean => visited[p.y * width + p.x] === 1;
  if (!checkPt(floor.stairsPos)) return false;
  for (const s of floor.shrines) if (!checkPt(s.pos)) return false;
  for (const s of floor.sanctuaries ?? []) if (!checkPt(s.pos)) return false;
  for (const v of floor.vaults ?? []) if (!checkPt(v.pos)) return false;
  for (const a of floor.altars ?? []) {
    if (!a.used && !checkPt(a.pos)) return false;
  }
  for (const e of floor.encounters) {
    if (e.tier === 'boss' && !e.resolved && !checkPt(e.pos)) return false;
  }

  for (const other of floor.rooms) {
    if (other.kind === 'elite') continue;
    let reachedOther = false;
    for (let y = other.y; y < other.y + other.height && !reachedOther; y++) {
      for (let x = other.x; x < other.x + other.width && !reachedOther; x++) {
        const idx = y * width + x;
        if (tiles[idx] !== 'wall' && visited[idx] === 1) {
          reachedOther = true;
        }
      }
    }
    if (!reachedOther) return false;
  }

  return true;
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
    readonly eliteTrials?: readonly EliteTrialNode[];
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
    ...(options?.eliteTrials !== undefined ? { eliteTrials: options.eliteTrials } : {}),
    ...(options?.traps !== undefined ? { traps: options.traps } : {}),
    visionRadius,
    visible,
    explored: visible.slice(),
  };
}

function makeEliteTrial(
  overrides: Partial<EliteTrialNode> & { readonly id: string; readonly pos: Point },
): EliteTrialNode {
  return {
    id: overrides.id,
    pos: overrides.pos,
    kind: overrides.kind ?? 'iron_gauntlet',
    rewardKind: overrides.rewardKind ?? 'rare_relic',
    resolved: overrides.resolved ?? false,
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

const VALID_TRIAL_KINDS: readonly EliteTrialKind[] = [
  'iron_gauntlet',
  'ember_crucible',
  'echo_duel',
];
const VALID_REWARD_KINDS: readonly EliteTrialRewardKind[] = [
  'rare_relic',
  'high_bond_sigil',
];

describe('default-mode backward compatibility & zero RNG drift for Elite Trial Chamber', () => {
  it('re-exports markEliteTrialResolved from the dungeon barrel', () => {
    expect(typeof dungeonModule.markEliteTrialResolved).toBe('function');
  });

  it('omits floor.eliteTrials, assigns zero elite rooms, and produces byte-identical JSON when includeEliteTrial is omitted or false', () => {
    const seeds = Array.from({ length: 30 }, (_, i) => (i + 1) * 4099 + 13);

    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i]!;
      const floorIndex = (i % 5) + 1;
      const defaultFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      const explicitFalseFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
        includeEliteTrial: false,
      });

      expect(JSON.stringify(defaultFloor)).toBe(JSON.stringify(explicitFalseFloor));
      expect('eliteTrials' in defaultFloor).toBe(false);
      expect(defaultFloor.eliteTrials).toBeUndefined();
      expect('eliteTrials' in explicitFalseFloor).toBe(false);
      expect(explicitFalseFloor.eliteTrials).toBeUndefined();
      expect(defaultFloor.rooms.some((r) => r.kind === 'elite')).toBe(false);

      const res = validateDungeonFloor(defaultFloor);
      expect(res.ok).toBe(true);
      expect(res.metrics.eliteTrialCount).toBe(0);
      expect(res.metrics.roomKindCounts.elite).toBe(0);
    }

    const batch = validateDungeonBatch(seeds, (seed, idx) =>
      generateDungeonFloor(createTestRng(seed), { floorIndex: (idx % 5) + 1 }),
    );
    expect(batch.failedSeeds).toBe(0);
    expect(batch.eliteTrialCount).toEqual({ min: 0, max: 0, avg: 0 });
    expect(batch.roomKindTotals.elite).toBe(0);
  });

  it('consumes ZERO extra RNG and leaves all non-elite-trial fields bit-identical when includeEliteTrial: true (standalone and combined)', () => {
    for (const useFloorProfile of [false, true]) {
      for (let i = 0; i < 25; i++) {
        const seed = (i + 1) * 3571 + 41;
        const floorIndex = (i % 5) + 1;

        // 1. Combined with sanctuary + vault + altar (no traps)
        const rngWithout = createTestRng(seed);
        const rngWith = createTestRng(seed);
        const withoutTrial = generateDungeonFloor(rngWithout, {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
        });
        const withTrial = generateDungeonFloor(rngWith, {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
        });

        expect(rngWith.nextInt(0, 1_000_000)).toBe(rngWithout.nextInt(0, 1_000_000));
        expect(rngWith.nextFloat()).toBe(rngWithout.nextFloat());
        expect(Array.isArray(withTrial.eliteTrials)).toBe(true);

        const eliteRooms = withTrial.rooms.filter((r) => r.kind === 'elite');
        expect(eliteRooms.length).toBe(withTrial.eliteTrials?.length ?? 0);

        const {
          eliteTrials: _et,
          rooms: withRooms,
          encounters: _encWith,
          ...restWith
        } = withTrial;
        const {
          rooms: withoutRooms,
          encounters: _encWithout,
          ...restWithout
        } = withoutTrial;
        expect(JSON.stringify(restWith)).toBe(JSON.stringify(restWithout));
        expect(hasEncounterEvictionParity(withoutTrial, withTrial, eliteRooms)).toBe(true);
        expect(
          JSON.stringify(
            withRooms.map((r) =>
              r.kind === 'elite' ? { ...r, kind: 'normal' as const } : r,
            ),
          ),
        ).toBe(JSON.stringify(withoutRooms));

        // 2. Combined with sanctuary + vault + altar + traps
        const rngTrapsWithout = createTestRng(seed);
        const rngTrapsWith = createTestRng(seed);
        const trappedWithout = generateDungeonFloor(rngTrapsWithout, {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeTraps: true,
        });
        const trappedWith = generateDungeonFloor(rngTrapsWith, {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeTraps: true,
          includeEliteTrial: true,
        });

        expect(rngTrapsWith.nextInt(0, 1_000_000)).toBe(
          rngTrapsWithout.nextInt(0, 1_000_000),
        );
        expect(rngTrapsWith.nextFloat()).toBe(rngTrapsWithout.nextFloat());
        const {
          eliteTrials: _tet,
          traps: _ttWith,
          rooms: trRoomsWith,
          encounters: _trEncWith,
          ...trRestWith
        } = trappedWith;
        const {
          traps: _ttWithout,
          rooms: trRoomsWithout,
          encounters: _trEncWithout,
          ...trRestWithout
        } = trappedWithout;
        expect(JSON.stringify(trRestWith)).toBe(JSON.stringify(trRestWithout));
        expect(
          hasEncounterEvictionParity(
            trappedWithout,
            trappedWith,
            trRoomsWith.filter((r) => r.kind === 'elite'),
          ),
        ).toBe(true);
        expect(
          JSON.stringify(
            trRoomsWith.map((r) =>
              r.kind === 'elite' ? { ...r, kind: 'normal' as const } : r,
            ),
          ),
        ).toBe(JSON.stringify(trRoomsWithout));

        // 3. Standalone includeEliteTrial: true
        const rngSoloWithout = createTestRng(seed);
        const rngSoloWith = createTestRng(seed);
        const soloWithout = generateDungeonFloor(rngSoloWithout, {
          floorIndex,
          useFloorProfile,
        });
        const soloWith = generateDungeonFloor(rngSoloWith, {
          floorIndex,
          useFloorProfile,
          includeEliteTrial: true,
        });
        expect(rngSoloWith.nextInt(0, 1_000_000)).toBe(
          rngSoloWithout.nextInt(0, 1_000_000),
        );
        expect(rngSoloWith.nextFloat()).toBe(rngSoloWithout.nextFloat());
        const {
          eliteTrials: _set,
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
          hasEncounterEvictionParity(
            soloWithout,
            soloWith,
            soloRoomsWith.filter((r) => r.kind === 'elite'),
          ),
        ).toBe(true);
        expect(
          JSON.stringify(
            soloRoomsWith.map((r) =>
              r.kind === 'elite' ? { ...r, kind: 'normal' as const } : r,
            ),
          ),
        ).toBe(JSON.stringify(soloRoomsWithout));
      }
    }
  });

  it('spaces off-center Tier 2/3 fallback (legacy) or post-eviction centered (profiled) elite trials at manhattan >= 2 from encounters when room.center is occupied', () => {
    const manhattan = (a: Point, b: Point): number =>
      Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

    for (const [seed, floorIndex, useFloorProfile] of [
      [110883, 4, false],
      // Replaced seed 237 whose 3F room allocation shifted under Audit 7384 #1/#4/#5;
      // seed 312 exercises a 3F profiled elite room whose room.center is occupied by an
      // in-room resident prior to Step 9.6 eviction, then cleanly centered by 7384 #5.
      [312, 3, true],
    ] as const) {
      const preTrialFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      const floor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
        includeEliteTrial: true,
      });
      expect(
        validateDungeonFloor(
          floor,
          useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
      ).toBe(true);
      const trial = floor.eliteTrials?.[0];
      expect(trial).toBeDefined();
      const eliteRoom = floor.rooms.find((r) => r.kind === 'elite');
      expect(eliteRoom).toBeDefined();
      if (trial !== undefined && eliteRoom !== undefined) {
        expect(
          preTrialFloor.encounters.some(
            (e) =>
              !e.resolved &&
              e.pos.x === eliteRoom.center.x &&
              e.pos.y === eliteRoom.center.y,
          ),
        ).toBe(true);
        expect(
          floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, eliteRoom)),
        ).toBe(false);
        if (useFloorProfile) {
          // Audit 7384 #5: profiled floors evaluate centering post-eviction, so evicting
          // the resident sitting on room.center frees room.center cleanly at manhattan >= 2.
          expect(
            preTrialFloor.encounters.every(
              (e) =>
                e.resolved ||
                e.pos.x !== eliteRoom.center.x ||
                e.pos.y !== eliteRoom.center.y ||
                (e.tier !== 'boss' && pointInRoom(e.pos, eliteRoom)),
            ),
          ).toBe(true);
          expect(trial.pos).toEqual(eliteRoom.center);
        } else {
          // Legacy mode preserves pre-eviction off-center Tier 2/3 fallback
          expect(
            trial.pos.x !== eliteRoom.center.x || trial.pos.y !== eliteRoom.center.y,
          ).toBe(true);
        }
        for (const enc of floor.encounters) {
          if (!enc.resolved) {
            expect(manhattan(trial.pos, enc.pos)).toBeGreaterThanOrEqual(2);
          }
        }
        expect(isAdjacentToCorridorTile(floor, trial.pos)).toBe(false);
      }
    }

    // Even when room.center is unoccupied, an adjacent encounter (manhattan === 1)
    // must steer Step 9.6 off-center to a safe non-doorway interior tile and evict resident encounters.
    const preFreeCenterFloor = generateDungeonFloor(createTestRng(166316), {
      floorIndex: 1,
      useFloorProfile: false,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeTraps: true,
    });
    const freeCenterEncFloor = generateDungeonFloor(createTestRng(166316), {
      floorIndex: 1,
      useFloorProfile: false,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeTraps: true,
      includeEliteTrial: true,
    });
    expect(validateDungeonFloor(freeCenterEncFloor).ok).toBe(true);
    const freeCenterTrial = freeCenterEncFloor.eliteTrials?.[0];
    const freeCenterRoom = freeCenterEncFloor.rooms.find((r) => r.kind === 'elite');
    expect(freeCenterTrial).toBeDefined();
    expect(freeCenterRoom).toBeDefined();
    if (freeCenterTrial !== undefined && freeCenterRoom !== undefined) {
      expect(
        preFreeCenterFloor.encounters.some(
          (e) =>
            !e.resolved &&
            e.pos.x === freeCenterRoom.center.x &&
            e.pos.y === freeCenterRoom.center.y,
        ),
      ).toBe(false);
      expect(
        preFreeCenterFloor.encounters.some(
          (e) => !e.resolved && manhattan(freeCenterRoom.center, e.pos) === 1,
        ),
      ).toBe(true);
      expect(
        freeCenterEncFloor.encounters.some(
          (e) => !e.resolved && pointInRoom(e.pos, freeCenterRoom),
        ),
      ).toBe(false);
      expect(
        freeCenterTrial.pos.x !== freeCenterRoom.center.x ||
          freeCenterTrial.pos.y !== freeCenterRoom.center.y,
      ).toBe(true);
      expect(isAdjacentToCorridorTile(freeCenterEncFloor, freeCenterTrial.pos)).toBe(
        false,
      );
      for (const enc of freeCenterEncFloor.encounters) {
        if (!enc.resolved) {
          expect(manhattan(freeCenterTrial.pos, enc.pos)).toBeGreaterThanOrEqual(2);
        }
      }
    }
  });
});

describe('1000-seed Elite Trial Chamber sweep (500 legacy + 500 five-floor profiles)', () => {
  const LEGACY_SEEDS: readonly number[] = Array.from(
    { length: 500 },
    (_, i) => (i + 1) * 7919 + 17,
  );
  const PROFILE_SEEDS: readonly number[] = Array.from(
    { length: 500 },
    (_, i) => (i + 501) * 7919 + 31,
  );

  it('passes 1000/1000 floors with all features combined: 0 critical-path-blocking elite rooms, 0 overlaps, 0 doorway traps, 100% trap-free & joint trap+elite-free bypass, encounter spacing >= 2, non-doorway placement, determinism, and all 3 trial kinds + 2 reward kinds on every floor 1..5', () => {
    let totalFloorsChecked = 0;
    let floorsWithTrial = 0;
    let blockingEliteRooms = 0;
    let jointTrapEliteBypassViolations = 0;
    let eliteDoorwayTraps = 0;
    let encounterAdjacentTrials = 0;
    let doorwayThresholdTrials = 0;
    const manhattan = (a: Point, b: Point): number =>
      Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    const trialSignatures = new Set<string>();
    const kindsByFloor: Record<number, Set<EliteTrialKind>> = {
      1: new Set<EliteTrialKind>(),
      2: new Set<EliteTrialKind>(),
      3: new Set<EliteTrialKind>(),
      4: new Set<EliteTrialKind>(),
      5: new Set<EliteTrialKind>(),
    };
    const rewardsByFloor: Record<number, Set<EliteTrialRewardKind>> = {
      1: new Set<EliteTrialRewardKind>(),
      2: new Set<EliteTrialRewardKind>(),
      3: new Set<EliteTrialRewardKind>(),
      4: new Set<EliteTrialRewardKind>(),
      5: new Set<EliteTrialRewardKind>(),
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
          includeEliteTrial: true,
        });

      const validationOpts = useFloorProfile ? { requireBossHall: true } : undefined;
      const report = validateDungeonBatch(seeds, generate, validationOpts);

      expect(report.totalSeeds).toBe(500);
      expect(report.failedSeeds).toBe(0);
      expect(report.passedSeeds).toBe(500);
      expect(report.firstFailures).toEqual([]);
      expect(report.eliteTrialCount.max).toBeLessThanOrEqual(1);
      expect(report.roomKindTotals.elite).toBeGreaterThanOrEqual(350);

      for (let i = 0; i < seeds.length; i++) {
        const seed = seeds[i]!;
        const floorIndex = (i % 5) + 1;
        const floor = generate(seed, i);
        totalFloorsChecked++;

        if (i < 25) {
          const rerun = generate(seed, i);
          expect(JSON.stringify(rerun)).toBe(JSON.stringify(floor));
        }

        const eliteTrials = floor.eliteTrials;
        expect(eliteTrials).toBeDefined();
        if (eliteTrials === undefined) continue;
        expect(eliteTrials.length).toBeLessThanOrEqual(1);

        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn')!;
        const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs')!;
        const eliteRooms = floor.rooms.filter((r) => r.kind === 'elite');
        expect(eliteRooms.length).toBe(eliteTrials.length);

        const occupiedKeys = new Set<string>([
          `${floor.playerPos.x},${floor.playerPos.y}`,
          `${floor.stairsPos.x},${floor.stairsPos.y}`,
        ]);
        for (const s of floor.shrines) occupiedKeys.add(`${s.pos.x},${s.pos.y}`);
        for (const s of floor.sanctuaries ?? []) occupiedKeys.add(`${s.pos.x},${s.pos.y}`);
        for (const v of floor.vaults ?? []) occupiedKeys.add(`${v.pos.x},${v.pos.y}`);
        for (const a of floor.altars ?? []) occupiedKeys.add(`${a.pos.x},${a.pos.y}`);
        for (const e of floor.encounters) occupiedKeys.add(`${e.pos.x},${e.pos.y}`);
        for (const t of floor.traps ?? []) occupiedKeys.add(`${t.pos.x},${t.pos.y}`);

        const trapFreeReachable = computeIndependentTrapFreeReachable(floor);
        if (!preservesIndependentJointTrapAndEliteBypass(floor)) {
          jointTrapEliteBypassViolations++;
        }

        for (const trial of eliteTrials) {
          floorsWithTrial++;
          expect(trial.id).toBe(`elite_trial_f${floorIndex}_0`);
          expect(trial.resolved).toBe(false);
          expect(VALID_TRIAL_KINDS).toContain(trial.kind);
          expect(VALID_REWARD_KINDS).toContain(trial.rewardKind);
          expect(floor.tiles[trial.pos.y * floor.width + trial.pos.x]).toBe('floor');
          expect(pointInRoom(trial.pos, spawnRoom)).toBe(false);
          expect(pointInRoom(trial.pos, stairsRoom)).toBe(false);
          expect(occupiedKeys.has(`${trial.pos.x},${trial.pos.y}`)).toBe(false);

          for (const enc of floor.encounters) {
            if (!enc.resolved && manhattan(trial.pos, enc.pos) < 2) {
              encounterAdjacentTrials++;
              break;
            }
          }

          const enclosingRoom = eliteRooms.find((r) => pointInRoom(trial.pos, r));
          expect(enclosingRoom).toBeDefined();
          if (enclosingRoom !== undefined) {
            // Core topological guarantee: removing the elite room keeps spawn connected
            // to stairs, every shrine/sanctuary/vault/altar, and every other room!
            if (!isRoomIndependentlyStrictlyOptional(floor, enclosingRoom)) {
              blockingEliteRooms++;
            }
            let hasNonDoorwayInteriorTile = false;
            for (
              let ry = enclosingRoom.y;
              ry < enclosingRoom.y + enclosingRoom.height && !hasNonDoorwayInteriorTile;
              ry++
            ) {
              for (
                let rx = enclosingRoom.x;
                rx < enclosingRoom.x + enclosingRoom.width && !hasNonDoorwayInteriorTile;
                rx++
              ) {
                const candidatePt: Point = { x: rx, y: ry };
                if (
                  floor.tiles[ry * floor.width + rx] === 'floor' &&
                  !isAdjacentToCorridorTile(floor, candidatePt)
                ) {
                  hasNonDoorwayInteriorTile = true;
                }
              }
            }
            if (hasNonDoorwayInteriorTile && isAdjacentToCorridorTile(floor, trial.pos)) {
              doorwayThresholdTrials++;
            }
            expect(
              floor.shrines.some((s) => pointInRoom(s.pos, enclosingRoom)),
            ).toBe(false);
            expect(
              (floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, enclosingRoom)),
            ).toBe(false);
            expect(
              (floor.vaults ?? []).some((v) => pointInRoom(v.pos, enclosingRoom)),
            ).toBe(false);
            expect(
              (floor.altars ?? []).some((a) => pointInRoom(a.pos, enclosingRoom)),
            ).toBe(false);
            for (const trap of floor.traps ?? []) {
              if (isCardinallyAdjacentToRoom(trap.pos, enclosingRoom)) {
                eliteDoorwayTraps++;
              }
            }
          }

          expect(trapFreeReachable[trial.pos.y * floor.width + trial.pos.x]).toBe(1);

          kindsByFloor[floorIndex]!.add(trial.kind);
          rewardsByFloor[floorIndex]!.add(trial.rewardKind);
          trialSignatures.add(
            `${trial.pos.x},${trial.pos.y}:${trial.kind}:${trial.rewardKind}`,
          );
        }
      }
    };

    verifyBatch(LEGACY_SEEDS, false);
    verifyBatch(PROFILE_SEEDS, true);

    expect(totalFloorsChecked).toBe(1000);
    expect(floorsWithTrial).toBeGreaterThanOrEqual(750);
    expect({
      blockingEliteRooms,
      jointTrapEliteBypassViolations,
      eliteDoorwayTraps,
      encounterAdjacentTrials,
      doorwayThresholdTrials,
    }).toEqual({
      blockingEliteRooms: 0,
      jointTrapEliteBypassViolations: 0,
      eliteDoorwayTraps: 0,
      encounterAdjacentTrials: 0,
      doorwayThresholdTrials: 0,
    });
    expect(trialSignatures.size).toBeGreaterThanOrEqual(400);

    for (const fi of [1, 2, 3, 4, 5]) {
      expect(kindsByFloor[fi]!.size).toBe(3);
      expect(rewardsByFloor[fi]!.size).toBe(2);
    }
  });

  it('achieves >=95% placement rate when standalone includeEliteTrial: true is enabled across 200 seeds', () => {
    let placed = 0;
    let encAdjacent = 0;
    let doorwayThreshold = 0;
    const manhattan = (a: Point, b: Point): number =>
      Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    for (let i = 0; i < 200; i++) {
      const floor = generateDungeonFloor(createTestRng((i + 1) * 9973 + 23), {
        floorIndex: (i % 5) + 1,
        useFloorProfile: i >= 100,
        includeEliteTrial: true,
      });
      const res = validateDungeonFloor(
        floor,
        i >= 100 ? { requireBossHall: true } : undefined,
      );
      expect(res.ok).toBe(true);
      if ((floor.eliteTrials?.length ?? 0) === 1) {
        placed++;
        const trial = floor.eliteTrials![0]!;
        const eliteRoom = floor.rooms.find((r) => r.kind === 'elite')!;
        expect(isRoomIndependentlyStrictlyOptional(floor, eliteRoom)).toBe(true);
        if (
          floor.encounters.some((e) => !e.resolved && manhattan(trial.pos, e.pos) < 2)
        ) {
          encAdjacent++;
        }
        let hasNonDoorway = false;
        for (let ry = eliteRoom.y; ry < eliteRoom.y + eliteRoom.height && !hasNonDoorway; ry++) {
          for (let rx = eliteRoom.x; rx < eliteRoom.x + eliteRoom.width && !hasNonDoorway; rx++) {
            if (
              floor.tiles[ry * floor.width + rx] === 'floor' &&
              !isAdjacentToCorridorTile(floor, { x: rx, y: ry })
            ) {
              hasNonDoorway = true;
            }
          }
        }
        if (hasNonDoorway && isAdjacentToCorridorTile(floor, trial.pos)) {
          doorwayThreshold++;
        }
      }
    }
    expect(placed).toBeGreaterThanOrEqual(190);
    expect(encAdjacent).toBe(0);
    expect(doorwayThreshold).toBe(0);
  });
});

describe('compact 18x14, out-of-range floors, and pathological constant-RNG resilience', () => {
  it('passes 100% on compact 18x14 maps with constant zeroRng / maxRng and procedural seeds, gracefully emitting [] when no strictly-optional side room exists', () => {
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };
    let sawGracefulEmpty = false;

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
            includeEliteTrial: true,
          });
          const res = validateDungeonFloor(
            floor,
            useFloorProfile ? { requireBossHall: true } : undefined,
          );
          expect(res.ok).toBe(true);
          expect(res.errors).toEqual([]);
          expect(Array.isArray(floor.eliteTrials)).toBe(true);
          if (floor.eliteTrials?.length === 0) {
            sawGracefulEmpty = true;
          }
          for (const room of floor.rooms) {
            if (room.kind === 'elite') {
              expect(isRoomIndependentlyStrictlyOptional(floor, room)).toBe(true);
            }
          }
          expect(preservesIndependentJointTrapAndEliteBypass(floor)).toBe(true);
        }
      }
    }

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
            includeEliteTrial: true,
          });
          const res = validateDungeonFloor(
            floor,
            useFloorProfile ? { requireBossHall: true } : undefined,
          );
          expect(res.ok).toBe(true);
          expect(res.errors).toEqual([]);
          expect(Array.isArray(floor.eliteTrials)).toBe(true);
          if (floor.eliteTrials?.length === 0) {
            sawGracefulEmpty = true;
          }
          for (const room of floor.rooms) {
            if (room.kind === 'elite') {
              expect(isRoomIndependentlyStrictlyOptional(floor, room)).toBe(true);
            }
          }
          expect(preservesIndependentJointTrapAndEliteBypass(floor)).toBe(true);
        }
      }
    }

    // Explicit minimal targetRooms: 5 on cramped 18x14 with all POIs enabled stays 100% valid with 0 RNG drift
    let sawCompactFiveRoomEmpty = false;
    for (let i = 0; i < 20; i++) {
      const seed = (i + 1) * 4127 + 5;
      const floorIndex = (i % 5) + 1;
      const rngWithout = createTestRng(seed);
      const rngWith = createTestRng(seed);
      generateDungeonFloor(rngWithout, {
        width: 18,
        height: 14,
        targetRooms: 5,
        floorIndex,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      const floor = generateDungeonFloor(rngWith, {
        width: 18,
        height: 14,
        targetRooms: 5,
        floorIndex,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
        includeEliteTrial: true,
      });
      expect(rngWith.nextInt(0, 1_000_000)).toBe(rngWithout.nextInt(0, 1_000_000));
      const res = validateDungeonFloor(floor);
      expect(res.ok).toBe(true);
      expect(res.errors).toEqual([]);
      expect(Array.isArray(floor.eliteTrials)).toBe(true);
      if (floor.eliteTrials?.length === 0) {
        sawCompactFiveRoomEmpty = true;
      }
      for (const room of floor.rooms) {
        if (room.kind === 'elite') {
          expect(isRoomIndependentlyStrictlyOptional(floor, room)).toBe(true);
        }
      }
      expect(preservesIndependentJointTrapAndEliteBypass(floor)).toBe(true);
    }
    expect(sawCompactFiveRoomEmpty).toBe(true);

    // Minimal 5-room cramped floor with all POIs enabled exercises graceful empty fallback
    expect(sawGracefulEmpty).toBe(true);

    // Out-of-range / non-finite floorIndex values safely clamp pools and stay valid
    for (const fi of [0, -3, Number.NaN, 6, 99]) {
      const floor = generateDungeonFloor(createTestRng(98765), {
        floorIndex: fi,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
        includeEliteTrial: true,
      });
      const res = validateDungeonFloor(floor, { requireBossHall: true });
      expect(res.ok).toBe(true);
      expect(res.errors).toEqual([]);
      for (const trial of floor.eliteTrials ?? []) {
        expect(VALID_TRIAL_KINDS).toContain(trial.kind);
        expect(VALID_REWARD_KINDS).toContain(trial.rewardKind);
      }
    }
  });
});

describe('movePlayer elite trial interaction, priority ordering, and pure immutable markEliteTrialResolved', () => {
  it('triggers outcome="elite_trial" with eliteTrialId on stepping onto unresolved trial, validates mid-run, and falls through to "moved" after markEliteTrialResolved without mutating frozen inputs', () => {
    // Valid side-branch topology: spawn (id 0) connects directly to stairs (id 1) along row 2,
    // and branches south into optional side chamber elite room (id 2) at y=5..7.
    const base = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '#######,#######',
        '#####.....#####',
        '#####.....#####',
        '#####.....#####',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'normal' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
          { id: 3, x: 5, y: 5, width: 5, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
        ],
        eliteTrials: [
          makeEliteTrial({
            id: 'elite_trial_f1_0',
            pos: { x: 7, y: 6 },
            kind: 'echo_duel',
            rewardKind: 'high_bond_sigil',
          }),
        ],
      },
    );
    expect(validateDungeonFloor(deepFreeze(base)).ok).toBe(true);

    // Walk to (7, 5) just above the elite trial node
    let cur = base;
    for (let s = 0; s < 5; s++) {
      const step = movePlayer(deepFreeze(cur), 'right');
      expect(step.moved).toBe(true);
      expect(step.outcome).toBe('moved');
      cur = step.floor;
    }
    for (let s = 0; s < 3; s++) {
      const step = movePlayer(deepFreeze(cur), 'down');
      expect(step.moved).toBe(true);
      expect(step.outcome).toBe('moved');
      cur = step.floor;
    }
    expect(cur.playerPos).toEqual({ x: 7, y: 5 });

    // Step onto unresolved elite trial at (7, 6)
    const beforeTrialFrozen = deepFreeze(cur);
    const stepOnTrial = movePlayer(beforeTrialFrozen, 'down');
    expect(stepOnTrial.moved).toBe(true);
    expect(stepOnTrial.outcome).toBe('elite_trial');
    expect(stepOnTrial.eliteTrialId).toBe('elite_trial_f1_0');
    expect(stepOnTrial.floor.playerPos).toEqual({ x: 7, y: 6 });
    expect(stepOnTrial.floor.visible[6 * base.width + 7]).toBe(true);
    expect(stepOnTrial.floor.explored[6 * base.width + 7]).toBe(true);
    expect(beforeTrialFrozen.playerPos).toEqual({ x: 7, y: 5 });

    // Default-mode validation rejects player standing on elite trial (outside spawn + player overlap);
    // mid-run allowPlayerOutsideSpawn: true passes cleanly (even though player is inside elite room!).
    const defaultVal = validateDungeonFloor(stepOnTrial.floor);
    expect(defaultVal.ok).toBe(false);
    expect(
      defaultVal.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('elite trial') && e.includes('player'),
      ),
    ).toBe(true);
    expect(
      validateDungeonFloor(stepOnTrial.floor, { allowPlayerOutsideSpawn: true }).ok,
    ).toBe(true);

    // Pure immutable markEliteTrialResolved
    const onTrialFrozen = deepFreeze(stepOnTrial.floor);
    const resolvedFloor = markEliteTrialResolved(onTrialFrozen, 'elite_trial_f1_0');
    expect(resolvedFloor).not.toBe(onTrialFrozen);
    expect(resolvedFloor.eliteTrials?.[0]?.resolved).toBe(true);
    expect(onTrialFrozen.eliteTrials?.[0]?.resolved).toBe(false);

    // Idempotent no-ops return exact reference identity
    const resolvedFrozen = deepFreeze(resolvedFloor);
    expect(markEliteTrialResolved(resolvedFrozen, 'elite_trial_f1_0')).toBe(resolvedFrozen);
    expect(markEliteTrialResolved(resolvedFrozen, 'elite_trial_unknown')).toBe(resolvedFrozen);

    const noTrialsFloor = deepFreeze(
      makeSyntheticFloor(['#####', '#..>#', '#####'], { x: 1, y: 1 }),
    );
    expect(markEliteTrialResolved(noTrialsFloor, 'elite_trial_f1_0')).toBe(noTrialsFloor);

    // Stepping off and back onto the resolved elite trial returns 'moved' (no eliteTrialId)
    const stepOff = movePlayer(resolvedFrozen, 'up');
    expect(stepOff.outcome).toBe('moved');
    const reenterResolved = movePlayer(deepFreeze(stepOff.floor), 'down');
    expect(reenterResolved.moved).toBe(true);
    expect(reenterResolved.outcome).toBe('moved');
    expect(reenterResolved.eliteTrialId).toBeUndefined();
    expect(reenterResolved.floor.playerPos).toEqual({ x: 7, y: 6 });
  });

  it('enforces exact outcome priority: encounter > shrine > sanctuary > vault > altar > elite_trial > stairs > trap > moved', () => {
    const base = makeSyntheticFloor(
      [
        '############',
        '#.,,,,,,,,>#',
        '############',
      ],
      { x: 1, y: 1 },
      {
        shrines: [{ id: 'shrine_0', pos: { x: 2, y: 1 }, claimed: false }],
        sanctuaries: [{ id: 'sanc_0', pos: { x: 3, y: 1 }, used: false }],
        vaults: [{ id: 'vault_0', pos: { x: 4, y: 1 }, opened: false, alertRadius: 5 }],
        altars: [makeAltar({ id: 'altar_0', pos: { x: 5, y: 1 } })],
        encounters: [
          {
            id: 'enc_0',
            speciesId: 'wild_corrode_01',
            pos: { x: 8, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 5,
            resolved: false,
          },
        ],
        eliteTrials: [
          makeEliteTrial({ id: 'et_shrine', pos: { x: 2, y: 1 } }),
          makeEliteTrial({ id: 'et_sanc', pos: { x: 3, y: 1 } }),
          makeEliteTrial({ id: 'et_vault', pos: { x: 4, y: 1 } }),
          makeEliteTrial({ id: 'et_altar', pos: { x: 5, y: 1 } }),
          makeEliteTrial({ id: 'et_vs_trap', pos: { x: 6, y: 1 } }),
          makeEliteTrial({ id: 'et_resolved_vs_trap', pos: { x: 7, y: 1 }, resolved: true }),
          makeEliteTrial({ id: 'et_enc', pos: { x: 8, y: 1 } }),
          makeEliteTrial({ id: 'et_vs_stairs', pos: { x: 10, y: 1 } }),
        ],
        traps: [
          makeTrap({ id: 't_6', pos: { x: 6, y: 1 } }),
          makeTrap({ id: 't_7', pos: { x: 7, y: 1 } }),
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
    const r5 = movePlayer(r4.floor, 'right');
    expect(r5.outcome).toBe('elite_trial');
    expect(r5.eliteTrialId).toBe('et_vs_trap');
    const r6 = movePlayer(r5.floor, 'right');
    expect(r6.outcome).toBe('trap');
    expect(r6.trapId).toBe('t_7');
    const r7 = movePlayer(r6.floor, 'right');
    expect(r7.moved).toBe(false);
    expect(r7.outcome).toBe('encounter');

    // Unresolved elite trial beats stairs_down; once resolved, stepping onto stairs returns 'stairs'
    const beforeStairs: DungeonFloor = { ...base, playerPos: { x: 9, y: 1 } };
    const rTrialStairs = movePlayer(beforeStairs, 'right');
    expect(rTrialStairs.outcome).toBe('elite_trial');
    expect(rTrialStairs.eliteTrialId).toBe('et_vs_stairs');

    const resolvedOnStairs = markEliteTrialResolved(beforeStairs, 'et_vs_stairs');
    const rResolvedStairs = movePlayer(resolvedOnStairs, 'right');
    expect(rResolvedStairs.outcome).toBe('stairs');
  });
});

describe('ASCII rendering for Elite Trial Chambers ("*")', () => {
  it('renders "*" for unresolved trials in full, visible fog, and explored fog; hides in hidden fog or once resolved', () => {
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
        eliteTrials: [makeEliteTrial({ id: 'et_vis', pos: { x: 5, y: 1 } })],
      },
    );

    // Full mode -> '*'
    expect(renderDungeonAscii(base, 'full').split('\n')[1]?.[5]).toBe('*');

    // Fog mode beyond visionRadius 2 -> hidden ' '
    const fogHidden = renderDungeonAscii(base, 'fog');
    expect(fogHidden).not.toContain('*');
    expect(fogHidden.split('\n')[1]?.[5]).toBe(' ');

    // Move right twice to (3, 1): trial at (5, 1) is now visible -> '*'
    let cur = movePlayer(base, 'right').floor;
    cur = movePlayer(cur, 'right').floor;
    expect(cur.visible[1 * cur.width + 5]).toBe(true);
    expect(renderDungeonAscii(cur, 'fog').split('\n')[1]?.[5]).toBe('*');

    // Move left back to (1, 1): trial at (5, 1) is explored but not visible -> '*'
    cur = movePlayer(cur, 'left').floor;
    cur = movePlayer(cur, 'left').floor;
    expect(cur.visible[1 * cur.width + 5]).toBe(false);
    expect(cur.explored[1 * cur.width + 5]).toBe(true);
    expect(renderDungeonAscii(cur, 'fog').split('\n')[1]?.[5]).toBe('*');

    // Marking trial resolved hides '*' in both explored fog (':') and full mode ('.')
    const resolved = markEliteTrialResolved(cur, 'et_vis');
    expect(renderDungeonAscii(resolved, 'fog').split('\n')[1]?.[5]).toBe(':');
    expect(renderDungeonAscii(resolved, 'full').split('\n')[1]?.[5]).toBe('.');
  });

  it('respects ASCII precedence: @/E/X/!/$/>/& beat "*"; "*" beats ^/./,', () => {
    const floor = makeSyntheticFloor(
      [
        '#############',
        '#.......,,,>#',
        '#############',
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
          {
            id: 'e1',
            speciesId: 'wild_seal_01',
            pos: { x: 3, y: 1 },
            tier: 'elite',
            aiState: 'idle',
            aggroRadius: 5,
            resolved: false,
          },
        ],
        shrines: [{ id: 's0', pos: { x: 4, y: 1 }, claimed: false }],
        vaults: [{ id: 'v0', pos: { x: 5, y: 1 }, opened: false, alertRadius: 5 }],
        altars: [makeAltar({ id: 'a0', pos: { x: 6, y: 1 } })],
        eliteTrials: [
          makeEliteTrial({ id: 'et_p', pos: { x: 1, y: 1 } }),
          makeEliteTrial({ id: 'et_e', pos: { x: 2, y: 1 } }),
          makeEliteTrial({ id: 'et_x', pos: { x: 3, y: 1 } }),
          makeEliteTrial({ id: 'et_s', pos: { x: 4, y: 1 } }),
          makeEliteTrial({ id: 'et_v', pos: { x: 5, y: 1 } }),
          makeEliteTrial({ id: 'et_a', pos: { x: 6, y: 1 } }),
          makeEliteTrial({ id: 'et_floor', pos: { x: 7, y: 1 } }),
          makeEliteTrial({ id: 'et_corridor', pos: { x: 8, y: 1 } }),
          makeEliteTrial({ id: 'et_trap', pos: { x: 9, y: 1 } }),
          makeEliteTrial({ id: 'et_stairs', pos: { x: 11, y: 1 } }),
        ],
        traps: [makeTrap({ id: 't_9', pos: { x: 9, y: 1 } })],
      },
    );

    const row = renderDungeonAscii(floor, 'full').split('\n')[1]!;
    expect(row[1]).toBe('@');
    expect(row[2]).toBe('E');
    expect(row[3]).toBe('X');
    expect(row[4]).toBe('!');
    expect(row[5]).toBe('$');
    expect(row[6]).toBe('&');
    expect(row[7]).toBe('*');
    expect(row[8]).toBe('*');
    expect(row[9]).toBe('*');
    expect(row[10]).toBe(',');
    expect(row[11]).toBe('>');

    // Explored-but-not-currently-visible fog mode: static landmarks remain ('!'/'$'/'&'/'>'/'*'),
    // encounters stay hidden so trials underneath encounters show '*', and '*' beats '^'/':'.
    const exploredOnlyFloor: DungeonFloor = {
      ...floor,
      visible: floor.tiles.map(() => false),
      explored: floor.tiles.map(() => true),
    };
    const fogRow = renderDungeonAscii(exploredOnlyFloor, 'fog').split('\n')[1]!;
    expect(fogRow[1]).toBe('*');
    expect(fogRow[2]).toBe('*');
    expect(fogRow[3]).toBe('*');
    expect(fogRow[4]).toBe('!');
    expect(fogRow[5]).toBe('$');
    expect(fogRow[6]).toBe('&');
    expect(fogRow[7]).toBe('*');
    expect(fogRow[8]).toBe('*');
    expect(fogRow[9]).toBe('*');
    expect(fogRow[10]).toBe(':');
    expect(fogRow[11]).toBe('>');
  });
});

describe('4F Corrode Tide elite trial protection (themes.ts)', () => {
  it('never floods any elite trial tile and preserves dry/safe/non-elite bypass connectivity across 300 4F aqueduct floors with all features enabled', () => {
    let totalTrialsChecked = 0;
    let floodedTrials = 0;
    let floodedActiveTraps = 0;
    let disconnectedDryFloors = 0;
    let disconnectedSafeFloors = 0;
    let unreachableEliteInSafeFloors = 0;
    let disconnectedNonEliteDryFloors = 0;
    let disconnectedNonEliteSafeFloors = 0;
    let unreachableNonEliteTargets = 0;
    let permMismatches = 0;

    for (let i = 0; i < 300; i++) {
      const seed = (i + 1) * 5107 + 77;
      const floor = generateDungeonFloor(createTestRng(seed), {
        floorIndex: 4,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
        includeEliteTrial: true,
      });
      expect(validateDungeonFloor(floor).ok).toBe(true);

      const tideMask = buildCorrodeTideMask(floor);
      expect(tideMask.length).toBe(floor.width * floor.height);

      if (i < 25) {
        const revMask = buildCorrodeTideMask({
          ...floor,
          rooms: [...floor.rooms].reverse(),
        });
        if (JSON.stringify(revMask) !== JSON.stringify(tideMask)) {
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
          if (tideMask[idx] === true) floodedActiveTraps++;
        }
      }
      const eliteRoomMask = new Uint8Array(w * h);
      for (const room of floor.rooms) {
        if (room.kind !== 'elite') continue;
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            eliteRoomMask[y * w + x] = 1;
          }
        }
      }
      for (const trial of floor.eliteTrials ?? []) {
        totalTrialsChecked++;
        if (tideMask[trial.pos.y * w + trial.pos.x] === true) {
          floodedTrials++;
        }
      }

      const runBfs = (
        blockTide: boolean,
        blockTraps: boolean,
        blockEliteRooms: boolean,
      ): Uint8Array => {
        const start = floor.playerPos.y * w + floor.playerPos.x;
        const vis = new Uint8Array(w * h);
        const queue = new Int32Array(w * h);
        let head = 0;
        let tail = 0;
        if (blockEliteRooms && eliteRoomMask[start] === 1) return vis;
        if (blockTraps && activeTrapMask[start] === 1) return vis;
        if (blockTide && tideMask[start] === true) return vis;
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
            const nIdx = ny * w + nx;
            if (vis[nIdx] === 1) continue;
            if (blockTide && tideMask[nIdx] === true) continue;
            if (blockTraps && activeTrapMask[nIdx] === 1) continue;
            if (blockEliteRooms && eliteRoomMask[nIdx] === 1) continue;
            const nt = floor.tiles[nIdx];
            if (nt === undefined || nt === 'wall') continue;
            vis[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
        return vis;
      };

      const isFullyConnected = (
        vis: Uint8Array,
        blockTraps: boolean,
        blockEliteRooms: boolean,
      ): boolean => {
        for (let idx = 0; idx < w * h; idx++) {
          const t = floor.tiles[idx];
          if (t === undefined || t === 'wall' || tideMask[idx] === true) continue;
          if (blockTraps && activeTrapMask[idx] === 1) continue;
          if (blockEliteRooms && eliteRoomMask[idx] === 1) continue;
          if (vis[idx] !== 1) return false;
        }
        return true;
      };

      const dryVis = runBfs(true, false, false);
      const safeVis = runBfs(true, true, false);
      const nonEliteDryVis = runBfs(true, false, true);
      const baseNonEliteSafeVis = runBfs(false, true, true);
      const nonEliteSafeVis = runBfs(true, true, true);

      if (!isFullyConnected(dryVis, false, false)) disconnectedDryFloors++;
      if (!isFullyConnected(safeVis, true, false)) disconnectedSafeFloors++;
      if (!isFullyConnected(nonEliteDryVis, false, true)) {
        disconnectedNonEliteDryFloors++;
      }

      // G \ (tideMask U activeTraps) must still reach every elite trial tile and every elite room
      let eliteReachableInSafe = true;
      for (const trial of floor.eliteTrials ?? []) {
        if (safeVis[trial.pos.y * w + trial.pos.x] !== 1) {
          eliteReachableInSafe = false;
        }
      }
      for (const room of floor.rooms) {
        if (room.kind !== 'elite') continue;
        let roomReached = false;
        for (let y = room.y; y < room.y + room.height && !roomReached; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            if (safeVis[y * w + x] === 1) {
              roomReached = true;
              break;
            }
          }
        }
        if (!roomReached) eliteReachableInSafe = false;
      }
      if (!eliteReachableInSafe) unreachableEliteInSafeFloors++;

      // G \ (tideMask U activeTraps U eliteRooms) must preserve 100% of every tile
      // reachable in pre-tide G \ (activeTraps U eliteRooms) (note: corridor doorway stubs
      // trapped between an active trap and a masked-out elite room may already lie outside
      // spawn's pre-tide component, so comparing against baseNonEliteSafeVis is exact).
      let severedNonEliteSafe = false;
      for (let idx = 0; idx < w * h; idx++) {
        if (baseNonEliteSafeVis[idx] === 1 && tideMask[idx] !== true) {
          if (nonEliteSafeVis[idx] !== 1) {
            severedNonEliteSafe = true;
            break;
          }
        }
      }
      if (severedNonEliteSafe) disconnectedNonEliteSafeFloors++;

      // Both G \ (tideMask U eliteRooms) and G \ (tideMask U activeTraps U eliteRooms)
      // must connect spawn to all non-elite required targets (stairs, shrines, sanctuaries,
      // vaults, altars, unresolved bosses, and every non-elite room).
      const requiredNonEliteIndices: number[] = [
        floor.stairsPos.y * w + floor.stairsPos.x,
        ...floor.shrines.map((s) => s.pos.y * w + s.pos.x),
        ...(floor.sanctuaries ?? []).map((s) => s.pos.y * w + s.pos.x),
        ...(floor.vaults ?? []).map((v) => v.pos.y * w + v.pos.x),
        ...(floor.altars ?? []).map((a) => a.pos.y * w + a.pos.x),
        ...floor.encounters
          .filter((e) => e.tier === 'boss' && !e.resolved)
          .map((e) => e.pos.y * w + e.pos.x),
      ];
      for (const targetIdx of requiredNonEliteIndices) {
        if (nonEliteDryVis[targetIdx] !== 1 || nonEliteSafeVis[targetIdx] !== 1) {
          unreachableNonEliteTargets++;
        }
      }
      for (const room of floor.rooms) {
        if (room.kind === 'elite') continue;
        let reachedDry = false;
        let reachedSafe = false;
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            const idx = y * w + x;
            if (nonEliteDryVis[idx] === 1) reachedDry = true;
            if (nonEliteSafeVis[idx] === 1) reachedSafe = true;
          }
        }
        if (!reachedDry || !reachedSafe) {
          unreachableNonEliteTargets++;
        }
      }
    }

    expect(totalTrialsChecked).toBeGreaterThanOrEqual(220);
    expect(floodedTrials).toBe(0);
    expect(floodedActiveTraps).toBe(0);
    expect(disconnectedDryFloors).toBe(0);
    expect(disconnectedSafeFloors).toBe(0);
    expect(unreachableEliteInSafeFloors).toBe(0);
    expect(disconnectedNonEliteDryFloors).toBe(0);
    expect(disconnectedNonEliteSafeFloors).toBe(0);
    expect(unreachableNonEliteTargets).toBe(0);
    expect(permMismatches).toBe(0);
  });

  it('[P1] never floods the sole non-elite bypass corridor on a 15x7 4F floor (preserves G \\ (tideMask U eliteRooms))', () => {
    const rows = [
      '###############',
      '##,,,,,,,,,,,##',
      '##,#########,##',
      '#...#.....#...#',
      '#...,.....,.>.#',
      '#...#.....#...#',
      '###############',
    ];
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 3, width: 3, height: 3, center: { x: 2, y: 4 }, kind: 'spawn' },
      { id: 1, x: 5, y: 3, width: 5, height: 3, center: { x: 7, y: 4 }, kind: 'elite' },
      { id: 2, x: 11, y: 3, width: 3, height: 3, center: { x: 12, y: 4 }, kind: 'stairs' },
    ];
    const floor = deepFreeze(
      makeSyntheticFloor(rows, { x: 2, y: 4 }, {
        floorIndex: 4,
        rooms,
        eliteTrials: [
          makeEliteTrial({ id: 'trial_sole_bypass_4f', pos: { x: 7, y: 4 } }),
        ],
      }),
    );

    expect(validateDungeonFloor(floor).ok).toBe(true);

    const tideMask = buildCorrodeTideMask(floor);
    expect(tideMask.length).toBe(floor.width * floor.height);
    expect(tideMask[4 * floor.width + 7]).toBe(false);

    // Sole non-elite bypass corridor tiles ((2,1)..(12,1), (2,2), (12,2)) must stay completely dry
    for (let x = 2; x <= 12; x++) {
      expect(tideMask[1 * floor.width + x], `bypass tile (${x}, 1)`).toBe(false);
    }
    expect(tideMask[2 * floor.width + 2], 'bypass tile (2, 2)').toBe(false);
    expect(tideMask[2 * floor.width + 12], 'bypass tile (12, 2)').toBe(false);

    // Room-order permutation must yield a bit-identical mask
    const revMask = buildCorrodeTideMask(
      deepFreeze({ ...floor, rooms: [...floor.rooms].reverse() }),
    );
    expect(revMask).toEqual(tideMask);

    // Independently verify BOTH G \ tideMask AND G \ (tideMask U eliteRooms) stay fully connected
    const checkGraphConnected = (blockEliteRooms: boolean): boolean => {
      const w = floor.width;
      const h = floor.height;
      const blocked = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        if (tideMask[i] === true) blocked[i] = 1;
      }
      if (blockEliteRooms) {
        for (const room of floor.rooms) {
          if (room.kind !== 'elite') continue;
          for (let y = room.y; y < room.y + room.height; y++) {
            for (let x = room.x; x < room.x + room.width; x++) {
              blocked[y * w + x] = 1;
            }
          }
        }
      }
      const start = floor.playerPos.y * w + floor.playerPos.x;
      if (blocked[start] === 1) return false;
      const vis = new Uint8Array(w * h);
      const q = new Int32Array(w * h);
      let head = 0;
      let tail = 0;
      vis[start] = 1;
      q[tail++] = start;
      const dx = [0, 1, 0, -1] as const;
      const dy = [-1, 0, 1, 0] as const;
      while (head < tail) {
        const c = q[head++];
        if (c === undefined) break;
        const cx = c % w;
        const cy = Math.trunc(c / w);
        for (let d = 0; d < 4; d++) {
          const nx = cx + (dx[d] ?? 0);
          const ny = cy + (dy[d] ?? 0);
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const nIdx = ny * w + nx;
          if (vis[nIdx] === 1 || blocked[nIdx] === 1) continue;
          if (floor.tiles[nIdx] === 'wall') continue;
          vis[nIdx] = 1;
          q[tail++] = nIdx;
        }
      }
      for (let i = 0; i < w * h; i++) {
        if (floor.tiles[i] === 'wall' || blocked[i] === 1) continue;
        if (vis[i] !== 1) return false;
      }
      return vis[floor.stairsPos.y * w + floor.stairsPos.x] === 1;
    };

    expect(checkGraphConnected(false)).toBe(true);
    expect(checkGraphConnected(true)).toBe(true);

    // Non-vacuity proof: when the middle chamber is a regular 'normal' room instead of
    // 'elite', the upper bypass corridor IS flooded (proving the non-elite guard actively fired).
    const normalMidFloor = deepFreeze({
      ...floor,
      rooms: floor.rooms.map((r) => (r.id === 1 ? { ...r, kind: 'normal' as const } : r)),
      eliteTrials: undefined,
    });
    const normalMask = buildCorrodeTideMask(normalMidFloor);
    let normalTopFlooded = 0;
    for (let x = 2; x <= 12; x++) {
      if (normalMask[1 * floor.width + x] === true) normalTopFlooded++;
    }
    expect(normalTopFlooded).toBeGreaterThan(0);
  });

  it('[P1] preserves G \\ (tideMask U activeTraps U eliteRooms) on a 3-branch 4F floor (clean bypass + elite room + active trap branch)', () => {
    const rows = [
      '###############',
      '##,,,,,,,,,,,##',
      '##,#########,##',
      '#...#.....#...#',
      '#...,.....,.>.#',
      '#...#.....#...#',
      '##,#########,##',
      '##,,,,,,,,,,,##',
      '###############',
    ];
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 3, width: 3, height: 3, center: { x: 2, y: 4 }, kind: 'spawn' },
      { id: 1, x: 5, y: 3, width: 5, height: 3, center: { x: 7, y: 4 }, kind: 'elite' },
      { id: 2, x: 11, y: 3, width: 3, height: 3, center: { x: 12, y: 4 }, kind: 'stairs' },
    ];
    const floor = deepFreeze(
      makeSyntheticFloor(rows, { x: 2, y: 4 }, {
        floorIndex: 4,
        rooms,
        eliteTrials: [
          makeEliteTrial({ id: 'trial_3branch_4f', pos: { x: 7, y: 4 } }),
        ],
        traps: [
          makeTrap({ id: 'trap_bottom_branch_4f', pos: { x: 7, y: 7 } }),
        ],
      }),
    );

    expect(validateDungeonFloor(floor).ok).toBe(true);

    const tideMask = buildCorrodeTideMask(floor);
    expect(tideMask.length).toBe(floor.width * floor.height);
    expect(tideMask[4 * floor.width + 7]).toBe(false); // elite trial dry
    expect(tideMask[7 * floor.width + 7]).toBe(false); // active trap dry

    // Top branch is the SOLE clean (non-elite, trap-free) bypass corridor -> must stay completely dry
    for (let x = 2; x <= 12; x++) {
      expect(tideMask[1 * floor.width + x], `clean bypass (${x}, 1)`).toBe(false);
    }
    expect(tideMask[2 * floor.width + 2], 'clean bypass (2, 2)').toBe(false);
    expect(tideMask[2 * floor.width + 12], 'clean bypass (12, 2)').toBe(false);

    // Room-order permutation invariance
    const revMask = buildCorrodeTideMask(
      deepFreeze({ ...floor, rooms: [...floor.rooms].reverse() }),
    );
    expect(revMask).toEqual(tideMask);

    // All 4 subgraphs must stay connected:
    // G \ tideMask, G \ (tideMask U activeTraps), G \ (tideMask U eliteRooms),
    // and G \ (tideMask U activeTraps U eliteRooms)
    const checkSubgraph = (blockTraps: boolean, blockElite: boolean): boolean => {
      const w = floor.width;
      const h = floor.height;
      const blocked = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        if (tideMask[i] === true) blocked[i] = 1;
      }
      if (blockTraps) {
        for (const trap of floor.traps ?? []) {
          if (!trap.triggered && !trap.disarmed) {
            blocked[trap.pos.y * w + trap.pos.x] = 1;
          }
        }
      }
      if (blockElite) {
        for (const room of floor.rooms) {
          if (room.kind !== 'elite') continue;
          for (let y = room.y; y < room.y + room.height; y++) {
            for (let x = room.x; x < room.x + room.width; x++) {
              blocked[y * w + x] = 1;
            }
          }
        }
      }
      const start = floor.playerPos.y * w + floor.playerPos.x;
      if (blocked[start] === 1) return false;
      const vis = new Uint8Array(w * h);
      const q = new Int32Array(w * h);
      let head = 0;
      let tail = 0;
      vis[start] = 1;
      q[tail++] = start;
      const dx = [0, 1, 0, -1] as const;
      const dy = [-1, 0, 1, 0] as const;
      while (head < tail) {
        const c = q[head++];
        if (c === undefined) break;
        const cx = c % w;
        const cy = Math.trunc(c / w);
        for (let d = 0; d < 4; d++) {
          const nx = cx + (dx[d] ?? 0);
          const ny = cy + (dy[d] ?? 0);
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const nIdx = ny * w + nx;
          if (vis[nIdx] === 1 || blocked[nIdx] === 1) continue;
          if (floor.tiles[nIdx] === 'wall') continue;
          vis[nIdx] = 1;
          q[tail++] = nIdx;
        }
      }
      for (let i = 0; i < w * h; i++) {
        if (floor.tiles[i] === 'wall' || blocked[i] === 1) continue;
        if (vis[i] !== 1) return false;
      }
      return vis[floor.stairsPos.y * w + floor.stairsPos.x] === 1;
    };

    expect(checkSubgraph(false, false)).toBe(true);
    expect(checkSubgraph(true, false)).toBe(true);
    expect(checkSubgraph(false, true)).toBe(true);
    expect(checkSubgraph(true, true)).toBe(true);

    // Non-vacuity proof: when room #1 is 'normal' instead of 'elite', the top branch
    // gets flooded (proving the joint non-elite + trap-free bypass guard actively fired).
    const normalMidFloor = deepFreeze({
      ...floor,
      rooms: floor.rooms.map((r) => (r.id === 1 ? { ...r, kind: 'normal' as const } : r)),
      eliteTrials: undefined,
    });
    const normalMask = buildCorrodeTideMask(normalMidFloor);
    let normalTopFlooded = 0;
    for (let x = 2; x <= 12; x++) {
      if (normalMask[1 * floor.width + x] === true) normalTopFlooded++;
    }
    expect(normalTopFlooded).toBeGreaterThan(0);
  });

  it('[P1] preserves individual and joint non-elite bypass connectivity on a 2-elite-room 4F floor (with and without active traps)', () => {
    // Topology:
    // - Top bypass: Spawn (1..3, 3..5) -> (2,1)..(18,1) -> Stairs (17..19, 3..5)
    // - Middle chain: Spawn -> (4,4) -> E1 (5..9, 3..5) -> (10,4) -> E2 (11..15, 3..5)
    // - Bottom direct bypass to E2: Spawn -> (2,6)..(12,6) -> E2
    // Each elite room is individually optional: E1 is reachable without E2 via (4,4),
    // E2 is reachable without E1 via bottom bypass, and Stairs is reachable without E1 U E2 via top bypass.
    const rows = [
      '#####################',
      '##,,,,,,,,,,,,,,,,,##',
      '##,###############,##',
      '#...#.....#.....#...#',
      '#...,.....,.....#.>.#',
      '#...#.....#.....#...#',
      '##,#########,########',
      '##,,,,,,,,,,,########',
      '#####################',
    ];
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 3, width: 3, height: 3, center: { x: 2, y: 4 }, kind: 'spawn' },
      { id: 1, x: 5, y: 3, width: 5, height: 3, center: { x: 7, y: 4 }, kind: 'elite' },
      { id: 2, x: 11, y: 3, width: 5, height: 3, center: { x: 13, y: 4 }, kind: 'elite' },
      { id: 3, x: 17, y: 3, width: 3, height: 3, center: { x: 18, y: 4 }, kind: 'stairs' },
    ];
    const baseTwoElite = deepFreeze(
      makeSyntheticFloor(rows, { x: 2, y: 4 }, {
        floorIndex: 4,
        rooms,
        eliteTrials: [
          makeEliteTrial({ id: 'trial_multi_1', pos: { x: 7, y: 4 } }),
          makeEliteTrial({
            id: 'trial_multi_2',
            pos: { x: 13, y: 4 },
            kind: 'ember_crucible',
            rewardKind: 'high_bond_sigil',
          }),
        ],
      }),
    );
    const trappedTwoElite = deepFreeze({
      ...baseTwoElite,
      traps: [makeTrap({ id: 'trap_between_elites', pos: { x: 10, y: 4 } })],
    });

    const bfsReachable = (
      floor: DungeonFloor,
      tideMask: readonly boolean[],
      blockedRooms: readonly Room[],
      blockTraps: boolean,
    ): Uint8Array => {
      const w = floor.width;
      const h = floor.height;
      const blocked = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        if (tideMask[i] === true) blocked[i] = 1;
      }
      if (blockTraps) {
        for (const trap of floor.traps ?? []) {
          if (!trap.triggered && !trap.disarmed) {
            blocked[trap.pos.y * w + trap.pos.x] = 1;
          }
        }
      }
      for (const room of blockedRooms) {
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            blocked[y * w + x] = 1;
          }
        }
      }
      const start = floor.playerPos.y * w + floor.playerPos.x;
      const vis = new Uint8Array(w * h);
      if (blocked[start] === 1) return vis;
      const q = new Int32Array(w * h);
      let head = 0;
      let tail = 0;
      vis[start] = 1;
      q[tail++] = start;
      const dx = [0, 1, 0, -1] as const;
      const dy = [-1, 0, 1, 0] as const;
      while (head < tail) {
        const c = q[head++];
        if (c === undefined) break;
        const cx = c % w;
        const cy = Math.trunc(c / w);
        for (let d = 0; d < 4; d++) {
          const nx = cx + (dx[d] ?? 0);
          const ny = cy + (dy[d] ?? 0);
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const nIdx = ny * w + nx;
          if (vis[nIdx] === 1 || blocked[nIdx] === 1) continue;
          if (floor.tiles[nIdx] === 'wall') continue;
          vis[nIdx] = 1;
          q[tail++] = nIdx;
        }
      }
      return vis;
    };

    const elite1 = rooms[1];
    const elite2 = rooms[2];
    expect(elite1).toBeDefined();
    expect(elite2).toBeDefined();
    if (elite1 === undefined || elite2 === undefined) return;

    for (const variant of [baseTwoElite, trappedTwoElite]) {
      expect(validateDungeonFloor(variant).ok).toBe(true);

      const tideMask = buildCorrodeTideMask(variant);
      const w = variant.width;
      expect(tideMask[4 * w + 4], 'sole E2-free entrance to E1 must stay dry').toBe(false);
      expect(tideMask[4 * w + 7]).toBe(false);
      expect(tideMask[4 * w + 13]).toBe(false);

      // Room-order permutation invariance
      const revMask = buildCorrodeTideMask(
        deepFreeze({ ...variant, rooms: [...variant.rooms].reverse() }),
      );
      expect(revMask).toEqual(tideMask);

      // Individual elite optionality & joint non-elite bypass (both dry and trap-free)
      for (const blockTraps of [false, true]) {
        const withoutE1 = bfsReachable(variant, tideMask, [elite1], blockTraps);
        const withoutE2 = bfsReachable(variant, tideMask, [elite2], blockTraps);
        const withoutBoth = bfsReachable(variant, tideMask, [elite1, elite2], blockTraps);
        const allAllowed = bfsReachable(variant, tideMask, [], blockTraps);

        expect(withoutE1[4 * w + 13], `E2 reachable in G\\(tide${blockTraps ? ' U traps' : ''} U E1)`).toBe(1);
        expect(withoutE2[4 * w + 7], `E1 reachable in G\\(tide${blockTraps ? ' U traps' : ''} U E2)`).toBe(1);
        expect(withoutBoth[4 * w + 18], `stairs reachable in G\\(tide${blockTraps ? ' U traps' : ''} U E1 U E2)`).toBe(1);
        expect(allAllowed[4 * w + 7]).toBe(1);
        expect(allAllowed[4 * w + 13]).toBe(1);
        expect(allAllowed[4 * w + 18]).toBe(1);
      }
    }
  });

  it('actively switches an otherwise-flooded 4F tile to dry when an EliteTrialNode is placed on it (non-vacuous proof)', () => {
    let verifiedNonVacuous = false;
    for (let i = 0; i < 20 && !verifiedNonVacuous; i++) {
      const floor = generateDungeonFloor(createTestRng((i + 1) * 3313 + 9), {
        floorIndex: 4,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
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
            const withTrial: DungeonFloor = {
              ...floor,
              rooms: floor.rooms.map((r) =>
                r.id === normalRoom.id ? { ...r, kind: 'elite' as const } : r,
              ),
              eliteTrials: [
                makeEliteTrial({ id: 'elite_trial_f4_probe', pos: { x: tx, y: ty } }),
              ],
            };
            const protectedMask = buildCorrodeTideMask(withTrial);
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

describe('validator negative tests for Elite Trial Chambers', () => {
  it('rejects non-array eliteTrials, null/non-object entries & pos, bad/prototype kind & rewardKind, empty/untrimmed/duplicate ids, non-boolean resolved, OOB/fractional/wall/unreachable pos', () => {
    const base = generateDungeonFloor(createTestRng(77321), {
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeTraps: true,
      includeEliteTrial: true,
    });
    expect(validateDungeonFloor(base).ok).toBe(true);
    const trial0 = base.eliteTrials![0]!;

    // 1. Non-array floor.eliteTrials
    const nonArrayRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        eliteTrials: {} as unknown as readonly EliteTrialNode[],
      }),
    );
    expect(nonArrayRes.ok).toBe(false);
    expect(nonArrayRes.metrics.eliteTrialCount).toBe(0);
    expect(nonArrayRes.errors.some((e) => e.includes('must be an array'))).toBe(true);

    // 2. Null / non-object / array entries
    for (const badEntry of [null, undefined, 'bad_trial', 42, []]) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          eliteTrials: [badEntry as unknown as EliteTrialNode],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.metrics.eliteTrialCount).toBe(0);
      expect(res.errors.some((e) => e.includes('not a valid object'))).toBe(true);
    }

    // 3. Invalid & prototype-key EliteTrialKind
    for (const badKind of ['__proto__', 'constructor', 'toString', 'boss_arena', '']) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          eliteTrials: [{ ...trial0, kind: badKind as unknown as EliteTrialKind }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('invalid kind'))).toBe(true);
    }

    // 4. Invalid & prototype-key EliteTrialRewardKind
    for (const badReward of ['__proto__', 'constructor', 'toString', 'gold_pile', '']) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          eliteTrials: [
            { ...trial0, rewardKind: badReward as unknown as EliteTrialRewardKind },
          ],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('invalid rewardKind'))).toBe(true);
    }

    // 5. Empty, whitespace, untrimmed, and duplicate IDs
    for (const badId of ['', '   ', ' elite_pad ']) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          eliteTrials: [{ ...trial0, id: badId }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('empty or untrimmed id'))).toBe(true);
    }

    const eliteRoom = base.rooms.find((r) => r.kind === 'elite')!;
    const secondTrialPos: Point =
      eliteRoom.x !== trial0.pos.x || eliteRoom.y !== trial0.pos.y
        ? { x: eliteRoom.x, y: eliteRoom.y }
        : { x: eliteRoom.x + 1, y: eliteRoom.y };
    const dupIdRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        eliteTrials: [trial0, { ...trial0, pos: secondTrialPos }],
      }),
    );
    expect(dupIdRes.ok).toBe(false);
    expect(dupIdRes.errors.some((e) => e.includes('Duplicate elite trial id'))).toBe(true);

    // 6. Non-boolean resolved
    for (const badResolved of ['yes', 0, null, undefined]) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          eliteTrials: [{ ...trial0, resolved: badResolved as unknown as boolean }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('non-boolean resolved'))).toBe(true);
    }

    // 7. Null / non-object pos, OOB, fractional, NaN, and wall pos
    for (const badPosObj of [null, undefined, '1,2', 123, [1, 2]]) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...base,
          eliteTrials: [{ ...trial0, pos: badPosObj as unknown as Point }],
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
          eliteTrials: [{ ...trial0, pos: badPos }],
        }),
      );
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('out of bounds'))).toBe(true);
    }

    const wallRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        eliteTrials: [{ ...trial0, pos: { x: 0, y: 0 } }],
      }),
    );
    expect(wallRes.ok).toBe(false);
    expect(wallRes.errors.some((e) => e.includes('not on a walkable tile'))).toBe(true);

    // 8. Walkable-but-unreachable elite trial tile
    const unreachableTrialFloor = makeSyntheticFloor(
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
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'elite' },
        ],
        eliteTrials: [makeEliteTrial({ id: 'et_unreachable', pos: { x: 12, y: 2 } })],
      },
    );
    const unreachRes = validateDungeonFloor(deepFreeze(unreachableTrialFloor));
    expect(unreachRes.ok).toBe(false);
    expect(
      unreachRes.errors.some(
        (e) => e.includes('elite trial "et_unreachable"') && e.includes('unreachable from playerPos'),
      ),
    ).toBe(true);
  });

  it('rejects trials in spawnRoom/stairsRoom, overlaps with all entity types, empty elite rooms, and orphan trials', () => {
    // Find a seed with all POIs placed cleanly
    let base: DungeonFloor | undefined;
    for (let s = 1; s <= 50; s++) {
      const cand = generateDungeonFloor(createTestRng(s * 7919 + 17), {
        floorIndex: 2,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
        includeEliteTrial: true,
      });
      if (
        cand.shrines.length > 0 &&
        (cand.sanctuaries?.length ?? 0) > 0 &&
        (cand.vaults?.length ?? 0) > 0 &&
        (cand.altars?.length ?? 0) > 0 &&
        (cand.traps?.length ?? 0) > 0 &&
        (cand.eliteTrials?.length ?? 0) > 0
      ) {
        base = cand;
        break;
      }
    }
    expect(base).toBeDefined();
    if (base === undefined) return;
    expect(validateDungeonFloor(base).ok).toBe(true);

    const spawnRoom = base.rooms.find((r) => r.kind === 'spawn')!;
    const stairsRoom = base.rooms.find((r) => r.kind === 'stairs')!;
    const shrine0 = base.shrines[0]!;
    const sanctuary0 = base.sanctuaries![0]!;
    const vault0 = base.vaults![0]!;
    const altar0 = base.altars![0]!;
    const enc0 = base.encounters[0]!;
    const trap0 = base.traps![0]!;
    const trial0 = base.eliteTrials![0]!;

    const pickFreeInRoom = (room: Room, avoid: Point): Point =>
      room.x !== avoid.x || room.y !== avoid.y
        ? { x: room.x, y: room.y }
        : { x: room.x + 1, y: room.y };

    // 1. Elite trial in spawnRoom
    const inSpawnRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        eliteTrials: [
          makeEliteTrial({ id: 'et_in_spawn', pos: pickFreeInRoom(spawnRoom, base.playerPos) }),
        ],
      }),
    );
    expect(inSpawnRes.ok).toBe(false);
    expect(inSpawnRes.errors.some((e) => e.includes('inside the spawn room'))).toBe(true);

    // 2. Elite trial in stairsRoom
    const inStairsRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        eliteTrials: [
          makeEliteTrial({ id: 'et_in_stairs', pos: pickFreeInRoom(stairsRoom, base.stairsPos) }),
        ],
      }),
    );
    expect(inStairsRes.ok).toBe(false);
    expect(inStairsRes.errors.some((e) => e.includes('inside the stairs room'))).toBe(true);

    // 3. Overlaps with shrine, sanctuary, vault, altar, stairs, encounter, trap, player
    for (const [label, pos, expectedSubstr] of [
      ['shrine', shrine0.pos, 'shrine'],
      ['sanctuary', sanctuary0.pos, 'sanctuary'],
      ['vault', vault0.pos, 'vault'],
      ['altar', altar0.pos, 'altar'],
      ['stairs', base.stairsPos, 'stairs'],
      ['encounter', enc0.pos, 'encounter'],
      ['trap', trap0.pos, 'trap'],
      ['player', base.playerPos, 'player'],
    ] as const) {
      const bad = validateDungeonFloor(
        deepFreeze({
          ...base,
          eliteTrials: [makeEliteTrial({ id: `et_on_${label}`, pos })],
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

    // 4. Two elite trials overlapping at same coordinate (and still caught even on playerPos with allowPlayerOutsideSpawn: true)
    const dupPosRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        eliteTrials: [trial0, makeEliteTrial({ id: 'et_dup_pos', pos: { ...trial0.pos } })],
      }),
    );
    expect(dupPosRes.ok).toBe(false);
    expect(
      dupPosRes.errors.some((e) => e.includes('Entity overlap') && e.includes('elite trial')),
    ).toBe(true);

    const twoTrialsOnPlayer = validateDungeonFloor(
      deepFreeze({
        ...base,
        playerPos: { ...trial0.pos },
        visible: computeVisible(
          base.width,
          base.height,
          base.tiles,
          trial0.pos,
          base.visionRadius,
        ),
        explored: base.tiles.map(() => true),
        eliteTrials: [
          trial0,
          makeEliteTrial({ id: 'et_second_on_player', pos: { ...trial0.pos } }),
        ],
      }),
      { allowPlayerOutsideSpawn: true },
    );
    expect(twoTrialsOnPlayer.ok).toBe(false);
    expect(
      twoTrialsOnPlayer.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('et_second_on_player'),
      ),
    ).toBe(true);

    // 5. 'elite' room without EliteTrialNode (empty array or omitted field)
    const emptyEliteRoomRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        eliteTrials: [],
      }),
    );
    expect(emptyEliteRoomRes.ok).toBe(false);
    expect(
      emptyEliteRoomRes.errors.some((e) => e.includes('no corresponding EliteTrialNode')),
    ).toBe(true);

    const { eliteTrials: _omitted, ...withoutTrialsField } = base;
    const missingTrialsFieldRes = validateDungeonFloor(deepFreeze(withoutTrialsField));
    expect(missingTrialsFieldRes.ok).toBe(false);
    expect(
      missingTrialsFieldRes.errors.some((e) => e.includes('no corresponding EliteTrialNode')),
    ).toBe(true);

    // 6. Orphan EliteTrialNode placed outside any 'elite' room
    const noEliteRoomKinds = base.rooms.map((r) =>
      r.kind === 'elite' ? { ...r, kind: 'normal' as const } : r,
    );
    const orphanTrialRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        rooms: noEliteRoomKinds,
      }),
    );
    expect(orphanTrialRes.ok).toBe(false);
    expect(
      orphanTrialRes.errors.some((e) => e.includes('not placed inside any elite room')),
    ).toBe(true);
  });

  it('rejects a synthetic "elite" room bridging spawn -> stairs via critical-path optionality check, and accepts once a bypass corridor exists', () => {
    // Linear chain: spawn (id 0) -> elite (id 1) -> stairs (id 2).
    // Removing elite room #1 disconnects spawn from stairs!
    const blockingChain = makeSyntheticFloor(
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
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        eliteTrials: [makeEliteTrial({ id: 'et_blocking', pos: { x: 7, y: 2 } })],
      },
    );
    const blockedRes = validateDungeonFloor(deepFreeze(blockingChain));
    expect(blockedRes.ok).toBe(false);
    expect(
      blockedRes.errors.some(
        (e) => e.includes('Elite room #1') && e.includes('critical path'),
      ),
    ).toBe(true);

    // Adding a bypass corridor along row 5 from spawn to stairs makes elite room #1 strictly optional!
    const withBypass = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '##,#########,##',
        '##,,,,,,,,,,,##',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        eliteTrials: [makeEliteTrial({ id: 'et_bypassable', pos: { x: 7, y: 2 } })],
      },
    );
    const bypassRes = validateDungeonFloor(deepFreeze(withBypass));
    expect(bypassRes.ok).toBe(true);
    expect(bypassRes.errors).toEqual([]);

    // Blocking elite room STILL reports critical-path violation even when playerPos is on a wall
    const blockingWallPlayer: DungeonFloor = {
      ...blockingChain,
      playerPos: { x: 0, y: 0 },
    };
    const wallPlayerRes = validateDungeonFloor(deepFreeze(blockingWallPlayer));
    expect(wallPlayerRes.ok).toBe(false);
    expect(
      wallPlayerRes.errors.some(
        (e) => e.includes('Elite room #1') && e.includes('critical path'),
      ),
    ).toBe(true);

    // Already-disconnected floor (spawnRoom cannot reach stairsPos even WITH elite room)
    // must NOT falsely blame the elite room for blocking the critical path
    const disconnectedFloor = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....#.>.#',
        '#...#.....#...#',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        eliteTrials: [makeEliteTrial({ id: 'et_disconnected', pos: { x: 7, y: 2 } })],
      },
    );
    const discRes = validateDungeonFloor(deepFreeze(disconnectedFloor));
    expect(discRes.ok).toBe(false);
    expect(discRes.errors.some((e) => e.includes('critical path'))).toBe(false);

    // Parallel-bridge two-elite-room layout: removing either elite room individually still leaves
    // the other elite room, but removing BOTH disconnects spawn from stairs -> must be rejected!
    const parallelBridge = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '##,#########,##',
        '##,#.......#,##',
        '##,.........,##',
        '##,#.......#,##',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
          { id: 2, x: 4, y: 5, width: 7, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
          { id: 3, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        eliteTrials: [
          makeEliteTrial({ id: 'et_upper', pos: { x: 7, y: 2 } }),
          makeEliteTrial({ id: 'et_lower', pos: { x: 7, y: 6 } }),
        ],
      },
    );
    const parallelRes = validateDungeonFloor(deepFreeze(parallelBridge));
    expect(parallelRes.ok).toBe(false);
    expect(
      parallelRes.errors.some(
        (e) =>
          e.includes('Elite rooms (#1, #2)') &&
          e.includes('jointly block all non-elite critical paths'),
      ),
    ).toBe(true);

    // Adding a third non-elite bypass corridor below both elite rooms makes both strictly optional!
    const parallelWithBypass = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '##,#########,##',
        '##,#.......#,##',
        '##,.........,##',
        '##,#.......#,##',
        '##,#########,##',
        '##,,,,,,,,,,,##',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
          { id: 2, x: 4, y: 5, width: 7, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
          { id: 3, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        eliteTrials: [
          makeEliteTrial({ id: 'et_upper', pos: { x: 7, y: 2 } }),
          makeEliteTrial({ id: 'et_lower', pos: { x: 7, y: 6 } }),
        ],
      },
    );
    const parallelBypassRes = validateDungeonFloor(deepFreeze(parallelWithBypass));
    expect(parallelBypassRes.ok).toBe(true);
    expect(parallelBypassRes.errors).toEqual([]);
  });

  it('rejects an active trap blocking the sole path to an unresolved elite trial, and passes once resolved or trap disarmed/triggered (including switched bypassOrigin)', () => {
    // Spawn (0) connects to stairs (1) directly along row 2 & 4 (so elite room #2 is optional).
    // Elite room #2 spans x=10..16, y=1..3 with center (11,2) reachable trap-free,
    // while internal partition doorway (13,2) holds an active trap sealing off unresolved trial at (15,2).
    const partitionedTrialFloor = makeSyntheticFloor(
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
          { id: 2, x: 10, y: 1, width: 7, height: 3, center: { x: 11, y: 2 }, kind: 'elite' },
        ],
        eliteTrials: [
          makeEliteTrial({ id: 'et_sealed', pos: { x: 15, y: 2 }, resolved: false }),
        ],
        traps: [makeTrap({ id: 'trap_et_gate', pos: { x: 13, y: 2 } })],
      },
    );

    const blockedRes = validateDungeonFloor(deepFreeze(partitionedTrialFloor));
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.metrics.eliteTrialCount).toBe(1);
    expect(blockedRes.errors).toEqual([
      'Trap-free bypass violation: unresolved elite trial "et_sealed" at (15, 2) is unreachable without stepping on an active trap',
    ]);

    // Passes once resolved (even while trap_et_gate remains active)
    expect(
      validateDungeonFloor(markEliteTrialResolved(partitionedTrialFloor, 'et_sealed')).ok,
    ).toBe(true);

    // Passes once trap is disarmed or triggered (even while trial remains unresolved)
    expect(
      validateDungeonFloor(markTrapDisarmed(partitionedTrialFloor, 'trap_et_gate')).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markTrapTriggered(partitionedTrialFloor, 'trap_et_gate')).ok,
    ).toBe(true);

    // Passes with explicit allowTrapOnCriticalPath: true opt-out
    expect(
      validateDungeonFloor(partitionedTrialFloor, { allowTrapOnCriticalPath: true }).ok,
    ).toBe(true);

    // Mid-run switched bypassOrigin: player stands on another active trap at (8,2)
    const playerOnOtherTrap: DungeonFloor = {
      ...partitionedTrialFloor,
      playerPos: { x: 8, y: 2 },
      visible: computeVisible(
        partitionedTrialFloor.width,
        partitionedTrialFloor.height,
        partitionedTrialFloor.tiles,
        { x: 8, y: 2 },
        partitionedTrialFloor.visionRadius,
      ),
      explored: partitionedTrialFloor.tiles.map(() => true),
      traps: [
        ...(partitionedTrialFloor.traps ?? []),
        makeTrap({ id: 'trap_under_player', pos: { x: 8, y: 2 } }),
      ],
    };
    const switchedBypassRes = validateDungeonFloor(deepFreeze(playerOnOtherTrap), {
      allowPlayerOutsideSpawn: true,
    });
    expect(switchedBypassRes.ok).toBe(false);
    expect(
      switchedBypassRes.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('et_sealed'),
      ),
    ).toBe(true);
  });

  it('handles malformed runtime floor.eliteTrials gracefully without throwing and keeps advanceEncounters pure', () => {
    const base = generateDungeonFloor(createTestRng(4242), {
      floorIndex: 4,
      useFloorProfile: true,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeTraps: true,
      includeEliteTrial: true,
    });

    const malformedLists: readonly unknown[] = [
      {},
      [null],
      [42],
      [{ id: 'bad_pos', pos: null, kind: 'iron_gauntlet', rewardKind: 'rare_relic', resolved: false }],
      [{ id: 'oob_trial', pos: { x: -3, y: 999 }, kind: 'iron_gauntlet', rewardKind: 'rare_relic', resolved: false }],
      [{ id: 'resolved_trial', pos: { x: base.playerPos.x, y: base.playerPos.y }, kind: 'echo_duel', rewardKind: 'high_bond_sigil', resolved: true }],
    ];

    for (const malformed of malformedLists) {
      const badFloor = {
        ...base,
        eliteTrials: malformed as unknown as readonly EliteTrialNode[],
      };
      expect(() => renderDungeonAscii(badFloor, 'full')).not.toThrow();
      expect(() => renderDungeonAscii(badFloor, 'fog')).not.toThrow();
      const mask = buildCorrodeTideMask(badFloor);
      expect(mask.length).toBe(base.width * base.height);
      expect(() => movePlayer(badFloor, 'right')).not.toThrow();
      expect(() => markEliteTrialResolved(badFloor, 'elite_trial_f4_0')).not.toThrow();
    }

    // advanceEncounters preserves frozen floor.eliteTrials untouched while chasing encounters step
    const chasingFloor = deepFreeze({
      ...base,
      encounters: base.encounters.map((e, i) =>
        i === 0 ? { ...e, aiState: 'chasing' as const } : e,
      ),
    });
    const adv = advanceEncounters(chasingFloor);
    expect(adv.floor.eliteTrials).toBe(chasingFloor.eliteTrials);

    // markEliteTrialResolved skips malformed leading null entries and still resolves valid entry cleanly
    const validTrial = makeEliteTrial({
      id: 'et_after_null',
      pos: { x: base.playerPos.x, y: base.playerPos.y },
    });
    const mixedFloor = deepFreeze({
      ...base,
      eliteTrials: [null as unknown as EliteTrialNode, validTrial],
    });
    const resolvedMixed = markEliteTrialResolved(mixedFloor, 'et_after_null');
    expect(resolvedMixed).not.toBe(mixedFloor);
    expect(resolvedMixed.eliteTrials?.[1]?.resolved).toBe(true);

    // Malformed Array entries, Array pos, and objects missing boolean `resolved` or string `id`
    // must NOT hijack movePlayer, get corrupted by markEliteTrialResolved, or render phantom '*'.
    const simpleFloor = makeSyntheticFloor(['#####', '#..>#', '#####'], { x: 1, y: 1 });
    const arrayEntry = Object.assign([], {
      id: 'arr_trial',
      pos: { x: 2, y: 1 },
      resolved: false,
    });
    const arrayPosEntry = {
      id: 'arr_pos_trial',
      pos: Object.assign([2, 1], { x: 2, y: 1 }),
      resolved: false,
    };
    const missingFieldsEntry = { pos: { x: 2, y: 1 } };
    const missingIdEntry = { pos: { x: 2, y: 1 }, resolved: false };

    for (const badEntry of [arrayEntry, arrayPosEntry, missingFieldsEntry, missingIdEntry]) {
      const f = deepFreeze({
        ...simpleFloor,
        eliteTrials: [badEntry as unknown as EliteTrialNode],
      });
      const step = movePlayer(f, 'right');
      expect(step.moved).toBe(true);
      expect(step.outcome).toBe('moved');
      expect(step.eliteTrialId).toBeUndefined();
      expect(renderDungeonAscii(f, 'full').split('\n')[1]?.[2]).toBe('.');
      const fogOnly = {
        ...f,
        visible: f.tiles.map(() => false),
        explored: f.tiles.map(() => true),
      };
      expect(renderDungeonAscii(fogOnly, 'fog').split('\n')[1]?.[2]).toBe(':');
      expect(buildCorrodeTideMask(f).length).toBe(simpleFloor.width * simpleFloor.height);
    }

    const arrayFloor = deepFreeze({
      ...simpleFloor,
      eliteTrials: [arrayEntry as unknown as EliteTrialNode],
    });
    expect(markEliteTrialResolved(arrayFloor, 'arr_trial')).toBe(arrayFloor);

    // Non-string eliteTrialId or malformed entries missing string `id` / boolean `resolved`
    // must be returned unchanged by markEliteTrialResolved.
    const missingIdFloor = deepFreeze({
      ...simpleFloor,
      eliteTrials: [missingIdEntry as unknown as EliteTrialNode],
    });
    expect(
      markEliteTrialResolved(missingIdFloor, undefined as unknown as string),
    ).toBe(missingIdFloor);
    expect(markEliteTrialResolved(missingIdFloor, 123 as unknown as string)).toBe(
      missingIdFloor,
    );

    const missingResolvedFloor = deepFreeze({
      ...simpleFloor,
      eliteTrials: [{ id: 'bad_no_resolved', pos: { x: 2, y: 1 } } as unknown as EliteTrialNode],
    });
    expect(markEliteTrialResolved(missingResolvedFloor, 'bad_no_resolved')).toBe(
      missingResolvedFloor,
    );

    const nonBoolResolvedFloor = deepFreeze({
      ...simpleFloor,
      eliteTrials: [
        { id: 'bad_str_resolved', pos: { x: 2, y: 1 }, resolved: 'no' } as unknown as EliteTrialNode,
      ],
    });
    expect(markEliteTrialResolved(nonBoolResolvedFloor, 'bad_str_resolved')).toBe(
      nonBoolResolvedFloor,
    );

    // Duplicate IDs where a malformed or already-resolved entry precedes a valid unresolved entry:
    // movePlayer triggers the valid entry, and markEliteTrialResolved must skip entry 0 and resolve entry 1.
    for (const leadingEntry of [
      { id: 'dup_trial', pos: { x: 2, y: 1 }, resolved: 'bogus' },
      { id: 'dup_trial', pos: { x: 2, y: 1 } },
      makeEliteTrial({ id: 'dup_trial', pos: { x: 2, y: 1 }, resolved: true }),
    ]) {
      const dupFloor = deepFreeze({
        ...simpleFloor,
        eliteTrials: [
          leadingEntry as unknown as EliteTrialNode,
          makeEliteTrial({ id: 'dup_trial', pos: { x: 2, y: 1 }, resolved: false }),
        ],
      });
      const step = movePlayer(dupFloor, 'right');
      expect(step.outcome).toBe('elite_trial');
      expect(step.eliteTrialId).toBe('dup_trial');
      const resolved = markEliteTrialResolved(deepFreeze(step.floor), 'dup_trial');
      expect(resolved).not.toBe(step.floor);
      expect(resolved.eliteTrials?.[0]).toBe(dupFloor.eliteTrials?.[0]);
      expect(resolved.eliteTrials?.[1]?.resolved).toBe(true);
      // Subsequent call is an idempotent no-op
      expect(markEliteTrialResolved(deepFreeze(resolved), 'dup_trial')).toBe(resolved);
    }
  });

  it('handles validator structural edge cases: multiple trials in one room, empty second elite room, corridor tile inside elite room, 1-room floor, and stairs_down tile error', () => {
    const base = generateDungeonFloor(createTestRng(12345), {
      floorIndex: 2,
      includeEliteTrial: true,
    });
    expect(validateDungeonFloor(base).ok).toBe(true);
    const eliteRoom = base.rooms.find((r) => r.kind === 'elite')!;
    const trial0 = base.eliteTrials![0]!;

    // 1. Multiple distinct valid elite trials inside the same optional 'elite' room -> ok: true, eliteTrialCount: 2
    const secondPos: Point =
      eliteRoom.x !== trial0.pos.x || eliteRoom.y !== trial0.pos.y
        ? { x: eliteRoom.x, y: eliteRoom.y }
        : { x: eliteRoom.x + 1, y: eliteRoom.y };
    const twoInOneRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        encounters: base.encounters.filter(
          (e) => e.pos.x !== secondPos.x || e.pos.y !== secondPos.y,
        ),
        eliteTrials: [trial0, { ...trial0, id: 'elite_trial_f2_1', pos: secondPos }],
      }),
    );
    expect(twoInOneRes.ok).toBe(true);
    expect(twoInOneRes.metrics.eliteTrialCount).toBe(2);

    // 2. Multiple 'elite' rooms where only one has an EliteTrialNode -> ok: false
    const normalRoom = base.rooms.find((r) => r.kind === 'normal')!;
    const secondEmptyRoomRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        rooms: base.rooms.map((r) =>
          r.id === normalRoom.id ? { ...r, kind: 'elite' as const } : r,
        ),
      }),
    );
    expect(secondEmptyRoomRes.ok).toBe(false);
    expect(
      secondEmptyRoomRes.errors.some(
        (e) =>
          e.includes(`Elite room #${normalRoom.id}`) &&
          e.includes('no corresponding EliteTrialNode'),
      ),
    ).toBe(true);

    // 3. Elite trial on a walkable 'corridor' tile inside an optional 'elite' room -> ok: true
    const corridorTrialFloor = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '#######,#######',
        '#####.....#####',
        '#####..,..#####',
        '#####.....#####',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'normal' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
          { id: 3, x: 5, y: 5, width: 5, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
        ],
        eliteTrials: [
          makeEliteTrial({ id: 'et_on_corridor_tile', pos: { x: 7, y: 6 } }),
        ],
      },
    );
    expect(corridorTrialFloor.tiles[6 * corridorTrialFloor.width + 7]).toBe('corridor');
    expect(validateDungeonFloor(deepFreeze(corridorTrialFloor)).ok).toBe(true);

    // 4. Single-room ('spawn') floor with an elite trial -> rejected as orphan trial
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
        eliteTrials: [makeEliteTrial({ id: 'et_one_room', pos: { x: 4, y: 2 } })],
      },
    );
    const oneRoomRes = validateDungeonFloor(deepFreeze(oneRoomFloor));
    expect(oneRoomRes.ok).toBe(false);
    expect(
      oneRoomRes.errors.some((e) => e.includes('not placed inside any elite room')),
    ).toBe(true);

    // 5. Elite trial on stairs_down tile explicitly triggers stairs_down error
    const onStairsRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        eliteTrials: [makeEliteTrial({ id: 'et_on_stairs_tile', pos: base.stairsPos })],
      }),
    );
    expect(onStairsRes.ok).toBe(false);
    expect(
      onStairsRes.errors.some((e) => e.includes('cannot be placed on a stairs_down tile')),
    ).toBe(true);
  });

  it('rejects active traps blocking the sole non-elite bypass corridor (joint activeTraps U eliteRooms invariant), without double-reporting single-cause failures', () => {
    // Spawn #0 -> Elite #1 -> Stairs #2 on top, plus lower bypass corridor along row 5.
    // Placing an active trap at (7,5) leaves stairs reachable trap-free (through Elite #1)
    // and reachable elite-free (through trap at (7,5)), but disconnects G \ (activeTraps U eliteRooms)!
    const trapBlocksSoleBypass = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '##,#########,##',
        '##,,,,,,,,,,,##',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        eliteTrials: [makeEliteTrial({ id: 'et_joint_bridge', pos: { x: 7, y: 2 } })],
        traps: [makeTrap({ id: 'trap_sole_bypass', pos: { x: 7, y: 5 } })],
      },
    );

    const jointRes = validateDungeonFloor(deepFreeze(trapBlocksSoleBypass));
    expect(jointRes.ok).toBe(false);
    expect(
      jointRes.errors.some(
        (e) =>
          e.includes('jointly block') &&
          e.includes('stairsPos') &&
          e.includes('#1'),
      ),
    ).toBe(true);

    // Passes once trap is disarmed or triggered, or when allowTrapOnCriticalPath is true
    expect(
      validateDungeonFloor(markTrapDisarmed(trapBlocksSoleBypass, 'trap_sole_bypass')).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markTrapTriggered(trapBlocksSoleBypass, 'trap_sole_bypass')).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(trapBlocksSoleBypass, { allowTrapOnCriticalPath: true }).ok,
    ).toBe(true);

    // Mid-run validation when player is currently standing inside Elite #1 (allowPlayerOutsideSpawn: true)
    // STILL catches the joint trap+elite bypass violation from spawnRoom!
    const playerInsideEliteJoint: DungeonFloor = {
      ...trapBlocksSoleBypass,
      playerPos: { x: 6, y: 2 },
      visible: computeVisible(
        trapBlocksSoleBypass.width,
        trapBlocksSoleBypass.height,
        trapBlocksSoleBypass.tiles,
        { x: 6, y: 2 },
        trapBlocksSoleBypass.visionRadius,
      ),
      explored: trapBlocksSoleBypass.tiles.map(() => true),
    };
    const midRunJointRes = validateDungeonFloor(deepFreeze(playerInsideEliteJoint), {
      allowPlayerOutsideSpawn: true,
    });
    expect(midRunJointRes.ok).toBe(false);
    expect(
      midRunJointRes.errors.some(
        (e) =>
          e.includes('jointly block') &&
          e.includes('stairsPos') &&
          e.includes('#1'),
      ),
    ).toBe(true);

    // When a trap ALONE disconnects stairsPos (even through the elite room),
    // report the trap-only violation and do NOT emit a redundant joint trap+elite error for stairsPos.
    const trapAloneBlocksStairs = makeSyntheticFloor(
      [
        '#################',
        '#...#.....###...#',
        '#...,.....,,,.>.#',
        '#...#.....,##...#',
        '##,#######,######',
        '##,,,,,,,,,######',
        '#################',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
          { id: 2, x: 13, y: 1, width: 3, height: 3, center: { x: 14, y: 2 }, kind: 'stairs' },
        ],
        eliteTrials: [makeEliteTrial({ id: 'et_not_joint_cause', pos: { x: 7, y: 2 } })],
        traps: [makeTrap({ id: 'trap_choke_alone', pos: { x: 11, y: 2 } })],
      },
    );
    // Disarming trap_choke_alone makes the floor 100% valid, proving Elite #1 is genuinely optional.
    const disarmedTrapAloneRes = validateDungeonFloor(
      deepFreeze(markTrapDisarmed(trapAloneBlocksStairs, 'trap_choke_alone')),
    );
    expect(disarmedTrapAloneRes.ok).toBe(true);
    expect(disarmedTrapAloneRes.errors).toEqual([]);

    const trapAloneRes = validateDungeonFloor(deepFreeze(trapAloneBlocksStairs));
    expect(trapAloneRes.ok).toBe(false);
    expect(
      trapAloneRes.errors.some((e) => e.includes('Elite room #1 blocks')),
    ).toBe(false);
    expect(
      trapAloneRes.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('stairsPos'),
      ),
    ).toBe(true);
    expect(
      trapAloneRes.errors.some(
        (e) => e.includes('jointly block') && e.includes('stairsPos'),
      ),
    ).toBe(false);

    // Mid-run with playerPos on the stairs side of trap_choke_alone: trapBlockedTargets does NOT
    // contain 'stairs' and trapFreeDist[spawnCenter] === -1, exercising spawnTrapOnlyDist fallback.
    const trapAloneMidRunStairsSide: DungeonFloor = {
      ...trapAloneBlocksStairs,
      playerPos: { x: 13, y: 2 },
    };
    const trapAloneMidRunRes = validateDungeonFloor(
      deepFreeze(trapAloneMidRunStairsSide),
      { allowPlayerOutsideSpawn: true },
    );
    expect(trapAloneMidRunRes.ok).toBe(false);
    expect(
      trapAloneMidRunRes.errors.some((e) => e.includes('Elite room #1 blocks')),
    ).toBe(false);
    expect(
      trapAloneMidRunRes.errors.some(
        (e) => e.includes('jointly block') && e.includes('stairsPos'),
      ),
    ).toBe(false);

    // When Elite #1 ALONE disconnects stairsPos and an unrelated non-blocking trap exists elsewhere,
    // report the elite-only error and do NOT emit a redundant joint trap+elite error for stairsPos.
    const eliteAloneWithUnrelatedTrap = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '#####..########',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        eliteTrials: [makeEliteTrial({ id: 'et_alone_cause', pos: { x: 7, y: 2 } })],
        traps: [makeTrap({ id: 'trap_unrelated', pos: { x: 5, y: 4 } })],
      },
    );
    const eliteAloneRes = validateDungeonFloor(deepFreeze(eliteAloneWithUnrelatedTrap));
    expect(eliteAloneRes.ok).toBe(false);
    expect(
      eliteAloneRes.errors.some(
        (e) => e.includes('Elite room #1 blocks the critical path') && e.includes('stairsPos'),
      ),
    ).toBe(true);
    expect(
      eliteAloneRes.errors.some(
        (e) => e.includes('jointly block') && e.includes('stairsPos'),
      ),
    ).toBe(false);
  });

  it('rejects shrine/sanctuary/vault/altar/room trapped behind an elite room, sanctuary inside an elite room, and non-masked joint stairs block across two elite rooms', () => {
    // Spawn #0 directly connected to Stairs #1 along row 2;
    // Spawn #0 connects downward to Elite #2, and Side Room #3 is ONLY reachable through Elite #2!
    const trappedSideLayout = [
      '###############',
      '#...#...#######',
      '#...,..>#######',
      '#...#...#######',
      '##,############',
      '#...#.....#####',
      '#...,.....#####',
      '#...#.....#####',
      '###############',
    ] as const;

    const trappedWithBypassLayout = [
      '###############',
      '#...#...#######',
      '#...,..>#######',
      '#...#...#######',
      '##,###,########',
      '#...#.....#####',
      '#...,.....#####',
      '#...#.....#####',
      '###############',
    ] as const;

    const baseRooms = (sideKind: Room['kind']): readonly Room[] => [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
      { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'elite' },
      { id: 3, x: 5, y: 5, width: 5, height: 3, center: { x: 7, y: 6 }, kind: sideKind },
    ];

    // (a1) Shrine trapped behind Elite #2
    const trappedShrine = makeSyntheticFloor(trappedSideLayout, { x: 2, y: 2 }, {
      rooms: baseRooms('shrine'),
      eliteTrials: [makeEliteTrial({ id: 'et_guard_shrine', pos: { x: 2, y: 6 } })],
      shrines: [{ id: 'shrine_trapped', pos: { x: 7, y: 6 }, claimed: false }],
    });
    const trappedShrineRes = validateDungeonFloor(deepFreeze(trappedShrine));
    expect(trappedShrineRes.ok).toBe(false);
    expect(
      trappedShrineRes.errors.some(
        (e) => e.includes('Elite room #2') && e.includes('shrine "shrine_trapped"'),
      ),
    ).toBe(true);

    // (a2) Sanctuary trapped behind Elite #2
    const trappedSanctuary = makeSyntheticFloor(trappedSideLayout, { x: 2, y: 2 }, {
      rooms: baseRooms('normal'),
      eliteTrials: [makeEliteTrial({ id: 'et_guard_sanc', pos: { x: 2, y: 6 } })],
      sanctuaries: [{ id: 'sanc_trapped', pos: { x: 7, y: 6 }, used: false }],
    });
    const trappedSancRes = validateDungeonFloor(deepFreeze(trappedSanctuary));
    expect(trappedSancRes.ok).toBe(false);
    expect(
      trappedSancRes.errors.some(
        (e) => e.includes('Elite room #2') && e.includes('sanctuary "sanc_trapped"'),
      ),
    ).toBe(true);

    // (a3) Vault trapped behind Elite #2
    const trappedVault = makeSyntheticFloor(trappedSideLayout, { x: 2, y: 2 }, {
      rooms: baseRooms('vault'),
      eliteTrials: [makeEliteTrial({ id: 'et_guard_vault', pos: { x: 2, y: 6 } })],
      vaults: [{ id: 'vault_trapped', pos: { x: 7, y: 6 }, opened: false, alertRadius: 6 }],
    });
    const trappedVaultRes = validateDungeonFloor(deepFreeze(trappedVault));
    expect(trappedVaultRes.ok).toBe(false);
    expect(
      trappedVaultRes.errors.some(
        (e) => e.includes('Elite room #2') && e.includes('vault "vault_trapped"'),
      ),
    ).toBe(true);

    // (a4) Unused altar trapped behind Elite #2
    const trappedAltar = makeSyntheticFloor(trappedSideLayout, { x: 2, y: 2 }, {
      rooms: baseRooms('altar'),
      eliteTrials: [makeEliteTrial({ id: 'et_guard_altar', pos: { x: 2, y: 6 } })],
      altars: [makeAltar({ id: 'altar_trapped', pos: { x: 7, y: 6 }, used: false })],
    });
    const trappedAltarRes = validateDungeonFloor(deepFreeze(trappedAltar));
    expect(trappedAltarRes.ok).toBe(false);
    expect(
      trappedAltarRes.errors.some(
        (e) => e.includes('Elite room #2') && e.includes('altar "altar_trapped"'),
      ),
    ).toBe(true);

    // (a5) Normal room trapped behind Elite #2
    const trappedRoom = makeSyntheticFloor(trappedSideLayout, { x: 2, y: 2 }, {
      rooms: baseRooms('normal'),
      eliteTrials: [makeEliteTrial({ id: 'et_guard_room', pos: { x: 2, y: 6 } })],
    });
    const trappedRoomRes = validateDungeonFloor(deepFreeze(trappedRoom));
    expect(trappedRoomRes.ok).toBe(false);
    expect(
      trappedRoomRes.errors.some(
        (e) => e.includes('Elite room #2') && e.includes('room #3'),
      ),
    ).toBe(true);

    // (a6) Unresolved boss encounter trapped behind Elite #2
    const trappedBoss = makeSyntheticFloor(trappedSideLayout, { x: 2, y: 2 }, {
      isBossFloor: true,
      stairsUnlocked: false,
      rooms: baseRooms('normal'),
      eliteTrials: [makeEliteTrial({ id: 'et_guard_boss', pos: { x: 2, y: 6 } })],
      encounters: [
        {
          id: 'boss_trapped',
          pos: { x: 7, y: 6 },
          speciesId: 'ash_warden',
          tier: 'boss',
          resolved: false,
          aiState: 'idle',
          aggroRadius: 5,
        },
      ],
    });
    const trappedBossRes = validateDungeonFloor(deepFreeze(trappedBoss), {
      allowBossOutsideStairs: true,
    });
    expect(trappedBossRes.ok).toBe(false);
    expect(
      trappedBossRes.errors.some(
        (e) =>
          e.includes('Elite room #2') &&
          e.includes('unresolved boss encounter "boss_trapped"'),
      ),
    ).toBe(true);

    // Adding a non-elite bypass corridor at (6,4) makes Side Room #3 + Shrine strictly optional -> ok: true
    const bypassedShrine = makeSyntheticFloor(trappedWithBypassLayout, { x: 2, y: 2 }, {
      rooms: baseRooms('shrine'),
      eliteTrials: [makeEliteTrial({ id: 'et_bypassed_shrine', pos: { x: 2, y: 6 } })],
      shrines: [{ id: 'shrine_bypassed', pos: { x: 7, y: 6 }, claimed: false }],
    });
    expect(validateDungeonFloor(deepFreeze(bypassedShrine)).ok).toBe(true);

    // Putting an active trap on that sole non-elite bypass corridor (6,4) violates joint trap+elite bypass for the shrine!
    const trappedShrineBypass = makeSyntheticFloor(trappedWithBypassLayout, { x: 2, y: 2 }, {
      rooms: baseRooms('shrine'),
      eliteTrials: [makeEliteTrial({ id: 'et_joint_shrine', pos: { x: 2, y: 6 } })],
      shrines: [{ id: 'shrine_joint_blocked', pos: { x: 7, y: 6 }, claimed: false }],
      traps: [makeTrap({ id: 'trap_shrine_bypass', pos: { x: 6, y: 4 } })],
    });
    const jointShrineRes = validateDungeonFloor(deepFreeze(trappedShrineBypass));
    expect(jointShrineRes.ok).toBe(false);
    expect(
      jointShrineRes.errors.some(
        (e) =>
          e.includes('jointly block') &&
          e.includes('shrine "shrine_joint_blocked"') &&
          e.includes('#2'),
      ),
    ).toBe(true);

    // (b) Sanctuary placed INSIDE an optional dead-end 'elite' room -> rejected!
    const sanctuaryInsideElite = makeSyntheticFloor(
      [
        '###############',
        '#...#...#######',
        '#...,..>#######',
        '#...#...#######',
        '##,############',
        '#.....#########',
        '#.....#########',
        '#.....#########',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
          { id: 2, x: 1, y: 5, width: 5, height: 3, center: { x: 3, y: 6 }, kind: 'elite' },
        ],
        eliteTrials: [makeEliteTrial({ id: 'et_with_sanc', pos: { x: 2, y: 6 } })],
        sanctuaries: [{ id: 'sanc_inside_elite', pos: { x: 4, y: 6 }, used: false }],
      },
    );
    const sancInsideRes = validateDungeonFloor(deepFreeze(sanctuaryInsideElite));
    expect(sancInsideRes.ok).toBe(false);
    expect(
      sancInsideRes.errors.some(
        (e) => e.includes('Elite room #2') && e.includes('sanctuary "sanc_inside_elite"'),
      ),
    ).toBe(true);

    // (c) Individual shrine block on Elite #1 MUST NOT mask joint stairs block across Elite #1 and #2!
    const individualPlusJoint = makeSyntheticFloor(
      [
        '###############',
        '#####...#######',
        '#####...#######',
        '#####...#######',
        '######,########',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '##,#########,##',
        '##,#.......#,##',
        '##,.........,##',
        '##,#.......#,##',
        '###############',
      ],
      { x: 2, y: 6 },
      {
        rooms: [
          { id: 0, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'spawn' },
          { id: 1, x: 5, y: 5, width: 5, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
          { id: 2, x: 4, y: 9, width: 7, height: 3, center: { x: 7, y: 10 }, kind: 'elite' },
          { id: 3, x: 11, y: 5, width: 3, height: 3, center: { x: 12, y: 6 }, kind: 'stairs' },
          { id: 4, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'shrine' },
        ],
        eliteTrials: [
          makeEliteTrial({ id: 'et_upper_mixed', pos: { x: 7, y: 6 } }),
          makeEliteTrial({ id: 'et_lower_mixed', pos: { x: 7, y: 10 } }),
        ],
        shrines: [{ id: 'shrine_behind_e1', pos: { x: 6, y: 2 }, claimed: false }],
      },
    );
    const mixedRes = validateDungeonFloor(deepFreeze(individualPlusJoint));
    expect(mixedRes.ok).toBe(false);
    // Individual error for Elite #1 blocking shrine_behind_e1
    expect(
      mixedRes.errors.some(
        (e) => e.includes('Elite room #1') && e.includes('shrine "shrine_behind_e1"'),
      ),
    ).toBe(true);
    // Joint error for Elite #1, #2 jointly blocking stairsPos MUST NOT be masked!
    expect(
      mixedRes.errors.some(
        (e) =>
          e.includes('Elite rooms (#1, #2)') &&
          e.includes('jointly block all non-elite critical paths') &&
          e.includes('stairsPos'),
      ),
    ).toBe(true);
    // And shrine_behind_e1 must NOT be double-reported in the joint check
    expect(
      mixedRes.errors.some(
        (e) =>
          e.includes('jointly block') && e.includes('shrine "shrine_behind_e1"'),
      ),
    ).toBe(false);

    // (d) Two elite rooms in series (spawn -> elite #2 -> elite #3 dead-end):
    // individual check on elite #2 catches room #3 (elite), without redundant joint error on room #3.
    const seriesEliteDeadEnd = makeSyntheticFloor(
      [
        '###############',
        '#...#...#######',
        '#...,..>#######',
        '#...#...#######',
        '##,############',
        '#...#...#######',
        '#...,...#######',
        '#...#...#######',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
          { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'elite' },
          { id: 3, x: 5, y: 5, width: 3, height: 3, center: { x: 6, y: 6 }, kind: 'elite' },
        ],
        eliteTrials: [
          makeEliteTrial({ id: 'et_series_2', pos: { x: 2, y: 6 } }),
          makeEliteTrial({ id: 'et_series_3', pos: { x: 6, y: 6 } }),
        ],
      },
    );
    const seriesRes = validateDungeonFloor(deepFreeze(seriesEliteDeadEnd));
    expect(seriesRes.ok).toBe(false);
    expect(
      seriesRes.errors.some(
        (e) => e.includes('Elite room #2') && e.includes('room #3 (elite)'),
      ),
    ).toBe(true);
    expect(seriesRes.errors.some((e) => e.includes('jointly block'))).toBe(false);

    // (e) Two parallel elite rooms (#1, #2) + trapped 3rd bypass corridor:
    // traps alone and elites alone both leave stairs reachable, but activeTraps U (#1, #2) disconnects stairs!
    const twoParallelTrappedBypass = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '##,#########,##',
        '##,#.......#,##',
        '##,.........,##',
        '##,#.......#,##',
        '##,#########,##',
        '##,,,,,,,,,,,##',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
          { id: 2, x: 4, y: 5, width: 7, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
          { id: 3, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        eliteTrials: [
          makeEliteTrial({ id: 'et_p1', pos: { x: 7, y: 2 } }),
          makeEliteTrial({ id: 'et_p2', pos: { x: 7, y: 6 } }),
        ],
        traps: [makeTrap({ id: 'trap_3rd_bypass', pos: { x: 7, y: 9 } })],
      },
    );
    const twoParallelTrapRes = validateDungeonFloor(deepFreeze(twoParallelTrappedBypass));
    expect(twoParallelTrapRes.ok).toBe(false);
    expect(
      twoParallelTrapRes.errors.some(
        (e) =>
          e.includes('Trap-free & non-elite bypass violation') &&
          e.includes('(#1, #2)') &&
          e.includes('stairsPos'),
      ),
    ).toBe(true);

    // (f) Mid-run player standing directly ON the sole bypass trap (allowPlayerOutsideSpawn: true)
    // and mid-run active trap on spawnRoom.center both still detect the downstream joint trap+elite cut!
    const midRunBase = makeSyntheticFloor(
      [
        '###############',
        '#...#.....#...#',
        '#...,.....,.>.#',
        '#...#.....#...#',
        '##,#########,##',
        '##,,,,,,,,,,,##',
        '###############',
      ],
      { x: 7, y: 5 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
          { id: 2, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
        eliteTrials: [makeEliteTrial({ id: 'et_mid_joint', pos: { x: 7, y: 2 } })],
        traps: [makeTrap({ id: 'trap_under_mid_player', pos: { x: 7, y: 5 } })],
      },
    );
    const midOnTrapRes = validateDungeonFloor(deepFreeze(midRunBase), {
      allowPlayerOutsideSpawn: true,
    });
    expect(midOnTrapRes.ok).toBe(false);
    expect(
      midOnTrapRes.errors.some(
        (e) => e.includes('Trap-free & non-elite bypass violation') && e.includes('stairsPos'),
      ),
    ).toBe(true);

    const midSpawnCenterTrapped: DungeonFloor = {
      ...midRunBase,
      playerPos: { x: 6, y: 2 },
      visible: computeVisible(
        midRunBase.width,
        midRunBase.height,
        midRunBase.tiles,
        { x: 6, y: 2 },
        midRunBase.visionRadius,
      ),
      explored: midRunBase.tiles.map(() => true),
      traps: [
        ...(midRunBase.traps ?? []),
        makeTrap({ id: 'trap_spawn_center', pos: { x: 2, y: 2 } }),
      ],
    };
    const midSpawnCenterRes = validateDungeonFloor(deepFreeze(midSpawnCenterTrapped), {
      allowPlayerOutsideSpawn: true,
    });
    expect(midSpawnCenterRes.ok).toBe(false);
    expect(
      midSpawnCenterRes.errors.some(
        (e) => e.includes('Trap-free & non-elite bypass violation') && e.includes('stairsPos'),
      ),
    ).toBe(true);

    // (g) Partitioned normal room whose room.center is only reachable through an elite room
    // (even though an edge tile of the room is reachable via a bypass) must be rejected!
    const partitionedNormalCenterBehindElite = makeSyntheticFloor(
      [
        '#################',
        '#...#...#########',
        '#...,..>#########',
        '#...#...#########',
        '##,###,##########',
        '#...#...#...#####',
        '#...#...#...#####',
        '#...#...#...#####',
        '##,#######,######',
        '##,,,,,,,,,######',
        '#################',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
          { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'elite' },
          { id: 3, x: 5, y: 5, width: 7, height: 3, center: { x: 10, y: 6 }, kind: 'normal' },
        ],
        eliteTrials: [makeEliteTrial({ id: 'et_part_guard', pos: { x: 2, y: 6 } })],
      },
    );
    const partCenterRes = validateDungeonFloor(
      deepFreeze(partitionedNormalCenterBehindElite),
    );
    expect(partCenterRes.ok).toBe(false);
    expect(
      partCenterRes.errors.some(
        (e) => e.includes('Elite room #2') && e.includes('room #3 (normal)'),
      ),
    ).toBe(true);
  });
});

describe('Audit 03fda16f Finding 4: Step 9 Vault & Step 9.5 Altar optional-side-chamber reservation for Step 9.6 Elite Trial', () => {
  it('prevents Step 9.5 Altar and Step 9 Vault from stealing the sole strictly-optional side chamber on concrete legacy & five-floor profile seeds while keeping zero RNG drift and bit-identical toggle parity', () => {
    const manhattan = (a: Point, b: Point): number =>
      Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

    const reproCases: readonly {
      readonly label: string;
      readonly seed: number;
      readonly floorIndex: number;
      readonly useFloorProfile: boolean;
    }[] = [
      // Step 9.5 direct Altar topology theft (legacy & five-floor profiles)
      { label: 'Step 9.5 theft F4 legacy seed=31693', seed: 31693, floorIndex: 4, useFloorProfile: false },
      { label: 'Step 9.5 theft F5 legacy seed=237587', seed: 237587, floorIndex: 5, useFloorProfile: false },
      { label: 'Step 9.5 theft F2 profile seed=4014964', seed: 4014964, floorIndex: 2, useFloorProfile: true },
      { label: 'Step 9.5 theft F4 profile seed=4030802', seed: 4030802, floorIndex: 4, useFloorProfile: true },
      // Step 9 direct Vault topology theft (legacy & five-floor profiles)
      { label: 'Step 9 direct theft F2 legacy seed=1164110', seed: 1164110, floorIndex: 2, useFloorProfile: false },
      { label: 'Step 9 direct theft F3 profile seed=4695998', seed: 4695998, floorIndex: 3, useFloorProfile: true },
      { label: 'Step 9 direct theft F3 profile seed=5131543', seed: 5131543, floorIndex: 3, useFloorProfile: true },
      // Step 9 cascading Vault theft forcing Step 9.5 Altar onto the sole remaining clean optional room
      { label: 'Step 9 cascading theft F1 legacy seed=403886', seed: 403886, floorIndex: 1, useFloorProfile: false },
      { label: 'Step 9 cascading theft F1 profile seed=4838540', seed: 4838540, floorIndex: 1, useFloorProfile: true },
      { label: 'Step 9 cascading theft F3 profile seed=4498023', seed: 4498023, floorIndex: 3, useFloorProfile: true },
    ];

    for (const tc of reproCases) {
      const baseCfg = {
        floorIndex: tc.floorIndex,
        useFloorProfile: tc.useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      } as const;

      const rngWithoutElite = createTestRng(tc.seed);
      const rngWithElite = createTestRng(tc.seed);
      const withoutElite = generateDungeonFloor(rngWithoutElite, baseCfg);
      const withElite = generateDungeonFloor(rngWithElite, {
        ...baseCfg,
        includeEliteTrial: true,
      });

      // Zero extra RNG drift & strict bit-identical non-elite parity (including altars, vaults, sanctuaries, shrines)
      expect(rngWithElite.nextInt(0, 1_000_000), tc.label).toBe(
        rngWithoutElite.nextInt(0, 1_000_000),
      );
      expect(rngWithElite.nextFloat(), tc.label).toBe(rngWithoutElite.nextFloat());
      expect(withElite.altars, tc.label).toEqual(withoutElite.altars);
      expect(withElite.vaults, tc.label).toEqual(withoutElite.vaults);
      expect(withElite.sanctuaries, tc.label).toEqual(withoutElite.sanctuaries);
      expect(withElite.shrines, tc.label).toEqual(withoutElite.shrines);
      expect(
        hasEncounterEvictionParity(
          withoutElite,
          withElite,
          withElite.rooms.filter((r) => r.kind === 'elite'),
        ),
        tc.label,
      ).toBe(true);
      expect(withElite.tiles, tc.label).toEqual(withoutElite.tiles);
      expect(
        withElite.rooms.map((r) => (r.kind === 'elite' ? { ...r, kind: 'normal' as const } : r)),
        tc.label,
      ).toEqual(withoutElite.rooms);

      const val = validateDungeonFloor(
        withElite,
        tc.useFloorProfile ? { requireBossHall: true } : undefined,
      );
      expect(val.ok, `${tc.label}: ${val.errors.join('; ')}`).toBe(true);

      // Vault, Altar, and Elite Trial must ALL be placed simultaneously
      expect(withElite.vaults?.length, `${tc.label} vault`).toBe(1);
      expect(withElite.altars?.length, `${tc.label} altar`).toBe(1);
      expect(withElite.eliteTrials?.length, `${tc.label} eliteTrial`).toBe(1);

      const trial = withElite.eliteTrials?.[0];
      const eliteRoom = withElite.rooms.find((r) => r.kind === 'elite');
      expect(trial, tc.label).toBeDefined();
      expect(eliteRoom, tc.label).toBeDefined();
      if (trial !== undefined && eliteRoom !== undefined) {
        expect(isRoomIndependentlyStrictlyOptional(withElite, eliteRoom), tc.label).toBe(true);
        expect(preservesIndependentJointTrapAndEliteBypass(withElite), tc.label).toBe(true);
        for (const enc of withElite.encounters) {
          if (!enc.resolved) {
            expect(manhattan(trial.pos, enc.pos), tc.label).toBeGreaterThanOrEqual(2);
          }
        }
      }

      const altar = withElite.altars?.[0];
      if (altar !== undefined) {
        for (const enc of withElite.encounters) {
          if (!enc.resolved) {
            expect(manhattan(altar.pos, enc.pos), `${tc.label} altar spacing`).toBeGreaterThanOrEqual(2);
          }
        }
        expect(isAdjacentToCorridorTile(withElite, altar.pos), `${tc.label} altar doorway`).toBe(false);
      }
    }
  });

  it('lifts 1000-seed all-features Elite Trial placement to >=885/1000 (>=98% on non-budget-starved floors) with 0 preventable Step 9.5 Altar topology thefts and 0 toggle-parity regressions', () => {
    const legacySeeds: readonly number[] = Array.from(
      { length: 500 },
      (_, i) => (i + 1) * 7919 + 17,
    );
    const profileSeeds: readonly number[] = Array.from(
      { length: 500 },
      (_, i) => (i + 501) * 7919 + 31,
    );

    const runSweep = (
      seeds: readonly number[],
      useFloorProfile: boolean,
    ): {
      readonly placed: number;
      readonly nonStarvedTotal: number;
      readonly nonStarvedPlaced: number;
      readonly preventableAltarThefts: number;
      readonly validationFailures: number;
    } => {
      let placed = 0;
      let nonStarvedTotal = 0;
      let nonStarvedPlaced = 0;
      let preventableAltarThefts = 0;
      let validationFailures = 0;

      for (let i = 0; i < seeds.length; i++) {
        const seed = seeds[i];
        if (seed === undefined) continue;
        const floorIndex = (i % 5) + 1;
        const floor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeTraps: true,
          includeEliteTrial: true,
        });

        const res = validateDungeonFloor(
          floor,
          useFloorProfile ? { requireBossHall: true } : undefined,
        );
        if (!res.ok) {
          validationFailures++;
        }

        const hasTrial = (floor.eliteTrials?.length ?? 0) === 1;
        if (hasTrial) {
          placed++;
        }

        const normalNonShrineRooms = floor.rooms.filter(
          (r) =>
            r.kind !== 'spawn' &&
            r.kind !== 'stairs' &&
            r.kind !== 'shrine' &&
            !floor.shrines.some((s) => pointInRoom(s.pos, r)),
        );
        const sanctuaryCount = floor.sanctuaries?.length ?? 0;
        const isBudgetStarved = normalNonShrineRooms.length < sanctuaryCount + 3;
        if (!isBudgetStarved) {
          nonStarvedTotal++;
          if (hasTrial) {
            nonStarvedPlaced++;
          }
        }

        // Check for preventable Step 9.5 Altar theft: eliteTrials is empty, altar took
        // an optional room, yet another free non-optional room in the same or cleaner
        // encounter tier remained untouched.
        if (!hasTrial) {
          const altarRoom = floor.rooms.find((r) => r.kind === 'altar');
          const freeNormalRooms = floor.rooms.filter(
            (r) =>
              r.kind === 'normal' &&
              !floor.shrines.some((s) => pointInRoom(s.pos, r)) &&
              !(floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)) &&
              !(floor.vaults ?? []).some((v) => pointInRoom(v.pos, r)) &&
              !(floor.altars ?? []).some((a) => pointInRoom(a.pos, r)),
          );
          if (altarRoom !== undefined && freeNormalRooms.length > 0) {
            // Check whether altarRoom itself is topologically optional (ignoring its own altar node)
            const floorWithoutAltarNode: DungeonFloor = {
              ...floor,
              altars: undefined,
            };
            if (isRoomIndependentlyStrictlyOptional(floorWithoutAltarNode, altarRoom)) {
              const altarHasEnc = floor.encounters.some(
                (e) => !e.resolved && pointInRoom(e.pos, altarRoom),
              );
              const hasSameOrCleanerOther = freeNormalRooms.some((other) => {
                const otherHasEnc = floor.encounters.some(
                  (e) => !e.resolved && pointInRoom(e.pos, other),
                );
                return !otherHasEnc || otherHasEnc === altarHasEnc;
              });
              if (hasSameOrCleanerOther) {
                preventableAltarThefts++;
              }
            }
          }
        }
      }

      return {
        placed,
        nonStarvedTotal,
        nonStarvedPlaced,
        preventableAltarThefts,
        validationFailures,
      };
    };

    const legacy = runSweep(legacySeeds, false);
    const profile = runSweep(profileSeeds, true);
    const totalPlaced = legacy.placed + profile.placed;
    const totalNonStarved = legacy.nonStarvedTotal + profile.nonStarvedTotal;
    const totalNonStarvedPlaced = legacy.nonStarvedPlaced + profile.nonStarvedPlaced;

    expect(legacy.validationFailures).toBe(0);
    expect(profile.validationFailures).toBe(0);
    expect(legacy.preventableAltarThefts).toBe(0);
    expect(profile.preventableAltarThefts).toBe(0);
    expect(legacy.placed).toBeGreaterThanOrEqual(425);
    expect(profile.placed).toBeGreaterThanOrEqual(460);
    expect(totalPlaced).toBeGreaterThanOrEqual(885);
    expect(totalNonStarvedPlaced / totalNonStarved).toBeGreaterThanOrEqual(0.98);
  });

  it('preserves progressive 5-toggle independence and graceful 7-room/2-shrine parity across standard and compact 18x14 maps', () => {
    // 1. Progressive toggle chain across standard legacy, five-floor profile, and compact 18x14 maps
    for (let i = 0; i < 60; i++) {
      const seed = (i + 1) * 12347 + 53;
      const floorIndex = (i % 5) + 1;
      const useFloorProfile = i % 2 === 1;
      const compact = i >= 40;
      const base = {
        ...(compact ? { width: 18, height: 14 } : {}),
        floorIndex,
        useFloorProfile,
      } as const;

      const r0 = createTestRng(seed);
      const r1 = createTestRng(seed);
      const r2 = createTestRng(seed);
      const r3 = createTestRng(seed);
      const r4 = createTestRng(seed);
      const r5 = createTestRng(seed);

      const f0 = generateDungeonFloor(r0, base);
      const f1 = generateDungeonFloor(r1, { ...base, includeSanctuary: true });
      const f2 = generateDungeonFloor(r2, { ...base, includeSanctuary: true, includeVault: true });
      const f3 = generateDungeonFloor(r3, {
        ...base,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
      });
      const f4 = generateDungeonFloor(r4, {
        ...base,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
      });
      const f5 = generateDungeonFloor(r5, {
        ...base,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
        includeTraps: true,
      });

      const expectedNextInt = r0.nextInt(0, 1_000_000);
      expect(r1.nextInt(0, 1_000_000)).toBe(expectedNextInt);
      expect(r2.nextInt(0, 1_000_000)).toBe(expectedNextInt);
      expect(r3.nextInt(0, 1_000_000)).toBe(expectedNextInt);
      expect(r4.nextInt(0, 1_000_000)).toBe(expectedNextInt);
      expect(r5.nextInt(0, 1_000_000)).toBe(expectedNextInt);

      expect(f5.shrines).toEqual(f0.shrines);
      expect(f5.sanctuaries).toEqual(f1.sanctuaries);
      expect(f5.vaults).toEqual(f2.vaults);
      expect(f5.altars).toEqual(f3.altars);
      expect(f5.eliteTrials).toEqual(f4.eliteTrials);

      const valOpts = useFloorProfile ? { requireBossHall: true } : undefined;
      expect(validateDungeonFloor(f5, valOpts).ok).toBe(true);
    }

    // 2. Concrete 7-room / 2-shrine full-POI seeds: pigeonhole budget exhaustion
    // (1 spawn + 1 stairs + 2 shrines + 1 sanctuary + 1 vault + 1 altar = 7 rooms)
    // gracefully emits eliteTrials: [] while keeping zero RNG drift & bit-identical POIs.
    for (const [seed, floorIndex] of [
      [10754, 3],
      [165598, 2],
    ] as const) {
      const cfg = {
        floorIndex,
        useFloorProfile: false,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      } as const;
      const rngWithout = createTestRng(seed);
      const rngWith = createTestRng(seed);
      const withoutElite = generateDungeonFloor(rngWithout, cfg);
      const withElite = generateDungeonFloor(rngWith, { ...cfg, includeEliteTrial: true });

      expect(rngWith.nextInt(0, 1_000_000)).toBe(rngWithout.nextInt(0, 1_000_000));
      expect(withElite.rooms.length).toBe(7);
      expect(withElite.shrines.length).toBe(2);
      expect(withElite.sanctuaries?.length).toBe(1);
      expect(withElite.vaults?.length).toBe(1);
      expect(withElite.altars?.length).toBe(1);
      expect(withElite.eliteTrials).toEqual([]);
      expect(withElite.altars).toEqual(withoutElite.altars);
      expect(withElite.shrines).toEqual(withoutElite.shrines);
      expect(withElite.vaults).toEqual(withoutElite.vaults);
      expect(withElite.sanctuaries).toEqual(withoutElite.sanctuaries);
      expect(validateDungeonFloor(withElite).ok).toBe(true);
    }
  });

  it('fixes Step 8 sole-optional preservation, Step 9 3-tier post-relocation Vault scoring (including includeAltar: false), and Step 9.5 stratified optional-chamber quality', () => {
    // 1. 3-tier postVaultOptionalScore: when no Vault candidate can also satisfy Altar's
    // clean-room preference (score 2), Vault must still prefer score 1 (remOpt >= 1) over
    // score 0 (stealing the sole strictly-optional room) so Vault+Elite works when Altar is off,
    // while keeping Vault output bit-identical when Altar is toggled on.
    const vaultOnlyNoAltarCases: readonly {
      readonly label: string;
      readonly seed: number;
      readonly floorIndex: number;
      readonly useFloorProfile: boolean;
      readonly width?: number;
      readonly height?: number;
    }[] = [
      { label: 'std F1 profile seed=92722149', seed: 92722149, floorIndex: 1, useFloorProfile: true },
      { label: 'std F3 legacy seed=38132614', seed: 38132614, floorIndex: 3, useFloorProfile: false },
      { label: '24x18 F1 profile seed=60208310', seed: 60208310, floorIndex: 1, useFloorProfile: true, width: 24, height: 18 },
      { label: '24x18 F3 legacy seed=3379482', seed: 3379482, floorIndex: 3, useFloorProfile: false, width: 24, height: 18 },
    ];
    for (const tc of vaultOnlyNoAltarCases) {
      const commonCfg = {
        ...(tc.width !== undefined && tc.height !== undefined
          ? { width: tc.width, height: tc.height }
          : {}),
        floorIndex: tc.floorIndex,
        useFloorProfile: tc.useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
      } as const;
      const rngNoAltar = createTestRng(tc.seed);
      const rngWithAltar = createTestRng(tc.seed);
      const withoutAltar = generateDungeonFloor(rngNoAltar, {
        ...commonCfg,
        includeAltar: false,
        includeEliteTrial: true,
      });
      const withAltar = generateDungeonFloor(rngWithAltar, {
        ...commonCfg,
        includeAltar: true,
        includeEliteTrial: true,
      });
      expect(rngNoAltar.nextInt(0, 1_000_000), tc.label).toBe(
        rngWithAltar.nextInt(0, 1_000_000),
      );
      expect(withoutAltar.vaults, `${tc.label} vault parity`).toEqual(withAltar.vaults);
      expect(withoutAltar.vaults?.length, `${tc.label} vault`).toBe(1);
      expect(withoutAltar.eliteTrials?.length, `${tc.label} elite without altar`).toBe(1);
      const eliteRoom = withoutAltar.rooms.find((r) => r.kind === 'elite');
      expect(eliteRoom, tc.label).toBeDefined();
      if (eliteRoom !== undefined) {
        expect(isRoomIndependentlyStrictlyOptional(withoutAltar, eliteRoom), tc.label).toBe(true);
      }
      expect(
        validateDungeonFloor(
          withoutAltar,
          tc.useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
        tc.label,
      ).toBe(true);
    }

    // 2. Step 8 Sanctuary sole-optional preservation + post-relocation Vault evaluation:
    // rescues full-POI placement on seeds where Sanctuary previously took or forced theft of
    // the sole optional room, AND preserves encounter-free Elite Trials when top Vault
    // relocation already frees a clean non-optional room for Altar.
    const cleanFullPoiCases: readonly {
      readonly label: string;
      readonly seed: number;
      readonly floorIndex: number;
      readonly useFloorProfile: boolean;
      readonly requireCleanElite: boolean;
      readonly requireCleanAltar: boolean;
    }[] = [
      // Step 8 sole-optional preservation
      { label: 'Step 8 sole-opt F3 profile seed=4102073', seed: 4102073, floorIndex: 3, useFloorProfile: true, requireCleanElite: true, requireCleanAltar: true },
      { label: 'Step 8 sole-opt F2 legacy seed=11678242', seed: 11678242, floorIndex: 2, useFloorProfile: false, requireCleanElite: true, requireCleanAltar: true },
      // Post-relocation Vault priority preservation (no stale pre-relocation demotion)
      { label: 'Post-reloc Vault F5 profile seed=61337', seed: 61337, floorIndex: 5, useFloorProfile: true, requireCleanElite: true, requireCleanAltar: true },
      { label: 'Post-reloc Vault F4 legacy seed=2741991', seed: 2741991, floorIndex: 4, useFloorProfile: false, requireCleanElite: true, requireCleanAltar: true },
      { label: 'Post-reloc Vault F3 legacy seed=3982859', seed: 3982859, floorIndex: 3, useFloorProfile: false, requireCleanElite: true, requireCleanAltar: true },
      { label: 'Post-reloc Vault F5 legacy seed=7355218', seed: 7355218, floorIndex: 5, useFloorProfile: false, requireCleanElite: true, requireCleanAltar: true },
      // Step 9.5 stratified optional-chamber quality (Altar leaves clean optional room for Elite Trial)
      { label: 'Step 9.5 clean-opt F3 legacy seed=894864', seed: 894864, floorIndex: 3, useFloorProfile: false, requireCleanElite: true, requireCleanAltar: true },
      { label: 'Step 9.5 clean-opt F3 legacy seed=1765954', seed: 1765954, floorIndex: 3, useFloorProfile: false, requireCleanElite: true, requireCleanAltar: true },
      { label: 'Step 9.5 clean-opt F5 legacy seed=2692477', seed: 2692477, floorIndex: 5, useFloorProfile: false, requireCleanElite: true, requireCleanAltar: true },
      { label: 'Step 9.5 clean-opt F2 legacy seed=3262645', seed: 3262645, floorIndex: 2, useFloorProfile: false, requireCleanElite: true, requireCleanAltar: true },
    ];
    for (const tc of cleanFullPoiCases) {
      const baseCfg = {
        floorIndex: tc.floorIndex,
        useFloorProfile: tc.useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      } as const;
      const rngWithout = createTestRng(tc.seed);
      const rngWith = createTestRng(tc.seed);
      const withoutElite = generateDungeonFloor(rngWithout, baseCfg);
      const withElite = generateDungeonFloor(rngWith, {
        ...baseCfg,
        includeEliteTrial: true,
      });

      expect(rngWith.nextInt(0, 1_000_000), tc.label).toBe(
        rngWithout.nextInt(0, 1_000_000),
      );
      expect(withElite.sanctuaries, tc.label).toEqual(withoutElite.sanctuaries);
      expect(withElite.vaults, tc.label).toEqual(withoutElite.vaults);
      expect(withElite.altars, tc.label).toEqual(withoutElite.altars);
      expect(withElite.vaults?.length, tc.label).toBe(1);
      expect(withElite.altars?.length, tc.label).toBe(1);
      expect(withElite.eliteTrials?.length, tc.label).toBe(1);
      expect(
        validateDungeonFloor(
          withElite,
          tc.useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
        tc.label,
      ).toBe(true);

      const eliteRoom = withElite.rooms.find((r) => r.kind === 'elite');
      const altarRoom = withElite.rooms.find((r) => r.kind === 'altar');
      expect(eliteRoom, tc.label).toBeDefined();
      expect(altarRoom, tc.label).toBeDefined();
      if (eliteRoom !== undefined) {
        expect(isRoomIndependentlyStrictlyOptional(withElite, eliteRoom), tc.label).toBe(true);
        expect(preservesIndependentJointTrapAndEliteBypass(withElite), tc.label).toBe(true);
        if (tc.requireCleanElite) {
          expect(
            withElite.encounters.some((e) => !e.resolved && pointInRoom(e.pos, eliteRoom)),
            `${tc.label} clean elite room`,
          ).toBe(false);
        }
      }
      if (altarRoom !== undefined && tc.requireCleanAltar) {
        expect(
          withElite.encounters.some((e) => !e.resolved && pointInRoom(e.pos, altarRoom)),
          `${tc.label} clean altar room`,
        ).toBe(false);
      }
    }
  });
});

describe('Audit 5cd6459f Defect #1: Step 9 Vault sentinel relocation never cheats optScore=2 by poisoning sole optional side chamber O', () => {
  const manhattan = (a: Point, b: Point): number =>
    Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

  function computeBfsDistances(
    floor: DungeonFloor,
    origin: Point,
    maxDist: number,
  ): Int32Array {
    const { width, height, tiles } = floor;
    const total = width * height;
    const dist = new Int32Array(total).fill(-1);
    const startIdx = origin.y * width + origin.x;
    if (tiles[startIdx] === undefined || tiles[startIdx] === 'wall') {
      return dist;
    }
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    dist[startIdx] = 0;
    queue[tail++] = startIdx;
    const dx = [0, 1, 0, -1] as const;
    const dy = [-1, 0, 1, 0] as const;
    while (head < tail) {
      const cur = queue[head++];
      if (cur === undefined) break;
      const curDist = dist[cur] ?? -1;
      if (curDist >= maxDist) continue;
      const cx = cur % width;
      const cy = Math.trunc(cur / width);
      for (let d = 0; d < 4; d++) {
        const nx = cx + (dx[d] ?? 0);
        const ny = cy + (dy[d] ?? 0);
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if ((dist[nIdx] ?? -1) !== -1) continue;
        const nt = tiles[nIdx];
        if (nt === undefined || nt === 'wall') continue;
        dist[nIdx] = curDist + 1;
        queue[tail++] = nIdx;
      }
    }
    return dist;
  }

  function findRelocatedEncounterIndex(
    beforeVault: DungeonFloor,
    afterVault: DungeonFloor,
  ): number {
    const count = Math.min(beforeVault.encounters.length, afterVault.encounters.length);
    for (let i = 0; i < count; i++) {
      const a = beforeVault.encounters[i];
      const b = afterVault.encounters[i];
      if (a !== undefined && b !== undefined && (a.pos.x !== b.pos.x || a.pos.y !== b.pos.y)) {
        return i;
      }
    }
    return -1;
  }

  function getRemainingNormalRoomsAfterVault(floor: DungeonFloor): readonly Room[] {
    return floor.rooms.filter(
      (r) =>
        (r.kind === 'normal' || r.kind === 'altar') &&
        !floor.shrines.some((s) => pointInRoom(s.pos, r)) &&
        !(floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)) &&
        !(floor.vaults ?? []).some((v) => pointInRoom(v.pos, r)),
    );
  }

  function hasExternalNearbyVaultGuard(floor: DungeonFloor): boolean {
    const vault = floor.vaults?.[0];
    const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
    if (vault === undefined || vaultRoom === undefined) {
      return false;
    }
    const distFromVault = computeBfsDistances(floor, vault.pos, 13);
    return floor.encounters.some((e) => {
      if (e.resolved || e.tier === 'boss' || pointInRoom(e.pos, vaultRoom)) {
        return false;
      }
      if (manhattan(e.pos, vault.pos) > 9) {
        return false;
      }
      const wd = distFromVault[e.pos.y * floor.width + e.pos.x] ?? -1;
      return wd >= 0 && wd <= 13;
    });
  }

  /**
   * Checks whether a legal non-soleOpt external sentinel relocation exists for the
   * chosen Vault room without degrading non-optional vs sole-optional Altar parity.
   */
  function hasLegalNonSoleOptSentinelAlternative(
    beforeVault: DungeonFloor,
    afterVault: DungeonFloor,
    soleOptRoom: Room,
    remNormalRooms: readonly Room[],
  ): boolean {
    const vault = afterVault.vaults?.[0];
    const vaultRoom = afterVault.rooms.find((r) => r.kind === 'vault');
    const spawnRoom = beforeVault.rooms.find((r) => r.kind === 'spawn');
    const stairsRoom = beforeVault.rooms.find((r) => r.kind === 'stairs');
    if (
      vault === undefined ||
      vaultRoom === undefined ||
      spawnRoom === undefined ||
      stairsRoom === undefined
    ) {
      return false;
    }

    const { width, height, tiles } = afterVault;
    const distFromVault = computeBfsDistances(afterVault, vault.pos, 13);
    const distFromSpawn = computeBfsDistances(beforeVault, beforeVault.playerPos, width * height);
    const sanctuaries = beforeVault.sanctuaries ?? [];
    const sanctuaryRooms = beforeVault.rooms.filter((r) =>
      sanctuaries.some((s) => pointInRoom(s.pos, r)),
    );
    const protectedShrineRooms = beforeVault.rooms.filter(
      (r) => r.kind === 'shrine' || beforeVault.shrines.some((s) => pointInRoom(s.pos, r)),
    );
    const occupied = new Uint8Array(width * height);
    occupied[beforeVault.playerPos.y * width + beforeVault.playerPos.x] = 1;
    occupied[beforeVault.stairsPos.y * width + beforeVault.stairsPos.x] = 1;
    occupied[vault.pos.y * width + vault.pos.x] = 1;
    for (const s of beforeVault.shrines) occupied[s.pos.y * width + s.pos.x] = 1;
    for (const s of sanctuaries) occupied[s.pos.y * width + s.pos.x] = 1;
    for (const e of beforeVault.encounters) occupied[e.pos.y * width + e.pos.x] = 1;

    const soleOptHadEncBefore = beforeVault.encounters.some(
      (e) => !e.resolved && pointInRoom(e.pos, soleOptRoom),
    );
    const nonOptRooms = remNormalRooms.filter((r) => r.id !== soleOptRoom.id);
    const nonOptHasCleanBefore = nonOptRooms.some(
      (r) => !beforeVault.encounters.some((e) => !e.resolved && pointInRoom(e.pos, r)),
    );

    const eligibleGuards: number[] = [];
    for (let i = 0; i < beforeVault.encounters.length; i++) {
      const enc = beforeVault.encounters[i];
      if (enc === undefined || enc.resolved || enc.tier !== 'common') continue;
      if (
        pointInRoom(enc.pos, vaultRoom) ||
        pointInRoom(enc.pos, spawnRoom) ||
        pointInRoom(enc.pos, stairsRoom)
      ) {
        continue;
      }
      const encRoom = beforeVault.rooms.find((r) => pointInRoom(enc.pos, r));
      if (
        encRoom !== undefined &&
        protectedShrineRooms.some((r) => r.id === encRoom.id) &&
        beforeVault.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, encRoom)).length <= 1
      ) {
        continue;
      }
      // If soleOpt already has the sole encounter and no non-opt is clean, vacating soleOpt
      // alone would hand soleOpt to Step 9.5 Altar — only count guards that do not worsen parity.
      if (
        soleOptHadEncBefore &&
        nonOptRooms.length >= 1 &&
        !nonOptHasCleanBefore &&
        pointInRoom(enc.pos, soleOptRoom) &&
        beforeVault.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, soleOptRoom)).length === 1
      ) {
        continue;
      }
      eligibleGuards.push(i);
    }

    for (const gi of eligibleGuards) {
      const movingEnc = beforeVault.encounters[gi];
      if (movingEnc === undefined) continue;
      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          const idx = y * width + x;
          const wd = distFromVault[idx] ?? -1;
          if (wd < 3 || wd > 13) continue;
          const p: Point = { x, y };
          if (manhattan(p, vault.pos) > 9) continue;
          const tile = tiles[idx];
          if (tile !== 'floor' && tile !== 'corridor') continue;
          if (occupied[idx] !== 0) continue;
          const sd = distFromSpawn[idx] ?? -1;
          if (sd < 5) continue;
          if (beforeVault.visible[idx] === true) continue;
          if (manhattan(p, beforeVault.playerPos) <= movingEnc.aggroRadius) continue;
          if (
            pointInRoom(p, soleOptRoom) ||
            pointInRoom(p, vaultRoom) ||
            pointInRoom(p, spawnRoom) ||
            pointInRoom(p, stairsRoom) ||
            sanctuaryRooms.some((r) => pointInRoom(p, r)) ||
            protectedShrineRooms.some((r) => pointInRoom(p, r))
          ) {
            continue;
          }
          if (
            sanctuaries.some((s) => manhattan(p, s.pos) < 3) ||
            beforeVault.shrines.some((s) => manhattan(p, s.pos) < 2)
          ) {
            continue;
          }
          if (
            tile === 'corridor' &&
            (isCardinallyAdjacentToRoom(p, spawnRoom) ||
              isCardinallyAdjacentToRoom(p, vaultRoom) ||
              isCardinallyAdjacentToRoom(p, stairsRoom) ||
              sanctuaryRooms.some((r) => isCardinallyAdjacentToRoom(p, r)) ||
              protectedShrineRooms.some((r) => isCardinallyAdjacentToRoom(p, r)))
          ) {
            continue;
          }
          let spaced = true;
          for (let j = 0; j < beforeVault.encounters.length; j++) {
            if (j === gi) continue;
            const other = beforeVault.encounters[j];
            if (other !== undefined && manhattan(p, other.pos) < 3) {
              spaced = false;
              break;
            }
          }
          if (!spaced) continue;
          return true;
        }
      }
    }
    return false;
  }

  it('never rewards sentinel injection into sole strictly-optional room O on concrete repro seeds (pure poison cheats + tie-breaker injections)', () => {
    const reproCases: readonly {
      readonly label: string;
      readonly seed: number;
      readonly floorIndex: number;
      readonly useFloorProfile: boolean;
      readonly includeSanctuary: boolean;
      readonly expectCleanElite: boolean;
      readonly expectCleanAltar: boolean;
    }[] = [
      // Pure poison cheats: corridor sentinel was stuffed into clean sole-opt O to falsely earn optScore=2
      {
        label: 'pure poison F4 profile seed=28619283 (all-POI)',
        seed: 28619283,
        floorIndex: 4,
        useFloorProfile: true,
        includeSanctuary: true,
        expectCleanElite: true,
        expectCleanAltar: true,
      },
      {
        label: 'pure poison F5 profile seed=30567357 (vault-only)',
        seed: 30567357,
        floorIndex: 5,
        useFloorProfile: true,
        includeSanctuary: false,
        expectCleanElite: true,
        expectCleanAltar: true,
      },
      {
        label: 'pure poison F1 profile seed=37068856 (all-POI)',
        seed: 37068856,
        floorIndex: 1,
        useFloorProfile: true,
        includeSanctuary: true,
        expectCleanElite: true,
        expectCleanAltar: true,
      },
      {
        label: 'pure poison F1 profile seed=37068856 (vault-only)',
        seed: 37068856,
        floorIndex: 1,
        useFloorProfile: true,
        includeSanctuary: false,
        expectCleanElite: true,
        expectCleanAltar: true,
      },
      // Clean sole-opt O poisoned by vacated non-opt sentinel due to missing preBestOptRank / avoidsSoleOptRoom
      {
        label: 'clean-O poisoning F3 legacy seed=2122309',
        seed: 2122309,
        floorIndex: 3,
        useFloorProfile: false,
        includeSanctuary: true,
        expectCleanElite: true,
        expectCleanAltar: true,
      },
      {
        label: 'clean-O poisoning F1 legacy seed=3056751',
        seed: 3056751,
        floorIndex: 1,
        useFloorProfile: false,
        includeSanctuary: true,
        expectCleanElite: true,
        expectCleanAltar: true,
      },
      // Already-occupied sole-opt O stuffed with extra / avoidable sentinel when clean non-O destination exists
      {
        label: '2nd-enc stuffed in sole-O F2 profile seed=7142969',
        seed: 7142969,
        floorIndex: 2,
        useFloorProfile: true,
        includeSanctuary: true,
        expectCleanElite: false,
        expectCleanAltar: true,
      },
      {
        label: 'avoidable sole-O shuffle F1 legacy seed=1710521',
        seed: 1710521,
        floorIndex: 1,
        useFloorProfile: false,
        includeSanctuary: true,
        expectCleanElite: true,
        expectCleanAltar: true,
      },
      {
        label: 'avoidable sole-O short-circuit F4 legacy seed=150478',
        seed: 150478,
        floorIndex: 4,
        useFloorProfile: false,
        includeSanctuary: true,
        expectCleanElite: false,
        expectCleanAltar: false,
      },
    ];

    for (const tc of reproCases) {
      const preCfg = {
        floorIndex: tc.floorIndex,
        useFloorProfile: tc.useFloorProfile,
        includeSanctuary: tc.includeSanctuary,
      } as const;
      const beforeVault = generateDungeonFloor(createTestRng(tc.seed), preCfg);
      const afterVault = generateDungeonFloor(createTestRng(tc.seed), {
        ...preCfg,
        includeVault: true,
      });

      const rngWithoutElite = createTestRng(tc.seed);
      const rngWithElite = createTestRng(tc.seed);
      const allWithoutElite = generateDungeonFloor(rngWithoutElite, {
        ...preCfg,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      const allWithElite = generateDungeonFloor(rngWithElite, {
        ...preCfg,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
        includeEliteTrial: true,
      });

      // Zero extra RNG & strict toggle parity (including Vault-only vs Vault+Altar+Traps parity)
      expect(rngWithElite.nextInt(0, 1_000_000), tc.label).toBe(
        rngWithoutElite.nextInt(0, 1_000_000),
      );
      expect(allWithoutElite.vaults, tc.label).toEqual(afterVault.vaults);
      expect(
        hasEncounterEvictionParity(
          afterVault,
          allWithoutElite,
          allWithoutElite.rooms.filter((r) => r.kind === 'altar'),
        ),
        tc.label,
      ).toBe(true);
      expect(allWithElite.vaults, tc.label).toEqual(allWithoutElite.vaults);
      expect(allWithElite.altars, tc.label).toEqual(allWithoutElite.altars);
      expect(allWithElite.sanctuaries, tc.label).toEqual(allWithoutElite.sanctuaries);
      expect(
        hasEncounterEvictionParity(
          allWithoutElite,
          allWithElite,
          allWithElite.rooms.filter((r) => r.kind === 'elite'),
        ),
        tc.label,
      ).toBe(true);

      // Vault must remain externally guarded and preserve at least one strictly-optional side chamber
      expect(hasExternalNearbyVaultGuard(afterVault), `${tc.label}: vault guarded`).toBe(true);
      const remNormal = getRemainingNormalRoomsAfterVault(afterVault);
      const remOpt = remNormal.filter((r) =>
        isRoomIndependentlyStrictlyOptional(afterVault, r),
      );
      expect(remOpt.length, `${tc.label}: preserves optional room`).toBeGreaterThanOrEqual(1);

      // Step 9 relocated sentinel MUST NOT land inside the sole remaining strictly-optional room O
      const movedIdx = findRelocatedEncounterIndex(beforeVault, afterVault);
      if (movedIdx >= 0 && remOpt.length === 1) {
        const soleOpt = remOpt[0];
        const movedEnc = afterVault.encounters[movedIdx];
        if (soleOpt !== undefined && movedEnc !== undefined) {
          expect(
            pointInRoom(movedEnc.pos, soleOpt),
            `${tc.label}: sentinel must not land in sole optional room ${soleOpt.id}`,
          ).toBe(false);
        }
      }

      // Full-POI validity + clean Elite Trial / Altar preservation
      expect(
        validateDungeonFloor(
          allWithElite,
          tc.useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
        tc.label,
      ).toBe(true);
      expect(allWithElite.vaults?.length, tc.label).toBe(1);
      expect(allWithElite.altars?.length, tc.label).toBe(1);
      expect(allWithElite.eliteTrials?.length, tc.label).toBe(1);

      const eliteRoom = allWithElite.rooms.find((r) => r.kind === 'elite');
      const altarRoom = allWithElite.rooms.find((r) => r.kind === 'altar');
      expect(eliteRoom, tc.label).toBeDefined();
      expect(altarRoom, tc.label).toBeDefined();
      if (eliteRoom !== undefined) {
        expect(isRoomIndependentlyStrictlyOptional(allWithElite, eliteRoom), tc.label).toBe(true);
        if (tc.expectCleanElite) {
          expect(
            allWithElite.encounters.some((e) => !e.resolved && pointInRoom(e.pos, eliteRoom)),
            `${tc.label}: elite room should remain encounter-free`,
          ).toBe(false);
        }
      }
      if (altarRoom !== undefined && tc.expectCleanAltar) {
        expect(
          allWithElite.encounters.some((e) => !e.resolved && pointInRoom(e.pos, altarRoom)),
          `${tc.label}: altar room should remain encounter-free`,
        ).toBe(false);
      }
    }
  });

  it('prevents selectBestGuardable from short-circuiting onto sole-optional poisoning/injection candidates when a cleaner top-tier Vault candidate exists (remTotal===1 and remTotal>=2)', () => {
    const candidateSelectionCases: readonly {
      readonly label: string;
      readonly seed: number;
      readonly floorIndex: number;
      readonly width: number;
      readonly height: number;
      readonly useFloorProfile: boolean;
      readonly expectFullElite: boolean;
    }[] = [
      // remOpt === 1 && remTotal === 1: top candidate had no non-O tile and poisoned clean sole-O;
      // sibling top-tier candidate is already externally guarded with zero relocation / zero poisoning.
      {
        label: '24x18 F3 profile clean sole-O poisoning seed=10787090',
        seed: 10787090,
        floorIndex: 3,
        width: 24,
        height: 18,
        useFloorProfile: true,
        expectFullElite: false,
      },
      // remOpt === 1 && remTotal === 1: top candidate could only shuffle inside sole-O;
      // sibling top-tier candidate is already externally guarded with zero sole-O injection.
      {
        label: '24x18 F4 profile sole-O short-circuit seed=5891753',
        seed: 5891753,
        floorIndex: 4,
        width: 24,
        height: 18,
        useFloorProfile: true,
        expectFullElite: false,
      },
      {
        label: '24x18 F2 profile sole-O short-circuit seed=530590',
        seed: 530590,
        floorIndex: 2,
        width: 24,
        height: 18,
        useFloorProfile: true,
        expectFullElite: false,
      },
      {
        label: '28x22 F5 profile sole-O short-circuit seed=173326498',
        seed: 173326498,
        floorIndex: 5,
        width: 28,
        height: 22,
        useFloorProfile: true,
        expectFullElite: false,
      },
      {
        label: '32x24 F2 legacy sole-O short-circuit seed=69004173',
        seed: 69004173,
        floorIndex: 2,
        width: 32,
        height: 24,
        useFloorProfile: false,
        expectFullElite: false,
      },
      // remOpt === 1 && remTotal >= 2: top candidate landed sentinel inside sole-O;
      // sibling top-tier candidate avoids sole-O while preserving full-POI Elite Trial.
      {
        label: '32x24 F4 legacy remTotal>=2 sole-O short-circuit seed=43370507',
        seed: 43370507,
        floorIndex: 4,
        width: 32,
        height: 24,
        useFloorProfile: false,
        expectFullElite: true,
      },
    ];

    for (const tc of candidateSelectionCases) {
      const preCfg = {
        floorIndex: tc.floorIndex,
        width: tc.width,
        height: tc.height,
        useFloorProfile: tc.useFloorProfile,
        includeSanctuary: true,
      } as const;
      const beforeVault = generateDungeonFloor(createTestRng(tc.seed), preCfg);
      const afterVault = generateDungeonFloor(createTestRng(tc.seed), {
        ...preCfg,
        includeVault: true,
      });

      const rngNoAltar = createTestRng(tc.seed);
      const rngNoElite = createTestRng(tc.seed);
      const rngFull = createTestRng(tc.seed);
      const vaultAndEliteNoAltar = generateDungeonFloor(rngNoAltar, {
        ...preCfg,
        includeVault: true,
        includeAltar: false,
        includeTraps: true,
        includeEliteTrial: true,
      });
      const fullWithoutElite = generateDungeonFloor(rngNoElite, {
        ...preCfg,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      const fullWithElite = generateDungeonFloor(rngFull, {
        ...preCfg,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
        includeEliteTrial: true,
      });

      // Zero extra RNG & strict toggle parity across Altar and Elite Trial toggles
      const expectedNext = rngNoElite.nextInt(0, 1_000_000);
      expect(rngNoAltar.nextInt(0, 1_000_000), tc.label).toBe(expectedNext);
      expect(rngFull.nextInt(0, 1_000_000), tc.label).toBe(expectedNext);
      expect(vaultAndEliteNoAltar.vaults, tc.label).toEqual(afterVault.vaults);
      expect(fullWithoutElite.vaults, tc.label).toEqual(afterVault.vaults);
      expect(fullWithElite.vaults, tc.label).toEqual(fullWithoutElite.vaults);
      expect(fullWithElite.altars, tc.label).toEqual(fullWithoutElite.altars);
      expect(
        hasEncounterEvictionParity(
          fullWithoutElite,
          fullWithElite,
          fullWithElite.rooms.filter((r) => r.kind === 'elite'),
        ),
        tc.label,
      ).toBe(true);

      // Vault must remain externally guarded and never dump a sentinel inside sole optional room O
      expect(hasExternalNearbyVaultGuard(afterVault), `${tc.label}: vault guarded`).toBe(true);
      const remNormal = getRemainingNormalRoomsAfterVault(afterVault);
      const remOpt = remNormal.filter((r) =>
        isRoomIndependentlyStrictlyOptional(afterVault, r),
      );
      expect(remOpt.length, `${tc.label}: preserves optional room`).toBeGreaterThanOrEqual(1);
      const movedIdx = findRelocatedEncounterIndex(beforeVault, afterVault);
      if (movedIdx >= 0 && remOpt.length === 1) {
        const soleOpt = remOpt[0];
        const movedEnc = afterVault.encounters[movedIdx];
        if (soleOpt !== undefined && movedEnc !== undefined) {
          expect(
            pointInRoom(movedEnc.pos, soleOpt),
            `${tc.label}: sentinel must not land in sole optional room ${soleOpt.id}`,
          ).toBe(false);
        }
      }

      // Validator pass + Elite Trial preserved whenever Altar is off (and on remTotal>=2 full-POI)
      const valOpts = tc.useFloorProfile ? { requireBossHall: true } : undefined;
      expect(validateDungeonFloor(vaultAndEliteNoAltar, valOpts).ok, tc.label).toBe(true);
      expect(validateDungeonFloor(fullWithElite, valOpts).ok, tc.label).toBe(true);
      expect(vaultAndEliteNoAltar.eliteTrials?.length, `${tc.label}: elite without altar`).toBe(1);
      if (tc.expectFullElite) {
        expect(fullWithElite.eliteTrials?.length, `${tc.label}: full-POI elite`).toBe(1);
      }
    }
  });

  it(
    'maintains 0 avoidable sole-optional sentinel injections across 1000 all-POI seeds + 500 Vault-only seeds + 500 compact 24x18 seeds, >=98% non-starved Elite Trial placement, 0 toggle-parity regressions, 0 extra RNG, and 0 validation errors',
    () => {
      const legacySeeds: readonly number[] = Array.from(
        { length: 500 },
        (_, i) => (i + 1) * 7919 + 17,
      );
      const profileSeeds: readonly number[] = Array.from(
        { length: 500 },
        (_, i) => (i + 501) * 7919 + 31,
      );

      let cleanSoleOptPoisonings = 0;
      let avoidableSoleOptInjections = 0;
      let nonStarvedTotal = 0;
      let nonStarvedPlaced = 0;
      let toggleParityFailures = 0;
      let rngDriftFailures = 0;
      let validationFailures = 0;

      const batches: readonly {
        readonly seeds: readonly number[];
        readonly useFloorProfile: boolean;
      }[] = [
        { seeds: legacySeeds, useFloorProfile: false },
        { seeds: profileSeeds, useFloorProfile: true },
      ];

      for (const batch of batches) {
        for (let i = 0; i < batch.seeds.length; i++) {
          const seed = batch.seeds[i];
          if (seed === undefined) continue;
          const floorIndex = (i % 5) + 1;
          const preCfg = {
            floorIndex,
            useFloorProfile: batch.useFloorProfile,
            includeSanctuary: true,
          } as const;

          const beforeVault = generateDungeonFloor(createTestRng(seed), preCfg);
          const rngWithout = createTestRng(seed);
          const rngWith = createTestRng(seed);
          const withoutElite = generateDungeonFloor(rngWithout, {
            ...preCfg,
            includeVault: true,
            includeAltar: true,
            includeTraps: true,
          });
          const withElite = generateDungeonFloor(rngWith, {
            ...preCfg,
            includeVault: true,
            includeAltar: true,
            includeTraps: true,
            includeEliteTrial: true,
          });

          if (rngWith.nextInt(0, 1_000_000) !== rngWithout.nextInt(0, 1_000_000)) {
            rngDriftFailures++;
          }
          if (
            JSON.stringify(withElite.vaults) !== JSON.stringify(withoutElite.vaults) ||
            JSON.stringify(withElite.altars) !== JSON.stringify(withoutElite.altars) ||
            JSON.stringify(withElite.sanctuaries) !== JSON.stringify(withoutElite.sanctuaries) ||
            !hasEncounterEvictionParity(
              withoutElite,
              withElite,
              withElite.rooms.filter((r) => r.kind === 'elite'),
            )
          ) {
            toggleParityFailures++;
          }

          const valRes = validateDungeonFloor(
            withElite,
            batch.useFloorProfile ? { requireBossHall: true } : undefined,
          );
          if (!valRes.ok) {
            validationFailures++;
          }

          const normalNonShrineRooms = withElite.rooms.filter(
            (r) =>
              r.kind !== 'spawn' &&
              r.kind !== 'stairs' &&
              r.kind !== 'shrine' &&
              !withElite.shrines.some((s) => pointInRoom(s.pos, r)),
          );
          const sancCount = withElite.sanctuaries?.length ?? 0;
          if (normalNonShrineRooms.length >= sancCount + 3) {
            nonStarvedTotal++;
            if ((withElite.eliteTrials?.length ?? 0) === 1) {
              nonStarvedPlaced++;
            }
          }

          // Inspect exact post-Step-9 floor state (without Step 9.5 Altar eviction)
          const postVaultView = generateDungeonFloor(createTestRng(seed), {
            ...preCfg,
            includeVault: true,
          });
          const movedIdx = findRelocatedEncounterIndex(beforeVault, postVaultView);
          if (movedIdx < 0) continue;
          const movedEnc = postVaultView.encounters[movedIdx];
          if (movedEnc === undefined) continue;

          const remNormal = getRemainingNormalRoomsAfterVault(postVaultView);
          const remOpt = remNormal.filter((r) =>
            isRoomIndependentlyStrictlyOptional(postVaultView, r),
          );
          if (remOpt.length !== 1) continue;
          const soleOpt = remOpt[0];
          if (soleOpt === undefined || !pointInRoom(movedEnc.pos, soleOpt)) continue;

          const hadEncBefore = beforeVault.encounters.some(
            (e) => !e.resolved && pointInRoom(e.pos, soleOpt),
          );
          const hasAlternative = hasLegalNonSoleOptSentinelAlternative(
            beforeVault,
            postVaultView,
            soleOpt,
            remNormal,
          );
          if (!hadEncBefore && hasAlternative) {
            cleanSoleOptPoisonings++;
          }
          if (hasAlternative) {
            avoidableSoleOptInjections++;
          }
        }
      }

      // Dedicated Vault-only (includeSanctuary: false, 500 seeds) + compact 24x18 (500 seeds) sweeps
      for (let i = 0; i < 500; i++) {
        const seed = (i + 1) * 104729 + 3;
        const floorIndex = (i % 5) + 1;
        const extraCfgs = [
          { floorIndex, useFloorProfile: true, includeSanctuary: false },
          {
            floorIndex,
            width: 24,
            height: 18,
            useFloorProfile: true,
            includeSanctuary: true,
          },
        ] as const;
        for (const preCfg of extraCfgs) {
          const beforeVault = generateDungeonFloor(createTestRng(seed), preCfg);
          const afterVault = generateDungeonFloor(createTestRng(seed), {
            ...preCfg,
            includeVault: true,
          });
          const movedIdx = findRelocatedEncounterIndex(beforeVault, afterVault);
          if (movedIdx < 0) continue;
          const movedEnc = afterVault.encounters[movedIdx];
          if (movedEnc === undefined) continue;
          const remNormal = getRemainingNormalRoomsAfterVault(afterVault);
          const remOpt = remNormal.filter((r) =>
            isRoomIndependentlyStrictlyOptional(afterVault, r),
          );
          if (remOpt.length !== 1) continue;
          const soleOpt = remOpt[0];
          if (soleOpt === undefined || !pointInRoom(movedEnc.pos, soleOpt)) continue;
          const hadEncBefore = beforeVault.encounters.some(
            (e) => !e.resolved && pointInRoom(e.pos, soleOpt),
          );
          const hasAlternative = hasLegalNonSoleOptSentinelAlternative(
            beforeVault,
            afterVault,
            soleOpt,
            remNormal,
          );
          if (!hadEncBefore) {
            cleanSoleOptPoisonings++;
          }
          if (hasAlternative) {
            avoidableSoleOptInjections++;
          }
        }
      }

      expect(cleanSoleOptPoisonings).toBe(0);
      expect(avoidableSoleOptInjections).toBe(0);
      expect(toggleParityFailures).toBe(0);
      expect(rngDriftFailures).toBe(0);
      expect(validationFailures).toBe(0);
      expect(nonStarvedPlaced / nonStarvedTotal).toBeGreaterThanOrEqual(0.98);
    },
    15_000,
  );
});

describe('Audit cdd62c92 Defect #2: selectBestGuardable runs optScore < 3 sentinel upgrade when hasExternalNearbyGuard is true', () => {
  const manhattan = (a: Point, b: Point): number =>
    Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

  function computeBfsDistances(
    floor: DungeonFloor,
    origin: Point,
    maxDist: number,
  ): Int32Array {
    const { width, height, tiles } = floor;
    const total = width * height;
    const dist = new Int32Array(total).fill(-1);
    const startIdx = origin.y * width + origin.x;
    if (tiles[startIdx] === undefined || tiles[startIdx] === 'wall') {
      return dist;
    }
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    dist[startIdx] = 0;
    queue[tail++] = startIdx;
    const dx = [0, 1, 0, -1] as const;
    const dy = [-1, 0, 1, 0] as const;
    while (head < tail) {
      const cur = queue[head++];
      if (cur === undefined) break;
      const curDist = dist[cur] ?? -1;
      if (curDist >= maxDist) continue;
      const cx = cur % width;
      const cy = Math.trunc(cur / width);
      for (let d = 0; d < 4; d++) {
        const nx = cx + (dx[d] ?? 0);
        const ny = cy + (dy[d] ?? 0);
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if ((dist[nIdx] ?? -1) !== -1) continue;
        const nt = tiles[nIdx];
        if (nt === undefined || nt === 'wall') continue;
        dist[nIdx] = curDist + 1;
        queue[tail++] = nIdx;
      }
    }
    return dist;
  }

  function findRelocatedEncounterIndex(
    beforeVault: DungeonFloor,
    afterVault: DungeonFloor,
  ): number {
    const count = Math.min(beforeVault.encounters.length, afterVault.encounters.length);
    for (let i = 0; i < count; i++) {
      const a = beforeVault.encounters[i];
      const b = afterVault.encounters[i];
      if (
        a !== undefined &&
        b !== undefined &&
        (a.pos.x !== b.pos.x || a.pos.y !== b.pos.y)
      ) {
        return i;
      }
    }
    return -1;
  }

  function hasExternalNearbyVaultGuard(floor: DungeonFloor): boolean {
    const vault = floor.vaults?.[0];
    const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
    if (vault === undefined || vaultRoom === undefined) {
      return false;
    }
    const distFromVault = computeBfsDistances(floor, vault.pos, 13);
    return floor.encounters.some((e) => {
      if (e.resolved || e.tier === 'boss' || pointInRoom(e.pos, vaultRoom)) {
        return false;
      }
      if (manhattan(e.pos, vault.pos) > 9) {
        return false;
      }
      const wd = distFromVault[e.pos.y * floor.width + e.pos.x] ?? -1;
      return wd >= 0 && wd <= 13;
    });
  }

  function isSentinelOnProtectedDoorway(floor: DungeonFloor, pos: Point): boolean {
    const idx = pos.y * floor.width + pos.x;
    if (floor.tiles[idx] !== 'corridor') {
      return false;
    }
    const sanctuaries = floor.sanctuaries ?? [];
    for (const room of floor.rooms) {
      const isProtected =
        room.kind === 'spawn' ||
        room.kind === 'stairs' ||
        room.kind === 'vault' ||
        room.kind === 'shrine' ||
        floor.shrines.some((s) => pointInRoom(s.pos, room)) ||
        sanctuaries.some((s) => pointInRoom(s.pos, room));
      if (isProtected && isCardinallyAdjacentToRoom(pos, room)) {
        return true;
      }
    }
    return false;
  }

  it('rescues Elite Trial on concrete procedural seeds where hasExternalNearbyGuard previously blocked optScore < 3 upgrade relocation (standard, five-floor profile, and compact 24x18)', () => {
    const reproCases: readonly {
      readonly label: string;
      readonly seed: number;
      readonly floorIndex: number;
      readonly useFloorProfile: boolean;
      readonly includeSanctuary: boolean;
      readonly width?: number;
      readonly height?: number;
    }[] = [
      // Variant 1: dirty non-optional room N holds the existing external Vault guard itself
      {
        label: 'F2 legacy seed=688970 (dirty N enc is external Vault guard)',
        seed: 688970,
        floorIndex: 2,
        useFloorProfile: false,
        includeSanctuary: true,
      },
      {
        label: 'F3 profile seed=19029388 (dirty N enc is external Vault guard)',
        seed: 19029388,
        floorIndex: 3,
        useFloorProfile: true,
        includeSanctuary: true,
      },
      {
        label: 'F1 profile seed=22973050 (2 dirty non-opt rooms, 1 is external Vault guard)',
        seed: 22973050,
        floorIndex: 1,
        useFloorProfile: true,
        includeSanctuary: true,
      },
      // Variant 2: Shrine guard provides hasExternalNearbyGuard while dirty non-opt N holds a separate common encounter
      {
        label: 'F3 legacy seed=19306539 (shrine guard + separate dirty N enc)',
        seed: 19306539,
        floorIndex: 3,
        useFloorProfile: false,
        includeSanctuary: true,
      },
      {
        label: 'F3 profile seed=27225553 (shrine guard + separate dirty N enc)',
        seed: 27225553,
        floorIndex: 3,
        useFloorProfile: true,
        includeSanctuary: true,
      },
      {
        label: 'F5 profile seed=29023166 (shrine guard + separate dirty N enc)',
        seed: 29023166,
        floorIndex: 5,
        useFloorProfile: true,
        includeSanctuary: true,
      },
      {
        label: 'F3 profile seed=32095738 (shrine + dirty N dual external guards)',
        seed: 32095738,
        floorIndex: 3,
        useFloorProfile: true,
        includeSanctuary: true,
      },
      // Compact 24x18 (sanctuary-off) repro seed
      {
        label: '24x18 F3 legacy seed=80431875 (compact hasExternalNearbyGuard upgrade)',
        seed: 80431875,
        floorIndex: 3,
        useFloorProfile: false,
        includeSanctuary: false,
        width: 24,
        height: 18,
      },
    ];

    for (const tc of reproCases) {
      const preCfg = {
        floorIndex: tc.floorIndex,
        useFloorProfile: tc.useFloorProfile,
        includeSanctuary: tc.includeSanctuary,
        ...(tc.width !== undefined ? { width: tc.width } : {}),
        ...(tc.height !== undefined ? { height: tc.height } : {}),
      } as const;

      const beforeVault = generateDungeonFloor(createTestRng(tc.seed), preCfg);
      const rngVaultOnly = createTestRng(tc.seed);
      const rngNoElite = createTestRng(tc.seed);
      const rngWithElite = createTestRng(tc.seed);
      const rngWithSecret = createTestRng(tc.seed);

      const vaultOnly = generateDungeonFloor(rngVaultOnly, {
        ...preCfg,
        includeVault: true,
      });
      const withoutElite = generateDungeonFloor(rngNoElite, {
        ...preCfg,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
      });
      const withElite = generateDungeonFloor(rngWithElite, {
        ...preCfg,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
        includeEliteTrial: true,
      });
      const withSecret = generateDungeonFloor(rngWithSecret, {
        ...preCfg,
        includeVault: true,
        includeAltar: true,
        includeTraps: true,
        includeEliteTrial: true,
        includeSecretRoom: true,
      });

      // Strict zero extra RNG & toggle parity across Vault / Altar / EliteTrial / SecretRoom
      const expectedRng = rngVaultOnly.nextInt(0, 1_000_000);
      expect(rngNoElite.nextInt(0, 1_000_000), `${tc.label}: Altar/Traps RNG parity`).toBe(
        expectedRng,
      );
      expect(rngWithElite.nextInt(0, 1_000_000), `${tc.label}: EliteTrial RNG parity`).toBe(
        expectedRng,
      );
      expect(rngWithSecret.nextInt(0, 1_000_000), `${tc.label}: SecretRoom RNG parity`).toBe(
        expectedRng,
      );

      expect(withoutElite.vaults, `${tc.label}: Vault parity vs Altar`).toEqual(vaultOnly.vaults);
      expect(
        hasEncounterEvictionParity(
          vaultOnly,
          withoutElite,
          withoutElite.rooms.filter((r) => r.kind === 'altar'),
        ),
        `${tc.label}: Encounters eviction parity vs Altar`,
      ).toBe(true);
      expect(withElite.vaults, `${tc.label}: Vault parity vs EliteTrial`).toEqual(
        withoutElite.vaults,
      );
      expect(withElite.altars, `${tc.label}: Altar parity vs EliteTrial`).toEqual(
        withoutElite.altars,
      );
      expect(withElite.sanctuaries, `${tc.label}: Sanctuary parity vs EliteTrial`).toEqual(
        withoutElite.sanctuaries,
      );
      expect(
        hasEncounterEvictionParity(
          withoutElite,
          withElite,
          withElite.rooms.filter((r) => r.kind === 'elite'),
        ),
        `${tc.label}: Encounters eviction parity vs EliteTrial`,
      ).toBe(true);
      expect(withSecret.vaults, `${tc.label}: Vault parity vs SecretRoom`).toEqual(
        withElite.vaults,
      );
      expect(withSecret.altars, `${tc.label}: Altar parity vs SecretRoom`).toEqual(
        withElite.altars,
      );
      expect(withSecret.eliteTrials, `${tc.label}: EliteTrial parity vs SecretRoom`).toEqual(
        withElite.eliteTrials,
      );
      expect(withSecret.encounters, `${tc.label}: Encounters parity vs SecretRoom`).toEqual(
        withElite.encounters,
      );

      // Step 9 upgrade relocation must have fired, moved a sentinel out of a dirty non-optional
      // room without poisoning the sole optional room, and kept the Vault externally guarded.
      const movedIdx = findRelocatedEncounterIndex(beforeVault, vaultOnly);
      expect(movedIdx, `${tc.label}: upgrade relocation must trigger`).toBeGreaterThanOrEqual(0);
      expect(hasExternalNearbyVaultGuard(vaultOnly), `${tc.label}: vault remains guarded`).toBe(
        true,
      );

      const movedBefore = beforeVault.encounters[movedIdx];
      const movedAfter = vaultOnly.encounters[movedIdx];
      expect(movedBefore, tc.label).toBeDefined();
      expect(movedAfter, tc.label).toBeDefined();
      if (movedBefore !== undefined && movedAfter !== undefined) {
        expect(
          isSentinelOnProtectedDoorway(vaultOnly, movedAfter.pos),
          `${tc.label}: relocated sentinel must not block protected doorways`,
        ).toBe(false);
        const origRoom = beforeVault.rooms.find((r) => pointInRoom(movedBefore.pos, r));
        expect(origRoom, `${tc.label}: relocated sentinel originated in dirty room N`).toBeDefined();
        if (origRoom !== undefined) {
          expect(
            pointInRoom(movedAfter.pos, origRoom),
            `${tc.label}: sentinel must actually vacate dirty room N`,
          ).toBe(false);
        }
      }

      // Full-POI validity: Vault + clean Altar in vacated N + clean strictly-optional Elite Trial in O
      const valOpts = tc.useFloorProfile ? { requireBossHall: true } : undefined;
      expect(validateDungeonFloor(withElite, valOpts).ok, `${tc.label}: valid withElite`).toBe(
        true,
      );
      expect(validateDungeonFloor(withSecret, valOpts).ok, `${tc.label}: valid withSecret`).toBe(
        true,
      );
      expect(withElite.vaults?.length, `${tc.label}: 1 vault`).toBe(1);
      expect(withElite.altars?.length, `${tc.label}: 1 altar`).toBe(1);
      expect(withElite.eliteTrials?.length, `${tc.label}: Elite Trial rescued`).toBe(1);

      const altarRoom = withElite.rooms.find((r) => r.kind === 'altar');
      const eliteRoom = withElite.rooms.find((r) => r.kind === 'elite');
      expect(altarRoom, `${tc.label}: altar room`).toBeDefined();
      expect(eliteRoom, `${tc.label}: elite room`).toBeDefined();
      if (altarRoom !== undefined) {
        expect(
          withElite.encounters.some((e) => !e.resolved && pointInRoom(e.pos, altarRoom)),
          `${tc.label}: Altar room cleaned by upgrade relocation`,
        ).toBe(false);
      }
      if (eliteRoom !== undefined) {
        expect(
          isRoomIndependentlyStrictlyOptional(withElite, eliteRoom),
          `${tc.label}: Elite Trial room strictly optional`,
        ).toBe(true);
        expect(
          preservesIndependentJointTrapAndEliteBypass(withElite),
          `${tc.label}: joint trap+elite bypass`,
        ).toBe(true);
        expect(
          withElite.encounters.some((e) => !e.resolved && pointInRoom(e.pos, eliteRoom)),
          `${tc.label}: Elite Trial room remains clean`,
        ).toBe(false);
        if (movedAfter !== undefined) {
          expect(
            pointInRoom(movedAfter.pos, eliteRoom),
            `${tc.label}: sentinel never lands inside sole optional room O`,
          ).toBe(false);
        }
      }
    }
  });

  it(
    'preserves 0 regressions across 1,000 standard floors (500 legacy + 500 five-floor profiles) + 200 compact 24x18 floors: 0 Altar thefts of sole-O, 0 toggle-parity/RNG drifts, 0 protected doorway violations, 0 sole-O sentinel injections, and >=99% non-starved Elite Trial rate',
    () => {
      let validationFailures = 0;
      let toggleParityFailures = 0;
      let rngDriftFailures = 0;
      let unguardedVaultRegressions = 0;
      let protectedDoorwayViolations = 0;
      let soleOptSentinelInjections = 0;
      let altarSoleOptThefts = 0;
      let nonStarvedTotal = 0;
      let nonStarvedPlaced = 0;

      const standardBatches: readonly {
        readonly seeds: readonly number[];
        readonly useFloorProfile: boolean;
      }[] = [
        {
          seeds: Array.from({ length: 500 }, (_, i) => (i + 1) * 7919 + 17),
          useFloorProfile: false,
        },
        {
          seeds: Array.from({ length: 500 }, (_, i) => (i + 1) * 7919 + 31),
          useFloorProfile: true,
        },
      ];

      for (const batch of standardBatches) {
        const valOpts = batch.useFloorProfile ? { requireBossHall: true } : undefined;
        for (let i = 0; i < batch.seeds.length; i++) {
          const seed = batch.seeds[i];
          if (seed === undefined) continue;
          const floorIndex = (i % 5) + 1;
          const preCfg = {
            floorIndex,
            useFloorProfile: batch.useFloorProfile,
            includeSanctuary: true,
          } as const;

          const beforeVault = generateDungeonFloor(createTestRng(seed), preCfg);
          const rngNoElite = createTestRng(seed);
          const rngWithElite = createTestRng(seed);
          const rngWithSecret = createTestRng(seed);

          const withoutElite = generateDungeonFloor(rngNoElite, {
            ...preCfg,
            includeVault: true,
            includeAltar: true,
            includeTraps: true,
          });
          const withElite = generateDungeonFloor(rngWithElite, {
            ...preCfg,
            includeVault: true,
            includeAltar: true,
            includeTraps: true,
            includeEliteTrial: true,
          });
          const withSecret = generateDungeonFloor(rngWithSecret, {
            ...preCfg,
            includeVault: true,
            includeAltar: true,
            includeTraps: true,
            includeEliteTrial: true,
            includeSecretRoom: true,
          });

          const rngExpected = rngNoElite.nextInt(0, 1_000_000);
          if (
            rngWithElite.nextInt(0, 1_000_000) !== rngExpected ||
            rngWithSecret.nextInt(0, 1_000_000) !== rngExpected
          ) {
            rngDriftFailures++;
          }
          if (
            JSON.stringify(withElite.vaults) !== JSON.stringify(withoutElite.vaults) ||
            JSON.stringify(withElite.altars) !== JSON.stringify(withoutElite.altars) ||
            JSON.stringify(withElite.sanctuaries) !== JSON.stringify(withoutElite.sanctuaries) ||
            !hasEncounterEvictionParity(
              withoutElite,
              withElite,
              withElite.rooms.filter((r) => r.kind === 'elite'),
            ) ||
            JSON.stringify(withSecret.vaults) !== JSON.stringify(withElite.vaults) ||
            JSON.stringify(withSecret.altars) !== JSON.stringify(withElite.altars) ||
            JSON.stringify(withSecret.eliteTrials) !== JSON.stringify(withElite.eliteTrials) ||
            JSON.stringify(withSecret.encounters) !== JSON.stringify(withElite.encounters)
          ) {
            toggleParityFailures++;
          }

          if (
            !validateDungeonFloor(withElite, valOpts).ok ||
            !validateDungeonFloor(withSecret, valOpts).ok
          ) {
            validationFailures++;
          }

          const postVaultView = generateDungeonFloor(createTestRng(seed), {
            ...preCfg,
            includeVault: true,
          });
          const movedIdx = findRelocatedEncounterIndex(beforeVault, postVaultView);
          if (movedIdx >= 0) {
            if (!hasExternalNearbyVaultGuard(postVaultView)) {
              unguardedVaultRegressions++;
            }
            const movedEnc = postVaultView.encounters[movedIdx];
            if (movedEnc !== undefined) {
              if (isSentinelOnProtectedDoorway(postVaultView, movedEnc.pos)) {
                protectedDoorwayViolations++;
              }
              const remNormal = postVaultView.rooms.filter(
                (r) =>
                  (r.kind === 'normal' || r.kind === 'altar') &&
                  !postVaultView.shrines.some((s) => pointInRoom(s.pos, r)) &&
                  !(postVaultView.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)) &&
                  !(postVaultView.vaults ?? []).some((v) => pointInRoom(v.pos, r)),
              );
              const remOpt = remNormal.filter((r) =>
                isRoomIndependentlyStrictlyOptional(postVaultView, r),
              );
              const soleOpt = remOpt.length === 1 ? remOpt[0] : undefined;
              if (soleOpt !== undefined && pointInRoom(movedEnc.pos, soleOpt)) {
                soleOptSentinelInjections++;
              }
            }
          }

          const normalNonShrine = withElite.rooms.filter(
            (r) =>
              r.kind !== 'spawn' &&
              r.kind !== 'stairs' &&
              r.kind !== 'shrine' &&
              !withElite.shrines.some((s) => pointInRoom(s.pos, r)),
          );
          const sancCount = withElite.sanctuaries?.length ?? 0;
          if (normalNonShrine.length >= sancCount + 3) {
            nonStarvedTotal++;
            if ((withElite.eliteTrials?.length ?? 0) === 1) {
              nonStarvedPlaced++;
            } else {
              const noAltar = generateDungeonFloor(createTestRng(seed), {
                ...preCfg,
                includeVault: true,
                includeAltar: false,
                includeEliteTrial: true,
              });
              if ((noAltar.eliteTrials?.length ?? 0) === 1) {
                altarSoleOptThefts++;
              }
            }
          }
        }
      }

      // 200 compact 24x18 floors (100 legacy + 100 five-floor profiles)
      for (const useFloorProfile of [false, true]) {
        const valOpts = useFloorProfile ? { requireBossHall: true } : undefined;
        for (let i = 0; i < 100; i++) {
          const seed = (i + 1) * 104729 + (useFloorProfile ? 7 : 3);
          const floorIndex = (i % 5) + 1;
          const rngNoElite = createTestRng(seed);
          const rngWithElite = createTestRng(seed);
          const withoutElite = generateDungeonFloor(rngNoElite, {
            floorIndex,
            width: 24,
            height: 18,
            useFloorProfile,
            includeSanctuary: true,
            includeVault: true,
            includeAltar: true,
            includeTraps: true,
          });
          const withElite = generateDungeonFloor(rngWithElite, {
            floorIndex,
            width: 24,
            height: 18,
            useFloorProfile,
            includeSanctuary: true,
            includeVault: true,
            includeAltar: true,
            includeTraps: true,
            includeEliteTrial: true,
          });
          if (rngWithElite.nextInt(0, 1_000_000) !== rngNoElite.nextInt(0, 1_000_000)) {
            rngDriftFailures++;
          }
          if (
            JSON.stringify(withElite.vaults) !== JSON.stringify(withoutElite.vaults) ||
            JSON.stringify(withElite.altars) !== JSON.stringify(withoutElite.altars) ||
            !hasEncounterEvictionParity(
              withoutElite,
              withElite,
              withElite.rooms.filter((r) => r.kind === 'elite'),
            )
          ) {
            toggleParityFailures++;
          }
          if (!validateDungeonFloor(withElite, valOpts).ok) {
            validationFailures++;
          }
        }
      }

      expect(validationFailures).toBe(0);
      expect(toggleParityFailures).toBe(0);
      expect(rngDriftFailures).toBe(0);
      expect(unguardedVaultRegressions).toBe(0);
      expect(protectedDoorwayViolations).toBe(0);
      expect(soleOptSentinelInjections).toBe(0);
      expect(altarSoleOptThefts).toBe(0);
      expect(nonStarvedPlaced / nonStarvedTotal).toBeGreaterThanOrEqual(0.99);
    },
    20_000,
  );
});

describe('Audit 5e7c7b42 #5 [P2]: Step 9 secondary non-boss elite sentinel fallback & guarded fallback preference', () => {
  it('eliminates unguarded vaults across 600 floors (Floors 1..5 x seeds 1..120, 44x28) while preserving 0 RNG drift, toggle parity, valid floors, and non-starved Elite Trial placement', () => {
    const unguardedFailures: string[] = [];
    const eliteStarvationFailures: string[] = [];
    const parityFailures: string[] = [];
    let totalVaults = 0;
    let nonStarvedBossFloors = 0;
    let pigeonhole7Room2ShrineFloors = 0;

    for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
      for (let seed = 1; seed <= 120; seed++) {
        const baseCfg = {
          floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeTraps: true,
          includeSecretRoom: true,
        } as const;
        const rngNoElite = createTestRng(seed);
        const rngWithElite = createTestRng(seed);
        const withoutElite = generateDungeonFloor(rngNoElite, baseCfg);
        const floor = generateDungeonFloor(rngWithElite, {
          ...baseCfg,
          includeEliteTrial: true,
        });

        if (rngWithElite.nextInt(0, 1_000_000) !== rngNoElite.nextInt(0, 1_000_000)) {
          parityFailures.push(`F${floorIndex} seed=${seed} RNG drift`);
        }
        if (
          JSON.stringify(floor.vaults) !== JSON.stringify(withoutElite.vaults) ||
          JSON.stringify(floor.altars) !== JSON.stringify(withoutElite.altars) ||
          !hasEncounterEvictionParity(
            withoutElite,
            floor,
            floor.rooms.filter((r) => r.kind === 'elite'),
          )
        ) {
          parityFailures.push(`F${floorIndex} seed=${seed} includeEliteTrial toggle parity drift`);
        }

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        const vault = floor.vaults?.[0];
        if (!val.ok || vault === undefined) {
          unguardedFailures.push(
            `F${floorIndex} seed=${seed} vault=${vault ? '1' : '0'} ok=${String(val.ok)} errs=${val.errors.join('|')}`,
          );
          continue;
        }
        totalVaults++;

        // Vault must NEVER remain unguarded (either in-room guard or alert-radius sentinel).
        const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
        const hasInRoomGuard =
          vaultRoom !== undefined &&
          floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, vaultRoom));
        const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius).alertedIds;
        if (!hasInRoomGuard && alerted.length === 0) {
          const tiers = floor.encounters.map((e) => e.tier).join(',');
          unguardedFailures.push(
            `F${floorIndex} seed=${seed} UNGUARDED rooms=${floor.rooms.length} shrines=${floor.shrines.length} tiers=[${tiers}] vaultRoom=${vaultRoom?.id ?? -1}`,
          );
        }

        // Boss encounters must NEVER be relocated out of the stairs/boss room.
        const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs');
        for (const enc of floor.encounters) {
          if (enc.tier === 'boss' && (stairsRoom === undefined || !pointInRoom(enc.pos, stairsRoom))) {
            parityFailures.push(`F${floorIndex} seed=${seed} boss relocated out of stairs room`);
          }
        }

        // On Boss floors (3F/5F), verify secondary sentinel fallback never starves Elite Trial on
        // any non-pigeonhole floor (rooms >= 8 or shrines <= 1), while 7-room / 2-shrine full-POI
        // floors gracefully emit [] per the locked room-exclusivity contract.
        if (floorIndex === 3 || floorIndex === 5) {
          const isPigeonhole7x2 =
            floor.rooms.length === 7 &&
            floor.shrines.length === 2 &&
            (floor.sanctuaries?.length ?? 0) === 1 &&
            (floor.vaults?.length ?? 0) === 1 &&
            (floor.altars?.length ?? 0) === 1;
          if (isPigeonhole7x2) {
            pigeonhole7Room2ShrineFloors++;
            if ((floor.eliteTrials?.length ?? 0) !== 0) {
              eliteStarvationFailures.push(
                `F${floorIndex} seed=${seed} expected graceful [] on 7-room/2-shrine pigeonhole floor`,
              );
            }
          } else {
            nonStarvedBossFloors++;
            if ((floor.eliteTrials?.length ?? 0) !== 1) {
              eliteStarvationFailures.push(
                `F${floorIndex} seed=${seed} STARVED rooms=${floor.rooms.length} shrines=${floor.shrines.length} elite=${floor.eliteTrials?.length ?? 0}`,
              );
            }
          }
        }
      }
    }

    expect(totalVaults).toBe(600);
    expect(nonStarvedBossFloors).toBeGreaterThan(100);
    expect(pigeonhole7Room2ShrineFloors).toBeGreaterThan(0);
    expect(parityFailures).toEqual([]);
    expect(unguardedFailures, `Unguarded vaults (${unguardedFailures.length}/600)`).toEqual([]);
    expect(
      eliteStarvationFailures,
      `Non-starved Boss-floor Elite Trial failures (${eliteStarvationFailures.length})`,
    ).toEqual([]);
  }, 20_000);

  it('[Audit 3dea46a9 #1/#5] exhaustively enforces bestUnguarded optional-chamber preservation priority and elite sentinel room-floor-over-corridor destination ranking', () => {
    // 1. Exhaustive 64-pair truth table for isBetterUnguardedVaultFallback:
    //    Strict total-preorder ranking: (score > 0) > hasEncounter > score (3 > 2 > 1).
    const scores = [0, 1, 2, 3] as const;
    const bools = [false, true] as const;
    const rankTuple = (score: 0 | 1 | 2 | 3, hasEnc: boolean): number =>
      (score > 0 ? 100 : 0) + (hasEnc ? 10 : 0) + score;

    for (const cs of scores) {
      for (const ce of bools) {
        for (const bs of scores) {
          for (const be of bools) {
            const expected = rankTuple(cs, ce) > rankTuple(bs, be);
            expect(
              isBetterUnguardedVaultFallback(cs, ce, bs, be),
              `cand=(score=${cs},hasEnc=${String(ce)}) vs best=(score=${bs},hasEnc=${String(be)})`,
            ).toBe(expected);
          }
        }
      }
    }
    // Critical #1 case: empty room preserving O (score=1|2|3, hasEnc=false) MUST beat guarded O (score=0, hasEnc=true)
    expect(isBetterUnguardedVaultFallback(1, false, 0, true)).toBe(true);
    expect(isBetterUnguardedVaultFallback(0, true, 2, false)).toBe(false);
    // Within same preservesOpt tier, in-room guard beats unguarded even if score is slightly lower (1 vs 3)
    expect(isBetterUnguardedVaultFallback(1, true, 3, false)).toBe(true);
    expect(isBetterUnguardedVaultFallback(3, false, 1, true)).toBe(false);

    // 2. Direct comparator verification for isBetterVaultSentinelDest (Audit #5):
    //    - Elite non-chokepoint (preferRoomBeforeDist=true): room 'floor' (tileRank=0, distFromIdeal=3)
    //      strictly beats 1-wide 'corridor' (tileRank=1, distFromIdeal=0) within same (optScore, avoidsSoleOpt).
    expect(
      isBetterVaultSentinelDest(
        3, 0, /* distFromIdeal */ 3, /* tileRank floor */ 0, /* spawnDist */ 6, /* hash */ 999,
        3, 0, /* bestPrimaryRank corridor */ 1, /* bestSecondaryRank dist */ 0, /* spawnDist */ 10, /* hash */ 1,
        true,
      ),
    ).toBe(true);
    //    - Corridor at ideal walkDist=6 MUST NOT beat an open room floor at walkDist=9 for elite sentinels
    expect(
      isBetterVaultSentinelDest(
        3, 0, /* distFromIdeal */ 0, /* tileRank corridor */ 1, /* spawnDist */ 20, /* hash */ 1,
        3, 0, /* bestPrimaryRank floor */ 0, /* bestSecondaryRank dist */ 3, /* spawnDist */ 6, /* hash */ 999,
        true,
      ),
    ).toBe(false);
    //    - Within same tileRank (both floor), smaller distFromIdeal still wins for elite sentinels
    expect(
      isBetterVaultSentinelDest(
        3, 0, /* distFromIdeal */ 1, /* tileRank floor */ 0, 8, 50,
        3, 0, /* bestPrimaryRank floor */ 0, /* bestSecondaryRank dist */ 2, 12, 10,
        true,
      ),
    ).toBe(true);
    //    - Common / requireCorridorDest (preferRoomBeforeDist=false): distFromIdeal=0 corridor still beats
    //      distFromIdeal=1 floor (100% bit-identical to pre-fix common behavior), farther floor loses to
    //      closer corridor, and tied distFromIdeal breaks in favor of room floor (tileRank=0 < corridor=1).
    expect(
      isBetterVaultSentinelDest(
        3, 0, /* distFromIdeal */ 0, /* tileRank corridor */ 1, 6, 999,
        3, 0, /* bestPrimaryRank dist */ 1, /* bestSecondaryRank floor */ 0, 12, 1,
        false,
      ),
    ).toBe(true);
    expect(
      isBetterVaultSentinelDest(
        3, 0, /* distFromIdeal */ 1, /* tileRank floor */ 0, 12, 1,
        3, 0, /* bestPrimaryRank dist */ 0, /* bestSecondaryRank corridor */ 1, 6, 999,
        false,
      ),
    ).toBe(false);
    expect(
      isBetterVaultSentinelDest(
        3, 0, /* distFromIdeal */ 1, /* tileRank floor */ 0, 6, 999,
        3, 0, /* bestPrimaryRank dist */ 1, /* bestSecondaryRank corridor */ 1, 12, 1,
        false,
      ),
    ).toBe(true);
    //    - Higher optScore and avoidsSoleOptRoom ALWAYS outrank preferRoomBeforeDist
    expect(
      isBetterVaultSentinelDest(
        2, 0, 0, 0, 20, 1,
        3, 0, 1, 3, 5, 999,
        true,
      ),
    ).toBe(false);
    expect(
      isBetterVaultSentinelDest(
        3, 1, 0, 0, 20, 1,
        3, 0, 1, 3, 5, 999,
        true,
      ),
    ).toBe(false);
  });

  it('[Audit 3dea46a9 #1/#2] verifies compact 24x18 Boss floors across 400 seeds: 100% vault placement & guarding, non-vacuous relocation & bestUnguarded coverage, hard doorway exclusions, and full includeAltar + includeEliteTrial toggle parity', () => {
    const failures: string[] = [];
    let totalVaults = 0;
    let compactRelocatedSentinels = 0;
    let bestUnguardedHits = 0;

    for (const useFloorProfile of [true, false] as const) {
      const valOpts = useFloorProfile ? { requireBossHall: true } : undefined;
      for (const floorIndex of [3, 5] as const) {
        for (let seed = 1; seed <= 100; seed++) {
          const baseCfg = {
            floorIndex,
            width: 24,
            height: 18,
            useFloorProfile,
            includeSanctuary: true,
            includeTraps: true,
          } as const;
          const rngNoVault = createTestRng(seed);
          const rngBaseVault = createTestRng(seed);
          const rngWithAltar = createTestRng(seed);
          const rngWithAll = createTestRng(seed);

          const noVault = generateDungeonFloor(rngNoVault, { ...baseCfg, includeVault: false });
          const baseVault = generateDungeonFloor(rngBaseVault, { ...baseCfg, includeVault: true });
          const withAltar = generateDungeonFloor(rngWithAltar, {
            ...baseCfg,
            includeVault: true,
            includeAltar: true,
          });
          const withAll = generateDungeonFloor(rngWithAll, {
            ...baseCfg,
            includeVault: true,
            includeAltar: true,
            includeEliteTrial: true,
          });

          // Verify 0 RNG drift & exact vault/encounter parity across BOTH includeAltar and includeEliteTrial toggles
          const rBase = rngBaseVault.nextInt(0, 1_000_000);
          if (
            rngWithAltar.nextInt(0, 1_000_000) !== rBase ||
            rngWithAll.nextInt(0, 1_000_000) !== rBase
          ) {
            failures.push(`24x18 prof=${String(useFloorProfile)} F${floorIndex} seed=${seed} RNG drift across Altar/Elite toggles`);
          }
          if (
            JSON.stringify(withAltar.vaults) !== JSON.stringify(baseVault.vaults) ||
            !hasEncounterEvictionParity(
              baseVault,
              withAltar,
              withAltar.rooms.filter((r) => r.kind === 'altar'),
            ) ||
            JSON.stringify(withAll.vaults) !== JSON.stringify(baseVault.vaults) ||
            !hasEncounterEvictionParity(
              withAltar,
              withAll,
              withAll.rooms.filter((r) => r.kind === 'elite'),
            )
          ) {
            failures.push(`24x18 prof=${String(useFloorProfile)} F${floorIndex} seed=${seed} Altar/Elite toggle parity drift`);
          }

          const val = validateDungeonFloor(withAll, valOpts);
          const vault = withAll.vaults?.[0];
          const vaultRoom = withAll.rooms.find((r) => r.kind === 'vault');
          if (!val.ok || vault === undefined || vaultRoom === undefined) {
            failures.push(`24x18 prof=${String(useFloorProfile)} F${floorIndex} seed=${seed} invalid or missing vault: ${val.errors.join('|')}`);
            continue;
          }
          totalVaults++;

          // Verify vault is guarded (either in-room guard or alert-radius sentinel)
          const hasInRoomGuard = withAll.encounters.some(
            (e) => !e.resolved && pointInRoom(e.pos, vaultRoom),
          );
          // Legacy (`useFloorProfile: false`) Step 10 deliberately omits `vaultChaseContexts`
          // to preserve bit-identical `LEGACY_HASH_50` parity, so only profiled floors enforce
          // trap-free Vault guard corridors; static-POI blocking stays enabled for both modes.
          const alertOpts = useFloorProfile ? undefined : { avoidTraps: false };
          const alerted = alertEncountersNear(withAll, vault.pos, vault.alertRadius, alertOpts).alertedIds;
          const hasExtAlert = alerted.some((id) => {
            const e = withAll.encounters.find((x) => x.id === id);
            return e !== undefined && !pointInRoom(e.pos, vaultRoom);
          });
          if (!hasInRoomGuard && !hasExtAlert) {
            failures.push(`24x18 prof=${String(useFloorProfile)} F${floorIndex} seed=${seed} UNGUARDED compact Boss vault`);
          }

          // Track relocated sentinels and verify ALL 3 unconditional hard doorway exclusions
          // (never spawn doorway, never single-doorway vault, never single-doorway sanctuary).
          const spawnRoom = withAll.rooms.find((r) => r.kind === 'spawn');
          const stairsRoom = withAll.rooms.find((r) => r.kind === 'stairs');
          const singleDoorSancRooms = withAll.rooms.filter(
            (r) =>
              (withAll.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)) &&
              countRoomDoorways(withAll.tiles, withAll.width, withAll.height, r) <= 1,
          );
          const vaultIsSingleDoor =
            countRoomDoorways(withAll.tiles, withAll.width, withAll.height, vaultRoom) <= 1;

          const baseVaultNode = baseVault.vaults?.[0];
          const baseVaultAlerted =
            baseVaultNode !== undefined
              ? alertEncountersNear(baseVault, baseVaultNode.pos, baseVaultNode.alertRadius, alertOpts).alertedIds
              : [];
          const hasBaseExtAlert = baseVaultAlerted.some((id) => {
            const e = baseVault.encounters.find((x) => x.id === id);
            return e !== undefined && !pointInRoom(e.pos, vaultRoom);
          });

          let relocatedHere = false;
          for (let ei = 0; ei < withAll.encounters.length; ei++) {
            const pre = noVault.encounters[ei];
            const postVault = baseVault.encounters[ei];
            const post = withAll.encounters[ei];
            if (post === undefined) continue;
            if (post.tier === 'boss' && (stairsRoom === undefined || !pointInRoom(post.pos, stairsRoom))) {
              failures.push(`24x18 prof=${String(useFloorProfile)} F${floorIndex} seed=${seed} boss left stairs room`);
            }
            if (
              pre !== undefined &&
              postVault !== undefined &&
              (pre.pos.x !== postVault.pos.x || pre.pos.y !== postVault.pos.y)
            ) {
              relocatedHere = true;
              compactRelocatedSentinels++;
            }
            if (pre !== undefined && (pre.pos.x !== post.pos.x || pre.pos.y !== post.pos.y)) {
              if (withAll.tiles[post.pos.y * withAll.width + post.pos.x] === 'corridor') {
                if (spawnRoom !== undefined && isCardinallyAdjacentToRoom(post.pos, spawnRoom)) {
                  failures.push(`24x18 prof=${String(useFloorProfile)} F${floorIndex} seed=${seed} relocated sentinel on spawn doorway`);
                }
                if (vaultIsSingleDoor && isCardinallyAdjacentToRoom(post.pos, vaultRoom)) {
                  failures.push(`24x18 prof=${String(useFloorProfile)} F${floorIndex} seed=${seed} relocated sentinel on single-doorway vault`);
                }
                if (singleDoorSancRooms.some((sr) => isCardinallyAdjacentToRoom(post.pos, sr))) {
                  failures.push(`24x18 prof=${String(useFloorProfile)} F${floorIndex} seed=${seed} relocated sentinel on single-doorway sanctuary`);
                }
              }
            }
          }

          if (!relocatedHere && !hasBaseExtAlert) {
            bestUnguardedHits++;
            // Verify bestUnguarded never steals sole optional chamber O when Altar is off
            const withVaultNoAltarElite = generateDungeonFloor(createTestRng(seed), {
              ...baseCfg,
              includeVault: true,
              includeAltar: false,
              includeEliteTrial: true,
            });
            if ((withVaultNoAltarElite.eliteTrials?.length ?? 0) === 0) {
              const noVaultElite = generateDungeonFloor(createTestRng(seed), {
                ...baseCfg,
                includeVault: false,
                includeAltar: false,
                includeEliteTrial: true,
              });
              const eligNormals = noVaultElite.rooms.filter(
                (r) =>
                  r.kind === 'normal' &&
                  !noVaultElite.shrines.some((s) => pointInRoom(s.pos, r)) &&
                  !(noVaultElite.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)),
              );
              if ((noVaultElite.eliteTrials?.length ?? 0) === 1 && eligNormals.length >= 2) {
                failures.push(
                  `24x18 prof=${String(useFloorProfile)} F${floorIndex} seed=${seed} bestUnguarded stole sole optional room O`,
                );
              }
            }
          }
        }
      }
    }

    expect(totalVaults).toBe(400);
    expect(compactRelocatedSentinels).toBeGreaterThan(0);
    expect(bestUnguardedHits).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  }, 20_000);
});

describe('Audit 6abb5136 Defect #1 [P1]: Medium-map (> 24x18) guarded Vault coverage via multi-doorway relaxation & non-boss stairsRoom roommates', () => {
  function manhattanDist(a: Point, b: Point): number {
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }

  function bfsDistFromSpawn(floor: DungeonFloor): Int32Array {
    const w = floor.width;
    const h = floor.height;
    const dist = new Int32Array(w * h).fill(-1);
    const startIdx = floor.playerPos.y * w + floor.playerPos.x;
    if (floor.tiles[startIdx] === 'wall') return dist;
    const q = new Int32Array(w * h);
    let head = 0;
    let tail = 0;
    dist[startIdx] = 0;
    q[tail++] = startIdx;
    const dx = [0, 1, 0, -1] as const;
    const dy = [-1, 0, 1, 0] as const;
    while (head < tail) {
      const cur = q[head++];
      if (cur === undefined) break;
      const cd = dist[cur] ?? 0;
      const cx = cur % w;
      const cy = Math.trunc(cur / w);
      for (let d = 0; d < 4; d++) {
        const nx = cx + (dx[d] ?? 0);
        const ny = cy + (dy[d] ?? 0);
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const ni = ny * w + nx;
        if (dist[ni] !== -1 || floor.tiles[ni] === 'wall') continue;
        dist[ni] = cd + 1;
        q[tail++] = ni;
      }
    }
    return dist;
  }

  function auditMediumMapVaultInvariants(
    label: string,
    noVault: DungeonFloor,
    withVault: DungeonFloor,
    failures: string[],
  ): { readonly relocatedCount: number; readonly usedStairsRoommate: boolean; readonly usedMultiDoor: boolean } {
    const vault = withVault.vaults?.[0];
    const vaultRoom = withVault.rooms.find((r) => r.kind === 'vault');
    if (vault === undefined || vaultRoom === undefined) {
      failures.push(`${label}: missing vault or vault room`);
      return { relocatedCount: 0, usedStairsRoommate: false, usedMultiDoor: false };
    }

    const hasInRoomGuard = withVault.encounters.some(
      (e) => !e.resolved && pointInRoom(e.pos, vaultRoom),
    );
    const alerted = alertEncountersNear(withVault, vault.pos, vault.alertRadius).alertedIds;
    if (!hasInRoomGuard && alerted.length === 0) {
      failures.push(`${label}: UNGUARDED freebie vault at (${vault.pos.x},${vault.pos.y})`);
    }

    const spawnRoom = withVault.rooms.find((r) => r.kind === 'spawn');
    const stairsRoom = withVault.rooms.find((r) => r.kind === 'stairs');
    const sanctuaryList = withVault.sanctuaries ?? [];
    const sanctuaryRooms = withVault.rooms.filter((r) =>
      sanctuaryList.some((s) => pointInRoom(s.pos, r)),
    );
    const shrineRooms = withVault.rooms.filter(
      (r) => r.kind === 'shrine' || withVault.shrines.some((s) => pointInRoom(s.pos, r)),
    );

    // Boss never leaves stairsRoom; stairsRoom never left empty if it had >= 1 encounter before Vault
    if (stairsRoom !== undefined) {
      const preStairsCount = noVault.encounters.filter(
        (e) => !e.resolved && pointInRoom(e.pos, stairsRoom),
      ).length;
      const postStairsCount = withVault.encounters.filter(
        (e) => !e.resolved && pointInRoom(e.pos, stairsRoom),
      ).length;
      if (preStairsCount >= 1 && postStairsCount < 1) {
        failures.push(`${label}: stairsRoom left unguarded`);
      }
    }
    for (const enc of withVault.encounters) {
      if (enc.tier === 'boss' && (stairsRoom === undefined || !pointInRoom(enc.pos, stairsRoom))) {
        failures.push(`${label}: boss relocated out of stairsRoom`);
      }
    }

    // Zero sole-shrine-guard theft
    for (const sr of shrineRooms) {
      const preCnt = noVault.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, sr)).length;
      const postCnt = withVault.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, sr)).length;
      if (preCnt >= 1 && postCnt < 1) {
        failures.push(`${label}: sole shrine guard stolen from shrine room #${sr.id}`);
      }
    }

    // Audit every relocated sentinel
    let relocatedCount = 0;
    let usedStairsRoommate = false;
    let usedMultiDoor = false;
    const distFromSpawn = bfsDistFromSpawn(withVault);

    for (let i = 0; i < withVault.encounters.length; i++) {
      const pre = noVault.encounters[i];
      const post = withVault.encounters[i];
      if (pre === undefined || post === undefined) continue;
      if (pre.pos.x === post.pos.x && pre.pos.y === post.pos.y) continue;

      relocatedCount++;
      if (stairsRoom !== undefined && pointInRoom(pre.pos, stairsRoom)) {
        usedStairsRoommate = true;
      }

      const idx = post.pos.y * withVault.width + post.pos.x;
      // Zero shrine room stacking / shrine manhattan <= 1
      if (shrineRooms.some((r) => pointInRoom(post.pos, r))) {
        failures.push(`${label}: sentinel stacked in shrine room`);
      }
      if (withVault.shrines.some((s) => manhattanDist(post.pos, s.pos) <= 1)) {
        failures.push(`${label}: sentinel placed at manhattan <= 1 from shrine`);
      }
      // Zero sanctuary room stacking / manhattan < 3
      if (sanctuaryRooms.some((r) => pointInRoom(post.pos, r))) {
        failures.push(`${label}: sentinel stacked in sanctuary room`);
      }
      if (sanctuaryList.some((s) => manhattanDist(post.pos, s.pos) < 3)) {
        failures.push(`${label}: sentinel within manhattan < 3 of sanctuary`);
      }
      // Zero Turn-1 spawn ambush
      if (
        withVault.visible[idx] === true ||
        manhattanDist(post.pos, withVault.playerPos) <= post.aggroRadius ||
        (distFromSpawn[idx] ?? -1) < 5
      ) {
        failures.push(`${label}: sentinel creates Turn-1 spawn ambush at (${post.pos.x},${post.pos.y})`);
      }

      // Zero spawn or single-doorway room doorway blocking on medium (> 24x18) maps
      if (withVault.tiles[idx] === 'corridor') {
        if (spawnRoom !== undefined && isCardinallyAdjacentToRoom(post.pos, spawnRoom)) {
          failures.push(`${label}: sentinel blocks spawn doorway`);
        }
        const protectedRooms: readonly { readonly tag: string; readonly room: Room }[] = [
          ...(stairsRoom !== undefined ? [{ tag: 'stairs', room: stairsRoom }] : []),
          { tag: 'vault', room: vaultRoom },
          ...sanctuaryRooms.map((room) => ({ tag: 'sanctuary', room })),
          ...shrineRooms.map((room) => ({ tag: 'shrine', room })),
        ];
        for (const entry of protectedRooms) {
          if (isCardinallyAdjacentToRoom(post.pos, entry.room)) {
            const deg = countRoomDoorways(withVault.tiles, withVault.width, withVault.height, entry.room);
            if (deg <= 1) {
              failures.push(`${label}: sentinel blocks single-doorway ${entry.tag} room #${entry.room.id}`);
            } else {
              usedMultiDoor = true;
            }
          }
        }
      }
    }

    return { relocatedCount, usedStairsRoommate, usedMultiDoor };
  }

  it('guards concrete medium-map RED repros (28x20 F5 seed=114 & seed=312, 28x22 F5 seed=180/200 & F3 seed=1942, 32x22 F5 seed=56/146) with 0 RNG drift, full toggle parity, and strict safety invariants', () => {
    const repros: readonly {
      readonly label: string;
      readonly width: number;
      readonly height: number;
      readonly floorIndex: number;
      readonly seed: number;
      readonly expectStairsRoommate?: boolean;
      readonly expectMultiDoor?: boolean;
    }[] = [
      {
        label: '28x20 F5 seed=114 (multi-doorway fallback)',
        width: 28,
        height: 20,
        floorIndex: 5,
        seed: 114,
        expectMultiDoor: true,
      },
      // Note (Audit 58015cfb #5): Step 7 no longer drops common wild encounters inside
      // 3F/5F Boss Halls, so former stairsRoom-roommate repros (312, 180, 200, 56) now
      // guard their Vaults cleanly without ever polluting the Boss Hall.
      {
        label: '28x20 F5 seed=312 (medium Boss floor guarded without Boss Hall roommate)',
        width: 28,
        height: 20,
        floorIndex: 5,
        seed: 312,
      },
      {
        label: '28x22 F5 seed=180 (medium Boss floor guarded without Boss Hall roommate)',
        width: 28,
        height: 22,
        floorIndex: 5,
        seed: 180,
      },
      {
        label: '28x22 F5 seed=200 (medium Boss floor guarded without Boss Hall roommate)',
        width: 28,
        height: 22,
        floorIndex: 5,
        seed: 200,
      },
      {
        label: '28x22 F3 seed=1942 (guarded medium Boss floor baseline)',
        width: 28,
        height: 22,
        floorIndex: 3,
        seed: 1942,
      },
      {
        label: '32x22 F5 seed=56 (medium Boss floor guarded without Boss Hall roommate)',
        width: 32,
        height: 22,
        floorIndex: 5,
        seed: 56,
      },
      {
        label: '32x22 F5 seed=146 (multi-doorway fallback)',
        width: 32,
        height: 22,
        floorIndex: 5,
        seed: 146,
        expectMultiDoor: true,
      },
    ];

    const failures: string[] = [];
    for (const tc of repros) {
      const baseCfg = {
        width: tc.width,
        height: tc.height,
        floorIndex: tc.floorIndex,
        useFloorProfile: true,
        includeSanctuary: true,
      } as const;

      const rngNoVault = createTestRng(tc.seed);
      const rngVaultOnly = createTestRng(tc.seed);
      const rngWithAll = createTestRng(tc.seed);

      const noVault = generateDungeonFloor(rngNoVault, { ...baseCfg, includeVault: false });
      const vaultOnly = generateDungeonFloor(rngVaultOnly, { ...baseCfg, includeVault: true });
      const withAll = generateDungeonFloor(rngWithAll, {
        ...baseCfg,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
      });

      // Exact RNG parity vs includeVault: false and across Altar/EliteTrial toggles
      const rExpected = rngNoVault.nextInt(0, 1_000_000);
      expect(rngVaultOnly.nextInt(0, 1_000_000), `${tc.label}: Vault RNG parity`).toBe(rExpected);
      expect(rngWithAll.nextInt(0, 1_000_000), `${tc.label}: Altar+Elite RNG parity`).toBe(rExpected);
      expect(withAll.vaults, `${tc.label}: Vault toggle parity`).toEqual(vaultOnly.vaults);
      expect(
        hasEncounterEvictionParity(
          vaultOnly,
          withAll,
          withAll.rooms.filter((r) => r.kind === 'altar' || r.kind === 'elite'),
        ),
        `${tc.label}: Encounter eviction toggle parity`,
      ).toBe(true);

      expect(validateDungeonFloor(vaultOnly, { requireBossHall: true }).ok, `${tc.label}: valid vaultOnly`).toBe(true);
      expect(validateDungeonFloor(withAll, { requireBossHall: true }).ok, `${tc.label}: valid withAll`).toBe(true);

      const stats = auditMediumMapVaultInvariants(tc.label, noVault, vaultOnly, failures);
      if (tc.expectStairsRoommate === true) {
        expect(stats.usedStairsRoommate, `${tc.label}: expected stairsRoom roommate relocation`).toBe(true);
        expect(stats.usedMultiDoor, `${tc.label}: stairsRoom roommate should land on strict non-doorway tile`).toBe(false);
      }
      if (tc.expectMultiDoor === true) {
        expect(stats.usedMultiDoor, `${tc.label}: expected multi-doorway relocation`).toBe(true);
      }
    }

    expect(failures).toEqual([]);
  });

  it('maintains 0 unguarded vaults across 28x20 F1..F5 seeds 1..100 (with & without Altar/EliteTrial) plus 28x20 F5 1..350, 28x22 F5 1..200, and 32x22 F5 1..200 with 0 invariant regressions', () => {
    const failures: string[] = [];
    let totalChecked = 0;
    let stairsRoommateRescues = 0;
    let multiDoorRescues = 0;
    let tier25InRoomHits = 0;
    let tier25SoleOPreserved = 0;
    let tier25AvoidableSoleOThefts = 0;

    const batches: readonly {
      readonly width: number;
      readonly height: number;
      readonly floors: readonly number[];
      readonly maxSeed: number;
      readonly useFloorProfile: boolean;
    }[] = [
      { width: 28, height: 20, floors: [1, 2, 3, 4, 5], maxSeed: 100, useFloorProfile: true },
      { width: 28, height: 20, floors: [1, 2, 3, 4, 5], maxSeed: 100, useFloorProfile: false },
      { width: 28, height: 20, floors: [5], maxSeed: 350, useFloorProfile: true },
      { width: 28, height: 22, floors: [5], maxSeed: 200, useFloorProfile: true },
      { width: 32, height: 22, floors: [5], maxSeed: 200, useFloorProfile: true },
    ];

    for (const batch of batches) {
      const valOpts = batch.useFloorProfile ? { requireBossHall: true } : undefined;
      for (const floorIndex of batch.floors) {
        for (let seed = 1; seed <= batch.maxSeed; seed++) {
          const baseCfg = {
            width: batch.width,
            height: batch.height,
            floorIndex,
            useFloorProfile: batch.useFloorProfile,
            includeSanctuary: true,
          } as const;
          const label = `${batch.width}x${batch.height} prof=${String(batch.useFloorProfile)} F${floorIndex} seed=${seed}`;
          const rngNoVault = createTestRng(seed);
          const rngVaultOnly = createTestRng(seed);
          const rngWithAll = createTestRng(seed);

          const noVault = generateDungeonFloor(rngNoVault, { ...baseCfg, includeVault: false });
          const vaultOnly = generateDungeonFloor(rngVaultOnly, { ...baseCfg, includeVault: true });
          const withAll = generateDungeonFloor(rngWithAll, {
            ...baseCfg,
            includeVault: true,
            includeAltar: true,
            includeEliteTrial: true,
          });

          const rExp = rngNoVault.nextInt(0, 1_000_000);
          if (
            rngVaultOnly.nextInt(0, 1_000_000) !== rExp ||
            rngWithAll.nextInt(0, 1_000_000) !== rExp
          ) {
            failures.push(`${label}: RNG drift`);
          }
          if (
            JSON.stringify(withAll.vaults) !== JSON.stringify(vaultOnly.vaults) ||
            !hasEncounterEvictionParity(
              vaultOnly,
              withAll,
              withAll.rooms.filter((r) => r.kind === 'altar' || r.kind === 'elite'),
            )
          ) {
            failures.push(`${label}: Altar/Elite toggle parity drift`);
          }
          if (!validateDungeonFloor(withAll, valOpts).ok) {
            failures.push(`${label}: invalid floor`);
            continue;
          }

          totalChecked++;
          const stats = auditMediumMapVaultInvariants(label, noVault, vaultOnly, failures);
          if (stats.usedStairsRoommate) stairsRoommateRescues++;
          if (stats.usedMultiDoor) multiDoorRescues++;

          // [Audit b8a304fa #1/#3] When Tier 2.5 selects an in-room guarded Vault
          // (0 relocations and 0 external alertable guards), verify it never steals
          // the sole strictly-optional side chamber O when a non-optional candidate exists.
          const vault = vaultOnly.vaults?.[0];
          const vaultRoom = vaultOnly.rooms.find((r) => r.kind === 'vault');
          if (stats.relocatedCount === 0 && vault !== undefined && vaultRoom !== undefined) {
            const alerted = alertEncountersNear(vaultOnly, vault.pos, vault.alertRadius).alertedIds;
            const hasExtAlert = alerted.some((id) => {
              const enc = vaultOnly.encounters.find((e) => e.id === id);
              return enc !== undefined && !pointInRoom(enc.pos, vaultRoom);
            });
            if (!hasExtAlert) {
              tier25InRoomHits++;
              const noVaultElite = generateDungeonFloor(createTestRng(seed), {
                ...baseCfg,
                includeVault: false,
                includeAltar: false,
                includeEliteTrial: true,
              });
              const withVaultElite = generateDungeonFloor(createTestRng(seed), {
                ...baseCfg,
                includeVault: true,
                includeAltar: false,
                includeEliteTrial: true,
              });
              const noVaultEligibleNormals = noVault.rooms.filter(
                (r) =>
                  r.kind === 'normal' &&
                  !noVault.shrines.some((s) => pointInRoom(s.pos, r)) &&
                  !(noVault.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)),
              ).length;
              if ((noVaultElite.eliteTrials?.length ?? 0) > 0) {
                if ((withVaultElite.eliteTrials?.length ?? 0) > 0) {
                  tier25SoleOPreserved++;
                } else if (noVaultEligibleNormals >= 2) {
                  tier25AvoidableSoleOThefts++;
                  failures.push(`${label}: Tier 2.5 stole sole optional chamber O (eligibleNormals=${noVaultEligibleNormals})`);
                }
              }
            }
          }
        }
      }
    }

    expect(totalChecked).toBe(1750);
    expect(failures).toEqual([]);
    // After Audit 58015cfb #5 eliminated Step 7 Boss Hall wild spawns, stairsRoommateRescues
    // is cleanly 0 on Boss floors while 1750/1750 medium maps remain 100% guarded.
    expect(stairsRoommateRescues).toBe(0);
    expect(multiDoorRescues).toBeGreaterThan(0);
    expect(tier25InRoomHits).toBeGreaterThan(0);
    expect(tier25SoleOPreserved).toBeGreaterThan(0);
    expect(tier25AvoidableSoleOThefts).toBe(0);
  }, 30_000);

  it('[Audit f76f8bf5 #1 + b8a304fa #1/#2/#3] exhaustively verifies 256-pair isBetterUnguardedVaultFallback preservesFlank ranking and Tier 2.5 non-compact in-room-guarded vault preference (0 doorway violations & exact call-counted RNG/toggle parity on 28x22 seed=713015 F3 and 26x14 maxRng F5)', () => {
    // 1. Exhaustive 16-state / 256-pair truth table for isBetterUnguardedVaultFallback:
    //    Strict total-preorder ranking: (score > 0) > hasEncounter > preservesFlank > score (3 > 2 > 1).
    const scores = [0, 1, 2, 3] as const;
    const bools = [false, true] as const;
    const rankTuple = (
      score: 0 | 1 | 2 | 3,
      hasEnc: boolean,
      preservesFlank: boolean,
    ): number =>
      (score > 0 ? 1000 : 0) +
      (hasEnc ? 100 : 0) +
      (preservesFlank ? 10 : 0) +
      score;

    let pairCount = 0;
    for (const cs of scores) {
      for (const ce of bools) {
        for (const cf of bools) {
          for (const bs of scores) {
            for (const be of bools) {
              for (const bf of bools) {
                pairCount++;
                const expected = rankTuple(cs, ce, cf) > rankTuple(bs, be, bf);
                expect(
                  isBetterUnguardedVaultFallback(cs, ce, bs, be, cf, bf),
                  `cand=(score=${cs},hasEnc=${String(ce)},flank=${String(cf)}) vs best=(score=${bs},hasEnc=${String(be)},flank=${String(bf)})`,
                ).toBe(expected);
              }
            }
          }
        }
      }
    }
    expect(pairCount).toBe(256);

    // Explicit Audit f76f8bf5 #1 scenarios:
    // (a) In-room-guarded realDegree===1 room (preservesFlank=false, score=1) MUST beat
    //     empty realDegree>=2 room (preservesFlank=true, score=3) to prevent 100% freebie Vaults.
    expect(isBetterUnguardedVaultFallback(1, true, 3, false, false, true)).toBe(true);
    expect(isBetterUnguardedVaultFallback(3, false, 1, true, true, false)).toBe(false);
    // (b) Among two equally-guarded rooms in the same preservesOpt tier, preservesFlank=true beats false.
    expect(isBetterUnguardedVaultFallback(1, true, 3, true, true, false)).toBe(true);
    expect(isBetterUnguardedVaultFallback(3, true, 1, true, false, true)).toBe(false);
    expect(isBetterUnguardedVaultFallback(1, false, 3, false, true, false)).toBe(true);
    expect(isBetterUnguardedVaultFallback(3, false, 1, false, false, true)).toBe(false);
    // (c) Sole-O preservation (score > 0) still outranks both hasEncounter and preservesFlank.
    expect(isBetterUnguardedVaultFallback(1, false, 0, true, false, true)).toBe(true);
    expect(isBetterUnguardedVaultFallback(0, true, 1, false, true, false)).toBe(false);

    // 2. End-to-end Tier 2.5 regression checks on non-compact maps where a top-tier safe vault
    //    candidate ALREADY has an in-room encounter: MUST NOT relax corridor doorways via Tier 3.
    const makeCountedRng = (
      inner: DungeonRng,
    ): { readonly rng: DungeonRng; readonly getCalls: () => number } => {
      let calls = 0;
      return {
        rng: {
          nextFloat: (): number => {
            calls++;
            return inner.nextFloat();
          },
          nextInt: (min: number, maxInclusive: number): number => {
            calls++;
            return inner.nextInt(min, maxInclusive);
          },
        },
        getCalls: () => calls,
      };
    };
    const maxRng = (): DungeonRng => ({
      nextFloat: () => 0.999999,
      nextInt: (_min, max) => max,
    });
    const inRoomRepros: readonly {
      readonly label: string;
      readonly makeRng: () => DungeonRng;
      readonly config: {
        readonly width: number;
        readonly height: number;
        readonly floorIndex: number;
        readonly useFloorProfile: boolean;
        readonly includeSanctuary: boolean;
        readonly includeTraps?: boolean;
      };
    }[] = [
      {
        label: '28x22 seed=713015 F3 prof=true (vaultRoom #4 already guarded in-room)',
        makeRng: () => createTestRng(713015),
        config: {
          width: 28,
          height: 22,
          floorIndex: 3,
          useFloorProfile: true,
          includeSanctuary: true,
        },
      },
      {
        label: '26x14 maxRng F5 prof=true (vaultRoom #4 already guarded in-room)',
        makeRng: maxRng,
        config: {
          width: 26,
          height: 14,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
          includeTraps: true,
        },
      },
      {
        label: '28x20 seed=1 F5 prof=true (Tier 2.5 in-room guard preserving sole optional chamber O)',
        makeRng: () => createTestRng(1),
        config: {
          width: 28,
          height: 20,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
        },
      },
    ];

    const reproFailures: string[] = [];
    let reproSoleOChecks = 0;
    for (const tc of inRoomRepros) {
      const countedNoVault = makeCountedRng(tc.makeRng());
      const countedVault = makeCountedRng(tc.makeRng());
      const countedAll = makeCountedRng(tc.makeRng());
      const noVault = generateDungeonFloor(countedNoVault.rng, {
        ...tc.config,
        includeVault: false,
        includeAltar: false,
        includeEliteTrial: false,
      });
      const withVault = generateDungeonFloor(countedVault.rng, {
        ...tc.config,
        includeVault: true,
        includeAltar: false,
        includeEliteTrial: false,
      });
      const withAll = generateDungeonFloor(countedAll.rng, {
        ...tc.config,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
      });

      const noVaultCalls = countedNoVault.getCalls();
      expect(noVaultCalls, `${tc.label}: non-vacuous RNG calls`).toBeGreaterThan(0);
      expect(countedVault.getCalls(), `${tc.label}: exact Vault RNG call-count parity`).toBe(noVaultCalls);
      expect(countedAll.getCalls(), `${tc.label}: exact All-features RNG call-count parity`).toBe(noVaultCalls);
      const rExpected = countedNoVault.rng.nextInt(0, 1_000_000);
      expect(countedVault.rng.nextInt(0, 1_000_000), `${tc.label}: Vault RNG state parity`).toBe(rExpected);
      expect(countedAll.rng.nextInt(0, 1_000_000), `${tc.label}: All-features RNG state parity`).toBe(rExpected);
      expect(withAll.vaults, `${tc.label}: Vault Altar/Elite toggle parity`).toEqual(withVault.vaults);
      expect(
        hasEncounterEvictionParity(
          withVault,
          withAll,
          withAll.rooms.filter((r) => r.kind === 'altar' || r.kind === 'elite'),
        ),
        `${tc.label}: Encounter Altar/Elite eviction toggle parity`,
      ).toBe(true);
      expect(validateDungeonFloor(withVault, { requireBossHall: true }).errors, tc.label).toEqual([]);
      expect(validateDungeonFloor(withAll, { requireBossHall: true }).errors, tc.label).toEqual([]);

      for (const [variantLabel, floor] of [
        ['vaultOnly', withVault],
        ['allFeatures', withAll],
      ] as const) {
        const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
        expect(vaultRoom, `${tc.label} [${variantLabel}]: vaultRoom exists`).toBeDefined();
        if (vaultRoom !== undefined) {
          const hasInRoomGuard = floor.encounters.some(
            (e) => !e.resolved && pointInRoom(e.pos, vaultRoom),
          );
          expect(hasInRoomGuard, `${tc.label} [${variantLabel}]: vault guarded in-room`).toBe(true);
        }
        const stats = auditMediumMapVaultInvariants(
          `${tc.label} [${variantLabel}]`,
          noVault,
          floor,
          reproFailures,
        );
        if (variantLabel === 'vaultOnly') {
          expect(stats.relocatedCount, `${tc.label} [${variantLabel}]: zero unnecessary sentinel relocation`).toBe(0);
        }
        expect(stats.usedMultiDoor, `${tc.label} [${variantLabel}]: zero multi-doorway doorway violations`).toBe(false);
      }

      // Sole-O preservation check on Tier 2.5 repros: when noVault (with EliteTrial, no Altar)
      // has an Elite Trial and >= 2 Vault-eligible normal rooms, withVault must not steal sole O.
      const noVaultElite = generateDungeonFloor(tc.makeRng(), {
        ...tc.config,
        includeVault: false,
        includeAltar: false,
        includeEliteTrial: true,
      });
      const withVaultElite = generateDungeonFloor(tc.makeRng(), {
        ...tc.config,
        includeVault: true,
        includeAltar: false,
        includeEliteTrial: true,
      });
      const noVaultEligibleNormals = noVault.rooms.filter(
        (r) =>
          r.kind === 'normal' &&
          !noVault.shrines.some((s) => pointInRoom(s.pos, r)) &&
          !(noVault.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)),
      ).length;
      if ((noVaultElite.eliteTrials?.length ?? 0) > 0 && noVaultEligibleNormals >= 2) {
        reproSoleOChecks++;
        expect(
          withVaultElite.eliteTrials?.length ?? 0,
          `${tc.label}: Tier 2.5 preserves sole optional chamber O for Elite Trial`,
        ).toBeGreaterThan(0);
      }
    }
    expect(reproSoleOChecks).toBeGreaterThan(0);
    expect(reproFailures).toEqual([]);
  });
});

describe('Audit 98eef05c Defect 4 [P1]: Step 9.5 Altar & Step 9.6 Elite Trial relocate resident wild encounters safely', () => {
  const manhattanDist = (a: Point, b: Point): number =>
    Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

  it('keeps 100% of altar and elite chambers free of resident wild encounters across 44x28, medium 28x22/26x18, and compact 24x18/18x14 sweeps while enforcing hard doorway exclusions, POI spacing, vault guarding, Turn-0 safety, and zero extra RNG', () => {
    const altarViolations: string[] = [];
    const eliteViolations: string[] = [];
    const vaultGuardViolations: string[] = [];
    const safetyViolations: string[] = [];
    let totalAltarRooms = 0;
    let totalEliteRooms = 0;
    let totalVaults = 0;
    let totalEvictedEncounters = 0;
    let vaultGuardRelocations = 0;
    let twoResidentRoomEvictions = 0;

    const batches: readonly {
      readonly label: string;
      readonly width: number;
      readonly height: number;
      readonly maxSeed: number;
    }[] = [
      { label: '44x28', width: 44, height: 28, maxSeed: 60 },
      { label: '28x22', width: 28, height: 22, maxSeed: 40 },
      { label: '26x18', width: 26, height: 18, maxSeed: 40 },
      { label: '24x18', width: 24, height: 18, maxSeed: 40 },
      { label: '18x14', width: 18, height: 14, maxSeed: 40 },
    ];

    for (const batch of batches) {
      for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
        for (let seed = 1; seed <= batch.maxSeed; seed++) {
          const baseCfg = {
            width: batch.width,
            height: batch.height,
            floorIndex,
            useFloorProfile: true,
            includeSanctuary: true,
            includeVault: true,
            includeTraps: true,
            includeSecretRoom: true,
          } as const;
          const rngBase = createTestRng(seed);
          const rngFull = createTestRng(seed);
          const baseFloor = generateDungeonFloor(rngBase, baseCfg);
          const floor = generateDungeonFloor(rngFull, {
            ...baseCfg,
            includeAltar: true,
            includeEliteTrial: true,
          });
          const tag = `${batch.label} F${floorIndex} seed=${seed}`;

          if (
            rngFull.nextInt(0, 1_000_000) !== rngBase.nextInt(0, 1_000_000) ||
            rngFull.nextFloat() !== rngBase.nextFloat()
          ) {
            safetyViolations.push(`${tag}: RNG drift`);
          }
          if (floor.encounters.length !== baseFloor.encounters.length) {
            safetyViolations.push(
              `${tag}: encounter count changed ${baseFloor.encounters.length} -> ${floor.encounters.length}`,
            );
          }

          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            safetyViolations.push(`${tag}: invalid floor: ${val.errors.join('|')}`);
          }

          const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
          const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs');
          const sanctuaryRooms = floor.rooms.filter((r) =>
            (floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)),
          );
          const shrineRooms = floor.rooms.filter(
            (r) => r.kind === 'shrine' || floor.shrines.some((s) => pointInRoom(s.pos, r)),
          );
          const vaultRooms = floor.rooms.filter(
            (r) =>
              r.kind === 'vault' || (floor.vaults ?? []).some((v) => pointInRoom(v.pos, r)),
          );
          const altarRooms = floor.rooms.filter((r) => r.kind === 'altar');
          const eliteRooms = floor.rooms.filter((r) => r.kind === 'elite');
          totalAltarRooms += altarRooms.length;
          totalEliteRooms += eliteRooms.length;

          const singleDoorSanctuaryRooms = sanctuaryRooms.filter(
            (r) => countRoomDoorways(floor.tiles, floor.width, floor.height, r) <= 1,
          );
          const singleDoorVaultRooms = vaultRooms.filter(
            (r) => countRoomDoorways(floor.tiles, floor.width, floor.height, r) <= 1,
          );
          const singleDoorAltarRooms = altarRooms.filter(
            (r) => countRoomDoorways(floor.tiles, floor.width, floor.height, r) <= 1,
          );
          const singleDoorEliteRooms = eliteRooms.filter(
            (r) => countRoomDoorways(floor.tiles, floor.width, floor.height, r) <= 1,
          );
          const singleDoorShrineRooms = shrineRooms.filter(
            (r) => countRoomDoorways(floor.tiles, floor.width, floor.height, r) <= 1,
          );
          const stairsIsSingleDoor =
            stairsRoom !== undefined &&
            countRoomDoorways(floor.tiles, floor.width, floor.height, stairsRoom) <= 1;

          for (const altarRoom of altarRooms) {
            const preResidents = baseFloor.encounters.filter(
              (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, altarRoom),
            );
            if (preResidents.length >= 2) {
              twoResidentRoomEvictions++;
            }
            const residents = floor.encounters.filter(
              (e) => !e.resolved && pointInRoom(e.pos, altarRoom),
            );
            if (residents.length > 0) {
              altarViolations.push(
                `${tag}: altar room #${altarRoom.id} has ${residents.length} resident(s): ${residents.map((e) => `${e.id}(${e.tier})`).join(',')}`,
              );
            }
          }
          for (const eliteRoom of eliteRooms) {
            const preResidents = baseFloor.encounters.filter(
              (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, eliteRoom),
            );
            if (preResidents.length >= 2) {
              twoResidentRoomEvictions++;
            }
            const residents = floor.encounters.filter(
              (e) => !e.resolved && pointInRoom(e.pos, eliteRoom),
            );
            if (residents.length > 0) {
              eliteViolations.push(
                `${tag}: elite room #${eliteRoom.id} has ${residents.length} resident(s): ${residents.map((e) => `${e.id}(${e.tier})`).join(',')}`,
              );
            }
          }

          const baseVault = baseFloor.vaults?.[0];
          const baseVaultAlertedIds = new Set<string>(
            baseVault !== undefined
              ? alertEncountersNear(baseFloor, baseVault.pos, baseVault.alertRadius).alertedIds
              : [],
          );

          // Turn-0 safety, hard doorway exclusions, room exclusions, and POI spacing
          for (let ei = 0; ei < floor.encounters.length; ei++) {
            const enc = floor.encounters[ei];
            const baseEnc = baseFloor.encounters[ei];
            if (enc === undefined || enc.resolved) continue;
            const idx = enc.pos.y * floor.width + enc.pos.x;
            if (
              floor.visible[idx] === true &&
              manhattanDist(enc.pos, floor.playerPos) <= enc.aggroRadius
            ) {
              safetyViolations.push(`${tag}: Turn-0 ambush ${enc.id} at (${enc.pos.x},${enc.pos.y})`);
            }
            if (spawnRoom !== undefined && pointInRoom(enc.pos, spawnRoom)) {
              safetyViolations.push(`${tag}: encounter ${enc.id} in spawnRoom`);
            }
            if (enc.tier === 'boss' && (stairsRoom === undefined || !pointInRoom(enc.pos, stairsRoom))) {
              safetyViolations.push(`${tag}: boss ${enc.id} left stairsRoom`);
            }
            if (
              floor.tiles[idx] === 'corridor' &&
              spawnRoom !== undefined &&
              isCardinallyAdjacentToRoom(enc.pos, spawnRoom)
            ) {
              safetyViolations.push(`${tag}: encounter ${enc.id} on spawn doorway`);
            }

            const wasRelocated =
              baseEnc !== undefined &&
              (enc.pos.x !== baseEnc.pos.x || enc.pos.y !== baseEnc.pos.y);
            if (wasRelocated) {
              totalEvictedEncounters++;
              if (
                baseVaultAlertedIds.has(baseEnc.id) &&
                !vaultRooms.some((vr) => pointInRoom(baseEnc.pos, vr))
              ) {
                vaultGuardRelocations++;
              }

              // Hard room exclusions for relocated encounters
              if (sanctuaryRooms.some((sr) => pointInRoom(enc.pos, sr))) {
                safetyViolations.push(`${tag}: relocated ${enc.id} into sanctuary room`);
              }
              if (shrineRooms.some((sr) => pointInRoom(enc.pos, sr))) {
                safetyViolations.push(`${tag}: relocated ${enc.id} into shrine room`);
              }
              if (vaultRooms.some((vr) => pointInRoom(enc.pos, vr))) {
                safetyViolations.push(`${tag}: relocated ${enc.id} into vault room`);
              }
              if (
                floor.isBossFloor &&
                stairsRoom !== undefined &&
                pointInRoom(enc.pos, stairsRoom)
              ) {
                safetyViolations.push(`${tag}: relocated ${enc.id} into boss stairs room`);
              }

              // Hard single-doorway corridor exclusions
              if (floor.tiles[idx] === 'corridor') {
                if (singleDoorVaultRooms.some((vr) => isCardinallyAdjacentToRoom(enc.pos, vr))) {
                  safetyViolations.push(`${tag}: relocated ${enc.id} onto single-doorway vault corridor`);
                }
                if (
                  singleDoorSanctuaryRooms.some((sr) => isCardinallyAdjacentToRoom(enc.pos, sr))
                ) {
                  safetyViolations.push(`${tag}: relocated ${enc.id} onto single-doorway sanctuary corridor`);
                }
                if (singleDoorAltarRooms.some((ar) => isCardinallyAdjacentToRoom(enc.pos, ar))) {
                  safetyViolations.push(`${tag}: relocated ${enc.id} onto single-doorway altar corridor`);
                }
                if (singleDoorEliteRooms.some((er) => isCardinallyAdjacentToRoom(enc.pos, er))) {
                  safetyViolations.push(`${tag}: relocated ${enc.id} onto single-doorway elite corridor`);
                }
                if (
                  stairsIsSingleDoor &&
                  stairsRoom !== undefined &&
                  isCardinallyAdjacentToRoom(enc.pos, stairsRoom)
                ) {
                  safetyViolations.push(`${tag}: relocated ${enc.id} onto single-doorway stairs corridor`);
                }
                if (singleDoorShrineRooms.some((sr) => isCardinallyAdjacentToRoom(enc.pos, sr))) {
                  safetyViolations.push(`${tag}: relocated ${enc.id} onto single-doorway shrine corridor`);
                }
              }

              // Hard POI spacing for relocated encounters
              if (floor.shrines.some((s) => manhattanDist(enc.pos, s.pos) < 2)) {
                safetyViolations.push(`${tag}: relocated ${enc.id} within manhattan < 2 of shrine`);
              }
              if ((floor.vaults ?? []).some((v) => manhattanDist(enc.pos, v.pos) < 2)) {
                safetyViolations.push(`${tag}: relocated ${enc.id} within manhattan < 2 of vault`);
              }
              if ((floor.altars ?? []).some((a) => manhattanDist(enc.pos, a.pos) < 2)) {
                safetyViolations.push(`${tag}: relocated ${enc.id} within manhattan < 2 of altar`);
              }
              if ((floor.eliteTrials ?? []).some((t) => manhattanDist(enc.pos, t.pos) < 2)) {
                safetyViolations.push(`${tag}: relocated ${enc.id} within manhattan < 2 of elite trial`);
              }
              if ((floor.sanctuaries ?? []).some((s) => manhattanDist(enc.pos, s.pos) < 3)) {
                safetyViolations.push(`${tag}: relocated ${enc.id} within manhattan < 3 of sanctuary`);
              }
            }
          }

          // Commit 81 vault guarding preservation: never turn a guarded vault into an unguarded vault
          const vault = floor.vaults?.[0];
          if (vault !== undefined) {
            totalVaults++;
            const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
            const hasInRoom =
              vaultRoom !== undefined &&
              floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, vaultRoom));
            const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius).alertedIds;
            const wasGuardedBefore =
              baseVault !== undefined &&
              (baseFloor.encounters.some(
                (e) =>
                  !e.resolved &&
                  vaultRoom !== undefined &&
                  pointInRoom(e.pos, vaultRoom),
              ) ||
                baseVaultAlertedIds.size > 0);
            if (!hasInRoom && alerted.length === 0 && wasGuardedBefore) {
              vaultGuardViolations.push(`${tag}: vault unguarded after Step 9.5/9.6 relocation`);
            }
          }
        }
      }
    }

    expect(totalAltarRooms).toBeGreaterThan(500);
    expect(totalEliteRooms).toBeGreaterThan(280);
    expect(totalVaults).toBeGreaterThan(800);
    expect(totalEvictedEncounters).toBeGreaterThan(0);
    expect(vaultGuardRelocations).toBeGreaterThan(0);
    expect(twoResidentRoomEvictions).toBeGreaterThan(0);
    expect(safetyViolations).toEqual([]);
    expect(vaultGuardViolations).toEqual([]);
    expect(
      {
        altarViolationCount: altarViolations.length,
        eliteViolationCount: eliteViolations.length,
        altarSamples: altarViolations.slice(0, 12),
        eliteSamples: eliteViolations.slice(0, 12),
      },
    ).toEqual({
      altarViolationCount: 0,
      eliteViolationCount: 0,
      altarSamples: [],
      eliteSamples: [],
    });
  }, 30_000);
});

describe('Audit d42f9ad1 Defects #1-#3 [P1]: Vault guard preservation, atomic unplacedCount eviction, and relocation spacing/chokepoint invariants', () => {
  const manhattanDist = (a: Point, b: Point): number =>
    Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

  const isVaultGuarded = (floor: DungeonFloor): boolean => {
    const vault = floor.vaults?.[0];
    if (vault === undefined) return false;
    const vaultRoom = floor.rooms.find(
      (r) => r.kind === 'vault' || pointInRoom(vault.pos, r),
    );
    const hasInRoom =
      vaultRoom !== undefined &&
      floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, vaultRoom));
    if (hasInRoom) return true;
    return alertEncountersNear(floor, vault.pos, vault.alertRadius).alertedIds.length > 0;
  };

  const getSoleVaultGuardNormalRoomIds = (floor: DungeonFloor): ReadonlySet<number> => {
    const soleRoomIds = new Set<number>();
    const vault = floor.vaults?.[0];
    if (vault === undefined) return soleRoomIds;
    const vaultRoom = floor.rooms.find(
      (r) => r.kind === 'vault' || pointInRoom(vault.pos, r),
    );
    if (
      vaultRoom !== undefined &&
      floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, vaultRoom))
    ) {
      return soleRoomIds;
    }
    const alertedIds = new Set(
      alertEncountersNear(floor, vault.pos, vault.alertRadius).alertedIds,
    );
    if (alertedIds.size === 0) return soleRoomIds;

    const guardRoomIds = new Set<number>();
    let hasCorridorGuard = false;
    for (const enc of floor.encounters) {
      if (enc.resolved || enc.tier === 'boss' || !alertedIds.has(enc.id)) {
        continue;
      }
      const encRoom = floor.rooms.find((r) => pointInRoom(enc.pos, r));
      if (encRoom === undefined) {
        hasCorridorGuard = true;
        break;
      }
      guardRoomIds.add(encRoom.id);
    }
    if (!hasCorridorGuard && guardRoomIds.size === 1) {
      for (const rid of guardRoomIds) {
        const room = floor.rooms.find((r) => r.id === rid);
        if (
          room !== undefined &&
          room.kind === 'normal' &&
          !floor.shrines.some((s) => pointInRoom(s.pos, room)) &&
          !(floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, room)) &&
          !(floor.vaults ?? []).some((v) => pointInRoom(v.pos, room))
        ) {
          soleRoomIds.add(rid);
        }
      }
    }
    return soleRoomIds;
  };

  it('Defect #1: never turns a guarded Vault into an unguarded freebie across focused tight 5-6 room (18x14/20x14/22x16) and profiled (24x18/26x18/28x22) sweeps when Step 9.5 Altar / Step 9.6 Elite Trial run', () => {
    const freebieViolations: string[] = [];
    const integrityViolations: string[] = [];
    let guardedBaseVaults = 0;
    let totalAltarPlaced = 0;
    let totalElitePlaced = 0;
    let soleVaultGuardCandidatesSeen = 0;
    let soleVaultGuardReroutedOrSkipped = 0;
    let soleVaultGuardEvictedSafely = 0;

    const layouts = [
      { label: '18x14-5r-f3b-vr10', width: 18, height: 14, targetRooms: 5, useFloorProfile: false, floorIndex: 3, isBossFloor: true, includeSanctuary: false, visionRadius: 10, maxSeed: 120 },
      { label: '20x14-5r-f3b-vr10', width: 20, height: 14, targetRooms: 5, useFloorProfile: false, floorIndex: 3, isBossFloor: true, includeSanctuary: false, visionRadius: 10, maxSeed: 120 },
      { label: '20x14-6r-f3b-vr10', width: 20, height: 14, targetRooms: 6, useFloorProfile: false, floorIndex: 3, isBossFloor: true, includeSanctuary: true, visionRadius: 10, maxSeed: 120 },
      { label: '22x16-5r-f3b-s0', width: 22, height: 16, targetRooms: 5, useFloorProfile: false, floorIndex: 3, isBossFloor: true, includeSanctuary: false, visionRadius: 6, maxSeed: 150 },
      { label: '22x16-6r-f3b-s1', width: 22, height: 16, targetRooms: 6, useFloorProfile: false, floorIndex: 3, isBossFloor: true, includeSanctuary: true, visionRadius: 6, maxSeed: 200 },
      { label: '22x16-6r-f3b-s0', width: 22, height: 16, targetRooms: 6, useFloorProfile: false, floorIndex: 3, isBossFloor: true, includeSanctuary: false, visionRadius: 6, maxSeed: 150 },
      { label: '24x18-prof-f1', width: 24, height: 18, targetRooms: undefined, useFloorProfile: true, floorIndex: 1, isBossFloor: undefined, includeSanctuary: true, visionRadius: undefined, maxSeed: 150 },
      { label: '26x18-prof-f1', width: 26, height: 18, targetRooms: undefined, useFloorProfile: true, floorIndex: 1, isBossFloor: undefined, includeSanctuary: true, visionRadius: undefined, maxSeed: 150 },
      { label: '28x22-prof-f1', width: 28, height: 22, targetRooms: undefined, useFloorProfile: true, floorIndex: 1, isBossFloor: undefined, includeSanctuary: true, visionRadius: undefined, maxSeed: 150 },
      { label: '28x22-prof-f3', width: 28, height: 22, targetRooms: undefined, useFloorProfile: true, floorIndex: 3, isBossFloor: undefined, includeSanctuary: true, visionRadius: undefined, maxSeed: 150 },
    ] as const;

    for (const layout of layouts) {
      for (let seed = 1; seed <= layout.maxSeed; seed++) {
        const baseCfg = {
          width: layout.width,
          height: layout.height,
          useFloorProfile: layout.useFloorProfile,
          floorIndex: layout.floorIndex,
          includeSanctuary: layout.includeSanctuary,
          includeVault: true,
          ...(layout.targetRooms !== undefined ? { targetRooms: layout.targetRooms } : {}),
          ...(layout.isBossFloor !== undefined ? { isBossFloor: layout.isBossFloor } : {}),
          ...(layout.visionRadius !== undefined ? { visionRadius: layout.visionRadius } : {}),
        } as const;
        const rngBase = createTestRng(seed);
        const rngAltar = createTestRng(seed);
        const rngElite = createTestRng(seed);
        const rngBoth = createTestRng(seed);

        const baseFloor = generateDungeonFloor(rngBase, baseCfg);
        const altarOnly = generateDungeonFloor(rngAltar, { ...baseCfg, includeAltar: true });
        const eliteOnly = generateDungeonFloor(rngElite, { ...baseCfg, includeEliteTrial: true });
        const bothFloor = generateDungeonFloor(rngBoth, {
          ...baseCfg,
          includeAltar: true,
          includeEliteTrial: true,
        });

        const baseWasGuarded = isVaultGuarded(baseFloor);
        if (baseWasGuarded) {
          guardedBaseVaults++;
        }

        const soleGuardRoomIds = getSoleVaultGuardNormalRoomIds(baseFloor);
        if (soleGuardRoomIds.size > 0) {
          soleVaultGuardCandidatesSeen++;
        }

        const expectedNext = rngBase.nextInt(0, 1_000_000);
        if (
          rngAltar.nextInt(0, 1_000_000) !== expectedNext ||
          rngElite.nextInt(0, 1_000_000) !== expectedNext ||
          rngBoth.nextInt(0, 1_000_000) !== expectedNext
        ) {
          integrityViolations.push(`${layout.label} seed=${seed}: RNG drift`);
        }

        totalAltarPlaced += bothFloor.altars?.length ?? 0;
        totalElitePlaced += bothFloor.eliteTrials?.length ?? 0;

        for (const [variant, floor] of [
          ['altarOnly', altarOnly],
          ['eliteOnly', eliteOnly],
          ['altar+elite', bothFloor],
        ] as const) {
          const val = validateDungeonFloor(floor);
          if (!val.ok) {
            integrityViolations.push(
              `${layout.label} seed=${seed} [${variant}]: invalid floor ${val.errors.join('|')}`,
            );
          }
          const specialRooms = floor.rooms.filter(
            (r) => r.kind === 'altar' || r.kind === 'elite',
          );
          if (soleGuardRoomIds.size > 0) {
            if (specialRooms.some((r) => soleGuardRoomIds.has(r.id))) {
              soleVaultGuardEvictedSafely++;
            } else {
              soleVaultGuardReroutedOrSkipped++;
            }
          }
          if (!hasEncounterEvictionParity(baseFloor, floor, specialRooms)) {
            integrityViolations.push(
              `${layout.label} seed=${seed} [${variant}]: eviction parity violation`,
            );
          }
          if (baseWasGuarded && !isVaultGuarded(floor)) {
            freebieViolations.push(
              `${layout.label} seed=${seed} [${variant}]: guarded Vault turned into freebie`,
            );
          }
        }
      }
    }

    expect(guardedBaseVaults).toBeGreaterThan(100);
    expect(soleVaultGuardCandidatesSeen).toBeGreaterThan(0);
    expect(soleVaultGuardReroutedOrSkipped).toBeGreaterThan(0);
    expect(soleVaultGuardEvictedSafely).toBeGreaterThan(0);
    expect(totalAltarPlaced + totalElitePlaced).toBeGreaterThan(0);
    expect({
      freebieCount: freebieViolations.length,
      integrityCount: integrityViolations.length,
      freebieSamples: freebieViolations.slice(0, 8),
      integritySamples: integrityViolations.slice(0, 8),
    }).toEqual({
      freebieCount: 0,
      integrityCount: 0,
      freebieSamples: [],
      integritySamples: [],
    });
  }, 15_000);

  it('Defect #2: never leaves a stranded wild encounter inside any Altar or Elite room on tight high-vision 18x14 targetRooms=5 F3 boss visionRadius=10 seeds 1..200', () => {
    const strandedViolations: string[] = [];
    const integrityViolations: string[] = [];
    let checkedFloors = 0;
    let placedSpecialCount = 0;
    let evictedResidentCount = 0;
    let gracefulSkipWithResidentRoom = 0;

    for (const withSanctuaryVault of [false, true] as const) {
      for (let seed = 1; seed <= 200; seed++) {
        const baseCfg = {
          width: 18,
          height: 14,
          targetRooms: 5,
          useFloorProfile: false,
          floorIndex: 3,
          isBossFloor: true,
          visionRadius: 10,
          includeSanctuary: withSanctuaryVault,
          includeVault: withSanctuaryVault,
        } as const;
        const rngBase = createTestRng(seed);
        const rngAltar = createTestRng(seed);
        const rngElite = createTestRng(seed);
        const rngBoth = createTestRng(seed);

        const baseFloor = generateDungeonFloor(rngBase, baseCfg);
        const altarOnly = generateDungeonFloor(rngAltar, { ...baseCfg, includeAltar: true });
        const eliteOnly = generateDungeonFloor(rngElite, { ...baseCfg, includeEliteTrial: true });
        const bothFloor = generateDungeonFloor(rngBoth, {
          ...baseCfg,
          includeAltar: true,
          includeEliteTrial: true,
        });
        checkedFloors++;

        const baseResidentNormalRooms = baseFloor.rooms.filter(
          (r) =>
            r.kind === 'normal' &&
            !baseFloor.shrines.some((s) => pointInRoom(s.pos, r)) &&
            !(baseFloor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)) &&
            !(baseFloor.vaults ?? []).some((v) => pointInRoom(v.pos, r)) &&
            baseFloor.encounters.some(
              (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, r),
            ),
        );
        if (
          baseResidentNormalRooms.length > 0 &&
          (altarOnly.altars?.length ?? 0) === 0
        ) {
          gracefulSkipWithResidentRoom++;
        }

        const expectedNext = rngBase.nextInt(0, 1_000_000);
        if (
          rngAltar.nextInt(0, 1_000_000) !== expectedNext ||
          rngElite.nextInt(0, 1_000_000) !== expectedNext ||
          rngBoth.nextInt(0, 1_000_000) !== expectedNext
        ) {
          integrityViolations.push(`sv=${String(withSanctuaryVault)} seed=${seed}: RNG drift`);
        }

        for (const [variant, floor] of [
          ['altarOnly', altarOnly],
          ['eliteOnly', eliteOnly],
          ['altar+elite', bothFloor],
        ] as const) {
          const val = validateDungeonFloor(floor);
          if (!val.ok) {
            integrityViolations.push(
              `sv=${String(withSanctuaryVault)} seed=${seed} [${variant}]: invalid floor ${val.errors.join('|')}`,
            );
          }
          const altarRooms = floor.rooms.filter((r) => r.kind === 'altar');
          const eliteRooms = floor.rooms.filter((r) => r.kind === 'elite');
          if (
            altarRooms.length !== (floor.altars?.length ?? 0) ||
            eliteRooms.length !== (floor.eliteTrials?.length ?? 0)
          ) {
            integrityViolations.push(
              `sv=${String(withSanctuaryVault)} seed=${seed} [${variant}]: room/node count mismatch`,
            );
          }
          const specialRooms = [...altarRooms, ...eliteRooms];
          placedSpecialCount += specialRooms.length;
          if (specialRooms.length === 0) {
            const roomKindsChanged =
              floor.rooms.length !== baseFloor.rooms.length ||
              floor.rooms.some((r, idx) => r.kind !== baseFloor.rooms[idx]?.kind);
            if (roomKindsChanged) {
              integrityViolations.push(
                `sv=${String(withSanctuaryVault)} seed=${seed} [${variant}]: partial room kind mutation on graceful skip`,
              );
            }
          }
          for (let ei = 0; ei < floor.encounters.length; ei++) {
            const enc = floor.encounters[ei];
            const baseEnc = baseFloor.encounters[ei];
            if (
              enc !== undefined &&
              baseEnc !== undefined &&
              (enc.pos.x !== baseEnc.pos.x || enc.pos.y !== baseEnc.pos.y)
            ) {
              evictedResidentCount++;
            }
          }
          for (const room of specialRooms) {
            const residents = floor.encounters.filter(
              (e) => !e.resolved && pointInRoom(e.pos, room),
            );
            if (residents.length > 0) {
              strandedViolations.push(
                `sv=${String(withSanctuaryVault)} seed=${seed} [${variant}]: ${room.kind} room #${room.id} has ${residents.length} stranded resident(s): ${residents.map((e) => e.id).join(',')}`,
              );
            }
          }
          if (!hasEncounterEvictionParity(baseFloor, floor, specialRooms)) {
            integrityViolations.push(
              `sv=${String(withSanctuaryVault)} seed=${seed} [${variant}]: partial/broken eviction parity`,
            );
          }
        }
      }
    }

    expect(checkedFloors).toBe(400);
    expect(placedSpecialCount).toBeGreaterThan(0);
    expect(evictedResidentCount).toBeGreaterThan(0);
    expect(gracefulSkipWithResidentRoom).toBeGreaterThan(0);
    expect({
      strandedCount: strandedViolations.length,
      integrityCount: integrityViolations.length,
      strandedSamples: strandedViolations.slice(0, 8),
      integritySamples: integrityViolations.slice(0, 8),
    }).toEqual({
      strandedCount: 0,
      integrityCount: 0,
      strandedSamples: [],
      integritySamples: [],
    });
  }, 15_000);

  it('Defect #3: enforces manhattan >= 2 from stairsPos & other encounters (0 stacked) and 0 single-doorway stairs/shrine bottlenecks for all relocated encounters across 24x18 (6 rooms) & 36x24 (8 rooms) F2 seeds 1..300', () => {
    const stairsSpacingViolations: string[] = [];
    const stackedViolations: string[] = [];
    const chokepointViolations: string[] = [];
    const integrityViolations: string[] = [];
    let totalRelocated = 0;
    let strictUnstackedRelocated = 0;
    let compactRelocated = 0;

    const configs = [
      { label: '24x18-6r-sv0', width: 24, height: 18, targetRooms: 6, floorIndex: 2, isBossFloor: false, sv: false, visionRadius: undefined, strictUnstacked: true },
      { label: '24x18-6r-sv1', width: 24, height: 18, targetRooms: 6, floorIndex: 2, isBossFloor: false, sv: true, visionRadius: undefined, strictUnstacked: true },
      { label: '36x24-8r-sv0', width: 36, height: 24, targetRooms: 8, floorIndex: 2, isBossFloor: false, sv: false, visionRadius: undefined, strictUnstacked: true },
      { label: '36x24-8r-sv1', width: 36, height: 24, targetRooms: 8, floorIndex: 2, isBossFloor: false, sv: true, visionRadius: undefined, strictUnstacked: true },
      { label: '18x14-5r-f2', width: 18, height: 14, targetRooms: 5, floorIndex: 2, isBossFloor: false, sv: true, visionRadius: undefined, strictUnstacked: true },
      { label: '18x14-5r-f3b', width: 18, height: 14, targetRooms: 5, floorIndex: 3, isBossFloor: true, sv: true, visionRadius: undefined, strictUnstacked: true },
      // High-vision compact stress layouts that reproduced RED stairsSpacingViolations (seed=192,201) & chokepointViolations (seed=8,80,83,112,143):
      { label: '20x14-5r-f2-vr10', width: 20, height: 14, targetRooms: 5, floorIndex: 2, isBossFloor: false, sv: false, visionRadius: 10, strictUnstacked: false },
      { label: '18x14-5r-f3b-sv0-vr10', width: 18, height: 14, targetRooms: 5, floorIndex: 3, isBossFloor: true, sv: false, visionRadius: 10, strictUnstacked: false },
    ] as const;

    for (const cfg of configs) {
      for (let seed = 1; seed <= 300; seed++) {
        const baseCfg = {
          width: cfg.width,
          height: cfg.height,
          targetRooms: cfg.targetRooms,
          useFloorProfile: false,
          floorIndex: cfg.floorIndex,
          isBossFloor: cfg.isBossFloor,
          includeSanctuary: cfg.sv,
          includeVault: cfg.sv,
          ...(cfg.visionRadius !== undefined ? { visionRadius: cfg.visionRadius } : {}),
        } as const;
        const rngBase = createTestRng(seed);
        const rngFull = createTestRng(seed);
        const baseFloor = generateDungeonFloor(rngBase, baseCfg);
        const floor = generateDungeonFloor(rngFull, {
          ...baseCfg,
          includeAltar: true,
          includeEliteTrial: true,
        });
        const tag = `${cfg.label} seed=${seed}`;

        if (rngFull.nextInt(0, 1_000_000) !== rngBase.nextInt(0, 1_000_000)) {
          integrityViolations.push(`${tag}: RNG drift`);
        }
        const val = validateDungeonFloor(floor);
        if (!val.ok) {
          integrityViolations.push(`${tag}: invalid floor ${val.errors.join('|')}`);
        }

        const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs');
        const stairsSingleDoor =
          stairsRoom !== undefined &&
          countRoomDoorways(floor.tiles, floor.width, floor.height, stairsRoom) <= 1;
        const singleDoorShrineRooms = floor.rooms.filter(
          (r) =>
            (r.kind === 'shrine' || floor.shrines.some((s) => pointInRoom(s.pos, r))) &&
            countRoomDoorways(floor.tiles, floor.width, floor.height, r) <= 1,
        );

        for (let ei = 0; ei < floor.encounters.length; ei++) {
          const enc = floor.encounters[ei];
          const baseEnc = baseFloor.encounters[ei];
          if (enc === undefined || baseEnc === undefined || enc.resolved) continue;
          const wasRelocated =
            enc.pos.x !== baseEnc.pos.x || enc.pos.y !== baseEnc.pos.y;
          if (!wasRelocated) continue;
          totalRelocated++;
          if (cfg.strictUnstacked) {
            strictUnstackedRelocated++;
          } else {
            compactRelocated++;
          }

          if (manhattanDist(enc.pos, floor.stairsPos) < 2) {
            stairsSpacingViolations.push(
              `${tag}: relocated ${enc.id} at (${enc.pos.x},${enc.pos.y}) within manhattan < 2 of stairsPos (${floor.stairsPos.x},${floor.stairsPos.y})`,
            );
          }

          if (cfg.strictUnstacked) {
            for (let oi = 0; oi < floor.encounters.length; oi++) {
              if (oi === ei) continue;
              const other = floor.encounters[oi];
              if (other === undefined || other.resolved) continue;
              if (manhattanDist(enc.pos, other.pos) < 2) {
                stackedViolations.push(
                  `${tag}: relocated ${enc.id} at (${enc.pos.x},${enc.pos.y}) stacked at manhattan=${manhattanDist(enc.pos, other.pos)} next to ${other.id} at (${other.pos.x},${other.pos.y})`,
                );
              }
            }
          }

          const idx = enc.pos.y * floor.width + enc.pos.x;
          if (floor.tiles[idx] === 'corridor') {
            if (
              stairsSingleDoor &&
              stairsRoom !== undefined &&
              isCardinallyAdjacentToRoom(enc.pos, stairsRoom)
            ) {
              chokepointViolations.push(
                `${tag}: relocated ${enc.id} camps single-doorway stairs room #${stairsRoom.id}`,
              );
            }
            for (const sr of singleDoorShrineRooms) {
              if (isCardinallyAdjacentToRoom(enc.pos, sr)) {
                chokepointViolations.push(
                  `${tag}: relocated ${enc.id} camps single-doorway shrine room #${sr.id}`,
                );
              }
            }
          }
        }
      }
    }

    expect(totalRelocated).toBeGreaterThan(20);
    expect(strictUnstackedRelocated).toBeGreaterThan(0);
    expect(compactRelocated).toBeGreaterThan(0);
    expect(integrityViolations).toEqual([]);
    expect({
      stairsSpacingViolations: stairsSpacingViolations.length,
      stackedViolations: stackedViolations.length,
      chokepointViolations: chokepointViolations.length,
      samples: [
        ...stairsSpacingViolations.slice(0, 5),
        ...stackedViolations.slice(0, 5),
        ...chokepointViolations.slice(0, 5),
      ],
    }).toEqual({
      stairsSpacingViolations: 0,
      stackedViolations: 0,
      chokepointViolations: 0,
      samples: [],
    });
  }, 30_000);
});
