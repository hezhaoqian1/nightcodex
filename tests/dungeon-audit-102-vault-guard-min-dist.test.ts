import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  computeVisible,
  generateDungeonFloor,
  markVaultOpened,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import type {
  DungeonFloor,
  DungeonRng,
  EncounterNode,
  Point,
  Room,
  TileKind,
  TrapNode,
  VaultNode,
} from '../src/sim/dungeon';

function createTestRng(seed: number): DungeonRng {
  let state = seed >>> 0;
  const nextFloat = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    nextFloat,
    nextInt(min: number, maxInclusive: number): number {
      const span = maxInclusive - min + 1;
      if (span <= 1) {
        return min;
      }
      return min + Math.floor(nextFloat() * span);
    },
  };
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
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

function buildFloorFromAscii(
  rows: readonly string[],
  playerPos: Point,
  stairsPos: Point,
  rooms: readonly Room[],
  overrides: {
    readonly floorIndex?: number;
    readonly isBossFloor?: boolean;
    readonly stairsUnlocked?: boolean;
    readonly visionRadius?: number;
    readonly encounters?: readonly EncounterNode[];
    readonly vaults?: readonly VaultNode[];
    readonly traps?: readonly TrapNode[];
  } = {},
): DungeonFloor {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];

  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') {
        tiles.push('wall');
      } else if (ch === ',') {
        tiles.push('corridor');
      } else if (ch === '>') {
        tiles.push('stairs_down');
      } else {
        tiles.push('floor');
      }
    }
  }

  const visionRadius = overrides.visionRadius ?? 5;
  const visible = computeVisible(width, height, tiles, playerPos, visionRadius);
  const explored = visible.slice();

  return {
    width,
    height,
    floorIndex: overrides.floorIndex ?? 2,
    isBossFloor: overrides.isBossFloor ?? false,
    stairsUnlocked: overrides.stairsUnlocked ?? true,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    encounters: overrides.encounters ?? [],
    shrines: [],
    ...(overrides.vaults !== undefined ? { vaults: overrides.vaults } : {}),
    ...(overrides.traps !== undefined ? { traps: overrides.traps } : {}),
    visionRadius,
    visible,
    explored,
  };
}

function cloneWithGetter<K extends keyof DungeonFloor>(
  base: DungeonFloor,
  prop: K,
  getter: () => DungeonFloor[K],
): DungeonFloor {
  const copy: Record<string, unknown> = { ...base };
  delete copy[prop];
  Object.defineProperty(copy, prop, {
    enumerable: true,
    configurable: true,
    get: getter,
  });
  return copy as unknown as DungeonFloor;
}

// 19x11 4-room layout:
// - Room 0 (spawn):  x=1..3,   y=1..3, player at (2, 2)
// - Room 1 (stairs): x=15..17, y=1..3, stairs at (16, 2)
// - Room 2 (vault):  x=1..5,   y=5..9, 5x5 vault room centered at vaultPos=(3, 7)
// - Room 3 (normal): x=13..17, y=5..9, distant room (15, 7) at manhattan=12 > alertRadius=9
// Player at (2, 2) has visionRadius=5 and bent corridors so Room 2 / Room 3 have zero Turn-0 LOS.
const STANDARD_ROWS = [
  '###################',
  '#...###########...#',
  '#...,,,,,,,,,,,.>.#',
  '#...####,######...#',
  '########,##########',
  '#.....##,####.....#',
  '#.....,,,####.....#',
  '#.....#######.....#',
  '#.....#######.....#',
  '#.....,,,,,,,.....#',
  '###################',
] as const;

const STANDARD_ROOMS: readonly Room[] = [
  { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
  { id: 1, x: 15, y: 1, width: 3, height: 3, center: { x: 16, y: 2 }, kind: 'stairs' },
  { id: 2, x: 1, y: 5, width: 5, height: 5, center: { x: 3, y: 7 }, kind: 'vault' },
  { id: 3, x: 13, y: 5, width: 5, height: 5, center: { x: 15, y: 7 }, kind: 'normal' },
];

const VAULT_POS: Point = { x: 3, y: 7 };
const SPAWN_POS: Point = { x: 2, y: 2 };
const STAIRS_POS: Point = { x: 16, y: 2 };

// 19x11 layout where Room 3 (x=10..12, y=5..9) holds an encounter at (11, 7):
// - Manhattan from vault (3, 7) to (11, 7) is 8 === alertRadius=8.
// - Short corridor (6, 7)..(9, 7) has walkDist=8 <= 12, while the upper trap-free bypass
//   detour (3,7)->(5,6)->(8,6)->(8,2)->(13,2)->(13,5)->(11,5)->(11,7) takes 22 steps (> 8 + 4 = 12).
// - Placing an active trap at the 1-tile choke (9, 7) (or walling off the short corridor) preserves
//   full floor connectivity and trap-free bypass from spawn, while cutting off (11, 7) from vault alerts.
const DETOUR_OPEN_ROWS = [
  '###################',
  '#...###########...#',
  '#...,,,,,,,,,,,.>.#',
  '#...####,####,#...#',
  '########,####,#####',
  '#.....##,#...,#####',
  '#.....,,,#...######',
  '#.....,,,,...######',
  '#.....####...######',
  '#.....####...######',
  '###################',
] as const;

const DETOUR_WALLED_ROWS = [
  '###################',
  '#...###########...#',
  '#...,,,,,,,,,,,.>.#',
  '#...####,####,#...#',
  '########,####,#####',
  '#.....##,#...,#####',
  '#.....,,,#...######',
  '#.....####...######',
  '#.....####...######',
  '#.....####...######',
  '###################',
] as const;

const DETOUR_ROOMS: readonly Room[] = [
  { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
  { id: 1, x: 15, y: 1, width: 3, height: 3, center: { x: 16, y: 2 }, kind: 'stairs' },
  { id: 2, x: 1, y: 5, width: 5, height: 5, center: { x: 3, y: 7 }, kind: 'vault' },
  { id: 3, x: 10, y: 5, width: 3, height: 5, center: { x: 11, y: 7 }, kind: 'normal' },
];

describe('[WORLD-AUD-10.2A][P1] Validator Vault guardability enforces manhattan >= 2 parity with alertEncountersNear', () => {
  describe('a) Sole idle non-boss guard at manhattan === 1 (all 4 cardinal neighbors) must be rejected as Unguarded vault', () => {
    const cardinalNeighbors: ReadonlyArray<{ readonly dir: string; readonly pos: Point }> = [
      { dir: 'north', pos: { x: VAULT_POS.x, y: VAULT_POS.y - 1 } },
      { dir: 'south', pos: { x: VAULT_POS.x, y: VAULT_POS.y + 1 } },
      { dir: 'west', pos: { x: VAULT_POS.x - 1, y: VAULT_POS.y } },
      { dir: 'east', pos: { x: VAULT_POS.x + 1, y: VAULT_POS.y } },
    ];

    it.each(cardinalNeighbors)(
      'rejects unopened vault when sole idle non-boss guard sits $dir at manhattan === 1 ($pos.x, $pos.y)',
      ({ dir, pos }) => {
        expect(manhattan(pos, VAULT_POS)).toBe(1);

        const floor = deepFreeze(
          buildFloorFromAscii(STANDARD_ROWS, SPAWN_POS, STAIRS_POS, STANDARD_ROOMS, {
            vaults: [{ id: `vault_md1_${dir}`, pos: VAULT_POS, opened: false, alertRadius: 9 }],
            encounters: [
              makeEncounter({
                id: `enc_md1_${dir}`,
                pos,
                aiState: 'idle',
                tier: 'common',
              }),
            ],
          }),
        );

        // Runtime parity: when the player steps onto vault.pos and breaks the seal,
        // alertEncountersNear skips manhattan <= 1 (1-turn blind-corner telegraph guard) -> 0 alerts!
        const playerAtVault: DungeonFloor = deepFreeze({ ...floor, playerPos: VAULT_POS });
        expect(alertEncountersNear(playerAtVault, VAULT_POS, 9).alertedIds).toEqual([]);
        const openedAtVault = deepFreeze(markVaultOpened(playerAtVault, `vault_md1_${dir}`));
        expect(alertEncountersNear(openedAtVault, VAULT_POS, 9).alertedIds).toEqual([]);

        // Validator MUST reject this 0-alert freebie vault with an Unguarded vault error.
        const val = validateDungeonFloor(floor);
        expect(val.ok).toBe(false);
        expect(val.errors).toHaveLength(1);
        expect(
          val.errors.some(
            (e) =>
              e.includes('Unguarded vault') &&
              e.includes(`vault_md1_${dir}`) &&
              e.includes('has no alertable idle non-boss guard within alertRadius=9'),
          ),
          `Expected Unguarded vault error for ${dir} md=1 guard, got: ${val.errors.join(' | ')}`,
        ).toBe(true);
      },
    );

    it('still rejects when md === 1 guard is paired with distant (out-of-radius), wall-detour-blocked, or trap-blocked encounters, and rejects alertRadius === 1', () => {
      // 1) md === 1 + distant idle encounter beyond alertRadius (manhattan=12 > 9)
      const withDistantFloor = deepFreeze(
        buildFloorFromAscii(STANDARD_ROWS, SPAWN_POS, STAIRS_POS, STANDARD_ROOMS, {
          vaults: [{ id: 'vault_md1_distant', pos: VAULT_POS, opened: false, alertRadius: 9 }],
          encounters: [
            makeEncounter({ id: 'enc_md1', pos: { x: 4, y: 7 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_far', pos: { x: 15, y: 7 }, aiState: 'idle' }),
          ],
        }),
      );
      expect(
        alertEncountersNear({ ...withDistantFloor, playerPos: VAULT_POS }, VAULT_POS, 9)
          .alertedIds,
      ).toEqual([]);
      const distantVal = validateDungeonFloor(withDistantFloor);
      expect(distantVal.ok).toBe(false);
      expect(distantVal.errors).toHaveLength(1);
      expect(
        distantVal.errors.some(
          (e) => e.includes('Unguarded vault') && e.includes('vault_md1_distant'),
        ),
        `Expected Unguarded vault error with distant encounter, got: ${distantVal.errors.join(' | ')}`,
      ).toBe(true);

      // 2) md === 1 + wall-detour-blocked encounter within alertRadius=8 (manhattan=8 <= 8, walkDist=22 > 12)
      const wallDetourFloor = deepFreeze(
        buildFloorFromAscii(DETOUR_WALLED_ROWS, SPAWN_POS, STAIRS_POS, DETOUR_ROOMS, {
          vaults: [{ id: 'vault_md1_wall', pos: VAULT_POS, opened: false, alertRadius: 8 }],
          encounters: [
            makeEncounter({ id: 'enc_md1_wall', pos: { x: 4, y: 7 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_behind_wall', pos: { x: 11, y: 7 }, aiState: 'idle' }),
          ],
        }),
      );
      expect(manhattan({ x: 11, y: 7 }, VAULT_POS)).toBe(8);
      expect(
        alertEncountersNear({ ...wallDetourFloor, playerPos: VAULT_POS }, VAULT_POS, 8).alertedIds,
      ).toEqual([]);
      const wallVal = validateDungeonFloor(wallDetourFloor);
      expect(wallVal.ok).toBe(false);
      expect(wallVal.errors).toHaveLength(1);
      expect(
        wallVal.errors.some((e) => e.includes('Unguarded vault') && e.includes('vault_md1_wall')),
        `Expected Unguarded vault error with wall-blocked encounter, got: ${wallVal.errors.join(' | ')}`,
      ).toBe(true);

      // 3) md === 1 + active trap at choke (9, 7) blocking sole short corridor to (11, 7) (trap-safe walkDist=22 > 12)
      const trapDetourFloor = deepFreeze(
        buildFloorFromAscii(DETOUR_OPEN_ROWS, SPAWN_POS, STAIRS_POS, DETOUR_ROOMS, {
          vaults: [{ id: 'vault_md1_trap', pos: VAULT_POS, opened: false, alertRadius: 8 }],
          traps: [
            {
              id: 'trap_choke',
              pos: { x: 9, y: 7 },
              kind: 'spike_plate',
              triggered: false,
              disarmed: false,
              visible: false,
            },
          ],
          encounters: [
            makeEncounter({ id: 'enc_md1_trap', pos: { x: 4, y: 7 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_behind_trap', pos: { x: 11, y: 7 }, aiState: 'idle' }),
          ],
        }),
      );
      expect(
        alertEncountersNear({ ...trapDetourFloor, playerPos: VAULT_POS }, VAULT_POS, 8).alertedIds,
      ).toEqual([]);
      const trapVal = validateDungeonFloor(trapDetourFloor, {
        requireTrapSafeVaultGuard: true,
      });
      expect(trapVal.ok).toBe(false);
      expect(trapVal.errors).toHaveLength(1);
      expect(
        trapVal.errors.some((e) => e.includes('Unguarded vault') && e.includes('vault_md1_trap')),
        `Expected Unguarded vault error with trap-blocked encounter, got: ${trapVal.errors.join(' | ')}`,
      ).toBe(true);

      // 4) alertRadius === 1 cannot guard an unopened vault even with both md=1 and md=2 encounters
      const radiusOneFloor = deepFreeze(
        buildFloorFromAscii(STANDARD_ROWS, SPAWN_POS, STAIRS_POS, STANDARD_ROOMS, {
          vaults: [{ id: 'vault_r1', pos: VAULT_POS, opened: false, alertRadius: 1 }],
          encounters: [
            makeEncounter({ id: 'enc_r1_md1', pos: { x: 4, y: 7 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_r1_md2', pos: { x: 5, y: 7 }, aiState: 'idle' }),
          ],
        }),
      );
      expect(
        alertEncountersNear({ ...radiusOneFloor, playerPos: VAULT_POS }, VAULT_POS, 1).alertedIds,
      ).toEqual([]);
      const r1Val = validateDungeonFloor(radiusOneFloor);
      expect(r1Val.ok).toBe(false);
      expect(r1Val.errors).toHaveLength(1);
      expect(
        r1Val.errors.some(
          (e) =>
            e.includes('Unguarded vault') &&
            e.includes('vault_r1') &&
            e.includes('alertRadius=1'),
        ),
        `Expected Unguarded vault error for alertRadius=1, got: ${r1Val.errors.join(' | ')}`,
      ).toBe(true);

      // 5) Single-snapshot TOCTOU safety on the md=1 rejection path: vaults & encounters read once each
      let vaultReads = 0;
      let encReads = 0;
      const toctouFloor = cloneWithGetter(
        cloneWithGetter(withDistantFloor, 'vaults', () => {
          vaultReads += 1;
          return withDistantFloor.vaults;
        }),
        'encounters',
        () => {
          encReads += 1;
          return withDistantFloor.encounters;
        },
      );
      const toctouVal = validateDungeonFloor(toctouFloor);
      expect(toctouVal.ok).toBe(false);
      expect(vaultReads).toBe(1);
      expect(encReads).toBe(1);
    });
  });

  describe('b) md === 1 guard paired with reachable md >= 2 && <= alertRadius guard passes and alerts only md >= 2', () => {
    it('passes validator at exact lower bound (md === 2) and exact upper bound (md === alertRadius) while alertEncountersNear skips md === 1', () => {
      // Lower boundary: md === 1 at (4, 7) + md === 2 at (5, 7) (orthogonal) and (4, 8) (diagonal)
      const lowerBoundFloor = deepFreeze(
        buildFloorFromAscii(STANDARD_ROWS, SPAWN_POS, STAIRS_POS, STANDARD_ROOMS, {
          vaults: [{ id: 'vault_md2_pass', pos: VAULT_POS, opened: false, alertRadius: 2 }],
          encounters: [
            makeEncounter({ id: 'enc_adj_md1', pos: { x: 4, y: 7 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_guard_md2_orth', pos: { x: 5, y: 7 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_guard_md2_diag', pos: { x: 4, y: 8 }, aiState: 'idle' }),
          ],
        }),
      );
      expect(manhattan({ x: 4, y: 7 }, VAULT_POS)).toBe(1);
      expect(manhattan({ x: 5, y: 7 }, VAULT_POS)).toBe(2);
      expect(manhattan({ x: 4, y: 8 }, VAULT_POS)).toBe(2);

      const lowerVal = validateDungeonFloor(lowerBoundFloor);
      expect(lowerVal.ok, lowerVal.errors.join(' | ')).toBe(true);

      const openedLower = deepFreeze(
        markVaultOpened({ ...lowerBoundFloor, playerPos: VAULT_POS }, 'vault_md2_pass'),
      );
      const lowerAlert = alertEncountersNear(openedLower, VAULT_POS, 2);
      expect(lowerAlert.alertedIds).toEqual(['enc_guard_md2_orth', 'enc_guard_md2_diag']);
      expect(
        lowerAlert.floor.encounters.find((e) => e.id === 'enc_adj_md1')?.aiState,
      ).toBe('idle');
      expect(
        lowerAlert.floor.encounters.find((e) => e.id === 'enc_guard_md2_orth')?.aiState,
      ).toBe('chasing');
      expect(
        lowerAlert.floor.encounters.find((e) => e.id === 'enc_guard_md2_diag')?.aiState,
      ).toBe('chasing');

      // Upper boundary: md === 1 at (3, 6) + reachable external guard at (11, 7) (md === 8 === alertRadius)
      const upperBoundFloor = deepFreeze(
        buildFloorFromAscii(DETOUR_OPEN_ROWS, SPAWN_POS, STAIRS_POS, DETOUR_ROOMS, {
          vaults: [{ id: 'vault_upper_pass', pos: VAULT_POS, opened: false, alertRadius: 8 }],
          encounters: [
            makeEncounter({ id: 'enc_adj_north', pos: { x: 3, y: 6 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_guard_md8', pos: { x: 11, y: 7 }, aiState: 'idle' }),
          ],
        }),
      );
      expect(manhattan({ x: 11, y: 7 }, VAULT_POS)).toBe(8);

      const upperVal = validateDungeonFloor(upperBoundFloor);
      expect(upperVal.ok, upperVal.errors.join(' | ')).toBe(true);

      const openedUpper = deepFreeze(
        markVaultOpened({ ...upperBoundFloor, playerPos: VAULT_POS }, 'vault_upper_pass'),
      );
      const upperAlert = alertEncountersNear(openedUpper, VAULT_POS, 8);
      expect(upperAlert.alertedIds).toEqual(['enc_guard_md8']);
      expect(
        upperAlert.floor.encounters.find((e) => e.id === 'enc_adj_north')?.aiState,
      ).toBe('idle');
    });
  });

  describe('c) Abnormal same-tile encounter (manhattan === 0) must NOT count as a valid alertable guard', () => {
    it('reports Unguarded vault (in addition to tile collision) when the sole encounter shares vault.pos', () => {
      const sameTileFloor = deepFreeze(
        buildFloorFromAscii(STANDARD_ROWS, SPAWN_POS, STAIRS_POS, STANDARD_ROOMS, {
          vaults: [{ id: 'vault_md0', pos: VAULT_POS, opened: false, alertRadius: 9 }],
          encounters: [
            makeEncounter({ id: 'enc_same_tile', pos: VAULT_POS, aiState: 'idle' }),
          ],
        }),
      );
      expect(manhattan(VAULT_POS, VAULT_POS)).toBe(0);

      // Runtime parity: same tile (md === 0 <= 1) is also skipped when playerPos === vault.pos.
      expect(
        alertEncountersNear({ ...sameTileFloor, playerPos: VAULT_POS }, VAULT_POS, 9).alertedIds,
      ).toEqual([]);

      // Validator MUST NOT treat the md === 0 encounter as a valid guard -> emits Unguarded vault too!
      const val = validateDungeonFloor(sameTileFloor);
      expect(val.ok).toBe(false);
      expect(
        val.errors.some(
          (e) =>
            e.includes('Unguarded vault') &&
            e.includes('vault_md0') &&
            e.includes('has no alertable idle non-boss guard within alertRadius=9'),
        ),
        `Expected Unguarded vault error for md=0 encounter, got: ${val.errors.join(' | ')}`,
      ).toBe(true);
    });
  });

  describe('d) Opened vault (opened: true) and mid-run snapshots are unaffected', () => {
    it('accepts an opened vault with only an md === 1 encounter (or no nearby encounter) and mid-run allowPlayerOutsideSpawn', () => {
      const openedMd1Floor = deepFreeze(
        buildFloorFromAscii(STANDARD_ROWS, SPAWN_POS, STAIRS_POS, STANDARD_ROOMS, {
          vaults: [{ id: 'vault_opened_md1', pos: VAULT_POS, opened: true, alertRadius: 9 }],
          encounters: [
            makeEncounter({ id: 'enc_md1_only', pos: { x: 4, y: 7 }, aiState: 'idle' }),
          ],
        }),
      );
      const openedVal = validateDungeonFloor(openedMd1Floor);
      expect(openedVal.ok, openedVal.errors.join(' | ')).toBe(true);

      const unopenedMd1Floor = deepFreeze(
        buildFloorFromAscii(STANDARD_ROWS, SPAWN_POS, STAIRS_POS, STANDARD_ROOMS, {
          vaults: [{ id: 'vault_midrun_md1', pos: VAULT_POS, opened: false, alertRadius: 9 }],
          encounters: [
            makeEncounter({ id: 'enc_md1_midrun', pos: { x: 4, y: 7 }, aiState: 'idle' }),
          ],
        }),
      );
      const midRunVal = validateDungeonFloor(unopenedMd1Floor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(midRunVal.ok, midRunVal.errors.join(' | ')).toBe(true);
    });
  });

  describe('e) Large-scale zero-false-positive sweep and 1:1 validator/runtime alert parity across generated floors', () => {
    it('validates 600 generated floors (30 seeds x 1F-5F x Profile/Non-Profile x includeTraps true/false) with 0 errors and >= 1 alerted guard at playerPos === vault.pos', () => {
      const seeds = Array.from({ length: 30 }, (_, i) => (i + 1) * 97 + 13);
      const floorIndices = [1, 2, 3, 4, 5] as const;
      const profileModes = [true, false] as const;
      const trapModes = [true, false] as const;

      let totalFloors = 0;
      let totalUnopenedVaults = 0;
      const validatorFailures: string[] = [];
      const runtimeParityFailures: string[] = [];

      for (const useFloorProfile of profileModes) {
        for (const includeTraps of trapModes) {
          for (const floorIndex of floorIndices) {
            for (const seed of seeds) {
              totalFloors += 1;
              const floor = generateDungeonFloor(createTestRng(seed), {
                floorIndex,
                useFloorProfile,
                includeVault: true,
                includeSanctuary: true,
                includeAltar: true,
                includeEliteTrial: true,
                includeTraps,
                includeSecretRoom: true,
              });

              const label = `seed=${seed} F${floorIndex} profile=${useFloorProfile} traps=${includeTraps}`;
              const val = validateDungeonFloor(floor);
              if (!val.ok) {
                validatorFailures.push(`${label}: ${val.errors.join(' | ')}`);
              }

              const hasUnresolvedEncounter = floor.encounters.some((e) => !e.resolved);
              for (const vault of floor.vaults ?? []) {
                if (vault.opened || !hasUnresolvedEncounter) {
                  continue;
                }
                totalUnopenedVaults += 1;

                // Simulate player standing directly on vault.pos and opening it.
                const atVault: DungeonFloor = { ...floor, playerPos: vault.pos };
                const openedAtVault = markVaultOpened(atVault, vault.id);

                // Match validator's trap-safety mode:
                // - Profiled floors (with or without traps) and trap-free non-profiled floors
                //   must satisfy trap-safe alerting (avoidTraps: true, default).
                // - Legacy non-profiled floors with traps use requireTrapSafeVaultGuard=false
                //   by default, so we assert >= 1 alert with avoidTraps: false AND verify
                //   1:1 boolean parity between requireTrapSafeVaultGuard=true and avoidTraps=true.
                const legacyTrapMode = !useFloorProfile && includeTraps;
                const alertOpts = legacyTrapMode ? { avoidTraps: false } : undefined;
                const alertBeforeOpen = alertEncountersNear(
                  atVault,
                  vault.pos,
                  vault.alertRadius,
                  alertOpts,
                );
                const alertAfterOpen = alertEncountersNear(
                  openedAtVault,
                  vault.pos,
                  vault.alertRadius,
                  alertOpts,
                );

                if (alertBeforeOpen.alertedIds.length < 1 || alertAfterOpen.alertedIds.length < 1) {
                  runtimeParityFailures.push(
                    `${label} vault=${vault.id} at (${vault.pos.x},${vault.pos.y}) r=${vault.alertRadius}: before=${alertBeforeOpen.alertedIds.length}, after=${alertAfterOpen.alertedIds.length}`,
                  );
                  continue;
                }

                if (useFloorProfile) {
                  const strictVal = validateDungeonFloor(floor, {
                    requireTrapSafeVaultGuard: true,
                  });
                  if (!strictVal.ok) {
                    validatorFailures.push(
                      `${label} (strict trap-safe): ${strictVal.errors.join(' | ')}`,
                    );
                  }
                } else if (legacyTrapMode) {
                  const strictVal = validateDungeonFloor(floor, {
                    requireTrapSafeVaultGuard: true,
                  });
                  const strictAlert = alertEncountersNear(
                    openedAtVault,
                    vault.pos,
                    vault.alertRadius,
                  );
                  const strictValidatorUnguarded = strictVal.errors.some((e) =>
                    e.includes('Unguarded vault'),
                  );
                  if (strictValidatorUnguarded !== (strictAlert.alertedIds.length === 0)) {
                    runtimeParityFailures.push(
                      `${label} trap-safe parity mismatch: validatorUnguarded=${strictValidatorUnguarded}, strictAlerts=${strictAlert.alertedIds.length}`,
                    );
                  }
                }

                // Every alerted encounter must satisfy md >= 2 && md <= alertRadius.
                for (const alertedId of alertAfterOpen.alertedIds) {
                  const enc = floor.encounters.find((e) => e.id === alertedId);
                  if (enc === undefined) {
                    runtimeParityFailures.push(`${label}: missing alerted encounter ${alertedId}`);
                    continue;
                  }
                  const md = manhattan(enc.pos, vault.pos);
                  if (md < 2 || md > vault.alertRadius) {
                    runtimeParityFailures.push(
                      `${label}: alerted ${alertedId} has invalid manhattan=${md} (expected 2..${vault.alertRadius})`,
                    );
                  }
                }
              }
            }
          }
        }
      }

      expect(totalFloors).toBe(600);
      expect(totalUnopenedVaults).toBeGreaterThanOrEqual(550);
      expect(
        validatorFailures,
        `Validator false positives (${validatorFailures.length}/${totalFloors}):\n${validatorFailures.slice(0, 10).join('\n')}`,
      ).toEqual([]);
      expect(
        runtimeParityFailures,
        `Runtime alert parity failures (${runtimeParityFailures.length}/${totalUnopenedVaults}):\n${runtimeParityFailures.slice(0, 10).join('\n')}`,
      ).toEqual([]);
    });
  });
});
