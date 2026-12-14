import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  computeVisible,
  revealSecretRoom,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type SecretRoomNode,
  type TileKind,
} from '../src/sim/dungeon';

function asFloor(value: unknown): DungeonFloor {
  return value as unknown as DungeonFloor;
}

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

function makeSecretRoom(
  overrides: Partial<SecretRoomNode> & {
    readonly id: string;
    readonly crackedWallPos: Point;
    readonly pos: Point;
  },
): SecretRoomNode {
  return {
    id: overrides.id,
    crackedWallPos: overrides.crackedWallPos,
    pos: overrides.pos,
    chamberTiles: overrides.chamberTiles ?? [overrides.pos],
    kind: overrides.kind ?? 'relic_cache',
    revealed: overrides.revealed ?? false,
    claimed: overrides.claimed ?? false,
  };
}

/**
 * Wraps an array in a Proxy that counts indexed reads `[0..length-1]` and lets
 * tests throw on Read #2 (1-shot getter), throw on Read #1, or swap values
 * between reads (TOCTOU).
 */
function makeReadCountingArrayProxy<T>(
  source: readonly T[],
  reader?: (idx: number, readNum: number, baseItem: T | undefined) => T,
): {
  readonly proxy: readonly T[];
  readonly readCounts: number[];
  readonly getLengthReads: () => number;
} {
  const readCounts = new Array<number>(source.length).fill(0);
  let lengthReads = 0;
  const proxy = new Proxy(source, {
    get(target, prop, receiver) {
      if (prop === 'length') {
        lengthReads += 1;
        return target.length;
      }
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        const idx = Number(prop);
        if (idx >= 0 && idx < source.length) {
          const nextCount = (readCounts[idx] ?? 0) + 1;
          readCounts[idx] = nextCount;
          const baseItem = target[idx];
          if (reader !== undefined) {
            return reader(idx, nextCount, baseItem);
          }
          return baseItem;
        }
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    proxy,
    readCounts,
    getLengthReads: () => lengthReads,
  };
}

describe('[WORLD-AUD-39.4][P1] alertEncountersNear reads every encounters[i] strictly <= 1x, blocks TOCTOU injection, and fails closed atomically', () => {
  const arenaRows = [
    '###########',
    '#.........#',
    '#.........#',
    '#.........#',
    '###########',
  ] as const;

  it('1-shot getters on encounters[0..len-1] do not abort alerts into a 0-cost freebie and match plain baseline exactly', () => {
    const encPrefix = makeEncounter({
      id: 'enc-prefix-chasing',
      pos: { x: 8, y: 2 },
      aiState: 'chasing',
    });
    const encFirstAlert = makeEncounter({
      id: 'enc-alert-1',
      pos: { x: 5, y: 2 },
      aiState: 'idle',
    });
    const encSecondAlert = makeEncounter({
      id: 'enc-alert-2',
      pos: { x: 6, y: 1 },
      aiState: 'idle',
    });
    const plainEncounters: readonly EncounterNode[] = [
      encPrefix,
      encFirstAlert,
      encSecondAlert,
    ];

    const baseFloor = makeFloorFromAscii(
      arenaRows,
      { x: 1, y: 2 },
      { encounters: plainEncounters },
    );
    const baseline = alertEncountersNear(baseFloor, { x: 4, y: 2 }, 5);
    expect(baseline.alertedIds).toEqual(['enc-alert-1', 'enc-alert-2']);

    // Every slot throws if read a 2nd time
    const oneShot = makeReadCountingArrayProxy(
      plainEncounters,
      (idx, readNum, baseItem) => {
        if (readNum >= 2) {
          throw new Error(`unexpected-second-read-encounters[${idx}]`);
        }
        return baseItem as EncounterNode;
      },
    );

    const res = alertEncountersNear(
      asFloor({ ...baseFloor, encounters: oneShot.proxy }),
      { x: 4, y: 2 },
      5,
    );

    expect(res.alertedIds).toEqual(['enc-alert-1', 'enc-alert-2']);
    expect(res.floor.encounters).toEqual(baseline.floor.encounters);
    expect(res.floor.encounters[0]).toBe(encPrefix);
    expect(res.floor.encounters[1]?.aiState).toBe('chasing');
    expect(res.floor.encounters[2]?.aiState).toBe('chasing');
    expect(oneShot.readCounts).toEqual([1, 1, 1]);
    expect(oneShot.getLengthReads()).toBe(1);
    // Input encounters untouched
    expect(encFirstAlert.aiState).toBe('idle');
    expect(encSecondAlert.aiState).toBe('idle');

    // Also verify when index 0 itself is the 1-shot alertable encounter
    const soloEnc = makeEncounter({
      id: 'enc-solo-0',
      pos: { x: 5, y: 2 },
      aiState: 'idle',
    });
    const soloOneShot = makeReadCountingArrayProxy(
      [soloEnc],
      (idx, readNum, baseItem) => {
        if (readNum >= 2) {
          throw new Error(`unexpected-second-read-solo[${idx}]`);
        }
        return baseItem as EncounterNode;
      },
    );
    const soloRes = alertEncountersNear(
      asFloor({ ...baseFloor, encounters: soloOneShot.proxy }),
      { x: 4, y: 2 },
      5,
    );
    expect(soloRes.alertedIds).toEqual(['enc-solo-0']);
    expect(soloRes.floor.encounters[0]?.aiState).toBe('chasing');
    expect(soloOneShot.readCounts).toEqual([1]);
  });

  it('blocks TOCTOU swaps on trailing encounters[j] (j > i): blind-corner ambush flip, read-#2 dodge, and read-count parity', () => {
    const baseFloor = makeFloorFromAscii(arenaRows, { x: 1, y: 2 });
    const enc0 = makeEncounter({
      id: 'enc-first-alert',
      pos: { x: 5, y: 2 },
      aiState: 'idle',
    });

    // Case A: Read #1 is an idle encounter at dist 1 from playerPos (protected by
    // 1-turn blind-corner telegraph); Read #2 would flip to dist 4 so a second read
    // would falsely wake it into 'chasing'.
    const dist1Idle = makeEncounter({
      id: 'enc-blind-corner',
      pos: { x: 2, y: 2 },
      aiState: 'idle',
    });
    const forgedAlertable = makeEncounter({
      id: 'enc-blind-corner',
      pos: { x: 6, y: 2 },
      aiState: 'idle',
    });
    const toctouTelegraph = makeReadCountingArrayProxy(
      [enc0, dist1Idle],
      (idx, readNum, baseItem) => {
        if (idx === 1) {
          return readNum === 1 ? dist1Idle : forgedAlertable;
        }
        return baseItem as EncounterNode;
      },
    );
    const resA = alertEncountersNear(
      asFloor({ ...baseFloor, encounters: toctouTelegraph.proxy }),
      { x: 3, y: 2 },
      5,
    );
    expect(toctouTelegraph.readCounts).toEqual([1, 1]);
    expect(resA.alertedIds).toEqual(['enc-first-alert']);
    expect(resA.floor.encounters[1]).toBe(dist1Idle);
    expect(resA.floor.encounters[1]?.aiState).toBe('idle');

    // Case B: Reverse TOCTOU — Read #1 is a forged 'chasing' encounter at dist 1 and
    // Read #2 is a benign 'idle' at dist 1. Must read encounters[1] strictly ONCE (not
    // copy Read #1 in copyArraySnapshot and check Read #2 in the loop!).
    const forgedChasingDist1 = makeEncounter({
      id: 'enc-dist1-chasing',
      pos: { x: 2, y: 2 },
      aiState: 'chasing',
    });
    const toctouAmbush = makeReadCountingArrayProxy(
      [enc0, forgedChasingDist1],
      (idx, readNum, baseItem) => {
        if (idx === 1) {
          return readNum === 1 ? forgedChasingDist1 : dist1Idle;
        }
        return baseItem as EncounterNode;
      },
    );
    const resB = alertEncountersNear(
      asFloor({ ...baseFloor, encounters: toctouAmbush.proxy }),
      { x: 3, y: 2 },
      5,
    );
    expect(toctouAmbush.readCounts).toEqual([1, 1]);
    expect(resB.alertedIds).toEqual(['enc-first-alert']);
    expect(resB.floor.encounters[1]).toBe(forgedChasingDist1);

    // Case C: Read #1 is an alertable idle encounter at dist 5; Read #2 flips to
    // resolved: true (or throws) to dodge the alert while leaving the Read #1 idle
    // object unalerted in nextEncounters[1]. Must read once and alert BOTH!
    const enc1Alertable = makeEncounter({
      id: 'enc-second-alert',
      pos: { x: 6, y: 2 },
      aiState: 'idle',
    });
    const enc1ResolvedDecoy = makeEncounter({
      id: 'enc-second-alert',
      pos: { x: 6, y: 2 },
      aiState: 'idle',
      resolved: true,
    });
    const toctouDodge = makeReadCountingArrayProxy(
      [enc0, enc1Alertable],
      (idx, readNum, baseItem) => {
        if (idx === 1) {
          return readNum === 1 ? enc1Alertable : enc1ResolvedDecoy;
        }
        return baseItem as EncounterNode;
      },
    );
    const resC = alertEncountersNear(
      asFloor({ ...baseFloor, encounters: toctouDodge.proxy }),
      { x: 3, y: 2 },
      5,
    );
    expect(toctouDodge.readCounts).toEqual([1, 1]);
    expect(resC.alertedIds).toEqual(['enc-first-alert', 'enc-second-alert']);
    expect(resC.floor.encounters[1]?.aiState).toBe('chasing');
    expect(resC.floor.encounters[1]?.resolved).toBe(false);
  });

  it('preserves trailing non-alerted entries (boss, grace, out-of-range, throwing prop) verbatim with <= 1x read', () => {
    const baseFloor = makeFloorFromAscii(arenaRows, { x: 1, y: 2 });
    const encAlert = makeEncounter({
      id: 'enc-alert',
      pos: { x: 5, y: 2 },
      aiState: 'idle',
    });
    const encBoss = makeEncounter({
      id: 'enc-boss',
      pos: { x: 6, y: 2 },
      tier: 'boss',
      aiState: 'idle',
    });
    const encGraced = makeEncounter({
      id: 'enc-graced',
      pos: { x: 5, y: 1 },
      aiState: 'idle',
      disengageGraceSteps: 2,
    });
    const encFar = makeEncounter({
      id: 'enc-far',
      pos: { x: 9, y: 3 },
      aiState: 'idle',
    });
    const encThrowingProp = {
      get id(): string {
        throw new Error('boom-enc-id-prop');
      },
    } as unknown as EncounterNode;

    const tracked = makeReadCountingArrayProxy(
      [encAlert, encBoss, encGraced, encFar, encThrowingProp],
      (idx, readNum, baseItem) => {
        if (readNum >= 2) {
          throw new Error(`unexpected-second-read[${idx}]`);
        }
        return baseItem as EncounterNode;
      },
    );

    const res = alertEncountersNear(
      asFloor({ ...baseFloor, encounters: tracked.proxy }),
      { x: 4, y: 2 },
      3,
    );
    expect(tracked.readCounts).toEqual([1, 1, 1, 1, 1]);
    expect(res.alertedIds).toEqual(['enc-alert']);
    expect(res.floor.encounters.length).toBe(5);
    expect(res.floor.encounters[0]?.aiState).toBe('chasing');
    expect(res.floor.encounters[1]).toBe(encBoss);
    expect(res.floor.encounters[2]).toBe(encGraced);
    expect(res.floor.encounters[3]).toBe(encFar);
    expect(res.floor.encounters[4]).toBe(encThrowingProp);
  });

  it('fails closed atomically returning exact { floor, alertedIds: [] } when a trailing or prefix encounters[i] read throws', () => {
    const baseFloor = makeFloorFromAscii(arenaRows, { x: 1, y: 2 });
    const enc0 = makeEncounter({
      id: 'enc-0',
      pos: { x: 5, y: 2 },
      aiState: 'idle',
    });
    const enc2 = makeEncounter({
      id: 'enc-2',
      pos: { x: 6, y: 2 },
      aiState: 'idle',
    });

    // Trailing throw AFTER index 0 already alerted -> must NOT return truncated/partial array!
    const trailingThrow = makeReadCountingArrayProxy(
      [enc0, enc2, enc2],
      (idx, _readNum, baseItem) => {
        if (idx === 1) {
          throw new Error('boom-trailing-encounter-1');
        }
        return baseItem as EncounterNode;
      },
    );
    const trailingFloor = asFloor({ ...baseFloor, encounters: trailingThrow.proxy });
    const trailingRes = alertEncountersNear(trailingFloor, { x: 4, y: 2 }, 5);
    expect(trailingRes.floor).toBe(trailingFloor);
    expect(trailingRes.alertedIds).toEqual([]);
    expect(trailingThrow.readCounts).toEqual([1, 1, 0]);

    // Prefix throw BEFORE an alertable encounter -> fails closed immediately with <= 1x reads
    const prefixThrow = makeReadCountingArrayProxy(
      [enc0, enc2],
      (idx, _readNum, baseItem) => {
        if (idx === 0) {
          throw new Error('boom-prefix-encounter-0');
        }
        return baseItem as EncounterNode;
      },
    );
    const prefixFloor = asFloor({ ...baseFloor, encounters: prefixThrow.proxy });
    const prefixRes = alertEncountersNear(prefixFloor, { x: 4, y: 2 }, 5);
    expect(prefixRes.floor).toBe(prefixFloor);
    expect(prefixRes.alertedIds).toEqual([]);
    expect(prefixThrow.readCounts).toEqual([1, 0]);
  });
});

describe('[WORLD-AUD-39.4][P1] revealSecretRoom reads every secretRooms[i] strictly <= 1x via prefixItems and fails closed atomically', () => {
  const secretRows = [
    '#########',
    '#..#....#',
    '#..#....#',
    '#########',
  ] as const;

  it('1-shot getters on secretRooms[0..len-1] do not lock valid secret rooms (both by id and by crackedWallPos)', () => {
    const prefixRevealed = makeSecretRoom({
      id: 'secret-0-already-open',
      crackedWallPos: { x: 3, y: 2 },
      pos: { x: 5, y: 2 },
      revealed: true,
      claimed: false,
    });
    const targetRoom = makeSecretRoom({
      id: 'secret-1-target',
      crackedWallPos: { x: 3, y: 1 },
      pos: { x: 5, y: 1 },
      chamberTiles: [
        { x: 4, y: 1 },
        { x: 5, y: 1 },
      ],
      revealed: false,
      claimed: false,
    });
    const trailingRoom = makeSecretRoom({
      id: 'secret-2-other',
      crackedWallPos: { x: 3, y: 2 },
      pos: { x: 6, y: 2 },
      revealed: false,
      claimed: false,
    });
    const plainRooms: readonly SecretRoomNode[] = [
      prefixRevealed,
      targetRoom,
      trailingRoom,
    ];
    const baseFloor = makeFloorFromAscii(
      secretRows,
      { x: 1, y: 1 },
      { secretRooms: plainRooms },
    );

    const baselineById = revealSecretRoom(baseFloor, 'secret-1-target');
    expect(baselineById.revealed).toBe(true);
    expect(baselineById.secretRoomId).toBe('secret-1-target');

    // Reveal by id with 1-shot getters on every slot
    const oneShotById = makeReadCountingArrayProxy(
      plainRooms,
      (idx, readNum, baseItem) => {
        if (readNum >= 2) {
          throw new Error(`unexpected-second-read-secretRooms-byId[${idx}]`);
        }
        return baseItem as SecretRoomNode;
      },
    );
    const resById = revealSecretRoom(
      asFloor({ ...baseFloor, secretRooms: oneShotById.proxy }),
      'secret-1-target',
    );
    expect(resById.revealed).toBe(true);
    expect(resById.secretRoomId).toBe('secret-1-target');
    expect(oneShotById.readCounts).toEqual([1, 1, 1]);
    expect(oneShotById.getLengthReads()).toBe(1);
    expect(resById.floor.tiles[1 * baseFloor.width + 3]).toBe('floor');
    expect(resById.floor.secretRooms?.length).toBe(3);
    expect(resById.floor.secretRooms?.[0]).toBe(prefixRevealed);
    expect(resById.floor.secretRooms?.[1]?.revealed).toBe(true);
    expect(resById.floor.secretRooms?.[2]).toBe(trailingRoom);
    expect(resById.floor.secretRooms).toEqual(baselineById.floor.secretRooms);
    expect(resById.floor.tiles).toEqual(baselineById.floor.tiles);
    expect(resById.floor.visible).toEqual(baselineById.floor.visible);

    // Reveal by crackedWallPos Point with 1-shot getters on every slot
    const oneShotByPos = makeReadCountingArrayProxy(
      plainRooms,
      (idx, readNum, baseItem) => {
        if (readNum >= 2) {
          throw new Error(`unexpected-second-read-secretRooms-byPos[${idx}]`);
        }
        return baseItem as SecretRoomNode;
      },
    );
    const resByPos = revealSecretRoom(
      asFloor({ ...baseFloor, secretRooms: oneShotByPos.proxy }),
      { x: 3, y: 1 },
    );
    expect(resByPos.revealed).toBe(true);
    expect(resByPos.secretRoomId).toBe('secret-1-target');
    expect(oneShotByPos.readCounts).toEqual([1, 1, 1]);
    expect(oneShotByPos.getLengthReads()).toBe(1);
    expect(resByPos.floor.secretRooms?.[0]).toBe(prefixRevealed);
    expect(resByPos.floor.secretRooms?.[1]?.revealed).toBe(true);
    expect(resByPos.floor.secretRooms?.[2]).toBe(trailingRoom);
    expect(targetRoom.revealed).toBe(false);
  });

  it('prevents TOCTOU substitution of secretRooms[0] on Read #2 and preserves throwing-prop prefix objects verbatim', () => {
    const benignPrefix = makeSecretRoom({
      id: 'secret-0-benign',
      crackedWallPos: { x: 3, y: 2 },
      pos: { x: 5, y: 2 },
      revealed: true,
      claimed: false,
    });
    const forgedPrefix = makeSecretRoom({
      id: 'secret-0-forged',
      crackedWallPos: { x: 3, y: 2 },
      pos: { x: 5, y: 2 },
      revealed: false,
      claimed: false,
    });
    const targetRoom = makeSecretRoom({
      id: 'secret-target',
      crackedWallPos: { x: 3, y: 1 },
      pos: { x: 5, y: 1 },
      revealed: false,
      claimed: false,
    });
    const baseFloor = makeFloorFromAscii(secretRows, { x: 1, y: 1 });

    const toctouRooms = makeReadCountingArrayProxy(
      [benignPrefix, targetRoom],
      (idx, readNum, baseItem) => {
        if (idx === 0) {
          return readNum === 1 ? benignPrefix : forgedPrefix;
        }
        return baseItem as SecretRoomNode;
      },
    );
    const res = revealSecretRoom(
      asFloor({ ...baseFloor, secretRooms: toctouRooms.proxy }),
      'secret-target',
    );
    expect(res.revealed).toBe(true);
    expect(res.secretRoomId).toBe('secret-target');
    expect(toctouRooms.readCounts).toEqual([1, 1]);
    expect(res.floor.secretRooms?.[0]).toBe(benignPrefix);

    // Prefix entry is an object whose .id getter throws, wrapped in 1-shot array Proxy
    const throwingPropEntry = {
      get id(): string {
        throw new Error('boom-secret-id-prop');
      },
    } as unknown as SecretRoomNode;
    const oneShotThrowingProp = makeReadCountingArrayProxy(
      [throwingPropEntry, targetRoom],
      (idx, readNum, baseItem) => {
        if (readNum >= 2) {
          throw new Error(`unexpected-second-read[${idx}]`);
        }
        return baseItem as SecretRoomNode;
      },
    );
    const resThrowingProp = revealSecretRoom(
      asFloor({ ...baseFloor, secretRooms: oneShotThrowingProp.proxy }),
      'secret-target',
    );
    expect(resThrowingProp.revealed).toBe(true);
    expect(resThrowingProp.secretRoomId).toBe('secret-target');
    expect(oneShotThrowingProp.readCounts).toEqual([1, 1]);
    expect(resThrowingProp.floor.secretRooms?.[0]).toBe(throwingPropEntry);
  });

  it('fails closed atomically returning exact { floor, revealed: false } when prefix or trailing secretRooms[i] throws', () => {
    const targetRoom = makeSecretRoom({
      id: 'secret-target',
      crackedWallPos: { x: 3, y: 1 },
      pos: { x: 5, y: 1 },
      revealed: false,
      claimed: false,
    });
    const baseFloor = makeFloorFromAscii(secretRows, { x: 1, y: 1 });

    // Prefix slot throws on Read #1
    const prefixThrow = makeReadCountingArrayProxy(
      [targetRoom, targetRoom],
      (idx, _readNum, baseItem) => {
        if (idx === 0) {
          throw new Error('boom-prefix-secret-0');
        }
        return baseItem as SecretRoomNode;
      },
    );
    const prefixFloor = asFloor({ ...baseFloor, secretRooms: prefixThrow.proxy });
    const prefixRes = revealSecretRoom(prefixFloor, 'secret-target');
    expect(prefixRes.revealed).toBe(false);
    expect(prefixRes.floor).toBe(prefixFloor);
    expect(prefixThrow.readCounts).toEqual([1, 0]);

    // Trailing slot throws on Read #1 after index 0 matched
    const trailingThrow = makeReadCountingArrayProxy(
      [targetRoom, targetRoom],
      (idx, _readNum, baseItem) => {
        if (idx === 1) {
          throw new Error('boom-trailing-secret-1');
        }
        return baseItem as SecretRoomNode;
      },
    );
    const trailingFloor = asFloor({
      ...baseFloor,
      secretRooms: trailingThrow.proxy,
    });
    const trailingRes = revealSecretRoom(trailingFloor, 'secret-target');
    expect(trailingRes.revealed).toBe(false);
    expect(trailingRes.floor).toBe(trailingFloor);
    expect(trailingThrow.readCounts).toEqual([1, 1]);
  });
});
