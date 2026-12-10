import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  findPath,
  generateDungeonFloor,
  movePlayer,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import type {
  Direction,
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  Point,
  Room,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  useFloorProfile: true,
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

const LEGACY_HASH_50 =
  '0fed9051f7978050f94bb522826e2938b481aeb507e144b7b7a55f58860f7684';

const VAULT_ALERT_WALK_SLACK = 4;

const CARDINAL_STEPS: readonly {
  readonly dir: Direction;
  readonly dx: number;
  readonly dy: number;
}[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
];

function createCursorRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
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

function isAdjacentToCorridor(floor: DungeonFloor, p: Point): boolean {
  for (const step of CARDINAL_STEPS) {
    const nx = p.x + step.dx;
    const ny = p.y + step.dy;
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
  for (const step of CARDINAL_STEPS) {
    if (pointInRoom({ x: p.x + step.dx, y: p.y + step.dy }, room)) {
      return true;
    }
  }
  return false;
}

function isTileOccupiedOnFloor(floor: DungeonFloor, x: number, y: number): boolean {
  if (floor.playerPos.x === x && floor.playerPos.y === y) return true;
  if (floor.stairsPos.x === x && floor.stairsPos.y === y) return true;
  if (floor.shrines.some((s) => s.pos.x === x && s.pos.y === y)) return true;
  if ((floor.sanctuaries ?? []).some((s) => s.pos.x === x && s.pos.y === y)) return true;
  if ((floor.vaults ?? []).some((v) => v.pos.x === x && v.pos.y === y)) return true;
  if ((floor.altars ?? []).some((a) => a.pos.x === x && a.pos.y === y)) return true;
  if ((floor.eliteTrials ?? []).some((e) => e.pos.x === x && e.pos.y === y)) return true;
  if ((floor.traps ?? []).some((t) => t.pos.x === x && t.pos.y === y)) return true;
  if (floor.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)) {
    return true;
  }
  return false;
}

function hasFreeNonDoorwayInteriorTile(floor: DungeonFloor, room: Room): boolean {
  for (let y = room.y; y < room.y + room.height; y += 1) {
    for (let x = room.x; x < room.x + room.width; x += 1) {
      if (floor.tiles[y * floor.width + x] !== 'floor') {
        continue;
      }
      const p: Point = { x, y };
      if (isAdjacentToCorridor(floor, p)) {
        continue;
      }
      const occupiedWithoutVault =
        (floor.playerPos.x === x && floor.playerPos.y === y) ||
        (floor.stairsPos.x === x && floor.stairsPos.y === y) ||
        floor.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y) ||
        floor.shrines.some((s) => s.pos.x === x && s.pos.y === y) ||
        (floor.sanctuaries ?? []).some((s) => s.pos.x === x && s.pos.y === y) ||
        (floor.altars ?? []).some((a) => a.pos.x === x && a.pos.y === y) ||
        (floor.eliteTrials ?? []).some((t) => t.pos.x === x && t.pos.y === y);
      if (!occupiedWithoutVault) {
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

function hasLegalUnoccupiedSecretRoomCandidate(floor: DungeonFloor): boolean {
  const { width, height, tiles, rooms, visible, playerPos, stairsPos } = floor;
  const total = width * height;
  const inAnyRoom = new Uint8Array(total);
  const roomIdxByTile = new Int32Array(total);
  roomIdxByTile.fill(-1);
  const safeBlocked = new Uint8Array(total);

  for (let ri = 0; ri < rooms.length; ri += 1) {
    const r = rooms[ri];
    if (r === undefined) continue;
    for (let ry = r.y; ry < r.y + r.height; ry += 1) {
      for (let rx = r.x; rx < r.x + r.width; rx += 1) {
        const idx = ry * width + rx;
        inAnyRoom[idx] = 1;
        roomIdxByTile[idx] = ri;
        if (r.kind === 'elite') {
          safeBlocked[idx] = 1;
        }
      }
    }
  }
  for (const trap of floor.traps ?? []) {
    safeBlocked[trap.pos.y * width + trap.pos.x] = 1;
  }

  // BFS safe-reachable tiles from playerPos avoiding traps and elite rooms.
  const safeReachable = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const startIdx = playerPos.y * width + playerPos.x;
  safeReachable[startIdx] = 1;
  queue[tail++] = startIdx;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) break;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);
    for (const step of CARDINAL_STEPS) {
      const nx = cx + step.dx;
      const ny = cy + step.dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (safeReachable[nIdx] === 1 || safeBlocked[nIdx] === 1) continue;
      const nt = tiles[nIdx];
      if (nt === undefined || nt === 'wall') continue;
      safeReachable[nIdx] = 1;
      queue[tail++] = nIdx;
    }
  }

  const spawnRoom = rooms.find((r) => pointInRoom(playerPos, r));
  const stairsRoom = rooms.find((r) => pointInRoom(stairsPos, r));
  const shapes: readonly {
    readonly depth: number;
    readonly span: number;
    readonly lateralOffset: number;
  }[] = [
    { depth: 1, span: 1, lateralOffset: 0 },
    { depth: 2, span: 1, lateralOffset: 0 },
    { depth: 1, span: 2, lateralOffset: -1 },
    { depth: 1, span: 2, lateralOffset: 0 },
    { depth: 2, span: 2, lateralOffset: -1 },
    { depth: 2, span: 2, lateralOffset: 0 },
    { depth: 2, span: 3, lateralOffset: -1 },
    { depth: 2, span: 3, lateralOffset: -2 },
    { depth: 2, span: 3, lateralOffset: 0 },
    { depth: 3, span: 2, lateralOffset: -1 },
    { depth: 3, span: 2, lateralOffset: 0 },
  ];

  for (let wy = 1; wy <= height - 2; wy += 1) {
    for (let wx = 1; wx <= width - 2; wx += 1) {
      const cwIdx = wy * width + wx;
      if (tiles[cwIdx] !== 'wall' || inAnyRoom[cwIdx] !== 0) continue;
      for (const step of CARDINAL_STEPS) {
        const dx = step.dx;
        const dy = step.dy;
        const mainX = wx - dx;
        const mainY = wy - dy;
        const mainIdx = mainY * width + mainX;
        const mainTile = tiles[mainIdx];
        if (
          (mainTile !== 'floor' && mainTile !== 'corridor') ||
          safeReachable[mainIdx] !== 1
        ) {
          continue;
        }
        if (rooms.length >= 2 && isTileOccupiedOnFloor(floor, mainX, mainY)) {
          continue;
        }
        const mainRoomIdx = roomIdxByTile[mainIdx] ?? -1;
        const mainRoom = mainRoomIdx >= 0 ? rooms[mainRoomIdx] : undefined;
        if (
          mainRoom !== undefined &&
          ((rooms.length >= 2 && spawnRoom !== undefined && mainRoom.id === spawnRoom.id) ||
            (floor.isBossFloor === true &&
              stairsRoom !== undefined &&
              mainRoom.id === stairsRoom.id))
        ) {
          continue;
        }
        const perpX = -dy;
        const perpY = dx;
        const flankAIdx = (wy + perpY) * width + (wx + perpX);
        const flankBIdx = (wy - perpY) * width + (wx - perpX);
        if (
          tiles[flankAIdx] !== 'wall' ||
          inAnyRoom[flankAIdx] !== 0 ||
          tiles[flankBIdx] !== 'wall' ||
          inAnyRoom[flankBIdx] !== 0
        ) {
          continue;
        }
        const entryX = wx + dx;
        const entryY = wy + dy;
        if (entryX < 1 || entryX > width - 2 || entryY < 1 || entryY > height - 2) {
          continue;
        }
        const entryIdx = entryY * width + entryX;
        if (
          tiles[entryIdx] !== 'wall' ||
          inAnyRoom[entryIdx] !== 0 ||
          visible[entryIdx] === true
        ) {
          continue;
        }
        for (const shape of shapes) {
          const ax = wx + dx + perpX * shape.lateralOffset;
          const ay = wy + dy + perpY * shape.lateralOffset;
          const bx =
            wx + dx * shape.depth + perpX * (shape.lateralOffset + shape.span - 1);
          const by =
            wy + dy * shape.depth + perpY * (shape.lateralOffset + shape.span - 1);
          const rx0 = ax < bx ? ax : bx;
          const rx1 = ax > bx ? ax : bx;
          const ry0 = ay < by ? ay : by;
          const ry1 = ay > by ? ay : by;
          if (rx0 < 1 || rx1 > width - 2 || ry0 < 1 || ry1 > height - 2) {
            continue;
          }
          let valid = true;
          for (let py = ry0 - 1; py <= ry1 + 1 && valid; py += 1) {
            for (let px = rx0 - 1; px <= rx1 + 1; px += 1) {
              const pIdx = py * width + px;
              const inside = px >= rx0 && px <= rx1 && py >= ry0 && py <= ry1;
              if (inside) {
                if (
                  tiles[pIdx] !== 'wall' ||
                  inAnyRoom[pIdx] !== 0 ||
                  visible[pIdx] === true
                ) {
                  valid = false;
                  break;
                }
              } else if (pIdx !== cwIdx) {
                if (tiles[pIdx] !== 'wall' || inAnyRoom[pIdx] !== 0) {
                  valid = false;
                  break;
                }
              }
            }
          }
          if (valid) return true;
        }
      }
    }
  }
  return false;
}

describe('Audit c115 Generator P1 Fixes', () => {
  describe('[P1-1] Step 9 compact Vault doorway rescue preserves manhattan >= 2 AND non-doorway interior placement', () => {
    it('eliminates point-blank manhattan === 1 ambush on 18x14 F4 s=10*1009+4*37 while staying off doorway with zero RNG drift', () => {
      const seed = 10 * 1009 + 4 * 37;
      const rngWith = createCursorRng(seed);
      const rngWithout = createCursorRng(seed);
      const floor = generateDungeonFloor(rngWith, {
        width: 18,
        height: 14,
        floorIndex: 4,
        ...ALL_SIX_FLAGS,
      });
      const withoutVault = generateDungeonFloor(rngWithout, {
        width: 18,
        height: 14,
        floorIndex: 4,
        ...ALL_SIX_FLAGS,
        includeVault: false,
      });

      expect(rngWith.nextFloat(), 'zero extra RNG').toBe(rngWithout.nextFloat());
      expect(withoutVault.vaults).toBeUndefined();

      const val = validateDungeonFloor(floor, { requireBossHall: true });
      expect(val.ok, val.errors.join(' | ')).toBe(true);

      const vault = floor.vaults?.[0];
      expect(vault).toBeDefined();
      if (vault === undefined) return;

      const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
      expect(room).toBeDefined();
      if (room !== undefined && hasFreeNonDoorwayInteriorTile(floor, room)) {
        expect(isAdjacentToCorridor(floor, vault.pos), 'vault stays off doorway').toBe(
          false,
        );
      }

      for (const enc of floor.encounters) {
        if (enc.resolved) continue;
        expect(
          manhattan(enc.pos, vault.pos),
          `vault@(${vault.pos.x},${vault.pos.y}) vs ${enc.id}@(${enc.pos.x},${enc.pos.y}) must be >= 2`,
        ).toBeGreaterThanOrEqual(2);
      }

      const inRoom =
        room !== undefined
          ? floor.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, room))
          : [];
      const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
      expect(inRoom.length > 0 || alerted.alertedIds.length > 0).toBe(true);
    });

    it('keeps 0 point-blank vaults, 0 doorway vaults, and 0 unguarded vaults across 1,000 compact floors (18x14 + 24x18)', () => {
      const closeHits: string[] = [];
      const doorwayHits: string[] = [];
      const unguardedHits: string[] = [];
      const valErrors: string[] = [];

      for (const [width, height] of [
        [18, 14],
        [24, 18],
      ] as const) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let k = 1; k <= 100; k += 1) {
            const seed = k * 1009 + floorIndex * 37;
            const floor = generateDungeonFloor(createCursorRng(seed), {
              width,
              height,
              floorIndex,
              ...ALL_SIX_FLAGS,
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              valErrors.push(`${width}x${height} F${floorIndex} k=${k}: ${val.errors.join(' | ')}`);
            }
            for (const vault of floor.vaults ?? []) {
              const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
              if (
                room !== undefined &&
                isAdjacentToCorridor(floor, vault.pos) &&
                hasFreeNonDoorwayInteriorTile(floor, room)
              ) {
                doorwayHits.push(`${width}x${height} F${floorIndex} k=${k}`);
              }
              const closeEnc = floor.encounters.find(
                (e) => !e.resolved && manhattan(e.pos, vault.pos) < 2,
              );
              if (closeEnc !== undefined) {
                closeHits.push(
                  `${width}x${height} F${floorIndex} k=${k} v=(${vault.pos.x},${vault.pos.y}) e=${closeEnc.id}@(${closeEnc.pos.x},${closeEnc.pos.y})`,
                );
              }
              const inRoom =
                room !== undefined
                  ? floor.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, room))
                  : [];
              const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
              if (inRoom.length === 0 && alerted.alertedIds.length === 0) {
                unguardedHits.push(`${width}x${height} F${floorIndex} k=${k}`);
              }
            }
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(doorwayHits).toEqual([]);
      expect(unguardedHits).toEqual([]);
      expect(closeHits).toEqual([]);
    }, 20_000);

    it('keeps nudged Vault room guards manhattan >= 2 from sanctuaries/shrines ([P2-1]) and alerted within alertRadius ([P2-2]) across compact sweeps', () => {
      let nudgedGuardCount = 0;
      const sanctuaryOrShrineTooClose: string[] = [];
      const outsideAlertHits: string[] = [];

      for (const [width, height] of [
        [18, 14],
        [24, 18],
      ] as const) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let k = 1; k <= 100; k += 1) {
            const seed = k * 1009 + floorIndex * 37;
            const cfg: DungeonConfig = {
              width,
              height,
              floorIndex,
              ...ALL_SIX_FLAGS,
            };
            const floor = generateDungeonFloor(createCursorRng(seed), cfg);
            const vault = floor.vaults?.[0];
            if (vault === undefined) continue;
            const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
            if (room === undefined) continue;

            const inRoomGuards = floor.encounters.filter(
              (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, room),
            );
            if (inRoomGuards.length === 0) continue;

            const withoutVault = generateDungeonFloor(createCursorRng(seed), {
              ...cfg,
              includeVault: false,
            });
            const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
            const alertedSet = new Set(alerted.alertedIds);

            for (const guard of inRoomGuards) {
              const baseEnc = withoutVault.encounters.find((e) => e.id === guard.id);
              if (
                baseEnc === undefined ||
                (baseEnc.pos.x === guard.pos.x && baseEnc.pos.y === guard.pos.y)
              ) {
                continue;
              }
              nudgedGuardCount += 1;

              const closeSanctuary = (floor.sanctuaries ?? []).find(
                (s) => manhattan(guard.pos, s.pos) < 2,
              );
              const closeShrine = floor.shrines.find(
                (sh) => manhattan(guard.pos, sh.pos) < 2,
              );
              if (closeSanctuary !== undefined || closeShrine !== undefined) {
                sanctuaryOrShrineTooClose.push(
                  `${width}x${height} F${floorIndex} k=${k} ${guard.id}@(${guard.pos.x},${guard.pos.y})`,
                );
              }

              const vaultDist = manhattan(guard.pos, vault.pos);
              if (vaultDist > vault.alertRadius || !alertedSet.has(guard.id)) {
                outsideAlertHits.push(
                  `${width}x${height} F${floorIndex} k=${k} ${guard.id}@(${guard.pos.x},${guard.pos.y}) dist=${vaultDist} r=${vault.alertRadius}`,
                );
              }
            }
          }
        }
      }

      expect(nudgedGuardCount).toBeGreaterThan(0);
      expect(sanctuaryOrShrineTooClose).toEqual([]);
      expect(outsideAlertHits).toEqual([]);
    }, 20_000);
  });

  describe('[P1-2] Step 9.7 Secret Room candidate priority never lets occupied entries crowd out legal free entries', () => {
    it('places valid unoccupied Secret Rooms on all 3 verified 20x14 repro seeds with zero RNG/trap drift', () => {
      const repros: readonly (readonly [number, number, number, number])[] = [
        [20, 14, 2, 952570],
        [20, 14, 3, 277586],
        [20, 14, 3, 705402],
      ];

      for (const [width, height, floorIndex, seed] of repros) {
        const label = `${width}x${height} F${floorIndex} s=${seed}`;
        const rngWith = createCursorRng(seed);
        const rngWithout = createCursorRng(seed);
        const floor = generateDungeonFloor(rngWith, {
          width,
          height,
          floorIndex,
          ...ALL_SIX_FLAGS,
        });
        const withoutSecret = generateDungeonFloor(rngWithout, {
          width,
          height,
          floorIndex,
          ...ALL_SIX_FLAGS,
          includeSecretRoom: false,
        });

        expect(rngWith.nextFloat(), `${label} zero extra RNG`).toBe(rngWithout.nextFloat());
        expect(floor.traps, `${label} trap toggle parity`).toEqual(withoutSecret.traps);

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${label}: ${val.errors.join(' | ')}`).toBe(true);

        const sr = floor.secretRooms?.[0];
        expect(sr, `${label} must place secret room instead of crowding out`).toBeDefined();
        if (sr === undefined) continue;

        const chamberSet = new Set<number>(
          sr.chamberTiles.map((ct) => ct.y * width + ct.x),
        );
        let entry: Point | undefined;
        for (const step of CARDINAL_STEPS) {
          const mx = sr.crackedWallPos.x + step.dx;
          const my = sr.crackedWallPos.y + step.dy;
          if (mx < 0 || mx >= width || my < 0 || my >= height) continue;
          const mIdx = my * width + mx;
          const mt = floor.tiles[mIdx];
          if (!chamberSet.has(mIdx) && mt !== undefined && mt !== 'wall') {
            entry = { x: mx, y: my };
            break;
          }
        }
        expect(entry, `${label} main entry`).toBeDefined();
        if (entry !== undefined) {
          expect(
            isTileOccupiedOnFloor(floor, entry.x, entry.y),
            `${label} entry (${entry.x},${entry.y}) must be unoccupied`,
          ).toBe(false);
        }
        if (floor.isBossFloor) {
          const bossRoom = floor.rooms.find((r) => pointInRoom(floor.stairsPos, r));
          if (bossRoom !== undefined) {
            expect(
              isCardinallyAdjacentToRoom(sr.crackedWallPos, bossRoom),
              `${label} must not breach Boss Hall`,
            ).toBe(false);
          }
        }
      }
    });

    it('drops crowded-out Secret Room misses to 0 across 500 18x14 floors with 0 occupied entries', () => {
      const crowdedOut: string[] = [];
      const occupiedHits: string[] = [];
      const valErrors: string[] = [];

      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        for (let k = 1; k <= 100; k += 1) {
          const seed = k * 1009 + floorIndex * 37;
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width: 18,
            height: 14,
            floorIndex,
            ...ALL_SIX_FLAGS,
          });
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            valErrors.push(`18x14 F${floorIndex} k=${k}: ${val.errors.join(' | ')}`);
          }
          const srs = floor.secretRooms ?? [];
          if (srs.length === 0) {
            if (hasLegalUnoccupiedSecretRoomCandidate(floor)) {
              crowdedOut.push(`18x14 F${floorIndex} k=${k} s=${seed}`);
            }
            continue;
          }
          for (const sr of srs) {
            const chamberSet = new Set<number>(
              sr.chamberTiles.map((ct) => ct.y * floor.width + ct.x),
            );
            for (const step of CARDINAL_STEPS) {
              const mx = sr.crackedWallPos.x + step.dx;
              const my = sr.crackedWallPos.y + step.dy;
              if (mx < 0 || mx >= floor.width || my < 0 || my >= floor.height) continue;
              const mIdx = my * floor.width + mx;
              const mt = floor.tiles[mIdx];
              if (chamberSet.has(mIdx) || mt === undefined || mt === 'wall') continue;
              if (floor.rooms.length >= 2 && isTileOccupiedOnFloor(floor, mx, my)) {
                occupiedHits.push(`18x14 F${floorIndex} k=${k} entry=(${mx},${my})`);
              }
            }
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(occupiedHits).toEqual([]);
      expect(crowdedOut).toEqual([]);
    }, 20_000);
  });

  describe('[P1-3] Step 10 Vault-chase guard adds no_spike, orders Pass 3 before Pass 2.5, minimizes inflation, and guards external sentinels with inRoomSentinels > 0', () => {
    it('eliminates +10 Vault chase spikes on all verified repro seeds with zero RNG drift & non-trap toggle parity', () => {
      const repros: readonly {
        readonly label: string;
        readonly width: number;
        readonly height: number;
        readonly floorIndex: number;
        readonly seed: number;
      }[] = [
        { label: '24x18 F1 k=39', width: 24, height: 18, floorIndex: 1, seed: 39 * 1009 + 1 * 37 },
        { label: '28x20 F2 k=12', width: 28, height: 20, floorIndex: 2, seed: 12 * 1009 + 2 * 37 },
        { label: '28x20 F1 k=27', width: 28, height: 20, floorIndex: 1, seed: 27 * 1009 + 1 * 37 },
        { label: '18x14 F3 k=53', width: 18, height: 14, floorIndex: 3, seed: 53 * 1009 + 3 * 37 },
        // Pass 3 multi-door Altar before Pass 2.5 & Pass 2.5 no_spike rescues:
        { label: '28x20 F2 k=42', width: 28, height: 20, floorIndex: 2, seed: 42 * 1009 + 2 * 37 },
        { label: '28x20 F2 k=57', width: 28, height: 20, floorIndex: 2, seed: 57 * 1009 + 2 * 37 },
        { label: '24x18 F4 k=43', width: 24, height: 18, floorIndex: 4, seed: 43 * 1009 + 4 * 37 },
        { label: '18x14 F2 k=5', width: 18, height: 14, floorIndex: 2, seed: 5 * 1009 + 2 * 37 },
      ];

      for (const tc of repros) {
        const rngWith = createCursorRng(tc.seed);
        const rngWithout = createCursorRng(tc.seed);
        const cfg: DungeonConfig = {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
        };
        const floor = generateDungeonFloor(rngWith, cfg);
        const withoutTraps = generateDungeonFloor(rngWithout, {
          ...cfg,
          includeTraps: false,
          includeSecretRoom: false,
        });
        const withTrapsNoSecret = generateDungeonFloor(createCursorRng(tc.seed), {
          ...cfg,
          includeSecretRoom: false,
        });

        expect(rngWith.nextFloat(), `${tc.label} zero extra RNG`).toBe(rngWithout.nextFloat());
        const { traps: _traps, ...restWith } = withTrapsNoSecret;
        expect(restWith, `${tc.label} non-trap toggle parity`).toEqual(withoutTraps);

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${tc.label}: ${val.errors.join(' | ')}`).toBe(true);

        const vault = floor.vaults?.[0];
        expect(vault, `${tc.label} vault present`).toBeDefined();
        if (vault === undefined) continue;

        const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
        for (const encId of alerted.alertedIds) {
          const enc = floor.encounters.find((e) => e.id === encId);
          if (enc === undefined) continue;
          const rawDist = pathDist(floor, enc.pos, vault.pos, false, false);
          const safeDist = pathDist(floor, enc.pos, vault.pos, true, false);
          expect(safeDist, `${tc.label} ${encId} trapSafe reachable`).toBeGreaterThanOrEqual(0);
          expect(
            safeDist - rawDist,
            `${tc.label} ${encId} trapSafe spike < 10 (raw=${rawDist}, safe=${safeDist})`,
          ).toBeLessThan(10);
        }
      }
    });

    it('achieves 0 +10 Vault chase spikes across 300 28x20 floors and 0 total-external-sentinel severs across 300 24x18 floors', () => {
      const spikes28x20: string[] = [];
      const severedAllExt24x18: string[] = [];
      let total28x20 = 0;
      let trapped28x20 = 0;
      const valErrors: string[] = [];

      for (const [width, height] of [
        [28, 20],
        [24, 18],
      ] as const) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let k = 1; k <= 60; k += 1) {
            const seed = k * 1009 + floorIndex * 37;
            const floor = generateDungeonFloor(createCursorRng(seed), {
              width,
              height,
              floorIndex,
              ...ALL_SIX_FLAGS,
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              valErrors.push(`${width}x${height} F${floorIndex} k=${k}: ${val.errors.join(' | ')}`);
            }
            if (width === 28 && height === 20) {
              total28x20 += 1;
              if ((floor.traps?.length ?? 0) > 0) trapped28x20 += 1;
            }
            for (const vault of floor.vaults ?? []) {
              const vRoom = floor.rooms.find((r) => pointInRoom(vault.pos, r));
              const maxWalk = vault.alertRadius + VAULT_ALERT_WALK_SLACK;
              const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
              let prevExtDirect = 0;
              let nextExtDirect = 0;
              for (const encId of alerted.alertedIds) {
                const enc = floor.encounters.find((e) => e.id === encId);
                if (enc === undefined) continue;
                const rawDist = pathDist(floor, enc.pos, vault.pos, false, false);
                const safeDist = pathDist(floor, enc.pos, vault.pos, true, false);
                if (width === 28 && (safeDist < 0 || safeDist >= rawDist + 10)) {
                  spikes28x20.push(
                    `28x20 F${floorIndex} k=${k} ${encId} raw=${rawDist} safe=${safeDist}`,
                  );
                }
                const inRoom = vRoom !== undefined && pointInRoom(enc.pos, vRoom);
                if (!inRoom) {
                  if (rawDist >= 0 && rawDist <= maxWalk) prevExtDirect += 1;
                  if (safeDist >= 0 && safeDist <= maxWalk) nextExtDirect += 1;
                }
              }
              if (width === 24 && prevExtDirect > 0 && nextExtDirect === 0) {
                severedAllExt24x18.push(`24x18 F${floorIndex} k=${k}`);
              }
            }
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(spikes28x20).toEqual([]);
      expect(severedAllExt24x18).toEqual([]);
      expect(trapped28x20 * 100).toBeGreaterThanOrEqual(total28x20 * 94);
    }, 20_000);
  });

  describe('[P1-4] Boss Turn-1 spawn-step aggro protection covers 3F and +vision 5F with zero legacy drift', () => {
    it('prevents Turn-1 spawn-step Boss wakes on verified 3F and 5F (+vision) repro seeds via runtime movePlayer + advanceEncounters', () => {
      const repros: readonly {
        readonly label: string;
        readonly width: number;
        readonly height: number;
        readonly floorIndex: number;
        readonly seed: number;
        readonly visionRadius?: number;
      }[] = [
        { label: '18x14 F3 s=10', width: 18, height: 14, floorIndex: 3, seed: 10 },
        { label: '18x14 F3 s=86', width: 18, height: 14, floorIndex: 3, seed: 86 },
        { label: '24x18 F3 s=13', width: 24, height: 18, floorIndex: 3, seed: 13 },
        { label: '24x18 F3 s=20', width: 24, height: 18, floorIndex: 3, seed: 20 },
        { label: '18x14 F5 vr=8 s=54', width: 18, height: 14, floorIndex: 5, seed: 54, visionRadius: 8 },
        { label: '18x14 F5 vr=8 s=81', width: 18, height: 14, floorIndex: 5, seed: 81, visionRadius: 8 },
        { label: '24x18 F5 vr=8 s=5', width: 24, height: 18, floorIndex: 5, seed: 5, visionRadius: 8 },
        { label: '28x20 F5 vr=8 s=25', width: 28, height: 20, floorIndex: 5, seed: 25, visionRadius: 8 },
      ];

      for (const tc of repros) {
        const floor = generateDungeonFloor(createCursorRng(tc.seed), {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          isBossFloor: true,
          ...ALL_SIX_FLAGS,
          ...(tc.visionRadius !== undefined ? { visionRadius: tc.visionRadius } : {}),
        });
        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${tc.label}: ${val.errors.join(' | ')}`).toBe(true);

        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        const boss = floor.encounters.find((e) => e.tier === 'boss');
        expect(spawnRoom, `${tc.label} spawnRoom`).toBeDefined();
        expect(boss, `${tc.label} boss`).toBeDefined();
        if (spawnRoom === undefined || boss === undefined) continue;

        for (const step of CARDINAL_STEPS) {
          const target: Point = {
            x: floor.playerPos.x + step.dx,
            y: floor.playerPos.y + step.dy,
          };
          if (!pointInRoom(target, spawnRoom)) continue;
          if (floor.tiles[target.y * floor.width + target.x] === 'wall') continue;

          const moved = movePlayer(floor, step.dir);
          if (!moved.moved) continue;
          const advanced = advanceEncounters(moved.floor);
          const bossAfter = advanced.floor.encounters.find((e) => e.id === boss.id);
          expect(
            bossAfter?.aiState,
            `${tc.label} step ${step.dir} -> (${target.x},${target.y}) must not wake Boss@(${boss.pos.x},${boss.pos.y})`,
          ).toBe('idle');
        }
      }
    });

    it('eliminates avoidable Turn-1 spawn-step Boss wakes across 600 3F & 5F(+vision) boss floors', () => {
      const avoidableWakes: string[] = [];
      const valErrors: string[] = [];

      for (const [width, height] of [
        [18, 14],
        [24, 18],
        [28, 20],
      ] as const) {
        for (const variant of [
          { tag: 'F3', floorIndex: 3, visionRadius: undefined },
          { tag: 'F5+vr8', floorIndex: 5, visionRadius: 8 },
        ] as const) {
          for (let seed = 1; seed <= 100; seed += 1) {
            const floor = generateDungeonFloor(createCursorRng(seed), {
              width,
              height,
              floorIndex: variant.floorIndex,
              isBossFloor: true,
              ...ALL_SIX_FLAGS,
              ...(variant.visionRadius !== undefined
                ? { visionRadius: variant.visionRadius }
                : {}),
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              valErrors.push(
                `${width}x${height} ${variant.tag} s=${seed}: ${val.errors.join(' | ')}`,
              );
            }
            const boss = floor.encounters.find((e) => e.tier === 'boss');
            const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
            const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs');
            if (boss === undefined || spawnRoom === undefined || stairsRoom === undefined) {
              continue;
            }
            const stepLosR =
              variant.floorIndex === 5 && boss.aggroRadius > floor.visionRadius
                ? floor.visionRadius + 1
                : floor.visionRadius;
            const masks: { readonly pos: Point; readonly vis: readonly boolean[] }[] = [];
            for (const step of CARDINAL_STEPS) {
              const sp: Point = {
                x: floor.playerPos.x + step.dx,
                y: floor.playerPos.y + step.dy,
              };
              if (!pointInRoom(sp, spawnRoom)) continue;
              if (floor.tiles[sp.y * width + sp.x] === 'wall') continue;
              masks.push({
                pos: sp,
                vis: computeVisible(width, height, floor.tiles, sp, stepLosR),
              });
            }
            const wakesAt = (p: Point): boolean =>
              masks.some(
                (m) =>
                  manhattan(p, m.pos) <= boss.aggroRadius &&
                  m.vis[p.y * width + p.x] === true,
              );
            if (!wakesAt(boss.pos)) continue;

            const t0Vis = computeVisible(width, height, floor.tiles, floor.playerPos, stepLosR);
            let hasSafeAlternative = false;
            for (let y = stairsRoom.y; y < stairsRoom.y + stairsRoom.height; y += 1) {
              for (let x = stairsRoom.x; x < stairsRoom.x + stairsRoom.width; x += 1) {
                if (floor.tiles[y * width + x] !== 'floor') continue;
                if (x === floor.stairsPos.x && y === floor.stairsPos.y) continue;
                const p: Point = { x, y };
                if (t0Vis[y * width + x] === true && manhattan(p, floor.playerPos) <= boss.aggroRadius) {
                  continue;
                }
                if (!wakesAt(p)) {
                  hasSafeAlternative = true;
                  break;
                }
              }
              if (hasSafeAlternative) break;
            }
            if (hasSafeAlternative) {
              avoidableWakes.push(`${width}x${height} ${variant.tag} s=${seed}`);
            }
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(avoidableWakes).toEqual([]);
    }, 20_000);
  });

  describe('[WORLD-AUD-4.4] Compact Vault doorway rescue never regresses safeFromEnc: true -> false and enforces sanctuary spacing >= 3', () => {
    it('never downgrades a safe doorway Vault into a point-blank manhattan === 1 ambush on 18x14 F3 targetRooms=4 s=26540 with zero RNG drift', () => {
      const seed = 26540;
      const cfg: DungeonConfig = {
        width: 18,
        height: 14,
        floorIndex: 3,
        targetRooms: 4,
        ...ALL_SIX_FLAGS,
      };
      const rngWith = createCursorRng(seed);
      const rngWithout = createCursorRng(seed);
      const floor = generateDungeonFloor(rngWith, cfg);
      const withoutVault = generateDungeonFloor(rngWithout, {
        ...cfg,
        includeVault: false,
      });

      expect(rngWith.nextFloat(), 'zero extra RNG').toBe(rngWithout.nextFloat());
      expect(withoutVault.vaults).toBeUndefined();

      const val = validateDungeonFloor(floor, { requireBossHall: true });
      expect(val.ok, val.errors.join(' | ')).toBe(true);

      const vault = floor.vaults?.[0];
      expect(vault).toBeDefined();
      if (vault === undefined) return;

      for (const enc of floor.encounters) {
        if (enc.resolved) continue;
        expect(
          manhattan(enc.pos, vault.pos),
          `vault@(${vault.pos.x},${vault.pos.y}) vs ${enc.id}@(${enc.pos.x},${enc.pos.y}) must stay >= 2`,
        ).toBeGreaterThanOrEqual(2);
      }

      const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
      expect(room).toBeDefined();
      const inRoom =
        room !== undefined
          ? floor.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, room))
          : [];
      const alerted = alertEncountersNear(floor, vault.pos, vault.alertRadius);
      expect(inRoom.length > 0 || alerted.alertedIds.length > 0).toBe(true);
    });

    it('enforces manhattan >= 3 from sanctuaries on nudged Vault room guards on 22x16 F5 s=111175 without regressing Vault safety', () => {
      const seed = 111175;
      const cfg: DungeonConfig = {
        width: 22,
        height: 16,
        floorIndex: 5,
        ...ALL_SIX_FLAGS,
      };
      const rngWith = createCursorRng(seed);
      const rngWithout = createCursorRng(seed);
      const floor = generateDungeonFloor(rngWith, cfg);
      const withoutVault = generateDungeonFloor(rngWithout, {
        ...cfg,
        includeVault: false,
      });

      expect(rngWith.nextFloat(), 'zero extra RNG').toBe(rngWithout.nextFloat());
      const val = validateDungeonFloor(floor, { requireBossHall: true });
      expect(val.ok, val.errors.join(' | ')).toBe(true);

      const vault = floor.vaults?.[0];
      expect(vault).toBeDefined();
      if (vault === undefined) return;

      for (const enc of floor.encounters) {
        if (enc.resolved) continue;
        expect(
          manhattan(enc.pos, vault.pos),
          `vault@(${vault.pos.x},${vault.pos.y}) vs ${enc.id}@(${enc.pos.x},${enc.pos.y}) must stay >= 2`,
        ).toBeGreaterThanOrEqual(2);
      }

      const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
      expect(room).toBeDefined();
      if (room === undefined) return;
      expect(isAdjacentToCorridor(floor, vault.pos), 'vault still escapes doorway').toBe(
        false,
      );

      let nudgedCount = 0;
      for (const guard of floor.encounters) {
        if (guard.resolved || guard.tier === 'boss' || !pointInRoom(guard.pos, room)) {
          continue;
        }
        const baseEnc = withoutVault.encounters.find((e) => e.id === guard.id);
        if (
          baseEnc === undefined ||
          (baseEnc.pos.x === guard.pos.x && baseEnc.pos.y === guard.pos.y)
        ) {
          continue;
        }
        nudgedCount += 1;
        for (const sanc of floor.sanctuaries ?? []) {
          expect(
            manhattan(guard.pos, sanc.pos),
            `nudged ${guard.id}@(${guard.pos.x},${guard.pos.y}) must keep manhattan >= 3 from sanctuary@(${sanc.pos.x},${sanc.pos.y})`,
          ).toBeGreaterThanOrEqual(3);
        }
        for (const shrine of floor.shrines) {
          expect(
            manhattan(guard.pos, shrine.pos),
            `nudged ${guard.id}@(${guard.pos.x},${guard.pos.y}) must keep manhattan >= 2 from shrine@(${shrine.pos.x},${shrine.pos.y})`,
          ).toBeGreaterThanOrEqual(2);
        }
      }
      expect(nudgedCount, 'must actually exercise in-room guard nudge').toBeGreaterThan(0);
    });

    it('keeps 0 safe-to-unsafe doorway regressions and 0 sanctuary-<3 nudges across compact sweeps (18x14, 20x14, 22x16, 24x18)', () => {
      const regressedVaults: string[] = [];
      const sanctuaryTooClose: string[] = [];
      const shrineTooClose: string[] = [];
      const valErrors: string[] = [];
      let nudgedGuardCount = 0;

      const sweepConfigs: readonly {
        readonly width: number;
        readonly height: number;
        readonly targetRooms?: number;
        readonly maxK: number;
      }[] = [
        { width: 18, height: 14, maxK: 50 },
        { width: 18, height: 14, targetRooms: 4, maxK: 40 },
        { width: 20, height: 14, maxK: 50 },
        { width: 22, height: 16, maxK: 50 },
        { width: 24, height: 18, maxK: 50 },
      ];

      for (const sc of sweepConfigs) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let k = 1; k <= sc.maxK; k += 1) {
            const seed = k * 1009 + floorIndex * 37;
            const cfg: DungeonConfig = {
              width: sc.width,
              height: sc.height,
              floorIndex,
              ...ALL_SIX_FLAGS,
              ...(sc.targetRooms !== undefined ? { targetRooms: sc.targetRooms } : {}),
            };
            const floor = generateDungeonFloor(createCursorRng(seed), cfg);
            const label = `${sc.width}x${sc.height}${sc.targetRooms !== undefined ? ` tr=${sc.targetRooms}` : ''} F${floorIndex} k=${k}`;
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              valErrors.push(`${label}: ${val.errors.join(' | ')}`);
            }
            const vault = floor.vaults?.[0];
            if (vault === undefined) continue;
            const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
            if (room === undefined) continue;

            const closeEnc = floor.encounters.find(
              (e) => !e.resolved && manhattan(e.pos, vault.pos) < 2,
            );
            if (closeEnc !== undefined) {
              // Verify whether any free tile in the Vault room was safe (manhattan >= 2).
              let safeTileExisted = false;
              for (let y = room.y; y < room.y + room.height && !safeTileExisted; y += 1) {
                for (let x = room.x; x < room.x + room.width; x += 1) {
                  if (floor.tiles[y * floor.width + x] !== 'floor') continue;
                  const p: Point = { x, y };
                  if (x === vault.pos.x && y === vault.pos.y) continue;
                  if (isTileOccupiedOnFloor(floor, x, y)) continue;
                  if (
                    floor.encounters.every(
                      (e) => e.resolved || manhattan(e.pos, p) >= 2,
                    )
                  ) {
                    safeTileExisted = true;
                    break;
                  }
                }
              }
              if (safeTileExisted) {
                regressedVaults.push(
                  `${label} v=(${vault.pos.x},${vault.pos.y}) e=${closeEnc.id}@(${closeEnc.pos.x},${closeEnc.pos.y})`,
                );
              }
            }

            const inRoomGuards = floor.encounters.filter(
              (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, room),
            );
            if (inRoomGuards.length === 0) continue;

            const withoutVault = generateDungeonFloor(createCursorRng(seed), {
              ...cfg,
              includeVault: false,
            });
            for (const guard of inRoomGuards) {
              const baseEnc = withoutVault.encounters.find((e) => e.id === guard.id);
              if (
                baseEnc === undefined ||
                (baseEnc.pos.x === guard.pos.x && baseEnc.pos.y === guard.pos.y)
              ) {
                continue;
              }
              nudgedGuardCount += 1;
              const closeSanc = (floor.sanctuaries ?? []).find(
                (s) => manhattan(guard.pos, s.pos) < 3,
              );
              if (closeSanc !== undefined) {
                sanctuaryTooClose.push(
                  `${label} ${guard.id}@(${guard.pos.x},${guard.pos.y}) sanc@(${closeSanc.pos.x},${closeSanc.pos.y})`,
                );
              }
              const closeShrine = floor.shrines.find(
                (sh) => manhattan(guard.pos, sh.pos) < 2,
              );
              if (closeShrine !== undefined) {
                shrineTooClose.push(
                  `${label} ${guard.id}@(${guard.pos.x},${guard.pos.y}) shrine@(${closeShrine.pos.x},${closeShrine.pos.y})`,
                );
              }
            }
          }
        }
      }

      expect(nudgedGuardCount).toBeGreaterThan(0);
      expect(valErrors).toEqual([]);
      expect(regressedVaults).toEqual([]);
      expect(sanctuaryTooClose).toEqual([]);
      expect(shrineTooClose).toEqual([]);
    }, 20_000);
  });

  describe('Legacy zero-drift guard (LEGACY_HASH_50)', () => {
    it('keeps legacy useFloorProfile: false 100% bit-identical across 50 floors (F1..F5)', () => {
      const h = createHash('sha256');
      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        for (let seed = 1; seed <= 10; seed += 1) {
          const floor = generateDungeonFloor(
            createCursorRng(seed * 101 + floorIndex),
            {
              width: 44,
              height: 28,
              floorIndex,
              useFloorProfile: false,
              includeSanctuary: true,
              includeVault: true,
              includeAltar: true,
              includeEliteTrial: true,
              includeTraps: true,
              includeSecretRoom: true,
            },
          );
          h.update(JSON.stringify(floor));
        }
      }
      expect(h.digest('hex')).toBe(LEGACY_HASH_50);
    });
  });
});
