import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  findPath,
  generateDungeonFloor,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import type {
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  Point,
  Room,
  TileKind,
} from '../src/sim/dungeon';

const VAULT_ALERT_WALK_SLACK = 4;

const CARDINAL_DIRS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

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

function auditRngSeed(
  seed: number,
  floorIndex: number,
  width: number,
  height: number,
): number {
  return seed * 10007 + floorIndex * 313 + width * 17 + height;
}

function makeAuditConfig(
  width: number,
  height: number,
  floorIndex: number,
  overrides: Partial<DungeonConfig> = {},
): DungeonConfig {
  return {
    width,
    height,
    floorIndex,
    isBossFloor: floorIndex === 3 || floorIndex === 5,
    useFloorProfile: true,
    includeSanctuary: true,
    includeVault: true,
    includeAltar: true,
    includeEliteTrial: true,
    includeTraps: true,
    includeSecretRoom: true,
    ...overrides,
  };
}

function generateAuditFloor(
  width: number,
  height: number,
  floorIndex: number,
  seed: number,
  overrides: Partial<DungeonConfig> = {},
): DungeonFloor {
  const rng = createAuditRng(auditRngSeed(seed, floorIndex, width, height));
  return generateDungeonFloor(rng, makeAuditConfig(width, height, floorIndex, overrides));
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function pointInRoom(p: Point, r: Room): boolean {
  return p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
}

function isAdjacentToCorridor(floor: DungeonFloor, p: Point): boolean {
  for (const [dx, dy] of CARDINAL_DIRS) {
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

function isCardinallyAdjacentToRoom(p: Point, room: Room): boolean {
  for (const [dx, dy] of CARDINAL_DIRS) {
    if (pointInRoom({ x: p.x + dx, y: p.y + dy }, room)) {
      return true;
    }
  }
  return false;
}

function minUnresolvedEncounterDist(floor: DungeonFloor, p: Point): number {
  let best = Number.MAX_SAFE_INTEGER;
  for (const enc of floor.encounters) {
    if (enc.resolved) continue;
    const d = manhattan(p, enc.pos);
    if (d < best) best = d;
  }
  return best;
}

function hasFreeSafeTileInRoom(floor: DungeonFloor, room: Room): boolean {
  for (let y = room.y; y < room.y + room.height; y += 1) {
    for (let x = room.x; x < room.x + room.width; x += 1) {
      if (floor.tiles[y * floor.width + x] !== 'floor') {
        continue;
      }
      const p: Point = { x, y };
      const occupied =
        (floor.playerPos.x === x && floor.playerPos.y === y) ||
        (floor.stairsPos.x === x && floor.stairsPos.y === y) ||
        floor.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y) ||
        floor.shrines.some((s) => s.pos.x === x && s.pos.y === y) ||
        (floor.sanctuaries ?? []).some((s) => s.pos.x === x && s.pos.y === y) ||
        (floor.altars ?? []).some((a) => a.pos.x === x && a.pos.y === y) ||
        (floor.eliteTrials ?? []).some((t) => t.pos.x === x && t.pos.y === y);
      if (!occupied && minUnresolvedEncounterDist(floor, p) >= 2) {
        return true;
      }
    }
  }
  return false;
}

function hasFreeNonDoorwayInteriorTile(
  floor: DungeonFloor,
  room: Room,
  requireSafeFromEnc = false,
): boolean {
  for (let y = room.y; y < room.y + room.height; y += 1) {
    for (let x = room.x; x < room.x + room.width; x += 1) {
      if (floor.tiles[y * floor.width + x] !== 'floor') {
        continue;
      }
      const p: Point = { x, y };
      if (isAdjacentToCorridor(floor, p)) {
        continue;
      }
      const occupied =
        (floor.playerPos.x === x && floor.playerPos.y === y) ||
        (floor.stairsPos.x === x && floor.stairsPos.y === y) ||
        floor.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y) ||
        floor.shrines.some((s) => s.pos.x === x && s.pos.y === y) ||
        (floor.sanctuaries ?? []).some((s) => s.pos.x === x && s.pos.y === y) ||
        (floor.altars ?? []).some((a) => a.pos.x === x && a.pos.y === y) ||
        (floor.eliteTrials ?? []).some((t) => t.pos.x === x && t.pos.y === y);
      if (!occupied && (!requireSafeFromEnc || minUnresolvedEncounterDist(floor, p) >= 2)) {
        return true;
      }
    }
  }
  return false;
}

function pathDist(
  floor: DungeonFloor,
  from: Point,
  to: Point,
  avoidTraps: boolean,
  avoidStaticPois: boolean,
): number {
  const path = findPath(floor, from, to, { avoidTraps, avoidStaticPois });
  return path === null ? -1 : path.length - 1;
}

function buildLeashTestFloor(
  distance: number,
  vaults: readonly unknown[],
): DungeonFloor {
  // Two disconnected floor rooms separated by a solid wall at x = 3 so:
  // - geometric sightline (`computeVisible`) is blocked by solid wall (fullLos === false)
  // - static obstacle-safe walk path is null (unreachable, > walkLeash)
  // Therefore `advanceEncounters` de-aggros strictly iff `distance > leashRadius`.
  const width = distance + 6;
  const height = 5;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  for (let y = 1; y <= 3; y += 1) {
    tiles[y * width + 1] = 'floor';
    tiles[y * width + 2] = 'floor';
    tiles[y * width + (1 + distance)] = 'floor';
    tiles[y * width + (2 + distance)] = 'floor';
  }
  const visible = new Array<boolean>(width * height).fill(false);
  const explored = new Array<boolean>(width * height).fill(true);
  const playerPos: Point = { x: 1, y: 2 };
  const encPos: Point = { x: 1 + distance, y: 2 };
  const stairsPos: Point = { x: 2, y: 1 };
  const rooms: readonly Room[] = [
    { id: 0, x: 1, y: 1, width: 2, height: 3, center: { x: 1, y: 2 }, kind: 'spawn' },
    {
      id: 1,
      x: 1 + distance,
      y: 1,
      width: 2,
      height: 3,
      center: encPos,
      kind: 'stairs',
    },
  ];
  const raw = {
    floorIndex: 2,
    width,
    height,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    shrines: [],
    vaults,
    encounters: [
      {
        id: 'enc-leash-0',
        pos: encPos,
        tier: 'common',
        aggroRadius: 6,
        aiState: 'chasing',
        resolved: false,
      },
    ],
    visionRadius: 6,
    visible,
    explored,
  };
  return raw as unknown as DungeonFloor;
}

describe('Audit 6b89 Sim Fixes (Commit 108)', () => {
  describe('6b89 #1 [P1]: Step 10 corridor traps preserve Vault-to-sentinel chase corridors', () => {
    it('keeps direct trap-safe chase corridors intact on all 4 verified repro seeds with zero RNG drift & toggle parity', () => {
      const repros: readonly {
        readonly label: string;
        readonly width: number;
        readonly height: number;
        readonly floorIndex: number;
        readonly seed: number;
      }[] = [
        { label: '28x20 F1 s=6', width: 28, height: 20, floorIndex: 1, seed: 6 },
        { label: '44x28 F3 s=364', width: 44, height: 28, floorIndex: 3, seed: 364 },
        { label: '44x28 F4 s=167', width: 44, height: 28, floorIndex: 4, seed: 167 },
        { label: '44x28 F3 s=124', width: 44, height: 28, floorIndex: 3, seed: 124 },
      ];

      for (const tc of repros) {
        const seedVal = auditRngSeed(tc.seed, tc.floorIndex, tc.width, tc.height);
        const rngWith = createAuditRng(seedVal);
        const rngWithout = createAuditRng(seedVal);
        const cfg = makeAuditConfig(tc.width, tc.height, tc.floorIndex);
        const floor = generateDungeonFloor(rngWith, cfg);
        const withoutTraps = generateDungeonFloor(rngWithout, {
          ...cfg,
          includeTraps: false,
          includeSecretRoom: false,
        });
        const withTrapsNoSecret = generateDungeonFloor(createAuditRng(seedVal), {
          ...cfg,
          includeSecretRoom: false,
        });

        expect(rngWith.nextFloat(), `${tc.label} zero extra RNG`).toBe(
          rngWithout.nextFloat(),
        );
        const { traps: _traps, ...restWith } = withTrapsNoSecret;
        expect(restWith, `${tc.label} non-trap toggle parity`).toEqual(withoutTraps);

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${tc.label} validator: ${val.errors.join(' | ')}`).toBe(true);

        const vault = floor.vaults?.[0];
        expect(vault, `${tc.label} vault present`).toBeDefined();
        if (vault === undefined) continue;

        const maxWalk = vault.alertRadius + VAULT_ALERT_WALK_SLACK;
        const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
        expect(alerted.alertedIds.length, `${tc.label} has alerted sentinel`).toBeGreaterThan(0);

        for (const encId of alerted.alertedIds) {
          const enc = floor.encounters.find((e) => e.id === encId);
          expect(enc, `${tc.label} sentinel ${encId}`).toBeDefined();
          if (enc === undefined) continue;

          const rawDist = pathDist(floor, enc.pos, vault.pos, false, false);
          const trapSafeDist = pathDist(floor, enc.pos, vault.pos, true, false);
          const fullSafeDist = pathDist(floor, enc.pos, vault.pos, true, true);

          expect(rawDist, `${tc.label} ${encId} rawDist`).toBeGreaterThanOrEqual(0);
          expect(
            trapSafeDist,
            `${tc.label} ${encId} trapSafe=${trapSafeDist} vs maxWalk=${maxWalk} (raw=${rawDist})`,
          ).toBeGreaterThanOrEqual(0);
          expect(
            trapSafeDist,
            `${tc.label} ${encId} trapSafe=${trapSafeDist} must stay <= ${maxWalk} (raw=${rawDist})`,
          ).toBeLessThanOrEqual(maxWalk);
          expect(
            trapSafeDist - rawDist,
            `${tc.label} ${encId} trapSafe spike < 10 (raw=${rawDist}, safe=${trapSafeDist})`,
          ).toBeLessThan(10);
          expect(
            fullSafeDist,
            `${tc.label} ${encId} fullSafe=${fullSafeDist} must stay <= ${maxWalk} (raw=${rawDist})`,
          ).toBeLessThanOrEqual(maxWalk);
        }
      }

      // Verify 28x20 F1 s=6 sole sentinel actively closes distance after opening vault.
      const f6 = generateAuditFloor(28, 20, 1, 6);
      const v6 = f6.vaults?.[0];
      expect(v6).toBeDefined();
      if (v6 !== undefined) {
        const opened: DungeonFloor = {
          ...f6,
          playerPos: v6.pos,
          vaults: (f6.vaults ?? []).map((v) =>
            v.id === v6.id ? { ...v, opened: true } : v,
          ),
        };
        const alerted = alertEncountersNear(opened, v6.pos, v6.alertRadius);
        const soleId = alerted.alertedIds[0];
        expect(soleId).toBeDefined();
        if (soleId !== undefined) {
          let cur = alerted.floor;
          const initialDist = manhattan(
            cur.encounters.find((e) => e.id === soleId)?.pos ?? v6.pos,
            v6.pos,
          );
          let engaged = false;
          for (let turn = 0; turn < 5; turn += 1) {
            const step = advanceEncounters(cur);
            cur = step.floor;
            if (step.triggeredEncounterId === soleId) {
              engaged = true;
              break;
            }
          }
          const finalEnc = cur.encounters.find((e) => e.id === soleId);
          expect(finalEnc).toBeDefined();
          if (finalEnc !== undefined) {
            expect(finalEnc.aiState, '28x20 F1 s=6 sole sentinel stays chasing').toBe(
              'chasing',
            );
            expect(
              engaged || manhattan(finalEnc.pos, v6.pos) < initialDist,
              '28x20 F1 s=6 sole sentinel closes in rather than detouring away',
            ).toBe(true);
          }
        }
      }
    });

    it('drops 44x28 Vault trap-inflation across 2,000 profiled floors (F1..F5 x seeds 1..400) while keeping >= 98% trap rate', () => {
      let totalFloors = 0;
      let floorsWithTraps = 0;
      let severAllCount = 0;
      let severAnyCount = 0;
      let spike10Count = 0;
      let inflatedCount = 0;

      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        for (let seed = 1; seed <= 400; seed += 1) {
          totalFloors += 1;
          const floor = generateAuditFloor(44, 28, floorIndex, seed);
          if ((floor.traps ?? []).length > 0) {
            floorsWithTraps += 1;
          }
          for (const vault of floor.vaults ?? []) {
            const vRoom = floor.rooms.find((r) => pointInRoom(vault.pos, r));
            const inRoomSentinels =
              vRoom !== undefined
                ? floor.encounters.filter(
                    (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, vRoom),
                  ).length
                : 0;
            const maxWalk = vault.alertRadius + VAULT_ALERT_WALK_SLACK;
            const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
            if (alerted.alertedIds.length === 0) continue;

            let anyInfl = false;
            let anySpike = false;
            let anySever = false;
            let keptDirect = 0;
            for (const id of alerted.alertedIds) {
              const enc = floor.encounters.find((e) => e.id === id);
              if (enc === undefined) continue;
              const raw = pathDist(floor, enc.pos, vault.pos, false, false);
              const safe = pathDist(floor, enc.pos, vault.pos, true, false);
              if (safe < 0 || safe > raw) anyInfl = true;
              if (safe < 0 || safe >= raw + 10) anySpike = true;
              if (safe < 0 || safe > maxWalk) anySever = true;
              else keptDirect += 1;
            }
            if (anyInfl) inflatedCount += 1;
            if (anySpike) spike10Count += 1;
            if (anySever) severAnyCount += 1;
            if (inRoomSentinels === 0 && keptDirect === 0) severAllCount += 1;
          }
        }
      }

      expect(severAllCount, 'never breaks last alerted sentinel').toBe(0);
      // Baseline was 64/2000 inflated, 63/2000 severed, 59/2000 +10 spikes.
      // Drops to <= 1/2000 (sole Pass 2.5 zero-trap fallback floor F4 s=115 keeps primary sentinel enc-4-0 at raw=4, safe=4).
      expect(severAnyCount, 'severed sentinel floors on 44x28').toBeLessThanOrEqual(1);
      expect(spike10Count, '+10 step spike floors on 44x28').toBeLessThanOrEqual(1);
      expect(inflatedCount, 'inflated sentinel floors on 44x28').toBeLessThanOrEqual(1);
      expect(
        floorsWithTraps * 100,
        `trap placement rate ${floorsWithTraps}/${totalFloors} must stay >= 98%`,
      ).toBeGreaterThanOrEqual(totalFloors * 98);
    }, 20_000);
  });

  describe('6b89 #2 [P1]: 18x14 opportunistic Sanctuary eviction & non-doorway Vault interior preference', () => {
    it('drastically cuts dirty Sanctuaries on profiled 18x14 floors with zero RNG drift and full validity', () => {
      let totalSanctuaries = 0;
      let dirtySanctuaries = 0;
      const valErrors: string[] = [];

      for (let floorIndex = 2; floorIndex <= 5; floorIndex += 1) {
        for (let seed = 1; seed <= 100; seed += 1) {
          const seedVal = auditRngSeed(seed, floorIndex, 18, 14);
          const rngWith = createAuditRng(seedVal);
          const floor = generateDungeonFloor(rngWith, makeAuditConfig(18, 14, floorIndex));

          if (seed <= 25) {
            const rngWithout = createAuditRng(seedVal);
            generateDungeonFloor(
              rngWithout,
              makeAuditConfig(18, 14, floorIndex, { includeSanctuary: false }),
            );
            expect(rngWith.nextFloat(), `18x14 F${floorIndex} s=${seed} RNG parity`).toBe(
              rngWithout.nextFloat(),
            );
          }

          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            valErrors.push(`F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
          }
          for (const sanc of floor.sanctuaries ?? []) {
            totalSanctuaries += 1;
            const room = floor.rooms.find((r) => pointInRoom(sanc.pos, r));
            if (
              room !== undefined &&
              floor.encounters.some(
                (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, room),
              )
            ) {
              dirtySanctuaries += 1;
            }
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(totalSanctuaries).toBe(400);
      // Baseline was 375/400 (93.8%) dirty when allowSanctuaryEviction skipped 18x14.
      expect(
        dirtySanctuaries,
        `dirty 18x14 sanctuaries ${dirtySanctuaries}/${totalSanctuaries} must drop well below 50%`,
      ).toBeLessThan(200);
    });

    it('keeps compact 18x14 Vaults off corridor-adjacent doorway tiles whenever an interior tile preserves safeFromEnc, with 0 unguarded vaults', () => {
      const concreteCases: readonly {
        readonly label: string;
        readonly floorIndex: number;
        readonly seed: number;
        readonly targetRooms?: number;
        readonly expectNonDoorway: boolean;
      }[] = [
        // `18x14 F3 s=200` and `18x14 tr=4 F1 s=58` only have safeFromEnc (`manhattan >= 2`) on doorway
        // tiles (all free interior tiles are face-to-face `manhattan === 1`); safeFromEnc strictly outranks nonDoorway.
        { label: '18x14 F3 s=200', floorIndex: 3, seed: 200, expectNonDoorway: false },
        { label: '18x14 tr=4 F5 s=32', floorIndex: 5, seed: 32, targetRooms: 4, expectNonDoorway: true },
        { label: '18x14 tr=6 F3 s=20', floorIndex: 3, seed: 20, targetRooms: 6, expectNonDoorway: true },
        { label: '18x14 tr=7 F4 s=25', floorIndex: 4, seed: 25, targetRooms: 7, expectNonDoorway: true },
        { label: '18x14 tr=10 F2 s=13', floorIndex: 2, seed: 13, targetRooms: 10, expectNonDoorway: true },
        { label: '18x14 tr=4 F1 s=58', floorIndex: 1, seed: 58, targetRooms: 4, expectNonDoorway: false },
        { label: '18x14 tr=6 F2 s=97', floorIndex: 2, seed: 97, targetRooms: 6, expectNonDoorway: true },
        { label: '18x14 tr=7 F2 s=71', floorIndex: 2, seed: 71, targetRooms: 7, expectNonDoorway: true },
        { label: '18x14 tr=9 F2 s=78', floorIndex: 2, seed: 78, targetRooms: 9, expectNonDoorway: true },
      ];

      for (const tc of concreteCases) {
        const overrides: Partial<DungeonConfig> =
          tc.targetRooms !== undefined ? { targetRooms: tc.targetRooms } : {};
        const floor = generateAuditFloor(18, 14, tc.floorIndex, tc.seed, overrides);
        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${tc.label} validator: ${val.errors.join(' | ')}`).toBe(true);
        for (const vault of floor.vaults ?? []) {
          const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
          expect(room, `${tc.label} vault room`).toBeDefined();
          const vaultSafe = minUnresolvedEncounterDist(floor, vault.pos) >= 2;
          if (room !== undefined && hasFreeNonDoorwayInteriorTile(floor, room, vaultSafe)) {
            expect(
              isAdjacentToCorridor(floor, vault.pos),
              `${tc.label} vault@(${vault.pos.x},${vault.pos.y}) sits on doorway despite safe-preserving free interior tile`,
            ).toBe(false);
          }
          if (tc.expectNonDoorway) {
            expect(
              isAdjacentToCorridor(floor, vault.pos),
              `${tc.label} vault@(${vault.pos.x},${vault.pos.y}) must rescue off doorway`,
            ).toBe(false);
          }
          const inRoom =
            room !== undefined
              ? floor.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, room))
              : [];
          const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
          expect(
            inRoom.length > 0 || alerted.alertedIds.length > 0,
            `${tc.label} vault must stay guarded`,
          ).toBe(true);
        }
      }

      // Sweep default 18x14 (1,000 floors) + targetRooms 4..10 (1,400 floors).
      const doorwayHits: string[] = [];
      const unguardedHits: string[] = [];
      for (const tr of [undefined, 4, 5, 6, 7, 8, 9, 10] as const) {
        const maxSeed = tr === undefined ? 200 : 40;
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let seed = 1; seed <= maxSeed; seed += 1) {
            const floor = generateAuditFloor(
              18,
              14,
              floorIndex,
              seed,
              tr === undefined ? {} : { targetRooms: tr },
            );
            for (const vault of floor.vaults ?? []) {
              const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
              const vaultSafe = minUnresolvedEncounterDist(floor, vault.pos) >= 2;
              if (
                room !== undefined &&
                isAdjacentToCorridor(floor, vault.pos) &&
                hasFreeNonDoorwayInteriorTile(floor, room, vaultSafe)
              ) {
                doorwayHits.push(
                  `tr=${String(tr ?? 'def')} F${floorIndex} s=${seed} @(${vault.pos.x},${vault.pos.y})`,
                );
              }
              const inRoom =
                room !== undefined
                  ? floor.encounters.filter(
                      (e) => !e.resolved && pointInRoom(e.pos, room),
                    )
                  : [];
              const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
              if (inRoom.length === 0 && alerted.alertedIds.length === 0) {
                unguardedHits.push(`tr=${String(tr ?? 'def')} F${floorIndex} s=${seed}`);
              }
            }
          }
        }
      }
      expect(doorwayHits).toEqual([]);
      expect(unguardedHits).toEqual([]);
    }, 15_000);

    it('Red-Team [P1-4]: compact doorway rescue never silently degrades safeFromEnc (manhattan >= 2 -> manhattan === 1)', () => {
      const degradedRepros: readonly {
        readonly label: string;
        readonly floorIndex: number;
        readonly seed: number;
        readonly targetRooms?: number;
      }[] = [
        { label: '18x14 F2 s=37', floorIndex: 2, seed: 37 },
        { label: '18x14 F3 s=200', floorIndex: 3, seed: 200 },
        { label: '18x14 F4 s=16', floorIndex: 4, seed: 16 },
        { label: '18x14 tr=4 F1 s=58', floorIndex: 1, seed: 58, targetRooms: 4 },
        { label: '18x14 tr=6 F3 s=15', floorIndex: 3, seed: 15, targetRooms: 6 },
        { label: '18x14 tr=6 F4 s=10', floorIndex: 4, seed: 10, targetRooms: 6 },
        { label: '18x14 tr=7 F4 s=36', floorIndex: 4, seed: 36, targetRooms: 7 },
        { label: '18x14 tr=7 F5 s=22', floorIndex: 5, seed: 22, targetRooms: 7 },
        { label: '18x14 tr=8 F2 s=5', floorIndex: 2, seed: 5, targetRooms: 8 },
      ];

      for (const tc of degradedRepros) {
        const overrides: Partial<DungeonConfig> =
          tc.targetRooms !== undefined ? { targetRooms: tc.targetRooms } : {};
        const seedVal = auditRngSeed(tc.seed, tc.floorIndex, 18, 14);
        const rngWith = createAuditRng(seedVal);
        const rngWithout = createAuditRng(seedVal);
        const floor = generateDungeonFloor(
          rngWith,
          makeAuditConfig(18, 14, tc.floorIndex, overrides),
        );
        generateDungeonFloor(
          rngWithout,
          makeAuditConfig(18, 14, tc.floorIndex, { ...overrides, includeVault: false }),
        );
        expect(rngWith.nextFloat(), `${tc.label} zero extra RNG`).toBe(rngWithout.nextFloat());

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${tc.label} validator: ${val.errors.join(' | ')}`).toBe(true);

        const vault = floor.vaults?.[0];
        expect(vault, `${tc.label} vault present`).toBeDefined();
        if (vault === undefined) continue;
        expect(
          minUnresolvedEncounterDist(floor, vault.pos),
          `${tc.label} vault@(${vault.pos.x},${vault.pos.y}) must stay safeFromEnc (manhattan >= 2)`,
        ).toBeGreaterThanOrEqual(2);
      }

      // Full 2,400-floor compact sweep: 0 floors may place a Vault at manhattan < 2 when ANY free
      // tile in the Vault room had manhattan >= 2 from unresolved encounters.
      const degradedHits: string[] = [];
      for (const tr of [undefined, 4, 5, 6, 7, 8, 9, 10] as const) {
        const maxSeed = tr === undefined ? 200 : 40;
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let seed = 1; seed <= maxSeed; seed += 1) {
            const floor = generateAuditFloor(
              18,
              14,
              floorIndex,
              seed,
              tr === undefined ? {} : { targetRooms: tr },
            );
            for (const vault of floor.vaults ?? []) {
              const dist = minUnresolvedEncounterDist(floor, vault.pos);
              if (dist >= 2) continue;
              const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
              if (room !== undefined && hasFreeSafeTileInRoom(floor, room)) {
                degradedHits.push(
                  `tr=${String(tr ?? 'def')} F${floorIndex} s=${seed} @(${vault.pos.x},${vault.pos.y}) minEnc=${dist}`,
                );
              }
            }
          }
        }
      }
      expect(degradedHits).toEqual([]);
    }, 15_000);
  });

  describe('6b89 #6 [P2]: computeOpenedVaultLeashFloor fractional (9, 10) continuity & string id check', () => {
    it('does not elevate leash floor for fractional alertRadius in (9, 10)', () => {
      for (const alertRadius of [9, 9.0001, 9.5, 9.9999]) {
        const floor = buildLeashTestFloor(13, [
          { id: 'vault_f2_0', pos: { x: 2, y: 2 }, opened: true, alertRadius },
        ]);
        const result = advanceEncounters(floor);
        expect(
          result.floor.encounters[0]?.aiState,
          `alertRadius=${alertRadius} must keep default leash=12 and de-aggro at dist=13`,
        ).toBe('idle');
      }
    });

    it('floors expanded alertRadius >= 10 before clamping to 64 (+4 buffer)', () => {
      const f10Stay = buildLeashTestFloor(14, [
        { id: 'vault_f2_0', pos: { x: 2, y: 2 }, opened: true, alertRadius: 10.9 },
      ]);
      expect(advanceEncounters(f10Stay).floor.encounters[0]?.aiState).toBe('chasing');

      const f10Drop = buildLeashTestFloor(15, [
        { id: 'vault_f2_0', pos: { x: 2, y: 2 }, opened: true, alertRadius: 10.9 },
      ]);
      expect(advanceEncounters(f10Drop).floor.encounters[0]?.aiState).toBe('idle');

      const fClampStay = buildLeashTestFloor(68, [
        { id: 'vault_f2_0', pos: { x: 2, y: 2 }, opened: true, alertRadius: 100.7 },
      ]);
      expect(advanceEncounters(fClampStay).floor.encounters[0]?.aiState).toBe('chasing');

      const fClampDrop = buildLeashTestFloor(69, [
        { id: 'vault_f2_0', pos: { x: 2, y: 2 }, opened: true, alertRadius: 100.7 },
      ]);
      expect(advanceEncounters(fClampDrop).floor.encounters[0]?.aiState).toBe('idle');
    });

    it('ignores malformed opened vaults lacking a string id or finite alertRadius', () => {
      const malformedVaults: readonly unknown[] = [
        { pos: { x: 2, y: 2 }, opened: true, alertRadius: 20 },
        { id: 123, pos: { x: 2, y: 2 }, opened: true, alertRadius: 20 },
        { id: null, pos: { x: 2, y: 2 }, opened: true, alertRadius: 20 },
        { id: 'vault_nan', pos: { x: 2, y: 2 }, opened: true, alertRadius: Number.NaN },
        {
          id: 'vault_inf',
          pos: { x: 2, y: 2 },
          opened: true,
          alertRadius: Number.POSITIVE_INFINITY,
        },
        { id: 'vault_closed', pos: { x: 2, y: 2 }, opened: false, alertRadius: 20 },
      ];
      for (const badVault of malformedVaults) {
        const floor = buildLeashTestFloor(13, [badVault]);
        expect(
          advanceEncounters(floor).floor.encounters[0]?.aiState,
          `malformed vault ${JSON.stringify(badVault)} must be ignored`,
        ).toBe('idle');
      }
    });
  });

  describe('6b89 #8 [P2]: Secret Room crackedWallPos never breaches Boss Hall perimeter wall', () => {
    it('prevents Boss Hall perimeter wall breaches on all 5 verified 18x14 F3 repro seeds with zero RNG drift', () => {
      for (const seed of [29, 117, 126, 184, 229]) {
        const seedVal = auditRngSeed(seed, 3, 18, 14);
        const rngWith = createAuditRng(seedVal);
        const rngWithout = createAuditRng(seedVal);
        const floor = generateDungeonFloor(rngWith, makeAuditConfig(18, 14, 3));
        const withoutSecret = generateDungeonFloor(
          rngWithout,
          makeAuditConfig(18, 14, 3, { includeSecretRoom: false }),
        );
        expect(rngWith.nextFloat(), `18x14 F3 s=${seed} RNG parity`).toBe(
          rngWithout.nextFloat(),
        );
        expect(floor.traps, `18x14 F3 s=${seed} trap parity`).toEqual(
          withoutSecret.traps,
        );

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `18x14 F3 s=${seed} validator: ${val.errors.join(' | ')}`).toBe(
          true,
        );

        const bossRoom = floor.rooms.find((r) => pointInRoom(floor.stairsPos, r));
        expect(bossRoom, `18x14 F3 s=${seed} boss room`).toBeDefined();
        if (bossRoom === undefined) continue;
        for (const sr of floor.secretRooms ?? []) {
          expect(
            isCardinallyAdjacentToRoom(sr.crackedWallPos, bossRoom),
            `18x14 F3 s=${seed} secret room crackedWall@(${sr.crackedWallPos.x},${sr.crackedWallPos.y}) breaches Boss Hall`,
          ).toBe(false);
        }
      }
    });

    it('keeps 0 Boss Hall secret-room breaches across 18x14, 28x20, and 44x28 boss floors and >= 95% secret-room rate on 28x20/44x28', () => {
      const breaches: string[] = [];
      const occupiedHits: string[] = [];
      for (const [width, height, maxSeed, requireHighRate] of [
        [18, 14, 250, false],
        [28, 20, 150, true],
        [44, 28, 150, true],
      ] as const) {
        let total = 0;
        let placed = 0;
        for (const floorIndex of [3, 5] as const) {
          for (let seed = 1; seed <= maxSeed; seed += 1) {
            total += 1;
            const floor = generateAuditFloor(width, height, floorIndex, seed);
            const bossRoom = floor.rooms.find((r) => pointInRoom(floor.stairsPos, r));
            const srs = floor.secretRooms ?? [];
            if (srs.length > 0) placed += 1;
            for (const sr of srs) {
              if (bossRoom !== undefined && isCardinallyAdjacentToRoom(sr.crackedWallPos, bossRoom)) {
                breaches.push(
                  `${width}x${height} F${floorIndex} s=${seed} @(${sr.crackedWallPos.x},${sr.crackedWallPos.y})`,
                );
              }
              if (floor.rooms.length >= 2) {
                const chamberSet = new Set<number>(
                  sr.chamberTiles.map((ct) => ct.y * width + ct.x),
                );
                for (const [dx, dy] of [
                  [0, -1],
                  [1, 0],
                  [0, 1],
                  [-1, 0],
                ] as const) {
                  const mx = sr.crackedWallPos.x + dx;
                  const my = sr.crackedWallPos.y + dy;
                  if (mx < 0 || mx >= width || my < 0 || my >= height) continue;
                  const mIdx = my * width + mx;
                  const mt = floor.tiles[mIdx];
                  if (chamberSet.has(mIdx) || mt === undefined || mt === 'wall') continue;
                  const occ =
                    (mx === floor.playerPos.x && my === floor.playerPos.y) ||
                    (mx === floor.stairsPos.x && my === floor.stairsPos.y) ||
                    floor.shrines.some((s) => s.pos.x === mx && s.pos.y === my) ||
                    (floor.sanctuaries ?? []).some((s) => s.pos.x === mx && s.pos.y === my) ||
                    (floor.vaults ?? []).some((v) => v.pos.x === mx && v.pos.y === my) ||
                    (floor.altars ?? []).some((a) => a.pos.x === mx && a.pos.y === my) ||
                    (floor.eliteTrials ?? []).some((t) => t.pos.x === mx && t.pos.y === my) ||
                    (floor.traps ?? []).some((t) => t.pos.x === mx && t.pos.y === my) ||
                    floor.encounters.some((e) => !e.resolved && e.pos.x === mx && e.pos.y === my);
                  if (occ) {
                    occupiedHits.push(`${width}x${height} F${floorIndex} s=${seed} entry=(${mx},${my})`);
                  }
                }
              }
            }
          }
        }
        if (requireHighRate) {
          expect(
            placed * 100,
            `${width}x${height} secret-room rate ${placed}/${total} must stay >= 95%`,
          ).toBeGreaterThanOrEqual(total * 95);
        }
      }
      expect(breaches).toEqual([]);
      expect(occupiedHits).toEqual([]);
    }, 15_000);
  });
});
