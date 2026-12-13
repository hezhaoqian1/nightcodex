import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  findPath,
  generateDungeonFloor,
  igniteSteleBrazier,
  markAltarUsed,
  markEliteTrialResolved,
  markEncounterResolved,
  markSanctuaryUsed,
  markSecretRoomClaimed,
  markShrineClaimed,
  markTrapDisarmed,
  markTrapTriggered,
  markVaultOpened,
  movePlayer,
  revealSecretRoom,
  updateFloorVisibility,
  validateDungeonBatch,
  validateDungeonFloor,
  type DungeonFloor,
  type DungeonFloorMetrics,
  type DungeonRng,
  type EncounterNode,
  type Point,
  type Room,
  type SecretRoomNode,
  type SteleBrazierNode,
  type TileKind,
  type TrapNode,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function makeRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function asFloor(value: unknown): DungeonFloor {
  return value as unknown as DungeonFloor;
}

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

function makeGridFromAscii(rows: readonly string[]): {
  readonly width: number;
  readonly height: number;
  readonly tiles: TileKind[];
} {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') {
        tiles.push('wall');
      } else if (ch === '>') {
        tiles.push('stairs_down');
      } else if (ch === ',') {
        tiles.push('corridor');
      } else {
        tiles.push('floor');
      }
    }
  }
  return { width, height, tiles };
}

function makeFloorFromAscii(
  rows: readonly string[],
  playerPos: Point,
  overrides: Partial<DungeonFloor> = {},
): DungeonFloor {
  const { width, height, tiles } = makeGridFromAscii(rows);
  const visionRadius = overrides.visionRadius ?? 7;
  const visible =
    overrides.visible ??
    computeVisible(width, height, tiles, playerPos, visionRadius);
  const explored = overrides.explored ?? visible.slice();
  return {
    width,
    height,
    floorIndex: overrides.floorIndex ?? 1,
    isBossFloor: overrides.isBossFloor ?? false,
    stairsUnlocked: overrides.stairsUnlocked ?? true,
    tiles,
    rooms: overrides.rooms ?? [],
    playerPos,
    stairsPos: overrides.stairsPos ?? { x: width - 2, y: height - 2 },
    encounters: overrides.encounters ?? [],
    shrines: overrides.shrines ?? [],
    ...(overrides.sanctuaries !== undefined
      ? { sanctuaries: overrides.sanctuaries }
      : {}),
    ...(overrides.vaults !== undefined ? { vaults: overrides.vaults } : {}),
    ...(overrides.altars !== undefined ? { altars: overrides.altars } : {}),
    ...(overrides.eliteTrials !== undefined
      ? { eliteTrials: overrides.eliteTrials }
      : {}),
    ...(overrides.traps !== undefined ? { traps: overrides.traps } : {}),
    ...(overrides.secretRooms !== undefined
      ? { secretRooms: overrides.secretRooms }
      : {}),
    visionRadius,
    visible,
    explored,
  };
}

function makeEncounter(
  overrides: Partial<EncounterNode> & {
    readonly id: string;
    readonly pos: Point;
  },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'night_hound',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
    ...(overrides.disengageGraceSteps !== undefined
      ? { disengageGraceSteps: overrides.disengageGraceSteps }
      : {}),
  };
}

/**
 * Hostile Array Proxy with an illegal `length` (e.g. 0x100000000, MAX_SAFE_INTEGER,
 * Infinity, -1, 1.5, '5') that tracks indexed reads and aborts runaway loops if
 * unguarded code tries to iterate it.
 */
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

function makeSynthetic2FBrazierFloor(options?: {
  readonly playerPos?: Point;
  readonly encounters?: readonly EncounterNode[];
  readonly visionRadius?: number;
}): DungeonFloor {
  const width = 14;
  const height = 5;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  for (let y = 1; y <= 3; y++) {
    for (let x = 1; x <= 12; x++) {
      tiles[y * width + x] = 'floor';
    }
  }
  tiles[2 * width + 12] = 'stairs_down';
  const playerPos: Point = options?.playerPos ?? { x: 2, y: 2 };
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
      width: 5,
      height: 3,
      center: { x: 6, y: 2 },
      kind: 'normal',
    },
    {
      id: 2,
      x: 9,
      y: 1,
      width: 4,
      height: 3,
      center: { x: 10, y: 2 },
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
    stairsPos: { x: 12, y: 2 },
    encounters: options?.encounters ?? [],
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
  return updateFloorVisibility(base);
}

describe('[WORLD-AUD-37.1][P1] snapshotArray & fov explored reject Proxy length > 0xffffffff without iterating', () => {
  const arenaRows = [
    '#########',
    '#.......#',
    '#.......#',
    '#.......#',
    '#########',
  ] as const;

  const hugeLengths: readonly number[] = [
    0x100000000,
    Number.MAX_SAFE_INTEGER,
  ];

  it('rejects huge Proxy lengths (> 0xffffffff) in movePlayer, advanceEncounters, alertEncountersNear, findPath, and revealSecretRoom with 0 indexed reads', () => {
    const base = makeFloorFromAscii(arenaRows, { x: 2, y: 2 });

    for (const fakeLen of hugeLengths) {
      // 1. movePlayer: encounters Proxy with slot 0 on target tile (3, 2)
      const hugeEncMove = makeHostileLengthArrayProxy<EncounterNode>(
        fakeLen,
        makeEncounter({ id: 'enc-huge-move', pos: { x: 3, y: 2 } }),
      );
      const moveEncRes = movePlayer(
        asFloor({ ...base, encounters: hugeEncMove.proxy }),
        'right',
      );
      expect(hugeEncMove.getIndexReads(), `movePlayer encounters len=${fakeLen}`).toBe(0);
      expect(moveEncRes.moved).toBe(true);
      expect(moveEncRes.outcome).toBe('moved');

      // 2. movePlayer: shrines Proxy (findMatchingPoiIdAt) with slot 0 on target tile (3, 2)
      const hugeShrineMove = makeHostileLengthArrayProxy(fakeLen, {
        id: 'shrine-huge',
        pos: { x: 3, y: 2 },
        claimed: false,
      });
      const moveShrineRes = movePlayer(
        asFloor({ ...base, shrines: hugeShrineMove.proxy }),
        'right',
      );
      expect(hugeShrineMove.getIndexReads(), `movePlayer shrines len=${fakeLen}`).toBe(0);
      expect(moveShrineRes.outcome).toBe('moved');

      // 3. advanceEncounters: encounters Proxy with adjacent chasing encounter at (3, 2)
      const hugeEncAdv = makeHostileLengthArrayProxy<EncounterNode>(
        fakeLen,
        makeEncounter({
          id: 'enc-huge-adv',
          pos: { x: 3, y: 2 },
          aiState: 'chasing',
        }),
      );
      const advRes = advanceEncounters(
        asFloor({ ...base, encounters: hugeEncAdv.proxy }),
      );
      expect(hugeEncAdv.getIndexReads(), `advanceEncounters len=${fakeLen}`).toBe(0);
      expect(advRes.triggeredEncounterId).toBeUndefined();
      expect(advRes.movedEncounters).toEqual([]);

      // 4. alertEncountersNear: encounters Proxy with alertable idle encounter at (5, 2)
      const hugeEncAlert = makeHostileLengthArrayProxy<EncounterNode>(
        fakeLen,
        makeEncounter({
          id: 'enc-huge-alert',
          pos: { x: 5, y: 2 },
          aiState: 'idle',
        }),
      );
      const alertRes = alertEncountersNear(
        asFloor({ ...base, encounters: hugeEncAlert.proxy }),
        { x: 4, y: 2 },
        4,
      );
      expect(hugeEncAlert.getIndexReads(), `alertEncountersNear len=${fakeLen}`).toBe(0);
      expect(alertRes.alertedIds).toEqual([]);

      // 5. findPath (start === goal, avoidEncounters): encounters Proxy with blocker at (2, 2)
      const hugeEncPath = makeHostileLengthArrayProxy<EncounterNode>(
        fakeLen,
        makeEncounter({ id: 'enc-huge-path', pos: { x: 2, y: 2 } }),
      );
      const pathRes = findPath(
        asFloor({ ...base, encounters: hugeEncPath.proxy }),
        { x: 2, y: 2 },
        { x: 2, y: 2 },
        { avoidEncounters: true, allowGoalEncounter: false },
      );
      expect(hugeEncPath.getIndexReads(), `findPath len=${fakeLen}`).toBe(0);
      expect(pathRes).toEqual([{ x: 2, y: 2 }]);

      // 6. revealSecretRoom: secretRooms Proxy with valid interior wall secret room at slot 0
      const secretFloor = makeFloorFromAscii(
        ['#######', '#..#..#', '#..#..#', '#######'],
        { x: 1, y: 1 },
      );
      const hugeSecret = makeHostileLengthArrayProxy<SecretRoomNode>(fakeLen, {
        id: 'sec-huge',
        crackedWallPos: { x: 3, y: 1 },
        pos: { x: 5, y: 1 },
        chamberTiles: [{ x: 4, y: 1 }, { x: 5, y: 1 }],
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
      });
      const revealRes = revealSecretRoom(
        asFloor({ ...secretFloor, secretRooms: hugeSecret.proxy }),
        'sec-huge',
      );
      expect(hugeSecret.getIndexReads(), `revealSecretRoom len=${fakeLen}`).toBe(0);
      expect(revealRes.revealed).toBe(false);
    }
  });

  it('rejects huge Proxy lengths (> 0xffffffff) across all 9 mark* helpers and fov.updateFloorVisibility with 0 indexed reads', () => {
    const base = makeFloorFromAscii(arenaRows, { x: 2, y: 2 });

    const markCases: readonly {
      readonly name: string;
      readonly key: keyof DungeonFloor;
      readonly id: string;
      readonly slot0: Record<string, unknown>;
      readonly fn: (floor: DungeonFloor, id: string) => DungeonFloor;
    }[] = [
      {
        name: 'markEncounterResolved',
        key: 'encounters',
        id: 'enc-1',
        slot0: makeEncounter({ id: 'enc-1', pos: { x: 3, y: 2 } }) as unknown as Record<string, unknown>,
        fn: markEncounterResolved,
      },
      {
        name: 'markShrineClaimed',
        key: 'shrines',
        id: 'shrine-1',
        slot0: { id: 'shrine-1', pos: { x: 3, y: 2 }, claimed: false },
        fn: markShrineClaimed,
      },
      {
        name: 'markSanctuaryUsed',
        key: 'sanctuaries',
        id: 'sanc-1',
        slot0: { id: 'sanc-1', pos: { x: 3, y: 2 }, used: false },
        fn: markSanctuaryUsed,
      },
      {
        name: 'markVaultOpened',
        key: 'vaults',
        id: 'vault-1',
        slot0: { id: 'vault-1', pos: { x: 3, y: 2 }, opened: false, alertRadius: 6 },
        fn: markVaultOpened,
      },
      {
        name: 'markAltarUsed',
        key: 'altars',
        id: 'altar-1',
        slot0: { id: 'altar-1', pos: { x: 3, y: 2 }, kind: 'vitality_pact', used: false, hpCostPct: 15 },
        fn: markAltarUsed,
      },
      {
        name: 'markEliteTrialResolved',
        key: 'eliteTrials',
        id: 'trial-1',
        slot0: { id: 'trial-1', pos: { x: 3, y: 2 }, kind: 'iron_gauntlet', rewardKind: 'rare_relic', resolved: false },
        fn: markEliteTrialResolved,
      },
      {
        name: 'markSecretRoomClaimed',
        key: 'secretRooms',
        id: 'sec-1',
        slot0: {
          id: 'sec-1',
          crackedWallPos: { x: 3, y: 1 },
          pos: { x: 4, y: 1 },
          chamberTiles: [{ x: 4, y: 1 }],
          kind: 'relic_cache',
          revealed: true,
          claimed: false,
        },
        fn: markSecretRoomClaimed,
      },
      {
        name: 'markTrapTriggered',
        key: 'traps',
        id: 'trap-1',
        slot0: { id: 'trap-1', pos: { x: 3, y: 2 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: false },
        fn: markTrapTriggered,
      },
      {
        name: 'markTrapDisarmed',
        key: 'traps',
        id: 'trap-1',
        slot0: { id: 'trap-1', pos: { x: 3, y: 2 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: false },
        fn: markTrapDisarmed,
      },
    ];

    for (const fakeLen of hugeLengths) {
      for (const tc of markCases) {
        const hostile = makeHostileLengthArrayProxy(fakeLen, tc.slot0);
        const floor = asFloor({ ...base, [tc.key]: hostile.proxy });
        const out = tc.fn(floor, tc.id);
        expect(out, `${tc.name} len=${fakeLen} unchanged floor`).toBe(floor);
        expect(hostile.getIndexReads(), `${tc.name} len=${fakeLen} indexReads`).toBe(0);
      }

      // fov.ts updateFloorVisibility explored length guard
      const hugeExplored = makeHostileLengthArrayProxy<boolean>(fakeLen, true);
      const visOut = updateFloorVisibility(
        asFloor({ ...base, explored: hugeExplored.proxy }),
      );
      expect(hugeExplored.getIndexReads(), `updateFloorVisibility explored len=${fakeLen}`).toBe(0);
      expect(visOut.explored.length).toBe(base.width * base.height);
    }
  });
});

describe('[WORLD-AUD-37.2][P1] validateDungeonFloor & validateDungeonBatch reject hostile Proxy array lengths without iterating', () => {
  it('fails closed with empty metrics and 0 indexed reads on all 8 entity/room arrays plus flat arrays for length > 0xffffffff, Infinity, negative, and non-integer values', () => {
    const validFloor = generateDungeonFloor(makeRng(3702), {
      width: 28,
      height: 20,
      floorIndex: 3,
      useFloorProfile: true,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeEliteTrial: true,
      includeTraps: true,
      includeSecretRoom: true,
    });
    expect(validateDungeonFloor(validFloor).ok).toBe(true);

    const targetArrays = [
      'rooms',
      'shrines',
      'sanctuaries',
      'vaults',
      'altars',
      'eliteTrials',
      'encounters',
      'traps',
      'tiles',
      'visible',
      'explored',
      'secretRooms',
    ] as const;

    const hostileLengths: readonly unknown[] = [
      0x100000000,
      Number.MAX_SAFE_INTEGER,
      Infinity,
      -1,
      1.5,
      '5',
    ];

    for (const key of targetArrays) {
      for (const fakeLen of hostileLengths) {
        const hostile = makeHostileLengthArrayProxy(fakeLen);
        const broken = asFloor({ ...validFloor, [key]: hostile.proxy });
        const res = validateDungeonFloor(broken);
        expect(res.ok, `${key} len=${String(fakeLen)} ok`).toBe(false);
        expect(res.errors.length, `${key} len=${String(fakeLen)} errors`).toBeGreaterThanOrEqual(1);
        expect(res.metrics, `${key} len=${String(fakeLen)} empty metrics`).toEqual(EMPTY_METRICS);
        expect(hostile.getIndexReads(), `${key} len=${String(fakeLen)} indexReads`).toBe(0);
        expect(hostile.getOverflowed(), `${key} len=${String(fakeLen)} overflowed`).toBe(false);
      }
    }
  });

  it('validateDungeonBatch rejects hostile seeds Proxy lengths without iterating or throwing', () => {
    for (const fakeLen of [0x100000000, Number.MAX_SAFE_INTEGER, Infinity, -1, 1.5, '5'] as const) {
      const hostile = makeHostileLengthArrayProxy<number>(fakeLen, 42);
      const report = validateDungeonBatch(hostile.proxy, (seed) =>
        generateDungeonFloor(makeRng(seed), { width: 20, height: 14, floorIndex: 1 }),
      );
      expect(report.totalSeeds, `batch seeds len=${String(fakeLen)}`).toBe(0);
      expect(hostile.getIndexReads(), `batch seeds len=${String(fakeLen)} indexReads`).toBe(0);
    }

    const throwingLenSeeds = new Proxy([1, 2], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('boom-seeds-length');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      validateDungeonBatch(throwingLenSeeds, (seed) =>
        generateDungeonFloor(makeRng(seed), { width: 20, height: 14, floorIndex: 1 }),
      ),
    ).not.toThrow();
  });
});

describe('[WORLD-AUD-37.3][P1] markEncounterResolved fails closed on throwing/revoked Boss encounters when computing stairsUnlocked', () => {
  const bossRoomRows = [
    '#######',
    '#....>#',
    '#######',
  ] as const;

  it('never unlocks boss-locked stairs when another encounter throws on .id/.tier/.resolved or is a revoked Proxy (before or after target)', () => {
    const commonEnc = makeEncounter({
      id: 'common-1',
      pos: { x: 2, y: 1 },
      tier: 'common',
    });
    const realBoss = makeEncounter({
      id: 'boss-1',
      pos: { x: 4, y: 1 },
      tier: 'boss',
    });

    const revokedBossPair = Proxy.revocable(realBoss, {});
    revokedBossPair.revoke();

    const hostileBosses: readonly {
      readonly label: string;
      readonly node: EncounterNode;
    }[] = [
      {
        label: 'throwing boss .id',
        node: {
          ...realBoss,
          get id(): string {
            throw new Error('boom-boss-id');
          },
        } as unknown as EncounterNode,
      },
      {
        label: 'throwing boss .tier',
        node: {
          ...realBoss,
          get tier(): 'boss' {
            throw new Error('boom-boss-tier');
          },
        } as unknown as EncounterNode,
      },
      {
        label: 'throwing boss .resolved',
        node: {
          ...realBoss,
          get resolved(): boolean {
            throw new Error('boom-boss-resolved');
          },
        } as unknown as EncounterNode,
      },
      {
        label: 'revoked Proxy boss',
        node: revokedBossPair.proxy,
      },
    ];

    for (const hostile of hostileBosses) {
      for (const order of ['after', 'before'] as const) {
        const encounters =
          order === 'after'
            ? [commonEnc, hostile.node]
            : [hostile.node, commonEnc];
        const floor = makeFloorFromAscii(bossRoomRows, { x: 1, y: 1 }, {
          isBossFloor: true,
          stairsUnlocked: false,
          encounters,
        });

        let updated: DungeonFloor | undefined;
        expect(() => {
          updated = markEncounterResolved(floor, 'common-1');
        }, `${hostile.label} (${order})`).not.toThrow();
        expect(
          updated?.stairsUnlocked,
          `${hostile.label} (${order}) must keep stairsUnlocked === false`,
        ).toBe(false);
      }
    }

    // Control parity: healthy boss still unlocks stairs once actually resolved
    const healthyFloor = makeFloorFromAscii(bossRoomRows, { x: 1, y: 1 }, {
      isBossFloor: true,
      stairsUnlocked: false,
      encounters: [commonEnc, realBoss],
    });
    const afterCommon = markEncounterResolved(healthyFloor, 'common-1');
    expect(afterCommon.stairsUnlocked).toBe(false);
    const afterBoss = markEncounterResolved(afterCommon, 'boss-1');
    expect(afterBoss.stairsUnlocked).toBe(true);
  });
});

describe('[WORLD-AUD-37.4][P1] alertEncountersNear snapshots enc.pos into plain coordinates and single-snapshots disengageGraceSteps/tier/resolved', () => {
  const hallRows = [
    '#########',
    '#.......#',
    '#.......#',
    '#.......#',
    '#########',
  ] as const;

  it('prevents flipping enc.pos.x getter from teleporting an alerted enemy onto playerPos for a same-turn ambush', () => {
    const trackedPos = makeTrackedPoint({ x: 4, y: 2 }, 1);
    const enc: EncounterNode = makeEncounter({
      id: 'enc-teleport',
      pos: trackedPos.point,
      aiState: 'idle',
    });
    const floor = makeFloorFromAscii(hallRows, { x: 1, y: 2 }, {
      encounters: [enc],
    });

    const alertRes = alertEncountersNear(floor, { x: 4, y: 2 }, 3);
    expect(alertRes.alertedIds).toEqual(['enc-teleport']);

    const alertedEnc = alertRes.floor.encounters[0];
    expect(alertedEnc).toBeDefined();
    expect(alertedEnc?.aiState).toBe('chasing');
    // Plain snapshotted coordinates: repeated reads stay at (4, 2) and never read live getter again
    expect(alertedEnc?.pos).toEqual({ x: 4, y: 2 });
    expect(alertedEnc?.pos.x).toBe(4);
    expect(trackedPos.getReads()).toEqual({ x: 1, y: 1 });

    // Downstream advanceEncounters must step normally from (4, 2) -> (3, 2), NOT ambush at (1, 2)!
    const advRes = advanceEncounters(alertRes.floor);
    expect(advRes.triggeredEncounterId).toBeUndefined();
    expect(advRes.movedEncounters).toEqual([
      {
        encounterId: 'enc-teleport',
        from: { x: 4, y: 2 },
        to: { x: 3, y: 2 },
        aiState: 'chasing',
      },
    ]);
  });

  it('single-snapshots disengageGraceSteps/resolved/tier/id/aiState/pos in alertEncountersNear so a flipping grace getter cannot forge chasing+grace', () => {
    let graceReads = 0;
    const baseEnc = makeEncounter({
      id: 'enc-grace-flip',
      pos: { x: 5, y: 2 },
      aiState: 'idle',
      tier: 'common',
    });
    const tracked = instrumentOwnProps(
      baseEnc,
      ['id', 'resolved', 'aiState', 'tier', 'pos'],
      true,
    );
    Object.defineProperty(tracked.obj, 'disengageGraceSteps', {
      configurable: true,
      enumerable: true,
      get(): number | undefined {
        graceReads += 1;
        return graceReads === 1 ? undefined : 3;
      },
    });

    const floor = makeFloorFromAscii(hallRows, { x: 1, y: 2 }, {
      encounters: [tracked.obj],
    });

    const alertRes = alertEncountersNear(floor, { x: 5, y: 2 }, 3);
    expect(alertRes.alertedIds).toEqual(['enc-grace-flip']);
    expect(graceReads).toBe(1);
    expect(tracked.counts['id']).toBe(1);
    expect(tracked.counts['resolved']).toBe(1);
    expect(tracked.counts['aiState']).toBe(1);
    expect(tracked.counts['tier']).toBe(1);
    expect(tracked.counts['pos']).toBe(1);
    expect(alertRes.floor.encounters[0]?.aiState).toBe('chasing');
    expect(alertRes.floor.encounters[0]?.disengageGraceSteps).toBeUndefined();
  });
});

describe('[WORLD-AUD-37.5][P2] mark* single-snapshot cloning & __proto__ setOwnProperty hardening in movement.ts and fov.ts', () => {
  const arenaRows = [
    '#########',
    '#.......#',
    '#.......#',
    '#.......#',
    '#########',
  ] as const;

  it('5a. all 9 mark* helpers read id and flags <= 1x per item (no double-reads, no raw spreads, single trap scan)', () => {
    const base = makeFloorFromAscii(arenaRows, { x: 1, y: 1 }, {
      stairsUnlocked: false,
    });

    // 1. markEncounterResolved (with leading unresolved boss whose id must also be read <= 1x!)
    const trackedBoss = instrumentOwnProps(
      makeEncounter({ id: 'boss-lead', pos: { x: 5, y: 2 }, tier: 'boss' }),
      ['id', 'tier', 'resolved'],
      true,
    );
    const trackedEnc = instrumentOwnProps(
      makeEncounter({
        id: 'enc-1',
        pos: { x: 3, y: 1 },
        disengageGraceSteps: 2,
      }),
      ['id', 'resolved', 'disengageGraceSteps', 'speciesId'],
      true,
    );
    const encRes = markEncounterResolved(
      asFloor({ ...base, encounters: [trackedBoss.obj, trackedEnc.obj] }),
      'enc-1',
    );
    expect(encRes.encounters[1]?.resolved).toBe(true);
    expect(encRes.encounters[1]?.disengageGraceSteps).toBeUndefined();
    expect(encRes.stairsUnlocked).toBe(false);
    expect(trackedEnc.counts['id']).toBe(1);
    expect(trackedEnc.counts['resolved']).toBe(1);
    expect(trackedEnc.counts['disengageGraceSteps']).toBe(0);
    expect(trackedEnc.counts['speciesId']).toBe(1);
    expect(trackedBoss.counts['id']).toBe(1);
    expect(trackedBoss.counts['tier']).toBe(1);
    expect(trackedBoss.counts['resolved']).toBe(1);

    // 2. markShrineClaimed
    const trackedShrine = instrumentOwnProps(
      { id: 'shrine-1', pos: { x: 2, y: 2 }, claimed: false },
      ['id', 'claimed', 'pos'],
      true,
    );
    const shrineRes = markShrineClaimed(
      asFloor({ ...base, shrines: [trackedShrine.obj] }),
      'shrine-1',
    );
    expect(shrineRes.shrines[0]?.claimed).toBe(true);
    expect(trackedShrine.counts['id']).toBe(1);
    expect(trackedShrine.counts['claimed']).toBe(1);
    expect(trackedShrine.counts['pos']).toBe(1);

    // 3. markSanctuaryUsed
    const trackedSanc = instrumentOwnProps(
      { id: 'sanc-1', pos: { x: 3, y: 2 }, used: false },
      ['id', 'used', 'pos'],
      true,
    );
    const sancRes = markSanctuaryUsed(
      asFloor({ ...base, sanctuaries: [trackedSanc.obj] }),
      'sanc-1',
    );
    expect(sancRes.sanctuaries?.[0]?.used).toBe(true);
    expect(trackedSanc.counts['id']).toBe(1);
    expect(trackedSanc.counts['used']).toBe(1);

    // 4. markVaultOpened
    const trackedVault = instrumentOwnProps(
      { id: 'vault-1', pos: { x: 4, y: 2 }, opened: false, alertRadius: 7 },
      ['id', 'opened', 'pos', 'alertRadius'],
      true,
    );
    const vaultRes = markVaultOpened(
      asFloor({ ...base, vaults: [trackedVault.obj] }),
      'vault-1',
    );
    expect(vaultRes.vaults?.[0]?.opened).toBe(true);
    expect(trackedVault.counts['id']).toBe(1);
    expect(trackedVault.counts['opened']).toBe(1);

    // 5. markAltarUsed
    const trackedAltar = instrumentOwnProps(
      { id: 'altar-1', pos: { x: 5, y: 2 }, kind: 'vitality_pact' as const, used: false, hpCostPct: 15 },
      ['id', 'used', 'kind', 'hpCostPct'],
      true,
    );
    const altarRes = markAltarUsed(
      asFloor({ ...base, altars: [trackedAltar.obj] }),
      'altar-1',
    );
    expect(altarRes.altars?.[0]?.used).toBe(true);
    expect(trackedAltar.counts['id']).toBe(1);
    expect(trackedAltar.counts['used']).toBe(1);

    // 6. markEliteTrialResolved
    const trackedTrial = instrumentOwnProps(
      { id: 'trial-1', pos: { x: 6, y: 2 }, kind: 'iron_gauntlet' as const, rewardKind: 'rare_relic' as const, resolved: false },
      ['id', 'resolved', 'kind'],
      true,
    );
    const trialRes = markEliteTrialResolved(
      asFloor({ ...base, eliteTrials: [trackedTrial.obj] }),
      'trial-1',
    );
    expect(trialRes.eliteTrials?.[0]?.resolved).toBe(true);
    expect(trackedTrial.counts['id']).toBe(1);
    expect(trackedTrial.counts['resolved']).toBe(1);

    // 7. markSecretRoomClaimed
    const trackedSecret = instrumentOwnProps(
      {
        id: 'secret-1',
        crackedWallPos: { x: 3, y: 1 },
        pos: { x: 4, y: 1 },
        chamberTiles: [{ x: 4, y: 1 }],
        kind: 'relic_cache' as const,
        revealed: true,
        claimed: false,
      },
      ['id', 'revealed', 'claimed'],
      true,
    );
    const secRes = markSecretRoomClaimed(
      asFloor({ ...base, secretRooms: [trackedSecret.obj] }),
      'secret-1',
    );
    expect(secRes.secretRooms?.[0]?.claimed).toBe(true);
    expect(trackedSecret.counts['id']).toBe(1);
    expect(trackedSecret.counts['revealed']).toBe(1);
    expect(trackedSecret.counts['claimed']).toBe(1);

    // 8. markTrapTriggered: single-pass scan even on legacy { triggered: true, disarmed: false, visible: false } heal!
    const siblingTrapTrig = instrumentOwnProps<TrapNode>(
      { id: 'other-trap', pos: { x: 2, y: 1 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
      ['id'],
      true,
    );
    const legacyTrig = instrumentOwnProps<TrapNode>(
      { id: 'trap-legacy-t', pos: { x: 5, y: 1 }, kind: 'spike_plate', triggered: true, disarmed: false, visible: false },
      ['id', 'triggered', 'disarmed', 'visible'],
      true,
    );
    const trigRes = markTrapTriggered(
      asFloor({ ...base, traps: [siblingTrapTrig.obj, legacyTrig.obj] }),
      'trap-legacy-t',
    );
    expect(trigRes.traps?.[1]?.triggered).toBe(true);
    expect(trigRes.traps?.[1]?.visible).toBe(true);
    expect(siblingTrapTrig.counts['id']).toBe(1);
    expect(legacyTrig.counts['id']).toBe(1);
    expect(legacyTrig.counts['triggered']).toBe(1);
    expect(legacyTrig.counts['disarmed']).toBe(1);
    expect(legacyTrig.counts['visible']).toBe(1);

    // 9. markTrapDisarmed: single-pass scan even on legacy { triggered: false, disarmed: true, visible: false } heal!
    const siblingTrapDis = instrumentOwnProps<TrapNode>(
      { id: 'other-trap-2', pos: { x: 2, y: 1 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
      ['id'],
      true,
    );
    const legacyDis = instrumentOwnProps<TrapNode>(
      { id: 'trap-legacy-d', pos: { x: 5, y: 1 }, kind: 'spike_plate', triggered: false, disarmed: true, visible: false },
      ['id', 'triggered', 'disarmed', 'visible'],
      true,
    );
    const disRes = markTrapDisarmed(
      asFloor({ ...base, traps: [siblingTrapDis.obj, legacyDis.obj] }),
      'trap-legacy-d',
    );
    expect(disRes.traps?.[1]?.disarmed).toBe(true);
    expect(disRes.traps?.[1]?.visible).toBe(true);
    expect(siblingTrapDis.counts['id']).toBe(1);
    expect(legacyDis.counts['id']).toBe(1);
    expect(legacyDis.counts['triggered']).toBe(1);
    expect(legacyDis.counts['disarmed']).toBe(1);
    expect(legacyDis.counts['visible']).toBe(1);
  });

  it('5b. cloneObjectSafe (movement.ts) and cloneFloorSafe (fov.ts) preserve Object.prototype when source has own enumerable __proto__', () => {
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

    const shrineWithProto = attachOwnProto({
      id: 'shrine-proto',
      pos: { x: 3, y: 2 },
      claimed: false,
    });
    const encWithProto = attachOwnProto(
      makeEncounter({
        id: 'enc-proto',
        pos: { x: 5, y: 2 },
        aiState: 'idle',
      }),
    );
    const floorWithProto = attachOwnProto(
      makeFloorFromAscii(arenaRows, { x: 1, y: 2 }, {
        shrines: [shrineWithProto],
        encounters: [encWithProto],
      }),
    );

    const assertNoProtoPollution = (label: string, obj: unknown): void => {
      expect(typeof obj, label).toBe('object');
      expect(obj, label).not.toBeNull();
      expect(Object.getPrototypeOf(obj), `${label} prototype`).toBe(Object.prototype);
      expect(
        (obj as Record<string, unknown>)['pollutedMarker'],
        `${label} inherited marker`,
      ).toBeUndefined();
      expect(
        Object.prototype.hasOwnProperty.call(obj, '__proto__'),
        `${label} own __proto__ preserved as data property`,
      ).toBe(true);
    };

    // fov.ts cloneFloorSafe via updateFloorVisibility
    const visFloor = updateFloorVisibility(floorWithProto);
    assertNoProtoPollution('fov.updateFloorVisibility floor', visFloor);

    // movement.ts cloneFloorSafe & cloneObjectSafe via movePlayer, markShrineClaimed, alertEncountersNear, advanceEncounters
    const moved = movePlayer(floorWithProto, 'right');
    assertNoProtoPollution('movePlayer floor', moved.floor);

    const claimed = markShrineClaimed(floorWithProto, 'shrine-proto');
    assertNoProtoPollution('markShrineClaimed floor', claimed);
    assertNoProtoPollution('markShrineClaimed shrine', claimed.shrines[0]);

    const alerted = alertEncountersNear(floorWithProto, { x: 5, y: 2 }, 3);
    assertNoProtoPollution('alertEncountersNear floor', alerted.floor);
    assertNoProtoPollution('alertEncountersNear encounter', alerted.floor.encounters[0]);

    const advanced = advanceEncounters(alerted.floor);
    assertNoProtoPollution('advanceEncounters floor', advanced.floor);
    assertNoProtoPollution('advanceEncounters encounter', advanced.floor.encounters[0]);
  });
});

describe('[WORLD-AUD-37.6][P2] igniteSteleBrazier snapshots sibling braziers once so flipping sibling state cannot leak free vision', () => {
  it('reads sibling brazier state at most once and blocks flipping unlit->lit sibling from leaking free vision with 0 alerts', () => {
    const floor = makeSynthetic2FBrazierFloor({
      playerPos: { x: 2, y: 2 },
      visionRadius: 2,
      encounters: [
        makeEncounter({
          id: 'enc-near-sibling',
          pos: { x: 11, y: 2 },
          aiState: 'idle',
        }),
      ],
    });

    // Sibling brazier sits at (10, 2) far outside player's radius-2 vision and target brazier's radius-2 light.
    let siblingStateReads = 0;
    const siblingBrazier: Record<string, unknown> = {
      id: 'stele_brazier_f2_0_sibling',
      pos: { x: 10, y: 2 },
      roomId: 2,
      turnsRemaining: 5,
      lightRadius: 4,
      alertRadius: 6,
    };
    Object.defineProperty(siblingBrazier, 'state', {
      configurable: true,
      enumerable: true,
      get(): 'unlit' | 'lit' {
        siblingStateReads += 1;
        return siblingStateReads === 1 ? 'unlit' : 'lit';
      },
    });

    const targetBrazier: SteleBrazierNode = {
      id: 'stele_brazier_f2_1_target',
      pos: { x: 4, y: 2 },
      roomId: 1,
      state: 'unlit',
      turnsRemaining: 0,
      lightRadius: 2,
      alertRadius: 2,
    };

    const res = igniteSteleBrazier(
      floor,
      [siblingBrazier as unknown as SteleBrazierNode, targetBrazier],
      { x: 4, y: 2 },
    );

    expect(res.ignitedId).toBe('stele_brazier_f2_1_target');
    expect(res.braziers[1]?.state).toBe('lit');
    expect(res.alertedIds).toEqual([]);
    // Must read sibling.state at most once!
    expect(siblingStateReads).toBe(1);
    // Sibling tile (10, 2) and (11, 2) must stay strictly dark (no free vision leak!)
    const siblingIdx = 2 * floor.width + 10;
    const farIdx = 2 * floor.width + 11;
    expect(res.floor.visible[siblingIdx]).toBe(false);
    expect(res.floor.explored[siblingIdx]).toBe(false);
    expect(res.floor.visible[farIdx]).toBe(false);
    expect(res.floor.explored[farIdx]).toBe(false);
  });

  it('preserves legitimate visibility from already-lit siblings (before & after target) while reading every sibling property <= 1x', () => {
    const floor = makeSynthetic2FBrazierFloor({
      playerPos: { x: 2, y: 2 },
      visionRadius: 2,
    });

    const litBefore = instrumentOwnProps<SteleBrazierNode>(
      {
        id: 'brazier-lit-before',
        pos: { x: 8, y: 2 },
        roomId: 1,
        state: 'lit',
        turnsRemaining: 4,
        lightRadius: 2,
        alertRadius: 5,
      },
      ['state', 'turnsRemaining', 'lightRadius', 'pos'],
      true,
    );
    const targetBrazier: SteleBrazierNode = {
      id: 'brazier-target',
      pos: { x: 4, y: 2 },
      roomId: 1,
      state: 'unlit',
      turnsRemaining: 0,
      lightRadius: 2,
      alertRadius: 2,
    };
    const litAfter = instrumentOwnProps<SteleBrazierNode>(
      {
        id: 'brazier-lit-after',
        pos: { x: 11, y: 2 },
        roomId: 2,
        state: 'lit',
        turnsRemaining: 3,
        lightRadius: 2,
        alertRadius: 5,
      },
      ['state', 'turnsRemaining', 'lightRadius', 'pos'],
      true,
    );

    const res = igniteSteleBrazier(
      floor,
      [litBefore.obj, targetBrazier, litAfter.obj],
      { x: 4, y: 2 },
    );

    expect(res.ignitedId).toBe('brazier-target');
    expect(res.floor.visible[2 * floor.width + 8]).toBe(true);
    expect(res.floor.visible[2 * floor.width + 11]).toBe(true);
    for (const k of ['state', 'turnsRemaining', 'lightRadius', 'pos'] as const) {
      expect(litBefore.counts[k], `litBefore.${k}`).toBe(1);
      expect(litAfter.counts[k], `litAfter.${k}`).toBe(1);
    }
  });
});

describe('@mon-core [AUD-10S-2][P2] advanceEncounters & alertEncountersNear single-snapshot 7 static POI arrays + stairsPos and encounter fields', () => {
  const multiPoiRows = [
    '###################',
    '#.................#',
    '#.................#',
    '#.....#######.....#',
    '#.................#',
    '#.................#',
    '###################',
  ] as const;

  const POI_FLOOR_KEYS = [
    'stairsPos',
    'shrines',
    'sanctuaries',
    'vaults',
    'altars',
    'eliteTrials',
    'secretRooms',
    'traps',
  ] as const;

  function makeMultiPoiFloor(encounters: readonly EncounterNode[]): DungeonFloor {
    return makeFloorFromAscii(multiPoiRows, { x: 1, y: 2 }, {
      stairsPos: { x: 17, y: 5 },
      shrines: [{ id: 'sh-1', pos: { x: 3, y: 2 }, claimed: false }],
      sanctuaries: [{ id: 'sa-1', pos: { x: 4, y: 2 }, used: false }],
      vaults: [
        { id: 'va-closed', pos: { x: 3, y: 4 }, opened: false, alertRadius: 8 },
        { id: 'va-open', pos: { x: 2, y: 5 }, opened: true, alertRadius: 12 },
      ],
      altars: [
        { id: 'al-1', pos: { x: 4, y: 4 }, kind: 'vitality_pact', used: false, hpCostPct: 15 },
      ],
      eliteTrials: [
        { id: 'et-1', pos: { x: 5, y: 4 }, kind: 'iron_gauntlet', rewardKind: 'rare_relic', resolved: false },
      ],
      secretRooms: [
        {
          id: 'sr-1',
          crackedWallPos: { x: 8, y: 3 },
          pos: { x: 14, y: 4 },
          chamberTiles: [{ x: 14, y: 4 }],
          kind: 'relic_cache',
          revealed: true,
          claimed: false,
        },
      ],
      traps: [
        { id: 'tr-1', pos: { x: 3, y: 1 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
      ],
      encounters,
    });
  }

  it('advanceEncounters reads all 7 static POI arrays + stairsPos at most once across leash check, obstacle masks, multiple BFS calls, and cloneFloorSafe', () => {
    const encounters: readonly EncounterNode[] = [
      makeEncounter({
        id: 'enc-chaser-1',
        pos: { x: 6, y: 2 },
        aiState: 'chasing',
        aggroRadius: 5,
      }),
      makeEncounter({
        id: 'enc-chaser-2',
        pos: { x: 16, y: 5 },
        aiState: 'chasing',
        aggroRadius: 4,
      }),
      makeEncounter({
        id: 'enc-idle-blocker',
        pos: { x: 5, y: 2 },
        aiState: 'idle',
        aggroRadius: 2,
      }),
    ];
    const base = makeMultiPoiFloor(encounters);
    const baseline = advanceEncounters(base);
    expect(baseline.movedEncounters.length).toBeGreaterThanOrEqual(2);

    const tracked = instrumentOwnProps(base, POI_FLOOR_KEYS, true);
    const res = advanceEncounters(tracked.obj);
    expect(res.movedEncounters).toEqual(baseline.movedEncounters);
    expect(res.floor.encounters).toEqual(baseline.floor.encounters);
    for (const key of POI_FLOOR_KEYS) {
      expect(tracked.counts[key], `advanceEncounters floor.${key} reads`).toBeLessThanOrEqual(1);
    }
  });

  it('alertEncountersNear reads all 7 static POI arrays + stairsPos at most once across computeWalkDistances and cloneFloorSafe', () => {
    const encounters: readonly EncounterNode[] = [
      makeEncounter({
        id: 'enc-alert-1',
        pos: { x: 6, y: 2 },
        aiState: 'idle',
      }),
      makeEncounter({
        id: 'enc-alert-2',
        pos: { x: 7, y: 1 },
        aiState: 'idle',
      }),
    ];
    const base = makeMultiPoiFloor(encounters);
    const baseline = alertEncountersNear(base, { x: 5, y: 2 }, 5, {
      avoidTraps: true,
      avoidStaticPois: true,
    });
    expect(baseline.alertedIds).toEqual(['enc-alert-1', 'enc-alert-2']);

    const tracked = instrumentOwnProps(base, POI_FLOOR_KEYS, true);
    const res = alertEncountersNear(tracked.obj, { x: 5, y: 2 }, 5, {
      avoidTraps: true,
      avoidStaticPois: true,
    });
    expect(res.alertedIds).toEqual(baseline.alertedIds);
    expect(res.floor.encounters).toEqual(baseline.floor.encounters);
    for (const key of POI_FLOOR_KEYS) {
      expect(tracked.counts[key], `alertEncountersNear floor.${key} reads`).toBeLessThanOrEqual(1);
    }
  });

  it('advanceEncounters snapshots encounter properties once across Pass 1, Pass 2, occupancy/BFS, and cloneObjectSafe (zero raw spreads)', () => {
    // Include:
    // - enc-wake: idle within player LOS & aggroRadius -> wakes & steps
    // - enc-chase: chasing -> steps while routing around enc-blocker
    // - enc-blocker: idle blocker -> referenced by enc-chase's BFS/occupancy
    // - enc-grace: active grace 2 -> decrements to 1
    // - enc-stale-grace: stale grace 0 -> stripped
    const encKeys = [
      'id',
      'resolved',
      'pos',
      'tier',
      'aiState',
      'disengageGraceSteps',
      'aggroRadius',
    ] as const;

    const rawEncounters: readonly EncounterNode[] = [
      makeEncounter({ id: 'enc-wake', pos: { x: 4, y: 1 }, aiState: 'idle', aggroRadius: 6 }),
      makeEncounter({ id: 'enc-chase', pos: { x: 7, y: 2 }, aiState: 'chasing', aggroRadius: 6 }),
      makeEncounter({ id: 'enc-blocker', pos: { x: 6, y: 2 }, aiState: 'idle', aggroRadius: 1 }),
      makeEncounter({
        id: 'enc-grace',
        pos: { x: 10, y: 2 },
        aiState: 'idle',
        aggroRadius: 6,
        disengageGraceSteps: 2,
      }),
      makeEncounter({
        id: 'enc-stale-grace',
        pos: { x: 12, y: 2 },
        aiState: 'idle',
        aggroRadius: 1,
        disengageGraceSteps: 0,
      }),
    ];

    const baselineFloor = makeMultiPoiFloor(rawEncounters);
    const baseline = advanceEncounters(baselineFloor);
    expect(baseline.movedEncounters.length).toBeGreaterThanOrEqual(2);

    const trackedEncs = rawEncounters.map((enc) =>
      instrumentOwnProps(enc, encKeys, true),
    );
    const trackedFloor = makeMultiPoiFloor(trackedEncs.map((t) => t.obj));
    const res = advanceEncounters(trackedFloor);

    // Verify every encounter property was read <= 1x BEFORE Vitest inspects unmodified objects via toEqual
    for (let i = 0; i < trackedEncs.length; i++) {
      const entry = trackedEncs[i];
      if (entry === undefined) continue;
      for (const k of encKeys) {
        expect(
          entry.counts[k],
          `encounter[${i}].${k} read count`,
        ).toBeLessThanOrEqual(1);
      }
      entry.disarmThrow();
    }

    expect(res.movedEncounters).toEqual(baseline.movedEncounters);
    expect(res.floor.encounters).toEqual(baseline.floor.encounters);
    expect(res.floor.encounters[3]?.disengageGraceSteps).toBe(1);
    expect(res.floor.encounters[4]?.disengageGraceSteps).toBeUndefined();

    // Also test leash de-aggro (chasing -> idle) single-snapshot & flipping pos immunity
    const leashRows = [
      '###################',
      '#.#...............#',
      '#.#.#############.#',
      '#.................#',
      '###################',
    ] as const;
    const trackedLeashPos = makeTrackedPoint({ x: 17, y: 1 }, 1);
    const leashEnc = instrumentOwnProps(
      makeEncounter({
        id: 'enc-leash',
        pos: trackedLeashPos.point,
        aiState: 'chasing',
        aggroRadius: 2,
      }),
      encKeys,
      true,
    );
    const leashFloor = makeFloorFromAscii(leashRows, { x: 1, y: 1 }, {
      visionRadius: 4,
      encounters: [leashEnc.obj],
    });
    const leashRes = advanceEncounters(leashFloor);
    expect(leashRes.floor.encounters[0]?.aiState).toBe('idle');
    expect(leashRes.floor.encounters[0]?.pos).toEqual({ x: 17, y: 1 });
    expect(trackedLeashPos.getReads()).toEqual({ x: 1, y: 1 });
    for (const k of encKeys) {
      expect(leashEnc.counts[k], `leashEnc.${k}`).toBeLessThanOrEqual(1);
    }

    // Also test Pass-1 immediate engagement (graceSteps === 1 && dist === 0) single-snapshot
    const p1GracePos = makeTrackedPoint({ x: 1, y: 1 }, 9);
    const p1GraceEnc = instrumentOwnProps(
      makeEncounter({
        id: 'enc-p1-grace',
        pos: p1GracePos.point,
        aiState: 'idle',
        disengageGraceSteps: 1,
      }),
      encKeys,
      true,
    );
    const p1Floor = makeFloorFromAscii(leashRows, { x: 1, y: 1 }, {
      encounters: [p1GraceEnc.obj],
    });
    const p1Res = advanceEncounters(p1Floor);
    expect(p1Res.triggeredEncounterId).toBe('enc-p1-grace');
    expect(p1Res.floor.encounters[0]?.aiState).toBe('chasing');
    expect(p1Res.floor.encounters[0]?.disengageGraceSteps).toBeUndefined();
    expect(p1Res.floor.encounters[0]?.pos).toEqual({ x: 1, y: 1 });
    expect(p1GracePos.getReads()).toEqual({ x: 1, y: 1 });
    for (const k of encKeys) {
      expect(p1GraceEnc.counts[k], `p1GraceEnc.${k}`).toBeLessThanOrEqual(1);
    }
  });
});
