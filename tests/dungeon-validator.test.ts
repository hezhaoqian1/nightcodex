import { describe, expect, it } from 'vitest';
import * as dungeonModule from '../src/sim/dungeon';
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
  AltarNode,
  Direction,
  DungeonFloor,
  DungeonRng,
  EliteTrialNode,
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

describe('audit f7c00a77 [P1] Defect #1: advanceEncounters active static POI avoidance & mid-run validator occupancy alignment', () => {
  const MID_RUN_OPTS = {
    allowPlayerOutsideSpawn: true,
    allowEncountersInSpawn: true,
    allowBossOutsideStairs: true,
  } as const;

  const makeTrapNode = (
    overrides: Partial<TrapNode> & { readonly id: string; readonly pos: Point },
  ): TrapNode => ({
    id: overrides.id,
    pos: overrides.pos,
    kind: overrides.kind ?? 'spike_plate',
    triggered: overrides.triggered ?? false,
    disarmed: overrides.disarmed ?? false,
    visible: overrides.visible ?? true,
  });

  const makeAltarNode = (
    overrides: Partial<AltarNode> & { readonly id: string; readonly pos: Point },
  ): AltarNode => ({
    id: overrides.id,
    pos: overrides.pos,
    kind: overrides.kind ?? 'vitality_pact',
    used: overrides.used ?? false,
    hpCostPct: overrides.hpCostPct ?? 20,
  });

  const makeEliteTrialNode = (
    overrides: Partial<EliteTrialNode> & { readonly id: string; readonly pos: Point },
  ): EliteTrialNode => ({
    id: overrides.id,
    pos: overrides.pos,
    kind: overrides.kind ?? 'iron_gauntlet',
    rewardKind: overrides.rewardKind ?? 'rare_relic',
    resolved: overrides.resolved ?? false,
  });

  /**
   * 13x7 two-lane synthetic floor:
   * - Room 0 (spawn): x=1..3, y=1..5 (center 2,3)
   * - Room 2 (middle POI room): x=5..7, y=1..3 (center 6,2) with interior detour row y=1 & y=3
   * - Room 1 (east room): x=9..11, y=1..5 (center 10,3)
   * - Lower bypass corridor y=5 connects spawn <-> east room so even 'elite' middle room
   *   never blocks critical paths and every structural validator check passes cleanly.
   */
  const buildPoiDetourFloor = (
    middleKind: Room['kind'],
    options?: {
      readonly playerPos?: Point;
      readonly encounterPos?: Point;
      readonly shrines?: readonly ShrineNode[];
      readonly sanctuaries?: readonly SanctuaryNode[];
      readonly vaults?: readonly VaultNode[];
      readonly altars?: readonly AltarNode[];
      readonly eliteTrials?: readonly EliteTrialNode[];
      readonly traps?: readonly TrapNode[];
      readonly extraEncounters?: readonly EncounterNode[];
    },
  ): DungeonFloor => {
    const isStairsInMiddle = middleKind === 'stairs';
    const gridRows: readonly string[] = isStairsInMiddle
      ? [
          '#############',
          '#...#...#...#',
          '#...,.>.,...#',
          '#...#...#...#',
          '#...#####...#',
          '#...,,,,,...#',
          '#############',
        ]
      : [
          '#############',
          '#...#...#...#',
          '#...,...,...#',
          '#...#...#.>.#',
          '#...#####...#',
          '#...,,,,,...#',
          '#############',
        ];
    const playerPos = options?.playerPos ?? { x: 3, y: 2 };
    const encounterPos = options?.encounterPos ?? { x: 7, y: 2 };
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 5, center: { x: 2, y: 3 }, kind: 'spawn' },
      {
        id: 1,
        x: 9,
        y: 1,
        width: 3,
        height: 5,
        center: { x: 10, y: 3 },
        kind: isStairsInMiddle ? 'normal' : 'stairs',
      },
      { id: 2, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: middleKind },
    ];
    const base = makeSyntheticFloor(gridRows, playerPos, {
      rooms,
      encounters: [
        makeEncounter({
          id: 'enc_chaser',
          pos: encounterPos,
          aiState: 'chasing',
          aggroRadius: 8,
        }),
        ...(options?.extraEncounters ?? []),
      ],
      shrines: options?.shrines ?? [],
      vaults: options?.vaults,
    });
    return {
      ...base,
      ...(options?.sanctuaries !== undefined ? { sanctuaries: options.sanctuaries } : {}),
      ...(options?.altars !== undefined ? { altars: options.altars } : {}),
      ...(options?.eliteTrials !== undefined ? { eliteTrials: options.eliteTrials } : {}),
      ...(options?.traps !== undefined ? { traps: options.traps } : {}),
    };
  };

  it('(a) routes chasing encounters around stairsPos and every active static POI when a detour exists, keeping mid-run validation 100% clean', () => {
    const poiPos: Point = { x: 6, y: 2 };
    const activeCases: ReadonlyArray<{
      readonly name: string;
      readonly floor: DungeonFloor;
    }> = [
      {
        name: 'stairsPos',
        floor: buildPoiDetourFloor('stairs'),
      },
      {
        name: 'unclaimed shrine',
        floor: buildPoiDetourFloor('shrine', {
          shrines: [{ id: 'shrine_mid', pos: poiPos, claimed: false }],
        }),
      },
      {
        name: 'unused sanctuary',
        floor: buildPoiDetourFloor('normal', {
          sanctuaries: [{ id: 'sanc_mid', pos: poiPos, used: false }],
        }),
      },
      {
        name: 'unopened vault',
        floor: buildPoiDetourFloor('vault', {
          vaults: [{ id: 'vault_mid', pos: poiPos, opened: false, alertRadius: 5 }],
        }),
      },
      {
        name: 'unused altar',
        floor: buildPoiDetourFloor('altar', {
          altars: [makeAltarNode({ id: 'altar_mid', pos: poiPos, used: false })],
        }),
      },
      {
        name: 'unresolved elite trial',
        floor: buildPoiDetourFloor('elite', {
          eliteTrials: [makeEliteTrialNode({ id: 'trial_mid', pos: poiPos, resolved: false })],
        }),
      },
    ];

    for (const testCase of activeCases) {
      // Initial layout is a mid-run chase state (enc_chaser starts in aiState="chasing");
      // validate structural/occupancy invariants with allowPlayerOutsideSpawn: true.
      const initVal = validateDungeonFloor(deepFreeze(testCase.floor), {
        allowPlayerOutsideSpawn: true,
      });
      expect(initVal.errors, `${testCase.name} initial mid-run errors`).toEqual([]);
      expect(initVal.ok, `${testCase.name} initial mid-run ok`).toBe(true);

      // Non-vacuous check: default unconstrained shortest path passes directly through (6,2)
      const directPath = findPath(testCase.floor, { x: 7, y: 2 }, { x: 3, y: 2 });
      expect(directPath, `${testCase.name} direct path`).toEqual([
        { x: 7, y: 2 },
        { x: 6, y: 2 },
        { x: 5, y: 2 },
        { x: 4, y: 2 },
        { x: 3, y: 2 },
      ]);

      // Advance chasing encounter until engagement: must detour around (6,2), never step onto it,
      // and pass mid-run validation on every single tick.
      let cur = deepFreeze(testCase.floor);
      let detouredOffRow2 = false;
      let engaged = false;

      for (let tick = 0; tick < 12; tick++) {
        const res = advanceEncounters(deepFreeze(cur));
        const enc = res.floor.encounters[0]!;
        expect(enc.pos, `${testCase.name} tick ${tick} must not step onto active POI`).not.toEqual(
          poiPos,
        );
        if (enc.pos.y !== 2) {
          detouredOffRow2 = true;
        }
        const val = validateDungeonFloor(res.floor, MID_RUN_OPTS);
        expect(val.errors, `${testCase.name} tick ${tick} validator errors`).toEqual([]);
        expect(val.ok, `${testCase.name} tick ${tick} validator ok`).toBe(true);
        cur = res.floor;
        if (res.triggeredEncounterId !== undefined) {
          expect(res.triggeredEncounterId).toBe('enc_chaser');
          engaged = true;
          break;
        }
      }

      expect(detouredOffRow2, `${testCase.name} must use detour`).toBe(true);
      expect(engaged, `${testCase.name} must eventually engage player`).toBe(true);
    }
  });

  it('(a2) holds position rather than stepping onto an active static POI in a chokepoint or congested detour, and approaches player standing on an active POI cleanly', () => {
    // 1. Sole chokepoint stairsPos (5,2) with no detour -> beast holds position with ref identity
    const chokeStairs = deepFreeze(
      makeSyntheticFloor(
        [
          '###########',
          '#...###...#',
          '#...,>,...#',
          '#...###...#',
          '###########',
        ],
        { x: 3, y: 2 },
        {
          rooms: [
            { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
            { id: 1, x: 5, y: 2, width: 1, height: 1, center: { x: 5, y: 2 }, kind: 'stairs' },
            { id: 2, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'normal' },
          ],
          encounters: [
            makeEncounter({ id: 'enc_choke', pos: { x: 6, y: 2 }, aiState: 'chasing' }),
          ],
        },
      ),
    );
    expect(validateDungeonFloor(chokeStairs, { allowPlayerOutsideSpawn: true }).ok).toBe(true);
    const heldStairs = advanceEncounters(chokeStairs);
    expect(heldStairs.movedEncounters).toEqual([]);
    expect(heldStairs.triggeredEncounterId).toBeUndefined();
    expect(heldStairs.floor).toBe(chokeStairs);
    expect(heldStairs.floor.encounters[0]!.pos).toEqual({ x: 6, y: 2 });

    // 2. Congested detour where another idle encounter blocks the only non-POI bypass ->
    // fallback drops ONLY avoidEncounters (keeps avoidStaticPois) so beast never steps onto shrine!
    const congestedShrine = deepFreeze(
      makeSyntheticFloor(
        [
          '#########',
          '#..,.,..#',
          '#..###..#',
          '#..,,,,>#',
          '#########',
        ],
        { x: 1, y: 1 },
        {
          rooms: [
            { id: 0, x: 1, y: 1, width: 2, height: 3, center: { x: 1, y: 2 }, kind: 'spawn' },
            { id: 1, x: 4, y: 1, width: 1, height: 1, center: { x: 4, y: 1 }, kind: 'shrine' },
            { id: 2, x: 6, y: 1, width: 2, height: 3, center: { x: 7, y: 2 }, kind: 'stairs' },
          ],
          shrines: [{ id: 'shrine_top', pos: { x: 4, y: 1 }, claimed: false }],
          encounters: [
            makeEncounter({ id: 'enc_waiter', pos: { x: 5, y: 1 }, aiState: 'chasing' }),
            makeEncounter({
              id: 'enc_blocker',
              pos: { x: 5, y: 3 },
              aiState: 'idle',
              aggroRadius: 0,
            }),
          ],
        },
      ),
    );
    const resCongested = advanceEncounters(congestedShrine);
    expect(resCongested.floor.encounters[0]!.pos).not.toEqual({ x: 4, y: 1 });
    expect(resCongested.floor.encounters[0]!.pos).toEqual({ x: 6, y: 1 });
    expect(validateDungeonFloor(resCongested.floor, MID_RUN_OPTS).ok).toBe(true);

    // 3. Player standing directly on stairsPos -> chasing beast approaches to adjacent tile
    // and engages on next tick without stepping onto stairsPos.
    const playerOnStairs = deepFreeze(
      buildPoiDetourFloor('stairs', {
        playerPos: { x: 6, y: 2 },
        encounterPos: { x: 8, y: 2 },
      }),
    );
    expect(validateDungeonFloor(playerOnStairs, MID_RUN_OPTS).ok).toBe(true);
    const approach1 = advanceEncounters(playerOnStairs);
    expect(approach1.triggeredEncounterId).toBeUndefined();
    expect(approach1.floor.encounters[0]!.pos).toEqual({ x: 7, y: 2 });
    expect(validateDungeonFloor(approach1.floor, MID_RUN_OPTS).ok).toBe(true);

    const approach2 = advanceEncounters(deepFreeze(approach1.floor));
    expect(approach2.triggeredEncounterId).toBe('enc_chaser');
    expect(approach2.movedEncounters).toEqual([]);
    expect(approach2.floor.encounters[0]!.pos).toEqual({ x: 7, y: 2 });
    expect(validateDungeonFloor(approach2.floor, MID_RUN_OPTS).ok).toBe(true);

    // 4. Double active-POI guard: player stands on unclaimed shrine (5,1) while stairsPos (6,1)
    // guards the direct east approach -> beast at (7,1) detours via y=3 to (4,1) and engages
    // from the west without ever touching (6,1) or (5,1).
    const doublePoiFloor = deepFreeze(
      makeSyntheticFloor(
        [
          '###########',
          '#...,.>,..#',
          '#...###...#',
          '#...,,,...#',
          '###########',
        ],
        { x: 5, y: 1 },
        {
          rooms: [
            { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
            { id: 1, x: 5, y: 1, width: 1, height: 1, center: { x: 5, y: 1 }, kind: 'shrine' },
            { id: 2, x: 6, y: 1, width: 1, height: 1, center: { x: 6, y: 1 }, kind: 'stairs' },
            { id: 3, x: 8, y: 1, width: 2, height: 3, center: { x: 9, y: 2 }, kind: 'normal' },
          ],
          shrines: [{ id: 'shrine_player_tile', pos: { x: 5, y: 1 }, claimed: false }],
          encounters: [
            makeEncounter({ id: 'enc_double_poi', pos: { x: 7, y: 1 }, aiState: 'chasing' }),
          ],
        },
      ),
    );
    expect(validateDungeonFloor(doublePoiFloor, MID_RUN_OPTS).errors).toEqual([]);
    let curDouble: DungeonFloor = doublePoiFloor;
    let engagedWest = false;
    for (let tick = 0; tick < 14; tick++) {
      const res = advanceEncounters(deepFreeze(curDouble));
      const pos = res.floor.encounters[0]!.pos;
      expect(pos).not.toEqual({ x: 6, y: 1 });
      expect(pos).not.toEqual({ x: 5, y: 1 });
      expect(validateDungeonFloor(res.floor, MID_RUN_OPTS).errors).toEqual([]);
      curDouble = res.floor;
      if (res.triggeredEncounterId === 'enc_double_poi') {
        expect(pos).toEqual({ x: 4, y: 1 });
        engagedWest = true;
        break;
      }
    }
    expect(engagedWest).toBe(true);

    // 5. Idle -> chasing same-tick POI avoidance & boss routing around stairsPos in a boss room
    const bossFloor = deepFreeze({
      ...buildPoiDetourFloor('stairs', {
        playerPos: { x: 3, y: 2 },
        encounterPos: { x: 7, y: 2 },
      }),
      isBossFloor: true,
      stairsUnlocked: false,
      encounters: [
        makeEncounter({
          id: 'boss_stairs_room',
          speciesId: 'boss_ruin_warden',
          pos: { x: 7, y: 2 },
          tier: 'boss',
          aiState: 'idle',
          aggroRadius: 7,
        }),
      ],
    });
    // Player stands off-center at spawn doorway (3,2) in direct boss LOS so tick 1 wakes the boss.
    expect(validateDungeonFloor(bossFloor, { allowPlayerOutsideSpawn: true }).errors).toEqual([]);
    const bossTick1 = advanceEncounters(bossFloor);
    expect(bossTick1.floor.encounters[0]!.aiState).toBe('chasing');
    expect(bossTick1.floor.encounters[0]!.pos).not.toEqual({ x: 6, y: 2 });
    expect(bossTick1.floor.encounters[0]!.pos).toEqual({ x: 7, y: 1 });
    expect(validateDungeonFloor(bossTick1.floor, MID_RUN_OPTS).errors).toEqual([]);

    // 6. Start-on-POI escape: an encounter already standing on stairsPos can step off cleanly
    const startOnStairs = deepFreeze(
      buildPoiDetourFloor('stairs', {
        playerPos: { x: 3, y: 2 },
        encounterPos: { x: 6, y: 2 },
      }),
    );
    const escaped = advanceEncounters(startOnStairs);
    expect(escaped.floor.encounters[0]!.pos).toEqual({ x: 5, y: 2 });
    expect(validateDungeonFloor(escaped.floor, MID_RUN_OPTS).errors).toEqual([]);
  });

  it('(a3) honors findPath({ avoidStaticPois: true }) across active/spent POIs, endpoints, combined options, and malformed runtime entries', () => {
    const poiPos: Point = { x: 6, y: 2 };
    const start: Point = { x: 7, y: 2 };
    const goal: Point = { x: 3, y: 2 };
    const directPath: readonly Point[] = [
      { x: 7, y: 2 },
      { x: 6, y: 2 },
      { x: 5, y: 2 },
      { x: 4, y: 2 },
      { x: 3, y: 2 },
    ];

    const shrineActive = buildPoiDetourFloor('shrine', {
      shrines: [{ id: 'shrine_fp', pos: poiPos, claimed: false }],
    });
    expect(findPath(shrineActive, start, goal)).toEqual(directPath);
    expect(findPath(shrineActive, start, goal, { avoidStaticPois: false })).toEqual(directPath);

    const detour = findPath(shrineActive, start, goal, { avoidStaticPois: true });
    expect(detour).not.toBeNull();
    expect(detour!.some((p) => p.x === poiPos.x && p.y === poiPos.y)).toBe(false);
    expect(detour![0]).toEqual(start);
    expect(detour![detour!.length - 1]).toEqual(goal);

    // Endpoint passability: start === goal on active POI, start on active POI, goal on active POI
    expect(findPath(shrineActive, poiPos, poiPos, { avoidStaticPois: true })).toEqual([poiPos]);
    expect(findPath(shrineActive, poiPos, goal, { avoidStaticPois: true })).toEqual([
      { x: 6, y: 2 },
      { x: 5, y: 2 },
      { x: 4, y: 2 },
      { x: 3, y: 2 },
    ]);
    expect(findPath(shrineActive, start, poiPos, { avoidStaticPois: true })).toEqual([
      { x: 7, y: 2 },
      { x: 6, y: 2 },
    ]);

    // Once claimed, avoidStaticPois: true takes the direct path across (6,2)
    const shrineClaimed = markShrineClaimed(shrineActive, 'shrine_fp');
    expect(findPath(shrineClaimed, start, goal, { avoidStaticPois: true })).toEqual(directPath);

    // Combined options: avoidEncounters + avoidTraps + avoidStaticPois blocks all 3 lanes:
    // top detour (6,1) has active trap, middle (6,2) has active shrine, bottom (6,3) has encounter ->
    // routes all the way through the y=5 corridor!
    const tripleBlock = buildPoiDetourFloor('shrine', {
      shrines: [{ id: 'shrine_mid_blk', pos: { x: 6, y: 2 }, claimed: false }],
      traps: [makeTrapNode({ id: 'trap_top_blk', pos: { x: 6, y: 1 } })],
      extraEncounters: [
        makeEncounter({ id: 'enc_bot_blk', pos: { x: 6, y: 3 }, aiState: 'idle' }),
      ],
    });
    const longDetour = findPath(tripleBlock, start, goal, {
      avoidEncounters: true,
      ignoreEncounterId: 'enc_chaser',
      avoidTraps: true,
      avoidStaticPois: true,
    });
    expect(longDetour).not.toBeNull();
    expect(longDetour!.some((p) => p.x === 6 && p.y === 1)).toBe(false);
    expect(longDetour!.some((p) => p.x === 6 && p.y === 2)).toBe(false);
    expect(longDetour!.some((p) => p.x === 6 && p.y === 3)).toBe(false);
    expect(longDetour!.some((p) => p.y === 5)).toBe(true);

    // Adversarial out-of-bounds / fractional / array-shaped / non-array POI inputs must never
    // throw or wrap-alias onto (6,2) on width=13 (e.g. (-7, 3) -> 3*13 - 7 = 32 -> (6, 2))!
    const openBase = buildPoiDetourFloor('normal');
    const badPoints: readonly Point[] = [
      { x: -7, y: 3 }, // 3*13 - 7 = 32 === 2*13 + 6 -> (6, 2) if unchecked!
      { x: 19, y: 1 }, // 1*13 + 19 = 32 === (6, 2) if unchecked!
      { x: 6.5, y: 2 },
      { x: Number.NaN, y: 2 },
      Object.assign([6, 2], { x: 6, y: 2 }) as unknown as Point,
    ];
    for (const badPos of badPoints) {
      const poisoned: DungeonFloor = {
        ...openBase,
        stairsPos: badPos,
        shrines: [{ id: 'sh_bad', pos: badPos, claimed: false }],
        sanctuaries: [{ id: 'sa_bad', pos: badPos, used: false }],
        vaults: [{ id: 'v_bad', pos: badPos, opened: false, alertRadius: 3 }],
        altars: [makeAltarNode({ id: 'a_bad', pos: badPos, used: false })],
        eliteTrials: [makeEliteTrialNode({ id: 'et_bad', pos: badPos, resolved: false })],
        traps: [makeTrapNode({ id: 't_bad', pos: badPos })],
      };
      expect(
        findPath(poisoned, start, goal, { avoidTraps: true, avoidStaticPois: true }),
      ).toEqual(directPath);
      const adv = advanceEncounters(poisoned);
      expect(adv.floor.encounters[0]!.pos).toEqual({ x: 6, y: 2 });
    }

    const corruptArraysFloor = {
      ...openBase,
      shrines: {} as unknown as readonly ShrineNode[],
      sanctuaries: [null, 42] as unknown as readonly SanctuaryNode[],
      vaults: [null] as unknown as readonly VaultNode[],
      altars: [null, { id: 'a_null_pos', pos: null, used: false }] as unknown as readonly AltarNode[],
      eliteTrials: [
        null,
        42,
        Object.assign([], { id: 'arr_et', pos: poiPos, resolved: false }),
        { id: 'et_null_pos', pos: null, resolved: false },
      ] as unknown as readonly EliteTrialNode[],
      traps: {} as unknown as readonly TrapNode[],
    };
    expect(
      findPath(corruptArraysFloor, start, goal, { avoidTraps: true, avoidStaticPois: true }),
    ).toEqual(directPath);
    expect(() => advanceEncounters(corruptArraysFloor)).not.toThrow();
    expect(advanceEncounters(corruptArraysFloor).floor.encounters[0]!.pos).toEqual({ x: 6, y: 2 });

    // Sparse/malformed floor.encounters & null/array Point endpoints must never throw TypeError
    const sparseEncountersFloor: DungeonFloor = {
      ...openBase,
      encounters: [
        undefined,
        null,
        42,
        { id: 'enc_null_pos', pos: null, resolved: false, aiState: 'chasing' },
        openBase.encounters[0],
      ] as unknown as readonly EncounterNode[],
    };
    expect(
      findPath(sparseEncountersFloor, start, goal, {
        avoidEncounters: true,
        ignoreEncounterId: 'enc_chaser',
        avoidTraps: true,
        avoidStaticPois: true,
      }),
    ).toEqual(directPath);
    expect(
      findPath(sparseEncountersFloor, start, start, {
        avoidEncounters: true,
        ignoreEncounterId: 'enc_chaser',
      }),
    ).toEqual([start]);
    expect(findPath(openBase, null as unknown as Point, goal)).toBeNull();
    expect(
      findPath(openBase, start, Object.assign([3, 2], { x: 3, y: 2 }) as unknown as Point),
    ).toBeNull();
    const advSparse = advanceEncounters(sparseEncountersFloor);
    expect(advSparse.movedEncounters).toHaveLength(1);
    expect(advSparse.floor.encounters[4]!.pos).toEqual({ x: 6, y: 2 });

    const nonArrayEncountersFloor: DungeonFloor = {
      ...openBase,
      encounters: {} as unknown as readonly EncounterNode[],
    };
    expect(
      findPath(nonArrayEncountersFloor, start, goal, { avoidEncounters: true }),
    ).toEqual(directPath);
    expect(advanceEncounters(nonArrayEncountersFloor).floor).toBe(nonArrayEncountersFloor);
  });

  it('(b) lets chasing encounters step onto spent traps and used/claimed/opened/resolved POIs and validates cleanly mid-run while rejecting in fresh mode', () => {
    const poiPos: Point = { x: 6, y: 2 };
    const spentCases: ReadonlyArray<{
      readonly name: string;
      readonly floor: DungeonFloor;
      readonly expectedFreshCollisionSubstr: string;
    }> = [
      {
        name: 'triggered trap',
        floor: markTrapTriggered(
          buildPoiDetourFloor('normal', {
            traps: [makeTrapNode({ id: 'trap_spent_trig', pos: poiPos })],
          }),
          'trap_spent_trig',
        ),
        expectedFreshCollisionSubstr: 'trap "trap_spent_trig" collides with encounter "enc_chaser"',
      },
      {
        name: 'disarmed trap',
        floor: markTrapDisarmed(
          buildPoiDetourFloor('normal', {
            traps: [makeTrapNode({ id: 'trap_spent_disarm', pos: poiPos })],
          }),
          'trap_spent_disarm',
        ),
        expectedFreshCollisionSubstr: 'trap "trap_spent_disarm" collides with encounter "enc_chaser"',
      },
      {
        name: 'claimed shrine',
        floor: markShrineClaimed(
          buildPoiDetourFloor('shrine', {
            shrines: [{ id: 'shrine_spent', pos: poiPos, claimed: false }],
          }),
          'shrine_spent',
        ),
        expectedFreshCollisionSubstr: 'encounter "enc_chaser" collides with shrine "shrine_spent"',
      },
      {
        name: 'used sanctuary',
        floor: markSanctuaryUsed(
          buildPoiDetourFloor('normal', {
            sanctuaries: [{ id: 'sanc_spent', pos: poiPos, used: false }],
          }),
          'sanc_spent',
        ),
        expectedFreshCollisionSubstr: 'encounter "enc_chaser" collides with sanctuary "sanc_spent"',
      },
      {
        name: 'opened vault',
        floor: markVaultOpened(
          buildPoiDetourFloor('vault', {
            vaults: [{ id: 'vault_spent', pos: poiPos, opened: false, alertRadius: 5 }],
          }),
          'vault_spent',
        ),
        expectedFreshCollisionSubstr: 'encounter "enc_chaser" collides with vault "vault_spent"',
      },
      {
        name: 'used altar',
        floor: markAltarUsed(
          buildPoiDetourFloor('altar', {
            altars: [makeAltarNode({ id: 'altar_spent', pos: poiPos, used: false })],
          }),
          'altar_spent',
        ),
        expectedFreshCollisionSubstr: 'encounter "enc_chaser" collides with altar "altar_spent"',
      },
      {
        name: 'resolved elite trial',
        floor: markEliteTrialResolved(
          buildPoiDetourFloor('elite', {
            eliteTrials: [makeEliteTrialNode({ id: 'trial_spent', pos: poiPos, resolved: false })],
          }),
          'trial_spent',
        ),
        expectedFreshCollisionSubstr:
          'encounter "enc_chaser" collides with elite trial "trial_spent"',
      },
    ];

    for (const tc of spentCases) {
      // Spent POI/trap is freely traversable by advanceEncounters (takes direct shortest path onto (6,2))
      const step = advanceEncounters(deepFreeze(tc.floor));
      expect(step.floor.encounters[0]!.pos, `${tc.name} should step onto spent tile`).toEqual(
        poiPos,
      );

      // Mid-run validation (allowPlayerOutsideSpawn: true) MUST PASS with zero errors
      const midRunVal = validateDungeonFloor(deepFreeze(step.floor), {
        allowPlayerOutsideSpawn: true,
      });
      expect(midRunVal.errors, `${tc.name} mid-run errors`).toEqual([]);
      expect(midRunVal.ok, `${tc.name} mid-run ok`).toBe(true);

      // Default fresh-floor validation (allowPlayerOutsideSpawn: false) MUST STILL REJECT
      const freshVal = validateDungeonFloor(deepFreeze(step.floor));
      expect(freshVal.ok, `${tc.name} fresh mode must reject`).toBe(false);
      expect(
        freshVal.errors.some(
          (e) => e.includes('Entity overlap') && e.includes(tc.expectedFreshCollisionSubstr),
        ),
        `${tc.name} fresh errors missing "${tc.expectedFreshCollisionSubstr}": ${freshVal.errors.join(' | ')}`,
      ).toBe(true);
    }
  });

  it('(c) preserves static-vs-static mutual exclusion (active or spent), rejects encounter on active POIs/traps mid-run, and handles triple-stacks and malformed booleans safely', () => {
    const poiPos: Point = { x: 6, y: 2 };

    // 1. Mid-run MUST STILL REJECT encounter overlapping stairs, any ACTIVE static POI, or ACTIVE trap
    const activeOverlapCases: ReadonlyArray<{
      readonly name: string;
      readonly floor: DungeonFloor;
      readonly expectedSubstr: string;
    }> = [
      {
        name: 'encounter on stairsPos',
        floor: buildPoiDetourFloor('stairs', { encounterPos: poiPos }),
        expectedSubstr: 'encounter "enc_chaser" collides with stairs',
      },
      {
        name: 'encounter on unclaimed shrine',
        floor: buildPoiDetourFloor('shrine', {
          encounterPos: poiPos,
          shrines: [{ id: 'shrine_act', pos: poiPos, claimed: false }],
        }),
        expectedSubstr: 'encounter "enc_chaser" collides with shrine "shrine_act"',
      },
      {
        name: 'encounter on unused sanctuary',
        floor: buildPoiDetourFloor('normal', {
          encounterPos: poiPos,
          sanctuaries: [{ id: 'sanc_act', pos: poiPos, used: false }],
        }),
        expectedSubstr: 'encounter "enc_chaser" collides with sanctuary "sanc_act"',
      },
      {
        name: 'encounter on unopened vault',
        floor: buildPoiDetourFloor('vault', {
          encounterPos: poiPos,
          vaults: [{ id: 'vault_act', pos: poiPos, opened: false, alertRadius: 5 }],
        }),
        expectedSubstr: 'encounter "enc_chaser" collides with vault "vault_act"',
      },
      {
        name: 'encounter on unused altar',
        floor: buildPoiDetourFloor('altar', {
          encounterPos: poiPos,
          altars: [makeAltarNode({ id: 'altar_act', pos: poiPos, used: false })],
        }),
        expectedSubstr: 'encounter "enc_chaser" collides with altar "altar_act"',
      },
      {
        name: 'encounter on unresolved elite trial',
        floor: buildPoiDetourFloor('elite', {
          encounterPos: poiPos,
          eliteTrials: [makeEliteTrialNode({ id: 'trial_act', pos: poiPos, resolved: false })],
        }),
        expectedSubstr: 'encounter "enc_chaser" collides with elite trial "trial_act"',
      },
      {
        name: 'encounter on active trap',
        floor: buildPoiDetourFloor('normal', {
          encounterPos: poiPos,
          traps: [makeTrapNode({ id: 'trap_act', pos: poiPos })],
        }),
        expectedSubstr: 'trap "trap_act" collides with encounter "enc_chaser"',
      },
    ];

    for (const tc of activeOverlapCases) {
      for (const allowPlayerOutsideSpawn of [false, true]) {
        const res = validateDungeonFloor(deepFreeze(tc.floor), { allowPlayerOutsideSpawn });
        expect(
          res.ok,
          `${tc.name} (allow=${String(allowPlayerOutsideSpawn)}) must fail`,
        ).toBe(false);
        expect(
          res.errors.some((e) => e.includes('Entity overlap') && e.includes(tc.expectedSubstr)),
          `${tc.name} (allow=${String(allowPlayerOutsideSpawn)}) missing "${tc.expectedSubstr}" in: ${res.errors.join(' | ')}`,
        ).toBe(true);
      }
    }

    // 1b. Static-vs-static mutual exclusion holds even when BOTH static POIs are spent (fresh & mid-run)
    const spentStaticPair = deepFreeze(
      buildPoiDetourFloor('shrine', {
        shrines: [{ id: 'shrine_spent_pair', pos: poiPos, claimed: true }],
        vaults: [{ id: 'vault_spent_pair', pos: poiPos, opened: true, alertRadius: 5 }],
      }),
    );
    for (const allowPlayerOutsideSpawn of [false, true]) {
      const pairRes = validateDungeonFloor(spentStaticPair, { allowPlayerOutsideSpawn });
      expect(pairRes.ok).toBe(false);
      expect(
        pairRes.errors.some(
          (e) =>
            e.includes('Entity overlap') &&
            e.includes('vault "vault_spent_pair" collides with shrine "shrine_spent_pair"'),
        ),
      ).toBe(true);
    }

    // 2. Triple-stack: spent shrine + spent trap + unresolved encounter on same tile mid-run
    // MUST STILL catch static-vs-static (trap collides with shrine), never masked by encounter or spent flags!
    const tripleSpentFloor = deepFreeze(
      buildPoiDetourFloor('shrine', {
        encounterPos: poiPos,
        shrines: [{ id: 'shrine_triple', pos: poiPos, claimed: true }],
        traps: [
          makeTrapNode({ id: 'trap_triple', pos: poiPos, triggered: true, disarmed: false }),
        ],
      }),
    );
    const tripleSpentMid = validateDungeonFloor(tripleSpentFloor, {
      allowPlayerOutsideSpawn: true,
    });
    expect(tripleSpentMid.ok).toBe(false);
    expect(
      tripleSpentMid.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('trap "trap_triple" collides with shrine "shrine_triple"'),
      ),
    ).toBe(true);
    // And in mid-run must NOT emit spurious encounter-vs-spent errors
    expect(tripleSpentMid.errors.some((e) => e.includes('enc_chaser'))).toBe(false);

    // 3. Triple-stack: spent shrine + ACTIVE trap + unresolved encounter on same tile mid-run
    // MUST catch BOTH static-vs-static (trap vs shrine) AND active trap vs encounter!
    const tripleActiveTrapFloor = deepFreeze(
      buildPoiDetourFloor('shrine', {
        encounterPos: poiPos,
        shrines: [{ id: 'shrine_triple2', pos: poiPos, claimed: true }],
        traps: [makeTrapNode({ id: 'trap_triple_act', pos: poiPos })],
      }),
    );
    const tripleActiveTrapMid = validateDungeonFloor(tripleActiveTrapFloor, {
      allowPlayerOutsideSpawn: true,
    });
    expect(tripleActiveTrapMid.ok).toBe(false);
    expect(
      tripleActiveTrapMid.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('trap "trap_triple_act" collides with shrine "shrine_triple2"'),
      ),
    ).toBe(true);
    expect(
      tripleActiveTrapMid.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('trap "trap_triple_act" collides with encounter "enc_chaser"'),
      ),
    ).toBe(true);

    // 4. Triple-stack: spent shrine + ACTIVE vault + unresolved encounter on same tile mid-run
    // MUST catch BOTH vault vs shrine AND encounter vs active vault!
    const tripleActiveVaultFloor = deepFreeze(
      buildPoiDetourFloor('shrine', {
        encounterPos: poiPos,
        shrines: [{ id: 'shrine_triple3', pos: poiPos, claimed: true }],
        vaults: [{ id: 'vault_triple_act', pos: poiPos, opened: false, alertRadius: 5 }],
      }),
    );
    const tripleActiveVaultMid = validateDungeonFloor(tripleActiveVaultFloor, {
      allowPlayerOutsideSpawn: true,
    });
    expect(tripleActiveVaultMid.ok).toBe(false);
    expect(
      tripleActiveVaultMid.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('vault "vault_triple_act" collides with shrine "shrine_triple3"'),
      ),
    ).toBe(true);
    expect(
      tripleActiveVaultMid.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('encounter "enc_chaser" collides with vault "vault_triple_act"'),
      ),
    ).toBe(true);

    // 5. Two unresolved encounters stacked on a spent shrine mid-run -> STILL catches encounter-vs-encounter!
    const twoEncOnSpent = deepFreeze(
      buildPoiDetourFloor('shrine', {
        encounterPos: poiPos,
        shrines: [{ id: 'shrine_two_enc', pos: poiPos, claimed: true }],
        extraEncounters: [makeEncounter({ id: 'enc_stack', pos: poiPos, aiState: 'idle' })],
      }),
    );
    const twoEncMid = validateDungeonFloor(twoEncOnSpent, { allowPlayerOutsideSpawn: true });
    expect(twoEncMid.ok).toBe(false);
    expect(
      twoEncMid.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('encounter "enc_stack" collides with encounter "enc_chaser"'),
      ),
    ).toBe(true);

    // 6. Player + unresolved encounter stacked on a spent shrine mid-run -> STILL catches encounter-vs-player!
    const playerEncOnSpent = deepFreeze(
      buildPoiDetourFloor('shrine', {
        playerPos: poiPos,
        encounterPos: poiPos,
        shrines: [{ id: 'shrine_player_enc', pos: poiPos, claimed: true }],
      }),
    );
    const playerEncMid = validateDungeonFloor(playerEncOnSpent, {
      allowPlayerOutsideSpawn: true,
    });
    expect(playerEncMid.ok).toBe(false);
    expect(
      playerEncMid.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('encounter "enc_chaser" collides with player'),
      ),
    ).toBe(true);

    // 7. Malformed non-boolean spent flags ('yes', 1) are conservatively treated as ACTIVE
    const malformedAltarFloor = deepFreeze(
      buildPoiDetourFloor('altar', {
        encounterPos: poiPos,
        altars: [
          {
            ...makeAltarNode({ id: 'altar_malformed', pos: poiPos }),
            used: 'yes' as unknown as boolean,
          },
        ],
      }),
    );
    const malformedAltarRes = validateDungeonFloor(malformedAltarFloor, {
      allowPlayerOutsideSpawn: true,
    });
    expect(malformedAltarRes.ok).toBe(false);
    expect(
      malformedAltarRes.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('encounter "enc_chaser" collides with altar "altar_malformed"'),
      ),
    ).toBe(true);

    const malformedTrialFloor = deepFreeze(
      buildPoiDetourFloor('elite', {
        encounterPos: poiPos,
        eliteTrials: [
          {
            ...makeEliteTrialNode({ id: 'trial_malformed', pos: poiPos }),
            resolved: 1 as unknown as boolean,
          },
        ],
      }),
    );
    const malformedTrialRes = validateDungeonFloor(malformedTrialFloor, {
      allowPlayerOutsideSpawn: true,
    });
    expect(malformedTrialRes.ok).toBe(false);
    expect(
      malformedTrialRes.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('encounter "enc_chaser" collides with elite trial "trial_malformed"'),
      ),
    ).toBe(true);

    const malformedTrapFloor = deepFreeze(
      buildPoiDetourFloor('normal', {
        encounterPos: poiPos,
        traps: [
          {
            ...makeTrapNode({ id: 'trap_malformed', pos: poiPos }),
            triggered: 'yes' as unknown as boolean,
          },
        ],
      }),
    );
    const malformedTrapRes = validateDungeonFloor(malformedTrapFloor, {
      allowPlayerOutsideSpawn: true,
    });
    expect(malformedTrapRes.ok).toBe(false);
    expect(
      malformedTrapRes.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('trap "trap_malformed" collides with encounter "enc_chaser"'),
      ),
    ).toBe(true);
  });

  it('(c2) fails closed on corrupted non-boolean POI & trap flags in findPath/advanceEncounters (matching movePlayer) while validateDungeonFloor strictly rejects both non-boolean flags and conservative overlap', () => {
    const poiPos: Point = { x: 6, y: 2 };
    const start: Point = { x: 7, y: 2 };
    const goal: Point = { x: 3, y: 2 };

    const corruptedActiveCases: ReadonlyArray<{
      readonly name: string;
      readonly detourFloor: DungeonFloor;
      readonly overlapFloor: DungeonFloor;
      readonly expectedOverlapSubstr: string;
    }> = [
      {
        name: 'shrine claimed="yes"',
        detourFloor: buildPoiDetourFloor('shrine', {
          shrines: [
            { id: 'sh_bad_str', pos: poiPos, claimed: 'yes' as unknown as boolean },
          ],
        }),
        overlapFloor: buildPoiDetourFloor('shrine', {
          encounterPos: poiPos,
          shrines: [
            { id: 'sh_bad_str', pos: poiPos, claimed: 'yes' as unknown as boolean },
          ],
        }),
        expectedOverlapSubstr: 'encounter "enc_chaser" collides with shrine "sh_bad_str"',
      },
      {
        name: 'sanctuary used=1',
        detourFloor: buildPoiDetourFloor('normal', {
          sanctuaries: [
            { id: 'sanc_bad_num', pos: poiPos, used: 1 as unknown as boolean },
          ],
        }),
        overlapFloor: buildPoiDetourFloor('normal', {
          encounterPos: poiPos,
          sanctuaries: [
            { id: 'sanc_bad_num', pos: poiPos, used: 1 as unknown as boolean },
          ],
        }),
        expectedOverlapSubstr: 'encounter "enc_chaser" collides with sanctuary "sanc_bad_num"',
      },
      {
        name: 'vault opened="yes"',
        detourFloor: buildPoiDetourFloor('vault', {
          vaults: [
            {
              id: 'vault_bad_str',
              pos: poiPos,
              opened: 'yes' as unknown as boolean,
              alertRadius: 5,
            },
          ],
        }),
        overlapFloor: buildPoiDetourFloor('vault', {
          encounterPos: poiPos,
          vaults: [
            {
              id: 'vault_bad_str',
              pos: poiPos,
              opened: 'yes' as unknown as boolean,
              alertRadius: 5,
            },
          ],
        }),
        expectedOverlapSubstr: 'encounter "enc_chaser" collides with vault "vault_bad_str"',
      },
      {
        name: 'altar used=1',
        detourFloor: buildPoiDetourFloor('altar', {
          altars: [
            {
              ...makeAltarNode({ id: 'altar_bad_num', pos: poiPos }),
              used: 1 as unknown as boolean,
            },
          ],
        }),
        overlapFloor: buildPoiDetourFloor('altar', {
          encounterPos: poiPos,
          altars: [
            {
              ...makeAltarNode({ id: 'altar_bad_num', pos: poiPos }),
              used: 1 as unknown as boolean,
            },
          ],
        }),
        expectedOverlapSubstr: 'encounter "enc_chaser" collides with altar "altar_bad_num"',
      },
      {
        name: 'eliteTrial resolved="yes"',
        detourFloor: buildPoiDetourFloor('elite', {
          eliteTrials: [
            {
              ...makeEliteTrialNode({ id: 'trial_bad_str', pos: poiPos }),
              resolved: 'yes' as unknown as boolean,
            },
          ],
        }),
        overlapFloor: buildPoiDetourFloor('elite', {
          encounterPos: poiPos,
          eliteTrials: [
            {
              ...makeEliteTrialNode({ id: 'trial_bad_str', pos: poiPos }),
              resolved: 'yes' as unknown as boolean,
            },
          ],
        }),
        expectedOverlapSubstr: 'encounter "enc_chaser" collides with elite trial "trial_bad_str"',
      },
      {
        name: 'eliteTrial resolved=undefined',
        detourFloor: buildPoiDetourFloor('elite', {
          eliteTrials: [
            {
              ...makeEliteTrialNode({ id: 'trial_missing_res', pos: poiPos }),
              resolved: undefined as unknown as boolean,
            },
          ],
        }),
        overlapFloor: buildPoiDetourFloor('elite', {
          encounterPos: poiPos,
          eliteTrials: [
            {
              ...makeEliteTrialNode({ id: 'trial_missing_res', pos: poiPos }),
              resolved: undefined as unknown as boolean,
            },
          ],
        }),
        expectedOverlapSubstr:
          'encounter "enc_chaser" collides with elite trial "trial_missing_res"',
      },
      {
        name: 'trap triggered="yes" disarmed=false',
        detourFloor: buildPoiDetourFloor('normal', {
          traps: [
            {
              ...makeTrapNode({ id: 'trap_bad_trig', pos: poiPos }),
              triggered: 'yes' as unknown as boolean,
              disarmed: false,
            },
          ],
        }),
        overlapFloor: buildPoiDetourFloor('normal', {
          encounterPos: poiPos,
          traps: [
            {
              ...makeTrapNode({ id: 'trap_bad_trig', pos: poiPos }),
              triggered: 'yes' as unknown as boolean,
              disarmed: false,
            },
          ],
        }),
        expectedOverlapSubstr: 'trap "trap_bad_trig" collides with encounter "enc_chaser"',
      },
      {
        name: 'trap triggered=false disarmed=1',
        detourFloor: buildPoiDetourFloor('normal', {
          traps: [
            {
              ...makeTrapNode({ id: 'trap_bad_disarm', pos: poiPos }),
              triggered: false,
              disarmed: 1 as unknown as boolean,
            },
          ],
        }),
        overlapFloor: buildPoiDetourFloor('normal', {
          encounterPos: poiPos,
          traps: [
            {
              ...makeTrapNode({ id: 'trap_bad_disarm', pos: poiPos }),
              triggered: false,
              disarmed: 1 as unknown as boolean,
            },
          ],
        }),
        expectedOverlapSubstr: 'trap "trap_bad_disarm" collides with encounter "enc_chaser"',
      },
    ];

    for (const tc of corruptedActiveCases) {
      const path = findPath(tc.detourFloor, start, goal, {
        avoidTraps: true,
        avoidStaticPois: true,
      });
      expect(path, `${tc.name}: findPath must traverse corrupted-flag POI/trap`).not.toBeNull();
      expect(
        path !== null && path.some((p) => p.x === poiPos.x && p.y === poiPos.y),
        `${tc.name}: findPath must fail closed (no ghost-wall detour) on corrupted-flag POI/trap`,
      ).toBe(true);

      const adv = advanceEncounters(deepFreeze(tc.detourFloor));
      const chaserAfter = adv.floor.encounters[0];
      expect(chaserAfter, `${tc.name}: chaser encounter present`).toBeDefined();
      expect(
        chaserAfter?.pos,
        `${tc.name}: advanceEncounters must step straight through corrupted-flag POI/trap (matching movePlayer)`,
      ).toEqual(poiPos);

      const val = validateDungeonFloor(deepFreeze(tc.overlapFloor), {
        allowPlayerOutsideSpawn: true,
      });
      expect(val.ok, `${tc.name}: validator must reject corrupted-flag overlap`).toBe(false);
      expect(
        val.errors.some((e) => e.includes('non-boolean')),
        `${tc.name}: validator must explicitly reject non-boolean flag: ${val.errors.join(' | ')}`,
      ).toBe(true);
      expect(
        val.errors.some(
          (e) => e.includes('Entity overlap') && e.includes(tc.expectedOverlapSubstr),
        ),
        `${tc.name}: validator errors missing "${tc.expectedOverlapSubstr}": ${val.errors.join(' | ')}`,
      ).toBe(true);
    }

    // Converse parity: trap with triggered === true and corrupted disarmed === 'bogus'
    // is inactive in movement.ts (triggered === false && disarmed === false is false)
    // and treated as spent in validator occupancy (no encounter-vs-trap overlap error),
    // while validator still rejects the non-boolean disarmed flag itself.
    const triggeredCorruptDisarm = deepFreeze(
      buildPoiDetourFloor('normal', {
        traps: [
          {
            ...makeTrapNode({ id: 'trap_trig_true', pos: poiPos }),
            triggered: true,
            disarmed: 'bogus' as unknown as boolean,
          },
        ],
      }),
    );
    const advSpentTrap = advanceEncounters(triggeredCorruptDisarm);
    expect(advSpentTrap.floor.encounters[0]?.pos).toEqual(poiPos);
    const valSpentTrap = validateDungeonFloor(advSpentTrap.floor, {
      allowPlayerOutsideSpawn: true,
    });
    expect(valSpentTrap.ok).toBe(false);
    expect(valSpentTrap.errors.some((e) => e.includes('non-boolean disarmed'))).toBe(true);
    expect(valSpentTrap.errors.some((e) => e.includes('Entity overlap'))).toBe(false);
  });

  it('(d1) allows mid-run chasing boss inside an elite room (seed=80995 3F, seed=351810 5F, seed=461261 3F & multi-elite/trap layouts) while still rejecting a boss trapped behind an elite room', () => {
    // 1. Reproduce the 3 exact generated seeds where a chasing boss legitimately enters an elite room
    const reproCases: ReadonlyArray<{
      readonly seed: number;
      readonly floorIndex: number;
      readonly useFloorProfile: boolean;
      readonly resolveAtTick10: boolean;
    }> = [
      { seed: 80995, floorIndex: 3, useFloorProfile: false, resolveAtTick10: true },
      // Replaced seed 41 whose Step 6 sole-doorway guard shifted under Audit 0358735e #3;
      // seed 51 exercises the identical 5F profile chasing-boss-enters-elite-room path.
      { seed: 51, floorIndex: 5, useFloorProfile: true, resolveAtTick10: false },
      { seed: 461261, floorIndex: 3, useFloorProfile: false, resolveAtTick10: true },
    ];

    for (const rc of reproCases) {
      const generated = generateDungeonFloor(createTestRng(rc.seed), {
        floorIndex: rc.floorIndex,
        useFloorProfile: rc.useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
        includeTraps: true,
      });
      expect(validateDungeonFloor(deepFreeze(generated)).errors).toEqual([]);

      let cur: DungeonFloor = {
        ...generated,
        encounters: generated.encounters.map((enc) => ({
          ...enc,
          aiState: 'chasing' as const,
        })),
      };
      let bossEnteredElite = false;

      for (let tick = 0; tick < 30; tick++) {
        if (rc.resolveAtTick10 && tick === 10) {
          if (cur.shrines[0] !== undefined) cur = markShrineClaimed(cur, cur.shrines[0].id);
          if (cur.sanctuaries?.[0] !== undefined) cur = markSanctuaryUsed(cur, cur.sanctuaries[0].id);
          if (cur.vaults?.[0] !== undefined) cur = markVaultOpened(cur, cur.vaults[0].id);
          if (cur.altars?.[0] !== undefined) cur = markAltarUsed(cur, cur.altars[0].id);
          if (cur.eliteTrials?.[0] !== undefined) cur = markEliteTrialResolved(cur, cur.eliteTrials[0].id);
          if (cur.traps?.[0] !== undefined) cur = markTrapTriggered(cur, cur.traps[0].id);
        }
        const adv = advanceEncounters(cur);
        cur = adv.floor;

        const valMid = validateDungeonFloor(cur, MID_RUN_OPTS);
        expect(valMid.errors, `seed=${rc.seed} F${rc.floorIndex} tick=${tick}`).toEqual([]);
        expect(valMid.ok, `seed=${rc.seed} F${rc.floorIndex} tick=${tick}`).toBe(true);

        const boss = cur.encounters.find((e) => e.tier === 'boss' && !e.resolved);
        const eliteRooms = cur.rooms.filter((r) => r.kind === 'elite');
        if (
          !bossEnteredElite &&
          boss !== undefined &&
          eliteRooms.some((er) => pointInRoom(boss.pos, er))
        ) {
          bossEnteredElite = true;

          // Fresh mode and partial-flag modes MUST STILL REJECT a boss inside an elite room!
          expect(validateDungeonFloor(cur).ok).toBe(false);
          const bossOutsideOnly = validateDungeonFloor(cur, {
            allowBossOutsideStairs: true,
            allowEncountersInSpawn: true,
          });
          expect(bossOutsideOnly.ok).toBe(false);
          expect(
            bossOutsideOnly.errors.some(
              (e) => e.includes('Elite room #') && e.includes('unresolved boss encounter'),
            ),
          ).toBe(true);
          expect(
            validateDungeonFloor(cur, {
              allowPlayerOutsideSpawn: true,
              allowEncountersInSpawn: true,
            }).ok,
          ).toBe(false);
        }

        if (adv.triggeredEncounterId !== undefined) {
          cur = markEncounterResolved(cur, adv.triggeredEncounterId);
        }
      }

      expect(bossEnteredElite).toBe(true);
    }

    // 2. Boss trapped in a SEPARATE non-elite room behind an elite room MUST STILL FAIL even under MID_RUN_OPTS!
    const trappedBehindEliteRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'stairs' },
      { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'elite' },
      { id: 3, x: 5, y: 5, width: 5, height: 3, center: { x: 7, y: 6 }, kind: 'normal' },
    ];
    const trappedBossFloor: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(
        [
          '###########',
          '#...#.....#',
          '#...,...>.#',
          '#...#.....#',
          '##,########',
          '#...#.....#',
          '#...,.....#',
          '#...#.....#',
          '###########',
        ],
        { x: 2, y: 2 },
        {
          isBossFloor: true,
          stairsUnlocked: false,
          rooms: trappedBehindEliteRooms,
          encounters: [
            makeEncounter({
              id: 'boss_trapped_behind_elite',
              speciesId: 'boss_ruin_warden',
              pos: { x: 7, y: 6 },
              tier: 'boss',
              aiState: 'chasing',
            }),
          ],
        },
      ),
      eliteTrials: [makeEliteTrialNode({ id: 'et_gate_boss', pos: { x: 2, y: 6 } })],
    });
    const trappedBossMid = validateDungeonFloor(trappedBossFloor, MID_RUN_OPTS);
    expect(trappedBossMid.ok).toBe(false);
    expect(
      trappedBossMid.errors.some(
        (e) =>
          e.includes('Elite room #2') &&
          e.includes('unresolved boss encounter "boss_trapped_behind_elite"'),
      ),
    ).toBe(true);

    // 3. Optional elite room with active trap elsewhere:
    // (a) Mobile boss INSIDE the optional elite room passes MID_RUN_OPTS (exercises joint trap+elite loop too!)
    const optionalEliteGrid = [
      '###########',
      '#...#.....#',
      '#...,...>.#',
      '#...#.....#',
      '##,####,###',
      '#...#.....#',
      '#...,.....#',
      '#...#.....#',
      '###########',
    ] as const;
    const bossInsideEliteWithTrap: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(optionalEliteGrid, { x: 2, y: 2 }, {
        isBossFloor: true,
        stairsUnlocked: false,
        rooms: trappedBehindEliteRooms,
        encounters: [
          makeEncounter({
            id: 'boss_in_elite_with_trap',
            speciesId: 'boss_ruin_warden',
            pos: { x: 1, y: 6 },
            tier: 'boss',
            aiState: 'chasing',
          }),
        ],
      }),
      eliteTrials: [makeEliteTrialNode({ id: 'et_opt_1', pos: { x: 2, y: 6 } })],
      traps: [makeTrapNode({ id: 'trap_side_link', pos: { x: 4, y: 6 } })],
    });
    expect(validateDungeonFloor(bossInsideEliteWithTrap, MID_RUN_OPTS).errors).toEqual([]);
    expect(validateDungeonFloor(bossInsideEliteWithTrap, { allowBossOutsideStairs: true }).ok).toBe(
      false,
    );

    // (b) Boss in Room #3 whose SOLE non-elite bypass (7,4) has an active trap -> STILL FAILS under MID_RUN_OPTS!
    const bossJointTrapEliteBlocked: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(optionalEliteGrid, { x: 2, y: 2 }, {
        isBossFloor: true,
        stairsUnlocked: false,
        rooms: trappedBehindEliteRooms,
        encounters: [
          makeEncounter({
            id: 'boss_joint_trap_blocked',
            speciesId: 'boss_ruin_warden',
            pos: { x: 7, y: 6 },
            tier: 'boss',
            aiState: 'chasing',
          }),
        ],
      }),
      eliteTrials: [makeEliteTrialNode({ id: 'et_opt_2', pos: { x: 2, y: 6 } })],
      traps: [makeTrapNode({ id: 'trap_sole_bypass', pos: { x: 7, y: 4 } })],
    });
    const bossJointTrapRes = validateDungeonFloor(bossJointTrapEliteBlocked, MID_RUN_OPTS);
    expect(bossJointTrapRes.ok).toBe(false);
    expect(
      bossJointTrapRes.errors.some(
        (e) =>
          e.includes('Trap-free & non-elite bypass violation') &&
          e.includes('unresolved boss encounter "boss_joint_trap_blocked"'),
      ),
    ).toBe(true);

    // (c) Mobile boss standing on a SPENT trap mid-run passes MID_RUN_OPTS and fails fresh mode
    const bossOnSpentTrap: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(optionalEliteGrid, { x: 2, y: 2 }, {
        isBossFloor: true,
        stairsUnlocked: false,
        rooms: trappedBehindEliteRooms,
        encounters: [
          makeEncounter({
            id: 'boss_on_spent_trap',
            speciesId: 'boss_ruin_warden',
            pos: { x: 1, y: 6 },
            tier: 'boss',
            aiState: 'chasing',
          }),
        ],
      }),
      eliteTrials: [makeEliteTrialNode({ id: 'et_opt_3', pos: { x: 2, y: 6 } })],
      traps: [makeTrapNode({ id: 'trap_spent_boss', pos: { x: 1, y: 6 }, triggered: true })],
    });
    expect(validateDungeonFloor(bossOnSpentTrap, MID_RUN_OPTS).errors).toEqual([]);
    expect(validateDungeonFloor(bossOnSpentTrap, { allowBossOutsideStairs: true }).ok).toBe(false);

    // 4. Multi-elite (2 elite rooms) joint loop parity:
    const twoEliteRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
      { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'elite' },
      { id: 3, x: 9, y: 5, width: 3, height: 3, center: { x: 10, y: 6 }, kind: 'elite' },
      { id: 4, x: 1, y: 9, width: 11, height: 3, center: { x: 6, y: 10 }, kind: 'normal' },
    ];
    // (a) Boss in Room #4 jointly blocked by parallel Elite #2 & Elite #3 -> MUST FAIL even under MID_RUN_OPTS!
    const twoEliteJointBlockedBoss: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(
        [
          '#############',
          '#...#####...#',
          '#...,,,,,..>#',
          '#...#####...#',
          '##,#######,##',
          '#...#####...#',
          '#...#####...#',
          '#...#####...#',
          '##,#######,##',
          '#...........#',
          '#...........#',
          '#...........#',
          '#############',
        ],
        { x: 2, y: 2 },
        {
          isBossFloor: true,
          stairsUnlocked: false,
          rooms: twoEliteRooms,
          encounters: [
            makeEncounter({
              id: 'boss_two_elite_blocked',
              speciesId: 'boss_ruin_warden',
              pos: { x: 6, y: 10 },
              tier: 'boss',
              aiState: 'chasing',
            }),
          ],
        },
      ),
      eliteTrials: [
        makeEliteTrialNode({ id: 'et_left', pos: { x: 2, y: 6 } }),
        makeEliteTrialNode({ id: 'et_right', pos: { x: 10, y: 6 } }),
      ],
    });
    const twoEliteBlockedRes = validateDungeonFloor(twoEliteJointBlockedBoss, MID_RUN_OPTS);
    expect(twoEliteBlockedRes.ok).toBe(false);
    expect(
      twoEliteBlockedRes.errors.some(
        (e) =>
          e.includes('Elite rooms (#2, #3) jointly block') &&
          e.includes('unresolved boss encounter "boss_two_elite_blocked"'),
      ),
    ).toBe(true);

    // (b) With central bypass corridor (x=6, y=3..8), mobile boss INSIDE Elite #3 passes MID_RUN_OPTS
    // across individual, joint multi-elite, AND joint trap+elite checks!
    const twoEliteBypassWithBossInside: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(
        [
          '#############',
          '#...#####...#',
          '#...,,,,,..>#',
          '#...##,##...#',
          '##,###,###,##',
          '#...##,##...#',
          '#...##,##...#',
          '#...##,##...#',
          '##,###,###,##',
          '#...........#',
          '#...........#',
          '#...........#',
          '#############',
        ],
        { x: 2, y: 2 },
        {
          isBossFloor: true,
          stairsUnlocked: false,
          rooms: twoEliteRooms,
          encounters: [
            makeEncounter({
              id: 'boss_inside_elite_3',
              speciesId: 'boss_ruin_warden',
              pos: { x: 9, y: 6 },
              tier: 'boss',
              aiState: 'chasing',
            }),
          ],
        },
      ),
      eliteTrials: [
        makeEliteTrialNode({ id: 'et_left_opt', pos: { x: 2, y: 6 } }),
        makeEliteTrialNode({ id: 'et_right_opt', pos: { x: 10, y: 6 } }),
      ],
      traps: [makeTrapNode({ id: 'trap_two_elite_side', pos: { x: 2, y: 8 } })],
    });
    expect(validateDungeonFloor(twoEliteBypassWithBossInside, MID_RUN_OPTS).errors).toEqual([]);
    expect(
      validateDungeonFloor(twoEliteBypassWithBossInside, { allowBossOutsideStairs: true }).ok,
    ).toBe(false);

    // 5. Multi-elite chain (Spawn #0 -> Elite #2 -> Elite #3) with mobile boss inside Elite #3:
    // Elite #2 MUST still report blocking BOTH room #3 (elite) and the boss, while Elite #3
    // does NOT emit a spurious self-blocking error on the boss standing inside it.
    const chainEliteRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'stairs' },
      { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'elite' },
      { id: 3, x: 5, y: 5, width: 5, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
    ];
    const chainEliteBossFloor: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(
        [
          '###########',
          '#...#.....#',
          '#...,...>.#',
          '#...#.....#',
          '##,########',
          '#...#.....#',
          '#...,.....#',
          '#...#.....#',
          '###########',
        ],
        { x: 2, y: 2 },
        {
          isBossFloor: true,
          stairsUnlocked: false,
          rooms: chainEliteRooms,
          encounters: [
            makeEncounter({
              id: 'boss_chain_elite3',
              speciesId: 'boss_ruin_warden',
              pos: { x: 6, y: 6 },
              tier: 'boss',
              aiState: 'chasing',
            }),
          ],
        },
      ),
      eliteTrials: [
        makeEliteTrialNode({ id: 'et_chain_2', pos: { x: 2, y: 6 } }),
        makeEliteTrialNode({ id: 'et_chain_3', pos: { x: 8, y: 6 } }),
      ],
    });
    const chainRes = validateDungeonFloor(chainEliteBossFloor, MID_RUN_OPTS);
    expect(chainRes.ok).toBe(false);
    expect(
      chainRes.errors.some(
        (e) =>
          e.includes('Elite room #2 blocks') &&
          e.includes('unresolved boss encounter "boss_chain_elite3"'),
      ),
    ).toBe(true);
    expect(
      chainRes.errors.some(
        (e) => e.includes('Elite room #2 blocks') && e.includes('room #3 (elite)'),
      ),
    ).toBe(true);
    expect(chainRes.errors.some((e) => e.includes('Elite room #3 blocks'))).toBe(false);

    // 6. switchedBypassOrigin (playerPos on active trap) + isMidRunMobileBoss interaction:
    // (a) Positive: player stands on optional active trap while mobile boss stands in optional Elite #2 -> PASS
    const playerOnTrapBossInElite: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(optionalEliteGrid, { x: 4, y: 6 }, {
        isBossFloor: true,
        stairsUnlocked: false,
        rooms: trappedBehindEliteRooms,
        encounters: [
          makeEncounter({
            id: 'boss_switched_ok',
            speciesId: 'boss_ruin_warden',
            pos: { x: 1, y: 6 },
            tier: 'boss',
            aiState: 'chasing',
          }),
        ],
      }),
      eliteTrials: [makeEliteTrialNode({ id: 'et_sw_ok', pos: { x: 2, y: 6 } })],
      traps: [makeTrapNode({ id: 'trap_sw_ok', pos: { x: 4, y: 6 } })],
    });
    expect(validateDungeonFloor(playerOnTrapBossInElite, MID_RUN_OPTS).errors).toEqual([]);

    // (b) Negative: player stands on active trap sealing the sole non-elite bypass while boss is in Room #3 -> FAIL
    const playerOnTrapBossTrapped: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(optionalEliteGrid, { x: 7, y: 4 }, {
        isBossFloor: true,
        stairsUnlocked: false,
        rooms: trappedBehindEliteRooms,
        encounters: [
          makeEncounter({
            id: 'boss_switched_bad',
            speciesId: 'boss_ruin_warden',
            pos: { x: 7, y: 6 },
            tier: 'boss',
            aiState: 'chasing',
          }),
        ],
      }),
      eliteTrials: [makeEliteTrialNode({ id: 'et_sw_bad', pos: { x: 2, y: 6 } })],
      traps: [makeTrapNode({ id: 'trap_sw_bad', pos: { x: 7, y: 4 } })],
    });
    const swBadRes = validateDungeonFloor(playerOnTrapBossTrapped, MID_RUN_OPTS);
    expect(swBadRes.ok).toBe(false);
    expect(
      swBadRes.errors.some(
        (e) =>
          e.includes('Trap-free & non-elite bypass violation') &&
          e.includes('unresolved boss encounter "boss_switched_bad"'),
      ),
    ).toBe(true);

    // 7. Mobile boss inside Elite #2 sealed behind an active trap MUST still fail trap-free bypass under MID_RUN_OPTS
    const bossInTrapSealedElite: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(
        [
          '###########',
          '#...#.....#',
          '#...,...>.#',
          '#...#.....#',
          '##,####,###',
          '#...#.....#',
          '#...#.....#',
          '#...#.....#',
          '###########',
        ],
        { x: 2, y: 2 },
        {
          isBossFloor: true,
          stairsUnlocked: false,
          rooms: trappedBehindEliteRooms,
          encounters: [
            makeEncounter({
              id: 'boss_elite_trap_sealed',
              speciesId: 'boss_ruin_warden',
              pos: { x: 1, y: 6 },
              tier: 'boss',
              aiState: 'chasing',
            }),
          ],
        },
      ),
      eliteTrials: [makeEliteTrialNode({ id: 'et_trap_sealed', pos: { x: 2, y: 6 } })],
      traps: [makeTrapNode({ id: 'trap_seals_elite', pos: { x: 2, y: 4 } })],
    });
    const sealedRes = validateDungeonFloor(bossInTrapSealedElite, MID_RUN_OPTS);
    expect(sealedRes.ok).toBe(false);
    expect(
      sealedRes.errors.some(
        (e) =>
          e.includes('Trap-free bypass violation') &&
          e.includes('unresolved boss encounter "boss_elite_trap_sealed"'),
      ),
    ).toBe(true);

    // 8. Mobile boss directly on RESOLVED vs UNRESOLVED elite trial tile inside optional Elite #2
    const bossOnResolvedTrial: DungeonFloor = deepFreeze({
      ...makeSyntheticFloor(optionalEliteGrid, { x: 2, y: 2 }, {
        isBossFloor: true,
        stairsUnlocked: false,
        rooms: trappedBehindEliteRooms,
        encounters: [
          makeEncounter({
            id: 'boss_on_res_trial',
            speciesId: 'boss_ruin_warden',
            pos: { x: 2, y: 6 },
            tier: 'boss',
            aiState: 'chasing',
          }),
        ],
      }),
      eliteTrials: [
        makeEliteTrialNode({ id: 'et_resolved_tile', pos: { x: 2, y: 6 }, resolved: true }),
      ],
    });
    expect(validateDungeonFloor(bossOnResolvedTrial, MID_RUN_OPTS).errors).toEqual([]);
    expect(validateDungeonFloor(bossOnResolvedTrial).ok).toBe(false);

    const bossOnUnresolvedTrial: DungeonFloor = deepFreeze({
      ...bossOnResolvedTrial,
      eliteTrials: [
        makeEliteTrialNode({ id: 'et_unresolved_tile', pos: { x: 2, y: 6 }, resolved: false }),
      ],
    });
    const unresTrialRes = validateDungeonFloor(bossOnUnresolvedTrial, MID_RUN_OPTS);
    expect(unresTrialRes.ok).toBe(false);
    expect(
      unresTrialRes.errors.some(
        (e) =>
          e.includes('Entity overlap') &&
          e.includes('unresolved boss encounter "boss_on_res_trial" collides with elite trial "et_unresolved_tile"'),
      ),
    ).toBe(true);
  });

  it('(d) 250-floor (50 seeds x 5 floors x 25 ticks) mid-run chase + player movement + POI resolution fuzz preserves 100% validateDungeonFloor(ok === true) and 0 active-POI/trap overlaps', () => {
    const DIRS: readonly Direction[] = ['up', 'right', 'down', 'left'];
    let totalTicks = 0;
    let totalMoves = 0;
    let totalPlayerMoves = 0;
    let rawPathsCrossingStaticPois = 0;
    let floorsWithAllFeatures = 0;
    let bossInsideEliteCount = 0;
    const violations: string[] = [];

    const markActiveForbiddenMask = (f: DungeonFloor, mask: Uint8Array): void => {
      mask.fill(0);
      const w = f.width;
      mask[f.stairsPos.y * w + f.stairsPos.x] = 1;
      for (const sh of f.shrines) {
        if (sh.claimed !== true) mask[sh.pos.y * w + sh.pos.x] = 1;
      }
      for (const sa of f.sanctuaries ?? []) {
        if (sa.used !== true) mask[sa.pos.y * w + sa.pos.x] = 1;
      }
      for (const v of f.vaults ?? []) {
        if (v.opened !== true) mask[v.pos.y * w + v.pos.x] = 1;
      }
      for (const a of f.altars ?? []) {
        if (a.used !== true) mask[a.pos.y * w + a.pos.x] = 1;
      }
      for (const et of f.eliteTrials ?? []) {
        if (et.resolved !== true) mask[et.pos.y * w + et.pos.x] = 1;
      }
      for (const tr of f.traps ?? []) {
        if (tr.triggered !== true && tr.disarmed !== true) {
          mask[tr.pos.y * w + tr.pos.x] = 1;
        }
      }
    };

    for (let s = 0; s < 50; s++) {
      for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
        const seed = (s + 1) * 10007 + floorIndex * 313;
        const stepRng = createTestRng(seed ^ 0x9e3779b9);
        const generated = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile: s % 2 === 0,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        });

        const freshVal = validateDungeonFloor(s < 3 ? deepFreeze(generated) : generated);
        if (!freshVal.ok || freshVal.errors.length > 0) {
          violations.push(`seed=${seed} F${floorIndex} fresh: ${freshVal.errors.join(' | ')}`);
        }

        if (
          generated.shrines.length > 0 &&
          (generated.vaults?.length ?? 0) > 0 &&
          (generated.altars?.length ?? 0) > 0 &&
          (generated.eliteTrials?.length ?? 0) > 0 &&
          (generated.traps?.length ?? 0) > 0
        ) {
          floorsWithAllFeatures++;
        }

        const w = generated.width;
        const tileCount = w * generated.height;
        const forbiddenMask = new Uint8Array(tileCount);
        const encSeenMask = new Uint8Array(tileCount);
        markActiveForbiddenMask(generated, forbiddenMask);
        if (s < 10) {
          for (const enc of generated.encounters) {
            const raw = findPath(generated, enc.pos, generated.playerPos);
            if (raw !== null && raw.some((p) => forbiddenMask[p.y * w + p.x] === 1)) {
              rawPathsCrossingStaticPois++;
            }
          }
        }

        const eliteRooms = generated.rooms.filter((r) => r.kind === 'elite');
        // Synthetic map-wide chase fuzz harness: set aggroRadius to cover the full
        // grid so all encounters remain actively chasing (>5,000 steps) while
        // exercising active static POI/trap avoidance under the distance leash.
        const fuzzFullMapAggroRadius = generated.width + generated.height;
        let current: DungeonFloor = {
          ...generated,
          encounters: generated.encounters.map((enc) => ({
            ...enc,
            aiState: 'chasing' as const,
            aggroRadius: fuzzFullMapAggroRadius,
          })),
        };
        let lastValidatedFloor: DungeonFloor | null = null;

        for (let tick = 0; tick < 25; tick++) {
          let poiOrTrapChanged = false;
          // Exercise both moving-player and static-player chase trajectories
          if (s % 2 === 0 || tick >= 12) {
            const startDir = stepRng.nextInt(0, 3);
            for (let d = 0; d < 4; d++) {
              const dir = DIRS[(startDir + d) % 4]!;
              const mv = movePlayer(current, dir);
              if (mv.outcome === 'encounter' && mv.encounterId !== undefined) {
                current = markEncounterResolved(current, mv.encounterId);
                break;
              }
              if (mv.moved) {
                totalPlayerMoves++;
                current = mv.floor;
                if (mv.outcome === 'shrine' && mv.shrineId !== undefined) {
                  current = markShrineClaimed(current, mv.shrineId);
                  poiOrTrapChanged = true;
                } else if (mv.outcome === 'sanctuary' && mv.sanctuaryId !== undefined) {
                  current = markSanctuaryUsed(current, mv.sanctuaryId);
                  poiOrTrapChanged = true;
                } else if (mv.outcome === 'vault' && mv.vaultId !== undefined) {
                  current = markVaultOpened(current, mv.vaultId);
                  poiOrTrapChanged = true;
                } else if (mv.outcome === 'altar' && mv.altarId !== undefined) {
                  current = markAltarUsed(current, mv.altarId);
                  poiOrTrapChanged = true;
                } else if (mv.outcome === 'elite_trial' && mv.eliteTrialId !== undefined) {
                  current = markEliteTrialResolved(current, mv.eliteTrialId);
                  poiOrTrapChanged = true;
                } else if (mv.outcome === 'trap' && mv.trapId !== undefined) {
                  current =
                    tick % 2 === 0
                      ? markTrapTriggered(current, mv.trapId)
                      : markTrapDisarmed(current, mv.trapId);
                  poiOrTrapChanged = true;
                }
                break;
              }
            }
          }

          // Halfway through, resolve POIs/traps on alternating seeds to exercise mixed active+spent states
          if (tick === 10 && s % 2 === 1) {
            if (current.shrines[0] !== undefined) {
              current = markShrineClaimed(current, current.shrines[0].id);
            }
            if (current.sanctuaries?.[0] !== undefined) {
              current = markSanctuaryUsed(current, current.sanctuaries[0].id);
            }
            if (current.vaults?.[0] !== undefined) {
              current = markVaultOpened(current, current.vaults[0].id);
            }
            if (current.altars?.[0] !== undefined) {
              current = markAltarUsed(current, current.altars[0].id);
            }
            if (current.eliteTrials?.[0] !== undefined) {
              current = markEliteTrialResolved(current, current.eliteTrials[0].id);
            }
            if (current.traps?.[0] !== undefined) {
              current = markTrapTriggered(current, current.traps[0].id);
            }
            poiOrTrapChanged = true;
          }

          const adv = advanceEncounters(s < 2 && tick === 0 ? deepFreeze(current) : current);
          totalTicks++;
          totalMoves += adv.movedEncounters.length;
          current = adv.floor;

          if (poiOrTrapChanged) {
            markActiveForbiddenMask(current, forbiddenMask);
          }
          encSeenMask.fill(0);
          const pIdx = current.playerPos.y * w + current.playerPos.x;
          for (const enc of current.encounters) {
            if (enc.resolved) continue;
            const eIdx = enc.pos.y * w + enc.pos.x;
            if (forbiddenMask[eIdx] === 1) {
              violations.push(
                `seed=${seed} F${floorIndex} tick=${tick} enc=${enc.id} landed on active POI/trap at (${enc.pos.x},${enc.pos.y})`,
              );
            }
            if (eIdx === pIdx) {
              violations.push(
                `seed=${seed} F${floorIndex} tick=${tick} enc=${enc.id} overlapped player at (${enc.pos.x},${enc.pos.y})`,
              );
            }
            if (encSeenMask[eIdx] === 1) {
              violations.push(
                `seed=${seed} F${floorIndex} tick=${tick} enc=${enc.id} stacked on another encounter at (${enc.pos.x},${enc.pos.y})`,
              );
            }
            encSeenMask[eIdx] = 1;

            if (enc.tier === 'boss' && eliteRooms.some((er) => pointInRoom(enc.pos, er))) {
              bossInsideEliteCount++;
            }
          }

          if (current !== lastValidatedFloor) {
            const val = validateDungeonFloor(current, MID_RUN_OPTS);
            if (!val.ok || val.errors.length > 0) {
              violations.push(`seed=${seed} F${floorIndex} tick=${tick}: ${val.errors.join(' | ')}`);
            }
            lastValidatedFloor = current;
          }

          if (adv.triggeredEncounterId !== undefined) {
            current = markEncounterResolved(current, adv.triggeredEncounterId);
          }
        }
      }
    }

    expect(violations).toEqual([]);
    expect(totalTicks).toBe(250 * 25);
    expect(totalMoves).toBeGreaterThan(5000);
    expect(totalPlayerMoves).toBeGreaterThan(1000);
    expect(floorsWithAllFeatures).toBeGreaterThanOrEqual(180);
    expect(rawPathsCrossingStaticPois).toBeGreaterThan(0);
    expect(bossInsideEliteCount).toBeGreaterThan(0);
  });
});

describe('movePlayer invalid & prototype-chain direction guards', () => {
  it('returns { floor, moved: false, outcome: "blocked" } for invalid, prototype-chain, and non-string directions without throwing or mutating', () => {
    const floor = deepFreeze(
      makeSyntheticFloor(
        [
          '#####',
          '#...#',
          '#...#',
          '#..>#',
          '#####',
        ],
        { x: 2, y: 2 },
      ),
    );

    // Non-vacuous sanity check: all 4 cardinal directions are walkable from (2, 2).
    const validExpectations: readonly (readonly [Direction, Point])[] = [
      ['up', { x: 2, y: 1 }],
      ['right', { x: 3, y: 2 }],
      ['down', { x: 2, y: 3 }],
      ['left', { x: 1, y: 2 }],
    ];
    for (const [validDir, expectedPos] of validExpectations) {
      const ok = movePlayer(floor, validDir);
      expect(ok.moved).toBe(true);
      expect(ok.outcome).toBe('moved');
      expect(ok.floor.playerPos).toEqual(expectedPos);
    }

    // Explicit cross-team regression cases: 'diagonal' and 'toString'
    const diagRes = movePlayer(floor, 'diagonal' as Direction);
    expect(diagRes).toEqual({ floor, moved: false, outcome: 'blocked' });
    expect(diagRes.floor).toBe(floor);

    const toStringRes = movePlayer(floor, 'toString' as Direction);
    expect(toStringRes).toEqual({ floor, moved: false, outcome: 'blocked' });
    expect(toStringRes.floor).toBe(floor);

    // Additional invalid strings, prototype-chain keys, and non-string runtime values
    let coercionTriggered = false;
    const coercingObj = {
      toString(): string {
        coercionTriggered = true;
        return 'right';
      },
    };
    const throwingObj = {
      toString(): string {
        throw new Error('must not coerce non-string direction');
      },
    };
    const throwingPrimitiveObj = {
      [Symbol.toPrimitive](): string {
        throw new Error('must not coerce non-string direction via Symbol.toPrimitive');
      },
    };
    const invalidDirs: readonly unknown[] = [
      '',
      'UP',
      'Right',
      ' right',
      'north',
      'valueOf',
      'constructor',
      'hasOwnProperty',
      '__proto__',
      'isPrototypeOf',
      undefined,
      null,
      0,
      1,
      1n,
      Number.NaN,
      true,
      {},
      ['right'],
      new String('right'),
      () => 'right',
      coercingObj,
      throwingObj,
      throwingPrimitiveObj,
      Symbol('right'),
    ];
    for (const badDir of invalidDirs) {
      const res = movePlayer(floor, badDir as Direction);
      expect(res).toEqual({ floor, moved: false, outcome: 'blocked' });
      expect(res.floor).toBe(floor);
    }
    expect(coercionTriggered).toBe(false);

    // Non-vacuous proof that 'toString' never resolves Object.prototype.toString via prototype chain:
    // without the hasOwnProperty guard, reading delta.x / delta.y from Object.prototype.toString
    // would access these getters and move the player right instead of blocking.
    let protoPropAccessed = false;
    const toStringObj = Object.prototype.toString as unknown as Record<string, unknown>;
    const prevX = Object.getOwnPropertyDescriptor(toStringObj, 'x');
    const prevY = Object.getOwnPropertyDescriptor(toStringObj, 'y');
    let protoRes;
    try {
      Object.defineProperty(toStringObj, 'x', {
        configurable: true,
        get() {
          protoPropAccessed = true;
          return 1;
        },
      });
      Object.defineProperty(toStringObj, 'y', {
        configurable: true,
        get() {
          protoPropAccessed = true;
          return 0;
        },
      });
      protoRes = movePlayer(floor, 'toString' as Direction);
    } finally {
      if (prevX !== undefined) {
        Object.defineProperty(toStringObj, 'x', prevX);
      } else {
        delete toStringObj['x'];
      }
      if (prevY !== undefined) {
        Object.defineProperty(toStringObj, 'y', prevY);
      } else {
        delete toStringObj['y'];
      }
    }
    expect(protoRes).toEqual({ floor, moved: false, outcome: 'blocked' });
    expect(protoRes.floor).toBe(floor);
    expect(protoPropAccessed).toBe(false);

    // Non-vacuous prototype-pollution proof: even if Object.prototype inherits an object-valued
    // 'diagonal' delta (which would bypass a naive `typeof DIRECTION_DELTAS[dir] === 'object'` guard),
    // hasOwnProperty blocks it without even invoking the prototype getter.
    let protoDiagAccessed = false;
    const objProto = Object.prototype as unknown as Record<string, unknown>;
    const prevDiag = Object.getOwnPropertyDescriptor(objProto, 'diagonal');
    let pollutedRes;
    try {
      Object.defineProperty(objProto, 'diagonal', {
        configurable: true,
        enumerable: false,
        get() {
          protoDiagAccessed = true;
          return { x: 1, y: 0 };
        },
      });
      pollutedRes = movePlayer(floor, 'diagonal' as Direction);
    } finally {
      if (prevDiag !== undefined) {
        Object.defineProperty(objProto, 'diagonal', prevDiag);
      } else {
        delete objProto['diagonal'];
      }
    }
    expect(pollutedRes).toEqual({ floor, moved: false, outcome: 'blocked' });
    expect(pollutedRes.floor).toBe(floor);
    expect(protoDiagAccessed).toBe(false);

    // Malformed runtime floors (null, undefined, missing/null/string tiles) must also cleanly
    // return blocked with reference identity rather than throwing or stepping on string tiles.
    const malformedFloors: readonly unknown[] = [
      null,
      undefined,
      { ...floor, tiles: undefined },
      { ...floor, tiles: null },
      { ...floor, tiles: '.'.repeat(floor.width * floor.height) },
    ];
    for (const badFloor of malformedFloors) {
      for (const testDir of ['diagonal', 'toString', 'right'] as const) {
        const res = movePlayer(badFloor as DungeonFloor, testDir as Direction);
        expect(res).toEqual({ floor: badFloor, moved: false, outcome: 'blocked' });
        expect(res.floor).toBe(badFloor);
      }
    }
  });
});

describe('validateDungeonFloor hardening for shrines, sanctuaries, vaults, and encounters', () => {
  interface RichFloorFixture {
    readonly floor: DungeonFloor;
    readonly sanctuaries: readonly SanctuaryNode[];
    readonly vaults: readonly VaultNode[];
    readonly shrine0: ShrineNode;
    readonly sanctuary0: SanctuaryNode;
    readonly vault0: VaultNode;
    readonly boss: EncounterNode;
    readonly regularEnc: EncounterNode;
  }

  function generateFullFeatureFloor(seed: number, floorIndex: number): DungeonFloor {
    const floor = generateDungeonFloor(createTestRng(seed), {
      floorIndex,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeEliteTrial: true,
      includeTraps: true,
    });
    expect(validateDungeonFloor(deepFreeze(floor)).errors).toEqual([]);
    return floor;
  }

  function extractRichFloorFixture(floor: DungeonFloor): RichFloorFixture {
    const shrine0 = floor.shrines[0];
    if (shrine0 === undefined) {
      throw new Error('Expected floor to contain at least one shrine');
    }
    const sanctuaries = floor.sanctuaries;
    const sanctuary0 = sanctuaries?.[0];
    if (sanctuaries === undefined || sanctuary0 === undefined) {
      throw new Error('Expected floor to contain at least one sanctuary');
    }
    const vaults = floor.vaults;
    const vault0 = vaults?.[0];
    if (vaults === undefined || vault0 === undefined) {
      throw new Error('Expected floor to contain at least one vault');
    }
    const boss = floor.encounters.find((e) => e.tier === 'boss');
    if (boss === undefined) {
      throw new Error('Expected floor to contain a boss encounter');
    }
    const regularEnc = floor.encounters.find((e) => e.tier !== 'boss');
    if (regularEnc === undefined) {
      throw new Error('Expected floor to contain a non-boss encounter');
    }
    return {
      floor,
      sanctuaries,
      vaults,
      shrine0,
      sanctuary0,
      vault0,
      boss,
      regularEnc,
    };
  }

  function findRichBossFloorFixture(): RichFloorFixture {
    let richFloor: DungeonFloor | undefined;
    for (let seed = 3030; seed < 3100; seed++) {
      const candidate = generateDungeonFloor(createTestRng(seed), {
        floorIndex: 3,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
        includeTraps: true,
      });
      if (
        candidate.shrines.length > 0 &&
        (candidate.sanctuaries?.length ?? 0) > 0 &&
        (candidate.vaults?.length ?? 0) > 0 &&
        (candidate.traps?.length ?? 0) > 0 &&
        candidate.rooms.some((r) => r.kind === 'elite') &&
        candidate.encounters.some((e) => e.tier === 'boss') &&
        candidate.encounters.some((e) => e.tier !== 'boss') &&
        validateDungeonFloor(candidate).ok
      ) {
        richFloor = candidate;
        break;
      }
    }
    if (richFloor === undefined) {
      throw new Error('Expected to find a valid rich boss floor in seeds 3030..3099');
    }
    return extractRichFloorFixture(richFloor);
  }

  it('rejects corrupted boss with non-boolean resolved (e.g. undefined) and non-boolean flags on shrine/sanctuary/vault/encounter without throwing', () => {
    const {
      floor: bossFloor,
      sanctuaries,
      vaults,
      shrine0,
      sanctuary0,
      vault0,
      boss,
      regularEnc,
    } = extractRichFloorFixture(generateFullFeatureFloor(3030, 3));

    // 1. Critical regression: corrupted boss with resolved: undefined previously passed ok: true
    const badValues: readonly unknown[] = [undefined, null, 'yes', 'false', 1, 0, {}];
    for (const badResolved of badValues) {
      const corruptedBossFloor: DungeonFloor = {
        ...bossFloor,
        encounters: bossFloor.encounters.map((e) =>
          e.id === boss.id
            ? { ...e, resolved: badResolved as unknown as boolean }
            : e,
        ),
      };
      const res = validateDungeonFloor(deepFreeze(corruptedBossFloor));
      expect(res.ok, `boss resolved=${String(badResolved)} must fail`).toBe(false);
      expect(
        res.errors.some(
          (e) => e.includes(`Encounter "${boss.id}"`) && e.includes('non-boolean resolved'),
        ),
        `missing non-boolean resolved error for ${String(badResolved)}: ${res.errors.join(' | ')}`,
      ).toBe(true);
    }

    // Also verify non-boolean resolved on a regular non-boss encounter
    for (const badResolved of [undefined, 'yes', 0] as const) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...bossFloor,
          encounters: bossFloor.encounters.map((e) =>
            e.id === regularEnc.id
              ? { ...e, resolved: badResolved as unknown as boolean }
              : e,
          ),
        }),
      );
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) =>
            e.includes(`Encounter "${regularEnc.id}"`) &&
            e.includes('non-boolean resolved'),
        ),
      ).toBe(true);
    }

    // 2. Non-boolean flags on shrine.claimed, sanctuary.used, vault.opened
    for (const badClaimed of badValues) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...bossFloor,
          shrines: [{ ...shrine0, claimed: badClaimed as unknown as boolean }, ...bossFloor.shrines.slice(1)],
        }),
      );
      expect(res.ok, `shrine claimed=${String(badClaimed)} must fail`).toBe(false);
      expect(
        res.errors.some(
          (e) => e.includes(`Shrine "${shrine0.id}"`) && e.includes('non-boolean claimed'),
        ),
      ).toBe(true);
    }

    for (const badUsed of badValues) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...bossFloor,
          sanctuaries: [{ ...sanctuary0, used: badUsed as unknown as boolean }, ...sanctuaries.slice(1)],
        }),
      );
      expect(res.ok, `sanctuary used=${String(badUsed)} must fail`).toBe(false);
      expect(
        res.errors.some(
          (e) => e.includes(`Sanctuary "${sanctuary0.id}"`) && e.includes('non-boolean used'),
        ),
      ).toBe(true);
    }

    for (const badOpened of badValues) {
      const res = validateDungeonFloor(
        deepFreeze({
          ...bossFloor,
          vaults: [{ ...vault0, opened: badOpened as unknown as boolean }, ...vaults.slice(1)],
        }),
      );
      expect(res.ok, `vault opened=${String(badOpened)} must fail`).toBe(false);
      expect(
        res.errors.some(
          (e) => e.includes(`Vault "${vault0.id}"`) && e.includes('non-boolean opened'),
        ),
      ).toBe(true);
    }

    // 3. Non-boolean isBossFloor must be rejected cleanly with zero spurious boss/non-boss/boss-hall fallthrough errors
    for (const badBossFlag of badValues) {
      const resBoss = validateDungeonFloor(
        deepFreeze({
          ...bossFloor,
          isBossFloor: badBossFlag as unknown as boolean,
        }),
      );
      expect(resBoss.ok, `bossFloor isBossFloor=${String(badBossFlag)} must fail`).toBe(false);
      expect(resBoss.errors).toEqual([
        `Invalid isBossFloor: ${String(badBossFlag)} (expected boolean)`,
      ]);
    }
    const nonBossFloor = generateDungeonFloor(createTestRng(3031), { floorIndex: 1 });
    expect(validateDungeonFloor(deepFreeze(nonBossFloor)).errors).toEqual([]);
    for (const badBossFlag of [
      ...badValues,
      'false',
      new Boolean(false),
      {},
    ] as const) {
      const resNonBoss = validateDungeonFloor(
        deepFreeze({
          ...nonBossFloor,
          isBossFloor: badBossFlag as unknown as boolean,
        }),
        { requireBossHall: true },
      );
      expect(resNonBoss.ok, `nonBossFloor isBossFloor=${String(badBossFlag)} must fail`).toBe(
        false,
      );
      expect(resNonBoss.errors).toEqual([
        `Invalid isBossFloor: ${String(badBossFlag)} (expected boolean)`,
      ]);
    }
    // Boxed / string non-boolean stairsUnlocked must emit explicit non-boolean error (never paradoxical "is false, expected false")
    for (const badUnlocked of ['false', new Boolean(false), 'true', new Boolean(true)] as const) {
      const resUnlocked = validateDungeonFloor(
        deepFreeze({
          ...bossFloor,
          stairsUnlocked: badUnlocked as unknown as boolean,
        }),
      );
      expect(resUnlocked.ok).toBe(false);
      expect(resUnlocked.errors).toEqual([
        `Invalid stairsUnlocked: ${String(badUnlocked)} (expected boolean)`,
      ]);
    }
  });

  it('rejects non-array shrines/sanctuaries/vaults/encounters, non-object/sparse entries, non-string/empty/untrimmed ids, and non-object pos without throwing across all downstream loops', () => {
    // Use a floor that has active traps, an elite room, shrines, sanctuaries, vaults, and a boss
    // so Step 6, trap-free bypass, Step 9 bidirectional integrity, elite bypass, and metrics all execute.
    const {
      floor: base,
      sanctuaries,
      vaults,
      shrine0,
      sanctuary0,
      vault0,
      boss,
    } = findRichBossFloorFixture();

    // 1. Non-array required containers (shrines, encounters) — including undefined
    for (const badArr of [undefined, null, {}, 'bad', 123] as const) {
      const resShrines = validateDungeonFloor({
        ...base,
        shrines: badArr as unknown as readonly ShrineNode[],
      });
      expect(resShrines.ok).toBe(false);
      expect(resShrines.errors.some((e) => e.includes('floor.shrines must be an array'))).toBe(true);
      expect(resShrines.metrics.shrineCount).toBe(0);

      const resEnc = validateDungeonFloor({
        ...base,
        encounters: badArr as unknown as readonly EncounterNode[],
      });
      expect(resEnc.ok).toBe(false);
      expect(resEnc.errors.some((e) => e.includes('floor.encounters must be an array'))).toBe(true);
      expect(resEnc.metrics.encounterCount).toBe(0);
    }

    // 2. Non-array optional containers (sanctuaries, vaults) — excluding undefined
    for (const badArr of [null, {}, 'bad', 123] as const) {
      const resSanc = validateDungeonFloor({
        ...base,
        sanctuaries: badArr as unknown as readonly SanctuaryNode[],
      });
      expect(resSanc.ok).toBe(false);
      expect(
        resSanc.errors.some((e) => e.includes('floor.sanctuaries must be an array')),
      ).toBe(true);
      expect(resSanc.metrics.sanctuaryCount).toBe(0);

      const resVault = validateDungeonFloor({
        ...base,
        vaults: badArr as unknown as readonly VaultNode[],
      });
      expect(resVault.ok).toBe(false);
      expect(resVault.errors.some((e) => e.includes('floor.vaults must be an array'))).toBe(true);
      expect(resVault.metrics.vaultCount).toBe(0);
    }

    // 3. Per-entry null / undefined / sparse / primitive / array elements
    const sparseOne = new Array<unknown>(1);
    const badEntries: readonly unknown[] = [null, undefined, 42, 'oops', true, []];
    for (const badEntry of badEntries) {
      const r1 = validateDungeonFloor({
        ...base,
        shrines: [badEntry as unknown as ShrineNode, ...base.shrines],
      });
      expect(r1.ok).toBe(false);
      expect(r1.errors.some((e) => e.includes('Shrine at index 0 is not a valid object'))).toBe(true);

      const r2 = validateDungeonFloor({
        ...base,
        sanctuaries: [badEntry as unknown as SanctuaryNode, ...sanctuaries],
      });
      expect(r2.ok).toBe(false);
      expect(
        r2.errors.some((e) => e.includes('Sanctuary at index 0 is not a valid object')),
      ).toBe(true);

      const r3 = validateDungeonFloor({
        ...base,
        vaults: [badEntry as unknown as VaultNode, ...vaults],
      });
      expect(r3.ok).toBe(false);
      expect(r3.errors.some((e) => e.includes('Vault at index 0 is not a valid object'))).toBe(true);

      const r4 = validateDungeonFloor({
        ...base,
        encounters: [badEntry as unknown as EncounterNode, ...base.encounters],
      });
      expect(r4.ok).toBe(false);
      expect(
        r4.errors.some((e) => e.includes('Encounter at index 0 is not a valid object')),
      ).toBe(true);
    }

    // Sparse array holes also fail cleanly without throwing
    const sparseRes = validateDungeonFloor({
      ...base,
      shrines: sparseOne as unknown as readonly ShrineNode[],
      sanctuaries: sparseOne as unknown as readonly SanctuaryNode[],
      vaults: sparseOne as unknown as readonly VaultNode[],
      encounters: sparseOne as unknown as readonly EncounterNode[],
    });
    expect(sparseRes.ok).toBe(false);
    expect(sparseRes.errors.some((e) => e.includes('Shrine at index 0 is not a valid object'))).toBe(true);
    expect(sparseRes.errors.some((e) => e.includes('Sanctuary at index 0 is not a valid object'))).toBe(true);
    expect(sparseRes.errors.some((e) => e.includes('Vault at index 0 is not a valid object'))).toBe(true);
    expect(sparseRes.errors.some((e) => e.includes('Encounter at index 0 is not a valid object'))).toBe(true);

    // 4. Non-string (including 123 and Symbol), empty, whitespace, and untrimmed (leading/trailing/both) IDs
    const badIds: readonly unknown[] = [
      123,
      null,
      undefined,
      {},
      Symbol('id'),
      '',
      '   ',
      ' pad',
      'pad ',
      ' pad ',
    ];
    const bossIndex = base.encounters.findIndex((e) => e.id === boss.id);
    expect(bossIndex).toBeGreaterThanOrEqual(0);
    for (const badId of badIds) {
      const expectedLabel = (index: number): string =>
        typeof badId === 'string' && badId.trim().length > 0 ? `"${badId}"` : `#${index}`;
      const expectedZeroLabel = expectedLabel(0);
      const expectedBossLabel = expectedLabel(bossIndex);

      const rShrine = validateDungeonFloor({
        ...base,
        shrines: [{ ...shrine0, id: badId as unknown as string }, ...base.shrines.slice(1)],
      });
      expect(rShrine.ok).toBe(false);
      expect(
        rShrine.errors.includes(`Shrine ${expectedZeroLabel} has empty or untrimmed id`),
      ).toBe(true);

      const rSanc = validateDungeonFloor({
        ...base,
        sanctuaries: [{ ...sanctuary0, id: badId as unknown as string }, ...sanctuaries.slice(1)],
      });
      expect(rSanc.ok).toBe(false);
      expect(
        rSanc.errors.includes(`Sanctuary ${expectedZeroLabel} has empty or untrimmed id`),
      ).toBe(true);

      const rVault = validateDungeonFloor({
        ...base,
        vaults: [{ ...vault0, id: badId as unknown as string }, ...vaults.slice(1)],
      });
      expect(rVault.ok).toBe(false);
      expect(
        rVault.errors.includes(`Vault ${expectedZeroLabel} has empty or untrimmed id`),
      ).toBe(true);

      const rEnc = validateDungeonFloor({
        ...base,
        encounters: base.encounters.map((e) =>
          e.id === boss.id ? { ...e, id: badId as unknown as string } : e,
        ),
      });
      expect(rEnc.ok).toBe(false);
      expect(
        rEnc.errors.includes(`Encounter ${expectedBossLabel} has empty or untrimmed id`),
      ).toBe(true);
    }

    // 5. Invalid non-object pos (null, undefined, array, primitive) across all 4 entities (including boss)
    for (const badPos of [null, undefined, [1, 2], '1,2', 42] as const) {
      const rShrine = validateDungeonFloor({
        ...base,
        shrines: [{ ...shrine0, pos: badPos as unknown as Point }, ...base.shrines.slice(1)],
      });
      expect(rShrine.ok).toBe(false);
      expect(
        rShrine.errors.some(
          (e) => e.includes(`Shrine "${shrine0.id}"`) && e.includes('has invalid pos'),
        ),
      ).toBe(true);

      const rSanc = validateDungeonFloor({
        ...base,
        sanctuaries: [{ ...sanctuary0, pos: badPos as unknown as Point }, ...sanctuaries.slice(1)],
      });
      expect(rSanc.ok).toBe(false);
      expect(
        rSanc.errors.some(
          (e) => e.includes(`Sanctuary "${sanctuary0.id}"`) && e.includes('has invalid pos'),
        ),
      ).toBe(true);

      const rVault = validateDungeonFloor({
        ...base,
        vaults: [{ ...vault0, pos: badPos as unknown as Point }, ...vaults.slice(1)],
      });
      expect(rVault.ok).toBe(false);
      expect(
        rVault.errors.some(
          (e) => e.includes(`Vault "${vault0.id}"`) && e.includes('has invalid pos'),
        ),
      ).toBe(true);

      const rBoss = validateDungeonFloor({
        ...base,
        encounters: base.encounters.map((e) =>
          e.id === boss.id ? { ...e, pos: badPos as unknown as Point } : e,
        ),
      });
      expect(rBoss.ok).toBe(false);
      expect(
        rBoss.errors.some(
          (e) => e.includes(`Encounter "${boss.id}"`) && e.includes('has invalid pos'),
        ),
      ).toBe(true);
      // Boss with invalid pos is still counted as a boss (not misreported as missing boss)
      expect(
        rBoss.errors.some((e) => e.includes('missing a tier="boss"')),
      ).toBe(false);
    }

    // 6. Rogue boss with pos: null on a non-boss floor still trips boss-floor contract cleanly
    const nonBossBase = generateDungeonFloor(createTestRng(3031), { floorIndex: 1 });
    expect(validateDungeonFloor(nonBossBase).ok).toBe(true);
    const enc0 = nonBossBase.encounters[0];
    if (enc0 === undefined) {
      throw new Error('Expected non-boss floor to contain at least one encounter');
    }
    const rogueNullPosBoss = validateDungeonFloor({
      ...nonBossBase,
      encounters: [
        { ...enc0, tier: 'boss', pos: null as unknown as Point },
        ...nonBossBase.encounters.slice(1),
      ],
    });
    expect(rogueNullPosBoss.ok).toBe(false);
    expect(
      rogueNullPosBoss.errors.some((e) => e.includes('has invalid pos')),
    ).toBe(true);
    expect(
      rogueNullPosBoss.errors.some((e) => e.includes('Non-boss floor contains 1 tier="boss"')),
    ).toBe(true);

    // 7. Truthy non-boolean resolved ('yes') on a boss cannot unlock stairs silently
    const truthyResolvedBoss = validateDungeonFloor({
      ...base,
      stairsUnlocked: true,
      encounters: base.encounters.map((e) =>
        e.id === boss.id ? { ...e, resolved: 'yes' as unknown as boolean } : e,
      ),
    });
    expect(truthyResolvedBoss.ok).toBe(false);
    expect(
      truthyResolvedBoss.errors.some((e) => e.includes('non-boolean resolved')),
    ).toBe(true);
    expect(
      truthyResolvedBoss.errors.some((e) => e.includes('stairsUnlocked is true, expected false')),
    ).toBe(true);

    // 8. Omitting optional sanctuaries & vaults (when no vault room exists) remains valid
    expect(nonBossBase.sanctuaries).toBeUndefined();
    expect(nonBossBase.vaults).toBeUndefined();
    expect(validateDungeonFloor(deepFreeze(nonBossBase)).errors).toEqual([]);
  });

  it('handles null-prototype/throwing-toString values, TOCTOU getters, mixed duplicate-ID arrays, untrimmed speciesId, corrupted-resolved overlaps, and bypass-error formatting without throwing', () => {
    const {
      floor: base,
      sanctuaries,
      vaults,
      shrine0,
      sanctuary0,
      vault0,
      boss,
      regularEnc,
    } = findRichBossFloorFixture();

    // 1. Null-prototype, throwing-toString, Symbol, and boxed Boolean values never throw in formatValue
    const nullProto: unknown = Object.create(null);
    const throwingObj: unknown = {
      toString(): string {
        throw new Error('hostile toString');
      },
      valueOf(): number {
        throw new Error('hostile valueOf');
      },
    };
    const hostileEntries: ReadonlyArray<{
      readonly value: unknown;
      readonly expectedFormatted: string;
    }> = [
      { value: nullProto, expectedFormatted: '[object]' },
      { value: throwingObj, expectedFormatted: '[object]' },
      { value: Symbol('hostile'), expectedFormatted: 'Symbol(hostile)' },
      { value: new Boolean(false), expectedFormatted: 'false' },
    ];

    for (const { value: hostile, expectedFormatted } of hostileEntries) {
      const rShrineFlag = validateDungeonFloor({
        ...base,
        shrines: [{ ...shrine0, claimed: hostile as unknown as boolean }, ...base.shrines.slice(1)],
      });
      expect(rShrineFlag.ok).toBe(false);
      expect(rShrineFlag.errors.some((e) => e.includes('non-boolean claimed'))).toBe(true);

      const rSancFlag = validateDungeonFloor({
        ...base,
        sanctuaries: [{ ...sanctuary0, used: hostile as unknown as boolean }, ...sanctuaries.slice(1)],
      });
      expect(rSancFlag.ok).toBe(false);
      expect(rSancFlag.errors.some((e) => e.includes('non-boolean used'))).toBe(true);

      const rVaultFlag = validateDungeonFloor({
        ...base,
        vaults: [
          {
            ...vault0,
            opened: hostile as unknown as boolean,
            alertRadius: hostile as unknown as number,
          },
          ...vaults.slice(1),
        ],
      });
      expect(rVaultFlag.ok).toBe(false);
      expect(rVaultFlag.errors.some((e) => e.includes('non-boolean opened'))).toBe(true);
      expect(rVaultFlag.errors.some((e) => e.includes('invalid alertRadius'))).toBe(true);

      const rEncMeta = validateDungeonFloor({
        ...base,
        isBossFloor: hostile as unknown as boolean,
        stairsUnlocked: hostile as unknown as boolean,
        encounters: base.encounters.map((e) =>
          e.id === regularEnc.id
            ? {
                ...e,
                resolved: hostile as unknown as boolean,
                tier: hostile as unknown as EncounterNode['tier'],
                aiState: hostile as unknown as EncounterNode['aiState'],
                aggroRadius: hostile as unknown as number,
              }
            : e,
        ),
      });
      expect(rEncMeta.ok).toBe(false);
      expect(rEncMeta.errors.some((e) => e.includes('non-boolean resolved'))).toBe(true);
      expect(rEncMeta.errors.some((e) => e.includes('invalid tier'))).toBe(true);
      expect(rEncMeta.errors.some((e) => e.includes('invalid aiState'))).toBe(true);
      expect(rEncMeta.errors.some((e) => e.includes('invalid aggroRadius'))).toBe(true);
      expect(
        rEncMeta.errors.includes(
          `Invalid isBossFloor: ${expectedFormatted} (expected boolean)`,
        ),
      ).toBe(true);
      expect(
        rEncMeta.errors.includes(
          `Invalid stairsUnlocked: ${expectedFormatted} (expected boolean)`,
        ),
      ).toBe(true);
      expect(
        rEncMeta.errors.some(
          (e) => e.startsWith('Boss floor') || e.startsWith('Non-boss floor'),
        ),
      ).toBe(false);

      const hostilePositions: ReadonlyArray<{
        readonly pos: Point;
        readonly expectedCoord: string;
      }> = [
        { pos: { x: hostile as unknown as number, y: 2 }, expectedCoord: `(${expectedFormatted}, 2)` },
        { pos: { x: 2, y: hostile as unknown as number }, expectedCoord: `(2, ${expectedFormatted})` },
        {
          pos: { x: hostile as unknown as number, y: hostile as unknown as number },
          expectedCoord: `(${expectedFormatted}, ${expectedFormatted})`,
        },
      ];
      for (const { pos: hostilePos, expectedCoord } of hostilePositions) {
        const shrineRes = validateDungeonFloor({
          ...base,
          shrines: [{ ...shrine0, pos: hostilePos }, ...base.shrines.slice(1)],
        });
        expect(shrineRes.ok).toBe(false);
        expect(
          shrineRes.errors.includes(
            `shrine "${shrine0.id}" position ${expectedCoord} is out of bounds`,
          ),
        ).toBe(true);
        expect(
          shrineRes.errors.includes(
            `Shrine "${shrine0.id}" at ${expectedCoord} is not placed inside any shrine room`,
          ),
        ).toBe(true);

        const sancRes = validateDungeonFloor({
          ...base,
          sanctuaries: [{ ...sanctuary0, pos: hostilePos }, ...sanctuaries.slice(1)],
        });
        expect(sancRes.ok).toBe(false);
        expect(
          sancRes.errors.includes(
            `sanctuary "${sanctuary0.id}" position ${expectedCoord} is out of bounds`,
          ),
        ).toBe(true);

        const vaultRes = validateDungeonFloor({
          ...base,
          vaults: [{ ...vault0, pos: hostilePos }, ...vaults.slice(1)],
        });
        expect(vaultRes.ok).toBe(false);
        expect(
          vaultRes.errors.includes(
            `vault "${vault0.id}" position ${expectedCoord} is out of bounds`,
          ),
        ).toBe(true);
        expect(
          vaultRes.errors.includes(
            `Vault "${vault0.id}" at ${expectedCoord} is not placed inside any vault room`,
          ),
        ).toBe(true);

        const bossRes = validateDungeonFloor({
          ...base,
          encounters: base.encounters.map((e) =>
            e.id === boss.id ? { ...e, pos: hostilePos } : e,
          ),
        });
        expect(bossRes.ok).toBe(false);
        expect(
          bossRes.errors.includes(
            `unresolved boss encounter "${boss.id}" position ${expectedCoord} is out of bounds`,
          ),
        ).toBe(true);
        expect(
          bossRes.errors.some(
            (e) =>
              e.includes(
                `Unresolved boss encounter "${boss.id}" at ${expectedCoord} is outside stairs room #`,
              ),
          ),
        ).toBe(true);
      }
    }

    // 2. Mutating getters on entry.pos / pos.x / pos.y and top-level containers / isBossFloor / stairsUnlocked (TOCTOU)
    let shrinePosReads = 0;
    let shrineXReads = 0;
    let shrineYReads = 0;
    let sancPosReads = 0;
    let vaultPosReads = 0;
    let bossPosReads = 0;
    const toctouFloor: DungeonFloor = {
      ...base,
      shrines: [
        {
          id: shrine0.id,
          claimed: shrine0.claimed,
          get pos(): Point {
            shrinePosReads++;
            if (shrinePosReads > 1) return null as unknown as Point;
            return {
              get x(): number {
                shrineXReads++;
                return shrineXReads === 1 ? shrine0.pos.x : (nullProto as unknown as number);
              },
              get y(): number {
                shrineYReads++;
                return shrineYReads === 1 ? shrine0.pos.y : (nullProto as unknown as number);
              },
            };
          },
        },
        ...base.shrines.slice(1),
      ],
      sanctuaries: [
        {
          id: sanctuary0.id,
          used: sanctuary0.used,
          get pos(): Point {
            sancPosReads++;
            return sancPosReads === 1 ? sanctuary0.pos : (null as unknown as Point);
          },
        },
        ...sanctuaries.slice(1),
      ],
      vaults: [
        {
          id: vault0.id,
          opened: vault0.opened,
          alertRadius: vault0.alertRadius,
          get pos(): Point {
            vaultPosReads++;
            return vaultPosReads === 1 ? vault0.pos : (null as unknown as Point);
          },
        },
        ...vaults.slice(1),
      ],
      encounters: base.encounters.map((e) =>
        e.id === boss.id
          ? {
              ...boss,
              get pos(): Point {
                bossPosReads++;
                return bossPosReads === 1 ? boss.pos : (null as unknown as Point);
              },
            }
          : e,
      ),
    };
    const toctouRes = validateDungeonFloor(toctouFloor);
    expect(toctouRes.ok).toBe(true);
    expect(shrinePosReads).toBe(1);
    expect(shrineXReads).toBe(1);
    expect(shrineYReads).toBe(1);
    expect(sancPosReads).toBe(1);
    expect(vaultPosReads).toBe(1);
    expect(bossPosReads).toBe(1);

    // Top-level container getters + isBossFloor / stairsUnlocked must each be snapshotted once
    let shrinesReads = 0;
    let sanctuariesReads = 0;
    let vaultsReads = 0;
    let encountersReads = 0;
    let isBossFloorReads = 0;
    let stairsUnlockedReads = 0;
    const containerToctouFloor: DungeonFloor = {
      ...base,
      get shrines(): readonly ShrineNode[] {
        shrinesReads++;
        if (shrinesReads > 1) return null as unknown as readonly ShrineNode[];
        return base.shrines;
      },
      get sanctuaries(): readonly SanctuaryNode[] | undefined {
        sanctuariesReads++;
        if (sanctuariesReads > 1) return null as unknown as readonly SanctuaryNode[];
        return sanctuaries;
      },
      get vaults(): readonly VaultNode[] | undefined {
        vaultsReads++;
        if (vaultsReads > 1) return null as unknown as readonly VaultNode[];
        return vaults;
      },
      get encounters(): readonly EncounterNode[] {
        encountersReads++;
        if (encountersReads > 1) return null as unknown as readonly EncounterNode[];
        return base.encounters;
      },
      get isBossFloor(): boolean {
        isBossFloorReads++;
        return isBossFloorReads === 1 ? base.isBossFloor : !base.isBossFloor;
      },
      get stairsUnlocked(): boolean {
        stairsUnlockedReads++;
        return stairsUnlockedReads === 1 ? base.stairsUnlocked : !base.stairsUnlocked;
      },
    };
    const containerToctouRes = validateDungeonFloor(containerToctouFloor);
    expect(containerToctouRes.ok).toBe(true);
    expect(shrinesReads).toBe(1);
    expect(sanctuariesReads).toBe(1);
    expect(vaultsReads).toBe(1);
    expect(encountersReads).toBe(1);
    expect(isBossFloorReads).toBe(1);
    expect(stairsUnlockedReads).toBe(1);

    // Also exercise the stairsUnlocked mismatch error-formatting path and requireBossHall check
    let mismatchBossFloorReads = 0;
    let mismatchStairsUnlockedReads = 0;
    const bossContractToctouFloor: DungeonFloor = {
      ...base,
      get isBossFloor(): boolean {
        mismatchBossFloorReads++;
        return mismatchBossFloorReads === 1;
      },
      get stairsUnlocked(): boolean {
        mismatchStairsUnlockedReads++;
        return mismatchStairsUnlockedReads === 1;
      },
    };
    const bossContractToctouRes = validateDungeonFloor(bossContractToctouFloor, {
      requireBossHall: true,
    });
    expect(bossContractToctouRes.ok).toBe(false);
    expect(mismatchBossFloorReads).toBe(1);
    expect(mismatchStairsUnlockedReads).toBe(1);
    expect(
      bossContractToctouRes.errors.some((e) =>
        e.includes('Boss floor stairsUnlocked is true, expected false'),
      ),
    ).toBe(true);
    expect(
      bossContractToctouRes.errors.some((e) => e.includes('Boss hall')),
    ).toBe(true);
    expect(
      bossContractToctouRes.errors.some((e) => e.includes('Non-boss floor')),
    ).toBe(false);

    // Non-boss floor TOCTOU: exercises the Step 7 else-branch and undefined optional containers with single reads
    const nonBossToctouBase = generateDungeonFloor(createTestRng(3031), { floorIndex: 1 });
    expect(validateDungeonFloor(deepFreeze(nonBossToctouBase)).errors).toEqual([]);
    let nonBossIsBossReads = 0;
    let nonBossStairsReads = 0;
    let nonBossSancReads = 0;
    let nonBossVaultReads = 0;
    const nonBossToctouRes = validateDungeonFloor({
      ...nonBossToctouBase,
      get isBossFloor(): boolean {
        nonBossIsBossReads++;
        return nonBossIsBossReads > 1;
      },
      get stairsUnlocked(): boolean {
        nonBossStairsReads++;
        return nonBossStairsReads > 1;
      },
      get sanctuaries(): readonly SanctuaryNode[] | undefined {
        nonBossSancReads++;
        return nonBossSancReads === 1
          ? undefined
          : ('bad' as unknown as readonly SanctuaryNode[]);
      },
      get vaults(): readonly VaultNode[] | undefined {
        nonBossVaultReads++;
        return nonBossVaultReads === 1
          ? undefined
          : ('bad' as unknown as readonly VaultNode[]);
      },
    });
    expect(nonBossToctouRes.ok).toBe(false);
    expect(nonBossIsBossReads).toBe(1);
    expect(nonBossStairsReads).toBe(1);
    expect(nonBossSancReads).toBe(1);
    expect(nonBossVaultReads).toBe(1);
    expect(nonBossToctouRes.errors).toEqual([
      'Non-boss floor must have stairsUnlocked === true',
    ]);

    // Proxied containers whose .length mutates on subsequent reads must snapshot .length once
    const makeMutatingLengthProxy = <T>(
      items: readonly T[],
      onLenRead: () => void,
    ): readonly T[] => {
      let reads = 0;
      return new Proxy([...items], {
        get(target, prop, receiver): unknown {
          if (prop === 'length') {
            reads++;
            onLenRead();
            return reads === 1 ? target.length : target.length + 1000;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
    };
    let shrineLenReads = 0;
    let sancLenReads = 0;
    let vaultLenReads = 0;
    let encLenReads = 0;
    const proxyLenRes = validateDungeonFloor({
      ...base,
      shrines: makeMutatingLengthProxy(base.shrines, () => {
        shrineLenReads++;
      }),
      sanctuaries: makeMutatingLengthProxy(sanctuaries, () => {
        sancLenReads++;
      }),
      vaults: makeMutatingLengthProxy(vaults, () => {
        vaultLenReads++;
      }),
      encounters: makeMutatingLengthProxy(base.encounters, () => {
        encLenReads++;
      }),
    });
    expect(proxyLenRes.ok).toBe(true);
    expect(shrineLenReads).toBe(1);
    expect(sancLenReads).toBe(1);
    expect(vaultLenReads).toBe(1);
    expect(encLenReads).toBe(1);

    // 3. Untrimmed speciesId is rejected
    const untrimmedSpeciesRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        encounters: base.encounters.map((e) =>
          e.id === regularEnc.id ? { ...e, speciesId: ` ${e.speciesId} ` } : e,
        ),
      }),
    );
    expect(untrimmedSpeciesRes.ok).toBe(false);
    expect(
      untrimmedSpeciesRes.errors.some((e) => e.includes('empty or invalid speciesId')),
    ).toBe(true);

    // 4. Mixed arrays: malformed entries (null / pos: null) preceding duplicate IDs still report duplicates
    const mixedDupRes = validateDungeonFloor({
      ...base,
      shrines: [
        null as unknown as ShrineNode,
        { ...shrine0, pos: null as unknown as Point },
        shrine0,
      ],
      sanctuaries: [
        undefined as unknown as SanctuaryNode,
        { ...sanctuary0, pos: null as unknown as Point },
        sanctuary0,
      ],
      vaults: [
        42 as unknown as VaultNode,
        { ...vault0, pos: null as unknown as Point },
        vault0,
      ],
      encounters: [
        [] as unknown as EncounterNode,
        { ...regularEnc, pos: null as unknown as Point },
        ...base.encounters,
      ],
    });
    expect(mixedDupRes.ok).toBe(false);
    expect(mixedDupRes.errors.some((e) => e.includes(`Duplicate shrine id: "${shrine0.id}"`))).toBe(true);
    expect(mixedDupRes.errors.some((e) => e.includes(`Duplicate sanctuary id: "${sanctuary0.id}"`))).toBe(true);
    expect(mixedDupRes.errors.some((e) => e.includes(`Duplicate vault id: "${vault0.id}"`))).toBe(true);
    expect(mixedDupRes.errors.some((e) => e.includes(`Duplicate encounter id: "${regularEnc.id}"`))).toBe(true);

    // 5. Encounter with corrupted non-boolean resolved overlapping shrine is rejected as BOTH non-boolean resolved and overlap
    for (const badResolved of ['yes', undefined] as const) {
      const overlapMidRun = validateDungeonFloor(
        deepFreeze({
          ...base,
          encounters: base.encounters.map((e) =>
            e.id === regularEnc.id
              ? { ...e, pos: shrine0.pos, resolved: badResolved as unknown as boolean }
              : e,
          ),
        }),
        { allowPlayerOutsideSpawn: true },
      );
      expect(overlapMidRun.ok).toBe(false);
      expect(overlapMidRun.errors.some((e) => e.includes('non-boolean resolved'))).toBe(true);
      expect(
        overlapMidRun.errors.some(
          (e) => e.includes('Entity overlap') && e.includes(`encounter "${regularEnc.id}"`),
        ),
      ).toBe(true);

      const overlapFreshSpent = validateDungeonFloor(
        deepFreeze({
          ...base,
          shrines: [{ ...shrine0, claimed: true }, ...base.shrines.slice(1)],
          encounters: base.encounters.map((e) =>
            e.id === regularEnc.id
              ? { ...e, pos: shrine0.pos, resolved: badResolved as unknown as boolean }
              : e,
          ),
        }),
      );
      expect(overlapFreshSpent.ok).toBe(false);
      expect(overlapFreshSpent.errors.some((e) => e.includes('non-boolean resolved'))).toBe(true);
      expect(overlapFreshSpent.errors.some((e) => e.includes('Entity overlap'))).toBe(true);
    }

    // 6. Trap-free bypass violation formatting with non-string id (#0) and corrupted resolved='yes' boss
    // Build a minimal 1-corridor floor where an active trap at (4, 2) seals off shrine, sanctuary, vault, and boss
    const w = 13;
    const h = 5;
    const tiles: TileKind[] = new Array<TileKind>(w * h).fill('wall');
    const rooms: Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'shrine' },
      { id: 2, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
    ];
    for (const r of rooms) {
      for (let ry = r.y; ry < r.y + r.height; ry++) {
        for (let rx = r.x; rx < r.x + r.width; rx++) {
          tiles[ry * w + rx] = 'floor';
        }
      }
    }
    tiles[2 * w + 4] = 'corridor';
    tiles[2 * w + 8] = 'corridor';
    tiles[2 * w + 10] = 'stairs_down';
    const trapSealedFloor: DungeonFloor = {
      width: w,
      height: h,
      floorIndex: 3,
      isBossFloor: true,
      stairsUnlocked: false,
      tiles,
      rooms,
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 10, y: 2 },
      shrines: [{ id: 123 as unknown as string, pos: { x: 6, y: 2 }, claimed: false }],
      sanctuaries: [{ id: 456 as unknown as string, pos: { x: 7, y: 2 }, used: false }],
      vaults: [{ id: 789 as unknown as string, pos: { x: 6, y: 1 }, opened: false, alertRadius: 4 }],
      encounters: [
        makeEncounter({
          id: 999 as unknown as string,
          pos: { x: 11, y: 2 },
          tier: 'boss',
          resolved: 'yes' as unknown as boolean,
        }),
      ],
      traps: [
        {
          id: 'trap_gate',
          pos: { x: 4, y: 2 },
          kind: 'spike_plate',
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
      visionRadius: 5,
      visible: new Array<boolean>(w * h).fill(true),
      explored: new Array<boolean>(w * h).fill(true),
    };
    const bypassRes = validateDungeonFloor(deepFreeze(trapSealedFloor));
    expect(bypassRes.ok).toBe(false);
    expect(bypassRes.errors.some((e) => e.includes('Trap-free bypass violation: shrine #0'))).toBe(true);
    expect(bypassRes.errors.some((e) => e.includes('Trap-free bypass violation: sanctuary #0'))).toBe(true);
    expect(bypassRes.errors.some((e) => e.includes('Trap-free bypass violation: vault #0'))).toBe(true);
    expect(
      bypassRes.errors.some((e) => e.includes('Trap-free bypass violation: unresolved boss encounter #0')),
    ).toBe(true);

    // Elite-room bypass violation formatting with non-string id (#0) and corrupted resolved='yes' boss
    const eliteSealedFloor: DungeonFloor = {
      ...trapSealedFloor,
      rooms: rooms.map((r) => (r.id === 1 ? { ...r, kind: 'elite' as const } : r)),
      traps: [],
      shrines: [{ id: 123 as unknown as string, pos: { x: 9, y: 1 }, claimed: false }],
      sanctuaries: [{ id: 456 as unknown as string, pos: { x: 10, y: 1 }, used: false }],
      vaults: [{ id: 789 as unknown as string, pos: { x: 11, y: 1 }, opened: false, alertRadius: 4 }],
      encounters: [
        makeEncounter({
          id: 999 as unknown as string,
          pos: { x: 11, y: 2 },
          tier: 'boss',
          resolved: 'yes' as unknown as boolean,
        }),
      ],
    };
    const eliteBypassRes = validateDungeonFloor(deepFreeze(eliteSealedFloor));
    expect(eliteBypassRes.ok).toBe(false);
    expect(
      eliteBypassRes.errors.some((e) => e.includes('Elite room #1 blocks') && e.includes('shrine #0')),
    ).toBe(true);
    expect(
      eliteBypassRes.errors.some((e) => e.includes('Elite room #1 blocks') && e.includes('sanctuary #0')),
    ).toBe(true);
    expect(
      eliteBypassRes.errors.some((e) => e.includes('Elite room #1 blocks') && e.includes('vault #0')),
    ).toBe(true);
    expect(
      eliteBypassRes.errors.some(
        (e) => e.includes('Elite room #1 blocks') && e.includes('unresolved boss encounter #0'),
      ),
    ).toBe(true);

    // 7. Malformed containers/entries on a gridUsable=false frozen floor never throw or mutate
    const unusableGridRes = validateDungeonFloor(
      deepFreeze({
        ...base,
        width: 0,
        shrines: [
          null as unknown as ShrineNode,
          { ...shrine0, pos: { x: nullProto as unknown as number, y: 2 } },
        ],
        sanctuaries: 'bad' as unknown as readonly SanctuaryNode[],
        vaults: [
          {
            ...vault0,
            pos: {
              x: throwingObj as unknown as number,
              y: nullProto as unknown as number,
            },
          },
        ],
        encounters: [
          null as unknown as EncounterNode,
          { ...boss, resolved: undefined as unknown as boolean },
        ],
      }),
    );
    expect(unusableGridRes.ok).toBe(false);
    expect(unusableGridRes.errors.some((e) => e.includes('Invalid floor width'))).toBe(true);
    expect(
      unusableGridRes.errors.includes('floor.sanctuaries must be an array when defined'),
    ).toBe(true);
    expect(
      unusableGridRes.errors.includes('Shrine at index 0 is not a valid object'),
    ).toBe(true);
    expect(
      unusableGridRes.errors.includes('Encounter at index 0 is not a valid object'),
    ).toBe(true);
    expect(unusableGridRes.errors.some((e) => e.includes('non-boolean resolved'))).toBe(true);
    expect(
      unusableGridRes.errors.includes(
        `Shrine "${shrine0.id}" at ([object], 2) is not placed inside any shrine room`,
      ),
    ).toBe(true);
    expect(
      unusableGridRes.errors.includes(
        `Vault "${vault0.id}" at ([object], [object]) is not placed inside any vault room`,
      ),
    ).toBe(true);
    expect(
      unusableGridRes.errors.some((e) =>
        e.includes('has no corresponding ShrineNode inside its bounds'),
      ),
    ).toBe(true);
    expect(
      unusableGridRes.errors.some((e) =>
        e.includes('has no corresponding VaultNode inside its bounds'),
      ),
    ).toBe(true);
  });
});
