import { describe, expect, it } from 'vitest';
import {
  advanceCorrodeTide,
  advancePatrolLanterns,
  advanceSteleBraziers,
  applyPatrolLanternVisibility,
  applySteleBrazierVisibility,
  buildCorrodeTideMask,
  createPatrolLanterns,
  createSteleBraziers,
  evaluateCorrodeTide,
  generateDungeonFloor,
  igniteSteleBrazier,
  isTileUnderCorrodeTide,
  renderDungeonAscii,
  updateFloorVisibility,
  validateDungeonFloor,
  type CorrodeTideTileState,
  type DungeonFloor,
  type DungeonFloorMetrics,
  type DungeonRng,
  type EncounterNode,
  type PatrolLanternNode,
  type Point,
  type Room,
  type SteleBrazierNode,
  type TileKind,
  type ValidateDungeonOptions,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function makeRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function asFloor(value: unknown): DungeonFloor {
  return value as unknown as DungeonFloor;
}

const ALL_SIX_FLAGS = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
} as const;

const EMPTY_METRICS: DungeonFloorMetrics = {
  roomCount: 0,
  roomKindCounts: {
    spawn: 0,
    normal: 0,
    shrine: 0,
    stairs: 0,
    vault: 0,
    altar: 0,
    elite: 0,
  },
  walkableTiles: 0,
  stairsDistance: -1,
  encounterCount: 0,
  shrineCount: 0,
  sanctuaryCount: 0,
  vaultCount: 0,
  altarCount: 0,
  eliteTrialCount: 0,
  trapCount: 0,
  secretRoomCount: 0,
  hasDetourLoop: false,
  stairsRoomWidth: 0,
  stairsRoomHeight: 0,
  stairsRoomPillarCount: 0,
  meanRoomAspectRatio: 0,
  corridorEncounterCount: 0,
};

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

function withOwnKeysThrowingProxy(base: DungeonFloor): DungeonFloor {
  return new Proxy(base, {
    ownKeys() {
      throw new Error('hostile Proxy ownKeys');
    },
  });
}

function makeThrowingArraySlot<T>(
  base: readonly T[],
  index: number,
  message = `throwing slot[${index}]`,
): readonly T[] {
  const arr = base.slice();
  Object.defineProperty(arr, index, {
    configurable: true,
    enumerable: true,
    get() {
      throw new Error(message);
    },
  });
  return arr;
}

function makeThrowingLengthArray<T>(base: readonly T[]): readonly T[] {
  return new Proxy(base.slice(), {
    get(target, prop, receiver) {
      if (prop === 'length') {
        throw new Error('throwing array.length');
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function makeHugeLengthProxy<T>(): readonly T[] {
  return new Proxy([] as T[], {
    get(target, prop, receiver) {
      if (prop === 'length') {
        return 0x100000000;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function makeSynthetic2FBrazierFloor(options?: {
  readonly playerPos?: Point;
  readonly encounters?: readonly EncounterNode[];
  readonly visionRadius?: number;
}): {
  readonly floor: DungeonFloor;
  readonly brazierPos: Point;
  readonly brazier: SteleBrazierNode;
} {
  const width = 12;
  const height = 5;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  for (let y = 1; y <= 3; y++) {
    for (let x = 1; x <= 10; x++) {
      tiles[y * width + x] = 'floor';
    }
  }
  tiles[2 * width + 10] = 'stairs_down';

  const playerPos: Point = options?.playerPos ?? { x: 2, y: 2 };
  const brazierPos: Point = { x: 4, y: 2 };
  const rooms: readonly Room[] = [
    {
      id: 0,
      x: 1,
      y: 1,
      width: 3,
      height: 3,
      center: { x: 2, y: 2 },
      kind: 'spawn',
    },
    {
      id: 1,
      x: 4,
      y: 1,
      width: 4,
      height: 3,
      center: { x: 5, y: 2 },
      kind: 'normal',
    },
    {
      id: 2,
      x: 8,
      y: 1,
      width: 3,
      height: 3,
      center: { x: 9, y: 2 },
      kind: 'stairs',
    },
  ];
  const base: DungeonFloor = {
    width,
    height,
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms,
    playerPos,
    stairsPos: { x: 10, y: 2 },
    encounters: options?.encounters ?? [
      {
        id: 'enc_guard',
        speciesId: 'night_hound',
        pos: { x: 7, y: 2 },
        tier: 'common',
        aiState: 'idle',
        aggroRadius: 6,
        resolved: false,
      },
    ],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
    visionRadius: options?.visionRadius ?? 2,
    visible: new Array<boolean>(width * height).fill(false),
    explored: new Array<boolean>(width * height).fill(false),
  };
  const floor = updateFloorVisibility(base);
  const brazier: SteleBrazierNode = {
    id: 'stele_brazier_f2_0',
    pos: { x: brazierPos.x, y: brazierPos.y },
    roomId: 1,
    state: 'unlit',
    turnsRemaining: 0,
    lightRadius: 6,
    alertRadius: 7,
  };
  return { floor, brazierPos, brazier };
}

describe('[WORLD-AUD-36.3][P1] Single-snapshot & try/catch hardening across all 6 themes.ts entry points and renderDungeonAscii', () => {
  const HOSTILE_FLOOR_PROPS = [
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
    'isBossFloor',
  ] as const;

  it('1. createPatrolLanterns (3F) fails closed without throwing on all throwing floor.* getters and reads every floor.* prop <= 1x', () => {
    const floor3F = generateDungeonFloor(makeRng(3603), {
      floorIndex: 3,
      width: 44,
      height: 28,
      isBossFloor: true,
      ...ALL_SIX_FLAGS,
    });
    const baseline = createPatrolLanterns(floor3F);
    expect(baseline.length).toBeGreaterThanOrEqual(1);

    const PATROL_FAILCLOSED_PROPS = new Set<string>([
      'playerPos',
      'rooms',
      'secretRooms',
      'stairsPos',
      'shrines',
      'sanctuaries',
      'vaults',
      'altars',
      'eliteTrials',
      'isBossFloor',
    ]);
    for (const prop of HOSTILE_FLOOR_PROPS) {
      const broken = withThrowingProp(floor3F, prop);
      let out: readonly PatrolLanternNode[] | undefined;
      expect(() => {
        out = createPatrolLanterns(broken);
      }, `throwing floor.${prop}`).not.toThrow();
      if (PATROL_FAILCLOSED_PROPS.has(prop)) {
        expect(out, `createPatrolLanterns fail-closed [] on throwing floor.${prop}`).toEqual([]);
      }
    }

    // Read-count verification on valid 3F floor
    const counts: Record<string, number> = {};
    const tracked: Record<string, unknown> = { ...floor3F };
    for (const prop of ['width', 'height', 'tiles', 'floorIndex', ...HOSTILE_FLOOR_PROPS] as const) {
      counts[prop] = 0;
      const val = floor3F[prop];
      Object.defineProperty(tracked, prop, {
        configurable: true,
        enumerable: true,
        get() {
          counts[prop] = (counts[prop] ?? 0) + 1;
          return val;
        },
      });
    }
    const result = createPatrolLanterns(asFloor(tracked));
    expect(result).toEqual(baseline);
    for (const [prop, count] of Object.entries(counts)) {
      expect(count, `createPatrolLanterns read count for floor.${prop}`).toBeLessThanOrEqual(1);
    }
  });

  it('2. applyPatrolLanternVisibility (3F) fails closed without throwing on throwing floor.*, visible[i]/explored[i], Proxy ownKeys, and preserves extension fields without re-reading snapshotted getters', () => {
    const floor3F = generateDungeonFloor(makeRng(3604), {
      floorIndex: 3,
      width: 44,
      height: 28,
      isBossFloor: true,
      ...ALL_SIX_FLAGS,
    });
    const lanterns = createPatrolLanterns(floor3F);
    expect(lanterns.length).toBeGreaterThanOrEqual(1);
    const baseline = applyPatrolLanternVisibility(floor3F, lanterns);
    expect(baseline).not.toBe(floor3F);

    for (const prop of [...HOSTILE_FLOOR_PROPS, 'customMeta'] as const) {
      const broken = withThrowingProp(floor3F, prop);
      let out: DungeonFloor | undefined;
      expect(() => {
        out = applyPatrolLanternVisibility(broken, lanterns);
      }, `throwing floor.${prop}`).not.toThrow();
      expect(out, `fail-closed ref for throwing floor.${prop}`).toBe(broken);
    }

    // Hostile Proxy ownKeys during cloneFloorSafe fails closed cleanly
    const ownKeysBroken = withOwnKeysThrowingProxy(floor3F);
    expect(() => applyPatrolLanternVisibility(ownKeysBroken, lanterns)).not.toThrow();
    expect(applyPatrolLanternVisibility(ownKeysBroken, lanterns)).toBe(ownKeysBroken);

    // Throwing visible[i] and explored[i] element getters never throw
    const badVisFloor = asFloor({
      ...floor3F,
      visible: makeThrowingArraySlot(floor3F.visible, 0, 'throwing visible[0]'),
    });
    expect(() => applyPatrolLanternVisibility(badVisFloor, lanterns)).not.toThrow();
    const repairedVis = applyPatrolLanternVisibility(badVisFloor, lanterns);
    expect(repairedVis.visible).toEqual(baseline.visible);

    const badExpFloor = asFloor({
      ...floor3F,
      explored: makeThrowingArraySlot(floor3F.explored, 0, 'throwing explored[0]'),
    });
    expect(() => applyPatrolLanternVisibility(badExpFloor, lanterns)).not.toThrow();

    // Preserves extension fields & never re-invokes snapshotted getters
    const extPayload = { badge: 'seal_court_v2', level: 3 };
    const counts: Record<string, number> = {};
    const tracked: Record<string, unknown> = { ...floor3F, extensionMeta: extPayload };
    for (const prop of [
      'width',
      'height',
      'tiles',
      'playerPos',
      'visionRadius',
      'secretRooms',
      'visible',
      'explored',
      'rooms',
      'extensionMeta',
    ] as const) {
      counts[prop] = 0;
      const val = tracked[prop];
      Object.defineProperty(tracked, prop, {
        configurable: true,
        enumerable: true,
        get() {
          counts[prop] = (counts[prop] ?? 0) + 1;
          return val;
        },
      });
    }
    const updated = applyPatrolLanternVisibility(asFloor(tracked), lanterns);
    expect(updated.visible).toEqual(baseline.visible);
    expect(updated.explored).toEqual(baseline.explored);
    expect((updated as unknown as Record<string, unknown>)['extensionMeta']).toBe(extPayload);
    for (const [prop, count] of Object.entries(counts)) {
      expect(count, `applyPatrolLanternVisibility read count for floor.${prop}`).toBeLessThanOrEqual(1);
    }
  });

  it('3. buildCorrodeTideMask & evaluateCorrodeTide (4F) fail closed without throwing on all throwing floor.* getters and read every floor.* prop <= 1x', () => {
    const floor4F = generateDungeonFloor(makeRng(3605), {
      floorIndex: 4,
      width: 44,
      height: 28,
      isBossFloor: false,
      ...ALL_SIX_FLAGS,
    });
    const baselineMask = buildCorrodeTideMask(floor4F);
    expect(baselineMask.some((v) => v === true)).toBe(true);

    const TIDE_FAILCLOSED_PROPS = new Set<string>([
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
    ]);
    const expectedDryMask = new Array<boolean>(floor4F.width * floor4F.height).fill(false);
    for (const prop of HOSTILE_FLOOR_PROPS) {
      const broken = withThrowingProp(floor4F, prop);
      let maskOut: readonly boolean[] | undefined;
      expect(() => {
        maskOut = buildCorrodeTideMask(broken);
      }, `buildCorrodeTideMask throwing floor.${prop}`).not.toThrow();
      if (TIDE_FAILCLOSED_PROPS.has(prop)) {
        expect(maskOut, `buildCorrodeTideMask fail-closed dry on throwing floor.${prop}`).toEqual(
          expectedDryMask,
        );
      }
      expect(() => evaluateCorrodeTide(broken, 3), `evaluateCorrodeTide throwing floor.${prop}`).not.toThrow();
      if (TIDE_FAILCLOSED_PROPS.has(prop)) {
        expect(
          evaluateCorrodeTide(broken, 3).floodedMask,
          `evaluateCorrodeTide fail-closed dry on throwing floor.${prop}`,
        ).toEqual(expectedDryMask);
      }
    }

    // Throwing/revoked existingMask never throws in evaluateCorrodeTide
    const revokedMaskPair = Proxy.revocable(baselineMask.slice(), {});
    revokedMaskPair.revoke();
    expect(() => evaluateCorrodeTide(floor4F, 3, revokedMaskPair.proxy)).not.toThrow();
    const throwingMask = makeThrowingArraySlot(baselineMask, 0, 'throwing existingMask[0]');
    expect(() => evaluateCorrodeTide(floor4F, 3, throwingMask)).not.toThrow();

    // Single-snapshot read counts <= 1 for all floor.* props
    const counts: Record<string, number> = {};
    const tracked: Record<string, unknown> = { ...floor4F };
    for (const prop of ['width', 'height', 'tiles', 'floorIndex', ...HOSTILE_FLOOR_PROPS] as const) {
      counts[prop] = 0;
      const val = floor4F[prop];
      Object.defineProperty(tracked, prop, {
        configurable: true,
        enumerable: true,
        get() {
          counts[prop] = (counts[prop] ?? 0) + 1;
          return val;
        },
      });
    }
    const mask = buildCorrodeTideMask(asFloor(tracked));
    expect(mask).toEqual(baselineMask);
    for (const [prop, count] of Object.entries(counts)) {
      expect(count, `buildCorrodeTideMask read count for floor.${prop}`).toBeLessThanOrEqual(1);
    }
  });

  it('4. createSteleBraziers (2F) fails closed without throwing on all throwing floor.* getters and reads every floor.* prop <= 1x', () => {
    const floor2F = generateDungeonFloor(makeRng(3606), {
      floorIndex: 2,
      width: 44,
      height: 28,
      isBossFloor: false,
      ...ALL_SIX_FLAGS,
    });
    const baseline = createSteleBraziers(floor2F);
    expect(baseline.length).toBeGreaterThanOrEqual(1);

    const STELE_FAILCLOSED_PROPS = new Set<string>([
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
    ]);
    for (const prop of HOSTILE_FLOOR_PROPS) {
      const broken = withThrowingProp(floor2F, prop);
      let out: readonly SteleBrazierNode[] | undefined;
      expect(() => {
        out = createSteleBraziers(broken);
      }, `throwing floor.${prop}`).not.toThrow();
      if (STELE_FAILCLOSED_PROPS.has(prop)) {
        expect(out, `createSteleBraziers fail-closed [] on throwing floor.${prop}`).toEqual([]);
      }
    }

    const counts: Record<string, number> = {};
    const tracked: Record<string, unknown> = { ...floor2F };
    for (const prop of ['width', 'height', 'tiles', 'floorIndex', ...HOSTILE_FLOOR_PROPS] as const) {
      counts[prop] = 0;
      const val = floor2F[prop];
      Object.defineProperty(tracked, prop, {
        configurable: true,
        enumerable: true,
        get() {
          counts[prop] = (counts[prop] ?? 0) + 1;
          return val;
        },
      });
    }
    const result = createSteleBraziers(asFloor(tracked));
    expect(result).toEqual(baseline);
    for (const [prop, count] of Object.entries(counts)) {
      expect(count, `createSteleBraziers read count for floor.${prop}`).toBeLessThanOrEqual(1);
    }
  });

  it('5. applySteleBrazierVisibility (2F) fails closed without throwing on throwing floor.*, visible[i]/explored[i], Proxy ownKeys, and preserves extension fields without re-reading snapshotted getters', () => {
    const { floor, brazier } = makeSynthetic2FBrazierFloor();
    const litBraziers: readonly SteleBrazierNode[] = [
      { ...brazier, state: 'lit', turnsRemaining: 6 },
    ];
    const baseline = applySteleBrazierVisibility(floor, litBraziers);
    expect(baseline).not.toBe(floor);
    expect(baseline.visible[2 * floor.width + 9]).toBe(true);

    for (const prop of [...HOSTILE_FLOOR_PROPS, 'customMeta'] as const) {
      const broken = withThrowingProp(floor, prop);
      let out: DungeonFloor | undefined;
      expect(() => {
        out = applySteleBrazierVisibility(broken, litBraziers);
      }, `throwing floor.${prop}`).not.toThrow();
      expect(out, `fail-closed ref for throwing floor.${prop}`).toBe(broken);
    }

    const ownKeysBroken = withOwnKeysThrowingProxy(floor);
    expect(() => applySteleBrazierVisibility(ownKeysBroken, litBraziers)).not.toThrow();
    expect(applySteleBrazierVisibility(ownKeysBroken, litBraziers)).toBe(ownKeysBroken);

    const badVisFloor = asFloor({
      ...floor,
      visible: makeThrowingArraySlot(floor.visible, 0, 'throwing visible[0]'),
    });
    expect(() => applySteleBrazierVisibility(badVisFloor, litBraziers)).not.toThrow();
    expect(applySteleBrazierVisibility(badVisFloor, litBraziers).visible).toEqual(baseline.visible);

    const badExpFloor = asFloor({
      ...floor,
      explored: makeThrowingArraySlot(floor.explored, 0, 'throwing explored[0]'),
    });
    expect(() => applySteleBrazierVisibility(badExpFloor, litBraziers)).not.toThrow();

    // Extension field preservation + single read count
    const extVal = 'stele_ext_tag';
    const counts: Record<string, number> = {};
    const tracked: Record<string, unknown> = { ...floor, extensionTag: extVal };
    for (const prop of [
      'width',
      'height',
      'tiles',
      'playerPos',
      'visionRadius',
      'secretRooms',
      'visible',
      'explored',
      'rooms',
      'extensionTag',
    ] as const) {
      counts[prop] = 0;
      const val = tracked[prop];
      Object.defineProperty(tracked, prop, {
        configurable: true,
        enumerable: true,
        get() {
          counts[prop] = (counts[prop] ?? 0) + 1;
          return val;
        },
      });
    }
    const updated = applySteleBrazierVisibility(asFloor(tracked), litBraziers);
    expect(updated.visible).toEqual(baseline.visible);
    expect((updated as unknown as Record<string, unknown>)['extensionTag']).toBe(extVal);
    for (const [prop, count] of Object.entries(counts)) {
      expect(count, `applySteleBrazierVisibility read count for floor.${prop}`).toBeLessThanOrEqual(1);
    }
  });

  it('6. igniteSteleBrazier (2F) fails closed atomically on throwing floor.* / cloneFloorSafe failure (NEVER returns lit brazier or alertedIds alongside unmodified floor) and preserves extension fields', () => {
    const { floor, brazierPos, brazier } = makeSynthetic2FBrazierFloor();
    const braziers: readonly SteleBrazierNode[] = [brazier];

    const baseline = igniteSteleBrazier(floor, braziers, brazierPos);
    expect(baseline.ignitedId).toBe(brazier.id);
    expect(baseline.alertedIds).toEqual(['enc_guard']);
    expect(baseline.braziers[0]?.state).toBe('lit');
    expect(baseline.floor.encounters[0]?.aiState).toBe('chasing');

    // Throwing getters on ANY floor.* property OR customMeta OR Proxy ownKeys must fail closed atomically
    for (const prop of [...HOSTILE_FLOOR_PROPS, 'customMeta'] as const) {
      const broken = withThrowingProp(floor, prop);
      let res: ReturnType<typeof igniteSteleBrazier> | undefined;
      expect(() => {
        res = igniteSteleBrazier(broken, braziers, brazierPos);
      }, `igniteSteleBrazier throwing floor.${prop}`).not.toThrow();
      expect(res?.floor, `floor unchanged on throwing floor.${prop}`).toBe(broken);
      expect(res?.braziers, `braziers unchanged on throwing floor.${prop}`).toBe(braziers);
      expect(res?.braziers[0]?.state, `brazier remains unlit on throwing floor.${prop}`).toBe('unlit');
      expect(res?.ignitedId, `no ignitedId on throwing floor.${prop}`).toBeUndefined();
      expect(res?.alertedIds, `no alertedIds on throwing floor.${prop}`).toEqual([]);
    }

    const ownKeysBroken = withOwnKeysThrowingProxy(floor);
    const ownKeysRes = igniteSteleBrazier(ownKeysBroken, braziers, brazierPos);
    expect(ownKeysRes.floor).toBe(ownKeysBroken);
    expect(ownKeysRes.braziers).toBe(braziers);
    expect(ownKeysRes.ignitedId).toBeUndefined();
    expect(ownKeysRes.alertedIds).toEqual([]);

    // Throwing visible[0] / explored[0] never throws
    const badVis = asFloor({
      ...floor,
      visible: makeThrowingArraySlot(floor.visible, 0, 'throwing visible[0]'),
    });
    expect(() => igniteSteleBrazier(badVis, braziers, brazierPos)).not.toThrow();

    const badExp = asFloor({
      ...floor,
      explored: makeThrowingArraySlot(floor.explored, 0, 'throwing explored[0]'),
    });
    expect(() => igniteSteleBrazier(badExp, braziers, brazierPos)).not.toThrow();

    // Preserves extension fields & single read count <= 1 on all floor.* props
    const extTag = { runId: 'r36_ext' };
    const counts: Record<string, number> = {};
    const tracked: Record<string, unknown> = { ...floor, extTag };
    for (const prop of ['width', 'height', 'tiles', ...HOSTILE_FLOOR_PROPS, 'extTag'] as const) {
      counts[prop] = 0;
      const val = tracked[prop];
      Object.defineProperty(tracked, prop, {
        configurable: true,
        enumerable: true,
        get() {
          counts[prop] = (counts[prop] ?? 0) + 1;
          return val;
        },
      });
    }
    const okRes = igniteSteleBrazier(asFloor(tracked), braziers, brazierPos);
    expect(okRes.ignitedId).toBe(brazier.id);
    expect(okRes.alertedIds).toEqual(['enc_guard']);
    expect((okRes.floor as unknown as Record<string, unknown>)['extTag']).toBe(extTag);
    for (const [prop, count] of Object.entries(counts)) {
      expect(count, `igniteSteleBrazier read count for floor.${prop}`).toBeLessThanOrEqual(1);
    }
  });

  it('7. renderDungeonAscii handles revoked Proxy, throwing grid/floor.*/visible[i]/explored[i]/tiles[i]/entity getters cleanly and reads each floor.* prop <= 1x', () => {
    const floor = generateDungeonFloor(makeRng(3607), {
      floorIndex: 1,
      width: 32,
      height: 22,
      isBossFloor: false,
      ...ALL_SIX_FLAGS,
    });
    const baselineFog = renderDungeonAscii(floor, 'fog');
    const baselineFull = renderDungeonAscii(floor, 'full');
    expect(baselineFog.split('\n').length).toBe(floor.height);
    expect(baselineFull).toContain('@');

    // Revoked Proxy floor -> ''
    const revokedFloorPair = Proxy.revocable(floor, {});
    revokedFloorPair.revoke();
    expect(() => renderDungeonAscii(revokedFloorPair.proxy, 'fog')).not.toThrow();
    expect(renderDungeonAscii(revokedFloorPair.proxy, 'fog')).toBe('');
    expect(renderDungeonAscii(revokedFloorPair.proxy, 'full')).toBe('');

    // Broken grid properties -> ''
    for (const prop of ['width', 'height', 'tiles'] as const) {
      const broken = withThrowingProp(floor, prop);
      expect(() => renderDungeonAscii(broken, 'fog'), `throwing floor.${prop}`).not.toThrow();
      expect(renderDungeonAscii(broken, 'fog')).toBe('');
    }
    const revokedTilesPair = Proxy.revocable(floor.tiles.slice(), {});
    revokedTilesPair.revoke();
    expect(renderDungeonAscii(asFloor({ ...floor, tiles: revokedTilesPair.proxy }), 'full')).toBe('');
    expect(
      renderDungeonAscii(asFloor({ ...floor, tiles: makeThrowingLengthArray(floor.tiles) }), 'full'),
    ).toBe('');

    // Throwing non-grid floor.* getters -> never throws in fog or full mode
    for (const prop of HOSTILE_FLOOR_PROPS) {
      const broken = withThrowingProp(floor, prop);
      expect(() => renderDungeonAscii(broken, 'fog'), `fog throwing floor.${prop}`).not.toThrow();
      expect(() => renderDungeonAscii(broken, 'full'), `full throwing floor.${prop}`).not.toThrow();
      expect(renderDungeonAscii(broken, 'fog').split('\n').length).toBe(floor.height);
      expect(renderDungeonAscii(broken, 'full').split('\n').length).toBe(floor.height);
    }

    // Throwing tiles[i], visible[i], explored[i], playerPos.x, encounter.pos, encounter.tier
    const badTilesFloor = asFloor({
      ...floor,
      tiles: makeThrowingArraySlot(floor.tiles, floor.playerPos.y * floor.width + floor.playerPos.x),
    });
    expect(() => renderDungeonAscii(badTilesFloor, 'full')).not.toThrow();

    const badVisFloor = asFloor({
      ...floor,
      visible: makeThrowingArraySlot(floor.visible, floor.playerPos.y * floor.width + floor.playerPos.x),
    });
    expect(() => renderDungeonAscii(badVisFloor, 'fog')).not.toThrow();

    const badExpFloor = asFloor({
      ...floor,
      explored: makeThrowingArraySlot(floor.explored, floor.playerPos.y * floor.width + floor.playerPos.x),
    });
    expect(() => renderDungeonAscii(badExpFloor, 'fog')).not.toThrow();

    const throwingPlayerPos = {};
    Object.defineProperty(throwingPlayerPos, 'x', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('throwing playerPos.x');
      },
    });
    expect(() =>
      renderDungeonAscii(asFloor({ ...floor, playerPos: throwingPlayerPos }), 'full'),
    ).not.toThrow();

    const throwingEnc = { id: 'enc_hostile', resolved: false };
    Object.defineProperty(throwingEnc, 'pos', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('throwing enc.pos');
      },
    });
    expect(() =>
      renderDungeonAscii(asFloor({ ...floor, encounters: [throwingEnc] }), 'full'),
    ).not.toThrow();

    // Single-snapshot read counts <= 1
    const counts: Record<string, number> = {};
    const tracked: Record<string, unknown> = { ...floor };
    for (const prop of ['width', 'height', 'tiles', ...HOSTILE_FLOOR_PROPS] as const) {
      counts[prop] = 0;
      const val = floor[prop];
      Object.defineProperty(tracked, prop, {
        configurable: true,
        enumerable: true,
        get() {
          counts[prop] = (counts[prop] ?? 0) + 1;
          return val;
        },
      });
    }
    expect(renderDungeonAscii(asFloor(tracked), 'fog')).toBe(baselineFog);
    for (const [prop, count] of Object.entries(counts)) {
      expect(count, `renderDungeonAscii read count for floor.${prop}`).toBeLessThanOrEqual(1);
    }
  });
});

describe('[WORLD-AUD-36.4][P1] igniteSteleBrazier & alertEncountersForSteleBrazier single-snapshot b.pos & enc.pos TOCTOU immunity', () => {
  it('1. reads matched b.pos, enc.pos, targetPos.x/y, and floor.playerPos strictly ONCE', () => {
    const { floor, brazierPos, brazier } = makeSynthetic2FBrazierFloor();
    const encBase = floor.encounters[0];
    if (encBase === undefined) {
      throw new Error('expected baseline encounter');
    }
    const readCounts = {
      bPos: 0,
      bId: 0,
      bRoomId: 0,
      bState: 0,
      bTurns: 0,
      bLight: 0,
      bAlert: 0,
      encPos: 0,
      encId: 0,
      encResolved: 0,
      encAiState: 0,
      encTier: 0,
      encGrace: 0,
      targetX: 0,
      targetY: 0,
      playerPos: 0,
    };

    const trackedBrazier: Record<string, unknown> = { ...brazier };
    Object.defineProperties(trackedBrazier, {
      pos: { configurable: true, enumerable: true, get: () => { readCounts.bPos++; return brazier.pos; } },
      id: { configurable: true, enumerable: true, get: () => { readCounts.bId++; return brazier.id; } },
      roomId: { configurable: true, enumerable: true, get: () => { readCounts.bRoomId++; return brazier.roomId; } },
      state: { configurable: true, enumerable: true, get: () => { readCounts.bState++; return brazier.state; } },
      turnsRemaining: { configurable: true, enumerable: true, get: () => { readCounts.bTurns++; return brazier.turnsRemaining; } },
      lightRadius: { configurable: true, enumerable: true, get: () => { readCounts.bLight++; return brazier.lightRadius; } },
      alertRadius: { configurable: true, enumerable: true, get: () => { readCounts.bAlert++; return brazier.alertRadius; } },
    });

    const trackedEnc: Record<string, unknown> = { ...encBase, disengageGraceSteps: undefined };
    Object.defineProperties(trackedEnc, {
      pos: { configurable: true, enumerable: true, get: () => { readCounts.encPos++; return encBase.pos; } },
      id: { configurable: true, enumerable: true, get: () => { readCounts.encId++; return encBase.id; } },
      resolved: { configurable: true, enumerable: true, get: () => { readCounts.encResolved++; return encBase.resolved; } },
      aiState: { configurable: true, enumerable: true, get: () => { readCounts.encAiState++; return encBase.aiState; } },
      tier: { configurable: true, enumerable: true, get: () => { readCounts.encTier++; return encBase.tier; } },
      disengageGraceSteps: { configurable: true, enumerable: true, get: () => { readCounts.encGrace++; return undefined; } },
    });

    const trackedFloorObj: Record<string, unknown> = {
      ...floor,
      encounters: [trackedEnc as unknown as EncounterNode],
    };
    Object.defineProperty(trackedFloorObj, 'playerPos', {
      configurable: true,
      enumerable: true,
      get() {
        readCounts.playerPos++;
        return floor.playerPos;
      },
    });

    const trackedTarget: Record<string, unknown> = {};
    Object.defineProperties(trackedTarget, {
      x: { configurable: true, enumerable: true, get: () => { readCounts.targetX++; return brazierPos.x; } },
      y: { configurable: true, enumerable: true, get: () => { readCounts.targetY++; return brazierPos.y; } },
    });

    const res = igniteSteleBrazier(
      asFloor(trackedFloorObj),
      [trackedBrazier as unknown as SteleBrazierNode],
      trackedTarget as unknown as Point,
    );

    expect(res.ignitedId).toBe(brazier.id);
    expect(res.alertedIds).toEqual(['enc_guard']);
    expect(res.braziers[0]?.state).toBe('lit');
    expect(res.braziers[0]?.turnsRemaining).toBe(6);
    expect(res.floor.encounters[0]?.aiState).toBe('chasing');

    expect(readCounts.bPos).toBe(1);
    expect(readCounts.bId).toBe(1);
    expect(readCounts.bRoomId).toBe(1);
    expect(readCounts.bState).toBe(1);
    expect(readCounts.bTurns).toBe(1);
    expect(readCounts.bLight).toBe(1);
    expect(readCounts.bAlert).toBe(1);
    expect(readCounts.encPos).toBe(1);
    expect(readCounts.encId).toBe(1);
    expect(readCounts.encResolved).toBe(1);
    expect(readCounts.encAiState).toBe(1);
    expect(readCounts.encTier).toBe(1);
    expect(readCounts.encGrace).toBe(1);
    expect(readCounts.targetX).toBe(1);
    expect(readCounts.targetY).toBe(1);
    expect(readCounts.playerPos).toBe(1);
  });

  it('2. blocks the zero-alert free giveaway when b.pos flips after read #1 (or read #7)', () => {
    // Test both flipping on read #2 (general single-snapshot proof) and flipping on read #8 (old spread exploit)
    for (const flipAfter of [1, 7] as const) {
      const { floor, brazierPos, brazier } = makeSynthetic2FBrazierFloor();
      let bPosReads = 0;
      const hostileBrazier: Record<string, unknown> = { ...brazier };
      Object.defineProperty(hostileBrazier, 'pos', {
        configurable: true,
        enumerable: true,
        get() {
          bPosReads += 1;
          // Early reads match targetPos (4, 2); later read flips to out-of-bounds (99, 99)
          // which previously turned igniteSteleBrazier into a risk-free lit brazier with alertedIds: []
          return bPosReads <= flipAfter ? { x: brazierPos.x, y: brazierPos.y } : { x: 99, y: 99 };
        },
      });

      const res = igniteSteleBrazier(
        floor,
        [hostileBrazier as unknown as SteleBrazierNode],
        brazierPos,
      );

      expect(bPosReads, `b.pos read count (flipAfter=${flipAfter})`).toBe(1);
      expect(res.ignitedId).toBe(brazier.id);
      expect(res.braziers[0]?.state).toBe('lit');
      expect(res.braziers[0]?.turnsRemaining).toBe(6);
      expect(res.braziers[0]?.pos).toEqual({ x: brazierPos.x, y: brazierPos.y });
      expect(res.alertedIds, `must alert enc_guard (flipAfter=${flipAfter})`).toEqual(['enc_guard']);
      expect(res.floor.encounters[0]?.aiState).toBe('chasing');
    }
  });

  it('3. blocks blind-corner 1-turn ambush protection bypass when enc.pos flips across reads', () => {
    const playerPos: Point = { x: 2, y: 2 };
    const adjacentPos: Point = { x: 3, y: 2 }; // manhattan === 1 from playerPos!
    const distantPos: Point = { x: 7, y: 2 }; // manhattan === 5 from playerPos, inside alertRadius=7

    // Baseline: stationary adjacent encounter at (3, 2) MUST stay 'idle' (blind-corner telegraph protected)
    const { floor: baseFloor, brazierPos, brazier } = makeSynthetic2FBrazierFloor({
      playerPos,
      encounters: [
        {
          id: 'enc_blind_corner',
          speciesId: 'night_hound',
          pos: adjacentPos,
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
      ],
    });
    const baselineRes = igniteSteleBrazier(baseFloor, [brazier], brazierPos);
    expect(baselineRes.ignitedId).toBe(brazier.id);
    expect(baselineRes.alertedIds).toEqual([]);
    expect(baselineRes.floor.encounters[0]?.aiState).toBe('idle');

    // Attack A: enc.pos returns adjacentPos on reads #1/#2 (bounds & brazier range),
    // flips to distantPos on read #3 (the blind-corner manhattan <= 1 guard!),
    // then flips back to adjacentPos on reads #4+ (BFS & clone).
    let encPosReadsA = 0;
    const blindEncBase = baseFloor.encounters[0];
    if (blindEncBase === undefined) {
      throw new Error('expected blind-corner encounter');
    }
    const hostileEncA: Record<string, unknown> = {
      ...blindEncBase,
    };
    Object.defineProperty(hostileEncA, 'pos', {
      configurable: true,
      enumerable: true,
      get() {
        encPosReadsA += 1;
        return encPosReadsA === 3 ? distantPos : adjacentPos;
      },
    });
    const floorA = asFloor({
      ...baseFloor,
      encounters: [hostileEncA as unknown as EncounterNode],
    });
    const resA = igniteSteleBrazier(floorA, [brazier], brazierPos);
    expect(encPosReadsA).toBe(1);
    expect(resA.alertedIds).toEqual([]);
    expect(resA.floor.encounters[0]?.aiState).toBe('idle');

    // Attack B: enc.pos returns distantPos on read #1, then flips to adjacentPos on read #2+
    // (trying to teleport a newly 'chasing' encounter adjacent to playerPos during clone)
    let encPosReadsB = 0;
    const hostileEncB: Record<string, unknown> = {
      ...blindEncBase,
    };
    Object.defineProperty(hostileEncB, 'pos', {
      configurable: true,
      enumerable: true,
      get() {
        encPosReadsB += 1;
        return encPosReadsB === 1 ? distantPos : adjacentPos;
      },
    });
    const floorB = asFloor({
      ...baseFloor,
      encounters: [hostileEncB as unknown as EncounterNode],
    });
    const resB = igniteSteleBrazier(floorB, [brazier], brazierPos);
    expect(encPosReadsB).toBe(1);
    expect(resB.alertedIds).toEqual(['enc_blind_corner']);
    expect(resB.floor.encounters[0]?.aiState).toBe('chasing');
    expect(resB.floor.encounters[0]?.pos).toEqual(distantPos);
  });
});

describe('[WORLD-AUD-35.2-validator][P2] validateDungeonFloor revoked Proxy & throwing getter hardening', () => {
  const validFloor = generateDungeonFloor(makeRng(3502), {
    floorIndex: 1,
    width: 44,
    height: 28,
    isBossFloor: false,
    ...ALL_SIX_FLAGS,
  });

  it('1. positive baseline: valid generated 1F..5F floors still validate ok: true with intact metrics', () => {
    expect(validateDungeonFloor(validFloor).ok).toBe(true);
    for (const floorIndex of [1, 2, 3, 4, 5] as const) {
      const generated = generateDungeonFloor(makeRng(3520 + floorIndex), {
        floorIndex,
        width: 44,
        height: 28,
        isBossFloor: floorIndex === 3 || floorIndex === 5,
        ...ALL_SIX_FLAGS,
      });
      const res = validateDungeonFloor(generated);
      expect(res.ok, `floor ${floorIndex} errors: ${res.errors.join('; ')}`).toBe(true);
      expect(res.metrics.roomCount).toBeGreaterThanOrEqual(2);
      expect(res.metrics.walkableTiles).toBeGreaterThan(0);
    }
  });

  it('2. returns structured { ok: false, errors, metrics: empty } on revoked Proxy floor without throwing', () => {
    const revokedPair = Proxy.revocable(validFloor, {});
    revokedPair.revoke();
    let res: ReturnType<typeof validateDungeonFloor> | undefined;
    expect(() => {
      res = validateDungeonFloor(revokedPair.proxy);
    }).not.toThrow();
    expect(res?.ok).toBe(false);
    expect(res?.errors.length).toBeGreaterThan(0);
    expect(res?.metrics).toEqual(EMPTY_METRICS);
  });

  it('3. returns structured { ok: false, errors, metrics: empty } on throwing getters for EVERY floor.* property', () => {
    const allProps = [
      'width',
      'height',
      'floorIndex',
      'visionRadius',
      'tiles',
      'visible',
      'explored',
      'rooms',
      'isBossFloor',
      'stairsUnlocked',
      'playerPos',
      'stairsPos',
      'encounters',
      'shrines',
      'sanctuaries',
      'vaults',
      'altars',
      'eliteTrials',
      'traps',
      'secretRooms',
    ] as const;

    for (const prop of allProps) {
      const broken = withThrowingProp(validFloor, prop);
      let res: ReturnType<typeof validateDungeonFloor> | undefined;
      expect(() => {
        res = validateDungeonFloor(broken);
      }, `throwing floor.${prop}`).not.toThrow();
      expect(res?.ok, `ok=false for throwing floor.${prop}`).toBe(false);
      expect(res?.errors.length, `non-empty errors for throwing floor.${prop}`).toBeGreaterThan(0);
      expect(res?.metrics, `empty metrics for throwing floor.${prop}`).toEqual(EMPTY_METRICS);
    }
  });

  it('4. returns structured { ok: false, errors, metrics: empty } on throwing element getters, nested getters, and revoked Proxy arrays/options', () => {
    const cases: Array<{ readonly label: string; readonly floor: DungeonFloor; readonly options?: ValidateDungeonOptions }> = [];

    // Throwing element getters in tiles[i], visible[i], explored[i], rooms[i]
    cases.push({
      label: 'tiles[0] getter throws',
      floor: asFloor({ ...validFloor, tiles: makeThrowingArraySlot(validFloor.tiles, 0) }),
    });
    cases.push({
      label: 'visible[0] getter throws',
      floor: asFloor({ ...validFloor, visible: makeThrowingArraySlot(validFloor.visible, 0) }),
    });
    cases.push({
      label: 'explored[0] getter throws',
      floor: asFloor({ ...validFloor, explored: makeThrowingArraySlot(validFloor.explored, 0) }),
    });
    cases.push({
      label: 'rooms[0] getter throws',
      floor: asFloor({ ...validFloor, rooms: makeThrowingArraySlot(validFloor.rooms, 0) }),
    });

    const firstRoom = validFloor.rooms[0];
    if (firstRoom === undefined) {
      throw new Error('expected validFloor.rooms[0]');
    }

    // Throwing room nested field & center.x
    const badRoomObj: Record<string, unknown> = { ...firstRoom };
    Object.defineProperty(badRoomObj, 'width', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('throwing room.width');
      },
    });
    cases.push({
      label: 'rooms[0].width throws',
      floor: asFloor({
        ...validFloor,
        rooms: [badRoomObj as unknown as Room, ...validFloor.rooms.slice(1)],
      }),
    });

    const badCenterObj: Record<string, unknown> = { ...firstRoom.center };
    Object.defineProperty(badCenterObj, 'x', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('throwing room.center.x');
      },
    });
    cases.push({
      label: 'rooms[0].center.x throws',
      floor: asFloor({
        ...validFloor,
        rooms: [{ ...firstRoom, center: badCenterObj as unknown as Point }, ...validFloor.rooms.slice(1)],
      }),
    });

    // Throwing playerPos.x / stairsPos.y
    const badPlayerPos: Record<string, unknown> = { x: 1, y: 1 };
    Object.defineProperty(badPlayerPos, 'x', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('throwing playerPos.x');
      },
    });
    cases.push({
      label: 'playerPos.x throws',
      floor: asFloor({ ...validFloor, playerPos: badPlayerPos }),
    });

    const badStairsPos: Record<string, unknown> = { x: 1, y: 1 };
    Object.defineProperty(badStairsPos, 'y', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('throwing stairsPos.y');
      },
    });
    cases.push({
      label: 'stairsPos.y throws',
      floor: asFloor({ ...validFloor, stairsPos: badStairsPos }),
    });

    // Throwing encounter[0].pos and shrine[0].id
    const firstEnc = validFloor.encounters[0];
    if (firstEnc !== undefined) {
      const badEnc: Record<string, unknown> = { ...firstEnc };
      Object.defineProperty(badEnc, 'pos', {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error('throwing enc.pos');
        },
      });
      cases.push({
        label: 'encounters[0].pos throws',
        floor: asFloor({
          ...validFloor,
          encounters: [badEnc as unknown as EncounterNode, ...validFloor.encounters.slice(1)],
        }),
      });
    }
    const firstShrine = validFloor.shrines[0];
    if (firstShrine !== undefined) {
      const badShrine: Record<string, unknown> = { ...firstShrine };
      Object.defineProperty(badShrine, 'id', {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error('throwing shrine.id');
        },
      });
      cases.push({
        label: 'shrines[0].id throws',
        floor: asFloor({
          ...validFloor,
          shrines: [badShrine, ...validFloor.shrines.slice(1)],
        }),
      });
    }

    // Revoked Proxy arrays & throwing .length
    const revokedTiles = Proxy.revocable(validFloor.tiles.slice(), {});
    revokedTiles.revoke();
    cases.push({
      label: 'revoked Proxy tiles',
      floor: asFloor({ ...validFloor, tiles: revokedTiles.proxy }),
    });
    cases.push({
      label: 'throwing tiles.length',
      floor: asFloor({ ...validFloor, tiles: makeThrowingLengthArray(validFloor.tiles) }),
    });

    const revokedRooms = Proxy.revocable(validFloor.rooms.slice(), {});
    revokedRooms.revoke();
    cases.push({
      label: 'revoked Proxy rooms',
      floor: asFloor({ ...validFloor, rooms: revokedRooms.proxy }),
    });

    const revokedRoomElem = Proxy.revocable(firstRoom, {});
    revokedRoomElem.revoke();
    cases.push({
      label: 'revoked Proxy rooms[0]',
      floor: asFloor({
        ...validFloor,
        rooms: [revokedRoomElem.proxy, ...validFloor.rooms.slice(1)],
      }),
    });

    const revokedOptions = Proxy.revocable<ValidateDungeonOptions>({}, {});
    revokedOptions.revoke();
    cases.push({
      label: 'revoked Proxy options',
      floor: validFloor,
      options: revokedOptions.proxy,
    });

    for (const c of cases) {
      let res: ReturnType<typeof validateDungeonFloor> | undefined;
      expect(() => {
        res = validateDungeonFloor(c.floor, c.options);
      }, c.label).not.toThrow();
      expect(res?.ok, `ok=false (${c.label})`).toBe(false);
      expect(res?.errors.length, `errors non-empty (${c.label})`).toBeGreaterThan(0);
      expect(res?.metrics, `empty metrics (${c.label})`).toEqual(EMPTY_METRICS);
    }
  });
});

describe('[WORLD-AUD-36.R2][P1] igniteSteleBrazier single-snapshot floor.visible/explored when !visDiff.changed && alerted + EncounterNode required overrides', () => {
  it('1. reads floor.visible and floor.explored strictly ONCE when visionRadius=10 (!visDiff.changed && alerted) and blocks read-#2 flipping getters', () => {
    const { floor, brazierPos, brazier } = makeSynthetic2FBrazierFloor({
      visionRadius: 10,
    });
    // Confirm precondition: with visionRadius=10, lighting the brazier adds no new visibility
    // while still alerting enc_guard (alerted.nextEncounters !== null && !visDiff.changed).
    const baseline = igniteSteleBrazier(floor, [brazier], brazierPos);
    expect(baseline.ignitedId).toBe(brazier.id);
    expect(baseline.alertedIds).toEqual(['enc_guard']);
    expect(baseline.floor).not.toBe(floor);
    expect(baseline.floor.visible).toBe(floor.visible);
    expect(baseline.floor.explored).toBe(floor.explored);

    // 1a. Strict read-count === 1 for floor.visible & floor.explored
    const readCounts: Record<string, number> = { visible: 0, explored: 0 };
    const tracked: Record<string, unknown> = { ...floor };
    Object.defineProperties(tracked, {
      visible: {
        configurable: true,
        enumerable: true,
        get() {
          readCounts['visible'] = (readCounts['visible'] ?? 0) + 1;
          return floor.visible;
        },
      },
      explored: {
        configurable: true,
        enumerable: true,
        get() {
          readCounts['explored'] = (readCounts['explored'] ?? 0) + 1;
          return floor.explored;
        },
      },
    });
    const trackedRes = igniteSteleBrazier(asFloor(tracked), [brazier], brazierPos);
    expect(trackedRes.ignitedId).toBe(brazier.id);
    expect(trackedRes.alertedIds).toEqual(['enc_guard']);
    expect(readCounts['visible']).toBe(1);
    expect(readCounts['explored']).toBe(1);
    expect(trackedRes.floor.visible).toBe(floor.visible);
    expect(trackedRes.floor.explored).toBe(floor.explored);

    // 1b. Read-#2 flipping getters returning [], null, or all-false cannot corrupt res.floor.visible/explored
    const corruptedValues: readonly unknown[] = [
      [],
      null,
      new Array<boolean>(floor.width * floor.height).fill(false),
    ];
    for (const corrupted of corruptedValues) {
      let visReads = 0;
      let expReads = 0;
      const hostile: Record<string, unknown> = { ...floor };
      Object.defineProperties(hostile, {
        visible: {
          configurable: true,
          enumerable: true,
          get() {
            visReads += 1;
            return visReads === 1 ? floor.visible : corrupted;
          },
        },
        explored: {
          configurable: true,
          enumerable: true,
          get() {
            expReads += 1;
            return expReads === 1 ? floor.explored : corrupted;
          },
        },
      });
      const res = igniteSteleBrazier(asFloor(hostile), [brazier], brazierPos);
      expect(visReads).toBe(1);
      expect(expReads).toBe(1);
      expect(res.ignitedId).toBe(brazier.id);
      expect(res.alertedIds).toEqual(['enc_guard']);
      expect(res.floor.visible).toBe(floor.visible);
      expect(res.floor.explored).toBe(floor.explored);
    }
  });

  it('2. materializes required EncounterNode fields (id, resolved, tier, pos) as own plain properties even when sourced from prototype/non-enumerable getters, while keeping optional disengageGraceSteps out when absent', () => {
    const { floor, brazierPos, brazier } = makeSynthetic2FBrazierFloor({
      visionRadius: 10,
    });
    const encBase = floor.encounters[0];
    if (encBase === undefined) {
      throw new Error('expected baseline encounter');
    }

    const protoReads = { id: 0, resolved: 0, tier: 0, pos: 0 };
    const encProto = Object.create(null) as Record<string, unknown>;
    Object.defineProperties(encProto, {
      id: {
        configurable: true,
        enumerable: false,
        get() {
          protoReads.id += 1;
          return encBase.id;
        },
      },
      resolved: {
        configurable: true,
        enumerable: false,
        get() {
          protoReads.resolved += 1;
          return encBase.resolved;
        },
      },
      tier: {
        configurable: true,
        enumerable: false,
        get() {
          protoReads.tier += 1;
          return encBase.tier;
        },
      },
      pos: {
        configurable: true,
        enumerable: false,
        get() {
          protoReads.pos += 1;
          return encBase.pos;
        },
      },
    });
    const protoEnc = Object.create(encProto) as Record<string, unknown>;
    protoEnc['speciesId'] = encBase.speciesId;
    protoEnc['aiState'] = encBase.aiState;
    protoEnc['aggroRadius'] = encBase.aggroRadius;

    const customFloor = asFloor({
      ...floor,
      encounters: [protoEnc as unknown as EncounterNode],
    });
    const res = igniteSteleBrazier(customFloor, [brazier], brazierPos);
    expect(res.ignitedId).toBe(brazier.id);
    expect(res.alertedIds).toEqual([encBase.id]);
    expect(protoReads).toEqual({ id: 1, resolved: 1, tier: 1, pos: 1 });

    const updatedEnc = res.floor.encounters[0];
    expect(updatedEnc).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(updatedEnc, 'id')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(updatedEnc, 'resolved')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(updatedEnc, 'aiState')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(updatedEnc, 'tier')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(updatedEnc, 'pos')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(updatedEnc, 'disengageGraceSteps')).toBe(false);
    expect(updatedEnc?.id).toBe(encBase.id);
    expect(updatedEnc?.resolved).toBe(false);
    expect(updatedEnc?.aiState).toBe('chasing');
    expect(updatedEnc?.tier).toBe('common');
    expect(updatedEnc?.pos).toEqual(encBase.pos);
  });
});

describe('[WORLD-AUD-36.R2][P2] Sibling themes.ts functions hardening (advanceSteleBraziers, advancePatrolLanterns, advanceCorrodeTide, isTileUnderCorrodeTide)', () => {
  it('1. advanceSteleBraziers handles revoked Proxies, throwing getters, cloneObjectSafe failures, and flipping TOCTOU getters cleanly while preserving valid baseline parity', () => {
    const { brazier } = makeSynthetic2FBrazierFloor();
    const unlit: readonly SteleBrazierNode[] = [brazier];
    expect(advanceSteleBraziers(unlit)).toBe(unlit);

    const litExt = { ...brazier, state: 'lit' as const, turnsRemaining: 2, customTag: 'r2_ok' };
    const tick1 = advanceSteleBraziers([litExt]);
    expect(tick1[0]?.state).toBe('lit');
    expect(tick1[0]?.turnsRemaining).toBe(1);
    expect((tick1[0] as unknown as Record<string, unknown>)['customTag']).toBe('r2_ok');
    const tick2 = advanceSteleBraziers(tick1);
    expect(tick2[0]?.state).toBe('spent');
    expect(tick2[0]?.turnsRemaining).toBe(0);
    expect(advanceSteleBraziers(tick2)).toBe(tick2);

    // Revoked Proxy array -> []
    const revokedArr = Proxy.revocable([litExt], {});
    revokedArr.revoke();
    expect(() => advanceSteleBraziers(revokedArr.proxy)).not.toThrow();
    expect(advanceSteleBraziers(revokedArr.proxy)).toEqual([]);

    // Throwing array.length & throwing array slot -> []
    expect(() => advanceSteleBraziers(makeThrowingLengthArray([litExt]))).not.toThrow();
    expect(advanceSteleBraziers(makeThrowingLengthArray([litExt]))).toEqual([]);
    expect(() => advanceSteleBraziers(makeThrowingArraySlot([litExt], 0))).not.toThrow();
    expect(advanceSteleBraziers(makeThrowingArraySlot([litExt], 0))).toEqual([]);

    // Revoked Proxy element inside braziers -> fail closed without throwing
    const revokedElem = Proxy.revocable(litExt, {});
    revokedElem.revoke();
    const withRevokedElem = [litExt, revokedElem.proxy];
    expect(() => advanceSteleBraziers(withRevokedElem)).not.toThrow();
    expect(advanceSteleBraziers(withRevokedElem)).toBe(withRevokedElem);

    // Throwing state, turnsRemaining, customMeta getters, and Proxy ownKeys on lit element -> fail closed cleanly
    for (const prop of ['state', 'turnsRemaining', 'customMeta'] as const) {
      const broken: Record<string, unknown> = { ...litExt };
      Object.defineProperty(broken, prop, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`throwing brazier.${prop}`);
        },
      });
      const list = [broken as unknown as SteleBrazierNode];
      let out: readonly SteleBrazierNode[] | undefined;
      expect(() => {
        out = advanceSteleBraziers(list);
      }, `throwing brazier.${prop}`).not.toThrow();
      expect(out).toBe(list);
    }

    const ownKeysProxy = new Proxy(litExt, {
      ownKeys() {
        throw new Error('throwing brazier ownKeys');
      },
    });
    const ownKeysList = [ownKeysProxy];
    expect(() => advanceSteleBraziers(ownKeysList)).not.toThrow();
    expect(advanceSteleBraziers(ownKeysList)).toBe(ownKeysList);

    // Flipping TOCTOU getters on b.state & b.turnsRemaining: read strictly ONCE!
    let stateReads = 0;
    let turnsReads = 0;
    const flippingBrazier: Record<string, unknown> = { ...litExt };
    Object.defineProperties(flippingBrazier, {
      state: {
        configurable: true,
        enumerable: true,
        get() {
          stateReads += 1;
          if (stateReads === 1) return 'lit';
          throw new Error('TOCTOU second read of brazier.state');
        },
      },
      turnsRemaining: {
        configurable: true,
        enumerable: true,
        get() {
          turnsReads += 1;
          if (turnsReads === 1) return 3;
          throw new Error('TOCTOU second read of brazier.turnsRemaining');
        },
      },
    });
    const flippedOut = advanceSteleBraziers([flippingBrazier as unknown as SteleBrazierNode]);
    expect(stateReads).toBe(1);
    expect(turnsReads).toBe(1);
    expect(flippedOut[0]?.state).toBe('lit');
    expect(flippedOut[0]?.turnsRemaining).toBe(2);
  });

  it('2. advancePatrolLanterns snapshots route/length/routeIndex/id/lightRadius ONCE and handles revoked Proxies, throwing getters, and flipping TOCTOU getters cleanly', () => {
    const validLantern: PatrolLanternNode = {
      id: 'lantern_0',
      route: [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
        { x: 3, y: 1 },
      ],
      routeIndex: 0,
      lightRadius: 3,
    };
    const emptyLantern: PatrolLanternNode = {
      id: 'lantern_empty',
      route: [],
      routeIndex: 0,
      lightRadius: 3,
    };

    // Baseline parity
    const stepped = advancePatrolLanterns([validLantern, emptyLantern], 2);
    expect(stepped[0]?.routeIndex).toBe(2);
    expect(stepped[0]?.route).toBe(validLantern.route);
    expect(stepped[1]).toBe(emptyLantern);

    // Revoked Proxy array, throwing length, throwing slot -> []
    const revokedArr = Proxy.revocable([validLantern], {});
    revokedArr.revoke();
    expect(() => advancePatrolLanterns(revokedArr.proxy, 1)).not.toThrow();
    expect(advancePatrolLanterns(revokedArr.proxy, 1)).toEqual([]);
    expect(advancePatrolLanterns(makeThrowingLengthArray([validLantern]), 1)).toEqual([]);
    expect(advancePatrolLanterns(makeThrowingArraySlot([validLantern], 0), 1)).toEqual([]);

    // Revoked Proxy lantern element & revoked Proxy lantern.route -> never throws
    const revokedElem = Proxy.revocable(validLantern, {});
    revokedElem.revoke();
    expect(() => advancePatrolLanterns([revokedElem.proxy], 1)).not.toThrow();
    expect(advancePatrolLanterns([revokedElem.proxy], 1)[0]).toBe(revokedElem.proxy);

    const revokedRoute = Proxy.revocable(validLantern.route.slice(), {});
    revokedRoute.revoke();
    const withRevokedRoute = { ...validLantern, route: revokedRoute.proxy };
    expect(() => advancePatrolLanterns([withRevokedRoute], 1)).not.toThrow();
    expect(advancePatrolLanterns([withRevokedRoute], 1)[0]).toBe(withRevokedRoute);

    // Throwing getters on route, route.length, routeIndex, id, lightRadius -> never throws
    for (const prop of ['route', 'routeIndex', 'id', 'lightRadius'] as const) {
      const broken: Record<string, unknown> = { ...validLantern };
      Object.defineProperty(broken, prop, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`throwing lantern.${prop}`);
        },
      });
      const list = [broken as unknown as PatrolLanternNode];
      expect(() => advancePatrolLanterns(list, 1), `throwing lantern.${prop}`).not.toThrow();
      expect(advancePatrolLanterns(list, 1)[0]).toBe(list[0]);
    }

    const withThrowingRouteLen = {
      ...validLantern,
      route: makeThrowingLengthArray(validLantern.route),
    };
    expect(() => advancePatrolLanterns([withThrowingRouteLen], 1)).not.toThrow();
    expect(advancePatrolLanterns([withThrowingRouteLen], 1)[0]).toBe(withThrowingRouteLen);

    // Single-snapshot + flipping TOCTOU getters on route, route.length, routeIndex, id, lightRadius
    const reads = { route: 0, routeLen: 0, routeIndex: 0, id: 0, lightRadius: 0 };
    const trackedRoute = new Proxy(validLantern.route.slice(), {
      get(target, prop, receiver) {
        if (prop === 'length') {
          reads.routeLen += 1;
          if (reads.routeLen === 1) return target.length;
          throw new Error('TOCTOU second read of lantern.route.length');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const flippingLantern: Record<string, unknown> = {};
    Object.defineProperties(flippingLantern, {
      route: {
        configurable: true,
        enumerable: true,
        get() {
          reads.route += 1;
          if (reads.route === 1) return trackedRoute;
          return null;
        },
      },
      routeIndex: {
        configurable: true,
        enumerable: true,
        get() {
          reads.routeIndex += 1;
          if (reads.routeIndex === 1) return 1;
          throw new Error('TOCTOU second read of lantern.routeIndex');
        },
      },
      id: {
        configurable: true,
        enumerable: true,
        get() {
          reads.id += 1;
          if (reads.id === 1) return 'lantern_toctou';
          throw new Error('TOCTOU second read of lantern.id');
        },
      },
      lightRadius: {
        configurable: true,
        enumerable: true,
        get() {
          reads.lightRadius += 1;
          if (reads.lightRadius === 1) return 3;
          throw new Error('TOCTOU second read of lantern.lightRadius');
        },
      },
    });

    const out = advancePatrolLanterns([flippingLantern as unknown as PatrolLanternNode], 1);
    expect(reads).toEqual({ route: 1, routeLen: 1, routeIndex: 1, id: 1, lightRadius: 1 });
    expect(out[0]?.id).toBe('lantern_toctou');
    expect(out[0]?.route).toBe(trackedRoute);
    expect(out[0]?.routeIndex).toBe(2);
    expect(out[0]?.lightRadius).toBe(3);
  });

  it('3. advanceCorrodeTide snapshots period/turn/phase/floodedMask ONCE and handles revoked Proxies, throwing getters, and flipping TOCTOU getters cleanly', () => {
    const mask: readonly boolean[] = [false, true, false, false];
    const baseState: CorrodeTideTileState = {
      period: 4,
      turn: 0,
      phase: 'calm',
      floodedMask: mask,
    };

    // Baseline parity
    expect(advanceCorrodeTide(baseState, 0)).toBe(baseState);
    const turn3 = advanceCorrodeTide(baseState, 3);
    expect(turn3).toEqual({ period: 4, turn: 3, phase: 'surge', floodedMask: mask });
    expect(turn3.floodedMask).toBe(mask);

    // Revoked Proxy prev -> safe default
    const revokedPrev = Proxy.revocable(baseState, {});
    revokedPrev.revoke();
    expect(() => advanceCorrodeTide(revokedPrev.proxy, 3)).not.toThrow();
    expect(advanceCorrodeTide(revokedPrev.proxy, 3)).toEqual({
      period: 0,
      turn: 3,
      phase: 'calm',
      floodedMask: [],
    });

    // Revoked Proxy prev.floodedMask -> safe empty floodedMask
    const revokedMask = Proxy.revocable(mask.slice(), {});
    revokedMask.revoke();
    const withRevokedMask: CorrodeTideTileState = { ...baseState, floodedMask: revokedMask.proxy };
    expect(() => advanceCorrodeTide(withRevokedMask, 3)).not.toThrow();
    expect(advanceCorrodeTide(withRevokedMask, 3)).toEqual({
      period: 4,
      turn: 3,
      phase: 'surge',
      floodedMask: [],
    });

    // Throwing getters on period, turn, phase, floodedMask -> fail closed cleanly
    for (const prop of ['period', 'turn', 'phase', 'floodedMask'] as const) {
      const broken: Record<string, unknown> = { ...baseState };
      Object.defineProperty(broken, prop, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`throwing prev.${prop}`);
        },
      });
      let out: CorrodeTideTileState | undefined;
      expect(() => {
        out = advanceCorrodeTide(broken as unknown as CorrodeTideTileState, 3);
      }, `throwing prev.${prop}`).not.toThrow();
      expect(out).toEqual({ period: 0, turn: 3, phase: 'calm', floodedMask: [] });
    }

    // Throwing prev.floodedMask.length -> safe empty floodedMask
    const throwingMaskLenState: CorrodeTideTileState = {
      ...baseState,
      floodedMask: makeThrowingLengthArray(mask),
    };
    expect(() => advanceCorrodeTide(throwingMaskLenState, 3)).not.toThrow();
    expect(advanceCorrodeTide(throwingMaskLenState, 3).floodedMask).toEqual([]);

    // Flipping TOCTOU getters: each of period, turn, phase, floodedMask read strictly ONCE!
    const reads = { period: 0, turn: 0, phase: 0, floodedMask: 0 };
    const flippingState: Record<string, unknown> = {};
    Object.defineProperties(flippingState, {
      period: {
        configurable: true,
        enumerable: true,
        get() {
          reads.period += 1;
          if (reads.period === 1) return 4;
          return 0;
        },
      },
      turn: {
        configurable: true,
        enumerable: true,
        get() {
          reads.turn += 1;
          if (reads.turn === 1) return 0;
          throw new Error('TOCTOU second read of prev.turn');
        },
      },
      phase: {
        configurable: true,
        enumerable: true,
        get() {
          reads.phase += 1;
          if (reads.phase === 1) return 'calm';
          throw new Error('TOCTOU second read of prev.phase');
        },
      },
      floodedMask: {
        configurable: true,
        enumerable: true,
        get() {
          reads.floodedMask += 1;
          if (reads.floodedMask === 1) return mask;
          return null;
        },
      },
    });
    const advanced = advanceCorrodeTide(flippingState as unknown as CorrodeTideTileState, 3);
    expect(reads).toEqual({ period: 1, turn: 1, phase: 1, floodedMask: 1 });
    expect(advanced.period).toBe(4);
    expect(advanced.turn).toBe(3);
    expect(advanced.phase).toBe('surge');
    expect(advanced.floodedMask).toBe(mask);
  });

  it('4. isTileUnderCorrodeTide snapshots phase & floodedMask ONCE and handles revoked Proxies, throwing getters, and flipping TOCTOU getters cleanly', () => {
    const mask: readonly boolean[] = [false, true, false, false];
    const surgeState: CorrodeTideTileState = {
      period: 4,
      turn: 3,
      phase: 'surge',
      floodedMask: mask,
    };
    const calmState: CorrodeTideTileState = {
      period: 4,
      turn: 0,
      phase: 'calm',
      floodedMask: mask,
    };

    // Baseline parity
    expect(isTileUnderCorrodeTide(surgeState, 1, 0, 2)).toBe(true);
    expect(isTileUnderCorrodeTide(surgeState, 0, 0, 2)).toBe(false);
    expect(isTileUnderCorrodeTide(calmState, 1, 0, 2)).toBe(false);

    // Revoked Proxy state & revoked Proxy floodedMask -> false
    const revokedState = Proxy.revocable(surgeState, {});
    revokedState.revoke();
    expect(() => isTileUnderCorrodeTide(revokedState.proxy, 1, 0, 2)).not.toThrow();
    expect(isTileUnderCorrodeTide(revokedState.proxy, 1, 0, 2)).toBe(false);

    const revokedMask = Proxy.revocable(mask.slice(), {});
    revokedMask.revoke();
    expect(() =>
      isTileUnderCorrodeTide({ ...surgeState, floodedMask: revokedMask.proxy }, 1, 0, 2),
    ).not.toThrow();
    expect(
      isTileUnderCorrodeTide({ ...surgeState, floodedMask: revokedMask.proxy }, 1, 0, 2),
    ).toBe(false);

    // Throwing phase, floodedMask, floodedMask.length, floodedMask[idx] -> false
    for (const prop of ['phase', 'floodedMask'] as const) {
      const broken: Record<string, unknown> = { ...surgeState };
      Object.defineProperty(broken, prop, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`throwing state.${prop}`);
        },
      });
      expect(() =>
        isTileUnderCorrodeTide(broken as unknown as CorrodeTideTileState, 1, 0, 2),
      ).not.toThrow();
      expect(
        isTileUnderCorrodeTide(broken as unknown as CorrodeTideTileState, 1, 0, 2),
      ).toBe(false);
    }
    expect(
      isTileUnderCorrodeTide(
        { ...surgeState, floodedMask: makeThrowingLengthArray(mask) },
        1,
        0,
        2,
      ),
    ).toBe(false);
    expect(
      isTileUnderCorrodeTide(
        { ...surgeState, floodedMask: makeThrowingArraySlot(mask, 1) },
        1,
        0,
        2,
      ),
    ).toBe(false);

    // Flipping TOCTOU getters on phase & floodedMask -> read strictly ONCE
    let phaseReads = 0;
    let maskReads = 0;
    const flipping: Record<string, unknown> = { period: 4, turn: 3 };
    Object.defineProperties(flipping, {
      phase: {
        configurable: true,
        enumerable: true,
        get() {
          phaseReads += 1;
          if (phaseReads === 1) return 'surge';
          return 'calm';
        },
      },
      floodedMask: {
        configurable: true,
        enumerable: true,
        get() {
          maskReads += 1;
          if (maskReads === 1) return mask;
          return null;
        },
      },
    });
    expect(isTileUnderCorrodeTide(flipping as unknown as CorrodeTideTileState, 1, 0, 2)).toBe(true);
    expect(phaseReads).toBe(1);
    expect(maskReads).toBe(1);
  });
});

describe('[WORLD-AUD-36.R2][P2] Uncapped Proxy length > 0xffffffff fail-closed without RangeError in themes.ts and ascii.ts', () => {
  it('1. themes.ts functions reject uncapped Proxy length 0x100000000 without throwing RangeError', () => {
    const floor2F = generateDungeonFloor(makeRng(3621), {
      floorIndex: 2,
      width: 32,
      height: 20,
      isBossFloor: false,
      ...ALL_SIX_FLAGS,
    });
    const floor3F = generateDungeonFloor(makeRng(3622), {
      floorIndex: 3,
      width: 32,
      height: 20,
      isBossFloor: true,
      ...ALL_SIX_FLAGS,
    });
    const floor4F = generateDungeonFloor(makeRng(3623), {
      floorIndex: 4,
      width: 32,
      height: 20,
      isBossFloor: false,
      ...ALL_SIX_FLAGS,
    });
    const { floor: synthFloor, brazierPos, brazier } = makeSynthetic2FBrazierFloor();

    const hugeRooms = makeHugeLengthProxy<Room>();
    const hugeEncounters = makeHugeLengthProxy<EncounterNode>();
    const hugeBraziers = makeHugeLengthProxy<SteleBrazierNode>();
    const hugeLanterns = makeHugeLengthProxy<PatrolLanternNode>();
    const hugeMask = makeHugeLengthProxy<boolean>();
    const hugeRoute = makeHugeLengthProxy<Point>();

    expect(() => createPatrolLanterns(asFloor({ ...floor3F, rooms: hugeRooms }))).not.toThrow();
    expect(createPatrolLanterns(asFloor({ ...floor3F, rooms: hugeRooms }))).toEqual([]);

    expect(() => createSteleBraziers(asFloor({ ...floor2F, rooms: hugeRooms }))).not.toThrow();
    expect(createSteleBraziers(asFloor({ ...floor2F, rooms: hugeRooms }))).toEqual([]);
    expect(() =>
      createSteleBraziers(asFloor({ ...floor2F, encounters: hugeEncounters })),
    ).not.toThrow();
    expect(createSteleBraziers(asFloor({ ...floor2F, encounters: hugeEncounters }))).toEqual([]);

    expect(() => buildCorrodeTideMask(asFloor({ ...floor4F, rooms: hugeRooms }))).not.toThrow();
    expect(buildCorrodeTideMask(asFloor({ ...floor4F, rooms: hugeRooms }))).toEqual(
      new Array<boolean>(floor4F.width * floor4F.height).fill(false),
    );
    expect(() => evaluateCorrodeTide(floor4F, 3, hugeMask)).not.toThrow();

    expect(() => applyPatrolLanternVisibility(floor3F, hugeLanterns)).not.toThrow();
    expect(() =>
      applyPatrolLanternVisibility(asFloor({ ...floor3F, visible: hugeMask }), []),
    ).not.toThrow();

    expect(() => applySteleBrazierVisibility(synthFloor, hugeBraziers)).not.toThrow();
    expect(() =>
      applySteleBrazierVisibility(asFloor({ ...synthFloor, visible: hugeMask }), [brazier]),
    ).not.toThrow();

    expect(() => igniteSteleBrazier(synthFloor, hugeBraziers, brazierPos)).not.toThrow();
    const igniteHugeBraziers = igniteSteleBrazier(synthFloor, hugeBraziers, brazierPos);
    expect(igniteHugeBraziers.ignitedId).toBeUndefined();
    expect(igniteHugeBraziers.alertedIds).toEqual([]);
    expect(igniteHugeBraziers.floor).toBe(synthFloor);

    const floorHugeEnc = asFloor({ ...synthFloor, encounters: hugeEncounters });
    expect(() => igniteSteleBrazier(floorHugeEnc, [brazier], brazierPos)).not.toThrow();
    const igniteHugeEnc = igniteSteleBrazier(floorHugeEnc, [brazier], brazierPos);
    expect(igniteHugeEnc.ignitedId).toBeUndefined();
    expect(igniteHugeEnc.alertedIds).toEqual([]);
    expect(igniteHugeEnc.floor).toBe(floorHugeEnc);

    expect(() => advanceSteleBraziers(hugeBraziers)).not.toThrow();
    expect(advanceSteleBraziers(hugeBraziers)).toEqual([]);

    expect(() => advancePatrolLanterns(hugeLanterns, 1)).not.toThrow();
    expect(advancePatrolLanterns(hugeLanterns, 1)).toEqual([]);
    const lanternHugeRoute: PatrolLanternNode = {
      id: 'huge_route',
      route: hugeRoute,
      routeIndex: 0,
      lightRadius: 3,
    };
    expect(() => advancePatrolLanterns([lanternHugeRoute], 1)).not.toThrow();
    expect(advancePatrolLanterns([lanternHugeRoute], 1)[0]).toBe(lanternHugeRoute);

    expect(() =>
      advanceCorrodeTide({ period: 4, turn: 0, phase: 'calm', floodedMask: hugeMask }, 3),
    ).not.toThrow();
    expect(
      advanceCorrodeTide({ period: 4, turn: 0, phase: 'calm', floodedMask: hugeMask }, 3)
        .floodedMask,
    ).toEqual([]);

    expect(() =>
      isTileUnderCorrodeTide(
        { period: 4, turn: 3, phase: 'surge', floodedMask: hugeMask },
        0,
        0,
        4,
      ),
    ).not.toThrow();
    expect(
      isTileUnderCorrodeTide(
        { period: 4, turn: 3, phase: 'surge', floodedMask: hugeMask },
        0,
        0,
        4,
      ),
    ).toBe(false);
  });

  it('2. renderDungeonAscii rejects width*height > 0xffffffff and uncapped Proxy length 0x100000000 without throwing RangeError', () => {
    const floor = generateDungeonFloor(makeRng(3624), {
      floorIndex: 1,
      width: 24,
      height: 16,
      isBossFloor: false,
      ...ALL_SIX_FLAGS,
    });
    const hugeTiles = makeHugeLengthProxy<TileKind>();
    const hugeEncounters = makeHugeLengthProxy<EncounterNode>();
    const hugeMask = makeHugeLengthProxy<boolean>();

    const hugeHeightFloor = asFloor({
      ...floor,
      width: 1,
      height: 0x100000000,
      tiles: hugeTiles,
    });
    expect(() => renderDungeonAscii(hugeHeightFloor, 'full')).not.toThrow();
    expect(renderDungeonAscii(hugeHeightFloor, 'full')).toBe('');
    expect(() => renderDungeonAscii(hugeHeightFloor, 'fog')).not.toThrow();
    expect(renderDungeonAscii(hugeHeightFloor, 'fog')).toBe('');

    const hugeGridFloor = asFloor({
      ...floor,
      width: 0x10000,
      height: 0x10000,
      tiles: hugeTiles,
    });
    expect(() => renderDungeonAscii(hugeGridFloor, 'full')).not.toThrow();
    expect(renderDungeonAscii(hugeGridFloor, 'full')).toBe('');

    // Huge Proxy on optional layers (encounters/visible/explored/shrines/traps/secretRooms) fails closed cleanly
    const hugeLayersFloor = asFloor({
      ...floor,
      encounters: hugeEncounters,
      visible: hugeMask,
      explored: hugeMask,
      shrines: makeHugeLengthProxy<unknown>(),
      traps: makeHugeLengthProxy<unknown>(),
      secretRooms: makeHugeLengthProxy<unknown>(),
    });
    expect(() => renderDungeonAscii(hugeLayersFloor, 'fog')).not.toThrow();
    expect(renderDungeonAscii(hugeLayersFloor, 'fog').split('\n').length).toBe(floor.height);
  });
});
