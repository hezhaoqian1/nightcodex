import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  computeVisible,
  findPath,
  generateDungeonFloor,
  markVaultOpened,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
  type EncounterNode,
  type Point,
  type Room,
  type TileKind,
} from '../src/sim/dungeon';
import {
  computeSoleVaultGuardRoomIdsFromState,
  countStep10InRoomVaultSentinels,
  doesPendingPoiBreakVaultGuardFromState,
  hasAlertableInRoomVaultGuard,
  isAlertableInRoomVaultGuard,
  isDownstreamInRoomVaultGuard,
  isVaultGuardedBeforeEvictionFromState,
  type DownstreamVaultGuardContext,
} from '../src/sim/dungeon/generator';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

const VAULT_ALERT_RADIUS = 9;
const VAULT_ALERT_WALK_SLACK = 4;
const MAX_WALK_DIST = VAULT_ALERT_RADIUS + VAULT_ALERT_WALK_SLACK;

function makeConstRng(val: number): DungeonRng {
  return {
    nextFloat: () => val,
    nextInt: (min: number, max: number) =>
      val <= 0 ? min : val >= 1 ? max : Math.floor(min + val * (max - min + 1)),
  };
}

function makeEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'wild_corrode_01',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    resolved: overrides.resolved ?? false,
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
  };
}

function computeSimpleObstacleBfs(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  origin: Point,
  blockedMask: Uint8Array,
): Int32Array {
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
  const dirs: readonly (readonly [number, number])[] = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ];
  while (head < tail) {
    const cur = queue[head++] ?? -1;
    if (cur < 0) break;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);
    const nextD = (dist[cur] ?? 0) + 1;
    for (const [dx, dy] of dirs) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1 || tiles[nIdx] === 'wall') continue;
      dist[nIdx] = nextD;
      if (blockedMask[nIdx] === 0) {
        queue[tail++] = nIdx;
      }
    }
  }
  return dist;
}

describe('[WORLD-AUD-4.8/4.10][P1/P2] Step 6 Tier-4 Turn-0 Spawn LOS & Step 9/9.5/9.6/10 Vault Guard Obstacle-Aware BFS', () => {
  describe('1. [WORLD-AUD-4.10][P2] Gap B: obstacle-aware walkDist in in-room Vault guard helpers', () => {
    const gridWidth = 14;
    const gridHeight = 14;
    const vaultRoom: Room = {
      id: 0,
      x: 1,
      y: 1,
      width: 10,
      height: 5,
      center: { x: 6, y: 3 },
      kind: 'vault',
    };
    const extGuardRoom: Room = {
      id: 1,
      x: 1,
      y: 7,
      width: 4,
      height: 4,
      center: { x: 3, y: 9 },
      kind: 'normal',
    };
    const vault = { pos: { x: 2, y: 2 }, alertRadius: VAULT_ALERT_RADIUS };

    it('rejects obstacle-blocked (wd = -1), detour-exceeding (wd > maxWalkDist), and out-of-bounds guards in isAlertableInRoomVaultGuard and hasAlertableInRoomVaultGuard', () => {
      const blockedPos: Point = { x: 5, y: 2 }; // manhattan = 3 <= 9
      const detourPos: Point = { x: 6, y: 3 }; // manhattan = 5 <= 9
      const boundaryPos: Point = { x: 7, y: 3 }; // manhattan = 6 <= 9
      const openPos: Point = { x: 4, y: 2 }; // manhattan = 2 <= 9

      const blockedEnc = makeEncounter({ id: 'enc_blocked', pos: blockedPos });
      const detourEnc = makeEncounter({ id: 'enc_detour', pos: detourPos });
      const boundaryEnc = makeEncounter({ id: 'enc_boundary', pos: boundaryPos });
      const openEnc = makeEncounter({ id: 'enc_open', pos: openPos });

      const distFromVault = new Int32Array(gridWidth * gridHeight).fill(-1);
      distFromVault[vault.pos.y * gridWidth + vault.pos.x] = 0;
      // blockedPos remains -1 (severed by pillar or shared Sanctuary POI)
      distFromVault[detourPos.y * gridWidth + detourPos.x] = MAX_WALK_DIST + 1; // 14 > 13
      distFromVault[boundaryPos.y * gridWidth + boundaryPos.x] = MAX_WALK_DIST; // 13 === 13
      distFromVault[openPos.y * gridWidth + openPos.x] = 4; // 4 <= 13

      // Backward compatibility when optional BFS arguments are omitted:
      expect(
        isAlertableInRoomVaultGuard(blockedEnc, blockedPos, vaultRoom, vault),
      ).toBe(true);

      // Obstacle-aware BFS gating when optional BFS arguments are provided:
      expect(
        isAlertableInRoomVaultGuard(
          blockedEnc,
          blockedPos,
          vaultRoom,
          vault,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
        'in-room encounter with obstacle-blocked walkDist=-1 must return false',
      ).toBe(false);

      expect(
        isAlertableInRoomVaultGuard(
          detourEnc,
          detourPos,
          vaultRoom,
          vault,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
        'in-room encounter with detour walkDist > maxWalkDist must return false',
      ).toBe(false);

      expect(
        isAlertableInRoomVaultGuard(
          boundaryEnc,
          boundaryPos,
          vaultRoom,
          vault,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
        'in-room encounter at exact walkDist === maxWalkDist must return true',
      ).toBe(true);

      expect(
        isAlertableInRoomVaultGuard(
          openEnc,
          openPos,
          vaultRoom,
          vault,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
        'in-room encounter with clear path walkDist <= maxWalkDist must return true',
      ).toBe(true);

      // Edge-case guards: width <= 0, maxWalkDist < 0, pos.x >= width
      expect(
        isAlertableInRoomVaultGuard(
          openEnc,
          openPos,
          vaultRoom,
          vault,
          distFromVault,
          0,
          MAX_WALK_DIST,
        ),
      ).toBe(false);
      expect(
        isAlertableInRoomVaultGuard(
          openEnc,
          openPos,
          vaultRoom,
          vault,
          distFromVault,
          gridWidth,
          -1,
        ),
      ).toBe(false);
      expect(
        isAlertableInRoomVaultGuard(
          openEnc,
          openPos,
          vaultRoom,
          vault,
          distFromVault,
          3, // openPos.x === 4 >= width=3
          MAX_WALK_DIST,
        ),
      ).toBe(false);

      expect(
        hasAlertableInRoomVaultGuard(
          [blockedEnc, detourEnc],
          (i) => [blockedEnc, detourEnc][i]?.pos,
          vaultRoom,
          vault.pos,
          vault.alertRadius,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
        'hasAlertableInRoomVaultGuard must return false when all in-room encounters are obstacle-blocked or exceed maxWalkDist',
      ).toBe(false);

      expect(
        hasAlertableInRoomVaultGuard(
          [blockedEnc, openEnc],
          (i) => [blockedEnc, openEnc][i]?.pos,
          vaultRoom,
          vault.pos,
          vault.alertRadius,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
        'hasAlertableInRoomVaultGuard must return true when at least one in-room encounter has walkDist <= maxWalkDist',
      ).toBe(true);
    });

    it('enforces obstacle-aware walkDist in isDownstreamInRoomVaultGuard (profiled), computeSoleVaultGuardRoomIdsFromState, and countStep10InRoomVaultSentinels while preserving legacy parity', () => {
      const blockedPos: Point = { x: 5, y: 2 };
      const detourPos: Point = { x: 6, y: 3 };
      const openPos: Point = { x: 4, y: 2 };
      const extPos: Point = { x: 2, y: 8 }; // manhattan = 6 <= 9, inside extGuardRoom

      const blockedEnc = makeEncounter({ id: 'in_blocked', pos: blockedPos });
      const detourEnc = makeEncounter({ id: 'in_detour', pos: detourPos });
      const openEnc = makeEncounter({ id: 'in_open', pos: openPos });
      const extGuard = makeEncounter({ id: 'ext_sole', pos: extPos });

      const distFromVault = new Int32Array(gridWidth * gridHeight).fill(-1);
      distFromVault[vault.pos.y * gridWidth + vault.pos.x] = 0;
      distFromVault[detourPos.y * gridWidth + detourPos.x] = MAX_WALK_DIST + 1;
      distFromVault[openPos.y * gridWidth + openPos.x] = 4;
      distFromVault[extPos.y * gridWidth + extPos.x] = 6;

      // isDownstreamInRoomVaultGuard: profiled rejects blocked/detour; legacy preserves !resolved && pointInRoom
      expect(
        isDownstreamInRoomVaultGuard(
          blockedEnc,
          blockedPos,
          vaultRoom,
          vault,
          true,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
      ).toBe(false);
      expect(
        isDownstreamInRoomVaultGuard(
          detourEnc,
          detourPos,
          vaultRoom,
          vault,
          true,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
      ).toBe(false);
      expect(
        isDownstreamInRoomVaultGuard(
          openEnc,
          openPos,
          vaultRoom,
          vault,
          true,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
      ).toBe(true);
      expect(
        isDownstreamInRoomVaultGuard(
          blockedEnc,
          blockedPos,
          vaultRoom,
          vault,
          false,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
        'legacy profiled=false must preserve pre-profile !resolved && pointInRoom parity',
      ).toBe(true);

      // computeSoleVaultGuardRoomIdsFromState: MUST protect extGuardRoom when in-room encounter is obstacle-blocked or detour-exceeding!
      const ctx: DownstreamVaultGuardContext = {
        vault,
        vaultRoom,
        distFromVault,
        maxWalkDist: MAX_WALK_DIST,
      };
      const rooms: readonly Room[] = [vaultRoom, extGuardRoom];

      expect(
        [
          ...computeSoleVaultGuardRoomIdsFromState(
            [ctx],
            [blockedEnc, extGuard],
            rooms,
            gridWidth,
            true,
          ),
        ],
        'profiled: obstacle-blocked in-room encounter (wd=-1) must keep sole external guard room protected',
      ).toEqual([extGuardRoom.id]);

      expect(
        [
          ...computeSoleVaultGuardRoomIdsFromState(
            [ctx],
            [detourEnc, extGuard],
            rooms,
            gridWidth,
            true,
          ),
        ],
        'profiled: detour-exceeding in-room encounter (wd > maxWalkDist) must keep sole external guard room protected',
      ).toEqual([extGuardRoom.id]);

      expect(
        [
          ...computeSoleVaultGuardRoomIdsFromState(
            [ctx],
            [openEnc, extGuard],
            rooms,
            gridWidth,
            true,
          ),
        ],
        'profiled: reachable in-room guard (wd <= maxWalkDist) removes sole-guard lock on extGuardRoom',
      ).toEqual([]);

      expect(
        [
          ...computeSoleVaultGuardRoomIdsFromState(
            [ctx],
            [blockedEnc, extGuard],
            rooms,
            gridWidth,
            false,
          ),
        ],
        'legacy profiled=false must preserve pre-profile behavior',
      ).toEqual([]);

      // countStep10InRoomVaultSentinels: only counts obstacle-reachable in-room sentinels when BFS args supplied
      expect(
        countStep10InRoomVaultSentinels(
          [blockedEnc, detourEnc, openEnc],
          vaultRoom,
          vault,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
        'Step 10 sentinel count must exclude obstacle-blocked and detour-exceeding in-room encounters',
      ).toBe(1);
      expect(
        countStep10InRoomVaultSentinels(
          [blockedEnc, detourEnc, openEnc],
          vaultRoom,
          vault,
        ),
        'Step 10 sentinel count remains backward-compatible when BFS args are omitted',
      ).toBe(3);
    });

    it('matches runtime alertEncountersNear and validator 1:1 when an active Sanctuary & pillars block an in-room Vault guard', () => {
      // Valid 3-room floor (spawn + stairs + 7x3 vault room).
      // The 7x3 vault room is divided by pillars at (4,1) and (4,3) plus an active Sanctuary at (4,2):
      // Vault at (2,2), in-room encounter at (6,2) has manhattan=4 <= 9, yet 0 obstacle-safe paths exist!
      const w = 9;
      const h = 11;
      const tiles: TileKind[] = new Array<TileKind>(w * h).fill('wall');
      // Vault room: x=1..7, y=1..3
      for (let y = 1; y <= 3; y += 1) {
        for (let x = 1; x <= 7; x += 1) {
          tiles[y * w + x] = 'floor';
        }
      }
      tiles[1 * w + 4] = 'wall';
      tiles[3 * w + 4] = 'wall';
      // Spawn room: x=1..3, y=7..9
      for (let y = 7; y <= 9; y += 1) {
        for (let x = 1; x <= 3; x += 1) {
          tiles[y * w + x] = 'floor';
        }
      }
      // Stairs room: x=5..7, y=7..9
      for (let y = 7; y <= 9; y += 1) {
        for (let x = 5; x <= 7; x += 1) {
          tiles[y * w + x] = 'floor';
        }
      }
      // Corridors connecting vault <-> spawn and spawn <-> stairs
      tiles[4 * w + 2] = 'corridor';
      tiles[5 * w + 2] = 'corridor';
      tiles[6 * w + 2] = 'corridor';
      tiles[8 * w + 4] = 'corridor';

      const playerPos: Point = { x: 2, y: 8 };
      const stairsPos: Point = { x: 6, y: 8 };
      tiles[stairsPos.y * w + stairsPos.x] = 'stairs_down';

      const spawnRoom: Room = {
        id: 0,
        x: 1,
        y: 7,
        width: 3,
        height: 3,
        center: playerPos,
        kind: 'spawn',
      };
      const stairsRoom: Room = {
        id: 1,
        x: 5,
        y: 7,
        width: 3,
        height: 3,
        center: stairsPos,
        kind: 'stairs',
      };
      const room: Room = {
        id: 2,
        x: 1,
        y: 1,
        width: 7,
        height: 3,
        center: { x: 4, y: 2 },
        kind: 'vault',
      };
      const vaultPos: Point = { x: 2, y: 2 };
      const sancPos: Point = { x: 4, y: 2 };
      const encPos: Point = { x: 6, y: 2 };
      const enc = makeEncounter({ id: 'in_room_blocked_by_sanc', pos: encPos });
      const vaultNode = {
        id: 'vault_f2_0',
        pos: vaultPos,
        opened: false,
        alertRadius: VAULT_ALERT_RADIUS,
      };
      const blockedMask = new Uint8Array(w * h);
      blockedMask[sancPos.y * w + sancPos.x] = 1;
      const safeDist = computeSimpleObstacleBfs(tiles, w, h, vaultPos, blockedMask);

      expect(
        isAlertableInRoomVaultGuard(
          enc,
          enc.pos,
          room,
          vaultNode,
          safeDist,
          w,
          MAX_WALK_DIST,
        ),
        'in-room guard sealed behind pillars + active Sanctuary must NOT count as alertable',
      ).toBe(false);

      const visible = computeVisible(w, h, tiles, playerPos, 5);
      const floor: DungeonFloor = {
        floorIndex: 2,
        isBossFloor: false,
        stairsUnlocked: true,
        width: w,
        height: h,
        tiles,
        rooms: [spawnRoom, stairsRoom, room],
        playerPos,
        stairsPos,
        encounters: [enc],
        shrines: [],
        sanctuaries: [{ id: 'sanc_0', pos: sancPos, used: false }],
        vaults: [vaultNode],
        explored: visible.slice(),
        visible,
        visionRadius: 5,
      };
      const valBlocked = validateDungeonFloor(floor);
      expect(
        valBlocked.ok,
        'validateDungeonFloor must fail when active Sanctuary seals the sole Vault guard',
      ).toBe(false);
      expect(
        valBlocked.errors.length,
        `expected exactly 1 Unguarded vault error, got: ${valBlocked.errors.join(' | ')}`,
      ).toBe(1);
      expect(
        valBlocked.errors[0]?.includes('Unguarded vault'),
        `expected Unguarded vault error, got: ${valBlocked.errors.join(' | ')}`,
      ).toBe(true);

      const opened = markVaultOpened({ ...floor, playerPos: vaultPos }, vaultNode.id);
      expect(
        alertEncountersNear(opened, vaultPos, VAULT_ALERT_RADIUS).alertedIds,
        'runtime alertEncountersNear alerts 0 when active Sanctuary seals the only gap',
      ).toEqual([]);

      // Removing the Sanctuary opens the gap (walkDist = 4 <= 13) -> helper, validator, and runtime all agree!
      const clearMask = new Uint8Array(w * h);
      const clearDist = computeSimpleObstacleBfs(tiles, w, h, vaultPos, clearMask);
      expect(
        isAlertableInRoomVaultGuard(
          enc,
          enc.pos,
          room,
          vaultNode,
          clearDist,
          w,
          MAX_WALK_DIST,
        ),
      ).toBe(true);
      const floorNoSanc: DungeonFloor = { ...floor, sanctuaries: [] };
      const valClear = validateDungeonFloor(floorNoSanc);
      expect(
        valClear.ok,
        `validateDungeonFloor must pass once Sanctuary is removed, got: ${valClear.errors.join(' | ')}`,
      ).toBe(true);
      expect(valClear.errors).toEqual([]);

      const openedNoSanc: DungeonFloor = { ...opened, sanctuaries: [] };
      expect(
        alertEncountersNear(openedNoSanc, vaultPos, VAULT_ALERT_RADIUS).alertedIds,
      ).toEqual([enc.id]);
    });

    it('unconditionally enforces obstacle-aware walkDist in computeSoleVaultGuardRoomIdsFromState without unrooted BFS fallback ([R1-P2 #1])', () => {
      const blockedPos: Point = { x: 5, y: 2 }; // manhattan = 3 <= 9, in vaultRoom
      const extPos: Point = { x: 2, y: 8 }; // manhattan = 6 <= 9, in extGuardRoom
      const blockedEnc = makeEncounter({ id: 'in_unrooted_blocked', pos: blockedPos });
      const extGuard = makeEncounter({ id: 'ext_sole_unrooted', pos: extPos });

      // Intentionally unrooted distFromVault (vault tile left at -1, blocked in-room tile also -1).
      const unrootedDist = new Int32Array(gridWidth * gridHeight).fill(-1);
      unrootedDist[extPos.y * gridWidth + extPos.x] = 6;

      const ctx: DownstreamVaultGuardContext = {
        vault,
        vaultRoom,
        distFromVault: unrootedDist,
        maxWalkDist: MAX_WALK_DIST,
      };
      expect(
        [
          ...computeSoleVaultGuardRoomIdsFromState(
            [ctx],
            [blockedEnc, extGuard],
            [vaultRoom, extGuardRoom],
            gridWidth,
            true,
          ),
        ],
        'profiled: unreachable in-room encounter (wd=-1) must NEVER unprotect extGuardRoom even if distFromVault[vaultIdx] !== 0',
      ).toEqual([extGuardRoom.id]);
    });

    it('detects a pending POI blocking the last obstacle-safe path to an in-room Vault guard in doesPendingPoiBreakVaultGuardFromState ([R1-P2 #2])', () => {
      // 7x3 vault room divided by pillars at (4,1) and (4,3); Vault at (2,2), sole idle in-room guard at (6,2).
      const w = 9;
      const h = 5;
      const tiles: TileKind[] = new Array<TileKind>(w * h).fill('wall');
      for (let y = 1; y <= 3; y += 1) {
        for (let x = 1; x <= 7; x += 1) {
          tiles[y * w + x] = 'floor';
        }
      }
      tiles[1 * w + 4] = 'wall';
      tiles[3 * w + 4] = 'wall';
      const vRoom: Room = {
        id: 0,
        x: 1,
        y: 1,
        width: 7,
        height: 3,
        center: { x: 4, y: 2 },
        kind: 'vault',
      };
      const vaultPos: Point = { x: 2, y: 2 };
      const chokePos: Point = { x: 4, y: 2 };
      const cornerPos: Point = { x: 1, y: 1 };
      const inRoomGuard = makeEncounter({ id: 'sole_in_room', pos: { x: 6, y: 2 } });
      const staticPoiMask = new Uint8Array(w * h);
      const distFromVault = computeSimpleObstacleBfs(tiles, w, h, vaultPos, staticPoiMask);
      const ctx: DownstreamVaultGuardContext = {
        vault: { pos: vaultPos, alertRadius: VAULT_ALERT_RADIUS },
        vaultRoom: vRoom,
        distFromVault,
        maxWalkDist: MAX_WALK_DIST,
      };

      expect(
        doesPendingPoiBreakVaultGuardFromState(
          chokePos,
          [ctx],
          staticPoiMask,
          null,
          [inRoomGuard],
          tiles,
          w,
          h,
          true,
        ),
        'pending POI at sole interior gap (4,2) severs last path to in-room guard (6,2) and MUST return true',
      ).toBe(true);
      expect(
        staticPoiMask[chokePos.y * w + chokePos.x],
        'doesPendingPoiBreakVaultGuardFromState must restore staticPoiMask to 0',
      ).toBe(0);

      expect(
        doesPendingPoiBreakVaultGuardFromState(
          cornerPos,
          [ctx],
          staticPoiMask,
          null,
          [inRoomGuard],
          tiles,
          w,
          h,
          true,
        ),
        'non-blocking pending POI at corner (1,1) keeps path open and MUST return false',
      ).toBe(false);
    });

    it('enforces aiState === "idle" for external guards in computeSoleVaultGuardRoomIdsFromState and isVaultGuardedBeforeEvictionFromState ([R94-4][P2])', () => {
      const extGuardRoom2: Room = {
        id: 2,
        x: 6,
        y: 7,
        width: 4,
        height: 4,
        center: { x: 8, y: 9 },
        kind: 'normal',
      };
      const idleExtPos: Point = { x: 2, y: 8 }; // manhattan = 6 <= 9, in extGuardRoom
      const chasingExtPos: Point = { x: 6, y: 7 }; // manhattan = 9 <= 9, in extGuardRoom2
      const idleExtGuard = makeEncounter({ id: 'ext_idle', pos: idleExtPos, aiState: 'idle' });
      const chasingExtEnc = makeEncounter({ id: 'ext_chasing', pos: chasingExtPos, aiState: 'chasing' });

      const dist = new Int32Array(gridWidth * gridHeight).fill(-1);
      dist[vault.pos.y * gridWidth + vault.pos.x] = 0;
      dist[idleExtPos.y * gridWidth + idleExtPos.x] = 6;
      dist[chasingExtPos.y * gridWidth + chasingExtPos.x] = 9;

      const ctx: DownstreamVaultGuardContext = {
        vault,
        vaultRoom,
        distFromVault: dist,
        maxWalkDist: MAX_WALK_DIST,
      };
      const rooms: readonly Room[] = [vaultRoom, extGuardRoom, extGuardRoom2];

      expect(
        [
          ...computeSoleVaultGuardRoomIdsFromState(
            [ctx],
            [idleExtGuard, chasingExtEnc],
            rooms,
            gridWidth,
            true,
          ),
        ],
        'profiled: chasing external encounter in another room must NOT unprotect sole idle external guard room',
      ).toEqual([extGuardRoom.id]);
      expect(
        [
          ...computeSoleVaultGuardRoomIdsFromState(
            [ctx],
            [idleExtGuard, chasingExtEnc],
            rooms,
            gridWidth,
            false,
          ),
        ],
        'legacy profiled=false: preserves pre-profile external guard behavior',
      ).toEqual([]);

      expect(
        isVaultGuardedBeforeEvictionFromState(ctx, [chasingExtEnc], gridWidth, true),
        'profiled: chasing external encounter alone must NOT count as guarding the Vault before eviction',
      ).toBe(false);
      expect(
        isVaultGuardedBeforeEvictionFromState(ctx, [chasingExtEnc], gridWidth, false),
        'legacy profiled=false: preserves pre-profile external guard check before eviction',
      ).toBe(true);
      expect(
        isVaultGuardedBeforeEvictionFromState(ctx, [idleExtGuard], gridWidth, true),
        'profiled: idle external guard DOES guard the Vault before eviction',
      ).toBe(true);
    });

    it('rejects non-idle external and in-room chasing encounters in doesPendingPoiBreakVaultGuardFromState ([R94-4][P2])', () => {
      // 3x3 vault room (x=1..3, y=1..3), Vault at (2,2), connected via:
      // - east corridor (4,2) -> east room (x=5..7, y=1..3) holding sole idle external guard at (6,2)
      // - south corridor (2,4) -> south room (x=1..3, y=5..6) holding secondary external encounter at (2,5)
      // Placing a pending POI at (4,2) severs the ONLY path to the sole idle external guard at (6,2).
      const w = 9;
      const h = 8;
      const tiles: TileKind[] = new Array<TileKind>(w * h).fill('wall');
      for (let y = 1; y <= 3; y += 1) {
        for (let x = 1; x <= 3; x += 1) {
          tiles[y * w + x] = 'floor';
        }
        for (let x = 5; x <= 7; x += 1) {
          tiles[y * w + x] = 'floor';
        }
      }
      tiles[2 * w + 4] = 'corridor';
      tiles[4 * w + 2] = 'corridor';
      for (let y = 5; y <= 6; y += 1) {
        for (let x = 1; x <= 3; x += 1) {
          tiles[y * w + x] = 'floor';
        }
      }
      const vRoom: Room = {
        id: 0,
        x: 1,
        y: 1,
        width: 3,
        height: 3,
        center: { x: 2, y: 2 },
        kind: 'vault',
      };
      const vPos: Point = { x: 2, y: 2 };
      const eastCorridorChoke: Point = { x: 4, y: 2 };
      const soleIdleExt = makeEncounter({ id: 'sole_idle_ext', pos: { x: 6, y: 2 }, aiState: 'idle' });
      const chasingExternal = makeEncounter({ id: 'chasing_ext', pos: { x: 2, y: 5 }, aiState: 'chasing' });
      const chasingInRoom = makeEncounter({ id: 'chasing_in_room', pos: { x: 3, y: 2 }, aiState: 'chasing' });
      const idleExternal = makeEncounter({ id: 'idle_ext', pos: { x: 2, y: 5 }, aiState: 'idle' });

      const poiMask = new Uint8Array(w * h);
      const bfsDist = computeSimpleObstacleBfs(tiles, w, h, vPos, poiMask);
      const poiCtx: DownstreamVaultGuardContext = {
        vault: { pos: vPos, alertRadius: VAULT_ALERT_RADIUS },
        vaultRoom: vRoom,
        distFromVault: bfsDist,
        maxWalkDist: MAX_WALK_DIST,
      };

      expect(
        doesPendingPoiBreakVaultGuardFromState(
          eastCorridorChoke,
          [poiCtx],
          poiMask,
          null,
          [soleIdleExt, chasingExternal],
          tiles,
          w,
          h,
          true,
        ),
        'chasing external encounter must NOT fake-guard Vault when pending POI severs sole idle guard',
      ).toBe(true);

      expect(
        doesPendingPoiBreakVaultGuardFromState(
          eastCorridorChoke,
          [poiCtx],
          poiMask,
          null,
          [soleIdleExt, chasingInRoom],
          tiles,
          w,
          h,
          true,
        ),
        'in-room chasing encounter must NOT fall through to external branch and fake-guard Vault',
      ).toBe(true);

      expect(
        doesPendingPoiBreakVaultGuardFromState(
          eastCorridorChoke,
          [poiCtx],
          poiMask,
          null,
          [soleIdleExt, idleExternal],
          tiles,
          w,
          h,
          true,
        ),
        'control: reachable idle external guard keeps Vault legitimately guarded when eastCorridorChoke is blocked',
      ).toBe(false);
    });
  });

  describe('2. [WORLD-AUD-4.8][P1] Step 6 Tier-4 never emits a Turn-0 Spawn LOS violation', () => {
    it('passes Turn-0 Spawn LOS validation across cramped high-vision compact sweeps and degenerate RNGs (18x14 tr=5, visionRadius 10/14, F1..F5 incl. 5F bell_echo)', () => {
      const batches: readonly {
        readonly label: string;
        readonly cfg: Omit<DungeonConfig, 'floorIndex'>;
        readonly floors: readonly number[];
        readonly seeds: number;
      }[] = [
        {
          label: '18x14 vr=10 tr=5 prof',
          cfg: {
            width: 18,
            height: 14,
            visionRadius: 10,
            targetRooms: 5,
            useFloorProfile: true,
          },
          floors: [1, 2, 3, 5],
          seeds: 80,
        },
        {
          label: '18x14 vr=10 tr=5 prof ALL_SIX',
          cfg: {
            width: 18,
            height: 14,
            visionRadius: 10,
            targetRooms: 5,
            useFloorProfile: true,
            ...ALL_SIX_FLAGS,
          },
          floors: [1, 3, 5],
          seeds: 80,
        },
        {
          label: '18x14 vr=14 tr=5 prof ALL_SIX',
          cfg: {
            width: 18,
            height: 14,
            visionRadius: 14,
            targetRooms: 5,
            useFloorProfile: true,
            ...ALL_SIX_FLAGS,
          },
          floors: [1, 4, 5],
          seeds: 80,
        },
        {
          label: '18x14 vr=10 tr=5 legacy',
          cfg: {
            width: 18,
            height: 14,
            visionRadius: 10,
            targetRooms: 5,
            useFloorProfile: false,
          },
          floors: [1, 5],
          seeds: 60,
        },
      ];

      let checkedFloors = 0;
      const turn0Violations: string[] = [];

      for (const batch of batches) {
        for (const floorIndex of batch.floors) {
          for (let s = 1; s <= batch.seeds; s += 1) {
            const seed = s * 131 + floorIndex * 19 + 7;
            const floor = generateDungeonFloor(
              createRngCursor(createRngState(seed)),
              { ...batch.cfg, floorIndex },
            );
            checkedFloors += 1;
            const val = validateDungeonFloor(floor);
            const losErrors = val.errors.filter((err) =>
              err.includes('Turn-0 aggro violation'),
            );
            if (losErrors.length > 0) {
              turn0Violations.push(
                `${batch.label} F${floorIndex} s=${seed}: ${losErrors.join(' | ')}`,
              );
            }
          }
        }
      }

      // Also cover degenerate constant RNGs on cramped 18x14 high-vision 5F bell_echo
      for (const val of [0, 0.5, 0.9999999]) {
        for (const useFloorProfile of [true, false]) {
          for (const floorIndex of [1, 3, 5]) {
            const floor = generateDungeonFloor(makeConstRng(val), {
              width: 18,
              height: 14,
              floorIndex,
              visionRadius: 14,
              targetRooms: 5,
              useFloorProfile,
              ...ALL_SIX_FLAGS,
            });
            checkedFloors += 1;
            const res = validateDungeonFloor(floor);
            const losErrors = res.errors.filter((err) =>
              err.includes('Turn-0 aggro violation'),
            );
            if (losErrors.length > 0) {
              turn0Violations.push(
                `constRng=${val} prof=${String(useFloorProfile)} F${floorIndex}: ${losErrors.join(' | ')}`,
              );
            }
          }
        }
      }

      expect(checkedFloors).toBeGreaterThanOrEqual(800);
      expect(
        turn0Violations,
        `Found ${turn0Violations.length} Turn-0 Spawn LOS violations (first 10):\n${turn0Violations.slice(0, 10).join('\n')}`,
      ).toEqual([]);
    }, 20_000);
  });

  describe('3. [WORLD-AUD-4.10][P2] Gap A: non-compact elongated 2F rooms never emit 0-alert freebie Vaults', () => {
    it('guarantees >= 1 obstacle-safe alerted Vault guard, 0 validator errors, and zero Vault toggle RNG drift across 500+ non-compact 2F cloister floors', () => {
      const batches: readonly {
        readonly width: number;
        readonly height: number;
        readonly flags: DungeonConfig;
        readonly count: number;
        readonly stride: number;
      }[] = [
        { width: 26, height: 18, flags: ALL_SIX_FLAGS, count: 100, stride: 137 },
        { width: 28, height: 20, flags: ALL_SIX_FLAGS, count: 100, stride: 149 },
        {
          width: 30,
          height: 20,
          flags: { includeSanctuary: true, includeVault: true, targetRooms: 6 },
          count: 100,
          stride: 163,
        },
        { width: 32, height: 22, flags: ALL_SIX_FLAGS, count: 100, stride: 173 },
        { width: 36, height: 24, flags: ALL_SIX_FLAGS, count: 100, stride: 191 },
        {
          width: 44,
          height: 28,
          flags: { includeVault: true, targetRooms: 6 },
          count: 80,
          stride: 211,
        },
      ];

      let checkedVaults = 0;
      let elongatedRoomsSeen = 0;
      const failures: string[] = [];

      for (const batch of batches) {
        for (let i = 1; i <= batch.count; i += 1) {
          const seed = i * batch.stride + batch.width * 17 + batch.height * 7;
          const cfg: DungeonConfig = {
            width: batch.width,
            height: batch.height,
            floorIndex: 2,
            useFloorProfile: true,
            ...batch.flags,
          };
          const rngWith = createRngCursor(createRngState(seed));
          const floor = generateDungeonFloor(rngWith, cfg);
          const label = `${batch.width}x${batch.height} F2 s=${seed}`;

          // Spot-check zero-RNG Vault toggle drift on every 10th seed per batch
          if (i % 10 === 1) {
            const rngWithout = createRngCursor(createRngState(seed));
            generateDungeonFloor(rngWithout, { ...cfg, includeVault: false });
            if (rngWith.nextFloat() !== rngWithout.nextFloat()) {
              failures.push(`${label} RNG TOGGLE DRIFT`);
            }
          }

          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            failures.push(`${label} VALIDATION: ${val.errors.join(' | ')}`);
            continue;
          }
          const vault = floor.vaults?.[0];
          if (vault === undefined) continue;
          checkedVaults += 1;

          const room = floor.rooms.find(
            (r) =>
              vault.pos.x >= r.x &&
              vault.pos.x < r.x + r.width &&
              vault.pos.y >= r.y &&
              vault.pos.y < r.y + r.height,
          );
          if (room !== undefined && room.width - 1 + (room.height - 1) >= 10) {
            elongatedRoomsSeen += 1;
          }

          const opened: DungeonFloor = {
            ...markVaultOpened(floor, vault.id),
            playerPos: vault.pos,
          };
          const alertRes = alertEncountersNear(
            opened,
            vault.pos,
            vault.alertRadius,
          );
          if (alertRes.alertedIds.length === 0) {
            failures.push(
              `${label} FREEBIE VAULT r=${vault.alertRadius} pos=(${vault.pos.x},${vault.pos.y})`,
            );
            continue;
          }
          const maxWalk = vault.alertRadius + VAULT_ALERT_WALK_SLACK;
          let hasObstacleSafe = false;
          for (const encId of alertRes.alertedIds) {
            const enc = opened.encounters.find((e) => e.id === encId);
            if (enc === undefined) continue;
            const path = findPath(opened, enc.pos, vault.pos, {
              avoidTraps: true,
              avoidStaticPois: true,
            });
            const walkDist = path !== null ? path.length - 1 : -1;
            if (walkDist >= 0 && walkDist <= maxWalk) {
              hasObstacleSafe = true;
            }
          }
          if (!hasObstacleSafe) {
            failures.push(`${label} NO OBSTACLE-SAFE SENTINEL`);
          }
        }
      }

      expect(checkedVaults).toBeGreaterThanOrEqual(500);
      expect(elongatedRoomsSeen).toBeGreaterThan(0);
      expect(
        failures,
        `Found ${failures.length} non-compact 2F Vault violations (first 10):\n${failures.slice(0, 10).join('\n')}`,
      ).toEqual([]);
    }, 20_000);
  });

  describe('4. Legacy useFloorProfile: false zero-drift parity (LEGACY_HASH_50)', () => {
    it('keeps Bucket B (50 legacy 44x28 all-6-features floors) 100% bit-identical with zero extra RNG', () => {
      const hasher = createHash('sha256');
      for (let f = 1; f <= 5; f += 1) {
        for (let s = 1; s <= 10; s += 1) {
          const seed = s * 1009 + f * 13 + 7;
          const rng: DungeonRng = createRngCursor(createRngState(seed));
          const floor = generateDungeonFloor(rng, {
            width: 44,
            height: 28,
            floorIndex: f,
            useFloorProfile: false,
            ...ALL_SIX_FLAGS,
          });
          const postRng = [rng.nextInt(0, 1_000_000), rng.nextFloat()];
          hasher.update(`44x28_leg_F${f}_s${seed}`);
          hasher.update(':');
          hasher.update(JSON.stringify({ floor, postRng }));
          hasher.update('\n');

          const val = validateDungeonFloor(floor);
          expect(val.errors).toEqual([]);
        }
      }
      expect(hasher.digest('hex')).toBe(
        '3cc3edf531253199d8eb997efe35b4bf583269ed5a92c8af112fcbe73253b908',
      );
    });
  });
});
