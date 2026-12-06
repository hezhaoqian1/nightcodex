import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  applyPatrolLanternVisibility,
  createPatrolLanterns,
  generateDungeonFloor,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import { countRoomDoorways } from '../src/sim/dungeon/generator';
import type {
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  Point,
  Room,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function createCursorRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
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
  const dirs: readonly (readonly [number, number])[] = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ];
  for (const [dx, dy] of dirs) {
    const nx = p.x + dx;
    const ny = p.y + dy;
    if (nx >= r.x && nx < r.x + r.width && ny >= r.y && ny < r.y + r.height) {
      return true;
    }
  }
  return false;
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

function findSingleDoorwaySealedRooms(floor: DungeonFloor): string[] {
  const hits: string[] = [];
  const specialRooms: { readonly label: string; readonly room: Room }[] = [];
  for (const room of floor.rooms) {
    if (countRoomDoorways(floor.tiles, floor.width, floor.height, room) !== 1) {
      continue;
    }
    const labels: string[] = [];
    if (room.kind === 'stairs') labels.push('stairs');
    if (room.kind === 'shrine' || floor.shrines.some((s) => pointInRoom(s.pos, room))) {
      labels.push('shrine');
    }
    if ((floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, room))) {
      labels.push('sanctuary');
    }
    if (room.kind === 'altar' || (floor.altars ?? []).some((a) => pointInRoom(a.pos, room))) {
      labels.push('altar');
    }
    if (room.kind === 'elite' || (floor.eliteTrials ?? []).some((t) => pointInRoom(t.pos, room))) {
      labels.push('elite');
    }
    if (labels.length > 0) {
      specialRooms.push({ label: labels.join('+'), room });
    }
  }

  for (const { label, room } of specialRooms) {
    for (const enc of floor.encounters) {
      if (enc.resolved || enc.tier === 'boss') continue;
      const tile = floor.tiles[enc.pos.y * floor.width + enc.pos.x];
      if (
        tile === 'corridor' &&
        !pointInRoom(enc.pos, room) &&
        isOrthogonallyAdjacentToRoom(enc.pos, room)
      ) {
        hits.push(
          `${label}#${room.id} plugged by ${enc.id}@(${enc.pos.x},${enc.pos.y})`,
        );
      }
    }
  }
  return hits;
}

function classifyBossHallPillarArchetype(floor: DungeonFloor): string {
  const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
  if (bossRoom === undefined) return 'none';
  const relPillars: string[] = [];
  for (let y = bossRoom.y + 1; y < bossRoom.y + bossRoom.height - 1; y += 1) {
    for (let x = bossRoom.x + 1; x < bossRoom.x + bossRoom.width - 1; x += 1) {
      if (floor.tiles[y * floor.width + x] === 'wall') {
        const dx = x - bossRoom.x;
        const dy = y - bossRoom.y;
        const symDx = Math.min(dx, bossRoom.width - 1 - dx);
        const symDy = Math.min(dy, bossRoom.height - 1 - dy);
        relPillars.push(`${symDx},${symDy}`);
      }
    }
  }
  relPillars.sort();
  return `n=${relPillars.length}:[${relPillars.join('|')}]`;
}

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
  for (let dir = 0; dir < 4; dir += 1) {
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

  for (let i = 0; i < neighbors.length - 1; i += 1) {
    const startIdx = neighbors[i];
    if (startIdx === undefined) continue;
    dist.fill(-1);
    let head = 0;
    let tail = 0;
    dist[startIdx] = 0;
    queue[tail++] = startIdx;

    while (head < tail) {
      const cur = queue[head++];
      if (cur === undefined) break;
      const curDist = dist[cur] ?? -1;
      const cx = cur % width;
      const cy = Math.trunc(cur / width);
      for (let dir = 0; dir < 4; dir += 1) {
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

    for (let j = i + 1; j < neighbors.length; j += 1) {
      const neighborIdx = neighbors[j];
      if (neighborIdx === undefined) continue;
      const targetDist = dist[neighborIdx] ?? -1;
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

interface TrapFairnessCounts {
  readonly shrineDoorwayTrapHits: number;
  readonly vaultDoorwayTraps: number;
  readonly eliteDoorwayTraps: number;
  readonly protectedDoorwayTraps: number;
  readonly sideLaneGrazerHits: number;
}

function auditFloorTrapFairness(floor: DungeonFloor): TrapFairnessCounts {
  let shrineDoorwayTrapHits = 0;
  let vaultDoorwayTraps = 0;
  let eliteDoorwayTraps = 0;
  let protectedDoorwayTraps = 0;
  let sideLaneGrazerHits = 0;

  const shrineRooms = floor.rooms.filter(
    (r) => r.kind === 'shrine' || floor.shrines.some((s) => pointInRoom(s.pos, r)),
  );
  const vaultRooms = floor.rooms.filter(
    (r) => r.kind === 'vault' || (floor.vaults ?? []).some((v) => pointInRoom(v.pos, r)),
  );
  const eliteRooms = floor.rooms.filter(
    (r) => r.kind === 'elite' || (floor.eliteTrials ?? []).some((t) => pointInRoom(t.pos, r)),
  );
  const hardProtectedRooms = floor.rooms.filter((r) => {
    const hasShrine = r.kind === 'shrine' || floor.shrines.some((s) => pointInRoom(s.pos, r));
    const hasVault = r.kind === 'vault' || (floor.vaults ?? []).some((v) => pointInRoom(v.pos, r));
    const hasSanctuary = (floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r));
    const hasElite = r.kind === 'elite' || (floor.eliteTrials ?? []).some((t) => pointInRoom(t.pos, r));
    const hasAltar = r.kind === 'altar' || (floor.altars ?? []).some((a) => pointInRoom(a.pos, r));
    const isAltarOnly =
      r.kind !== 'spawn' &&
      r.kind !== 'stairs' &&
      !hasShrine &&
      !hasVault &&
      !hasSanctuary &&
      !hasElite &&
      hasAltar;
    if (isAltarOnly && countRoomDoorways(floor.tiles, floor.width, floor.height, r) >= 2) {
      return false;
    }
    return (
      r.kind === 'spawn' ||
      r.kind === 'stairs' ||
      hasShrine ||
      hasVault ||
      hasSanctuary ||
      hasElite ||
      hasAltar
    );
  });

  for (const trap of floor.traps ?? []) {
    if (shrineRooms.some((r) => isOrthogonallyAdjacentToRoom(trap.pos, r))) {
      shrineDoorwayTrapHits += 1;
    }
    if (vaultRooms.some((r) => isOrthogonallyAdjacentToRoom(trap.pos, r))) {
      vaultDoorwayTraps += 1;
    }
    if (eliteRooms.some((r) => isOrthogonallyAdjacentToRoom(trap.pos, r))) {
      eliteDoorwayTraps += 1;
    }
    if (hardProtectedRooms.some((r) => isOrthogonallyAdjacentToRoom(trap.pos, r))) {
      protectedDoorwayTraps += 1;
    }
    const span = computeIndependentTrapDetourSpan(floor, trap.pos);
    if (span.maxDist < 4 || (span.maxDist <= 4 && span.minDist <= 2)) {
      sideLaneGrazerHits += 1;
    }
  }

  return {
    shrineDoorwayTrapHits,
    vaultDoorwayTraps,
    eliteDoorwayTraps,
    protectedDoorwayTraps,
    sideLaneGrazerHits,
  };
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
      details.push(`${v.id}@(${v.pos.x},${v.pos.y}) room#${vRoom?.id ?? -1}`);
    }
  }
  return { guarded: details.length === 0, unguardedDetails: details };
}

describe('Audit 0358735e Simulation Fixes (#3, #4, #5)', () => {
  describe('Finding #3 [P1]: Step 6 chokepoints & Steps 8/9.5/9.6 never seal sole doorways', () => {
    it('keeps all verified single-doorway Sanctuary, Elite Trial, Shrine & Stairs repros unsealed with zero RNG drift and intact tile parity', () => {
      const repros: readonly {
        readonly label: string;
        readonly floorIndex: number;
        readonly seed: number;
      }[] = [
        { label: '4F s=36712 (Sanctuary)', floorIndex: 4, seed: 36712 },
        { label: '3F s=485620 (Sanctuary)', floorIndex: 3, seed: 485620 },
        { label: '4F s=120459 (Elite Trial)', floorIndex: 4, seed: 120459 },
        { label: '2F s=139436 (Elite Trial)', floorIndex: 2, seed: 139436 },
        { label: '3F s=84038 (Elite Trial)', floorIndex: 3, seed: 84038 },
        { label: '4F s=12496 (Shrine)', floorIndex: 4, seed: 12496 },
        { label: '1F s=33394 (Shrine)', floorIndex: 1, seed: 33394 },
        { label: '4F s=22586 (Stairs)', floorIndex: 4, seed: 22586 },
      ];

      for (const tc of repros) {
        const rngAll = createCursorRng(tc.seed);
        const floorAll = generateDungeonFloor(rngAll, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
        });
        const rngBase = createCursorRng(tc.seed);
        const floorBase = generateDungeonFloor(rngBase, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          useFloorProfile: true,
        });
        const rngNoSecret = createCursorRng(tc.seed);
        const floorNoSecret = generateDungeonFloor(rngNoSecret, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
          includeSecretRoom: false,
        });

        expect(
          rngAll.nextInt(0, 1_000_000),
          `${tc.label} zero RNG drift`,
        ).toBe(rngBase.nextInt(0, 1_000_000));
        expect(
          floorNoSecret.tiles,
          `${tc.label} tile parity across Steps 8/9/9.5/9.6/10`,
        ).toEqual(floorBase.tiles);

        const val = validateDungeonFloor(floorAll, { requireBossHall: true });
        expect(val.ok, `${tc.label}: ${val.errors.join(' | ')}`).toBe(true);

        const sealed = findSingleDoorwaySealedRooms(floorAll);
        expect(sealed, `${tc.label} sealed sole doorways`).toEqual([]);
      }
    });

    it('keeps 0 single-doorway Sanctuary, Elite Trial, Altar, Shrine & Stairs rooms sealed across 500 profiled 44x28 floors (F1..F5 x seeds 1..100)', () => {
      const violations: string[] = [];
      const valErrors: string[] = [];

      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        for (let seed = 1; seed <= 100; seed += 1) {
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width: 44,
            height: 28,
            floorIndex,
            ...ALL_SIX_FLAGS,
          });
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            valErrors.push(`F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
          }
          const sealed = findSingleDoorwaySealedRooms(floor);
          for (const hit of sealed) {
            violations.push(`F${floorIndex} s=${seed}: ${hit}`);
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(
        violations,
        `Found ${violations.length} sealed sole-doorway violations (first 10): ${violations.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });

    it('keeps compact 24x18 F2 s=70, F2 s=167, F3 s=293 and a 5x300 sweep free of sealed sole-doorway special rooms and Boss Hall wilds', () => {
      const compactRepros: readonly { readonly floorIndex: number; readonly seed: number }[] = [
        { floorIndex: 2, seed: 70 },
        { floorIndex: 2, seed: 167 },
        { floorIndex: 3, seed: 293 },
      ];
      for (const tc of compactRepros) {
        const floor = generateDungeonFloor(createCursorRng(tc.seed), {
          width: 24,
          height: 18,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
        });
        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `24x18 F${tc.floorIndex} s=${tc.seed}: ${val.errors.join(' | ')}`).toBe(true);
        const sealed = findSingleDoorwaySealedRooms(floor);
        expect(
          sealed,
          `24x18 F${tc.floorIndex} s=${tc.seed} sealed sole doorways`,
        ).toEqual([]);
      }

      const sweepViolations: string[] = [];
      const step6BossWildViolations: string[] = [];
      const valErrors: string[] = [];
      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        for (let seed = 1; seed <= 300; seed += 1) {
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width: 24,
            height: 18,
            floorIndex,
            ...ALL_SIX_FLAGS,
          });
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            valErrors.push(`24x18 F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
          }
          const sealed = findSingleDoorwaySealedRooms(floor);
          for (const hit of sealed) {
            sweepViolations.push(`24x18 F${floorIndex} s=${seed}: ${hit}`);
          }
          if (floor.isBossFloor) {
            // Verify Step 6 extraCandidates puts allowBossHall OUTSIDE forbidSingleDoorway
            // (zero wild encounters placed inside Boss Hall by Step 6 on compact 24x18).
            const baseFloor = generateDungeonFloor(createCursorRng(seed), {
              width: 24,
              height: 18,
              floorIndex,
              useFloorProfile: true,
            });
            const bossRoom = baseFloor.rooms.find((r) => r.kind === 'stairs');
            if (bossRoom !== undefined) {
              const wilds = baseFloor.encounters.filter(
                (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, bossRoom),
              );
              if (wilds.length > 0) {
                step6BossWildViolations.push(
                  `24x18 F${floorIndex} s=${seed}: ${wilds.map((w) => w.id).join(',')}`,
                );
              }
            }
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(step6BossWildViolations).toEqual([]);
      expect(
        sweepViolations,
        `Found ${sweepViolations.length} sealed sole-doorway violations on 24x18 (first 10): ${sweepViolations.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });
  });

  describe('Finding #4 [P2]: 3F Patrol Lantern Boss Turn-0 concealment & 3F Boss Hall pillar variety', () => {
    it('keeps 3F Patrol Lanterns out of Boss Hall endpoints and drastically reduces Turn-0 Boss visibility leaks across 200 seeds', () => {
      let bossEndpointHits = 0;
      let bossTurn0Leaks = 0;
      let totalSeeds = 0;

      for (let seed = 1; seed <= 200; seed += 1) {
        totalSeeds += 1;
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
        const bossEnc = floor.encounters.find((e) => e.tier === 'boss');
        expect(bossRoom).toBeDefined();
        expect(bossEnc).toBeDefined();
        if (bossRoom === undefined || bossEnc === undefined) continue;

        const lanterns = createPatrolLanterns(floor);
        expect(lanterns.length, `F3 s=${seed} lantern count`).toBeGreaterThanOrEqual(1);

        const nonSpawnNonBossRooms = floor.rooms.filter(
          (r) => r.kind !== 'spawn' && r.kind !== 'stairs',
        );
        if (nonSpawnNonBossRooms.length >= 2) {
          for (const lantern of lanterns) {
            const ep0 = lantern.route[0];
            const ep1 = lantern.route[Math.floor(lantern.route.length / 2)];
            if (
              (ep0 !== undefined && pointInRoom(ep0, bossRoom)) ||
              (ep1 !== undefined && pointInRoom(ep1, bossRoom))
            ) {
              bossEndpointHits += 1;
              break;
            }
          }
        }

        const lit = applyPatrolLanternVisibility(floor, lanterns);
        const bossIdx = bossEnc.pos.y * floor.width + bossEnc.pos.x;
        if (lit.visible[bossIdx] === true) {
          bossTurn0Leaks += 1;
        }
      }

      expect(totalSeeds).toBe(200);
      expect(bossEndpointHits).toBe(0);
      expect(bossTurn0Leaks / totalSeeds).toBeLessThan(0.05);
    });

    it('produces >= 2 distinct valid symmetric pillar archetypes across 3F ceremonial_axis Boss Halls (200 seeds)', () => {
      const archetypes = new Map<string, number>();
      const valErrors: string[] = [];

      for (let seed = 1; seed <= 200; seed += 1) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        const val = validateDungeonFloor(floor, { requireBossHall: true });
        if (!val.ok) {
          valErrors.push(`F3 s=${seed}: ${val.errors.join(' | ')}`);
        }
        const arch = classifyBossHallPillarArchetype(floor);
        archetypes.set(arch, (archetypes.get(arch) ?? 0) + 1);
      }

      expect(valErrors).toEqual([]);
      expect(
        archetypes.size,
        `3F Boss Hall pillar archetypes: ${JSON.stringify(Object.fromEntries(archetypes))}`,
      ).toBeGreaterThanOrEqual(2);
    });
  });

  describe('Finding #5 / 4dac1e09 R1 #1: Step 10 strict trap fairness invariants (0 protected doorways, 0 side-lane grazers, >= 98% placement)', () => {
    it('enforces 0 shrine/vault/elite/protected doorway traps and 0 side-lane grazers on all verified R1 trap repro seeds with zero RNG drift', () => {
      const repros: readonly {
        readonly label: string;
        readonly width: number;
        readonly height: number;
        readonly floorIndex: number;
        readonly seed: number;
      }[] = [
        { label: '44x28 F1 s=31376', width: 44, height: 28, floorIndex: 1, seed: 31376 },
        { label: '44x28 F1 s=143375', width: 44, height: 28, floorIndex: 1, seed: 143375 },
        { label: '44x28 F1 s=152456', width: 44, height: 28, floorIndex: 1, seed: 152456 },
        { label: '44x28 F3 s=617', width: 44, height: 28, floorIndex: 3, seed: 617 },
        { label: '28x20 F1 s=114', width: 28, height: 20, floorIndex: 1, seed: 114 },
        { label: '28x20 F1 s=172', width: 28, height: 20, floorIndex: 1, seed: 172 },
        { label: '28x20 F2 s=93', width: 28, height: 20, floorIndex: 2, seed: 93 },
      ];

      for (const tc of repros) {
        const rngWith = createCursorRng(tc.seed);
        const floorWith = generateDungeonFloor(rngWith, {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
        });
        const rngWithout = createCursorRng(tc.seed);
        const floorWithout = generateDungeonFloor(rngWithout, {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
          includeTraps: false,
        });

        expect(rngWith.nextInt(0, 1_000_000), `${tc.label} zero RNG drift`).toBe(
          rngWithout.nextInt(0, 1_000_000),
        );
        const val = validateDungeonFloor(floorWith, { requireBossHall: true });
        expect(val.ok, `${tc.label}: ${val.errors.join(' | ')}`).toBe(true);
        expect(floorWithout.traps).toBeUndefined();

        const fairness = auditFloorTrapFairness(floorWith);
        expect(fairness, `${tc.label} strict trap fairness`).toEqual({
          shrineDoorwayTrapHits: 0,
          vaultDoorwayTraps: 0,
          eliteDoorwayTraps: 0,
          protectedDoorwayTraps: 0,
          sideLaneGrazerHits: 0,
        });
      }
    });

    it('keeps 0 doorway/side-lane trap violations across 44x28 (5x200) and 28x20 (5x200) sweeps with >= 98% trap placement on 44x28', () => {
      let stdTotal = 0;
      let stdWithTraps = 0;
      let shrineDoorwayTrapHits = 0;
      let vaultDoorwayTraps = 0;
      let eliteDoorwayTraps = 0;
      let protectedDoorwayTraps = 0;
      let sideLaneGrazerHits = 0;
      const valErrors: string[] = [];

      for (const [width, height] of [
        [44, 28],
        [28, 20],
      ] as const) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let seed = 1; seed <= 200; seed += 1) {
            const floor = generateDungeonFloor(createCursorRng(seed), {
              width,
              height,
              floorIndex,
              ...ALL_SIX_FLAGS,
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              valErrors.push(`${width}x${height} F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
            }
            if (width === 44 && height === 28) {
              stdTotal += 1;
              if ((floor.traps?.length ?? 0) >= 1) {
                stdWithTraps += 1;
              }
            }
            const fairness = auditFloorTrapFairness(floor);
            shrineDoorwayTrapHits += fairness.shrineDoorwayTrapHits;
            vaultDoorwayTraps += fairness.vaultDoorwayTraps;
            eliteDoorwayTraps += fairness.eliteDoorwayTraps;
            protectedDoorwayTraps += fairness.protectedDoorwayTraps;
            sideLaneGrazerHits += fairness.sideLaneGrazerHits;
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect({
        shrineDoorwayTrapHits,
        vaultDoorwayTraps,
        eliteDoorwayTraps,
        protectedDoorwayTraps,
        sideLaneGrazerHits,
      }).toEqual({
        shrineDoorwayTrapHits: 0,
        vaultDoorwayTraps: 0,
        eliteDoorwayTraps: 0,
        protectedDoorwayTraps: 0,
        sideLaneGrazerHits: 0,
      });
      expect(stdTotal).toBe(1000);
      expect(stdWithTraps * 100).toBeGreaterThanOrEqual(stdTotal * 98);
    });
  });

  describe('4dac1e09 Part B #2 [P1]: Step 9 guards Vault even after Step 8 Sanctuary eviction on 28x20 F5 s=95', () => {
    it('guards every Vault on 28x20 F5 s=95 under both sanctuary+vault and all-6-flags with zero RNG drift, zero tile mutation, and zero Boss Hall wilds', () => {
      const variants: readonly { readonly label: string; readonly config: DungeonConfig }[] = [
        {
          label: '28x20 F5 s=95 sanctuary+vault',
          config: {
            width: 28,
            height: 20,
            floorIndex: 5,
            useFloorProfile: true,
            includeSanctuary: true,
            includeVault: true,
          },
        },
        {
          label: '28x20 F5 s=95 all-6-flags',
          config: {
            width: 28,
            height: 20,
            floorIndex: 5,
            ...ALL_SIX_FLAGS,
          },
        },
      ];

      for (const tc of variants) {
        const rngTest = createCursorRng(95);
        const floor = generateDungeonFloor(rngTest, tc.config);
        const rngBase = createCursorRng(95);
        const floorBase = generateDungeonFloor(rngBase, {
          width: 28,
          height: 20,
          floorIndex: 5,
          useFloorProfile: true,
        });
        const rngNoSecret = createCursorRng(95);
        const floorNoSecret = generateDungeonFloor(rngNoSecret, {
          ...tc.config,
          includeSecretRoom: false,
        });

        expect(rngTest.nextInt(0, 1_000_000), `${tc.label} zero RNG drift`).toBe(
          rngBase.nextInt(0, 1_000_000),
        );
        expect(floorNoSecret.tiles, `${tc.label} zero tile mutation`).toEqual(floorBase.tiles);

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${tc.label}: ${val.errors.join(' | ')}`).toBe(true);
        expect(floor.vaults?.length ?? 0, `${tc.label} vault exists`).toBeGreaterThanOrEqual(1);

        const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
        if (bossRoom !== undefined) {
          const bossWilds = floor.encounters.filter(
            (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, bossRoom),
          );
          expect(bossWilds, `${tc.label} zero Boss Hall wilds`).toEqual([]);
        }

        const guardAudit = isVaultGuarded(floor);
        expect(
          guardAudit.unguardedDetails,
          `${tc.label} unguarded vault(s)`,
        ).toEqual([]);
      }
    });

    it('keeps 0/2500 unguarded vaults and 0 Boss Hall wilds across 28x20 5x500 sweeps for both sanctuary+vault and all-6-flags', () => {
      const unguardedHits: string[] = [];
      const bossWildHits: string[] = [];
      const valErrors: string[] = [];

      const configs: readonly { readonly tag: string; readonly flags: DungeonConfig }[] = [
        {
          tag: 'sanc+vault',
          flags: { useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          tag: 'all6',
          flags: ALL_SIX_FLAGS,
        },
      ];

      for (const variant of configs) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let seed = 1; seed <= 500; seed += 1) {
            const floor = generateDungeonFloor(createCursorRng(seed), {
              width: 28,
              height: 20,
              floorIndex,
              ...variant.flags,
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              valErrors.push(`${variant.tag} F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
            }
            const guardAudit = isVaultGuarded(floor);
            if (!guardAudit.guarded) {
              unguardedHits.push(
                `${variant.tag} F${floorIndex} s=${seed}: ${guardAudit.unguardedDetails.join(',')}`,
              );
            }
            if (floor.isBossFloor) {
              const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
              if (bossRoom !== undefined) {
                const wilds = floor.encounters.filter(
                  (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, bossRoom),
                );
                if (wilds.length > 0) {
                  bossWildHits.push(
                    `${variant.tag} F${floorIndex} s=${seed}: ${wilds.map((w) => w.id).join(',')}`,
                  );
                }
              }
            }
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(bossWildHits).toEqual([]);
      expect(
        unguardedHits,
        `Found ${unguardedHits.length} unguarded vaults on 28x20 (first 10): ${unguardedHits.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });
  });
});
