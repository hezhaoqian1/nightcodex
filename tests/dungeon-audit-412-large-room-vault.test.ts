import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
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
  hasAlertableInRoomVaultGuard,
  isAlertableInRoomVaultGuard,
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

function makeLargeVaultRoomFloor(
  roomWidth: number,
  roomHeight: number,
  vaultPos: Point,
  guardPos: Point,
  alertRadius: number,
): DungeonFloor {
  // Layout: vault room at (1, 1)..(roomWidth, roomHeight), connected via south corridor
  // to a 3x3 spawn room and a 3x3 stairs room so validateDungeonFloor validates the full floor.
  const width = Math.max(roomWidth + 2, 11);
  const height = roomHeight + 7;
  const total = width * height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');

  for (let y = 1; y <= roomHeight; y += 1) {
    for (let x = 1; x <= roomWidth; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  const spawnY = roomHeight + 3;
  for (let y = spawnY; y < spawnY + 3; y += 1) {
    for (let x = 1; x <= 3; x += 1) {
      tiles[y * width + x] = 'floor';
    }
    for (let x = 6; x <= 8; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  // Connect vault room -> spawn room, spawn room -> stairs room, vault room -> stairs room
  tiles[(roomHeight + 1) * width + 2] = 'corridor';
  tiles[(roomHeight + 2) * width + 2] = 'corridor';
  tiles[(roomHeight + 1) * width + 7] = 'corridor';
  tiles[(roomHeight + 2) * width + 7] = 'corridor';
  tiles[(spawnY + 1) * width + 4] = 'corridor';
  tiles[(spawnY + 1) * width + 5] = 'corridor';
  tiles[(spawnY + 1) * width + 7] = 'stairs_down';

  const rooms: readonly Room[] = [
    {
      id: 0,
      x: 1,
      y: 1,
      width: roomWidth,
      height: roomHeight,
      center: {
        x: 1 + Math.floor(roomWidth / 2),
        y: 1 + Math.floor(roomHeight / 2),
      },
      kind: 'vault',
    },
    {
      id: 1,
      x: 1,
      y: spawnY,
      width: 3,
      height: 3,
      center: { x: 2, y: spawnY + 1 },
      kind: 'spawn',
    },
    {
      id: 2,
      x: 6,
      y: spawnY,
      width: 3,
      height: 3,
      center: { x: 7, y: spawnY + 1 },
      kind: 'stairs',
    },
  ];

  const playerPos: Point = { x: 2, y: spawnY + 1 };
  const stairsPos: Point = { x: 7, y: spawnY + 1 };
  const explored = new Array<boolean>(total).fill(false);
  const visible = new Array<boolean>(total).fill(false);
  for (let y = spawnY; y < spawnY + 3; y += 1) {
    for (let x = 1; x <= 3; x += 1) {
      explored[y * width + x] = true;
      visible[y * width + x] = true;
    }
  }

  return {
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    width,
    height,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    encounters: [makeEncounter({ id: 'guard_0', pos: guardPos })],
    shrines: [],
    vaults: [{ id: 'vault_f2_0', pos: vaultPos, opened: false, alertRadius }],
    explored,
    visible,
    visionRadius: 5,
  };
}

function assertNonProfiledVaultGuarded(
  floor: DungeonFloor,
  label: string,
  allowLegacyTrapOnPath: boolean,
): void {
  const val = validateDungeonFloor(floor);
  expect(
    val.errors,
    `${label}: expected 0 validator errors (especially no Unguarded vault), got:\n${val.errors.join('\n')}`,
  ).toEqual([]);
  expect(val.ok, `${label}: validateDungeonFloor must be ok`).toBe(true);

  const vaults = floor.vaults ?? [];
  for (const vault of vaults) {
    if (vault.opened) continue;
    const opened: DungeonFloor = {
      ...markVaultOpened(floor, vault.id),
      playerPos: vault.pos,
    };
    const alertRes = alertEncountersNear(
      opened,
      vault.pos,
      vault.alertRadius,
      allowLegacyTrapOnPath ? { avoidTraps: false } : undefined,
    );
    expect(
      alertRes.alertedIds.length,
      `${label}: unopened vault ${vault.id} (alertRadius=${vault.alertRadius}) at (${vault.pos.x},${vault.pos.y}) alerted 0 guards (freebie Vault!)`,
    ).toBeGreaterThanOrEqual(1);

    const maxWalk = vault.alertRadius + VAULT_ALERT_WALK_SLACK;
    let hasObstacleSafeSentinel = false;
    for (const encId of alertRes.alertedIds) {
      const enc = opened.encounters.find((e) => e.id === encId);
      if (enc === undefined) continue;
      const path = findPath(opened, enc.pos, vault.pos, {
        avoidTraps: !allowLegacyTrapOnPath,
        avoidStaticPois: true,
      });
      const walkDist = path !== null ? path.length - 1 : -1;
      if (walkDist >= 0 && walkDist <= maxWalk) {
        hasObstacleSafeSentinel = true;
        break;
      }
    }
    expect(
      hasObstacleSafeSentinel,
      `${label}: vault ${vault.id} alerted ${alertRes.alertedIds.join(',')} but none had obstacle-safe walkDist <= ${maxWalk}`,
    ).toBe(true);
  }
}

describe('[WORLD-AUD-4.12][P2] Non-Profiled Large-Room & Unguarded Vault Guardability (+ dfb927b9 Nit)', () => {
  describe('1. Concrete non-profiled (useFloorProfile: false) Unguarded Vault regressions', () => {
    const concreteSeeds: readonly {
      readonly label: string;
      readonly seed: number;
      readonly config: DungeonConfig;
    }[] = [
      {
        label: '60x36 tr=5 F4 s=9849 (shared Sanctuary static-POI blockage, default vision)',
        seed: 9849,
        config: {
          width: 60,
          height: 36,
          targetRooms: 5,
          floorIndex: 4,
          useFloorProfile: false,
          includeVault: true,
          includeSanctuary: true,
        },
      },
      {
        label: '32x20 tr=5 boss vr=20 F3 s=39174 (unguarded fallback alertRadius expansion)',
        seed: 39174,
        config: {
          width: 32,
          height: 20,
          targetRooms: 5,
          isBossFloor: true,
          visionRadius: 20,
          floorIndex: 3,
          useFloorProfile: false,
          includeVault: true,
          includeSanctuary: true,
        },
      },
      {
        label: '60x36 tr=5 boss vr=20 F3 s=22711 (unguarded fallback + static-POI safeWalk)',
        seed: 22711,
        config: {
          width: 60,
          height: 36,
          targetRooms: 5,
          isBossFloor: true,
          visionRadius: 20,
          floorIndex: 3,
          useFloorProfile: false,
          includeVault: true,
          includeSanctuary: true,
        },
      },
      {
        label: '28x20 tr=5 boss vr=14 F4 s=33345 (shared Sanctuary static-POI blockage)',
        seed: 33345,
        config: {
          width: 28,
          height: 20,
          targetRooms: 5,
          isBossFloor: true,
          visionRadius: 14,
          floorIndex: 4,
          useFloorProfile: false,
          includeVault: true,
          includeSanctuary: true,
        },
      },
      {
        label: '60x36 tr=5 boss vr=20 F4 s=14761 (shared Sanctuary static-POI blockage)',
        seed: 14761,
        config: {
          width: 60,
          height: 36,
          targetRooms: 5,
          isBossFloor: true,
          visionRadius: 20,
          floorIndex: 4,
          useFloorProfile: false,
          includeVault: true,
          includeSanctuary: true,
        },
      },
    ];

    it.each(concreteSeeds)(
      'guards $label with 0 Unguarded vault errors, >= 1 alerted guard, determinism, and zero RNG toggle drift (V+S and ALL_SIX)',
      (tc) => {
        for (const useAllSix of [false, true]) {
          const cfg: DungeonConfig = useAllSix
            ? { ...tc.config, ...ALL_SIX_FLAGS }
            : tc.config;
          const tag = `${tc.label} [${useAllSix ? 'ALL_SIX' : 'V+S'}]`;

          const rngA = createRngCursor(createRngState(tc.seed));
          const floorA = generateDungeonFloor(rngA, cfg);
          const postA = rngA.nextInt(0, 1_000_000);

          const rngB = createRngCursor(createRngState(tc.seed));
          const floorB = generateDungeonFloor(rngB, cfg);
          const postB = rngB.nextInt(0, 1_000_000);

          expect(floorA, `${tag}: deterministic generation`).toEqual(floorB);
          expect(postA, `${tag}: deterministic RNG cursor`).toBe(postB);

          // Vault toggle zero-RNG-drift parity
          const rngNoVault = createRngCursor(createRngState(tc.seed));
          generateDungeonFloor(rngNoVault, { ...cfg, includeVault: false });
          expect(
            rngNoVault.nextInt(0, 1_000_000),
            `${tag}: includeVault toggle must not drift RNG cursor`,
          ).toBe(postA);

          assertNonProfiledVaultGuarded(floorA, tag, useAllSix);
        }
      },
    );
  });

  describe('2. Large-room (12x12 & 9x7) in-room Vault VAULT_ALERT_RADIUS guard parity', () => {
    it('enforces exact VAULT_ALERT_RADIUS (9) boundary on a 12x12 room (center->corner manhattan=12 > 9) across helper, validator, and alertEncountersNear', () => {
      const room12x12: Room = {
        id: 0,
        x: 1,
        y: 1,
        width: 12,
        height: 12,
        center: { x: 7, y: 7 },
        kind: 'vault',
      };
      const centerPos: Point = { x: 7, y: 7 };
      const cornerPos: Point = { x: 1, y: 1 }; // manhattan = 6 + 6 = 12 > 9
      const boundaryPos: Point = { x: 1, y: 4 }; // manhattan = 6 + 3 = 9 === 9
      const cornerEnc = makeEncounter({ id: 'guard_0', pos: cornerPos });
      const boundaryEnc = makeEncounter({ id: 'guard_9', pos: boundaryPos });
      const chasingEnc = makeEncounter({
        id: 'guard_chasing',
        pos: { x: 5, y: 7 },
        aiState: 'chasing',
      });

      expect(
        isAlertableInRoomVaultGuard(cornerEnc, cornerPos, room12x12, {
          pos: centerPos,
          alertRadius: VAULT_ALERT_RADIUS,
        }),
        '12x12 room corner encounter at manhattan=12 must NOT count as guarded at alertRadius=9',
      ).toBe(false);
      expect(
        hasAlertableInRoomVaultGuard(
          [cornerEnc, chasingEnc],
          (i) => [cornerEnc, chasingEnc][i]?.pos,
          room12x12,
          centerPos,
          VAULT_ALERT_RADIUS,
        ),
        'out-of-radius + chasing encounters must NOT mark 12x12 room as guarded at alertRadius=9',
      ).toBe(false);
      expect(
        isAlertableInRoomVaultGuard(boundaryEnc, boundaryPos, room12x12, {
          pos: centerPos,
          alertRadius: VAULT_ALERT_RADIUS,
        }),
        '12x12 room encounter at exact manhattan=9 IS guarded at alertRadius=9',
      ).toBe(true);
      expect(
        isAlertableInRoomVaultGuard(cornerEnc, cornerPos, room12x12, {
          pos: centerPos,
          alertRadius: 12,
        }),
        '12x12 room corner encounter at manhattan=12 IS guarded once alertRadius expands to 12',
      ).toBe(true);

      // 3-way parity with validateDungeonFloor & alertEncountersNear:
      const unexpanded = makeLargeVaultRoomFloor(12, 12, centerPos, cornerPos, VAULT_ALERT_RADIUS);
      const unexpandedVal = validateDungeonFloor(unexpanded);
      expect(unexpandedVal.ok).toBe(false);
      expect(unexpandedVal.errors.some((e) => e.includes('Unguarded vault'))).toBe(true);
      expect(
        alertEncountersNear(markVaultOpened(unexpanded, 'vault_f2_0'), centerPos, VAULT_ALERT_RADIUS)
          .alertedIds,
      ).toEqual([]);

      const expanded = makeLargeVaultRoomFloor(12, 12, centerPos, cornerPos, 12);
      const expandedVal = validateDungeonFloor(expanded);
      expect(expandedVal.errors).toEqual([]);
      expect(expandedVal.ok).toBe(true);
      expect(
        alertEncountersNear(markVaultOpened(expanded, 'vault_f2_0'), centerPos, 12).alertedIds,
      ).toEqual(['guard_0']);
    });

    it('rejects opposite-corner manhattan=14 > 9 in a max-legacy 9x7 room until alertRadius expands to 14', () => {
      const vaultCorner: Point = { x: 1, y: 1 };
      const farCorner: Point = { x: 9, y: 7 }; // |9-1| + |7-1| = 14 > 9
      const unexpanded = makeLargeVaultRoomFloor(9, 7, vaultCorner, farCorner, VAULT_ALERT_RADIUS);
      const unexpandedVal = validateDungeonFloor(unexpanded);
      expect(unexpandedVal.ok).toBe(false);
      expect(unexpandedVal.errors.some((e) => e.includes('Unguarded vault'))).toBe(true);
      expect(
        alertEncountersNear(markVaultOpened(unexpanded, 'vault_f2_0'), vaultCorner, VAULT_ALERT_RADIUS)
          .alertedIds,
      ).toEqual([]);

      const expanded = makeLargeVaultRoomFloor(9, 7, vaultCorner, farCorner, 14);
      expect(validateDungeonFloor(expanded).errors).toEqual([]);
      expect(
        alertEncountersNear(markVaultOpened(expanded, 'vault_f2_0'), vaultCorner, 14).alertedIds,
      ).toEqual(['guard_0']);
    });
  });

  describe('3. Multi-floor non-profiled sweep (>= 500 floors across F1..F5, V+S and ALL_SIX)', () => {
    it('passes validateDungeonFloor and alerts >= 1 guard across 600 non-profiled floors on F1..F5 with 0 Unguarded vault errors and zero RNG toggle drift', () => {
      const batches: readonly {
        readonly label: string;
        readonly baseCfg: Omit<DungeonConfig, 'floorIndex'>;
        readonly seedStart: number;
        readonly seedCount: number;
        readonly allowLegacyTrapOnPath: boolean;
      }[] = [
        {
          label: '44x28_vs',
          baseCfg: {
            width: 44,
            height: 28,
            useFloorProfile: false,
            includeVault: true,
            includeSanctuary: true,
          },
          seedStart: 1,
          seedCount: 25,
          allowLegacyTrapOnPath: false,
        },
        {
          label: '44x28_all6',
          baseCfg: {
            width: 44,
            height: 28,
            useFloorProfile: false,
            ...ALL_SIX_FLAGS,
          },
          seedStart: 1,
          seedCount: 25,
          allowLegacyTrapOnPath: true,
        },
        {
          label: '60x36_tr5_vs',
          baseCfg: {
            width: 60,
            height: 36,
            targetRooms: 5,
            useFloorProfile: false,
            includeVault: true,
            includeSanctuary: true,
          },
          seedStart: 90,
          seedCount: 25, // includes s=101 -> F4 seed 9849
          allowLegacyTrapOnPath: false,
        },
        {
          label: '60x36_tr5_all6',
          baseCfg: {
            width: 60,
            height: 36,
            targetRooms: 5,
            useFloorProfile: false,
            ...ALL_SIX_FLAGS,
          },
          seedStart: 90,
          seedCount: 25, // includes s=101 -> F4 seed 9849
          allowLegacyTrapOnPath: true,
        },
        {
          label: '28x20_tr5_boss_vr14_vs',
          baseCfg: {
            width: 28,
            height: 20,
            targetRooms: 5,
            isBossFloor: true,
            visionRadius: 14,
            useFloorProfile: false,
            includeVault: true,
            includeSanctuary: true,
          },
          seedStart: 1,
          seedCount: 20,
          allowLegacyTrapOnPath: false,
        },
      ];

      let totalFloors = 0;
      let totalVaults = 0;
      const failures: string[] = [];

      for (const batch of batches) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let i = 0; i < batch.seedCount; i += 1) {
            const s = batch.seedStart + i;
            const seed = s * 97 + floorIndex * 13;
            const cfg: DungeonConfig = { ...batch.baseCfg, floorIndex };
            const rngWith = createRngCursor(createRngState(seed));
            const floor = generateDungeonFloor(rngWith, cfg);
            totalFloors += 1;
            const tag = `${batch.label} F${floorIndex} s=${seed}`;

            if (i % 8 === 0) {
              const rngWithout = createRngCursor(createRngState(seed));
              generateDungeonFloor(rngWithout, { ...cfg, includeVault: false });
              if (rngWith.nextFloat() !== rngWithout.nextFloat()) {
                failures.push(`${tag}: RNG TOGGLE DRIFT`);
              }
            }

            const val = validateDungeonFloor(floor);
            if (!val.ok) {
              failures.push(`${tag}: VALIDATION ${val.errors.join(' | ')}`);
              continue;
            }
            for (const v of floor.vaults ?? []) {
              if (v.opened) continue;
              totalVaults += 1;
              const opened: DungeonFloor = {
                ...markVaultOpened(floor, v.id),
                playerPos: v.pos,
              };
              const alertRes = alertEncountersNear(
                opened,
                v.pos,
                v.alertRadius,
                batch.allowLegacyTrapOnPath ? { avoidTraps: false } : undefined,
              );
              if (alertRes.alertedIds.length === 0) {
                failures.push(`${tag}: FREEBIE VAULT ${v.id} r=${v.alertRadius}`);
              }
            }
          }
        }
      }

      expect(totalFloors).toBe(600);
      expect(totalVaults).toBeGreaterThanOrEqual(550);
      expect(
        failures,
        `Found ${failures.length} non-profiled Vault failures (first 10):\n${failures.slice(0, 10).join('\n')}`,
      ).toEqual([]);
    }, 20_000);

    it('guards non-profiled Vaults across degenerate constant RNGs (0, 0.5, 0.9999999) and extreme dimensions (18x14, 24x18, 44x14, 18x28, 120x80)', () => {
      const makeConstRng = (val: number): DungeonRng => ({
        nextFloat: () => val,
        nextInt: (min: number, max: number) =>
          val <= 0 ? min : val >= 1 ? max : Math.floor(min + val * (max - min + 1)),
      });

      const degenDims: readonly (readonly [number, number])[] = [
        [18, 14],
        [24, 18],
        [44, 14],
        [18, 28],
        [44, 28],
      ];
      for (const val of [0, 0.5, 0.9999999]) {
        for (const [w, h] of degenDims) {
          for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
            const cfg: DungeonConfig = {
              width: w,
              height: h,
              floorIndex,
              useFloorProfile: false,
              ...ALL_SIX_FLAGS,
            };
            const floor = generateDungeonFloor(makeConstRng(val), cfg);
            assertNonProfiledVaultGuarded(
              floor,
              `degen_${val}_${w}x${h}_F${floorIndex}`,
              true,
            );
          }
        }
      }

      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        for (let s = 1; s <= 4; s += 1) {
          const seed = s * 131 + floorIndex * 29;
          const cfg: DungeonConfig = {
            width: 120,
            height: 80,
            targetRooms: 5,
            isBossFloor: floorIndex === 3 || floorIndex === 5,
            visionRadius: 20,
            floorIndex,
            useFloorProfile: false,
            ...ALL_SIX_FLAGS,
          };
          const floor = generateDungeonFloor(createRngCursor(createRngState(seed)), cfg);
          assertNonProfiledVaultGuarded(
            floor,
            `120x80_tr5_F${floorIndex}_s${seed}`,
            true,
          );
        }
      }
    }, 20_000);
  });

  describe('4. Legacy perf-r4 Bucket B zero-drift guard (LEGACY_HASH_50)', () => {
    it('keeps all 50 Bucket B legacy 44x28 all-6-features floors 100% bit-identical with 0 validator errors', () => {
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

          expect(validateDungeonFloor(floor).errors).toEqual([]);
        }
      }
      expect(hasher.digest('hex')).toBe(
        '3cc3edf531253199d8eb997efe35b4bf583269ed5a92c8af112fcbe73253b908',
      );
    });
  });
});
