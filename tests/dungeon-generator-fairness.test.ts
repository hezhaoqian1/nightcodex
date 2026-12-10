import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  generateDungeonFloor,
  isWalkable,
  tileAt,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import { countRoomDoorways } from '../src/sim/dungeon/generator';
import type {
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  EncounterNode,
  Point,
  Room,
  TileKind,
} from '../src/sim/dungeon';

/** Self-contained deterministic Mulberry32 PRNG for isolated fairness tests. */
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

function isOrthogonallyAdjacentToRoom(p: Point, r: Room): boolean {
  const dirs: readonly Point[] = [
    { x: 0, y: -1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ];
  for (const d of dirs) {
    if (pointInRoom({ x: p.x + d.x, y: p.y + d.y }, r)) {
      return true;
    }
  }
  return false;
}

function computeBfsDistances(
  floor: DungeonFloor,
  origin: Point,
  maxDistance = Number.POSITIVE_INFINITY,
): Int32Array {
  const { width, height, tiles } = floor;
  const total = width * height;
  const dist = new Int32Array(total);
  dist.fill(-1);

  const startIdx = origin.y * width + origin.x;
  const startTile = tiles[startIdx];
  if (startTile === undefined || startTile === 'wall') {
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
    if (curDist >= maxDistance) continue;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);

    for (let dir = 0; dir < 4; dir++) {
      const nx = cx + (dx[dir] ?? 0);
      const ny = cy + (dy[dir] ?? 0);
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1) continue;
      const nt = tiles[nIdx];
      if (nt === undefined || nt === 'wall') continue;
      dist[nIdx] = curDist + 1;
      queue[tail++] = nIdx;
    }
  }

  return dist;
}

function isTurn0Ambush(floor: DungeonFloor, enc: EncounterNode): boolean {
  if (enc.resolved) return false;
  const idx = enc.pos.y * floor.width + enc.pos.x;
  return (
    floor.visible[idx] === true &&
    manhattan(enc.pos, floor.playerPos) <= enc.aggroRadius
  );
}

function buildSyntheticFloor(rows: readonly string[], playerPos: Point): DungeonFloor {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];
  let stairsPos: Point = { x: playerPos.x, y: playerPos.y };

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

  const visionRadius = 6;
  const visible = computeVisible(width, height, tiles, playerPos, visionRadius);
  return {
    width,
    height,
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: [
      {
        id: 0,
        x: 1,
        y: 1,
        width: Math.max(1, width - 2),
        height: Math.max(1, height - 2),
        center: playerPos,
        kind: 'spawn',
      },
    ],
    playerPos,
    stairsPos,
    encounters: [],
    shrines: [],
    visionRadius,
    visible,
    explored: visible.slice(),
  };
}

describe('dungeon generator fairness & safety regressions (audit 143d2654)', () => {
  describe('Finding #1: Turn-0 LOS + aggroRadius guard for room and corridor encounters', () => {
    it('prevents Turn-1 LOS+aggro room and corridor ambushes across 1000 standard 44x28 floors (500 legacy + 500 five-floor profiles) both with and without vault/sanctuary/traps', () => {
      let totalFloors = 0;
      let totalEncounters = 0;
      let turn0RoomAmbushes = 0;
      let turn0CorridorAmbushes = 0;
      let turn0EliteAmbushes = 0;
      let turn1AdvanceAggros = 0;
      const sampleFailures: string[] = [];

      const checkFloor = (
        floor: DungeonFloor,
        label: string,
      ): void => {
        for (const enc of floor.encounters) {
          if (isTurn0Ambush(floor, enc)) {
            const tile = floor.tiles[enc.pos.y * floor.width + enc.pos.x];
            if (tile === 'corridor') {
              turn0CorridorAmbushes++;
            } else {
              turn0RoomAmbushes++;
            }
            if (enc.tier === 'elite') {
              turn0EliteAmbushes++;
            }
            if (sampleFailures.length < 10) {
              sampleFailures.push(
                `${label} ${enc.id}(${enc.tier}) tile=${String(tile)} dist=${manhattan(enc.pos, floor.playerPos)}/${enc.aggroRadius}`,
              );
            }
          }
        }

        const turn1 = advanceEncounters(floor);
        const aggroedOnTurn1 = turn1.floor.encounters.filter(
          (e) => !e.resolved && e.aiState === 'chasing',
        );
        if (aggroedOnTurn1.length > 0 || turn1.triggeredEncounterId !== undefined) {
          turn1AdvanceAggros += Math.max(1, aggroedOnTurn1.length);
        }
      };

      const inspectFloor = (seed: number, floorIndex: number, useFloorProfile: boolean): void => {
        // Check base floor (no Step 9 sentinel relocation) so vault relocation cannot mask Step 6 ambushes
        const baseFloor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile,
        });
        checkFloor(baseFloor, `base seed=${seed} F${floorIndex} profile=${String(useFloorProfile)}`);

        const floor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
        });
        totalFloors++;
        totalEncounters += floor.encounters.length;
        checkFloor(floor, `full seed=${seed} F${floorIndex} profile=${String(useFloorProfile)}`);
      };

      // 500 legacy floors across 1F..5F
      for (let i = 0; i < 500; i++) {
        inspectFloor((i + 1) * 7919 + 17, (i % 5) + 1, false);
      }
      // 500 five-floor profile floors across 1F..5F
      for (let i = 0; i < 500; i++) {
        inspectFloor((i + 1) * 7919 + 100003, (i % 5) + 1, true);
      }

      expect(totalFloors).toBe(1000);
      expect(totalEncounters).toBeGreaterThanOrEqual(4000);
      expect(
        {
          turn0RoomAmbushes,
          turn0CorridorAmbushes,
          turn0EliteAmbushes,
          turn1AdvanceAggros,
        },
        `Turn-0/Turn-1 ambush failures: ${sampleFailures.join('; ')}`,
      ).toEqual({
        turn0RoomAmbushes: 0,
        turn0CorridorAmbushes: 0,
        turn0EliteAmbushes: 0,
        turn1AdvanceAggros: 0,
      });
    });

    it('eliminates avoidable Turn-0 LOS+aggro ambushes across ALL encounters (including bosses and stairs-room encounters) on compact 18x14 maps', () => {
      let totalCompactFloors = 0;
      let totalCompactAmbushes = 0;
      let avoidableRoomAmbushes = 0;

      for (const useFloorProfile of [false, true]) {
        for (let i = 0; i < 150; i++) {
          const floorIndex = (i % 5) + 1;
          const seed = (i + 1) * 5381 + floorIndex * 31 + (useFloorProfile ? 90000 : 0);
          const floor = generateDungeonFloor(createTestRng(seed), {
            width: 18,
            height: 14,
            floorIndex,
            useFloorProfile,
            includeSanctuary: true,
            includeVault: true,
            includeTraps: true,
          });
          totalCompactFloors++;

          const occupiedByNonEnc = new Set<number>();
          occupiedByNonEnc.add(floor.playerPos.y * floor.width + floor.playerPos.x);
          occupiedByNonEnc.add(floor.stairsPos.y * floor.width + floor.stairsPos.x);
          for (const s of floor.shrines) {
            occupiedByNonEnc.add(s.pos.y * floor.width + s.pos.x);
          }
          for (const sanc of floor.sanctuaries ?? []) {
            occupiedByNonEnc.add(sanc.pos.y * floor.width + sanc.pos.x);
          }
          for (const vault of floor.vaults ?? []) {
            occupiedByNonEnc.add(vault.pos.y * floor.width + vault.pos.x);
          }
          for (const trap of floor.traps ?? []) {
            occupiedByNonEnc.add(trap.pos.y * floor.width + trap.pos.x);
          }
          for (const enc of floor.encounters) {
            occupiedByNonEnc.add(enc.pos.y * floor.width + enc.pos.x);
          }

          for (const enc of floor.encounters) {
            if (!isTurn0Ambush(floor, enc)) continue;
            totalCompactAmbushes++;

            const encRoom = floor.rooms.find((r) => pointInRoom(enc.pos, r));
            if (encRoom !== undefined) {
              let hadSafeFreeTileInRoom = false;
              for (
                let ry: number = encRoom.y;
                ry < encRoom.y + encRoom.height && !hadSafeFreeTileInRoom;
                ry++
              ) {
                for (
                  let rx: number = encRoom.x;
                  rx < encRoom.x + encRoom.width && !hadSafeFreeTileInRoom;
                  rx++
                ) {
                  const idx = ry * floor.width + rx;
                  const tile = floor.tiles[idx];
                  if (tile === undefined || tile === 'wall') continue;
                  if (occupiedByNonEnc.has(idx)) continue;
                  const safe = !(
                    floor.visible[idx] === true &&
                    manhattan({ x: rx, y: ry }, floor.playerPos) <= enc.aggroRadius
                  );
                  if (safe) {
                    hadSafeFreeTileInRoom = true;
                  }
                }
              }
              if (hadSafeFreeTileInRoom) {
                avoidableRoomAmbushes++;
              }
            }
          }
        }
      }

      expect(totalCompactFloors).toBe(300);
      expect(avoidableRoomAmbushes).toBe(0);
      expect(totalCompactAmbushes).toBe(0);

      // Elevated visionRadius (10) on compact 18x14 5F (aggroRadius=7) where exposed 3x3
      // adjacent rooms can have every tile visible & within aggroRadius: must skip unsafe
      // rooms in favor of safe rooms / Step 6.3d rather than placing an avoidable ambush.
      let highVisionFloors = 0;
      let highVisionAvoidableAmbushes = 0;
      for (const useFloorProfile of [false, true]) {
        for (let i = 0; i < 100; i++) {
          const floor = generateDungeonFloor(createTestRng((i + 1) * 8191 + 17), {
            width: 18,
            height: 14,
            floorIndex: 5,
            visionRadius: 10,
            useFloorProfile,
            includeSanctuary: true,
            includeVault: true,
            includeTraps: true,
          });
          highVisionFloors++;
          expect(floor.encounters.length).toBeGreaterThanOrEqual(4);
          const spawnRm = floor.rooms.find((r) => r.kind === 'spawn');
          const occupiedIdx = new Set<number>();
          occupiedIdx.add(floor.playerPos.y * floor.width + floor.playerPos.x);
          occupiedIdx.add(floor.stairsPos.y * floor.width + floor.stairsPos.x);
          for (const s of floor.shrines) occupiedIdx.add(s.pos.y * floor.width + s.pos.x);
          for (const s of floor.sanctuaries ?? []) occupiedIdx.add(s.pos.y * floor.width + s.pos.x);
          for (const v of floor.vaults ?? []) occupiedIdx.add(v.pos.y * floor.width + v.pos.x);
          for (const t of floor.traps ?? []) occupiedIdx.add(t.pos.y * floor.width + t.pos.x);
          for (const e of floor.encounters) occupiedIdx.add(e.pos.y * floor.width + e.pos.x);

          for (const enc of floor.encounters) {
            if (!isTurn0Ambush(floor, enc)) continue;
            let hadAnySafeNonSpawnRoomTile = false;
            for (const rm of floor.rooms) {
              if (spawnRm !== undefined && rm.id === spawnRm.id) continue;
              if (enc.tier === 'boss' && rm.kind !== 'stairs') continue;
              for (let ry = rm.y; ry < rm.y + rm.height && !hadAnySafeNonSpawnRoomTile; ry++) {
                for (let rx = rm.x; rx < rm.x + rm.width && !hadAnySafeNonSpawnRoomTile; rx++) {
                  const idx = ry * floor.width + rx;
                  if (floor.tiles[idx] !== 'floor' || occupiedIdx.has(idx)) continue;
                  if (
                    !(
                      floor.visible[idx] === true &&
                      manhattan({ x: rx, y: ry }, floor.playerPos) <= enc.aggroRadius
                    )
                  ) {
                    hadAnySafeNonSpawnRoomTile = true;
                  }
                }
              }
            }
            if (hadAnySafeNonSpawnRoomTile) {
              highVisionAvoidableAmbushes++;
            }
          }
        }
      }
      expect(highVisionFloors).toBe(200);
      expect(highVisionAvoidableAmbushes).toBe(0);
    });

    it('preserves 100% zero-RNG-drift parity and bit-identical disabled-mode JSON across includeSanctuary, includeVault, and includeTraps toggles on standard and compact maps', () => {
      const dims: readonly (readonly [number, number, number])[] = [
        [44, 28, 60],
        [18, 14, 30],
      ];
      for (const [width, height, count] of dims) {
        for (const useFloorProfile of [false, true]) {
          for (let i = 0; i < count; i++) {
            const floorIndex = (i % 5) + 1;
            const seed =
              (i + 1) * 9973 +
              floorIndex * 131 +
              width * 17 +
              (useFloorProfile ? 70000 : 0);
            const baseCfg: DungeonConfig = {
              width,
              height,
              floorIndex,
              useFloorProfile,
            };

            const rngBase = createTestRng(seed);
            const rngExplicitDisabled = createTestRng(seed);
            const rngSanctuary = createTestRng(seed);
            const rngVault = createTestRng(seed);
            const rngTraps = createTestRng(seed);
            const rngAll = createTestRng(seed);

            const baseFloor = generateDungeonFloor(rngBase, baseCfg);
            const disabledFloor = generateDungeonFloor(rngExplicitDisabled, {
              ...baseCfg,
              includeSanctuary: false,
              includeVault: false,
              includeTraps: false,
            });
            const withSanctuary = generateDungeonFloor(rngSanctuary, {
              ...baseCfg,
              includeSanctuary: true,
            });
            const withVault = generateDungeonFloor(rngVault, {
              ...baseCfg,
              includeVault: true,
            });
            const withTraps = generateDungeonFloor(rngTraps, {
              ...baseCfg,
              includeTraps: true,
            });
            const withAll = generateDungeonFloor(rngAll, {
              ...baseCfg,
              includeSanctuary: true,
              includeVault: true,
              includeTraps: true,
            });

            const expectedNext = rngBase.nextInt(0, 1_000_000);
            expect(rngExplicitDisabled.nextInt(0, 1_000_000)).toBe(expectedNext);
            expect(rngSanctuary.nextInt(0, 1_000_000)).toBe(expectedNext);
            expect(rngVault.nextInt(0, 1_000_000)).toBe(expectedNext);
            expect(rngTraps.nextInt(0, 1_000_000)).toBe(expectedNext);
            expect(rngAll.nextInt(0, 1_000_000)).toBe(expectedNext);

            // Explicit includeSanctuary:false / includeVault:false / includeTraps:false is bit-identical to omitted
            const baseJson = JSON.stringify(baseFloor);
            expect(JSON.stringify(disabledFloor)).toBe(baseJson);

            // includeSanctuary: bit-identical non-sanctuary/non-encounter state + strict eviction parity
            const {
              sanctuaries: _s,
              encounters: sancEncounters,
              ...sanctuaryNonEncRest
            } = withSanctuary;
            const { encounters: baseEncounters, ...baseNonEncRest } = baseFloor;
            expect(JSON.stringify(sanctuaryNonEncRest)).toBe(JSON.stringify(baseNonEncRest));
            expect(sancEncounters.length).toBe(baseEncounters.length);

            const sanctuaryList = withSanctuary.sanctuaries ?? [];
            const sanctuaryRooms = sanctuaryList
              .map((s) => withSanctuary.rooms.find((r) => pointInRoom(s.pos, r)))
              .filter((r): r is Room => r !== undefined);
            const isCompactSub24 = width <= 18 && height <= 14;
            const isLegacyCompactNoEvict = isCompactSub24 && !useFloorProfile;
            const isProfiledCompactOpportunistic = isCompactSub24 && useFloorProfile;

            for (let ei = 0; ei < baseEncounters.length; ei++) {
              const baseEnc = baseEncounters[ei];
              const sancEnc = sancEncounters[ei];
              expect(baseEnc).toBeDefined();
              expect(sancEnc).toBeDefined();
              if (baseEnc === undefined || sancEnc === undefined) continue;

              const { pos: _basePos, ...baseMeta } = baseEnc;
              const { pos: _sancPos, ...sancMeta } = sancEnc;
              expect(sancMeta).toEqual(baseMeta);

              const wasSanctuaryResident =
                !baseEnc.resolved &&
                baseEnc.tier !== 'boss' &&
                sanctuaryRooms.some((r) => pointInRoom(baseEnc.pos, r));
              const encMoved =
                sancEnc.pos.x !== baseEnc.pos.x || sancEnc.pos.y !== baseEnc.pos.y;

              if (!wasSanctuaryResident || isLegacyCompactNoEvict) {
                expect(sancEnc.pos).toEqual(baseEnc.pos);
              } else if (!isProfiledCompactOpportunistic || encMoved) {
                for (const sr of sanctuaryRooms) {
                  expect(pointInRoom(sancEnc.pos, sr)).toBe(false);
                }
                for (const s of sanctuaryList) {
                  expect(manhattan(sancEnc.pos, s.pos)).toBeGreaterThanOrEqual(3);
                }
              }
            }

            if (!isCompactSub24) {
              for (const sr of sanctuaryRooms) {
                const remainingResidents = sancEncounters.filter(
                  (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, sr),
                );
                expect(remainingResidents.length).toBe(0);
              }
            }

            // includeTraps: bit-identical non-trap state
            const { traps: _t, ...trapsRest } = withTraps;
            expect(JSON.stringify(trapsRest)).toBe(baseJson);

            // includeVault: bit-identical geometry, playerPos, stairsPos, shrines, visible, explored, encounter count
            expect(withVault.tiles).toEqual(baseFloor.tiles);
            expect(withVault.playerPos).toEqual(baseFloor.playerPos);
            expect(withVault.stairsPos).toEqual(baseFloor.stairsPos);
            expect(withVault.shrines).toEqual(baseFloor.shrines);
            expect(withVault.visible).toEqual(baseFloor.visible);
            expect(withVault.explored).toEqual(baseFloor.explored);
            expect(withVault.encounters.length).toBe(baseFloor.encounters.length);

            // All three combined preserve identical tiles, visible, explored
            expect(withAll.tiles).toEqual(baseFloor.tiles);
            expect(withAll.visible).toEqual(baseFloor.visible);
            expect(withAll.explored).toEqual(baseFloor.explored);
          }
        }
      }
    });

    it('keeps pathological constant RNGs and extreme/asymmetric dimensions ambush-free with zero encounter drops', () => {
      const zeroRng = (): DungeonRng => ({ nextFloat: () => 0, nextInt: (min) => min });
      const maxRng = (): DungeonRng => ({
        nextFloat: () => 0.999999,
        nextInt: (_min, max) => max,
      });
      const midRng = (): DungeonRng => ({
        nextFloat: () => 0.5,
        nextInt: (min, max) => Math.floor((min + max) / 2),
      });

      const dims: readonly (readonly [number, number])[] = [
        [44, 28],
        [18, 14],
        [44, 14],
        [18, 28],
        [120, 80],
      ];

      for (const makeRng of [zeroRng, maxRng, midRng]) {
        for (const [width, height] of dims) {
          for (const useFloorProfile of [false, true]) {
            for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
              const floor = generateDungeonFloor(makeRng(), {
                width,
                height,
                floorIndex,
                useFloorProfile,
                includeSanctuary: true,
                includeVault: true,
                includeTraps: true,
              });
              expect(floor.encounters.length).toBeGreaterThanOrEqual(4);
              for (const enc of floor.encounters) {
                expect(
                  isTurn0Ambush(floor, enc),
                  `${width}x${height} F${floorIndex} profile=${String(useFloorProfile)} ${enc.id}(${enc.tier})`,
                ).toBe(false);
              }
              const turn1 = advanceEncounters(floor);
              expect(turn1.triggeredEncounterId).toBeUndefined();
              expect(
                turn1.floor.encounters.some((e) => !e.resolved && e.aiState === 'chasing'),
              ).toBe(false);
            }
          }
        }
      }
    });
  });

  describe('Finding #2: Step 9 vault sentinel relocation BFS cap matches maxVaultAlertWalkDist (13)', () => {
    it('relocates a sentinel whenever an alertable external tile exists at walkDist <= 13 and manhattan <= 9 across 1000 floors', () => {
      const VAULT_ALERT_RADIUS = 9;
      const MAX_VAULT_ALERT_WALK_DIST = 13;

      let totalVaultFloors = 0;
      let floorsWithExternalGuard = 0;
      let missedAlertableSentinels = 0;
      let outOfAlertRangeRelocations = 0;
      let sentinelTurn0Ambushes = 0;
      let sentinelSanctuaryViolations = 0;
      let sentinelShrineViolations = 0;
      let aqueductCorridorRegressions = 0;
      const missedSamples: string[] = [];

      const inspectVaultSeed = (
        seed: number,
        floorIndex: number,
        useFloorProfile: boolean,
      ): void => {
        const preVaultFloor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
        });
        const floor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
        });
        const vault = floor.vaults?.[0];
        if (vault === undefined) return;
        totalVaultFloors++;

        const vaultRoom = floor.rooms.find((r) => pointInRoom(vault.pos, r));
        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs');
        if (vaultRoom === undefined || spawnRoom === undefined || stairsRoom === undefined) {
          return;
        }

        const sanctuaries = floor.sanctuaries ?? [];
        const sanctuaryRooms = floor.rooms.filter((r) =>
          sanctuaries.some((s) => pointInRoom(s.pos, r)),
        );
        const shrineRooms = floor.rooms.filter(
          (r) =>
            r.kind === 'shrine' ||
            floor.shrines.some((s) => pointInRoom(s.pos, r)),
        );

        // Verify ALL relocated sentinels (on EVERY vault floor, not just 0-guard floors)
        // never violate sanctuary/shrine safety, Turn-0 ambush safety, or 4F sole aqueduct chokepoints.
        for (let idx = 0; idx < floor.encounters.length; idx++) {
          const after = floor.encounters[idx];
          const before = preVaultFloor.encounters[idx];
          if (after === undefined || before === undefined) continue;
          if (after.pos.x === before.pos.x && after.pos.y === before.pos.y) continue;
          if (isTurn0Ambush(floor, after)) {
            sentinelTurn0Ambushes++;
          }
          if (
            sanctuaries.some((s) => manhattan(after.pos, s.pos) < 3) ||
            sanctuaryRooms.some((r) => pointInRoom(after.pos, r))
          ) {
            sentinelSanctuaryViolations++;
          }
          if (
            floor.shrines.some((s) => manhattan(after.pos, s.pos) < 2) ||
            shrineRooms.some((r) => pointInRoom(after.pos, r))
          ) {
            sentinelShrineViolations++;
          }
        }
        if (useFloorProfile && floorIndex === 4) {
          const preCorr = preVaultFloor.encounters.filter(
            (e) =>
              !e.resolved &&
              preVaultFloor.tiles[e.pos.y * preVaultFloor.width + e.pos.x] === 'corridor',
          ).length;
          const postCorr = floor.encounters.filter(
            (e) => !e.resolved && floor.tiles[e.pos.y * floor.width + e.pos.x] === 'corridor',
          ).length;
          if (preCorr > 0 && postCorr === 0) {
            aqueductCorridorRegressions++;
          }
        }

        // Verify actual runtime alertEncountersNear oracle for external guards.
        // Legacy (`useFloorProfile: false`) Step 10 deliberately omits `vaultChaseContexts`
        // to preserve bit-identical `LEGACY_HASH_50` parity, so only profiled floors enforce
        // trap-free Vault guard corridors; static-POI blocking stays enabled for both modes.
        const alertRes = alertEncountersNear(
          floor,
          vault.pos,
          vault.alertRadius,
          useFloorProfile ? undefined : { avoidTraps: false },
        );
        const alertedExternal = alertRes.alertedIds.filter((id) => {
          const enc = floor.encounters.find((e) => e.id === id);
          return enc !== undefined && !pointInRoom(enc.pos, vaultRoom);
        });

        const distFromVault = computeBfsDistances(
          floor,
          vault.pos,
          MAX_VAULT_ALERT_WALK_DIST,
        );
        const distFromSpawn = computeBfsDistances(floor, floor.playerPos);

        // Sanity check: any external non-boss encounter within manhattan<=9 & walkDist<=13 must be alerted
        const externalAlertableEncs = floor.encounters.filter((enc) => {
          if (enc.resolved || enc.tier === 'boss') return false;
          if (pointInRoom(enc.pos, vaultRoom)) return false;
          if (manhattan(enc.pos, vault.pos) > VAULT_ALERT_RADIUS) return false;
          const wd = distFromVault[enc.pos.y * floor.width + enc.pos.x] ?? -1;
          return wd >= 0 && wd <= MAX_VAULT_ALERT_WALK_DIST;
        });

        if (externalAlertableEncs.length > 0) {
          floorsWithExternalGuard++;
          if (alertedExternal.length === 0) {
            outOfAlertRangeRelocations++;
          }
          for (const enc of floor.encounters) {
            if (isTurn0Ambush(floor, enc)) {
              sentinelTurn0Ambushes++;
            }
          }
          return;
        }

        // This floor ended with 0 external alertable guards.
        // Check if Step 9 missed a valid alertable sentinel relocation at walkDist 3..13 & manhattan <= 9!
        const occupied = new Uint8Array(floor.width * floor.height);
        occupied[floor.playerPos.y * floor.width + floor.playerPos.x] = 1;
        occupied[floor.stairsPos.y * floor.width + floor.stairsPos.x] = 1;
        for (const s of floor.shrines) occupied[s.pos.y * floor.width + s.pos.x] = 1;
        for (const s of sanctuaries) occupied[s.pos.y * floor.width + s.pos.x] = 1;
        for (const v of floor.vaults ?? []) occupied[v.pos.y * floor.width + v.pos.x] = 1;
        for (const e of floor.encounters) occupied[e.pos.y * floor.width + e.pos.x] = 1;

        let corridorUnresolvedCount = 0;
        for (const enc of floor.encounters) {
          if (!enc.resolved && floor.tiles[enc.pos.y * floor.width + enc.pos.x] === 'corridor') {
            corridorUnresolvedCount++;
          }
        }
        const preserveAqueductChokepoint = useFloorProfile && floorIndex === 4;

        for (let idx = 0; idx < floor.encounters.length; idx++) {
          const enc = floor.encounters[idx];
          if (enc === undefined || enc.resolved || enc.tier !== 'common') continue;
          if (
            pointInRoom(enc.pos, vaultRoom) ||
            pointInRoom(enc.pos, spawnRoom) ||
            pointInRoom(enc.pos, stairsRoom)
          ) {
            continue;
          }
          const encRoom = floor.rooms.find((r) => pointInRoom(enc.pos, r));
          let roomUnresolvedCount = 0;
          if (encRoom !== undefined) {
            for (const other of floor.encounters) {
              if (!other.resolved && pointInRoom(other.pos, encRoom)) {
                roomUnresolvedCount++;
              }
            }
          }
          if (
            encRoom !== undefined &&
            shrineRooms.some((r) => r.id === encRoom.id) &&
            roomUnresolvedCount <= 1
          ) {
            continue;
          }

          const requireCorridorDest =
            preserveAqueductChokepoint &&
            floor.tiles[enc.pos.y * floor.width + enc.pos.x] === 'corridor' &&
            corridorUnresolvedCount <= 1;

          // Scan for ANY valid destination at walkDist in 3..13 and manhattan <= 9
          let foundValidDest = false;
          let foundWalkDist = -1;
          for (let y = 1; y < floor.height - 1 && !foundValidDest; y++) {
            for (let x = 1; x < floor.width - 1 && !foundValidDest; x++) {
              const tIdx = y * floor.width + x;
              const wd = distFromVault[tIdx] ?? -1;
              if (wd < 3 || wd > MAX_VAULT_ALERT_WALK_DIST) continue;
              const p: Point = { x, y };
              if (manhattan(p, vault.pos) > VAULT_ALERT_RADIUS) continue;
              const tile = floor.tiles[tIdx];
              if (requireCorridorDest ? tile !== 'corridor' : tile !== 'floor' && tile !== 'corridor') {
                continue;
              }
              if (occupied[tIdx] !== 0 || (distFromSpawn[tIdx] ?? -1) < 0) continue;
              if (
                pointInRoom(p, vaultRoom) ||
                pointInRoom(p, spawnRoom) ||
                pointInRoom(p, stairsRoom)
              ) {
                continue;
              }
              if (
                sanctuaries.some((s) => manhattan(p, s.pos) < 3) ||
                sanctuaryRooms.some((r) => pointInRoom(p, r)) ||
                floor.shrines.some((s) => manhattan(p, s.pos) < 2) ||
                shrineRooms.some((r) => pointInRoom(p, r))
              ) {
                continue;
              }
              const spawnDist = distFromSpawn[tIdx] ?? 0;
              if (
                floor.visible[tIdx] === true ||
                manhattan(p, floor.playerPos) <= enc.aggroRadius ||
                spawnDist < 5 ||
                (tile === 'corridor' &&
                  (isOrthogonallyAdjacentToRoom(p, spawnRoom) ||
                    isOrthogonallyAdjacentToRoom(p, vaultRoom) ||
                    isOrthogonallyAdjacentToRoom(p, stairsRoom) ||
                    sanctuaryRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r)) ||
                    shrineRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r))))
              ) {
                continue;
              }
              let spaced = true;
              for (let j = 0; j < floor.encounters.length; j++) {
                if (j === idx) continue;
                const other = floor.encounters[j];
                if (other !== undefined && manhattan(p, other.pos) < 3) {
                  spaced = false;
                  break;
                }
              }
              if (!spaced) continue;

              foundValidDest = true;
              foundWalkDist = wd;
            }
          }

          if (foundValidDest) {
            missedAlertableSentinels++;
            if (missedSamples.length < 10) {
              missedSamples.push(
                `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} validWalkDist=${foundWalkDist}`,
              );
            }
            break;
          }
        }
      };

      for (let i = 0; i < 500; i++) {
        inspectVaultSeed((i + 1) * 4817 + 23, (i % 5) + 1, false);
      }
      for (let i = 0; i < 500; i++) {
        inspectVaultSeed((i + 1) * 4817 + 200003, (i % 5) + 1, true);
      }

      expect(totalVaultFloors).toBeGreaterThanOrEqual(990);
      expect(floorsWithExternalGuard / totalVaultFloors).toBeGreaterThan(0.95);
      expect(
        {
          missedAlertableSentinels,
          outOfAlertRangeRelocations,
          sentinelTurn0Ambushes,
          sentinelSanctuaryViolations,
          sentinelShrineViolations,
          aqueductCorridorRegressions,
        },
        `Missed sentinel relocations: ${missedSamples.join('; ')}`,
      ).toEqual({
        missedAlertableSentinels: 0,
        outOfAlertRangeRelocations: 0,
        sentinelTurn0Ambushes: 0,
        sentinelSanctuaryViolations: 0,
        sentinelShrineViolations: 0,
        aqueductCorridorRegressions: 0,
      });
    });

    it('relocates sentinels into walkDist 10..13 (manhattan <= 9) L-bend tiles when no walkDist <= 9 external tile is viable', () => {
      const VAULT_ALERT_RADIUS = 9;
      const MAX_VAULT_ALERT_WALK_DIST = 13;

      // Concrete L-bend / tight-room seeds where no walkDist <= 9 external tile is viable
      // but a valid alertable tile exists at walkDist 10..13 with manhattan <= 9.
      const cases: readonly {
        readonly label: string;
        readonly seed: number;
        readonly config: DungeonConfig;
      }[] = [
        {
          // Replaced former seed=356 whose room-4 pillar layout shifted under Audit 7384 #1;
          // seed=87 relocates a sentinel onto a legal non-doorway corridor tile at walkDist=12
          // (manhattan=8) with zero viable walkDist<=9 external tiles.
          label: '28x22 F3 profile seed=87',
          seed: 87,
          config: {
            width: 28,
            height: 22,
            floorIndex: 3,
            useFloorProfile: true,
            includeVault: true,
            includeSanctuary: true,
          },
        },
        {
          label: '24x18 F5 legacy seed=1094',
          seed: 1094,
          config: {
            width: 24,
            height: 18,
            floorIndex: 5,
            useFloorProfile: false,
            includeVault: true,
            includeSanctuary: true,
          },
        },
        {
          label: '18x14 F3 legacy seed=1822',
          seed: 1822,
          config: {
            width: 18,
            height: 14,
            floorIndex: 3,
            useFloorProfile: false,
            includeVault: true,
            includeSanctuary: true,
          },
        },
        {
          label: '18x14 F5 profile seed=714',
          seed: 714,
          config: {
            width: 18,
            height: 14,
            floorIndex: 5,
            useFloorProfile: true,
            includeVault: true,
            includeSanctuary: true,
          },
        },
      ];

      for (const tc of cases) {
        const floor = generateDungeonFloor(createTestRng(tc.seed), tc.config);
        const vault = floor.vaults?.[0];
        expect(vault, tc.label).toBeDefined();
        if (vault === undefined) continue;

        const vaultRoom = floor.rooms.find((r) => pointInRoom(vault.pos, r));
        expect(vaultRoom, tc.label).toBeDefined();
        if (vaultRoom === undefined) continue;

        const distFromVault = computeBfsDistances(
          floor,
          vault.pos,
          MAX_VAULT_ALERT_WALK_DIST,
        );
        const alertRes = alertEncountersNear(floor, vault.pos, vault.alertRadius);
        const alertedExternal = alertRes.alertedIds.filter((id) => {
          const enc = floor.encounters.find((e) => e.id === id);
          return enc !== undefined && !pointInRoom(enc.pos, vaultRoom);
        });

        expect(alertedExternal.length, `${tc.label}: expected >=1 alerted external guard`).toBeGreaterThanOrEqual(1);

        // Every alerted external guard must satisfy BOTH manhattan <= 9 and walkDist in 10..13
        // (proving Step 9 used the extended maxVaultAlertWalkDist = 13 cap instead of 9).
        for (const id of alertedExternal) {
          const enc = floor.encounters.find((e) => e.id === id);
          expect(enc).toBeDefined();
          if (enc === undefined) continue;
          expect(manhattan(enc.pos, vault.pos)).toBeLessThanOrEqual(VAULT_ALERT_RADIUS);
          const wd = distFromVault[enc.pos.y * floor.width + enc.pos.x] ?? -1;
          expect(wd).toBeGreaterThanOrEqual(10);
          expect(wd).toBeLessThanOrEqual(MAX_VAULT_ALERT_WALK_DIST);
        }
      }
    });
  });

  describe('Finding #3: Step 8 sanctuary placement avoids encounter-occupied normal rooms', () => {
    it('places 0 sanctuaries in encounter-occupied normal rooms or within manhattan < 3 of encounters whenever a safe normal room exists across 1000 floors', () => {
      let totalSanctuaryFloors = 0;
      let floorsWithTier1Option = 0;
      let floorsWithTier2Option = 0;
      let floorsWithTier3Option = 0;
      let floorsWithTier4Option = 0;
      let tier1Violations = 0;
      let tier2Violations = 0;
      let tier3Violations = 0;
      let tier4Violations = 0;
      let finalFloorRegressions = 0;
      const violationSamples: string[] = [];

      const inspectSanctuary = (
        seed: number,
        floorIndex: number,
        useFloorProfile: boolean,
      ): void => {
        // Test both includeSanctuary alone and combined with includeVault + includeTraps
        const floor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
        });
        const sanctuary = floor.sanctuaries?.[0];
        if (sanctuary === undefined) return;
        totalSanctuaryFloors++;

        const isRoomFreeOfEncounters = (r: Room): boolean =>
          floor.encounters.every((e) => e.resolved || !pointInRoom(e.pos, r));
        const isCenterSafeDist = (r: Room): boolean =>
          floor.encounters.every((e) => e.resolved || manhattan(r.center, e.pos) >= 3);

        // Check on pre-Step-8 base floor (before Step 8 evicted residents) & sanctuary-only floor
        const baseFloor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile,
        });
        const sanctuaryOnlyFloor = generateDungeonFloor(createTestRng(seed), {
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
        });
        const sOnly = sanctuaryOnlyFloor.sanctuaries?.[0];
        if (sOnly === undefined) return;

        // Sanctuary position must be identical before & after Step 9/10!
        expect(sanctuary.pos).toEqual(sOnly.pos);

        const normalRoomsPreStep8 = baseFloor.rooms.filter((r) => r.kind === 'normal');
        const isRoomFreePreStep8 = (r: Room): boolean =>
          baseFloor.encounters.every((e) => e.resolved || !pointInRoom(e.pos, r));
        const isCenterSpacedPreStep8 = (r: Room, minDist: number): boolean =>
          baseFloor.encounters.every(
            (e) => e.resolved || manhattan(r.center, e.pos) >= minDist,
          );
        // Matches pre-Step-8 room availability tiers before resident eviction:
        // Tier 1: encounter-free & manhattan(center, enc) >= 3
        // Tier 2: encounter-free & manhattan(center, enc) >= 2
        // Tier 3: encounter-occupied allowed & manhattan(center, enc) >= 3
        // Tier 4: encounter-occupied allowed & manhattan(center, enc) >= 2
        const tier1Rooms = normalRoomsPreStep8.filter(
          (r) => isRoomFreePreStep8(r) && isCenterSpacedPreStep8(r, 3),
        );
        const tier2Rooms = normalRoomsPreStep8.filter(
          (r) => isRoomFreePreStep8(r) && isCenterSpacedPreStep8(r, 2),
        );
        const tier3Rooms = normalRoomsPreStep8.filter((r) => isCenterSpacedPreStep8(r, 3));
        const tier4Rooms = normalRoomsPreStep8.filter((r) => isCenterSpacedPreStep8(r, 2));

        const sRoomStep8 = sanctuaryOnlyFloor.rooms.find((r) => pointInRoom(sOnly.pos, r));
        const sInNormalRoomStep8 = sRoomStep8 !== undefined && sRoomStep8.kind === 'normal';
        const sOccupiedStep8 =
          sRoomStep8 !== undefined &&
          sanctuaryOnlyFloor.encounters.some(
            (e) => !e.resolved && pointInRoom(e.pos, sRoomStep8),
          );
        const sMinDistStep8 = sanctuaryOnlyFloor.encounters.reduce(
          (min, e) => (e.resolved ? min : Math.min(min, manhattan(sOnly.pos, e.pos))),
          Number.MAX_SAFE_INTEGER,
        );
        const sCloseStep8 = sMinDistStep8 < 3;
        const finalMinDist = floor.encounters.reduce(
          (min, e) => (e.resolved ? min : Math.min(min, manhattan(sanctuary.pos, e.pos))),
          Number.MAX_SAFE_INTEGER,
        );

        if (tier1Rooms.length > 0) {
          floorsWithTier1Option++;
          if (!sInNormalRoomStep8 || sOccupiedStep8 || sCloseStep8) {
            tier1Violations++;
            if (violationSamples.length < 10) {
              violationSamples.push(
                `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} normal=${String(sInNormalRoomStep8)} occupied=${String(sOccupiedStep8)} close=${String(sCloseStep8)} tier1Count=${tier1Rooms.length}`,
              );
            }
          } else {
            // Also verify Step 9/10 never regressed a safe Step 8 sanctuary room
            const finalSRoom = floor.rooms.find((r) => pointInRoom(sanctuary.pos, r));
            if (
              finalSRoom === undefined ||
              !isRoomFreeOfEncounters(finalSRoom) ||
              !isCenterSafeDist(finalSRoom) ||
              finalMinDist < 3
            ) {
              finalFloorRegressions++;
            }
          }
        } else if (tier2Rooms.length > 0) {
          floorsWithTier2Option++;
          if (!sInNormalRoomStep8 || sOccupiedStep8 || sMinDistStep8 < 2) {
            tier2Violations++;
            if (violationSamples.length < 10) {
              violationSamples.push(
                `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} tier2Normal=${String(sInNormalRoomStep8)} occupied=${String(sOccupiedStep8)} minDist=${sMinDistStep8}`,
              );
            }
          } else {
            const finalSRoom = floor.rooms.find((r) => pointInRoom(sanctuary.pos, r));
            if (
              finalSRoom === undefined ||
              !isRoomFreeOfEncounters(finalSRoom) ||
              finalMinDist < 2
            ) {
              finalFloorRegressions++;
            }
          }
        } else if (tier3Rooms.length > 0) {
          floorsWithTier3Option++;
          if (!sInNormalRoomStep8 || sOccupiedStep8 || sCloseStep8) {
            tier3Violations++;
            if (violationSamples.length < 10) {
              violationSamples.push(
                `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} tier3Normal=${String(sInNormalRoomStep8)} occupied=${String(sOccupiedStep8)} close=${String(sCloseStep8)}`,
              );
            }
          } else {
            const finalSRoom = floor.rooms.find((r) => pointInRoom(sanctuary.pos, r));
            if (
              finalSRoom === undefined ||
              !isRoomFreeOfEncounters(finalSRoom) ||
              finalMinDist < 3
            ) {
              finalFloorRegressions++;
            }
          }
        } else if (tier4Rooms.length > 0) {
          floorsWithTier4Option++;
          if (!sInNormalRoomStep8 || sOccupiedStep8 || sMinDistStep8 < 2) {
            tier4Violations++;
            if (violationSamples.length < 10) {
              violationSamples.push(
                `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} tier4Normal=${String(sInNormalRoomStep8)} occupied=${String(sOccupiedStep8)} minDist=${sMinDistStep8}`,
              );
            }
          } else {
            const finalSRoom = floor.rooms.find((r) => pointInRoom(sanctuary.pos, r));
            if (
              finalSRoom === undefined ||
              !isRoomFreeOfEncounters(finalSRoom) ||
              finalMinDist < 2
            ) {
              finalFloorRegressions++;
            }
          }
        }
      };

      // 500 legacy floors across 2F..5F (sanctuaries spawn on floorIndex >= 2)
      for (let i = 0; i < 500; i++) {
        inspectSanctuary((i + 1) * 6133 + 11, (i % 4) + 2, false);
      }
      // 500 five-floor profile floors across 2F..5F
      for (let i = 0; i < 500; i++) {
        inspectSanctuary((i + 1) * 6133 + 300007, (i % 4) + 2, true);
      }

      expect(totalSanctuaryFloors).toBe(1000);
      expect(floorsWithTier1Option).toBeGreaterThan(500);

      // Explicitly exercise the Tier 2 (encounter-free, dist=2) vs Tier 3 (occupied, dist>=3)
      // priority contract so all 4 tiers are non-vacuously verified by this oracle.
      inspectSanctuary(35532570, 4, true);
      expect(floorsWithTier2Option).toBeGreaterThanOrEqual(1);
      expect(floorsWithTier3Option).toBeGreaterThanOrEqual(1);
      expect(floorsWithTier4Option).toBeGreaterThanOrEqual(1);

      expect(
        {
          tier1Violations,
          tier2Violations,
          tier3Violations,
          tier4Violations,
          finalFloorRegressions,
        },
        `Sanctuary safety violations: ${violationSamples.join('; ')}`,
      ).toEqual({
        tier1Violations: 0,
        tier2Violations: 0,
        tier3Violations: 0,
        tier4Violations: 0,
        finalFloorRegressions: 0,
      });
    });

    it('never places a sanctuary at manhattan=1 when any free manhattan>=2 normal-room tile exists, keeps room-tile fallback encounter-safe, and protects spawn/stairs/occupied tiles', () => {
      let sanctuariesPlaced = 0;
      let dist1WhenSafeNormalTileExists = 0;
      let fallbackUnsafeWhenSafeNormalTileExists = 0;
      let sancInBossHallWhenNormalExists = 0;
      let sancInSpawnRoom = 0;
      let sancOnStairs = 0;
      let sancOnOccupied = 0;

      for (const [width, height, count] of [
        [44, 28, 500],
        [24, 18, 500],
        [18, 14, 500],
      ] as const) {
        for (let i = 0; i < count; i++) {
          const floorIndex = (i % 4) + 2;
          const useFloorProfile = i % 2 === 1;
          const seed = (i + 1) * 6133 + width * 19 + height * 7;
          const floor = generateDungeonFloor(createTestRng(seed), {
            width,
            height,
            floorIndex,
            useFloorProfile,
            includeSanctuary: true,
          });
          const sanctuary = floor.sanctuaries?.[0];
          if (sanctuary === undefined) continue;
          sanctuariesPlaced++;

          const spawnRm = floor.rooms.find((r) => r.kind === 'spawn');
          if (floor.rooms.length >= 2 && spawnRm !== undefined && pointInRoom(sanctuary.pos, spawnRm)) {
            sancInSpawnRoom++;
          }
          if (
            sanctuary.pos.x === floor.stairsPos.x &&
            sanctuary.pos.y === floor.stairsPos.y
          ) {
            sancOnStairs++;
          }
          const overlapsStaticOrEnc =
            (sanctuary.pos.x === floor.playerPos.x && sanctuary.pos.y === floor.playerPos.y) ||
            floor.shrines.some(
              (s) => s.pos.x === sanctuary.pos.x && s.pos.y === sanctuary.pos.y,
            ) ||
            floor.encounters.some(
              (e) => e.pos.x === sanctuary.pos.x && e.pos.y === sanctuary.pos.y,
            );
          if (overlapsStaticOrEnc) {
            sancOnOccupied++;
          }

          const sRoom = floor.rooms.find((r) => pointInRoom(sanctuary.pos, r));
          const normals = floor.rooms.filter((r) => r.kind === 'normal');
          if (
            sRoom !== undefined &&
            sRoom.kind === 'stairs' &&
            floor.isBossFloor &&
            normals.length > 0
          ) {
            sancInBossHallWhenNormalExists++;
          }

          const minDist = Math.min(
            ...floor.encounters
              .filter((e) => !e.resolved)
              .map((e) => manhattan(sanctuary.pos, e.pos)),
          );
          const freeNormalCenters = normals.filter((r) => {
            const tile = floor.tiles[r.center.y * width + r.center.x];
            if (tile === undefined || tile === 'wall' || tile === 'stairs_down') return false;
            return floor.encounters.every(
              (e) => e.pos.x !== r.center.x || e.pos.y !== r.center.y,
            );
          });

          // Unconditional check: minDist === 1 must NEVER occur when ANY free normal-room tile
          // at manhattan >= 2 exists (whether a normal center was free or not).
          if (minDist === 1) {
            let hadFreeDist2NormalTile = false;
            for (const nr of normals) {
              for (let y = nr.y; y < nr.y + nr.height && !hadFreeDist2NormalTile; y++) {
                for (let x = nr.x; x < nr.x + nr.width && !hadFreeDist2NormalTile; x++) {
                  const tile = floor.tiles[y * width + x];
                  if (tile === undefined || tile === 'wall' || tile === 'stairs_down') continue;
                  if (floor.encounters.some((e) => e.pos.x === x && e.pos.y === y)) continue;
                  if (floor.shrines.some((s) => s.pos.x === x && s.pos.y === y)) continue;
                  if (
                    floor.encounters.every(
                      (e) => e.resolved || manhattan({ x, y }, e.pos) >= 2,
                    )
                  ) {
                    hadFreeDist2NormalTile = true;
                  }
                }
              }
            }
            if (hadFreeDist2NormalTile) {
              dist1WhenSafeNormalTileExists++;
            }
          }

          if (freeNormalCenters.length === 0 && minDist < 3) {
            let hadSafeNormalTile = false;
            for (const nr of normals) {
              for (let y = nr.y; y < nr.y + nr.height && !hadSafeNormalTile; y++) {
                for (let x = nr.x; x < nr.x + nr.width && !hadSafeNormalTile; x++) {
                  const tile = floor.tiles[y * width + x];
                  if (tile === undefined || tile === 'wall' || tile === 'stairs_down') {
                    continue;
                  }
                  if (floor.encounters.some((e) => e.pos.x === x && e.pos.y === y)) {
                    continue;
                  }
                  if (floor.shrines.some((s) => s.pos.x === x && s.pos.y === y)) {
                    continue;
                  }
                  if (
                    floor.encounters.every(
                      (e) => e.resolved || manhattan({ x, y }, e.pos) >= 3,
                    )
                  ) {
                    hadSafeNormalTile = true;
                  }
                }
              }
            }
            if (hadSafeNormalTile) {
              fallbackUnsafeWhenSafeNormalTileExists++;
            }
          }
        }
      }

      expect(sanctuariesPlaced).toBe(1500);
      expect({
        dist1WhenSafeNormalTileExists,
        fallbackUnsafeWhenSafeNormalTileExists,
        sancInBossHallWhenNormalExists,
        sancInSpawnRoom,
        sancOnStairs,
        sancOnOccupied,
      }).toEqual({
        dist1WhenSafeNormalTileExists: 0,
        fallbackUnsafeWhenSafeNormalTileExists: 0,
        sancInBossHallWhenNormalExists: 0,
        sancInSpawnRoom: 0,
        sancOnStairs: 0,
        sancOnOccupied: 0,
      });
    });
  });

  describe('Finding #5 (generator.ts): tileAt, isWalkable, and countRoomDoorways reject non-integer coordinate aliasing', () => {
    it('returns wall / false / 0 for fractional, NaN, Infinity, and negative non-integer coordinates and dimensions on odd- and even-width grids', () => {
      // Odd-width grid (width = 11): 1.5 * 11 + 1.5 = 18 === 1 * 11 + 7 -> tile (7, 1) is 'floor'!
      const oddFloor = buildSyntheticFloor(
        [
          '###########',
          '#.........#',
          '#.........#',
          '#.........#',
          '###########',
        ],
        { x: 2, y: 2 },
      );
      expect(oddFloor.width).toBe(11);
      expect(tileAt(oddFloor, 7, 1)).toBe('floor');
      expect(isWalkable(oddFloor, 7, 1)).toBe(true);

      // Even-width grid (width = 10): 0.2 * 10 + 1 = 3 === 0 * 10 + 3, 1.2 * 10 + 1 = 13 === (3, 1) 'floor'!
      const evenFloor = buildSyntheticFloor(
        [
          '##########',
          '#........#',
          '#........#',
          '##########',
        ],
        { x: 2, y: 1 },
      );
      expect(evenFloor.width).toBe(10);
      expect(tileAt(evenFloor, 3, 1)).toBe('floor');
      expect(isWalkable(evenFloor, 3, 1)).toBe(true);

      const invalidCoords: readonly (readonly [number, number])[] = [
        [1.5, 1.5],
        [1, 1.2],
        [2.5, 1],
        [1, 2.5],
        [-0.5, 1],
        [1, -0.5],
        [Number.NaN, 1],
        [1, Number.NaN],
        [Number.POSITIVE_INFINITY, 1],
        [1, Number.POSITIVE_INFINITY],
        [Number.NEGATIVE_INFINITY, 1],
        [1, Number.NEGATIVE_INFINITY],
      ];

      for (const floor of [oddFloor, evenFloor]) {
        for (const [x, y] of invalidCoords) {
          expect(tileAt(floor, x, y), `tileAt(w=${floor.width}, ${String(x)}, ${String(y)})`).toBe(
            'wall',
          );
          expect(
            isWalkable(floor, x, y),
            `isWalkable(w=${floor.width}, ${String(x)}, ${String(y)})`,
          ).toBe(false);
        }
      }

      // Malformed non-integer, <= 0, NaN/Infinity, shrunk-stride, truncated, and oversized floor dims/tiles
      const badGridFloors: readonly DungeonFloor[] = [
        { ...oddFloor, width: 10.5 },
        { ...oddFloor, height: 4.5 },
        { ...oddFloor, width: 0 },
        { ...oddFloor, height: 0 },
        { ...oddFloor, width: -11 },
        { ...oddFloor, height: -5 },
        { ...oddFloor, width: Number.NaN },
        { ...oddFloor, height: Number.POSITIVE_INFINITY },
        { ...oddFloor, height: Number.NEGATIVE_INFINITY },
        { ...oddFloor, width: 5 }, // shrunk stride: tiles.length (55) !== 25; (2,2)->idx 12 ('floor')!
        { ...oddFloor, tiles: oddFloor.tiles.slice(0, 20) }, // truncated: 20 !== 55
        { ...oddFloor, tiles: [...oddFloor.tiles, 'wall' as const] }, // oversized: 56 !== 55
      ];
      for (const badFloor of badGridFloors) {
        expect(tileAt(badFloor, 2, 2)).toBe('wall');
        expect(isWalkable(badFloor, 2, 2)).toBe(false);
        expect(tileAt(badFloor, 1, 1)).toBe('wall');
        expect(isWalkable(badFloor, 1, 1)).toBe(false);
      }

      // Non-vacuous positive baseline for countRoomDoorways: 1 real doorway exiting right
      const doorwayFloor = buildSyntheticFloor(
        [
          '###########',
          '#...#######',
          '#...,,,...#',
          '#...#######',
          '###########',
        ],
        { x: 2, y: 2 },
      );
      const validDoorwayRoom = { x: 1, y: 1, width: 3, height: 3 };
      expect(countRoomDoorways(doorwayFloor.tiles, 11, 5, validDoorwayRoom)).toBe(1);

      // countRoomDoorways rejects non-integer, <= 0, NaN/Infinity, mismatched tiles.length, and OOB/gigantic rooms
      expect(
        countRoomDoorways(doorwayFloor.tiles, 11, 5, { x: 1.5, y: 1.5, width: 3, height: 2 }),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, 11.5, 5, validDoorwayRoom),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, 0, 5, validDoorwayRoom),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, -11, 5, validDoorwayRoom),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, Number.NaN, 5, validDoorwayRoom),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, Number.POSITIVE_INFINITY, 5, validDoorwayRoom),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, 5, 5, { x: 1, y: 1, width: 3, height: 3 }),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles.slice(0, 20), 11, 5, validDoorwayRoom),
      ).toBe(0);
      expect(
        countRoomDoorways([...doorwayFloor.tiles, 'wall' as const], 11, 5, validDoorwayRoom),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, 11, 5, { x: -1, y: 1, width: 3, height: 3 }),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, 11, 5, { x: 1, y: -1, width: 3, height: 3 }),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, 11, 5, { x: 9, y: 1, width: 3, height: 3 }),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, 11, 5, { x: 0, y: 0, width: 1_000_000_000, height: 3 }),
      ).toBe(0);
      expect(
        countRoomDoorways(doorwayFloor.tiles, 11, 5, { x: 1, y: 1, width: 0, height: 3 }),
      ).toBe(0);

      // Valid integer coordinates (including -0) continue to work normally
      expect(tileAt(oddFloor, 0, 0)).toBe('wall');
      expect(tileAt(oddFloor, -0, 0)).toBe('wall');
      expect(isWalkable(oddFloor, 0, 0)).toBe(false);
      expect(tileAt(oddFloor, 2, 2)).toBe('floor');
      expect(isWalkable(oddFloor, 2, 2)).toBe(true);
    });
  });
});

describe('audited generator quality regressions (550a4c11 #3 & 1788ebd6 Finding 1)', () => {
  describe('550a4c11 Defect #3: 2F vertical 5x6..5x9 cloister halls receive topology-safe ruined pillars', () => {
    it('places symmetric, doorway-safe, center-clear ruined pillars in 2F vertical 5x6..5x9 cloister halls across 1000 seeds without altering legacy or non-elongated floors', () => {
      let vert5Total = 0;
      let vert5WithPillars = 0;
      const vertHeightWithPillars = new Map<number, number>();
      let horizTotal = 0;
      let horizWithPillars = 0;
      let validationFailures = 0;
      let perimeterPillarViolations = 0;
      let centerProximityViolations = 0;
      let corridorAdjacencyViolations = 0;
      let stairsAdjacencyViolations = 0;
      let pillarSpacingViolations = 0;
      let roomSplitViolations = 0;

      for (let i = 0; i < 1000; i++) {
        const seed = (i + 1) * 7919 + 17;
        const withAllFeatures = i % 2 === 0;
        const floor = generateDungeonFloor(createTestRng(seed), {
          floorIndex: 2,
          useFloorProfile: true,
          ...(withAllFeatures
            ? {
                includeSanctuary: true,
                includeVault: true,
                includeAltar: true,
                includeEliteTrial: true,
                includeTraps: true,
              }
            : {}),
        });

        const val = validateDungeonFloor(floor);
        if (!val.ok) {
          validationFailures++;
        }

        for (const room of floor.rooms) {
          const pillars: Point[] = [];
          for (let y = room.y; y < room.y + room.height; y++) {
            for (let x = room.x; x < room.x + room.width; x++) {
              if (floor.tiles[y * floor.width + x] === 'wall') {
                pillars.push({ x, y });
              }
            }
          }

          if (room.width === 5 && room.height >= 6) {
            vert5Total++;
            if (pillars.length > 0) {
              vert5WithPillars++;
              vertHeightWithPillars.set(
                room.height,
                (vertHeightWithPillars.get(room.height) ?? 0) + 1,
              );
              // Full internal room BFS connectivity: pillars must never split a room
              const walkableRoomTiles: Point[] = [];
              for (let ry = room.y; ry < room.y + room.height; ry++) {
                for (let rx = room.x; rx < room.x + room.width; rx++) {
                  if (floor.tiles[ry * floor.width + rx] !== 'wall') {
                    walkableRoomTiles.push({ x: rx, y: ry });
                  }
                }
              }
              const firstWalkable = walkableRoomTiles[0];
              if (firstWalkable !== undefined) {
                const seen = new Set<number>([
                  firstWalkable.y * floor.width + firstWalkable.x,
                ]);
                const queue: Point[] = [firstWalkable];
                let qHead = 0;
                while (qHead < queue.length) {
                  const cur: Point | undefined = queue[qHead++];
                  if (cur === undefined) break;
                  for (const [dx, dy] of [
                    [0, -1],
                    [1, 0],
                    [0, 1],
                    [-1, 0],
                  ] as const) {
                    const nx: number = cur.x + dx;
                    const ny: number = cur.y + dy;
                    if (
                      nx < room.x ||
                      nx >= room.x + room.width ||
                      ny < room.y ||
                      ny >= room.y + room.height
                    ) {
                      continue;
                    }
                    const nIdx = ny * floor.width + nx;
                    if (floor.tiles[nIdx] === 'wall' || seen.has(nIdx)) {
                      continue;
                    }
                    seen.add(nIdx);
                    queue.push({ x: nx, y: ny });
                  }
                }
                if (seen.size !== walkableRoomTiles.length) {
                  roomSplitViolations++;
                }
              }
            }
            for (let pIdx = 0; pIdx < pillars.length; pIdx++) {
              const p = pillars[pIdx];
              if (p === undefined) continue;
              // Never on room perimeter (1-tile walkway buffer protects all doorways)
              if (
                p.x <= room.x ||
                p.x >= room.x + room.width - 1 ||
                p.y <= room.y ||
                p.y >= room.y + room.height - 1
              ) {
                perimeterPillarViolations++;
              }
              // Never on room center or its immediate cardinal neighbors
              if (manhattan(p, room.center) <= 1) {
                centerProximityViolations++;
              }
              // Never cardinally or diagonally adjacent to a corridor or stairs_down tile
              for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  if (dx === 0 && dy === 0) continue;
                  const nt = floor.tiles[(p.y + dy) * floor.width + (p.x + dx)];
                  if (nt === 'corridor') {
                    corridorAdjacencyViolations++;
                  } else if (nt === 'stairs_down') {
                    stairsAdjacencyViolations++;
                  }
                }
              }
              // Pairwise Chebyshev distance >= 2 (at least 1 walkable floor tile between pillars)
              for (let qIdx = pIdx + 1; qIdx < pillars.length; qIdx++) {
                const q = pillars[qIdx];
                if (q === undefined) continue;
                if (Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) < 2) {
                  pillarSpacingViolations++;
                }
              }
            }
          } else if (room.width >= 6 && room.height === 5) {
            horizTotal++;
            if (pillars.length > 0) {
              horizWithPillars++;
            }
          }
        }
      }

      expect(validationFailures).toBe(0);
      expect(vert5Total).toBeGreaterThanOrEqual(1500);
      expect(horizTotal).toBeGreaterThanOrEqual(1500);
      expect(vert5WithPillars / vert5Total).toBeGreaterThanOrEqual(0.55);
      expect(horizWithPillars / horizTotal).toBeGreaterThanOrEqual(0.55);
      for (const h of [6, 7, 8, 9]) {
        expect(vertHeightWithPillars.get(h) ?? 0, `2F 5x${h} rooms with pillars`).toBeGreaterThan(0);
      }
      expect({
        perimeterPillarViolations,
        centerProximityViolations,
        corridorAdjacencyViolations,
        stairsAdjacencyViolations,
        pillarSpacingViolations,
        roomSplitViolations,
      }).toEqual({
        perimeterPillarViolations: 0,
        centerProximityViolations: 0,
        corridorAdjacencyViolations: 0,
        stairsAdjacencyViolations: 0,
        pillarSpacingViolations: 0,
        roomSplitViolations: 0,
      });

      // Opt-in isolation: legacy default mode and non-elongated floors (1F, 3F, 4F, 5F)
      // must NEVER place ruined pillars inside width===5 && height>=6 rooms.
      let nonOptInVert5Rooms = 0;
      let nonOptInVert5Pillars = 0;
      for (let i = 0; i < 250; i++) {
        const seed = (i + 1) * 6133 + 29;
        for (const cfg of [
          { floorIndex: 2, useFloorProfile: false },
          { floorIndex: (i % 4 === 0 ? 1 : i % 4 === 1 ? 3 : i % 4 === 2 ? 4 : 5), useFloorProfile: true },
        ] as const) {
          const f = generateDungeonFloor(createTestRng(seed), cfg);
          for (const room of f.rooms) {
            if (room.width === 5 && room.height >= 6) {
              nonOptInVert5Rooms++;
              for (let y = room.y; y < room.y + room.height; y++) {
                for (let x = room.x; x < room.x + room.width; x++) {
                  if (f.tiles[y * f.width + x] === 'wall') {
                    nonOptInVert5Pillars++;
                  }
                }
              }
            }
          }
        }
      }
      expect(nonOptInVert5Rooms).toBeGreaterThan(0);
      expect(nonOptInVert5Pillars).toBe(0);

      // Compact 18x14 2F profile + constant RNG resilience
      const zeroRng = (): DungeonRng => ({ nextFloat: () => 0, nextInt: (min) => min });
      const maxRng = (): DungeonRng => ({ nextFloat: () => 0.999999, nextInt: (_min, max) => max });
      for (const makeRng of [zeroRng, maxRng]) {
        const compact2F = generateDungeonFloor(makeRng(), {
          width: 18,
          height: 14,
          floorIndex: 2,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        });
        expect(validateDungeonFloor(compact2F).errors).toEqual([]);
      }
    });
  });

  describe('1788ebd6 Finding 1: Step 9 vault sentinel relocation avoids Vault / Sanctuary / Stairs corridor doorways', () => {
    it('places 0 relocated vault sentinels on Vault, Sanctuary, Stairs, or Spawn corridor doorways across concrete repro seeds and a 1000-seed sweep (including 4F requireCorridorDest)', () => {
      const concreteRepros: readonly {
        readonly label: string;
        readonly seed: number;
        readonly config: DungeonConfig;
      }[] = [
        {
          label: '44x28 F3 legacy vaultDoor repro seed=14474',
          seed: 14474,
          config: { floorIndex: 3, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '44x28 F5 legacy stairsDoor repro seed=313128',
          seed: 313128,
          config: { floorIndex: 5, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '44x28 F4 profile sole-aqueduct vaultDoor repro seed=3421618',
          seed: 3421618,
          config: { floorIndex: 4, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '24x18 F4 profile sole-aqueduct stairsDoor repro seed=693104',
          seed: 693104,
          config: { width: 24, height: 18, floorIndex: 4, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '24x18 F4 profile sole-aqueduct sancDoor repro seed=2214350',
          seed: 2214350,
          config: { width: 24, height: 18, floorIndex: 4, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '24x18 F4 profile sole-aqueduct vault+sancDoor repro seed=2410755',
          seed: 2410755,
          config: { width: 24, height: 18, floorIndex: 4, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
      ];

      let totalRelocs = 0;
      let spawnDoor = 0;
      let vaultDoor = 0;
      let sancDoor = 0;
      let stairsDoor = 0;
      let aqueductCorridorRegressions = 0;
      const violationSamples: string[] = [];

      const checkSeed = (label: string, seed: number, cfg: DungeonConfig): void => {
        const rngPre = createTestRng(seed);
        const rngPost = createTestRng(seed);
        const pre = generateDungeonFloor(rngPre, { ...cfg, includeVault: false });
        const post = generateDungeonFloor(rngPost, { ...cfg, includeVault: true });

        // Zero extra RNG drift
        expect(rngPost.nextInt(0, 1_000_000), label).toBe(rngPre.nextInt(0, 1_000_000));
        expect(
          validateDungeonFloor(
            post,
            cfg.useFloorProfile === true ? { requireBossHall: true } : undefined,
          ).errors,
          label,
        ).toEqual([]);

        const vault = post.vaults?.[0];
        if (vault === undefined) return;
        const vaultRoom = post.rooms.find((r) => pointInRoom(vault.pos, r));
        const spawnRoom = post.rooms.find((r) => r.kind === 'spawn');
        const stairsRoom = post.rooms.find((r) => r.kind === 'stairs');
        const sanctuaryRooms = post.rooms.filter((r) =>
          (post.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)),
        );

        if (cfg.useFloorProfile === true && cfg.floorIndex === 4) {
          const preCorr = pre.encounters.filter(
            (e) => !e.resolved && pre.tiles[e.pos.y * pre.width + e.pos.x] === 'corridor',
          ).length;
          const postCorr = post.encounters.filter(
            (e) => !e.resolved && post.tiles[e.pos.y * post.width + e.pos.x] === 'corridor',
          ).length;
          if (preCorr > 0 && postCorr === 0) {
            aqueductCorridorRegressions++;
          }
        }

        for (let idx = 0; idx < post.encounters.length; idx++) {
          const after = post.encounters[idx];
          const before = pre.encounters[idx];
          if (after === undefined || before === undefined) continue;
          if (after.pos.x === before.pos.x && after.pos.y === before.pos.y) continue;
          totalRelocs++;

          const tile = post.tiles[after.pos.y * post.width + after.pos.x];
          if (tile !== 'corridor') continue;

          const hitSpawn = spawnRoom !== undefined && isOrthogonallyAdjacentToRoom(after.pos, spawnRoom);
          const hitVault = vaultRoom !== undefined && isOrthogonallyAdjacentToRoom(after.pos, vaultRoom);
          const hitStairs = stairsRoom !== undefined && isOrthogonallyAdjacentToRoom(after.pos, stairsRoom);
          const hitSanc = sanctuaryRooms.some((r) => isOrthogonallyAdjacentToRoom(after.pos, r));

          if (hitSpawn) spawnDoor++;
          if (hitVault) vaultDoor++;
          if (hitStairs) stairsDoor++;
          if (hitSanc) sancDoor++;

          if ((hitSpawn || hitVault || hitStairs || hitSanc) && violationSamples.length < 10) {
            violationSamples.push(
              `${label} pos=(${after.pos.x},${after.pos.y}) spawn=${String(hitSpawn)} vault=${String(hitVault)} stairs=${String(hitStairs)} sanc=${String(hitSanc)}`,
            );
          }
        }
      };

      for (const tc of concreteRepros) {
        checkSeed(tc.label, tc.seed, tc.config);
      }

      // 1000-seed sweep (500 legacy + 500 five-floor profiles across 1F..5F)
      for (let i = 0; i < 500; i++) {
        const seed = (i + 1) * 4817 + 23;
        const floorIndex = (i % 5) + 1;
        checkSeed(`legacy seed=${seed} F${floorIndex}`, seed, {
          floorIndex,
          useFloorProfile: false,
          includeSanctuary: true,
          includeVault: true,
        });
      }
      for (let i = 0; i < 500; i++) {
        const seed = (i + 1) * 4817 + 200003;
        const floorIndex = (i % 5) + 1;
        checkSeed(`profile seed=${seed} F${floorIndex}`, seed, {
          floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
      }
      // Dedicated 200-seed 4F aqueduct sweep (standard + compact 24x18) to stress requireCorridorDest
      for (let i = 0; i < 100; i++) {
        const seedStd = (i + 1) * 3571 + 44 * 13 + 28;
        checkSeed(`4F-std seed=${seedStd}`, seedStd, {
          floorIndex: 4,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
        const seedMid = (i + 1) * 3571 + 24 * 13 + 18;
        checkSeed(`4F-24x18 seed=${seedMid}`, seedMid, {
          width: 24,
          height: 18,
          floorIndex: 4,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
      }
      // Non-compact 28x22 sweep across F1..F5 (legacy + profile) must also hold 0/0/0/0
      for (let i = 0; i < 200; i++) {
        const seed28 = (i + 1) * 4817 + 99;
        const floorIndex = (i % 5) + 1;
        checkSeed(`28x22 seed=${seed28} F${floorIndex}`, seed28, {
          width: 28,
          height: 22,
          floorIndex,
          useFloorProfile: i >= 100,
          includeSanctuary: true,
          includeVault: true,
        });
      }

      expect(totalRelocs).toBeGreaterThanOrEqual(200);
      expect(
        { spawnDoor, vaultDoor, sancDoor, stairsDoor, aqueductCorridorRegressions },
        `Doorway sentinel violations: ${violationSamples.join('; ')}`,
      ).toEqual({
        spawnDoor: 0,
        vaultDoor: 0,
        sancDoor: 0,
        stairsDoor: 0,
        aqueductCorridorRegressions: 0,
      });
    });

    it('strictly tiers compact-map (width <= 24 && height <= 18) fallback so multi-doorway rooms always precede single-doorway stairs/shrines and never seal single-doorway vault/sanctuary/spawn', () => {
      const VAULT_ALERT_RADIUS = 9;
      const MAX_VAULT_ALERT_WALK_DIST = 13;

      const compactRepros: readonly {
        readonly label: string;
        readonly seed: number;
        readonly config: DungeonConfig;
      }[] = [
        {
          label: '24x18 F5 legacy avoidable vaultDoor seed=12393252',
          seed: 12393252,
          config: { width: 24, height: 18, floorIndex: 5, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '24x18 F5 profile avoidable vaultDoor seed=20035087',
          seed: 20035087,
          config: { width: 24, height: 18, floorIndex: 5, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '24x18 F5 profile avoidable sancDoor seed=22054432',
          seed: 22054432,
          config: { width: 24, height: 18, floorIndex: 5, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '24x18 F5 profile avoidable shrineDoor seed=1029487',
          seed: 1029487,
          config: { width: 24, height: 18, floorIndex: 5, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '24x18 F3 profile avoidable shrineDoor seed=1092839',
          seed: 1092839,
          config: { width: 24, height: 18, floorIndex: 3, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '18x14 F4 legacy avoidable single-doorway stairs vs 2-doorway vault seed=150478',
          seed: 150478,
          config: { width: 18, height: 14, floorIndex: 4, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '20x15 F3 legacy avoidable single-doorway stairs seed=1355090',
          seed: 1355090,
          config: { width: 20, height: 15, floorIndex: 3, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '24x18 F5 legacy last-resort single-doorway stairs seed=1094',
          seed: 1094,
          config: { width: 24, height: 18, floorIndex: 5, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '18x14 F3 profile avoidable sancDoor seed=18752209',
          seed: 18752209,
          config: { width: 18, height: 14, floorIndex: 3, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '18x14 F3 profile avoidable vaultDoor seed=23780774',
          seed: 23780774,
          config: { width: 18, height: 14, floorIndex: 3, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '18x14 F3 legacy avoidable shrineDoor seed=3824978',
          seed: 3824978,
          config: { width: 18, height: 14, floorIndex: 3, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
      ];

      let compactRelocs = 0;
      let spawnDoorViolations = 0;
      let singleVaultDoorViolations = 0;
      let singleSancDoorViolations = 0;
      let avoidableAnyClean = 0;
      let avoidableSingleDoor = 0;
      let avoidableSingleShrineOverSingleStairs = 0;
      let avoidableVaultDoor = 0;
      let avoidableSancDoor = 0;
      let avoidableShrineDoor = 0;
      const samples: string[] = [];

      const auditCompactSeed = (label: string, seed: number, cfg: DungeonConfig): void => {
        const pre = generateDungeonFloor(createTestRng(seed), { ...cfg, includeVault: false });
        const post = generateDungeonFloor(createTestRng(seed), { ...cfg, includeVault: true });
        expect(
          validateDungeonFloor(
            post,
            cfg.useFloorProfile === true ? { requireBossHall: true } : undefined,
          ).errors,
          label,
        ).toEqual([]);

        const vault = post.vaults?.[0];
        if (vault === undefined) return;
        const vaultRoom = post.rooms.find((r) => pointInRoom(vault.pos, r));
        const spawnRoom = post.rooms.find((r) => r.kind === 'spawn');
        const stairsRoom = post.rooms.find((r) => r.kind === 'stairs');
        if (vaultRoom === undefined || spawnRoom === undefined || stairsRoom === undefined) return;
        const sanctuaries = post.sanctuaries ?? [];
        const sancRooms = post.rooms.filter((r) =>
          sanctuaries.some((s) => pointInRoom(s.pos, r)),
        );
        const shrineRooms = post.rooms.filter(
          (r) =>
            r.kind === 'shrine' ||
            post.shrines.some((s) => pointInRoom(s.pos, r)),
        );
        const isSingleDoorway = (room: Room): boolean =>
          countRoomDoorways(post.tiles, post.width, post.height, room) <= 1;
        const vaultSingle = isSingleDoorway(vaultRoom);
        const stairsSingle = isSingleDoorway(stairsRoom);
        const singleSancRooms = sancRooms.filter(isSingleDoorway);
        const singleShrineRooms = shrineRooms.filter(isSingleDoorway);

        for (let idx = 0; idx < post.encounters.length; idx++) {
          const after = post.encounters[idx];
          const before = pre.encounters[idx];
          if (after === undefined || before === undefined) continue;
          if (after.pos.x === before.pos.x && after.pos.y === before.pos.y) continue;
          compactRelocs++;

          if (post.tiles[after.pos.y * post.width + after.pos.x] !== 'corridor') continue;
          const hitSpawn = isOrthogonallyAdjacentToRoom(after.pos, spawnRoom);
          const hitVault = isOrthogonallyAdjacentToRoom(after.pos, vaultRoom);
          const hitSingleVault = vaultSingle && hitVault;
          const hitSanc = sancRooms.some((r) => isOrthogonallyAdjacentToRoom(after.pos, r));
          const hitSingleSanc = singleSancRooms.some((r) => isOrthogonallyAdjacentToRoom(after.pos, r));
          const hitShrine = shrineRooms.some((r) => isOrthogonallyAdjacentToRoom(after.pos, r));
          const hitSingleShrine = singleShrineRooms.some((r) => isOrthogonallyAdjacentToRoom(after.pos, r));
          const hitStairs = isOrthogonallyAdjacentToRoom(after.pos, stairsRoom);
          const hitSingleStairs = stairsSingle && hitStairs;
          if (hitSpawn) spawnDoorViolations++;
          if (hitSingleVault) singleVaultDoorViolations++;
          if (hitSingleSanc) singleSancDoorViolations++;
          if (!hitVault && !hitSanc && !hitShrine && !hitStairs) continue;

          // Enumerate all legal sentinel destinations for this vault room on `pre`.
          const distFromVault = computeBfsDistances(pre, vault.pos, MAX_VAULT_ALERT_WALK_DIST);
          const distFromSpawn = computeBfsDistances(pre, pre.playerPos);
          const occ = new Uint8Array(pre.width * pre.height);
          occ[pre.playerPos.y * pre.width + pre.playerPos.x] = 1;
          occ[pre.stairsPos.y * pre.width + pre.stairsPos.x] = 1;
          occ[vault.pos.y * pre.width + vault.pos.x] = 1;
          for (const s of pre.shrines) occ[s.pos.y * pre.width + s.pos.x] = 1;
          for (const s of sanctuaries) occ[s.pos.y * pre.width + s.pos.x] = 1;
          for (const e of pre.encounters) {
            if (!e.resolved) occ[e.pos.y * pre.width + e.pos.x] = 1;
          }

          const corrCount = pre.encounters.filter(
            (e) => !e.resolved && pre.tiles[e.pos.y * pre.width + e.pos.x] === 'corridor',
          ).length;
          const preserveAqueduct = cfg.useFloorProfile === true && cfg.floorIndex === 4;

          let hasClean = false;
          let hasMultiStairsOnly = false;
          let hasMultiStairsOrShrine = false;
          let hasMultiNonVault = false;
          let hasAnyMultiDoor = false;
          let hasSingleStairsNoSingleShrine = false;

          for (let eIdx = 0; eIdx < pre.encounters.length; eIdx++) {
            const enc = pre.encounters[eIdx];
            if (enc === undefined || enc.resolved || enc.tier !== 'common') continue;
            if (
              pointInRoom(enc.pos, vaultRoom) ||
              pointInRoom(enc.pos, spawnRoom) ||
              pointInRoom(enc.pos, stairsRoom)
            ) {
              continue;
            }
            const encRoom = pre.rooms.find((r) => pointInRoom(enc.pos, r));
            if (
              encRoom !== undefined &&
              shrineRooms.some((r) => r.id === encRoom.id) &&
              pre.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, encRoom)).length <= 1
            ) {
              continue;
            }
            const reqCorr =
              preserveAqueduct &&
              pre.tiles[enc.pos.y * pre.width + enc.pos.x] === 'corridor' &&
              corrCount <= 1;

            for (let y = 1; y < pre.height - 1; y++) {
              for (let x = 1; x < pre.width - 1; x++) {
                const ti = y * pre.width + x;
                const wd = distFromVault[ti] ?? -1;
                if (wd < 3 || wd > MAX_VAULT_ALERT_WALK_DIST) continue;
                const p: Point = { x, y };
                if (manhattan(p, vault.pos) > VAULT_ALERT_RADIUS) continue;
                const tile = pre.tiles[ti];
                if (reqCorr ? tile !== 'corridor' : tile !== 'floor' && tile !== 'corridor') {
                  continue;
                }
                if (occ[ti] !== 0 || (distFromSpawn[ti] ?? -1) < 5) continue;
                if (
                  pointInRoom(p, vaultRoom) ||
                  pointInRoom(p, spawnRoom) ||
                  pointInRoom(p, stairsRoom)
                ) {
                  continue;
                }
                if (
                  sanctuaries.some((s) => manhattan(p, s.pos) < 3) ||
                  sancRooms.some((r) => pointInRoom(p, r)) ||
                  pre.shrines.some((s) => manhattan(p, s.pos) < 2) ||
                  shrineRooms.some((r) => pointInRoom(p, r))
                ) {
                  continue;
                }
                if (pre.visible[ti] === true || manhattan(p, pre.playerPos) <= enc.aggroRadius) {
                  continue;
                }
                if (
                  tile === 'corridor' &&
                  (isOrthogonallyAdjacentToRoom(p, spawnRoom) ||
                    (vaultSingle && isOrthogonallyAdjacentToRoom(p, vaultRoom)) ||
                    singleSancRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r)))
                ) {
                  continue;
                }
                let spaced = true;
                for (let j = 0; j < pre.encounters.length; j++) {
                  if (j === eIdx) continue;
                  const other = pre.encounters[j];
                  if (other !== undefined && manhattan(p, other.pos) < 3) {
                    spaced = false;
                    break;
                  }
                }
                if (!spaced) continue;

                const ov = tile === 'corridor' && isOrthogonallyAdjacentToRoom(p, vaultRoom);
                const osa = tile === 'corridor' && sancRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r));
                const osh = tile === 'corridor' && shrineRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r));
                const ost = tile === 'corridor' && isOrthogonallyAdjacentToRoom(p, stairsRoom);
                const oSingleStairs = stairsSingle && ost;
                const oSingleShrine =
                  tile === 'corridor' &&
                  singleShrineRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r));
                const oSingleAny = oSingleStairs || oSingleShrine;
                if (!ov && !osa && !osh && !ost) hasClean = true;
                if (!oSingleAny && !ov && !osa && !osh) hasMultiStairsOnly = true;
                if (!oSingleAny && !ov && !osa) hasMultiStairsOrShrine = true;
                if (!oSingleAny && !ov) hasMultiNonVault = true;
                if (!oSingleAny) hasAnyMultiDoor = true;
                if (!oSingleShrine) hasSingleStairsNoSingleShrine = true;
              }
            }
          }

          if (hasClean) {
            avoidableAnyClean++;
            if (samples.length < 10) samples.push(`clean-missed:${label}`);
          }
          if ((hitSingleStairs || hitSingleShrine) && hasAnyMultiDoor) {
            avoidableSingleDoor++;
            if (samples.length < 10) samples.push(`single-door-avoidable:${label}`);
          }
          if (hitSingleShrine && hasSingleStairsNoSingleShrine) {
            avoidableSingleShrineOverSingleStairs++;
            if (samples.length < 10) samples.push(`single-shrine-over-stairs:${label}`);
          }
          if (!hitSingleStairs && !hitSingleShrine && hitVault && hasMultiNonVault) {
            avoidableVaultDoor++;
            if (samples.length < 10) samples.push(`vault-avoidable:${label}`);
          }
          if (!hitSingleStairs && !hitSingleShrine && !hitVault && hitSanc && hasMultiStairsOrShrine) {
            avoidableSancDoor++;
            if (samples.length < 10) samples.push(`sanc-avoidable:${label}`);
          }
          if (!hitSingleStairs && !hitSingleShrine && !hitVault && !hitSanc && hitShrine && hasMultiStairsOnly) {
            avoidableShrineDoor++;
            if (samples.length < 10) samples.push(`shrine-avoidable:${label}`);
          }
        }
      };

      for (const tc of compactRepros) {
        auditCompactSeed(tc.label, tc.seed, tc.config);
      }

      for (const [w, h] of [
        [24, 18],
        [18, 14],
      ] as const) {
        for (let i = 0; i < 200; i++) {
          const seed = (i + 1) * 7919 + 17;
          const floorIndex = (i % 5) + 1;
          auditCompactSeed(`${w}x${h} seed=${seed} F${floorIndex}`, seed, {
            width: w,
            height: h,
            floorIndex,
            useFloorProfile: i >= 100,
            includeSanctuary: true,
            includeVault: true,
          });
        }
      }

      expect(compactRelocs).toBeGreaterThanOrEqual(20);
      expect(
        {
          spawnDoorViolations,
          singleVaultDoorViolations,
          singleSancDoorViolations,
          avoidableAnyClean,
          avoidableSingleDoor,
          avoidableSingleShrineOverSingleStairs,
          avoidableVaultDoor,
          avoidableSancDoor,
          avoidableShrineDoor,
        },
        `Avoidable compact doorway picks: ${samples.join('; ')}`,
      ).toEqual({
        spawnDoorViolations: 0,
        singleVaultDoorViolations: 0,
        singleSancDoorViolations: 0,
        avoidableAnyClean: 0,
        avoidableSingleDoor: 0,
        avoidableSingleShrineOverSingleStairs: 0,
        avoidableVaultDoor: 0,
        avoidableSancDoor: 0,
        avoidableShrineDoor: 0,
      });
    });
  });

  describe('3238219d Defect #1: Step 9 vault sentinel relocation avoids Relic Shrine rooms and shrine doorways', () => {
    it('places 0 relocated vault sentinels inside Relic Shrine rooms, adjacent to shrines, or on shrine corridor doorways across concrete repro seeds, 1000 standard floors, 28x22/all-features/compact sweeps, and degenerate RNGs (zero RNG drift)', () => {
      const concreteRepros: readonly {
        readonly label: string;
        readonly seed: number;
        readonly expectGuarded: boolean;
        readonly config: DungeonConfig;
      }[] = [
        {
          label: '44x28 F4 legacy shrineRoom stacking seed=260141',
          seed: 260141,
          expectGuarded: true,
          config: { floorIndex: 4, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '44x28 F3 legacy shrine manhattan=1 seed=1387319',
          seed: 1387319,
          expectGuarded: true,
          config: { floorIndex: 3, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '44x28 F4 legacy shrine manhattan=1 seed=1536646',
          seed: 1536646,
          expectGuarded: true,
          config: { floorIndex: 4, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '44x28 F2 profile shrine manhattan=1 seed=2112352',
          seed: 2112352,
          expectGuarded: true,
          config: { floorIndex: 2, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          // Its sole walkDist 3..13 tile lay inside an elite-guarded Relic Shrine room,
          // so rejecting shrine rooms leaves this vault unguarded rather than double-stacking.
          label: '28x22 F3 profile shrineRoom elite-stacking seed=1942',
          seed: 1942,
          expectGuarded: false,
          config: { width: 28, height: 22, floorIndex: 3, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          // Replaced former seed=2708315 whose room-4 pillar layout shifted under Audit 7384 #1;
          // seed=20 rejects closer walkDist=7 shrine-adjacent (manhattan=1) tiles in favor of a
          // clean non-shrine corridor relocation at walkDist=11.
          label: '28x22 F2 profile shrine manhattan=1 seed=20',
          seed: 20,
          expectGuarded: true,
          config: { width: 28, height: 22, floorIndex: 2, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '44x28 F2 legacy shrineDoor seed=81912',
          seed: 81912,
          expectGuarded: true,
          config: { floorIndex: 2, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '44x28 F1 legacy shrineDoor seed=149350',
          seed: 149350,
          expectGuarded: true,
          config: { floorIndex: 1, useFloorProfile: false, includeSanctuary: true, includeVault: true },
        },
        {
          label: '44x28 F4 profile shrineDoor seed=604631',
          seed: 604631,
          expectGuarded: true,
          config: { floorIndex: 4, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '44x28 F3 profile shrineDoor seed=816579',
          seed: 816579,
          expectGuarded: true,
          config: { floorIndex: 3, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
      ];

      let totalRelocs = 0;
      let standardVaultFloors = 0;
      let standardGuardedVaultFloors = 0;
      let shrineRoomRelocations = 0;
      let shrineAdjacentRelocations = 0;
      let shrineDoorwayRelocations = 0;
      let aqueductCorridorRegressions = 0;
      const violationSamples: string[] = [];

      const countExternalAlertedGuards = (floor: DungeonFloor): number => {
        const vault = floor.vaults?.[0];
        if (vault === undefined) return 0;
        const vaultRoom = floor.rooms.find((r) => pointInRoom(vault.pos, r));
        if (vaultRoom === undefined) return 0;
        const alertRes = alertEncountersNear(floor, vault.pos, vault.alertRadius);
        return alertRes.alertedIds.filter((id) => {
          const enc = floor.encounters.find((e) => e.id === id);
          return enc !== undefined && !pointInRoom(enc.pos, vaultRoom);
        }).length;
      };

      const checkStandardSeed = (
        label: string,
        seed: number,
        cfg: DungeonConfig,
        trackStandardGuardability: boolean,
        expectGuarded?: boolean,
      ): void => {
        const rngPre = createTestRng(seed);
        const rngPost = createTestRng(seed);
        const pre = generateDungeonFloor(rngPre, { ...cfg, includeVault: false });
        const post = generateDungeonFloor(rngPost, { ...cfg, includeVault: true });

        // Zero extra RNG drift
        expect(rngPost.nextInt(0, 1_000_000), label).toBe(rngPre.nextInt(0, 1_000_000));
        expect(
          validateDungeonFloor(
            post,
            cfg.useFloorProfile === true ? { requireBossHall: true } : undefined,
          ).errors,
          label,
        ).toEqual([]);

        const externalGuards = countExternalAlertedGuards(post);
        if (trackStandardGuardability && (post.vaults?.length ?? 0) > 0) {
          standardVaultFloors++;
          if (externalGuards > 0) standardGuardedVaultFloors++;
        }
        if (expectGuarded === true) {
          expect(externalGuards, `${label}: expected still-guardable vault`).toBeGreaterThanOrEqual(1);
        } else if (expectGuarded === false) {
          expect(externalGuards, `${label}: expected unguarded vault after rejecting shrine room`).toBe(0);
        }

        if (cfg.useFloorProfile === true && cfg.floorIndex === 4) {
          const preCorr = pre.encounters.filter(
            (e) => !e.resolved && pre.tiles[e.pos.y * pre.width + e.pos.x] === 'corridor',
          ).length;
          const postCorr = post.encounters.filter(
            (e) => !e.resolved && post.tiles[e.pos.y * post.width + e.pos.x] === 'corridor',
          ).length;
          if (preCorr > 0 && postCorr === 0) {
            aqueductCorridorRegressions++;
          }
        }

        const shrineRooms = post.rooms.filter(
          (r) =>
            r.kind === 'shrine' ||
            post.shrines.some((s) => pointInRoom(s.pos, r)),
        );

        let seedRelocs = 0;
        for (let idx = 0; idx < post.encounters.length; idx++) {
          const after = post.encounters[idx];
          const before = pre.encounters[idx];
          if (after === undefined || before === undefined) continue;
          if (after.pos.x === before.pos.x && after.pos.y === before.pos.y) continue;
          totalRelocs++;
          seedRelocs++;

          const inShrineRoom = shrineRooms.some((r) => pointInRoom(after.pos, r));
          const adjacentToShrine = post.shrines.some((s) => manhattan(after.pos, s.pos) < 2);
          const tile = post.tiles[after.pos.y * post.width + after.pos.x];
          const onShrineDoorway =
            tile === 'corridor' &&
            shrineRooms.some((r) => isOrthogonallyAdjacentToRoom(after.pos, r));

          if (inShrineRoom) shrineRoomRelocations++;
          if (adjacentToShrine) shrineAdjacentRelocations++;
          if (onShrineDoorway) shrineDoorwayRelocations++;

          if (
            (inShrineRoom || adjacentToShrine || onShrineDoorway) &&
            violationSamples.length < 10
          ) {
            violationSamples.push(
              `${label} pos=(${after.pos.x},${after.pos.y}) inShrineRoom=${String(inShrineRoom)} adjShrine=${String(adjacentToShrine)} shrineDoor=${String(onShrineDoorway)}`,
            );
          }
        }
        if (expectGuarded === true) {
          expect(seedRelocs, `${label}: expected sentinel relocation onto clean non-shrine tile`).toBeGreaterThanOrEqual(1);
        }
      };

      for (const tc of concreteRepros) {
        checkStandardSeed(tc.label, tc.seed, tc.config, false, tc.expectGuarded);
      }

      // 1000-seed standard 44x28 sweep (500 legacy + 500 five-floor profiles across 1F..5F)
      for (let i = 0; i < 500; i++) {
        const seed = (i + 1) * 4817 + 23;
        const floorIndex = (i % 5) + 1;
        checkStandardSeed(
          `legacy seed=${seed} F${floorIndex}`,
          seed,
          {
            floorIndex,
            useFloorProfile: false,
            includeSanctuary: true,
            includeVault: true,
          },
          true,
        );
      }
      for (let i = 0; i < 500; i++) {
        const seed = (i + 1) * 4817 + 200003;
        const floorIndex = (i % 5) + 1;
        checkStandardSeed(
          `profile seed=${seed} F${floorIndex}`,
          seed,
          {
            floorIndex,
            useFloorProfile: true,
            includeSanctuary: true,
            includeVault: true,
          },
          true,
        );
      }

      // Non-compact 28x22 sweep (200 floors) covering includeSanctuary=false and all-features combos
      for (let i = 0; i < 200; i++) {
        const seed = (i + 1) * 4817 + 99;
        const floorIndex = (i % 5) + 1;
        const allFeatures = i % 2 === 0;
        checkStandardSeed(
          `28x22 seed=${seed} F${floorIndex}`,
          seed,
          {
            width: 28,
            height: 22,
            floorIndex,
            useFloorProfile: i >= 100,
            includeSanctuary: i % 3 !== 0,
            includeVault: true,
            includeAltar: allFeatures,
            includeEliteTrial: allFeatures,
            includeTraps: allFeatures,
          },
          false,
        );
      }

      // Compact maps (24x18 and 18x14): even under compact doorway fallback,
      // sentinels must NEVER stack inside a Relic Shrine room or within manhattan < 2 of a shrine,
      // while preserving compact vault guardability.
      let compactRelocs = 0;
      let compactVaultFloors = 0;
      let compactGuardedVaultFloors = 0;
      let compactShrineRoomRelocations = 0;
      let compactShrineAdjacentRelocations = 0;
      const compactViolationSamples: string[] = [];

      const checkCompactShrineRoom = (
        label: string,
        seed: number,
        cfg: DungeonConfig,
        trackGuardability: boolean,
        expectGuarded?: boolean,
      ): void => {
        const rngPre = createTestRng(seed);
        const rngPost = createTestRng(seed);
        const pre = generateDungeonFloor(rngPre, { ...cfg, includeVault: false });
        const post = generateDungeonFloor(rngPost, { ...cfg, includeVault: true });

        expect(rngPost.nextInt(0, 1_000_000), label).toBe(rngPre.nextInt(0, 1_000_000));
        expect(
          validateDungeonFloor(
            post,
            cfg.useFloorProfile === true ? { requireBossHall: true } : undefined,
          ).errors,
          label,
        ).toEqual([]);

        const externalGuards = countExternalAlertedGuards(post);
        if (trackGuardability && (post.vaults?.length ?? 0) > 0) {
          compactVaultFloors++;
          if (externalGuards > 0) compactGuardedVaultFloors++;
        }
        if (expectGuarded === true) {
          expect(externalGuards, `${label}: expected compact vault to remain guarded`).toBeGreaterThanOrEqual(1);
        }

        const shrineRooms = post.rooms.filter(
          (r) =>
            r.kind === 'shrine' ||
            post.shrines.some((s) => pointInRoom(s.pos, r)),
        );

        for (let idx = 0; idx < post.encounters.length; idx++) {
          const after = post.encounters[idx];
          const before = pre.encounters[idx];
          if (after === undefined || before === undefined) continue;
          if (after.pos.x === before.pos.x && after.pos.y === before.pos.y) continue;
          compactRelocs++;

          const inShrineRoom = shrineRooms.some((r) => pointInRoom(after.pos, r));
          const adjacentToShrine = post.shrines.some((s) => manhattan(after.pos, s.pos) < 2);
          if (inShrineRoom) compactShrineRoomRelocations++;
          if (adjacentToShrine) compactShrineAdjacentRelocations++;
          if ((inShrineRoom || adjacentToShrine) && compactViolationSamples.length < 10) {
            compactViolationSamples.push(
              `${label} pos=(${after.pos.x},${after.pos.y}) inShrineRoom=${String(inShrineRoom)} adjShrine=${String(adjacentToShrine)}`,
            );
          }
        }
      };

      checkCompactShrineRoom(
        '24x18 F5 legacy shrineRoom seed=1069082',
        1069082,
        {
          width: 24,
          height: 18,
          floorIndex: 5,
          useFloorProfile: false,
          includeSanctuary: true,
          includeVault: true,
        },
        false,
        true,
      );
      checkCompactShrineRoom(
        '18x14 F5 profile shrineRoom seed=4434741',
        4434741,
        {
          width: 18,
          height: 14,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        },
        false,
        true,
      );
      checkCompactShrineRoom(
        '18x14 F4 legacy shrineRoom seed=5218722',
        5218722,
        {
          width: 18,
          height: 14,
          floorIndex: 4,
          useFloorProfile: false,
          includeSanctuary: true,
          includeVault: true,
        },
        false,
        true,
      );

      for (const [w, h] of [
        [24, 18],
        [18, 14],
      ] as const) {
        for (let i = 0; i < 200; i++) {
          const seed = (i + 1) * 7919 + 17;
          const floorIndex = (i % 5) + 1;
          checkCompactShrineRoom(
            `${w}x${h} seed=${seed} F${floorIndex}`,
            seed,
            {
              width: w,
              height: h,
              floorIndex,
              useFloorProfile: i >= 100,
              includeSanctuary: true,
              includeVault: true,
            },
            true,
          );
        }
      }

      // Degenerate RNGs + asymmetric/compact all-features resilience
      const zeroRng = (): DungeonRng => ({ nextFloat: () => 0, nextInt: (min) => min });
      const maxRng = (): DungeonRng => ({ nextFloat: () => 0.999999, nextInt: (_min, max) => max });
      for (const makeRng of [zeroRng, maxRng]) {
        for (const [w, h] of [
          [26, 14],
          [18, 14],
        ] as const) {
          for (const floorIndex of [2, 4, 5] as const) {
            const cfg: DungeonConfig = {
              width: w,
              height: h,
              floorIndex,
              useFloorProfile: true,
              includeSanctuary: true,
              includeVault: true,
              includeAltar: true,
              includeEliteTrial: true,
              includeTraps: true,
            };
            const pre = generateDungeonFloor(makeRng(), { ...cfg, includeVault: false });
            const post = generateDungeonFloor(makeRng(), cfg);
            expect(validateDungeonFloor(post).errors).toEqual([]);
            const shrineRooms = post.rooms.filter(
              (r) => r.kind === 'shrine' || post.shrines.some((s) => pointInRoom(s.pos, r)),
            );
            const isCompact = w <= 24 && h <= 18;
            for (let idx = 0; idx < post.encounters.length; idx++) {
              const after = post.encounters[idx];
              const before = pre.encounters[idx];
              if (after === undefined || before === undefined) continue;
              if (after.pos.x === before.pos.x && after.pos.y === before.pos.y) continue;
              if (shrineRooms.some((r) => pointInRoom(after.pos, r))) {
                compactShrineRoomRelocations++;
              }
              if (post.shrines.some((s) => manhattan(after.pos, s.pos) < 2)) {
                compactShrineAdjacentRelocations++;
              }
              if (
                !isCompact &&
                post.tiles[after.pos.y * post.width + after.pos.x] === 'corridor' &&
                shrineRooms.some((r) => isOrthogonallyAdjacentToRoom(after.pos, r))
              ) {
                shrineDoorwayRelocations++;
              }
            }
          }
        }
      }

      expect(totalRelocs).toBeGreaterThanOrEqual(200);
      expect(compactRelocs).toBeGreaterThanOrEqual(20);
      expect(standardVaultFloors).toBeGreaterThanOrEqual(990);
      expect(standardGuardedVaultFloors / standardVaultFloors).toBeGreaterThanOrEqual(0.99);
      expect(compactVaultFloors).toBeGreaterThanOrEqual(380);
      expect(compactGuardedVaultFloors / compactVaultFloors).toBeGreaterThanOrEqual(0.93);
      expect(
        {
          shrineRoomRelocations,
          shrineAdjacentRelocations,
          shrineDoorwayRelocations,
          aqueductCorridorRegressions,
          compactShrineRoomRelocations,
          compactShrineAdjacentRelocations,
        },
        `Shrine sentinel violations: ${[...violationSamples, ...compactViolationSamples].join('; ')}`,
      ).toEqual({
        shrineRoomRelocations: 0,
        shrineAdjacentRelocations: 0,
        shrineDoorwayRelocations: 0,
        aqueductCorridorRegressions: 0,
        compactShrineRoomRelocations: 0,
        compactShrineAdjacentRelocations: 0,
      });
    });
  });

  describe('f41e2cf2 Defect #4: Compact Step 9 single-doorway stairs & shrine doorway protection', () => {
    it('protects single-doorway stairs and shrine rooms over multi-doorway rooms, preserves last-resort guardability, and passes 2000 compact floors with zero extra RNG calls', () => {
      const VAULT_ALERT_RADIUS = 9;
      const MAX_VAULT_ALERT_WALK_DIST = 13;

      const createCountingRng = (
        seed: number,
      ): { readonly rng: DungeonRng; readonly getCalls: () => number } => {
        const base = createTestRng(seed);
        let calls = 0;
        return {
          rng: {
            nextFloat(): number {
              calls++;
              return base.nextFloat();
            },
            nextInt(min: number, maxInclusive: number): number {
              calls++;
              return base.nextInt(min, maxInclusive);
            },
          },
          getCalls: () => calls,
        };
      };

      // 1. Avoidable single-doorway stairs repros must choose a multi-doorway doorway instead of sealing stairs.
      const avoidableSingleStairsRepros: readonly {
        readonly label: string;
        readonly seed: number;
        readonly config: DungeonConfig;
      }[] = [
        {
          label: '18x14 F4 legacy seed=150478',
          seed: 150478,
          config: {
            width: 18,
            height: 14,
            floorIndex: 4,
            useFloorProfile: false,
            includeSanctuary: true,
            includeVault: true,
          },
        },
        {
          label: '20x15 F3 legacy seed=1355090',
          seed: 1355090,
          config: {
            width: 20,
            height: 15,
            floorIndex: 3,
            useFloorProfile: false,
            includeSanctuary: true,
            includeVault: true,
          },
        },
      ];

      for (const tc of avoidableSingleStairsRepros) {
        const pre = generateDungeonFloor(createTestRng(tc.seed), {
          ...tc.config,
          includeVault: false,
        });
        const post = generateDungeonFloor(createTestRng(tc.seed), tc.config);
        expect(validateDungeonFloor(post).errors, tc.label).toEqual([]);
        const vault = post.vaults?.[0];
        expect(vault, tc.label).toBeDefined();
        if (vault === undefined) continue;
        const vaultRoom = post.rooms.find((r) => pointInRoom(vault.pos, r));
        const stairsRoom = post.rooms.find((r) => r.kind === 'stairs');
        expect(vaultRoom, tc.label).toBeDefined();
        expect(stairsRoom, tc.label).toBeDefined();
        if (vaultRoom === undefined || stairsRoom === undefined) continue;

        expect(
          countRoomDoorways(post.tiles, post.width, post.height, stairsRoom),
          `${tc.label}: stairsRoom must be single-doorway`,
        ).toBeLessThanOrEqual(1);

        const alert = alertEncountersNear(post, vault.pos, vault.alertRadius);
        const alertedExternal = alert.alertedIds.filter((id) => {
          const enc = post.encounters.find((e) => e.id === id);
          return enc !== undefined && !pointInRoom(enc.pos, vaultRoom);
        });
        expect(alertedExternal.length, `${tc.label}: vault remains guarded`).toBeGreaterThanOrEqual(1);

        let movedCount = 0;
        for (let idx = 0; idx < post.encounters.length; idx++) {
          const after = post.encounters[idx];
          const before = pre.encounters[idx];
          if (after === undefined || before === undefined) continue;
          if (after.pos.x === before.pos.x && after.pos.y === before.pos.y) continue;
          movedCount++;
          const sealsSingleStairs =
            post.tiles[after.pos.y * post.width + after.pos.x] === 'corridor' &&
            isOrthogonallyAdjacentToRoom(after.pos, stairsRoom);
          expect(sealsSingleStairs, `${tc.label}: must not seal single-doorway stairs`).toBe(false);
        }
        expect(movedCount, `${tc.label}: expected sentinel relocation`).toBeGreaterThanOrEqual(1);
      }

      // 2. Last-resort repro: seed=1094 has zero multi-doorway external sentinel tiles; Tier 5 keeps Vault guarded.
      {
        const cfg: DungeonConfig = {
          width: 24,
          height: 18,
          floorIndex: 5,
          useFloorProfile: false,
          includeSanctuary: true,
          includeVault: true,
        };
        const post = generateDungeonFloor(createTestRng(1094), cfg);
        expect(validateDungeonFloor(post).errors).toEqual([]);
        const vault = post.vaults?.[0];
        expect(vault).toBeDefined();
        if (vault !== undefined) {
          const vaultRoom = post.rooms.find((r) => pointInRoom(vault.pos, r));
          expect(vaultRoom).toBeDefined();
          if (vaultRoom !== undefined) {
            const alert = alertEncountersNear(post, vault.pos, vault.alertRadius);
            const alertedExternal = alert.alertedIds.filter((id) => {
              const enc = post.encounters.find((e) => e.id === id);
              return enc !== undefined && !pointInRoom(enc.pos, vaultRoom);
            });
            expect(alertedExternal.length).toBeGreaterThanOrEqual(1);
          }
        }
      }

      // 3. 2,000-floor compact sweep (24x18 + 18x14, legacy + five-floor profiles).
      let floorsAudited = 0;
      let compactRelocs = 0;
      let rngCallMismatches = 0;
      let spawnDoorViolations = 0;
      let singleVaultViolations = 0;
      let singleSancViolations = 0;
      let avoidableSingleStairsOrShrine = 0;
      const violationSamples: string[] = [];

      for (const [w, h] of [
        [24, 18],
        [18, 14],
      ] as const) {
        for (const useFloorProfile of [false, true]) {
          for (let i = 0; i < 500; i++) {
            const seed = (i + 1) * 7919 + 17;
            const floorIndex = (i % 5) + 1;
            const cfg: DungeonConfig = {
              width: w,
              height: h,
              floorIndex,
              useFloorProfile,
              includeSanctuary: true,
              includeVault: true,
            };
            const cOff = createCountingRng(seed);
            const cOn = createCountingRng(seed);
            const pre = generateDungeonFloor(cOff.rng, { ...cfg, includeVault: false });
            const post = generateDungeonFloor(cOn.rng, cfg);
            floorsAudited++;
            if (cOff.getCalls() !== cOn.getCalls()) {
              rngCallMismatches++;
            }
            const label = `${w}x${h} F${floorIndex} ${useFloorProfile ? 'profile' : 'legacy'} seed=${seed}`;
            expect(
              validateDungeonFloor(
                post,
                useFloorProfile ? { requireBossHall: true } : undefined,
              ).errors,
              label,
            ).toEqual([]);

            const vault = post.vaults?.[0];
            if (vault === undefined) continue;
            const vaultRoom = post.rooms.find((r) => pointInRoom(vault.pos, r));
            const spawnRoom = post.rooms.find((r) => r.kind === 'spawn');
            const stairsRoom = post.rooms.find((r) => r.kind === 'stairs');
            if (vaultRoom === undefined || spawnRoom === undefined || stairsRoom === undefined) {
              continue;
            }
            const sanctuaries = post.sanctuaries ?? [];
            const sancRooms = post.rooms.filter((r) =>
              sanctuaries.some((s) => pointInRoom(s.pos, r)),
            );
            const shrineRooms = post.rooms.filter(
              (r) =>
                r.kind === 'shrine' || post.shrines.some((s) => pointInRoom(s.pos, r)),
            );
            const isSingle = (r: Room): boolean =>
              countRoomDoorways(post.tiles, post.width, post.height, r) <= 1;
            const vaultSingle = isSingle(vaultRoom);
            const stairsSingle = isSingle(stairsRoom);
            const singleSancRooms = sancRooms.filter(isSingle);
            const singleShrineRooms = shrineRooms.filter(isSingle);

            for (let idx = 0; idx < post.encounters.length; idx++) {
              const after = post.encounters[idx];
              const before = pre.encounters[idx];
              if (after === undefined || before === undefined) continue;
              if (after.pos.x === before.pos.x && after.pos.y === before.pos.y) continue;
              compactRelocs++;

              if (post.tiles[after.pos.y * post.width + after.pos.x] !== 'corridor') continue;
              if (isOrthogonallyAdjacentToRoom(after.pos, spawnRoom)) {
                spawnDoorViolations++;
                if (violationSamples.length < 10) violationSamples.push(`spawn:${label}`);
              }
              if (vaultSingle && isOrthogonallyAdjacentToRoom(after.pos, vaultRoom)) {
                singleVaultViolations++;
                if (violationSamples.length < 10) violationSamples.push(`singleVault:${label}`);
              }
              if (singleSancRooms.some((r) => isOrthogonallyAdjacentToRoom(after.pos, r))) {
                singleSancViolations++;
                if (violationSamples.length < 10) violationSamples.push(`singleSanc:${label}`);
              }
              const hitSingleStairs =
                stairsSingle && isOrthogonallyAdjacentToRoom(after.pos, stairsRoom);
              const hitSingleShrine = singleShrineRooms.some((r) =>
                isOrthogonallyAdjacentToRoom(after.pos, r),
              );
              if (!hitSingleStairs && !hitSingleShrine) continue;

              // Verify zero multi-doorway legal external sentinel tiles existed on `pre`.
              const distFromVault = computeBfsDistances(pre, vault.pos, MAX_VAULT_ALERT_WALK_DIST);
              const distFromSpawn = computeBfsDistances(pre, pre.playerPos);
              const occ = new Uint8Array(pre.width * pre.height);
              occ[pre.playerPos.y * pre.width + pre.playerPos.x] = 1;
              occ[pre.stairsPos.y * pre.width + pre.stairsPos.x] = 1;
              occ[vault.pos.y * pre.width + vault.pos.x] = 1;
              for (const s of pre.shrines) occ[s.pos.y * pre.width + s.pos.x] = 1;
              for (const s of sanctuaries) occ[s.pos.y * pre.width + s.pos.x] = 1;
              for (const e of pre.encounters) {
                if (!e.resolved) occ[e.pos.y * pre.width + e.pos.x] = 1;
              }
              const corrCount = pre.encounters.filter(
                (e) => !e.resolved && pre.tiles[e.pos.y * pre.width + e.pos.x] === 'corridor',
              ).length;
              const preserveAqueduct = useFloorProfile && floorIndex === 4;

              let hasMultiDoorOption = false;
              for (let eIdx = 0; eIdx < pre.encounters.length && !hasMultiDoorOption; eIdx++) {
                const enc = pre.encounters[eIdx];
                if (enc === undefined || enc.resolved || enc.tier !== 'common') continue;
                if (
                  pointInRoom(enc.pos, vaultRoom) ||
                  pointInRoom(enc.pos, spawnRoom) ||
                  pointInRoom(enc.pos, stairsRoom)
                ) {
                  continue;
                }
                const encRoom = pre.rooms.find((r) => pointInRoom(enc.pos, r));
                if (
                  encRoom !== undefined &&
                  shrineRooms.some((r) => r.id === encRoom.id) &&
                  pre.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, encRoom)).length <=
                    1
                ) {
                  continue;
                }
                const reqCorr =
                  preserveAqueduct &&
                  pre.tiles[enc.pos.y * pre.width + enc.pos.x] === 'corridor' &&
                  corrCount <= 1;

                for (let y = 1; y < pre.height - 1 && !hasMultiDoorOption; y++) {
                  for (let x = 1; x < pre.width - 1 && !hasMultiDoorOption; x++) {
                    const ti = y * pre.width + x;
                    const wd = distFromVault[ti] ?? -1;
                    if (wd < 3 || wd > MAX_VAULT_ALERT_WALK_DIST) continue;
                    const p: Point = { x, y };
                    if (manhattan(p, vault.pos) > VAULT_ALERT_RADIUS) continue;
                    const tile = pre.tiles[ti];
                    if (reqCorr ? tile !== 'corridor' : tile !== 'floor' && tile !== 'corridor') {
                      continue;
                    }
                    if (occ[ti] !== 0 || (distFromSpawn[ti] ?? -1) < 5) continue;
                    if (
                      pointInRoom(p, vaultRoom) ||
                      pointInRoom(p, spawnRoom) ||
                      pointInRoom(p, stairsRoom)
                    ) {
                      continue;
                    }
                    if (
                      sanctuaries.some((s) => manhattan(p, s.pos) < 3) ||
                      sancRooms.some((r) => pointInRoom(p, r)) ||
                      pre.shrines.some((s) => manhattan(p, s.pos) < 2) ||
                      shrineRooms.some((r) => pointInRoom(p, r))
                    ) {
                      continue;
                    }
                    if (pre.visible[ti] === true || manhattan(p, pre.playerPos) <= enc.aggroRadius) {
                      continue;
                    }
                    let spaced = true;
                    for (let j = 0; j < pre.encounters.length; j++) {
                      if (j === eIdx) continue;
                      const other = pre.encounters[j];
                      if (other !== undefined && manhattan(p, other.pos) < 3) {
                        spaced = false;
                        break;
                      }
                    }
                    if (!spaced) continue;
                    if (tile === 'corridor') {
                      if (isOrthogonallyAdjacentToRoom(p, spawnRoom)) continue;
                      if (vaultSingle && isOrthogonallyAdjacentToRoom(p, vaultRoom)) continue;
                      if (singleSancRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r))) continue;
                      if (singleShrineRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r))) {
                        continue;
                      }
                      if (stairsSingle && isOrthogonallyAdjacentToRoom(p, stairsRoom)) continue;
                    }
                    hasMultiDoorOption = true;
                  }
                }
              }

              if (hasMultiDoorOption) {
                avoidableSingleStairsOrShrine++;
                if (violationSamples.length < 10) {
                  violationSamples.push(`avoidableSingle:${label}`);
                }
              }
            }
          }
        }
      }

      expect(floorsAudited).toBe(2000);
      expect(compactRelocs).toBeGreaterThanOrEqual(100);
      expect(
        {
          rngCallMismatches,
          spawnDoorViolations,
          singleVaultViolations,
          singleSancViolations,
          avoidableSingleStairsOrShrine,
        },
        `Compact single-doorway violations: ${violationSamples.join('; ')}`,
      ).toEqual({
        rngCallMismatches: 0,
        spawnDoorViolations: 0,
        singleVaultViolations: 0,
        singleSancViolations: 0,
        avoidableSingleStairsOrShrine: 0,
      });
    });
  });
});
