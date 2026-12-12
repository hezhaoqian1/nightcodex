import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  generateDungeonFloor,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type Room,
  type SanctuaryNode,
  type TileKind,
} from '../src/sim/dungeon';
import {
  evaluateCompactVaultInteriorGuardability,
  selectGuardedCompactVaultInteriorMove,
  type CompactVaultInteriorCandidate,
  type PlannedEncounterRelocationMove,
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
const TIGHT_MAX_VAULT_ALERT_RADIUS = 13;

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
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

function makeCompactFloorFixture(params: {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
  readonly rooms: readonly Room[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly encounters: readonly EncounterNode[];
  readonly vaultPos: Point;
  readonly alertRadius: number;
  readonly sanctuaries?: readonly SanctuaryNode[];
}): DungeonFloor {
  const total = params.width * params.height;
  return {
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    width: params.width,
    height: params.height,
    tiles: params.tiles.slice(),
    rooms: params.rooms.slice(),
    playerPos: params.playerPos,
    stairsPos: params.stairsPos,
    encounters: params.encounters.slice(),
    shrines: [],
    sanctuaries: params.sanctuaries?.slice(),
    vaults: [
      {
        id: 'vault_f2_0',
        pos: params.vaultPos,
        opened: false,
        alertRadius: params.alertRadius,
      },
    ],
    explored: new Array<boolean>(total).fill(true),
    visible: new Array<boolean>(total).fill(true),
    visionRadius: 5,
  };
}

/**
 * Builds a 24x14 compact map with:
 * - Spawn room at x=1..3, y=10..12
 * - Vault room (3x3) at x=2..4, y=2..4 with east doorway at (4, 2) -> corridor (5..15, 2)
 * - Guard/stairs room at x=16..20, y=1..5 (sole external guard at (17, 2) => manhattan=13 from (4,2), 14 from (3,2))
 * - All interior tiles of Vault room have x <= 3 or y >= 3 (so every interior tile is at manhattan >= 14 from (17, 2),
 *   EXCEPT when guard sits at (17, 3) where (4, 3) is at manhattan=13 and (3, 3) is at manhattan=14).
 */
function buildManhattanBoundaryMap(guardPos: Point): {
  readonly width: number;
  readonly height: number;
  readonly tiles: TileKind[];
  readonly vaultRoom: Room;
  readonly rooms: Room[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly guardEnc: EncounterNode;
  readonly doorwayPos: Point;
} {
  const width = 24;
  const height = 14;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');

  // Vault room: x=2..4, y=2..4 (3x3), center=(3,3)
  carveRect(tiles, width, 2, 2, 3, 3, 'floor');
  // Corridor east from (4,2) to guard room (16,2)
  for (let x = 5; x <= 15; x += 1) {
    tiles[2 * width + x] = 'corridor';
  }
  // Guard room: x=16..20, y=1..5
  carveRect(tiles, width, 16, 1, 5, 5, 'floor');
  // Spawn room: x=1..3, y=9..11 connected down to guard room via south corridor
  carveRect(tiles, width, 1, 9, 3, 3, 'floor');
  for (let x = 4; x <= 18; x += 1) {
    tiles[10 * width + x] = 'corridor';
  }
  for (let y = 6; y <= 9; y += 1) {
    tiles[y * width + 18] = 'corridor';
  }

  const stairsPos: Point = { x: 20, y: 5 };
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
  const guardRoom: Room = {
    id: 1,
    x: 16,
    y: 1,
    width: 5,
    height: 5,
    center: { x: 18, y: 3 },
    kind: 'stairs',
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

  const guardEnc = makeEncounter({ id: 'ext_guard_0', pos: guardPos });

  return {
    width,
    height,
    tiles,
    vaultRoom,
    rooms: [vaultRoom, guardRoom, spawnRoom],
    playerPos: { x: 2, y: 10 },
    stairsPos,
    guardEnc,
    doorwayPos: { x: 4, y: 2 },
  };
}

/**
 * Builds a 20x14 compact map with a U-shaped corridor detour between the Vault room
 * doorway `(4, 4)` and the sole external guard at `(11, 4)`:
 * - Manhattan from doorway `(4, 4)` to guard `(11, 4)` is `7 <= 13`
 * - Path goes east to `(5, 4)` (1), north `(5, 3)..(5, 1)` (4), east `(6, 1)..(11, 1)` (10),
 *   wait: we tune the U-detour height so walkDist from `(4, 4)` to `(11, 4)` is EXACTLY `17`
 *   (`17 - 4 = 13 === TIGHT_MAX_VAULT_ALERT_RADIUS`) and walkDist from interior `(3, 4)` is `18`
 *   (`18 - 4 = 14 > 13`)!
 *
 * Exact step count from `(4, 4)` -> `(11, 4)`:
 *   (4,4) -> (5,4) [1] -> (5,5) [2] -> (5,6) [3] -> (5,7) [4] -> (5,8) [5] -> (5,9) [6]
 *   -> (6,9) [7] -> (7,9) [8] -> (8,9) [9] -> (9,9) [10] -> (10,9) [11] -> (11,9) [12]
 *   -> (11,8) [13] -> (11,7) [14] -> (11,6) [15] -> (11,5) [16] -> (11,4) [17]!
 *   Every interior tile in vaultRoom (x=2..4, y=2..4 except doorway (4,4)) has walkDist >= 18!
 */
function buildWalkDetourBoundaryMap(): {
  readonly width: number;
  readonly height: number;
  readonly tiles: TileKind[];
  readonly vaultRoom: Room;
  readonly rooms: Room[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly guardEnc: EncounterNode;
  readonly doorwayPos: Point;
  readonly interiorPos: Point;
} {
  const width = 20;
  const height = 14;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');

  // Vault room: x=2..4, y=2..4 (3x3), sole exit at east doorway (4,4) -> (5,4)
  carveRect(tiles, width, 2, 2, 3, 3, 'floor');
  // U-shaped detour corridor: (5,4) down to (5,9), right to (11,9), up to (11,5)
  for (let y = 4; y <= 9; y += 1) {
    tiles[y * width + 5] = 'corridor';
  }
  for (let x = 6; x <= 11; x += 1) {
    tiles[9 * width + x] = 'corridor';
  }
  for (let y = 5; y <= 8; y += 1) {
    tiles[y * width + 11] = 'corridor';
  }
  // Guard/stairs room: x=10..14, y=1..4
  carveRect(tiles, width, 10, 1, 5, 4, 'floor');
  // Spawn room: x=15..17, y=9..11 connected to corridor at (11,9)
  carveRect(tiles, width, 15, 9, 3, 3, 'floor');
  for (let x = 12; x <= 14; x += 1) {
    tiles[9 * width + x] = 'corridor';
  }

  const stairsPos: Point = { x: 14, y: 1 };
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
  const guardRoom: Room = {
    id: 1,
    x: 10,
    y: 1,
    width: 5,
    height: 4,
    center: { x: 12, y: 2 },
    kind: 'stairs',
  };
  const spawnRoom: Room = {
    id: 2,
    x: 15,
    y: 9,
    width: 3,
    height: 3,
    center: { x: 16, y: 10 },
    kind: 'spawn',
  };

  return {
    width,
    height,
    tiles,
    vaultRoom,
    rooms: [vaultRoom, guardRoom, spawnRoom],
    playerPos: { x: 16, y: 10 },
    stairsPos,
    guardEnc: makeEncounter({ id: 'ext_guard_detour', pos: { x: 11, y: 4 } }),
    doorwayPos: { x: 4, y: 4 },
    interiorPos: { x: 3, y: 4 },
  };
}

/**
 * Builds a 20x14 compact map where a shared Sanctuary POI + interior pillars
 * partition the Vault room into a doorway half (`x = 5`) connected to the sole
 * external guard (`walkDist = 5 <= 13`) and an interior alcove (`x = 2..3`)
 * completely blocked from the guard by `vaultStaticPoiMask` (`walkDist = -1`,
 * `minRequiredAlertRadius = Number.MAX_SAFE_INTEGER > MAX_VAULT_ALERT_RADIUS`).
 */
function buildStaticPoiIsolatedAlcoveMap(): {
  readonly width: number;
  readonly height: number;
  readonly tiles: TileKind[];
  readonly vaultRoom: Room;
  readonly rooms: Room[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly sanctuary: SanctuaryNode;
  readonly staticPoiMask: Uint8Array;
  readonly guardEnc: EncounterNode;
  readonly doorwayPos: Point;
  readonly blockedInteriorPos: Point;
  readonly unblockedInteriorPos: Point;
} {
  const width = 20;
  const height = 14;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');

  // Vault room: x=2..5, y=2..4 (4x3)
  carveRect(tiles, width, 2, 2, 4, 3, 'floor');
  // Internal stone pillars at (4, 2) and (4, 4) leaving 1-wide pinch at (4, 3)
  tiles[2 * width + 4] = 'wall';
  tiles[4 * width + 4] = 'wall';
  // Corridor east from (5, 2) to guard room (9..12, 2..4)
  for (let x = 6; x <= 8; x += 1) {
    tiles[2 * width + x] = 'corridor';
  }
  carveRect(tiles, width, 9, 2, 4, 3, 'floor');
  // Spawn room: x=14..16, y=9..11 connected north to guard room
  carveRect(tiles, width, 14, 9, 3, 3, 'floor');
  for (let y = 5; y <= 8; y += 1) {
    tiles[y * width + 11] = 'corridor';
  }
  for (let x = 11; x <= 13; x += 1) {
    tiles[9 * width + x] = 'corridor';
  }

  const stairsPos: Point = { x: 12, y: 4 };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';

  const sanctuary: SanctuaryNode = {
    id: 'sanctuary_f2_0',
    pos: { x: 4, y: 3 },
    used: false,
  };
  const staticPoiMask = new Uint8Array(width * height);
  staticPoiMask[sanctuary.pos.y * width + sanctuary.pos.x] = 1;
  staticPoiMask[stairsPos.y * width + stairsPos.x] = 1;

  const vaultRoom: Room = {
    id: 0,
    x: 2,
    y: 2,
    width: 4,
    height: 3,
    center: { x: 3, y: 3 },
    kind: 'vault',
  };
  const guardRoom: Room = {
    id: 1,
    x: 9,
    y: 2,
    width: 4,
    height: 3,
    center: { x: 10, y: 3 },
    kind: 'stairs',
  };
  const spawnRoom: Room = {
    id: 2,
    x: 14,
    y: 9,
    width: 3,
    height: 3,
    center: { x: 15, y: 10 },
    kind: 'spawn',
  };

  return {
    width,
    height,
    tiles,
    vaultRoom,
    rooms: [vaultRoom, guardRoom, spawnRoom],
    playerPos: { x: 15, y: 10 },
    stairsPos,
    sanctuary,
    staticPoiMask,
    guardEnc: makeEncounter({ id: 'ext_guard_poi', pos: { x: 10, y: 2 } }),
    doorwayPos: { x: 5, y: 2 },
    blockedInteriorPos: { x: 3, y: 3 },
    unblockedInteriorPos: { x: 5, y: 4 },
  };
}

describe('[WORLD-AUD-4.14][P1] Compact Vault Interior Rescue Guardability Rollback', () => {
  describe('1. evaluateCompactVaultInteriorGuardability exact boundary & obstacle semantics', () => {
    it('accepts doorway at manhattan=13 and rejects interior at manhattan=14 under maxAlertRadius=13 (verified against alertEncountersNear + validateDungeonFloor)', () => {
      const m = buildManhattanBoundaryMap({ x: 17, y: 2 });
      const interiorPos: Point = { x: 3, y: 2 };
      const encounters = [m.guardEnc];
      const getEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;

      expect(manhattan(m.doorwayPos, m.guardEnc.pos)).toBe(13);
      expect(manhattan(interiorPos, m.guardEnc.pos)).toBe(14);

      const doorwayEval = evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.vaultRoom,
        m.doorwayPos,
        encounters,
        getEncPos,
        TIGHT_MAX_VAULT_ALERT_RADIUS,
        null,
        null,
        TIGHT_MAX_VAULT_ALERT_RADIUS,
      );
      expect(doorwayEval).toEqual({
        guarded: true,
        hasPostInRoom: false,
        nextAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });

      const interiorEval = evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.vaultRoom,
        interiorPos,
        encounters,
        getEncPos,
        TIGHT_MAX_VAULT_ALERT_RADIUS,
        null,
        null,
        TIGHT_MAX_VAULT_ALERT_RADIUS,
      );
      expect(interiorEval).toEqual({
        guarded: false,
        hasPostInRoom: false,
        nextAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });

      // Confirm runtime alertEncountersNear & validateDungeonFloor agreement:
      const doorwayFloor = makeCompactFloorFixture({
        width: m.width,
        height: m.height,
        tiles: m.tiles,
        rooms: m.rooms,
        playerPos: m.playerPos,
        stairsPos: m.stairsPos,
        encounters,
        vaultPos: m.doorwayPos,
        alertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      const doorwayAlerts = alertEncountersNear(
        doorwayFloor,
        m.doorwayPos,
        TIGHT_MAX_VAULT_ALERT_RADIUS,
      );
      expect(doorwayAlerts.alertedIds).toEqual(['ext_guard_0']);
      const doorwayVal = validateDungeonFloor(doorwayFloor);
      expect(
        doorwayVal.errors.filter((e) => e.includes('Unguarded vault')),
      ).toEqual([]);

      const interiorFloor = makeCompactFloorFixture({
        width: m.width,
        height: m.height,
        tiles: m.tiles,
        rooms: m.rooms,
        playerPos: m.playerPos,
        stairsPos: m.stairsPos,
        encounters,
        vaultPos: interiorPos,
        alertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      const interiorAlerts = alertEncountersNear(
        interiorFloor,
        interiorPos,
        TIGHT_MAX_VAULT_ALERT_RADIUS,
      );
      expect(interiorAlerts.alertedIds).toEqual([]);
      const interiorVal = validateDungeonFloor(interiorFloor);
      expect(
        interiorVal.errors.some((e) => e.includes('Unguarded vault')),
      ).toBe(true);
    });

    it('accepts doorway at obstacle-detour walkDist=17 (17-4=13) and rejects interior at walkDist=18 (18-4=14 > 13)', () => {
      const m = buildWalkDetourBoundaryMap();
      const encounters = [m.guardEnc];
      const getEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;

      // Both positions are well inside Manhattan <= 13, so only walkDist decides guardability.
      expect(manhattan(m.doorwayPos, m.guardEnc.pos)).toBe(7);
      expect(manhattan(m.interiorPos, m.guardEnc.pos)).toBe(8);

      const doorwayEval = evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.vaultRoom,
        m.doorwayPos,
        encounters,
        getEncPos,
        TIGHT_MAX_VAULT_ALERT_RADIUS,
        null,
        null,
        TIGHT_MAX_VAULT_ALERT_RADIUS,
      );
      expect(doorwayEval).toEqual({
        guarded: true,
        hasPostInRoom: false,
        nextAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });

      const interiorEval = evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.vaultRoom,
        m.interiorPos,
        encounters,
        getEncPos,
        TIGHT_MAX_VAULT_ALERT_RADIUS,
        null,
        null,
        TIGHT_MAX_VAULT_ALERT_RADIUS,
      );
      expect(interiorEval).toEqual({
        guarded: false,
        hasPostInRoom: false,
        nextAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });

      // Confirm runtime alertEncountersNear & validateDungeonFloor agreement:
      const doorwayFloor = makeCompactFloorFixture({
        width: m.width,
        height: m.height,
        tiles: m.tiles,
        rooms: m.rooms,
        playerPos: m.playerPos,
        stairsPos: m.stairsPos,
        encounters,
        vaultPos: m.doorwayPos,
        alertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      expect(
        alertEncountersNear(
          doorwayFloor,
          m.doorwayPos,
          TIGHT_MAX_VAULT_ALERT_RADIUS,
        ).alertedIds,
      ).toEqual(['ext_guard_detour']);
      expect(
        validateDungeonFloor(doorwayFloor).errors.filter((e) =>
          e.includes('Unguarded vault'),
        ),
      ).toEqual([]);

      const interiorFloor = makeCompactFloorFixture({
        width: m.width,
        height: m.height,
        tiles: m.tiles,
        rooms: m.rooms,
        playerPos: m.playerPos,
        stairsPos: m.stairsPos,
        encounters,
        vaultPos: m.interiorPos,
        alertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      expect(
        alertEncountersNear(
          interiorFloor,
          m.interiorPos,
          TIGHT_MAX_VAULT_ALERT_RADIUS,
        ).alertedIds,
      ).toEqual([]);
      expect(
        validateDungeonFloor(interiorFloor).errors.some((e) =>
          e.includes('Unguarded vault'),
        ),
      ).toBe(true);
    });

    it('rejects a static-POI-isolated interior alcove (walkDist=-1, minRequiredAlertRadius=MAX_SAFE_INTEGER) even under default MAX_VAULT_ALERT_RADIUS', () => {
      const m = buildStaticPoiIsolatedAlcoveMap();
      const encounters = [m.guardEnc];
      const getEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;

      const doorwayEval = evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.vaultRoom,
        m.doorwayPos,
        encounters,
        getEncPos,
        VAULT_ALERT_RADIUS,
        null,
        m.staticPoiMask,
      );
      expect(doorwayEval).toEqual({
        guarded: true,
        hasPostInRoom: false,
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });

      const blockedEval = evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.vaultRoom,
        m.blockedInteriorPos,
        encounters,
        getEncPos,
        VAULT_ALERT_RADIUS,
        null,
        m.staticPoiMask,
      );
      expect(blockedEval).toEqual({
        guarded: false,
        hasPostInRoom: false,
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });

      const blockedFloor = makeCompactFloorFixture({
        width: m.width,
        height: m.height,
        tiles: m.tiles,
        rooms: m.rooms,
        playerPos: m.playerPos,
        stairsPos: m.stairsPos,
        encounters,
        vaultPos: m.blockedInteriorPos,
        alertRadius: VAULT_ALERT_RADIUS,
        sanctuaries: [m.sanctuary],
      });
      expect(
        alertEncountersNear(
          blockedFloor,
          m.blockedInteriorPos,
          VAULT_ALERT_RADIUS,
        ).alertedIds,
      ).toEqual([]);
      expect(
        validateDungeonFloor(blockedFloor).errors.some((e) =>
          e.includes('Unguarded vault'),
        ),
      ).toBe(true);
    });

    it('recognizes alertable in-room guards and ignores resolved, boss, or already-chasing encounters', () => {
      const m = buildManhattanBoundaryMap({ x: 17, y: 2 });
      const interiorPos: Point = { x: 3, y: 3 };

      const idleInRoom = makeEncounter({ id: 'in_room_idle', pos: { x: 2, y: 2 } });
      const inRoomEval = evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.vaultRoom,
        interiorPos,
        [idleInRoom],
        (ei) => (ei === 0 ? idleInRoom.pos : undefined),
        VAULT_ALERT_RADIUS,
      );
      expect(inRoomEval).toEqual({
        guarded: true,
        hasPostInRoom: true,
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });

      const nonEligible: EncounterNode[] = [
        makeEncounter({ id: 'resolved_e', pos: { x: 2, y: 2 }, resolved: true }),
        makeEncounter({ id: 'boss_e', pos: { x: 4, y: 4 }, tier: 'boss' }),
        makeEncounter({ id: 'chasing_e', pos: { x: 2, y: 4 }, aiState: 'chasing' }),
      ];
      const nonEligibleEval = evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.vaultRoom,
        interiorPos,
        nonEligible,
        (ei) => nonEligible[ei]?.pos,
        VAULT_ALERT_RADIUS,
      );
      expect(nonEligibleEval).toEqual({
        guarded: false,
        hasPostInRoom: false,
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });
    });
  });

  describe('2. selectGuardedCompactVaultInteriorMove fallback & complete rollback', () => {
    it('skips unguarded firstInterior (manhattan=14) and selects the first remaining guarded interior tile (manhattan=12) in exact deterministic sort order', () => {
      // Guard at (16, 3):
      // - doorwayPos (4, 2): |16-4| + |3-2| = 13 (guarded at 13!)
      // - cand0 (3, 2): |16-3| + |3-2| = 14 > 13 (REJECTED!)
      // - cand1 (4, 3): |16-4| + |3-3| = 12 <= 13 (SELECTED first in candidate order!)
      // - cand2 (3, 3): |16-3| + |3-3| = 13 <= 13 (also guarded, comes after cand1)
      const m = buildManhattanBoundaryMap({ x: 16, y: 3 });
      const encounters = [m.guardEnc];
      const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;

      const interiorCandidates: readonly CompactVaultInteriorCandidate[] = [
        { pos: { x: 3, y: 2 }, safe: true, centerDist: 1, encDist: 14 },
        { pos: { x: 4, y: 3 }, safe: true, centerDist: 1, encDist: 12 },
        { pos: { x: 3, y: 3 }, safe: true, centerDist: 0, encDist: 13 },
      ];
      expect(manhattan(m.doorwayPos, m.guardEnc.pos)).toBe(13);
      expect(manhattan({ x: 3, y: 2 }, m.guardEnc.pos)).toBe(14);
      expect(manhattan({ x: 4, y: 3 }, m.guardEnc.pos)).toBe(12);
      expect(manhattan({ x: 3, y: 3 }, m.guardEnc.pos)).toBe(13);

      const selection = selectGuardedCompactVaultInteriorMove({
        tiles: m.tiles,
        width: m.width,
        height: m.height,
        room: m.vaultRoom,
        originalPos: m.doorwayPos,
        originalSafeFromEnc: true,
        originalNonDoorway: false,
        originalIsDoorway: true,
        interiorCandidates,
        encounters,
        preNudgeEncPos,
        planInRoomEncounterNudges: () => [],
        currentAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
        maxAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });

      expect(selection).toEqual({
        pos: { x: 4, y: 3 },
        safeFromEnc: true,
        nonDoorway: true,
        nudgePlan: [],
        nextAlertRadius: 12,
      });

      // Verify alertEncountersNear wakes >= 1 on chosen (4, 3) and 0 on rejected (3, 2)
      const selectedFloor = makeCompactFloorFixture({
        width: m.width,
        height: m.height,
        tiles: m.tiles,
        rooms: m.rooms,
        playerPos: m.playerPos,
        stairsPos: m.stairsPos,
        encounters,
        vaultPos: { x: 4, y: 3 },
        alertRadius: 12,
      });
      expect(
        alertEncountersNear(selectedFloor, { x: 4, y: 3 }, 12).alertedIds.length,
      ).toBeGreaterThanOrEqual(1);

      const rejectedFloor = makeCompactFloorFixture({
        width: m.width,
        height: m.height,
        tiles: m.tiles,
        rooms: m.rooms,
        playerPos: m.playerPos,
        stairsPos: m.stairsPos,
        encounters,
        vaultPos: { x: 3, y: 2 },
        alertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      expect(
        alertEncountersNear(
          rejectedFloor,
          { x: 3, y: 2 },
          TIGHT_MAX_VAULT_ALERT_RADIUS,
        ).alertedIds,
      ).toEqual([]);
    });

    it('rolls back completely (returns null, keeping doorway pos and empty nudges) when NO interior tile stays <= maxAlertRadius under manhattan=13->14 AND walkDist=17->18', () => {
      // Scenario A: Manhattan 13 -> 14 on every interior tile of the 3x3 Vault room
      const mMan = buildManhattanBoundaryMap({ x: 17, y: 2 });
      const manEncs = [mMan.guardEnc];
      const manInteriorCandidates: readonly CompactVaultInteriorCandidate[] = [
        { pos: { x: 3, y: 3 }, safe: true, centerDist: 0, encDist: 15 },
        { pos: { x: 3, y: 2 }, safe: true, centerDist: 1, encDist: 14 },
        { pos: { x: 4, y: 3 }, safe: true, centerDist: 1, encDist: 14 },
        { pos: { x: 2, y: 3 }, safe: true, centerDist: 1, encDist: 16 },
        { pos: { x: 3, y: 4 }, safe: true, centerDist: 1, encDist: 16 },
        { pos: { x: 2, y: 2 }, safe: true, centerDist: 2, encDist: 15 },
        { pos: { x: 4, y: 4 }, safe: true, centerDist: 2, encDist: 15 },
        { pos: { x: 2, y: 4 }, safe: true, centerDist: 2, encDist: 17 },
      ];
      for (const c of manInteriorCandidates) {
        expect(manhattan(c.pos, mMan.guardEnc.pos)).toBeGreaterThanOrEqual(14);
      }

      const manRollback = selectGuardedCompactVaultInteriorMove({
        tiles: mMan.tiles,
        width: mMan.width,
        height: mMan.height,
        room: mMan.vaultRoom,
        originalPos: mMan.doorwayPos,
        originalSafeFromEnc: true,
        originalNonDoorway: false,
        originalIsDoorway: true,
        interiorCandidates: manInteriorCandidates,
        encounters: manEncs,
        preNudgeEncPos: (ei) => manEncs[ei]?.pos,
        planInRoomEncounterNudges: () => [],
        currentAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
        maxAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      expect(manRollback).toBeNull();

      // Kept doorway position alerts >= 1, while rejected firstInterior alerts 0:
      const keptManFloor = makeCompactFloorFixture({
        width: mMan.width,
        height: mMan.height,
        tiles: mMan.tiles,
        rooms: mMan.rooms,
        playerPos: mMan.playerPos,
        stairsPos: mMan.stairsPos,
        encounters: manEncs,
        vaultPos: mMan.doorwayPos,
        alertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      expect(
        alertEncountersNear(
          keptManFloor,
          mMan.doorwayPos,
          TIGHT_MAX_VAULT_ALERT_RADIUS,
        ).alertedIds,
      ).toEqual(['ext_guard_0']);
      expect(
        validateDungeonFloor(keptManFloor).errors.filter((e) =>
          e.includes('Unguarded vault'),
        ),
      ).toEqual([]);

      // Scenario B: Obstacle detour walkDist 17 -> 18+ on every interior tile
      const mDetour = buildWalkDetourBoundaryMap();
      const detourEncs = [mDetour.guardEnc];
      const detourCandidates: readonly CompactVaultInteriorCandidate[] = [
        { pos: { x: 3, y: 3 }, safe: true, centerDist: 0, encDist: 9 },
        { pos: { x: 3, y: 4 }, safe: true, centerDist: 1, encDist: 8 },
        { pos: { x: 4, y: 3 }, safe: true, centerDist: 1, encDist: 8 },
        { pos: { x: 2, y: 4 }, safe: true, centerDist: 2, encDist: 9 },
      ];
      const detourRollback = selectGuardedCompactVaultInteriorMove({
        tiles: mDetour.tiles,
        width: mDetour.width,
        height: mDetour.height,
        room: mDetour.vaultRoom,
        originalPos: mDetour.doorwayPos,
        originalSafeFromEnc: true,
        originalNonDoorway: false,
        originalIsDoorway: true,
        interiorCandidates: detourCandidates,
        encounters: detourEncs,
        preNudgeEncPos: (ei) => detourEncs[ei]?.pos,
        planInRoomEncounterNudges: () => [],
        currentAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
        maxAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      expect(detourRollback).toBeNull();

      const keptDetourFloor = makeCompactFloorFixture({
        width: mDetour.width,
        height: mDetour.height,
        tiles: mDetour.tiles,
        rooms: mDetour.rooms,
        playerPos: mDetour.playerPos,
        stairsPos: mDetour.stairsPos,
        encounters: detourEncs,
        vaultPos: mDetour.doorwayPos,
        alertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      expect(
        alertEncountersNear(
          keptDetourFloor,
          mDetour.doorwayPos,
          TIGHT_MAX_VAULT_ALERT_RADIUS,
        ).alertedIds,
      ).toEqual(['ext_guard_detour']);
    });

    it('skips static-POI-isolated interior tiles and rolls back under default MAX_VAULT_ALERT_RADIUS when all interior tiles are cut off', () => {
      const m = buildStaticPoiIsolatedAlcoveMap();
      const encounters = [m.guardEnc];
      const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;

      // Case A: blocked alcove first, unblocked doorway-side interior second -> picks unblocked!
      const withFallback = selectGuardedCompactVaultInteriorMove({
        tiles: m.tiles,
        width: m.width,
        height: m.height,
        room: m.vaultRoom,
        originalPos: m.doorwayPos,
        originalSafeFromEnc: true,
        originalNonDoorway: false,
        originalIsDoorway: true,
        interiorCandidates: [
          { pos: m.blockedInteriorPos, safe: true, centerDist: 0, encDist: 8 },
          { pos: m.unblockedInteriorPos, safe: true, centerDist: 3, encDist: 7 },
        ],
        encounters,
        preNudgeEncPos,
        planInRoomEncounterNudges: () => [],
        currentAlertRadius: VAULT_ALERT_RADIUS,
        vaultStaticPoiMask: m.staticPoiMask,
      });
      expect(withFallback).toEqual({
        pos: m.unblockedInteriorPos,
        safeFromEnc: true,
        nonDoorway: true,
        nudgePlan: [],
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });

      // Case B: ONLY blocked alcove tiles available -> clean rollback (returns null)!
      const fullRollback = selectGuardedCompactVaultInteriorMove({
        tiles: m.tiles,
        width: m.width,
        height: m.height,
        room: m.vaultRoom,
        originalPos: m.doorwayPos,
        originalSafeFromEnc: true,
        originalNonDoorway: false,
        originalIsDoorway: true,
        interiorCandidates: [
          { pos: m.blockedInteriorPos, safe: true, centerDist: 0, encDist: 8 },
          { pos: { x: 2, y: 2 }, safe: true, centerDist: 2, encDist: 8 },
          { pos: { x: 2, y: 4 }, safe: true, centerDist: 2, encDist: 10 },
        ],
        encounters,
        preNudgeEncPos,
        planInRoomEncounterNudges: () => [],
        currentAlertRadius: VAULT_ALERT_RADIUS,
        vaultStaticPoiMask: m.staticPoiMask,
      });
      expect(fullRollback).toBeNull();
    });

    it('rejects nudged interior / in-place candidates whose nudge breaks guardability of the sole guard, and rolls back cleanly with zero nudges', () => {
      const m = buildStaticPoiIsolatedAlcoveMap();
      // Sole guard starts inside vaultRoom on the doorway side at (5, 3) adjacent to doorway (5, 2)
      const soleGuard = makeEncounter({ id: 'in_room_sole', pos: { x: 5, y: 3 } });
      const encounters = [soleGuard];
      const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;

      // Bad nudge moves soleGuard behind the Sanctuary POI to (2, 3), severing path to (5, 4) & (5, 2)!
      const badNudge: readonly PlannedEncounterRelocationMove[] = [
        { encIndex: 0, dest: { x: 2, y: 3 } },
      ];
      // Good nudge moves soleGuard to (5, 2), staying unblocked from (5, 4)!
      const goodNudge: readonly PlannedEncounterRelocationMove[] = [
        { encIndex: 0, dest: { x: 5, y: 2 } },
      ];

      // 1) Unsafe interior cand0 gets badNudge (rejected!), cand1 gets goodNudge (accepted!)
      const selectedSecond = selectGuardedCompactVaultInteriorMove({
        tiles: m.tiles,
        width: m.width,
        height: m.height,
        room: m.vaultRoom,
        originalPos: m.doorwayPos,
        originalSafeFromEnc: false,
        originalNonDoorway: false,
        originalIsDoorway: true,
        interiorCandidates: [
          { pos: m.blockedInteriorPos, safe: false, centerDist: 0, encDist: 1 },
          { pos: m.unblockedInteriorPos, safe: false, centerDist: 3, encDist: 1 },
        ],
        encounters,
        preNudgeEncPos,
        planInRoomEncounterNudges: (targetPos) =>
          targetPos.x === m.blockedInteriorPos.x && targetPos.y === m.blockedInteriorPos.y
            ? [{ encIndex: 0, dest: { x: 5, y: 4 } }] // blocked from (3, 3) by sanctuary at (4, 3)
            : goodNudge,
        currentAlertRadius: VAULT_ALERT_RADIUS,
        vaultStaticPoiMask: m.staticPoiMask,
      });
      expect(selectedSecond).toEqual({
        pos: m.unblockedInteriorPos,
        safeFromEnc: true,
        nonDoorway: true,
        nudgePlan: goodNudge,
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });

      // 2) In-place non-doorway point-blank nudge that breaks guardability -> rolls back cleanly (null)!
      const inPlaceRollback = selectGuardedCompactVaultInteriorMove({
        tiles: m.tiles,
        width: m.width,
        height: m.height,
        room: m.vaultRoom,
        originalPos: m.unblockedInteriorPos,
        originalSafeFromEnc: false,
        originalNonDoorway: true,
        originalIsDoorway: false,
        interiorCandidates: [],
        encounters,
        preNudgeEncPos,
        planInRoomEncounterNudges: () => badNudge,
        currentAlertRadius: VAULT_ALERT_RADIUS,
        vaultStaticPoiMask: m.staticPoiMask,
      });
      expect(inPlaceRollback).toBeNull();
    });

    it('preserves legacy rescue move when originalPos was already unguarded (no guard to regress)', () => {
      const m = buildManhattanBoundaryMap({ x: 17, y: 2 });
      // Zero idle non-boss encounters on the floor:
      const encounters: readonly EncounterNode[] = [];
      const firstInterior: CompactVaultInteriorCandidate = {
        pos: { x: 3, y: 3 },
        safe: true,
        centerDist: 0,
        encDist: Number.MAX_SAFE_INTEGER,
      };
      const selection = selectGuardedCompactVaultInteriorMove({
        tiles: m.tiles,
        width: m.width,
        height: m.height,
        room: m.vaultRoom,
        originalPos: m.doorwayPos,
        originalSafeFromEnc: true,
        originalNonDoorway: false,
        originalIsDoorway: true,
        interiorCandidates: [firstInterior],
        encounters,
        preNudgeEncPos: () => undefined,
        planInRoomEncounterNudges: () => [],
        currentAlertRadius: VAULT_ALERT_RADIUS,
      });
      expect(selection).toEqual({
        pos: firstInterior.pos,
        safeFromEnc: true,
        nonDoorway: true,
        nudgePlan: [],
        nextAlertRadius: VAULT_ALERT_RADIUS,
      });
    });

    it('never regresses safeFromEnc: true -> false when all safe interior tiles fail guardability, and evaluates against relocated preNudgeEncPos', () => {
      const m = buildManhattanBoundaryMap({ x: 17, y: 2 });
      // Encounter stored at far stale pos (20, 5), but preNudgeEncPos reports relocated sentinel at (16, 3):
      const relocatedEnc = makeEncounter({ id: 'reloc_guard', pos: { x: 20, y: 5 } });
      const encounters = [relocatedEnc];
      const preNudgeEncPos = (ei: number): Point | undefined =>
        ei === 0 ? { x: 16, y: 3 } : undefined;

      // cand0 (3, 2) is safe but manhattan=14 to relocated (16, 3) -> rejected.
      // cand1 (4, 3) is unsafe (no valid nudge plan), and originalSafeFromEnc === true -> must NOT regress safeFromEnc: true -> false!
      const noRegress = selectGuardedCompactVaultInteriorMove({
        tiles: m.tiles,
        width: m.width,
        height: m.height,
        room: m.vaultRoom,
        originalPos: m.doorwayPos,
        originalSafeFromEnc: true,
        originalNonDoorway: false,
        originalIsDoorway: true,
        interiorCandidates: [
          { pos: { x: 3, y: 2 }, safe: true, centerDist: 1, encDist: 14 },
          { pos: { x: 4, y: 3 }, safe: false, centerDist: 1, encDist: 1 },
        ],
        encounters,
        preNudgeEncPos,
        planInRoomEncounterNudges: () => null,
        currentAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
        maxAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      expect(noRegress).toBeNull();

      // When originalSafeFromEnc === false, Priority 3 MAY pick guarded un-nudged unsafe cand1 (4, 3) at manhattan=12:
      const allowWhenOriginallyUnsafe = selectGuardedCompactVaultInteriorMove({
        tiles: m.tiles,
        width: m.width,
        height: m.height,
        room: m.vaultRoom,
        originalPos: m.doorwayPos,
        originalSafeFromEnc: false,
        originalNonDoorway: false,
        originalIsDoorway: true,
        interiorCandidates: [
          { pos: { x: 3, y: 2 }, safe: true, centerDist: 1, encDist: 14 },
          { pos: { x: 4, y: 3 }, safe: false, centerDist: 1, encDist: 1 },
        ],
        encounters,
        preNudgeEncPos,
        planInRoomEncounterNudges: () => null,
        currentAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
        maxAlertRadius: TIGHT_MAX_VAULT_ALERT_RADIUS,
      });
      expect(allowWhenOriginallyUnsafe).toEqual({
        pos: { x: 4, y: 3 },
        safeFromEnc: false,
        nonDoorway: true,
        nudgePlan: [],
        nextAlertRadius: 12,
      });
    });
  });

  describe('3. Compact profiled 18x14 / 20x14 / 24x18 multi-seed end-to-end guardability & zero-RNG-drift sweep', () => {
    it('produces 0 Unguarded vault errors across 300 compact profiled floors (18x14, 20x14, 24x18 x F1..F5 x 20 seeds) with every Vault waking >= 1 guard', () => {
      const dims: readonly (readonly [number, number])[] = [
        [18, 14],
        [20, 14],
        [24, 18],
      ];
      let checkedFloors = 0;
      let checkedVaults = 0;

      for (const [width, height] of dims) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let s = 1; s <= 20; s += 1) {
            const seed = s * 613 + floorIndex * 41 + width * 7 + height;
            const floor = generateDungeonFloor(
              createRngCursor(createRngState(seed)),
              {
                width,
                height,
                floorIndex,
                useFloorProfile: true,
                ...ALL_SIX_FLAGS,
              },
            );
            checkedFloors += 1;

            const validation = validateDungeonFloor(floor, {
              requireBossHall: true,
              requireTrapSafeVaultGuard: true,
            });
            expect(
              validation.errors,
              `${width}x${height} F${floorIndex} seed=${seed} validation errors`,
            ).toEqual([]);

            for (const vault of floor.vaults ?? []) {
              if (!vault.opened) {
                checkedVaults += 1;
                const alertRes = alertEncountersNear(
                  floor,
                  vault.pos,
                  vault.alertRadius,
                );
                expect(
                  alertRes.alertedIds.length,
                  `${width}x${height} F${floorIndex} seed=${seed} vault ${vault.id} at (${vault.pos.x},${vault.pos.y}) r=${vault.alertRadius} must alert >= 1 guard`,
                ).toBeGreaterThanOrEqual(1);
              }
            }
          }
        }
      }

      expect(checkedFloors).toBe(300);
      expect(checkedVaults).toBeGreaterThan(250);
    });

    it('preserves 0 RNG/toggle drift across compact 18x14 / 20x14 / 24x18 profiled floors', () => {
      const dims: readonly (readonly [number, number])[] = [
        [18, 14],
        [20, 14],
        [24, 18],
      ];
      for (const [width, height] of dims) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          const seed = width * 101 + height * 17 + floorIndex * 97;
          const baseCfg: DungeonConfig = {
            width,
            height,
            floorIndex,
            useFloorProfile: true,
            includeSanctuary: true,
            includeVault: true,
            includeAltar: true,
            includeEliteTrial: true,
          };

          const rngNoTrap = createRngCursor(createRngState(seed));
          const rngWithTrap = createRngCursor(createRngState(seed));
          const rngAllSix = createRngCursor(createRngState(seed));

          const fNoTrap = generateDungeonFloor(rngNoTrap, {
            ...baseCfg,
            includeTraps: false,
            includeSecretRoom: false,
          });
          const fWithTrap = generateDungeonFloor(rngWithTrap, {
            ...baseCfg,
            includeTraps: true,
            includeSecretRoom: false,
          });
          const fAllSix = generateDungeonFloor(rngAllSix, {
            ...baseCfg,
            includeTraps: true,
            includeSecretRoom: true,
          });

          const probe = rngNoTrap.nextInt(0, 1_000_000);
          expect(rngWithTrap.nextInt(0, 1_000_000)).toBe(probe);
          expect(rngAllSix.nextInt(0, 1_000_000)).toBe(probe);
          expect(fWithTrap.vaults).toEqual(fNoTrap.vaults);
          expect(fAllSix.vaults).toEqual(fNoTrap.vaults);
          expect(fWithTrap.encounters).toEqual(fNoTrap.encounters);
          expect(fAllSix.encounters).toEqual(fNoTrap.encounters);
        }
      }
    });
  });
});
