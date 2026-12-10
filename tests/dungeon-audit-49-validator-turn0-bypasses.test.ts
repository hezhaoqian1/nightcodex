import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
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
import { createRngCursor, createRngState } from '../src/sim/rng';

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

function pointInRoom(p: Point, room: Room): boolean {
  return (
    p.x >= room.x &&
    p.x < room.x + room.width &&
    p.y >= room.y &&
    p.y < room.y + room.height
  );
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

function cloneWithGetter<T extends object, K extends keyof T>(
  target: T,
  key: K,
  getter: () => T[K],
): T {
  const copy = { ...target };
  Object.defineProperty(copy, key, {
    enumerable: true,
    configurable: true,
    get: getter,
  });
  return copy;
}

describe('[WORLD-AUD-4.9][P1] Close validator.ts Turn-0 Vault guardability & Spawn aggro bypasses', () => {
  describe('1. Finding #1: Unopened Turn-0 Vault guardability when unresolvedNonBossIdle is empty', () => {
    // 4-room layout:
    // Room 0 (spawn):  x=1..3,   y=1..3 (center 2,2; player at 2,2)
    // Room 1 (stairs): x=11..13, y=1..3 (center 12,2; stairs at 12,2; boss at 13,2)
    // Room 2 (vault):  x=1..3,   y=5..7 (center 2,6; vault at 2,6)
    // Room 3 (normal): x=7..9,   y=5..7 (center 8,6; sentinel at 8,6, walk=6 from vault)
    // Corridor between spawn (2,2) and stairs (12,2) bends at (8,2)-(8,3)-(8,4), keeping boss out of LOS.
    const vaultLayoutRows = [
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

    const vaultLayoutRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
      { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'vault' },
      { id: 3, x: 7, y: 5, width: 3, height: 3, center: { x: 8, y: 6 }, kind: 'normal' },
    ];

    it('rejects an unopened Turn-0 Vault on a boss-only floor while preserving mid-run, opened Vault, resolved-only, empty-encounters, and guarded baselines', () => {
      const bossOnlyVaultFloor = buildFloorFromAscii(
        vaultLayoutRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        vaultLayoutRooms,
        {
          floorIndex: 3,
          isBossFloor: true,
          stairsUnlocked: false,
          vaults: [
            { id: 'vault_boss_only', pos: { x: 2, y: 6 }, opened: false, alertRadius: 9 },
          ],
          encounters: [
            makeEncounter({
              id: 'boss_warden',
              speciesId: 'boss_ruin_warden',
              pos: { x: 13, y: 2 },
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 7,
            }),
          ],
        },
      );

      // Runtime confirms 0 guards wake when opening the Vault on a boss-only floor.
      expect(
        alertEncountersNear(bossOnlyVaultFloor, { x: 2, y: 6 }, 9).alertedIds,
      ).toEqual([]);

      // Turn-0 validator MUST reject this 0-alert freebie Vault.
      const bossOnlyRes = validateDungeonFloor(bossOnlyVaultFloor);
      expect(bossOnlyRes.ok).toBe(false);
      expect(
        bossOnlyRes.errors.some(
          (e) => e.includes('Unguarded vault') && e.includes('vault_boss_only'),
        ),
        `Expected Unguarded vault error on boss-only floor, got: ${bossOnlyRes.errors.join(' | ')}`,
      ).toBe(true);

      // Even if the boss sits right within alertRadius (allowBossOutsideStairs: true),
      // alertEncountersNear ignores bosses by default -> STILL unguarded!
      const closeBossVaultFloor: DungeonFloor = {
        ...bossOnlyVaultFloor,
        encounters: [
          makeEncounter({
            id: 'boss_close',
            speciesId: 'boss_ruin_warden',
            pos: { x: 8, y: 6 },
            tier: 'boss',
            aiState: 'idle',
            aggroRadius: 7,
          }),
        ],
      };
      const closeBossRes = validateDungeonFloor(closeBossVaultFloor, {
        allowBossOutsideStairs: true,
      });
      expect(closeBossRes.ok).toBe(false);
      expect(
        closeBossRes.errors.some(
          (e) => e.includes('Unguarded vault') && e.includes('vault_boss_only'),
        ),
        `Expected Unguarded vault error even with nearby boss, got: ${closeBossRes.errors.join(' | ')}`,
      ).toBe(true);

      // Single-snapshot TOCTOU safety: floor.vaults and floor.encounters each read once.
      let vaultReads = 0;
      let encReads = 0;
      const toctouFloor = cloneWithGetter(
        cloneWithGetter(bossOnlyVaultFloor, 'vaults', () => {
          vaultReads++;
          return bossOnlyVaultFloor.vaults;
        }),
        'encounters',
        () => {
          encReads++;
          return bossOnlyVaultFloor.encounters;
        },
      );
      expect(validateDungeonFloor(toctouFloor).ok).toBe(false);
      expect(vaultReads).toBe(1);
      expect(encReads).toBe(1);

      // Mid-run (allowPlayerOutsideSpawn: true) stays valid.
      const midRunRes = validateDungeonFloor(bossOnlyVaultFloor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(midRunRes.ok, midRunRes.errors.join(' | ')).toBe(true);

      // Opened Vault stays valid.
      const openedRes = validateDungeonFloor(
        markVaultOpened(bossOnlyVaultFloor, 'vault_boss_only'),
      );
      expect(openedRes.ok, openedRes.errors.join(' | ')).toBe(true);

      // All-resolved floor stays valid.
      const allResolvedFloor: DungeonFloor = {
        ...bossOnlyVaultFloor,
        stairsUnlocked: true,
        encounters: bossOnlyVaultFloor.encounters.map((e) => ({ ...e, resolved: true })),
      };
      const allResolvedRes = validateDungeonFloor(allResolvedFloor);
      expect(allResolvedRes.ok, allResolvedRes.errors.join(' | ')).toBe(true);

      // Synthetic empty-encounter non-boss fixture stays valid (existing test contract).
      const emptyEncFloor = buildFloorFromAscii(
        vaultLayoutRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        vaultLayoutRooms,
        {
          vaults: [
            { id: 'vault_empty_enc', pos: { x: 2, y: 6 }, opened: false, alertRadius: 9 },
          ],
          encounters: [],
        },
      );
      const emptyEncRes = validateDungeonFloor(emptyEncFloor);
      expect(emptyEncRes.ok, emptyEncRes.errors.join(' | ')).toBe(true);

      // Adding an idle non-boss sentinel within alertRadius makes the boss floor pass cleanly.
      const guardedBossFloor: DungeonFloor = {
        ...bossOnlyVaultFloor,
        encounters: [
          ...bossOnlyVaultFloor.encounters,
          makeEncounter({ id: 'enc_vault_guard', pos: { x: 8, y: 6 }, aggroRadius: 6 }),
        ],
      };
      const guardedRes = validateDungeonFloor(guardedBossFloor);
      expect(guardedRes.ok, guardedRes.errors.join(' | ')).toBe(true);
    });

    it('rejects an unopened Turn-0 Vault when all non-boss encounters are aiState="chasing" (with or without a boss)', () => {
      const chasingOnlyVaultFloor = buildFloorFromAscii(
        vaultLayoutRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        vaultLayoutRooms,
        {
          floorIndex: 2,
          vaults: [
            { id: 'vault_chasing_only', pos: { x: 2, y: 6 }, opened: false, alertRadius: 9 },
          ],
          encounters: [
            makeEncounter({
              id: 'enc_chasing_sentinel',
              pos: { x: 8, y: 6 },
              aiState: 'chasing',
              aggroRadius: 6,
            }),
          ],
        },
      );

      // Runtime confirms 0 idle guards wake when opening the Vault.
      expect(
        alertEncountersNear(chasingOnlyVaultFloor, { x: 2, y: 6 }, 9).alertedIds,
      ).toEqual([]);

      const chasingOnlyRes = validateDungeonFloor(chasingOnlyVaultFloor);
      expect(chasingOnlyRes.ok).toBe(false);
      expect(
        chasingOnlyRes.errors.some(
          (e) => e.includes('Unguarded vault') && e.includes('vault_chasing_only'),
        ),
        `Expected Unguarded vault error when all non-boss encounters are chasing, got: ${chasingOnlyRes.errors.join(' | ')}`,
      ).toBe(true);
      expect(
        chasingOnlyRes.errors.some(
          (e) =>
            e.includes('Turn-0 aggro violation') && e.includes('enc_chasing_sentinel'),
        ),
        `Expected Turn-0 aggro violation for chasing encounter too, got: ${chasingOnlyRes.errors.join(' | ')}`,
      ).toBe(true);

      // Mixed boss (idle) + non-boss (chasing) still has 0 idle non-boss guards -> MUST FAIL with Unguarded vault.
      const mixedBossAndChasingFloor = buildFloorFromAscii(
        vaultLayoutRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        vaultLayoutRooms,
        {
          floorIndex: 3,
          isBossFloor: true,
          stairsUnlocked: false,
          vaults: [
            { id: 'vault_mixed_chase', pos: { x: 2, y: 6 }, opened: false, alertRadius: 9 },
          ],
          encounters: [
            makeEncounter({
              id: 'boss_idle',
              speciesId: 'boss_ruin_warden',
              pos: { x: 13, y: 2 },
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 7,
            }),
            makeEncounter({
              id: 'enc_chasing_only',
              pos: { x: 8, y: 6 },
              aiState: 'chasing',
              aggroRadius: 6,
            }),
          ],
        },
      );
      const mixedRes = validateDungeonFloor(mixedBossAndChasingFloor);
      expect(mixedRes.ok).toBe(false);
      expect(
        mixedRes.errors.some(
          (e) => e.includes('Unguarded vault') && e.includes('vault_mixed_chase'),
        ),
        `Expected Unguarded vault error on boss+chasing floor, got: ${mixedRes.errors.join(' | ')}`,
      ).toBe(true);

      // Switching the sentinel back to 'idle' resolves both errors cleanly.
      const restoredIdleFloor: DungeonFloor = {
        ...chasingOnlyVaultFloor,
        encounters: [
          makeEncounter({
            id: 'enc_chasing_sentinel',
            pos: { x: 8, y: 6 },
            aiState: 'idle',
            aggroRadius: 6,
          }),
        ],
      };
      const restoredRes = validateDungeonFloor(restoredIdleFloor);
      expect(restoredRes.ok, restoredRes.errors.join(' | ')).toBe(true);
    });
  });

  describe('2. Finding #2: Turn-0 Spawn Aggro bypasses (chasing encounters & off-center playerPos in spawnRoom)', () => {
    // Straight horizontal corridor from spawn room #0 (x=1..3, y=1..3) through (4,2)-(5,2)
    // into normal room #1 (x=6..9, y=1..3), then stairs room #2 (x=12..14, y=1..3),
    // plus behind-wall normal room #3 (x=1..3, y=5..7).
    const spawnAggroRows = [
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

    const spawnAggroRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 6, y: 1, width: 4, height: 3, center: { x: 7, y: 2 }, kind: 'normal' },
      { id: 2, x: 12, y: 1, width: 3, height: 3, center: { x: 13, y: 2 }, kind: 'stairs' },
      { id: 3, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'normal' },
    ];

    it('Bypass A: rejects unresolved non-spawn aiState="chasing" encounters at dist=1, dist=3, and behind walls on Turn-0 floors while allowing allowPlayerOutsideSpawn: true and resolved encounters', () => {
      // Case A1: dist === 1 right outside spawn doorway (playerPos=(3,2) inside spawn, chaser at corridor (4,2)).
      const dist1Floor = buildFloorFromAscii(
        spawnAggroRows,
        { x: 3, y: 2 },
        { x: 13, y: 2 },
        spawnAggroRooms,
        {
          encounters: [
            makeEncounter({
              id: 'enc_chase_dist1',
              pos: { x: 4, y: 2 },
              aiState: 'chasing',
              aggroRadius: 6,
            }),
          ],
        },
      );
      expect(manhattan({ x: 4, y: 2 }, { x: 3, y: 2 })).toBe(1);
      // Confirm instant Turn-1 engagement with 0 telegraph at runtime.
      expect(advanceEncounters(dist1Floor).triggeredEncounterId).toBe('enc_chase_dist1');

      const dist1Res = validateDungeonFloor(dist1Floor);
      expect(dist1Res.ok).toBe(false);
      expect(
        dist1Res.errors.some(
          (e) =>
            e.includes('Turn-0 aggro violation') &&
            e.includes('enc_chase_dist1') &&
            e.includes('chasing'),
        ),
        `Expected Turn-0 aggro violation for dist=1 chasing encounter, got: ${dist1Res.errors.join(' | ')}`,
      ).toBe(true);

      // Mid-run allowPlayerOutsideSpawn: true stays valid.
      const dist1MidRes = validateDungeonFloor(dist1Floor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(dist1MidRes.ok, dist1MidRes.errors.join(' | ')).toBe(true);

      // Case A2: dist === 3 from spawnRoom.center (playerPos=(2,2), chaser at corridor (5,2)).
      const dist3Floor = buildFloorFromAscii(
        spawnAggroRows,
        { x: 2, y: 2 },
        { x: 13, y: 2 },
        spawnAggroRooms,
        {
          encounters: [
            makeEncounter({
              id: 'enc_chase_dist3',
              pos: { x: 5, y: 2 },
              aiState: 'chasing',
              aggroRadius: 6,
            }),
          ],
        },
      );
      expect(manhattan({ x: 5, y: 2 }, { x: 2, y: 2 })).toBe(3);
      const dist3Res = validateDungeonFloor(dist3Floor);
      expect(dist3Res.ok).toBe(false);
      expect(
        dist3Res.errors.some(
          (e) =>
            e.includes('Turn-0 aggro violation') &&
            e.includes('enc_chase_dist3') &&
            e.includes('chasing'),
        ),
        `Expected Turn-0 aggro violation for dist=3 chasing encounter, got: ${dist3Res.errors.join(' | ')}`,
      ).toBe(true);

      const dist3MidRes = validateDungeonFloor(dist3Floor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(dist3MidRes.ok, dist3MidRes.errors.join(' | ')).toBe(true);

      // Case A3: Even behind a solid wall (no LOS), an unresolved chasing encounter on a Turn-0 floor MUST fail.
      const behindWallChaseFloor = buildFloorFromAscii(
        spawnAggroRows,
        { x: 2, y: 2 },
        { x: 13, y: 2 },
        spawnAggroRooms,
        {
          encounters: [
            makeEncounter({
              id: 'enc_chase_behind_wall',
              pos: { x: 2, y: 6 },
              aiState: 'chasing',
              aggroRadius: 6,
            }),
          ],
        },
      );
      const behindWallChaseRes = validateDungeonFloor(behindWallChaseFloor);
      expect(behindWallChaseRes.ok).toBe(false);
      expect(
        behindWallChaseRes.errors.some(
          (e) =>
            e.includes('Turn-0 aggro violation') &&
            e.includes('enc_chase_behind_wall') &&
            e.includes('chasing'),
        ),
        `Expected Turn-0 aggro violation for behind-wall chasing encounter, got: ${behindWallChaseRes.errors.join(' | ')}`,
      ).toBe(true);
      expect(
        validateDungeonFloor(behindWallChaseFloor, { allowPlayerOutsideSpawn: true }).ok,
      ).toBe(true);

      // Case A4: Resolved encounter with aiState="chasing" stays valid on Turn-0.
      const resolvedChaseRes = validateDungeonFloor({
        ...dist1Floor,
        encounters: [
          makeEncounter({
            id: 'enc_chase_resolved',
            pos: { x: 4, y: 2 },
            aiState: 'chasing',
            aggroRadius: 6,
            resolved: true,
          }),
        ],
      });
      expect(resolvedChaseRes.ok, resolvedChaseRes.errors.join(' | ')).toBe(true);
    });

    it('Bypass B: rejects off-center playerPos inside spawnRoom with unobstructed LOS to an idle encounter within aggroRadius (including tampered visible & 5F bell_echo), while allowing behind-wall, out-of-aggro, and allowPlayerOutsideSpawn: true', () => {
      // Spawn room #0 is x=1..3, y=1..3 (center 2,2). Place playerPos OFF-CENTER at doorway (3,2).
      // Idle encounter at (7,2): manhattan from center (2,2) = 5 > aggroRadius(4),
      // while manhattan from off-center (3,2) = 4 <= aggroRadius(4) with straight unobstructed LOS!
      const spawnRoom0 = spawnAggroRooms[0];
      expect(spawnRoom0).toBeDefined();
      if (spawnRoom0 === undefined) return;

      const offCenterPlayer: Point = { x: 3, y: 2 };
      expect(pointInRoom(offCenterPlayer, spawnRoom0)).toBe(true);
      expect(offCenterPlayer).not.toEqual(spawnRoom0.center);

      const offCenterAmbushPos: Point = { x: 7, y: 2 };
      expect(manhattan(offCenterAmbushPos, offCenterPlayer)).toBe(4);
      expect(manhattan(offCenterAmbushPos, spawnRoom0.center)).toBe(5);

      const offCenterAmbushFloor = buildFloorFromAscii(
        spawnAggroRows,
        offCenterPlayer,
        { x: 13, y: 2 },
        spawnAggroRooms,
        {
          visionRadius: 7,
          encounters: [
            makeEncounter({
              id: 'enc_offcenter_los',
              pos: offCenterAmbushPos,
              aiState: 'idle',
              aggroRadius: 4,
            }),
          ],
        },
      );
      expect(
        offCenterAmbushFloor.visible[
          offCenterAmbushPos.y * offCenterAmbushFloor.width + offCenterAmbushPos.x
        ],
      ).toBe(true);

      // Confirm runtime advanceEncounters immediately wakes the encounter from off-center spawn!
      const runtimeTick = advanceEncounters(offCenterAmbushFloor);
      expect(runtimeTick.floor.encounters[0]?.aiState).toBe('chasing');

      // Validator MUST reject the off-center Turn-0 LOS ambush!
      const ambushRes = validateDungeonFloor(offCenterAmbushFloor);
      expect(ambushRes.ok).toBe(false);
      expect(
        ambushRes.errors.some(
          (e) =>
            e.includes('Turn-0 aggro violation') &&
            e.includes('enc_offcenter_los') &&
            e.includes('aggroRadius=4'),
        ),
        `Expected Turn-0 aggro violation for off-center spawn LOS ambush, got: ${ambushRes.errors.join(' | ')}`,
      ).toBe(true);

      // Even if floor.visible is tampered to false at the encounter tile, geometric computeVisible catches it.
      const tamperedVisible = offCenterAmbushFloor.visible.slice();
      tamperedVisible[
        offCenterAmbushPos.y * offCenterAmbushFloor.width + offCenterAmbushPos.x
      ] = false;
      const tamperedRes = validateDungeonFloor({
        ...offCenterAmbushFloor,
        visible: tamperedVisible,
      });
      expect(tamperedRes.ok).toBe(false);
      expect(
        tamperedRes.errors.some(
          (e) => e.includes('Turn-0 aggro violation') && e.includes('enc_offcenter_los'),
        ),
        `Expected Turn-0 aggro violation even with tampered visible, got: ${tamperedRes.errors.join(' | ')}`,
      ).toBe(true);

      // Single-snapshot TOCTOU safety: floor.encounters read once.
      let encReads = 0;
      const toctouFloor = cloneWithGetter(offCenterAmbushFloor, 'encounters', () => {
        encReads++;
        return offCenterAmbushFloor.encounters;
      });
      expect(validateDungeonFloor(toctouFloor).ok).toBe(false);
      expect(encReads).toBe(1);

      // Mid-run allowPlayerOutsideSpawn: true stays valid.
      const midRunRes = validateDungeonFloor(offCenterAmbushFloor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(midRunRes.ok, midRunRes.errors.join(' | ')).toBe(true);

      // Out-of-aggro (aggroRadius = 3 < manhattan 4) in unobstructed LOS stays valid.
      const outOfAggroRes = validateDungeonFloor({
        ...offCenterAmbushFloor,
        encounters: [
          makeEncounter({
            id: 'enc_offcenter_out_of_range',
            pos: offCenterAmbushPos,
            aiState: 'idle',
            aggroRadius: 3,
          }),
        ],
      });
      expect(outOfAggroRes.ok, outOfAggroRes.errors.join(' | ')).toBe(true);

      // Behind solid wall at (2,6): manhattan from (3,2) = 5 <= aggroRadius(6), NO LOS -> MUST PASS.
      const behindWallRes = validateDungeonFloor({
        ...offCenterAmbushFloor,
        encounters: [
          makeEncounter({
            id: 'enc_offcenter_walled',
            pos: { x: 2, y: 6 },
            aiState: 'idle',
            aggroRadius: 6,
          }),
        ],
      });
      expect(behindWallRes.ok, behindWallRes.errors.join(' | ')).toBe(true);

      // 5F bell_echo extended LOS from off-center playerPos=(3,2):
      // Boss at (11,2) is Manhattan 8 from (3,2) (beyond visionRadius=7, within echoLosRadius=8 & aggroRadius=8).
      const echoRows = [
        '##################',
        '#...##......##...#',
        '#...,,..>...,,...#',
        '#...##......##...#',
        '##################',
      ] as const;
      const echoRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 6, y: 1, width: 6, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        { id: 2, x: 14, y: 1, width: 3, height: 3, center: { x: 15, y: 2 }, kind: 'normal' },
      ];
      const echoBossFloor = buildFloorFromAscii(
        echoRows,
        { x: 3, y: 2 },
        { x: 8, y: 2 },
        echoRooms,
        {
          floorIndex: 5,
          isBossFloor: true,
          stairsUnlocked: false,
          visionRadius: 7,
          encounters: [
            makeEncounter({
              id: 'enc_f5_offcenter_echo_boss',
              speciesId: 'boss_ruin_warden',
              pos: { x: 11, y: 2 },
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 8,
            }),
          ],
        },
      );
      expect(manhattan({ x: 11, y: 2 }, { x: 3, y: 2 })).toBe(8);
      const echoRes = validateDungeonFloor(echoBossFloor);
      expect(echoRes.ok).toBe(false);
      expect(
        echoRes.errors.some(
          (e) =>
            e.includes('Turn-0 aggro violation') &&
            e.includes('enc_f5_offcenter_echo_boss'),
        ),
        `Expected 5F bell_echo Turn-0 aggro violation from off-center spawn, got: ${echoRes.errors.join(' | ')}`,
      ).toBe(true);
    });
  });

  describe('3. 200-floor real generator sweep (profiled + legacy -> 0 false positives)', () => {
    it('passes 120 profiled floors and 80 legacy floors across F1..F5 (standard 44x28 & compact 18x14) with 0 validator failures', () => {
      const failures: string[] = [];
      let totalChecked = 0;

      // 120 profiled floors: 90 standard 44x28 + 30 compact 18x14
      for (let i = 0; i < 120; i++) {
        const floorIndex = (i % 5) + 1;
        const compact = i >= 90;
        const width = compact ? 18 : 44;
        const height = compact ? 14 : 28;
        const seed = (i + 1) * 8191 + floorIndex * 53 + 200009;
        const floor = generateDungeonFloor(createRngCursor(createRngState(seed)), {
          width,
          height,
          floorIndex,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        });
        totalChecked++;

        const resDefault = validateDungeonFloor(floor, { requireBossHall: true });
        if (!resDefault.ok) {
          failures.push(
            `profiled ${width}x${height} F${floorIndex} s=${seed} [default]: ${resDefault.errors.join(' | ')}`,
          );
        }
        const resStrict = validateDungeonFloor(floor, {
          requireBossHall: true,
          requireTrapSafeVaultGuard: true,
        });
        if (!resStrict.ok) {
          failures.push(
            `profiled ${width}x${height} F${floorIndex} s=${seed} [trapSafeVault]: ${resStrict.errors.join(' | ')}`,
          );
        }
      }

      // 80 legacy floors: 60 standard 44x28 + 20 compact 18x14
      for (let i = 0; i < 80; i++) {
        const floorIndex = (i % 5) + 1;
        const compact = i >= 60;
        const width = compact ? 18 : 44;
        const height = compact ? 14 : 28;
        const seed = (i + 1) * 8191 + floorIndex * 53 + 31;
        const floor = generateDungeonFloor(createRngCursor(createRngState(seed)), {
          width,
          height,
          floorIndex,
          useFloorProfile: false,
          ...ALL_SIX_FLAGS,
        });
        totalChecked++;

        const resLegacy = validateDungeonFloor(floor);
        if (!resLegacy.ok) {
          failures.push(
            `legacy ${width}x${height} F${floorIndex} s=${seed}: ${resLegacy.errors.join(' | ')}`,
          );
        }
      }

      expect(totalChecked).toBe(200);
      expect(
        failures,
        `Unexpected validator failures (first 15):\n${failures.slice(0, 15).join('\n')}`,
      ).toEqual([]);
    });
  });
});
