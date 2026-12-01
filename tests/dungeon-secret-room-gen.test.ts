import { describe, expect, it } from 'vitest';
import {
  applyPatrolLanternVisibility,
  buildCorrodeTideMask,
  computeVisible,
  createPatrolLanterns,
  findPath,
  generateDungeonFloor,
  markSecretRoomClaimed,
  movePlayer,
  renderDungeonAscii,
  revealSecretRoom,
  updateFloorVisibility,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import { countRoomDoorways } from '../src/sim/dungeon/generator';
import type {
  Direction,
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  Point,
  Room,
  SecretRoomKind,
} from '../src/sim/dungeon';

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

const CARDINAL_DIRS: readonly Point[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

const OCTILE_DIRS: readonly Point[] = [
  { x: 0, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: 0 },
  { x: -1, y: -1 },
];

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
  for (const d of CARDINAL_DIRS) {
    if (pointInRoom({ x: p.x + d.x, y: p.y + d.y }, r)) {
      return true;
    }
  }
  return false;
}

function computeBfsDistances(
  floor: DungeonFloor,
  origin: Point,
  blockedMask?: Uint8Array,
  maxDistance = Number.POSITIVE_INFINITY,
): Int32Array {
  const { width, height, tiles } = floor;
  const total = width * height;
  const dist = new Int32Array(total);
  dist.fill(-1);

  const startIdx = origin.y * width + origin.x;
  const startTile = tiles[startIdx];
  if (
    startTile === undefined ||
    startTile === 'wall' ||
    (blockedMask !== undefined && blockedMask[startIdx] === 1)
  ) {
    return dist;
  }

  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  dist[startIdx] = 0;
  queue[tail++] = startIdx;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) break;
    const curDist = dist[cur] ?? -1;
    if (curDist >= maxDistance) continue;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);

    for (const d of CARDINAL_DIRS) {
      const nx = cx + d.x;
      const ny = cy + d.y;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1) continue;
      if (blockedMask !== undefined && blockedMask[nIdx] === 1) continue;
      const nt = tiles[nIdx];
      if (nt === undefined || nt === 'wall') continue;
      dist[nIdx] = curDist + 1;
      queue[tail++] = nIdx;
    }
  }

  return dist;
}

function buildJointTrapAndEliteMask(floor: DungeonFloor): Uint8Array {
  const mask = new Uint8Array(floor.width * floor.height);
  for (const trap of floor.traps ?? []) {
    if (!trap.triggered && !trap.disarmed) {
      mask[trap.pos.y * floor.width + trap.pos.x] = 1;
    }
  }
  for (const room of floor.rooms) {
    if (room.kind !== 'elite') continue;
    for (let y = room.y; y < room.y + room.height; y++) {
      for (let x = room.x; x < room.x + room.width; x++) {
        mask[y * floor.width + x] = 1;
      }
    }
  }
  return mask;
}

function assertStrictSecretRoomGeometry(
  floor: DungeonFloor,
  label: string,
): void {
  const secretRooms = floor.secretRooms ?? [];
  expect(secretRooms.length, `${label}: expected at most 1 secret room`).toBeLessThanOrEqual(1);
  const sr = secretRooms[0];
  if (sr === undefined) return;

  const { width, height, tiles, rooms } = floor;
  expect(sr.id, label).toBe(`secret-${floor.floorIndex}-0`);
  expect(sr.revealed, label).toBe(false);
  expect(sr.claimed, label).toBe(false);

  const cw = sr.crackedWallPos;
  expect(cw.x >= 1 && cw.x <= width - 2, `${label}: cw.x interior`).toBe(true);
  expect(cw.y >= 1 && cw.y <= height - 2, `${label}: cw.y interior`).toBe(true);
  const cwIdx = cw.y * width + cw.x;
  expect(tiles[cwIdx], `${label}: crackedWallPos must be wall`).toBe('wall');
  expect(
    rooms.some((r) => pointInRoom(cw, r)),
    `${label}: crackedWallPos outside all rooms`,
  ).toBe(false);

  expect(sr.chamberTiles.length, `${label}: non-empty chamber`).toBeGreaterThanOrEqual(1);
  const chamberSet = new Set<number>();
  for (const ct of sr.chamberTiles) {
    expect(ct.x >= 1 && ct.x <= width - 2, `${label}: ct.x interior`).toBe(true);
    expect(ct.y >= 1 && ct.y <= height - 2, `${label}: ct.y interior`).toBe(true);
    const idx = ct.y * width + ct.x;
    expect(chamberSet.has(idx), `${label}: duplicate chamber tile`).toBe(false);
    chamberSet.add(idx);
    expect(tiles[idx], `${label}: chamber tile must be floor`).toBe('floor');
    expect(
      rooms.some((r) => pointInRoom(ct, r)),
      `${label}: chamber tile outside all rooms`,
    ).toBe(false);
    expect(floor.visible[idx], `${label}: Turn-0 visible leak at (${ct.x},${ct.y})`).toBe(false);
    expect(floor.explored[idx], `${label}: Turn-0 explored leak at (${ct.x},${ct.y})`).toBe(false);
  }

  // Verify 8-way perimeter seal around every chamber tile (outside chamberTiles U {crackedWallPos}).
  for (const ct of sr.chamberTiles) {
    for (const d of OCTILE_DIRS) {
      const nx = ct.x + d.x;
      const ny = ct.y + d.y;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (chamberSet.has(nIdx) || nIdx === cwIdx) continue;
      expect(
        tiles[nIdx],
        `${label}: 8-way perimeter leak at (${nx},${ny}) adjacent to (${ct.x},${ct.y})`,
      ).toBe('wall');
      expect(
        rooms.some((r) => pointInRoom({ x: nx, y: ny }, r)),
        `${label}: 8-way perimeter overlaps room at (${nx},${ny})`,
      ).toBe(false);
    }
  }

  // Verify straight-wall entry: 1 main-graph walkable cardinal neighbor, 1 chamber cardinal neighbor, 2 wall flanks.
  const mainNeighbors: Point[] = [];
  const chamberNeighbors: Point[] = [];
  const wallNeighbors: Point[] = [];
  for (const d of CARDINAL_DIRS) {
    const np: Point = { x: cw.x + d.x, y: cw.y + d.y };
    const nIdx = np.y * width + np.x;
    if (chamberSet.has(nIdx)) {
      chamberNeighbors.push(np);
    } else if (tiles[nIdx] === 'wall') {
      wallNeighbors.push(np);
    } else {
      mainNeighbors.push(np);
    }
  }
  expect(mainNeighbors.length, `${label}: exactly 1 main-graph cardinal neighbor`).toBe(1);
  expect(chamberNeighbors.length, `${label}: exactly 1 chamber cardinal neighbor`).toBe(1);
  expect(wallNeighbors.length, `${label}: exactly 2 perpendicular wall flanks`).toBe(2);

  const mainEntry = mainNeighbors[0];
  const chamberEntry = chamberNeighbors[0];
  if (mainEntry !== undefined && chamberEntry !== undefined) {
    // Opposite sides across crackedWallPos (straight wall, never L-corner pinch).
    expect(mainEntry.x + chamberEntry.x, `${label}: opposite X across cw`).toBe(cw.x * 2);
    expect(mainEntry.y + chamberEntry.y, `${label}: opposite Y across cw`).toBe(cw.y * 2);
    const mainTile = tiles[mainEntry.y * width + mainEntry.x];
    expect(
      mainTile === 'floor' || mainTile === 'corridor',
      `${label}: mainEntry must be floor or corridor (got ${String(mainTile)})`,
    ).toBe(true);
    const eliteRooms = rooms.filter((r) => r.kind === 'elite');
    expect(
      eliteRooms.some((r) => pointInRoom(mainEntry, r)),
      `${label}: mainEntry cannot lie inside an elite room`,
    ).toBe(false);
  }

  // Verify pos is inside chamberTiles and achieves maximum Manhattan distance from crackedWallPos.
  let bestDist = -1;
  for (const ct of sr.chamberTiles) {
    const d = manhattan(ct, cw);
    if (d > bestDist) {
      bestDist = d;
    }
  }
  expect(
    chamberSet.has(sr.pos.y * width + sr.pos.x),
    `${label}: pos should lie inside chamberTiles`,
  ).toBe(true);
  expect(
    manhattan(sr.pos, cw),
    `${label}: pos should achieve farthest Manhattan distance from crackedWallPos`,
  ).toBe(bestDist);
}

describe('Track V4 Objective 1: Compact Step 9 single-doorway Vault & Sanctuary doorway guards', () => {
  it('never parks a compact Vault sentinel on a single-doorway Vault or Sanctuary sole entrance and prefers Shrine doorways before Sanctuary doorways', () => {
    const VAULT_ALERT_RADIUS = 9;
    const MAX_VAULT_ALERT_WALK_DIST = 13;

    const concreteRepros: readonly {
      readonly label: string;
      readonly seed: number;
      readonly config: DungeonConfig;
    }[] = [
      {
        label: '18x14 F3 legacy seed=2454907',
        seed: 2454907,
        config: {
          width: 18,
          height: 14,
          floorIndex: 3,
          useFloorProfile: false,
          includeSanctuary: true,
          includeVault: true,
        },
      },
      {
        label: '18x14 F5 profile seed=6518457',
        seed: 6518457,
        config: {
          width: 18,
          height: 14,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        },
      },
      {
        label: '18x14 F5 profile seed=16021257',
        seed: 16021257,
        config: {
          width: 18,
          height: 14,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        },
      },
      {
        label: '24x18 F2 profile single-doorway Vault+Sanctuary seed=6745307',
        seed: 6745307,
        config: {
          width: 24,
          height: 18,
          floorIndex: 2,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        },
      },
    ];

    let singleDoorVaultViolations = 0;
    let singleDoorSanctuaryViolations = 0;
    let avoidableSanctuaryOverShrine = 0;
    let totalCompactRelocations = 0;
    const samples: string[] = [];

    const checkCompactSeed = (
      label: string,
      seed: number,
      cfg: DungeonConfig,
    ): void => {
      const rngPre = createTestRng(seed);
      const rngPost = createTestRng(seed);
      const pre = generateDungeonFloor(rngPre, { ...cfg, includeVault: false });
      const post = generateDungeonFloor(rngPost, { ...cfg, includeVault: true });

      expect(rngPost.nextInt(0, 1_000_000), `${label}: zero RNG drift`).toBe(
        rngPre.nextInt(0, 1_000_000),
      );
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
      if (vaultRoom === undefined || spawnRoom === undefined || stairsRoom === undefined) {
        return;
      }

      const vaultDoorways = countRoomDoorways(post.tiles, post.width, post.height, vaultRoom);
      const sanctuaries = post.sanctuaries ?? [];
      const sancRooms = post.rooms.filter((r) =>
        sanctuaries.some((s) => pointInRoom(s.pos, r)),
      );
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
        totalCompactRelocations++;

        if (post.tiles[after.pos.y * post.width + after.pos.x] !== 'corridor') {
          continue;
        }

        if (vaultDoorways <= 1 && isOrthogonallyAdjacentToRoom(after.pos, vaultRoom)) {
          singleDoorVaultViolations++;
          if (samples.length < 10) {
            samples.push(`single-vault:${label}@(${after.pos.x},${after.pos.y})`);
          }
        }

        for (const sr of sancRooms) {
          if (!isOrthogonallyAdjacentToRoom(after.pos, sr)) continue;
          const sancDoorways = countRoomDoorways(post.tiles, post.width, post.height, sr);
          if (sancDoorways <= 1) {
            singleDoorSanctuaryViolations++;
            if (samples.length < 10) {
              samples.push(`single-sanc:${label}@(${after.pos.x},${after.pos.y})`);
            }
          }
        }

        if (sancRooms.some((r) => isOrthogonallyAdjacentToRoom(after.pos, r))) {
          // Verify no legal non-Sanctuary Shrine-doorway destination existed on `pre`.
          const distFromVault = computeBfsDistances(
            pre,
            vault.pos,
            undefined,
            MAX_VAULT_ALERT_WALK_DIST,
          );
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
            (e) =>
              !e.resolved && pre.tiles[e.pos.y * pre.width + e.pos.x] === 'corridor',
          ).length;
          const preserveAqueduct = cfg.useFloorProfile === true && cfg.floorIndex === 4;

          let hasShrineDoorDest = false;
          for (let eIdx = 0; eIdx < pre.encounters.length && !hasShrineDoorDest; eIdx++) {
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

            for (let y = 1; y < pre.height - 1 && !hasShrineDoorDest; y++) {
              for (let x = 1; x < pre.width - 1 && !hasShrineDoorDest; x++) {
                const ti = y * pre.width + x;
                const wd = distFromVault[ti] ?? -1;
                if (wd < 3 || wd > MAX_VAULT_ALERT_WALK_DIST) continue;
                if (occ[ti] !== 0 || (distFromSpawn[ti] ?? -1) < 5) continue;
                const p: Point = { x, y };
                if (manhattan(p, vault.pos) > VAULT_ALERT_RADIUS) continue;
                const tile = pre.tiles[ti];
                if (reqCorr ? tile !== 'corridor' : tile !== 'floor' && tile !== 'corridor') {
                  continue;
                }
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
                if (
                  pre.visible[ti] === true ||
                  manhattan(p, pre.playerPos) <= enc.aggroRadius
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
                if (
                  tile === 'corridor' &&
                  !isOrthogonallyAdjacentToRoom(p, spawnRoom) &&
                  !isOrthogonallyAdjacentToRoom(p, vaultRoom) &&
                  !sancRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r)) &&
                  shrineRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r))
                ) {
                  hasShrineDoorDest = true;
                }
              }
            }
          }

          if (hasShrineDoorDest) {
            avoidableSanctuaryOverShrine++;
            if (samples.length < 10) {
              samples.push(`sanc-over-shrine:${label}@(${after.pos.x},${after.pos.y})`);
            }
          }
        }
      }
    };

    for (const tc of concreteRepros) {
      checkCompactSeed(tc.label, tc.seed, tc.config);
    }

    for (const [w, h] of [
      [18, 14],
      [24, 18],
    ] as const) {
      for (let i = 0; i < 200; i++) {
        const seed = (i + 1) * 7919 + 17;
        const floorIndex = (i % 5) + 1;
        checkCompactSeed(`${w}x${h} seed=${seed} F${floorIndex}`, seed, {
          width: w,
          height: h,
          floorIndex,
          useFloorProfile: i >= 100,
          includeSanctuary: true,
          includeVault: true,
        });
      }
    }

    expect(totalCompactRelocations).toBeGreaterThanOrEqual(20);
    expect(
      {
        singleDoorVaultViolations,
        singleDoorSanctuaryViolations,
        avoidableSanctuaryOverShrine,
      },
      `Compact doorway guard failures: ${samples.join('; ')}`,
    ).toEqual({
      singleDoorVaultViolations: 0,
      singleDoorSanctuaryViolations: 0,
      avoidableSanctuaryOverShrine: 0,
    });

    // Direct regression proof for the single-doorway Vault + Sanctuary 'non_spawn' guard:
    // On 24x18 F2 profile seed=6745307, Room #2 contains both Vault and Sanctuary with
    // countRoomDoorways === 1, and corridor doorway (16, 6) meets every non-doorway
    // sentinel constraint (so pre-fix 'non_spawn' would park a sentinel on its sole entrance).
    const singleDoorCfg: DungeonConfig = {
      width: 24,
      height: 18,
      floorIndex: 2,
      useFloorProfile: true,
      includeSanctuary: true,
      includeVault: true,
    };
    const sdPre = generateDungeonFloor(createTestRng(6745307), {
      ...singleDoorCfg,
      includeVault: false,
    });
    const sdPost = generateDungeonFloor(createTestRng(6745307), singleDoorCfg);
    const sdVault = sdPost.vaults?.[0];
    const sdSanc = sdPost.sanctuaries?.[0];
    expect(sdVault).toBeDefined();
    expect(sdSanc).toBeDefined();
    if (sdVault !== undefined && sdSanc !== undefined) {
      const sdRoom = sdPost.rooms.find((r) => pointInRoom(sdVault.pos, r));
      expect(sdRoom).toBeDefined();
      if (sdRoom !== undefined) {
        expect(pointInRoom(sdSanc.pos, sdRoom)).toBe(true);
        expect(countRoomDoorways(sdPost.tiles, sdPost.width, sdPost.height, sdRoom)).toBe(1);
        const doorwayTile: Point = { x: 16, y: 6 };
        const doorIdx = doorwayTile.y * sdPost.width + doorwayTile.x;
        expect(sdPre.tiles[doorIdx]).toBe('corridor');
        expect(isOrthogonallyAdjacentToRoom(doorwayTile, sdRoom)).toBe(true);
        expect(sdPre.visible[doorIdx]).toBe(false);
        expect(manhattan(doorwayTile, sdVault.pos)).toBeLessThanOrEqual(VAULT_ALERT_RADIUS);
        expect(manhattan(doorwayTile, sdSanc.pos)).toBeGreaterThanOrEqual(3);
        expect(
          sdPost.encounters.some(
            (e) =>
              !e.resolved &&
              e.pos.x === doorwayTile.x &&
              e.pos.y === doorwayTile.y,
          ),
        ).toBe(false);
      }
    }
  });
});

describe('Track V4 Objective 2: Step 9.7 opt-in breakable-wall secret room generation', () => {
  it('omits secretRooms with zero RNG drift when includeSecretRoom is omitted or false', () => {
    for (let i = 0; i < 30; i++) {
      const seed = (i + 1) * 4099 + 11;
      const floorIndex = (i % 5) + 1;
      const useFloorProfile = i >= 15;
      const baseCfg: DungeonConfig = {
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
        includeTraps: true,
      };

      const rngOmitted = createTestRng(seed);
      const rngFalse = createTestRng(seed);
      const floorOmitted = generateDungeonFloor(rngOmitted, baseCfg);
      const floorFalse = generateDungeonFloor(rngFalse, {
        ...baseCfg,
        includeSecretRoom: false,
      });

      expect(floorOmitted.secretRooms).toBeUndefined();
      expect(floorFalse.secretRooms).toBeUndefined();
      expect(JSON.stringify(floorFalse)).toBe(JSON.stringify(floorOmitted));
      expect(rngFalse.nextInt(0, 1_000_000)).toBe(rngOmitted.nextInt(0, 1_000_000));
    }
  });

  it('preserves 100% bit-identical toggle parity and zero extra RNG calls between includeSecretRoom false and true', () => {
    const configs: readonly {
      readonly width: number;
      readonly height: number;
      readonly count: number;
    }[] = [
      { width: 44, height: 28, count: 60 },
      { width: 18, height: 14, count: 30 },
    ];

    let placedInParitySweep = 0;

    for (const { width, height, count } of configs) {
      for (const useFloorProfile of [false, true]) {
        for (let i = 0; i < count; i++) {
          const floorIndex = (i % 5) + 1;
          const seed =
            (i + 1) * 9973 +
            floorIndex * 131 +
            width * 17 +
            (useFloorProfile ? 70000 : 0);
          const sharedCfg: DungeonConfig = {
            width,
            height,
            floorIndex,
            useFloorProfile,
            includeSanctuary: true,
            includeVault: true,
            includeAltar: true,
            includeEliteTrial: true,
            includeTraps: true,
          };

          const rngOff = createTestRng(seed);
          const rngOn = createTestRng(seed);
          const rngReplay = createTestRng(seed);

          const offFloor = generateDungeonFloor(rngOff, {
            ...sharedCfg,
            includeSecretRoom: false,
          });
          const onFloor = generateDungeonFloor(rngOn, {
            ...sharedCfg,
            includeSecretRoom: true,
          });
          const replayFloor = generateDungeonFloor(rngReplay, {
            ...sharedCfg,
            includeSecretRoom: true,
          });

          // Zero extra RNG calls even when includeSecretRoom === true.
          expect(rngOn.nextInt(0, 1_000_000)).toBe(rngOff.nextInt(0, 1_000_000));
          // Exact deterministic replay.
          expect(JSON.stringify(replayFloor)).toBe(JSON.stringify(onFloor));
          expect(Array.isArray(onFloor.secretRooms)).toBe(true);

          // Bit-identical non-secret-room state across every layer.
          expect(onFloor.rooms).toEqual(offFloor.rooms);
          expect(onFloor.encounters).toEqual(offFloor.encounters);
          expect(onFloor.shrines).toEqual(offFloor.shrines);
          expect(onFloor.sanctuaries).toEqual(offFloor.sanctuaries);
          expect(onFloor.vaults).toEqual(offFloor.vaults);
          expect(onFloor.altars).toEqual(offFloor.altars);
          expect(onFloor.eliteTrials).toEqual(offFloor.eliteTrials);
          expect(onFloor.traps).toEqual(offFloor.traps);
          expect(onFloor.playerPos).toEqual(offFloor.playerPos);
          expect(onFloor.stairsPos).toEqual(offFloor.stairsPos);
          expect(onFloor.visible).toEqual(offFloor.visible);
          expect(onFloor.explored).toEqual(offFloor.explored);

          // FOV matches fresh shadowcast on final carved tiles.
          const recomputedVisible = computeVisible(
            onFloor.width,
            onFloor.height,
            onFloor.tiles,
            onFloor.playerPos,
            onFloor.visionRadius,
          );
          expect(onFloor.visible).toEqual(recomputedVisible);

          // Tiles differ ONLY on chamberTiles (previously 'wall' -> now 'floor').
          const chamberSet = new Set<number>();
          for (const sr of onFloor.secretRooms ?? []) {
            placedInParitySweep++;
            for (const ct of sr.chamberTiles) {
              chamberSet.add(ct.y * width + ct.x);
            }
          }
          for (let ti = 0; ti < offFloor.tiles.length; ti++) {
            if (chamberSet.has(ti)) {
              expect(offFloor.tiles[ti]).toBe('wall');
              expect(onFloor.tiles[ti]).toBe('floor');
            } else {
              expect(onFloor.tiles[ti]).toBe(offFloor.tiles[ti]);
            }
          }
        }
      }
    }

    expect(placedInParitySweep).toBeGreaterThanOrEqual(110);
  });

  it('passes 1,000-seed sweep (500 legacy + 500 five-floor profiles, Floors 1..5, all features) with >= 95% placement, all 3 kinds, shape diversity, 8-way seal, and 100% validation before/after reveal & claim', () => {
    const totalFloors = 1000;
    let placedCount = 0;
    let cozyChamberCount = 0;
    let square2x2Count = 0;
    let wide2x3Count = 0;
    let deep3x2Count = 0;
    let turn0FovLeaks = 0;
    let revealReachFailures = 0;
    let safeBypassFailures = 0;
    let walkInChecked = 0;

    const kindCountsByFloor: Record<number, Record<SecretRoomKind, number>> = {
      1: { relic_cache: 0, shrine_alcove: 0, lore_vault: 0 },
      2: { relic_cache: 0, shrine_alcove: 0, lore_vault: 0 },
      3: { relic_cache: 0, shrine_alcove: 0, lore_vault: 0 },
      4: { relic_cache: 0, shrine_alcove: 0, lore_vault: 0 },
      5: { relic_cache: 0, shrine_alcove: 0, lore_vault: 0 },
    };

    for (let i = 0; i < totalFloors; i++) {
      const useFloorProfile = i >= 500;
      const localIdx = i % 500;
      const floorIndex = (localIdx % 5) + 1;
      const seed = (localIdx + 1) * 7919 + 17 + (useFloorProfile ? 100003 : 0);
      const label = `${useFloorProfile ? 'profile' : 'legacy'} F${floorIndex} seed=${seed}`;

      const floor = generateDungeonFloor(createTestRng(seed), {
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
        includeTraps: true,
        includeSecretRoom: true,
      });

      const valOpts = useFloorProfile ? { requireBossHall: true } : undefined;
      const preVal = validateDungeonFloor(floor, valOpts);
      expect(preVal.errors, `${label} pre-reveal`).toEqual([]);

      assertStrictSecretRoomGeometry(floor, label);

      const sr = floor.secretRooms?.[0];
      if (sr === undefined) {
        continue;
      }

      placedCount++;
      if (sr.chamberTiles.length >= 4) {
        cozyChamberCount++;
      }

      // Track cozy silhouette variety (2x2 square vs wide 2-deep x 3-span vs deep 3-deep x 2-span).
      let minX = Number.MAX_SAFE_INTEGER;
      let maxX = -1;
      let minY = Number.MAX_SAFE_INTEGER;
      let maxY = -1;
      for (const ct of sr.chamberTiles) {
        if (ct.x < minX) minX = ct.x;
        if (ct.x > maxX) maxX = ct.x;
        if (ct.y < minY) minY = ct.y;
        if (ct.y > maxY) maxY = ct.y;
      }
      const chamberW = maxX - minX + 1;
      const chamberH = maxY - minY + 1;
      if (chamberW === 2 && chamberH === 2) {
        square2x2Count++;
      } else if (
        (chamberW === 2 && chamberH === 3) ||
        (chamberW === 3 && chamberH === 2)
      ) {
        // Measure depth along entry axis (crackedWallPos -> chamber center).
        const cw = sr.crackedWallPos;
        const horizontalEntry = cw.x < minX || cw.x > maxX;
        const depth = horizontalEntry ? chamberW : chamberH;
        if (depth === 3) {
          deep3x2Count++;
        } else {
          wide2x3Count++;
        }
      }

      const floorKinds = kindCountsByFloor[floorIndex];
      if (floorKinds !== undefined) {
        floorKinds[sr.kind] = (floorKinds[sr.kind] ?? 0) + 1;
      }

      for (const ct of sr.chamberTiles) {
        const idx = ct.y * floor.width + ct.x;
        if (floor.visible[idx] === true || floor.explored[idx] === true) {
          turn0FovLeaks++;
        }
      }

      // Reveal by crackedWallPos and validate post-reveal state.
      const rev = revealSecretRoom(floor, sr.crackedWallPos);
      expect(rev.revealed, `${label} revealSecretRoom`).toBe(true);
      expect(rev.secretRoomId, `${label} revealSecretRoom id`).toBe(sr.id);
      const revVal = validateDungeonFloor(rev.floor, valOpts);
      expect(revVal.errors, `${label} post-reveal`).toEqual([]);

      // Verify full reachability AND joint trap-free + non-elite reachability of all chamber tiles after reveal.
      const fullDist = computeBfsDistances(rev.floor, rev.floor.playerPos);
      const jointMask = buildJointTrapAndEliteMask(rev.floor);
      const safeDist = computeBfsDistances(rev.floor, rev.floor.playerPos, jointMask);

      for (const ct of sr.chamberTiles) {
        const idx = ct.y * rev.floor.width + ct.x;
        if ((fullDist[idx] ?? -1) < 0) {
          revealReachFailures++;
        }
        if ((safeDist[idx] ?? -1) < 0) {
          safeBypassFailures++;
        }
      }

      // Claim reward and validate post-claim state.
      const claimed = markSecretRoomClaimed(rev.floor, sr.id);
      expect(claimed.secretRooms?.[0]?.claimed, `${label} claimed`).toBe(true);
      const claimVal = validateDungeonFloor(claimed, valOpts);
      expect(claimVal.errors, `${label} post-claim`).toEqual([]);

      // Walk-in lifecycle verification on a deterministic subset (every 50th seed).
      if (i % 50 === 0) {
        let dirToPos: Direction | undefined;
        let adjacentTile: Point | undefined;
        const dirChecks: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
          { dir: 'up', dx: 0, dy: 1 },
          { dir: 'down', dx: 0, dy: -1 },
          { dir: 'left', dx: 1, dy: 0 },
          { dir: 'right', dx: -1, dy: 0 },
        ];
        for (const dc of dirChecks) {
          const cand: Point = { x: sr.pos.x + dc.dx, y: sr.pos.y + dc.dy };
          const cTile = rev.floor.tiles[cand.y * rev.floor.width + cand.x];
          if (cTile !== undefined && cTile !== 'wall') {
            dirToPos = dc.dir;
            adjacentTile = cand;
            break;
          }
        }
        expect(dirToPos, `${label}: walkable neighbor of sr.pos`).toBeDefined();
        expect(adjacentTile, `${label}: adjacent tile`).toBeDefined();
        if (dirToPos !== undefined && adjacentTile !== undefined) {
          const positioned = updateFloorVisibility({
            ...rev.floor,
            playerPos: adjacentTile,
          });
          const moveRes = movePlayer(positioned, dirToPos);
          expect(moveRes.moved, `${label}: step onto secret pos`).toBe(true);
          expect(moveRes.outcome, `${label}: movePlayer outcome secret`).toBe('secret');
          expect(moveRes.secretRoomId, `${label}: secretRoomId`).toBe(sr.id);
          walkInChecked++;
        }
      }
    }

    const placementRate = placedCount / totalFloors;
    expect(placementRate, `placementRate=${placementRate.toFixed(4)} (${placedCount}/${totalFloors})`).toBeGreaterThanOrEqual(0.95);
    expect(cozyChamberCount / placedCount).toBeGreaterThanOrEqual(0.8);
    expect(square2x2Count, '2x2 cozy square variety').toBeGreaterThanOrEqual(150);
    expect(wide2x3Count, 'wide 2x3/3x2 alcove variety').toBeGreaterThanOrEqual(150);
    expect(deep3x2Count, 'deep 3x2/2x3 vault variety').toBeGreaterThanOrEqual(150);
    expect(turn0FovLeaks).toBe(0);
    expect(revealReachFailures).toBe(0);
    expect(safeBypassFailures).toBe(0);
    expect(walkInChecked).toBeGreaterThanOrEqual(15);

    // Every floor 1..5 must cleanly surface all 3 SecretRoomKind values.
    for (let f = 1; f <= 5; f++) {
      const counts = kindCountsByFloor[f];
      expect(counts, `floor ${f} counts`).toBeDefined();
      if (counts !== undefined) {
        expect(counts.relic_cache, `F${f} relic_cache`).toBeGreaterThanOrEqual(20);
        expect(counts.shrine_alcove, `F${f} shrine_alcove`).toBeGreaterThanOrEqual(20);
        expect(counts.lore_vault, `F${f} lore_vault`).toBeGreaterThanOrEqual(20);
      }
    }
  });

  it('handles compact (18x14, 24x18), asymmetric/large (44x14, 18x28, 120x80), and degenerate RNGs (zeroRng, maxRng, midRng) cleanly', () => {
    // Compact 18x14 & 24x18 sweeps (200 floors total).
    let compactPlaced = 0;
    for (const [width, height] of [
      [18, 14],
      [24, 18],
    ] as const) {
      for (let i = 0; i < 100; i++) {
        const floorIndex = (i % 5) + 1;
        const useFloorProfile = i >= 50;
        const seed = (i + 1) * 5381 + width * 97 + floorIndex * 13;
        const label = `compact ${width}x${height} F${floorIndex} seed=${seed}`;
        const rngOff = createTestRng(seed);
        const rngOn = createTestRng(seed);
        const cfg: DungeonConfig = {
          width,
          height,
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        };
        generateDungeonFloor(rngOff, { ...cfg, includeSecretRoom: false });
        const floor = generateDungeonFloor(rngOn, { ...cfg, includeSecretRoom: true });

        expect(rngOn.nextInt(0, 1_000_000), `${label}: zero RNG drift`).toBe(
          rngOff.nextInt(0, 1_000_000),
        );
        const valOpts = useFloorProfile ? { requireBossHall: true } : undefined;
        expect(validateDungeonFloor(floor, valOpts).errors, `${label} pre`).toEqual([]);
        assertStrictSecretRoomGeometry(floor, label);

        const sr = floor.secretRooms?.[0];
        if (sr !== undefined) {
          compactPlaced++;
          const rev = revealSecretRoom(floor, sr.crackedWallPos);
          expect(rev.revealed, `${label} reveal`).toBe(true);
          expect(validateDungeonFloor(rev.floor, valOpts).errors, `${label} rev`).toEqual([]);
          const claimed = markSecretRoomClaimed(rev.floor, sr.id);
          expect(validateDungeonFloor(claimed, valOpts).errors, `${label} claim`).toEqual([]);
        }
      }
    }
    expect(compactPlaced).toBeGreaterThanOrEqual(80);

    // Degenerate RNGs + asymmetric / maximum dimensions.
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
      [18, 14],
      [24, 18],
      [44, 14],
      [18, 28],
      [120, 80],
    ];

    for (const [name, makeRng] of [
      ['zero', zeroRng],
      ['max', maxRng],
      ['mid', midRng],
    ] as const) {
      for (const [width, height] of dims) {
        for (const useFloorProfile of [false, true]) {
          for (const floorIndex of [1, 3, 5] as const) {
            const label = `${name}Rng ${width}x${height} F${floorIndex} profile=${String(useFloorProfile)}`;
            const floor = generateDungeonFloor(makeRng(), {
              width,
              height,
              floorIndex,
              useFloorProfile,
              includeSanctuary: true,
              includeVault: true,
              includeAltar: true,
              includeEliteTrial: true,
              includeTraps: true,
              includeSecretRoom: true,
            });
            const valOpts = useFloorProfile ? { requireBossHall: true } : undefined;
            expect(validateDungeonFloor(floor, valOpts).errors, `${label} pre`).toEqual([]);
            assertStrictSecretRoomGeometry(floor, label);

            const sr = floor.secretRooms?.[0];
            if (sr !== undefined) {
              const rev = revealSecretRoom(floor, sr.id);
              expect(rev.revealed, `${label} rev`).toBe(true);
              expect(validateDungeonFloor(rev.floor, valOpts).errors, `${label} rev`).toEqual([]);
              const claimed = markSecretRoomClaimed(rev.floor, sr.id);
              expect(validateDungeonFloor(claimed, valOpts).errors, `${label} claim`).toEqual([]);
            }
          }
        }
      }
    }
  });

  it('integrates cleanly with 4F Corrode Tide, 3F Patrol Lanterns, findPath, renderDungeonAscii, and extreme configs', () => {
    let f4Checked = 0;
    let f3Checked = 0;

    // 1. 4F Corrode Tide & 3F Patrol Lanterns across standard (44x28) and compact (24x18, 18x14) floors.
    for (const [width, height, perDim] of [
      [44, 28, 40],
      [24, 18, 25],
      [18, 14, 25],
    ] as const) {
      for (let i = 0; i < perDim; i++) {
        const seed = (i + 1) * 6151 + width * 43 + height * 19;

        // 4F Corrode Tide
        const f4 = generateDungeonFloor(createTestRng(seed), {
          width,
          height,
          floorIndex: 4,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
          includeSecretRoom: true,
        });
        expect(validateDungeonFloor(f4, { requireBossHall: true }).errors).toEqual([]);
        const sr4 = f4.secretRooms?.[0];
        if (sr4 !== undefined) {
          f4Checked++;
          const tidePre = buildCorrodeTideMask(f4);
          const cwIdx4 = sr4.crackedWallPos.y * width + sr4.crackedWallPos.x;
          expect(tidePre[cwIdx4], `F4 ${width}x${height} seed=${seed}: cw dry pre`).toBe(false);
          const chamberSet4 = new Set<number>();
          for (const ct of sr4.chamberTiles) {
            const cIdx = ct.y * width + ct.x;
            chamberSet4.add(cIdx);
            expect(tidePre[cIdx], `F4 ${width}x${height} seed=${seed}: chamber dry pre`).toBe(false);
          }

          // Dry + trap-free + non-elite reachability to main-side threshold neighbor before reveal.
          const safeDryPre = buildJointTrapAndEliteMask(f4);
          for (let k = 0; k < tidePre.length; k++) {
            if (tidePre[k] === true) safeDryPre[k] = 1;
          }
          const distPre4 = computeBfsDistances(f4, f4.playerPos, safeDryPre);
          let hasSafeDryThreshold = false;
          for (const d of CARDINAL_DIRS) {
            const nx = sr4.crackedWallPos.x + d.x;
            const ny = sr4.crackedWallPos.y + d.y;
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
            const nIdx = ny * width + nx;
            if (!chamberSet4.has(nIdx) && (distPre4[nIdx] ?? -1) >= 0) {
              hasSafeDryThreshold = true;
              break;
            }
          }
          expect(
            hasSafeDryThreshold,
            `F4 ${width}x${height} seed=${seed}: dry+safe threshold pre-reveal`,
          ).toBe(true);

          // Pathfinding & ASCII before reveal.
          expect(findPath(f4, f4.playerPos, sr4.pos)).toBeNull();
          const asciiPreLines = renderDungeonAscii(f4, 'full').split('\n');
          expect(asciiPreLines[sr4.crackedWallPos.y]?.[sr4.crackedWallPos.x]).toBe('?');

          // Post-reveal Corrode Tide, pathfinding, and ASCII checks.
          const rev4 = revealSecretRoom(f4, sr4.crackedWallPos);
          expect(rev4.revealed).toBe(true);
          const tideRev = buildCorrodeTideMask(rev4.floor);
          expect(tideRev[cwIdx4], `F4 ${width}x${height} seed=${seed}: cw dry rev`).toBe(false);
          for (const ct of sr4.chamberTiles) {
            expect(tideRev[ct.y * width + ct.x], `F4 chamber dry rev`).toBe(false);
          }
          const safeDryRev = buildJointTrapAndEliteMask(rev4.floor);
          for (let k = 0; k < tideRev.length; k++) {
            if (tideRev[k] === true) safeDryRev[k] = 1;
          }
          const distRev4 = computeBfsDistances(rev4.floor, rev4.floor.playerPos, safeDryRev);
          expect(distRev4[sr4.pos.y * width + sr4.pos.x] ?? -1).toBeGreaterThanOrEqual(0);
          const safePath = findPath(rev4.floor, rev4.floor.playerPos, sr4.pos, {
            avoidTraps: true,
          });
          expect(safePath).not.toBeNull();
          const asciiRevLines = renderDungeonAscii(rev4.floor, 'full').split('\n');
          expect(asciiRevLines[sr4.pos.y]?.[sr4.pos.x]).toBe('?');
        }

        // 3F Patrol Lanterns
        const f3 = generateDungeonFloor(createTestRng(seed), {
          width,
          height,
          floorIndex: 3,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
          includeSecretRoom: true,
        });
        expect(validateDungeonFloor(f3, { requireBossHall: true }).errors).toEqual([]);
        const sr3 = f3.secretRooms?.[0];
        if (sr3 !== undefined) {
          f3Checked++;
          const chamberSet3 = new Set<number>(
            sr3.chamberTiles.map((ct) => ct.y * width + ct.x),
          );
          const lanternsPre = createPatrolLanterns(f3);
          for (const lantern of lanternsPre) {
            for (const pt of lantern.route) {
              expect(
                chamberSet3.has(pt.y * width + pt.x),
                `F3 ${width}x${height} seed=${seed}: lantern route avoids unrevealed chamber`,
              ).toBe(false);
            }
          }
          const illuminated = applyPatrolLanternVisibility(f3, lanternsPre);
          for (const ct of sr3.chamberTiles) {
            const cIdx = ct.y * width + ct.x;
            expect(illuminated.visible[cIdx], `F3 lantern FOV leak`).toBe(false);
            expect(illuminated.explored[cIdx], `F3 lantern explored leak`).toBe(false);
          }

          const rev3 = revealSecretRoom(f3, sr3.id);
          expect(rev3.revealed).toBe(true);
          const lanternsRev = createPatrolLanterns(rev3.floor);
          for (const lantern of lanternsRev) {
            const anchor = lantern.route[0];
            if (anchor !== undefined) {
              expect(
                anchor.x === sr3.pos.x && anchor.y === sr3.pos.y,
                `F3 lantern anchor avoids secret pos`,
              ).toBe(false);
            }
          }
        }
      }
    }

    expect(f4Checked).toBeGreaterThanOrEqual(80);
    expect(f3Checked).toBeGreaterThanOrEqual(80);

    // 2. Extreme configs: low targetRooms, out-of-range/NaN floorIndex, and extreme visionRadius (1 and 30).
    const extremeConfigs: readonly DungeonConfig[] = [
      { targetRooms: 1, floorIndex: 1 },
      { targetRooms: 2, floorIndex: 2 },
      { targetRooms: 3, width: 18, height: 14, floorIndex: 3 },
      { width: 18, height: 14, floorIndex: 0 },
      { width: 18, height: 14, floorIndex: -3 },
      { width: 18, height: 14, floorIndex: 99 },
      { width: 18, height: 14, floorIndex: 2.7 },
      { width: 18, height: 14, floorIndex: Number.NaN },
      { width: 44, height: 28, visionRadius: 1, floorIndex: 1 },
      { width: 44, height: 28, visionRadius: 30, floorIndex: 1 },
      { width: 18, height: 14, visionRadius: 30, floorIndex: 2 },
    ];

    for (let ci = 0; ci < extremeConfigs.length; ci++) {
      const baseCfg = extremeConfigs[ci];
      if (baseCfg === undefined) continue;
      for (let s = 1; s <= 5; s++) {
        const seed = s * 1337 + ci * 97;
        const cfg: DungeonConfig = {
          ...baseCfg,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        };
        const rngOff = createTestRng(seed);
        const rngOn = createTestRng(seed);
        generateDungeonFloor(rngOff, { ...cfg, includeSecretRoom: false });
        const floor = generateDungeonFloor(rngOn, { ...cfg, includeSecretRoom: true });

        expect(rngOn.nextInt(0, 1_000_000)).toBe(rngOff.nextInt(0, 1_000_000));
        expect(validateDungeonFloor(floor).errors, `extreme ci=${ci} s=${s}`).toEqual([]);
        assertStrictSecretRoomGeometry(floor, `extreme ci=${ci} s=${s}`);

        // Even at extreme visionRadius=30, FOV matches fresh shadowcast with 0 secret chamber leaks.
        expect(floor.visible).toEqual(
          computeVisible(
            floor.width,
            floor.height,
            floor.tiles,
            floor.playerPos,
            floor.visionRadius,
          ),
        );

        const sr = floor.secretRooms?.[0];
        if (sr !== undefined) {
          const rev = revealSecretRoom(floor, sr.crackedWallPos);
          expect(rev.revealed).toBe(true);
          expect(validateDungeonFloor(rev.floor).errors).toEqual([]);
          const claimed = markSecretRoomClaimed(rev.floor, sr.id);
          expect(validateDungeonFloor(claimed).errors).toEqual([]);
        }
      }
    }
  });
});

describe('Track X2 RED/GREEN regressions: Defects #1 and #2', () => {
  it('Defect #1 & #2: eliminates secret-room monoculture, fixed top-left rewardPos bias, occupied/ambush approach tiles, and spawn-room/Turn-0 freebies across 1,000 standard 44x28 floors', () => {
    const totalFloors = 1000;
    let placedCount = 0;
    let corridorEntryCount = 0;
    let roomEntryCount = 0;
    let earlyMidCount = 0;
    let midCount = 0;
    let deepCount = 0;
    let inIdealBandCount = 0;
    let tiedRewardChamberCount = 0;
    let topLeftRewardCount = 0;
    let nonTopLeftRewardCount = 0;
    let leftHalfCount = 0;
    let rightHalfCount = 0;

    let spawnRoomEntryCount = 0;
    let spawnAdjOrShortCorridorCount = 0;
    let turn0VisibleCount = 0;
    let occupiedApproachCount = 0;
    let pointBlankAmbushCount = 0;

    for (let i = 0; i < totalFloors; i++) {
      const useFloorProfile = i >= 500;
      const localIdx = i % 500;
      const floorIndex = (localIdx % 5) + 1;
      const seed = (localIdx + 1) * 7919 + 17 + (useFloorProfile ? 100003 : 0);
      const label = `${useFloorProfile ? 'profile' : 'legacy'} F${floorIndex} seed=${seed}`;

      const rngOff = createTestRng(seed);
      const rngOn = createTestRng(seed);
      const cfg: DungeonConfig = {
        width: 44,
        height: 28,
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
        includeTraps: true,
      };
      const offFloor = generateDungeonFloor(rngOff, { ...cfg, includeSecretRoom: false });
      const floor = generateDungeonFloor(rngOn, { ...cfg, includeSecretRoom: true });

      expect(rngOn.nextInt(0, 1_000_000), `${label}: zero extra RNG`).toBe(
        rngOff.nextInt(0, 1_000_000),
      );
      expect(floor.encounters, `${label}: encounters parity`).toEqual(offFloor.encounters);
      expect(floor.playerPos, `${label}: playerPos parity`).toEqual(offFloor.playerPos);
      expect(
        validateDungeonFloor(
          floor,
          useFloorProfile ? { requireBossHall: true } : undefined,
        ).errors,
        label,
      ).toEqual([]);

      const sr = floor.secretRooms?.[0];
      if (sr === undefined) {
        continue;
      }
      placedCount++;

      const cw = sr.crackedWallPos;
      if (cw.x < floor.width / 2) {
        leftHalfCount++;
      } else {
        rightHalfCount++;
      }
      const cwIdx = cw.y * floor.width + cw.x;
      if (floor.visible[cwIdx] === true) {
        turn0VisibleCount++;
      }

      const chamberSet = new Set<number>(
        sr.chamberTiles.map((ct) => ct.y * floor.width + ct.x),
      );
      let mainEntry: Point | undefined;
      for (const d of CARDINAL_DIRS) {
        const np: Point = { x: cw.x + d.x, y: cw.y + d.y };
        const nIdx = np.y * floor.width + np.x;
        const nt = floor.tiles[nIdx];
        if (!chamberSet.has(nIdx) && nt !== undefined && nt !== 'wall') {
          mainEntry = np;
          break;
        }
      }
      expect(mainEntry, `${label}: mainEntry`).toBeDefined();
      if (mainEntry === undefined) {
        continue;
      }

      const mainIdx = mainEntry.y * floor.width + mainEntry.x;
      const mainTile = floor.tiles[mainIdx];
      const mainRoom = floor.rooms.find((r) => pointInRoom(mainEntry, r));
      const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');

      if (mainRoom !== undefined && mainTile === 'floor') {
        roomEntryCount++;
      } else if (mainTile === 'corridor') {
        corridorEntryCount++;
      }

      if (spawnRoom !== undefined && mainRoom !== undefined && mainRoom.id === spawnRoom.id) {
        spawnRoomEntryCount++;
      }

      const distFromSpawn = computeBfsDistances(floor, floor.playerPos);
      let maxWalkDist = 0;
      for (let k = 0; k < distFromSpawn.length; k++) {
        const d = distFromSpawn[k] ?? -1;
        if (d > maxWalkDist) {
          maxWalkDist = d;
        }
      }
      const walkDist = distFromSpawn[mainIdx] ?? 0;
      if (
        walkDist < 5 ||
        (spawnRoom !== undefined &&
          mainRoom === undefined &&
          isOrthogonallyAdjacentToRoom(mainEntry, spawnRoom))
      ) {
        spawnAdjOrShortCorridorCount++;
      }

      if (maxWalkDist > 0) {
        const ratio = walkDist / maxWalkDist;
        if (ratio >= 0.3 && ratio < 0.45) {
          earlyMidCount++;
        } else if (ratio >= 0.45 && ratio < 0.65) {
          midCount++;
        } else if (ratio >= 0.65 && ratio <= 0.85) {
          deepCount++;
        }
        const minIdeal = Math.max(5, Math.floor(maxWalkDist * 0.3));
        const maxIdeal = Math.max(minIdeal, Math.ceil(maxWalkDist * 0.85));
        if (walkDist >= minIdeal && walkDist <= maxIdeal) {
          inIdealBandCount++;
        }
      }

      const occupiedMain =
        (mainEntry.x === floor.playerPos.x && mainEntry.y === floor.playerPos.y) ||
        (mainEntry.x === floor.stairsPos.x && mainEntry.y === floor.stairsPos.y) ||
        floor.shrines.some((s) => s.pos.x === mainEntry.x && s.pos.y === mainEntry.y) ||
        (floor.sanctuaries ?? []).some(
          (s) => s.pos.x === mainEntry.x && s.pos.y === mainEntry.y,
        ) ||
        (floor.vaults ?? []).some(
          (v) => v.pos.x === mainEntry.x && v.pos.y === mainEntry.y,
        ) ||
        (floor.altars ?? []).some(
          (a) => a.pos.x === mainEntry.x && a.pos.y === mainEntry.y,
        ) ||
        (floor.eliteTrials ?? []).some(
          (t) => t.pos.x === mainEntry.x && t.pos.y === mainEntry.y,
        ) ||
        (floor.traps ?? []).some(
          (t) => t.pos.x === mainEntry.x && t.pos.y === mainEntry.y,
        ) ||
        floor.encounters.some(
          (e) => !e.resolved && e.pos.x === mainEntry.x && e.pos.y === mainEntry.y,
        );
      if (occupiedMain) {
        occupiedApproachCount++;
      }

      let minEncDist = 99;
      for (const enc of floor.encounters) {
        if (enc.resolved) continue;
        const d = manhattan(mainEntry, enc.pos);
        if (d < minEncDist) {
          minEncDist = d;
        }
      }
      if (minEncDist < 2) {
        pointBlankAmbushCount++;
      }

      // Check rewardPos tie-breaking variety on symmetric chambers with >= 2 max-distance tiles.
      let maxRewardDist = -1;
      for (const ct of sr.chamberTiles) {
        const d = manhattan(ct, cw);
        if (d > maxRewardDist) {
          maxRewardDist = d;
        }
      }
      const maxDistTiles = sr.chamberTiles.filter(
        (ct) => manhattan(ct, cw) === maxRewardDist,
      );
      expect(
        maxDistTiles.some((ct) => ct.x === sr.pos.x && ct.y === sr.pos.y),
        `${label}: sr.pos must achieve maxRewardDist`,
      ).toBe(true);
      if (maxDistTiles.length >= 2) {
        tiedRewardChamberCount++;
        let topLeft = maxDistTiles[0];
        for (const ct of maxDistTiles) {
          if (
            topLeft === undefined ||
            ct.y < topLeft.y ||
            (ct.y === topLeft.y && ct.x < topLeft.x)
          ) {
            topLeft = ct;
          }
        }
        if (
          topLeft !== undefined &&
          sr.pos.x === topLeft.x &&
          sr.pos.y === topLeft.y
        ) {
          topLeftRewardCount++;
        } else {
          nonTopLeftRewardCount++;
        }
      }
    }

    const summary = JSON.stringify({
      placedCount,
      corridorEntryCount,
      roomEntryCount,
      earlyMidCount,
      midCount,
      deepCount,
      inIdealBandCount,
      tiedRewardChamberCount,
      topLeftRewardCount,
      nonTopLeftRewardCount,
      leftHalfCount,
      rightHalfCount,
      spawnRoomEntryCount,
      spawnAdjOrShortCorridorCount,
      turn0VisibleCount,
      occupiedApproachCount,
      pointBlankAmbushCount,
    });

    expect(placedCount, `summary=${summary}`).toBeGreaterThanOrEqual(980);
    expect(inIdealBandCount / placedCount, `ideal band summary=${summary}`).toBeGreaterThanOrEqual(0.95);
    expect(leftHalfCount / placedCount, `left-half spatial balance summary=${summary}`).toBeGreaterThanOrEqual(0.4);
    expect(rightHalfCount / placedCount, `right-half spatial balance summary=${summary}`).toBeGreaterThanOrEqual(0.4);
    expect(corridorEntryCount / placedCount, `corridor share summary=${summary}`).toBeGreaterThanOrEqual(0.2);
    expect(roomEntryCount / placedCount, `room share summary=${summary}`).toBeGreaterThanOrEqual(0.45);
    expect(earlyMidCount, `early-mid [0.30..0.45) summary=${summary}`).toBeGreaterThanOrEqual(100);
    expect(midCount, `mid [0.45..0.65) summary=${summary}`).toBeGreaterThanOrEqual(200);
    expect(deepCount, `deep [0.65..0.85] summary=${summary}`).toBeGreaterThanOrEqual(100);
    expect(tiedRewardChamberCount, `tied chambers summary=${summary}`).toBeGreaterThanOrEqual(100);
    expect(nonTopLeftRewardCount / tiedRewardChamberCount, `non-top-left rewardPos share summary=${summary}`).toBeGreaterThanOrEqual(0.35);
    expect(topLeftRewardCount / tiedRewardChamberCount, `top-left rewardPos share summary=${summary}`).toBeGreaterThanOrEqual(0.35);

    expect(
      {
        spawnRoomEntryCount,
        spawnAdjOrShortCorridorCount,
        turn0VisibleCount,
        occupiedApproachCount,
        pointBlankAmbushCount,
      },
      `Defect #2 violations summary=${summary}`,
    ).toEqual({
      spawnRoomEntryCount: 0,
      spawnAdjOrShortCorridorCount: 0,
      turn0VisibleCount: 0,
      occupiedApproachCount: 0,
      pointBlankAmbushCount: 0,
    });
  });

  it('Defect #2 (compact multi-room): strictly forbids spawn-room secret doors when rooms.length >= 2 and eliminates avoidable Turn-0 visible / occupied / ambush entries on compact maps', () => {
    let compactMultiRoomSpawnEntries = 0;
    let compactMultiRoomPlaced = 0;
    let compactTurn0Visible = 0;
    let compactOccupied = 0;
    let compactAmbush = 0;
    let compactPlaced = 0;

    for (const [width, height] of [
      [18, 14],
      [24, 18],
    ] as const) {
      for (let i = 0; i < 250; i++) {
        const useFloorProfile = i >= 125;
        const floorIndex = (i % 5) + 1;
        const seed = (i + 1) * 5381 + width * 97 + floorIndex * 13 + (useFloorProfile ? 30011 : 0);
        const floor = generateDungeonFloor(createTestRng(seed), {
          width,
          height,
          floorIndex,
          useFloorProfile,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
          includeSecretRoom: true,
        });
        const sr = floor.secretRooms?.[0];
        if (sr === undefined) continue;
        compactPlaced++;
        if (floor.rooms.length >= 2) compactMultiRoomPlaced++;
        const cw = sr.crackedWallPos;
        if (floor.visible[cw.y * width + cw.x] === true) compactTurn0Visible++;
        const chamberSet = new Set<number>(sr.chamberTiles.map((ct) => ct.y * width + ct.x));
        let mainEntry: Point | undefined;
        for (const d of CARDINAL_DIRS) {
          const np: Point = { x: cw.x + d.x, y: cw.y + d.y };
          const nIdx = np.y * width + np.x;
          const nt = floor.tiles[nIdx];
          if (!chamberSet.has(nIdx) && nt !== undefined && nt !== 'wall') {
            mainEntry = np;
            break;
          }
        }
        expect(mainEntry, `compact ${width}x${height} F${floorIndex} seed=${seed}: mainEntry`).toBeDefined();
        if (mainEntry === undefined) continue;
        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        if (
          floor.rooms.length >= 2 &&
          spawnRoom !== undefined &&
          pointInRoom(mainEntry, spawnRoom)
        ) {
          compactMultiRoomSpawnEntries++;
        }
        const occ =
          (mainEntry.x === floor.playerPos.x && mainEntry.y === floor.playerPos.y) ||
          (mainEntry.x === floor.stairsPos.x && mainEntry.y === floor.stairsPos.y) ||
          floor.shrines.some((s) => s.pos.x === mainEntry.x && s.pos.y === mainEntry.y) ||
          (floor.sanctuaries ?? []).some((s) => s.pos.x === mainEntry.x && s.pos.y === mainEntry.y) ||
          (floor.vaults ?? []).some((v) => v.pos.x === mainEntry.x && v.pos.y === mainEntry.y) ||
          (floor.altars ?? []).some((a) => a.pos.x === mainEntry.x && a.pos.y === mainEntry.y) ||
          (floor.eliteTrials ?? []).some((t) => t.pos.x === mainEntry.x && t.pos.y === mainEntry.y) ||
          (floor.traps ?? []).some((t) => t.pos.x === mainEntry.x && t.pos.y === mainEntry.y) ||
          floor.encounters.some((e) => !e.resolved && e.pos.x === mainEntry.x && e.pos.y === mainEntry.y);
        if (occ) compactOccupied++;
        let minEnc = 99;
        for (const e of floor.encounters) {
          if (e.resolved) continue;
          const d = manhattan(mainEntry, e.pos);
          if (d < minEnc) minEnc = d;
        }
        if (minEnc < 2) compactAmbush++;
      }
    }

    const summary = JSON.stringify({
      compactPlaced,
      compactMultiRoomPlaced,
      compactMultiRoomSpawnEntries,
      compactTurn0Visible,
      compactOccupied,
      compactAmbush,
    });
    expect(compactPlaced, `compact summary=${summary}`).toBeGreaterThanOrEqual(200);
    expect(compactMultiRoomPlaced, `compact summary=${summary}`).toBeGreaterThanOrEqual(200);
    expect(compactMultiRoomSpawnEntries, `compact summary=${summary}`).toBe(0);
    expect(compactOccupied, `compact summary=${summary}`).toBe(0);
    expect(compactAmbush, `compact summary=${summary}`).toBeLessThanOrEqual(5);
    expect(compactTurn0Visible, `compact summary=${summary}`).toBeLessThanOrEqual(5);
  });
});
