import { describe, expect, it, vi } from 'vitest';
import {
  advanceEncounters,
  advanceSteleBraziers,
  alertEncountersNear,
  applySteleBrazierVisibility,
  createSteleBraziers,
  findPath,
  generateDungeonFloor,
  igniteSteleBrazier,
  revealSecretRoom,
  STELE_BRAZIER_ALERT_RADIUS,
  STELE_BRAZIER_DURATION_TURNS,
  STELE_BRAZIER_LIGHT_RADIUS,
  STELE_BRAZIER_MAX_COUNT,
  updateFloorVisibility,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
  type EncounterNode,
  type Point,
  type Room,
  type SecretRoomNode,
  type SteleBrazierNode,
  type TileKind,
} from '../src/sim/dungeon';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

function createTestRng(seed: number): DungeonRng {
  let state = seed >>> 0 || 1;
  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    nextFloat: () => nextUint32() / 0x100000000,
    nextInt: (min: number, maxInclusive: number) => {
      if (maxInclusive <= min) return min;
      return min + (nextUint32() % (maxInclusive - min + 1));
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
        deepFreeze(child);
      }
    }
  }
  return value;
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function isDoorwayTileInRoom(
  floor: DungeonFloor,
  room: Room,
  x: number,
  y: number,
): boolean {
  const minX = room.x;
  const maxX = room.x + room.width - 1;
  const minY = room.y;
  const maxY = room.y + room.height - 1;
  const dirs: readonly (readonly [number, number])[] = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ];
  for (const [dx, dy] of dirs) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || nx >= floor.width || ny < 0 || ny >= floor.height) {
      continue;
    }
    const tile = floor.tiles[ny * floor.width + nx];
    if (tile === 'corridor') {
      return true;
    }
    const outsideRoom = nx < minX || nx > maxX || ny < minY || ny > maxY;
    if (outsideRoom && tile !== undefined && tile !== 'wall') {
      return true;
    }
  }
  return false;
}

function collectForbiddenOverlapIndices(floor: DungeonFloor): Set<number> {
  const w = floor.width;
  const set = new Set<number>();
  const add = (p: Point | undefined): void => {
    if (p !== undefined) {
      set.add(p.y * w + p.x);
    }
  };
  add(floor.playerPos);
  add(floor.stairsPos);
  for (const s of floor.shrines) add(s.pos);
  for (const s of floor.sanctuaries ?? []) add(s.pos);
  for (const v of floor.vaults ?? []) add(v.pos);
  for (const a of floor.altars ?? []) add(a.pos);
  for (const t of floor.eliteTrials ?? []) add(t.pos);
  for (const t of floor.traps ?? []) add(t.pos);
  for (const sr of floor.secretRooms ?? []) {
    add(sr.pos);
    add(sr.crackedWallPos);
    for (const ct of sr.chamberTiles) add(ct);
  }
  for (const e of floor.encounters) {
    if (!e.resolved) {
      add(e.pos);
    }
  }
  return set;
}

function buildCustom2FFloor(options: {
  readonly width: number;
  readonly height: number;
  readonly floorIndex?: number;
  readonly visionRadius?: number;
  readonly carve?: (setTile: (x: number, y: number, kind: TileKind) => void) => void;
  readonly rooms: readonly Room[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly encounters?: readonly EncounterNode[];
  readonly traps?: DungeonFloor['traps'];
  readonly shrines?: DungeonFloor['shrines'];
  readonly sanctuaries?: DungeonFloor['sanctuaries'];
  readonly secretRooms?: readonly SecretRoomNode[];
}): DungeonFloor {
  const { width, height } = options;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const setTile = (x: number, y: number, kind: TileKind): void => {
    if (x >= 0 && x < width && y >= 0 && y < height) {
      tiles[y * width + x] = kind;
    }
  };
  for (const room of options.rooms) {
    for (let y = room.y; y < room.y + room.height; y++) {
      for (let x = room.x; x < room.x + room.width; x++) {
        setTile(x, y, 'floor');
      }
    }
  }
  if (options.carve !== undefined) {
    options.carve(setTile);
  }
  setTile(options.stairsPos.x, options.stairsPos.y, 'stairs_down');

  const base: DungeonFloor = {
    width,
    height,
    floorIndex: options.floorIndex ?? 2,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: options.rooms,
    playerPos: options.playerPos,
    stairsPos: options.stairsPos,
    encounters: options.encounters ?? [],
    shrines: options.shrines ?? [],
    ...(options.sanctuaries !== undefined ? { sanctuaries: options.sanctuaries } : {}),
    ...(options.traps !== undefined ? { traps: options.traps } : {}),
    ...(options.secretRooms !== undefined ? { secretRooms: options.secretRooms } : {}),
    visionRadius: options.visionRadius ?? 5,
    visible: new Array<boolean>(width * height).fill(false),
    explored: new Array<boolean>(width * height).fill(false),
  };
  return updateFloorVisibility(base);
}

describe('2F Stele Mist-Brazier (残碑引雾灯) — Constants & Floor Gating', () => {
  it('exports canonical constants matching 2F tactical risk-reward tuning', () => {
    expect(STELE_BRAZIER_LIGHT_RADIUS).toBe(6);
    expect(STELE_BRAZIER_DURATION_TURNS).toBe(6);
    expect(STELE_BRAZIER_ALERT_RADIUS).toBe(7);
    expect(STELE_BRAZIER_MAX_COUNT).toBe(3);
  });

  it('places 0 braziers on 1F, 3F, 4F, and 5F across generated floors', () => {
    for (const floorIndex of [1, 3, 4, 5] as const) {
      for (let seed = 101; seed <= 110; seed++) {
        const floor = generateDungeonFloor(createTestRng(seed), {
          width: 44,
          height: 28,
          floorIndex,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        });
        expect(
          createSteleBraziers(floor),
          `floorIndex=${floorIndex} seed=${seed} must have 0 braziers`,
        ).toEqual([]);
      }
    }
  });
});

describe('2F Stele Mist-Brazier — 300-Floor Procedural Placement Sweep', () => {
  it('satisfies count, separation, zero-overlap, non-doorway, reachability, and determinism invariants across 200 standard 44x28 + 100 compact 2F floors', () => {
    let stdTwoToThree = 0;
    let stdTotal = 0;
    let compactOneToThree = 0;
    let compactTotal = 0;

    const configs: readonly {
      readonly label: string;
      readonly width: number;
      readonly height: number;
      readonly seedCount: number;
      readonly seedBase: number;
      readonly isCompact: boolean;
    }[] = [
      { label: '44x28', width: 44, height: 28, seedCount: 200, seedBase: 1000, isCompact: false },
      { label: '28x20', width: 28, height: 20, seedCount: 50, seedBase: 5000, isCompact: true },
      { label: '24x18', width: 24, height: 18, seedCount: 50, seedBase: 7000, isCompact: true },
    ];

    for (const cfg of configs) {
      for (let i = 0; i < cfg.seedCount; i++) {
        const seed = cfg.seedBase + i * 37 + 13;
        const floor = deepFreeze(
          generateDungeonFloor(createTestRng(seed), {
            width: cfg.width,
            height: cfg.height,
            floorIndex: 2,
            useFloorProfile: true,
            ...ALL_SIX_FLAGS,
          }),
        );

        const braziers = createSteleBraziers(floor);
        // 100% deterministic on repeat & room-order permutation
        const repeat = createSteleBraziers(floor);
        expect(repeat).toEqual(braziers);

        const reversedFloor = deepFreeze({
          ...floor,
          rooms: [...floor.rooms].reverse(),
        });
        expect(createSteleBraziers(reversedFloor)).toEqual(braziers);

        expect(braziers.length).toBeLessThanOrEqual(STELE_BRAZIER_MAX_COUNT);
        if (cfg.isCompact) {
          compactTotal++;
          if (braziers.length >= 1 && braziers.length <= 3) {
            compactOneToThree++;
          }
        } else {
          stdTotal++;
          if (braziers.length >= 2 && braziers.length <= 3) {
            stdTwoToThree++;
          }
        }

        const forbidden = collectForbiddenOverlapIndices(floor);
        const usedRoomIds = new Set<number>();
        const usedTileIndices = new Set<number>();
        const roomById = new Map<number, Room>();
        for (const r of floor.rooms) {
          roomById.set(r.id, r);
        }

        for (let bIdx = 0; bIdx < braziers.length; bIdx++) {
          const b = braziers[bIdx];
          expect(b).toBeDefined();
          if (b === undefined) continue;

          expect(b.id).toBe(`stele_brazier_f2_${bIdx}`);
          expect(b.state).toBe('unlit');
          expect(b.turnsRemaining).toBe(0);
          expect(b.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
          expect(b.alertRadius).toBe(STELE_BRAZIER_ALERT_RADIUS);

          // Distinct rooms, non-spawn, non-stairs
          expect(usedRoomIds.has(b.roomId)).toBe(false);
          usedRoomIds.add(b.roomId);

          const room = roomById.get(b.roomId);
          expect(room, `${cfg.label} seed=${seed}: brazier roomId exists`).toBeDefined();
          if (room === undefined) continue;
          expect(room.kind).not.toBe('spawn');
          expect(room.kind).not.toBe('stairs');
          expect(b.pos.x).toBeGreaterThanOrEqual(room.x);
          expect(b.pos.x).toBeLessThan(room.x + room.width);
          expect(b.pos.y).toBeGreaterThanOrEqual(room.y);
          expect(b.pos.y).toBeLessThan(room.y + room.height);

          // Walkable 'floor', distinct tile, zero overlap with any POI/entity/secret/trap
          const tileIdx = b.pos.y * floor.width + b.pos.x;
          expect(usedTileIndices.has(tileIdx)).toBe(false);
          usedTileIndices.add(tileIdx);
          expect(floor.tiles[tileIdx]).toBe('floor');
          expect(
            forbidden.has(tileIdx),
            `${cfg.label} seed=${seed} ${b.id} must not overlap player/stairs/POI/trap/secret/encounter`,
          ).toBe(false);

          // 100% reachable from playerPos
          const path = findPath(floor, floor.playerPos, b.pos);
          expect(
            path,
            `${cfg.label} seed=${seed} ${b.id} must be reachable from playerPos`,
          ).not.toBeNull();

          // 0 doorway placements whenever an unoccupied reachable interior floor tile exists in the room
          let hasUnoccupiedInterior = false;
          for (let ry: number = room.y + 1; ry < room.y + room.height - 1; ry++) {
            for (let rx: number = room.x + 1; rx < room.x + room.width - 1; rx++) {
              const rIdx = ry * floor.width + rx;
              if (
                floor.tiles[rIdx] === 'floor' &&
                !forbidden.has(rIdx) &&
                !isDoorwayTileInRoom(floor, room, rx, ry) &&
                findPath(floor, floor.playerPos, { x: rx, y: ry }) !== null
              ) {
                hasUnoccupiedInterior = true;
                break;
              }
            }
            if (hasUnoccupiedInterior) break;
          }
          if (hasUnoccupiedInterior) {
            expect(
              isDoorwayTileInRoom(floor, room, b.pos.x, b.pos.y),
              `${cfg.label} seed=${seed} ${b.id} must not be placed on a doorway when an interior tile exists`,
            ).toBe(false);
          }

          // Keeps manhattan >= 2 from unresolved encounters whenever a non-doorway safe tile exists
          let hasSafeNonDoorway = false;
          for (let ry: number = room.y; ry < room.y + room.height; ry++) {
            for (let rx: number = room.x; rx < room.x + room.width; rx++) {
              const rIdx = ry * floor.width + rx;
              if (
                floor.tiles[rIdx] !== 'floor' ||
                forbidden.has(rIdx) ||
                isDoorwayTileInRoom(floor, room, rx, ry)
              ) {
                continue;
              }
              const minEncDist = floor.encounters.reduce((acc, e) => {
                if (e.resolved) return acc;
                return Math.min(acc, Math.abs(e.pos.x - rx) + Math.abs(e.pos.y - ry));
              }, Number.POSITIVE_INFINITY);
              if (minEncDist >= 2 && findPath(floor, floor.playerPos, { x: rx, y: ry }) !== null) {
                hasSafeNonDoorway = true;
                break;
              }
            }
            if (hasSafeNonDoorway) break;
          }
          if (hasSafeNonDoorway) {
            for (const enc of floor.encounters) {
              if (!enc.resolved) {
                expect(
                  manhattan(b.pos, enc.pos),
                  `${cfg.label} seed=${seed} ${b.id} should stay manhattan >= 2 from unresolved encounter ${enc.id}`,
                ).toBeGreaterThanOrEqual(2);
              }
            }
          }
        }

        // Nit #4: whenever 3 braziers are placed, every pair must have manhattan >= 7
        if (braziers.length === STELE_BRAZIER_MAX_COUNT) {
          for (let i = 0; i < braziers.length - 1; i++) {
            const a = braziers[i];
            if (a === undefined) continue;
            for (let j = i + 1; j < braziers.length; j++) {
              const b = braziers[j];
              if (b === undefined) continue;
              expect(
                manhattan(a.pos, b.pos),
                `${cfg.label} seed=${seed}: pairwise separation between ${a.id} and ${b.id} must be >= 7 when 3 braziers are placed`,
              ).toBeGreaterThanOrEqual(7);
            }
          }
        }
      }
    }

    expect(stdTotal).toBe(200);
    expect(stdTwoToThree / stdTotal).toBeGreaterThanOrEqual(0.95);
    expect(compactTotal).toBe(100);
    expect(compactOneToThree / compactTotal).toBeGreaterThanOrEqual(0.95);
  });

  it('selects spatially separated rooms away from spawn and degrades gracefully on 0/1/2 eligible rooms', () => {
    // 0 eligible rooms (only spawn + stairs)
    const zeroRoomFloor = buildCustom2FFloor({
      width: 24,
      height: 12,
      rooms: [
        { id: 0, x: 1, y: 2, width: 5, height: 5, center: { x: 3, y: 4 }, kind: 'spawn' },
        { id: 1, x: 16, y: 2, width: 5, height: 5, center: { x: 18, y: 4 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        for (let x = 6; x <= 15; x++) setTile(x, 4, 'corridor');
      },
      playerPos: { x: 3, y: 4 },
      stairsPos: { x: 18, y: 4 },
    });
    expect(createSteleBraziers(zeroRoomFloor)).toEqual([]);

    // 1 eligible room -> exactly 1 brazier
    const oneRoomFloor = buildCustom2FFloor({
      width: 26,
      height: 12,
      rooms: [
        { id: 0, x: 1, y: 2, width: 5, height: 5, center: { x: 3, y: 4 }, kind: 'spawn' },
        { id: 1, x: 10, y: 2, width: 5, height: 5, center: { x: 12, y: 4 }, kind: 'normal' },
        { id: 2, x: 19, y: 2, width: 5, height: 5, center: { x: 21, y: 4 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        for (let x = 6; x <= 9; x++) setTile(x, 4, 'corridor');
        for (let x = 15; x <= 18; x++) setTile(x, 4, 'corridor');
      },
      playerPos: { x: 3, y: 4 },
      stairsPos: { x: 21, y: 4 },
    });
    const oneBraziers = createSteleBraziers(oneRoomFloor);
    expect(oneBraziers).toHaveLength(1);
    expect(oneBraziers[0]?.roomId).toBe(1);

    // 4 eligible non-special rooms: 1 right next to spawn + 3 well-separated rooms across the map -> picks the 3 separated rooms away from spawn
    const fourRoomFloor = buildCustom2FFloor({
      width: 44,
      height: 26,
      rooms: [
        { id: 0, x: 1, y: 1, width: 5, height: 5, center: { x: 3, y: 3 }, kind: 'spawn' },
        { id: 1, x: 7, y: 1, width: 5, height: 5, center: { x: 9, y: 3 }, kind: 'normal' },
        { id: 2, x: 36, y: 1, width: 5, height: 5, center: { x: 38, y: 3 }, kind: 'normal' },
        { id: 3, x: 1, y: 19, width: 5, height: 5, center: { x: 3, y: 21 }, kind: 'shrine' },
        { id: 4, x: 36, y: 19, width: 5, height: 5, center: { x: 38, y: 21 }, kind: 'normal' },
        { id: 5, x: 18, y: 10, width: 5, height: 5, center: { x: 20, y: 12 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        for (let x = 3; x <= 38; x++) setTile(x, 3, 'corridor');
        for (let x = 3; x <= 38; x++) setTile(x, 21, 'corridor');
        for (let y = 3; y <= 21; y++) setTile(20, y, 'corridor');
        for (let y = 3; y <= 21; y++) setTile(3, y, 'corridor');
        for (let y = 3; y <= 21; y++) setTile(38, y, 'corridor');
      },
      playerPos: { x: 3, y: 3 },
      stairsPos: { x: 20, y: 12 },
    });
    const threeBraziers = createSteleBraziers(fourRoomFloor);
    expect(threeBraziers).toHaveLength(3);
    const chosenRoomIds = new Set(threeBraziers.map((b) => b.roomId));
    expect(chosenRoomIds).toEqual(new Set([2, 3, 4]));
  });

  it('[3bf588ba #2.1] prioritizes normal/shrine rooms with alertable encounters over empty remote Sanctuary/Altar/Vault/Elite rooms', () => {
    // 5 eligible well-separated rooms (all pairwise >= 7):
    // - Rooms 1, 2 (normal), 3 (shrine) closer to spawn, each with an unresolved idle non-boss encounter at manhattan 3
    // - Room 4 (Sanctuary chamber: kind 'normal' containing a SanctuaryNode) and Room 5 (altar) far from spawn with 0 encounters
    const riskRewardFloor = buildCustom2FFloor({
      width: 44,
      height: 28,
      rooms: [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 7, y: 1, width: 7, height: 5, center: { x: 10, y: 3 }, kind: 'normal' },
        { id: 2, x: 1, y: 9, width: 7, height: 5, center: { x: 4, y: 11 }, kind: 'normal' },
        { id: 3, x: 16, y: 9, width: 7, height: 5, center: { x: 19, y: 11 }, kind: 'shrine' },
        { id: 4, x: 35, y: 1, width: 7, height: 5, center: { x: 38, y: 3 }, kind: 'normal' },
        { id: 5, x: 35, y: 21, width: 7, height: 5, center: { x: 38, y: 23 }, kind: 'altar' },
        { id: 6, x: 18, y: 21, width: 5, height: 5, center: { x: 20, y: 23 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        for (let x = 4; x <= 35; x++) setTile(x, 3, 'corridor');
        for (let y = 4; y <= 9; y++) setTile(2, y, 'corridor');
        for (let x = 8; x <= 16; x++) setTile(x, 11, 'corridor');
        for (let y = 14; y <= 23; y++) setTile(19, y, 'corridor');
        for (let x = 23; x <= 35; x++) setTile(x, 23, 'corridor');
        for (let y = 6; y <= 21; y++) setTile(38, y, 'corridor');
      },
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 20, y: 23 },
      sanctuaries: [{ id: 'sanc_r4', pos: { x: 38, y: 3 }, used: false }],
      encounters: [
        {
          id: 'enc_r1',
          speciesId: 'wild_seal_01',
          pos: { x: 13, y: 3 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
        {
          id: 'enc_r2',
          speciesId: 'wild_seal_01',
          pos: { x: 7, y: 11 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
        {
          id: 'enc_r3',
          speciesId: 'wild_echo_01',
          pos: { x: 22, y: 11 },
          tier: 'elite',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
      ],
    });

    const chosen = createSteleBraziers(riskRewardFloor);
    expect(chosen).toHaveLength(3);
    expect(new Set(chosen.map((b) => b.roomId))).toEqual(new Set([1, 2, 3]));

    // Even with 0 encounters across all rooms (equal freebieCount), normal/shrine rooms beat remote special rooms (sanctuary/vault/elite)
    const noEncFloor = buildCustom2FFloor({
      width: 44,
      height: 28,
      rooms: [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 7, y: 1, width: 5, height: 5, center: { x: 9, y: 3 }, kind: 'normal' },
        { id: 2, x: 1, y: 10, width: 5, height: 5, center: { x: 3, y: 12 }, kind: 'normal' },
        { id: 3, x: 15, y: 10, width: 5, height: 5, center: { x: 17, y: 12 }, kind: 'shrine' },
        { id: 4, x: 36, y: 1, width: 5, height: 5, center: { x: 38, y: 3 }, kind: 'vault' },
        { id: 5, x: 36, y: 21, width: 5, height: 5, center: { x: 38, y: 23 }, kind: 'elite' },
        { id: 6, x: 25, y: 10, width: 5, height: 5, center: { x: 27, y: 12 }, kind: 'normal' },
        { id: 7, x: 18, y: 21, width: 5, height: 5, center: { x: 20, y: 23 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        for (let x = 4; x <= 36; x++) setTile(x, 3, 'corridor');
        for (let y = 4; y <= 10; y++) setTile(2, y, 'corridor');
        for (let x = 6; x <= 25; x++) setTile(x, 12, 'corridor');
        for (let y = 15; y <= 23; y++) setTile(19, y, 'corridor');
        for (let x = 23; x <= 36; x++) setTile(x, 23, 'corridor');
        for (let y = 6; y <= 21; y++) setTile(38, y, 'corridor');
      },
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 20, y: 23 },
      sanctuaries: [{ id: 'sanc_r6', pos: { x: 27, y: 12 }, used: false }],
    });

    const avoidSpecial = createSteleBraziers(noEncFloor);
    expect(avoidSpecial).toHaveLength(3);
    expect(new Set(avoidSpecial.map((b) => b.roomId))).toEqual(new Set([1, 2, 3]));
  });

  it('[3bf588ba #2.2] avoids 3->2 subset collapse when a valid separated triple has lower minSpawnDist than an invalid closer-pair triple', () => {
    // Counterexample geometry:
    //   spawn=(2,2)
    //   R1=(7,2)  spawnDist=5
    //   R2=(2,8)  spawnDist=6
    //   R3=(7,7)  spawnDist=10
    //   R4=(17,2) spawnDist=15
    // Triple A {R2,R3,R4}: minSpawnDist=6, minPairDist=d(R2,R3)=6 -> minSpread=6 (FAILS >= 7)
    // Triple B {R1,R2,R4}: minSpawnDist=5, minPairDist=d(R1,R4)=10 -> minSpread=5 (PASSES >= 7!)
    // Must pick Triple B with 3 braziers instead of picking Triple A and collapsing to 2 braziers!
    const counterexampleFloor = buildCustom2FFloor({
      width: 21,
      height: 12,
      rooms: [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 6, y: 1, width: 3, height: 3, center: { x: 7, y: 2 }, kind: 'normal' },
        { id: 2, x: 1, y: 7, width: 3, height: 3, center: { x: 2, y: 8 }, kind: 'normal' },
        { id: 3, x: 6, y: 6, width: 3, height: 3, center: { x: 7, y: 7 }, kind: 'normal' },
        { id: 4, x: 16, y: 1, width: 3, height: 3, center: { x: 17, y: 2 }, kind: 'normal' },
        { id: 5, x: 16, y: 7, width: 3, height: 3, center: { x: 17, y: 8 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        for (let x = 4; x <= 5; x++) setTile(x, 2, 'corridor');
        for (let x = 9; x <= 15; x++) setTile(x, 2, 'corridor');
        for (let y = 4; y <= 6; y++) setTile(2, y, 'corridor');
        for (let y = 4; y <= 5; y++) setTile(7, y, 'corridor');
        for (let x = 4; x <= 5; x++) setTile(x, 8, 'corridor');
        for (let x = 9; x <= 15; x++) setTile(x, 8, 'corridor');
        for (let y = 4; y <= 6; y++) setTile(17, y, 'corridor');
      },
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 17, y: 8 },
    });

    const braziers = createSteleBraziers(counterexampleFloor);
    expect(braziers).toHaveLength(3);
    expect(new Set(braziers.map((b) => b.roomId))).toEqual(new Set([1, 2, 4]));
    for (let i = 0; i < braziers.length - 1; i++) {
      const a = braziers[i];
      if (a === undefined) continue;
      for (let j = i + 1; j < braziers.length; j++) {
        const b = braziers[j];
        if (b === undefined) continue;
        expect(manhattan(a.pos, b.pos)).toBeGreaterThanOrEqual(7);
      }
    }
  });

  it('[WORLD-AUD-4.11] avoids 0-risk freebie center tile in elongated 2F cloister rooms while never picking obstacle-blocked or doorway tiles', () => {
    const elongatedRoom: Room = {
      id: 1,
      x: 10,
      y: 10,
      width: 10,
      height: 4,
      center: { x: 15, y: 12 },
      kind: 'normal',
    };
    const baseRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 4, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' },
      elongatedRoom,
      { id: 2, x: 22, y: 10, width: 4, height: 4, center: { x: 23, y: 11 }, kind: 'stairs' },
    ];
    const carveCloister = (setTile: (x: number, y: number, kind: TileKind) => void): void => {
      // North corridor from spawn (2,2) into Room 1's north edge at (15, 10)
      for (let y = 5; y <= 9; y++) setTile(2, y, 'corridor');
      for (let x = 2; x <= 15; x++) setTile(x, 9, 'corridor');
      // West corridor extending from Room 1's west doorway (10, 11) to x = 3
      for (let x = 3; x <= 9; x++) setTile(x, 11, 'corridor');
      // East corridor from Room 1's east doorway (19, 11) to stairs room
      for (let x = 20; x <= 21; x++) setTile(x, 11, 'corridor');
    };

    // Case A1: Idle common encounter at (7, 11):
    //   manhattan(center (15,12), (7,11)) = 9 > 7 (0-risk freebie at center)
    //   manhattan(western interior (11..14, 11) or (11..13, 12), (7,11)) = 4..7 <= 7
    const encWest: EncounterNode = {
      id: 'enc_west_corridor',
      speciesId: 'wild_seal_01',
      pos: { x: 7, y: 11 },
      tier: 'common',
      aiState: 'idle',
      aggroRadius: 6,
      resolved: false,
    };
    const riskedFloor = deepFreeze(
      buildCustom2FFloor({
        width: 28,
        height: 18,
        rooms: baseRooms,
        carve: carveCloister,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 23, y: 11 },
        encounters: [encWest],
      }),
    );

    const braziers = createSteleBraziers(riskedFloor);
    expect(braziers).toHaveLength(1);
    const brazier = braziers[0];
    expect(brazier).toBeDefined();
    if (brazier === undefined) return;
    expect(brazier.roomId).toBe(1);
    // Must stay strict interior (tier 0), non-doorway, and manhattan >= 2 from encounter
    expect(brazier.pos.x).toBeGreaterThan(elongatedRoom.x);
    expect(brazier.pos.x).toBeLessThan(elongatedRoom.x + elongatedRoom.width - 1);
    expect(brazier.pos.y).toBeGreaterThan(elongatedRoom.y);
    expect(brazier.pos.y).toBeLessThan(elongatedRoom.y + elongatedRoom.height - 1);
    expect(isDoorwayTileInRoom(riskedFloor, elongatedRoom, brazier.pos.x, brazier.pos.y)).toBe(false);
    expect(manhattan(brazier.pos, encWest.pos)).toBeGreaterThanOrEqual(2);
    expect(manhattan(brazier.pos, encWest.pos)).toBeLessThanOrEqual(STELE_BRAZIER_ALERT_RADIUS);

    // Igniting MUST alert enc_west_corridor (zero freebie!)
    const ignited = igniteSteleBrazier(
      { ...riskedFloor, playerPos: brazier.pos },
      braziers,
      brazier.pos,
    );
    expect(ignited.ignitedId).toBe(brazier.id);
    expect(ignited.alertedIds).toEqual(['enc_west_corridor']);

    // Case A2: Active trap at (9, 11) blocks the only corridor to (7, 11).
    // Western interior tiles have manhattan <= 7 but are obstacle-blocked, so placement
    // must NOT shift off the canonical center tile (15, 12).
    const trapBlockedFloor = deepFreeze(
      buildCustom2FFloor({
        width: 28,
        height: 18,
        rooms: baseRooms,
        carve: carveCloister,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 23, y: 11 },
        encounters: [encWest],
        traps: [
          {
            id: 'trap_block_west',
            pos: { x: 9, y: 11 },
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      }),
    );
    const trapBlockedBraziers = createSteleBraziers(trapBlockedFloor);
    expect(trapBlockedBraziers).toHaveLength(1);
    expect(trapBlockedBraziers[0]?.pos).toEqual({ x: 15, y: 12 });
    expect(
      isDoorwayTileInRoom(
        trapBlockedFloor,
        elongatedRoom,
        trapBlockedBraziers[0]?.pos.x ?? -1,
        trapBlockedBraziers[0]?.pos.y ?? -1,
      ),
    ).toBe(false);

    // Case A3: Encounter at (3, 11) is ONLY within alertRadius=7 of west doorway (10, 11)
    // (manhattan=7); every safe non-doorway tile in Room 1 has manhattan >= 8.
    // Placement must NEVER degrade onto doorway (10, 11); it stays on center (15, 12).
    const doorwayOnlyFloor = deepFreeze(
      buildCustom2FFloor({
        width: 28,
        height: 18,
        rooms: baseRooms,
        carve: carveCloister,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 23, y: 11 },
        encounters: [
          {
            id: 'enc_doorway_only',
            speciesId: 'wild_seal_01',
            pos: { x: 3, y: 11 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
        ],
      }),
    );
    const doorwayOnlyBraziers = createSteleBraziers(doorwayOnlyFloor);
    expect(doorwayOnlyBraziers).toHaveLength(1);
    expect(doorwayOnlyBraziers[0]?.pos).toEqual({ x: 15, y: 12 });
    expect(
      isDoorwayTileInRoom(
        doorwayOnlyFloor,
        elongatedRoom,
        doorwayOnlyBraziers[0]?.pos.x ?? -1,
        doorwayOnlyBraziers[0]?.pos.y ?? -1,
      ),
    ).toBe(false);
  });

  it('[WORLD-AUD-4.11] prioritizes zero-freebie subset selection over meetsTripleSep instead of swapping in a 0-risk freebie room', () => {
    // 4 eligible normal rooms {A=1, B=2, C=3, D=4}:
    // - A=(8,3), B=(14,3), C=(8,15) all have alertable idle encounters (0 freebies),
    //   with minPairDist({A,B,C}) = d(A,B) = 6 < 7 (meetsTripleSep = 1).
    // - D=(29,15) has 0 encounters (freebie), making {A,C,D} (minPairDist=12) and
    //   {B,C,D} (minPairDist=18) satisfy meetsTripleSep = 0 at the cost of 1 freebie.
    // Freebie avoidance must outrank meetsTripleSep: NEVER swap in freebie room D!
    // Because Nit #4 enforces minPairDist >= 7 whenever 3 braziers are placed,
    // preferring {A,B,C} (minPairDist=6) over {B,C,D} cleanly degrades to 2 risked
    // braziers from {A,B,C} with 0 freebies and manhattan >= 7.
    const floor = deepFreeze(
      buildCustom2FFloor({
        width: 36,
        height: 22,
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 6, y: 1, width: 5, height: 5, center: { x: 8, y: 3 }, kind: 'normal' },
          { id: 2, x: 12, y: 1, width: 5, height: 5, center: { x: 14, y: 3 }, kind: 'normal' },
          { id: 3, x: 6, y: 13, width: 5, height: 5, center: { x: 8, y: 15 }, kind: 'normal' },
          { id: 4, x: 27, y: 13, width: 5, height: 5, center: { x: 29, y: 15 }, kind: 'normal' },
          { id: 5, x: 27, y: 1, width: 4, height: 4, center: { x: 28, y: 2 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          setTile(4, 2, 'corridor');
          setTile(5, 2, 'corridor');
          setTile(5, 3, 'corridor');
          setTile(11, 3, 'corridor');
          for (let x = 17; x <= 26; x++) setTile(x, 3, 'corridor');
          setTile(26, 2, 'corridor');
          for (let y = 6; y <= 12; y++) setTile(8, y, 'corridor');
          for (let x = 11; x <= 26; x++) setTile(x, 15, 'corridor');
        },
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 28, y: 2 },
        encounters: [
          {
            id: 'enc_room_a',
            speciesId: 'wild_seal_01',
            pos: { x: 8, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
          {
            id: 'enc_room_b',
            speciesId: 'wild_seal_01',
            pos: { x: 14, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
          {
            id: 'enc_room_c',
            speciesId: 'wild_echo_01',
            pos: { x: 8, y: 17 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
        ],
      }),
    );

    const braziers = createSteleBraziers(floor);
    expect(braziers.length).toBeGreaterThanOrEqual(2);
    // Freebie room D (roomId=4) must NEVER be selected
    const chosenRoomIds = braziers.map((b) => b.roomId);
    expect(chosenRoomIds).not.toContain(4);
    for (const id of chosenRoomIds) {
      expect([1, 2, 3]).toContain(id);
    }
    // Every selected brazier must alert >= 1 encounter on ignition (0 freebies)
    for (const b of braziers) {
      const ignited = igniteSteleBrazier(
        { ...floor, playerPos: b.pos },
        braziers,
        b.pos,
      );
      expect(ignited.ignitedId).toBe(b.id);
      expect(
        ignited.alertedIds.length,
        `brazier ${b.id} in room ${b.roomId} must not be a 0-risk freebie`,
      ).toBeGreaterThanOrEqual(1);
    }
    // Nit #4 separation invariant remains intact
    for (let i = 0; i < braziers.length - 1; i++) {
      const a = braziers[i];
      if (a === undefined) continue;
      for (let j = i + 1; j < braziers.length; j++) {
        const b = braziers[j];
        if (b === undefined) continue;
        expect(manhattan(a.pos, b.pos)).toBeGreaterThanOrEqual(7);
      }
    }
  });

  it('[WORLD-AUD-4.15] falls back cleanly from 3 to 2 braziers to avoid a preventable 0-risk freebie 3rd room while preserving 3 clean braziers on 0-encounter floors', () => {
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 8, y: 1, width: 5, height: 5, center: { x: 10, y: 3 }, kind: 'normal' },
      { id: 2, x: 8, y: 13, width: 5, height: 5, center: { x: 10, y: 15 }, kind: 'normal' },
      { id: 3, x: 26, y: 13, width: 5, height: 5, center: { x: 28, y: 15 }, kind: 'normal' },
      { id: 4, x: 26, y: 1, width: 4, height: 4, center: { x: 27, y: 2 }, kind: 'stairs' },
    ];
    const carve = (setTile: (x: number, y: number, kind: TileKind) => void): void => {
      for (let x = 4; x <= 7; x++) setTile(x, 2, 'corridor');
      setTile(7, 3, 'corridor');
      for (let y = 6; y <= 12; y++) setTile(10, y, 'corridor');
      for (let x = 13; x <= 25; x++) setTile(x, 15, 'corridor');
      for (let x = 13; x <= 25; x++) setTile(x, 3, 'corridor');
      setTile(25, 2, 'corridor');
    };

    // Rooms 1 and 2 have obstacle-safe alertable encounters; Room 3 (dist >= 18 from both) has 0 encounters (freebie).
    const twoRiskedOneFreebieFloor = deepFreeze(
      buildCustom2FFloor({
        width: 36,
        height: 22,
        rooms,
        carve,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 27, y: 2 },
        encounters: [
          {
            id: 'enc_r1',
            speciesId: 'wild_seal_01',
            pos: { x: 10, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
          {
            id: 'enc_r2',
            speciesId: 'wild_echo_01',
            pos: { x: 10, y: 17 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
        ],
      }),
    );

    const braziers = createSteleBraziers(twoRiskedOneFreebieFloor);
    expect(braziers).toHaveLength(2);
    expect(new Set(braziers.map((b) => b.roomId))).toEqual(new Set([1, 2]));
    for (const b of braziers) {
      const ignited = igniteSteleBrazier(
        { ...twoRiskedOneFreebieFloor, playerPos: b.pos },
        braziers,
        b.pos,
      );
      expect(ignited.ignitedId).toBe(b.id);
      expect(ignited.alertedIds.length).toBeGreaterThanOrEqual(1);
    }
    // Room-order permutation invariance
    expect(
      createSteleBraziers(
        deepFreeze({
          ...twoRiskedOneFreebieFloor,
          rooms: [...twoRiskedOneFreebieFloor.rooms].reverse(),
        }),
      ),
    ).toEqual(braziers);

    // Same geometry with 0 encounters on the floor (synthetic 0-encounter floor): must still place all 3 clean braziers
    const zeroEncounterFloor = deepFreeze(
      buildCustom2FFloor({
        width: 36,
        height: 22,
        rooms,
        carve,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 27, y: 2 },
        encounters: [],
      }),
    );
    const zeroEncBraziers = createSteleBraziers(zeroEncounterFloor);
    expect(zeroEncBraziers).toHaveLength(3);
    expect(new Set(zeroEncBraziers.map((b) => b.roomId))).toEqual(new Set([1, 2, 3]));

    // Procedural regression: 28x20 seed=5864 previously spawned a 0-risk freebie 3rd brazier
    const seed5864Floor = deepFreeze(
      generateDungeonFloor(createTestRng(5864), {
        width: 28,
        height: 20,
        floorIndex: 2,
        useFloorProfile: true,
        ...ALL_SIX_FLAGS,
      }),
    );
    const seed5864Braziers = createSteleBraziers(seed5864Floor);
    expect(seed5864Braziers.length).toBeGreaterThanOrEqual(2);
    expect(seed5864Braziers.length).toBeLessThanOrEqual(3);
    for (const b of seed5864Braziers) {
      const ignited = igniteSteleBrazier(
        { ...seed5864Floor, playerPos: b.pos },
        seed5864Braziers,
        b.pos,
      );
      expect(ignited.ignitedId).toBe(b.id);
      expect(
        ignited.alertedIds.length,
        `28x20 seed=5864 ${b.id} in room ${b.roomId} must not be a 0-risk freebie`,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it('[WORLD-AUD-4.15] falls back cleanly from 3 to 2 braziers when the 3rd room only exposes a doorway or encounter-adjacent ambush tile', () => {
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 8, y: 1, width: 5, height: 5, center: { x: 10, y: 3 }, kind: 'normal' },
      { id: 2, x: 8, y: 13, width: 5, height: 5, center: { x: 10, y: 15 }, kind: 'normal' },
      { id: 3, x: 28, y: 13, width: 3, height: 3, center: { x: 29, y: 14 }, kind: 'normal' },
      { id: 4, x: 26, y: 1, width: 4, height: 4, center: { x: 27, y: 2 }, kind: 'stairs' },
    ];
    const carve = (setTile: (x: number, y: number, kind: TileKind) => void): void => {
      for (let x = 4; x <= 7; x++) setTile(x, 2, 'corridor');
      setTile(7, 3, 'corridor');
      for (let y = 6; y <= 12; y++) setTile(10, y, 'corridor');
      for (let x = 13; x <= 25; x++) setTile(x, 3, 'corridor');
      setTile(25, 2, 'corridor');
      for (let x = 13; x <= 27; x++) setTile(x, 14, 'corridor');
      setTile(27, 15, 'corridor');
      setTile(27, 16, 'corridor');
    };
    const makeTrap = (id: string, x: number, y: number) => ({
      id,
      pos: { x, y },
      kind: 'spike_plate' as const,
      triggered: false,
      disarmed: false,
      visible: true,
    });
    const baseEncounters: readonly EncounterNode[] = [
      {
        id: 'enc_r1',
        speciesId: 'wild_seal_01',
        pos: { x: 10, y: 1 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: false,
      },
      {
        id: 'enc_r2',
        speciesId: 'wild_echo_01',
        pos: { x: 10, y: 17 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: false,
      },
      {
        id: 'enc_r3_alert',
        speciesId: 'wild_seal_01',
        pos: { x: 27, y: 16 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: false,
      },
    ];

    // Subcase B1: Room 3's only unoccupied tile is its West doorway (28, 14) (tier 4), even though enc_r3_alert makes alertableCount >= 1.
    const doorwayRoomTraps = [
      makeTrap('t_r3_0', 28, 13),
      makeTrap('t_r3_1', 29, 13),
      makeTrap('t_r3_2', 30, 13),
      makeTrap('t_r3_3', 29, 14),
      makeTrap('t_r3_4', 30, 14),
      makeTrap('t_r3_5', 28, 15),
      makeTrap('t_r3_6', 29, 15),
      makeTrap('t_r3_7', 30, 15),
    ];
    const doorway3rdFloor = deepFreeze(
      buildCustom2FFloor({
        width: 36,
        height: 22,
        rooms,
        carve,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 27, y: 2 },
        traps: doorwayRoomTraps,
        encounters: baseEncounters,
      }),
    );
    const doorwayBraziers = createSteleBraziers(doorway3rdFloor);
    expect(doorwayBraziers).toHaveLength(2);
    expect(new Set(doorwayBraziers.map((b) => b.roomId))).toEqual(new Set([1, 2]));
    for (const b of doorwayBraziers) {
      const room = rooms.find((r) => r.id === b.roomId);
      expect(room).toBeDefined();
      if (room !== undefined) {
        expect(isDoorwayTileInRoom(doorway3rdFloor, room, b.pos.x, b.pos.y)).toBe(false);
      }
    }

    // Subcase B1b: Even on a 0-encounter floor, a doorway-only 3rd room must still fall back to 2 clean braziers
    const doorwayZeroEncFloor = deepFreeze(
      buildCustom2FFloor({
        width: 36,
        height: 22,
        rooms,
        carve,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 27, y: 2 },
        traps: doorwayRoomTraps,
        encounters: [],
      }),
    );
    const doorwayZeroEncBraziers = createSteleBraziers(doorwayZeroEncFloor);
    expect(doorwayZeroEncBraziers).toHaveLength(2);
    expect(new Set(doorwayZeroEncBraziers.map((b) => b.roomId))).toEqual(new Set([1, 2]));

    // Subcase B2: Room 3's only non-doorway unoccupied tile (29, 14) is adjacent (manhattan 1) to enc_r3_adj at (30, 14) (tier 2 ambush),
    // while enc_r3_alert at (27, 16) keeps alertableCount >= 1 so fallback is driven strictly by ambushCount > 0.
    const ambush3rdFloor = deepFreeze(
      buildCustom2FFloor({
        width: 36,
        height: 22,
        rooms,
        carve,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 27, y: 2 },
        traps: [
          makeTrap('t_a_0', 28, 13),
          makeTrap('t_a_1', 29, 13),
          makeTrap('t_a_2', 30, 13),
          makeTrap('t_a_3', 28, 15),
          makeTrap('t_a_4', 29, 15),
          makeTrap('t_a_5', 30, 15),
        ],
        encounters: [
          ...baseEncounters,
          {
            id: 'enc_r3_adj',
            speciesId: 'wild_corrode_01',
            pos: { x: 30, y: 14 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
        ],
      }),
    );
    const ambushBraziers = createSteleBraziers(ambush3rdFloor);
    expect(ambushBraziers).toHaveLength(2);
    expect(new Set(ambushBraziers.map((b) => b.roomId))).toEqual(new Set([1, 2]));
    for (const b of ambushBraziers) {
      for (const enc of ambush3rdFloor.encounters) {
        if (!enc.resolved) {
          expect(manhattan(b.pos, enc.pos)).toBeGreaterThanOrEqual(2);
        }
      }
    }
    // Room-order permutation invariance
    expect(
      createSteleBraziers(
        deepFreeze({
          ...ambush3rdFloor,
          rooms: [...ambush3rdFloor.rooms].reverse(),
        }),
      ),
    ).toEqual(ambushBraziers);
  });
});

describe('2F Stele Mist-Brazier — Gameplay Risk-Reward Lifecycle', () => {
  it('igniting expands FOV to radius 6 (piercing 2F 5-tile mist), reveals cracked secret walls without leaking unrevealed chambers, and decays cleanly on expiry', () => {
    // Open chamber with a long hallway extending East to x=16, plus an unrevealed secret chamber behind crackedWallPos at (14, 5).
    // Player stands at (8, 5) with visionRadius = 5 -> sees up to x=13, CANNOT see (14, 5) (distance 6).
    // Igniting brazier at (8, 5) with lightRadius = 6 illuminates (14, 5) (crackedWallPos), while keeping secret chamber (15, 5), (16, 5) strictly dark!
    const secretRoom: SecretRoomNode = {
      id: 'secret_f2_0',
      crackedWallPos: { x: 14, y: 5 },
      pos: { x: 16, y: 5 },
      chamberTiles: [
        { x: 15, y: 5 },
        { x: 16, y: 5 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    const floor = deepFreeze(
      buildCustom2FFloor({
        width: 22,
        height: 11,
        visionRadius: 5,
        rooms: [
          { id: 0, x: 1, y: 3, width: 4, height: 5, center: { x: 2, y: 5 }, kind: 'spawn' },
          { id: 1, x: 6, y: 3, width: 8, height: 5, center: { x: 8, y: 5 }, kind: 'normal' },
          { id: 2, x: 18, y: 3, width: 3, height: 5, center: { x: 19, y: 5 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          setTile(5, 5, 'corridor');
          // Carve sealed secret chamber behind wall at (14, 5)
          setTile(15, 5, 'floor');
          setTile(16, 5, 'floor');
          // Route around secret chamber to stairs so stairs are reachable
          for (let x = 10; x <= 19; x++) setTile(x, 1, 'corridor');
          setTile(10, 2, 'corridor');
          setTile(19, 2, 'corridor');
        },
        playerPos: { x: 8, y: 5 },
        stairsPos: { x: 19, y: 5 },
        secretRooms: [secretRoom],
      }),
    );

    const brazier: SteleBrazierNode = deepFreeze({
      id: 'stele_brazier_f2_0',
      pos: { x: 8, y: 5 },
      roomId: 1,
      state: 'unlit',
      turnsRemaining: 0,
      lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
      alertRadius: STELE_BRAZIER_ALERT_RADIUS,
    });
    const braziers: readonly SteleBrazierNode[] = deepFreeze([brazier]);

    const crackedIdx = 5 * floor.width + 14;
    const secretTile1Idx = 5 * floor.width + 15;
    const secretTile2Idx = 5 * floor.width + 16;

    // Before ignition: distance-6 cracked wall is hidden in 2F mist (radius 5)
    expect(floor.visible[crackedIdx]).toBe(false);
    expect(floor.explored[crackedIdx]).toBe(false);
    expect(floor.visible[secretTile1Idx]).toBe(false);
    expect(floor.visible[secretTile2Idx]).toBe(false);

    // No-op fast path when no brazier is lit
    expect(applySteleBrazierVisibility(floor, braziers)).toBe(floor);
    expect(advanceSteleBraziers(braziers)).toBe(braziers);

    // Ignite!
    const ignited = igniteSteleBrazier(floor, braziers, { x: 8, y: 5 });
    expect(ignited.ignitedId).toBe('stele_brazier_f2_0');
    expect(ignited.alertedIds).toEqual([]);
    expect(ignited.braziers[0]?.state).toBe('lit');
    expect(ignited.braziers[0]?.turnsRemaining).toBe(STELE_BRAZIER_DURATION_TURNS);

    // Cracked wall at distance 6 is now visible & explored; unrevealed chamber tiles strictly stay dark!
    expect(ignited.floor.visible[crackedIdx]).toBe(true);
    expect(ignited.floor.explored[crackedIdx]).toBe(true);
    expect(ignited.floor.visible[secretTile1Idx]).toBe(false);
    expect(ignited.floor.explored[secretTile1Idx]).toBe(false);
    expect(ignited.floor.visible[secretTile2Idx]).toBe(false);
    expect(ignited.floor.explored[secretTile2Idx]).toBe(false);

    // Idempotent no-op fast path when already applied
    expect(applySteleBrazierVisibility(ignited.floor, ignited.braziers)).toBe(ignited.floor);

    // Cannot re-ignite while lit
    const reIgniteLit = igniteSteleBrazier(ignited.floor, ignited.braziers, { x: 8, y: 5 });
    expect(reIgniteLit.ignitedId).toBeUndefined();
    expect(reIgniteLit.alertedIds).toEqual([]);
    expect(reIgniteLit.floor).toBe(ignited.floor);
    expect(reIgniteLit.braziers).toBe(ignited.braziers);

    // Tick 6 -> 5 -> 4 -> 3 -> 2 -> 1 -> 0 ('spent')
    let curBraziers = ignited.braziers;
    for (let expected = 5; expected >= 1; expected--) {
      const next = advanceSteleBraziers(curBraziers);
      expect(next).not.toBe(curBraziers);
      expect(next[0]?.state).toBe('lit');
      expect(next[0]?.turnsRemaining).toBe(expected);
      // Still lit at remaining >= 1
      const stillLitFloor = applySteleBrazierVisibility(ignited.floor, next);
      expect(stillLitFloor.visible[crackedIdx]).toBe(true);
      curBraziers = next;
    }

    // 6th tick -> spent!
    const spentBraziers = advanceSteleBraziers(curBraziers);
    expect(spentBraziers[0]?.state).toBe('spent');
    expect(spentBraziers[0]?.turnsRemaining).toBe(0);

    // Further ticks return same reference
    expect(advanceSteleBraziers(spentBraziers)).toBe(spentBraziers);

    // Cannot re-ignite once spent
    const reIgniteSpent = igniteSteleBrazier(ignited.floor, spentBraziers, { x: 8, y: 5 });
    expect(reIgniteSpent.ignitedId).toBeUndefined();
    expect(reIgniteSpent.alertedIds).toEqual([]);
    expect(reIgniteSpent.floor).toBe(ignited.floor);
    expect(reIgniteSpent.braziers).toBe(spentBraziers);

    // Applying visibility after expiry decays radius-6 tile back to visible=false while preserving explored=true
    const decayedFloor = applySteleBrazierVisibility(ignited.floor, spentBraziers);
    expect(decayedFloor.visible[crackedIdx]).toBe(false);
    expect(decayedFloor.explored[crackedIdx]).toBe(true);
  });

  it('strictly masks unrevealed secret room chambers even if a crafted lit brazier is placed near/inside an unsealed chamber, and reveals normally after revealSecretRoom', () => {
    const secretRoom: SecretRoomNode = {
      id: 'secret_mask_test',
      crackedWallPos: { x: 10, y: 4 },
      pos: { x: 11, y: 4 },
      chamberTiles: [
        { x: 11, y: 4 },
        { x: 12, y: 4 },
      ],
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };

    const floor = buildCustom2FFloor({
      width: 18,
      height: 9,
      visionRadius: 5,
      rooms: [
        { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
        { id: 1, x: 6, y: 2, width: 4, height: 5, center: { x: 8, y: 4 }, kind: 'normal' },
        { id: 2, x: 14, y: 2, width: 3, height: 5, center: { x: 15, y: 4 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        setTile(5, 4, 'corridor');
        setTile(11, 4, 'floor');
        setTile(12, 4, 'floor');
        for (let x = 8; x <= 15; x++) setTile(x, 1, 'corridor');
      },
      playerPos: { x: 2, y: 4 },
      stairsPos: { x: 15, y: 4 },
      secretRooms: [secretRoom],
    });

    // Crafted lit brazier placed right inside the unrevealed secret chamber -> must NEVER leak!
    const rogueLitBrazier: readonly SteleBrazierNode[] = [
      {
        id: 'rogue_brazier',
        pos: { x: 11, y: 4 },
        roomId: 1,
        state: 'lit',
        turnsRemaining: 4,
        lightRadius: 6,
        alertRadius: 7,
      },
    ];
    const maskedFloor = applySteleBrazierVisibility(floor, rogueLitBrazier);
    expect(maskedFloor.visible[4 * floor.width + 11]).toBe(false);
    expect(maskedFloor.explored[4 * floor.width + 11]).toBe(false);
    expect(maskedFloor.visible[4 * floor.width + 12]).toBe(false);
    expect(maskedFloor.explored[4 * floor.width + 12]).toBe(false);

    // Reveal the secret room, then a legitimate lit brazier at (9, 4) illuminates inside the revealed chamber
    const rev = revealSecretRoom(floor, 'secret_mask_test');
    expect(rev.revealed).toBe(true);
    const legitLit: readonly SteleBrazierNode[] = [
      {
        id: 'stele_brazier_f2_0',
        pos: { x: 9, y: 4 },
        roomId: 1,
        state: 'lit',
        turnsRemaining: 6,
        lightRadius: 6,
        alertRadius: 7,
      },
    ];
    const litAfterReveal = applySteleBrazierVisibility(rev.floor, legitLit);
    expect(litAfterReveal.visible[4 * floor.width + 11]).toBe(true);
    expect(litAfterReveal.visible[4 * floor.width + 12]).toBe(true);
  });

  it('alerts idle non-boss encounters within obstacle-safe alertRadius=7 while ignoring bosses, out-of-range, wall-blocked, trap-blocked, POI-blocked, resolved, and already-chasing encounters', () => {
    const encounters: readonly EncounterNode[] = [
      // 1. Common idle at dist 6 (open room) -> ALERTED
      {
        id: 'enc_near_common',
        speciesId: 'wild_seal_01',
        pos: { x: 14, y: 5 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: false,
      },
      // 2. Elite idle at dist 7 (open room boundary) -> ALERTED
      {
        id: 'enc_edge_elite',
        speciesId: 'wild_echo_01',
        pos: { x: 15, y: 5 },
        tier: 'elite',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: false,
      },
      // 3. Common idle at dist 8 (just outside radius 7) -> NOT alerted
      {
        id: 'enc_far_common',
        speciesId: 'wild_seal_01',
        pos: { x: 16, y: 5 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: false,
      },
      // 4. Boss idle at dist 3 -> NEVER alerted
      {
        id: 'enc_boss',
        speciesId: 'boss_ruin_warden',
        pos: { x: 11, y: 5 },
        tier: 'boss',
        aiState: 'idle',
        aggroRadius: 7,
        resolved: false,
      },
      // 5. Already chasing at dist 2 -> NOT duplicated in alertedIds
      {
        id: 'enc_chasing',
        speciesId: 'wild_ember_01',
        pos: { x: 10, y: 5 },
        tier: 'common',
        aiState: 'chasing',
        aggroRadius: 6,
        resolved: false,
      },
      // 6. Resolved at dist 2 -> NOT alerted
      {
        id: 'enc_resolved',
        speciesId: 'wild_ember_01',
        pos: { x: 8, y: 7 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: true,
      },
      // 7. Wall-blocked across solid wall at Manhattan dist 3 (disconnected pocket) -> NOT alerted
      {
        id: 'enc_wall_blocked',
        speciesId: 'wild_corrode_01',
        pos: { x: 8, y: 2 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: false,
      },
      // 8. Active-trap-blocked in 1-wide corridor South at dist 4 (trap at (8, 8)) -> NOT alerted
      {
        id: 'enc_trap_blocked',
        speciesId: 'wild_corrode_01',
        pos: { x: 8, y: 9 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: false,
      },
      // 9. Active-shrine-blocked in 1-wide corridor West at dist 4 (unclaimed shrine at (5, 5)) -> NOT alerted
      {
        id: 'enc_shrine_blocked',
        speciesId: 'wild_corrode_01',
        pos: { x: 4, y: 5 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: false,
      },
    ];

    const floor = deepFreeze(
      buildCustom2FFloor({
        width: 22,
        height: 12,
        rooms: [
          { id: 0, x: 1, y: 4, width: 4, height: 3, center: { x: 2, y: 5 }, kind: 'spawn' },
          { id: 1, x: 7, y: 4, width: 10, height: 4, center: { x: 8, y: 5 }, kind: 'normal' },
          { id: 2, x: 18, y: 4, width: 3, height: 3, center: { x: 19, y: 5 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          // West 1-wide corridor (5, 5) + (6, 5) with unclaimed shrine at (5, 5)
          setTile(5, 5, 'corridor');
          setTile(6, 5, 'corridor');
          // East corridor to stairs
          setTile(17, 5, 'corridor');
          // Isolated wall-blocked chamber North at (8, 2)
          setTile(8, 2, 'floor');
          // South 1-wide corridor (8, 8) -> (8, 9) with active trap at (8, 8)
          setTile(8, 8, 'corridor');
          setTile(8, 9, 'corridor');
        },
        playerPos: { x: 8, y: 5 },
        stairsPos: { x: 19, y: 5 },
        encounters,
        traps: [
          {
            id: 'trap_south',
            pos: { x: 8, y: 8 },
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
        shrines: [
          {
            id: 'shrine_west',
            pos: { x: 5, y: 5 },
            claimed: false,
          },
        ],
      }),
    );

    const braziers: readonly SteleBrazierNode[] = deepFreeze([
      {
        id: 'stele_brazier_f2_0',
        pos: { x: 8, y: 5 },
        roomId: 1,
        state: 'unlit',
        turnsRemaining: 0,
        lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
        alertRadius: STELE_BRAZIER_ALERT_RADIUS,
      },
    ]);

    const res = igniteSteleBrazier(floor, braziers, { x: 8, y: 5 });
    expect(res.ignitedId).toBe('stele_brazier_f2_0');
    expect(res.alertedIds).toEqual(['enc_near_common', 'enc_edge_elite']);

    // Verify exact parity with alertEncountersNear(floor, brazier.pos, brazier.alertRadius)
    const directAlert = alertEncountersNear(floor, { x: 8, y: 5 }, STELE_BRAZIER_ALERT_RADIUS);
    expect(res.alertedIds).toEqual(directAlert.alertedIds);
    expect(res.floor.encounters).toEqual(directAlert.floor.encounters);
  });

  it('matches alertEncountersNear identically across 30 generated 2F floors and never leaks unrevealed secret rooms', () => {
    for (let seed = 3001; seed <= 3030; seed++) {
      const floor = generateDungeonFloor(createTestRng(seed), {
        width: 44,
        height: 28,
        floorIndex: 2,
        useFloorProfile: true,
        ...ALL_SIX_FLAGS,
      });
      const braziers = createSteleBraziers(floor);
      for (const b of braziers) {
        const res = igniteSteleBrazier(floor, braziers, b.pos);
        const expectedAlert = alertEncountersNear(floor, b.pos, b.alertRadius);
        expect(res.ignitedId).toBe(b.id);
        expect(res.alertedIds).toEqual(expectedAlert.alertedIds);
        expect(res.floor.encounters).toEqual(expectedAlert.floor.encounters);

        for (const sr of floor.secretRooms ?? []) {
          if (!sr.revealed) {
            for (const ct of sr.chamberTiles) {
              const idx = ct.y * floor.width + ct.x;
              expect(res.floor.visible[idx]).toBe(false);
              expect(res.floor.explored[idx]).toBe(false);
            }
          }
        }
      }
    }
  });

  it('tracks multiple lit braziers with staggered ignition turns independently', () => {
    const floor = buildCustom2FFloor({
      width: 24,
      height: 11,
      rooms: [
        { id: 0, x: 1, y: 3, width: 4, height: 5, center: { x: 2, y: 5 }, kind: 'spawn' },
        { id: 1, x: 7, y: 3, width: 5, height: 5, center: { x: 9, y: 5 }, kind: 'normal' },
        { id: 2, x: 14, y: 3, width: 5, height: 5, center: { x: 16, y: 5 }, kind: 'normal' },
        { id: 3, x: 20, y: 3, width: 3, height: 5, center: { x: 21, y: 5 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        for (let x = 5; x <= 20; x++) setTile(x, 5, 'corridor');
      },
      playerPos: { x: 2, y: 5 },
      stairsPos: { x: 21, y: 5 },
    });

    const initial = createSteleBraziers(floor);
    expect(initial).toHaveLength(2);
    const b0 = initial[0];
    const b1 = initial[1];
    expect(b0).toBeDefined();
    expect(b1).toBeDefined();
    if (b0 === undefined || b1 === undefined) return;

    const r0 = igniteSteleBrazier(floor, initial, b0.pos);
    const after2 = advanceSteleBraziers(advanceSteleBraziers(r0.braziers));
    expect(after2[0]?.turnsRemaining).toBe(4);
    expect(after2[1]?.state).toBe('unlit');

    const r1 = igniteSteleBrazier(r0.floor, after2, b1.pos);
    expect(r1.braziers[0]?.turnsRemaining).toBe(4);
    expect(r1.braziers[1]?.turnsRemaining).toBe(6);

    let cur = r1.braziers;
    for (let t = 0; t < 4; t++) cur = advanceSteleBraziers(cur);
    expect(cur[0]?.state).toBe('spent');
    expect(cur[0]?.turnsRemaining).toBe(0);
    expect(cur[1]?.state).toBe('lit');
    expect(cur[1]?.turnsRemaining).toBe(2);
  });

  it('[3bf588ba #1.1] never causes a zero-telegraph same-turn ambush when advanceEncounters runs immediately after igniteSteleBrazier with a dist=1 idle encounter', () => {
    const floor = deepFreeze(
      buildCustom2FFloor({
        width: 20,
        height: 11,
        rooms: [
          { id: 0, x: 1, y: 3, width: 4, height: 5, center: { x: 2, y: 5 }, kind: 'spawn' },
          { id: 1, x: 6, y: 3, width: 9, height: 5, center: { x: 8, y: 5 }, kind: 'normal' },
          { id: 2, x: 16, y: 3, width: 3, height: 5, center: { x: 17, y: 5 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          setTile(5, 5, 'corridor');
          setTile(15, 5, 'corridor');
        },
        playerPos: { x: 8, y: 5 },
        stairsPos: { x: 17, y: 5 },
        encounters: [
          {
            id: 'enc_adjacent_idle',
            speciesId: 'wild_seal_01',
            pos: { x: 9, y: 5 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
          {
            id: 'enc_mid_idle',
            speciesId: 'wild_echo_01',
            pos: { x: 12, y: 5 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 2,
            resolved: false,
          },
        ],
      }),
    );

    const braziers: readonly SteleBrazierNode[] = deepFreeze([
      {
        id: 'stele_brazier_f2_0',
        pos: { x: 8, y: 5 },
        roomId: 1,
        state: 'unlit',
        turnsRemaining: 0,
        lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
        alertRadius: STELE_BRAZIER_ALERT_RADIUS,
      },
    ]);

    const ignited = igniteSteleBrazier(floor, braziers, { x: 8, y: 5 });
    expect(ignited.ignitedId).toBe('stele_brazier_f2_0');
    // Dist=4 encounter is alerted; adjacent dist=1 encounter stays idle so Pass 2 gives a 1-turn telegraph!
    expect(ignited.alertedIds).toEqual(['enc_mid_idle']);
    expect(
      ignited.floor.encounters.find((e) => e.id === 'enc_adjacent_idle')?.aiState,
    ).toBe('idle');
    expect(
      ignited.floor.encounters.find((e) => e.id === 'enc_mid_idle')?.aiState,
    ).toBe('chasing');

    // Immediate post-ignition advanceEncounters MUST NOT ambush on the ignition turn
    const turn0Step = advanceEncounters(ignited.floor);
    expect(turn0Step.triggeredEncounterId).toBeUndefined();
    const adjAfterTurn0 = turn0Step.floor.encounters.find(
      (e) => e.id === 'enc_adjacent_idle',
    );
    expect(adjAfterTurn0?.aiState).toBe('chasing');
    expect(adjAfterTurn0?.pos).toEqual({ x: 9, y: 5 });
    // Non-adjacent alerted encounter took its normal chase step (flanking around enc_adjacent_idle)
    expect(turn0Step.movedEncounters.map((m) => m.encounterId)).toEqual(['enc_mid_idle']);
    const midAfterTurn0 = turn0Step.floor.encounters.find(
      (e) => e.id === 'enc_mid_idle',
    );
    expect(midAfterTurn0?.pos).not.toEqual({ x: 12, y: 5 });

    // On the NEXT turn if player stays put, the now-telegraphed adjacent encounter engages cleanly
    const turn1Step = advanceEncounters(turn0Step.floor);
    expect(turn1Step.triggeredEncounterId).toBe('enc_adjacent_idle');
  });

  it('[dba8ac04 P2#1] avoids hot-path Object.keys allocations in applySteleBrazierVisibility while still repairing sparse/non-boolean masks', () => {
    const floor = deepFreeze(
      buildCustom2FFloor({
        width: 18,
        height: 9,
        rooms: [
          { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
          { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
          { id: 2, x: 14, y: 2, width: 3, height: 5, center: { x: 15, y: 4 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          setTile(5, 4, 'corridor');
          setTile(6, 4, 'corridor');
          setTile(12, 4, 'corridor');
          setTile(13, 4, 'corridor');
        },
        playerPos: { x: 2, y: 4 },
        stairsPos: { x: 15, y: 4 },
      }),
    );
    const braziers = createSteleBraziers(floor);
    const ignited = igniteSteleBrazier(floor, braziers, braziers[0]?.pos ?? { x: 9, y: 4 });

    const keysSpy = vi.spyOn(Object, 'keys');
    try {
      const unchangedUnlit = applySteleBrazierVisibility(floor, braziers);
      const unchangedLit = applySteleBrazierVisibility(ignited.floor, ignited.braziers);
      expect(keysSpy).toHaveBeenCalledTimes(0);
      expect(unchangedUnlit).toBe(floor);
      expect(unchangedLit).toBe(ignited.floor);

      // Sparse holes and non-boolean truthy entries are still caught by strict boolean checks without Object.keys
      const total = floor.width * floor.height;
      const sparseVis = new Array<boolean>(total);
      const sparseExp = new Array<boolean>(total);
      const sparseFloor: DungeonFloor = {
        ...floor,
        visible: sparseVis,
        explored: sparseExp,
      };
      keysSpy.mockClear();
      const repairedSparse = applySteleBrazierVisibility(sparseFloor, braziers);
      expect(keysSpy).toHaveBeenCalledTimes(0);
      expect(repairedSparse).not.toBe(sparseFloor);
      expect(repairedSparse.visible).toEqual(floor.visible);
      expect(repairedSparse.explored).toEqual(floor.visible);

      const nonBoolVis = floor.visible.map((v) => (v ? 1 : 0)) as unknown as boolean[];
      const nonBoolExp = floor.explored.map((v) => (v ? 'yes' : '')) as unknown as boolean[];
      const nonBoolFloor: DungeonFloor = {
        ...floor,
        visible: nonBoolVis,
        explored: nonBoolExp,
      };
      keysSpy.mockClear();
      const repairedNonBool = applySteleBrazierVisibility(nonBoolFloor, braziers);
      expect(keysSpy).toHaveBeenCalledTimes(0);
      expect(repairedNonBool.visible).toEqual(floor.visible);
      expect(repairedNonBool.explored).toEqual(floor.explored);
    } finally {
      keysSpy.mockRestore();
    }
  });
});

describe('2F Stele Mist-Brazier — Malformed, OOB, and Non-Finite Defensive Guards', () => {
  it('never throws and fails closed on malformed floors, braziers, and target coordinates', () => {
    const validFloor = generateDungeonFloor(createTestRng(2026), {
      width: 28,
      height: 20,
      floorIndex: 2,
      useFloorProfile: true,
      ...ALL_SIX_FLAGS,
    });
    const validBraziers = createSteleBraziers(validFloor);

    // Malformed floor inputs
    const badFloors: readonly unknown[] = [
      null,
      undefined,
      [],
      {},
      { ...validFloor, width: 0 },
      { ...validFloor, height: -5 },
      { ...validFloor, width: Number.NaN },
      { ...validFloor, tiles: [] },
      { ...validFloor, floorIndex: Number.NaN },
      { ...validFloor, floorIndex: Number.POSITIVE_INFINITY },
      { ...validFloor, floorIndex: -2 },
      { ...validFloor, rooms: null },
      { ...validFloor, playerPos: { x: -1, y: 0 } },
      { ...validFloor, playerPos: { x: Number.NaN, y: 1 } },
    ];

    for (const rawFloor of badFloors) {
      const f = rawFloor as DungeonFloor;
      expect(() => createSteleBraziers(f)).not.toThrow();
      expect(createSteleBraziers(f)).toEqual([]);
      expect(() => applySteleBrazierVisibility(f, validBraziers)).not.toThrow();
      expect(() => igniteSteleBrazier(f, validBraziers, { x: 1, y: 1 })).not.toThrow();
    }

    // Malformed brazier arrays & entries
    expect(advanceSteleBraziers(null as unknown as readonly SteleBrazierNode[])).toEqual([]);
    expect(advanceSteleBraziers(undefined as unknown as readonly SteleBrazierNode[])).toEqual([]);

    const malformedBraziers = [
      null,
      undefined,
      { id: 'bad_nan', pos: { x: 1, y: 1 }, roomId: 1, state: 'lit', turnsRemaining: Number.NaN, lightRadius: Number.NaN, alertRadius: Number.NaN },
      { id: 'bad_inf', pos: { x: 1, y: 1 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: Number.POSITIVE_INFINITY, alertRadius: Number.POSITIVE_INFINITY },
      { id: 'bad_oob', pos: { x: 999, y: -3 }, roomId: 1, state: 'lit', turnsRemaining: 3, lightRadius: 6, alertRadius: 7 },
      { id: 'bad_wall', pos: { x: 0, y: 0 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: 6, alertRadius: 7 },
      { id: 'bad_huge_turns', pos: { x: 1, y: 1 }, roomId: 1, state: 'lit', turnsRemaining: 1e20, lightRadius: 6, alertRadius: 7 },
    ] as unknown as readonly SteleBrazierNode[];

    expect(() => applySteleBrazierVisibility(validFloor, malformedBraziers)).not.toThrow();
    expect(() => advanceSteleBraziers(malformedBraziers)).not.toThrow();
    const advancedMalformed = advanceSteleBraziers(malformedBraziers);
    expect(advancedMalformed[2]?.state).toBe('spent');
    expect(advancedMalformed[2]?.turnsRemaining).toBe(0);
    // Nit #2: non-safe-integer huge floats like 1e20 fail closed to 'spent' instead of stalling forever
    expect(advancedMalformed[6]?.state).toBe('spent');
    expect(advancedMalformed[6]?.turnsRemaining).toBe(0);

    // Wall brazier or OOB targetPos fails closed
    const wallRes = igniteSteleBrazier(validFloor, malformedBraziers, { x: 0, y: 0 });
    expect(wallRes.ignitedId).toBeUndefined();
    expect(wallRes.alertedIds).toEqual([]);

    for (const badPos of [
      null,
      undefined,
      { x: -1, y: 0 },
      { x: 999, y: 999 },
      { x: 1.5, y: 2 },
      { x: Number.NaN, y: 2 },
    ] as unknown as readonly Point[]) {
      const res = igniteSteleBrazier(validFloor, validBraziers, badPos);
      expect(res.ignitedId).toBeUndefined();
      expect(res.alertedIds).toEqual([]);
      expect(res.floor).toBe(validFloor);
      expect(res.braziers).toBe(validBraziers);
    }

    // Corrupted visible/explored arrays on valid floor get cleanly repaired by applySteleBrazierVisibility
    const corruptedVisFloor: DungeonFloor = {
      ...validFloor,
      visible: [],
      explored: [],
    };
    const repaired = applySteleBrazierVisibility(corruptedVisFloor, validBraziers);
    expect(repaired.visible.length).toBe(validFloor.width * validFloor.height);
    expect(repaired.explored.length).toBe(validFloor.width * validFloor.height);
  });

  it('[dba8ac04 P2#2 + 3bf588ba #1.2] fails closed when igniting braziers with invalid lightRadius/alertRadius or inside an unrevealed secret chamber', () => {
    const secretRoom: SecretRoomNode = {
      id: 'secret_fail_closed',
      crackedWallPos: { x: 10, y: 4 },
      pos: { x: 11, y: 4 },
      chamberTiles: [
        { x: 11, y: 4 },
        { x: 12, y: 4 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    const floor = deepFreeze(
      buildCustom2FFloor({
        width: 18,
        height: 9,
        rooms: [
          { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
          { id: 1, x: 6, y: 2, width: 4, height: 5, center: { x: 8, y: 4 }, kind: 'normal' },
          { id: 2, x: 14, y: 2, width: 3, height: 5, center: { x: 15, y: 4 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          setTile(5, 4, 'corridor');
          setTile(11, 4, 'floor');
          setTile(12, 4, 'floor');
          for (let x = 8; x <= 15; x++) setTile(x, 1, 'corridor');
        },
        playerPos: { x: 8, y: 4 },
        stairsPos: { x: 15, y: 4 },
        secretRooms: [secretRoom],
      }),
    );

    const invalidCases: readonly SteleBrazierNode[] = [
      { id: 'bad_lr_0', pos: { x: 8, y: 4 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: 0, alertRadius: 7 },
      { id: 'bad_lr_frac', pos: { x: 8, y: 4 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: 0.5, alertRadius: 7 },
      { id: 'bad_lr_neg', pos: { x: 8, y: 4 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: -2, alertRadius: 7 },
      { id: 'bad_lr_nan', pos: { x: 8, y: 4 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: Number.NaN, alertRadius: 7 },
      { id: 'bad_lr_inf', pos: { x: 8, y: 4 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: Number.POSITIVE_INFINITY, alertRadius: 7 },
      { id: 'bad_ar_neg', pos: { x: 8, y: 4 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: 6, alertRadius: -1 },
      { id: 'bad_ar_nan', pos: { x: 8, y: 4 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: 6, alertRadius: Number.NaN },
      { id: 'bad_ar_inf', pos: { x: 8, y: 4 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: 6, alertRadius: Number.POSITIVE_INFINITY },
    ];

    for (const invalidNode of invalidCases) {
      const list = deepFreeze([invalidNode]);
      const res = igniteSteleBrazier(floor, list, invalidNode.pos);
      expect(res.ignitedId, `${invalidNode.id} must fail closed`).toBeUndefined();
      expect(res.alertedIds).toEqual([]);
      expect(res.floor).toBe(floor);
      expect(res.braziers).toBe(list);
    }

    // Valid alertRadius === 0 is permitted (ignites with 0 alert radius)
    const zeroAlertList = deepFreeze<readonly SteleBrazierNode[]>([
      { id: 'ok_ar_0', pos: { x: 8, y: 4 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: 6, alertRadius: 0 },
    ]);
    const zeroAlertRes = igniteSteleBrazier(floor, zeroAlertList, { x: 8, y: 4 });
    expect(zeroAlertRes.ignitedId).toBe('ok_ar_0');
    expect(zeroAlertRes.braziers[0]?.state).toBe('lit');

    // Crafted 'unlit' brazier inside an unrevealed secret chamber MUST fail closed (never consumed with 0 light)
    const hiddenBrazierList = deepFreeze<readonly SteleBrazierNode[]>([
      { id: 'hidden_secret_brazier', pos: { x: 11, y: 4 }, roomId: 1, state: 'unlit', turnsRemaining: 0, lightRadius: 6, alertRadius: 7 },
    ]);
    const hiddenRes = igniteSteleBrazier(floor, hiddenBrazierList, { x: 11, y: 4 });
    expect(hiddenRes.ignitedId).toBeUndefined();
    expect(hiddenRes.alertedIds).toEqual([]);
    expect(hiddenRes.floor).toBe(floor);
    expect(hiddenRes.braziers).toBe(hiddenBrazierList);

    // Once the secret chamber is revealed, igniting works normally
    const rev = revealSecretRoom(floor, 'secret_fail_closed');
    expect(rev.revealed).toBe(true);
    const revealedRes = igniteSteleBrazier(rev.floor, hiddenBrazierList, { x: 11, y: 4 });
    expect(revealedRes.ignitedId).toBe('hidden_secret_brazier');
    expect(revealedRes.braziers[0]?.state).toBe('lit');
    expect(revealedRes.floor.visible[4 * floor.width + 12]).toBe(true);
  });
});
