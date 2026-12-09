import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  applyPatrolLanternVisibility,
  createPatrolLanterns,
  findPath,
  generateDungeonFloor,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import type {
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  PatrolLanternNode,
  Point,
  Room,
  TileKind,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function createCursorRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function createAuditRng(seed: number): DungeonRng {
  let state = seed >>> 0;
  const nextFloat = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
  return {
    nextFloat,
    nextInt(min: number, maxInclusive: number): number {
      if (maxInclusive <= min) return min;
      return min + Math.floor(nextFloat() * (maxInclusive - min + 1));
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

function lanternEntersRoom(lantern: PatrolLanternNode, room: Room): boolean {
  return lantern.route.some((p) => pointInRoom(p, room));
}

function measureDualLanternOverlap(
  lanterns: readonly PatrolLanternNode[],
): {
  readonly l2UniqueTiles: number;
  readonly l2TotalTiles: number;
  readonly sharedTiles: number;
  readonly overlapRatio: number;
} {
  const l1 = lanterns[0];
  const l2 = lanterns[1];
  if (l1 === undefined || l2 === undefined) {
    return { l2UniqueTiles: 0, l2TotalTiles: 0, sharedTiles: 0, overlapRatio: 0 };
  }
  const set1 = new Set<string>(l1.route.map((p) => `${p.x},${p.y}`));
  const set2 = new Set<string>(l2.route.map((p) => `${p.x},${p.y}`));
  let sharedTiles = 0;
  for (const key of set2) {
    if (set1.has(key)) {
      sharedTiles += 1;
    }
  }
  const l2TotalTiles = set2.size;
  const l2UniqueTiles = l2TotalTiles - sharedTiles;
  const overlapRatio = l2TotalTiles > 0 ? sharedTiles / l2TotalTiles : 0;
  return { l2UniqueTiles, l2TotalTiles, sharedTiles, overlapRatio };
}

function assertValidClosedStep1Routes(
  floor: DungeonFloor,
  lanterns: readonly PatrolLanternNode[],
  label: string,
): void {
  expect(lanterns.length, `${label} lantern count >= 1`).toBeGreaterThanOrEqual(1);
  expect(lanterns.length, `${label} lantern count <= 2`).toBeLessThanOrEqual(2);
  for (const lantern of lanterns) {
    expect(lantern.route.length, `${label} ${lantern.id} route length >= 2`).toBeGreaterThanOrEqual(2);
    expect(lantern.routeIndex, `${label} ${lantern.id} routeIndex >= 0`).toBeGreaterThanOrEqual(0);
    expect(lantern.routeIndex, `${label} ${lantern.id} routeIndex < len`).toBeLessThan(lantern.route.length);
    for (let i = 0; i < lantern.route.length; i += 1) {
      const cur = lantern.route[i];
      const nxt = lantern.route[(i + 1) % lantern.route.length];
      expect(cur, `${label} ${lantern.id} step ${i}`).toBeDefined();
      expect(nxt, `${label} ${lantern.id} step ${i + 1}`).toBeDefined();
      if (cur === undefined || nxt === undefined) continue;
      const tile = floor.tiles[cur.y * floor.width + cur.x];
      expect(tile, `${label} ${lantern.id} tile at (${cur.x},${cur.y})`).toBeDefined();
      expect(tile, `${label} ${lantern.id} walkable at (${cur.x},${cur.y})`).not.toBe('wall');
      expect(
        manhattan(cur, nxt),
        `${label} ${lantern.id} step ${i} (${cur.x},${cur.y})->(${nxt.x},${nxt.y})`,
      ).toBe(1);
    }
  }
}

function isAdjacentToCorridor(floor: DungeonFloor, p: Point): boolean {
  const dirs: readonly (readonly [number, number])[] = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ];
  for (const [dx, dy] of dirs) {
    const nx = p.x + dx;
    const ny = p.y + dy;
    if (nx < 0 || nx >= floor.width || ny < 0 || ny >= floor.height) {
      continue;
    }
    if (floor.tiles[ny * floor.width + nx] === 'corridor') {
      return true;
    }
  }
  return false;
}

function hasPreventableDoorwayVault(floor: DungeonFloor): boolean {
  for (const v of floor.vaults ?? []) {
    if (!isAdjacentToCorridor(floor, v.pos)) {
      continue;
    }
    const vRoom = floor.rooms.find((r) => pointInRoom(v.pos, r));
    if (vRoom === undefined) {
      return true;
    }
    // Preventable if the vault room itself has at least one walkable non-doorway floor tile
    // not occupied by an encounter/shrine/sanctuary/stairs.
    for (let y = vRoom.y; y < vRoom.y + vRoom.height; y += 1) {
      for (let x = vRoom.x; x < vRoom.x + vRoom.width; x += 1) {
        if (floor.tiles[y * floor.width + x] !== 'floor') {
          continue;
        }
        const pt: Point = { x, y };
        if (isAdjacentToCorridor(floor, pt)) {
          continue;
        }
        const occupiedByEntity =
          floor.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y) ||
          floor.shrines.some((s) => s.pos.x === x && s.pos.y === y) ||
          (floor.sanctuaries ?? []).some((s) => s.pos.x === x && s.pos.y === y);
        if (!occupiedByEntity) {
          return true;
        }
      }
    }
  }
  return false;
}

function findBossHallWilds(floor: DungeonFloor): readonly string[] {
  const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
  if (bossRoom === undefined) {
    return [];
  }
  return floor.encounters
    .filter((e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, bossRoom))
    .map((e) => `${e.id}@(${e.pos.x},${e.pos.y})`);
}

function isVaultGuarded(floor: DungeonFloor): {
  readonly guarded: boolean;
  readonly unguardedDetails: readonly string[];
} {
  const details: string[] = [];
  for (const v of floor.vaults ?? []) {
    const vRoom = floor.rooms.find((r) => pointInRoom(v.pos, r));
    const inRoom =
      vRoom !== undefined
        ? floor.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, vRoom))
        : [];
    const alerted = alertEncountersNear(floor, v.pos, v.alertRadius);
    if (inRoom.length === 0 && alerted.alertedIds.length === 0) {
      details.push(`${v.id}@(${v.pos.x},${v.pos.y}) r=${v.alertRadius} room#${vRoom?.id ?? -1}`);
    }
  }
  return { guarded: details.length === 0, unguardedDetails: details };
}

const ALL_SIX_FLAGS = {
  useFloorProfile: true,
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
} as const satisfies DungeonConfig;

describe('Audit d8926a9d Simulation Fixes (#2, #3, #4)', () => {
  describe('Finding #2 [P1]: Optional 3F Patrol Lantern 2 never drops Boss Hall or Spawn Room avoidance masks', () => {
    it('prevents Lantern 2 from entering Boss Hall on compact 3F repros (28x20 s=3781, 3878; 32x22 s=996) and Spawn Room on 44x28 repros (s=19046, 30574)', () => {
      const bossRepros: readonly {
        readonly label: string;
        readonly width: number;
        readonly height: number;
        readonly seed: number;
      }[] = [
        { label: '28x20 F3 s=3781', width: 28, height: 20, seed: 3781 },
        { label: '28x20 F3 s=3878', width: 28, height: 20, seed: 3878 },
        { label: '32x22 F3 s=996', width: 32, height: 22, seed: 996 },
      ];

      for (const tc of bossRepros) {
        for (const [rngLabel, mkRng] of [
          ['audit', createAuditRng],
          ['cursor', createCursorRng],
        ] as const) {
          const label = `${tc.label} [${rngLabel}]`;
          const floor = deepFreeze(
            generateDungeonFloor(mkRng(tc.seed), {
              width: tc.width,
              height: tc.height,
              floorIndex: 3,
              ...ALL_SIX_FLAGS,
            }),
          );
          const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
          const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
          expect(bossRoom, `${label} bossRoom`).toBeDefined();
          expect(spawnRoom, `${label} spawnRoom`).toBeDefined();

          const lanterns = createPatrolLanterns(floor);
          assertValidClosedStep1Routes(floor, lanterns, label);
          const l2 = lanterns[1];
          if (l2 !== undefined && bossRoom !== undefined && spawnRoom !== undefined) {
            expect(
              lanternEntersRoom(l2, bossRoom),
              `${label}: Lantern 2 must NEVER enter Boss Hall #${bossRoom.id}`,
            ).toBe(false);
            expect(
              lanternEntersRoom(l2, spawnRoom),
              `${label}: Lantern 2 must NEVER enter Spawn Room #${spawnRoom.id}`,
            ).toBe(false);
          }
        }
      }

      const spawnRepros: readonly number[] = [19046, 30574];
      for (const seed of spawnRepros) {
        for (const [rngLabel, mkRng] of [
          ['audit', createAuditRng],
          ['cursor', createCursorRng],
        ] as const) {
          const label = `44x28 F3 s=${seed} [${rngLabel}]`;
          const floor = deepFreeze(
            generateDungeonFloor(mkRng(seed), {
              width: 44,
              height: 28,
              floorIndex: 3,
              ...ALL_SIX_FLAGS,
            }),
          );
          const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
          const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
          expect(bossRoom, `${label} bossRoom`).toBeDefined();
          expect(spawnRoom, `${label} spawnRoom`).toBeDefined();

          const lanterns = createPatrolLanterns(floor);
          assertValidClosedStep1Routes(floor, lanterns, label);
          const l2 = lanterns[1];
          if (l2 !== undefined && bossRoom !== undefined && spawnRoom !== undefined) {
            expect(
              lanternEntersRoom(l2, bossRoom),
              `${label}: Lantern 2 must NEVER enter Boss Hall #${bossRoom.id}`,
            ).toBe(false);
            expect(
              lanternEntersRoom(l2, spawnRoom),
              `${label}: Lantern 2 must NEVER enter Spawn Room #${spawnRoom.id}`,
            ).toBe(false);
          }
        }
      }
    });

    it('achieves 0/300 compact (28x20, 32x22, 24x18) and 0/100 standard (44x28) Lantern 2 Boss Hall and Spawn Room intrusions', () => {
      const bossHits: string[] = [];
      const spawnHits: string[] = [];
      let compactChecked = 0;
      let compactBossLitByL2 = 0;

      const compactSpecs: readonly (readonly [number, number, number])[] = [
        [28, 20, 3701],
        [32, 22, 901],
        [24, 18, 2001],
      ];

      for (const [width, height, startSeed] of compactSpecs) {
        for (let offset = 0; offset < 100; offset += 1) {
          const seed = startSeed + offset;
          compactChecked += 1;
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width,
            height,
            floorIndex: 3,
            ...ALL_SIX_FLAGS,
          });
          const lanterns = createPatrolLanterns(floor);
          assertValidClosedStep1Routes(floor, lanterns, `${width}x${height} F3 s=${seed}`);

          const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
          const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
          const l2 = lanterns[1];
          if (l2 !== undefined) {
            if (bossRoom !== undefined && lanternEntersRoom(l2, bossRoom)) {
              bossHits.push(`${width}x${height} F3 s=${seed}`);
              const bossEnc = floor.encounters.find((e) => e.tier === 'boss');
              if (bossEnc !== undefined) {
                const litL2 = applyPatrolLanternVisibility(floor, [l2]);
                if (litL2.visible[bossEnc.pos.y * floor.width + bossEnc.pos.x] === true) {
                  compactBossLitByL2 += 1;
                }
              }
            }
            if (spawnRoom !== undefined && lanternEntersRoom(l2, spawnRoom)) {
              spawnHits.push(`${width}x${height} F3 s=${seed}`);
            }
          }
        }
      }

      for (let seed = 19001; seed <= 19100; seed += 1) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        const lanterns = createPatrolLanterns(floor);
        assertValidClosedStep1Routes(floor, lanterns, `44x28 F3 s=${seed}`);
        const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        const l2 = lanterns[1];
        if (l2 !== undefined) {
          if (bossRoom !== undefined && lanternEntersRoom(l2, bossRoom)) {
            bossHits.push(`44x28 F3 s=${seed}`);
          }
          if (spawnRoom !== undefined && lanternEntersRoom(l2, spawnRoom)) {
            spawnHits.push(`44x28 F3 s=${seed}`);
          }
        }
      }

      expect(compactChecked).toBe(300);
      expect(
        bossHits,
        `Found ${bossHits.length} Lantern 2 Boss Hall intrusions (${compactBossLitByL2} lighting Boss): ${bossHits.slice(0, 10).join(', ')}`,
      ).toEqual([]);
      expect(
        spawnHits,
        `Found ${spawnHits.length} Lantern 2 Spawn Room intrusions: ${spawnHits.slice(0, 10).join(', ')}`,
      ).toEqual([]);
    });
  });

  describe('Finding #3 [P2]: Weighted Lantern 2 routing discovers disjoint flanking loops and enforces minimum distinct-tile floor', () => {
    it('routes Lantern 2 along an unoccupied flanking loop instead of collapsing onto Lantern 1 spine (synthetic + 44x28 F3 s=28216, 24286, 706)', () => {
      // 1. Synthetic flanking-loop floor:
      //    Lantern 1 connects rWest (left) <-> rEast (right) via the shortest horizontal central spine.
      //    Lantern 2's unused anchors rMidL <-> rMidR sit just off that spine, connected BOTH by
      //    the shorter occupied spine (10 steps, high overlap) AND by an unoccupied northern flanking
      //    loop (14 steps, 0% overlap). Weighted routing (cost 1 vs 4) must take the 0%-overlap loop!
      const width = 27;
      const height = 15;
      const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
      const setTile = (x: number, y: number, kind: TileKind): void => {
        tiles[y * width + x] = kind;
      };
      const rooms: Room[] = [];
      const carveRoom = (
        id: number,
        x: number,
        y: number,
        w: number,
        h: number,
        kind: Room['kind'],
      ): Room => {
        for (let ry = y; ry < y + h; ry += 1) {
          for (let rx = x; rx < x + w; rx += 1) {
            setTile(rx, ry, 'floor');
          }
        }
        const room: Room = {
          id,
          x,
          y,
          width: w,
          height: h,
          center: { x: x + Math.floor(w / 2), y: y + Math.floor(h / 2) },
          kind,
        };
        rooms.push(room);
        return room;
      };

      const rSpawn = carveRoom(0, 1, 11, 3, 3, 'spawn'); // dead-end bottom-left
      const rWest = carveRoom(1, 1, 6, 3, 3, 'normal'); // center (2,7)
      const rMidL = carveRoom(2, 7, 6, 3, 3, 'shrine'); // center (8,7)
      const rMidR = carveRoom(3, 17, 6, 3, 3, 'vault'); // center (18,7)
      const rEast = carveRoom(4, 23, 6, 3, 3, 'normal'); // center (24,7)
      const rBoss = carveRoom(5, 23, 11, 3, 3, 'stairs'); // dead-end bottom-right

      // Central spine y = 7 linking rWest -> rMidL -> rMidR -> rEast
      for (let x = 4; x <= 22; x += 1) {
        if (tiles[7 * width + x] === 'wall') setTile(x, 7, 'corridor');
      }
      // Spawn & Boss stubs at bottom
      setTile(2, 9, 'corridor');
      setTile(2, 10, 'corridor');
      setTile(24, 9, 'corridor');
      setTile(24, 10, 'corridor');

      // Northern unoccupied flanking loop from rMidL (8,6) up to y=2, across x=8..18, down to rMidR (18,6)
      // Length between (8,7) and (18,7): via spine = 10 steps (all occupied by Lantern 1!);
      // via north loop = 5 + 10 + 5 = 20 steps (0 occupied intermediate tiles -> weighted cost 20 < 10*4=40!).
      for (let y = 2; y <= 5; y += 1) {
        setTile(8, y, 'corridor');
        setTile(18, y, 'corridor');
      }
      for (let x = 8; x <= 18; x += 1) {
        setTile(x, 2, 'corridor');
      }

      const synthFloor: DungeonFloor = deepFreeze({
        width,
        height,
        floorIndex: 3,
        isBossFloor: true,
        stairsUnlocked: false,
        tiles,
        rooms,
        playerPos: rSpawn.center,
        stairsPos: rBoss.center,
        encounters: [],
        shrines: [],
        visionRadius: 7,
        visible: new Array<boolean>(width * height).fill(false),
        explored: new Array<boolean>(width * height).fill(false),
      });

      const synthLanterns = createPatrolLanterns(synthFloor);
      expect(synthLanterns.length).toBe(2);
      assertValidClosedStep1Routes(synthFloor, synthLanterns, 'synthetic flanking loop');
      const synthOverlap = measureDualLanternOverlap(synthLanterns);
      // Lantern 2 should take the northern flanking loop (y=2), avoiding the central spine (y=7)!
      expect(
        synthLanterns[1]?.route.some((p) => p.y === 2),
        `Lantern 2 must take northern flanking loop y=2 (overlap=${JSON.stringify(synthOverlap)})`,
      ).toBe(true);
      expect(synthOverlap.l2UniqueTiles).toBeGreaterThanOrEqual(15);
      expect(synthOverlap.overlapRatio).toBeLessThan(0.2);

      // 2. Real generated 44x28 F3 repro seeds (exact audit RNG + cursor RNG):
      //    - s=28216: disjoint flanking loop exists -> must achieve low overlap (<= 65%, >= 4 unique)
      //    - s=24286: previously emitted 16/16 (0 unique tiles, 100% subset!) -> must NOT emit degenerate L2
      //    - s=706: previously emitted 86.7% overlap -> must achieve <= 65% overlap (or cleanly omit L2)
      for (const seed of [28216, 24286, 706]) {
        for (const [rngLabel, mkRng] of [
          ['audit', createAuditRng],
          ['cursor', createCursorRng],
        ] as const) {
          const label = `44x28 F3 s=${seed} [${rngLabel}]`;
          const floor = deepFreeze(
            generateDungeonFloor(mkRng(seed), {
              width: 44,
              height: 28,
              floorIndex: 3,
              ...ALL_SIX_FLAGS,
            }),
          );
          const lanterns = createPatrolLanterns(floor);
          assertValidClosedStep1Routes(floor, lanterns, label);
          if (seed === 28216) {
            expect(lanterns.length, `${label} should keep 2 lanterns via flanking loop`).toBe(2);
          }
          if (lanterns.length === 2) {
            const ov = measureDualLanternOverlap(lanterns);
            expect(
              ov.l2UniqueTiles,
              `${label} unique tiles (${JSON.stringify(ov)})`,
            ).toBeGreaterThanOrEqual(4);
            expect(
              ov.l2UniqueTiles * 20,
              `${label} >= 35% distinct coverage (${JSON.stringify(ov)})`,
            ).toBeGreaterThanOrEqual(ov.l2TotalTiles * 7);
            expect(
              ov.overlapRatio,
              `${label} overlap <= 0.65 (${JSON.stringify(ov)})`,
            ).toBeLessThanOrEqual(0.65);
          }
        }
      }
    });

    it('enforces >= 4 unique tiles and >= 35% distinct coverage (<= 65% overlap) across 200 standard 44x28 and 100 compact 28x20 F3 floors with 0 degenerate L2 routes', () => {
      const violations: string[] = [];
      let standardDualCount = 0;

      for (const [width, height, startSeed, count] of [
        [44, 28, 28101, 200],
        [28, 20, 4101, 100],
      ] as const) {
        for (let offset = 0; offset < count; offset += 1) {
          const seed = startSeed + offset;
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width,
            height,
            floorIndex: 3,
            ...ALL_SIX_FLAGS,
          });
          const lanterns = createPatrolLanterns(floor);
          assertValidClosedStep1Routes(floor, lanterns, `${width}x${height} F3 s=${seed}`);
          if (lanterns.length === 2) {
            if (width === 44) standardDualCount += 1;
            const ov = measureDualLanternOverlap(lanterns);
            if (ov.l2UniqueTiles < 4 || ov.l2UniqueTiles * 20 < ov.l2TotalTiles * 7) {
              violations.push(
                `${width}x${height} F3 s=${seed}: unique=${ov.l2UniqueTiles}/${ov.l2TotalTiles} (ov=${ov.overlapRatio.toFixed(3)})`,
              );
            }
          }
        }
      }

      // Standard 44x28 F3 floors must continue emitting 2 lanterns on the vast majority of seeds.
      expect(standardDualCount).toBeGreaterThanOrEqual(160);
      expect(
        violations,
        `Found ${violations.length} degenerate/high-overlap Lantern 2 routes (first 10): ${violations.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });
  });

  describe('Finding #4 [P1] + R1 d1c1d6ae P1-1/P1-2/P1-3: Boss-constrained 28x20 5F floors never emit 0-sentinel freebie Vaults, doorway Vaults, or Boss Hall wilds', () => {
    it('eliminates 0-sentinel freebie Vaults on all 7 28x20 F5 repros (audit s=1709, 2388, 5395, 804 + cursor s=570, 2327, 2625) with 0 doorway Vaults, 0 Boss Hall wilds, zero RNG drift, and full toggle parity', () => {
      const reproCases: readonly {
        readonly seed: number;
        readonly rngLabel: string;
        readonly mkRng: (seed: number) => DungeonRng;
      }[] = [
        { seed: 1709, rngLabel: 'audit', mkRng: createAuditRng },
        { seed: 2388, rngLabel: 'audit', mkRng: createAuditRng },
        { seed: 5395, rngLabel: 'audit', mkRng: createAuditRng },
        { seed: 804, rngLabel: 'audit', mkRng: createAuditRng },
        { seed: 570, rngLabel: 'cursor', mkRng: createCursorRng },
        { seed: 2327, rngLabel: 'cursor', mkRng: createCursorRng },
        { seed: 2625, rngLabel: 'cursor', mkRng: createCursorRng },
      ];
      for (const { seed, rngLabel, mkRng } of reproCases) {
        const vaultOnlyFloor = generateDungeonFloor(mkRng(seed), {
          width: 28,
          height: 20,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
        for (const variant of [
          { tag: 'all6', flags: ALL_SIX_FLAGS },
          {
            tag: 'sanc+vault',
            flags: { useFloorProfile: true, includeSanctuary: true, includeVault: true },
          },
        ] as const) {
          const label = `28x20 F5 s=${seed} [${rngLabel}] (${variant.tag})`;
          const rngTest = mkRng(seed);
          const floor = generateDungeonFloor(rngTest, {
            width: 28,
            height: 20,
            floorIndex: 5,
            ...variant.flags,
          });
          const rngBase = mkRng(seed);
          const floorBase = generateDungeonFloor(rngBase, {
            width: 28,
            height: 20,
            floorIndex: 5,
            useFloorProfile: true,
          });
          const rngNoSecret = mkRng(seed);
          const floorNoSecret = generateDungeonFloor(rngNoSecret, {
            width: 28,
            height: 20,
            floorIndex: 5,
            ...variant.flags,
            includeSecretRoom: false,
          });

          expect(rngTest.nextInt(0, 1_000_000), `${label} zero RNG drift`).toBe(
            rngBase.nextInt(0, 1_000_000),
          );
          expect(floorNoSecret.tiles, `${label} exact tile parity`).toEqual(floorBase.tiles);
          expect(floor.vaults, `${label} vault toggle parity`).toEqual(vaultOnlyFloor.vaults);

          const val = validateDungeonFloor(floor, { requireBossHall: true });
          expect(val.ok, `${label}: ${val.errors.join(' | ')}`).toBe(true);
          expect(floor.vaults?.length ?? 0, `${label} vault exists`).toBeGreaterThanOrEqual(1);

          const vault = floor.vaults?.[0];
          expect(vault, `${label} vault[0]`).toBeDefined();
          if (vault !== undefined) {
            expect(Number.isInteger(vault.alertRadius), `${label} integer alertRadius`).toBe(true);
            expect(vault.alertRadius, `${label} alertRadius >= 9`).toBeGreaterThanOrEqual(9);
            expect(vault.alertRadius, `${label} alertRadius <= 64`).toBeLessThanOrEqual(64);
            expect(
              isAdjacentToCorridor(floor, vault.pos),
              `${label} vault must not sit on a doorway tile (${vault.pos.x},${vault.pos.y})`,
            ).toBe(false);
            const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
            expect(
              alerted.alertedIds.length,
              `${label} alertEncountersNear(r=${vault.alertRadius}) must wake >= 1 sentinel`,
            ).toBeGreaterThanOrEqual(1);

            // Runtime chase-persistence check (R2 ef45094d [P1]): simulate opening the Vault on
            // `vault.pos` (matching `handleChooseVault`) and running `advanceEncounters` both on
            // `vault.pos` AND after stepping 1 tile out toward `stairsPos` and `playerPos` —
            // expanded-radius Vault sentinels must NEVER snap back to 'idle' with 0 chase steps!
            const openedVaults = (floor.vaults ?? []).map((v) =>
              v.id === vault.id ? { ...v, opened: true } : v,
            );
            const postPlunderBase: DungeonFloor = {
              ...alerted.floor,
              vaults: openedVaults,
              playerPos: vault.pos,
            };
            const onVaultStep = advanceEncounters(postPlunderBase);
            const onVaultChasing = onVaultStep.floor.encounters.filter(
              (e) => !e.resolved && e.aiState === 'chasing',
            );
            expect(
              onVaultChasing.length,
              `${label} post-plunder on vault.pos (r=${vault.alertRadius}) must keep >= 1 sentinel chasing`,
            ).toBeGreaterThanOrEqual(1);
            expect(
              onVaultStep.triggeredEncounterId !== null || onVaultStep.movedEncounters.length >= 1,
              `${label} post-plunder on vault.pos (r=${vault.alertRadius}) must move or engage sentinel`,
            ).toBe(true);

            for (const targetLabel of ['stairs', 'spawn'] as const) {
              const goal = targetLabel === 'stairs' ? floor.stairsPos : floor.playerPos;
              const escapePath = findPath(postPlunderBase, vault.pos, goal);
              const firstExitStep = escapePath?.[1];
              if (firstExitStep !== undefined) {
                const afterStepOut = advanceEncounters({
                  ...postPlunderBase,
                  playerPos: firstExitStep,
                });
                const chasingAfterStepOut = afterStepOut.floor.encounters.filter(
                  (e) => !e.resolved && e.aiState === 'chasing',
                );
                expect(
                  chasingAfterStepOut.length,
                  `${label} post-plunder step toward ${targetLabel} (${firstExitStep.x},${firstExitStep.y}) must keep >= 1 sentinel chasing`,
                ).toBeGreaterThanOrEqual(1);
                expect(
                  afterStepOut.triggeredEncounterId !== null ||
                    afterStepOut.movedEncounters.length >= 1,
                  `${label} post-plunder step toward ${targetLabel} must move or engage sentinel`,
                ).toBe(true);
              }
            }
          }

          expect(
            findBossHallWilds(floor),
            `${label} must have 0 Boss Hall wild encounters`,
          ).toEqual([]);
          const guardAudit = isVaultGuarded(floor);
          expect(
            guardAudit.unguardedDetails,
            `${label} must have >= 1 in-room or alert-radius sentinel`,
          ).toEqual([]);
        }
      }

      // Explicit R1 P1-1 (doorway Vault on 24x18 F5 cursor s=803) and P1-2 (28x20 Boss Hall wilds) regressions
      const compactDoorwayRepro = generateDungeonFloor(createCursorRng(803), {
        width: 24,
        height: 18,
        floorIndex: 5,
        ...ALL_SIX_FLAGS,
      });
      expect(validateDungeonFloor(compactDoorwayRepro, { requireBossHall: true }).ok).toBe(true);
      expect(isVaultGuarded(compactDoorwayRepro).unguardedDetails).toEqual([]);
      expect(hasPreventableDoorwayVault(compactDoorwayRepro)).toBe(false);
      if (compactDoorwayRepro.vaults?.[0] !== undefined) {
        const cv = compactDoorwayRepro.vaults[0];
        expect(isAdjacentToCorridor(compactDoorwayRepro, cv.pos)).toBe(false);
        const cvAlerted = alertEncountersNear(compactDoorwayRepro, cv.pos, cv.alertRadius);
        expect(cvAlerted.alertedIds.length).toBeGreaterThanOrEqual(1);
        const cvOpened: DungeonFloor = {
          ...cvAlerted.floor,
          vaults: compactDoorwayRepro.vaults.map((v) =>
            v.id === cv.id ? { ...v, opened: true } : v,
          ),
          playerPos: cv.pos,
        };
        const cvAdvance = advanceEncounters(cvOpened);
        expect(
          cvAdvance.floor.encounters.filter((e) => !e.resolved && e.aiState === 'chasing').length,
          '24x18 F5 s=803 post-plunder must keep >= 1 sentinel chasing',
        ).toBeGreaterThanOrEqual(1);
        expect(
          cvAdvance.triggeredEncounterId !== null || cvAdvance.movedEncounters.length >= 1,
          '24x18 F5 s=803 post-plunder must move or engage sentinel',
        ).toBe(true);
      }

      const bossWildRepros: readonly (readonly [string, (seed: number) => DungeonRng, number])[] = [
        ['audit', createAuditRng, 1709],
        ['audit', createAuditRng, 2388],
        ['audit', createAuditRng, 5395],
        ['cursor', createCursorRng, 570],
        ['cursor', createCursorRng, 9262],
        ['cursor', createCursorRng, 467],
        ['cursor', createCursorRng, 1146],
        ['cursor', createCursorRng, 2343],
      ];
      for (const [rngLabel, mkRng, seed] of bossWildRepros) {
        const floor = generateDungeonFloor(mkRng(seed), {
          width: 28,
          height: 20,
          floorIndex: 5,
          ...ALL_SIX_FLAGS,
        });
        expect(
          findBossHallWilds(floor),
          `28x20 F5 s=${seed} [${rngLabel}] must have 0 Boss Hall wilds`,
        ).toEqual([]);
        expect(
          isVaultGuarded(floor).unguardedDetails,
          `28x20 F5 s=${seed} [${rngLabel}] must be guarded`,
        ).toEqual([]);
        expect(
          hasPreventableDoorwayVault(floor),
          `28x20 F5 s=${seed} [${rngLabel}] must have 0 preventable doorway vaults`,
        ).toBe(false);
      }
    });

    it('keeps 0 unguarded vaults, 0 preventable doorway vaults, and 0 Boss Hall wilds across 3,000 28x20 F5 cursor seeds + 300 audit seeds + 44x28 / 24x18 / 18x14 sweeps', () => {
      const unguardedHits: string[] = [];
      const valErrors: string[] = [];
      const bossWildHits: string[] = [];
      const doorwayVaultHits: string[] = [];

      // 3,000 28x20 F5 cursor seeds (full guard, doorway, Boss Hall wild, alertRadius bound audit)
      for (let seed = 1; seed <= 3000; seed += 1) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 28,
          height: 20,
          floorIndex: 5,
          ...ALL_SIX_FLAGS,
        });
        if (seed <= 150) {
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            valErrors.push(`28x20 F5 s=${seed} [cursor]: ${val.errors.join(' | ')}`);
          }
        }
        const guardAudit = isVaultGuarded(floor);
        if (!guardAudit.guarded) {
          unguardedHits.push(
            `28x20 F5 s=${seed} [cursor]: ${guardAudit.unguardedDetails.join(',')}`,
          );
        }
        const wilds = findBossHallWilds(floor);
        if (wilds.length > 0) {
          bossWildHits.push(`28x20 F5 s=${seed} [cursor]: ${wilds.join(',')}`);
        }
        if (hasPreventableDoorwayVault(floor)) {
          doorwayVaultHits.push(`28x20 F5 s=${seed} [cursor]`);
        }
        for (const v of floor.vaults ?? []) {
          if (!Number.isInteger(v.alertRadius) || v.alertRadius < 9 || v.alertRadius > 64) {
            valErrors.push(`28x20 F5 s=${seed} [cursor]: out-of-range alertRadius=${v.alertRadius}`);
          }
        }
      }

      // 300 28x20 F5 audit seeds (full validator + guard + doorway + Boss Hall wild audit)
      for (let seed = 1501; seed <= 1800; seed += 1) {
        const floor = generateDungeonFloor(createAuditRng(seed), {
          width: 28,
          height: 20,
          floorIndex: 5,
          ...ALL_SIX_FLAGS,
        });
        const val = validateDungeonFloor(floor, { requireBossHall: true });
        if (!val.ok) {
          valErrors.push(`28x20 F5 s=${seed} [audit]: ${val.errors.join(' | ')}`);
        }
        const guardAudit = isVaultGuarded(floor);
        if (!guardAudit.guarded) {
          unguardedHits.push(
            `28x20 F5 s=${seed} [audit]: ${guardAudit.unguardedDetails.join(',')}`,
          );
        }
        const wilds = findBossHallWilds(floor);
        if (wilds.length > 0) {
          bossWildHits.push(`28x20 F5 s=${seed} [audit]: ${wilds.join(',')}`);
        }
        if (hasPreventableDoorwayVault(floor)) {
          doorwayVaultHits.push(`28x20 F5 s=${seed} [audit]`);
        }
      }

      // 100 seeds each of 44x28, 24x18, 18x14 F5
      for (const [width, height] of [
        [44, 28],
        [24, 18],
        [18, 14],
      ] as const) {
        for (let seed = 2001; seed <= 2100; seed += 1) {
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width,
            height,
            floorIndex: 5,
            ...ALL_SIX_FLAGS,
          });
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            valErrors.push(`${width}x${height} F5 s=${seed}: ${val.errors.join(' | ')}`);
          }
          const guardAudit = isVaultGuarded(floor);
          if (!guardAudit.guarded) {
            unguardedHits.push(
              `${width}x${height} F5 s=${seed}: ${guardAudit.unguardedDetails.join(',')}`,
            );
          }
          if (hasPreventableDoorwayVault(floor)) {
            doorwayVaultHits.push(`${width}x${height} F5 s=${seed}`);
          }
          if (width === 44) {
            const wilds = findBossHallWilds(floor);
            if (wilds.length > 0) {
              bossWildHits.push(`44x28 F5 s=${seed}: ${wilds.join(',')}`);
            }
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(
        bossWildHits,
        `Found ${bossWildHits.length} Boss Hall wilds (first 10): ${bossWildHits.slice(0, 10).join('; ')}`,
      ).toEqual([]);
      expect(
        doorwayVaultHits,
        `Found ${doorwayVaultHits.length} preventable doorway vaults (first 10): ${doorwayVaultHits.slice(0, 10).join('; ')}`,
      ).toEqual([]);
      expect(
        unguardedHits,
        `Found ${unguardedHits.length} unguarded vaults (first 10): ${unguardedHits.slice(0, 10).join('; ')}`,
      ).toEqual([]);

      // Standard-radius (<= 9) / unopened / malformed vaults must not extend leash or throw
      const s2327 = generateDungeonFloor(createCursorRng(2327), {
        width: 28,
        height: 20,
        floorIndex: 5,
        ...ALL_SIX_FLAGS,
      });
      const v2327 = s2327.vaults?.[0];
      expect(v2327).toBeDefined();
      if (v2327 !== undefined) {
        const alerted2327 = alertEncountersNear(s2327, v2327.pos, v2327.alertRadius);
        // Unopened expanded vault keeps default leash (drops distant sentinel on vault.pos)
        const unopenedStep = advanceEncounters({
          ...alerted2327.floor,
          playerPos: v2327.pos,
        });
        expect(
          unopenedStep.floor.encounters.filter((e) => !e.resolved && e.aiState === 'chasing').length,
          'unopened expanded vault must not alter default leash',
        ).toBe(0);
        // Standard alertRadius=9 opened vault keeps default leash
        const stdRadiusStep = advanceEncounters({
          ...alerted2327.floor,
          vaults: [{ ...v2327, opened: true, alertRadius: 9 }],
          playerPos: v2327.pos,
        });
        expect(
          stdRadiusStep.floor.encounters.filter((e) => !e.resolved && e.aiState === 'chasing').length,
          'standard alertRadius=9 opened vault must keep default leash',
        ).toBe(0);
        // Malformed vault entries must never throw or leak infinite leash
        const malformedStep = advanceEncounters({
          ...alerted2327.floor,
          vaults: [
            null as unknown as typeof v2327,
            { ...v2327, opened: true, alertRadius: Number.NaN },
            { ...v2327, opened: true, alertRadius: Number.POSITIVE_INFINITY },
            { ...v2327, opened: true, alertRadius: -5 },
          ],
          playerPos: v2327.pos,
        });
        expect(
          malformedStep.floor.encounters.filter((e) => !e.resolved && e.aiState === 'chasing').length,
          'malformed vault entries must safely fall back to default leash',
        ).toBe(0);
      }
    }, 20_000);
  });

  describe('Audit 2ebd6928 #1 [P1]: Step 9.5 Altar candidate ordering preserves optional side chambers and detour-loop traps before preferring encounter-free rooms', () => {
    it('preserves eliteTrials.length === 1 and traps.length >= 1 on all 7 verified RED->GREEN repros (44x28 3F s=454052, 40x28 1F s=248492, 28x20 1F s=22092/22118/22158/22322/22400) with full toggle parity', () => {
      const repros: readonly {
        readonly label: string;
        readonly width: number;
        readonly height: number;
        readonly floorIndex: number;
        readonly seed: number;
        readonly requireBossHall: boolean;
      }[] = [
        {
          label: '44x28 3F Boss s=454052',
          width: 44,
          height: 28,
          floorIndex: 3,
          seed: 454052,
          requireBossHall: true,
        },
        {
          label: '40x28 1F s=248492',
          width: 40,
          height: 28,
          floorIndex: 1,
          seed: 248492,
          requireBossHall: false,
        },
        {
          label: '28x20 1F s=22092',
          width: 28,
          height: 20,
          floorIndex: 1,
          seed: 22092,
          requireBossHall: false,
        },
        {
          label: '28x20 1F s=22118',
          width: 28,
          height: 20,
          floorIndex: 1,
          seed: 22118,
          requireBossHall: false,
        },
        {
          label: '28x20 1F s=22158',
          width: 28,
          height: 20,
          floorIndex: 1,
          seed: 22158,
          requireBossHall: false,
        },
        {
          label: '28x20 1F s=22322',
          width: 28,
          height: 20,
          floorIndex: 1,
          seed: 22322,
          requireBossHall: false,
        },
        {
          label: '28x20 1F s=22400',
          width: 28,
          height: 20,
          floorIndex: 1,
          seed: 22400,
          requireBossHall: false,
        },
      ];

      const starvationFailures: string[] = [];
      for (const tc of repros) {
        const rngFull = createCursorRng(tc.seed);
        const fullFloor = generateDungeonFloor(rngFull, {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
        });
        const rngBase = createCursorRng(tc.seed);
        const baseFloor = generateDungeonFloor(rngBase, {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          useFloorProfile: true,
        });
        const noSecretFloor = generateDungeonFloor(createCursorRng(tc.seed), {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
          includeSecretRoom: false,
        });
        const noTrapsFloor = generateDungeonFloor(createCursorRng(tc.seed), {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
          includeTraps: false,
          includeSecretRoom: false,
        });
        const noEliteFloor = generateDungeonFloor(createCursorRng(tc.seed), {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
          includeEliteTrial: false,
          includeTraps: false,
          includeSecretRoom: false,
        });

        expect(rngFull.nextInt(0, 1_000_000), `${tc.label} zero RNG drift`).toBe(
          rngBase.nextInt(0, 1_000_000),
        );
        expect(noSecretFloor.tiles, `${tc.label} exact tile parity`).toEqual(baseFloor.tiles);
        expect(noTrapsFloor.altars, `${tc.label} altar independent of includeTraps`).toEqual(
          fullFloor.altars,
        );
        expect(
          noTrapsFloor.eliteTrials,
          `${tc.label} eliteTrial independent of includeTraps`,
        ).toEqual(fullFloor.eliteTrials);
        expect(noEliteFloor.altars, `${tc.label} altar independent of includeEliteTrial`).toEqual(
          fullFloor.altars,
        );

        const val = validateDungeonFloor(fullFloor, {
          requireBossHall: tc.requireBossHall,
        });
        expect(val.ok, `${tc.label}: ${val.errors.join(' | ')}`).toBe(true);
        expect(fullFloor.altars?.length ?? 0, `${tc.label} altar exists`).toBe(1);
        expect(isVaultGuarded(fullFloor).unguardedDetails, `${tc.label} vault guarded`).toEqual(
          [],
        );
        const eliteCount = fullFloor.eliteTrials?.length ?? 0;
        const trapCount = fullFloor.traps?.length ?? 0;
        if (eliteCount !== 1 || trapCount < 1) {
          starvationFailures.push(
            `${tc.label}: eliteTrials=${eliteCount}, traps=${trapCount}`,
          );
        }
      }
      expect(starvationFailures).toEqual([]);
    });
  });
});
