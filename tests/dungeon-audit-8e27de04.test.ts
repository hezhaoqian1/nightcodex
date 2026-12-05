import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  buildCorrodeTideMask,
  generateDungeonFloor,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import { countRoomDoorways } from '../src/sim/dungeon/generator';
import type {
  DungeonConfig,
  DungeonFloor,
  Point,
  Room,
} from '../src/sim/dungeon/types';
import { createRngCursor, createRngState, nextUint32 } from '../src/sim/rng';
import type { DungeonRng } from '../src/sim/dungeon/types';

function createDirectNextUint32Rng(seed: number): DungeonRng {
  let state = createRngState(seed);
  const draw = (): number => {
    const step = nextUint32(state);
    state = step.state;
    return step.value;
  };
  return {
    nextFloat(): number {
      return draw() / 0x1_0000_0000;
    },
    nextInt(min: number, maxInclusive: number): number {
      if (maxInclusive <= min) return min;
      return min + (draw() % (maxInclusive - min + 1));
    },
  };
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

const CARDINAL_DIRS: readonly Point[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function pointInRoom(p: Point, r: Room): boolean {
  return p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
}

function isCardinallyAdjacentToRoom(p: Point, r: Room): boolean {
  if (pointInRoom(p, r)) {
    return false;
  }
  for (const d of CARDINAL_DIRS) {
    const nx = p.x + d.x;
    const ny = p.y + d.y;
    if (nx >= r.x && nx < r.x + r.width && ny >= r.y && ny < r.y + r.height) {
      return true;
    }
  }
  return false;
}

function isTurn0Ambush(floor: DungeonFloor, pos: Point, aggroRadius: number): boolean {
  const idx = pos.y * floor.width + pos.x;
  return floor.visible[idx] === true && manhattan(pos, floor.playerPos) <= aggroRadius;
}

/**
 * BFS walk distance from `origin` up to `maxDist`, matching Step 9 Vault alert reachability.
 */
function computeBfsWalkDist(
  floor: DungeonFloor,
  origin: Point,
  maxDist: number,
): Int32Array {
  const { width, height, tiles } = floor;
  const dist = new Int32Array(width * height);
  dist.fill(-1);
  const startIdx = origin.y * width + origin.x;
  if (tiles[startIdx] === undefined || tiles[startIdx] === 'wall') {
    return dist;
  }
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  dist[startIdx] = 0;
  queue[tail++] = startIdx;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) break;
    const d = dist[cur] ?? 0;
    if (d >= maxDist) continue;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);
    for (const dir of CARDINAL_DIRS) {
      const nx = cx + dir.x;
      const ny = cy + dir.y;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1) continue;
      const nt = tiles[nIdx];
      if (nt === undefined || nt === 'wall') continue;
      dist[nIdx] = d + 1;
      queue[tail++] = nIdx;
    }
  }
  return dist;
}

/**
 * Checks whether a single masked tile set (`blocked`) keeps all unblocked walkable tiles
 * reachable from `start` (or at least all unblocked walkable tiles in the same component as `start`).
 */
function checkDryConnectivity(
  floor: DungeonFloor,
  floodedMask: readonly boolean[],
  includeActiveTrapsBlocked: boolean,
  excludeEliteRooms: boolean,
): boolean {
  const { width, height, tiles } = floor;
  const total = width * height;
  const blocked = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    if (tiles[i] === 'wall' || tiles[i] === undefined || floodedMask[i] === true) {
      blocked[i] = 1;
    }
  }
  if (includeActiveTrapsBlocked) {
    for (const trap of floor.traps ?? []) {
      if (!trap.triggered && !trap.disarmed) {
        blocked[trap.pos.y * width + trap.pos.x] = 1;
      }
    }
  }
  if (excludeEliteRooms) {
    for (const room of floor.rooms) {
      if (room.kind !== 'elite') continue;
      for (let y = room.y; y < room.y + room.height; y++) {
        for (let x = room.x; x < room.x + room.width; x++) {
          blocked[y * width + x] = 1;
        }
      }
    }
  }

  // Also exclude unrevealed secret chamber interior tiles from main-component check.
  const hiddenSecretTiles = new Set<number>();
  for (const sr of floor.secretRooms ?? []) {
    if (!sr.revealed) {
      hiddenSecretTiles.add(sr.pos.y * width + sr.pos.x);
      for (const ct of sr.chamberTiles) {
        hiddenSecretTiles.add(ct.y * width + ct.x);
      }
    }
  }

  const startIdx = floor.playerPos.y * width + floor.playerPos.x;
  if (blocked[startIdx] === 1) return false;

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) break;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);
    for (const d of CARDINAL_DIRS) {
      const nx = cx + d.x;
      const ny = cy + d.y;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1 || blocked[nIdx] === 1) continue;
      visited[nIdx] = 1;
      queue[tail++] = nIdx;
    }
  }

  for (let i = 0; i < total; i++) {
    if (blocked[i] === 0 && !hiddenSecretTiles.has(i) && visited[i] !== 1) {
      return false;
    }
  }
  return true;
}

/**
 * Independent trap detour span in G \ activeTraps.
 */
function computeTrapDetourSpan(
  floor: DungeonFloor,
  trapPos: Point,
): { readonly maxDist: number; readonly minDist: number } {
  const { width, height, tiles } = floor;
  const total = width * height;
  const blocked = new Uint8Array(total);
  for (const t of floor.traps ?? []) {
    if (!t.triggered && !t.disarmed) {
      blocked[t.pos.y * width + t.pos.x] = 1;
    }
  }
  blocked[trapPos.y * width + trapPos.x] = 1;

  const neighbors: number[] = [];
  for (const d of CARDINAL_DIRS) {
    const nx = trapPos.x + d.x;
    const ny = trapPos.y + d.y;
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

  let maxDist = 0;
  let minDist = Number.MAX_SAFE_INTEGER;
  const dist = new Int32Array(total);
  const queue = new Int32Array(total);

  for (let i = 0; i < neighbors.length - 1; i++) {
    const src = neighbors[i];
    if (src === undefined) continue;
    dist.fill(-1);
    let head = 0;
    let tail = 0;
    dist[src] = 0;
    queue[tail++] = src;

    while (head < tail) {
      const cur = queue[head++];
      if (cur === undefined) break;
      const cd = dist[cur] ?? 0;
      const cx = cur % width;
      const cy = Math.trunc(cur / width);
      for (const d of CARDINAL_DIRS) {
        const nx = cx + d.x;
        const ny = cy + d.y;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (dist[nIdx] !== -1 || blocked[nIdx] === 1) continue;
        const nt = tiles[nIdx];
        if (nt === undefined || nt === 'wall') continue;
        dist[nIdx] = cd + 1;
        queue[tail++] = nIdx;
      }
    }

    for (let j = i + 1; j < neighbors.length; j++) {
      const target = neighbors[j];
      if (target === undefined) continue;
      const d = dist[target] ?? -1;
      if (d < 0) return { maxDist: -1, minDist: -1 };
      if (d > maxDist) maxDist = d;
      if (d < minDist) minDist = d;
    }
  }

  return { maxDist, minDist };
}

describe('Audit 8e27de04 In-Domain Sim Defects (#1, #6A/#6B) + Compact Boss Vault Guard + @mon-core R53', () => {
  describe('Defect #1 [P1]: Step 8 Rest Sanctuary resident wild encounter eviction', () => {
    it('evicts resident wild encounters from Sanctuary rooms on concrete seeds 95803, 127479, 135499 with zero RNG drift and full safety invariants', () => {
      const repros: readonly { readonly seed: number; readonly floorIndex: number }[] = [
        { seed: 95803, floorIndex: 2 },
        { seed: 127479, floorIndex: 2 },
        { seed: 135499, floorIndex: 3 },
      ];

      for (const { seed, floorIndex } of repros) {
        const rngWith = createRngCursor(createRngState(seed));
        const rngWithout = createRngCursor(createRngState(seed));

        const floor = generateDungeonFloor(rngWith, {
          ...ALL_SIX_FLAGS,
          width: 44,
          height: 28,
          floorIndex,
        });
        const floorNoSanc = generateDungeonFloor(rngWithout, {
          ...ALL_SIX_FLAGS,
          width: 44,
          height: 28,
          floorIndex,
          includeSanctuary: false,
        });

        // Zero extra RNG calls
        expect(rngWith.nextUint32(), `seed=${seed} F${floorIndex} RNG drift`).toBe(
          rngWithout.nextUint32(),
        );
        expect(floorNoSanc.sanctuaries).toBeUndefined();

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `seed=${seed} F${floorIndex}: ${val.errors.join('; ')}`).toBe(true);
        expect(floor.sanctuaries?.length, `seed=${seed} F${floorIndex} sanctuary count`).toBe(1);

        const sanc = floor.sanctuaries?.[0];
        expect(sanc).toBeDefined();
        if (sanc !== undefined) {
          const sancRoom = floor.rooms.find((r) => pointInRoom(sanc.pos, r));
          expect(sancRoom, `seed=${seed} F${floorIndex} sanctuary room`).toBeDefined();
          if (sancRoom !== undefined) {
            const residents = floor.encounters.filter(
              (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, sancRoom),
            );
            expect(
              residents.length,
              `seed=${seed} F${floorIndex}: sanctuary room #${sancRoom.id} still has resident(s) ${residents.map((e) => e.id).join(',')}`,
            ).toBe(0);
          }

          for (const enc of floor.encounters) {
            if (enc.resolved) continue;
            expect(
              manhattan(enc.pos, sanc.pos),
              `seed=${seed} F${floorIndex} ${enc.id} dist to sanctuary`,
            ).toBeGreaterThanOrEqual(3);
            expect(
              isTurn0Ambush(floor, enc.pos, enc.aggroRadius),
              `seed=${seed} F${floorIndex} ${enc.id} Turn-0 ambush`,
            ).toBe(false);
          }
        }
      }
    });

    it('keeps 0 sanctuaries sharing a room with unresolved wild encounters across 44x28, 28x20, 24x18 (F1..5 x seeds 1..40) with zero RNG drift and intact invariants (both isolated Step 8 and full 6-flag composition)', () => {
      const dims: readonly (readonly [number, number])[] = [
        [44, 28],
        [28, 20],
        [24, 18],
      ];

      const roomSharingViolations: string[] = [];
      const spacingViolations: string[] = [];
      const safetyViolations: string[] = [];
      const validationViolations: string[] = [];
      const rngViolations: string[] = [];
      let checkedFloors = 0;

      const collectProtectedRoomsWithDoorways = (floor: DungeonFloor) => {
        const sanctuaries = floor.sanctuaries ?? [];
        return floor.rooms
          .filter(
            (r) =>
              r.kind === 'spawn' ||
              r.kind === 'stairs' ||
              r.kind === 'shrine' ||
              r.kind === 'vault' ||
              r.kind === 'altar' ||
              r.kind === 'elite' ||
              floor.shrines.some((s) => pointInRoom(s.pos, r)) ||
              sanctuaries.some((s) => pointInRoom(s.pos, r)) ||
              (floor.vaults ?? []).some((v) => pointInRoom(v.pos, r)) ||
              (floor.altars ?? []).some((a) => pointInRoom(a.pos, r)) ||
              (floor.eliteTrials ?? []).some((t) => pointInRoom(t.pos, r)),
          )
          .map((r) => ({
            room: r,
            doorways: countRoomDoorways(floor.tiles, floor.width, floor.height, r),
          }));
      };

      for (const [width, height] of dims) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
          for (let seed = 1; seed <= 40; seed++) {
            checkedFloors++;
            const tag = `${width}x${height} F${floorIndex} seed=${seed}`;

            // A. Isolated Step 8 Sanctuary vs base (includeVault: false) so every moved
            //    encounter is guaranteed to be a Step 8 Sanctuary eviction (not Step 9 Vault).
            const rngBase = createRngCursor(createRngState(seed));
            const rngSancOnly = createRngCursor(createRngState(seed));
            const floorBase = generateDungeonFloor(rngBase, {
              useFloorProfile: true,
              width,
              height,
              floorIndex,
              includeSanctuary: false,
              includeVault: false,
            });
            const floorSancOnly = generateDungeonFloor(rngSancOnly, {
              useFloorProfile: true,
              width,
              height,
              floorIndex,
              includeSanctuary: true,
              includeVault: false,
            });
            if (rngBase.nextUint32() !== rngSancOnly.nextUint32()) {
              rngViolations.push(`${tag} (isolated Step 8)`);
            }
            const valSancOnly = validateDungeonFloor(floorSancOnly, { requireBossHall: true });
            if (!valSancOnly.ok) {
              validationViolations.push(
                `${tag} (isolated Step 8): ${valSancOnly.errors.join(' | ')}`,
              );
            }

            const basePosById = new Map<string, Point>();
            for (const e of floorBase.encounters) {
              basePosById.set(e.id, e.pos);
            }
            const sancOnlyMovedPosById = new Map<string, Point>();
            const protectedSancOnly = collectProtectedRoomsWithDoorways(floorSancOnly);
            for (const sanc of floorSancOnly.sanctuaries ?? []) {
              const sancRoom = floorSancOnly.rooms.find((r) => pointInRoom(sanc.pos, r));
              if (sancRoom !== undefined) {
                const residents = floorSancOnly.encounters.filter(
                  (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, sancRoom),
                );
                if (residents.length > 0) {
                  roomSharingViolations.push(
                    `${tag} (Step 8): sanctuary room #${sancRoom.id} has ${residents.map((e) => e.id).join(',')}`,
                  );
                }
              }
              for (const enc of floorSancOnly.encounters) {
                if (enc.resolved) continue;
                const prevPos = basePosById.get(enc.id);
                const wasMoved =
                  prevPos !== undefined &&
                  (prevPos.x !== enc.pos.x || prevPos.y !== enc.pos.y);
                const requiredDist = wasMoved || width >= 44 ? 3 : 2;
                if (manhattan(enc.pos, sanc.pos) < requiredDist) {
                  spacingViolations.push(
                    `${tag} (Step 8): ${enc.id} manhattan=${manhattan(enc.pos, sanc.pos)} < ${requiredDist} from sanctuary`,
                  );
                }
              }
            }
            for (let i = 0; i < floorSancOnly.encounters.length; i++) {
              const enc = floorSancOnly.encounters[i];
              if (enc === undefined || enc.resolved) continue;
              if (isTurn0Ambush(floorSancOnly, enc.pos, enc.aggroRadius)) {
                safetyViolations.push(`${tag} (Step 8): ${enc.id} Turn-0 ambush`);
              }
              const prevPos = basePosById.get(enc.id);
              const moved =
                prevPos !== undefined &&
                (prevPos.x !== enc.pos.x || prevPos.y !== enc.pos.y);
              if (moved) {
                sancOnlyMovedPosById.set(enc.id, enc.pos);
                if (manhattan(enc.pos, floorSancOnly.stairsPos) < 2) {
                  spacingViolations.push(`${tag} (Step 8): moved ${enc.id} adjacent to stairsPos`);
                }
                for (let j = 0; j < floorSancOnly.encounters.length; j++) {
                  if (j === i) continue;
                  const other = floorSancOnly.encounters[j];
                  if (other !== undefined && !other.resolved && manhattan(enc.pos, other.pos) < 2) {
                    spacingViolations.push(`${tag} (Step 8): moved ${enc.id} stacked with ${other.id}`);
                  }
                }
                if (floorSancOnly.tiles[enc.pos.y * floorSancOnly.width + enc.pos.x] === 'corridor') {
                  for (const entry of protectedSancOnly) {
                    if (
                      entry.doorways <= 1 &&
                      isCardinallyAdjacentToRoom(enc.pos, entry.room)
                    ) {
                      safetyViolations.push(
                        `${tag} (Step 8): moved ${enc.id} camps single-doorway ${entry.room.kind} room #${entry.room.id}`,
                      );
                    }
                  }
                }
              }
            }

            // B. Full 6-flag composition (includeVault: true) vs includeSanctuary: false
            const rngWith = createRngCursor(createRngState(seed));
            const rngWithout = createRngCursor(createRngState(seed));

            const floor = generateDungeonFloor(rngWith, {
              ...ALL_SIX_FLAGS,
              width,
              height,
              floorIndex,
            });
            generateDungeonFloor(rngWithout, {
              ...ALL_SIX_FLAGS,
              width,
              height,
              floorIndex,
              includeSanctuary: false,
            });

            if (rngWith.nextUint32() !== rngWithout.nextUint32()) {
              rngViolations.push(tag);
            }

            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              validationViolations.push(`${tag}: ${val.errors.join(' | ')}`);
            }

            const sanctuaries = floor.sanctuaries ?? [];
            const protectedRoomsWithDoorways = collectProtectedRoomsWithDoorways(floor);

            for (const sanc of sanctuaries) {
              const sancRoom = floor.rooms.find((r) => pointInRoom(sanc.pos, r));
              if (sancRoom !== undefined) {
                const residents = floor.encounters.filter(
                  (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, sancRoom),
                );
                if (residents.length > 0) {
                  roomSharingViolations.push(
                    `${tag}: sanctuary room #${sancRoom.id} has ${residents.map((e) => e.id).join(',')}`,
                  );
                }
              }

              for (const enc of floor.encounters) {
                if (enc.resolved) continue;
                const step8Dest = sancOnlyMovedPosById.get(enc.id);
                const isStep8Relocated =
                  step8Dest !== undefined &&
                  step8Dest.x === enc.pos.x &&
                  step8Dest.y === enc.pos.y;
                const requiredDist = isStep8Relocated || width >= 44 ? 3 : 2;
                if (manhattan(enc.pos, sanc.pos) < requiredDist) {
                  spacingViolations.push(
                    `${tag}: ${enc.id} manhattan=${manhattan(enc.pos, sanc.pos)} < ${requiredDist} from sanctuary`,
                  );
                }
              }
            }

            // Verify all encounters remain Turn-0 ambush-free, and every Step 8 sanctuary-relocated
            // encounter that stayed at its Step 8 destination still honors stairs/stacking/doorway safety
            // (distinguishing Step 8 relocations from Step 9 Vault compact singleDoorLastResortFallbacks).
            for (let i = 0; i < floor.encounters.length; i++) {
              const enc = floor.encounters[i];
              if (enc === undefined || enc.resolved) continue;
              if (isTurn0Ambush(floor, enc.pos, enc.aggroRadius)) {
                safetyViolations.push(`${tag}: ${enc.id} Turn-0 ambush`);
              }
              const step8Dest = sancOnlyMovedPosById.get(enc.id);
              const isStep8Relocated =
                step8Dest !== undefined &&
                step8Dest.x === enc.pos.x &&
                step8Dest.y === enc.pos.y;
              if (isStep8Relocated) {
                if (manhattan(enc.pos, floor.stairsPos) < 2) {
                  spacingViolations.push(`${tag}: Step 8 relocated ${enc.id} adjacent to stairsPos`);
                }
                for (let j = 0; j < floor.encounters.length; j++) {
                  if (j === i) continue;
                  const other = floor.encounters[j];
                  if (other !== undefined && !other.resolved && manhattan(enc.pos, other.pos) < 2) {
                    spacingViolations.push(`${tag}: Step 8 relocated ${enc.id} stacked with ${other.id}`);
                  }
                }
                if (floor.tiles[enc.pos.y * floor.width + enc.pos.x] === 'corridor') {
                  for (const entry of protectedRoomsWithDoorways) {
                    if (
                      entry.doorways <= 1 &&
                      isCardinallyAdjacentToRoom(enc.pos, entry.room)
                    ) {
                      safetyViolations.push(
                        `${tag}: Step 8 relocated ${enc.id} camps single-doorway ${entry.room.kind} room #${entry.room.id}`,
                      );
                    }
                  }
                }
              }
            }
          }
        }
      }

      expect(checkedFloors).toBe(600);
      expect(rngViolations).toEqual([]);
      expect(validationViolations).toEqual([]);
      expect(roomSharingViolations).toEqual([]);
      expect(spacingViolations).toEqual([]);
      expect(safetyViolations).toEqual([]);
    });
  });

  describe('Compact 24x18 Boss Vault guard last-resort fallback (RedTeam 08c64663 Finding #1)', () => {
    it('keeps 24x18 Boss Vaults 100% guarded on F3 seed=83 (behind-wall corridor sentinel) and F5 seed=76 (non-doorway stairsRoom floor sentinel) with zero RNG drift and valid floors', () => {
      const repros: readonly {
        readonly label: string;
        readonly seed: number;
        readonly floorIndex: number;
      }[] = [
        { label: '24x18 F3 seed=83', seed: 83, floorIndex: 3 },
        { label: '24x18 F5 seed=76', seed: 76, floorIndex: 5 },
      ];

      for (const { label, seed, floorIndex } of repros) {
        const rngWith = createRngCursor(createRngState(seed));
        const rngWithout = createRngCursor(createRngState(seed));

        const floor = generateDungeonFloor(rngWith, {
          width: 24,
          height: 18,
          floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
        const floorWithoutVault = generateDungeonFloor(rngWithout, {
          width: 24,
          height: 18,
          floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: false,
        });

        // Zero extra RNG drift + bit-identical tiles/visible/explored
        expect(rngWith.nextUint32(), `${label} RNG drift`).toBe(rngWithout.nextUint32());
        expect(floor.tiles, `${label} tiles parity`).toEqual(floorWithoutVault.tiles);
        expect(floor.visible, `${label} visible parity`).toEqual(floorWithoutVault.visible);
        expect(floor.explored, `${label} explored parity`).toEqual(floorWithoutVault.explored);

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${label}: ${val.errors.join('; ')}`).toBe(true);

        const vault = floor.vaults?.[0];
        expect(vault, `${label} vault`).toBeDefined();
        if (vault === undefined) continue;

        const maxAlertWalkDist = vault.alertRadius + 4;
        const distFromVault = computeBfsWalkDist(floor, vault.pos, maxAlertWalkDist);
        const vaultRoom = floor.rooms.find((r) => pointInRoom(vault.pos, r));
        expect(vaultRoom, `${label} vault room`).toBeDefined();

        const guards = floor.encounters.filter((e) => {
          if (e.resolved || e.tier === 'boss') return false;
          if (vaultRoom !== undefined && pointInRoom(e.pos, vaultRoom)) return true;
          const walkDist = distFromVault[e.pos.y * floor.width + e.pos.x] ?? -1;
          return (
            manhattan(e.pos, vault.pos) <= vault.alertRadius &&
            walkDist >= 0 &&
            walkDist <= maxAlertWalkDist
          );
        });
        expect(
          guards.length,
          `${label}: vault at (${vault.pos.x},${vault.pos.y}) must have >= 1 non-boss guard within alert radius`,
        ).toBeGreaterThanOrEqual(1);

        // Turn-0 safety & stairs spacing for all non-boss encounters
        for (const enc of floor.encounters) {
          if (enc.resolved) continue;
          expect(isTurn0Ambush(floor, enc.pos, enc.aggroRadius), `${label} ${enc.id} Turn-0 ambush`).toBe(false);
          if (enc.tier !== 'boss') {
            expect(manhattan(enc.pos, floor.stairsPos), `${label} ${enc.id} stairs spacing`).toBeGreaterThanOrEqual(2);
          }
        }
      }
    });
  });

  describe('Defect #6 [P2]: 4F buildCorrodeTideMask compact 0-flooded fallback + Step 10 Traps 0-trap fallback', () => {
    it('guarantees buildCorrodeTideMask(floor).some(Boolean) === true on compact 18x14 4F floors (seeds 1..60 across both createRngCursor and direct nextUint32 RNG, plus seeds 1..200) while preserving all dry connectivity, room quota, and POI/trap/secret protections', () => {
      const zeroFloodedSeeds: string[] = [];
      const invariantFailures: string[] = [];
      let checkedFloors = 0;

      const suites: readonly {
        readonly label: string;
        readonly maxSeed: number;
        readonly useFloorProfile: boolean;
        readonly makeRng: (seed: number) => DungeonRng;
      }[] = [
        { label: 'cursor-profile', maxSeed: 200, useFloorProfile: true, makeRng: (s) => createRngCursor(createRngState(s)) },
        { label: 'direct-profile', maxSeed: 60, useFloorProfile: true, makeRng: createDirectNextUint32Rng },
        { label: 'cursor-legacy', maxSeed: 60, useFloorProfile: false, makeRng: (s) => createRngCursor(createRngState(s)) },
      ];

      for (const suite of suites) {
        for (let seed = 1; seed <= suite.maxSeed; seed++) {
          checkedFloors++;
          const tag = `${suite.label} seed=${seed}`;
          const floor = generateDungeonFloor(suite.makeRng(seed), {
            ...ALL_SIX_FLAGS,
            useFloorProfile: suite.useFloorProfile,
            width: 18,
            height: 14,
            floorIndex: 4,
          });
          const mask = buildCorrodeTideMask(floor);
          if (!mask.some(Boolean)) {
            zeroFloodedSeeds.push(tag);
          }

          // Dry connectivity invariants
          if (!checkDryConnectivity(floor, mask, false, false)) {
            invariantFailures.push(`${tag}: disconnected G\\flooded`);
          }
          if (!checkDryConnectivity(floor, mask, true, false)) {
            invariantFailures.push(`${tag}: disconnected G\\(traps U flooded)`);
          }
          if (floor.rooms.some((r) => r.kind === 'elite')) {
            if (!checkDryConnectivity(floor, mask, false, true)) {
              invariantFailures.push(`${tag}: disconnected non-elite G\\flooded`);
            }
            if (!checkDryConnectivity(floor, mask, true, true)) {
              invariantFailures.push(`${tag}: disconnected non-elite G\\(traps U flooded)`);
            }
          }

          // POI / trap / secret protection
          const checkDryPoint = (label: string, p: Point): void => {
            if (mask[p.y * floor.width + p.x] === true) {
              invariantFailures.push(`${tag}: flooded protected ${label} (${p.x},${p.y})`);
            }
          };
          checkDryPoint('stairsPos', floor.stairsPos);
          for (const s of floor.shrines) checkDryPoint(s.id, s.pos);
          for (const s of floor.sanctuaries ?? []) checkDryPoint(s.id, s.pos);
          for (const v of floor.vaults ?? []) checkDryPoint(v.id, v.pos);
          for (const a of floor.altars ?? []) checkDryPoint(a.id, a.pos);
          for (const t of floor.eliteTrials ?? []) checkDryPoint(t.id, t.pos);
          for (const tr of floor.traps ?? []) {
            if (!tr.triggered && !tr.disarmed) checkDryPoint(tr.id, tr.pos);
          }
          for (const e of floor.encounters) {
            if (!e.resolved && e.aiState === 'idle') checkDryPoint(e.id, e.pos);
          }
          for (const sr of floor.secretRooms ?? []) {
            checkDryPoint(`${sr.id}.pos`, sr.pos);
            checkDryPoint(`${sr.id}.crackedWall`, sr.crackedWallPos);
            for (const ct of sr.chamberTiles) checkDryPoint(`${sr.id}.chamber`, ct);
          }

          // Per-room >= 60% dry quota
          for (const room of floor.rooms) {
            let walkable = 0;
            let drySafe = 0;
            for (let y = room.y; y < room.y + room.height; y++) {
              for (let x = room.x; x < room.x + room.width; x++) {
                const idx = y * floor.width + x;
                if (floor.tiles[idx] !== 'wall') {
                  walkable++;
                  const hasActiveTrap = (floor.traps ?? []).some(
                    (t) => !t.triggered && !t.disarmed && t.pos.x === x && t.pos.y === y,
                  );
                  if (mask[idx] !== true && !hasActiveTrap) {
                    drySafe++;
                  }
                }
              }
            }
            const minDry = walkable > 0 ? Math.max(1, Math.floor((walkable * 3 + 4) / 5)) : 0;
            if (drySafe < minDry) {
              invariantFailures.push(
                `${tag}: room #${room.id} drySafe=${drySafe} < minDry=${minDry} (walkable=${walkable})`,
              );
            }
          }
        }
      }

      expect(checkedFloors).toBe(320);
      expect(invariantFailures).toEqual([]);
      expect(
        zeroFloodedSeeds,
        `0-flooded 18x14 4F seeds: ${zeroFloodedSeeds.join(', ')}`,
      ).toEqual([]);
    });

    it('places >= 1 trap on 44x28 1F seed=58165 and 100% of detour-loop floors across 44x28 F1..5 x seeds 1..60 while preserving safety invariants', () => {
      const checkTrapsOnFloor = (
        label: string,
        seed: number,
        floorIndex: number,
      ): { readonly hasDetourLoop: boolean; readonly trapCount: number } => {
        const rngWith = createRngCursor(createRngState(seed));
        const rngWithout = createRngCursor(createRngState(seed));

        const floor = generateDungeonFloor(rngWith, {
          ...ALL_SIX_FLAGS,
          width: 44,
          height: 28,
          floorIndex,
        });
        generateDungeonFloor(rngWithout, {
          ...ALL_SIX_FLAGS,
          width: 44,
          height: 28,
          floorIndex,
          includeTraps: false,
        });

        expect(rngWith.nextUint32(), `${label} RNG drift`).toBe(rngWithout.nextUint32());

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${label}: ${val.errors.join('; ')}`).toBe(true);

        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        const sanctuaryRooms = floor.rooms.filter((r) =>
          (floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)),
        );
        const singleDoorProtectedRooms = floor.rooms.filter((r) => {
          const isProtected =
            r.kind === 'spawn' ||
            r.kind === 'stairs' ||
            r.kind === 'shrine' ||
            r.kind === 'vault' ||
            r.kind === 'altar' ||
            r.kind === 'elite' ||
            floor.shrines.some((s) => pointInRoom(s.pos, r)) ||
            (floor.sanctuaries ?? []).some((s) => pointInRoom(s.pos, r)) ||
            (floor.vaults ?? []).some((v) => pointInRoom(v.pos, r)) ||
            (floor.altars ?? []).some((a) => pointInRoom(a.pos, r)) ||
            (floor.eliteTrials ?? []).some((t) => pointInRoom(t.pos, r));
          return isProtected && countRoomDoorways(floor.tiles, floor.width, floor.height, r) <= 1;
        });

        const traps = floor.traps ?? [];
        for (const trap of traps) {
          expect(floor.tiles[trap.pos.y * floor.width + trap.pos.x], `${label} tile`).toBe(
            'corridor',
          );
          if (spawnRoom !== undefined) {
            expect(isCardinallyAdjacentToRoom(trap.pos, spawnRoom), `${label} spawn adj`).toBe(
              false,
            );
          }
          for (const sr of sanctuaryRooms) {
            expect(isCardinallyAdjacentToRoom(trap.pos, sr), `${label} sanc room adj`).toBe(false);
          }
          for (const s of floor.sanctuaries ?? []) {
            expect(manhattan(trap.pos, s.pos), `${label} sanc dist`).toBeGreaterThanOrEqual(2);
          }
          for (const sdr of singleDoorProtectedRooms) {
            expect(
              isCardinallyAdjacentToRoom(trap.pos, sdr),
              `${label} single-door room #${sdr.id} adj`,
            ).toBe(false);
          }
          for (const enc of floor.encounters) {
            if (!enc.resolved) {
              expect(manhattan(trap.pos, enc.pos), `${label} enc adj`).toBeGreaterThanOrEqual(2);
            }
          }
          const span = computeTrapDetourSpan(floor, trap.pos);
          expect(span.maxDist, `${label} detour maxDist`).toBeGreaterThanOrEqual(4);
          expect(
            span.maxDist <= 4 && span.minDist <= 2,
            `${label} side-lane grazer`,
          ).toBe(false);
        }

        return {
          hasDetourLoop: val.metrics.hasDetourLoop,
          trapCount: traps.length,
        };
      };

      // Concrete repro: 44x28 1F seed=58165
      const repro = checkTrapsOnFloor('44x28 F1 seed=58165', 58165, 1);
      expect(repro.hasDetourLoop).toBe(true);
      expect(repro.trapCount).toBeGreaterThanOrEqual(1);

      // Sweep: 44x28 F1..5 x seeds 1..60 (300/300)
      let checkedSweepFloors = 0;
      const zeroTrapDetourFloors: string[] = [];
      for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
        for (let seed = 1; seed <= 60; seed++) {
          checkedSweepFloors++;
          const res = checkTrapsOnFloor(`44x28 F${floorIndex} seed=${seed}`, seed, floorIndex);
          if (res.hasDetourLoop && res.trapCount === 0) {
            zeroTrapDetourFloors.push(`F${floorIndex} seed=${seed}`);
          }
        }
      }
      expect(checkedSweepFloors).toBe(300);
      expect(
        zeroTrapDetourFloors,
        `0-trap floors with hasDetourLoop=true: ${zeroTrapDetourFloors.join(', ')}`,
      ).toEqual([]);
    });
  });

  describe('@mon-core R53 Handoffs ([R53-5] zero float multiplications & [R53-2] compact stairs spacing)', () => {
    it('[R53-5][P2] contains zero float multiplications (* 0.<digits>) across src/sim/dungeon/**', () => {
      const dungeonDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'sim', 'dungeon');
      const files = readdirSync(dungeonDir).filter((f) => f.endsWith('.ts'));
      expect(files.length).toBeGreaterThanOrEqual(2);

      const floatMultHits: string[] = [];
      for (const file of files) {
        const content = readFileSync(join(dungeonDir, file), 'utf8');
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i] ?? '';
          const codePart = line.replace(/\/\/.*$/, '');
          if (/\*\s*0\.\d+/.test(codePart) || /\b0\.\d+\s*\*/.test(codePart)) {
            floatMultHits.push(`${file}:${i + 1}: ${line.trim()}`);
          }
        }
      }

      expect(floatMultHits, `Float multiplications found: ${floatMultHits.join(' | ')}`).toEqual([]);
    });

    it('[R53-2][P1] keeps non-boss encounters spaced at manhattan >= 2 from stairsPos across compact 20x14 maps (F1..5 x seeds 1..15, incl. seed=1 F2)', () => {
      const stairsAdjacentViolations: string[] = [];
      const ambushViolations: string[] = [];
      const validationViolations: string[] = [];
      let checkedFloors = 0;

      for (const mode of ['base-profile', 'base-legacy', 'all-six'] as const) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
          for (let seed = 1; seed <= 15; seed++) {
            checkedFloors++;
            const tag = `20x14 ${mode} F${floorIndex} seed=${seed}`;
            const cfg: DungeonConfig =
              mode === 'all-six'
                ? { ...ALL_SIX_FLAGS, width: 20, height: 14, floorIndex }
                : {
                    width: 20,
                    height: 14,
                    floorIndex,
                    useFloorProfile: mode === 'base-profile',
                  };
            const floor = generateDungeonFloor(createRngCursor(createRngState(seed)), cfg);

            const val = validateDungeonFloor(floor);
            if (!val.ok) {
              validationViolations.push(`${tag}: ${val.errors.join(' | ')}`);
            }

            for (const enc of floor.encounters) {
              if (enc.resolved) continue;
              if (isTurn0Ambush(floor, enc.pos, enc.aggroRadius)) {
                ambushViolations.push(`${tag}: ${enc.id} Turn-0 ambush`);
              }
              if (enc.tier !== 'boss' && manhattan(enc.pos, floor.stairsPos) < 2) {
                stairsAdjacentViolations.push(
                  `${tag}: ${enc.id} (${enc.tier}) at (${enc.pos.x},${enc.pos.y}) dist=${manhattan(enc.pos, floor.stairsPos)} from stairs (${floor.stairsPos.x},${floor.stairsPos.y})`,
                );
              }
            }
          }
        }
      }

      expect(checkedFloors).toBe(225);
      expect(validationViolations).toEqual([]);
      expect(ambushViolations).toEqual([]);
      expect(
        stairsAdjacentViolations,
        `Non-boss encounters adjacent to stairsPos: ${stairsAdjacentViolations.join(' | ')}`,
      ).toEqual([]);
    });
  });
});
