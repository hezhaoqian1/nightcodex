import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  type HubRunLoadoutOptions,
} from '../src/save/progression';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { updateFloorVisibility, validateDungeonFloor } from '../src/sim/dungeon';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type DungeonFloor,
  type Point,
  type RelicInstance,
  type Room,
  type RunState,
  type SecretRoomKind,
  type SecretRoomNode,
  type SimEvent,
  type TileKind,
} from '../src/sim/index';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function writeRehashedTamperedRunSave(
  storage: StorageLike & { readonly map: Map<string, string> },
  tamperedState: unknown,
): void {
  const payload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: 1733000000000,
    stateHash: stateHash(tamperedState as RunState),
    state: tamperedState,
  };
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
}

function assertRejectedBySaveAndLoad(tamperedState: unknown, label: string): void {
  const saveStorage = createMemoryStorage();
  const writeRes = saveRunState(tamperedState as RunState, saveStorage, () => 1733000000000);
  expect(writeRes, `${label}: saveRunState should reject`).toEqual({
    ok: false,
    reason: 'invalid_run_fields',
  });

  const loadStorage = createMemoryStorage();
  writeRehashedTamperedRunSave(loadStorage, tamperedState);
  const loadRes = loadRunSave(loadStorage);
  expect(loadRes, `${label}: loadRunSave should reject`).toEqual({
    status: 'corrupted',
    reason: 'invalid_run_fields',
  });
}

/**
 * Valid 10x9 2-room floor (spawn + stairs) plus an isolated 2x3 secret
 * chamber behind crackedWallPos (4, 2) with reward anchor pos (6, 2):
 *
 *   0123456789
 * 0 ##########
 * 1 #...#..###  spawn (1..3, 1..3), wall (4, 1..3), secret chamber (5..6, 1..3)
 * 2 #...#..###  crackedWall at (4, 2), secret reward pos at (6, 2)
 * 3 #...#..###
 * 4 ##,#######  corridor at (2, 4)
 * 5 #...######  stairs room (1..3, 5..7)
 * 6 #...######
 * 7 #..>######  stairs_down at (3, 7)
 * 8 ##########
 */
function buildStandardSecretFloor(options?: {
  readonly kind?: SecretRoomKind;
  readonly secretRoomId?: string;
  readonly playerPos?: Point;
  readonly floorIndex?: number;
  readonly visionRadius?: number;
  readonly revealed?: boolean;
  readonly claimed?: boolean;
  readonly extraSecretRooms?: readonly SecretRoomNode[];
}): DungeonFloor {
  const revealed = options?.revealed === true;
  const rows = [
    '##########',
    '#...#..###',
    revealed ? '#......###' : '#...#..###',
    '#...#..###',
    '##,#######',
    '#...######',
    '#...######',
    '#..>######',
    '##########',
  ];
  const height = rows.length;
  const width = rows[0]!.length;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = rows[y]!;
    for (let x = 0; x < width; x += 1) {
      const ch = row[x];
      if (ch === '#') tiles.push('wall');
      else if (ch === ',') tiles.push('corridor');
      else if (ch === '>') tiles.push('stairs_down');
      else tiles.push('floor');
    }
  }
  const rooms: readonly Room[] = [
    { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
    { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
  ];
  const chamberTiles: readonly Point[] = [
    { x: 5, y: 1 },
    { x: 6, y: 1 },
    { x: 5, y: 2 },
    { x: 6, y: 2 },
    { x: 5, y: 3 },
    { x: 6, y: 3 },
  ];
  const mainSecret: SecretRoomNode = {
    id: options?.secretRoomId ?? 'secret_f1_01',
    crackedWallPos: { x: 4, y: 2 },
    pos: { x: 6, y: 2 },
    chamberTiles,
    kind: options?.kind ?? 'relic_cache',
    revealed,
    claimed: options?.claimed === true,
  };
  const total = width * height;
  const baseFloor: DungeonFloor = {
    width,
    height,
    floorIndex: options?.floorIndex ?? 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms,
    playerPos: options?.playerPos ?? { x: 3, y: 2 },
    stairsPos: { x: 3, y: 7 },
    encounters: [],
    shrines: [],
    secretRooms:
      options?.extraSecretRooms !== undefined
        ? [mainSecret, ...options.extraSecretRooms]
        : [mainSecret],
    visionRadius: options?.visionRadius ?? 7,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  };
  return updateFloorVisibility(baseFloor);
}

function buildSecretRunState(options?: {
  readonly seed?: number;
  readonly kind?: SecretRoomKind;
  readonly secretRoomId?: string;
  readonly playerPos?: Point;
  readonly secretRoomMode?: boolean;
  readonly floorHostility?: number;
  readonly relics?: readonly RelicInstance[];
  readonly content?: ContentPack;
  readonly revealed?: boolean;
  readonly claimed?: boolean;
  readonly damageParty?: boolean;
  readonly faintSecondMember?: boolean;
}): RunState {
  const useContent = options?.content;
  const base = createRun(options?.seed ?? 20261201, {
    starterParty:
      useContent !== undefined
        ? [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }]
        : [{ speciesId: 'starter_echo' }, { speciesId: 'starter_corrode' }],
    ...(useContent !== undefined ? { content: useContent } : {}),
    ...(options?.secretRoomMode !== undefined ? { secretRoomMode: options.secretRoomMode } : { secretRoomMode: true }),
  });

  const dungeon = buildStandardSecretFloor({
    kind: options?.kind ?? 'relic_cache',
    secretRoomId: options?.secretRoomId ?? 'secret_f1_01',
    playerPos: options?.playerPos ?? { x: 3, y: 2 },
    revealed: options?.revealed,
    claimed: options?.claimed,
    visionRadius: base.dungeon.visionRadius,
  });

  const members = base.party.members.map((m, idx) => {
    if (options?.faintSecondMember === true && idx === 1) {
      return { ...m, hp: 0, charge: 0 };
    }
    if (options?.damageParty === true) {
      return { ...m, hp: Math.max(1, Math.floor(m.maxHp / 2)), charge: 0 };
    }
    return m;
  });

  return {
    ...base,
    floorHostility: options?.floorHostility ?? base.floorHostility,
    dungeon,
    party: { ...base.party, members },
    relics: options?.relics ?? base.relics,
  };
}

function buildTwoSecretFloor(): DungeonFloor {
  const rows = [
    '#########',
    '#...#..##',
    '#...#..##',
    '#...#..##',
    '##,######',
    '#...#..##',
    '#...#..##',
    '#..>#..##',
    '#########',
  ];
  const height = rows.length;
  const width = rows[0]!.length;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const ch = rows[y]![x];
      if (ch === '#') tiles.push('wall');
      else if (ch === ',') tiles.push('corridor');
      else if (ch === '>') tiles.push('stairs_down');
      else tiles.push('floor');
    }
  }
  const rooms: readonly Room[] = [
    { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
    { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
  ];
  const srTop: SecretRoomNode = {
    id: 'sr_top',
    crackedWallPos: { x: 4, y: 2 },
    pos: { x: 6, y: 2 },
    chamberTiles: [
      { x: 5, y: 1 },
      { x: 6, y: 1 },
      { x: 5, y: 2 },
      { x: 6, y: 2 },
      { x: 5, y: 3 },
      { x: 6, y: 3 },
    ],
    kind: 'relic_cache',
    revealed: false,
    claimed: false,
  };
  const srBottom: SecretRoomNode = {
    id: 'sr_bottom',
    crackedWallPos: { x: 4, y: 6 },
    pos: { x: 6, y: 6 },
    chamberTiles: [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
      { x: 5, y: 6 },
      { x: 6, y: 6 },
      { x: 5, y: 7 },
      { x: 6, y: 7 },
    ],
    kind: 'lore_vault',
    revealed: false,
    claimed: false,
  };
  const total = width * height;
  return updateFloorVisibility({
    width,
    height,
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms,
    playerPos: { x: 3, y: 2 },
    stairsPos: { x: 3, y: 7 },
    encounters: [],
    shrines: [],
    secretRooms: [srTop, srBottom],
    visionRadius: 7,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  });
}

describe('secretRoomMode runtime surface, zero default/false drift & hygiene', () => {
  it('keeps Object.keys(simApi) strictly [createRun, stateHash, step], zero Chinese/forbidden terms in touched files, and zero default/false drift', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    // Zero default/false drift across multiple seeds, descend, and restart
    for (const seed of [10001, 20261201, 77777]) {
      const baseOmitted = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
      });
      const baseFalse = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        secretRoomMode: false,
      });

      expect('secretRoomMode' in baseOmitted).toBe(false);
      expect('secretRoomMode' in baseFalse).toBe(false);
      expect(baseOmitted.dungeon.secretRooms).toBeUndefined();
      expect(baseFalse.dungeon.secretRooms).toBeUndefined();
      expect(baseFalse.rngState).toEqual(baseOmitted.rngState);
      expect(stateHash(baseFalse)).toBe(stateHash(baseOmitted));

      const restartedOmitted = step(baseOmitted, { type: 'restart', seed: seed + 1 }, CONTENT_PACK);
      const restartedFalse = step(baseFalse, { type: 'restart', seed: seed + 1 }, CONTENT_PACK);
      expect('secretRoomMode' in restartedOmitted).toBe(false);
      expect('secretRoomMode' in restartedFalse).toBe(false);
      expect(stateHash(restartedFalse)).toBe(stateHash(restartedOmitted));
    }

    // Hub loadout forwarding: omitted by default/false, forwarded when true
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    const defaultLoadout = buildHubRunLoadout(meta, CONTENT_PACK);
    expect('secretRoomMode' in defaultLoadout).toBe(false);
    const falseOpts: HubRunLoadoutOptions = { secretRoomMode: false };
    const falseLoadout = buildHubRunLoadout(meta, CONTENT_PACK, falseOpts);
    expect('secretRoomMode' in falseLoadout).toBe(false);
    const trueLoadout = buildHubRunLoadout(meta, CONTENT_PACK, { secretRoomMode: true });
    expect(trueLoadout.secretRoomMode).toBe(true);

    // Pure src/sim/** hygiene & zero forbidden originality terms across all touched files
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const touchedSimFiles = ['src/sim/types.ts', 'src/sim/index.ts'];
    for (const rel of touchedSimFiles) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(/[\u4e00-\u9fff]/.test(src), `Chinese prose found in ${rel}`).toBe(false);
      expect(/\bMath\.random\b|\bDate\.now\b|\blocaleCompare\b/.test(src), `Forbidden call in ${rel}`).toBe(false);
      expect(findForbiddenTerm(src), `Forbidden term found in ${rel}`).toBeNull();
    }
    const touchedOtherFiles = [
      'src/save/storage.ts',
      'src/save/progression.ts',
      'tests/secret-room-core-and-save.test.ts',
    ];
    for (const rel of touchedOtherFiles) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term found in ${rel}`).toBeNull();
    }
  });

  it('preserves secretRoomMode: true across createRun, descend, and restart, and strips synthetic false on descend', () => {
    const started = createRun(424242, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
    });
    expect(started.secretRoomMode).toBe(true);

    // Fresh secretRoomMode: true run (even before generator populates secretRooms) saves & loads cleanly
    const storage = createMemoryStorage();
    expect(saveRunState(started, storage, () => 1733000000000)).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(started));
      expect(loaded.data.state.secretRoomMode).toBe(true);
    }

    // Descend preserves secretRoomMode: true
    const onStairs: RunState = deepFreeze({
      ...started,
      dungeon: {
        ...started.dungeon,
        playerPos: { ...started.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: started.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    const descended = step(onStairs, { type: 'descend' }, CONTENT_PACK);
    expect(descended.floor).toBe(2);
    expect(descended.secretRoomMode).toBe(true);

    // Restart preserves secretRoomMode: true
    const restarted = step(descended, { type: 'restart', seed: 99999 }, CONTENT_PACK);
    expect(restarted.floor).toBe(1);
    expect(restarted.secretRoomMode).toBe(true);

    // Synthetic secretRoomMode: false is stripped on descend
    const syntheticFalse: RunState = {
      ...onStairs,
      secretRoomMode: false,
    };
    const descendedFalse = step(syntheticFalse, { type: 'descend' }, CONTENT_PACK);
    expect('secretRoomMode' in descendedFalse).toBe(false);
  });
});

describe('secretRoomMode bump-to-reveal, step/interact-to-claim, rewards & replay determinism', () => {
  it('runs full bump-to-reveal -> step into chamber -> claim relic_cache -> no double-claim with validateDungeonFloor passing at every step and deterministic replay', () => {
    const initial = deepFreeze(
      buildSecretRunState({
        seed: 20261201,
        kind: 'relic_cache',
        content: CONTENT_PACK,
      }),
    );
    expect(validateDungeonFloor(initial.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

    // Bumping a solid normal wall at (3, 0) via 'up' from (3, 1) or normal wall (4, 1) does NOT reveal
    const sUp = step(initial, { type: 'move', dir: 'up' }, CONTENT_PACK);
    expect(sUp.dungeon.playerPos).toEqual({ x: 3, y: 1 });
    const sBumpSolid = step(deepFreeze(sUp), { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(sBumpSolid.lastEvents).toEqual([
      { type: 'move_blocked', dir: 'right', pos: { x: 3, y: 1 } },
    ]);
    expect(sBumpSolid.dungeon.secretRooms?.[0]?.revealed).toBe(false);
    expect(validateDungeonFloor(sBumpSolid.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

    // Return to (3, 2) and bump crackedWallPos (4, 2) via 'right'
    const backAtWall = step(deepFreeze(sBumpSolid), { type: 'move', dir: 'down' }, CONTENT_PACK);
    expect(backAtWall.dungeon.playerPos).toEqual({ x: 3, y: 2 });
    const rngBeforeReveal = backAtWall.rngState;

    const revealedState = step(deepFreeze(backAtWall), { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(revealedState.dungeon.playerPos).toEqual({ x: 3, y: 2 });
    expect(revealedState.rngState).toEqual(rngBeforeReveal);
    expect(revealedState.stats.stepsTaken).toBe(backAtWall.stats.stepsTaken + 1);
    expect(revealedState.dungeon.tiles[2 * revealedState.dungeon.width + 4]).toBe('floor');
    expect(revealedState.dungeon.secretRooms?.[0]?.revealed).toBe(true);
    expect(revealedState.dungeon.secretRooms?.[0]?.claimed).toBe(false);
    expect(revealedState.dungeon.visible[2 * revealedState.dungeon.width + 6]).toBe(true);
    expect(revealedState.lastEvents).toEqual([
      {
        type: 'secret_room_revealed',
        secretRoomId: 'secret_f1_01',
        kind: 'relic_cache',
        crackedWallPos: { x: 4, y: 2 },
        pos: { x: 6, y: 2 },
      },
    ]);
    expect(
      validateDungeonFloor(revealedState.dungeon, { allowPlayerOutsideSpawn: true }).ok,
    ).toBe(true);

    // Step through opened wall (4, 2) -> interior (5, 2) -> reward anchor (6, 2)
    const onDoor = step(deepFreeze(revealedState), { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(onDoor.dungeon.playerPos).toEqual({ x: 4, y: 2 });
    expect(validateDungeonFloor(onDoor.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

    const inChamber = step(deepFreeze(onDoor), { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(inChamber.dungeon.playerPos).toEqual({ x: 5, y: 2 });
    expect(inChamber.relics.length).toBe(0);
    expect(validateDungeonFloor(inChamber.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

    const claimed = step(deepFreeze(inChamber), { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimed.dungeon.playerPos).toEqual({ x: 6, y: 2 });
    expect(claimed.dungeon.secretRooms?.[0]?.revealed).toBe(true);
    expect(claimed.dungeon.secretRooms?.[0]?.claimed).toBe(true);
    expect(claimed.relics.length).toBe(1);
    const grantedRelicId = claimed.relics[0]!.id;
    const grantedRelicDef = CONTENT_PACK.relics.find((r) => r.id === grantedRelicId);
    expect(grantedRelicDef).toBeDefined();
    expect(grantedRelicDef?.rarity).toBe('rare');
    expect(claimed.rngState).toEqual(rngBeforeReveal);
    expect(claimed.lastEvents).toEqual([
      {
        type: 'moved',
        dir: 'right',
        from: { x: 5, y: 2 },
        to: { x: 6, y: 2 },
        floor: 1,
      },
      {
        type: 'secret_room_claimed',
        secretRoomId: 'secret_f1_01',
        kind: 'relic_cache',
        pos: { x: 6, y: 2 },
        relicId: grantedRelicId,
      },
    ]);
    expect(validateDungeonFloor(claimed.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

    // Stepping off and re-stepping onto claimed tile does NOT double-claim
    const steppedOff = step(deepFreeze(claimed), { type: 'move', dir: 'left' }, CONTENT_PACK);
    const reStepped = step(deepFreeze(steppedOff), { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(reStepped.relics.length).toBe(1);
    expect(reStepped.lastEvents.some((e) => e.type === 'secret_room_claimed')).toBe(false);
    expect(validateDungeonFloor(reStepped.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

    // Interacting on already-claimed tile does NOT double-claim
    const interacted = step(deepFreeze(reStepped), { type: 'interact' }, CONTENT_PACK);
    expect(interacted.relics.length).toBe(1);
    expect(interacted.lastEvents).toEqual([
      { type: 'interacted', floor: 1, pos: { x: 6, y: 2 } },
    ]);

    // Deterministic replay from identical initial state yields bit-identical stateHash
    const replayActions = [
      { type: 'move', dir: 'up' },
      { type: 'move', dir: 'right' },
      { type: 'move', dir: 'down' },
      { type: 'move', dir: 'right' },
      { type: 'move', dir: 'right' },
      { type: 'move', dir: 'right' },
      { type: 'move', dir: 'right' },
      { type: 'move', dir: 'left' },
      { type: 'move', dir: 'right' },
    ] as const;
    let replayState: RunState = initial;
    for (const action of replayActions) {
      replayState = step(replayState, action, CONTENT_PACK);
    }
    expect(stateHash(replayState)).toBe(stateHash(reStepped));

    // ContentPack relic array-order invariance
    const reversedContent: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics].reverse(),
    };
    let revState: RunState = initial;
    for (const action of replayActions) {
      revState = step(revState, action, reversedContent);
    }
    expect(stateHash(revState)).toBe(stateHash(reStepped));
  });

  it('grants shrine_alcove party heal, fainted revival, charge gain, and hostility relief cleanly', () => {
    const initial = deepFreeze(
      buildSecretRunState({
        seed: 20261202,
        kind: 'shrine_alcove',
        content: CONTENT_PACK,
        floorHostility: 22,
        damageParty: true,
        faintSecondMember: true,
        revealed: true,
        playerPos: { x: 5, y: 2 },
      }),
    );

    const beforeFront = initial.party.members[0]!;
    const beforeBack = initial.party.members[1]!;
    expect(beforeFront.hp).toBeLessThan(beforeFront.maxHp);
    expect(beforeBack.hp).toBe(0);

    const claimed = step(initial, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const afterFront = claimed.party.members[0]!;
    const afterBack = claimed.party.members[1]!;

    expect(afterFront.hp).toBeGreaterThan(beforeFront.hp);
    expect(afterFront.charge).toBe(Math.min(beforeFront.maxCharge, beforeFront.charge + 1));
    expect(afterBack.hp).toBeGreaterThan(0);
    expect(claimed.floorHostility).toBe(7);

    const healEvents = claimed.lastEvents.filter((e) => e.type === 'heal_resolved');
    expect(healEvents.length).toBe(2);
    const expectedTotalHeal =
      (afterFront.hp - beforeFront.hp) + (afterBack.hp - beforeBack.hp);
    expect(claimed.lastEvents).toContainEqual({
      type: 'secret_room_claimed',
      secretRoomId: 'secret_f1_01',
      kind: 'shrine_alcove',
      pos: { x: 6, y: 2 },
      healAmount: expectedTotalHeal,
      hostilityDelta: -15,
    });
    expect(validateDungeonFloor(claimed.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

    // Zero hostility produces +0 (never -0)
    const zeroHostility = deepFreeze(
      buildSecretRunState({
        seed: 20261202,
        kind: 'shrine_alcove',
        content: CONTENT_PACK,
        floorHostility: 0,
        revealed: true,
        playerPos: { x: 5, y: 2 },
      }),
    );
    const claimedZero = step(zeroHostility, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const claimEv = claimedZero.lastEvents.find((e) => e.type === 'secret_room_claimed');
    expect(claimEv?.type).toBe('secret_room_claimed');
    if (claimEv?.type === 'secret_room_claimed') {
      expect(Object.is(claimEv.hostilityDelta, -0)).toBe(false);
      expect(claimEv.hostilityDelta).toBe(0);
      expect(claimEv.healAmount).toBe(0);
    }
  });

  it('grants lore_vault uncommon-preferred relic + hostility relief + charge, and falls back to heal when all relics are held', () => {
    const initial = deepFreeze(
      buildSecretRunState({
        seed: 20261203,
        kind: 'lore_vault',
        content: CONTENT_PACK,
        floorHostility: 14,
        damageParty: true,
        revealed: true,
        playerPos: { x: 5, y: 2 },
      }),
    );
    const claimed = step(initial, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimed.relics.length).toBe(1);
    const relicDef = CONTENT_PACK.relics.find((r) => r.id === claimed.relics[0]!.id);
    expect(relicDef?.rarity).toBe('uncommon');
    expect(claimed.floorHostility).toBe(4);
    expect(claimed.party.members[0]!.charge).toBe(1);
    expect(claimed.lastEvents).toContainEqual({
      type: 'secret_room_claimed',
      secretRoomId: 'secret_f1_01',
      kind: 'lore_vault',
      pos: { x: 6, y: 2 },
      relicId: claimed.relics[0]!.id,
      hostilityDelta: -10,
    });

    // Fallback when all relics are already held: relic_cache & lore_vault heal cleanly
    const allRelics: readonly RelicInstance[] = CONTENT_PACK.relics.map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));
    const fullCache = deepFreeze(
      buildSecretRunState({
        seed: 20261204,
        kind: 'relic_cache',
        content: CONTENT_PACK,
        relics: allRelics,
        damageParty: true,
        revealed: true,
        playerPos: { x: 5, y: 2 },
      }),
    );
    const claimedCacheFallback = step(fullCache, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimedCacheFallback.relics.length).toBe(allRelics.length);
    const cacheEv = claimedCacheFallback.lastEvents.find((e) => e.type === 'secret_room_claimed');
    expect(cacheEv?.type).toBe('secret_room_claimed');
    if (cacheEv?.type === 'secret_room_claimed') {
      expect(cacheEv.relicId).toBeUndefined();
      expect(cacheEv.healAmount).toBeGreaterThan(0);
      expect(cacheEv.hostilityDelta).toBeUndefined();
    }

    const fullLore = deepFreeze(
      buildSecretRunState({
        seed: 20261205,
        kind: 'lore_vault',
        content: CONTENT_PACK,
        relics: allRelics,
        floorHostility: 6,
        damageParty: true,
        revealed: true,
        playerPos: { x: 5, y: 2 },
      }),
    );
    const claimedLoreFallback = step(fullLore, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const loreEv = claimedLoreFallback.lastEvents.find((e) => e.type === 'secret_room_claimed');
    expect(loreEv?.type).toBe('secret_room_claimed');
    if (loreEv?.type === 'secret_room_claimed') {
      expect(loreEv.relicId).toBeUndefined();
      expect(loreEv.healAmount).toBeGreaterThan(0);
      expect(loreEv.hostilityDelta).toBe(-6);
    }
  });

  it('supports interact-to-reveal adjacent cracked wall, interact-to-claim while standing on pos, mode gating, and malformed secretRooms resilience', () => {
    // Interact adjacent to unrevealed cracked wall reveals it
    const initial = deepFreeze(
      buildSecretRunState({
        seed: 20261206,
        kind: 'relic_cache',
        content: CONTENT_PACK,
        playerPos: { x: 3, y: 2 },
      }),
    );
    const revealedByInteract = step(initial, { type: 'interact' }, CONTENT_PACK);
    expect(revealedByInteract.dungeon.secretRooms?.[0]?.revealed).toBe(true);
    expect(revealedByInteract.dungeon.tiles[2 * revealedByInteract.dungeon.width + 4]).toBe('floor');
    expect(revealedByInteract.lastEvents).toEqual([
      {
        type: 'secret_room_revealed',
        secretRoomId: 'secret_f1_01',
        kind: 'relic_cache',
        crackedWallPos: { x: 4, y: 2 },
        pos: { x: 6, y: 2 },
      },
    ]);

    // Interact while standing on revealed unclaimed pos claims it
    const standingOnReward = deepFreeze(
      buildSecretRunState({
        seed: 20261206,
        kind: 'relic_cache',
        content: CONTENT_PACK,
        revealed: true,
        playerPos: { x: 6, y: 2 },
      }),
    );
    const claimedByInteract = step(standingOnReward, { type: 'interact' }, CONTENT_PACK);
    expect(claimedByInteract.dungeon.secretRooms?.[0]?.claimed).toBe(true);
    expect(claimedByInteract.relics.length).toBe(1);
    expect(claimedByInteract.lastEvents.some((e) => e.type === 'secret_room_claimed')).toBe(true);

    // When secretRoomMode is disabled, bump & step do NOT reveal or claim
    const disabledUnrevealed = deepFreeze(
      buildSecretRunState({
        seed: 20261207,
        kind: 'relic_cache',
        content: CONTENT_PACK,
        secretRoomMode: false,
        playerPos: { x: 3, y: 2 },
      }),
    );
    const disabledBump = step(disabledUnrevealed, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(disabledBump.lastEvents).toEqual([
      { type: 'move_blocked', dir: 'right', pos: { x: 3, y: 2 } },
    ]);
    expect(disabledBump.dungeon.secretRooms?.[0]?.revealed).toBe(false);

    const disabledRevealed = deepFreeze(
      buildSecretRunState({
        seed: 20261207,
        kind: 'relic_cache',
        content: CONTENT_PACK,
        secretRoomMode: false,
        revealed: true,
        playerPos: { x: 5, y: 2 },
      }),
    );
    const disabledStep = step(disabledRevealed, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(disabledStep.dungeon.playerPos).toEqual({ x: 6, y: 2 });
    expect(disabledStep.dungeon.secretRooms?.[0]?.claimed).toBe(false);
    expect(disabledStep.relics.length).toBe(0);
    expect(disabledStep.lastEvents.some((e) => e.type === 'secret_room_claimed')).toBe(false);

    // Malformed secretRooms entries (null, sparse, array, invalid kind, NaN pos) never throw
    const sparse = new Array<SecretRoomNode>(3);
    sparse[1] = {
      id: 'bad_kind',
      crackedWallPos: { x: 4, y: 2 },
      pos: { x: 6, y: 2 },
      chamberTiles: [{ x: 6, y: 2 }],
      kind: 'not_a_kind' as SecretRoomKind,
      revealed: false,
      claimed: false,
    };
    const malformedState: RunState = {
      ...initial,
      dungeon: {
        ...initial.dungeon,
        secretRooms: [
          null as unknown as SecretRoomNode,
          Object.assign([], { id: 'arr_node', crackedWallPos: { x: 4, y: 2 } }) as unknown as SecretRoomNode,
          { id: 'nan_node', crackedWallPos: { x: Number.NaN, y: 2 }, pos: { x: 6, y: 2 }, kind: 'relic_cache', revealed: false, claimed: false, chamberTiles: [] } as unknown as SecretRoomNode,
          ...sparse,
        ],
      },
    };
    expect(() => step(malformedState, { type: 'move', dir: 'right' }, CONTENT_PACK)).not.toThrow();
    expect(() => step(malformedState, { type: 'interact' }, CONTENT_PACK)).not.toThrow();
    const malformedMove = step(malformedState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(malformedMove.lastEvents).toEqual([
      { type: 'move_blocked', dir: 'right', pos: { x: 3, y: 2 } },
    ]);
  });
});

describe('secretRoomMode save/load round-trips & anti-tamper validation', () => {
  it('round-trips unrevealed, revealed, mid-chamber, claimed (all 3 kinds + fallbacks), and multi-secret states identically', () => {
    const storage = createMemoryStorage();
    const roundTrip = (state: RunState, label: string): void => {
      const writeRes = saveRunState(state, storage, () => 1733000000000);
      expect(writeRes, `${label}: saveRunState`).toEqual({ ok: true });
      const loadRes = loadRunSave(storage);
      expect(loadRes.status, `${label}: loadRunSave`).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(stateHash(loadRes.data.state), `${label}: stateHash`).toBe(stateHash(state));
      }
    };

    // 1. Empty secretRooms array with secretRoomMode: true
    const emptyArrState = buildSecretRunState({ content: CONTENT_PACK });
    const emptyFloorBase = createRun(777, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
    });
    roundTrip(
      { ...emptyFloorBase, dungeon: { ...emptyFloorBase.dungeon, secretRooms: [] } },
      'empty secretRooms array',
    );

    // 2. Unrevealed secret room
    roundTrip(emptyArrState, 'unrevealed relic_cache');

    // 3. Just-revealed secret room (bump-to-reveal event in lastEvents)
    const revealed = step(emptyArrState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    roundTrip(revealed, 'just-revealed relic_cache');

    // 4. Player standing on opened doorway (crackedWallPos) & interior chamber tile
    const onDoor = step(revealed, { type: 'move', dir: 'right' }, CONTENT_PACK);
    roundTrip(onDoor, 'standing on opened crackedWallPos');
    const inChamber = step(onDoor, { type: 'move', dir: 'right' }, CONTENT_PACK);
    roundTrip(inChamber, 'standing inside revealed chamber');

    // 5. Claimed relic_cache (with relic)
    const claimedCache = step(inChamber, { type: 'move', dir: 'right' }, CONTENT_PACK);
    roundTrip(claimedCache, 'claimed relic_cache with relic');

    // 6. Claimed shrine_alcove (heal + hostility relief)
    const shrineStart = buildSecretRunState({
      seed: 20261210,
      kind: 'shrine_alcove',
      content: CONTENT_PACK,
      floorHostility: 20,
      damageParty: true,
      revealed: true,
      playerPos: { x: 5, y: 2 },
    });
    const claimedShrine = step(shrineStart, { type: 'move', dir: 'right' }, CONTENT_PACK);
    roundTrip(claimedShrine, 'claimed shrine_alcove');

    // 7. Claimed lore_vault (with relic + hostility relief)
    const loreStart = buildSecretRunState({
      seed: 20261211,
      kind: 'lore_vault',
      content: CONTENT_PACK,
      floorHostility: 12,
      revealed: true,
      playerPos: { x: 5, y: 2 },
    });
    const claimedLore = step(loreStart, { type: 'move', dir: 'right' }, CONTENT_PACK);
    roundTrip(claimedLore, 'claimed lore_vault with relic');

    // 8. Claimed relic_cache & lore_vault fallback heal (no content / all relics owned)
    const allRelics: readonly RelicInstance[] = CONTENT_PACK.relics.map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));
    const fullCacheStart = buildSecretRunState({
      seed: 20261212,
      kind: 'relic_cache',
      content: CONTENT_PACK,
      relics: allRelics,
      damageParty: true,
      revealed: true,
      playerPos: { x: 5, y: 2 },
    });
    roundTrip(
      step(fullCacheStart, { type: 'move', dir: 'right' }, CONTENT_PACK),
      'claimed relic_cache fallback heal',
    );

    // 9. Multiple secret rooms (1 revealed/claimed + 1 unrevealed)
    const multiBase = createRun(20261213, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
    });
    const multiRun: RunState = {
      ...multiBase,
      dungeon: buildTwoSecretFloor(),
    };
    roundTrip(multiRun, 'two unrevealed secret rooms');
    const multiRevealed = step(multiRun, { type: 'move', dir: 'right' }, CONTENT_PACK);
    roundTrip(multiRevealed, 'one revealed + one unrevealed secret room');
  });

  it('rejects 20+ anti-tamper mutations across secretRoomMode, SecretRoomNode, geometry, and secret room events', () => {
    const validUnrevealed = buildSecretRunState({
      seed: 20261220,
      kind: 'relic_cache',
      content: CONTENT_PACK,
    });
    const validRevealed = step(validUnrevealed, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const validOnDoor = step(validRevealed, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const validInChamber = step(validOnDoor, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const validClaimed = step(validInChamber, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const sr = validUnrevealed.dungeon.secretRooms![0]!;

    // 1. secretRoomMode: false
    const cleanBase = createRun(20261220, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    assertRejectedBySaveAndLoad(
      { ...cleanBase, secretRoomMode: false },
      'secretRoomMode: false',
    );

    // 2. secretRoomMode: 'true' (non-boolean)
    assertRejectedBySaveAndLoad(
      { ...cleanBase, secretRoomMode: 'true' },
      'secretRoomMode non-boolean',
    );

    // 3. dungeon.secretRooms present without secretRoomMode: true
    const { secretRoomMode: _omitted, ...withoutFlag } = validUnrevealed;
    assertRejectedBySaveAndLoad(withoutFlag, 'secretRooms present without secretRoomMode: true');

    // 4. dungeon.secretRooms non-array
    assertRejectedBySaveAndLoad(
      { ...validUnrevealed, dungeon: { ...validUnrevealed.dungeon, secretRooms: {} } },
      'secretRooms non-array',
    );

    // 5. Unknown extra key on SecretRoomNode
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: {
          ...validUnrevealed.dungeon,
          secretRooms: [{ ...sr, extraKey: 1 }],
        },
      },
      'unknown key on SecretRoomNode',
    );

    // 6. Missing key on SecretRoomNode
    const { chamberTiles: _dropTiles, ...missingKeySr } = sr;
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: { ...validUnrevealed.dungeon, secretRooms: [missingKeySr] },
      },
      'missing chamberTiles key',
    );

    // 7. Empty / untrimmed id on SecretRoomNode
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: { ...validUnrevealed.dungeon, secretRooms: [{ ...sr, id: ' secret_1 ' }] },
      },
      'untrimmed id',
    );

    // 8. Duplicate ids across two otherwise-valid secret rooms
    const twoBase = createRun(20261221, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
    });
    const twoFloor = buildTwoSecretFloor();
    assertRejectedBySaveAndLoad(
      {
        ...twoBase,
        dungeon: {
          ...twoFloor,
          secretRooms: [
            twoFloor.secretRooms![0]!,
            { ...twoFloor.secretRooms![1]!, id: twoFloor.secretRooms![0]!.id },
          ],
        },
      },
      'duplicate secretRoom ids',
    );

    // 9. Invalid SecretRoomKind
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: { ...validUnrevealed.dungeon, secretRooms: [{ ...sr, kind: 'gold_hoard' }] },
      },
      'invalid kind',
    );

    // 10. Non-boolean revealed / claimed
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: { ...validUnrevealed.dungeon, secretRooms: [{ ...sr, revealed: 0 }] },
      },
      'non-boolean revealed',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: { ...validUnrevealed.dungeon, secretRooms: [{ ...sr, claimed: 'false' }] },
      },
      'non-boolean claimed',
    );

    // 11. claimed: true while revealed: false
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: { ...validUnrevealed.dungeon, secretRooms: [{ ...sr, revealed: false, claimed: true }] },
      },
      'claimed while unrevealed',
    );

    // 12. OOB / outer-border crackedWallPos
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: { ...validUnrevealed.dungeon, secretRooms: [{ ...sr, crackedWallPos: { x: 0, y: 2 } }] },
      },
      'outer-border crackedWallPos',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: { ...validUnrevealed.dungeon, secretRooms: [{ ...sr, crackedWallPos: { x: 4, y: 99 } }] },
      },
      'OOB crackedWallPos',
    );

    // 13. Non-integer float coord on pos
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: { ...validUnrevealed.dungeon, secretRooms: [{ ...sr, pos: { x: 6.5, y: 2 } }] },
      },
      'non-integer pos',
    );

    // 14. Unrevealed secret room whose crackedWallPos tile was tampered to 'floor'
    const leakedTiles = [...validUnrevealed.dungeon.tiles];
    leakedTiles[2 * validUnrevealed.dungeon.width + 4] = 'floor';
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: { ...validUnrevealed.dungeon, tiles: leakedTiles },
      },
      'unrevealed crackedWallPos is floor',
    );

    // 15. Revealed secret room whose crackedWallPos tile is still 'wall'
    const sealedTiles = [...validRevealed.dungeon.tiles];
    sealedTiles[2 * validRevealed.dungeon.width + 4] = 'wall';
    assertRejectedBySaveAndLoad(
      {
        ...validRevealed,
        dungeon: { ...validRevealed.dungeon, tiles: sealedTiles },
      },
      'revealed crackedWallPos is wall',
    );

    // 16. pos not contained in chamberTiles
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: {
          ...validUnrevealed.dungeon,
          secretRooms: [
            {
              ...sr,
              chamberTiles: sr.chamberTiles.filter((pt) => !(pt.x === sr.pos.x && pt.y === sr.pos.y)),
            },
          ],
        },
      },
      'pos not in chamberTiles',
    );

    // 17. Unresolved encounter placed inside unrevealed secret chamber
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: {
          ...validUnrevealed.dungeon,
          encounters: [
            {
              id: 'enc_inside_secret',
              speciesId: 'corrode_moss',
              pos: { x: 5, y: 2 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
      },
      'encounter inside unrevealed chamber',
    );

    // 18. Tampered secret_room_revealed event: unknown secretRoomId / extra key / unrevealed node / non-adjacent player
    assertRejectedBySaveAndLoad(
      {
        ...validRevealed,
        lastEvents: [
          {
            type: 'secret_room_revealed',
            secretRoomId: 'unknown_secret',
            kind: 'relic_cache',
            crackedWallPos: { x: 4, y: 2 },
            pos: { x: 6, y: 2 },
          },
        ],
      },
      'secret_room_revealed unknown id',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validRevealed,
        lastEvents: [
          {
            type: 'secret_room_revealed',
            secretRoomId: 'secret_f1_01',
            kind: 'relic_cache',
            crackedWallPos: { x: 4, y: 2 },
            pos: { x: 6, y: 2 },
            injected: true,
          },
        ],
      },
      'secret_room_revealed extra key',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        lastEvents: [
          {
            type: 'secret_room_revealed',
            secretRoomId: 'secret_f1_01',
            kind: 'relic_cache',
            crackedWallPos: { x: 4, y: 2 },
            pos: { x: 6, y: 2 },
          },
        ],
      },
      'secret_room_revealed while node still unrevealed',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validRevealed,
        dungeon: {
          ...validRevealed.dungeon,
          playerPos: { x: 1, y: 1 },
        },
      },
      'secret_room_revealed while player not adjacent to wall',
    );

    // 19. Tampered secret_room_claimed event: unknown relicId / unheld relicId / both relicId & healAmount / invalid hostilityDelta / player not on pos / claimed: false
    const heldRelicId = validClaimed.relics[0]!.id;
    const otherKnownRelicId = CONTENT_PACK.relics.find((r) => r.id !== heldRelicId)!.id;
    assertRejectedBySaveAndLoad(
      {
        ...validClaimed,
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'secret_f1_01',
            kind: 'relic_cache',
            pos: { x: 6, y: 2 },
            relicId: 'relic_forged_nonexistent',
          },
        ],
      },
      'secret_room_claimed unknown relicId',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validClaimed,
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'secret_f1_01',
            kind: 'relic_cache',
            pos: { x: 6, y: 2 },
            relicId: otherKnownRelicId,
          },
        ],
      },
      'secret_room_claimed unheld relicId',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validClaimed,
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'secret_f1_01',
            kind: 'relic_cache',
            pos: { x: 6, y: 2 },
            relicId: heldRelicId,
            healAmount: 10,
          },
        ],
      },
      'secret_room_claimed both relicId and healAmount',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validClaimed,
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'secret_f1_01',
            kind: 'relic_cache',
            pos: { x: 6, y: 2 },
            relicId: heldRelicId,
            hostilityDelta: -5,
          },
        ],
      },
      'secret_room_claimed hostilityDelta on relic_cache',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validClaimed,
        dungeon: {
          ...validClaimed.dungeon,
          playerPos: { x: 5, y: 2 },
        },
      },
      'secret_room_claimed player not standing on pos',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validClaimed,
        lastEvents: [
          {
            type: 'secret_room_revealed',
            secretRoomId: 'secret_f1_01',
            kind: 'relic_cache',
            crackedWallPos: { x: 4, y: 2 },
            pos: { x: 6, y: 2 },
          },
          {
            type: 'secret_room_claimed',
            secretRoomId: 'secret_f1_01',
            kind: 'relic_cache',
            pos: { x: 6, y: 2 },
            relicId: heldRelicId,
          },
        ] as readonly SimEvent[],
      },
      'both secret_room_revealed and secret_room_claimed in same lastEvents',
    );

    // 20. Tampered shrine_alcove event with relicId or positive hostilityDelta
    const validShrineClaimed = step(
      buildSecretRunState({
        seed: 20261222,
        kind: 'shrine_alcove',
        content: CONTENT_PACK,
        floorHostility: 20,
        revealed: true,
        playerPos: { x: 5, y: 2 },
      }),
      { type: 'move', dir: 'right' },
      CONTENT_PACK,
    );
    assertRejectedBySaveAndLoad(
      {
        ...validShrineClaimed,
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'secret_f1_01',
            kind: 'shrine_alcove',
            pos: { x: 6, y: 2 },
            healAmount: 0,
            hostilityDelta: 5,
          },
        ],
      },
      'shrine_alcove positive hostilityDelta',
    );
    assertRejectedBySaveAndLoad(
      {
        ...validShrineClaimed,
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'secret_f1_01',
            kind: 'shrine_alcove',
            pos: { x: 6, y: 2 },
            relicId: otherKnownRelicId,
            healAmount: 0,
            hostilityDelta: -15,
          },
        ],
      },
      'shrine_alcove with relicId',
    );

    // 21. secretRooms exceeding MAX_SECRET_ROOMS (5 entries)
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: {
          ...validUnrevealed.dungeon,
          secretRooms: [sr, sr, sr, sr, sr],
        },
      },
      'secretRooms exceeding MAX_SECRET_ROOMS',
    );

    // 22. Duplicate tile in chamberTiles
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: {
          ...validUnrevealed.dungeon,
          secretRooms: [
            {
              ...sr,
              chamberTiles: [...sr.chamberTiles, sr.chamberTiles[0]!],
            },
          ],
        },
      },
      'duplicate tile in chamberTiles',
    );

    // 23. Disconnected chamberTiles (removing the sole bridge tile adjacent to crackedWallPos)
    const disconnectedTiles = [...validUnrevealed.dungeon.tiles];
    disconnectedTiles[2 * validUnrevealed.dungeon.width + 5] = 'wall';
    assertRejectedBySaveAndLoad(
      {
        ...validUnrevealed,
        dungeon: {
          ...validUnrevealed.dungeon,
          tiles: disconnectedTiles,
          secretRooms: [
            {
              ...sr,
              chamberTiles: sr.chamberTiles.filter((pt) => !(pt.x === 5 && pt.y === 2)),
            },
          ],
        },
      },
      'disconnected chamberTiles not adjacent to crackedWallPos',
    );

    // 24. lore_vault hostilityDelta below -10 rejected
    const validLoreClaimed = step(
      buildSecretRunState({
        seed: 20261223,
        kind: 'lore_vault',
        content: CONTENT_PACK,
        floorHostility: 20,
        revealed: true,
        playerPos: { x: 5, y: 2 },
      }),
      { type: 'move', dir: 'right' },
      CONTENT_PACK,
    );
    assertRejectedBySaveAndLoad(
      {
        ...validLoreClaimed,
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'secret_f1_01',
            kind: 'lore_vault',
            pos: { x: 6, y: 2 },
            relicId: validLoreClaimed.relics[0]!.id,
            hostilityDelta: -15,
          },
        ],
      },
      'lore_vault hostilityDelta below -10',
    );
  });

  it('applies relic maxHp/vision mods on secret claim, survives same-turn ambush into battle, and round-trips with floorThemeMode', () => {
    // 1. Relic with visionRadiusDelta (relic_night_lantern) updates dungeon.visionRadius and saves cleanly
    const otherRelics: readonly RelicInstance[] = CONTENT_PACK.relics
      .filter((r) => r.id !== 'relic_night_lantern')
      .map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      }));
    const lanternCache = deepFreeze(
      buildSecretRunState({
        seed: 20261230,
        kind: 'relic_cache',
        content: CONTENT_PACK,
        relics: otherRelics,
        revealed: true,
        playerPos: { x: 5, y: 2 },
      }),
    );
    const beforeVision = lanternCache.dungeon.visionRadius;
    const claimedLantern = step(lanternCache, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimedLantern.relics.some((r) => r.id === 'relic_night_lantern')).toBe(true);
    expect(claimedLantern.dungeon.visionRadius).toBeGreaterThanOrEqual(beforeVision);
    const storage = createMemoryStorage();
    expect(saveRunState(claimedLantern, storage, () => 1733000000000)).toEqual({ ok: true });
    expect(loadRunSave(storage).status).toBe('ok');

    // 2. Same-turn enemy ambush during bump-to-reveal transitions to battle and saves/loads cleanly
    const ambushBase = buildSecretRunState({
      seed: 20261231,
      kind: 'relic_cache',
      content: CONTENT_PACK,
      playerPos: { x: 3, y: 2 },
    });
    const withChasingEnemy: RunState = deepFreeze({
      ...ambushBase,
      dungeon: {
        ...ambushBase.dungeon,
        encounters: [
          {
            id: 'enc_ambush',
            speciesId: 'corrode_moss',
            pos: { x: 2, y: 2 },
            tier: 'common',
            aiState: 'chasing',
            aggroRadius: 5,
            resolved: false,
          },
        ],
      },
    });
    const ambushed = step(withChasingEnemy, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(ambushed.phase).toBe('battle');
    expect(ambushed.dungeon.secretRooms?.[0]?.revealed).toBe(true);
    expect(ambushed.lastEvents.some((e) => e.type === 'secret_room_revealed')).toBe(true);
    expect(ambushed.lastEvents.some((e) => e.type === 'encounter_triggered')).toBe(true);
    expect(saveRunState(ambushed, storage, () => 1733000000000)).toEqual({ ok: true });
    const loadedAmbush = loadRunSave(storage);
    expect(loadedAmbush.status).toBe('ok');
    if (loadedAmbush.status === 'ok') {
      expect(stateHash(loadedAmbush.data.state)).toBe(stateHash(ambushed));
    }

    // 3. Combined all-10-modes createRun saves & loads cleanly
    const allTenModes = createRun(20261232, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      altarMode: true,
      eliteTrialMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      secretRoomMode: true,
    });
    expect(allTenModes.secretRoomMode).toBe(true);
    expect(saveRunState(allTenModes, storage, () => 1733000000000)).toEqual({ ok: true });
    const loadedAllTen = loadRunSave(storage);
    expect(loadedAllTen.status).toBe('ok');
    if (loadedAllTen.status === 'ok') {
      expect(stateHash(loadedAllTen.data.state)).toBe(stateHash(allTenModes));
    }
  });
});
