import { describe, expect, it } from 'vitest';
import {
  applyCourtyardHearthVisibility,
  applyPatrolLanternVisibility,
  applySteleBrazierVisibility,
  createCourtyardHearths,
  createSteleBraziers,
  igniteSteleBrazier,
  kindleCourtyardHearth,
  STELE_BRAZIER_ALERT_RADIUS,
  STELE_BRAZIER_LIGHT_RADIUS,
  updateFloorVisibility,
  type CourtyardHearthNode,
  type DungeonFloor,
  type PatrolLanternNode,
  type Point,
  type Room,
  type SteleBrazierNode,
  type TileKind,
} from '../src/sim/dungeon/index';

function buildCorridorTestFloor(options: {
  readonly floorIndex: 1 | 2 | 3;
  readonly rooms?: readonly Room[];
  readonly visionRadius?: number;
}): DungeonFloor {
  const width = 28;
  const height = 10;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const setTile = (x: number, y: number, tile: TileKind): void => {
    if (x >= 0 && y >= 0 && x < width && y < height) {
      tiles[y * width + x] = tile;
    }
  };

  const rooms: readonly Room[] = options.rooms ?? [
    { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
    { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
    { id: 2, x: 15, y: 2, width: 5, height: 5, center: { x: 17, y: 4 }, kind: 'vault' },
    { id: 3, x: 22, y: 2, width: 5, height: 5, center: { x: 24, y: 4 }, kind: 'stairs' },
  ];

  for (const r of rooms) {
    for (let y = r.y; y < r.y + r.height; y++) {
      for (let x = r.x; x < r.x + r.width; x++) {
        setTile(x, y, 'floor');
      }
    }
  }

  for (let x = 5; x <= 6; x++) setTile(x, 4, 'corridor');
  for (let x = 12; x <= 14; x++) setTile(x, 4, 'corridor');
  for (let x = 20; x <= 21; x++) setTile(x, 4, 'corridor');
  setTile(24, 4, 'stairs_down');

  const base: DungeonFloor = {
    floorIndex: options.floorIndex,
    width,
    height,
    tiles,
    rooms,
    playerPos: { x: 2, y: 4 },
    stairsPos: { x: 24, y: 4 },
    encounters: [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
    visible: new Array<boolean>(width * height).fill(false),
    explored: new Array<boolean>(width * height).fill(false),
    visionRadius: options.visionRadius ?? 2,
    isBossFloor: false,
    stairsUnlocked: true,
  };
  return updateFloorVisibility(base);
}

function makeThrowingPropsObject<T extends object>(
  base: T,
  props: readonly { readonly prop: string; readonly msg: string }[],
): T {
  const copy: Record<string, unknown> = {
    ...(base as unknown as Record<string, unknown>),
  };
  for (const { prop, msg } of props) {
    Object.defineProperty(copy, prop, {
      enumerable: true,
      configurable: true,
      get(): never {
        throw new Error(msg);
      },
    });
  }
  return copy as unknown as T;
}

function makeThrowingPropObject<T extends object>(
  base: T,
  prop: string,
  msg: string,
): T {
  return makeThrowingPropsObject(base, [{ prop, msg }]);
}

function makeThrowingPointCoord(base: Point, coord: 'x' | 'y', msg: string): Point {
  const copy: Record<string, unknown> = { x: base.x, y: base.y };
  Object.defineProperty(copy, coord, {
    enumerable: true,
    configurable: true,
    get(): never {
      throw new Error(msg);
    },
  });
  return copy as unknown as Point;
}

function makeThrowingIndexArray<T>(items: readonly T[], throwingIdx: number, msg: string): T[] {
  const arr = items.slice();
  Object.defineProperty(arr, String(throwingIdx), {
    enumerable: true,
    configurable: true,
    get(): never {
      throw new Error(msg);
    },
  });
  return arr;
}

function instrumentOwnProps<T extends object>(
  source: T,
  keys: readonly (keyof T)[],
): {
  readonly obj: T;
  readonly counts: Record<string, number>;
} {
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
        return val;
      },
    });
  }
  return {
    obj: clone as unknown as T,
    counts,
  };
}

describe('[WORLD-AUD-43.3][P1] 2F Stele Brazier & 3F Patrol Lantern fail-closed hardening & room parity', () => {
  it('1. applySteleBrazierVisibility fails closed (preserves active lit brazier light) on throwing element, revoked Proxy, or throwing brazier props while keeping non-throwing decay parity', () => {
    const baseFloor = buildCorridorTestFloor({ floorIndex: 2, visionRadius: 2 });
    const braziers = createSteleBraziers(baseFloor);
    expect(braziers.length).toBe(2);
    const b0 = braziers[0] as SteleBrazierNode;
    const b1 = braziers[1] as SteleBrazierNode;

    const ignited = igniteSteleBrazier(baseFloor, braziers, b0.pos);
    expect(ignited.ignitedId).toBe(b0.id);
    const litFloor = ignited.floor;
    const litB0 = ignited.braziers[0] as SteleBrazierNode;
    const b0Idx = b0.pos.y * baseFloor.width + b0.pos.x;

    // Non-vacuous precondition: b0Idx is dark under player FOV alone and visible solely via litB0.
    expect(baseFloor.visible[b0Idx]).toBe(false);
    expect(litFloor.visible[b0Idx]).toBe(true);

    // Case A: Throwing braziers[1] element getter (with inert unlit b1 at index 0) must NOT wipe litB0 light!
    const throwingElemArr = makeThrowingIndexArray<SteleBrazierNode>([b1, litB0], 1, 'hostile braziers[1]');
    const resElem = applySteleBrazierVisibility(litFloor, throwingElemArr);
    expect(resElem, 'throwing braziers[1] fails closed').toBe(litFloor);
    expect(resElem.visible[b0Idx], 'lit brazier light preserved on throwing braziers[1]').toBe(true);

    // Case B: Revoked Proxy element inside braziers array must fail closed!
    const revokedElem = Proxy.revocable(b1, {});
    revokedElem.revoke();
    const resRevElem = applySteleBrazierVisibility(litFloor, [b1, revokedElem.proxy]);
    expect(resRevElem, 'revoked brazier element fails closed').toBe(litFloor);
    expect(resRevElem.visible[b0Idx]).toBe(true);

    // Case C: Throwing brazier property getters (.state, .turnsRemaining, .lightRadius, .pos, .pos.x, .pos.y, revoked .pos)
    // including zero-turns / zero-radius lit nodes with throwing later props.
    const revokedPos = Proxy.revocable({ x: b0.pos.x, y: b0.pos.y }, {});
    revokedPos.revoke();
    const expiredLit: SteleBrazierNode = { ...litB0, turnsRemaining: 0 };
    const zeroRadiusLit: SteleBrazierNode = { ...litB0, lightRadius: 0 };

    const hostileCases: readonly { readonly label: string; readonly list: readonly SteleBrazierNode[] }[] = [
      { label: 'state', list: [makeThrowingPropObject(litB0, 'state', 'boom state')] },
      { label: 'turnsRemaining', list: [makeThrowingPropObject(litB0, 'turnsRemaining', 'boom turns')] },
      { label: 'lightRadius', list: [makeThrowingPropObject(litB0, 'lightRadius', 'boom lightRadius')] },
      { label: 'pos', list: [makeThrowingPropObject(litB0, 'pos', 'boom pos')] },
      { label: 'pos.x', list: [{ ...litB0, pos: makeThrowingPointCoord(b0.pos, 'x', 'boom pos.x') }] },
      { label: 'pos.y', list: [{ ...litB0, pos: makeThrowingPointCoord(b0.pos, 'y', 'boom pos.y') }] },
      { label: 'revoked pos', list: [{ ...litB0, pos: revokedPos.proxy }] },
      { label: 'expired lit + throwing lightRadius', list: [makeThrowingPropObject(expiredLit, 'lightRadius', 'boom exp lr')] },
      { label: 'expired lit + throwing pos', list: [makeThrowingPropObject(expiredLit, 'pos', 'boom exp pos')] },
      { label: 'zero-radius lit + throwing pos', list: [makeThrowingPropObject(zeroRadiusLit, 'pos', 'boom zr pos')] },
    ];
    for (const tc of hostileCases) {
      const res = applySteleBrazierVisibility(litFloor, tc.list);
      expect(res, `throwing brazier.${tc.label} fails closed`).toBe(litFloor);
      expect(res.visible[b0Idx], `light preserved on throwing brazier.${tc.label}`).toBe(true);
    }

    // Case D: Plain non-throwing decay parity (null/undefined/non-array/unlit/expired/OOB/null-elem)
    const decayCases: readonly { readonly label: string; readonly input: unknown }[] = [
      { label: 'null', input: null },
      { label: 'undefined', input: undefined },
      { label: 'non-array object', input: {} },
      { label: 'unlit brazier', input: [b0] },
      { label: 'expired lit brazier', input: [{ ...litB0, turnsRemaining: 0 }] },
      { label: 'OOB lit brazier', input: [{ ...litB0, pos: { x: 999, y: 999 } }] },
      { label: 'null/undefined array elements', input: [null, undefined] },
    ];
    for (const tc of decayCases) {
      const res = applySteleBrazierVisibility(
        litFloor,
        tc.input as unknown as readonly SteleBrazierNode[],
      );
      expect(res.visible[b0Idx], `plain ${tc.label} decays brazier light cleanly`).toBe(false);
      expect(res.explored[b0Idx], `plain ${tc.label} preserves explored`).toBe(true);
    }
  });

  it('2. applyPatrolLanternVisibility fails closed (preserves active lantern light) on throwing element, revoked Proxy, or throwing lantern/route/point getters while keeping non-throwing decay parity', () => {
    const baseFloor = buildCorridorTestFloor({ floorIndex: 3, visionRadius: 2 });
    const farPos: Point = { x: 17, y: 4 };
    const activeLantern: PatrolLanternNode = {
      id: 'patrol_lantern_f3_0',
      route: [farPos, { x: 18, y: 4 }],
      routeIndex: 0,
      lightRadius: 3,
    };
    const inactiveLantern: PatrolLanternNode = {
      id: 'patrol_lantern_f3_inactive',
      route: [],
      routeIndex: 0,
      lightRadius: 0,
    };

    const litFloor = applyPatrolLanternVisibility(baseFloor, [activeLantern]);
    const farIdx = farPos.y * baseFloor.width + farPos.x;

    // Non-vacuous precondition: farIdx is dark under player FOV alone and visible solely via activeLantern.
    expect(baseFloor.visible[farIdx]).toBe(false);
    expect(litFloor.visible[farIdx]).toBe(true);

    // Case A: Throwing lanterns[1] element getter must NOT wipe active lantern light!
    const throwingElemArr = makeThrowingIndexArray<PatrolLanternNode>(
      [inactiveLantern, activeLantern],
      1,
      'hostile lanterns[1]',
    );
    const resElem = applyPatrolLanternVisibility(litFloor, throwingElemArr);
    expect(resElem, 'throwing lanterns[1] fails closed').toBe(litFloor);
    expect(resElem.visible[farIdx]).toBe(true);

    // Case B: Revoked Proxy element inside lanterns array must fail closed!
    const revokedElem = Proxy.revocable(activeLantern, {});
    revokedElem.revoke();
    const resRevElem = applyPatrolLanternVisibility(litFloor, [inactiveLantern, revokedElem.proxy]);
    expect(resRevElem, 'revoked lantern element fails closed').toBe(litFloor);
    expect(resRevElem.visible[farIdx]).toBe(true);

    // Case C: Throwing lantern / route / point properties & revoked inner Proxies & over-cap route.length
    const revokedRoute = Proxy.revocable([farPos], {});
    revokedRoute.revoke();
    const throwingRouteLen = new Proxy([farPos], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('hostile route.length');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    let overCapRouteReads = 0;
    const overCapRoute = new Proxy([] as Point[], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          return 100_000_000;
        }
        if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) {
          overCapRouteReads += 1;
          throw new Error('should not index over-cap route');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const throwingRouteElem = makeThrowingIndexArray<Point>([farPos], 0, 'hostile route[0]');
    const revokedPt = Proxy.revocable({ x: farPos.x, y: farPos.y }, {});
    revokedPt.revoke();

    const hostileCases: readonly { readonly label: string; readonly list: readonly PatrolLanternNode[] }[] = [
      { label: 'lightRadius', list: [makeThrowingPropObject(activeLantern, 'lightRadius', 'boom lr')] },
      { label: 'route', list: [makeThrowingPropObject(activeLantern, 'route', 'boom route')] },
      { label: 'routeIndex', list: [makeThrowingPropObject(activeLantern, 'routeIndex', 'boom routeIndex')] },
      { label: 'revoked route', list: [{ ...activeLantern, route: revokedRoute.proxy }] },
      { label: 'throwing route.length', list: [{ ...activeLantern, route: throwingRouteLen }] },
      { label: 'over-cap route.length', list: [{ ...activeLantern, route: overCapRoute }] },
      { label: 'throwing route[idx]', list: [{ ...activeLantern, route: throwingRouteElem }] },
      { label: 'revoked route[idx]', list: [{ ...activeLantern, route: [revokedPt.proxy] }] },
      { label: 'throwing pt.x', list: [{ ...activeLantern, route: [makeThrowingPointCoord(farPos, 'x', 'boom pt.x')] }] },
      { label: 'throwing pt.y', list: [{ ...activeLantern, route: [makeThrowingPointCoord(farPos, 'y', 'boom pt.y')] }] },
      {
        label: 'zero lightRadius + throwing route',
        list: [makeThrowingPropObject({ ...activeLantern, lightRadius: 0 }, 'route', 'boom lr0 route')],
      },
      {
        label: 'empty route + throwing routeIndex',
        list: [makeThrowingPropObject({ ...activeLantern, route: [] }, 'routeIndex', 'boom empty routeIndex')],
      },
    ];
    for (const tc of hostileCases) {
      const res = applyPatrolLanternVisibility(litFloor, tc.list);
      expect(res, `hostile lantern.${tc.label} fails closed`).toBe(litFloor);
      expect(res.visible[farIdx], `active lantern light preserved on ${tc.label}`).toBe(true);
    }
    expect(overCapRouteReads, 'over-cap route.length performs 0 indexed reads').toBe(0);

    // Case D: Plain non-throwing decay parity
    const decayCases: readonly { readonly label: string; readonly input: unknown }[] = [
      { label: 'null', input: null },
      { label: 'undefined', input: undefined },
      { label: 'non-array object', input: {} },
      { label: 'empty array', input: [] },
      { label: 'null/undefined elements', input: [null, undefined] },
      { label: 'zero lightRadius', input: [{ ...activeLantern, lightRadius: 0 }] },
      { label: 'empty route', input: [{ ...activeLantern, route: [] }] },
      { label: 'NaN routeIndex', input: [{ ...activeLantern, routeIndex: Number.NaN }] },
      { label: 'OOB route point', input: [{ ...activeLantern, route: [{ x: 999, y: 999 }] }] },
    ];
    for (const tc of decayCases) {
      const res = applyPatrolLanternVisibility(
        litFloor,
        tc.input as unknown as readonly PatrolLanternNode[],
      );
      expect(res.visible[farIdx], `plain ${tc.label} decays lantern light cleanly`).toBe(false);
      expect(res.explored[farIdx], `plain ${tc.label} preserves explored`).toBe(true);
    }
  });

  it('3. igniteSteleBrazier fails closed on revoked sibling Proxy, throwing sibling .state, throwing lit sibling visibility props (never wiping active sibling light), and throwing unlit target/sibling props', () => {
    const baseFloor = buildCorridorTestFloor({ floorIndex: 2, visionRadius: 2 });
    const initial = createSteleBraziers(baseFloor);
    expect(initial.length).toBe(2);
    const b0 = initial[0] as SteleBrazierNode;
    const b1 = initial[1] as SteleBrazierNode;

    // Ignite b0 first so b0 is actively lit (illuminating b0Idx, outside player FOV)
    const firstIgnite = igniteSteleBrazier(baseFloor, initial, b0.pos);
    expect(firstIgnite.ignitedId).toBe(b0.id);
    const litFloor = firstIgnite.floor;
    const litB0 = firstIgnite.braziers[0] as SteleBrazierNode;
    const b0Idx = b0.pos.y * baseFloor.width + b0.pos.x;
    const b1Idx = b1.pos.y * baseFloor.width + b1.pos.x;
    expect(baseFloor.visible[b0Idx]).toBe(false);
    expect(litFloor.visible[b0Idx]).toBe(true);
    expect(litFloor.visible[b1Idx]).toBe(false);

    // 3a. Revoked sibling Proxy (before AND after target b1) must fail closed
    const revokedSibling = Proxy.revocable(litB0, {});
    revokedSibling.revoke();
    for (const [label, list] of [
      ['revoked before target', [revokedSibling.proxy, b1] as readonly SteleBrazierNode[]],
      ['revoked after target', [b1, revokedSibling.proxy] as readonly SteleBrazierNode[]],
    ] as const) {
      const res = igniteSteleBrazier(litFloor, list, b1.pos);
      expect(res.ignitedId, label).toBeUndefined();
      expect(res.floor, label).toBe(litFloor);
      expect(res.braziers, label).toBe(list);
      expect(res.floor.visible[b0Idx], `${label} preserves litB0 light`).toBe(true);
    }

    // 3b. Throwing sibling .state (before AND after target b1) must fail closed
    const throwingStateSibling = makeThrowingPropObject(litB0, 'state', 'hostile sibling.state');
    for (const [label, list] of [
      ['throwing state before target', [throwingStateSibling, b1] as readonly SteleBrazierNode[]],
      ['throwing state after target', [b1, throwingStateSibling] as readonly SteleBrazierNode[]],
    ] as const) {
      const res = igniteSteleBrazier(litFloor, list, b1.pos);
      expect(res.ignitedId, label).toBeUndefined();
      expect(res.floor, label).toBe(litFloor);
      expect(res.floor.visible[b0Idx], `${label} preserves litB0 light`).toBe(true);
    }

    // 3c. Throwing 'lit' sibling visibility props (.turnsRemaining/.lightRadius/.pos/.pos.x/.pos.y/revoked .pos)
    //     MUST fail closed instead of skipping & wiping litB0's active light while igniting b1!
    const revokedPos = Proxy.revocable({ x: b0.pos.x, y: b0.pos.y }, {});
    revokedPos.revoke();
    const hostileLitSiblings: readonly { readonly label: string; readonly node: SteleBrazierNode }[] = [
      { label: 'lit.turnsRemaining', node: makeThrowingPropObject(litB0, 'turnsRemaining', 'boom lit turns') },
      { label: 'lit.lightRadius', node: makeThrowingPropObject(litB0, 'lightRadius', 'boom lit lr') },
      { label: 'lit.pos', node: makeThrowingPropObject(litB0, 'pos', 'boom lit pos') },
      { label: 'lit.pos.x', node: { ...litB0, pos: makeThrowingPointCoord(b0.pos, 'x', 'boom lit pos.x') } },
      { label: 'lit.pos.y', node: { ...litB0, pos: makeThrowingPointCoord(b0.pos, 'y', 'boom lit pos.y') } },
      { label: 'lit revoked pos', node: { ...litB0, pos: revokedPos.proxy } },
    ];
    for (const tc of hostileLitSiblings) {
      // Both [hostileLit, target] and [target, hostileLit]
      for (const [order, list] of [
        ['before target', [tc.node, b1] as readonly SteleBrazierNode[]],
        ['after target', [b1, tc.node] as readonly SteleBrazierNode[]],
      ] as const) {
        const res = igniteSteleBrazier(litFloor, list, b1.pos);
        expect(res.ignitedId, `${tc.label} (${order}) must fail closed`).toBeUndefined();
        expect(res.floor, `${tc.label} (${order}) floor unchanged`).toBe(litFloor);
        expect(res.floor.visible[b0Idx], `${tc.label} (${order}) never wipes active lit light`).toBe(true);
      }
    }

    // 3d. Throwing 'unlit' sibling .pos (before AND after target b1) must fail closed
    const throwingUnlitPos = makeThrowingPropObject(b0, 'pos', 'hostile unlit pos');
    const throwingUnlitPosX: SteleBrazierNode = {
      ...b0,
      pos: makeThrowingPointCoord(b0.pos, 'x', 'hostile unlit pos.x'),
    };
    expect(igniteSteleBrazier(baseFloor, [throwingUnlitPos, b1], b1.pos).ignitedId).toBeUndefined();
    expect(igniteSteleBrazier(baseFloor, [b1, throwingUnlitPos], b1.pos).ignitedId).toBeUndefined();
    expect(igniteSteleBrazier(baseFloor, [b1, throwingUnlitPosX], b1.pos).ignitedId).toBeUndefined();

    // 3e. Matching 'unlit' target with throwing .id / .lightRadius / .alertRadius / .roomId / .turnsRemaining
    //     followed by a valid duplicate 'unlit' brazier at the same targetPos must fail closed (never fall through)!
    const hostileTargets: readonly { readonly label: string; readonly node: SteleBrazierNode }[] = [
      { label: 'target.id', node: makeThrowingPropObject(b1, 'id', 'boom target id') },
      { label: 'target.lightRadius', node: makeThrowingPropObject(b1, 'lightRadius', 'boom target lr') },
      { label: 'target.alertRadius', node: makeThrowingPropObject(b1, 'alertRadius', 'boom target ar') },
      { label: 'target.roomId', node: makeThrowingPropObject(b1, 'roomId', 'boom target roomId') },
      { label: 'target.turnsRemaining', node: makeThrowingPropObject(b1, 'turnsRemaining', 'boom target turns') },
    ];
    for (const tc of hostileTargets) {
      const list: readonly SteleBrazierNode[] = [tc.node, b1];
      const res = igniteSteleBrazier(baseFloor, list, b1.pos);
      expect(res.ignitedId, `${tc.label} followed by duplicate must fail closed`).toBeUndefined();
      expect(res.floor).toBe(baseFloor);
      expect(res.braziers).toBe(list);
    }

    // 3f. Positive baseline: igniting b1 with valid litB0 succeeds, preserves both lights, and reads each prop <= 1x
    const trackedLitB0 = instrumentOwnProps(litB0, ['state', 'turnsRemaining', 'lightRadius', 'pos']);
    const trackedTargetB1 = instrumentOwnProps(b1, [
      'id',
      'pos',
      'roomId',
      'state',
      'turnsRemaining',
      'lightRadius',
      'alertRadius',
    ]);
    const okRes = igniteSteleBrazier(litFloor, [trackedLitB0.obj, trackedTargetB1.obj], b1.pos);
    expect(okRes.ignitedId).toBe(b1.id);
    expect(okRes.floor.visible[b0Idx]).toBe(true);
    expect(okRes.floor.visible[b1Idx]).toBe(true);
    for (const k of ['state', 'turnsRemaining', 'lightRadius', 'pos'] as const) {
      expect(trackedLitB0.counts[k], `litB0.${k}`).toBeLessThanOrEqual(1);
    }
    for (const k of ['id', 'pos', 'roomId', 'state', 'turnsRemaining', 'lightRadius', 'alertRadius'] as const) {
      expect(trackedTargetB1.counts[k], `targetB1.${k}`).toBeLessThanOrEqual(1);
    }
  });

  it('4. createSteleBraziers skips duplicate room.id rooms and strictly allowlists room.kind (normal|shrine|vault|altar|elite)', () => {
    // 4a. Duplicate room.id (two distinct rooms sharing id=1) must BOTH be skipped!
    const dupRooms: readonly Room[] = [
      { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
      { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
      { id: 1, x: 15, y: 2, width: 5, height: 5, center: { x: 17, y: 4 }, kind: 'vault' },
      { id: 3, x: 22, y: 2, width: 5, height: 5, center: { x: 24, y: 4 }, kind: 'stairs' },
    ];
    const dupFloor = buildCorridorTestFloor({ floorIndex: 2, rooms: dupRooms });
    expect(
      createSteleBraziers(dupFloor),
      'duplicate room.id rooms must produce 0 braziers',
    ).toEqual([]);

    // Collision with spawn room id=0 must also disqualify the colliding normal room while keeping unique id=2!
    const spawnCollideRooms: readonly Room[] = [
      { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
      { id: 0, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
      { id: 2, x: 15, y: 2, width: 5, height: 5, center: { x: 17, y: 4 }, kind: 'shrine' },
      { id: 3, x: 22, y: 2, width: 5, height: 5, center: { x: 24, y: 4 }, kind: 'stairs' },
    ];
    const spawnCollideFloor = buildCorridorTestFloor({ floorIndex: 2, rooms: spawnCollideRooms });
    expect(createSteleBraziers(spawnCollideFloor).map((b) => b.roomId)).toEqual([2]);

    // 4b. Bogus room.kind must be rejected while valid allowlisted kinds remain eligible
    const badKindRooms: readonly Room[] = [
      { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
      {
        id: 1,
        x: 7,
        y: 2,
        width: 5,
        height: 5,
        center: { x: 9, y: 4 },
        kind: 'bogus_kind' as unknown as Room['kind'],
      },
      { id: 2, x: 15, y: 2, width: 5, height: 5, center: { x: 17, y: 4 }, kind: 'altar' },
      { id: 3, x: 22, y: 2, width: 5, height: 5, center: { x: 24, y: 4 }, kind: 'stairs' },
    ];
    const badKindFloor = buildCorridorTestFloor({ floorIndex: 2, rooms: badKindRooms });
    const badKindBraziers = createSteleBraziers(badKindFloor);
    expect(badKindBraziers.map((b) => b.roomId)).toEqual([2]);
    expect(badKindBraziers[0]?.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
    expect(badKindBraziers[0]?.alertRadius).toBe(STELE_BRAZIER_ALERT_RADIUS);

    // Every allowlisted kind ('normal', 'shrine', 'vault', 'altar', 'elite') remains eligible
    for (const kind of ['normal', 'shrine', 'vault', 'altar', 'elite'] as const) {
      const singleRooms: readonly Room[] = [
        { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
        { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind },
        { id: 2, x: 15, y: 2, width: 5, height: 5, center: { x: 17, y: 4 }, kind: 'stairs' },
      ];
      const f = buildCorridorTestFloor({ floorIndex: 2, rooms: singleRooms });
      expect(createSteleBraziers(f).map((b) => b.roomId), `kind=${kind} eligible`).toEqual([1]);
    }
  });
});

describe('[WORLD-AUD-43.5][P2] Residual fail-closed asymmetries in 1F Courtyard Hearths', () => {
  it('5. snapshotActiveHearthForVisibility validates pos BEFORE returning null on radius <= 0 (blocking fail-open wipe on kindled/embers with radius=0 and throwing .pos), while keeping dim skipping .pos/radii and <= 1x reads', () => {
    const baseFloor = buildCorridorTestFloor({ floorIndex: 1, visionRadius: 2 });
    const initial = createCourtyardHearths(baseFloor);
    expect(initial.length).toBe(2);
    const h0 = initial[0] as CourtyardHearthNode;
    const h1 = initial[1] as CourtyardHearthNode;

    const kindled = kindleCourtyardHearth(baseFloor, initial, h0.pos);
    expect(kindled.kindledId).toBe(h0.id);
    const kindledFloor = kindled.floor;
    const kindledH0 = kindled.hearths[0] as CourtyardHearthNode;
    const h0Idx = h0.pos.y * baseFloor.width + h0.pos.x;

    // Non-vacuous precondition: h0Idx is dark under player FOV alone and visible solely via kindledH0.
    expect(baseFloor.visible[h0Idx]).toBe(false);
    expect(kindledFloor.visible[h0Idx]).toBe(true);

    const revokedPos = Proxy.revocable({ x: h0.pos.x, y: h0.pos.y }, {});
    revokedPos.revoke();

    const kindledZeroRad: CourtyardHearthNode = { ...kindledH0, kindledRadius: 0 };
    const expiredZeroEmber: CourtyardHearthNode = { ...kindledH0, turnsRemaining: 0, emberRadius: 0 };
    const embersZeroRad: CourtyardHearthNode = { ...h1, state: 'embers', turnsRemaining: 0, emberRadius: 0 };

    const hostileZeroRadiusCases: readonly {
      readonly label: string;
      readonly node: CourtyardHearthNode;
    }[] = [
      { label: 'kindled(r=0) throwing pos', node: makeThrowingPropObject(kindledZeroRad, 'pos', 'boom k0 pos') },
      { label: 'kindled(r=0) throwing pos.x', node: { ...kindledZeroRad, pos: makeThrowingPointCoord(h0.pos, 'x', 'boom k0 x') } },
      { label: 'kindled(r=0) throwing pos.y', node: { ...kindledZeroRad, pos: makeThrowingPointCoord(h0.pos, 'y', 'boom k0 y') } },
      { label: 'kindled(r=0) revoked pos', node: { ...kindledZeroRad, pos: revokedPos.proxy } },
      { label: 'expired kindled(er=0) throwing pos', node: makeThrowingPropObject(expiredZeroEmber, 'pos', 'boom exp0 pos') },
      { label: 'embers(er=0) throwing pos', node: makeThrowingPropObject(embersZeroRad, 'pos', 'boom e0 pos') },
      { label: 'embers(er=0) throwing pos.x', node: { ...embersZeroRad, pos: makeThrowingPointCoord(h1.pos, 'x', 'boom e0 x') } },
    ];

    for (const tc of hostileZeroRadiusCases) {
      const res = applyCourtyardHearthVisibility(kindledFloor, [tc.node]);
      expect(res, `${tc.label} must fail closed`).toBe(kindledFloor);
      expect(res.visible[h0Idx], `${tc.label} must preserve active hearth vision`).toBe(true);
    }

    // Also verified inside kindleCourtyardHearth's 'embers' sibling path!
    const throwingEmberZeroPos = makeThrowingPropObject(embersZeroRad, 'pos', 'boom sibling e0 pos');
    const kindleWithHostileEmber = kindleCourtyardHearth(baseFloor, [throwingEmberZeroPos, h0], h0.pos);
    expect(kindleWithHostileEmber.kindledId, 'embers(er=0) throwing pos sibling fails closed in kindle').toBeUndefined();
    expect(kindleWithHostileEmber.floor).toBe(baseFloor);

    // 'dim' hearths MUST continue skipping .pos / radii in applyCourtyardHearthVisibility
    const dimThrowingPosAndRadii = makeThrowingPropsObject(h0, [
      { prop: 'pos', msg: 'dim pos should not be read' },
      { prop: 'kindledRadius', msg: 'dim krad should not be read' },
      { prop: 'emberRadius', msg: 'dim erad should not be read' },
    ]);
    const dimDecay = applyCourtyardHearthVisibility(kindledFloor, [dimThrowingPosAndRadii]);
    expect(dimDecay.visible[h0Idx], 'dim hearth skips pos/radii and decays hearth light cleanly').toBe(false);
    expect(dimDecay.explored[h0Idx]).toBe(true);

    // Single-read invariant (<= 1x per prop) preserved on valid zero-radius kindled/embers nodes
    const trackedZeroKindled = instrumentOwnProps(kindledZeroRad, ['state', 'turnsRemaining', 'kindledRadius', 'emberRadius', 'pos']);
    const zeroDecay = applyCourtyardHearthVisibility(kindledFloor, [trackedZeroKindled.obj]);
    expect(zeroDecay.visible[h0Idx]).toBe(false);
    for (const k of ['state', 'turnsRemaining', 'kindledRadius', 'emberRadius', 'pos'] as const) {
      expect(trackedZeroKindled.counts[k], `zeroKindled.${k}`).toBeLessThanOrEqual(1);
    }
  });

  it('6. kindleCourtyardHearth validates posSnap fail-closed on ALL dim siblings (both before and after matchedIdx) with strictly <= 1x reads per prop', () => {
    const baseFloor = buildCorridorTestFloor({ floorIndex: 1, visionRadius: 2 });
    const initial = createCourtyardHearths(baseFloor);
    expect(initial.length).toBe(2);
    const h0 = initial[0] as CourtyardHearthNode;
    const h1 = initial[1] as CourtyardHearthNode;

    const revokedPos = Proxy.revocable({ x: h1.pos.x, y: h1.pos.y }, {});
    revokedPos.revoke();
    const hostileDimSiblings: readonly { readonly label: string; readonly node: CourtyardHearthNode }[] = [
      { label: 'dim.pos', node: makeThrowingPropObject(h1, 'pos', 'hostile trailing dim pos') },
      { label: 'dim.pos.x', node: { ...h1, pos: makeThrowingPointCoord(h1.pos, 'x', 'hostile trailing dim pos.x') } },
      { label: 'dim.pos.y', node: { ...h1, pos: makeThrowingPointCoord(h1.pos, 'y', 'hostile trailing dim pos.y') } },
      { label: 'dim revoked pos', node: { ...h1, pos: revokedPos.proxy } },
    ];

    for (const tc of hostileDimSiblings) {
      // Order 1: hostile 'dim' sibling BEFORE matching target h0
      const listBefore: readonly CourtyardHearthNode[] = [tc.node, h0];
      const resBefore = kindleCourtyardHearth(baseFloor, listBefore, h0.pos);
      expect(resBefore.kindledId, `${tc.label} before target fails closed`).toBeUndefined();
      expect(resBefore.floor).toBe(baseFloor);
      expect(resBefore.hearths).toBe(listBefore);

      // Order 2: hostile 'dim' sibling AFTER matching target h0 (matchedIdx === 0 already!)
      const listAfter: readonly CourtyardHearthNode[] = [h0, tc.node];
      const resAfter = kindleCourtyardHearth(baseFloor, listAfter, h0.pos);
      expect(resAfter.kindledId, `${tc.label} after target fails closed (order-independent)`).toBeUndefined();
      expect(resAfter.floor).toBe(baseFloor);
      expect(resAfter.hearths).toBe(listAfter);
      expect(resAfter.newlyRevealedTiles).toBe(0);
    }

    // Positive baseline: trailing valid 'dim' sibling reads state/pos <= 1x and does not read id/radii
    const trackedTarget = instrumentOwnProps(h0, [
      'id',
      'pos',
      'roomId',
      'state',
      'turnsRemaining',
      'kindledRadius',
      'emberRadius',
    ]);
    const trackedTrailingDim = instrumentOwnProps(h1, [
      'id',
      'pos',
      'roomId',
      'state',
      'turnsRemaining',
      'kindledRadius',
      'emberRadius',
    ]);
    const okRes = kindleCourtyardHearth(baseFloor, [trackedTarget.obj, trackedTrailingDim.obj], h0.pos);
    expect(okRes.kindledId).toBe(h0.id);
    for (const k of ['id', 'pos', 'roomId', 'state', 'turnsRemaining', 'kindledRadius', 'emberRadius'] as const) {
      expect(trackedTarget.counts[k], `target.${k}`).toBeLessThanOrEqual(1);
      expect(trackedTrailingDim.counts[k], `trailingDim.${k}`).toBeLessThanOrEqual(1);
    }
    expect(trackedTrailingDim.counts['state']).toBe(1);
    expect(trackedTrailingDim.counts['pos']).toBe(1);
    expect(trackedTrailingDim.counts['id']).toBe(0);
  });
});
