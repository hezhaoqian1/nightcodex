import { describe, expect, it } from 'vitest';
import {
  createCourtyardHearths,
  createSteleBraziers,
  igniteSteleBrazier,
  kindleCourtyardHearth,
  updateFloorVisibility,
  type CourtyardHearthNode,
  type DungeonFloor,
  type EncounterNode,
  type Room,
  type SteleBrazierNode,
  type TileKind,
} from '../src/sim/dungeon/index';

function buildCorridorTestFloor(options: {
  readonly floorIndex: 1 | 2;
  readonly visionRadius?: number;
  readonly encounters?: readonly EncounterNode[];
}): DungeonFloor {
  const width = 28;
  const height = 10;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const setTile = (x: number, y: number, tile: TileKind): void => {
    if (x >= 0 && y >= 0 && x < width && y < height) {
      tiles[y * width + x] = tile;
    }
  };

  const rooms: readonly Room[] = [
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
    encounters: options.encounters ?? [],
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

describe('[WORLD-AUD-45.4][P1] Order-independent fail-closed hardening in igniteSteleBrazier & kindleCourtyardHearth', () => {
  it('1. igniteSteleBrazier fails closed order-independently when a valid target and a hostile same-pos unlit sibling share targetPos across all 5 props', () => {
    const idleEncounter: EncounterNode = {
      id: 'enc_near_b0',
      speciesId: 'night_hound',
      pos: { x: 11, y: 4 },
      tier: 'common',
      aiState: 'idle',
      aggroRadius: 6,
      resolved: false,
    };
    const baseFloor = buildCorridorTestFloor({
      floorIndex: 2,
      visionRadius: 2,
      encounters: [idleEncounter],
    });
    const braziers = createSteleBraziers(baseFloor);
    expect(braziers.length).toBe(2);
    const b0 = braziers[0] as SteleBrazierNode;
    const b0Idx = b0.pos.y * baseFloor.width + b0.pos.x;

    // Non-vacuous baseline: igniting valid b0 alone reveals b0Idx and alerts idleEncounter.
    expect(baseFloor.visible[b0Idx]).toBe(false);
    const baseline = igniteSteleBrazier(baseFloor, [b0], b0.pos);
    expect(baseline.ignitedId).toBe(b0.id);
    expect(baseline.alertedIds).toEqual([idleEncounter.id]);
    expect(baseline.floor.visible[b0Idx]).toBe(true);
    expect(baseline.floor.encounters[0]?.aiState).toBe('chasing');

    const props = ['id', 'lightRadius', 'alertRadius', 'roomId', 'turnsRemaining'] as const;
    for (const prop of props) {
      const hostileSamePos = makeThrowingPropObject(
        { ...b0, id: `hostile_dup_${prop}` },
        prop,
        `boom same-pos brazier.${prop}`,
      );

      // Order A: [hostileSamePos, valid] -> fails closed
      const listBefore: readonly SteleBrazierNode[] = [hostileSamePos, b0];
      const resBefore = igniteSteleBrazier(baseFloor, listBefore, b0.pos);
      expect(resBefore.ignitedId, `[hostile.${prop}, valid] ignitedId`).toBeUndefined();
      expect(resBefore.alertedIds, `[hostile.${prop}, valid] alertedIds`).toEqual([]);
      expect(resBefore.floor, `[hostile.${prop}, valid] floor unchanged`).toBe(baseFloor);
      expect(resBefore.braziers, `[hostile.${prop}, valid] braziers unchanged`).toBe(listBefore);

      // Order B: [valid, hostileSamePos] -> MUST ALSO fail closed (no visibility/alert mutation!)
      const listAfter: readonly SteleBrazierNode[] = [b0, hostileSamePos];
      const resAfter = igniteSteleBrazier(baseFloor, listAfter, b0.pos);
      expect(resAfter.ignitedId, `[valid, hostile.${prop}] ignitedId must fail closed`).toBeUndefined();
      expect(resAfter.alertedIds, `[valid, hostile.${prop}] alertedIds must stay empty`).toEqual([]);
      expect(resAfter.floor, `[valid, hostile.${prop}] floor unchanged`).toBe(baseFloor);
      expect(resAfter.braziers, `[valid, hostile.${prop}] braziers unchanged`).toBe(listAfter);
      expect(resAfter.floor.visible[b0Idx], `[valid, hostile.${prop}] b0Idx stays dark`).toBe(false);
      expect(resAfter.floor.encounters[0]?.aiState, `[valid, hostile.${prop}] encounter stays idle`).toBe('idle');
    }
  });

  it('2. igniteSteleBrazier fails closed when a malformed target at targetPos also has throwing later props (never falling through to a valid duplicate)', () => {
    const baseFloor = buildCorridorTestFloor({ floorIndex: 2, visionRadius: 2 });
    const braziers = createSteleBraziers(baseFloor);
    expect(braziers.length).toBe(2);
    const b0 = braziers[0] as SteleBrazierNode;
    const b0Idx = b0.pos.y * baseFloor.width + b0.pos.x;

    const malformedCases: readonly { readonly label: string; readonly node: SteleBrazierNode }[] = [
      {
        label: 'non-string id + throwing roomId',
        node: makeThrowingPropObject(
          { ...b0, id: 123 as unknown as string },
          'roomId',
          'boom malformed id->roomId',
        ),
      },
      {
        label: 'non-string id + throwing turnsRemaining',
        node: makeThrowingPropObject(
          { ...b0, id: 123 as unknown as string },
          'turnsRemaining',
          'boom malformed id->turns',
        ),
      },
      {
        label: 'lightRadius=0 + throwing roomId',
        node: makeThrowingPropObject(
          { ...b0, id: 'bad_lr0', lightRadius: 0 },
          'roomId',
          'boom lr0->roomId',
        ),
      },
      {
        label: 'lightRadius=0 + throwing turnsRemaining',
        node: makeThrowingPropObject(
          { ...b0, id: 'bad_lr0_t', lightRadius: 0 },
          'turnsRemaining',
          'boom lr0->turns',
        ),
      },
      {
        label: 'lightRadius=0.5 + throwing turnsRemaining',
        node: makeThrowingPropObject(
          { ...b0, id: 'bad_lr_frac', lightRadius: 0.5 },
          'turnsRemaining',
          'boom lrFrac->turns',
        ),
      },
      {
        label: 'alertRadius=-1 + throwing roomId',
        node: makeThrowingPropObject(
          { ...b0, id: 'bad_ar_neg', alertRadius: -1 },
          'roomId',
          'boom arNeg->roomId',
        ),
      },
      {
        label: 'alertRadius=NaN + throwing turnsRemaining',
        node: makeThrowingPropObject(
          { ...b0, id: 'bad_ar_nan', alertRadius: Number.NaN },
          'turnsRemaining',
          'boom arNaN->turns',
        ),
      },
    ];

    for (const tc of malformedCases) {
      for (const [order, list] of [
        ['leading malformed', [tc.node, b0] as readonly SteleBrazierNode[]],
        ['trailing malformed', [b0, tc.node] as readonly SteleBrazierNode[]],
      ] as const) {
        const res = igniteSteleBrazier(baseFloor, list, b0.pos);
        expect(res.ignitedId, `${tc.label} (${order}) must fail closed`).toBeUndefined();
        expect(res.alertedIds, `${tc.label} (${order}) alertedIds`).toEqual([]);
        expect(res.floor, `${tc.label} (${order}) floor unchanged`).toBe(baseFloor);
        expect(res.braziers, `${tc.label} (${order}) braziers unchanged`).toBe(list);
        expect(res.floor.visible[b0Idx], `${tc.label} (${order}) b0Idx stays dark`).toBe(false);
      }
    }

    // Non-throwing baseline parity: plain malformed entry (lightRadius: 0) followed by valid b0 still ignites b0.
    const plainMalformed: SteleBrazierNode = { ...b0, id: 'plain_bad_lr', lightRadius: 0 };
    const plainRes = igniteSteleBrazier(baseFloor, [plainMalformed, b0], b0.pos);
    expect(plainRes.ignitedId).toBe(b0.id);
    expect(plainRes.braziers[0]?.state).toBe('unlit');
    expect(plainRes.braziers[1]?.state).toBe('lit');
  });

  it('3. igniteSteleBrazier preserves <= 1x prop reads on targets & same-pos duplicates while reading 0x non-pos props on other-pos unlit siblings', () => {
    const baseFloor = buildCorridorTestFloor({ floorIndex: 2, visionRadius: 2 });
    const braziers = createSteleBraziers(baseFloor);
    expect(braziers.length).toBe(2);
    const b0 = braziers[0] as SteleBrazierNode;
    const b1 = braziers[1] as SteleBrazierNode;
    const brazierKeys = [
      'id',
      'pos',
      'roomId',
      'state',
      'turnsRemaining',
      'lightRadius',
      'alertRadius',
    ] as const;

    // Case A: trailing valid 'unlit' sibling at a DIFFERENT coordinate reads state=1, pos=1, all other props 0x
    const trackedTarget = instrumentOwnProps(b0, brazierKeys, true);
    const trackedOtherPos = instrumentOwnProps(b1, brazierKeys, true);
    const okOther = igniteSteleBrazier(baseFloor, [trackedTarget.obj, trackedOtherPos.obj], b0.pos);
    expect(okOther.ignitedId).toBe(b0.id);
    for (const k of brazierKeys) {
      expect(trackedTarget.counts[k], `target.${k}`).toBeLessThanOrEqual(1);
    }
    expect(trackedOtherPos.counts['state']).toBe(1);
    expect(trackedOtherPos.counts['pos']).toBe(1);
    expect(trackedOtherPos.counts['id']).toBe(0);
    expect(trackedOtherPos.counts['lightRadius']).toBe(0);
    expect(trackedOtherPos.counts['alertRadius']).toBe(0);
    expect(trackedOtherPos.counts['roomId']).toBe(0);
    expect(trackedOtherPos.counts['turnsRemaining']).toBe(0);

    // Other-pos 'unlit' sibling with throwing non-pos props still does NOT block igniting b0
    const otherPosThrowingProps = makeThrowingPropsObject(b1, [
      { prop: 'id', msg: 'other pos id should not be read' },
      { prop: 'lightRadius', msg: 'other pos lr should not be read' },
      { prop: 'alertRadius', msg: 'other pos ar should not be read' },
      { prop: 'roomId', msg: 'other pos roomId should not be read' },
      { prop: 'turnsRemaining', msg: 'other pos turns should not be read' },
    ]);
    expect(igniteSteleBrazier(baseFloor, [b0, otherPosThrowingProps], b0.pos).ignitedId).toBe(b0.id);
    expect(igniteSteleBrazier(baseFloor, [otherPosThrowingProps, b0], b0.pos).ignitedId).toBe(b0.id);

    // Case B: two valid 'unlit' braziers at the SAME targetPos read every prop <= 1x on both and ignite only the first
    const trackedFirst = instrumentOwnProps(b0, brazierKeys, true);
    const trackedDup = instrumentOwnProps({ ...b0, id: 'stele_brazier_dup' }, brazierKeys, true);
    const okDup = igniteSteleBrazier(baseFloor, [trackedFirst.obj, trackedDup.obj], b0.pos);
    expect(okDup.ignitedId).toBe(b0.id);
    for (const k of brazierKeys) {
      expect(trackedFirst.counts[k], `first.${k}`).toBeLessThanOrEqual(1);
      expect(trackedDup.counts[k], `samePosDup.${k}`).toBeLessThanOrEqual(1);
    }
    trackedFirst.disarmThrow();
    trackedDup.disarmThrow();
    expect(okDup.braziers[0]?.state).toBe('lit');
    expect(okDup.braziers[1]?.state).toBe('unlit');
  });

  it('4. kindleCourtyardHearth fails closed order-independently when a valid target and a hostile same-pos dim sibling share targetPos across all 5 props (never banking kindled sibling or mutating visibility)', () => {
    const baseFloor = buildCorridorTestFloor({ floorIndex: 1, visionRadius: 2 });
    const initial = createCourtyardHearths(baseFloor);
    expect(initial.length).toBe(2);
    const h0 = initial[0] as CourtyardHearthNode;
    const h1 = initial[1] as CourtyardHearthNode;

    // Kindle h0 first so kindledH0 is an active 'kindled' sibling that a fail-open kindle of h1 would bank to 'embers'.
    const firstKindle = kindleCourtyardHearth(baseFloor, initial, h0.pos);
    expect(firstKindle.kindledId).toBe(h0.id);
    const kindledFloor = firstKindle.floor;
    const kindledH0 = firstKindle.hearths[0] as CourtyardHearthNode;
    const h0Idx = h0.pos.y * baseFloor.width + h0.pos.x;
    const h1Idx = h1.pos.y * baseFloor.width + h1.pos.x;

    // Non-vacuous baseline: kindling valid h1 banks kindledH0 -> 'embers' and lights h1Idx.
    expect(kindledFloor.visible[h0Idx]).toBe(true);
    expect(kindledFloor.visible[h1Idx]).toBe(false);
    const baseline = kindleCourtyardHearth(kindledFloor, [kindledH0, h1], h1.pos);
    expect(baseline.kindledId).toBe(h1.id);
    expect(baseline.bankedId).toBe(h0.id);
    expect(baseline.hearths[0]?.state).toBe('embers');
    expect(baseline.floor.visible[h1Idx]).toBe(true);

    const props = ['id', 'kindledRadius', 'emberRadius', 'roomId', 'turnsRemaining'] as const;
    for (const prop of props) {
      const hostileSamePos = makeThrowingPropObject(
        { ...h1, id: `hostile_dup_${prop}` },
        prop,
        `boom same-pos hearth.${prop}`,
      );

      // Order A: [kindledH0, hostileSamePos, valid] -> fails closed
      const listBefore: readonly CourtyardHearthNode[] = [kindledH0, hostileSamePos, h1];
      const resBefore = kindleCourtyardHearth(kindledFloor, listBefore, h1.pos);
      expect(resBefore.kindledId, `[hostile.${prop}, valid] kindledId`).toBeUndefined();
      expect(resBefore.bankedId, `[hostile.${prop}, valid] bankedId`).toBeUndefined();
      expect(resBefore.newlyRevealedTiles, `[hostile.${prop}, valid] newlyRevealedTiles`).toBe(0);
      expect(resBefore.revealedCrackedWallIds, `[hostile.${prop}, valid] revealedCrackedWallIds`).toEqual([]);
      expect(resBefore.floor, `[hostile.${prop}, valid] floor unchanged`).toBe(kindledFloor);
      expect(resBefore.hearths, `[hostile.${prop}, valid] hearths unchanged`).toBe(listBefore);

      // Order B: [kindledH0, valid, hostileSamePos] -> MUST ALSO fail closed (no banking, no visibility mutation!)
      const listAfter: readonly CourtyardHearthNode[] = [kindledH0, h1, hostileSamePos];
      const resAfter = kindleCourtyardHearth(kindledFloor, listAfter, h1.pos);
      expect(resAfter.kindledId, `[valid, hostile.${prop}] kindledId must fail closed`).toBeUndefined();
      expect(resAfter.bankedId, `[valid, hostile.${prop}] bankedId must stay undefined`).toBeUndefined();
      expect(resAfter.newlyRevealedTiles, `[valid, hostile.${prop}] newlyRevealedTiles`).toBe(0);
      expect(resAfter.revealedCrackedWallIds, `[valid, hostile.${prop}] revealedCrackedWallIds`).toEqual([]);
      expect(resAfter.floor, `[valid, hostile.${prop}] floor unchanged`).toBe(kindledFloor);
      expect(resAfter.hearths, `[valid, hostile.${prop}] hearths unchanged`).toBe(listAfter);
      expect(resAfter.hearths[0]?.state, `[valid, hostile.${prop}] kindledH0 not banked`).toBe('kindled');
      expect(resAfter.floor.visible[h1Idx], `[valid, hostile.${prop}] h1Idx stays dark`).toBe(false);
    }
  });

  it('5. kindleCourtyardHearth fails closed when a malformed target at targetPos also has throwing later radius/roomId/turnsRemaining (never falling through to a valid duplicate)', () => {
    const baseFloor = buildCorridorTestFloor({ floorIndex: 1, visionRadius: 2 });
    const initial = createCourtyardHearths(baseFloor);
    expect(initial.length).toBe(2);
    const h0 = initial[0] as CourtyardHearthNode;
    const h1 = initial[1] as CourtyardHearthNode;

    const firstKindle = kindleCourtyardHearth(baseFloor, initial, h0.pos);
    const kindledFloor = firstKindle.floor;
    const kindledH0 = firstKindle.hearths[0] as CourtyardHearthNode;
    const h1Idx = h1.pos.y * baseFloor.width + h1.pos.x;

    const malformedCases: readonly { readonly label: string; readonly node: CourtyardHearthNode }[] = [
      {
        label: 'empty id + throwing kindledRadius',
        node: makeThrowingPropObject({ ...h1, id: '' }, 'kindledRadius', 'boom emptyId->krad'),
      },
      {
        label: 'empty id + throwing emberRadius',
        node: makeThrowingPropObject({ ...h1, id: '' }, 'emberRadius', 'boom emptyId->erad'),
      },
      {
        label: 'empty id + throwing roomId',
        node: makeThrowingPropObject({ ...h1, id: '' }, 'roomId', 'boom emptyId->roomId'),
      },
      {
        label: 'empty id + throwing turnsRemaining',
        node: makeThrowingPropObject({ ...h1, id: '' }, 'turnsRemaining', 'boom emptyId->turns'),
      },
      {
        label: 'non-string id + throwing emberRadius',
        node: makeThrowingPropObject(
          { ...h1, id: 42 as unknown as string },
          'emberRadius',
          'boom numId->erad',
        ),
      },
      {
        label: 'kindledRadius=0 + throwing roomId',
        node: makeThrowingPropObject(
          { ...h1, id: 'bad_kr0', kindledRadius: 0 },
          'roomId',
          'boom kr0->roomId',
        ),
      },
      {
        label: 'kindledRadius=0 + throwing turnsRemaining',
        node: makeThrowingPropObject(
          { ...h1, id: 'bad_kr0_t', kindledRadius: 0 },
          'turnsRemaining',
          'boom kr0->turns',
        ),
      },
      {
        label: 'emberRadius=0 + throwing roomId',
        node: makeThrowingPropObject(
          { ...h1, id: 'bad_er0', emberRadius: 0 },
          'roomId',
          'boom er0->roomId',
        ),
      },
      {
        label: 'kindledRadius<=emberRadius + throwing turnsRemaining',
        node: makeThrowingPropObject(
          { ...h1, id: 'bad_kr_le_er', kindledRadius: 2, emberRadius: 2 },
          'turnsRemaining',
          'boom krLeEr->turns',
        ),
      },
      {
        label: 'kindledRadius=NaN + throwing emberRadius',
        node: makeThrowingPropObject(
          { ...h1, id: 'bad_kr_nan', kindledRadius: Number.NaN },
          'emberRadius',
          'boom krNaN->erad',
        ),
      },
    ];

    for (const tc of malformedCases) {
      for (const [order, list] of [
        ['leading malformed', [kindledH0, tc.node, h1] as readonly CourtyardHearthNode[]],
        ['trailing malformed', [kindledH0, h1, tc.node] as readonly CourtyardHearthNode[]],
      ] as const) {
        const res = kindleCourtyardHearth(kindledFloor, list, h1.pos);
        expect(res.kindledId, `${tc.label} (${order}) must fail closed`).toBeUndefined();
        expect(res.bankedId, `${tc.label} (${order}) must not bank kindledH0`).toBeUndefined();
        expect(res.floor, `${tc.label} (${order}) floor unchanged`).toBe(kindledFloor);
        expect(res.hearths, `${tc.label} (${order}) hearths unchanged`).toBe(list);
        expect(res.floor.visible[h1Idx], `${tc.label} (${order}) h1Idx stays dark`).toBe(false);
      }
    }

    // Non-throwing baseline parity: plain malformed entries (empty id / zero kindledRadius) followed by valid h1 still kindle h1.
    const plainBadId: CourtyardHearthNode = { ...h1, id: '' };
    const plainBadRad: CourtyardHearthNode = { ...h1, id: 'plain_bad_rad', kindledRadius: 0 };
    const plainRes = kindleCourtyardHearth(baseFloor, [plainBadId, plainBadRad, h1], h1.pos);
    expect(plainRes.kindledId).toBe(h1.id);
    expect(plainRes.hearths[0]?.state).toBe('dim');
    expect(plainRes.hearths[1]?.state).toBe('dim');
    expect(plainRes.hearths[2]?.state).toBe('kindled');
  });

  it('6. kindleCourtyardHearth preserves <= 1x prop reads on targets & same-pos duplicates while reading 0x non-pos props on other-pos dim siblings', () => {
    const baseFloor = buildCorridorTestFloor({ floorIndex: 1, visionRadius: 2 });
    const initial = createCourtyardHearths(baseFloor);
    expect(initial.length).toBe(2);
    const h0 = initial[0] as CourtyardHearthNode;
    const h1 = initial[1] as CourtyardHearthNode;
    const hearthKeys = [
      'id',
      'pos',
      'roomId',
      'state',
      'turnsRemaining',
      'kindledRadius',
      'emberRadius',
    ] as const;

    // Case A: trailing valid 'dim' sibling at a DIFFERENT coordinate reads state=1, pos=1, all other props 0x
    const trackedTarget = instrumentOwnProps(h0, hearthKeys, true);
    const trackedOtherPos = instrumentOwnProps(h1, hearthKeys, true);
    const okOther = kindleCourtyardHearth(baseFloor, [trackedTarget.obj, trackedOtherPos.obj], h0.pos);
    expect(okOther.kindledId).toBe(h0.id);
    for (const k of hearthKeys) {
      expect(trackedTarget.counts[k], `target.${k}`).toBeLessThanOrEqual(1);
    }
    expect(trackedOtherPos.counts['state']).toBe(1);
    expect(trackedOtherPos.counts['pos']).toBe(1);
    expect(trackedOtherPos.counts['id']).toBe(0);
    expect(trackedOtherPos.counts['kindledRadius']).toBe(0);
    expect(trackedOtherPos.counts['emberRadius']).toBe(0);
    expect(trackedOtherPos.counts['roomId']).toBe(0);
    expect(trackedOtherPos.counts['turnsRemaining']).toBe(0);

    // Other-pos 'dim' sibling with throwing non-pos props still does NOT block kindling h0
    const otherPosThrowingProps = makeThrowingPropsObject(h1, [
      { prop: 'id', msg: 'other pos id should not be read' },
      { prop: 'kindledRadius', msg: 'other pos krad should not be read' },
      { prop: 'emberRadius', msg: 'other pos erad should not be read' },
      { prop: 'roomId', msg: 'other pos roomId should not be read' },
      { prop: 'turnsRemaining', msg: 'other pos turns should not be read' },
    ]);
    expect(kindleCourtyardHearth(baseFloor, [h0, otherPosThrowingProps], h0.pos).kindledId).toBe(h0.id);
    expect(kindleCourtyardHearth(baseFloor, [otherPosThrowingProps, h0], h0.pos).kindledId).toBe(h0.id);

    // Case B: two valid 'dim' hearths at the SAME targetPos read every prop <= 1x on both and kindle only the first
    const trackedFirst = instrumentOwnProps(h0, hearthKeys, true);
    const trackedDup = instrumentOwnProps({ ...h0, id: 'courtyard_hearth_dup' }, hearthKeys, true);
    const okDup = kindleCourtyardHearth(baseFloor, [trackedFirst.obj, trackedDup.obj], h0.pos);
    expect(okDup.kindledId).toBe(h0.id);
    for (const k of hearthKeys) {
      expect(trackedFirst.counts[k], `first.${k}`).toBeLessThanOrEqual(1);
      expect(trackedDup.counts[k], `samePosDup.${k}`).toBeLessThanOrEqual(1);
    }
    trackedFirst.disarmThrow();
    trackedDup.disarmThrow();
    expect(okDup.hearths[0]?.state).toBe('kindled');
    expect(okDup.hearths[1]?.state).toBe('dim');
  });
});
