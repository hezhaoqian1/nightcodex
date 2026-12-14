import { describe, expect, it } from 'vitest';
import {
  advanceCourtyardHearths,
  applyCourtyardHearthVisibility,
  createCourtyardHearths,
  kindleCourtyardHearth,
  updateFloorVisibility,
  validateCourtyardHearths,
  type CourtyardHearthNode,
  type DungeonFloor,
  type Room,
} from '../src/sim/dungeon/index';

type FloorTile = DungeonFloor['tiles'][number];

function buildTest1FFloor(options?: {
  readonly rooms?: readonly Room[];
}): DungeonFloor {
  const width = 26;
  const height = 10;
  const tiles: FloorTile[] = new Array<FloorTile>(width * height).fill('wall');
  const setTile = (x: number, y: number, tile: FloorTile): void => {
    tiles[y * width + x] = tile;
  };

  const rooms: readonly Room[] = options?.rooms ?? [
    { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
    { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
    { id: 2, x: 14, y: 2, width: 5, height: 5, center: { x: 16, y: 4 }, kind: 'vault' },
    { id: 3, x: 21, y: 2, width: 4, height: 5, center: { x: 22, y: 4 }, kind: 'stairs' },
  ];

  for (const r of rooms) {
    for (let y = r.y; y < r.y + r.height; y++) {
      for (let x = r.x; x < r.x + r.width; x++) {
        if (x >= 0 && y >= 0 && x < width && y < height) {
          setTile(x, y, 'floor');
        }
      }
    }
  }

  for (let x = 5; x <= 6; x++) setTile(x, 4, 'corridor');
  for (let x = 12; x <= 13; x++) setTile(x, 4, 'corridor');
  for (let x = 19; x <= 20; x++) setTile(x, 4, 'corridor');
  setTile(22, 4, 'stairs_down');

  const base: DungeonFloor = {
    floorIndex: 1,
    width,
    height,
    tiles,
    rooms,
    playerPos: { x: 2, y: 4 },
    stairsPos: { x: 22, y: 4 },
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
    visionRadius: 2,
    isBossFloor: false,
    stairsUnlocked: true,
  };
  return updateFloorVisibility(base);
}

function makeThrowingPropObject<T extends object>(
  base: T,
  prop: string,
  msg: string,
): T {
  const copy: Record<string, unknown> = {
    ...(base as unknown as Record<string, unknown>),
  };
  Object.defineProperty(copy, prop, {
    enumerable: true,
    configurable: true,
    get(): never {
      throw new Error(msg);
    },
  });
  return copy as unknown as T;
}

describe('[WORLD-AUD-41.1][P1] Courtyard Hearths fail-closed hostile getter hardening', () => {
  it('1a. applyCourtyardHearthVisibility fails closed (returns floor by ref, preserving active hearth light) on throwing hearths array length/element/proxy or throwing hearth property getters', () => {
    const floor = buildTest1FFloor();
    const initial = createCourtyardHearths(floor);
    expect(initial.length).toBe(2);
    const h0 = initial[0] as CourtyardHearthNode;
    const h1 = initial[1] as CourtyardHearthNode;

    // Kindle h0 so far-away tile h0.pos is currently visible solely due to hearth light.
    const kindled = kindleCourtyardHearth(floor, initial, h0.pos);
    expect(kindled.kindledId).toBe(h0.id);
    const h0Idx = h0.pos.y * floor.width + h0.pos.x;
    expect(floor.visible[h0Idx]).toBe(false);
    expect(kindled.floor.visible[h0Idx]).toBe(true);

    // Case A: Throwing hearths[1] element getter must NOT wipe h0's active light!
    // Put dim h1 at index 0 and the throwing getter at index 1 so failing open leaves 0 active lights
    // and would wipe h0Idx back to false (strictly non-vacuous).
    const throwingElemArr: CourtyardHearthNode[] = [h1, kindled.hearths[0] as CourtyardHearthNode];
    Object.defineProperty(throwingElemArr, '1', {
      enumerable: true,
      configurable: true,
      get(): never {
        throw new Error('hostile hearths[1]');
      },
    });
    const resElem = applyCourtyardHearthVisibility(kindled.floor, throwingElemArr);
    expect(resElem, 'throwing hearths[1] fails closed').toBe(kindled.floor);
    expect(resElem.visible[h0Idx], 'active hearth light preserved on throwing hearths[1]').toBe(true);

    // Case B: Throwing .length getter on Array proxy must NOT wipe active light!
    const throwingLenProxy = new Proxy(kindled.hearths as CourtyardHearthNode[], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('hostile hearths.length');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const resLen = applyCourtyardHearthVisibility(kindled.floor, throwingLenProxy);
    expect(resLen, 'throwing hearths.length fails closed').toBe(kindled.floor);
    expect(resLen.visible[h0Idx]).toBe(true);

    // Case C: Revoked Proxy hearths (Array.isArray throws) must NOT wipe active light!
    const revoked = Proxy.revocable(kindled.hearths as CourtyardHearthNode[], {});
    revoked.revoke();
    const resRevoked = applyCourtyardHearthVisibility(kindled.floor, revoked.proxy);
    expect(resRevoked, 'revoked hearths proxy fails closed').toBe(kindled.floor);
    expect(resRevoked.visible[h0Idx]).toBe(true);

    // Case D: Throwing getter on hearth .state / .turnsRemaining / .kindledRadius / .emberRadius / .pos
    const kindledNode = kindled.hearths[0] as CourtyardHearthNode;
    const expiredKindledNode: CourtyardHearthNode = { ...kindledNode, turnsRemaining: 0 };
    const emberNode: CourtyardHearthNode = { ...h1, state: 'embers', turnsRemaining: 0 };
    const hostileNodes: readonly { readonly label: string; readonly list: readonly CourtyardHearthNode[] }[] = [
      { label: 'state', list: [makeThrowingPropObject(kindledNode, 'state', 'boom state')] },
      { label: 'turnsRemaining', list: [makeThrowingPropObject(kindledNode, 'turnsRemaining', 'boom turns')] },
      { label: 'kindledRadius', list: [makeThrowingPropObject(kindledNode, 'kindledRadius', 'boom krad')] },
      { label: 'expiredKindled.emberRadius', list: [makeThrowingPropObject(expiredKindledNode, 'emberRadius', 'boom exp erad')] },
      { label: 'emberRadius', list: [makeThrowingPropObject(emberNode, 'emberRadius', 'boom erad')] },
      { label: 'pos', list: [makeThrowingPropObject(kindledNode, 'pos', 'boom pos')] },
    ];
    for (const tc of hostileNodes) {
      const res = applyCourtyardHearthVisibility(kindled.floor, tc.list);
      expect(res, `throwing hearth.${tc.label} fails closed`).toBe(kindled.floor);
      expect(res.visible[h0Idx], `light preserved on throwing hearth.${tc.label}`).toBe(true);
    }

    // Case E: Revoked Proxy element inside hearths array must fail closed (non-vacuous: no active light at index 0)!
    const revokedElem = Proxy.revocable(h1, {});
    revokedElem.revoke();
    const resRevElem = applyCourtyardHearthVisibility(kindled.floor, [h1, revokedElem.proxy]);
    expect(resRevElem, 'revoked hearth element fails closed').toBe(kindled.floor);
    expect(resRevElem.visible[h0Idx], 'active hearth light preserved on revoked element').toBe(true);

    // Case F: Inert non-throwing non-array (null) preserves backward-compatible decay to player FOV
    const resNullDecay = applyCourtyardHearthVisibility(
      kindled.floor,
      null as unknown as readonly CourtyardHearthNode[],
    );
    expect(resNullDecay.visible[h0Idx], 'plain null hearths decays hearth light cleanly').toBe(false);
  });

  it('1b. kindleCourtyardHearth fails closed on hostile throwing sibling (.state, revoked proxy, embers .emberRadius/.pos) and throwing dim target (.pos/.id/.kindledRadius/.emberRadius)', () => {
    const floor = buildTest1FFloor();
    const initial = createCourtyardHearths(floor);
    expect(initial.length).toBe(2);
    const h0 = initial[0] as CourtyardHearthNode;
    const h1 = initial[1] as CourtyardHearthNode;

    // Sibling with throwing .state could be an active 'kindled' hearth that must be banked!
    const throwingStateSibling = makeThrowingPropObject(
      { ...h0, state: 'kindled', turnsRemaining: 5 } as CourtyardHearthNode,
      'state',
      'hostile sibling.state',
    );
    const resState = kindleCourtyardHearth(floor, [throwingStateSibling, h1], h1.pos);
    expect(resState.kindledId, 'throwing sibling.state must fail closed').toBeUndefined();
    expect(resState.floor).toBe(floor);

    // Revoked proxy sibling must fail closed!
    const revokedSibling = Proxy.revocable(h0, {});
    revokedSibling.revoke();
    const resRev = kindleCourtyardHearth(floor, [revokedSibling.proxy, h1], h1.pos);
    expect(resRev.kindledId, 'revoked sibling proxy must fail closed').toBeUndefined();
    expect(resRev.floor).toBe(floor);

    // Throwing 'embers' sibling (.emberRadius / .pos) must fail closed instead of dropping ember light!
    const emberBase: CourtyardHearthNode = { ...h0, state: 'embers', turnsRemaining: 0 };
    const throwingEmberRad = makeThrowingPropObject(emberBase, 'emberRadius', 'hostile emberRadius');
    const throwingEmberPos = makeThrowingPropObject(emberBase, 'pos', 'hostile ember pos');
    expect(kindleCourtyardHearth(floor, [throwingEmberRad, h1], h1.pos).kindledId).toBeUndefined();
    expect(kindleCourtyardHearth(floor, [throwingEmberPos, h1], h1.pos).kindledId).toBeUndefined();

    // Throwing 'dim' element before a matching 'dim' target (.pos) must fail closed!
    const throwingDimPos = makeThrowingPropObject(h0, 'pos', 'hostile dim pos');
    expect(kindleCourtyardHearth(floor, [throwingDimPos, h1], h1.pos).kindledId).toBeUndefined();

    // Matching 'dim' target with throwing .id / .kindledRadius / .emberRadius followed by duplicate dim at same pos must fail closed!
    const throwingTargetId = makeThrowingPropObject(h1, 'id', 'hostile target id');
    const throwingTargetKRad = makeThrowingPropObject(h1, 'kindledRadius', 'hostile target krad');
    const throwingTargetERad = makeThrowingPropObject(h1, 'emberRadius', 'hostile target erad');
    expect(kindleCourtyardHearth(floor, [throwingTargetId, h1], h1.pos).kindledId).toBeUndefined();
    expect(kindleCourtyardHearth(floor, [throwingTargetKRad, h1], h1.pos).kindledId).toBeUndefined();
    expect(kindleCourtyardHearth(floor, [throwingTargetERad, h1], h1.pos).kindledId).toBeUndefined();
  });

  it('1c. advanceCourtyardHearths stays fail-closed without throwing on hostile element getters or throwing sibling state/turnsRemaining', () => {
    const floor = buildTest1FFloor();
    const initial = createCourtyardHearths(floor);
    const h0 = initial[0] as CourtyardHearthNode;
    const h1 = initial[1] as CourtyardHearthNode;
    const kindledNode: CourtyardHearthNode = { ...h0, state: 'kindled', turnsRemaining: 4 };

    const throwingStateSibling = makeThrowingPropObject(h1, 'state', 'hostile advance state');
    const listWithHostileSibling: readonly CourtyardHearthNode[] = [kindledNode, throwingStateSibling];
    expect(advanceCourtyardHearths(listWithHostileSibling)).toBe(listWithHostileSibling);

    const throwingTurnsSibling = makeThrowingPropObject(kindledNode, 'turnsRemaining', 'hostile advance turns');
    const listWithHostileTurns: readonly CourtyardHearthNode[] = [throwingTurnsSibling, h1];
    expect(advanceCourtyardHearths(listWithHostileTurns)).toBe(listWithHostileTurns);
  });
});

describe('[WORLD-AUD-41.2][P1] Courtyard Hearths distinct-room & duplicate/invalid room parity', () => {
  it('2a. validateCourtyardHearths rejects two distinct-coord hearths sharing the same roomId', () => {
    const floor = buildTest1FFloor();
    const hA: CourtyardHearthNode = {
      id: 'courtyard_hearth_f1_0',
      pos: { x: 8, y: 3 },
      roomId: 1,
      state: 'dim',
      turnsRemaining: 0,
      kindledRadius: 5,
      emberRadius: 2,
    };
    const hB: CourtyardHearthNode = {
      id: 'courtyard_hearth_f1_1',
      pos: { x: 10, y: 5 },
      roomId: 1,
      state: 'dim',
      turnsRemaining: 0,
      kindledRadius: 5,
      emberRadius: 2,
    };
    // Individually each hearth is 100% valid
    expect(validateCourtyardHearths(floor, [hA]).ok).toBe(true);
    expect(validateCourtyardHearths(floor, [hB]).ok).toBe(true);
    // Together in the same roomId -> MUST fail validation!
    const combined = validateCourtyardHearths(floor, [hA, hB]);
    expect(combined.ok, 'two hearths in the same roomId must fail validation').toBe(false);
    expect(
      combined.errors.some((e) => e.toLowerCase().includes('roomid') && e.toLowerCase().includes('duplicate')),
      `expected duplicate roomId error, got: ${combined.errors.join('; ')}`,
    ).toBe(true);
  });

  it('2b. createCourtyardHearths skips duplicate room.id rooms and invalid room.kind rooms so output always passes validateCourtyardHearths', () => {
    // Rooms: id=0 spawn, TWO rooms sharing duplicate id=1, id=3 stairs
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
      { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
      { id: 1, x: 14, y: 2, width: 5, height: 5, center: { x: 16, y: 4 }, kind: 'vault' },
      { id: 3, x: 21, y: 2, width: 4, height: 5, center: { x: 22, y: 4 }, kind: 'stairs' },
    ];
    const dupFloor = buildTest1FFloor({ rooms });
    const dupHearths = createCourtyardHearths(dupFloor);
    expect(dupHearths, 'ambiguous duplicate room.id rooms must be skipped').toHaveLength(0);
    expect(validateCourtyardHearths(dupFloor, dupHearths).ok).toBe(true);

    // Invalid room.kind ('bogus') alongside one valid room (id=2 vault)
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
      { id: 2, x: 14, y: 2, width: 5, height: 5, center: { x: 16, y: 4 }, kind: 'vault' },
      { id: 3, x: 21, y: 2, width: 4, height: 5, center: { x: 22, y: 4 }, kind: 'stairs' },
    ];
    const badKindFloor = buildTest1FFloor({ rooms: badKindRooms });
    const badKindHearths = createCourtyardHearths(badKindFloor);
    expect(badKindHearths.map((h) => h.roomId)).toEqual([2]);
    expect(validateCourtyardHearths(badKindFloor, badKindHearths).ok).toBe(true);
  });
});
