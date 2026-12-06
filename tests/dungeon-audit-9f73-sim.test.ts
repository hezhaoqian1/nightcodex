import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  generateDungeonFloor,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import { countRoomDoorways } from '../src/sim/dungeon/generator';
import type {
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  Point,
  Room,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function createCursorRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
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
  const dirs: readonly (readonly [number, number])[] = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ];
  for (const [dx, dy] of dirs) {
    const nx = p.x + dx;
    const ny = p.y + dy;
    if (nx >= r.x && nx < r.x + r.width && ny >= r.y && ny < r.y + r.height) {
      return true;
    }
  }
  return false;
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

function findSingleDoorwayNormalRoomPlugs(floor: DungeonFloor): readonly string[] {
  const hits: string[] = [];
  for (const room of floor.rooms) {
    if (room.kind !== 'normal') {
      continue;
    }
    if (countRoomDoorways(floor.tiles, floor.width, floor.height, room) !== 1) {
      continue;
    }
    for (const enc of floor.encounters) {
      if (enc.resolved || enc.tier === 'boss') {
        continue;
      }
      const tile = floor.tiles[enc.pos.y * floor.width + enc.pos.x];
      if (
        tile === 'corridor' &&
        !pointInRoom(enc.pos, room) &&
        isOrthogonallyAdjacentToRoom(enc.pos, room)
      ) {
        hits.push(
          `normal#${room.id} plugged by ${enc.id}@(${enc.pos.x},${enc.pos.y})`,
        );
      }
    }
  }
  return hits;
}

function isVaultGuarded(floor: DungeonFloor): {
  readonly guarded: boolean;
  readonly unguardedDetails: readonly string[];
} {
  const details: string[] = [];
  for (const v of floor.vaults ?? []) {
    const vRoom = floor.rooms.find((r) => pointInRoom(v.pos, r));
    const inRoom =
      vRoom !== undefined
        ? floor.encounters.filter((e) => !e.resolved && pointInRoom(e.pos, vRoom))
        : [];
    const alerted = alertEncountersNear(floor, v.pos, v.alertRadius);
    if (inRoom.length === 0 && alerted.alertedIds.length === 0) {
      details.push(`${v.id}@(${v.pos.x},${v.pos.y}) room#${vRoom?.id ?? -1}`);
    }
  }
  return { guarded: details.length === 0, unguardedDetails: details };
}

function maxBossHallPerimeterRun(floor: DungeonFloor): {
  readonly maxRun: number;
  readonly north: number;
  readonly south: number;
  readonly west: number;
  readonly east: number;
} {
  const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
  if (bossRoom === undefined) {
    return { maxRun: 0, north: 0, south: 0, west: 0, east: 0 };
  }
  const isOpen = (x: number, y: number): boolean =>
    x >= 0 &&
    x < floor.width &&
    y >= 0 &&
    y < floor.height &&
    floor.tiles[y * floor.width + x] !== 'wall';
  const scanLine = (coords: readonly Point[]): number => {
    let best = 0;
    let cur = 0;
    for (const c of coords) {
      if (isOpen(c.x, c.y)) {
        cur += 1;
        if (cur > best) best = cur;
      } else {
        cur = 0;
      }
    }
    return best;
  };
  const northCoords: Point[] = [];
  const southCoords: Point[] = [];
  for (let x = bossRoom.x; x < bossRoom.x + bossRoom.width; x += 1) {
    northCoords.push({ x, y: bossRoom.y - 1 });
    southCoords.push({ x, y: bossRoom.y + bossRoom.height });
  }
  const westCoords: Point[] = [];
  const eastCoords: Point[] = [];
  for (let y = bossRoom.y; y < bossRoom.y + bossRoom.height; y += 1) {
    westCoords.push({ x: bossRoom.x - 1, y });
    eastCoords.push({ x: bossRoom.x + bossRoom.width, y });
  }
  const north = scanLine(northCoords);
  const south = scanLine(southCoords);
  const west = scanLine(westCoords);
  const east = scanLine(eastCoords);
  return {
    maxRun: Math.max(north, south, west, east),
    north,
    south,
    west,
    east,
  };
}

describe('Audit 9f731a8c Simulation Fixes (#1, #2, #3)', () => {
  describe('Finding #1 [P1]: Step 9 Vault sentinel relocation never plugs single-doorway normal rooms', () => {
    it('keeps all 6 verified single-doorway normal room repro seeds unsealed (incl. 2F s=129911 secret-room host)', () => {
      const repros: readonly {
        readonly label: string;
        readonly floorIndex: number;
        readonly seed: number;
      }[] = [
        { label: '2F s=129911 (Room #7 secret host)', floorIndex: 2, seed: 129911 },
        { label: '1F s=458', floorIndex: 1, seed: 458 },
        { label: '3F s=189', floorIndex: 3, seed: 189 },
        { label: '3F s=332', floorIndex: 3, seed: 332 },
        { label: '3F s=593', floorIndex: 3, seed: 593 },
        { label: '5F s=80', floorIndex: 5, seed: 80 },
      ];

      const failures: string[] = [];
      for (const tc of repros) {
        const rngAll = createCursorRng(tc.seed);
        const floorAll = generateDungeonFloor(rngAll, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
        });
        const rngBase = createCursorRng(tc.seed);
        const floorBase = generateDungeonFloor(rngBase, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          useFloorProfile: true,
        });
        const rngNoSecret = createCursorRng(tc.seed);
        const floorNoSecret = generateDungeonFloor(rngNoSecret, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
          includeSecretRoom: false,
        });

        expect(rngAll.nextInt(0, 1_000_000), `${tc.label} zero RNG drift`).toBe(
          rngBase.nextInt(0, 1_000_000),
        );
        expect(floorNoSecret.tiles, `${tc.label} tile parity`).toEqual(floorBase.tiles);

        const val = validateDungeonFloor(floorAll, { requireBossHall: true });
        expect(val.ok, `${tc.label}: ${val.errors.join(' | ')}`).toBe(true);

        const guardCheck = isVaultGuarded(floorAll);
        expect(
          guardCheck.guarded,
          `${tc.label} unguarded vaults: ${guardCheck.unguardedDetails.join('; ')}`,
        ).toBe(true);

        const plugs = findSingleDoorwayNormalRoomPlugs(floorAll);
        if (plugs.length > 0) {
          failures.push(`${tc.label}: ${plugs.join(', ')}`);
        }
      }
      expect(
        failures,
        `Found ${failures.length}/${repros.length} single-doorway normal room plugs: ${failures.join(' | ')}`,
      ).toEqual([]);
    });

    it('keeps 0 single-doorway normal room plugs and 0 unguarded vaults across 500 44x28 floors and compact 28x20 / 24x18 / 18x14 sweeps', () => {
      const normalPlugs44: string[] = [];
      const normalPlugsCompact: string[] = [];
      const unguardedAll: string[] = [];
      const valErrors: string[] = [];

      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        for (let seed = 1; seed <= 100; seed += 1) {
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width: 44,
            height: 28,
            floorIndex,
            ...ALL_SIX_FLAGS,
          });
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            valErrors.push(`44x28 F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
          }
          const guardCheck = isVaultGuarded(floor);
          if (!guardCheck.guarded) {
            unguardedAll.push(
              `44x28 F${floorIndex} s=${seed}: ${guardCheck.unguardedDetails.join(', ')}`,
            );
          }
          const plugs = findSingleDoorwayNormalRoomPlugs(floor);
          for (const hit of plugs) {
            normalPlugs44.push(`44x28 F${floorIndex} s=${seed}: ${hit}`);
          }
        }
      }

      for (const [width, height] of [
        [28, 20],
        [24, 18],
        [18, 14],
      ] as const) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let seed = 1; seed <= 40; seed += 1) {
            const floor = generateDungeonFloor(createCursorRng(seed), {
              width,
              height,
              floorIndex,
              ...ALL_SIX_FLAGS,
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              valErrors.push(
                `${width}x${height} F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`,
              );
            }
            const guardCheck = isVaultGuarded(floor);
            if (!guardCheck.guarded) {
              unguardedAll.push(
                `${width}x${height} F${floorIndex} s=${seed}: ${guardCheck.unguardedDetails.join(', ')}`,
              );
            }
            const compactPlugs = findSingleDoorwayNormalRoomPlugs(floor);
            for (const hit of compactPlugs) {
              normalPlugsCompact.push(`${width}x${height} F${floorIndex} s=${seed}: ${hit}`);
            }
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(
        unguardedAll,
        `Found ${unguardedAll.length} unguarded vaults (first 10): ${unguardedAll.slice(0, 10).join('; ')}`,
      ).toEqual([]);
      expect(
        normalPlugs44,
        `Found ${normalPlugs44.length}/500 single-doorway normal room plugs on 44x28 (first 10): ${normalPlugs44.slice(0, 10).join('; ')}`,
      ).toEqual([]);
      expect(
        normalPlugsCompact,
        `Found ${normalPlugsCompact.length}/600 single-doorway normal room plugs on compact 28x20/24x18/18x14 (first 10): ${normalPlugsCompact.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });
  });

  describe('Finding #2 [P1]: Step 9c Elite Trial preserves detour-loop bypass for Step 10 traps', () => {
    it('emits BOTH eliteTrials.length === 1 AND traps.length >= 1 on all 6 verified repro seeds with zero tile mutation and zero RNG drift', () => {
      const repros: readonly {
        readonly label: string;
        readonly floorIndex: number;
        readonly seed: number;
      }[] = [
        { label: '1F s=564958', floorIndex: 1, seed: 564958 },
        { label: '2F s=330', floorIndex: 2, seed: 330 },
        { label: '2F s=374', floorIndex: 2, seed: 374 },
        { label: '3F s=170179', floorIndex: 3, seed: 170179 },
        { label: '1F s=277', floorIndex: 1, seed: 277 },
        { label: '1F s=954880', floorIndex: 1, seed: 954880 },
      ];

      const failures: string[] = [];
      for (const tc of repros) {
        const rngAll = createCursorRng(tc.seed);
        const floorAll = generateDungeonFloor(rngAll, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
        });
        const rngNoElite = createCursorRng(tc.seed);
        const floorNoElite = generateDungeonFloor(rngNoElite, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
          includeEliteTrial: false,
          includeSecretRoom: false,
        });
        const rngBase = createCursorRng(tc.seed);
        const floorBase = generateDungeonFloor(rngBase, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          useFloorProfile: true,
        });
        const rngTrialNoSecret = createCursorRng(tc.seed);
        const floorTrialNoSecret = generateDungeonFloor(rngTrialNoSecret, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
          includeSecretRoom: false,
        });

        expect(rngAll.nextInt(0, 1_000_000), `${tc.label} zero RNG drift`).toBe(
          rngBase.nextInt(0, 1_000_000),
        );
        expect(floorTrialNoSecret.tiles, `${tc.label} trialFloor.tiles === baseFloor.tiles`).toEqual(
          floorBase.tiles,
        );
        expect(floorTrialNoSecret.tiles, `${tc.label} trial vs noElite tiles`).toEqual(
          floorNoElite.tiles,
        );
        expect(floorTrialNoSecret.shrines, `${tc.label} trial vs noElite shrines`).toEqual(
          floorNoElite.shrines,
        );
        expect(floorTrialNoSecret.sanctuaries, `${tc.label} trial vs noElite sanctuaries`).toEqual(
          floorNoElite.sanctuaries,
        );
        expect(floorTrialNoSecret.vaults, `${tc.label} trial vs noElite vaults`).toEqual(
          floorNoElite.vaults,
        );
        expect(floorTrialNoSecret.altars, `${tc.label} trial vs noElite altars`).toEqual(
          floorNoElite.altars,
        );

        const val = validateDungeonFloor(floorAll, { requireBossHall: true });
        expect(val.ok, `${tc.label}: ${val.errors.join(' | ')}`).toBe(true);

        const eliteCount = floorAll.eliteTrials?.length ?? 0;
        const trapCount = floorAll.traps?.length ?? 0;
        if (eliteCount !== 1 || trapCount < 1) {
          const noEliteTraps = (floorNoElite.traps ?? [])
            .map((t) => `(${t.pos.x},${t.pos.y})`)
            .join(',');
          failures.push(
            `${tc.label}: elite=${eliteCount} traps=${trapCount} noEliteTraps=[${noEliteTraps}]`,
          );
        }
      }
      expect(
        failures,
        `Found ${failures.length}/${repros.length} trap-starved Elite Trial repros: ${failures.join(' | ')}`,
      ).toEqual([]);
    });

    it('eliminates avoidable Elite-Trial-induced 0-trap starvation across 500 44x28 floors while preserving >= 98% non-starved Elite Trial rate', () => {
      const starved: string[] = [];
      const valErrors: string[] = [];
      let nonStarvedTotal = 0;
      let nonStarvedPlaced = 0;

      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        for (let seed = 1; seed <= 100; seed += 1) {
          const floorAll = generateDungeonFloor(createCursorRng(seed), {
            width: 44,
            height: 28,
            floorIndex,
            ...ALL_SIX_FLAGS,
          });
          const val = validateDungeonFloor(floorAll, { requireBossHall: true });
          if (!val.ok) {
            valErrors.push(`F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
          }
          const nonShrineSideRooms = floorAll.rooms.filter(
            (r) =>
              r.kind !== 'spawn' &&
              r.kind !== 'stairs' &&
              !floorAll.shrines.some((s) => pointInRoom(s.pos, r)),
          );
          const sanctuaryCount = floorAll.sanctuaries?.length ?? 0;
          const isBudgetStarved = nonShrineSideRooms.length < sanctuaryCount + 3;
          if (!isBudgetStarved) {
            nonStarvedTotal += 1;
            if ((floorAll.eliteTrials?.length ?? 0) >= 1) {
              nonStarvedPlaced += 1;
            }
          }
          if ((floorAll.traps?.length ?? 0) === 0 && (floorAll.eliteTrials?.length ?? 0) > 0) {
            const floorNoElite = generateDungeonFloor(createCursorRng(seed), {
              width: 44,
              height: 28,
              floorIndex,
              ...ALL_SIX_FLAGS,
              includeEliteTrial: false,
            });
            if ((floorNoElite.traps?.length ?? 0) > 0) {
              const eliteRoom = floorAll.rooms.find((r) => r.kind === 'elite');
              const doors =
                eliteRoom !== undefined
                  ? countRoomDoorways(floorAll.tiles, floorAll.width, floorAll.height, eliteRoom)
                  : -1;
              starved.push(
                `F${floorIndex} s=${seed}: noEliteTraps=${floorNoElite.traps?.length ?? 0} -> 0 (elite room#${eliteRoom?.id ?? -1} doors=${doors})`,
              );
            }
          }
        }
      }

      expect(valErrors).toEqual([]);
      expect(nonStarvedPlaced / nonStarvedTotal).toBeGreaterThanOrEqual(0.98);
      // Verify 0 avoidable trap-starved floors where a multi-doorway elite room killed traps while off-loop rooms existed
      expect(
        starved,
        `Found ${starved.length}/500 Elite-Trial-starved 0-trap floors: ${starved.join('; ')}`,
      ).toEqual([]);
    });
  });

  describe('Finding #3 [P1]: 3F & 5F Boss Halls keep >= 2 distinct doorways and maxRun <= 1 wall gashes', () => {
    it('eliminates 1-doorway Boss Hall collapse on all 7 verified 3F & 5F repro seeds while keeping maxRun <= 1', () => {
      const repros: readonly {
        readonly label: string;
        readonly floorIndex: number;
        readonly seed: number;
      }[] = [
        { label: '5F s=1785822', floorIndex: 5, seed: 1785822 },
        { label: '5F s=295', floorIndex: 5, seed: 295 },
        { label: '3F s=68', floorIndex: 3, seed: 68 },
        { label: '3F s=295', floorIndex: 3, seed: 295 },
        { label: '3F s=478', floorIndex: 3, seed: 478 },
        { label: '3F s=483', floorIndex: 3, seed: 483 },
        { label: '3F s=329502', floorIndex: 3, seed: 329502 },
      ];

      const failures: string[] = [];
      for (const tc of repros) {
        const rngAll = createCursorRng(tc.seed);
        const floorAll = generateDungeonFloor(rngAll, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          ...ALL_SIX_FLAGS,
        });
        const rngBase = createCursorRng(tc.seed);
        const floorBase = generateDungeonFloor(rngBase, {
          width: 44,
          height: 28,
          floorIndex: tc.floorIndex,
          useFloorProfile: true,
        });

        expect(rngAll.nextInt(0, 1_000_000), `${tc.label} zero RNG drift`).toBe(
          rngBase.nextInt(0, 1_000_000),
        );

        const val = validateDungeonFloor(floorAll, { requireBossHall: true });
        expect(val.ok, `${tc.label}: ${val.errors.join(' | ')}`).toBe(true);

        const bossRoom = floorAll.rooms.find((r) => r.kind === 'stairs');
        expect(bossRoom, `${tc.label} bossRoom`).toBeDefined();
        if (bossRoom !== undefined) {
          const doors = countRoomDoorways(
            floorAll.tiles,
            floorAll.width,
            floorAll.height,
            bossRoom,
          );
          if (doors < 2) {
            failures.push(`${tc.label}: doors=${doors} (${bossRoom.width}x${bossRoom.height})`);
          }
        }

        const gash = maxBossHallPerimeterRun(floorAll);
        expect(
          gash.maxRun,
          `${tc.label} Boss Hall perimeter gash=${JSON.stringify(gash)}`,
        ).toBeLessThanOrEqual(1);
      }
      expect(
        failures,
        `Found ${failures.length}/${repros.length} single-doorway Boss Halls: ${failures.join(' | ')}`,
      ).toEqual([]);
    });

    it('keeps 0/1250 single-doorway Boss Halls and 0/1250 maxRun >= 2 gashes across 3F & 5F on 44x28, 36x24, 28x20, 24x18, 18x14', () => {
      const singleDoorViolations: string[] = [];
      const gashViolations: string[] = [];
      const valErrors: string[] = [];
      let total = 0;

      for (const [width, height] of [
        [44, 28],
        [36, 24],
        [28, 20],
        [24, 18],
        [18, 14],
      ] as const) {
        for (const floorIndex of [3, 5] as const) {
          for (let seed = 1; seed <= 125; seed += 1) {
            total += 1;
            const floor = generateDungeonFloor(createCursorRng(seed), {
              width,
              height,
              floorIndex,
              ...ALL_SIX_FLAGS,
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              valErrors.push(`${width}x${height} F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
            }
            const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
            if (bossRoom !== undefined) {
              const doors = countRoomDoorways(floor.tiles, floor.width, floor.height, bossRoom);
              if (doors < 2) {
                singleDoorViolations.push(
                  `${width}x${height} F${floorIndex} s=${seed}: doors=${doors} (${bossRoom.width}x${bossRoom.height})`,
                );
              }
            }
            const gash = maxBossHallPerimeterRun(floor);
            if (gash.maxRun >= 2) {
              gashViolations.push(
                `${width}x${height} F${floorIndex} s=${seed}: maxRun=${gash.maxRun} (${JSON.stringify(gash)})`,
              );
            }
          }
        }
      }

      expect(total).toBe(1250);
      expect(valErrors).toEqual([]);
      expect(
        singleDoorViolations,
        `Found ${singleDoorViolations.length}/1250 single-doorway Boss Halls (first 10): ${singleDoorViolations.slice(0, 10).join('; ')}`,
      ).toEqual([]);
      expect(
        gashViolations,
        `Found ${gashViolations.length}/1250 Boss Hall wall gashes (first 10): ${gashViolations.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });

    it('keeps legacy useFloorProfile: false 100% untouched and deterministic', () => {
      for (const floorIndex of [1, 2, 3, 5] as const) {
        for (const seed of [1, 68, 295, 458]) {
          const a = generateDungeonFloor(createCursorRng(seed), {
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
          });
          const b = generateDungeonFloor(createCursorRng(seed), {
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
          });
          expect(a).toEqual(b);
          expect(validateDungeonFloor(a).errors).toEqual([]);
        }
      }
    });
  });
});
