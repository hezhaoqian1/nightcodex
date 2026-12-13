import { describe, expect, it, vi } from 'vitest';
import {
  advanceCourtyardHearths,
  applyCourtyardHearthVisibility,
  COURTYARD_HEARTH_EMBER_RADIUS,
  COURTYARD_HEARTH_KINDLED_RADIUS,
  COURTYARD_HEARTH_KINDLED_TURNS,
  COURTYARD_HEARTH_MAX_COUNT,
  createCourtyardHearths,
  findPath,
  generateDungeonFloor,
  getCourtyardHearthLightRadius,
  kindleCourtyardHearth,
  revealSecretRoom,
  updateFloorVisibility,
  validateCourtyardHearths,
  validateDungeonFloor,
  type CourtyardHearthNode,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
  type EncounterNode,
  type Point,
  type Room,
  type SecretRoomNode,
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

function asFloor(value: unknown): DungeonFloor {
  return value as unknown as DungeonFloor;
}

function asHearths(value: unknown): readonly CourtyardHearthNode[] {
  return value as unknown as readonly CourtyardHearthNode[];
}

function asHearth(value: unknown): CourtyardHearthNode {
  return value as unknown as CourtyardHearthNode;
}

function buildCustom1FFloor(options: {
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
  readonly vaults?: DungeonFloor['vaults'];
  readonly altars?: DungeonFloor['altars'];
  readonly eliteTrials?: DungeonFloor['eliteTrials'];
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
    floorIndex: options.floorIndex ?? 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: options.rooms,
    playerPos: options.playerPos,
    stairsPos: options.stairsPos,
    encounters: options.encounters ?? [],
    shrines: options.shrines ?? [],
    ...(options.sanctuaries !== undefined ? { sanctuaries: options.sanctuaries } : {}),
    ...(options.vaults !== undefined ? { vaults: options.vaults } : {}),
    ...(options.altars !== undefined ? { altars: options.altars } : {}),
    ...(options.eliteTrials !== undefined ? { eliteTrials: options.eliteTrials } : {}),
    ...(options.traps !== undefined ? { traps: options.traps } : {}),
    ...(options.secretRooms !== undefined ? { secretRooms: options.secretRooms } : {}),
    visionRadius: options.visionRadius ?? 7,
    visible: new Array<boolean>(width * height).fill(false),
    explored: new Array<boolean>(width * height).fill(false),
  };
  return updateFloorVisibility(base);
}

function makeHostileLengthArrayProxy<T>(
  fakeLength: unknown,
  slot0Value?: T,
  throwAfterReads = 16,
): {
  readonly proxy: readonly T[];
  readonly getIndexReads: () => number;
  readonly getOverflowed: () => boolean;
} {
  let indexReads = 0;
  let overflowed = false;
  const backing: T[] = slot0Value !== undefined ? [slot0Value] : [];
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      if (prop === 'length') {
        return fakeLength;
      }
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        indexReads += 1;
        if (indexReads > throwAfterReads) {
          overflowed = true;
          throw new Error(`hostile-length-runaway:${String(fakeLength)}`);
        }
        return prop === '0' ? slot0Value : undefined;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    proxy,
    getIndexReads: () => indexReads,
    getOverflowed: () => overflowed,
  };
}

function instrumentOwnProps<T extends object>(
  source: T,
  keys: readonly (keyof T)[],
  throwOnSecondRead = false,
): {
  readonly obj: T;
  readonly counts: Record<string, number>;
  readonly disarmThrow: () => void;
} {
  let armed = throwOnSecondRead;
  const counts: Record<string, number> = {};
  const clone: Record<string, unknown> = {
    ...(source as unknown as Record<string, unknown>),
  };
  for (const key of keys) {
    const k = String(key);
    counts[k] = 0;
    const val = (source as unknown as Record<string, unknown>)[k];
    Object.defineProperty(clone, k, {
      configurable: true,
      enumerable: true,
      get(): unknown {
        counts[k] = (counts[k] ?? 0) + 1;
        if (armed && (counts[k] ?? 0) >= 2) {
          throw new Error(`unexpected second read of ${k}`);
        }
        return val;
      },
    });
  }
  return {
    obj: clone as unknown as T,
    counts,
    disarmThrow: () => {
      armed = false;
    },
  };
}

function withThrowingProp(
  base: DungeonFloor,
  prop: string,
  message = `throwing floor.${prop}`,
): DungeonFloor {
  const copy: Record<string, unknown> = { ...base };
  Object.defineProperty(copy, prop, {
    configurable: true,
    enumerable: true,
    get() {
      throw new Error(message);
    },
  });
  return asFloor(copy);
}

function makeTrackedPoint(
  pt: Point,
  flipOnSecondX?: number,
): {
  readonly point: Point;
  readonly getReads: () => { readonly x: number; readonly y: number };
} {
  let xReads = 0;
  let yReads = 0;
  const point = {
    get x(): number {
      xReads += 1;
      if (flipOnSecondX !== undefined && xReads >= 2) {
        return flipOnSecondX;
      }
      return pt.x;
    },
    get y(): number {
      yReads += 1;
      return pt.y;
    },
  };
  return {
    point,
    getReads: () => ({ x: xReads, y: yReads }),
  };
}

describe('1. 1F Courtyard Hearths (残灯石炉) — Constants, Floor Gating & 100-Seed Sweep', () => {
  it('exports canonical constants matching 1F Courtyard Hearth specification', () => {
    expect(COURTYARD_HEARTH_KINDLED_RADIUS).toBe(5);
    expect(COURTYARD_HEARTH_EMBER_RADIUS).toBe(2);
    expect(COURTYARD_HEARTH_KINDLED_TURNS).toBe(8);
    expect(COURTYARD_HEARTH_MAX_COUNT).toBe(3);
  });

  it('places 0 hearths on 2F, 3F, 4F, and 5F across generated floors', () => {
    for (const floorIndex of [2, 3, 4, 5] as const) {
      for (let seed = 201; seed <= 210; seed++) {
        const floor = deepFreeze(
          generateDungeonFloor(createTestRng(seed), {
            width: 44,
            height: 28,
            floorIndex,
            useFloorProfile: true,
            ...ALL_SIX_FLAGS,
          }),
        );
        const hearths = createCourtyardHearths(floor);
        expect(
          hearths,
          `floorIndex=${floorIndex} seed=${seed} must have 0 hearths`,
        ).toEqual([]);
        expect(validateCourtyardHearths(floor, hearths).ok).toBe(true);
      }
    }
  });

  it('passes 100-seed 1F generation sweep: 2-3 hearths, 100% validateCourtyardHearths pass, 0 RNG drift, determinism, room-order invariance, and encounter margin >= 2', () => {
    let twoToThreeCount = 0;

    for (let i = 0; i < 100; i++) {
      const seed = 10000 + i * 41 + 7;

      // Verify zero RNG drift: generating floor twice produces bit-identical output before & after createCourtyardHearths
      const floorA = deepFreeze(
        generateDungeonFloor(createTestRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 1,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        }),
      );
      const floorB = deepFreeze(
        generateDungeonFloor(createTestRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 1,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        }),
      );
      expect(floorA).toEqual(floorB);
      expect(validateDungeonFloor(floorA).ok, `seed=${seed} base floor valid`).toBe(true);

      const hearths = createCourtyardHearths(floorA);
      // 100% deterministic repeat
      expect(createCourtyardHearths(floorA)).toEqual(hearths);

      // Strictly room-order permutation invariant (reversed & rotated room arrays)
      const reversedFloor = deepFreeze({
        ...floorA,
        rooms: [...floorA.rooms].reverse(),
      });
      const rotatedRooms =
        floorA.rooms.length > 2
          ? [...floorA.rooms.slice(2), ...floorA.rooms.slice(0, 2)]
          : [...floorA.rooms];
      const rotatedFloor = deepFreeze({
        ...floorA,
        rooms: rotatedRooms,
      });
      expect(createCourtyardHearths(reversedFloor)).toEqual(hearths);
      expect(createCourtyardHearths(rotatedFloor)).toEqual(hearths);

      expect(hearths.length).toBeGreaterThanOrEqual(2);
      expect(hearths.length).toBeLessThanOrEqual(COURTYARD_HEARTH_MAX_COUNT);
      if (hearths.length >= 2 && hearths.length <= 3) {
        twoToThreeCount += 1;
      }

      // 100% pass standalone validator
      const validation = validateCourtyardHearths(floorA, hearths);
      expect(
        validation.ok,
        `seed=${seed} validateCourtyardHearths errors: ${validation.errors.join('; ')}`,
      ).toBe(true);
      expect(validation.hearthCount).toBe(hearths.length);
      expect(validation.dimCount).toBe(hearths.length);
      expect(validation.kindledCount).toBe(0);
      expect(validation.emberCount).toBe(0);

      const seenRooms = new Set<number>();
      for (let hIdx = 0; hIdx < hearths.length; hIdx++) {
        const h = hearths[hIdx];
        expect(h).toBeDefined();
        if (h === undefined) continue;

        expect(h.id).toBe(`courtyard_hearth_f1_${hIdx}`);
        expect(h.state).toBe('dim');
        expect(h.turnsRemaining).toBe(0);
        expect(h.kindledRadius).toBe(COURTYARD_HEARTH_KINDLED_RADIUS);
        expect(h.emberRadius).toBe(COURTYARD_HEARTH_EMBER_RADIUS);
        expect(getCourtyardHearthLightRadius(h)).toBe(0);
        expect(seenRooms.has(h.roomId)).toBe(false);
        seenRooms.add(h.roomId);

        // Canonical spatial ordering: pos.y || pos.x || roomId
        if (hIdx > 0) {
          const prev = hearths[hIdx - 1];
          if (prev !== undefined) {
            const cmp =
              prev.pos.y - h.pos.y ||
              prev.pos.x - h.pos.x ||
              prev.roomId - h.roomId;
            expect(cmp).toBeLessThan(0);
          }
        }

        // Reachable from playerPos
        expect(findPath(floorA, floorA.playerPos, h.pos)).not.toBeNull();

        // Turn-0 encounter margin >= 2 from every unresolved encounter
        for (const enc of floorA.encounters) {
          if (!enc.resolved) {
            expect(
              manhattan(h.pos, enc.pos),
              `seed=${seed} ${h.id} must be manhattan >= 2 from ${enc.id}`,
            ).toBeGreaterThanOrEqual(2);
          }
        }
      }

      // Whenever 3 hearths are placed, pairwise separation must be >= 7
      if (hearths.length === COURTYARD_HEARTH_MAX_COUNT) {
        for (let aIdx = 0; aIdx < hearths.length - 1; aIdx++) {
          const a = hearths[aIdx];
          if (a === undefined) continue;
          for (let bIdx = aIdx + 1; bIdx < hearths.length; bIdx++) {
            const b = hearths[bIdx];
            if (b === undefined) continue;
            expect(
              manhattan(a.pos, b.pos),
              `seed=${seed}: pair (${a.id}, ${b.id}) must have manhattan >= 7`,
            ).toBeGreaterThanOrEqual(7);
          }
        }
      }
    }

    expect(twoToThreeCount).toBe(100);
  });

  it('prefers junction rooms (doorwayCount >= 2) and non-special rooms outside Turn-0 FOV when scoring subsets', () => {
    // 4 well-separated rooms outside Turn-0 FOV (visionRadius=3 from spawn (2,2)):
    // - Room 1 (junction: 2 doorways, normal)
    // - Room 2 (junction: 2 doorways, normal)
    // - Room 3 (junction: 2 doorways, normal)
    // - Room 4 (dead-end leaf: 1 doorway, vault special room)
    const floor = deepFreeze(
      buildCustom1FFloor({
        width: 40,
        height: 24,
        visionRadius: 3,
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 8, y: 1, width: 5, height: 5, center: { x: 10, y: 3 }, kind: 'normal' },
          { id: 2, x: 8, y: 14, width: 5, height: 5, center: { x: 10, y: 16 }, kind: 'normal' },
          { id: 3, x: 22, y: 1, width: 5, height: 5, center: { x: 24, y: 3 }, kind: 'normal' },
          { id: 4, x: 33, y: 14, width: 5, height: 5, center: { x: 35, y: 16 }, kind: 'vault' },
          { id: 5, x: 22, y: 14, width: 5, height: 5, center: { x: 24, y: 16 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          for (let x = 4; x <= 7; x++) setTile(x, 2, 'corridor');
          for (let x = 13; x <= 21; x++) setTile(x, 3, 'corridor');
          for (let y = 6; y <= 13; y++) setTile(10, y, 'corridor');
          for (let x = 13; x <= 21; x++) setTile(x, 16, 'corridor');
          for (let y = 6; y <= 13; y++) setTile(24, y, 'corridor');
          for (let x = 27; x <= 32; x++) setTile(x, 16, 'corridor');
        },
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 24, y: 16 },
        vaults: [{ id: 'vault_r4', pos: { x: 35, y: 16 }, opened: false, alertRadius: 6 }],
      }),
    );

    const hearths = createCourtyardHearths(floor);
    expect(hearths).toHaveLength(3);
    expect(new Set(hearths.map((h) => h.roomId))).toEqual(new Set([1, 2, 3]));
    expect(validateCourtyardHearths(floor, hearths).ok).toBe(true);
  });
});

describe('2. 1F Courtyard Hearths — Lifecycle & Single-Peak Relay ("一火传薪")', () => {
  function makeRelayFloor(): DungeonFloor {
    return deepFreeze(
      buildCustom1FFloor({
        width: 34,
        height: 11,
        visionRadius: 3,
        rooms: [
          { id: 0, x: 1, y: 3, width: 4, height: 5, center: { x: 2, y: 5 }, kind: 'spawn' },
          { id: 1, x: 8, y: 3, width: 5, height: 5, center: { x: 10, y: 5 }, kind: 'normal' },
          { id: 2, x: 18, y: 3, width: 5, height: 5, center: { x: 20, y: 5 }, kind: 'normal' },
          { id: 3, x: 28, y: 3, width: 4, height: 5, center: { x: 29, y: 5 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          for (let x = 5; x <= 7; x++) setTile(x, 5, 'corridor');
          for (let x = 13; x <= 17; x++) setTile(x, 5, 'corridor');
          for (let x = 23; x <= 27; x++) setTile(x, 5, 'corridor');
        },
        playerPos: { x: 2, y: 5 },
        stairsPos: { x: 29, y: 5 },
        encounters: [
          {
            id: 'enc_near_hearth1',
            speciesId: 'wild_seal_01',
            pos: { x: 12, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
        ],
      }),
    );
  }

  it('transitions dim -> kindled (8t, r=5, 0 aggro pull) -> embers (permanent r=2) and maintains advanceCourtyardHearths reference equality when idle', () => {
    const floor = makeRelayFloor();
    const initial = deepFreeze(createCourtyardHearths(floor));
    expect(initial).toHaveLength(2);
    const h0 = initial[0];
    const h1 = initial[1];
    expect(h0).toBeDefined();
    expect(h1).toBeDefined();
    if (h0 === undefined || h1 === undefined) return;

    // Idle no-op: reference equality preserved when all hearths are 'dim'
    expect(advanceCourtyardHearths(initial)).toBe(initial);
    expect(applyCourtyardHearthVisibility(floor, initial)).toBe(floor);

    // Kindle h0
    const r0 = kindleCourtyardHearth(floor, initial, h0.pos);
    expect(r0.kindledId).toBe(h0.id);
    expect(r0.bankedId).toBeUndefined();
    expect(r0.newlyRevealedTiles).toBeGreaterThan(0);
    expect(r0.revealedCrackedWallIds).toEqual([]);
    expect(r0.hearths[0]?.state).toBe('kindled');
    expect(r0.hearths[0]?.turnsRemaining).toBe(COURTYARD_HEARTH_KINDLED_TURNS);
    expect(getCourtyardHearthLightRadius(r0.hearths[0] as CourtyardHearthNode)).toBe(5);
    expect(r0.hearths[1]?.state).toBe('dim');
    expect(validateCourtyardHearths(r0.floor, r0.hearths).ok).toBe(true);

    // Zero aggro pull: nearby idle encounter stays strictly 'idle'!
    expect(r0.floor.encounters).toEqual(floor.encounters);
    expect(r0.floor.encounters[0]?.aiState).toBe('idle');

    // Idempotent no-op when re-stepping onto an already-'kindled' hearth
    const reStepKindled = kindleCourtyardHearth(r0.floor, r0.hearths, h0.pos);
    expect(reStepKindled.kindledId).toBeUndefined();
    expect(reStepKindled.bankedId).toBeUndefined();
    expect(reStepKindled.newlyRevealedTiles).toBe(0);
    expect(reStepKindled.revealedCrackedWallIds).toEqual([]);
    expect(reStepKindled.floor).toBe(r0.floor);
    expect(reStepKindled.hearths).toBe(r0.hearths);

    // Advance 7 turns: 8 -> 7 -> ... -> 1 (still kindled, r=5)
    let cur = r0.hearths;
    for (let expected = 7; expected >= 1; expected--) {
      const next = advanceCourtyardHearths(cur);
      expect(next).not.toBe(cur);
      expect(next[0]?.state).toBe('kindled');
      expect(next[0]?.turnsRemaining).toBe(expected);
      expect(getCourtyardHearthLightRadius(next[0] as CourtyardHearthNode)).toBe(5);
      cur = next;
    }

    // 8th turn: 1 -> 0 ('embers', permanent r=2)
    const embered = advanceCourtyardHearths(cur);
    expect(embered[0]?.state).toBe('embers');
    expect(embered[0]?.turnsRemaining).toBe(0);
    expect(getCourtyardHearthLightRadius(embered[0] as CourtyardHearthNode)).toBe(2);
    expect(validateCourtyardHearths(r0.floor, embered).ok).toBe(true);

    // Idle no-op when all hearths are 'dim' / 'embers': exact reference equality!
    expect(advanceCourtyardHearths(embered)).toBe(embered);

    // Idempotent no-op when re-stepping onto an 'embers' hearth
    const reStepEmbers = kindleCourtyardHearth(r0.floor, embered, h0.pos);
    expect(reStepEmbers.kindledId).toBeUndefined();
    expect(reStepEmbers.bankedId).toBeUndefined();
    expect(reStepEmbers.newlyRevealedTiles).toBe(0);
    expect(reStepEmbers.floor).toBe(r0.floor);
    expect(reStepEmbers.hearths).toBe(embered);
  });

  it('atomically banks an earlier kindled hearth into embers (turnsRemaining=0, sets bankedId) when kindling a second dim hearth', () => {
    const floor = makeRelayFloor();
    const initial = deepFreeze(createCourtyardHearths(floor));
    const h0 = initial[0];
    const h1 = initial[1];
    expect(h0).toBeDefined();
    expect(h1).toBeDefined();
    if (h0 === undefined || h1 === undefined) return;

    // Kindle h0, advance 2 turns -> h0 has turnsRemaining=6
    const r0 = kindleCourtyardHearth(floor, initial, h0.pos);
    const after2 = advanceCourtyardHearths(advanceCourtyardHearths(r0.hearths));
    expect(after2[0]?.state).toBe('kindled');
    expect(after2[0]?.turnsRemaining).toBe(6);

    // Now kindle h1 while h0 is still kindled -> h0 atomically banks to 'embers' (0t, r=2)!
    const r1 = kindleCourtyardHearth(r0.floor, after2, h1.pos);
    expect(r1.kindledId).toBe(h1.id);
    expect(r1.bankedId).toBe(h0.id);
    expect(r1.hearths[0]?.state).toBe('embers');
    expect(r1.hearths[0]?.turnsRemaining).toBe(0);
    expect(r1.hearths[1]?.state).toBe('kindled');
    expect(r1.hearths[1]?.turnsRemaining).toBe(COURTYARD_HEARTH_KINDLED_TURNS);

    // Validator accepts single-peak state (kindledCount=1, emberCount=1)
    const val = validateCourtyardHearths(r1.floor, r1.hearths);
    expect(val.ok).toBe(true);
    expect(val.kindledCount).toBe(1);
    expect(val.emberCount).toBe(1);

    // Visibility immediately reflects h0 dropped to emberRadius=2 while h1 shines at kindledRadius=5:
    // Both h0=(10,5) and h1=(20,5) sit on y=5 along the main corridor.
    // Tile (14,5) is at distance 4 from h0 (outside player's r=3, outside h0's new emberRadius=2,
    // outside h1's kindledRadius=5 since dist=6) -> was visible when h0 was kindled, now drops to visible=false while staying explored=true!
    const dist4FromH0X = h0.pos.x + 4;
    const dist4Idx = h0.pos.y * floor.width + dist4FromH0X;
    expect(manhattan({ x: dist4FromH0X, y: h0.pos.y }, h1.pos)).toBeGreaterThan(5);
    expect(r0.floor.visible[dist4Idx]).toBe(true);
    expect(r1.floor.visible[dist4Idx]).toBe(false);
    expect(r1.floor.explored[dist4Idx]).toBe(true);
    // Tile at distance 2 from banked h0 remains permanently visible via emberRadius=2!
    const dist2FromH0Idx = h0.pos.y * floor.width + (h0.pos.x + 2);
    expect(r1.floor.visible[dist2FromH0Idx]).toBe(true);
    // Tile at distance 4 from newly kindled h1 is now visible via kindledRadius=5!
    const dist4FromH1Idx = h1.pos.y * floor.width + (h1.pos.x - 4);
    expect(r1.floor.visible[dist4FromH1Idx]).toBe(true);
  });

  it('degrades gracefully on 0/1/2 eligible rooms and collapses 3->2 when no triple achieves pairwise separation >= 7', () => {
    // 0 eligible rooms (spawn + stairs only)
    const zeroRoomFloor = deepFreeze(
      buildCustom1FFloor({
        width: 22,
        height: 11,
        rooms: [
          { id: 0, x: 1, y: 3, width: 4, height: 5, center: { x: 2, y: 5 }, kind: 'spawn' },
          { id: 1, x: 15, y: 3, width: 5, height: 5, center: { x: 17, y: 5 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          for (let x = 5; x <= 14; x++) setTile(x, 5, 'corridor');
        },
        playerPos: { x: 2, y: 5 },
        stairsPos: { x: 17, y: 5 },
      }),
    );
    expect(createCourtyardHearths(zeroRoomFloor)).toEqual([]);
    expect(validateCourtyardHearths(zeroRoomFloor, []).ok).toBe(true);

    // 3 close eligible rooms where max pairwise distance < 7 -> collapses cleanly from 3 to 2
    const closeThreeFloor = deepFreeze(
      buildCustom1FFloor({
        width: 26,
        height: 16,
        visionRadius: 2,
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 8, y: 1, width: 4, height: 4, center: { x: 9, y: 2 }, kind: 'normal' },
          { id: 2, x: 13, y: 1, width: 4, height: 4, center: { x: 14, y: 2 }, kind: 'normal' },
          { id: 3, x: 8, y: 6, width: 4, height: 4, center: { x: 9, y: 7 }, kind: 'normal' },
          { id: 4, x: 19, y: 10, width: 5, height: 4, center: { x: 21, y: 12 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          for (let x = 4; x <= 7; x++) setTile(x, 2, 'corridor');
          setTile(12, 2, 'corridor');
          setTile(9, 5, 'corridor');
          for (let x = 12; x <= 18; x++) setTile(x, 8, 'corridor');
          for (let y = 8; y <= 11; y++) setTile(18, y, 'corridor');
        },
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 21, y: 12 },
      }),
    );
    const collapsed = createCourtyardHearths(closeThreeFloor);
    expect(collapsed).toHaveLength(2);
    expect(validateCourtyardHearths(closeThreeFloor, collapsed).ok).toBe(true);
  });
});

describe('3. 1F Courtyard Hearths — Visibility Union, Expired Fallback & Secret-Room Zero-Leak', () => {
  it('unions player + kindled (r=5) + embers (r=2), falls back expired kindled to emberRadius, tracks newlyRevealedTiles and revealedCrackedWallIds without leaking chamberTiles', () => {
    const secretRoom: SecretRoomNode = {
      id: 'secret_f1_east',
      crackedWallPos: { x: 15, y: 5 },
      pos: { x: 17, y: 5 },
      chamberTiles: [
        { x: 16, y: 5 },
        { x: 17, y: 5 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    const floor = deepFreeze(
      buildCustom1FFloor({
        width: 24,
        height: 11,
        visionRadius: 2,
        rooms: [
          { id: 0, x: 1, y: 3, width: 4, height: 5, center: { x: 2, y: 5 }, kind: 'spawn' },
          { id: 1, x: 7, y: 3, width: 8, height: 5, center: { x: 11, y: 5 }, kind: 'normal' },
          { id: 2, x: 19, y: 3, width: 4, height: 5, center: { x: 20, y: 5 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          setTile(5, 5, 'corridor');
          setTile(6, 5, 'corridor');
          // Carve sealed secret chamber behind crackedWallPos (15, 5)
          setTile(16, 5, 'floor');
          setTile(17, 5, 'floor');
          // Bypass corridor North to stairs
          for (let x = 11; x <= 20; x++) setTile(x, 1, 'corridor');
          setTile(11, 2, 'corridor');
          setTile(20, 2, 'corridor');
        },
        playerPos: { x: 2, y: 5 },
        stairsPos: { x: 20, y: 5 },
        secretRooms: [secretRoom],
      }),
    );

    const hearth: CourtyardHearthNode = deepFreeze({
      id: 'courtyard_hearth_f1_0',
      pos: { x: 11, y: 5 },
      roomId: 1,
      state: 'dim',
      turnsRemaining: 0,
      kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
      emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
    });
    const hearths = deepFreeze([hearth]);

    const crackedIdx = 5 * floor.width + 15;
    const chamber1Idx = 5 * floor.width + 16;
    const chamber2Idx = 5 * floor.width + 17;

    expect(floor.visible[crackedIdx]).toBe(false);
    expect(floor.explored[crackedIdx]).toBe(false);
    expect(floor.visible[chamber1Idx]).toBe(false);
    expect(floor.visible[chamber2Idx]).toBe(false);

    const beforeExplored = floor.explored.filter(Boolean).length;
    const kindled = kindleCourtyardHearth(floor, hearths, hearth.pos);
    const afterExplored = kindled.floor.explored.filter(Boolean).length;

    expect(kindled.kindledId).toBe(hearth.id);
    expect(kindled.newlyRevealedTiles).toBe(afterExplored - beforeExplored);
    expect(kindled.newlyRevealedTiles).toBeGreaterThan(0);

    // Main-side crackedWallPos (distance 4 from hearth at (11,5)) is revealed & reported in telemetry
    expect(kindled.revealedCrackedWallIds).toEqual(['secret_f1_east']);
    expect(kindled.floor.visible[crackedIdx]).toBe(true);
    expect(kindled.floor.explored[crackedIdx]).toBe(true);

    // Interior chamberTiles stay strictly false!
    expect(kindled.floor.visible[chamber1Idx]).toBe(false);
    expect(kindled.floor.explored[chamber1Idx]).toBe(false);
    expect(kindled.floor.visible[chamber2Idx]).toBe(false);
    expect(kindled.floor.explored[chamber2Idx]).toBe(false);

    // Idempotent applyCourtyardHearthVisibility returns exact reference
    expect(applyCourtyardHearthVisibility(kindled.floor, kindled.hearths)).toBe(kindled.floor);

    // Expired kindled (state: 'kindled', turnsRemaining: 0) falls back to emberRadius = 2!
    const expiredKindled: readonly CourtyardHearthNode[] = deepFreeze([
      { ...hearth, state: 'kindled', turnsRemaining: 0 },
    ]);
    expect(getCourtyardHearthLightRadius(expiredKindled[0] as CourtyardHearthNode)).toBe(2);
    const expiredFloor = applyCourtyardHearthVisibility(floor, expiredKindled);
    // Distance 2 from (11,5) -> (13,5) is visible via emberRadius=2
    expect(expiredFloor.visible[5 * floor.width + 13]).toBe(true);
    // Distance 4 from (11,5) -> (15,5) is NOT visible once expired to emberRadius=2
    expect(expiredFloor.visible[crackedIdx]).toBe(false);

    // Crafted hearth placed inside unrevealed secret chamber MUST fail closed for BOTH visibility and kindling!
    const rogueDim: readonly CourtyardHearthNode[] = deepFreeze([
      {
        id: 'rogue_secret_hearth',
        pos: { x: 16, y: 5 },
        roomId: 1,
        state: 'dim',
        turnsRemaining: 0,
        kindledRadius: 5,
        emberRadius: 2,
      },
    ]);
    const rogueKindle = kindleCourtyardHearth(floor, rogueDim, { x: 16, y: 5 });
    expect(rogueKindle.kindledId).toBeUndefined();
    expect(rogueKindle.newlyRevealedTiles).toBe(0);
    expect(rogueKindle.revealedCrackedWallIds).toEqual([]);
    expect(rogueKindle.floor).toBe(floor);
    expect(rogueKindle.hearths).toBe(rogueDim);

    const rogueLit: readonly CourtyardHearthNode[] = deepFreeze([
      { ...rogueDim[0] as CourtyardHearthNode, state: 'kindled', turnsRemaining: 8 },
    ]);
    const maskedFloor = applyCourtyardHearthVisibility(floor, rogueLit);
    expect(maskedFloor.visible[chamber1Idx]).toBe(false);
    expect(maskedFloor.explored[chamber1Idx]).toBe(false);
    expect(maskedFloor.visible[chamber2Idx]).toBe(false);
    expect(maskedFloor.explored[chamber2Idx]).toBe(false);

    // After revealSecretRoom, chamber tiles become visible normally
    const rev = revealSecretRoom(floor, 'secret_f1_east');
    expect(rev.revealed).toBe(true);
    const revealedVis = applyCourtyardHearthVisibility(rev.floor, kindled.hearths);
    expect(revealedVis.visible[chamber1Idx]).toBe(true);
  });

  it('sorts and deduplicates revealedCrackedWallIds deterministically when multiple unrevealed cracked walls are lit', () => {
    const secretB: SecretRoomNode = {
      id: 'secret_z_north',
      crackedWallPos: { x: 10, y: 2 },
      pos: { x: 10, y: 1 },
      chamberTiles: [{ x: 10, y: 1 }],
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };
    const secretA: SecretRoomNode = {
      id: 'secret_a_south',
      crackedWallPos: { x: 10, y: 8 },
      pos: { x: 10, y: 9 },
      chamberTiles: [{ x: 10, y: 9 }],
      kind: 'shrine_alcove',
      revealed: false,
      claimed: false,
    };
    const secretDuplicate: SecretRoomNode = {
      ...secretA,
      crackedWallPos: { x: 11, y: 8 },
    };

    const floor = deepFreeze(
      buildCustom1FFloor({
        width: 22,
        height: 11,
        visionRadius: 2,
        rooms: [
          { id: 0, x: 1, y: 3, width: 4, height: 5, center: { x: 2, y: 5 }, kind: 'spawn' },
          { id: 1, x: 7, y: 3, width: 7, height: 5, center: { x: 10, y: 5 }, kind: 'normal' },
          { id: 2, x: 16, y: 3, width: 4, height: 5, center: { x: 17, y: 5 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          setTile(5, 5, 'corridor');
          setTile(6, 5, 'corridor');
          setTile(14, 5, 'corridor');
          setTile(15, 5, 'corridor');
          setTile(10, 1, 'floor');
          setTile(10, 9, 'floor');
        },
        playerPos: { x: 2, y: 5 },
        stairsPos: { x: 17, y: 5 },
        secretRooms: [secretB, secretA, secretDuplicate],
      }),
    );

    const hearth: CourtyardHearthNode = {
      id: 'courtyard_hearth_f1_0',
      pos: { x: 10, y: 5 },
      roomId: 1,
      state: 'dim',
      turnsRemaining: 0,
      kindledRadius: 5,
      emberRadius: 2,
    };
    const res = kindleCourtyardHearth(floor, [hearth], hearth.pos);
    expect(res.revealedCrackedWallIds).toEqual(['secret_a_south', 'secret_z_north']);
    // Unrevealed chamber interiors stay dark
    expect(res.floor.visible[1 * floor.width + 10]).toBe(false);
    expect(res.floor.visible[9 * floor.width + 10]).toBe(false);
  });
});

describe('4. 1F Courtyard Hearths — Bottleneck, Doorway, Encounter-Margin & Comprehensive Validator Rules', () => {
  function makeValidationFloor(): DungeonFloor {
    // Room 1: x=7..13, y=3..7 with two pillars at (10,4) and (10,6) so (10,5) is a 1-tile local pinch/bottleneck!
    return buildCustom1FFloor({
      width: 24,
      height: 11,
      rooms: [
        { id: 0, x: 1, y: 3, width: 4, height: 5, center: { x: 2, y: 5 }, kind: 'spawn' },
        { id: 1, x: 7, y: 3, width: 7, height: 5, center: { x: 10, y: 5 }, kind: 'normal' },
        { id: 2, x: 17, y: 3, width: 5, height: 5, center: { x: 19, y: 5 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        setTile(5, 5, 'corridor');
        setTile(6, 5, 'corridor');
        setTile(14, 5, 'corridor');
        setTile(15, 5, 'corridor');
        setTile(16, 5, 'corridor');
        // Two vertical pillars pinching (10, 5)
        setTile(10, 4, 'wall');
        setTile(10, 6, 'wall');
        // Disconnected floor pocket at (19, 9) for unreachability test
        setTile(19, 9, 'floor');
      },
      playerPos: { x: 2, y: 5 },
      stairsPos: { x: 19, y: 5 },
      shrines: [{ id: 'sh_1', pos: { x: 8, y: 3 }, claimed: false }],
      sanctuaries: [{ id: 'sa_1', pos: { x: 9, y: 3 }, used: false }],
      vaults: [{ id: 'va_1', pos: { x: 11, y: 3 }, opened: false, alertRadius: 6 }],
      altars: [{ id: 'al_1', pos: { x: 12, y: 3 }, kind: 'vitality_pact', used: false, hpCostPct: 15 }],
      eliteTrials: [{ id: 'et_1', pos: { x: 13, y: 3 }, kind: 'iron_gauntlet', rewardKind: 'rare_relic', resolved: false }],
      traps: [{ id: 'tr_1', pos: { x: 8, y: 7 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true }],
      secretRooms: [
        {
          id: 'sr_1',
          crackedWallPos: { x: 9, y: 8 },
          pos: { x: 9, y: 9 },
          chamberTiles: [{ x: 9, y: 9 }],
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
      ],
      encounters: [
        {
          id: 'enc_live',
          speciesId: 'wild_seal_01',
          pos: { x: 12, y: 7 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
        {
          id: 'enc_dead',
          speciesId: 'wild_seal_01',
          pos: { x: 8, y: 5 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: true,
        },
      ],
    });
  }

  it('createCourtyardHearths strictly rejects 1-tile local bottlenecks, doorways, secret-entry tiles, and tiles within manhattan < 2 of unresolved encounters', () => {
    const floor = deepFreeze(makeValidationFloor());
    const hearths = createCourtyardHearths(floor);
    expect(hearths).toHaveLength(1);
    const h = hearths[0];
    expect(h).toBeDefined();
    if (h === undefined) return;

    // Must NOT pick bottleneck center (10, 5), doorway (7, 5) or (13, 5), secret-entry-adjacent (9, 7), or encounter-adjacent to (12, 7)
    expect(h.pos).not.toEqual({ x: 10, y: 5 });
    expect(h.pos).not.toEqual({ x: 7, y: 5 });
    expect(h.pos).not.toEqual({ x: 13, y: 5 });
    expect(h.pos).not.toEqual({ x: 9, y: 7 });
    expect(manhattan(h.pos, { x: 12, y: 7 })).toBeGreaterThanOrEqual(2);
    expect(validateCourtyardHearths(floor, hearths).ok).toBe(true);
  });

  it('validateCourtyardHearths enforces every positive and negative invariant, including mid-run playerPos === hearth.pos', () => {
    const floor = makeValidationFloor();
    const validHearth: CourtyardHearthNode = {
      id: 'courtyard_hearth_f1_0',
      pos: { x: 9, y: 4 },
      roomId: 1,
      state: 'dim',
      turnsRemaining: 0,
      kindledRadius: 5,
      emberRadius: 2,
    };

    // Positive baselines: dim, kindled (1..8), embers, mid-run playerPos === hearth.pos, overlap with resolved encounter
    expect(validateCourtyardHearths(floor, [validHearth]).ok).toBe(true);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, state: 'kindled', turnsRemaining: 1 },
      ]).ok,
    ).toBe(true);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, state: 'kindled', turnsRemaining: 8 },
      ]).ok,
    ).toBe(true);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, state: 'embers', turnsRemaining: 0 },
      ]).ok,
    ).toBe(true);
    expect(
      validateCourtyardHearths(
        { ...floor, playerPos: { x: 9, y: 4 } },
        [validHearth],
      ).ok,
    ).toBe(true);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, pos: { x: 8, y: 5 } }, // overlaps RESOLVED encounter enc_dead -> allowed
      ]).ok,
    ).toBe(true);

    // Negative: non-1F with >= 1 hearth
    expect(validateCourtyardHearths({ ...floor, floorIndex: 2 }, [validHearth]).ok).toBe(false);
    expect(validateCourtyardHearths({ ...floor, floorIndex: 2 }, []).ok).toBe(true);

    // Negative: count > 3
    const fourHearths: readonly CourtyardHearthNode[] = [
      { ...validHearth, id: 'h0', pos: { x: 8, y: 4 } },
      { ...validHearth, id: 'h1', pos: { x: 9, y: 4 } },
      { ...validHearth, id: 'h2', pos: { x: 8, y: 5 } },
      { ...validHearth, id: 'h3', pos: { x: 8, y: 6 } },
    ];
    expect(validateCourtyardHearths(floor, fourHearths).ok).toBe(false);

    // Negative: kindledCount > 1
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, id: 'h0', pos: { x: 8, y: 4 }, state: 'kindled', turnsRemaining: 5 },
        { ...validHearth, id: 'h1', pos: { x: 9, y: 4 }, state: 'kindled', turnsRemaining: 4 },
      ]).ok,
    ).toBe(false);

    // Negative: empty id & duplicate id & duplicate (x, y)
    expect(validateCourtyardHearths(floor, [{ ...validHearth, id: '' }]).ok).toBe(false);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, id: 'dup', pos: { x: 8, y: 4 } },
        { ...validHearth, id: 'dup', pos: { x: 9, y: 4 } },
      ]).ok,
    ).toBe(false);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, id: 'h0', pos: { x: 9, y: 4 } },
        { ...validHearth, id: 'h1', pos: { x: 9, y: 4 } },
      ]).ok,
    ).toBe(false);

    // Negative: invalid state, turnsRemaining, radii
    expect(
      validateCourtyardHearths(floor, [
        asHearth({ ...validHearth, state: 'lit' }),
      ]).ok,
    ).toBe(false);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, state: 'dim', turnsRemaining: 1 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, state: 'embers', turnsRemaining: 2 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, state: 'kindled', turnsRemaining: 0 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, state: 'kindled', turnsRemaining: 9 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, state: 'kindled', turnsRemaining: 3.5 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, emberRadius: 0 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, kindledRadius: 2, emberRadius: 2 },
      ]).ok,
    ).toBe(false);
    expect(
      validateCourtyardHearths(floor, [
        { ...validHearth, kindledRadius: 2, emberRadius: 3 },
      ]).ok,
    ).toBe(false);

    // Negative: non-floor tile (wall, corridor, stairs_down) & OOB
    expect(validateCourtyardHearths(floor, [{ ...validHearth, pos: { x: 10, y: 4 } }]).ok).toBe(false);
    expect(validateCourtyardHearths(floor, [{ ...validHearth, pos: { x: 5, y: 5 } }]).ok).toBe(false);
    expect(validateCourtyardHearths(floor, [{ ...validHearth, pos: { x: 19, y: 5 }, roomId: 2 }]).ok).toBe(false);
    expect(validateCourtyardHearths(floor, [{ ...validHearth, pos: { x: -1, y: 5 } }]).ok).toBe(false);

    // Negative: spawn room, stairs room, wrong/missing roomId
    expect(validateCourtyardHearths(floor, [{ ...validHearth, pos: { x: 3, y: 4 }, roomId: 0 }]).ok).toBe(false);
    expect(validateCourtyardHearths(floor, [{ ...validHearth, pos: { x: 18, y: 4 }, roomId: 2 }]).ok).toBe(false);
    expect(validateCourtyardHearths(floor, [{ ...validHearth, roomId: 99 }]).ok).toBe(false);

    // Negative: doorway tile (7, 5) & secret-entry-adjacent tile (9, 7)
    expect(validateCourtyardHearths(floor, [{ ...validHearth, pos: { x: 7, y: 5 } }]).ok).toBe(false);
    expect(validateCourtyardHearths(floor, [{ ...validHearth, pos: { x: 9, y: 7 } }]).ok).toBe(false);

    // Negative: 1-tile local pinch/bottleneck (10, 5) between pillars (10, 4) and (10, 6), AND pinch entry (9, 5) whose NE/SE are pillars
    expect(validateCourtyardHearths(floor, [{ ...validHearth, pos: { x: 10, y: 5 } }]).ok).toBe(false);
    expect(validateCourtyardHearths(floor, [{ ...validHearth, pos: { x: 9, y: 5 } }]).ok).toBe(false);

    // Negative: stairsPos overlap even when tile is crafted 'floor'
    expect(
      validateCourtyardHearths(
        { ...floor, stairsPos: { x: 9, y: 4 } },
        [validHearth],
      ).ok,
    ).toBe(false);

    // Negative: unreachable floor tile
    const unreachableFloor: DungeonFloor = {
      ...floor,
      rooms: [
        ...floor.rooms,
        { id: 3, x: 18, y: 8, width: 3, height: 2, center: { x: 19, y: 9 }, kind: 'normal' },
      ],
    };
    expect(
      validateCourtyardHearths(unreachableFloor, [
        { ...validHearth, pos: { x: 19, y: 9 }, roomId: 3 },
      ]).ok,
    ).toBe(false);

    // Negative: overlap with shrine, sanctuary, vault, altar, eliteTrial, trap, secretRoom, unresolved encounter
    const overlapPositions: readonly Point[] = [
      { x: 8, y: 3 },  // shrine
      { x: 9, y: 3 },  // sanctuary
      { x: 11, y: 3 }, // vault
      { x: 12, y: 3 }, // altar
      { x: 13, y: 3 }, // eliteTrial
      { x: 8, y: 7 },  // trap
      { x: 9, y: 8 },  // secret crackedWallPos
      { x: 9, y: 9 },  // secret chamberTiles/pos
      { x: 12, y: 7 }, // unresolved encounter
    ];
    for (const pos of overlapPositions) {
      expect(
        validateCourtyardHearths(floor, [{ ...validHearth, pos }]).ok,
        `overlap at (${pos.x}, ${pos.y}) must fail validation`,
      ).toBe(false);
    }
  });
});

describe('5. 1F Courtyard Hearths — Adversarial R35–R38 Hardening (Proxies, TOCTOU, __proto__, Zero Object.keys)', () => {
  const HOSTILE_FLOOR_PROPS = [
    'floorIndex',
    'playerPos',
    'rooms',
    'encounters',
    'secretRooms',
    'stairsPos',
    'traps',
    'shrines',
    'sanctuaries',
    'vaults',
    'altars',
    'eliteTrials',
    'visible',
    'explored',
    'visionRadius',
  ] as const;

  function makeSynthetic1FFloor(): {
    readonly floor: DungeonFloor;
    readonly hearths: readonly CourtyardHearthNode[];
  } {
    const floor = buildCustom1FFloor({
      width: 24,
      height: 9,
      visionRadius: 2,
      rooms: [
        { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
        { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
        { id: 2, x: 14, y: 2, width: 5, height: 5, center: { x: 16, y: 4 }, kind: 'normal' },
        { id: 3, x: 20, y: 2, width: 3, height: 5, center: { x: 21, y: 4 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        setTile(5, 4, 'corridor');
        setTile(6, 4, 'corridor');
        setTile(12, 4, 'corridor');
        setTile(13, 4, 'corridor');
        setTile(19, 4, 'corridor');
      },
      playerPos: { x: 2, y: 4 },
      stairsPos: { x: 21, y: 4 },
    });
    const hearths = createCourtyardHearths(floor);
    return { floor, hearths };
  }

  it('rejects 0x100000000 and MAX_SAFE_INTEGER hostile length Proxies with strictly 0 indexed reads across all entry points', () => {
    const { floor, hearths } = makeSynthetic1FFloor();
    const h0 = hearths[0] as CourtyardHearthNode;

    for (const fakeLen of [0x100000000, Number.MAX_SAFE_INTEGER, Infinity, -1, 1.5, '5'] as const) {
      // hearths Proxy on applyCourtyardHearthVisibility, kindleCourtyardHearth, advanceCourtyardHearths, validateCourtyardHearths
      const hostileHearths = makeHostileLengthArrayProxy<CourtyardHearthNode>(fakeLen, h0);
      expect(applyCourtyardHearthVisibility(floor, hostileHearths.proxy)).toBe(floor);
      expect(hostileHearths.getIndexReads()).toBe(0);

      const kindleRes = kindleCourtyardHearth(floor, hostileHearths.proxy, h0.pos);
      expect(kindleRes.kindledId).toBeUndefined();
      expect(hostileHearths.getIndexReads()).toBe(0);

      expect(advanceCourtyardHearths(hostileHearths.proxy)).toEqual([]);
      expect(hostileHearths.getIndexReads()).toBe(0);

      expect(validateCourtyardHearths(floor, hostileHearths.proxy).ok).toBe(false);
      expect(hostileHearths.getIndexReads()).toBe(0);

      // rooms / encounters / shrines Proxy on createCourtyardHearths & validateCourtyardHearths
      const hostileRooms = makeHostileLengthArrayProxy<Room>(fakeLen, floor.rooms[0]);
      expect(createCourtyardHearths(asFloor({ ...floor, rooms: hostileRooms.proxy }))).toEqual([]);
      expect(hostileRooms.getIndexReads()).toBe(0);
      expect(validateCourtyardHearths(asFloor({ ...floor, rooms: hostileRooms.proxy }), hearths).ok).toBe(false);
      expect(hostileRooms.getIndexReads()).toBe(0);

      const hostileEnc = makeHostileLengthArrayProxy<EncounterNode>(fakeLen);
      expect(createCourtyardHearths(asFloor({ ...floor, encounters: hostileEnc.proxy }))).toEqual([]);
      expect(hostileEnc.getIndexReads()).toBe(0);
      expect(validateCourtyardHearths(asFloor({ ...floor, encounters: hostileEnc.proxy }), hearths).ok).toBe(false);
      expect(hostileEnc.getIndexReads()).toBe(0);
    }
  });

  it('fails closed cleanly without throwing on revoked Proxies and throwing floor.* getters', () => {
    const { floor, hearths } = makeSynthetic1FFloor();
    const h0 = hearths[0] as CourtyardHearthNode;

    const revFloor = Proxy.revocable(floor, {});
    revFloor.revoke();
    const revHearths = Proxy.revocable([...hearths], {});
    revHearths.revoke();
    const revHearth = Proxy.revocable(h0, {});
    revHearth.revoke();
    const revPoint = Proxy.revocable({ x: h0.pos.x, y: h0.pos.y }, {});
    revPoint.revoke();

    expect(() => createCourtyardHearths(revFloor.proxy)).not.toThrow();
    expect(createCourtyardHearths(revFloor.proxy)).toEqual([]);
    expect(() => getCourtyardHearthLightRadius(revHearth.proxy)).not.toThrow();
    expect(getCourtyardHearthLightRadius(revHearth.proxy)).toBe(0);
    expect(() => applyCourtyardHearthVisibility(revFloor.proxy, hearths)).not.toThrow();
    expect(() => applyCourtyardHearthVisibility(floor, revHearths.proxy)).not.toThrow();
    expect(() => kindleCourtyardHearth(revFloor.proxy, hearths, h0.pos)).not.toThrow();
    expect(() => kindleCourtyardHearth(floor, revHearths.proxy, h0.pos)).not.toThrow();
    expect(() => kindleCourtyardHearth(floor, hearths, revPoint.proxy)).not.toThrow();
    expect(() => advanceCourtyardHearths(revHearths.proxy)).not.toThrow();
    expect(advanceCourtyardHearths(revHearths.proxy)).toEqual([]);
    expect(() => validateCourtyardHearths(revFloor.proxy, hearths)).not.toThrow();
    expect(validateCourtyardHearths(revFloor.proxy, hearths).ok).toBe(false);
    expect(() => validateCourtyardHearths(floor, revHearths.proxy)).not.toThrow();
    expect(validateCourtyardHearths(floor, revHearths.proxy).ok).toBe(false);

    for (const prop of HOSTILE_FLOOR_PROPS) {
      const broken = withThrowingProp(floor, prop);
      expect(() => createCourtyardHearths(broken), `createCourtyardHearths throwing floor.${prop}`).not.toThrow();
      expect(() => applyCourtyardHearthVisibility(broken, hearths), `applyVis throwing floor.${prop}`).not.toThrow();
      expect(() => kindleCourtyardHearth(broken, hearths, h0.pos), `kindle throwing floor.${prop}`).not.toThrow();
      expect(() => validateCourtyardHearths(broken, hearths), `validate throwing floor.${prop}`).not.toThrow();
      if (prop !== 'visible' && prop !== 'explored' && prop !== 'visionRadius') {
        expect(validateCourtyardHearths(broken, hearths).ok, `validate fail-closed on throwing floor.${prop}`).toBe(false);
      }
    }
  });

  it('reads every floor/hearth/point property <= 1x and prevents flipping sibling TOCTOU vision leak in kindleCourtyardHearth', () => {
    const { floor, hearths } = makeSynthetic1FFloor();
    expect(hearths).toHaveLength(2);
    const h0 = hearths[0] as CourtyardHearthNode;
    const h1 = hearths[1] as CourtyardHearthNode;

    // 1. createCourtyardHearths reads every floor.* prop <= 1x
    const trackedFloorCreate = instrumentOwnProps(floor, HOSTILE_FLOOR_PROPS, true);
    const created = createCourtyardHearths(trackedFloorCreate.obj);
    expect(created).toEqual(hearths);
    for (const prop of HOSTILE_FLOOR_PROPS) {
      expect(trackedFloorCreate.counts[prop], `create floor.${prop}`).toBeLessThanOrEqual(1);
    }

    // 2. validateCourtyardHearths reads every floor.* and hearth.* prop <= 1x
    const trackedFloorVal = instrumentOwnProps(floor, HOSTILE_FLOOR_PROPS, true);
    const trackedH0Val = instrumentOwnProps(
      h0,
      ['id', 'pos', 'roomId', 'state', 'turnsRemaining', 'kindledRadius', 'emberRadius'],
      true,
    );
    const valRes = validateCourtyardHearths(trackedFloorVal.obj, [trackedH0Val.obj]);
    expect(valRes.ok).toBe(true);
    for (const prop of HOSTILE_FLOOR_PROPS) {
      expect(trackedFloorVal.counts[prop], `validate floor.${prop}`).toBeLessThanOrEqual(1);
    }
    for (const k of ['id', 'pos', 'roomId', 'state', 'turnsRemaining', 'kindledRadius', 'emberRadius'] as const) {
      expect(trackedH0Val.counts[k], `validate hearth.${k}`).toBeLessThanOrEqual(1);
    }

    // 3. Single-pass sibling snapshot in kindleCourtyardHearth (R37 [37.6] parity):
    //    Flipping sibling dim -> kindled on 2nd read CANNOT leak free vision!
    let flippingSiblingReads = 0;
    const flippingSibling: Record<string, unknown> = {
      id: h1.id,
      pos: { x: h1.pos.x, y: h1.pos.y },
      roomId: h1.roomId,
      turnsRemaining: 8,
      kindledRadius: 5,
      emberRadius: 2,
    };
    Object.defineProperty(flippingSibling, 'state', {
      configurable: true,
      enumerable: true,
      get(): 'dim' | 'kindled' {
        flippingSiblingReads += 1;
        return flippingSiblingReads === 1 ? 'dim' : 'kindled';
      },
    });

    const trackedTargetPos = makeTrackedPoint(h0.pos, 20);
    const trackedTargetHearth = instrumentOwnProps(
      h0,
      ['id', 'pos', 'roomId', 'state', 'turnsRemaining', 'kindledRadius', 'emberRadius'],
      true,
    );
    const kindledRes = kindleCourtyardHearth(
      floor,
      [asHearth(flippingSibling), trackedTargetHearth.obj],
      trackedTargetPos.point,
    );
    expect(kindledRes.kindledId).toBe(h0.id);
    expect(flippingSiblingReads).toBe(1);
    expect(trackedTargetPos.getReads()).toEqual({ x: 1, y: 1 });
    for (const k of ['id', 'pos', 'roomId', 'state', 'turnsRemaining', 'kindledRadius', 'emberRadius'] as const) {
      expect(trackedTargetHearth.counts[k], `target.${k}`).toBeLessThanOrEqual(1);
    }
    // Flipping sibling tile far away at h1.pos stays strictly dark!
    const siblingIdx = h1.pos.y * floor.width + h1.pos.x;
    expect(kindledRes.floor.visible[siblingIdx]).toBe(false);
    expect(kindledRes.floor.explored[siblingIdx]).toBe(false);

    // 4. Banking an earlier kindled sibling reads every prop on the banked sibling <= 1x!
    const bankedSiblingTracked = instrumentOwnProps<CourtyardHearthNode>(
      { ...h0, state: 'kindled', turnsRemaining: 5 },
      ['id', 'pos', 'roomId', 'state', 'turnsRemaining', 'kindledRadius', 'emberRadius'],
      true,
    );
    const relayRes = kindleCourtyardHearth(
      floor,
      [bankedSiblingTracked.obj, h1],
      h1.pos,
    );
    expect(relayRes.kindledId).toBe(h1.id);
    expect(relayRes.bankedId).toBe(h0.id);
    expect(relayRes.hearths[0]?.state).toBe('embers');
    expect(relayRes.hearths[0]?.turnsRemaining).toBe(0);
    for (const k of ['id', 'pos', 'roomId', 'state', 'turnsRemaining', 'kindledRadius', 'emberRadius'] as const) {
      expect(bankedSiblingTracked.counts[k], `bankedSibling.${k}`).toBeLessThanOrEqual(1);
    }
  });

  it('preserves Object.prototype with own enumerable __proto__ and calls Object.keys 0 times on hot paths', () => {
    const { floor, hearths } = makeSynthetic1FFloor();
    const h0 = hearths[0] as CourtyardHearthNode;
    const poisonedProto = { pollutedMarker: 'poisoned' };

    const attachOwnProto = <T extends object>(obj: T): T => {
      const copy: Record<string, unknown> = {
        ...(obj as unknown as Record<string, unknown>),
      };
      Object.defineProperty(copy, '__proto__', {
        value: poisonedProto,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      return copy as unknown as T;
    };

    const floorWithProto = attachOwnProto(floor);
    const hearthWithProto = attachOwnProto(h0);

    const keysSpy = vi.spyOn(Object, 'keys');
    try {
      const kindled = kindleCourtyardHearth(floorWithProto, [hearthWithProto], h0.pos);
      const advanced = advanceCourtyardHearths(kindled.hearths);
      const applied = applyCourtyardHearthVisibility(kindled.floor, advanced);
      const val = validateCourtyardHearths(applied, advanced);
      expect(keysSpy).toHaveBeenCalledTimes(0);
      expect(val.ok).toBe(true);

      const assertNoPollution = (label: string, obj: unknown): void => {
        expect(Object.getPrototypeOf(obj), `${label} proto`).toBe(Object.prototype);
        expect((obj as Record<string, unknown>)['pollutedMarker'], `${label} marker`).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(obj, '__proto__'), `${label} own __proto__`).toBe(true);
      };

      assertNoPollution('kindled.floor', kindled.floor);
      assertNoPollution('kindled.hearths[0]', kindled.hearths[0]);
      assertNoPollution('advanced[0]', advanced[0]);

      // Sparse / non-boolean visible/explored arrays repaired with 0 Object.keys calls
      const total = floor.width * floor.height;
      const sparseFloor: DungeonFloor = {
        ...floor,
        visible: new Array<boolean>(total),
        explored: new Array<boolean>(total),
      };
      keysSpy.mockClear();
      const repaired = applyCourtyardHearthVisibility(sparseFloor, hearths);
      expect(keysSpy).toHaveBeenCalledTimes(0);
      expect(repaired).not.toBe(sparseFloor);
      expect(repaired.visible).toEqual(floor.visible);
      expect(repaired.explored).toEqual(floor.explored);
    } finally {
      keysSpy.mockRestore();
    }
  });

  it('fails closed on non-safe-integer turnsRemaining, invalid radii, OOB/wall targetPos, and preserves already-embers siblings with <= 1x prop reads', () => {
    const { floor, hearths } = makeSynthetic1FFloor();
    const h0 = hearths[0] as CourtyardHearthNode;
    const h1 = hearths[1] as CourtyardHearthNode;

    // Non-safe-integer huge turnsRemaining (1e20) & NaN transition fail-closed to 'embers' (0t)
    const malformedList = [
      { ...h0, state: 'kindled', turnsRemaining: 1e20 },
      { ...h1, state: 'kindled', turnsRemaining: Number.NaN },
    ] as unknown as readonly CourtyardHearthNode[];
    const advMalformed = advanceCourtyardHearths(malformedList);
    expect(advMalformed[0]?.state).toBe('embers');
    expect(advMalformed[0]?.turnsRemaining).toBe(0);
    expect(advMalformed[1]?.state).toBe('embers');
    expect(advMalformed[1]?.turnsRemaining).toBe(0);
    expect(getCourtyardHearthLightRadius(malformedList[0] as CourtyardHearthNode)).toBe(2);

    // Invalid radii fail closed in kindleCourtyardHearth
    const invalidNodes: readonly CourtyardHearthNode[] = [
      { ...h0, kindledRadius: 0, emberRadius: 2 },
      { ...h0, kindledRadius: 2, emberRadius: 2 },
      { ...h0, kindledRadius: 1, emberRadius: 3 },
      { ...h0, kindledRadius: 5, emberRadius: 0 },
      { ...h0, kindledRadius: Number.NaN, emberRadius: 2 },
      { ...h0, kindledRadius: Number.POSITIVE_INFINITY, emberRadius: 2 },
    ];
    for (const node of invalidNodes) {
      const res = kindleCourtyardHearth(floor, [node], node.pos);
      expect(res.kindledId).toBeUndefined();
      expect(res.floor).toBe(floor);
    }

    // Wall / OOB targetPos fails closed
    expect(kindleCourtyardHearth(floor, hearths, { x: 0, y: 0 }).kindledId).toBeUndefined();
    expect(kindleCourtyardHearth(floor, hearths, { x: 999, y: 999 }).kindledId).toBeUndefined();

    // Preserves already-'embers' sibling before target while reading every sibling prop <= 1x
    const emberSibling = instrumentOwnProps<CourtyardHearthNode>(
      { ...h0, state: 'embers', turnsRemaining: 0 },
      ['state', 'emberRadius', 'pos', 'id', 'roomId', 'turnsRemaining', 'kindledRadius'],
      true,
    );
    const res = kindleCourtyardHearth(floor, [emberSibling.obj, h1], h1.pos);
    expect(res.kindledId).toBe(h1.id);
    expect(res.bankedId).toBeUndefined();
    expect(res.floor.visible[h0.pos.y * floor.width + h0.pos.x]).toBe(true);
    expect(res.floor.visible[h1.pos.y * floor.width + h1.pos.x]).toBe(true);
    for (const k of ['state', 'emberRadius', 'pos', 'id', 'roomId', 'turnsRemaining', 'kindledRadius'] as const) {
      expect(emberSibling.counts[k], `emberSibling.${k}`).toBeLessThanOrEqual(1);
    }
  });

  it('R2 validator hardening: reads secretRooms & encounters points <= 1x (blocking TOCTOU overlap bypass), rejects unsafe integer radii (1e20), and rejects invalid room kind', () => {
    const { floor, hearths } = makeSynthetic1FFloor();
    const h0 = hearths[0] as CourtyardHearthNode;
    const h1 = hearths[1] as CourtyardHearthNode;

    // 1. Flipping point.{x,y} getters on encounters[i].pos and secretRooms[i].{pos, crackedWallPos, chamberTiles[j]}
    //    MUST be read <= 1x so read #2 cannot flip out-of-bounds to bypass overlap rejection!
    const makeFlippingPoint = (
      x1: number,
      y1: number,
    ): { readonly point: Point; readonly reads: () => { x: number; y: number } } => {
      let rx = 0;
      let ry = 0;
      const point: Record<string, unknown> = {};
      Object.defineProperty(point, 'x', {
        enumerable: true,
        configurable: true,
        get(): number {
          rx += 1;
          return rx === 1 ? x1 : 999;
        },
      });
      Object.defineProperty(point, 'y', {
        enumerable: true,
        configurable: true,
        get(): number {
          ry += 1;
          return ry === 1 ? y1 : 999;
        },
      });
      return { point: point as unknown as Point, reads: () => ({ x: rx, y: ry }) };
    };

    // Unresolved encounter overlapping h0.pos with flipping pos getter
    const encPos = makeFlippingPoint(h0.pos.x, h0.pos.y);
    const encFloor: DungeonFloor = {
      ...floor,
      encounters: [
        {
          id: 'enc_r2_flip',
          pos: encPos.point,
          tier: 'common',
          speciesId: 'ember_fox',
          aggroRadius: 4,
          resolved: false,
          aiState: 'idle',
          disengageGraceSteps: 0,
        },
      ],
    };
    const encVal = validateCourtyardHearths(encFloor, [h0]);
    expect(encPos.reads(), 'encounters[0].pos read <= 1x').toEqual({ x: 1, y: 1 });
    expect(encVal.ok, 'flipping encounter pos must still reject overlapping hearth').toBe(false);

    // Secret room overlapping h0.pos via pos, crackedWallPos, and chamberTiles[0] with flipping getters
    const srPos = makeFlippingPoint(h0.pos.x, h0.pos.y);
    const srCw = makeFlippingPoint(h1.pos.x, h1.pos.y);
    const srCt = makeFlippingPoint(h0.pos.x, h0.pos.y);
    const srFloor: DungeonFloor = {
      ...floor,
      secretRooms: [
        {
          id: 'sr_r2_flip',
          pos: srPos.point,
          crackedWallPos: srCw.point,
          chamberTiles: [srCt.point],
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
      ],
    };
    const srVal = validateCourtyardHearths(srFloor, [h0, h1]);
    expect(srPos.reads(), 'secretRooms[0].pos read <= 1x').toEqual({ x: 1, y: 1 });
    expect(srCw.reads(), 'secretRooms[0].crackedWallPos read <= 1x').toEqual({ x: 1, y: 1 });
    expect(srCt.reads(), 'secretRooms[0].chamberTiles[0] read <= 1x').toEqual({ x: 1, y: 1 });
    expect(srVal.ok, 'flipping secret room points must still reject overlapping hearths').toBe(false);

    // 2. Non-safe-integer radii (1e20 / 2e20) must be rejected (matching themes.ts readPositiveSafeRadius)
    const unsafeRadiiHearth: CourtyardHearthNode = {
      ...h0,
      emberRadius: 1e20,
      kindledRadius: 2e20,
    };
    const unsafeRadiiVal = validateCourtyardHearths(floor, [unsafeRadiiHearth]);
    expect(unsafeRadiiVal.ok, 'unsafe integer radii 1e20/2e20 rejected by validator').toBe(false);
    expect(unsafeRadiiVal.errors.some((e) => e.includes('emberRadius'))).toBe(true);
    expect(unsafeRadiiVal.errors.some((e) => e.includes('kindledRadius'))).toBe(true);

    // 3. Invalid room kind on matched room must be rejected
    const badRoomFloor: DungeonFloor = {
      ...floor,
      rooms: floor.rooms.map((r) =>
        r.id === h0.roomId ? ({ ...r, kind: 'unknown' as unknown as typeof r.kind }) : r,
      ),
    };
    const badRoomVal = validateCourtyardHearths(badRoomFloor, [h0]);
    expect(badRoomVal.ok, 'matched room with invalid kind rejected').toBe(false);
    expect(badRoomVal.errors.some((e) => e.includes('invalid kind'))).toBe(true);
  });
});
