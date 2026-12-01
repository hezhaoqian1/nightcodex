import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  buildCorrodeTideMask,
  updateFloorVisibility,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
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

function assertRoundTripsCleanly(state: RunState, label: string): void {
  const storage = createMemoryStorage();
  const writeRes = saveRunState(state, storage, () => 1733000000000);
  expect(writeRes, `${label}: saveRunState should succeed`).toEqual({ ok: true });
  const loadRes = loadRunSave(storage);
  expect(loadRes.status, `${label}: loadRunSave should succeed`).toBe('ok');
  if (loadRes.status === 'ok') {
    expect(stateHash(loadRes.data.state), `${label}: stateHash parity`).toBe(stateHash(state));
  }
}

/**
 * Valid 10x9 2-room floor with an 8-way sealed 2x3 secret chamber behind crackedWallPos (4, 2):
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
  readonly playerPos?: Point;
  readonly floorIndex?: number;
  readonly revealed?: boolean;
  readonly claimed?: boolean;
  readonly visionRadius?: number;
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
    id: 'secret_r39_01',
    crackedWallPos: { x: 4, y: 2 },
    pos: { x: 6, y: 2 },
    chamberTiles,
    kind: options?.kind ?? 'relic_cache',
    revealed,
    claimed: options?.claimed === true,
  };
  const total = width * height;
  return updateFloorVisibility({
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
    secretRooms: [mainSecret],
    visionRadius: options?.visionRadius ?? 7,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  });
}

function buildEchoChimeSecretRun(options?: {
  readonly seed?: number;
  readonly kind?: SecretRoomKind;
  readonly revealed?: boolean;
  readonly playerPos?: Point;
  readonly battleRewardMode?: boolean;
  readonly echoAtk?: number;
}): RunState {
  const base = createRun(options?.seed ?? 390101, {
    starterParty: [{ speciesId: 'echo_chime' }],
    content: CONTENT_PACK,
    secretRoomMode: true,
    ...(options?.battleRewardMode === true ? { battleRewardMode: true } : {}),
  });
  const boostedMembers = base.party.members.map((m) =>
    options?.echoAtk !== undefined ? { ...m, atk: options.echoAtk } : m,
  );
  const dungeon = buildStandardSecretFloor({
    kind: options?.kind ?? 'relic_cache',
    playerPos: options?.playerPos ?? { x: 3, y: 2 },
    revealed: options?.revealed,
    visionRadius: base.dungeon.visionRadius,
  });
  return {
    ...base,
    party: { ...base.party, members: boostedMembers },
    dungeon,
  };
}

function descendToFloor(initial: RunState, targetFloor: number): RunState {
  let cur = initial;
  while (cur.floor < targetFloor) {
    const onStairs: RunState = {
      ...cur,
      dungeon: {
        ...cur.dungeon,
        playerPos: { ...cur.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: cur.dungeon.encounters.map((e) =>
          e.tier === 'boss' ? { ...e, resolved: true } : e,
        ),
      },
    };
    cur = step(onStairs, { type: 'descend' }, CONTENT_PACK);
  }
  return cur;
}

describe('R39 RedTeam Deep Quality Audit Fixes (mon-core #1, #2, #5)', () => {
  it('[R39-1] allows legitimate same-turn secret_room_revealed/claimed + echo_chime on_enter elite one-shot pendingBattleReward round-trip while still rejecting forged pendingBattleReward without battle_reward_offered', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    // 1. Real same-turn secret_room_revealed + chasing elite ambush one-shot by echo_chime on_enter passive (battleRewardMode: true)
    const revealAmbushStart = buildEchoChimeSecretRun({
      seed: 390101,
      kind: 'relic_cache',
      revealed: false,
      playerPos: { x: 3, y: 2 },
      battleRewardMode: true,
      echoAtk: 500,
    });
    const withChasingEliteOnReveal: RunState = {
      ...revealAmbushStart,
      dungeon: {
        ...revealAmbushStart.dungeon,
        encounters: [
          {
            id: 'enc_elite_r39_reveal',
            speciesId: 'corrode_moss',
            pos: { x: 2, y: 2 },
            tier: 'elite',
            aiState: 'chasing',
            aggroRadius: 5,
            resolved: false,
          },
        ],
      },
    };

    const revealedAndWon = step(withChasingEliteOnReveal, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(revealedAndWon.phase).toBe('explore');
    expect(revealedAndWon.battle).toBeNull();
    expect(revealedAndWon.dungeon.secretRooms?.[0]?.revealed).toBe(true);
    expect(revealedAndWon.pendingBattleReward).toBeDefined();
    expect(revealedAndWon.pendingBattleReward?.encounterId).toBe('enc_elite_r39_reveal');
    expect(revealedAndWon.pendingBattleReward?.source).toBe('elite');
    expect(revealedAndWon.lastEvents.some((e) => e.type === 'secret_room_revealed')).toBe(true);
    expect(revealedAndWon.lastEvents.some((e) => e.type === 'encounter_triggered')).toBe(true);
    expect(revealedAndWon.lastEvents.some((e) => e.type === 'battle_reward_offered')).toBe(true);

    assertRoundTripsCleanly(
      revealedAndWon,
      'R39-1: real same-turn secret_room_revealed + on_enter elite one-shot pendingBattleReward',
    );

    // 2. Real same-turn secret_room_claimed + chasing elite ambush one-shot by echo_chime on_enter passive (battleRewardMode: true)
    const claimAmbushStart = buildEchoChimeSecretRun({
      seed: 390102,
      kind: 'shrine_alcove',
      revealed: true,
      playerPos: { x: 5, y: 2 },
      battleRewardMode: true,
      echoAtk: 500,
    });
    const withChasingEliteOnClaim: RunState = {
      ...claimAmbushStart,
      dungeon: {
        ...claimAmbushStart.dungeon,
        encounters: [
          {
            id: 'enc_elite_r39_claim',
            speciesId: 'corrode_moss',
            pos: { x: 6, y: 1 },
            tier: 'elite',
            aiState: 'chasing',
            aggroRadius: 5,
            resolved: false,
          },
        ],
      },
    };

    const claimedAndWon = step(withChasingEliteOnClaim, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimedAndWon.phase).toBe('explore');
    expect(claimedAndWon.battle).toBeNull();
    expect(claimedAndWon.dungeon.secretRooms?.[0]?.claimed).toBe(true);
    expect(claimedAndWon.pendingBattleReward).toBeDefined();
    expect(claimedAndWon.pendingBattleReward?.encounterId).toBe('enc_elite_r39_claim');
    expect(claimedAndWon.lastEvents.some((e) => e.type === 'secret_room_claimed')).toBe(true);
    expect(claimedAndWon.lastEvents.some((e) => e.type === 'encounter_triggered')).toBe(true);
    expect(claimedAndWon.lastEvents.some((e) => e.type === 'battle_reward_offered')).toBe(true);

    assertRoundTripsCleanly(
      claimedAndWon,
      'R39-1: real same-turn secret_room_claimed + on_enter elite one-shot pendingBattleReward',
    );

    // 3. Anti-tamper controls: forged pendingBattleReward + secret_room_* WITHOUT battle_reward_offered MUST still reject
    const forgedRevealNoRewardEvent: RunState = {
      ...revealedAndWon,
      lastEvents: revealedAndWon.lastEvents.filter((e) => e.type !== 'battle_reward_offered'),
    };
    assertRejectedBySaveAndLoad(
      forgedRevealNoRewardEvent,
      'R39-1 control: secret_room_revealed + pendingBattleReward without battle_reward_offered',
    );

    const forgedClaimNoRewardEvent: RunState = {
      ...claimedAndWon,
      lastEvents: claimedAndWon.lastEvents.filter((e) => e.type !== 'battle_reward_offered'),
    };
    assertRejectedBySaveAndLoad(
      forgedClaimNoRewardEvent,
      'R39-1 control: secret_room_claimed + pendingBattleReward without battle_reward_offered',
    );

    // 4. Anti-tamper control: forged battle_reward_offered without encounter_triggered / phase_changed causal chain MUST reject
    const forgedRevealOnlySecretAndOffer: RunState = {
      ...revealedAndWon,
      lastEvents: revealedAndWon.lastEvents.filter(
        (e) => e.type === 'secret_room_revealed' || e.type === 'battle_reward_offered',
      ),
    };
    assertRejectedBySaveAndLoad(
      forgedRevealOnlySecretAndOffer,
      'R39-1 control: secret_room_revealed + battle_reward_offered without ambush battle events',
    );

    // 5. Anti-tamper control: reversed causal order (battle_reward_offered before secret_room_revealed) MUST reject
    const revealEv = revealedAndWon.lastEvents.find((e) => e.type === 'secret_room_revealed')!;
    const nonRevealEvents = revealedAndWon.lastEvents.filter((e) => e.type !== 'secret_room_revealed');
    const forgedReversedOrder: RunState = {
      ...revealedAndWon,
      lastEvents: [...nonRevealEvents, revealEv] as readonly SimEvent[],
    };
    assertRejectedBySaveAndLoad(
      forgedReversedOrder,
      'R39-1 control: secret_room_revealed after ambush battle_reward_offered',
    );

    // 6. Anti-tamper control: other 5 pending explore offers (e.g., pendingShrineOffer) remain strictly rejected
    const cleanRevealOnly = step(revealAmbushStart, { type: 'move', dir: 'right' }, CONTENT_PACK);
    assertRejectedBySaveAndLoad(
      {
        ...cleanRevealOnly,
        shrineChoiceMode: true,
        dungeon: {
          ...cleanRevealOnly.dungeon,
          shrines: [{ id: 'shrine_r39_ctrl', pos: { x: 2, y: 2 }, claimed: true }],
        },
        pendingShrineOffer: {
          shrineId: 'shrine_r39_ctrl',
          relicIds: [CONTENT_PACK.relics[0]!.id],
        },
      },
      'R39-1 control: secret_room_revealed with pendingShrineOffer remains rejected',
    );
  });

  it('[R39-2] defends secret room settlement against sparse/null party.members, non-finite stats, and malformed [null] relics with bit-identical normal party behavior', () => {
    const base = createRun(390201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
    });
    const lead = base.party.members[0]!;
    const ally = base.party.members[1]!;
    const damagedLead: CreatureInstance = {
      ...lead,
      hp: Math.max(1, Math.floor(lead.maxHp / 2)),
      charge: 0,
    };
    const damagedAlly: CreatureInstance = {
      ...ally,
      hp: Math.max(1, Math.floor(ally.maxHp / 2)),
      charge: 0,
    };

    // 1. shrine_alcove with [living, null] and [null, living] (activeIndex on living slot) and sparse hole array
    const shrineFloor = buildStandardSecretFloor({
      kind: 'shrine_alcove',
      revealed: true,
      playerPos: { x: 5, y: 2 },
      visionRadius: base.dungeon.visionRadius,
    });

    const nullBenchState: RunState = {
      ...base,
      floorHostility: 20,
      dungeon: shrineFloor,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [damagedLead, null as unknown as CreatureInstance],
      },
    };
    const claimedNullBench = step(nullBenchState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimedNullBench.dungeon.secretRooms?.[0]?.claimed).toBe(true);
    expect(claimedNullBench.party.members[0]!.hp).toBeGreaterThan(damagedLead.hp);
    expect(claimedNullBench.party.members[0]!.charge).toBe(1);
    expect(claimedNullBench.party.members[1]).toBeNull();
    const nullBenchEv = claimedNullBench.lastEvents.find((e) => e.type === 'secret_room_claimed');
    expect(nullBenchEv?.type).toBe('secret_room_claimed');
    if (nullBenchEv?.type === 'secret_room_claimed') {
      expect(Number.isFinite(nullBenchEv.healAmount)).toBe(true);
      expect(nullBenchEv.healAmount).toBe(claimedNullBench.party.members[0]!.hp - damagedLead.hp);
    }

    const nullLeadState: RunState = {
      ...base,
      floorHostility: 20,
      dungeon: shrineFloor,
      party: {
        ...base.party,
        activeIndex: 1,
        members: [null as unknown as CreatureInstance, damagedAlly],
      },
    };
    const claimedNullLead = step(nullLeadState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimedNullLead.dungeon.secretRooms?.[0]?.claimed).toBe(true);
    expect(claimedNullLead.party.members[1]!.hp).toBeGreaterThan(damagedAlly.hp);
    expect(claimedNullLead.party.members[1]!.charge).toBe(1);

    const sparseMembers = new Array<CreatureInstance>(2);
    sparseMembers[0] = damagedLead;
    const sparseState: RunState = {
      ...base,
      floorHostility: 20,
      dungeon: shrineFloor,
      party: {
        ...base.party,
        activeIndex: 0,
        members: sparseMembers,
      },
    };
    const claimedSparse = step(sparseState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimedSparse.dungeon.secretRooms?.[0]?.claimed).toBe(true);
    expect(claimedSparse.party.members[0]!.hp).toBeGreaterThan(damagedLead.hp);

    // 2. shrine_alcove with non-finite hp / maxHp / charge does not crash or leak NaN into healAmount/events
    const nonFiniteAlly: CreatureInstance = {
      ...ally,
      hp: Number.NaN,
      maxHp: Number.POSITIVE_INFINITY,
      charge: Number.NaN,
      maxCharge: Number.NaN,
    };
    const nonFiniteChargeAlly: CreatureInstance = {
      ...ally,
      hp: Math.max(1, Math.floor(ally.maxHp / 2)),
      charge: Number.NaN,
    };
    const nonFiniteState: RunState = {
      ...base,
      floorHostility: 10,
      dungeon: shrineFloor,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [damagedLead, nonFiniteAlly, nonFiniteChargeAlly],
      },
    };
    const claimedNonFinite = step(nonFiniteState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const nfEv = claimedNonFinite.lastEvents.find((e) => e.type === 'secret_room_claimed');
    expect(nfEv?.type).toBe('secret_room_claimed');
    if (nfEv?.type === 'secret_room_claimed') {
      expect(Number.isFinite(nfEv.healAmount)).toBe(true);
      expect(nfEv.healAmount).toBeGreaterThan(0);
    }
    for (const ev of claimedNonFinite.lastEvents) {
      if (ev.type === 'heal_resolved') {
        expect(Number.isFinite(ev.amount)).toBe(true);
        expect(Number.isFinite(ev.resultingHp)).toBe(true);
      }
    }

    // 4. Positive control: normal 2-member party remains deterministic and bit-identical
    const normalState: RunState = {
      ...base,
      floorHostility: 20,
      dungeon: shrineFloor,
      party: { ...base.party, activeIndex: 0, members: [damagedLead, { ...ally, hp: 0, charge: 0 }] },
    };
    const normalA = step(normalState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const normalB = step(normalState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(stateHash(normalA)).toBe(stateHash(normalB));
    expect(normalA.party.members[0]!.hp).toBeGreaterThan(damagedLead.hp);
    expect(normalA.party.members[1]!.hp).toBeGreaterThan(0);
    assertRoundTripsCleanly(normalA, 'R39-2 control: normal party shrine_alcove claim');
  });

  it('[R39-2b] defends collectSecretRoomRelicCandidates against malformed [null] and non-string-id relics on relic_cache and lore_vault', () => {
    const base = createRun(390202, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
    });
    const lead = base.party.members[0]!;
    const damagedLead: CreatureInstance = {
      ...lead,
      hp: Math.max(1, Math.floor(lead.maxHp / 2)),
      charge: 0,
    };

    const cacheFloor = buildStandardSecretFloor({
      kind: 'relic_cache',
      revealed: true,
      playerPos: { x: 5, y: 2 },
      visionRadius: base.dungeon.visionRadius,
    });
    const malformedRelics: readonly RelicInstance[] = [
      null as unknown as RelicInstance,
      undefined as unknown as RelicInstance,
      { id: 123 } as unknown as RelicInstance,
    ];
    const cacheMalformedState: RunState = {
      ...base,
      dungeon: cacheFloor,
      relics: malformedRelics,
    };
    const claimedCache = step(cacheMalformedState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimedCache.dungeon.secretRooms?.[0]?.claimed).toBe(true);
    const cacheEv = claimedCache.lastEvents.find((e) => e.type === 'secret_room_claimed');
    expect(cacheEv?.type).toBe('secret_room_claimed');
    if (cacheEv?.type === 'secret_room_claimed') {
      expect(typeof cacheEv.relicId).toBe('string');
      expect(CONTENT_PACK.relics.some((r) => r.id === cacheEv.relicId)).toBe(true);
    }

    const loreFloor = buildStandardSecretFloor({
      kind: 'lore_vault',
      revealed: true,
      playerPos: { x: 5, y: 2 },
      visionRadius: base.dungeon.visionRadius,
    });
    const loreMalformedState: RunState = {
      ...base,
      floorHostility: 15,
      dungeon: loreFloor,
      relics: [null as unknown as RelicInstance],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [damagedLead, null as unknown as CreatureInstance],
      },
    };
    const claimedLore = step(loreMalformedState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimedLore.dungeon.secretRooms?.[0]?.claimed).toBe(true);
    expect(claimedLore.floorHostility).toBe(5);
    const loreEv = claimedLore.lastEvents.find((e) => e.type === 'secret_room_claimed');
    expect(loreEv?.type).toBe('secret_room_claimed');
    if (loreEv?.type === 'secret_room_claimed') {
      expect(typeof loreEv.relicId).toBe('string');
      expect(CONTENT_PACK.relics.some((r) => r.id === loreEv.relicId)).toBe(true);
    }
  });

  it('[R39-5a] rejects unrevealed secret room chamberTiles marked visible or explored while accepting clean unrevealed/revealed states', () => {
    const base = createRun(390501, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
    });
    const validUnrevealed: RunState = {
      ...base,
      dungeon: buildStandardSecretFloor({
        kind: 'relic_cache',
        revealed: false,
        playerPos: { x: 3, y: 2 },
        visionRadius: base.dungeon.visionRadius,
      }),
    };
    const validRevealed = step(validUnrevealed, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(validateDungeonFloor(validUnrevealed.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(true);
    expect(validateDungeonFloor(validRevealed.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(true);
    assertRoundTripsCleanly(validUnrevealed, 'R39-5(a) control: valid unrevealed secret room');
    assertRoundTripsCleanly(validRevealed, 'R39-5(a) control: valid revealed secret room');

    const w = validUnrevealed.dungeon.width;
    const sr = validUnrevealed.dungeon.secretRooms![0]!;
    const chamberIdx = sr.pos.y * w + sr.pos.x; // (6, 2)

    const tamperedExploredOnly = [...validUnrevealed.dungeon.explored];
    tamperedExploredOnly[chamberIdx] = true;
    const unrevealedExploredLeak: RunState = {
      ...validUnrevealed,
      dungeon: {
        ...validUnrevealed.dungeon,
        explored: tamperedExploredOnly,
      },
    };
    expect(validateDungeonFloor(unrevealedExploredLeak.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(false);
    assertRejectedBySaveAndLoad(
      unrevealedExploredLeak,
      'R39-5(a): unrevealed chamberTile marked explored: true',
    );

    const tamperedVisible = [...validUnrevealed.dungeon.visible];
    tamperedVisible[chamberIdx] = true;
    const unrevealedVisibleLeak: RunState = {
      ...validUnrevealed,
      dungeon: {
        ...validUnrevealed.dungeon,
        visible: tamperedVisible,
        explored: tamperedExploredOnly,
      },
    };
    expect(validateDungeonFloor(unrevealedVisibleLeak.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(false);
    assertRejectedBySaveAndLoad(
      unrevealedVisibleLeak,
      'R39-5(a): unrevealed chamberTile marked visible: true & explored: true',
    );
  });

  it('[R39-5b] enforces 8-way perimeter wall seal around chamberTiles and diagonal separation across secret rooms', () => {
    const base = createRun(390502, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
    });
    const validUnrevealed: RunState = {
      ...base,
      dungeon: buildStandardSecretFloor({
        kind: 'relic_cache',
        revealed: false,
        playerPos: { x: 3, y: 2 },
        visionRadius: base.dungeon.visionRadius,
      }),
    };
    const w = validUnrevealed.dungeon.width;

    // (b1) Diagonal walkable corner pinch leak: (4, 4) touches chamberTile (5, 3) diagonally only
    const diagLeakTiles = [...validUnrevealed.dungeon.tiles];
    diagLeakTiles[4 * w + 3] = 'corridor';
    diagLeakTiles[4 * w + 4] = 'corridor';
    const diagLeakFloor = updateFloorVisibility({
      ...validUnrevealed.dungeon,
      tiles: diagLeakTiles,
      visible: new Array<boolean>(validUnrevealed.dungeon.tiles.length).fill(false),
      explored: new Array<boolean>(validUnrevealed.dungeon.tiles.length).fill(false),
    });
    const diagLeakState: RunState = {
      ...validUnrevealed,
      dungeon: diagLeakFloor,
    };
    expect(validateDungeonFloor(diagLeakState.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(false);
    assertRejectedBySaveAndLoad(
      diagLeakState,
      'R39-5(b): diagonal walkable tile touching chamberTile (4,4) -> (5,3)',
    );

    // (b2) Two secret rooms whose chambers touch diagonally at (5,2)-(6,3)
    const diagTwoRows = [
      '##########',
      '#...#.####',
      '#...#.####',
      '#...##.###',
      '##,###.###',
      '#...#,####',
      '#...######',
      '#..>######',
      '##########',
    ];
    const dw = diagTwoRows[0]!.length;
    const dh = diagTwoRows.length;
    const dtiles: TileKind[] = [];
    for (let y = 0; y < dh; y += 1) {
      for (let x = 0; x < dw; x += 1) {
        const ch = diagTwoRows[y]![x];
        if (ch === '#') dtiles.push('wall');
        else if (ch === ',') dtiles.push('corridor');
        else if (ch === '>') dtiles.push('stairs_down');
        else dtiles.push('floor');
      }
    }
    const diagTwoFloor = updateFloorVisibility({
      width: dw,
      height: dh,
      floorIndex: 1,
      isBossFloor: false,
      stairsUnlocked: true,
      tiles: dtiles,
      rooms: [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      ],
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 3, y: 7 },
      encounters: [],
      shrines: [],
      secretRooms: [
        {
          id: 'sr_diag_a',
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 5, y: 1 },
          chamberTiles: [
            { x: 5, y: 1 },
            { x: 5, y: 2 },
          ],
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
        {
          id: 'sr_diag_b',
          crackedWallPos: { x: 5, y: 4 },
          pos: { x: 6, y: 3 },
          chamberTiles: [
            { x: 6, y: 3 },
            { x: 6, y: 4 },
          ],
          kind: 'lore_vault',
          revealed: false,
          claimed: false,
        },
      ],
      visionRadius: base.dungeon.visionRadius,
      visible: new Array<boolean>(dw * dh).fill(false),
      explored: new Array<boolean>(dw * dh).fill(false),
    });
    const diagTwoState: RunState = {
      ...base,
      dungeon: diagTwoFloor,
    };
    expect(validateDungeonFloor(diagTwoState.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(false);
    assertRejectedBySaveAndLoad(
      diagTwoState,
      'R39-5(b): two secret chambers touching diagonally without separating wall',
    );
  });

  it('[R39-5c] rejects crackedWallPos falling inside any rooms rectangle', () => {
    const base = createRun(390503, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
    });
    const validUnrevealed: RunState = {
      ...base,
      dungeon: buildStandardSecretFloor({
        kind: 'relic_cache',
        revealed: false,
        playerPos: { x: 3, y: 2 },
        visionRadius: base.dungeon.visionRadius,
      }),
    };
    assertRoundTripsCleanly(validUnrevealed, 'R39-5(c) control: crackedWallPos outside rooms');

    const cwInsideRoomState: RunState = {
      ...validUnrevealed,
      dungeon: {
        ...validUnrevealed.dungeon,
        rooms: [
          // Expanded width from 3 -> 4 so room #0 covers x=1..4, overlapping crackedWallPos (4, 2)
          { id: 0, x: 1, y: 1, width: 4, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          validUnrevealed.dungeon.rooms[1]!,
        ],
      },
    };
    expect(validateDungeonFloor(cwInsideRoomState.dungeon, { allowPlayerOutsideSpawn: true }).ok).toBe(false);
    assertRejectedBySaveAndLoad(
      cwInsideRoomState,
      'R39-5(c): crackedWallPos overlaps room #0 rectangle',
    );
  });

  it('[R39-5d] rejects 4F corrode_tide floodedMask covering secretRoom pos/crackedWallPos/chamberTiles or severing dry threshold connectivity', () => {
    let f4SecretState: RunState | undefined;
    for (let seed = 390510; seed < 390610; seed += 1) {
      const f1 = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        floorThemeMode: true,
        secretRoomMode: true,
        maxFloors: 5,
      });
      const f4 = descendToFloor(f1, 4);
      if (
        f4.floorTheme?.ruleId === 'corrode_tide' &&
        f4.floorTheme.corrodeTide !== undefined &&
        (f4.dungeon.secretRooms?.length ?? 0) > 0
      ) {
        f4SecretState = f4;
        break;
      }
    }
    expect(f4SecretState).toBeDefined();
    const validF4 = f4SecretState!;
    const f4Sr = validF4.dungeon.secretRooms![0]!;
    const f4W = validF4.dungeon.width;
    const f4Tide = validF4.floorTheme!.corrodeTide!;

    // Positive control: real 4F corrode_tide + unrevealed secret room saves & loads cleanly
    assertRoundTripsCleanly(validF4, 'R39-5(d) control: valid 4F corrode_tide + unrevealed secretRoom');

    // Tamper (d1): flood secretRoom.pos on 4F
    const floodedPosMask = [...f4Tide.floodedMask];
    floodedPosMask[f4Sr.pos.y * f4W + f4Sr.pos.x] = true;
    assertRejectedBySaveAndLoad(
      {
        ...validF4,
        floorTheme: {
          ...validF4.floorTheme!,
          corrodeTide: { ...f4Tide, floodedMask: floodedPosMask },
        },
      },
      'R39-5(d): 4F corrode_tide floodedMask covers secretRoom.pos',
    );

    // Tamper (d2): flood a non-pos chamberTile on 4F
    const otherChamberTile =
      f4Sr.chamberTiles.find((pt) => !(pt.x === f4Sr.pos.x && pt.y === f4Sr.pos.y)) ?? f4Sr.pos;
    const floodedChamberMask = [...f4Tide.floodedMask];
    floodedChamberMask[otherChamberTile.y * f4W + otherChamberTile.x] = true;
    assertRejectedBySaveAndLoad(
      {
        ...validF4,
        floorTheme: {
          ...validF4.floorTheme!,
          corrodeTide: { ...f4Tide, floodedMask: floodedChamberMask },
        },
      },
      'R39-5(d): 4F corrode_tide floodedMask covers secretRoom chamberTile',
    );

    // Tamper (d3): reveal the 4F secret room cleanly (positive control), then tamper floodedMask[crackedWallPos] = true
    const cwNeighbors: readonly Point[] = [
      { x: f4Sr.crackedWallPos.x, y: f4Sr.crackedWallPos.y - 1 },
      { x: f4Sr.crackedWallPos.x + 1, y: f4Sr.crackedWallPos.y },
      { x: f4Sr.crackedWallPos.x, y: f4Sr.crackedWallPos.y + 1 },
      { x: f4Sr.crackedWallPos.x - 1, y: f4Sr.crackedWallPos.y },
    ];
    const f4ChamberSet = new Set(f4Sr.chamberTiles.map((pt) => pt.y * f4W + pt.x));
    const standPos = cwNeighbors.find((pt) => {
      if (pt.x < 0 || pt.x >= f4W || pt.y < 0 || pt.y >= validF4.dungeon.height) return false;
      const idx = pt.y * f4W + pt.x;
      return (
        validF4.dungeon.tiles[idx] !== 'wall' &&
        !f4ChamberSet.has(idx) &&
        !f4Tide.floodedMask[idx] &&
        !validF4.dungeon.encounters.some((e) => !e.resolved && e.pos.x === pt.x && e.pos.y === pt.y)
      );
    });
    expect(standPos).toBeDefined();
    const positionedF4: RunState = {
      ...validF4,
      dungeon: updateFloorVisibility({
        ...validF4.dungeon,
        playerPos: standPos!,
      }),
    };
    const revealedF4 = step(positionedF4, { type: 'interact' }, CONTENT_PACK);
    expect(revealedF4.dungeon.secretRooms?.[0]?.revealed).toBe(true);
    assertRoundTripsCleanly(revealedF4, 'R39-5(d) control: valid 4F corrode_tide + revealed secretRoom');

    const revealedF4Tide = revealedF4.floorTheme!.corrodeTide!;
    const floodedCwMask = [...revealedF4Tide.floodedMask];
    floodedCwMask[f4Sr.crackedWallPos.y * f4W + f4Sr.crackedWallPos.x] = true;
    assertRejectedBySaveAndLoad(
      {
        ...revealedF4,
        floorTheme: {
          ...revealedF4.floorTheme!,
          corrodeTide: { ...revealedF4Tide, floodedMask: floodedCwMask },
        },
      },
      'R39-5(d): 4F corrode_tide floodedMask covers revealed secretRoom.crackedWallPos',
    );

    // Tamper (d4): flood sole main-side threshold neighbor of unrevealed secretRoom.crackedWallPos on a controlled 4F floor
    const controlledF4Floor = buildStandardSecretFloor({
      kind: 'relic_cache',
      floorIndex: 4,
      revealed: false,
      playerPos: { x: 2, y: 2 },
      visionRadius: validF4.dungeon.visionRadius,
    });
    const cleanF4Mask = buildCorrodeTideMask(controlledF4Floor);
    const controlledF4Base: RunState = {
      ...validF4,
      lastEvents: [],
      dungeon: controlledF4Floor,
      floorTheme: {
        ruleId: 'corrode_tide',
        turn: 0,
        corrodeTide: {
          period: 4,
          turn: 0,
          phase: 'calm',
          floodedMask: cleanF4Mask,
        },
      },
    };
    assertRoundTripsCleanly(
      controlledF4Base,
      'R39-5(d) control: controlled 4F corrode_tide floor with dry secret threshold',
    );
    const cutoffMask = [...cleanF4Mask];
    // (3, 2) is the sole main-side cardinal neighbor of crackedWallPos (4, 2)
    cutoffMask[2 * controlledF4Floor.width + 3] = true;
    assertRejectedBySaveAndLoad(
      {
        ...controlledF4Base,
        floorTheme: {
          ...controlledF4Base.floorTheme!,
          corrodeTide: {
            ...controlledF4Base.floorTheme!.corrodeTide!,
            floodedMask: cutoffMask,
          },
        },
      },
      'R39-5(d): 4F corrode_tide floods sole main-side threshold neighbor of unrevealed secretRoom',
    );
  });
});
