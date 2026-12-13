import { describe, expect, it } from 'vitest';
import {
  computeVisible,
  generateDungeonFloor,
  markSanctuaryUsed,
  markTrapDisarmed,
  markTrapTriggered,
  markVaultOpened,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type Room,
  type TileKind,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

function pointInRoom(p: Point, room: Room): boolean {
  return (
    p.x >= room.x &&
    p.x < room.x + room.width &&
    p.y >= room.y &&
    p.y < room.y + room.height
  );
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function makeGrid(rows: readonly string[]): {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
} {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') tiles.push('wall');
      else if (ch === '>') tiles.push('stairs_down');
      else if (ch === ',') tiles.push('corridor');
      else tiles.push('floor');
    }
  }
  return { width, height, tiles };
}

function makeEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'night_hound',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
  };
}

function buildFloorFromAscii(
  rows: readonly string[],
  playerPos: Point,
  stairsPos: Point,
  rooms: readonly Room[],
  overrides: Partial<DungeonFloor> = {},
): DungeonFloor {
  const { width, height, tiles } = makeGrid(rows);
  const visionRadius = overrides.visionRadius ?? 7;
  const visible =
    overrides.visible ?? computeVisible(width, height, tiles, playerPos, visionRadius);
  const explored = overrides.explored ?? visible.slice();
  return {
    width,
    height,
    floorIndex: overrides.floorIndex ?? 1,
    isBossFloor: overrides.isBossFloor ?? false,
    stairsUnlocked: overrides.stairsUnlocked ?? true,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    encounters: overrides.encounters ?? [],
    shrines: overrides.shrines ?? [],
    ...(overrides.sanctuaries !== undefined ? { sanctuaries: overrides.sanctuaries } : {}),
    ...(overrides.vaults !== undefined ? { vaults: overrides.vaults } : {}),
    ...(overrides.altars !== undefined ? { altars: overrides.altars } : {}),
    ...(overrides.eliteTrials !== undefined ? { eliteTrials: overrides.eliteTrials } : {}),
    ...(overrides.traps !== undefined ? { traps: overrides.traps } : {}),
    ...(overrides.secretRooms !== undefined ? { secretRooms: overrides.secretRooms } : {}),
    visionRadius,
    visible,
    explored,
  };
}

function findExternalOnlyVaultFloor(): DungeonFloor {
  for (let s = 1; s <= 200; s++) {
    const floor = generateDungeonFloor(createRngCursor(createRngState(s * 7919 + 101)), {
      width: 44,
      height: 28,
      floorIndex: 2,
      useFloorProfile: true,
      ...ALL_SIX_FLAGS,
    });
    const vault = floor.vaults?.[0];
    if (vault === undefined) continue;
    const vaultRoom = floor.rooms.find((r) => pointInRoom(vault.pos, r));
    if (vaultRoom === undefined) continue;
    const hasInRoomGuard = floor.encounters.some(
      (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, vaultRoom),
    );
    if (!hasInRoomGuard) {
      return floor;
    }
  }
  throw new Error('Expected to find a profiled floor with an externally guarded Vault');
}

describe('[WORLD-AUD-4.7][P2] Close validator.ts Turn-0 fairness blind spots', () => {
  describe('1. Unopened Vault Guardability invariant', () => {
    it('rejects a generated floor whose externally guarded Vault is mutated to alertRadius = 0, while allowing mid-run, opened Vault, 0 non-boss encounters, and in-room guards', () => {
      const base = findExternalOnlyVaultFloor();
      const vault0 = base.vaults?.[0];
      expect(vault0).toBeDefined();
      if (vault0 === undefined) return;

      // Baseline generated floor passes cleanly.
      const baseRes = validateDungeonFloor(base);
      expect(baseRes.ok, baseRes.errors.join(' | ')).toBe(true);

      // Mutating alertRadius to 0 leaves the unopened Vault with 0 guards -> MUST FAIL.
      const zeroRadiusFloor: DungeonFloor = {
        ...base,
        vaults: [{ ...vault0, alertRadius: 0 }, ...(base.vaults?.slice(1) ?? [])],
      };
      const zeroRadiusRes = validateDungeonFloor(zeroRadiusFloor);
      expect(zeroRadiusRes.ok).toBe(false);
      expect(
        zeroRadiusRes.errors.some(
          (e) => e.toLowerCase().includes('vault') && e.includes('alertRadius'),
        ),
        `Expected Vault guardability error, got: ${zeroRadiusRes.errors.join(' | ')}`,
      ).toBe(true);

      // Mid-run allowPlayerOutsideSpawn: true stays valid (guards may have been cleared mid-run).
      const midRunRes = validateDungeonFloor(zeroRadiusFloor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(midRunRes.ok, midRunRes.errors.join(' | ')).toBe(true);

      // Once Vault is opened, alertRadius = 0 stays valid.
      const openedRes = validateDungeonFloor(markVaultOpened(zeroRadiusFloor, vault0.id));
      expect(openedRes.ok, openedRes.errors.join(' | ')).toBe(true);

      // Floor with 0 unresolved non-boss idle encounters stays valid.
      const allResolvedFloor: DungeonFloor = {
        ...zeroRadiusFloor,
        encounters: zeroRadiusFloor.encounters.map((e) => ({ ...e, resolved: true })),
      };
      const allResolvedRes = validateDungeonFloor(allResolvedFloor);
      expect(allResolvedRes.ok, allResolvedRes.errors.join(' | ')).toBe(true);

      // Even with an in-room non-boss encounter inside vaultRoom, alertRadius = 0 is still
      // unalertable by alertEncountersNear (0-alert freebie Vault) -> MUST FAIL!
      // Only an idle non-boss guard within alertRadius (and obstacle-safe walkDist <= alertRadius + 4) passes.
      const vaultRoom = base.rooms.find((r) => pointInRoom(vault0.pos, r));
      expect(vaultRoom).toBeDefined();
      if (vaultRoom === undefined) return;
      const occupied = new Set<number>();
      occupied.add(base.playerPos.y * base.width + base.playerPos.x);
      occupied.add(base.stairsPos.y * base.width + base.stairsPos.x);
      for (const s of base.shrines) occupied.add(s.pos.y * base.width + s.pos.x);
      for (const sc of base.sanctuaries ?? []) occupied.add(sc.pos.y * base.width + sc.pos.x);
      for (const v of base.vaults ?? []) occupied.add(v.pos.y * base.width + v.pos.x);
      for (const a of base.altars ?? []) occupied.add(a.pos.y * base.width + a.pos.x);
      for (const et of base.eliteTrials ?? []) occupied.add(et.pos.y * base.width + et.pos.x);
      for (const t of base.traps ?? []) occupied.add(t.pos.y * base.width + t.pos.x);
      for (const e of base.encounters) occupied.add(e.pos.y * base.width + e.pos.x);

      let inRoomTile: Point | undefined;
      for (
        let y: number = vaultRoom.y;
        y < vaultRoom.y + vaultRoom.height && inRoomTile === undefined;
        y++
      ) {
        for (
          let x: number = vaultRoom.x;
          x < vaultRoom.x + vaultRoom.width && inRoomTile === undefined;
          x++
        ) {
          const idx = y * base.width + x;
          if (
            base.tiles[idx] === 'floor' &&
            !occupied.has(idx) &&
            base.visible[idx] !== true
          ) {
            inRoomTile = { x, y };
          }
        }
      }
      expect(inRoomTile).toBeDefined();
      if (inRoomTile === undefined) return;
      const inRoomDist = manhattan(inRoomTile, vault0.pos);
      expect(inRoomDist).toBeGreaterThanOrEqual(1);

      // Isolate the Vault room guard from any external encounters by keeping only a distant
      // idle encounter (far outside inRoomDist) alongside the in-room encounter.
      const distantEncounters = zeroRadiusFloor.encounters.filter(
        (e) => e.resolved || e.tier === 'boss' || manhattan(e.pos, vault0.pos) > inRoomDist,
      );
      const isolatedInRoomZeroRadiusFloor: DungeonFloor = {
        ...zeroRadiusFloor,
        encounters: [
          ...distantEncounters,
          makeEncounter({ id: 'enc_vault_inroom', pos: inRoomTile, aggroRadius: 4 }),
        ],
      };
      const inRoomZeroRadiusRes = validateDungeonFloor(isolatedInRoomZeroRadiusFloor);
      expect(inRoomZeroRadiusRes.ok).toBe(false);
      expect(
        inRoomZeroRadiusRes.errors.some(
          (e) => e.includes('Unguarded vault') && e.includes(vault0.id),
        ),
        `Expected in-room alertRadius=0 rejection, got: ${inRoomZeroRadiusRes.errors.join(' | ')}`,
      ).toBe(true);

      // An out-of-radius in-room guard (alertRadius = inRoomDist - 1) also fails.
      const inRoomShortRadiusFloor: DungeonFloor = {
        ...isolatedInRoomZeroRadiusFloor,
        vaults: (isolatedInRoomZeroRadiusFloor.vaults ?? []).map((v) => ({
          ...v,
          alertRadius: inRoomDist - 1,
        })),
      };
      expect(validateDungeonFloor(inRoomShortRadiusFloor).ok).toBe(false);

      // A chasing-only in-room encounter (not idle) within alertRadius does NOT count as an idle Vault guard
      // when another idle non-boss encounter exists outside alertRadius.
      if (distantEncounters.some((e) => !e.resolved && e.tier !== 'boss' && e.aiState === 'idle')) {
        const inRoomChasingFloor: DungeonFloor = {
          ...zeroRadiusFloor,
          vaults: (zeroRadiusFloor.vaults ?? []).map((v) => ({
            ...v,
            alertRadius: inRoomDist,
          })),
          encounters: [
            ...distantEncounters,
            makeEncounter({
              id: 'enc_vault_inroom_chasing',
              pos: inRoomTile,
              aiState: 'chasing',
              aggroRadius: 4,
            }),
          ],
        };
        expect(validateDungeonFloor(inRoomChasingFloor).ok).toBe(false);
      }

      // Once alertRadius covers the idle in-room guard (alertRadius = inRoomDist), validation passes.
      const inRoomGuardedFloor: DungeonFloor = {
        ...isolatedInRoomZeroRadiusFloor,
        vaults: (isolatedInRoomZeroRadiusFloor.vaults ?? []).map((v) => ({
          ...v,
          alertRadius: inRoomDist,
        })),
      };
      const inRoomGuardedRes = validateDungeonFloor(inRoomGuardedFloor);
      expect(inRoomGuardedRes.ok, inRoomGuardedRes.errors.join(' | ')).toBe(true);
    });

    it('rejects an unopened Vault whose sole external sentinel is cut off by an active Sanctuary or by a solid wall detour > alertRadius + 4', () => {
      // Scenario A: Active Sanctuary blocking the sole 6-step corridor between Vault (2,6) and Sentinel (8,6).
      // Room 0 (spawn):  x=1..3,  y=1..3 (player at 2,2)
      // Room 1 (stairs): x=11..13, y=1..3 (stairs at 12,2)
      // Room 2 (vault):  x=1..3,  y=5..7 (vault at 2,6, alertRadius=6)
      // Room 3 (normal): x=7..9,  y=5..7 (sentinel at 8,6, manhattan=6 <= 6, walk=6 <= 10)
      // Corridor (4,6),(5,6),(6,6) connects vault -> normal; active Sanctuary at (5,6) severs chase path!
      const sancBlockRows = [
        '###############',
        '#...#######...#',
        '#...####,,,.>.#',
        '#...####,##...#',
        '##,#####,######',
        '#...###...#####',
        '#...,,,...#####',
        '#...###...#####',
        '###############',
      ] as const;
      const sancRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'vault' },
        { id: 3, x: 7, y: 5, width: 3, height: 3, center: { x: 8, y: 6 }, kind: 'normal' },
      ];
      const sancBlockedFloor = buildFloorFromAscii(
        sancBlockRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        sancRooms,
        {
          vaults: [{ id: 'vault_sanc', pos: { x: 2, y: 6 }, opened: false, alertRadius: 6 }],
          sanctuaries: [{ id: 'sanc_choke', pos: { x: 5, y: 6 }, used: false }],
          encounters: [makeEncounter({ id: 'enc_sent', pos: { x: 8, y: 6 }, aggroRadius: 6 })],
        },
      );

      // Active Sanctuary severs Vault's only external sentinel -> MUST FAIL!
      const sancBlockedRes = validateDungeonFloor(sancBlockedFloor);
      expect(sancBlockedRes.ok).toBe(false);
      expect(
        sancBlockedRes.errors.some(
          (e) => e.toLowerCase().includes('vault') && e.includes('vault_sanc'),
        ),
        `Expected Vault guardability error when Sanctuary blocks sentinel, got: ${sancBlockedRes.errors.join(' | ')}`,
      ).toBe(true);

      // Once Sanctuary is used, the 6-step corridor reopens -> MUST PASS!
      const sancUsedRes = validateDungeonFloor(
        markSanctuaryUsed(sancBlockedFloor, 'sanc_choke'),
      );
      expect(sancUsedRes.ok, sancUsedRes.errors.join(' | ')).toBe(true);

      // Scenario B: Solid wall detour > alertRadius + 4 walk steps (even though Manhattan dist <= alertRadius!).
      // Vault at (2,6), Sentinel at (6,6): Manhattan = 4 <= alertRadius(5), maxWalk = 9,
      // while solid vertical wall at x=4 forces a 16-step corridor detour around the top!
      const cleanWallRows = [
        '###############',
        '#...,,,,,,,...#',
        '#...###,###.>.#',
        '#...###,###...#',
        '##,####,#######',
        '#...#...#######',
        '#...#...#######',
        '#...#...#######',
        '###############',
      ] as const;
      // Trace walk from Vault (2,6) to Sentinel (6,6):
      // (2,6)->(2,5)[1]->(2,4)[2]->(2,3)[3]->(2,2)[4]->(2,1)[5]->(3,1)[6]->(4,1)[7]->(5,1)[8]->(6,1)[9]->(7,1)[10]->(7,2)[11]->(7,3)[12]->(7,4)[13]->(7,5)[14]->(6,5)[15]->(6,6)[16]
      // Wait: (3,1) is in spawnRoom, (4,1) is corridor; actually shortest from (2,6) is:
      // (2,6)->(2,5)[1]->(2,4)[2]->(2,3)[3]->(3,3)[4]->(3,2)[5]->(3,1)[6]->(4,1)[7]->(5,1)[8]->(6,1)[9]->(7,1)[10]->(7,2)[11]->(7,3)[12]->(7,4)[13]->(7,5)[14]->(6,5)[15]->(6,6)[16].
      // Manhattan((2,6), (6,6)) = 4 <= alertRadius(5), maxWalk = 9, actual walk = 16 > 9!
      // And from player (2,2), (6,6) is behind solid walls (no LOS)!
      const wallRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'vault' },
        { id: 3, x: 5, y: 5, width: 3, height: 3, center: { x: 6, y: 6 }, kind: 'normal' },
      ];
      const wallDetourFloor = buildFloorFromAscii(
        cleanWallRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        wallRooms,
        {
          vaults: [{ id: 'vault_wall', pos: { x: 2, y: 6 }, opened: false, alertRadius: 5 }],
          encounters: [makeEncounter({ id: 'enc_walled', pos: { x: 6, y: 6 }, aggroRadius: 5 })],
        },
      );
      expect(manhattan({ x: 2, y: 6 }, { x: 6, y: 6 })).toBe(4);
      const wallDetourRes = validateDungeonFloor(wallDetourFloor);
      expect(wallDetourRes.ok).toBe(false);
      expect(
        wallDetourRes.errors.some(
          (e) => e.toLowerCase().includes('vault') && e.includes('vault_wall'),
        ),
        `Expected Vault guardability error for wall detour > alertRadius + 4, got: ${wallDetourRes.errors.join(' | ')}`,
      ).toBe(true);

      // Raising alertRadius to 12 (maxWalk = 16 === actual walk 16) makes the exact boundary pass!
      const wallBoundaryRes = validateDungeonFloor({
        ...wallDetourFloor,
        vaults: [{ id: 'vault_wall', pos: { x: 2, y: 6 }, opened: false, alertRadius: 12 }],
      });
      expect(wallBoundaryRes.ok, wallBoundaryRes.errors.join(' | ')).toBe(true);
    });

    it('supports strict trap-safe Vault guardability via requireTrapSafeVaultGuard without false-positiving legacy trap-blocked Vaults by default', () => {
      // Legacy seed 4108 F5 (from LEGACY_HASH_50) has an active trap on the sole corridor
      // between Vault and external sentinel because legacy Step 10 does not check Vault chase paths.
      const legacyFloor = generateDungeonFloor(createRngCursor(createRngState(4108)), {
        width: 44,
        height: 28,
        floorIndex: 5,
        useFloorProfile: false,
        ...ALL_SIX_FLAGS,
      });

      // Default validation passes cleanly (0 false positives on legacy floors).
      const defaultRes = validateDungeonFloor(legacyFloor);
      expect(defaultRes.ok, defaultRes.errors.join(' | ')).toBe(true);

      // Strict profiled trap-safe Vault guard option catches the trap-severed Vault.
      const strictRes = validateDungeonFloor(legacyFloor, {
        requireTrapSafeVaultGuard: true,
      });
      expect(strictRes.ok).toBe(false);
      expect(
        strictRes.errors.some((e) => e.toLowerCase().includes('vault')),
        `Expected Vault guardability error under requireTrapSafeVaultGuard, got: ${strictRes.errors.join(' | ')}`,
      ).toBe(true);

      // Disarming or triggering all traps restores trap-safe guardability under strict option.
      let disarmed = legacyFloor;
      let triggered = legacyFloor;
      for (const t of legacyFloor.traps ?? []) {
        disarmed = markTrapDisarmed(disarmed, t.id);
        triggered = markTrapTriggered(triggered, t.id);
      }
      expect(
        validateDungeonFloor(disarmed, { requireTrapSafeVaultGuard: true }).ok,
      ).toBe(true);
      expect(
        validateDungeonFloor(triggered, { requireTrapSafeVaultGuard: true }).ok,
      ).toBe(true);

      // [WORLD-AUD-4.13][P1]: When validating profiled floors (`requireBossHall: true`),
      // `requireTrapSafeVaultGuard` MUST default to `true` (matching runtime `alertEncountersNear`
      // default `avoidTraps = true`) so trap-sealed 0-alert freebie Vaults never slip through
      // unless callers explicitly opt out with `requireTrapSafeVaultGuard: false`.
      const profiledTrapBlockedRes = validateDungeonFloor(legacyFloor, {
        requireBossHall: true,
      });
      expect(profiledTrapBlockedRes.ok).toBe(false);
      expect(
        profiledTrapBlockedRes.errors.some((e) => e.toLowerCase().includes('vault')),
        `Expected trap-blocked Vault error by default under requireBossHall: true, got: ${profiledTrapBlockedRes.errors.join(' | ')}`,
      ).toBe(true);

      // Explicit opt-out (`requireTrapSafeVaultGuard: false`) suppresses the trap-safe Vault error
      // (while preserving other boss-hall checks).
      const optOutRes = validateDungeonFloor(legacyFloor, {
        requireBossHall: true,
        requireTrapSafeVaultGuard: false,
      });
      expect(
        optOutRes.errors.some((e) => e.toLowerCase().includes('vault')),
        `Explicit requireTrapSafeVaultGuard: false must not report trap-blocked Vault error, got: ${optOutRes.errors.join(' | ')}`,
      ).toBe(false);
    });
  });

  describe('2. Turn-0 Spawn LOS Aggro invariant', () => {
    it('rejects an unresolved idle encounter outside the spawn room in unobstructed player LOS within aggroRadius (even if floor.visible is tampered), while allowing mid-run, behind-wall, out-of-aggro, and resolved encounters', () => {
      // Straight unobstructed horizontal sightline from spawn room #0 (player at 2,2)
      // through corridor (4,2)-(5,2) into normal room #1 (6..9, 1..3), stairs room #2 at (12..14, 1..3).
      // Also a behind-wall room #3 at (1..3, 5..7) separated by solid wall row y=4 (except corridor at x=13, y=4).
      const rows = [
        '################',
        '#...##....##...#',
        '#...,,....,,.>.#',
        '#...##....##...#',
        '#############,##',
        '#...#########.##',
        '#...,,,,,,,,,,.#',
        '#...############',
        '################',
      ] as const;
      const rooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 6, y: 1, width: 4, height: 3, center: { x: 7, y: 2 }, kind: 'normal' },
        { id: 2, x: 12, y: 1, width: 3, height: 3, center: { x: 13, y: 2 }, kind: 'stairs' },
        { id: 3, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'normal' },
      ];
      const playerPos: Point = { x: 2, y: 2 };
      const stairsPos: Point = { x: 13, y: 2 };

      // 1. Direct LOS ambush at (7, 2): Manhattan = 5 <= aggroRadius (6), unobstructed LOS within visionRadius (7) -> MUST FAIL!
      const ambushPos: Point = { x: 7, y: 2 };
      const ambushFloor = buildFloorFromAscii(rows, playerPos, stairsPos, rooms, {
        visionRadius: 7,
        encounters: [makeEncounter({ id: 'enc_ambush', pos: ambushPos, aggroRadius: 6 })],
      });
      expect(manhattan(ambushPos, playerPos)).toBe(5);
      expect(ambushFloor.visible[ambushPos.y * ambushFloor.width + ambushPos.x]).toBe(true);

      const ambushRes = validateDungeonFloor(ambushFloor);
      expect(ambushRes.ok).toBe(false);
      expect(
        ambushRes.errors.some(
          (e) =>
            e.includes('Turn-0 aggro') &&
            e.includes('enc_ambush') &&
            e.includes('aggroRadius'),
        ),
        `Expected Turn-0 aggro violation error, got: ${ambushRes.errors.join(' | ')}`,
      ).toBe(true);

      // 1b. Even if floor.visible is tampered to false at ambushPos, geometric computeVisible LOS STILL catches it!
      const tamperedVisible = ambushFloor.visible.slice();
      tamperedVisible[ambushPos.y * ambushFloor.width + ambushPos.x] = false;
      const tamperedRes = validateDungeonFloor({
        ...ambushFloor,
        visible: tamperedVisible,
      });
      expect(tamperedRes.ok).toBe(false);
      expect(
        tamperedRes.errors.some(
          (e) => e.includes('Turn-0 aggro') && e.includes('enc_ambush'),
        ),
        `Expected Turn-0 aggro violation even with tampered floor.visible, got: ${tamperedRes.errors.join(' | ')}`,
      ).toBe(true);

      // 2. Mid-run allowPlayerOutsideSpawn: true stays valid.
      const midRunRes = validateDungeonFloor(ambushFloor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(midRunRes.ok, midRunRes.errors.join(' | ')).toBe(true);

      // 3. Outside aggroRadius (aggroRadius = 4 < manhattan 5) in unobstructed LOS stays valid.
      const outOfAggroRes = validateDungeonFloor({
        ...ambushFloor,
        encounters: [makeEncounter({ id: 'enc_safe_range', pos: ambushPos, aggroRadius: 4 })],
      });
      expect(outOfAggroRes.ok, outOfAggroRes.errors.join(' | ')).toBe(true);

      // 4. Already resolved encounter in LOS within aggroRadius stays valid.
      const resolvedRes = validateDungeonFloor({
        ...ambushFloor,
        encounters: [
          makeEncounter({
            id: 'enc_resolved',
            pos: ambushPos,
            aggroRadius: 6,
            resolved: true,
          }),
        ],
      });
      expect(resolvedRes.ok, resolvedRes.errors.join(' | ')).toBe(true);

      // 5. Behind solid wall at (2, 6): Manhattan = 4 <= aggroRadius (6), NO player LOS -> MUST PASS
      //    (even if floor.visible[idx] is artificially lit, e.g. by a 3F patrol lantern!).
      const behindWallPos: Point = { x: 2, y: 6 };
      const behindWallFloor = buildFloorFromAscii(rows, playerPos, stairsPos, rooms, {
        visionRadius: 7,
        encounters: [makeEncounter({ id: 'enc_walled', pos: behindWallPos, aggroRadius: 6 })],
      });
      expect(manhattan(behindWallPos, playerPos)).toBe(4);
      expect(
        behindWallFloor.visible[behindWallPos.y * behindWallFloor.width + behindWallPos.x],
      ).toBe(false);
      expect(validateDungeonFloor(behindWallFloor).ok).toBe(true);

      const lanternVisible = behindWallFloor.visible.slice();
      const lanternExplored = behindWallFloor.explored.slice();
      const bwIdx = behindWallPos.y * behindWallFloor.width + behindWallPos.x;
      lanternVisible[bwIdx] = true;
      lanternExplored[bwIdx] = true;
      const lanternLitRes = validateDungeonFloor({
        ...behindWallFloor,
        visible: lanternVisible,
        explored: lanternExplored,
      });
      expect(lanternLitRes.ok, lanternLitRes.errors.join(' | ')).toBe(true);

      // 6. 5F bell_echo extended LOS: boss at Manhattan 8 (visionRadius=7, aggroRadius=8)
      //    with unobstructed sightline triggers advanceEncounters echo aggro -> MUST FAIL!
      const echoBossPos: Point = { x: 10, y: 2 };
      const echoRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 6, y: 1, width: 5, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        { id: 2, x: 13, y: 1, width: 3, height: 3, center: { x: 14, y: 2 }, kind: 'normal' },
      ];
      // Stairs at (8,2) inside stairs room #1, boss at (10,2) inside stairs room #1 (Manhattan from (2,2) = 8).
      const echoRowsFixed = [
        '#################',
        '#...##.....##...#',
        '#...,,..>..,,...#',
        '#...##.....##...#',
        '#################',
      ] as const;
      const echoBossFloor = buildFloorFromAscii(
        echoRowsFixed,
        { x: 2, y: 2 },
        { x: 8, y: 2 },
        echoRooms,
        {
          floorIndex: 5,
          isBossFloor: true,
          stairsUnlocked: false,
          visionRadius: 7,
          encounters: [
            makeEncounter({
              id: 'enc_f5_echo_boss',
              pos: echoBossPos,
              tier: 'boss',
              aggroRadius: 8,
            }),
          ],
        },
      );
      expect(manhattan(echoBossPos, { x: 2, y: 2 })).toBe(8);
      const echoBossRes = validateDungeonFloor(echoBossFloor);
      expect(echoBossRes.ok).toBe(false);
      expect(
        echoBossRes.errors.some(
          (e) => e.includes('Turn-0 aggro') && e.includes('enc_f5_echo_boss'),
        ),
        `Expected 5F bell_echo Turn-0 aggro violation, got: ${echoBossRes.errors.join(' | ')}`,
      ).toBe(true);

      // 7. Malformed NaN aggroRadius must NOT emit a spurious Turn-0 aggro error alongside the schema error.
      const nanAggroFloor = buildFloorFromAscii(
        echoRowsFixed,
        { x: 2, y: 2 },
        { x: 8, y: 2 },
        echoRooms,
        {
          floorIndex: 1,
          visionRadius: 7,
          encounters: [
            makeEncounter({
              id: 'enc_nan_aggro',
              pos: { x: 6, y: 2 },
              aggroRadius: Number.NaN,
            }),
          ],
        },
      );
      const nanAggroRes = validateDungeonFloor(nanAggroFloor);
      expect(nanAggroRes.ok).toBe(false);
      expect(nanAggroRes.errors.some((e) => e.includes('Turn-0 aggro'))).toBe(false);
    });
  });

  describe('3. Real generator sweep (0 false positives across profiled & legacy floors)', () => {
    it('passes 200 profiled floors (F1..F5, standard 44x28 & compact 18x14) and 100 legacy floors (F1..F5, standard 44x28 & compact 18x14) cleanly', () => {
      const failures: string[] = [];
      let profiledChecked = 0;
      let legacyChecked = 0;

      // 200 profiled floors: 150 standard 44x28 + 50 compact 18x14 across F1..F5 with all 6 features
      for (let i = 0; i < 200; i++) {
        const floorIndex = (i % 5) + 1;
        const compact = i >= 150;
        const width = compact ? 18 : 44;
        const height = compact ? 14 : 28;
        const seed = (i + 1) * 7919 + floorIndex * 37 + 100003;
        const floor = generateDungeonFloor(createRngCursor(createRngState(seed)), {
          width,
          height,
          floorIndex,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        });
        profiledChecked++;

        const valDefault = validateDungeonFloor(floor, { requireBossHall: true });
        if (!valDefault.ok) {
          failures.push(
            `profiled ${width}x${height} F${floorIndex} s=${seed} [default]: ${valDefault.errors.join(' | ')}`,
          );
        }
        const valStrictTrap = validateDungeonFloor(floor, {
          requireBossHall: true,
          requireTrapSafeVaultGuard: true,
        });
        if (!valStrictTrap.ok) {
          failures.push(
            `profiled ${width}x${height} F${floorIndex} s=${seed} [trapSafeVault]: ${valStrictTrap.errors.join(' | ')}`,
          );
        }
      }

      // 100 legacy floors: 75 standard 44x28 + 25 compact 18x14 across F1..F5 with all 6 features
      for (let i = 0; i < 100; i++) {
        const floorIndex = (i % 5) + 1;
        const compact = i >= 75;
        const width = compact ? 18 : 44;
        const height = compact ? 14 : 28;
        const seed = (i + 1) * 7919 + floorIndex * 37 + 17;
        const floor = generateDungeonFloor(createRngCursor(createRngState(seed)), {
          width,
          height,
          floorIndex,
          useFloorProfile: false,
          ...ALL_SIX_FLAGS,
        });
        legacyChecked++;

        const valLegacy = validateDungeonFloor(floor);
        if (!valLegacy.ok) {
          failures.push(
            `legacy ${width}x${height} F${floorIndex} s=${seed}: ${valLegacy.errors.join(' | ')}`,
          );
        }
      }

      expect(profiledChecked).toBe(200);
      expect(legacyChecked).toBe(100);
      expect(
        failures,
        `Unexpected validator failures (first 15):\n${failures.slice(0, 15).join('\n')}`,
      ).toEqual([]);
    });
  });
});
