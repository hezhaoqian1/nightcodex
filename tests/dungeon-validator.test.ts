import { describe, expect, it } from 'vitest';
import * as dungeonModule from '../src/sim/dungeon';
import {
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  findPath,
  generateDungeonFloor,
  markEncounterResolved,
  markSanctuaryUsed,
  markShrineClaimed,
  markTrapDisarmed,
  markTrapTriggered,
  markVaultOpened,
  movePlayer,
  renderDungeonAscii,
  validateDungeonBatch,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import { countRoomDoorways } from '../src/sim/dungeon/generator';
import type {
  Direction,
  DungeonFloor,
  DungeonRng,
  EncounterAiState,
  EncounterNode,
  EncounterTier,
  Point,
  Room,
  SanctuaryNode,
  ShrineNode,
  TileKind,
  TrapNode,
  VaultNode,
} from '../src/sim/dungeon';

/** Self-contained deterministic Mulberry32 PRNG for isolated validator tests. */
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
      deepFreeze(prop);
    }
  }
  return value;
}

function makeEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'wild_corrode_01',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
  };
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
 * Independent behavioral flankability oracle (does NOT mirror `countRoomDoorways`):
 * A room is truly flankable iff:
 * 1. Walkable tiles just outside its 1-tile perimeter (Ring2) form >= 2 distinct
 *    4-connected exit clusters reachable via Ring1; AND
 * 2. Blocking ANY single walkable tile on Ring1 never seals all exits from the
 *    room interior out to Ring2 (zero single-tile chokepoint cut vertices).
 */
function isRoomTrulyFlankable(floor: DungeonFloor, r: Room): boolean {
  const { width, height, tiles } = floor;
  const isW = (x: number, y: number): boolean =>
    x >= 0 && x < width && y >= 0 && y < height && tiles[y * width + x] !== 'wall';
  const x0 = r.x;
  const y0 = r.y;
  const x1 = r.x + r.width - 1;
  const y1 = r.y + r.height - 1;
  const inRoom = (x: number, y: number): boolean =>
    x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const inRoomOrRing1 = (x: number, y: number): boolean =>
    x >= x0 - 1 && x <= x1 + 1 && y >= y0 - 1 && y <= y1 + 1;
  const dirs: readonly Point[] = [
    { x: 0, y: -1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ];

  // Pick a walkable start tile inside the room first
  let startIdx = r.center.y * width + r.center.x;
  if (!isW(r.center.x, r.center.y)) {
    startIdx = -1;
    for (let y = y0; y <= y1 && startIdx === -1; y++) {
      for (let x = x0; x <= x1 && startIdx === -1; x++) {
        if (isW(x, y)) startIdx = y * width + x;
      }
    }
  }
  if (startIdx === -1) return false;

  // BFS strictly inside room + Ring1 from startIdx to collect ONLY Ring1 tiles
  // actually reachable from the room interior (excludes wall-separated outer corners)
  const reachableRing1: number[] = [];
  const initVis = new Uint8Array(width * height);
  const initQ = [startIdx];
  initVis[startIdx] = 1;
  let initHead = 0;
  while (initHead < initQ.length) {
    const cur = initQ[initHead++]!;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);
    if (!inRoom(cx, cy)) {
      reachableRing1.push(cur);
    }
    for (const d of dirs) {
      const nx = cx + d.x;
      const ny = cy + d.y;
      if (!isW(nx, ny) || !inRoomOrRing1(nx, ny)) continue;
      const nk = ny * width + nx;
      if (initVis[nk] === 1) continue;
      initVis[nk] = 1;
      initQ.push(nk);
    }
  }

  // Collect all Ring2 tiles reachable from the room through reachableRing1
  const ring2Set = new Set<number>();
  for (const r1Idx of reachableRing1) {
    const rx = r1Idx % width;
    const ry = Math.trunc(r1Idx / width);
    for (const d of dirs) {
      const nx = rx + d.x;
      const ny = ry + d.y;
      if (isW(nx, ny) && !inRoomOrRing1(nx, ny)) {
        ring2Set.add(ny * width + nx);
      }
    }
  }

  let clusters = 0;
  const seen = new Set<number>();
  for (const startKey of ring2Set) {
    if (seen.has(startKey)) continue;
    clusters++;
    const q = [startKey];
    seen.add(startKey);
    let head = 0;
    while (head < q.length) {
      const cur = q[head++]!;
      const cx = cur % width;
      const cy = Math.trunc(cur / width);
      for (const d of dirs) {
        const nx = cx + d.x;
        const ny = cy + d.y;
        const nk = ny * width + nx;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && ring2Set.has(nk) && !seen.has(nk)) {
          seen.add(nk);
          q.push(nk);
        }
      }
    }
  }
  if (clusters < 2) return false;

  // Blocking ANY single reachable Ring1 tile must still leave at least one path to Ring2
  for (const blockedIdx of reachableRing1) {
    const vis = new Uint8Array(width * height);
    const q = [startIdx];
    vis[startIdx] = 1;
    let head = 0;
    let reachedRing2 = false;
    while (head < q.length && !reachedRing2) {
      const cur = q[head++]!;
      const cx = cur % width;
      const cy = Math.trunc(cur / width);
      for (const d of dirs) {
        const nx = cx + d.x;
        const ny = cy + d.y;
        if (!isW(nx, ny)) continue;
        const nk = ny * width + nx;
        if (nk === blockedIdx || vis[nk] === 1) continue;
        if (ring2Set.has(nk)) {
          reachedRing2 = true;
          break;
        }
        if (inRoomOrRing1(nx, ny)) {
          vis[nk] = 1;
          q.push(nk);
        }
      }
    }
    if (!reachedRing2) return false;
  }
  return true;
}

function bfsDistancesFrom(floor: DungeonFloor, start: Point): Int32Array {
  const { width, height, tiles } = floor;
  const dist = new Int32Array(width * height);
  dist.fill(-1);
  const startIdx = start.y * width + start.x;
  if (tiles[startIdx] === undefined || tiles[startIdx] === 'wall') {
    return dist;
  }
  const q = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  dist[startIdx] = 0;
  q[tail++] = startIdx;
  const dx = [0, 1, 0, -1] as const;
  const dy = [-1, 0, 1, 0] as const;
  while (head < tail) {
    const cur = q[head++]!;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);
    const curDist = dist[cur]!;
    for (let d = 0; d < 4; d++) {
      const nx = cx + dx[d]!;
      const ny = cy + dy[d]!;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const ni = ny * width + nx;
      if (dist[ni] !== -1 || tiles[ni] === 'wall') continue;
      dist[ni] = curDist + 1;
      q[tail++] = ni;
    }
  }
  return dist;
}

function makeSyntheticFloor(
  rows: readonly string[],
  playerPos: Point,
  options?: {
    readonly visionRadius?: number;
    readonly rooms?: readonly Room[];
    readonly encounters?: readonly EncounterNode[];
    readonly shrines?: readonly ShrineNode[];
    readonly vaults?: readonly VaultNode[];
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
    floorIndex: 1,
    isBossFloor,
    stairsUnlocked,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    encounters: options?.encounters ?? [],
    shrines: options?.shrines ?? [],
    ...(options?.vaults !== undefined ? { vaults: options.vaults } : {}),
    visionRadius,
    visible,
    explored: visible.slice(),
  };
}

describe('1000-seed deterministic dungeon validation', () => {
  const SEEDS_1000: readonly number[] = Array.from(
    { length: 1000 },
    (_, i) => (i + 1) * 7919 + 17,
  );

  it('passes 1000/1000 default-mode floors across Floors 1..5 with >=95% detour loops', () => {
    const report = validateDungeonBatch(SEEDS_1000, (seed, index) =>
      generateDungeonFloor(createTestRng(seed), {
        floorIndex: (index % 5) + 1,
      }),
    );

    expect(report.totalSeeds).toBe(1000);
    expect(report.failedSeeds).toBe(0);
    expect(report.passedSeeds).toBe(1000);
    expect(report.firstFailures).toEqual([]);

    // 100% reachability & healthy structural distribution
    expect(report.stairsDistance.min).toBeGreaterThan(0);
    expect(report.roomCount.min).toBeGreaterThanOrEqual(5);
    expect(report.roomCount.max).toBeLessThanOrEqual(9);
    expect(report.roomKindTotals.spawn).toBe(1000);
    expect(report.roomKindTotals.stairs).toBe(1000);
    expect(report.roomKindTotals.shrine).toBeGreaterThanOrEqual(1000);
    expect(report.roomKindTotals.vault).toBe(0);
    expect(report.vaultCount).toEqual({ min: 0, max: 0, avg: 0 });
    expect(report.sanctuaryCount).toEqual({ min: 0, max: 0, avg: 0 });
    expect(report.encounterCount.min).toBeGreaterThanOrEqual(4);
    expect(report.encounterCount.max).toBeLessThanOrEqual(6);
    expect(report.shrineCount.min).toBeGreaterThanOrEqual(1);
    expect(report.shrineCount.max).toBeLessThanOrEqual(2);

    // Tactical flanking loops
    expect(report.detourLoopRatePct).toBeGreaterThanOrEqual(95);
  });

  it('passes 1000/1000 vault+sanctuary floors across Floors 1..5 with >=990 vaults, 0 overlap, and full determinism', () => {
    const generateVaultSanctuary = (seed: number, index: number): DungeonFloor =>
      generateDungeonFloor(createTestRng(seed), {
        floorIndex: (index % 5) + 1,
        includeSanctuary: true,
        includeVault: true,
      });

    const reportA = validateDungeonBatch(SEEDS_1000, generateVaultSanctuary);
    const reportB = validateDungeonBatch(SEEDS_1000, generateVaultSanctuary);

    // Strict batch determinism
    expect(reportA).toEqual(reportB);

    expect(reportA.totalSeeds).toBe(1000);
    expect(reportA.failedSeeds).toBe(0);
    expect(reportA.passedSeeds).toBe(1000);
    expect(reportA.firstFailures).toEqual([]);

    // Vault placement coverage & integrity
    expect(reportA.roomKindTotals.vault).toBeGreaterThanOrEqual(990);
    expect(reportA.vaultCount.avg).toBeGreaterThanOrEqual(0.99);
    expect(reportA.vaultCount.max).toBe(1);
    expect(reportA.stairsDistance.min).toBeGreaterThan(0);
    expect(reportA.detourLoopRatePct).toBeGreaterThanOrEqual(95);

    // Sanctuaries appear on Floors 2..5 (800 of 1000 floors)
    expect(reportA.sanctuaryCount.min).toBe(0);
    expect(reportA.sanctuaryCount.max).toBe(1);
    expect(reportA.sanctuaryCount.avg).toBe(0.8);
  });

  it('passes 1000/1000 vault+sanctuary floors with explicit 3F/5F boss floors and verifies flankable doorway & external guard rates', () => {
    const generateExplicitBoss = (seed: number, index: number): DungeonFloor => {
      const floorIndex = (index % 5) + 1;
      return generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        isBossFloor: floorIndex === 3 || floorIndex === 5,
        includeSanctuary: true,
        includeVault: true,
      });
    };

    const report = validateDungeonBatch(SEEDS_1000, generateExplicitBoss);
    expect(report.totalSeeds).toBe(1000);
    expect(report.failedSeeds).toBe(0);
    expect(report.passedSeeds).toBe(1000);
    expect(report.firstFailures).toEqual([]);
    expect(report.roomKindTotals.vault).toBeGreaterThanOrEqual(990);
    expect(report.detourLoopRatePct).toBeGreaterThanOrEqual(95);

    let bossFloorCount = 0;
    let totalVaults = 0;
    let flankableVaults = 0;
    let vaultsWithExternalGuard = 0;
    let vaultsWithSanctuaryOverlap = 0;
    let bossPullsFromVault = 0;
    let wallPullsFromVault = 0;
    let corridorSanctuaries = 0;

    for (let i = 0; i < SEEDS_1000.length; i++) {
      const floor = generateExplicitBoss(SEEDS_1000[i]!, i);
      const floorIndex = (i % 5) + 1;
      const expectedBoss = floorIndex === 3 || floorIndex === 5;
      expect(floor.isBossFloor).toBe(expectedBoss);
      if (expectedBoss) {
        bossFloorCount++;
        expect(floor.stairsUnlocked).toBe(false);
        expect(floor.encounters.some((e) => e.tier === 'boss')).toBe(true);
      }

      for (const s of floor.sanctuaries ?? []) {
        if (floor.tiles[s.pos.y * floor.width + s.pos.x] === 'corridor') {
          corridorSanctuaries++;
        }
      }

      const vault = floor.vaults?.[0];
      if (vault === undefined) continue;
      totalVaults++;

      const vaultRoom = floor.rooms.find((r) => r.kind === 'vault')!;
      if (isRoomTrulyFlankable(floor, vaultRoom)) {
        flankableVaults++;
      }
      if ((floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, vaultRoom))) {
        vaultsWithSanctuaryOverlap++;
      }

      const walkDist = bfsDistancesFrom(floor, vault.pos);
      const hasExternalGuard = floor.encounters.some((e) => {
        if (e.resolved || e.tier === 'boss' || pointInRoom(e.pos, vaultRoom)) {
          return false;
        }
        const mDist =
          Math.abs(e.pos.x - vault.pos.x) + Math.abs(e.pos.y - vault.pos.y);
        const wDist = walkDist[e.pos.y * floor.width + e.pos.x] ?? -1;
        return (
          mDist <= vault.alertRadius &&
          wDist >= 0 &&
          wDist <= vault.alertRadius + 4
        );
      });
      if (hasExternalGuard) {
        vaultsWithExternalGuard++;
      }

      // Opening the vault with default alertEncountersNear must NEVER pull a boss
      // or pull an encounter through solid walls beyond alertRadius + 4 walk steps.
      const alertRes = alertEncountersNear(floor, vault.pos, vault.alertRadius);
      for (const alertedId of alertRes.alertedIds) {
        const alerted = floor.encounters.find((e) => e.id === alertedId)!;
        if (alerted.tier === 'boss') {
          bossPullsFromVault++;
        }
        const wDist = walkDist[alerted.pos.y * floor.width + alerted.pos.x] ?? -1;
        if (wDist < 0 || wDist > vault.alertRadius + 4) {
          wallPullsFromVault++;
        }
      }
    }

    // Measured on SEEDS_1000 (3F & 5F boss): 400 boss floors, 1000/1000 vaults,
    // 989/1000 (98.9%) flankable (physical exits >= 2; 522 two-exit side rooms),
    // 451/1000 (45.1%) external guard (up from 215/1000 = 21.5% before fix),
    // 446/1000 both external guard & flankable, 0 boss pulls, 0 through-wall pulls.
    expect(bossFloorCount).toBe(400);
    expect(totalVaults).toBe(1000);
    expect(flankableVaults).toBeGreaterThanOrEqual(980);
    expect(vaultsWithExternalGuard).toBeGreaterThanOrEqual(420);
    expect(vaultsWithSanctuaryOverlap).toBe(0);
    expect(bossPullsFromVault).toBe(0);
    expect(wallPullsFromVault).toBe(0);
    expect(corridorSanctuaries).toBe(0);

    // Regression: wall-grazing L-corridors with 2+ independent outward exits (e.g.
    // Seed 190073 F4 Room #2) are recognized as truly flankable side branches (degree 2)
    // rather than misclassified as dead-ends behind a 3-doorway central hub.
    const grazedFloor = generateDungeonFloor(createTestRng(190073), {
      floorIndex: 4,
      isBossFloor: false,
      includeSanctuary: true,
      includeVault: true,
    });
    const grazedVaultRoom = grazedFloor.rooms.find((r) => r.kind === 'vault')!;
    expect(grazedVaultRoom.id).toBe(2);
    expect(isRoomTrulyFlankable(grazedFloor, grazedVaultRoom)).toBe(true);
    expect(
      countRoomDoorways(
        grazedFloor.tiles,
        grazedFloor.width,
        grazedFloor.height,
        grazedVaultRoom,
      ),
    ).toBe(2);
  });

  it('classifies synthetic single-tile chokepoints vs true multi-exit doorways accurately in countRoomDoorways', () => {
    const parseGrid = (rows: readonly string[]): { tiles: TileKind[]; width: number; height: number } => {
      const height = rows.length;
      const width = rows[0]!.length;
      const tiles: TileKind[] = [];
      for (const row of rows) {
        for (const ch of row) {
          tiles.push(ch === '#' ? 'wall' : ch === ',' ? 'corridor' : 'floor');
        }
      }
      return { tiles, width, height };
    };
    const roomBox = { x: 2, y: 4, width: 4, height: 3 }; // x: 2..5, y: 4..6
    const asRoom: Room = {
      id: 0,
      ...roomBox,
      center: { x: 3, y: 5 },
      kind: 'vault',
    };
    const wrapFloor = (g: { tiles: TileKind[]; width: number; height: number }): DungeonFloor => ({
      floorIndex: 1,
      isBossFloor: false,
      stairsUnlocked: true,
      width: g.width,
      height: g.height,
      tiles: g.tiles,
      rooms: [asRoom],
      playerPos: asRoom.center,
      stairsPos: asRoom.center,
      encounters: [],
      shrines: [],
      sanctuaries: [],
      vaults: [],
      explored: g.tiles.map(() => false),
      visible: g.tiles.map(() => false),
      visionRadius: 7,
    });

    // 1. 1-tile doorway that forks outside in Ring2 -> 1
    const g1 = parseGrid([
      '#########',
      '####,####',
      '###,,,###',
      '####,####',
      '##....###',
      '##....###',
      '##....###',
      '#########',
    ]);
    expect(countRoomDoorways(g1.tiles, g1.width, g1.height, roomBox)).toBe(1);
    expect(isRoomTrulyFlankable(wrapFloor(g1), asRoom)).toBe(false);

    // 2. 2-tile wide doorway entering a single corridor -> 1
    const g2 = parseGrid([
      '#########',
      '###,,####',
      '###,,####',
      '###,,####',
      '##....###',
      '##....###',
      '##....###',
      '#########',
    ]);
    expect(countRoomDoorways(g2.tiles, g2.width, g2.height, roomBox)).toBe(1);
    expect(isRoomTrulyFlankable(wrapFloor(g2), asRoom)).toBe(false);

    // 3. Counterexample A: grazing strip (4,3),(5,3) exiting ONLY via corner (6,3) -> (6,2) & (7,3) -> 1
    const g3 = parseGrid([
      '#########',
      '######,##',
      '######,##',
      '####,,,,#',
      '##....###',
      '##....###',
      '##....###',
      '#########',
    ]);
    expect(countRoomDoorways(g3.tiles, g3.width, g3.height, roomBox)).toBe(1);
    expect(isRoomTrulyFlankable(wrapFloor(g3), asRoom)).toBe(false);

    // 4. Counterexample B: grazing strip where (5,3) is a single cut-vertex for (5,2) and corner (6,3)->(7,3) -> 1
    const g4 = parseGrid([
      '#########',
      '#####,###',
      '#####,###',
      '####,,,,#',
      '##....###',
      '##....###',
      '##....###',
      '#########',
    ]);
    expect(countRoomDoorways(g4.tiles, g4.width, g4.height, roomBox)).toBe(1);
    expect(isRoomTrulyFlankable(wrapFloor(g4), asRoom)).toBe(false);

    // 5. True wall-grazing 2-exit L-corridor: (2,3)->(2,2) AND (5,3)->(5,2) (independent exits) -> 2
    const g5 = parseGrid([
      '#########',
      '##,##,###',
      '##,##,###',
      '##,,,,###',
      '##....###',
      '##....###',
      '##....###',
      '#########',
    ]);
    expect(countRoomDoorways(g5.tiles, g5.width, g5.height, roomBox)).toBe(2);
    expect(isRoomTrulyFlankable(wrapFloor(g5), asRoom)).toBe(true);

    // 6. Two separate independent doorways (north + south) -> 2
    const g6 = parseGrid([
      '#########',
      '###,#####',
      '###,#####',
      '###,#####',
      '##....###',
      '##....###',
      '##....###',
      '###,#####',
      '###,#####',
      '#########',
    ]);
    expect(countRoomDoorways(g6.tiles, g6.width, g6.height, roomBox)).toBe(2);
    expect(isRoomTrulyFlankable(wrapFloor(g6), asRoom)).toBe(true);

    // 7. Adversarial single-exit room grazed at an unreachable wall-separated outer corner -> 1 & NOT flankable
    const g7 = parseGrid([
      '#########',
      '###,,#,##',
      '###,,#,##',
      '###,,#,,#',
      '##....###',
      '##....###',
      '##....###',
      '#########',
    ]);
    expect(countRoomDoorways(g7.tiles, g7.width, g7.height, roomBox)).toBe(1);
    expect(isRoomTrulyFlankable(wrapFloor(g7), asRoom)).toBe(false);
  });

  it('keeps compact 18x14 and pathological constant-RNG floors valid with vault+sanctuary enabled', () => {
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };

    for (const rng of [zeroRng, maxRng]) {
      for (const floorIndex of [1, 2, 3]) {
        const floor = generateDungeonFloor(rng, {
          width: 18,
          height: 14,
          floorIndex,
          includeSanctuary: true,
          includeVault: true,
        });
        const res = validateDungeonFloor(floor);
        expect(res.ok).toBe(true);
        expect(res.errors).toEqual([]);
        expect(floor.vaults).toBeDefined();
      }
    }

    // Tight 5-room floors with both sanctuary & vault + vault-only mode (sanctuaries omitted):
    // verifies 100% sanctuary avoidance whenever any non-sanctuary normal room exists,
    // and clean zero-overlap degradation when all normal rooms hold sanctuaries.
    let degradedOverlapCount = 0;
    let avoidableOverlapCount = 0;
    for (let i = 0; i < 60; i++) {
      const seed = (i + 1) * 7919 + 17;
      const floorIndex = (i % 4) + 2; // Floors 2..5 always generate a sanctuary
      const tightFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        targetRooms: 5,
        includeSanctuary: true,
        includeVault: true,
      });
      expect(validateDungeonFloor(tightFloor).ok).toBe(true);
      expect(tightFloor.vaults?.length).toBe(1);

      const vaultRoom = tightFloor.rooms.find((r) => r.kind === 'vault')!;
      const vaultHasSanctuary = (tightFloor.sanctuaries ?? []).some((s) =>
        pointInRoom(s.pos, vaultRoom),
      );
      const otherNormalWithoutSanctuary = tightFloor.rooms.some(
        (r) =>
          r.kind === 'normal' &&
          !(tightFloor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)),
      );
      if (vaultHasSanctuary) {
        if (otherNormalWithoutSanctuary) {
          avoidableOverlapCount++;
        } else {
          degradedOverlapCount++;
        }
      }

      const vaultOnly = generateDungeonFloor(createTestRng(seed), {
        floorIndex: (i % 5) + 1,
        includeVault: true,
      });
      expect(validateDungeonFloor(vaultOnly).ok).toBe(true);
      expect(vaultOnly.vaults?.length).toBe(1);
      expect('sanctuaries' in vaultOnly).toBe(false);
    }
    expect(avoidableOverlapCount).toBe(0);
    expect(degradedOverlapCount).toBeGreaterThan(0);
  });
});

describe('backward-compatibility & zero RNG drift', () => {
  it('produces byte-identical JSON between default config and includeVault: false and omits vaults', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const floorIndex = (seed % 5) + 1;
      const defaultFloor = generateDungeonFloor(createTestRng(seed * 101), { floorIndex });
      const explicitFalseFloor = generateDungeonFloor(createTestRng(seed * 101), {
        floorIndex,
        includeVault: false,
      });

      expect(JSON.stringify(defaultFloor)).toBe(JSON.stringify(explicitFalseFloor));
      expect('vaults' in defaultFloor).toBe(false);
      expect(defaultFloor.vaults).toBeUndefined();
      expect(defaultFloor.rooms.some((r) => r.kind === 'vault')).toBe(false);
    }
  });

  it('consumes zero extra RNG when includeVault: true (preserves tiles, shrines, sanctuaries, boss/elite positions, and repositions at most 1 common patrol sentinel)', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const floorIndex = (seed % 5) + 1;
      const isBossFloor = floorIndex === 3 || floorIndex === 5;
      const rngBase = createTestRng(seed * 313);
      const rngVault = createTestRng(seed * 313);

      const withoutVault = generateDungeonFloor(rngBase, {
        floorIndex,
        isBossFloor,
        includeSanctuary: true,
      });
      const withVault = generateDungeonFloor(rngVault, {
        floorIndex,
        isBossFloor,
        includeSanctuary: true,
        includeVault: true,
      });

      // Exact RNG stream position preserved after generation
      expect(rngVault.nextInt(0, 1_000_000)).toBe(rngBase.nextInt(0, 1_000_000));

      // All non-vault map/entity/FOV state remains identical
      expect(withVault.tiles).toEqual(withoutVault.tiles);
      expect(withVault.playerPos).toEqual(withoutVault.playerPos);
      expect(withVault.stairsPos).toEqual(withoutVault.stairsPos);
      expect(withVault.shrines).toEqual(withoutVault.shrines);
      expect(withVault.sanctuaries).toEqual(withoutVault.sanctuaries);
      expect(withVault.visible).toEqual(withoutVault.visible);
      expect(withVault.explored).toEqual(withoutVault.explored);

      // Encounters: identical count, IDs, species, tiers, aggroRadius; bosses & elites never move;
      // at most 1 'common' encounter may be deterministically repositioned near the vault.
      expect(withVault.encounters.length).toBe(withoutVault.encounters.length);
      let movedCommonCount = 0;
      const vault = withVault.vaults?.[0];
      const vaultRoom = withVault.rooms.find((r) => r.kind === 'vault');
      for (let i = 0; i < withoutVault.encounters.length; i++) {
        const baseEnc = withoutVault.encounters[i]!;
        const vaultEnc = withVault.encounters[i]!;
        expect(vaultEnc.id).toBe(baseEnc.id);
        expect(vaultEnc.speciesId).toBe(baseEnc.speciesId);
        expect(vaultEnc.tier).toBe(baseEnc.tier);
        expect(vaultEnc.aiState).toBe(baseEnc.aiState);
        expect(vaultEnc.aggroRadius).toBe(baseEnc.aggroRadius);
        expect(vaultEnc.resolved).toBe(baseEnc.resolved);
        const moved =
          vaultEnc.pos.x !== baseEnc.pos.x || vaultEnc.pos.y !== baseEnc.pos.y;
        if (moved) {
          expect(vaultEnc.tier).toBe('common');
          movedCommonCount++;
          if (vault !== undefined && vaultRoom !== undefined) {
            expect(pointInRoom(vaultEnc.pos, vaultRoom)).toBe(false);
            const mDist =
              Math.abs(vaultEnc.pos.x - vault.pos.x) +
              Math.abs(vaultEnc.pos.y - vault.pos.y);
            expect(mDist).toBeLessThanOrEqual(vault.alertRadius);
          }
        }
      }
      expect(movedCommonCount).toBeLessThanOrEqual(1);
    }
  });
});

describe('validator negative invariant tests & detour loop detection', () => {
  it('catches disconnected stairs and unreachable rooms', () => {
    const valid = generateDungeonFloor(createTestRng(4242), { floorIndex: 1 });
    expect(validateDungeonFloor(valid).ok).toBe(true);

    // Wall off every cardinal neighbor of stairsPos
    const sealedTiles = valid.tiles.slice();
    const { x: sx, y: sy } = valid.stairsPos;
    for (const [dx, dy] of [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ] as const) {
      const nx = sx + dx;
      const ny = sy + dy;
      if (nx >= 0 && nx < valid.width && ny >= 0 && ny < valid.height) {
        sealedTiles[ny * valid.width + nx] = 'wall';
      }
    }

    const res = validateDungeonFloor({ ...valid, tiles: sealedTiles });
    expect(res.ok).toBe(false);
    expect(res.metrics.stairsDistance).toBe(-1);
    expect(res.errors.some((e) => e.includes('stairsPos') && e.includes('unreachable'))).toBe(true);
    expect(res.errors.some((e) => e.includes('center') && e.includes('unreachable'))).toBe(true);
  });

  it('catches breached outer wall border', () => {
    const valid = generateDungeonFloor(createTestRng(1001), { floorIndex: 1 });
    const breachedTiles = valid.tiles.slice();
    breachedTiles[0] = 'floor';

    const res = validateDungeonFloor({ ...valid, tiles: breachedTiles });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('Outer wall border breached'))).toBe(true);
  });

  it('catches overlapping entity coordinates (vault on shrine, encounter on stairs)', () => {
    const base = generateDungeonFloor(createTestRng(2026), {
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
    });
    expect(validateDungeonFloor(base).ok).toBe(true);

    const shrine0 = base.shrines[0]!;
    const vault0 = base.vaults![0]!;
    const vaultOnShrine: DungeonFloor = {
      ...base,
      vaults: [{ ...vault0, pos: { ...shrine0.pos } }],
    };
    const resVaultShrine = validateDungeonFloor(vaultOnShrine);
    expect(resVaultShrine.ok).toBe(false);
    expect(
      resVaultShrine.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('vault') && e.includes('shrine'),
      ),
    ).toBe(true);

    const enc0 = base.encounters[0]!;
    const encOnStairs: DungeonFloor = {
      ...base,
      encounters: [{ ...enc0, pos: { ...base.stairsPos } }, ...base.encounters.slice(1)],
    };
    const resEncStairs = validateDungeonFloor(encOnStairs);
    expect(resEncStairs.ok).toBe(false);
    expect(
      resEncStairs.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('encounter') && e.includes('stairs'),
      ),
    ).toBe(true);

    // Vault colliding with sanctuary
    const sanc0 = base.sanctuaries![0]!;
    const vaultOnSanctuary: DungeonFloor = {
      ...base,
      vaults: [{ ...vault0, pos: { ...sanc0.pos } }],
    };
    const resVaultSanc = validateDungeonFloor(vaultOnSanctuary);
    expect(resVaultSanc.ok).toBe(false);
    expect(
      resVaultSanc.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('vault') && e.includes('sanctuary'),
      ),
    ).toBe(true);
  });

  it('catches invalid dimensions, array mismatches, empty/duplicate rooms, and duplicate entity IDs', () => {
    const base = generateDungeonFloor(createTestRng(7171), {
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
    });

    const badDims = validateDungeonFloor({
      ...base,
      width: 0,
      tiles: [],
      visible: [true],
      explored: [],
    });
    expect(badDims.ok).toBe(false);
    expect(badDims.errors.some((e) => e.includes('Invalid floor width'))).toBe(true);
    expect(badDims.errors.some((e) => e.includes('visible.length'))).toBe(true);

    const emptyRooms = validateDungeonFloor({ ...base, rooms: [] });
    expect(emptyRooms.ok).toBe(false);
    expect(emptyRooms.errors.some((e) => e.includes('zero rooms'))).toBe(true);

    const room0 = base.rooms[0]!;
    const room1 = base.rooms[1]!;
    const dupRoomId = validateDungeonFloor({
      ...base,
      rooms: [room0, { ...room1, id: room0.id }, ...base.rooms.slice(2)],
    });
    expect(dupRoomId.ok).toBe(false);
    expect(dupRoomId.errors.some((e) => e.includes('Duplicate room id'))).toBe(true);

    const borderRoom = validateDungeonFloor({
      ...base,
      rooms: [{ ...room0, x: 0 }, ...base.rooms.slice(1)],
    });
    expect(borderRoom.ok).toBe(false);
    expect(borderRoom.errors.some((e) => e.includes('violate outer wall border'))).toBe(true);

    const shrine0 = base.shrines[0]!;
    const dupShrine = validateDungeonFloor({
      ...base,
      shrines: [shrine0, { ...shrine0 }],
    });
    expect(dupShrine.ok).toBe(false);
    expect(dupShrine.errors.some((e) => e.includes('Duplicate shrine id'))).toBe(true);

    const vault0 = base.vaults![0]!;
    const dupVault = validateDungeonFloor({
      ...base,
      vaults: [vault0, { ...vault0 }],
    });
    expect(dupVault.ok).toBe(false);
    expect(dupVault.errors.some((e) => e.includes('Duplicate vault id'))).toBe(true);

    // Vault room present when vaults array is omitted
    const { vaults: _dropped, ...withoutVaultsField } = base;
    const missingVaultNode = validateDungeonFloor(withoutVaultsField);
    expect(missingVaultNode.ok).toBe(false);
    expect(missingVaultNode.errors.some((e) => e.includes('no corresponding VaultNode'))).toBe(true);
  });

  it('catches boss floor contract violations and accepts boss floor once boss is resolved', () => {
    const bossFloor = generateDungeonFloor(createTestRng(3030), { floorIndex: 3 });
    expect(validateDungeonFloor(bossFloor).ok).toBe(true);

    // Resolving the boss unlocks stairs and remains valid
    const boss = bossFloor.encounters.find((e) => e.tier === 'boss')!;
    const defeatedBossFloor = markEncounterResolved(bossFloor, boss.id);
    expect(defeatedBossFloor.stairsUnlocked).toBe(true);
    expect(validateDungeonFloor(defeatedBossFloor).ok).toBe(true);

    // 1. Boss floor with stairsUnlocked: true while boss is unresolved
    const unlockedEarly = validateDungeonFloor({ ...bossFloor, stairsUnlocked: true });
    expect(unlockedEarly.ok).toBe(false);
    expect(unlockedEarly.errors.some((e) => e.includes('stairsUnlocked'))).toBe(true);

    // 2. Boss floor missing any boss encounter
    const withoutBoss = validateDungeonFloor({
      ...bossFloor,
      encounters: bossFloor.encounters.filter((e) => e.tier !== 'boss'),
      stairsUnlocked: true,
    });
    expect(withoutBoss.ok).toBe(false);
    expect(withoutBoss.errors.some((e) => e.includes('missing a tier="boss"'))).toBe(true);

    // 3. Non-boss floor containing a boss encounter or locked stairs
    const normalFloor = generateDungeonFloor(createTestRng(3031), { floorIndex: 1 });
    const enc0 = normalFloor.encounters[0]!;
    const rogueBoss = validateDungeonFloor({
      ...normalFloor,
      encounters: [{ ...enc0, tier: 'boss' }, ...normalFloor.encounters.slice(1)],
      stairsUnlocked: false,
    });
    expect(rogueBoss.ok).toBe(false);
    expect(rogueBoss.errors.some((e) => e.includes('Non-boss floor contains'))).toBe(true);
    expect(rogueBoss.errors.some((e) => e.includes('Non-boss floor must have stairsUnlocked'))).toBe(true);
  });

  it('catches FOV inconsistencies (visible without explored, playerPos not visible)', () => {
    const base = generateDungeonFloor(createTestRng(5050), { floorIndex: 1 });
    const playerIdx = base.playerPos.y * base.width + base.playerPos.x;

    const badExplored = base.explored.slice();
    badExplored[playerIdx] = false;
    const resExplored = validateDungeonFloor({ ...base, explored: badExplored });
    expect(resExplored.ok).toBe(false);
    expect(resExplored.errors.some((e) => e.includes('not marked explored'))).toBe(true);

    const badVisible = base.visible.slice();
    badVisible[playerIdx] = false;
    const resVisible = validateDungeonFloor({ ...base, visible: badVisible });
    expect(resVisible.ok).toBe(false);
    expect(resVisible.errors.some((e) => e.includes('playerPos') && e.includes('not marked visible'))).toBe(true);
  });

  it('catches vault integrity violations (vault in spawn room, vault room without VaultNode, vault on stairs, invalid alertRadius) and does not mutate frozen floors', () => {
    const base = deepFreeze(
      generateDungeonFloor(createTestRng(6060), {
        floorIndex: 1,
        includeVault: true,
      }),
    );
    expect(validateDungeonFloor(base).ok).toBe(true);

    const spawnRoom = base.rooms.find((r) => r.kind === 'spawn')!;
    const vault0 = base.vaults![0]!;

    // Pick a free tile inside spawnRoom (not playerPos)
    const spawnTile: Point =
      spawnRoom.x !== base.playerPos.x || spawnRoom.y !== base.playerPos.y
        ? { x: spawnRoom.x, y: spawnRoom.y }
        : { x: spawnRoom.x + 1, y: spawnRoom.y };

    const inSpawn = validateDungeonFloor({
      ...base,
      vaults: [{ ...vault0, pos: spawnTile }],
    });
    expect(inSpawn.ok).toBe(false);
    expect(inSpawn.errors.some((e) => e.includes('inside the spawn room'))).toBe(true);
    expect(inSpawn.errors.some((e) => e.includes('no corresponding VaultNode'))).toBe(true);

    const onStairs = validateDungeonFloor({
      ...base,
      vaults: [{ ...vault0, pos: { ...base.stairsPos } }],
    });
    expect(onStairs.ok).toBe(false);
    expect(onStairs.errors.some((e) => e.includes('stairs_down'))).toBe(true);

    // Negative and non-integer alertRadius
    const negAlert = validateDungeonFloor({
      ...base,
      vaults: [{ ...vault0, alertRadius: -1 }],
    });
    expect(negAlert.ok).toBe(false);
    expect(negAlert.errors.some((e) => e.includes('invalid alertRadius'))).toBe(true);

    const fracAlert = validateDungeonFloor({
      ...base,
      vaults: [{ ...vault0, alertRadius: 2.5 }],
    });
    expect(fracAlert.ok).toBe(false);
    expect(fracAlert.errors.some((e) => e.includes('invalid alertRadius'))).toBe(true);

    // Orphan VaultNode placed inside a normal room when no room has kind === 'vault'
    const noVaultRoomKinds = base.rooms.map((r) =>
      r.kind === 'vault' ? { ...r, kind: 'normal' as const } : r,
    );
    const orphanVault = validateDungeonFloor({
      ...base,
      rooms: noVaultRoomKinds,
    });
    expect(orphanVault.ok).toBe(false);
    expect(orphanVault.errors.some((e) => e.includes('not placed inside any vault room'))).toBe(true);
  });

  it('catches overlapping rooms, non-integer coordinates, and invalid tile kinds blocking BFS', () => {
    // 1. Overlapping distinct room rectangles
    const overlapFloor = makeSyntheticFloor(
      [
        '##########',
        '#........#',
        '#......>.#',
        '#........#',
        '##########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 5, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 4, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const overlapRes = validateDungeonFloor(overlapFloor);
    expect(overlapRes.ok).toBe(false);
    expect(overlapRes.errors.some((e) => e.includes('overlaps room'))).toBe(true);

    // 2. Non-integer / negative coordinates
    const base = generateDungeonFloor(createTestRng(8080), {
      floorIndex: 1,
      includeVault: true,
    });
    const vault0 = base.vaults![0]!;
    const badCoords = validateDungeonFloor({
      ...base,
      playerPos: { x: -1, y: 1 },
      stairsPos: { x: 1.5, y: 2 },
      vaults: [{ ...vault0, pos: { x: vault0.pos.x + 0.5, y: vault0.pos.y } }],
    });
    expect(badCoords.ok).toBe(false);
    expect(badCoords.errors.some((e) => e.includes('playerPos') && e.includes('out of bounds'))).toBe(true);
    expect(badCoords.errors.some((e) => e.includes('stairsPos') && e.includes('out of bounds'))).toBe(true);
    expect(badCoords.errors.some((e) => e.includes('no corresponding VaultNode'))).toBe(true);

    // 3. Invalid tile kind is not walkable and breaks BFS reachability
    const narrowBridge = makeSyntheticFloor(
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
      },
    );
    const corruptTiles = narrowBridge.tiles.slice();
    corruptTiles[2 * narrowBridge.width + 4] = 'lava' as TileKind;
    const corruptRes = validateDungeonFloor({ ...narrowBridge, tiles: corruptTiles });
    expect(corruptRes.ok).toBe(false);
    expect(corruptRes.metrics.stairsDistance).toBe(-1);
    expect(corruptRes.errors.some((e) => e.includes('invalid tile kind'))).toBe(true);
    expect(corruptRes.errors.some((e) => e.includes('stairsPos') && e.includes('unreachable'))).toBe(true);
  });

  it('distinguishes acyclic tree floors and room pillars from genuine tactical detour loops', () => {
    // 1. Two rooms connected by a single corridor (pure tree) -> hasDetourLoop === false
    const treeFloor = makeSyntheticFloor(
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
      },
    );
    const treeRes = validateDungeonFloor(treeFloor);
    expect(treeRes.ok).toBe(true);
    expect(treeRes.metrics.hasDetourLoop).toBe(false);

    // 2. Single room with an interior pillar (1x1 or 2x2) -> hasDetourLoop === false
    const pillarFloor = makeSyntheticFloor(
      [
        '#########',
        '#.......#',
        '#...#...#',
        '#.....>.#',
        '#########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 7, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        ],
      },
    );
    const pillarRes = validateDungeonFloor(pillarFloor);
    expect(pillarRes.ok).toBe(true);
    expect(pillarRes.metrics.hasDetourLoop).toBe(false);

    const widePillarFloor = makeSyntheticFloor(
      [
        '##########',
        '#........#',
        '#...##...#',
        '#...##...#',
        '#......>.#',
        '##########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 8, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' },
        ],
      },
    );
    const widePillarRes = validateDungeonFloor(widePillarFloor);
    expect(widePillarRes.ok).toBe(true);
    expect(widePillarRes.metrics.hasDetourLoop).toBe(false);

    // 3. Two rooms connected by two distinct corridors (top & bottom loop) -> hasDetourLoop === true
    const loopFloor = makeSyntheticFloor(
      [
        '###########',
        '#...,.....#',
        '#...#...>.#',
        '#...,.....#',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const loopRes = validateDungeonFloor(loopFloor);
    expect(loopRes.ok).toBe(true);
    expect(loopRes.metrics.hasDetourLoop).toBe(true);

    // 4. Single corridor ring enclosing an interior wall block -> hasDetourLoop === true
    const corridorRingFloor = makeSyntheticFloor(
      [
        '#############',
        '#...#,,,#...#',
        '#...,,#,,.>.#',
        '#...#,,,#...#',
        '#############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const ringRes = validateDungeonFloor(corridorRingFloor);
    expect(ringRes.ok).toBe(true);
    expect(ringRes.metrics.hasDetourLoop).toBe(true);

    // 5. Adversarial pure tree with 1-tile dead-end alcove next to diagonal wall -> false
    const deadEndAlcoveFloor = makeSyntheticFloor(
      [
        '##########',
        '#....,.>.#',
        '#....#...#',
        '#....,####',
        '##########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 4, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 6, y: 1, width: 3, height: 2, center: { x: 7, y: 1 }, kind: 'stairs' },
        ],
      },
    );
    const alcoveRes = validateDungeonFloor(deadEndAlcoveFloor);
    expect(alcoveRes.ok).toBe(true);
    expect(alcoveRes.metrics.hasDetourLoop).toBe(false);

    // 6. Adversarial pure tree with room-edge wall diagonally touching outer wall -> false
    const edgePillarTree = makeSyntheticFloor(
      [
        '###########',
        '#......,.>#',
        '#.....#,..#',
        '#......#..#',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 6, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 8, y: 1, width: 2, height: 3, center: { x: 9, y: 1 }, kind: 'stairs' },
        ],
      },
    );
    const edgePillarRes = validateDungeonFloor(edgePillarTree);
    expect(edgePillarRes.ok).toBe(true);
    expect(edgePillarRes.metrics.hasDetourLoop).toBe(false);

    // 7. Player component is a pure tree while an unreachable island has a corridor ring ->
    // fails validation due to unreachable walkable pocket, AND detour loop metric stays false.
    const disconnectedLoopFloor = makeSyntheticFloor(
      [
        '###############',
        '#...#...##,,,##',
        '#...,>.###,#,##',
        '#...#...##,,,##',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const disconnectedRes = validateDungeonFloor(disconnectedLoopFloor);
    expect(disconnectedRes.ok).toBe(false);
    expect(
      disconnectedRes.errors.some((e) => e.includes('Unreachable walkable pocket')),
    ).toBe(true);
    expect(disconnectedRes.metrics.hasDetourLoop).toBe(false);

    // 8. Two touching rooms with partial wall divider (2 doorways) -> true; open shared edge -> false
    const dividedRoomsFloor = makeSyntheticFloor(
      [
        '#########',
        '#.......#',
        '#..#..>.#',
        '#.......#',
        '#########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 4, y: 1, width: 4, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const dividedRes = validateDungeonFloor(dividedRoomsFloor);
    expect(dividedRes.ok).toBe(true);
    expect(dividedRes.metrics.hasDetourLoop).toBe(true);

    const openTouchingRooms = makeSyntheticFloor(
      [
        '#########',
        '#.......#',
        '#.....>.#',
        '#.......#',
        '#########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 4, y: 1, width: 4, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const openTouchingRes = validateDungeonFloor(openTouchingRooms);
    expect(openTouchingRes.ok).toBe(true);
    expect(openTouchingRes.metrics.hasDetourLoop).toBe(false);
  });

  it('catches unreachable pockets, duplicate stairs_down tiles, out-of-room player/stairs, spawn encounters, invalid floor/encounter fields, and shrine mismatches', () => {
    const base = deepFreeze(
      generateDungeonFloor(createTestRng(9090), {
        floorIndex: 2,
        includeSanctuary: true,
        includeVault: true,
      }),
    );
    expect(validateDungeonFloor(base).ok).toBe(true);

    // 1. Single isolated unreachable walkable pocket inside solid walls
    const pocketFloor = makeSyntheticFloor(
      [
        '###########',
        '#...#...#.#',
        '#...,>.##.#',
        '#...#...###',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const pocketRes = validateDungeonFloor(deepFreeze(pocketFloor));
    expect(pocketRes.ok).toBe(false);
    expect(
      pocketRes.errors.some(
        (e) => e.includes('Unreachable walkable pocket') && e.includes('2 walkable tile(s)'),
      ),
    ).toBe(true);

    // 2. Duplicate stairs_down tile anywhere else on the floor, 0 stairs_down tiles,
    // and single stairs_down tile displaced away from stairsPos
    const dupStairsTiles = base.tiles.slice();
    const extraStairsIdx = dupStairsTiles.findIndex(
      (t, idx) => t === 'floor' && idx !== base.playerPos.y * base.width + base.playerPos.x,
    );
    expect(extraStairsIdx).toBeGreaterThan(0);
    dupStairsTiles[extraStairsIdx] = 'stairs_down';
    const dupStairsRes = validateDungeonFloor(
      deepFreeze({ ...base, tiles: dupStairsTiles }),
    );
    expect(dupStairsRes.ok).toBe(false);
    expect(
      dupStairsRes.errors.some(
        (e) => e.includes('Expected exactly 1 "stairs_down" tile') && e.includes('found 2'),
      ),
    ).toBe(true);

    const zeroStairsTiles = base.tiles.slice();
    zeroStairsTiles[base.stairsPos.y * base.width + base.stairsPos.x] = 'floor';
    const zeroStairsRes = validateDungeonFloor(
      deepFreeze({ ...base, tiles: zeroStairsTiles }),
    );
    expect(zeroStairsRes.ok).toBe(false);
    expect(
      zeroStairsRes.errors.some(
        (e) => e.includes('Expected exactly 1 "stairs_down" tile') && e.includes('found 0'),
      ),
    ).toBe(true);

    const movedStairsTiles = zeroStairsTiles.slice();
    movedStairsTiles[extraStairsIdx] = 'stairs_down';
    const movedStairsRes = validateDungeonFloor(
      deepFreeze({ ...base, tiles: movedStairsTiles }),
    );
    expect(movedStairsRes.ok).toBe(false);
    expect(
      movedStairsRes.errors.some(
        (e) => e.includes('stairsPos') && e.includes('expected "stairs_down"'),
      ),
    ).toBe(true);

    // 3. playerPos drifted outside spawnRoom (blocked by default, allowed via option)
    const twoRoomFloor = makeSyntheticFloor(
      [
        '###########',
        '#...#.....#',
        '#...,...>.#',
        '#...#.....#',
        '###########',
      ],
      { x: 4, y: 2 }, // corridor tile outside spawn room
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const playerOutsideDefault = validateDungeonFloor(deepFreeze(twoRoomFloor));
    expect(playerOutsideDefault.ok).toBe(false);
    expect(
      playerOutsideDefault.errors.some(
        (e) => e.includes('playerPos') && e.includes('outside spawn room'),
      ),
    ).toBe(true);
    const playerOutsideAllowed = validateDungeonFloor(deepFreeze(twoRoomFloor), {
      allowPlayerOutsideSpawn: true,
    });
    expect(playerOutsideAllowed.ok).toBe(true);

    // 3a. Single-room floor (rooms.length === 1) with an attached corridor where playerPos drifted to corridor
    const singleRoomFloor = makeSyntheticFloor(
      [
        '########',
        '#...####',
        '#..>,,##',
        '#...####',
        '########',
      ],
      { x: 4, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        ],
      },
    );
    const singleOutsideDefault = validateDungeonFloor(deepFreeze(singleRoomFloor));
    expect(singleOutsideDefault.ok).toBe(false);
    expect(
      singleOutsideDefault.errors.some(
        (e) => e.includes('playerPos') && e.includes('outside spawn room'),
      ),
    ).toBe(true);
    const singleOutsideAllowed = validateDungeonFloor(deepFreeze(singleRoomFloor), {
      allowPlayerOutsideSpawn: true,
    });
    expect(singleOutsideAllowed.ok).toBe(true);

    // 3b. stairsPos drifted outside stairsRoom (always invalid even with allowPlayerOutsideSpawn)
    const stairsOutsideFloor = makeSyntheticFloor(
      [
        '###########',
        '#...#.....#',
        '#...>.....#',
        '#...#.....#',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const stairsOutsideRes = validateDungeonFloor(deepFreeze(stairsOutsideFloor), {
      allowPlayerOutsideSpawn: true,
    });
    expect(stairsOutsideRes.ok).toBe(false);
    expect(
      stairsOutsideRes.errors.some(
        (e) => e.includes('stairsPos') && e.includes('outside stairs room'),
      ),
    ).toBe(true);

    // 4. Unresolved encounter inside spawnRoom (blocked by default, allowed via option or when resolved)
    const spawnRoom = base.rooms.find((r) => r.kind === 'spawn')!;
    const freeSpawnTile: Point =
      spawnRoom.x !== base.playerPos.x || spawnRoom.y !== base.playerPos.y
        ? { x: spawnRoom.x, y: spawnRoom.y }
        : { x: spawnRoom.x + 1, y: spawnRoom.y };
    const encInSpawnFloor: DungeonFloor = deepFreeze({
      ...base,
      encounters: [
        ...base.encounters,
        makeEncounter({ id: 'enc_spawn_intruder', pos: freeSpawnTile, resolved: false }),
      ],
    });
    const encInSpawnDefault = validateDungeonFloor(encInSpawnFloor);
    expect(encInSpawnDefault.ok).toBe(false);
    expect(
      encInSpawnDefault.errors.some(
        (e) =>
          e.includes('Unresolved encounter "enc_spawn_intruder"') &&
          e.includes('cannot be placed inside the spawn room'),
      ),
    ).toBe(true);
    expect(
      validateDungeonFloor(encInSpawnFloor, { allowEncountersInSpawn: true }).ok,
    ).toBe(true);

    const resolvedInSpawnFloor: DungeonFloor = deepFreeze({
      ...base,
      encounters: [
        ...base.encounters,
        makeEncounter({ id: 'enc_spawn_resolved', pos: freeSpawnTile, resolved: true }),
      ],
    });
    expect(validateDungeonFloor(resolvedInSpawnFloor).ok).toBe(true);

    // 5. Invalid floorIndex, visionRadius, enc.tier (including prototype pollution), enc.aiState, enc.aggroRadius
    const enc0 = base.encounters[0]!;
    const badMetaRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        floorIndex: 0,
        visionRadius: 0,
        encounters: [
          {
            ...enc0,
            tier: 'toString' as unknown as EncounterTier,
            aiState: 'constructor' as unknown as EncounterAiState,
            aggroRadius: -1,
          },
          ...base.encounters.slice(1),
        ],
      }),
    );
    expect(badMetaRes.ok).toBe(false);
    expect(badMetaRes.errors.some((e) => e.includes('Invalid floorIndex'))).toBe(true);
    expect(badMetaRes.errors.some((e) => e.includes('Invalid visionRadius'))).toBe(true);
    expect(badMetaRes.errors.some((e) => e.includes('invalid tier'))).toBe(true);
    expect(badMetaRes.errors.some((e) => e.includes('invalid aiState'))).toBe(true);
    expect(badMetaRes.errors.some((e) => e.includes('invalid aggroRadius'))).toBe(true);

    // Fractional floorIndex / visionRadius / aggroRadius rejected; aggroRadius === 0 accepted
    const fracMetaRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        floorIndex: 1.5,
        visionRadius: 3.5,
        encounters: [
          { ...enc0, aggroRadius: 2.5 },
          ...base.encounters.slice(1),
        ],
      }),
    );
    expect(fracMetaRes.ok).toBe(false);
    expect(fracMetaRes.errors.some((e) => e.includes('Invalid floorIndex'))).toBe(true);
    expect(fracMetaRes.errors.some((e) => e.includes('Invalid visionRadius'))).toBe(true);
    expect(fracMetaRes.errors.some((e) => e.includes('invalid aggroRadius'))).toBe(true);

    // Prototype pollution via "__proto__" and non-finite numeric fields (NaN / Infinity)
    const protoMetaRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        floorIndex: Number.NaN,
        visionRadius: Number.POSITIVE_INFINITY,
        encounters: [
          {
            ...enc0,
            tier: '__proto__' as unknown as EncounterTier,
            aiState: '__proto__' as unknown as EncounterAiState,
            aggroRadius: Number.POSITIVE_INFINITY,
          },
          ...base.encounters.slice(1),
        ],
      }),
    );
    expect(protoMetaRes.ok).toBe(false);
    expect(protoMetaRes.errors.some((e) => e.includes('Invalid floorIndex'))).toBe(true);
    expect(protoMetaRes.errors.some((e) => e.includes('Invalid visionRadius'))).toBe(true);
    expect(protoMetaRes.errors.some((e) => e.includes('invalid tier'))).toBe(true);
    expect(protoMetaRes.errors.some((e) => e.includes('invalid aiState'))).toBe(true);
    expect(protoMetaRes.errors.some((e) => e.includes('invalid aggroRadius'))).toBe(true);

    expect(
      validateDungeonFloor(
        deepFreeze({
          ...base,
          encounters: [{ ...enc0, aggroRadius: 0 }, ...base.encounters.slice(1)],
        }),
      ).ok,
    ).toBe(true);

    // 6. Shrine room <-> ShrineNode bidirectional consistency
    const missingShrineNode = validateDungeonFloor(
      deepFreeze({ ...base, shrines: [] }),
    );
    expect(missingShrineNode.ok).toBe(false);
    expect(
      missingShrineNode.errors.some((e) => e.includes('no corresponding ShrineNode')),
    ).toBe(true);

    const orphanShrine = validateDungeonFloor(
      deepFreeze({
        ...base,
        rooms: base.rooms.map((r) =>
          r.kind === 'shrine' ? { ...r, kind: 'normal' as const } : r,
        ),
      }),
    );
    expect(orphanShrine.ok).toBe(false);
    expect(
      orphanShrine.errors.some((e) => e.includes('not placed inside any shrine room')),
    ).toBe(true);

    // Two shrine rooms where both ShrineNodes sit in room #1 (leaving room #2 empty)
    const twoShrineRoomsFloor = makeSyntheticFloor(
      [
        '###############',
        '#...#...#...>.#',
        '#...,...,...#.#',
        '#...#...#.....#',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'shrine' },
          { id: 2, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 1 }, kind: 'shrine' },
          { id: 3, x: 12, y: 1, width: 2, height: 3, center: { x: 12, y: 1 }, kind: 'stairs' },
        ],
        shrines: [
          { id: 'shrine_a', pos: { x: 6, y: 1 }, claimed: false },
          { id: 'shrine_b', pos: { x: 6, y: 3 }, claimed: false },
        ],
      },
    );
    const unbalancedShrineRes = validateDungeonFloor(deepFreeze(twoShrineRoomsFloor));
    expect(unbalancedShrineRes.ok).toBe(false);
    expect(
      unbalancedShrineRes.errors.some(
        (e) => e.includes('Shrine room #2') && e.includes('no corresponding ShrineNode'),
      ),
    ).toBe(true);

    // Single-room floor with an orphan ShrineNode inside the spawn room is rejected cleanly
    const singleRoomOrphanShrine = makeSyntheticFloor(
      ['#######', '#....>#', '#######'],
      { x: 1, y: 1 },
      { shrines: [{ id: 'shrine_orphan', pos: { x: 3, y: 1 }, claimed: false }] },
    );
    const singleOrphanRes = validateDungeonFloor(deepFreeze(singleRoomOrphanShrine));
    expect(singleOrphanRes.ok).toBe(false);
    expect(
      singleOrphanRes.errors.some((e) => e.includes('not placed inside any shrine room')),
    ).toBe(true);

    // Multi-room floor with duplicate spawn rooms / missing stairs room fails cleanly without crash
    const dupSpawnRoomsFloor = makeSyntheticFloor(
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
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 8, y: 2 }, kind: 'spawn' },
        ],
      },
    );
    const dupSpawnRes = validateDungeonFloor(deepFreeze(dupSpawnRoomsFloor));
    expect(dupSpawnRes.ok).toBe(false);
    expect(dupSpawnRes.errors.some((e) => e.includes('Expected exactly 1 spawn room'))).toBe(true);
    expect(dupSpawnRes.errors.some((e) => e.includes('Expected exactly 1 stairs room'))).toBe(true);
  });

  it('handles validateDungeonBatch edge cases (empty seed list and failure cap at 10)', () => {
    const emptyReport = validateDungeonBatch([], () =>
      generateDungeonFloor(createTestRng(1)),
    );
    expect(emptyReport.totalSeeds).toBe(0);
    expect(emptyReport.passedSeeds).toBe(0);
    expect(emptyReport.failedSeeds).toBe(0);
    expect(emptyReport.firstFailures).toEqual([]);
    expect(emptyReport.roomCount).toEqual({ min: 0, max: 0, avg: 0 });
    expect(emptyReport.stairsDistance).toEqual({ min: 0, max: 0, avg: 0 });
    expect(emptyReport.detourLoopRatePct).toBe(0);

    const fifteenSeeds = Array.from({ length: 15 }, (_, i) => i + 1);
    const failedReport = validateDungeonBatch(fifteenSeeds, (seed) => {
      const f = generateDungeonFloor(createTestRng(seed));
      const badTiles = f.tiles.slice();
      badTiles[0] = 'floor';
      return { ...f, tiles: badTiles };
    });
    expect(failedReport.totalSeeds).toBe(15);
    expect(failedReport.passedSeeds).toBe(0);
    expect(failedReport.failedSeeds).toBe(15);
    expect(failedReport.firstFailures.length).toBe(10);
    expect(failedReport.firstFailures[0]?.seed).toBe(1);
    expect(failedReport.firstFailures[9]?.seed).toBe(10);
  });
});

describe('vault gameplay interactions & ASCII rendering', () => {
  it('triggers outcome="vault" when stepping onto unopened vault and becomes "moved" once opened (immutable & idempotent)', () => {
    const base = makeSyntheticFloor(
      [
        '#######',
        '#....>#',
        '#######',
      ],
      { x: 1, y: 1 },
      {
        vaults: [{ id: 'vault_f1_0', pos: { x: 2, y: 1 }, opened: false, alertRadius: 9 }],
      },
    );
    const frozen = deepFreeze(base);

    const enterRes = movePlayer(frozen, 'right');
    expect(enterRes.moved).toBe(true);
    expect(enterRes.outcome).toBe('vault');
    expect(enterRes.vaultId).toBe('vault_f1_0');
    expect(enterRes.floor.playerPos).toEqual({ x: 2, y: 1 });
    expect(frozen.playerPos).toEqual({ x: 1, y: 1 });

    // markVaultOpened is pure & immutable
    const enteredFrozen = deepFreeze(enterRes.floor);
    const opened = markVaultOpened(enteredFrozen, 'vault_f1_0');
    expect(opened).not.toBe(enteredFrozen);
    expect(opened.vaults?.[0]?.opened).toBe(true);
    expect(enteredFrozen.vaults?.[0]?.opened).toBe(false);

    // Idempotent on already-opened vault and unknown ID / absent vaults
    const openedFrozen = deepFreeze(opened);
    expect(markVaultOpened(openedFrozen, 'vault_f1_0')).toBe(openedFrozen);
    expect(markVaultOpened(openedFrozen, 'vault_missing')).toBe(openedFrozen);

    const noVaultFloor = deepFreeze(
      makeSyntheticFloor(['#####', '#..>#', '#####'], { x: 1, y: 1 }),
    );
    expect(markVaultOpened(noVaultFloor, 'vault_f1_0')).toBe(noVaultFloor);

    // Stepping away and back onto an opened vault produces normal 'moved'
    const back = movePlayer(openedFrozen, 'left');
    expect(back.moved).toBe(true);
    expect(back.outcome).toBe('moved');

    const reenter = movePlayer(deepFreeze(back.floor), 'right');
    expect(reenter.moved).toBe(true);
    expect(reenter.outcome).toBe('moved');
    expect(reenter.vaultId).toBeUndefined();
  });

  it('alertEncountersNear wakes idle beasts within Manhattan radius, ignores far/resolved/chasing, and never mutates frozen input', () => {
    const origin: Point = { x: 2, y: 2 };
    const base = makeSyntheticFloor(
      [
        '############',
        '#..........#',
        '#....#.....#',
        '#..........#',
        '#.........>#',
        '############',
      ],
      { x: 1, y: 2 },
      {
        visionRadius: 3,
        encounters: [
          // Manhattan dist 0 -> alerts
          makeEncounter({ id: 'enc_at_origin', pos: { x: 2, y: 2 }, aiState: 'idle' }),
          // Manhattan dist 4 === radius (even behind wall at (5,2)!) -> alerts
          makeEncounter({ id: 'enc_boundary', pos: { x: 6, y: 2 }, aiState: 'idle' }),
          // Manhattan dist 5 > radius -> stays idle
          makeEncounter({ id: 'enc_too_far', pos: { x: 7, y: 2 }, aiState: 'idle' }),
          // Dist 2 but already chasing -> untouched, not reported in alertedIds
          makeEncounter({ id: 'enc_already_chasing', pos: { x: 4, y: 2 }, aiState: 'chasing' }),
          // Dist 1 but resolved -> untouched, not reported in alertedIds
          makeEncounter({ id: 'enc_resolved', pos: { x: 3, y: 2 }, aiState: 'idle', resolved: true }),
        ],
      },
    );
    const frozen = deepFreeze(base);

    const res = alertEncountersNear(frozen, origin, 4);
    expect(res.alertedIds).toEqual(['enc_at_origin', 'enc_boundary']);
    expect(res.floor).not.toBe(frozen);

    const byId = (f: DungeonFloor, id: string) => f.encounters.find((e) => e.id === id)!;
    expect(byId(res.floor, 'enc_at_origin').aiState).toBe('chasing');
    expect(byId(res.floor, 'enc_boundary').aiState).toBe('chasing');
    expect(byId(res.floor, 'enc_too_far').aiState).toBe('idle');
    expect(byId(res.floor, 'enc_already_chasing').aiState).toBe('chasing');
    expect(byId(res.floor, 'enc_resolved').aiState).toBe('idle');

    // Original frozen floor untouched
    expect(byId(frozen, 'enc_at_origin').aiState).toBe('idle');
    expect(byId(frozen, 'enc_boundary').aiState).toBe('idle');

    // Calling again is a no-op returning the same floor reference
    const second = alertEncountersNear(deepFreeze(res.floor), origin, 4);
    expect(second.alertedIds).toEqual([]);
    expect(second.floor).toBe(res.floor);

    // Negative / NaN radius or non-finite origin is a safe no-op
    expect(alertEncountersNear(frozen, origin, -1)).toEqual({ floor: frozen, alertedIds: [] });
    expect(alertEncountersNear(frozen, origin, Number.NaN)).toEqual({ floor: frozen, alertedIds: [] });
    expect(
      alertEncountersNear(frozen, { x: Number.POSITIVE_INFINITY, y: 0 }, Number.POSITIVE_INFINITY),
    ).toEqual({ floor: frozen, alertedIds: [] });

    // Boundary radii: radius = 0 wakes only origin tile; radius = Infinity wakes all unresolved idle beasts
    const radiusZero = alertEncountersNear(frozen, origin, 0);
    expect(radiusZero.alertedIds).toEqual(['enc_at_origin']);
    const radiusInf = alertEncountersNear(frozen, origin, Number.POSITIVE_INFINITY);
    expect(radiusInf.alertedIds).toEqual(['enc_at_origin', 'enc_boundary', 'enc_too_far']);

    // Alerted beast behind wall immediately chases along BFS path on advanceEncounters
    // (enc_at_origin is adjacent to playerPos, so resolve it first to observe enc_boundary's move).
    const advAdjacent = advanceEncounters(deepFreeze(res.floor));
    expect(advAdjacent.triggeredEncounterId).toBe('enc_at_origin');

    const afterOriginResolved = markEncounterResolved(res.floor, 'enc_at_origin');
    const advBehindWall = advanceEncounters(deepFreeze(afterOriginResolved));
    expect(advBehindWall.movedEncounters.some((m) => m.encounterId === 'enc_boundary')).toBe(true);
  });

  it('alertEncountersNear skips boss encounters by default, blocks through-wall pulls exceeding walk distance, and honors AlertEncountersOptions', () => {
    // Two parallel corridors separated by a long solid wall:
    // origin = (1, 1); boss at (2, 1) (dist 1);
    // behind wall at (1, 3): Manhattan dist = 2 <= 4, but walking around x=7 takes
    // (1,1)->(7,1)[6] -> (7,2)[7] -> (7,3)[8] -> (1,3)[14] steps (> 4 + 4 = 8)!
    // behind wall at (5, 3): Manhattan dist = 6 (with radius 6, maxWalk = 10):
    // walk (1,1)->(7,1)[6] -> (7,2)[7] -> (7,3)[8] -> (5,3)[10] steps (=== 6 + 4 = 10, exact boundary)!
    // sealed alcove at (9, 1): Manhattan dist = 8, completely unreachable behind solid wall.
    const floor = deepFreeze(
      makeSyntheticFloor(
        [
          '###########',
          '#.......#.#',
          '#######.#.#',
          '#.......#>#',
          '###########',
        ],
        { x: 1, y: 1 },
        {
          isBossFloor: true,
          stairsUnlocked: false,
          encounters: [
            makeEncounter({
              id: 'enc_boss',
              pos: { x: 2, y: 1 },
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 7,
            }),
            makeEncounter({
              id: 'enc_nearby_open',
              pos: { x: 4, y: 1 },
              tier: 'common',
              aiState: 'idle',
            }),
            makeEncounter({
              id: 'enc_wall_far_detour',
              pos: { x: 1, y: 3 },
              tier: 'common',
              aiState: 'idle',
            }),
            makeEncounter({
              id: 'enc_wall_boundary',
              pos: { x: 5, y: 3 },
              tier: 'elite',
              aiState: 'idle',
            }),
            makeEncounter({
              id: 'enc_sealed',
              pos: { x: 9, y: 1 },
              tier: 'common',
              aiState: 'idle',
            }),
          ],
        },
      ),
    );
    const origin: Point = { x: 1, y: 1 };

    // 1. Default radius=6 (maxWalkDistance = 10):
    // - enc_boss (dist 1): skipped because tier === 'boss'
    // - enc_nearby_open (manhattan 3, walk 3 <= 10): alerted
    // - enc_wall_far_detour (manhattan 2 <= 6, walk 14 > 10): NOT pulled through wall!
    // - enc_wall_boundary (manhattan 6 <= 6, walk 10 === 10): alerted at exact boundary!
    // - enc_sealed (manhattan 8 > 6, unreachable): not alerted
    const defaultRes = alertEncountersNear(floor, origin, 6);
    expect(defaultRes.alertedIds).toEqual(['enc_nearby_open', 'enc_wall_boundary']);
    expect(
      defaultRes.floor.encounters.find((e) => e.id === 'enc_boss')?.aiState,
    ).toBe('idle');
    expect(
      defaultRes.floor.encounters.find((e) => e.id === 'enc_wall_far_detour')?.aiState,
    ).toBe('idle');

    // 2. Explicit includeBoss: true pulls boss while still honoring BFS walk gating
    const withBoss = alertEncountersNear(floor, origin, 6, { includeBoss: true });
    expect(withBoss.alertedIds).toEqual([
      'enc_boss',
      'enc_nearby_open',
      'enc_wall_boundary',
    ]);

    // 3. Radius=9 (maxWalkDistance = 13): enc_wall_far_detour has walkDist 14 > 13 -> still blocked!
    // enc_sealed has manhattan 8 <= 9 but is unreachable (walkDist -1) -> blocked!
    const radiusNine = alertEncountersNear(floor, origin, 9);
    expect(radiusNine.alertedIds).toEqual(['enc_nearby_open', 'enc_wall_boundary']);

    // 4. Raising maxWalkDistance to 14 allows enc_wall_far_detour, still excludes unreachable enc_sealed & boss
    const walkFourteen = alertEncountersNear(floor, origin, 9, { maxWalkDistance: 14 });
    expect(walkFourteen.alertedIds).toEqual([
      'enc_nearby_open',
      'enc_wall_far_detour',
      'enc_wall_boundary',
    ]);

    // 5. Disabling BFS gating with maxWalkDistance: Infinity pulls across walls (including sealed), still skips boss unless opted in
    const noBfsGate = alertEncountersNear(floor, origin, 9, {
      maxWalkDistance: Number.POSITIVE_INFINITY,
    });
    expect(noBfsGate.alertedIds).toEqual([
      'enc_nearby_open',
      'enc_wall_far_detour',
      'enc_wall_boundary',
      'enc_sealed',
    ]);

    // 6. Invalid maxWalkDistance (-1, NaN, -Infinity) or wall origin is a safe no-op returning identical floor ref
    expect(alertEncountersNear(floor, origin, 9, { maxWalkDistance: -1 })).toEqual({
      floor,
      alertedIds: [],
    });
    expect(
      alertEncountersNear(floor, origin, 9, { maxWalkDistance: Number.NaN }),
    ).toEqual({
      floor,
      alertedIds: [],
    });
    expect(
      alertEncountersNear(floor, origin, 9, {
        maxWalkDistance: Number.NEGATIVE_INFINITY,
      }),
    ).toEqual({
      floor,
      alertedIds: [],
    });
    expect(alertEncountersNear(floor, { x: 0, y: 0 }, 9)).toEqual({
      floor,
      alertedIds: [],
    });
    expect(alertEncountersNear(floor, { x: 1.5, y: 1 }, 9)).toEqual({
      floor,
      alertedIds: [],
    });
    expect(
      alertEncountersNear(floor, origin, 9, { maxWalkDistance: 0 }).alertedIds,
    ).toEqual([]);

    // 7. radius: Infinity paired with finite maxWalkDistance still honors BFS walk cap
    const infRadiusFiniteWalk = alertEncountersNear(
      floor,
      origin,
      Number.POSITIVE_INFINITY,
      { maxWalkDistance: 3 },
    );
    expect(infRadiusFiniteWalk.alertedIds).toEqual(['enc_nearby_open']);

    // 8. maxWalkDistance: 0 alerts ONLY an idle non-boss encounter standing directly at origin
    const floorWithOriginEnc = deepFreeze({
      ...floor,
      encounters: [
        makeEncounter({ id: 'enc_at_origin', pos: { x: 1, y: 1 }, tier: 'common', aiState: 'idle' }),
        ...floor.encounters,
      ],
    });
    expect(
      alertEncountersNear(floorWithOriginEnc, origin, 9, { maxWalkDistance: 0 }).alertedIds,
    ).toEqual(['enc_at_origin']);

    // 9. Regression: encounters with NaN / Infinity coordinates are NEVER alerted even when BFS gating is disabled
    const badPosFloor = deepFreeze({
      ...floor,
      encounters: [
        makeEncounter({
          id: 'enc_nan',
          pos: { x: Number.NaN, y: 1 },
          tier: 'common',
          aiState: 'idle',
        }),
        makeEncounter({
          id: 'enc_inf',
          pos: { x: Number.POSITIVE_INFINITY, y: 1 },
          tier: 'common',
          aiState: 'idle',
        }),
      ],
    });
    const badPosNoBfs = alertEncountersNear(badPosFloor, origin, 9, {
      maxWalkDistance: Number.POSITIVE_INFINITY,
    });
    expect(badPosNoBfs.alertedIds).toEqual([]);
    expect(badPosNoBfs.floor).toBe(badPosFloor);
    const badPosInfRadius = alertEncountersNear(
      badPosFloor,
      origin,
      Number.POSITIVE_INFINITY,
    );
    expect(badPosInfRadius.alertedIds).toEqual([]);
    expect(badPosInfRadius.floor).toBe(badPosFloor);
  });

  it('renders "$" for unopened vault in visible and explored fog, and hides it in hidden fog or once opened', () => {
    const base = makeSyntheticFloor(
      [
        '############',
        '#.........>#',
        '############',
      ],
      { x: 1, y: 1 },
      {
        visionRadius: 2,
        vaults: [{ id: 'vault_f1_0', pos: { x: 5, y: 1 }, opened: false, alertRadius: 9 }],
      },
    );

    // Full mode always shows '$'
    expect(renderDungeonAscii(base, 'full')).toContain('$');

    // Fog mode when vault at (5,1) is beyond visionRadius 2 from (1,1) -> hidden in fog!
    const fogUnseen = renderDungeonAscii(base, 'fog');
    expect(fogUnseen).not.toContain('$');
    expect(fogUnseen.split('\n')[1]?.[5]).toBe(' ');

    // Move right twice to (3,1): vault at (5,1) is now visible -> '$' shown!
    let cur = base;
    cur = movePlayer(cur, 'right').floor;
    cur = movePlayer(cur, 'right').floor;
    expect(cur.playerPos).toEqual({ x: 3, y: 1 });
    expect(cur.visible[1 * cur.width + 5]).toBe(true);
    const fogVisible = renderDungeonAscii(cur, 'fog');
    expect(fogVisible.split('\n')[1]?.[5]).toBe('$');

    // Move left back to (1,1): vault at (5,1) is explored but no longer visible -> '$' remains in explored memory!
    cur = movePlayer(cur, 'left').floor;
    cur = movePlayer(cur, 'left').floor;
    expect(cur.visible[1 * cur.width + 5]).toBe(false);
    expect(cur.explored[1 * cur.width + 5]).toBe(true);
    const fogExplored = renderDungeonAscii(cur, 'fog');
    expect(fogExplored.split('\n')[1]?.[5]).toBe('$');

    // Once opened, '$' disappears in both explored fog (':') and full mode ('.')
    const opened = markVaultOpened(cur, 'vault_f1_0');
    expect(renderDungeonAscii(opened, 'fog').split('\n')[1]?.[5]).toBe(':');
    expect(renderDungeonAscii(opened, 'full').split('\n')[1]?.[5]).toBe('.');
    expect(renderDungeonAscii(opened, 'full')).not.toContain('$');
  });
});

describe('retrospective audit regression suite ([P2-7], [P1-4], [P2-6], [P0-1])', () => {
  const SEEDS_1000: readonly number[] = Array.from(
    { length: 1000 },
    (_, i) => (i + 1) * 7919 + 17,
  );

  it('[P2-7] countRoomDoorways rejects 0-exit Ring1 niches and 2-doorway-into-1-corridor bottlenecks', () => {
    const parseGrid = (rows: readonly string[]): { tiles: TileKind[]; width: number; height: number } => {
      const height = rows.length;
      const width = rows[0]!.length;
      const tiles: TileKind[] = [];
      for (const row of rows) {
        for (const ch of row) {
          tiles.push(ch === '#' ? 'wall' : ch === ',' ? 'corridor' : 'floor');
        }
      }
      return { tiles, width, height };
    };
    const roomBox = { x: 2, y: 4, width: 4, height: 3 }; // x: 2..5, y: 4..6
    const asRoom: Room = {
      id: 0,
      ...roomBox,
      center: { x: 3, y: 5 },
      kind: 'vault',
    };
    const wrapFloor = (g: { tiles: TileKind[]; width: number; height: number }): DungeonFloor => ({
      floorIndex: 1,
      isBossFloor: false,
      stairsUnlocked: true,
      width: g.width,
      height: g.height,
      tiles: g.tiles,
      rooms: [asRoom],
      playerPos: asRoom.center,
      stairsPos: asRoom.center,
      encounters: [],
      shrines: [],
      sanctuaries: [],
      vaults: [],
      explored: g.tiles.map(() => false),
      visible: g.tiles.map(() => false),
      visionRadius: 7,
    });

    // Counterexample 1a: 1-tile dead-end Ring1 niche on south + 1 real exit on north -> 1 & NOT flankable
    const gNiche1 = parseGrid([
      '#########',
      '###,#####',
      '###,#####',
      '###,#####',
      '##....###',
      '##....###',
      '##....###',
      '###,#####',
      '#########',
    ]);
    expect(isRoomTrulyFlankable(wrapFloor(gNiche1), asRoom)).toBe(false);
    expect(countRoomDoorways(gNiche1.tiles, gNiche1.width, gNiche1.height, roomBox)).toBe(1);

    // Counterexample 1b: 2-tile wide dead-end Ring1 niche on south + 1 real exit on north -> 1 & NOT flankable
    const gNiche2 = parseGrid([
      '#########',
      '###,#####',
      '###,#####',
      '###,#####',
      '##....###',
      '##....###',
      '##....###',
      '###,,####',
      '#########',
    ]);
    expect(isRoomTrulyFlankable(wrapFloor(gNiche2), asRoom)).toBe(false);
    expect(countRoomDoorways(gNiche2.tiles, gNiche2.width, gNiche2.height, roomBox)).toBe(1);

    // Counterexample 1c: isolated 1-tile Ring1 alcove with zero Ring2 exits -> 0
    const gOnlyNiche = parseGrid([
      '#########',
      '#########',
      '#########',
      '###,#####',
      '##....###',
      '##....###',
      '##....###',
      '#########',
    ]);
    expect(isRoomTrulyFlankable(wrapFloor(gOnlyNiche), asRoom)).toBe(false);
    expect(countRoomDoorways(gOnlyNiche.tiles, gOnlyNiche.width, gOnlyNiche.height, roomBox)).toBe(0);

    // Counterexample 2a: two Ring1 doorways (2,3) & (4,3) separated by room-edge wall (3,4)
    // feeding one shared 4-connected Ring2 corridor cluster {(2,2),(3,2),(4,2)} -> 1 & NOT flankable
    const gSharedRing2ViaEdgeWall = parseGrid([
      '#########',
      '###,#####',
      '##,,,####',
      '##,,,####',
      '##.#..###',
      '##....###',
      '##....###',
      '#########',
    ]);
    expect(isRoomTrulyFlankable(wrapFloor(gSharedRing2ViaEdgeWall), asRoom)).toBe(false);
    expect(
      countRoomDoorways(
        gSharedRing2ViaEdgeWall.tiles,
        gSharedRing2ViaEdgeWall.width,
        gSharedRing2ViaEdgeWall.height,
        roomBox,
      ),
    ).toBe(1);

    // Counterexample 2b: two Ring1 gaps (2,3) & (4,3) separated by Ring1 wall (3,3)
    // both feeding one shared 4-connected Ring2 corridor cluster {(2,2),(3,2),(4,2)} -> 1
    const gSharedRing2ViaWallPillar = parseGrid([
      '#########',
      '###,#####',
      '##,,,####',
      '##,#,####',
      '##....###',
      '##....###',
      '##....###',
      '#########',
    ]);
    expect(
      countRoomDoorways(
        gSharedRing2ViaWallPillar.tiles,
        gSharedRing2ViaWallPillar.width,
        gSharedRing2ViaWallPillar.height,
        roomBox,
      ),
    ).toBe(1);

    // Counterexample 3a/3b: multi-wall doorways (2 opposite & 4 cardinal) connected
    // by an open Ring2 loop with >= 2 Ring3 exits must NOT falsely collapse to 1
    const loopBox = { x: 3, y: 3, width: 4, height: 3 };
    const gLoop2 = parseGrid([
      '####,#####',
      '#,,,,,,,,#',
      '#,######,#',
      '#,#....#,#',
      '#,,....,,#',
      '#,#....#,#',
      '#,######,#',
      '#,,,,,,,,#',
      '####,#####',
    ]);
    expect(countRoomDoorways(gLoop2.tiles, gLoop2.width, gLoop2.height, loopBox)).toBe(2);

    const gLoop4 = parseGrid([
      '####,#####',
      '#,,,,,,,,#',
      '#,##,###,#',
      '#,#....#,#',
      ',,,....,,,',
      '#,#....#,#',
      '#,##,###,#',
      '#,,,,,,,,#',
      '####,#####',
    ]);
    expect(countRoomDoorways(gLoop4.tiles, gLoop4.width, gLoop4.height, loopBox)).toBe(4);

    // Counterexample 3c: open island room (full open Ring1 + Ring2 + Ring3) -> 4
    const gIsland12 = parseGrid([
      '############',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '############',
    ]);
    expect(
      countRoomDoorways(gIsland12.tiles, gIsland12.width, gIsland12.height, {
        x: 4,
        y: 4,
        width: 4,
        height: 4,
      }),
    ).toBe(4);

    // Real generated regressions (under Mulberry32 createTestRng):
    // - Seed 4593037 F5 Room 4 has separate North + East doorways connected via an open Ring2 loop -> 2
    const fLoopSeed = generateDungeonFloor(createTestRng(4593037), {
      floorIndex: 5,
      useFloorProfile: true,
      includeSanctuary: true,
      includeVault: true,
    });
    const loopRoom = fLoopSeed.rooms[4]!;
    expect(isRoomTrulyFlankable(fLoopSeed, loopRoom)).toBe(true);
    expect(
      countRoomDoorways(fLoopSeed.tiles, fLoopSeed.width, fLoopSeed.height, loopRoom),
    ).toBe(2);

    // - Seed 514752 F5 Room 3 funnels two east doors through a single Ring2 cut vertex -> 1
    const fBottleSeed = generateDungeonFloor(createTestRng(514752), {
      floorIndex: 5,
      useFloorProfile: true,
      includeSanctuary: true,
      includeVault: true,
    });
    const bottleRoom = fBottleSeed.rooms[3]!;
    expect(
      countRoomDoorways(fBottleSeed.tiles, fBottleSeed.width, fBottleSeed.height, bottleRoom),
    ).toBe(1);
  });

  it('[P1-4] eliminates guarded dead-end vault traps and achieves >=900/1000 external-guarded flankable vaults on 1000 seeds', () => {
    let totalVaults = 0;
    let flankableVaults = 0;
    let vaultsWithExternalGuard = 0;
    let flankableAndGuardedVaults = 0;
    let guardedDeadEndsWithFlankableAlt = 0;

    for (let i = 0; i < SEEDS_1000.length; i++) {
      const floorIndex = (i % 5) + 1;
      const floor = generateDungeonFloor(createTestRng(SEEDS_1000[i]!), {
        floorIndex,
        isBossFloor: floorIndex === 3 || floorIndex === 5,
        includeSanctuary: true,
        includeVault: true,
      });
      const res = validateDungeonFloor(floor);
      expect(res.ok).toBe(true);

      const vault = floor.vaults?.[0];
      if (vault === undefined) continue;
      totalVaults++;

      const vaultRoom = floor.rooms.find((r) => r.kind === 'vault')!;
      const isFlankable = isRoomTrulyFlankable(floor, vaultRoom);
      if (isFlankable) {
        flankableVaults++;
      }

      const walkDist = bfsDistancesFrom(floor, vault.pos);
      const hasExternalGuard = floor.encounters.some((e) => {
        if (e.resolved || e.tier === 'boss' || pointInRoom(e.pos, vaultRoom)) {
          return false;
        }
        const mDist =
          Math.abs(e.pos.x - vault.pos.x) + Math.abs(e.pos.y - vault.pos.y);
        const wDist = walkDist[e.pos.y * floor.width + e.pos.x] ?? -1;
        return (
          mDist <= vault.alertRadius &&
          wDist >= 0 &&
          wDist <= vault.alertRadius + 4
        );
      });
      if (hasExternalGuard) {
        vaultsWithExternalGuard++;
      }
      if (isFlankable && hasExternalGuard) {
        flankableAndGuardedVaults++;
      }

      if (!isFlankable && hasExternalGuard) {
        const hasFlankableAlternative = floor.rooms.some((r) => {
          if (r.kind !== 'normal') return false;
          const hasSanc = (floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r));
          return !hasSanc && isRoomTrulyFlankable(floor, r);
        });
        if (hasFlankableAlternative) {
          guardedDeadEndsWithFlankableAlt++;
        }
      }
    }

    expect(totalVaults).toBe(1000);
    expect(flankableVaults).toBeGreaterThanOrEqual(990);
    expect(guardedDeadEndsWithFlankableAlt).toBe(0);
    expect(vaultsWithExternalGuard).toBeGreaterThanOrEqual(900);
    expect(flankableAndGuardedVaults).toBeGreaterThanOrEqual(900);

    // Regression: relocated vault patrol sentinels must avoid Turn-1 spawn-doorway ambushes
    // across 200 seeds (both legacy & profile modes): strictly outside player initial FOV
    // and outside sentinel aggroRadius from playerPos on standard 44x28 maps.
    for (const useFloorProfile of [false, true]) {
      for (let i = 0; i < 200; i++) {
        const seed = SEEDS_1000[i]!;
        const floorIndex = (i % 5) + 1;
        const baseCfg = useFloorProfile
          ? { floorIndex, useFloorProfile: true, includeSanctuary: true }
          : {
              floorIndex,
              isBossFloor: floorIndex === 3 || floorIndex === 5,
              includeSanctuary: true,
            };
        const baseFloor = generateDungeonFloor(createTestRng(seed), {
          ...baseCfg,
          includeVault: false,
        });
        const vaultFloor = generateDungeonFloor(createTestRng(seed), {
          ...baseCfg,
          includeVault: true,
        });
        for (let j = 0; j < baseFloor.encounters.length; j++) {
          const before = baseFloor.encounters[j]!;
          const after = vaultFloor.encounters[j]!;
          if (before.pos.x !== after.pos.x || before.pos.y !== after.pos.y) {
            const dPlayer =
              Math.abs(after.pos.x - vaultFloor.playerPos.x) +
              Math.abs(after.pos.y - vaultFloor.playerPos.y);
            expect(dPlayer).toBeGreaterThan(after.aggroRadius);
            expect(
              vaultFloor.visible[after.pos.y * vaultFloor.width + after.pos.x],
            ).toBe(false);
          }
        }
      }
    }
  });

  it('[P2-6] validator catches empty/whitespace speciesId, unresolved boss outside stairsRoom, and sanctuary inside spawnRoom', () => {
    // 1. Empty / whitespace speciesId
    const base = generateDungeonFloor(createTestRng(12345), {
      floorIndex: 2,
      includeSanctuary: true,
    });
    expect(validateDungeonFloor(base).ok).toBe(true);
    const enc0 = base.encounters[0]!;

    const emptySpeciesRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        encounters: [{ ...enc0, speciesId: '' }, ...base.encounters.slice(1)],
      }),
    );
    expect(emptySpeciesRes.ok).toBe(false);
    expect(emptySpeciesRes.errors.some((e) => e.includes('speciesId'))).toBe(true);

    const wsSpeciesRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        encounters: [{ ...enc0, speciesId: '   \t  ' }, ...base.encounters.slice(1)],
      }),
    );
    expect(wsSpeciesRes.ok).toBe(false);
    expect(wsSpeciesRes.errors.some((e) => e.includes('speciesId'))).toBe(true);

    // 2. Unresolved boss moved outside stairsRoom on multi-room boss floor
    const bossFloor = generateDungeonFloor(createTestRng(3030), { floorIndex: 3 });
    expect(validateDungeonFloor(bossFloor).ok).toBe(true);
    const boss = bossFloor.encounters.find((e) => e.tier === 'boss')!;
    const stairsRoom = bossFloor.rooms.find((r) => r.kind === 'stairs')!;
    const spawnRoom = bossFloor.rooms.find((r) => r.kind === 'spawn')!;
    const otherRoom = bossFloor.rooms.find(
      (r) => r.id !== stairsRoom.id && r.id !== spawnRoom.id,
    )!;

    let remoteTile: Point | undefined;
    for (let y = otherRoom.y; y < otherRoom.y + otherRoom.height && remoteTile === undefined; y++) {
      for (let x = otherRoom.x; x < otherRoom.x + otherRoom.width && remoteTile === undefined; x++) {
        const idx = y * bossFloor.width + x;
        const isFree =
          bossFloor.tiles[idx] === 'floor' &&
          !bossFloor.encounters.some((e) => e.pos.x === x && e.pos.y === y) &&
          !bossFloor.shrines.some((s) => s.pos.x === x && s.pos.y === y);
        if (isFree) {
          remoteTile = { x, y };
        }
      }
    }
    expect(remoteTile).toBeDefined();

    const displacedBossFloor: DungeonFloor = deepFreeze({
      ...bossFloor,
      encounters: bossFloor.encounters.map((e) =>
        e.id === boss.id ? { ...e, pos: remoteTile! } : e,
      ),
    });
    const displacedBossRes = validateDungeonFloor(displacedBossFloor);
    expect(displacedBossRes.ok).toBe(false);
    expect(
      displacedBossRes.errors.some(
        (e) => e.includes('boss') && e.includes('stairs room'),
      ),
    ).toBe(true);

    // Allowed when explicitly opted out or when boss is resolved
    expect(
      validateDungeonFloor(displacedBossFloor, {
        allowBossOutsideStairs: true,
      }).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markEncounterResolved(displacedBossFloor, boss.id)).ok,
    ).toBe(true);

    // 3. Sanctuary inside spawnRoom on multi-room floor
    const baseSpawnRoom = base.rooms.find((r) => r.kind === 'spawn')!;
    const sanctuary0 = base.sanctuaries![0]!;
    const spawnSancTile: Point =
      baseSpawnRoom.x !== base.playerPos.x || baseSpawnRoom.y !== base.playerPos.y
        ? { x: baseSpawnRoom.x, y: baseSpawnRoom.y }
        : { x: baseSpawnRoom.x + 1, y: baseSpawnRoom.y };

    const sanctuaryInSpawnFloor: DungeonFloor = deepFreeze({
      ...base,
      sanctuaries: [{ ...sanctuary0, pos: spawnSancTile }],
    });
    const sancInSpawnRes = validateDungeonFloor(sanctuaryInSpawnFloor);
    expect(sancInSpawnRes.ok).toBe(false);
    expect(
      sancInSpawnRes.errors.some(
        (e) => e.includes('Sanctuary') && e.includes('spawn room'),
      ),
    ).toBe(true);
    expect(
      validateDungeonFloor(sanctuaryInSpawnFloor, {
        allowSanctuaryInSpawn: true,
      }).ok,
    ).toBe(true);
  });

  it('[P0-1] re-exports themes API from dungeon barrel and generates 1000/1000 valid five-floor structural profiles with 3F/5F boss halls', () => {
    // Barrel re-exports from ./themes
    expect(typeof dungeonModule.getFloorStructuralProfile).toBe('function');
    expect(typeof dungeonModule.computeFloorVisionRadius).toBe('function');
    expect(typeof dungeonModule.computeFloorAggroRadius).toBe('function');
    expect(typeof dungeonModule.createPatrolLanterns).toBe('function');
    expect(typeof dungeonModule.buildCorrodeTideMask).toBe('function');
    expect(dungeonModule.FLOOR_STRUCTURAL_PROFILES).toBeDefined();

    const perFloorAspectSum: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const perFloorCorridorEncSum: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const perFloorCount: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const perFloorLayouts: Record<number, Set<string>> = {
      1: new Set(),
      2: new Set(),
      3: new Set(),
      4: new Set(),
      5: new Set(),
    };

    let f3QualifiedBossHalls = 0;
    let f5QualifiedBossHalls = 0;

    for (let i = 0; i < SEEDS_1000.length; i++) {
      const floorIndex = (i % 5) + 1;
      const floor = generateDungeonFloor(createTestRng(SEEDS_1000[i]!), {
        floorIndex,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
      });

      const res = validateDungeonFloor(floor, {
        requireBossHall: true,
      });
      expect(res.ok).toBe(true);
      expect(res.errors).toEqual([]);

      const metrics = res.metrics;
      perFloorCount[floorIndex] = (perFloorCount[floorIndex] ?? 0) + 1;
      perFloorAspectSum[floorIndex] =
        (perFloorAspectSum[floorIndex] ?? 0) + metrics.meanRoomAspectRatio;
      perFloorCorridorEncSum[floorIndex] =
        (perFloorCorridorEncSum[floorIndex] ?? 0) + metrics.corridorEncounterCount;

      if ((perFloorCount[floorIndex] ?? 0) <= 50) {
        perFloorLayouts[floorIndex]?.add(renderDungeonAscii(floor, 'full'));
      }

      if (floorIndex === 2) {
        expect(floor.visionRadius).toBe(5);
      } else {
        expect(floor.visionRadius).toBe(7);
      }

      if (floorIndex === 3) {
        expect(floor.isBossFloor).toBe(true);
        if (
          metrics.stairsRoomWidth >= 9 &&
          metrics.stairsRoomHeight >= 7 &&
          metrics.stairsRoomPillarCount >= 4
        ) {
          f3QualifiedBossHalls++;
        }
      } else if (floorIndex === 5) {
        expect(floor.isBossFloor).toBe(true);
        if (
          metrics.stairsRoomWidth >= 10 &&
          metrics.stairsRoomHeight >= 7 &&
          metrics.stairsRoomPillarCount >= 4
        ) {
          f5QualifiedBossHalls++;
        }
        for (const enc of floor.encounters) {
          expect(enc.aggroRadius).toBe(enc.tier === 'boss' ? 8 : 7);
        }
      } else {
        expect(floor.isBossFloor).toBe(false);
        for (const enc of floor.encounters) {
          expect(enc.aggroRadius).toBe(6);
        }
        if (floorIndex === 4) {
          expect(metrics.corridorEncounterCount).toBeGreaterThanOrEqual(1);
        }
      }
    }

    const avgAspect1F = (perFloorAspectSum[1] ?? 0) / (perFloorCount[1] ?? 1);
    const avgAspect2F = (perFloorAspectSum[2] ?? 0) / (perFloorCount[2] ?? 1);
    const avgCorridor1F = (perFloorCorridorEncSum[1] ?? 0) / (perFloorCount[1] ?? 1);
    const avgCorridor4F = (perFloorCorridorEncSum[4] ?? 0) / (perFloorCount[4] ?? 1);

    expect(avgAspect2F).toBeGreaterThan(avgAspect1F + 0.15);
    expect(f3QualifiedBossHalls).toBe(200);
    expect(f5QualifiedBossHalls).toBe(200);
    expect(avgCorridor4F).toBeGreaterThan(avgCorridor1F + 0.5);

    for (const f of [1, 2, 3, 4, 5]) {
      expect(perFloorLayouts[f]?.size ?? 0).toBeGreaterThanOrEqual(45);
    }
  });

  it('[P0-1] supports compact 18x14 & constant-RNG floors under useFloorProfile, preserves default-mode byte parity, and catches requireBossHall violations', () => {
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };

    for (const rng of [zeroRng, maxRng]) {
      for (const floorIndex of [1, 2, 3, 4, 5]) {
        const compact = generateDungeonFloor(rng, {
          width: 18,
          height: 14,
          floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
        const res = validateDungeonFloor(compact, {
          requireBossHall: true,
        });
        expect(res.ok).toBe(true);
        expect(res.errors).toEqual([]);
      }
    }

    // Default vs explicit useFloorProfile: false byte-identical
    for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
      const a = generateDungeonFloor(createTestRng(777 * floorIndex), { floorIndex });
      const b = generateDungeonFloor(createTestRng(777 * floorIndex), {
        floorIndex,
        useFloorProfile: false,
      });
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }

    // requireBossHall negative checks on 3F & 5F
    const f3 = generateDungeonFloor(createTestRng(33033), {
      floorIndex: 3,
      useFloorProfile: true,
    });
    expect(validateDungeonFloor(f3, { requireBossHall: true }).ok).toBe(true);

    const f3Stairs = f3.rooms.find((r) => r.kind === 'stairs')!;
    // 1. Remove all interior pillars from 3F boss hall -> fails requireBossHall
    const noPillarTiles = f3.tiles.slice();
    let firstPillarIdx = -1;
    for (let y = f3Stairs.y + 1; y < f3Stairs.y + f3Stairs.height - 1; y++) {
      for (let x = f3Stairs.x + 1; x < f3Stairs.x + f3Stairs.width - 1; x++) {
        const idx = y * f3.width + x;
        if (noPillarTiles[idx] === 'wall') {
          if (firstPillarIdx === -1) firstPillarIdx = idx;
          noPillarTiles[idx] = 'floor';
        }
      }
    }
    expect(firstPillarIdx).toBeGreaterThan(-1);
    const noPillarRes = validateDungeonFloor(
      deepFreeze({ ...f3, tiles: noPillarTiles }),
      { requireBossHall: true },
    );
    expect(noPillarRes.ok).toBe(false);
    expect(noPillarRes.errors.some((e) => e.includes('pillar'))).toBe(true);

    // 2. Break symmetry by removing only 1 pillar -> fails requireBossHall
    const asymTiles = f3.tiles.slice();
    asymTiles[firstPillarIdx] = 'floor';
    const asymRes = validateDungeonFloor(
      deepFreeze({ ...f3, tiles: asymTiles }),
      { requireBossHall: true },
    );
    expect(asymRes.ok).toBe(false);
    expect(
      asymRes.errors.some((e) => e.includes('pillar') || e.includes('symmetric')),
    ).toBe(true);

    // 3. Undersized 5F boss hall (e.g. legacy 5F floor with small stairsRoom) -> fails requireBossHall
    const legacyF5 = generateDungeonFloor(createTestRng(55055), {
      floorIndex: 5,
      isBossFloor: true,
    });
    const legacyF5Res = validateDungeonFloor(legacyF5, {
      requireBossHall: true,
    });
    expect(legacyF5Res.ok).toBe(false);

    // 4. Adding an extra off-axis asymmetric 5th pillar to a valid 4-pillar boss hall -> fails symmetry check
    const extraAsymTiles = f3.tiles.slice();
    const extraPillarPos: Point = { x: f3Stairs.x + 1, y: f3Stairs.y + 2 };
    extraAsymTiles[extraPillarPos.y * f3.width + extraPillarPos.x] = 'wall';
    const extraAsymRes = validateDungeonFloor(
      deepFreeze({ ...f3, tiles: extraAsymTiles }),
      { requireBossHall: true },
    );
    expect(extraAsymRes.ok).toBe(false);
    expect(extraAsymRes.errors.some((e) => e.includes('symmetric'))).toBe(true);

    // 5. Explicit config overrides (visionRadius, isBossFloor, targetRooms) honored under useFloorProfile
    const overrideF2 = generateDungeonFloor(createTestRng(22022), {
      floorIndex: 2,
      useFloorProfile: true,
      visionRadius: 9,
      targetRooms: 6,
    });
    expect(overrideF2.visionRadius).toBe(9);
    expect(overrideF2.rooms.length).toBeLessThanOrEqual(6);
    expect(validateDungeonFloor(overrideF2).ok).toBe(true);

    const overrideF3NonBoss = generateDungeonFloor(createTestRng(33034), {
      floorIndex: 3,
      useFloorProfile: true,
      isBossFloor: false,
    });
    expect(overrideF3NonBoss.isBossFloor).toBe(false);
    expect(overrideF3NonBoss.stairsUnlocked).toBe(true);
    expect(overrideF3NonBoss.encounters.some((e) => e.tier === 'boss')).toBe(false);
    expect(validateDungeonFloor(overrideF3NonBoss, { requireBossHall: true }).ok).toBe(true);

    // 6. Tight boundary dimensions (19x14, 20x15, 22x16) preserve boss halls cleanly under requireBossHall
    for (const [w, h] of [
      [19, 14],
      [20, 15],
      [22, 16],
    ] as const) {
      for (const floorIndex of [3, 5]) {
        const tight = generateDungeonFloor(createTestRng(w * 997 + h * 31 + floorIndex), {
          width: w,
          height: h,
          floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
        const tightRes = validateDungeonFloor(tight, { requireBossHall: true });
        expect(tightRes.ok).toBe(true);
        expect(tightRes.errors).toEqual([]);
      }
    }

    // 7. validateDungeonBatch forwards requireBossHall cleanly
    const batchProfileReport = validateDungeonBatch(
      SEEDS_1000.slice(0, 100),
      (seed, idx) =>
        generateDungeonFloor(createTestRng(seed), {
          floorIndex: (idx % 5) + 1,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        }),
      { requireBossHall: true },
    );
    expect(batchProfileReport.passedSeeds).toBe(100);
    expect(batchProfileReport.failedSeeds).toBe(0);

    // 8. Generator sanitizes whitespace-only speciesPool / eliteSpeciesPool / bossSpeciesId
    for (const badSpeciesCfg of [
      { floorIndex: 3, useFloorProfile: true, bossSpeciesId: '   ' },
      { floorIndex: 2, useFloorProfile: true, speciesPool: ['   ', '\t'] },
      { floorIndex: 2, useFloorProfile: true, eliteSpeciesPool: ['  '] },
    ] as const) {
      const sanitizedFloor = generateDungeonFloor(createTestRng(424242), {
        ...badSpeciesCfg,
        includeSanctuary: true,
        includeVault: true,
      });
      const sanitizedRes = validateDungeonFloor(sanitizedFloor, {
        requireBossHall: true,
      });
      expect(sanitizedRes.ok).toBe(true);
      expect(sanitizedRes.errors).toEqual([]);
    }

    // 9. Extreme dimensions (120x80, 18x80, 120x14, 24x17) & out-of-range floorIndex + themes integration
    for (const [w, h] of [
      [120, 80],
      [18, 80],
      [120, 14],
      [24, 17],
    ] as const) {
      for (const floorIndex of [3, 5]) {
        const extreme = generateDungeonFloor(createTestRng(w * 31 + h * 17 + floorIndex), {
          width: w,
          height: h,
          floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
        expect(validateDungeonFloor(extreme, { requireBossHall: true }).ok).toBe(true);
      }
    }
    for (const fi of [0, -2, Number.NaN, 99]) {
      const f = generateDungeonFloor(createTestRng(9911), {
        floorIndex: fi,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
      });
      expect(validateDungeonFloor(f, { requireBossHall: true }).ok).toBe(true);
    }

    // 10. 3F patrol lanterns + 4F corrode tide & guaranteed corridor chokepoint preservation with vault enabled
    for (let i = 0; i < 20; i++) {
      const seed = SEEDS_1000[i]!;
      const f3Prof = generateDungeonFloor(createTestRng(seed), {
        floorIndex: 3,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
      });
      const lanterns = dungeonModule.createPatrolLanterns(f3Prof);
      expect(lanterns.length).toBeGreaterThanOrEqual(1);
      const litF3 = dungeonModule.applyPatrolLanternVisibility(
        f3Prof,
        dungeonModule.advancePatrolLanterns(lanterns, 2),
      );
      expect(validateDungeonFloor(litF3, { requireBossHall: true }).ok).toBe(true);

      const f4Prof = generateDungeonFloor(createTestRng(seed), {
        floorIndex: 4,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
      });
      const f4Val = validateDungeonFloor(f4Prof, { requireBossHall: true });
      expect(f4Val.ok).toBe(true);
      expect(f4Val.metrics.corridorEncounterCount).toBeGreaterThanOrEqual(1);
      const tideMask = dungeonModule.buildCorrodeTideMask(f4Prof);
      expect(tideMask.some(Boolean)).toBe(true);
      const surgeState = dungeonModule.evaluateCorrodeTide(f4Prof, 3, tideMask);
      expect(surgeState.phase).toBe('surge');
    }
  });
});

describe('post-fix quality audit regression suite (shrine guards, sanctuary/ambush safety, 4-cardinal boss halls)', () => {
  const SEEDS_1000: readonly number[] = Array.from(
    { length: 1000 },
    (_, i) => (i + 1) * 7919 + 17,
  );

  it('guarantees 0/1000 unguarded Relic Shrine rooms across all 5 floor profiles AND legacy mode (with vault, sanctuary, and traps)', () => {
    let profileShrineRoomsTotal = 0;
    let profileUnguardedShrines = 0;
    let profileExternalVaultGuards = 0;
    let legacyShrineRoomsTotal = 0;
    let legacyUnguardedShrines = 0;
    let legacyExternalVaultGuards = 0;

    const hasExternalVaultGuard = (floor: DungeonFloor): boolean => {
      const vault = floor.vaults?.[0];
      const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
      if (vault === undefined || vaultRoom === undefined) return false;
      const walkDist = bfsDistancesFrom(floor, vault.pos);
      return floor.encounters.some((e) => {
        if (e.resolved || e.tier === 'boss' || pointInRoom(e.pos, vaultRoom)) {
          return false;
        }
        const mDist =
          Math.abs(e.pos.x - vault.pos.x) + Math.abs(e.pos.y - vault.pos.y);
        const wDist = walkDist[e.pos.y * floor.width + e.pos.x] ?? -1;
        return (
          mDist <= vault.alertRadius &&
          wDist >= 0 &&
          wDist <= vault.alertRadius + 4
        );
      });
    };

    for (let i = 0; i < SEEDS_1000.length; i++) {
      const seed = SEEDS_1000[i]!;
      const floorIndex = (i % 5) + 1;

      const profileFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile: true,
        includeVault: true,
        includeSanctuary: true,
        includeTraps: true,
      });
      expect(validateDungeonFloor(profileFloor, { requireBossHall: true }).ok).toBe(true);
      if (hasExternalVaultGuard(profileFloor)) {
        profileExternalVaultGuards++;
      }

      for (const room of profileFloor.rooms) {
        if (room.kind !== 'shrine') continue;
        profileShrineRoomsTotal++;
        const hasGuard = profileFloor.encounters.some(
          (e) => !e.resolved && pointInRoom(e.pos, room),
        );
        if (!hasGuard) {
          profileUnguardedShrines++;
        }
      }

      const legacyFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        isBossFloor: floorIndex === 3 || floorIndex === 5,
        includeVault: true,
        includeSanctuary: true,
        includeTraps: true,
      });
      expect(validateDungeonFloor(legacyFloor).ok).toBe(true);
      if (hasExternalVaultGuard(legacyFloor)) {
        legacyExternalVaultGuards++;
      }

      for (const room of legacyFloor.rooms) {
        if (room.kind !== 'shrine') continue;
        legacyShrineRoomsTotal++;
        const hasGuard = legacyFloor.encounters.some(
          (e) => !e.resolved && pointInRoom(e.pos, room),
        );
        if (!hasGuard) {
          legacyUnguardedShrines++;
        }
      }
    }

    expect(profileShrineRoomsTotal).toBeGreaterThanOrEqual(1000);
    expect(profileUnguardedShrines).toBe(0);
    expect(profileExternalVaultGuards).toBeGreaterThanOrEqual(900);
    expect(legacyShrineRoomsTotal).toBeGreaterThanOrEqual(1000);
    expect(legacyUnguardedShrines).toBe(0);
    expect(legacyExternalVaultGuards).toBeGreaterThanOrEqual(900);
  });

  it('guarantees 0/1000 vault sentinel sanctuary violations and 0 Turn-1 spawn ambushes across standard and compact 18x14 maps', () => {
    let relocatedStandard = 0;
    let sanctuaryRoomViolations = 0;
    let sanctuaryProximityViolations = 0;
    let spawnAmbushViolations = 0;

    for (const useFloorProfile of [true, false]) {
      for (let i = 0; i < SEEDS_1000.length; i++) {
        const seed = SEEDS_1000[i]!;
        const floorIndex = (i % 5) + 1;
        const baseCfg = useFloorProfile
          ? { floorIndex, useFloorProfile: true, includeSanctuary: true }
          : {
              floorIndex,
              isBossFloor: floorIndex === 3 || floorIndex === 5,
              includeSanctuary: true,
            };

        const withoutVault = generateDungeonFloor(createTestRng(seed), {
          ...baseCfg,
          includeVault: false,
        });
        const withVault = generateDungeonFloor(createTestRng(seed), {
          ...baseCfg,
          includeVault: true,
        });

        const sanctuaries = withVault.sanctuaries ?? [];
        const sanctuaryRooms = withVault.rooms.filter((r) =>
          sanctuaries.some((s) => pointInRoom(s.pos, r)),
        );
        const spawnDist = bfsDistancesFrom(withVault, withVault.playerPos);

        for (let j = 0; j < withoutVault.encounters.length; j++) {
          const before = withoutVault.encounters[j]!;
          const after = withVault.encounters[j]!;
          if (before.pos.x === after.pos.x && before.pos.y === after.pos.y) {
            continue;
          }
          relocatedStandard++;

          if (sanctuaryRooms.some((r) => pointInRoom(after.pos, r))) {
            sanctuaryRoomViolations++;
          }
          if (
            sanctuaries.some(
              (s) =>
                Math.abs(after.pos.x - s.pos.x) + Math.abs(after.pos.y - s.pos.y) < 3,
            )
          ) {
            sanctuaryProximityViolations++;
          }
          const mPlayer =
            Math.abs(after.pos.x - withVault.playerPos.x) +
            Math.abs(after.pos.y - withVault.playerPos.y);
          const idx = after.pos.y * withVault.width + after.pos.x;
          if (
            withVault.visible[idx] === true ||
            mPlayer <= after.aggroRadius ||
            (spawnDist[idx] ?? -1) < 5
          ) {
            spawnAmbushViolations++;
          }
        }
      }
    }

    expect(relocatedStandard).toBeGreaterThan(0);
    expect(sanctuaryRoomViolations).toBe(0);
    expect(sanctuaryProximityViolations).toBe(0);
    expect(spawnAmbushViolations).toBe(0);

    // Compact 18x14 maps across 100 seeds + constant RNGs (both legacy & profile)
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };
    let compactSanctuaryViolations = 0;
    let compactAmbushViolations = 0;

    const checkCompact = (makeRng: () => DungeonRng, floorIndex: number, useFloorProfile: boolean): void => {
      const cfg = {
        width: 18,
        height: 14,
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
      };
      const baseFloor = generateDungeonFloor(makeRng(), { ...cfg, includeVault: false });
      const vaultFloor = generateDungeonFloor(makeRng(), { ...cfg, includeVault: true });
      expect(
        validateDungeonFloor(
          vaultFloor,
          useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
      ).toBe(true);

      const sanctuaries = vaultFloor.sanctuaries ?? [];
      const sanctuaryRooms = vaultFloor.rooms.filter((r) =>
        sanctuaries.some((s) => pointInRoom(s.pos, r)),
      );
      const spawnDist = bfsDistancesFrom(vaultFloor, vaultFloor.playerPos);

      for (let j = 0; j < baseFloor.encounters.length; j++) {
        const before = baseFloor.encounters[j]!;
        const after = vaultFloor.encounters[j]!;
        if (before.pos.x === after.pos.x && before.pos.y === after.pos.y) {
          continue;
        }
        if (
          sanctuaryRooms.some((r) => pointInRoom(after.pos, r)) ||
          sanctuaries.some(
            (s) =>
              Math.abs(after.pos.x - s.pos.x) + Math.abs(after.pos.y - s.pos.y) < 3,
          )
        ) {
          compactSanctuaryViolations++;
        }
        const mPlayer =
          Math.abs(after.pos.x - vaultFloor.playerPos.x) +
          Math.abs(after.pos.y - vaultFloor.playerPos.y);
        const idx = after.pos.y * vaultFloor.width + after.pos.x;
        if (
          vaultFloor.visible[idx] === true ||
          mPlayer <= after.aggroRadius ||
          (spawnDist[idx] ?? -1) < 5
        ) {
          compactAmbushViolations++;
        }
      }
    };

    for (const useFloorProfile of [false, true]) {
      for (let i = 0; i < 100; i++) {
        const seed = SEEDS_1000[i]!;
        checkCompact(() => createTestRng(seed), (i % 5) + 1, useFloorProfile);
      }
      for (const floorIndex of [1, 2, 3, 4, 5]) {
        checkCompact(() => zeroRng, floorIndex, useFloorProfile);
        checkCompact(() => maxRng, floorIndex, useFloorProfile);
      }
    }

    expect(compactSanctuaryViolations).toBe(0);
    expect(compactAmbushViolations).toBe(0);
  });

  it('spans all 4 cardinal boss hall anchors (north, south, east, west) on 3F and 5F across 200 seeds each while preserving 100% validity and compact/extreme safety', () => {
    type CardinalAnchor = 'west' | 'east' | 'north' | 'south';
    const classifyAnchor = (floor: DungeonFloor): CardinalAnchor => {
      const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs')!;
      const margins: readonly (readonly [CardinalAnchor, number])[] = [
        ['west', stairsRoom.x],
        ['east', floor.width - (stairsRoom.x + stairsRoom.width)],
        ['north', stairsRoom.y],
        ['south', floor.height - (stairsRoom.y + stairsRoom.height)],
      ];
      let bestSide: CardinalAnchor = 'west';
      let bestMargin = Number.MAX_SAFE_INTEGER;
      for (const [side, margin] of margins) {
        if (margin < bestMargin) {
          bestMargin = margin;
          bestSide = side;
        }
      }
      return bestSide;
    };

    for (const floorIndex of [3, 5] as const) {
      const counts: Record<CardinalAnchor, number> = {
        west: 0,
        east: 0,
        north: 0,
        south: 0,
      };
      for (let i = 0; i < 200; i++) {
        const seed = (i + 1) * 9973 + floorIndex * 131;
        const floor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
        });
        const res = validateDungeonFloor(floor, { requireBossHall: true });
        expect(res.ok).toBe(true);
        expect(res.errors).toEqual([]);

        const anchor = classifyAnchor(floor);
        counts[anchor]++;

        const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs')!;
        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn')!;
        const boss = floor.encounters.find((e) => e.tier === 'boss')!;
        if (anchor === 'north') {
          expect(spawnRoom.center.y).toBeGreaterThan(stairsRoom.center.y);
          expect(boss.pos).toEqual({ x: floor.stairsPos.x, y: floor.stairsPos.y + 2 });
        } else if (anchor === 'south') {
          expect(spawnRoom.center.y).toBeLessThan(stairsRoom.center.y);
          expect(boss.pos).toEqual({ x: floor.stairsPos.x, y: floor.stairsPos.y - 2 });
        } else if (anchor === 'west') {
          expect(spawnRoom.center.x).toBeGreaterThan(stairsRoom.center.x);
          expect(boss.pos).toEqual({ x: floor.stairsPos.x + 2, y: floor.stairsPos.y });
        } else {
          expect(spawnRoom.center.x).toBeLessThan(stairsRoom.center.x);
          expect(boss.pos).toEqual({ x: floor.stairsPos.x - 2, y: floor.stairsPos.y });
        }
      }

      expect(counts.west).toBeGreaterThanOrEqual(20);
      expect(counts.east).toBeGreaterThanOrEqual(20);
      expect(counts.north).toBeGreaterThanOrEqual(20);
      expect(counts.south).toBeGreaterThanOrEqual(20);
    }

    // Boundary north/south-qualifying dimensions (23x19 3F, 24x19 5F) must also
    // keep spawnRoom strictly on the opposite side of the Boss Hall on 100% of seeds.
    for (const [w, h, floorIndex] of [
      [23, 19, 3],
      [24, 19, 5],
    ] as const) {
      for (let i = 0; i < 60; i++) {
        const floor = generateDungeonFloor(
          createTestRng((i + 1) * 6151 + w * 31 + h * 17 + floorIndex),
          {
            width: w,
            height: h,
            floorIndex,
            useFloorProfile: true,
            includeSanctuary: true,
            includeVault: true,
            includeTraps: true,
          },
        );
        expect(validateDungeonFloor(floor, { requireBossHall: true }).ok).toBe(true);
        const anchor = classifyAnchor(floor);
        const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs')!;
        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn')!;
        if (anchor === 'north') {
          expect(spawnRoom.center.y).toBeGreaterThan(stairsRoom.center.y);
        } else if (anchor === 'south') {
          expect(spawnRoom.center.y).toBeLessThan(stairsRoom.center.y);
        }
      }
    }

    // Compact, threshold-boundary, and extreme dimensions + constant RNGs stay 100% valid
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };
    const dims: readonly (readonly [number, number])[] = [
      [18, 14],
      [18, 80],
      [120, 14],
      [24, 17],
      [24, 19],
      [23, 19],
      [120, 80],
    ];
    for (const [w, h] of dims) {
      for (const floorIndex of [3, 5] as const) {
        for (const seedIdx of [0, 1, 2, 3, 4]) {
          const floor = generateDungeonFloor(
            createTestRng(w * 997 + h * 31 + floorIndex * 17 + seedIdx * 7919),
            {
              width: w,
              height: h,
              floorIndex,
              useFloorProfile: true,
              includeSanctuary: true,
              includeVault: true,
              includeTraps: true,
            },
          );
          const res = validateDungeonFloor(floor, { requireBossHall: true });
          expect(res.ok).toBe(true);
          expect(res.errors).toEqual([]);
        }
        for (const rng of [zeroRng, maxRng]) {
          const floor = generateDungeonFloor(rng, {
            width: w,
            height: h,
            floorIndex,
            useFloorProfile: true,
            includeSanctuary: true,
            includeVault: true,
            includeTraps: true,
          });
          const res = validateDungeonFloor(floor, { requireBossHall: true });
          expect(res.ok).toBe(true);
          expect(res.errors).toEqual([]);
        }
      }
    }
  });

  it('[P1] prevents chokepoint/corridor encounters from spawning in spawnRoom doorways or Turn-1 LOS + aggro across 1000 profile floors and compact 18x14 maps while preserving 4F aqueduct chokepoint density', () => {
    const isOrthogonallyAdjacentToRoom = (p: Point, room: Room): boolean =>
      pointInRoom({ x: p.x, y: p.y - 1 }, room) ||
      pointInRoom({ x: p.x + 1, y: p.y }, room) ||
      pointInRoom({ x: p.x, y: p.y + 1 }, room) ||
      pointInRoom({ x: p.x - 1, y: p.y }, room);

    const checkStandardBatch = (includeVault: boolean): void => {
      let spawnDoorwayCorridorEncounters = 0;
      let turn1LosAggroCorridorEncounters = 0;
      let turn0VisibleCorridorEncounters = 0;
      let withinAggroCorridorEncounters = 0;
      let f4TotalFloors = 0;
      let f4ZeroCorridorFloors = 0;
      let f4CorridorEncSum = 0;

      for (let s = 0; s < 200; s++) {
        const baseSeed = SEEDS_1000[s]!;
        for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
          const seed = baseSeed + floorIndex * 97;
          const floor = generateDungeonFloor(createTestRng(seed), {
            floorIndex,
            useFloorProfile: true,
            includeVault,
            includeSanctuary: true,
            includeTraps: true,
          });
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          expect(val.ok).toBe(true);

          const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn')!;
          let corridorEncOnFloor = 0;

          for (const enc of floor.encounters) {
            if (enc.resolved) continue;
            const idx = enc.pos.y * floor.width + enc.pos.x;
            if (floor.tiles[idx] !== 'corridor') continue;
            corridorEncOnFloor++;

            if (isOrthogonallyAdjacentToRoom(enc.pos, spawnRoom)) {
              spawnDoorwayCorridorEncounters++;
            }
            const visibleAtStart = floor.visible[idx] === true;
            const mDist =
              Math.abs(enc.pos.x - floor.playerPos.x) +
              Math.abs(enc.pos.y - floor.playerPos.y);
            if (visibleAtStart) {
              turn0VisibleCorridorEncounters++;
            }
            if (mDist <= enc.aggroRadius) {
              withinAggroCorridorEncounters++;
            }
            if (visibleAtStart && mDist <= enc.aggroRadius) {
              turn1LosAggroCorridorEncounters++;
            }
          }

          if (floorIndex === 4) {
            f4TotalFloors++;
            f4CorridorEncSum += corridorEncOnFloor;
            if (corridorEncOnFloor === 0) {
              f4ZeroCorridorFloors++;
            }
          }
        }
      }

      const label = includeVault ? 'includeVault=true' : 'includeVault=false';
      expect(
        spawnDoorwayCorridorEncounters,
        `${label}: spawnDoorwayCorridorEncounters`,
      ).toBe(0);
      expect(
        turn1LosAggroCorridorEncounters,
        `${label}: turn1LosAggroCorridorEncounters`,
      ).toBe(0);
      expect(
        turn0VisibleCorridorEncounters,
        `${label}: turn0VisibleCorridorEncounters`,
      ).toBe(0);
      expect(
        withinAggroCorridorEncounters,
        `${label}: withinAggroCorridorEncounters`,
      ).toBe(0);
      expect(f4TotalFloors).toBe(200);
      expect(f4ZeroCorridorFloors, `${label}: f4ZeroCorridorFloors`).toBe(0);
      // With includeVault=true, vault sentinel relocation lifts 4F corridor avg >= 1.2 (~1.33);
      // with includeVault=false, 2nd chokepoint roll requires spare tiers beyond shrines (~1.21 pop mean, ~1.16 on this 200-seed batch).
      expect(
        f4CorridorEncSum / f4TotalFloors,
        `${label}: f4AvgCorridorEnc`,
      ).toBeGreaterThanOrEqual(includeVault ? 1.2 : 1.15);
    };

    checkStandardBatch(false);
    checkStandardBatch(true);

    // Compact 18x14 maps across 200 procedural floors (40 seeds x 5 floors) + constant RNGs
    // (both profile and legacy modes), plus explicit visionRadius & targetRooms=5 stress checks.
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };
    let compactSpawnDoorwayCorridor = 0;
    let compactTurn1LosAggroCorridor = 0;
    let compactNonF4Vis0Corridor = 0;
    let compactNonF4WithinAggroCorridor = 0;
    let compactF4UnnecessaryFallback = 0;
    let compactF4ProfileZeroCorridor = 0;

    const isCorridorDoorwayTile = (floor: DungeonFloor, x: number, y: number): boolean => {
      if (floor.tiles[y * floor.width + x] !== 'corridor') return false;
      return (
        (y > 0 && floor.tiles[(y - 1) * floor.width + x] === 'floor') ||
        (y < floor.height - 1 && floor.tiles[(y + 1) * floor.width + x] === 'floor') ||
        (x > 0 && floor.tiles[y * floor.width + (x - 1)] === 'floor') ||
        (x < floor.width - 1 && floor.tiles[y * floor.width + (x + 1)] === 'floor')
      );
    };

    const inspectCompact = (floor: DungeonFloor, useFloorProfile: boolean): void => {
      expect(
        validateDungeonFloor(
          floor,
          useFloorProfile ? { requireBossHall: true } : undefined,
        ).ok,
      ).toBe(true);
      expect(floor.encounters.length).toBeGreaterThanOrEqual(4);
      const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn')!;
      const isRequired4F = useFloorProfile && floor.floorIndex === 4;
      let corridorCount = 0;
      let nonStrictCorridorOnFloor = 0;

      for (const enc of floor.encounters) {
        if (enc.resolved) continue;
        const idx = enc.pos.y * floor.width + enc.pos.x;
        if (floor.tiles[idx] !== 'corridor') continue;
        corridorCount++;
        if (isOrthogonallyAdjacentToRoom(enc.pos, spawnRoom)) {
          compactSpawnDoorwayCorridor++;
        }
        const visibleAtStart = floor.visible[idx] === true;
        const mDist =
          Math.abs(enc.pos.x - floor.playerPos.x) +
          Math.abs(enc.pos.y - floor.playerPos.y);
        if (visibleAtStart && mDist <= enc.aggroRadius) {
          compactTurn1LosAggroCorridor++;
        }
        if (!isRequired4F) {
          if (visibleAtStart) compactNonF4Vis0Corridor++;
          if (mDist <= enc.aggroRadius) compactNonF4WithinAggroCorridor++;
        } else if (visibleAtStart || mDist <= enc.aggroRadius) {
          nonStrictCorridorOnFloor++;
          // Compact fallback on 4F is ONLY legal when NO strict-safe doorway existed
          // on the map (and never on secondary/extra corridor placements).
          let strictDoorwayAvailable = false;
          for (let y = 1; y < floor.height - 1 && !strictDoorwayAvailable; y++) {
            for (let x = 1; x < floor.width - 1 && !strictDoorwayAvailable; x++) {
              if (!isCorridorDoorwayTile(floor, x, y)) continue;
              const cand = { x, y };
              if (isOrthogonallyAdjacentToRoom(cand, spawnRoom)) continue;
              const cIdx = y * floor.width + x;
              if (floor.visible[cIdx] === true) continue;
              const cDist =
                Math.abs(x - floor.playerPos.x) + Math.abs(y - floor.playerPos.y);
              if (cDist <= enc.aggroRadius) continue;
              const occupiedByOther = floor.encounters.some(
                (other) => other.id !== enc.id && other.pos.x === x && other.pos.y === y,
              );
              if (!occupiedByOther) {
                strictDoorwayAvailable = true;
              }
            }
          }
          if (strictDoorwayAvailable || enc.id !== 'enc-4-1') {
            compactF4UnnecessaryFallback++;
          }
        }
      }
      if (nonStrictCorridorOnFloor > 1) {
        compactF4UnnecessaryFallback += nonStrictCorridorOnFloor - 1;
      }
      if (isRequired4F && corridorCount === 0) {
        compactF4ProfileZeroCorridor++;
      }
    };

    // Regression probe for compact 5F Step 6.3c Turn-0 visible doorway leak (seed 222237).
    inspectCompact(
      generateDungeonFloor(createTestRng(222237), {
        width: 18,
        height: 14,
        floorIndex: 5,
        useFloorProfile: true,
        includeVault: false,
        includeSanctuary: true,
        includeTraps: true,
      }),
      true,
    );

    for (const useFloorProfile of [true, false]) {
      for (const includeVault of [false, true]) {
        for (let s = 0; s < 40; s++) {
          const baseSeed = SEEDS_1000[s]!;
          for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
            const floor = generateDungeonFloor(createTestRng(baseSeed + floorIndex * 131), {
              width: 18,
              height: 14,
              floorIndex,
              useFloorProfile,
              includeVault,
              includeSanctuary: true,
              includeTraps: true,
            });
            inspectCompact(floor, useFloorProfile);
          }
        }
        for (const rng of [zeroRng, maxRng]) {
          for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
            const floor = generateDungeonFloor(rng, {
              width: 18,
              height: 14,
              floorIndex,
              useFloorProfile,
              includeVault,
              includeSanctuary: true,
              includeTraps: true,
            });
            inspectCompact(floor, useFloorProfile);
          }
        }
      }
    }

    for (const visionRadius of [1, 10, 20]) {
      for (let s = 0; s < 15; s++) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
          const floor = generateDungeonFloor(
            createTestRng(SEEDS_1000[s]! + floorIndex * 53 + visionRadius * 19),
            {
              width: 18,
              height: 14,
              floorIndex,
              useFloorProfile: true,
              visionRadius,
              targetRooms: 5,
              includeVault: true,
              includeSanctuary: true,
            },
          );
          inspectCompact(floor, true);
        }
      }
    }

    expect(compactSpawnDoorwayCorridor).toBe(0);
    expect(compactTurn1LosAggroCorridor).toBe(0);
    expect(compactNonF4Vis0Corridor).toBe(0);
    expect(compactNonF4WithinAggroCorridor).toBe(0);
    expect(compactF4UnnecessaryFallback).toBe(0);
    expect(compactF4ProfileZeroCorridor).toBe(0);
  });
});

describe('audit 143d2654 [P2] regressions: mid-run player-on-POI occupancy & non-integer movement guards', () => {
  const dirStep = (from: Point, to: Point): Direction => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (dx === 1 && dy === 0) return 'right';
    if (dx === -1 && dy === 0) return 'left';
    if (dx === 0 && dy === 1) return 'down';
    if (dx === 0 && dy === -1) return 'up';
    throw new Error(`Points (${from.x},${from.y}) -> (${to.x},${to.y}) are not adjacent`);
  };

  const makeTrap = (
    overrides: Partial<TrapNode> & { readonly id: string; readonly pos: Point },
  ): TrapNode => ({
    id: overrides.id,
    pos: overrides.pos,
    kind: overrides.kind ?? 'spike_plate',
    triggered: overrides.triggered ?? false,
    disarmed: overrides.disarmed ?? false,
    visible: overrides.visible ?? true,
  });

  const walkPlayerTo = (
    floor: DungeonFloor,
    target: Point,
    options?: { readonly avoidTraps?: boolean },
  ): { readonly floor: DungeonFloor; readonly lastOutcome: string } => {
    const path = findPath(floor, floor.playerPos, target, options);
    expect(path).not.toBeNull();
    let cur = floor;
    let lastOutcome = 'moved';
    for (let i = 1; i < path!.length; i++) {
      const nextPt = path![i]!;
      const dir = dirStep(cur.playerPos, nextPt);
      let res = movePlayer(deepFreeze(cur), dir);
      if (!res.moved && res.outcome === 'encounter' && res.encounterId !== undefined) {
        cur = markEncounterResolved(cur, res.encounterId);
        res = movePlayer(deepFreeze(cur), dir);
      }
      expect(res.moved).toBe(true);
      cur = res.floor;
      lastOutcome = res.outcome;
    }
    expect(cur.playerPos).toEqual(target);
    return { floor: cur, lastOutcome };
  };

  it('[P2 #4] allows player standing on stairs, shrine, sanctuary, vault, or trap when allowPlayerOutsideSpawn: true while preserving default-mode & unresolved-encounter rejections', () => {
    // 1. Procedural floor containing shrine, sanctuary, vault, active trap, and stairs
    const procedural = generateDungeonFloor(createTestRng(20261130), {
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
      includeTraps: true,
    });
    expect(validateDungeonFloor(deepFreeze(procedural)).ok).toBe(true);
    const shrine0 = procedural.shrines[0]!;
    const sanctuary0 = procedural.sanctuaries![0]!;
    const vault0 = procedural.vaults![0]!;
    const trap0 = procedural.traps![0]!;

    // Walk player via movePlayer onto shrine -> valid mid-run before & after claim, rejected in default mode
    const onShrine = walkPlayerTo(procedural, shrine0.pos, { avoidTraps: true });
    expect(onShrine.lastOutcome).toBe('shrine');
    const shrineMidRun = validateDungeonFloor(deepFreeze(onShrine.floor), {
      allowPlayerOutsideSpawn: true,
    });
    expect(shrineMidRun.errors).toEqual([]);
    expect(shrineMidRun.ok).toBe(true);
    expect(
      validateDungeonFloor(deepFreeze(markShrineClaimed(onShrine.floor, shrine0.id)), {
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);
    const shrineDefault = validateDungeonFloor(deepFreeze(onShrine.floor));
    expect(shrineDefault.ok).toBe(false);
    expect(
      shrineDefault.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes(`shrine "${shrine0.id}"`) &&
          e.includes('collides with player'),
      ),
    ).toBe(true);

    // Walk player via movePlayer onto sanctuary -> valid mid-run before & after use, rejected in default mode
    const onSanctuary = walkPlayerTo(procedural, sanctuary0.pos, { avoidTraps: true });
    expect(onSanctuary.lastOutcome).toBe('sanctuary');
    const sanctuaryMidRun = validateDungeonFloor(deepFreeze(onSanctuary.floor), {
      allowPlayerOutsideSpawn: true,
    });
    expect(sanctuaryMidRun.errors).toEqual([]);
    expect(sanctuaryMidRun.ok).toBe(true);
    expect(
      validateDungeonFloor(
        deepFreeze(markSanctuaryUsed(onSanctuary.floor, sanctuary0.id)),
        { allowPlayerOutsideSpawn: true },
      ).ok,
    ).toBe(true);
    const sanctuaryDefault = validateDungeonFloor(deepFreeze(onSanctuary.floor));
    expect(sanctuaryDefault.ok).toBe(false);
    expect(
      sanctuaryDefault.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes(`sanctuary "${sanctuary0.id}"`) &&
          e.includes('collides with player'),
      ),
    ).toBe(true);

    // Walk player via movePlayer onto vault -> valid mid-run before & after open, rejected in default mode
    const onVault = walkPlayerTo(procedural, vault0.pos, { avoidTraps: true });
    expect(onVault.lastOutcome).toBe('vault');
    const vaultMidRun = validateDungeonFloor(deepFreeze(onVault.floor), {
      allowPlayerOutsideSpawn: true,
    });
    expect(vaultMidRun.errors).toEqual([]);
    expect(vaultMidRun.ok).toBe(true);
    expect(
      validateDungeonFloor(deepFreeze(markVaultOpened(onVault.floor, vault0.id)), {
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);
    const vaultDefault = validateDungeonFloor(deepFreeze(onVault.floor));
    expect(vaultDefault.ok).toBe(false);
    expect(
      vaultDefault.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes(`vault "${vault0.id}"`) &&
          e.includes('collides with player'),
      ),
    ).toBe(true);

    // Walk player via movePlayer onto stairs -> valid mid-run with stairsDistance === 0, rejected in default mode
    const onStairs = walkPlayerTo(procedural, procedural.stairsPos, { avoidTraps: true });
    expect(onStairs.lastOutcome).toBe('stairs');
    const stairsMidRun = validateDungeonFloor(deepFreeze(onStairs.floor), {
      allowPlayerOutsideSpawn: true,
    });
    expect(stairsMidRun.errors).toEqual([]);
    expect(stairsMidRun.ok).toBe(true);
    expect(stairsMidRun.metrics.stairsDistance).toBe(0);
    const stairsDefault = validateDungeonFloor(deepFreeze(onStairs.floor));
    expect(stairsDefault.ok).toBe(false);
    expect(
      stairsDefault.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('stairs') &&
          e.includes('collides with player'),
      ),
    ).toBe(true);

    // Walk player via movePlayer onto locked boss-floor stairs -> allowed mid-run even while stairsUnlocked === false, rejected in default mode
    const lockedBossFloor = generateDungeonFloor(createTestRng(3030), { floorIndex: 3 });
    expect(lockedBossFloor.isBossFloor).toBe(true);
    expect(lockedBossFloor.stairsUnlocked).toBe(false);
    const lockedPath = findPath(lockedBossFloor, lockedBossFloor.playerPos, lockedBossFloor.stairsPos, {
      avoidEncounters: true,
    });
    expect(lockedPath).not.toBeNull();
    let walkedBoss = lockedBossFloor;
    let bossLastOutcome = 'moved';
    for (let i = 1; i < lockedPath!.length; i++) {
      const nextPt = lockedPath![i]!;
      const stepRes = movePlayer(deepFreeze(walkedBoss), dirStep(walkedBoss.playerPos, nextPt));
      expect(stepRes.moved).toBe(true);
      walkedBoss = stepRes.floor;
      bossLastOutcome = stepRes.outcome;
    }
    expect(bossLastOutcome).toBe('stairs');
    expect(walkedBoss.stairsUnlocked).toBe(false);
    const lockedStairsMidRun = validateDungeonFloor(deepFreeze(walkedBoss), {
      allowPlayerOutsideSpawn: true,
    });
    expect(lockedStairsMidRun.errors).toEqual([]);
    expect(lockedStairsMidRun.ok).toBe(true);
    expect(lockedStairsMidRun.metrics.stairsDistance).toBe(0);
    const lockedStairsDefault = validateDungeonFloor(deepFreeze(walkedBoss));
    expect(lockedStairsDefault.ok).toBe(false);
    expect(
      lockedStairsDefault.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('stairs') &&
          e.includes('collides with player'),
      ),
    ).toBe(true);

    // Walk player via movePlayer onto active trap -> valid mid-run before/after trigger & disarm, rejected in default mode
    const onTrap = walkPlayerTo(procedural, trap0.pos, { avoidTraps: true });
    expect(onTrap.lastOutcome).toBe('trap');
    const trapMidRun = validateDungeonFloor(deepFreeze(onTrap.floor), {
      allowPlayerOutsideSpawn: true,
    });
    expect(trapMidRun.errors).toEqual([]);
    expect(trapMidRun.ok).toBe(true);
    expect(
      validateDungeonFloor(deepFreeze(markTrapTriggered(onTrap.floor, trap0.id)), {
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(deepFreeze(markTrapDisarmed(onTrap.floor, trap0.id)), {
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);
    const trapDefault = validateDungeonFloor(deepFreeze(onTrap.floor));
    expect(trapDefault.ok).toBe(false);
    expect(
      trapDefault.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes(`trap "${trap0.id}"`) &&
          e.includes('collides with player'),
      ),
    ).toBe(true);

    // 1b. Synthetic active-trap bypass-origin branches under allowPlayerOutsideSpawn: true
    // (a) player standing on a chokepoint active trap sealing off stairs must STILL fail bypass validation
    const chokeTrapFloorBase = makeSyntheticFloor(
      [
        '###########',
        '#...#.....#',
        '#...,...>.#',
        '#...#.....#',
        '###########',
      ],
      { x: 4, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const chokeVisible = computeVisible(
      chokeTrapFloorBase.width,
      chokeTrapFloorBase.height,
      chokeTrapFloorBase.tiles,
      chokeTrapFloorBase.playerPos,
      chokeTrapFloorBase.visionRadius,
    );
    const chokeRes = validateDungeonFloor(
      deepFreeze({
        ...chokeTrapFloorBase,
        traps: [makeTrap({ id: 'trap_choke', pos: { x: 4, y: 2 } })],
        visible: chokeVisible,
        explored: chokeVisible.slice(),
      }),
      { allowPlayerOutsideSpawn: true },
    );
    expect(chokeRes.ok).toBe(false);
    expect(
      chokeRes.errors.some(
        (e) => e.includes('Trap-free bypass violation') && e.includes('stairs'),
      ),
    ).toBe(true);

    // (b) player standing on an active trap whose walkable neighbors are ALL active traps
    // while a separate loop still connects spawn to stairs -> fails "has no trap-free exit"
    const boxedPlayerBase = makeSyntheticFloor(
      [
        '###########',
        '#...,,,...#',
        '#...#,#.>.#',
        '#...,,,...#',
        '###########',
      ],
      { x: 5, y: 1 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const boxedVisible = computeVisible(
      boxedPlayerBase.width,
      boxedPlayerBase.height,
      boxedPlayerBase.tiles,
      boxedPlayerBase.playerPos,
      boxedPlayerBase.visionRadius,
    );
    const boxedRes = validateDungeonFloor(
      deepFreeze({
        ...boxedPlayerBase,
        traps: [
          makeTrap({ id: 'trap_box_center', pos: { x: 5, y: 1 } }),
          makeTrap({ id: 'trap_box_left', pos: { x: 4, y: 1 } }),
          makeTrap({ id: 'trap_box_right', pos: { x: 6, y: 1 } }),
          makeTrap({ id: 'trap_box_down', pos: { x: 5, y: 2 } }),
        ],
        visible: boxedVisible,
        explored: boxedVisible.slice(),
      }),
      { allowPlayerOutsideSpawn: true },
    );
    expect(boxedRes.ok).toBe(false);
    expect(
      boxedRes.errors.some(
        (e) =>
          e.includes('Trap-free bypass violation') &&
          e.includes('has no trap-free exit'),
      ),
    ).toBe(true);

    // (c) spawnRoom rectangle scan fallback when spawnRoom.center holds an active trap (1-room floor):
    // finds another dry trap-free tile inside spawnRoom (e.g. (1,1)) and validates bypass cleanly.
    const trappedCenterBase = makeSyntheticFloor(
      [
        '#######',
        '#.....#',
        '#...>.#',
        '#.....#',
        '#######',
      ],
      { x: 3, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 5, height: 3, center: { x: 3, y: 2 }, kind: 'spawn' },
        ],
      },
    );
    const trappedCenterVisible = computeVisible(
      trappedCenterBase.width,
      trappedCenterBase.height,
      trappedCenterBase.tiles,
      trappedCenterBase.playerPos,
      trappedCenterBase.visionRadius,
    );
    const trappedCenterRes = validateDungeonFloor(
      deepFreeze({
        ...trappedCenterBase,
        traps: [makeTrap({ id: 'trap_on_spawn_center', pos: { x: 3, y: 2 } })],
        visible: trappedCenterVisible,
        explored: trappedCenterVisible.slice(),
      }),
      { allowPlayerOutsideSpawn: true },
    );
    // Single-room floor skips multi-room stairs/spawn-trap checks (rooms.length < 2);
    // the spawnRoom rectangle scan locates trap-free tile (1, 1) as the bypass origin,
    // so validation passes cleanly with zero errors.
    expect(trappedCenterRes.errors).toEqual([]);
    expect(trappedCenterRes.ok).toBe(true);

    // 2. Resolved encounter under playerPos is allowed; UNRESOLVED encounter (common or boss) is ALWAYS rejected
    const enc0 = procedural.encounters[0]!;
    const onResolvedEnc = walkPlayerTo(
      markEncounterResolved(procedural, enc0.id),
      enc0.pos,
      { avoidTraps: true },
    );
    expect(
      validateDungeonFloor(deepFreeze(onResolvedEnc.floor), {
        allowPlayerOutsideSpawn: true,
      }).ok,
    ).toBe(true);

    const playerOnUnresolvedEnc: DungeonFloor = deepFreeze({
      ...procedural,
      playerPos: { ...enc0.pos },
      visible: computeVisible(
        procedural.width,
        procedural.height,
        procedural.tiles,
        enc0.pos,
        procedural.visionRadius,
      ),
      explored: procedural.tiles.map(() => true),
    });
    const encOverlapMidRun = validateDungeonFloor(playerOnUnresolvedEnc, {
      allowPlayerOutsideSpawn: true,
      allowEncountersInSpawn: true,
    });
    expect(encOverlapMidRun.ok).toBe(false);
    expect(
      encOverlapMidRun.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes(`encounter "${enc0.id}"`) &&
          e.includes('collides with player'),
      ),
    ).toBe(true);

    // Unresolved boss encounter under playerPos is STILL rejected even with all relax flags enabled
    const bossFloor = generateDungeonFloor(createTestRng(3030), { floorIndex: 3 });
    const boss = bossFloor.encounters.find((e) => e.tier === 'boss')!;
    const playerOnBoss: DungeonFloor = deepFreeze({
      ...bossFloor,
      playerPos: { ...boss.pos },
      visible: computeVisible(
        bossFloor.width,
        bossFloor.height,
        bossFloor.tiles,
        boss.pos,
        bossFloor.visionRadius,
      ),
      explored: bossFloor.tiles.map(() => true),
    });
    const bossOverlapMidRun = validateDungeonFloor(playerOnBoss, {
      allowPlayerOutsideSpawn: true,
      allowEncountersInSpawn: true,
      allowBossOutsideStairs: true,
    });
    expect(bossOverlapMidRun.ok).toBe(false);
    expect(
      bossOverlapMidRun.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes(`unresolved boss encounter "${boss.id}"`) &&
          e.includes('collides with player'),
      ),
    ).toBe(true);

    // 3. Default mode (allowPlayerOutsideSpawn: false) still rejects player colliding with EVERY entity type
    // even when playerPos stays inside the spawn room (non-vacuous check on Entity overlap message).
    const baseSpawnPos = procedural.playerPos;
    const defaultCollisionCases: readonly (readonly [string, DungeonFloor, string])[] = [
      [
        'stairs',
        {
          ...procedural,
          stairsPos: { ...baseSpawnPos },
          tiles: procedural.tiles.map((t, i) => {
            if (i === baseSpawnPos.y * procedural.width + baseSpawnPos.x) return 'stairs_down';
            return t === 'stairs_down' ? 'floor' : t;
          }),
        },
        'stairs collides with player',
      ],
      [
        'shrine',
        {
          ...procedural,
          shrines: [{ ...shrine0, pos: { ...baseSpawnPos } }, ...procedural.shrines.slice(1)],
        },
        `shrine "${shrine0.id}" collides with player`,
      ],
      [
        'sanctuary',
        {
          ...procedural,
          sanctuaries: [{ ...sanctuary0, pos: { ...baseSpawnPos } }],
        },
        `sanctuary "${sanctuary0.id}" collides with player`,
      ],
      [
        'vault',
        {
          ...procedural,
          vaults: [{ ...vault0, pos: { ...baseSpawnPos } }],
        },
        `vault "${vault0.id}" collides with player`,
      ],
      [
        'encounter',
        {
          ...procedural,
          encounters: [{ ...enc0, pos: { ...baseSpawnPos } }, ...procedural.encounters.slice(1)],
        },
        `encounter "${enc0.id}" collides with player`,
      ],
      [
        'trap',
        {
          ...procedural,
          traps: [makeTrap({ id: 'trap_on_spawn_player', pos: { ...baseSpawnPos } })],
        },
        'trap "trap_on_spawn_player" collides with player',
      ],
    ];
    for (const [kind, mutatedFloor, expectedMsg] of defaultCollisionCases) {
      const res = validateDungeonFloor(deepFreeze(mutatedFloor), {
        allowSanctuaryInSpawn: true,
        allowEncountersInSpawn: true,
        allowTrapOnCriticalPath: true,
      });
      expect(res.ok, `default mode must reject player colliding with ${kind}`).toBe(false);
      expect(
        res.errors.some((e) => e.includes('Entity overlap') && e.includes(expectedMsg)),
        `expected "${expectedMsg}" in errors: ${res.errors.join(' | ')}`,
      ).toBe(true);
    }
  });

  it('[P2 #4] never masks static-POI vs static-POI or POI vs encounter overlaps on playerPos under either allowPlayerOutsideSpawn mode', () => {
    const base = generateDungeonFloor(createTestRng(20261130), {
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
      includeTraps: true,
    });
    const shrine0 = base.shrines[0]!;
    const sanctuary0 = base.sanctuaries![0]!;
    const vault0 = base.vaults![0]!;
    const enc0 = base.encounters[0]!;
    const trap0 = base.traps![0]!;

    const withPlayerAt = (floor: DungeonFloor, pos: Point): DungeonFloor =>
      deepFreeze({
        ...floor,
        playerPos: { ...pos },
        visible: computeVisible(
          floor.width,
          floor.height,
          floor.tiles,
          pos,
          floor.visionRadius,
        ),
        explored: floor.tiles.map(() => true),
      });

    // Helper: assert real POI-vs-POI (or POI-vs-encounter) overlap is reported in BOTH
    // allowPlayerOutsideSpawn: false AND allowPlayerOutsideSpawn: true, with zero duplicate errors.
    const expectUnmaskedOverlap = (
      label: string,
      floor: DungeonFloor,
      expectedSecond: string,
      expectedFirst: string,
      expectPlayerCollisionWhenAllowed = false,
    ): void => {
      for (const allowPlayerOutsideSpawn of [false, true]) {
        const res = validateDungeonFloor(floor, {
          allowPlayerOutsideSpawn,
          allowTrapOnCriticalPath: true,
        });
        expect(res.ok, `${label} (allowPlayerOutsideSpawn=${String(allowPlayerOutsideSpawn)})`).toBe(
          false,
        );
        expect(
          res.errors.some(
            (e) =>
              e.includes('Entity overlap') &&
              e.includes(`${expectedSecond} collides with ${expectedFirst}`),
          ),
          `${label} (allow=${String(allowPlayerOutsideSpawn)}) missing "${expectedSecond} collides with ${expectedFirst}" in: ${res.errors.join(' | ')}`,
        ).toBe(true);
        // Zero duplicate error lines
        expect(new Set(res.errors).size).toBe(res.errors.length);

        const hasPlayerCollision = res.errors.some(
          (e) => e.includes('Entity overlap') && e.includes('collides with player'),
        );
        if (!allowPlayerOutsideSpawn || expectPlayerCollisionWhenAllowed) {
          expect(
            hasPlayerCollision,
            `${label} (allow=${String(allowPlayerOutsideSpawn)}) should report player collision`,
          ).toBe(true);
        } else {
          expect(
            hasPlayerCollision,
            `${label} (allow=${String(allowPlayerOutsideSpawn)}) should NOT report spurious player collision`,
          ).toBe(false);
        }
      }
    };

    // 1. Shrine + Vault stacked on playerPos
    expectUnmaskedOverlap(
      'shrine+vault on playerPos',
      withPlayerAt(
        { ...base, vaults: [{ ...vault0, pos: { ...shrine0.pos } }] },
        shrine0.pos,
      ),
      `vault "${vault0.id}"`,
      `shrine "${shrine0.id}"`,
    );

    // 2. Stairs + Shrine stacked on playerPos
    expectUnmaskedOverlap(
      'stairs+shrine on playerPos',
      withPlayerAt(
        {
          ...base,
          shrines: [{ ...shrine0, pos: { ...base.stairsPos } }, ...base.shrines.slice(1)],
        },
        base.stairsPos,
      ),
      `shrine "${shrine0.id}"`,
      'stairs',
    );

    // 3. Sanctuary + Vault stacked on playerPos
    expectUnmaskedOverlap(
      'sanctuary+vault on playerPos',
      withPlayerAt(
        { ...base, vaults: [{ ...vault0, pos: { ...sanctuary0.pos } }] },
        sanctuary0.pos,
      ),
      `vault "${vault0.id}"`,
      `sanctuary "${sanctuary0.id}"`,
    );

    // 4. Shrine + Trap stacked on playerPos
    expectUnmaskedOverlap(
      'shrine+trap on playerPos',
      withPlayerAt(
        { ...base, traps: [makeTrap({ id: 'trap_on_shrine', pos: { ...shrine0.pos } })] },
        shrine0.pos,
      ),
      'trap "trap_on_shrine"',
      `shrine "${shrine0.id}"`,
    );

    // 5. Stairs + Trap stacked on playerPos
    expectUnmaskedOverlap(
      'stairs+trap on playerPos',
      withPlayerAt(
        { ...base, traps: [makeTrap({ id: 'trap_on_stairs', pos: { ...base.stairsPos } })] },
        base.stairsPos,
      ),
      'trap "trap_on_stairs"',
      'stairs',
    );

    // 6. Two traps stacked on playerPos
    expectUnmaskedOverlap(
      'trap+trap on playerPos',
      withPlayerAt(
        {
          ...base,
          traps: [trap0, makeTrap({ id: 'trap_dup_on_player', pos: { ...trap0.pos } })],
        },
        trap0.pos,
      ),
      'trap "trap_dup_on_player"',
      `trap "${trap0.id}"`,
    );

    // 7. Two shrines stacked on playerPos
    const extraShrine: ShrineNode = {
      id: 'shrine_dup_on_player',
      pos: { ...shrine0.pos },
      claimed: false,
    };
    expectUnmaskedOverlap(
      'shrine+shrine on playerPos',
      withPlayerAt({ ...base, shrines: [...base.shrines, extraShrine] }, shrine0.pos),
      'shrine "shrine_dup_on_player"',
      `shrine "${shrine0.id}"`,
    );

    // 8. Shrine + unresolved encounter stacked on playerPos -> reports BOTH encounter-vs-shrine AND encounter-vs-player!
    expectUnmaskedOverlap(
      'shrine+encounter on playerPos',
      withPlayerAt(
        {
          ...base,
          encounters: [{ ...enc0, pos: { ...shrine0.pos } }, ...base.encounters.slice(1)],
        },
        shrine0.pos,
      ),
      `encounter "${enc0.id}"`,
      `shrine "${shrine0.id}"`,
      true,
    );

    // 9. Sanctuary + unresolved boss stacked on playerPos -> reports BOTH boss-vs-sanctuary AND boss-vs-player!
    const bossFloor = generateDungeonFloor(createTestRng(3030), {
      floorIndex: 3,
      includeSanctuary: true,
    });
    const boss = bossFloor.encounters.find((e) => e.tier === 'boss')!;
    const bossSanc: SanctuaryNode = {
      id: 'sanc_under_boss',
      pos: { ...boss.pos },
      used: false,
    };
    expectUnmaskedOverlap(
      'sanctuary+boss on playerPos',
      withPlayerAt({ ...bossFloor, sanctuaries: [bossSanc] }, boss.pos),
      `unresolved boss encounter "${boss.id}"`,
      'sanctuary "sanc_under_boss"',
      true,
    );
  });

  it('[P2 #5] rejects fractional, NaN/Infinity, and invalid-dimension coordinate aliasing across findPath, movePlayer, alertEncountersNear, and advanceEncounters', () => {
    // Odd-width grid (width = 11, height = 5):
    // 1.5 * 11 + 1.5 = 18 -> exact integer index aliasing walkable tile (7, 1)!
    // 1.5 * 11 + 2.5 = 19 -> exact integer index aliasing walkable tile (8, 1)!
    const oddFloor = deepFreeze(
      makeSyntheticFloor(
        [
          '###########',
          '#.........#',
          '#...###.>.#',
          '#.........#',
          '###########',
        ],
        { x: 1, y: 1 },
        {
          rooms: [
            { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
            { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
          ],
          encounters: [
            makeEncounter({
              id: 'enc_idle_target',
              pos: { x: 7, y: 1 },
              aiState: 'idle',
              aggroRadius: 6,
            }),
          ],
        },
      ),
    );
    expect(oddFloor.width).toBe(11);
    expect(oddFloor.tiles[1.5 * oddFloor.width + 1.5]).toBe('floor'); // idx 18 === (7, 1)
    expect(oddFloor.tiles[1.5 * oddFloor.width + 2.5]).toBe('floor'); // idx 19 === (8, 1)

    // Sanity: valid integer endpoints on the odd-width grid work normally
    const validPath = findPath(oddFloor, { x: 1, y: 1 }, { x: 3, y: 1 });
    expect(validPath).toEqual([
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ]);

    // 1. findPath must return null for fractional / NaN / Infinity endpoints (even when y*width+x is an integer!)
    const badPoints: readonly Point[] = [
      { x: 1.5, y: 1.5 }, // 1.5 * 11 + 1.5 = 18 -> walkable (7, 1)
      { x: 2.5, y: 1.5 }, // 1.5 * 11 + 2.5 = 19 -> walkable (8, 1)
      { x: 1.5, y: 1 },
      { x: 1, y: 1.5 },
      { x: Number.NaN, y: 1 },
      { x: 1, y: Number.NaN },
      { x: Number.POSITIVE_INFINITY, y: 1 },
      { x: 1, y: Number.NEGATIVE_INFINITY },
    ];
    for (const bad of badPoints) {
      expect(findPath(oddFloor, bad, { x: 3, y: 1 })).toBeNull();
      expect(findPath(oddFloor, { x: 3, y: 1 }, bad)).toBeNull();
      expect(findPath(oddFloor, bad, bad)).toBeNull();
      expect(
        findPath(oddFloor, bad, { x: 3, y: 1 }, { avoidEncounters: true, avoidTraps: true }),
      ).toBeNull();
    }

    // 2. findPath must return null for non-integer, non-positive, non-finite, or truncated grid dimensions
    const badDimFloors: readonly DungeonFloor[] = [
      { ...oddFloor, width: 0 },
      { ...oddFloor, height: 0 },
      { ...oddFloor, width: -11 },
      { ...oddFloor, height: -5 },
      { ...oddFloor, width: 11.5 },
      { ...oddFloor, height: 5.5 },
      { ...oddFloor, width: 4.5, height: 4.5 }, // 2 * 4.5 + 1 = 10 -> integer alias!
      { ...oddFloor, width: Number.NaN },
      { ...oddFloor, height: Number.POSITIVE_INFINITY },
      { ...oddFloor, tiles: oddFloor.tiles.slice(0, 10) },
      { ...oddFloor, width: 5 }, // shrunk stride: tiles.length (55) > 5 * 5 (25)
      { ...oddFloor, tiles: [...oddFloor.tiles, 'wall'] }, // oversized tiles: 56 > 55
      { ...oddFloor, width: 1_000_000, height: 1_000_000 },
    ];
    for (const badFloor of badDimFloors) {
      expect(findPath(badFloor, { x: 1, y: 1 }, { x: 3, y: 1 })).toBeNull();
      expect(findPath(badFloor, { x: 1, y: 2 }, { x: 1, y: 2 })).toBeNull();
    }

    // 3. movePlayer must reject fractional/non-finite playerPos & invalid dimensions without aliasing or throwing
    const fractionalMoveFloors: readonly DungeonFloor[] = [
      deepFreeze({ ...oddFloor, playerPos: { x: 0.5, y: 1.5 } }), // 'right' -> (1.5, 1.5) aliases idx 18!
      deepFreeze({ ...oddFloor, playerPos: { x: 1.5, y: 1.5 } }), // 'right' -> (2.5, 1.5) aliases idx 19!
      deepFreeze({ ...oddFloor, playerPos: { x: Number.NaN, y: 1 } }),
      deepFreeze({ ...oddFloor, playerPos: { x: Number.POSITIVE_INFINITY, y: 1 } }),
      deepFreeze({ ...oddFloor, width: 4.5, height: 4.5, playerPos: { x: 0, y: 2 } }),
      deepFreeze({ ...oddFloor, width: 0, playerPos: { x: 1, y: 1 } }),
      deepFreeze({ ...oddFloor, height: -5, playerPos: { x: 1, y: 1 } }),
      deepFreeze({ ...oddFloor, width: Number.NaN, playerPos: { x: 1, y: 1 } }),
      deepFreeze({ ...oddFloor, tiles: oddFloor.tiles.slice(0, 10), playerPos: { x: 1, y: 1 } }),
    ];
    for (const badMoveFloor of fractionalMoveFloors) {
      const res = movePlayer(badMoveFloor, 'right');
      expect(res.moved).toBe(false);
      expect(res.outcome).toBe('blocked');
      expect(res.floor).toBe(badMoveFloor);
    }

    // 3b. movePlayer must reject out-of-bounds integer playerPos even if the edge tile is walkable or holds an encounter
    const openEdgeTiles = oddFloor.tiles.slice();
    openEdgeTiles[1 * oddFloor.width + 0] = 'floor';
    openEdgeTiles[1 * oddFloor.width + (oddFloor.width - 1)] = 'floor';
    const oobPlayerLeft = deepFreeze({
      ...oddFloor,
      tiles: openEdgeTiles,
      playerPos: { x: -1, y: 1 },
    });
    const oobMoveIn = movePlayer(oobPlayerLeft, 'right');
    expect(oobMoveIn.moved).toBe(false);
    expect(oobMoveIn.outcome).toBe('blocked');
    expect(oobMoveIn.floor).toBe(oobPlayerLeft);

    const oobPlayerRight = deepFreeze({
      ...oddFloor,
      tiles: openEdgeTiles,
      playerPos: { x: oddFloor.width, y: 1 },
    });
    const oobMoveLeft = movePlayer(oobPlayerRight, 'left');
    expect(oobMoveLeft.moved).toBe(false);
    expect(oobMoveLeft.outcome).toBe('blocked');
    expect(oobMoveLeft.floor).toBe(oobPlayerRight);

    const oobPlayerBumpEnc = deepFreeze({
      ...oddFloor,
      tiles: openEdgeTiles,
      playerPos: { x: -1, y: 1 },
      encounters: [
        makeEncounter({
          id: 'enc_edge',
          pos: { x: 0, y: 1 },
          aiState: 'idle',
        }),
      ],
    });
    const oobBumpRes = movePlayer(oobPlayerBumpEnc, 'right');
    expect(oobBumpRes.moved).toBe(false);
    expect(oobBumpRes.outcome).toBe('blocked');
    expect(oobBumpRes.floor).toBe(oobPlayerBumpEnc);

    // 3c. findPath normalizes -0 endpoints to canonical +0 on BOTH same-tile and multi-step paths
    // AND respects avoidEncounters: true on same-tile paths (from === to).
    const zeroCornerTiles = openEdgeTiles.slice();
    zeroCornerTiles[0 * oddFloor.width + 0] = 'floor';
    zeroCornerTiles[0 * oddFloor.width + 1] = 'floor';
    const zeroEdgeFloor = deepFreeze({ ...oddFloor, tiles: zeroCornerTiles });
    const negZeroSame = findPath(zeroEdgeFloor, { x: -0, y: 1 }, { x: -0, y: 1 });
    expect(negZeroSame).toEqual([{ x: 0, y: 1 }]);
    expect(Object.is(negZeroSame?.[0]?.x, 0)).toBe(true);

    const negZeroMulti = findPath(zeroEdgeFloor, { x: 1, y: 0 }, { x: -0, y: -0 });
    expect(negZeroMulti).toEqual([
      { x: 1, y: 0 },
      { x: 0, y: 0 },
    ]);
    expect(Object.is(negZeroMulti?.[1]?.x, 0)).toBe(true);
    expect(Object.is(negZeroMulti?.[1]?.y, 0)).toBe(true);

    // Same-tile findPath with avoidEncounters: true must reject unresolved encounters unless ignored
    const sameTileEncPos: Point = { x: 2, y: 1 };
    const sameTileEncFloor = deepFreeze({
      ...oddFloor,
      encounters: [
        makeEncounter({
          id: 'enc_same_tile',
          pos: sameTileEncPos,
          aiState: 'idle',
        }),
      ],
    });
    expect(
      findPath(sameTileEncFloor, sameTileEncPos, sameTileEncPos, {
        avoidEncounters: true,
      }),
    ).toBeNull();
    expect(
      findPath(sameTileEncFloor, sameTileEncPos, sameTileEncPos, {
        avoidEncounters: true,
        ignoreEncounterId: 'enc_same_tile',
      }),
    ).toEqual([sameTileEncPos]);
    expect(
      findPath(sameTileEncFloor, sameTileEncPos, sameTileEncPos),
    ).toEqual([sameTileEncPos]);

    // Same-tile findPath allows resolved encounters under avoidEncounters: true
    // and preserves passable-endpoint semantics under avoidTraps: true
    const sameTileResolvedAndTrapFloor = deepFreeze({
      ...oddFloor,
      encounters: [
        makeEncounter({
          id: 'enc_same_tile_resolved',
          pos: sameTileEncPos,
          aiState: 'idle',
          resolved: true,
        }),
      ],
      traps: [makeTrap({ id: 'trap_same_tile', pos: sameTileEncPos })],
    });
    expect(
      findPath(sameTileResolvedAndTrapFloor, sameTileEncPos, sameTileEncPos, {
        avoidEncounters: true,
      }),
    ).toEqual([sameTileEncPos]);
    expect(
      findPath(sameTileResolvedAndTrapFloor, sameTileEncPos, sameTileEncPos, {
        avoidTraps: true,
      }),
    ).toEqual([sameTileEncPos]);

    // Non-vacuous shrunk-stride (width: 5 on 55-tile array) & oversized tiles (56 > 55) rejection:
    // Under width: 5, {x:2,y:2}->idx 12 ('floor'), {x:3,y:2}->idx 13 ('floor'), {x:4,y:2}->idx 14 ('floor'),
    // so every assertion below would FAIL if isValidGrid used `tiles.length >= width * height`.
    const shrunkFindPathFloor = deepFreeze({
      ...oddFloor,
      width: 5,
      encounters: [],
    });
    expect(shrunkFindPathFloor.tiles[2 * 5 + 2]).toBe('floor');
    expect(shrunkFindPathFloor.tiles[2 * 5 + 3]).toBe('floor');
    expect(shrunkFindPathFloor.tiles[2 * 5 + 4]).toBe('floor');
    expect(findPath(shrunkFindPathFloor, { x: 2, y: 2 }, { x: 4, y: 2 })).toBeNull();
    expect(findPath(shrunkFindPathFloor, { x: 2, y: 2 }, { x: 2, y: 2 })).toBeNull();

    const shrunkMoveFloor = deepFreeze({
      ...oddFloor,
      width: 5,
      playerPos: { x: 2, y: 2 },
      encounters: [],
    });
    const shrunkMoveRes = movePlayer(shrunkMoveFloor, 'right');
    expect(shrunkMoveRes.moved).toBe(false);
    expect(shrunkMoveRes.outcome).toBe('blocked');
    expect(shrunkMoveRes.floor).toBe(shrunkMoveFloor);

    const shrunkAlertFloor = deepFreeze({
      ...oddFloor,
      width: 5,
      encounters: [
        makeEncounter({
          id: 'enc_shrunk_in_bounds',
          pos: { x: 3, y: 2 },
          aiState: 'idle',
        }),
      ],
    });
    const shrunkAlertBfs = alertEncountersNear(shrunkAlertFloor, { x: 2, y: 2 }, 10);
    expect(shrunkAlertBfs.alertedIds).toEqual([]);
    expect(shrunkAlertBfs.floor).toBe(shrunkAlertFloor);
    const shrunkAlertInf = alertEncountersNear(shrunkAlertFloor, { x: 2, y: 2 }, 10, {
      maxWalkDistance: Number.POSITIVE_INFINITY,
    });
    expect(shrunkAlertInf.alertedIds).toEqual([]);
    expect(shrunkAlertInf.floor).toBe(shrunkAlertFloor);

    const shrunkAdvanceFloor = deepFreeze({
      ...oddFloor,
      width: 5,
      playerPos: { x: 2, y: 2 },
      encounters: [
        makeEncounter({
          id: 'enc_shrunk_chasing',
          pos: { x: 3, y: 2 },
          aiState: 'chasing',
        }),
      ],
    });
    const shrunkAdvRes = advanceEncounters(shrunkAdvanceFloor);
    expect(shrunkAdvRes.triggeredEncounterId).toBeUndefined();
    expect(shrunkAdvRes.movedEncounters).toEqual([]);
    expect(shrunkAdvRes.floor).toBe(shrunkAdvanceFloor);

    // Oversized tiles ([...oddFloor.tiles, 'wall'], 56 > 55) with in-bounds walkable tiles & encounters
    const oversizedFloor: DungeonFloor = deepFreeze({
      ...oddFloor,
      tiles: [...oddFloor.tiles, 'wall' as const],
      playerPos: { x: 1, y: 1 },
    });
    const oversizedMoveRes = movePlayer(oversizedFloor, 'right');
    expect(oversizedMoveRes.moved).toBe(false);
    expect(oversizedMoveRes.outcome).toBe('blocked');
    expect(oversizedMoveRes.floor).toBe(oversizedFloor);

    const oversizedAlertBfs = alertEncountersNear(oversizedFloor, { x: 1, y: 1 }, 10);
    expect(oversizedAlertBfs.alertedIds).toEqual([]);
    expect(oversizedAlertBfs.floor).toBe(oversizedFloor);
    const oversizedAlertInf = alertEncountersNear(oversizedFloor, { x: 1, y: 1 }, 10, {
      maxWalkDistance: Number.POSITIVE_INFINITY,
    });
    expect(oversizedAlertInf.alertedIds).toEqual([]);
    expect(oversizedAlertInf.floor).toBe(oversizedFloor);

    const oversizedAdvanceFloor: DungeonFloor = deepFreeze({
      ...oddFloor,
      tiles: [...oddFloor.tiles, 'wall' as const],
      playerPos: { x: 1, y: 1 },
      encounters: [
        makeEncounter({
          id: 'enc_oversized_chasing',
          pos: { x: 2, y: 1 },
          aiState: 'chasing',
        }),
      ],
    });
    const oversizedAdvRes = advanceEncounters(oversizedAdvanceFloor);
    expect(oversizedAdvRes.triggeredEncounterId).toBeUndefined();
    expect(oversizedAdvRes.movedEncounters).toEqual([]);
    expect(oversizedAdvRes.floor).toBe(oversizedAdvanceFloor);

    // 4. alertEncountersNear must reject fractional/out-of-bounds origins, fractional encounter coords,
    // and invalid grid dimensions BOTH with BFS gating AND when BFS gating is disabled (Infinity)
    const alertAliased = alertEncountersNear(oddFloor, { x: 1.5, y: 1.5 }, 10);
    expect(alertAliased.alertedIds).toEqual([]);
    expect(alertAliased.floor).toBe(oddFloor);

    const alertAliasedInfRadius = alertEncountersNear(
      oddFloor,
      { x: 1.5, y: 1.5 },
      Number.POSITIVE_INFINITY,
    );
    expect(alertAliasedInfRadius.alertedIds).toEqual([]);
    expect(alertAliasedInfRadius.floor).toBe(oddFloor);

    const alertAliasedNoBfs = alertEncountersNear(oddFloor, { x: 1.5, y: 1.5 }, 10, {
      maxWalkDistance: Number.POSITIVE_INFINITY,
    });
    expect(alertAliasedNoBfs.alertedIds).toEqual([]);
    expect(alertAliasedNoBfs.floor).toBe(oddFloor);

    const alertOobOriginNoBfs = alertEncountersNear(oddFloor, { x: -1, y: 1 }, 20, {
      maxWalkDistance: Number.POSITIVE_INFINITY,
    });
    expect(alertOobOriginNoBfs.alertedIds).toEqual([]);
    expect(alertOobOriginNoBfs.floor).toBe(oddFloor);

    const alertBadDims = alertEncountersNear(
      deepFreeze({ ...oddFloor, width: 4.5, height: 4.5 }),
      { x: 1, y: 2 },
      10,
    );
    expect(alertBadDims.alertedIds).toEqual([]);

    const badDimNoBfsFloor = deepFreeze({ ...oddFloor, width: 4.5, height: 4.5 });
    const alertBadDimsNoBfs = alertEncountersNear(badDimNoBfsFloor, { x: 1, y: 2 }, 10, {
      maxWalkDistance: Number.POSITIVE_INFINITY,
    });
    expect(alertBadDimsNoBfs.alertedIds).toEqual([]);
    expect(alertBadDimsNoBfs.floor).toBe(badDimNoBfsFloor);

    const fracEncAlertFloor = deepFreeze({
      ...oddFloor,
      encounters: [
        makeEncounter({
          id: 'enc_fractional_pos',
          pos: { x: 1.5, y: 1.5 },
          aiState: 'idle',
        }),
      ],
    });
    const alertFracEncNoBfs = alertEncountersNear(fracEncAlertFloor, { x: 1, y: 1 }, 10, {
      maxWalkDistance: Number.POSITIVE_INFINITY,
    });
    expect(alertFracEncNoBfs.alertedIds).toEqual([]);
    expect(alertFracEncNoBfs.floor).toBe(fracEncAlertFloor);

    // 5. advanceEncounters must not falsely engage or crash on fractional playerPos/enc.pos or invalid dims
    const chasingAtOrigin = makeEncounter({
      id: 'enc_chaser',
      pos: { x: 1, y: 1 },
      aiState: 'chasing',
      aggroRadius: 6,
    });
    const fracPlayerChaseFloor = deepFreeze({
      ...oddFloor,
      playerPos: { x: 1.5, y: 1.5 }, // manhattan((1,1), (1.5,1.5)) === 1 <= 1!
      encounters: [chasingAtOrigin],
    });
    const advFracPlayer = advanceEncounters(fracPlayerChaseFloor);
    expect(advFracPlayer.triggeredEncounterId).toBeUndefined();
    expect(advFracPlayer.movedEncounters).toEqual([]);
    expect(advFracPlayer.floor).toBe(fracPlayerChaseFloor);

    const fracEncChaseFloor = deepFreeze({
      ...oddFloor,
      playerPos: { x: 1, y: 1 },
      encounters: [{ ...chasingAtOrigin, pos: { x: 1.5, y: 1.5 } }],
    });
    const advFracEnc = advanceEncounters(fracEncChaseFloor);
    expect(advFracEnc.triggeredEncounterId).toBeUndefined();
    expect(advFracEnc.movedEncounters).toEqual([]);
    expect(advFracEnc.floor).toBe(fracEncChaseFloor);

    const badDimWithTrap = deepFreeze({
      ...oddFloor,
      width: 1_000_000,
      height: 1_000_000,
      encounters: [{ ...chasingAtOrigin, pos: { x: 5, y: 1 } }],
      traps: [makeTrap({ id: 'trap_huge_grid', pos: { x: 3, y: 1 } })],
    });
    const advBadDim = advanceEncounters(badDimWithTrap);
    expect(advBadDim.triggeredEncounterId).toBeUndefined();
    expect(advBadDim.movedEncounters).toEqual([]);
    expect(advBadDim.floor).toBe(badDimWithTrap);
  });
});
