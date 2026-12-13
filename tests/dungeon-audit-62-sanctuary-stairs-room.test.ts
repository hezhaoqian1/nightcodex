import { describe, expect, it } from 'vitest';
import {
  computeVisible,
  generateDungeonFloor,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
  type Point,
  type Room,
  type SanctuaryNode,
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

function createTestRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function pointInRoom(p: Point, r: Room): boolean {
  return p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
}

function findFreeTileInRoom(floor: DungeonFloor, room: Room): Point {
  const occupied = new Set<string>();
  const mark = (p: Point): void => {
    occupied.add(`${p.x},${p.y}`);
  };

  mark(floor.playerPos);
  mark(floor.stairsPos);
  for (const s of floor.shrines) mark(s.pos);
  for (const e of floor.encounters) mark(e.pos);
  for (const s of floor.sanctuaries ?? []) mark(s.pos);
  for (const v of floor.vaults ?? []) mark(v.pos);
  for (const a of floor.altars ?? []) mark(a.pos);
  for (const t of floor.eliteTrials ?? []) mark(t.pos);
  for (const tr of floor.traps ?? []) mark(tr.pos);
  for (const sr of floor.secretRooms ?? []) {
    mark(sr.crackedWallPos);
    mark(sr.pos);
    for (const ct of sr.chamberTiles) mark(ct);
  }

  for (let y = room.y; y < room.y + room.height; y++) {
    for (let x = room.x; x < room.x + room.width; x++) {
      const tile = floor.tiles[y * floor.width + x];
      if (tile !== 'floor') continue;
      if (occupied.has(`${x},${y}`)) continue;
      return { x, y };
    }
  }
  throw new Error(
    `No free floor tile found in room #${room.id} (${room.kind}) on floor ${floor.floorIndex}`,
  );
}

function getRequiredRoom(floor: DungeonFloor, kind: Room['kind']): Room {
  const room = floor.rooms.find((r) => r.kind === kind);
  if (room === undefined) {
    throw new Error(`Expected room with kind "${kind}" on floor ${floor.floorIndex}`);
  }
  return room;
}

function getRequiredSanctuary(floor: DungeonFloor): SanctuaryNode {
  const sanctuary = floor.sanctuaries?.[0];
  if (sanctuary === undefined) {
    throw new Error(`Expected at least 1 sanctuary on floor ${floor.floorIndex}`);
  }
  return sanctuary;
}

function buildOneRoomFloor(sanctuaryPos: Point): DungeonFloor {
  const rows = [
    '#######',
    '#.....#',
    '#.....#',
    '#.....#',
    '#....>#',
    '#######',
  ] as const;
  const height = rows.length;
  const width = rows[0].length;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') tiles.push('wall');
      else if (ch === '>') tiles.push('stairs_down');
      else tiles.push('floor');
    }
  }
  const playerPos: Point = { x: 2, y: 2 };
  const stairsPos: Point = { x: 5, y: 4 };
  const rooms: readonly Room[] = [
    { id: 0, x: 1, y: 1, width: 5, height: 4, center: { x: 3, y: 2 }, kind: 'spawn' },
  ];
  const visionRadius = 6;
  const visible = computeVisible(width, height, tiles, playerPos, visionRadius);
  return {
    width,
    height,
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    encounters: [],
    shrines: [],
    sanctuaries: [{ id: 'sanc_one_room', pos: sanctuaryPos, used: false }],
    visionRadius,
    visible,
    explored: visible.slice(),
  };
}

function buildMinimalTwoRoomFloor(sanctuary: SanctuaryNode): DungeonFloor {
  const rows = [
    '###########',
    '#...#.....#',
    '#...,.....#',
    '#...#....>#',
    '###########',
  ] as const;
  const height = rows.length;
  const width = rows[0].length;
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
  const playerPos: Point = { x: 2, y: 2 };
  const stairsPos: Point = { x: 9, y: 3 };
  const rooms: readonly Room[] = [
    { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
    { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'stairs' },
  ];
  const visionRadius = 6;
  const visible = computeVisible(width, height, tiles, playerPos, visionRadius);
  return {
    width,
    height,
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    encounters: [],
    shrines: [],
    sanctuaries: [sanctuary],
    visionRadius,
    visible,
    explored: visible.slice(),
  };
}

describe('[WORLD-AUD-6.2][P2] Reject Rest Sanctuaries placed inside stairs / Boss Hall rooms', () => {
  it('rejects a Rest Sanctuary moved into the 3F or 5F Boss Hall (stairs room) for both used: false and used: true, even with allowSanctuaryInSpawn: true', () => {
    for (const floorIndex of [3, 5] as const) {
      const base = generateDungeonFloor(createTestRng(20266200 + floorIndex * 101), {
        width: 44,
        height: 28,
        floorIndex,
        useFloorProfile: true,
        ...ALL_SIX_FLAGS,
      });

      const baseRes = validateDungeonFloor(base, { requireBossHall: true });
      expect(baseRes.ok, `baseline ${floorIndex}F should be valid: ${baseRes.errors.join(' | ')}`).toBe(
        true,
      );

      const stairsRoom = getRequiredRoom(base, 'stairs');
      const sanctuary = getRequiredSanctuary(base);
      const bossHallTile = findFreeTileInRoom(base, stairsRoom);

      for (const used of [false, true] as const) {
        const mutated: DungeonFloor = {
          ...base,
          sanctuaries: [{ ...sanctuary, pos: bossHallTile, used }],
        };
        const expectedError = `Sanctuary "${sanctuary.id}" at (${bossHallTile.x}, ${bossHallTile.y}) cannot be placed inside the stairs room`;

        const strictRes = validateDungeonFloor(mutated, { requireBossHall: true });
        expect(strictRes.ok).toBe(false);
        expect(strictRes.errors).toContain(expectedError);

        const allowSpawnRes = validateDungeonFloor(mutated, {
          requireBossHall: true,
          allowSanctuaryInSpawn: true,
        });
        expect(allowSpawnRes.ok).toBe(false);
        expect(allowSpawnRes.errors).toContain(expectedError);

        const midRunRes = validateDungeonFloor(mutated, {
          requireBossHall: true,
          allowSanctuaryInSpawn: true,
          allowPlayerOutsideSpawn: true,
        });
        expect(midRunRes.ok).toBe(false);
        expect(midRunRes.errors).toContain(expectedError);
      }
    }
  });

  it('rejects a Rest Sanctuary placed inside stairsRoom on non-boss 1F, 2F, and 4F multi-room floors (profiled and legacy)', () => {
    for (const useFloorProfile of [true, false] as const) {
      for (const floorIndex of [1, 2, 4] as const) {
        const base = generateDungeonFloor(
          createTestRng(20266250 + floorIndex * 37 + (useFloorProfile ? 0 : 1000)),
          {
            width: 44,
            height: 28,
            floorIndex,
            useFloorProfile,
            ...ALL_SIX_FLAGS,
          },
        );
        expect(validateDungeonFloor(base).ok).toBe(true);

        const stairsRoom = getRequiredRoom(base, 'stairs');
        const stairsTile = findFreeTileInRoom(base, stairsRoom);
        const baseSanctuary: SanctuaryNode =
          base.sanctuaries?.[0] ?? {
            id: `sanctuary_f${floorIndex}_injected`,
            pos: stairsTile,
            used: false,
          };

        for (const used of [false, true] as const) {
          const mutated: DungeonFloor = {
            ...base,
            sanctuaries: [{ ...baseSanctuary, pos: stairsTile, used }],
          };
          const expectedError = `Sanctuary "${baseSanctuary.id}" at (${stairsTile.x}, ${stairsTile.y}) cannot be placed inside the stairs room`;

          const res = validateDungeonFloor(mutated);
          expect(res.ok).toBe(false);
          expect(res.errors).toContain(expectedError);

          const resWithAllowSpawn = validateDungeonFloor(mutated, {
            allowSanctuaryInSpawn: true,
          });
          expect(resWithAllowSpawn.ok).toBe(false);
          expect(resWithAllowSpawn.errors).toContain(expectedError);
        }
      }
    }
  });

  it('allows a Rest Sanctuary on a 1-room floor, in a normal side room, or in spawnRoom when allowSanctuaryInSpawn is true', () => {
    // 1. 1-room floor (rooms.length === 1)
    const oneRoomFloor = buildOneRoomFloor({ x: 3, y: 2 });
    const oneRoomRes = validateDungeonFloor(oneRoomFloor);
    expect(oneRoomRes.ok, `1-room floor errors: ${oneRoomRes.errors.join(' | ')}`).toBe(true);
    expect(oneRoomRes.errors).toEqual([]);

    // 2. Normal/side room on a real multi-room floor
    const normalBase = generateDungeonFloor(createTestRng(20266299), {
      width: 44,
      height: 28,
      floorIndex: 3,
      useFloorProfile: true,
      ...ALL_SIX_FLAGS,
    });
    const normalRes = validateDungeonFloor(normalBase, { requireBossHall: true });
    expect(normalRes.ok).toBe(true);
    const stairsRoom = getRequiredRoom(normalBase, 'stairs');
    const sanctuary = getRequiredSanctuary(normalBase);
    expect(pointInRoom(sanctuary.pos, stairsRoom)).toBe(false);

    // 3. Spawn room remains controlled solely by allowSanctuaryInSpawn
    const spawnRoom = getRequiredRoom(normalBase, 'spawn');
    const spawnTile = findFreeTileInRoom(normalBase, spawnRoom);
    const inSpawnFloor: DungeonFloor = {
      ...normalBase,
      sanctuaries: [{ ...sanctuary, pos: spawnTile }],
    };
    const defaultSpawnRes = validateDungeonFloor(inSpawnFloor, { requireBossHall: true });
    expect(defaultSpawnRes.ok).toBe(false);
    expect(
      defaultSpawnRes.errors.some((e) => e.includes('cannot be placed inside the spawn room')),
    ).toBe(true);
    expect(
      defaultSpawnRes.errors.some((e) => e.includes('cannot be placed inside the stairs room')),
    ).toBe(false);

    const optInSpawnRes = validateDungeonFloor(inSpawnFloor, {
      requireBossHall: true,
      allowSanctuaryInSpawn: true,
    });
    expect(optInSpawnRes.ok, `allowSanctuaryInSpawn errors: ${optInSpawnRes.errors.join(' | ')}`).toBe(
      true,
    );
  });

  it('rejects stairs-room sanctuary even with malformed empty id, duplicate stairs rooms, or hostile TOCTOU getters', () => {
    // 1. Empty id falls back cleanly to #0 label
    const emptyIdFloor = buildMinimalTwoRoomFloor({
      id: '   ',
      pos: { x: 6, y: 2 },
      used: false,
    });
    const emptyIdRes = validateDungeonFloor(emptyIdFloor);
    expect(emptyIdRes.ok).toBe(false);
    expect(emptyIdRes.errors).toContain(
      'Sanctuary #0 at (6, 2) cannot be placed inside the stairs room',
    );

    // 2. Malformed floor with 2 stairs rooms still catches sanctuary inside either stairs room
    const baseTwoRoom = buildMinimalTwoRoomFloor({
      id: 'sanc_dup_stairs',
      pos: { x: 6, y: 2 },
      used: false,
    });
    const extraStairsRoom: Room = {
      id: 2,
      x: 5,
      y: 1,
      width: 5,
      height: 3,
      center: { x: 7, y: 2 },
      kind: 'stairs',
    };
    const dupStairsRes = validateDungeonFloor({
      ...baseTwoRoom,
      rooms: [...baseTwoRoom.rooms, extraStairsRoom],
    });
    expect(dupStairsRes.ok).toBe(false);
    const stairsRoomErrors = dupStairsRes.errors.filter(
      (e) =>
        e === 'Sanctuary "sanc_dup_stairs" at (6, 2) cannot be placed inside the stairs room',
    );
    expect(stairsRoomErrors.length).toBe(1);

    // 3. Single-snapshot TOCTOU immunity on floor.rooms and sanctuary.pos
    let roomsReads = 0;
    let posReads = 0;
    const toctouSanctuary: SanctuaryNode = {
      id: 'sanc_toctou',
      pos: { x: 6, y: 2 },
      used: false,
    };
    Object.defineProperty(toctouSanctuary, 'pos', {
      enumerable: true,
      configurable: true,
      get() {
        posReads++;
        return posReads === 1 ? { x: 6, y: 2 } : { x: 4, y: 2 };
      },
    });
    const toctouFloor: DungeonFloor = {
      ...baseTwoRoom,
      sanctuaries: [toctouSanctuary],
    };
    Object.defineProperty(toctouFloor, 'rooms', {
      enumerable: true,
      configurable: true,
      get() {
        roomsReads++;
        if (roomsReads === 1) {
          return baseTwoRoom.rooms;
        }
        return [
          baseTwoRoom.rooms[0],
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'normal' },
        ];
      },
    });
    const singleSnapshotRes = validateDungeonFloor(toctouFloor);
    expect(roomsReads).toBe(1);
    expect(posReads).toBe(1);
    expect(singleSnapshotRes.ok).toBe(false);
    expect(singleSnapshotRes.errors).toContain(
      'Sanctuary "sanc_toctou" at (6, 2) cannot be placed inside the stairs room',
    );
  });

  it('has 0 false positives across a 1,000-floor sweep (44x28, 24x18, 18x14; F1..F5; profiled & legacy; all-6-features) plus pathological constant RNGs', () => {
    const configs: ReadonlyArray<{
      readonly label: string;
      readonly width: number;
      readonly height: number;
      readonly useFloorProfile: boolean;
      readonly requireBossHall: boolean;
      readonly count: number;
      readonly seedBase: number;
    }> = [
      {
        label: '44x28 profiled',
        width: 44,
        height: 28,
        useFloorProfile: true,
        requireBossHall: true,
        count: 250,
        seedBase: 100003,
      },
      {
        label: '44x28 legacy',
        width: 44,
        height: 28,
        useFloorProfile: false,
        requireBossHall: false,
        count: 250,
        seedBase: 200003,
      },
      {
        label: '24x18 profiled',
        width: 24,
        height: 18,
        useFloorProfile: true,
        requireBossHall: false,
        count: 125,
        seedBase: 300007,
      },
      {
        label: '24x18 legacy',
        width: 24,
        height: 18,
        useFloorProfile: false,
        requireBossHall: false,
        count: 125,
        seedBase: 400009,
      },
      {
        label: '18x14 profiled',
        width: 18,
        height: 14,
        useFloorProfile: true,
        requireBossHall: false,
        count: 125,
        seedBase: 500009,
      },
      {
        label: '18x14 legacy',
        width: 18,
        height: 14,
        useFloorProfile: false,
        requireBossHall: false,
        count: 125,
        seedBase: 600011,
      },
    ];

    let totalChecked = 0;
    let totalSanctuariesChecked = 0;
    const failures: string[] = [];

    for (const cfg of configs) {
      for (let i = 0; i < cfg.count; i++) {
        const floorIndex = (i % 5) + 1;
        const seed = cfg.seedBase + i * 7919;
        const floor = generateDungeonFloor(createTestRng(seed), {
          width: cfg.width,
          height: cfg.height,
          floorIndex,
          useFloorProfile: cfg.useFloorProfile,
          ...ALL_SIX_FLAGS,
        });
        totalChecked++;

        const res = validateDungeonFloor(floor, {
          requireBossHall: cfg.requireBossHall,
        });
        if (!res.ok) {
          failures.push(
            `${cfg.label} F${floorIndex} seed=${seed}: ${res.errors.join(' | ')}`,
          );
        }

        const stairsRooms = floor.rooms.filter((r) => r.kind === 'stairs');
        for (const s of floor.sanctuaries ?? []) {
          totalSanctuariesChecked++;
          if (stairsRooms.some((sr) => pointInRoom(s.pos, sr))) {
            failures.push(
              `${cfg.label} F${floorIndex} seed=${seed}: sanctuary "${s.id}" placed in stairs room`,
            );
          }
        }
      }
    }

    // Pathological constant-RNG compact 18x14 floors (F1..F5, profiled & legacy)
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };
    for (const [rngLabel, rng] of [
      ['zeroRng', zeroRng],
      ['maxRng', maxRng],
    ] as const) {
      for (const useFloorProfile of [false, true] as const) {
        for (const floorIndex of [1, 2, 3, 4, 5] as const) {
          const floor = generateDungeonFloor(rng, {
            width: 18,
            height: 14,
            floorIndex,
            useFloorProfile,
            ...ALL_SIX_FLAGS,
          });
          const res = validateDungeonFloor(floor);
          if (!res.ok) {
            failures.push(
              `18x14 ${rngLabel} profile=${String(useFloorProfile)} F${floorIndex}: ${res.errors.join(' | ')}`,
            );
          }
        }
      }
    }

    expect(totalChecked).toBe(1000);
    expect(totalSanctuariesChecked).toBe(800);
    expect(failures).toEqual([]);
  });
});
