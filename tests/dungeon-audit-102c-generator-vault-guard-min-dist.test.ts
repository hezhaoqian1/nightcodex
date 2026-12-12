import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  computeVisible,
  generateDungeonFloor,
  markVaultOpened,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type Room,
  type TileKind,
} from '../src/sim/dungeon';
import {
  collectManhattanExternalVaultGuards,
  computeExpandedUnguardedVaultAlertRadius,
  computeSoleVaultGuardRoomIdsFromState,
  countStep10InRoomVaultSentinels,
  doesPendingPoiBreakVaultGuardFromState,
  evaluateCompactVaultInteriorGuardability,
  hasAlertableInRoomVaultGuard,
  isAlertableInRoomVaultGuard,
  isDownstreamInRoomVaultGuard,
  isStep10AlertableVaultSentinel,
  isVaultGuardedBeforeEvictionFromState,
  selectGuardedCompactVaultInteriorMove,
  type CompactVaultInteriorCandidate,
  type DownstreamVaultGuardContext,
  type PlannedEncounterRelocationMove,
} from '../src/sim/dungeon/generator';
import { createRngCursor, createRngState } from '../src/sim/rng';

const VAULT_ALERT_RADIUS = 9;
const VAULT_ALERT_WALK_SLACK = 4;
const MAX_WALK_DIST = VAULT_ALERT_RADIUS + VAULT_ALERT_WALK_SLACK;

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function makeEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'corrode_moss',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
  };
}

function carveRect(
  tiles: TileKind[],
  width: number,
  x: number,
  y: number,
  w: number,
  h: number,
  kind: TileKind = 'floor',
): void {
  for (let py = y; py < y + h; py += 1) {
    for (let px = x; px < x + w; px += 1) {
      tiles[py * width + px] = kind;
    }
  }
}

function computeSimpleWalkDist(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  origin: Point,
): Int32Array {
  const dist = new Int32Array(width * height).fill(-1);
  const startIdx = origin.y * width + origin.x;
  dist[startIdx] = 0;
  const queue: number[] = [startIdx];
  let head = 0;
  const dirs: readonly (readonly [number, number])[] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) continue;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    const nextD = (dist[cur] ?? 0) + 1;
    for (const [dx, dy] of dirs) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1) continue;
      const tile = tiles[nIdx];
      if (tile === 'floor' || tile === 'corridor' || tile === 'stairs_down') {
        dist[nIdx] = nextD;
        queue.push(nIdx);
      }
    }
  }
  return dist;
}

/**
 * 24x14 compact map with 4 connected rooms and zero Turn-0 LOS from spawn:
 * - Room 0 (vault):  x=2..4,   y=2..4  (3x3, center (3, 3), east doorway (4, 3))
 * - Corridor:        x=5..14,  y=3     (straight east corridor to farRoom)
 * - Room 1 (normal): x=15..19, y=1..5  (5x5, center (17, 3))
 *   - From vault center (3, 3) to (15, 3): manhattan=12, walkDist=12
 *   - From vault doorway (4, 3) to (16, 3): manhattan=12, walkDist=12
 *   - From vault doorway (4, 3) to (17, 3): manhattan=13, walkDist=13
 * - Room 2 (spawn):  x=1..3,   y=9..11 (3x3, playerPos=(2, 10), visionRadius=5)
 * - Room 3 (stairs): x=19..21, y=9..11 (3x3, stairsPos=(20, 10))
 * - Corridors: x=4..18, y=10 and x=17, y=6..9 connect spawn, stairs, and farRoom.
 */
function buildCompactVaultParityMap(): {
  readonly width: number;
  readonly height: number;
  readonly tiles: TileKind[];
  readonly vaultRoom: Room;
  readonly farRoom: Room;
  readonly spawnRoom: Room;
  readonly stairsRoom: Room;
  readonly rooms: readonly Room[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
} {
  const width = 24;
  const height = 14;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');

  carveRect(tiles, width, 2, 2, 3, 3, 'floor');
  for (let x = 5; x <= 14; x += 1) {
    tiles[3 * width + x] = 'corridor';
  }
  carveRect(tiles, width, 15, 1, 5, 5, 'floor');
  carveRect(tiles, width, 1, 9, 3, 3, 'floor');
  carveRect(tiles, width, 19, 9, 3, 3, 'floor');
  for (let x = 4; x <= 18; x += 1) {
    tiles[10 * width + x] = 'corridor';
  }
  for (let y = 6; y <= 9; y += 1) {
    tiles[y * width + 17] = 'corridor';
  }

  const playerPos: Point = { x: 2, y: 10 };
  const stairsPos: Point = { x: 20, y: 10 };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';

  const vaultRoom: Room = {
    id: 0,
    x: 2,
    y: 2,
    width: 3,
    height: 3,
    center: { x: 3, y: 3 },
    kind: 'vault',
  };
  const farRoom: Room = {
    id: 1,
    x: 15,
    y: 1,
    width: 5,
    height: 5,
    center: { x: 17, y: 3 },
    kind: 'normal',
  };
  const spawnRoom: Room = {
    id: 2,
    x: 1,
    y: 9,
    width: 3,
    height: 3,
    center: { x: 2, y: 10 },
    kind: 'spawn',
  };
  const stairsRoom: Room = {
    id: 3,
    x: 19,
    y: 9,
    width: 3,
    height: 3,
    center: { x: 20, y: 10 },
    kind: 'stairs',
  };

  return {
    width,
    height,
    tiles,
    vaultRoom,
    farRoom,
    spawnRoom,
    stairsRoom,
    rooms: [vaultRoom, farRoom, spawnRoom, stairsRoom],
    playerPos,
    stairsPos,
  };
}

function makeFloorFromCompactMap(
  map: ReturnType<typeof buildCompactVaultParityMap>,
  vaultPos: Point,
  alertRadius: number,
  encounters: readonly EncounterNode[],
): DungeonFloor {
  const visionRadius = 5;
  const visible = computeVisible(
    map.width,
    map.height,
    map.tiles,
    map.playerPos,
    visionRadius,
  );
  return {
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    width: map.width,
    height: map.height,
    tiles: map.tiles.slice(),
    rooms: map.rooms.slice(),
    playerPos: map.playerPos,
    stairsPos: map.stairsPos,
    encounters: encounters.slice(),
    shrines: [],
    vaults: [
      {
        id: 'vault_f2_0',
        pos: vaultPos,
        opened: false,
        alertRadius,
      },
    ],
    visionRadius,
    visible,
    explored: visible.slice(),
  };
}

/**
 * 16x9 corridor-choke layout for Step 9.5/9.6 downstream guard tests:
 * - Room 1 (vault):  x=1..4,  y=2..6, vault at east border (4, 4)
 * - Corridor:        x=5..8,  y=4     (1-tile choke; pending POI at (7, 4) severs Room 2)
 * - Room 2 (normal): x=9..12, y=2..6, sole true external guard at (9, 4) (md=5, wd=5)
 */
function buildDownstreamChokeMap(): {
  readonly width: number;
  readonly height: number;
  readonly tiles: TileKind[];
  readonly vaultRoom: Room;
  readonly extGuardRoom: Room;
  readonly vaultPos: Point;
  readonly distFromVault: Int32Array;
  readonly ctx: DownstreamVaultGuardContext;
} {
  const width = 16;
  const height = 9;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  carveRect(tiles, width, 1, 2, 4, 5, 'floor');
  for (let x = 5; x <= 8; x += 1) {
    tiles[4 * width + x] = 'corridor';
  }
  carveRect(tiles, width, 9, 2, 4, 5, 'floor');

  const vaultRoom: Room = {
    id: 1,
    x: 1,
    y: 2,
    width: 4,
    height: 5,
    center: { x: 2, y: 4 },
    kind: 'vault',
  };
  const extGuardRoom: Room = {
    id: 2,
    x: 9,
    y: 2,
    width: 4,
    height: 5,
    center: { x: 10, y: 4 },
    kind: 'normal',
  };
  const vaultPos: Point = { x: 4, y: 4 };
  const distFromVault = computeSimpleWalkDist(tiles, width, height, vaultPos);
  const ctx: DownstreamVaultGuardContext = {
    vault: { pos: vaultPos, alertRadius: VAULT_ALERT_RADIUS },
    vaultRoom,
    distFromVault,
    maxWalkDist: MAX_WALK_DIST,
  };
  return {
    width,
    height,
    tiles,
    vaultRoom,
    extGuardRoom,
    vaultPos,
    distFromVault,
    ctx,
  };
}

describe('[WORLD-AUD-10.2C / 17.1][P1] Generator Vault guard checks enforce manhattan >= 2 lower bound', () => {
  describe('1. In-room Vault guard predicates (isAlertableInRoomVaultGuard, hasAlertableInRoomVaultGuard, isDownstreamInRoomVaultGuard, countStep10InRoomVaultSentinels)', () => {
    const vaultRoom: Room = {
      id: 0,
      x: 1,
      y: 1,
      width: 11,
      height: 5,
      center: { x: 6, y: 3 },
      kind: 'vault',
    };
    const vaultPos: Point = { x: 3, y: 3 };
    const vault = { pos: vaultPos, alertRadius: VAULT_ALERT_RADIUS };
    const gridWidth = 14;
    const gridHeight = 8;
    const distFromVault = new Int32Array(gridWidth * gridHeight).fill(-1);
    for (let y = vaultRoom.y; y < vaultRoom.y + vaultRoom.height; y += 1) {
      for (let x = vaultRoom.x; x < vaultRoom.x + vaultRoom.width; x += 1) {
        distFromVault[y * gridWidth + x] = manhattan({ x, y }, vaultPos);
      }
    }

    it('rejects md === 0 and all 4 cardinal md === 1 positions, while accepting md === 2 through alertRadius', () => {
      const enc = makeEncounter({ id: 'e_idle', pos: { x: 4, y: 3 } });

      const pointBlankPositions: readonly Point[] = [
        { x: 3, y: 3 }, // md === 0
        { x: 3, y: 2 }, // md === 1 (N)
        { x: 3, y: 4 }, // md === 1 (S)
        { x: 2, y: 3 }, // md === 1 (W)
        { x: 4, y: 3 }, // md === 1 (E)
      ];
      for (const pos of pointBlankPositions) {
        expect(manhattan(pos, vaultPos)).toBeLessThan(2);
        expect(
          isAlertableInRoomVaultGuard(enc, pos, vaultRoom, vault),
          `isAlertableInRoomVaultGuard without BFS must reject (${pos.x},${pos.y}) with md=${manhattan(pos, vaultPos)}`,
        ).toBe(false);
        expect(
          isAlertableInRoomVaultGuard(
            enc,
            pos,
            vaultRoom,
            vault,
            distFromVault,
            gridWidth,
            MAX_WALK_DIST,
          ),
          `isAlertableInRoomVaultGuard with BFS must reject (${pos.x},${pos.y}) with md=${manhattan(pos, vaultPos)}`,
        ).toBe(false);
      }

      const validPositions: readonly Point[] = [
        { x: 5, y: 3 }, // md === 2 (orthogonal)
        { x: 4, y: 2 }, // md === 2 (diagonal)
        { x: 1, y: 3 }, // md === 2 (west)
        { x: 11, y: 4 }, // md === 9 === alertRadius
      ];
      for (const pos of validPositions) {
        const md = manhattan(pos, vaultPos);
        expect(md).toBeGreaterThanOrEqual(2);
        expect(md).toBeLessThanOrEqual(VAULT_ALERT_RADIUS);
        expect(
          isAlertableInRoomVaultGuard(enc, pos, vaultRoom, vault),
          `isAlertableInRoomVaultGuard without BFS must accept (${pos.x},${pos.y}) with md=${md}`,
        ).toBe(true);
        expect(
          isAlertableInRoomVaultGuard(
            enc,
            pos,
            vaultRoom,
            vault,
            distFromVault,
            gridWidth,
            MAX_WALK_DIST,
          ),
          `isAlertableInRoomVaultGuard with BFS must accept (${pos.x},${pos.y}) with md=${md}`,
        ).toBe(true);
      }

      // Upper boundary + impossible alertRadius=1
      expect(
        isAlertableInRoomVaultGuard(enc, { x: 11, y: 5 }, vaultRoom, vault),
      ).toBe(false);
      expect(
        isAlertableInRoomVaultGuard(enc, { x: 4, y: 3 }, vaultRoom, {
          pos: vaultPos,
          alertRadius: 1,
        }),
      ).toBe(false);
      expect(
        isAlertableInRoomVaultGuard(enc, { x: 5, y: 3 }, vaultRoom, {
          pos: vaultPos,
          alertRadius: 1,
        }),
      ).toBe(false);
    });

    it('propagates md >= 2 through hasAlertableInRoomVaultGuard, isDownstreamInRoomVaultGuard (profiled), and countStep10InRoomVaultSentinels', () => {
      const md1East = makeEncounter({ id: 'md1_e', pos: { x: 4, y: 3 } });
      const md1North = makeEncounter({ id: 'md1_n', pos: { x: 3, y: 2 } });
      const md2Diag = makeEncounter({ id: 'md2_ne', pos: { x: 4, y: 2 } });
      const md2East = makeEncounter({ id: 'md2_e', pos: { x: 5, y: 3 } });

      // hasAlertableInRoomVaultGuard
      expect(
        hasAlertableInRoomVaultGuard(
          [md1East, md1North],
          (i) => [md1East, md1North][i]?.pos,
          vaultRoom,
          vaultPos,
          VAULT_ALERT_RADIUS,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
      ).toBe(false);
      expect(
        hasAlertableInRoomVaultGuard(
          [md1East, md2Diag],
          (i) => [md1East, md2Diag][i]?.pos,
          vaultRoom,
          vaultPos,
          VAULT_ALERT_RADIUS,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
      ).toBe(true);

      // isDownstreamInRoomVaultGuard: profiled rejects md === 1 and accepts md === 2; legacy preserves !resolved && pointInRoom
      expect(
        isDownstreamInRoomVaultGuard(
          md1East,
          md1East.pos,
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
          md2Diag,
          md2Diag.pos,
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
          md1East,
          md1East.pos,
          vaultRoom,
          vault,
          false,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
      ).toBe(true);

      // countStep10InRoomVaultSentinels: never counts md === 1 sentinels
      expect(
        countStep10InRoomVaultSentinels(
          [md1East, md1North],
          vaultRoom,
          vault,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
      ).toBe(0);
      expect(
        countStep10InRoomVaultSentinels([md1East, md1North], vaultRoom, vault),
      ).toBe(0);
      expect(
        countStep10InRoomVaultSentinels(
          [md1East, md1North, md2Diag, md2East],
          vaultRoom,
          vault,
          distFromVault,
          gridWidth,
          MAX_WALK_DIST,
        ),
      ).toBe(2);
    });
  });

  describe('2. evaluateCompactVaultInteriorGuardability & selectGuardedCompactVaultInteriorMove skip md < 2 with 100% runtime + validator parity', () => {
    it('expands nextAlertRadius to 12 when in-room E1 sits at md === 1 and far E2 sits at md === 12, achieving runtime + validator closure', () => {
      const map = buildCompactVaultParityMap();
      const vaultPos: Point = { x: 3, y: 3 };
      const encMd1 = makeEncounter({ id: 'enc_inroom_md1', pos: { x: 4, y: 3 } });
      const encFar = makeEncounter({ id: 'enc_far_e2', pos: { x: 15, y: 3 } });
      const encounters = [encMd1, encFar];

      expect(manhattan(encMd1.pos, vaultPos)).toBe(1);
      expect(manhattan(encFar.pos, vaultPos)).toBe(12);

      const evalRes = evaluateCompactVaultInteriorGuardability(
        map.tiles,
        map.width,
        map.height,
        map.vaultRoom,
        vaultPos,
        encounters,
        (i) => encounters[i]?.pos,
        VAULT_ALERT_RADIUS,
      );

      expect(evalRes).toEqual({
        guarded: true,
        hasPostInRoom: false,
        nextAlertRadius: 12,
      });

      // Full runtime + validator closure with expanded alertRadius=12
      const floor = makeFloorFromCompactMap(
        map,
        vaultPos,
        evalRes.nextAlertRadius,
        encounters,
      );
      const val = validateDungeonFloor(floor);
      expect(val.errors, `Expected zero validator errors, got: ${val.errors.join(' | ')}`).toEqual([]);
      expect(val.ok).toBe(true);

      const playerAtVault: DungeonFloor = { ...floor, playerPos: vaultPos };
      const alertRes = alertEncountersNear(
        playerAtVault,
        vaultPos,
        evalRes.nextAlertRadius,
      );
      expect(alertRes.alertedIds).toEqual(['enc_far_e2']);

      const opened = markVaultOpened(playerAtVault, 'vault_f2_0');
      expect(
        alertEncountersNear(opened, vaultPos, evalRes.nextAlertRadius).alertedIds,
      ).toEqual(['enc_far_e2']);

      // Verify pre-fix radius=9 would have produced 0 alerts & validator failure
      expect(alertEncountersNear(playerAtVault, vaultPos, 9).alertedIds).toEqual([]);
      expect(
        validateDungeonFloor(makeFloorFromCompactMap(map, vaultPos, 9, encounters))
          .ok,
      ).toBe(false);
    });

    it('expands nextAlertRadius to 12 when external corridor E1 sits at md === 1 and far E2 sits at md === 12', () => {
      const map = buildCompactVaultParityMap();
      const vaultPos: Point = { x: 4, y: 3 }; // east border of vaultRoom
      const encExtMd1 = makeEncounter({ id: 'enc_ext_md1', pos: { x: 5, y: 3 } }); // corridor tile outside vaultRoom
      const encFar = makeEncounter({ id: 'enc_far_e2', pos: { x: 16, y: 3 } });
      const encounters = [encExtMd1, encFar];

      expect(manhattan(encExtMd1.pos, vaultPos)).toBe(1);
      expect(manhattan(encFar.pos, vaultPos)).toBe(12);

      const evalRes = evaluateCompactVaultInteriorGuardability(
        map.tiles,
        map.width,
        map.height,
        map.vaultRoom,
        vaultPos,
        encounters,
        (i) => encounters[i]?.pos,
        VAULT_ALERT_RADIUS,
      );

      expect(evalRes).toEqual({
        guarded: true,
        hasPostInRoom: false,
        nextAlertRadius: 12,
      });

      const floor = makeFloorFromCompactMap(
        map,
        vaultPos,
        evalRes.nextAlertRadius,
        encounters,
      );
      const val = validateDungeonFloor(floor);
      expect(val.errors, `Expected zero validator errors, got: ${val.errors.join(' | ')}`).toEqual([]);
      expect(val.ok).toBe(true);

      const alertRes = alertEncountersNear(
        { ...floor, playerPos: vaultPos },
        vaultPos,
        evalRes.nextAlertRadius,
      );
      expect(alertRes.alertedIds).toEqual(['enc_far_e2']);
    });

    it('returns guarded: false when the sole encounter (in-room or external) sits at md === 1, and rolls back interior move in selectGuardedCompactVaultInteriorMove', () => {
      const map = buildCompactVaultParityMap();
      const centerPos: Point = { x: 3, y: 3 };
      const doorwayPos: Point = { x: 4, y: 3 };

      // Sole in-room md === 1
      const soleInRoom = [makeEncounter({ id: 'sole_in_md1', pos: { x: 4, y: 3 } })];
      expect(
        evaluateCompactVaultInteriorGuardability(
          map.tiles,
          map.width,
          map.height,
          map.vaultRoom,
          centerPos,
          soleInRoom,
          (i) => soleInRoom[i]?.pos,
          VAULT_ALERT_RADIUS,
        ),
      ).toEqual({
        guarded: false,
        hasPostInRoom: false,
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });

      // Sole external md === 1
      const soleExternal = [makeEncounter({ id: 'sole_ext_md1', pos: { x: 5, y: 3 } })];
      expect(
        evaluateCompactVaultInteriorGuardability(
          map.tiles,
          map.width,
          map.height,
          map.vaultRoom,
          doorwayPos,
          soleExternal,
          (i) => soleExternal[i]?.pos,
          VAULT_ALERT_RADIUS,
        ),
      ).toEqual({
        guarded: false,
        hasPostInRoom: false,
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });

      // selectGuardedCompactVaultInteriorMove rollback:
      // Original doorwayPos=(4,3) is genuinely guarded by in-room encounter at (2,3) (md=2).
      // Interior candidate centerPos=(3,3) puts (2,3) at md=1 (unalertable!) while far encounter (17,3)
      // sits at md=14 > tightMaxRadius=13. Must reject candidate and roll back (return null).
      const inRoomGuard = makeEncounter({ id: 'in_guard', pos: { x: 2, y: 3 } });
      const tooFarGuard = makeEncounter({ id: 'too_far', pos: { x: 17, y: 3 } });
      const encs = [inRoomGuard, tooFarGuard];
      expect(manhattan(doorwayPos, inRoomGuard.pos)).toBe(2);
      expect(manhattan(centerPos, inRoomGuard.pos)).toBe(1);
      expect(manhattan(centerPos, tooFarGuard.pos)).toBe(14);

      const interiorCandidates: readonly CompactVaultInteriorCandidate[] = [
        { pos: centerPos, safe: false, centerDist: 0, encDist: 1 },
      ];
      const selection = selectGuardedCompactVaultInteriorMove({
        tiles: map.tiles,
        width: map.width,
        height: map.height,
        room: map.vaultRoom,
        originalPos: doorwayPos,
        originalSafeFromEnc: true,
        originalNonDoorway: false,
        originalIsDoorway: true,
        interiorCandidates,
        encounters: encs,
        preNudgeEncPos: (i) => encs[i]?.pos,
        // Simulate a nudge planner returning no move (e.g. blocked or empty plan)
        planInRoomEncounterNudges: () => [],
        currentAlertRadius: VAULT_ALERT_RADIUS,
        maxAlertRadius: 13,
      });
      expect(selection).toBeNull();
    });
  });

  describe('3. Downstream Step 9.5/9.6 protection (computeSoleVaultGuardRoomIdsFromState, isExternalVaultGuardPosForState via isVaultGuardedBeforeEvictionFromState, doesPendingPoiBreakVaultGuardFromState)', () => {
    it('computeSoleVaultGuardRoomIdsFromState never lets md === 1 encounters (in-room, corridor, or other room) strip sole-guard protection from the real md >= 2 guard room', () => {
      const m = buildDownstreamChokeMap();
      const realExtGuard = makeEncounter({ id: 'real_ext', pos: { x: 9, y: 4 } }); // md=5, in extGuardRoom (id=2)
      const inRoomMd1 = makeEncounter({ id: 'in_md1', pos: { x: 3, y: 4 } }); // md=1, in vaultRoom
      const corridorMd1 = makeEncounter({ id: 'corr_md1', pos: { x: 5, y: 4 } }); // md=1, corridor
      const corridorMd2 = makeEncounter({ id: 'corr_md2', pos: { x: 6, y: 4 } }); // md=2, corridor
      const inRoomMd2 = makeEncounter({ id: 'in_md2', pos: { x: 2, y: 4 } }); // md=2, in vaultRoom
      const rooms: readonly Room[] = [m.vaultRoom, m.extGuardRoom];

      expect(manhattan(inRoomMd1.pos, m.vaultPos)).toBe(1);
      expect(manhattan(corridorMd1.pos, m.vaultPos)).toBe(1);
      expect(manhattan(corridorMd2.pos, m.vaultPos)).toBe(2);
      expect(manhattan(inRoomMd2.pos, m.vaultPos)).toBe(2);

      // 1) In-room md === 1 must NOT strip protection from extGuardRoom
      expect([
        ...computeSoleVaultGuardRoomIdsFromState(
          [m.ctx],
          [inRoomMd1, realExtGuard],
          rooms,
          m.width,
          true,
        ),
      ]).toEqual([m.extGuardRoom.id]);

      // 2) External corridor md === 1 must NOT set hasCorridorGuard=true and strip protection
      expect([
        ...computeSoleVaultGuardRoomIdsFromState(
          [m.ctx],
          [corridorMd1, realExtGuard],
          rooms,
          m.width,
          true,
        ),
      ]).toEqual([m.extGuardRoom.id]);
      expect([
        ...computeSoleVaultGuardRoomIdsFromState(
          [m.ctx],
          [corridorMd1, realExtGuard],
          rooms,
          m.width,
          false,
        ),
      ]).toEqual([m.extGuardRoom.id]);

      // 3) External md === 1 placed inside another room must NOT inflate guardRoomIds.size to 2
      const adjacentRoom: Room = {
        id: 3,
        x: 5,
        y: 3,
        width: 2,
        height: 3,
        center: { x: 5, y: 4 },
        kind: 'normal',
      };
      expect([
        ...computeSoleVaultGuardRoomIdsFromState(
          [m.ctx],
          [corridorMd1, realExtGuard],
          [m.vaultRoom, m.extGuardRoom, adjacentRoom],
          m.width,
          true,
        ),
      ]).toEqual([m.extGuardRoom.id]);

      // 4) Contrast: genuine md === 2 corridor or in-room guard DOES release sole-guard lock
      expect([
        ...computeSoleVaultGuardRoomIdsFromState(
          [m.ctx],
          [corridorMd2, realExtGuard],
          rooms,
          m.width,
          true,
        ),
      ]).toEqual([]);
      expect([
        ...computeSoleVaultGuardRoomIdsFromState(
          [m.ctx],
          [inRoomMd2, realExtGuard],
          rooms,
          m.width,
          true,
        ),
      ]).toEqual([]);
    });

    it('isExternalVaultGuardPosForState (via isVaultGuardedBeforeEvictionFromState) rejects external md === 0/1 and accepts md === 2', () => {
      const m = buildDownstreamChokeMap();
      const extMd1 = makeEncounter({ id: 'ext_md1', pos: { x: 5, y: 4 } }); // outside vaultRoom, md=1, wd=1
      const extMd2 = makeEncounter({ id: 'ext_md2', pos: { x: 6, y: 4 } }); // outside vaultRoom, md=2, wd=2
      const inRoomMd1 = makeEncounter({ id: 'in_md1', pos: { x: 3, y: 4 } }); // inside vaultRoom, md=1, wd=1
      const inRoomMd2 = makeEncounter({ id: 'in_md2', pos: { x: 2, y: 4 } }); // inside vaultRoom, md=2, wd=2
      const md0 = makeEncounter({ id: 'md0', pos: { x: 4, y: 4 } });

      // External md === 1 must return false for both profiled=true and profiled=false
      expect(isVaultGuardedBeforeEvictionFromState(m.ctx, [extMd1], m.width, true)).toBe(false);
      expect(isVaultGuardedBeforeEvictionFromState(m.ctx, [extMd1], m.width, false)).toBe(false);

      // External md === 0 (vaultRoom undefined) must return false
      const ctxNoRoom: DownstreamVaultGuardContext = {
        ...m.ctx,
        vaultRoom: undefined,
      };
      expect(isVaultGuardedBeforeEvictionFromState(ctxNoRoom, [md0], m.width, true)).toBe(false);
      expect(isVaultGuardedBeforeEvictionFromState(ctxNoRoom, [md0], m.width, false)).toBe(false);

      // External md === 2 must return true for both profiled=true and profiled=false
      expect(isVaultGuardedBeforeEvictionFromState(m.ctx, [extMd2], m.width, true)).toBe(true);
      expect(isVaultGuardedBeforeEvictionFromState(m.ctx, [extMd2], m.width, false)).toBe(true);

      // In-room md === 1 vs md === 2 under profiled=true
      expect(isVaultGuardedBeforeEvictionFromState(m.ctx, [inRoomMd1], m.width, true)).toBe(false);
      expect(isVaultGuardedBeforeEvictionFromState(m.ctx, [inRoomMd2], m.width, true)).toBe(true);
    });

    it('doesPendingPoiBreakVaultGuardFromState detects guard severance even when an unblocked md === 1 encounter (external, in-room, or relocated) remains', () => {
      const m = buildDownstreamChokeMap();
      const realExtGuard = makeEncounter({ id: 'real_ext', pos: { x: 9, y: 4 } }); // md=5, severed by POI at (7, 4)
      const extMd1 = makeEncounter({ id: 'ext_md1', pos: { x: 5, y: 4 } }); // md=1, stays reachable after POI at (7, 4)
      const inRoomMd1 = makeEncounter({ id: 'in_md1', pos: { x: 3, y: 4 } }); // md=1, stays reachable after POI at (7, 4)
      const extMd2 = makeEncounter({ id: 'ext_md2', pos: { x: 6, y: 4 } }); // md=2, stays reachable after POI at (7, 4)
      const poiPos: Point = { x: 7, y: 4 };
      const staticPoiMask = new Uint8Array(m.width * m.height);

      // 1) External md === 1 decoy must NOT hide that POI at (7, 4) severs the sole true guard at (9, 4)
      expect(
        doesPendingPoiBreakVaultGuardFromState(
          poiPos,
          [m.ctx],
          staticPoiMask,
          null,
          [extMd1, realExtGuard],
          m.tiles,
          m.width,
          m.height,
          true,
        ),
      ).toBe(true);
      expect(staticPoiMask[poiPos.y * m.width + poiPos.x]).toBe(0);

      // 2) In-room md === 1 decoy must NOT hide guard severance
      expect(
        doesPendingPoiBreakVaultGuardFromState(
          poiPos,
          [m.ctx],
          staticPoiMask,
          null,
          [inRoomMd1, realExtGuard],
          m.tiles,
          m.width,
          m.height,
          true,
        ),
      ).toBe(true);

      // 3) Relocating the sole true guard onto external md === 1 (5, 4) breaks the vault guard
      const badReloc: readonly PlannedEncounterRelocationMove[] = [
        { encIndex: 0, dest: { x: 5, y: 4 } },
      ];
      expect(
        doesPendingPoiBreakVaultGuardFromState(
          poiPos,
          [m.ctx],
          staticPoiMask,
          badReloc,
          [realExtGuard],
          m.tiles,
          m.width,
          m.height,
          true,
        ),
      ).toBe(true);

      // 4) Contrast: genuine external md === 2 guard at (6, 4) survives POI at (7, 4)
      expect(
        doesPendingPoiBreakVaultGuardFromState(
          poiPos,
          [m.ctx],
          staticPoiMask,
          null,
          [extMd2, realExtGuard],
          m.tiles,
          m.width,
          m.height,
          true,
        ),
      ).toBe(false);
      expect(staticPoiMask[poiPos.y * m.width + poiPos.x]).toBe(0);
    });
  });

  describe('4. Full 5-floor real generateDungeonFloor determinism, zero validator errors, and md >= 2 Vault alert parity', () => {
    it('generates deterministic, validator-clean floors across 1F–5F where every Vault alerts >= 1 encounter strictly at 2 <= manhattan <= alertRadius', () => {
      const seeds = [101, 202, 303, 404, 505, 606, 707, 808, 909, 1010];
      let vaultsVerified = 0;

      for (const floorIndex of [1, 2, 3, 4, 5] as const) {
        const cfg: DungeonConfig = {
          ...ALL_SIX_FLAGS,
          floorIndex,
          isBossFloor: floorIndex === 5,
          useFloorProfile: true,
        };
        for (const seed of seeds) {
          const floorA = generateDungeonFloor(
            createRngCursor(createRngState(seed + floorIndex * 1009)),
            cfg,
          );
          const floorB = generateDungeonFloor(
            createRngCursor(createRngState(seed + floorIndex * 1009)),
            cfg,
          );

          expect(floorA).toEqual(floorB);

          const val = validateDungeonFloor(floorA, {
            requireTrapSafeVaultGuard: true,
          });
          expect(
            val.errors,
            `floor=${floorIndex} seed=${seed} errors: ${val.errors.join(' | ')}`,
          ).toEqual([]);
          expect(val.ok).toBe(true);

          for (const vault of floorA.vaults ?? []) {
            if (vault.opened) continue;
            vaultsVerified += 1;
            const opened = markVaultOpened(
              { ...floorA, playerPos: vault.pos },
              vault.id,
            );
            const alertRes = alertEncountersNear(
              opened,
              vault.pos,
              vault.alertRadius,
            );
            expect(
              alertRes.alertedIds.length,
              `floor=${floorIndex} seed=${seed} vault=${vault.id} must alert >= 1 sentinel`,
            ).toBeGreaterThanOrEqual(1);
            for (const encId of alertRes.alertedIds) {
              const enc = floorA.encounters.find((e) => e.id === encId);
              expect(enc).toBeDefined();
              if (enc === undefined) continue;
              const md = manhattan(enc.pos, vault.pos);
              expect(md).toBeGreaterThanOrEqual(2);
              expect(md).toBeLessThanOrEqual(vault.alertRadius);
            }
          }
        }
      }

      expect(vaultsVerified).toBeGreaterThanOrEqual(40);
    });
  });

  describe('5. Compact interior Sanctuary-alcove non-short-circuit (R1B P1 #1), nudgeMovesIdleGuard, and Step 9/10 helper parity (R1B P2 #1)', () => {
    it('selectGuardedCompactVaultInteriorMove prefers later Pass 1 / Pass 2 guarded candidates over a Sanctuary-isolated unguarded Pass 1 candidate, blocks unguarded idle-guard nudges, and keeps empty-encounter fallback', () => {
      // 10x10 map with 4x4 room x=2..5, y=2..5 split by pillars (4,2)/(4,4)/(4,5) + Sanctuary POI at (4,3).
      // Doorway originalPos=(5,2), sole in-room idle guard at (5,3) (md=1 from originalPos -> isOriginalGuarded()===false).
      const width = 10;
      const height = 10;
      const tiles: TileKind[] = Array<TileKind>(width * height).fill('wall');
      carveRect(tiles, width, 2, 2, 4, 4, 'floor');
      tiles[2 * width + 4] = 'wall';
      tiles[4 * width + 4] = 'wall';
      tiles[5 * width + 4] = 'wall';
      // Corridor outside doorway (5,2) -> (6,2)
      tiles[2 * width + 6] = 'corridor';

      const room: Room = { id: 0, x: 2, y: 2, width: 4, height: 4, center: { x: 3, y: 3 }, kind: 'normal' };
      const staticPoiMask = new Uint8Array(width * height);
      staticPoiMask[3 * width + 4] = 1; // Sanctuary blocks walk between x<=3 and x>=5

      const originalPos: Point = { x: 5, y: 2 };
      const soleGuard = makeEncounter({ id: 'enc_sole', pos: { x: 5, y: 3 } });
      const isolatedCand: CompactVaultInteriorCandidate = {
        pos: { x: 3, y: 3 },
        safe: true,
        encDist: 2,
        centerDist: 0,
      };
      const pass1GuardedCand: CompactVaultInteriorCandidate = {
        pos: { x: 5, y: 5 },
        safe: true,
        encDist: 2,
        centerDist: 2,
      };

      // Case A: Pass 1 cand0=(3,3) is Sanctuary-isolated (guarded=false), Pass 1 cand1=(5,5) is guarded (md=2, wd=2).
      // Must NOT short-circuit on (3,3); must select (5,5).
      const resA = selectGuardedCompactVaultInteriorMove({
        tiles,
        width,
        height,
        room,
        originalPos,
        originalIsDoorway: true,
        originalSafeFromEnc: false,
        originalNonDoorway: false,
        interiorCandidates: [isolatedCand, pass1GuardedCand],
        encounters: [soleGuard],
        preNudgeEncPos: (ei) => (ei === 0 ? soleGuard.pos : undefined),
        currentAlertRadius: VAULT_ALERT_RADIUS,
        planInRoomEncounterNudges: () => null,
        vaultStaticPoiMask: staticPoiMask,
      });
      expect(resA).toEqual({
        pos: { x: 5, y: 5 },
        safeFromEnc: true,
        nonDoorway: true,
        nudgePlan: [],
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });

      // Verify runtime alertEncountersNear parity at selected pos (5,5)
      const runtimeFloorA: DungeonFloor = {
        floorIndex: 1,
        isBossFloor: false,
        stairsUnlocked: true,
        width,
        height,
        tiles,
        visible: Array<boolean>(width * height).fill(true),
        explored: Array<boolean>(width * height).fill(true),
        visionRadius: 5,
        rooms: [room],
        playerPos: { x: 5, y: 5 },
        stairsPos: { x: 2, y: 2 },
        encounters: [soleGuard],
        shrines: [],
        sanctuaries: [{ id: 'sanc_split', pos: { x: 4, y: 3 }, used: false }],
        vaults: [{ id: 'vault_a', pos: { x: 5, y: 5 }, opened: false, alertRadius: VAULT_ALERT_RADIUS }],
      };
      const openedA = markVaultOpened(runtimeFloorA, 'vault_a');
      expect(alertEncountersNear(openedA, { x: 5, y: 5 }, VAULT_ALERT_RADIUS).alertedIds).toEqual(['enc_sole']);

      // Case B: Pass 1 cand0=(3,3) is Sanctuary-isolated, Pass 2 cand1=(5,4) nudges soleGuard (5,3)->(5,2) (md=2, wd=2).
      // Must skip unguarded Pass 1 (3,3) and pick Pass 2 guarded (5,4).
      const pass2GuardedCand: CompactVaultInteriorCandidate = {
        pos: { x: 5, y: 4 },
        safe: false,
        encDist: 1,
        centerDist: 1,
      };
      const resB = selectGuardedCompactVaultInteriorMove({
        tiles,
        width,
        height,
        room,
        originalPos,
        originalIsDoorway: true,
        originalSafeFromEnc: false,
        originalNonDoorway: false,
        interiorCandidates: [isolatedCand, pass2GuardedCand],
        encounters: [soleGuard],
        preNudgeEncPos: (ei) => (ei === 0 ? soleGuard.pos : undefined),
        currentAlertRadius: VAULT_ALERT_RADIUS,
        planInRoomEncounterNudges: (pos) =>
          pos.x === 5 && pos.y === 4 ? [{ encIndex: 0, dest: { x: 5, y: 2 } }] : null,
        vaultStaticPoiMask: staticPoiMask,
      });
      expect(resB).toEqual({
        pos: { x: 5, y: 4 },
        safeFromEnc: true,
        nonDoorway: true,
        nudgePlan: [{ encIndex: 0, dest: { x: 5, y: 2 } }],
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });

      // Case C1: nudgeMovesIdleGuard blocks an unguarded idle-guard Pass 2 nudge even when isOriginalGuarded()===false.
      const pass2BrokenCand: CompactVaultInteriorCandidate = {
        pos: { x: 5, y: 4 },
        safe: false,
        encDist: 1,
        centerDist: 1,
      };
      const resC1 = selectGuardedCompactVaultInteriorMove({
        tiles,
        width,
        height,
        room,
        originalPos,
        originalIsDoorway: true,
        originalSafeFromEnc: true,
        originalNonDoorway: false,
        interiorCandidates: [pass2BrokenCand],
        encounters: [soleGuard],
        preNudgeEncPos: (ei) => (ei === 0 ? soleGuard.pos : undefined),
        currentAlertRadius: VAULT_ALERT_RADIUS,
        // Nudges soleGuard behind the Sanctuary wall to (3,3) -> walkDist=-1 -> guarded=false
        planInRoomEncounterNudges: () => [{ encIndex: 0, dest: { x: 3, y: 3 } }],
        vaultStaticPoiMask: staticPoiMask,
      });
      expect(resC1).toBeNull();

      // Case C2: nudgeMovesIdleGuard also blocks an unguarded in-place nudge when originalIsDoorway===false.
      const resC2 = selectGuardedCompactVaultInteriorMove({
        tiles,
        width,
        height,
        room,
        originalPos,
        originalIsDoorway: false,
        originalSafeFromEnc: false,
        originalNonDoorway: true,
        interiorCandidates: [],
        encounters: [soleGuard],
        preNudgeEncPos: (ei) => (ei === 0 ? soleGuard.pos : undefined),
        currentAlertRadius: VAULT_ALERT_RADIUS,
        planInRoomEncounterNudges: () => [{ encIndex: 0, dest: { x: 3, y: 3 } }],
        vaultStaticPoiMask: staticPoiMask,
      });
      expect(resC2).toBeNull();

      // Case D: encounters=[] preserves admissible unguardedFallback on Pass 1.
      const resD = selectGuardedCompactVaultInteriorMove({
        tiles,
        width,
        height,
        room,
        originalPos,
        originalIsDoorway: true,
        originalSafeFromEnc: true,
        originalNonDoorway: false,
        interiorCandidates: [isolatedCand],
        encounters: [],
        preNudgeEncPos: () => undefined,
        currentAlertRadius: VAULT_ALERT_RADIUS,
        planInRoomEncounterNudges: () => null,
        vaultStaticPoiMask: staticPoiMask,
      });
      expect(resD).toEqual({
        pos: { x: 3, y: 3 },
        safeFromEnc: true,
        nonDoorway: true,
        nudgePlan: [],
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });
    });

    it('Step 9 collectManhattanExternalVaultGuards, Step 9 computeExpandedUnguardedVaultAlertRadius, and Step 10 isStep10AlertableVaultSentinel strictly enforce md >= 2', () => {
      const vaultRoom: Room = { id: 0, x: 2, y: 2, width: 3, height: 3, center: { x: 3, y: 3 }, kind: 'normal' };
      const vaultPos: Point = { x: 4, y: 3 }; // east rim of vaultRoom

      const encInRoom = makeEncounter({ id: 'in_room', pos: { x: 2, y: 3 } }); // md=2, inside room
      const encExtMd1 = makeEncounter({ id: 'ext_md1', pos: { x: 5, y: 3 } }); // md=1, external corridor
      const encExtMd2Idle = makeEncounter({ id: 'ext_md2_idle', pos: { x: 6, y: 3 } }); // md=2, idle
      const encExtMd2Alert = makeEncounter({ id: 'ext_md2_alert', pos: { x: 6, y: 2 }, aiState: 'chasing' }); // md=3, chasing
      const encExtMd9 = makeEncounter({ id: 'ext_md9', pos: { x: 13, y: 3 } }); // md=9
      const encExtMd10 = makeEncounter({ id: 'ext_md10', pos: { x: 14, y: 3 } }); // md=10 > 9
      const encBoss = makeEncounter({ id: 'ext_boss', pos: { x: 6, y: 4 }, tier: 'boss' });
      const encResolved = makeEncounter({ id: 'ext_resolved', pos: { x: 6, y: 1 }, resolved: true });
      const pool = [
        encInRoom,
        encExtMd1,
        encExtMd2Idle,
        encExtMd2Alert,
        encExtMd9,
        encExtMd10,
        encBoss,
        encResolved,
      ];

      // Step 9 & Tier 4.5 collectManhattanExternalVaultGuards (profiled: requireIdle=true)
      const profiledIds = collectManhattanExternalVaultGuards(
        pool,
        vaultRoom,
        vaultPos,
        VAULT_ALERT_RADIUS,
        true,
      ).map((e) => e.enc.id);
      expect(profiledIds).toEqual(['ext_md2_idle', 'ext_md9']);

      // Legacy (requireIdle=false): still strictly excludes md=1, in-room, boss, resolved, md>radius
      const legacyIds = collectManhattanExternalVaultGuards(
        pool,
        vaultRoom,
        vaultPos,
        VAULT_ALERT_RADIUS,
        false,
      ).map((e) => e.enc.id);
      expect(legacyIds).toEqual(['ext_md2_idle', 'ext_md2_alert', 'ext_md9']);

      // Step 9 unguarded fallback computeExpandedUnguardedVaultAlertRadius:
      // md=1 encounter at (5,3) must be skipped so radius expands to 12 for far encounter at (16,3).
      const width = 20;
      const height = 7;
      const tiles: TileKind[] = Array<TileKind>(width * height).fill('wall');
      carveRect(tiles, width, 2, 2, 3, 3, 'floor');
      carveRect(tiles, width, 5, 3, 13, 1, 'corridor');
      const dist = computeSimpleWalkDist(tiles, width, height, vaultPos);
      const farEnc = makeEncounter({ id: 'far_md12', pos: { x: 16, y: 3 } }); // md=12, wd=12

      expect(
        computeExpandedUnguardedVaultAlertRadius(
          [encExtMd1, farEnc],
          vaultPos,
          dist,
          width,
        ),
      ).toBe(12);
      // When ONLY md=1 (and md=0) exist, must NOT expand or accept md<2; returns default minAlertRadius.
      expect(
        computeExpandedUnguardedVaultAlertRadius(
          [encExtMd1, makeEncounter({ id: 'md0', pos: vaultPos })],
          vaultPos,
          dist,
          width,
        ),
      ).toBe(VAULT_ALERT_RADIUS);

      // Step 10 isStep10AlertableVaultSentinel: rejects md=0 and all 4 cardinal md=1, accepts md=2..alertRadius
      expect(isStep10AlertableVaultSentinel(makeEncounter({ id: 's0', pos: vaultPos }), vaultPos, VAULT_ALERT_RADIUS)).toBe(false);
      expect(isStep10AlertableVaultSentinel(encExtMd1, vaultPos, VAULT_ALERT_RADIUS)).toBe(false);
      expect(isStep10AlertableVaultSentinel(makeEncounter({ id: 's1w', pos: { x: 3, y: 3 } }), vaultPos, VAULT_ALERT_RADIUS)).toBe(false);
      expect(isStep10AlertableVaultSentinel(makeEncounter({ id: 's1n', pos: { x: 4, y: 2 } }), vaultPos, VAULT_ALERT_RADIUS)).toBe(false);
      expect(isStep10AlertableVaultSentinel(makeEncounter({ id: 's1s', pos: { x: 4, y: 4 } }), vaultPos, VAULT_ALERT_RADIUS)).toBe(false);
      expect(isStep10AlertableVaultSentinel(encInRoom, vaultPos, VAULT_ALERT_RADIUS)).toBe(true);
      expect(isStep10AlertableVaultSentinel(encExtMd2Idle, vaultPos, VAULT_ALERT_RADIUS)).toBe(true);
      expect(isStep10AlertableVaultSentinel(encExtMd9, vaultPos, VAULT_ALERT_RADIUS)).toBe(true);
      expect(isStep10AlertableVaultSentinel(encExtMd10, vaultPos, VAULT_ALERT_RADIUS)).toBe(false);
      expect(isStep10AlertableVaultSentinel(encExtMd2Alert, vaultPos, VAULT_ALERT_RADIUS)).toBe(false);
      expect(isStep10AlertableVaultSentinel(encBoss, vaultPos, VAULT_ALERT_RADIUS)).toBe(false);
      expect(isStep10AlertableVaultSentinel(encResolved, vaultPos, VAULT_ALERT_RADIUS)).toBe(false);
    });
  });
});
