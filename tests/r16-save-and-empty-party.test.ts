import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { mergeCodexMonotonic } from '../src/save/progression';
import {
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  computeMetaHash,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type MetaSavePayload,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function writeHashValidRun(storage: StorageLike, state: unknown): void {
  const cast = state as RunState;
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796000000000,
      stateHash: stateHash(cast),
      state: cast,
    }),
  );
}

function descendToFloor(
  seed: number,
  targetFloor: number,
  options?: {
    readonly starterParty?: readonly { readonly speciesId: string }[];
    readonly maxFloors?: number;
    readonly shrineChoiceMode?: boolean;
    readonly sanctuaryMode?: boolean;
  },
): RunState {
  let state = createRun(seed, {
    starterParty: options?.starterParty ?? [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: options?.maxFloors ?? 5,
    content: CONTENT_PACK,
    shrineChoiceMode: options?.shrineChoiceMode,
    sanctuaryMode: options?.sanctuaryMode,
  });
  for (let f = 1; f < targetFloor; f += 1) {
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
        },
      },
      { type: 'descend' },
      CONTENT_PACK,
    );
  }
  return state;
}

function stepIntoEncounter(
  state: RunState,
  predicate: (enc: RunState['dungeon']['encounters'][number]) => boolean = () => true,
): RunState {
  const enc = state.dungeon.encounters.find((e) => !e.resolved && predicate(e));
  if (enc === undefined) {
    throw new Error('Expected matching unresolved encounter');
  }
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = enc.pos.x - d.dx;
    const py = enc.pos.y - d.dy;
    if (
      px >= 0 &&
      py >= 0 &&
      px < width &&
      py < height &&
      tiles[py * width + px] !== 'wall'
    ) {
      const positioned: RunState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters: state.dungeon.encounters.map((e) =>
            e.id === enc.id ? e : { ...e, resolved: true },
          ),
        },
      };
      const entered = step(positioned, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (entered.phase === 'battle' && entered.battle !== null) {
        return entered;
      }
    }
  }
  throw new Error('Failed to enter battle with encounter');
}

function stepOntoShrine(state: RunState): RunState {
  const shrine = state.dungeon.shrines.find((s) => !s.claimed);
  if (shrine === undefined) {
    throw new Error('Expected unclaimed shrine');
  }
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = shrine.pos.x - d.dx;
    const py = shrine.pos.y - d.dy;
    if (
      px >= 0 &&
      py >= 0 &&
      px < width &&
      py < height &&
      tiles[py * width + px] !== 'wall'
    ) {
      const positioned: RunState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        },
      };
      const offered = step(positioned, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (offered.pendingShrineOffer !== undefined && offered.pendingShrineOffer !== null) {
        return offered;
      }
    }
  }
  throw new Error('Failed to step onto shrine');
}

function stepOntoSanctuary(state: RunState): RunState {
  const sanct = state.dungeon.sanctuaries?.find((s) => !s.used);
  if (sanct === undefined) {
    throw new Error('Expected unused sanctuary');
  }
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = sanct.pos.x - d.dx;
    const py = sanct.pos.y - d.dy;
    if (
      px >= 0 &&
      py >= 0 &&
      px < width &&
      py < height &&
      tiles[py * width + px] !== 'wall'
    ) {
      const positioned: RunState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
        },
      };
      const pending = step(positioned, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (pending.pendingSanctuaryId !== undefined) {
        return pending;
      }
    }
  }
  throw new Error('Failed to step onto sanctuary');
}

describe('R16 Save Anti-Tamper & Empty-Party Audit Fixes', () => {
  it('preserves strict src/sim/index.ts runtime exports (createRun, stateHash, step)', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  // ---------------------------------------------------------------------------
  // 4.2 [P1]: Boss-skip instant victory bypass
  // ---------------------------------------------------------------------------
  it('[4.2] rejects boss-floor save with stairsUnlocked: true while an unresolved boss remains, and accepts resolved boss floor', () => {
    const floor5 = descendToFloor(20261130, 5, { maxFloors: 5 });
    expect(floor5.dungeon.isBossFloor).toBe(true);
    expect(floor5.dungeon.stairsUnlocked).toBe(false);
    expect(floor5.dungeon.encounters.some((e) => e.tier === 'boss' && !e.resolved)).toBe(true);

    // Exploit 1: flip stairsUnlocked: true on Floor 5 while boss is still unresolved -> MUST reject!
    const storage1 = new MemoryStorage();
    writeHashValidRun(storage1, {
      ...floor5,
      dungeon: {
        ...floor5.dungeon,
        stairsUnlocked: true,
      },
    });
    expect(loadRunSave(storage1)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // Exploit 2: also flip isBossFloor: false while leaving unresolved boss + stairsUnlocked: true -> MUST reject!
    const storage2 = new MemoryStorage();
    writeHashValidRun(storage2, {
      ...floor5,
      dungeon: {
        ...floor5.dungeon,
        isBossFloor: false,
        stairsUnlocked: true,
      },
    });
    expect(loadRunSave(storage2)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // Legitimate: boss IS resolved and stairsUnlocked === true -> MUST accept!
    const storageOk = new MemoryStorage();
    const resolvedBossFloor5: RunState = {
      ...floor5,
      dungeon: {
        ...floor5.dungeon,
        stairsUnlocked: true,
        encounters: floor5.dungeon.encounters.map((e) =>
          e.tier === 'boss' ? { ...e, resolved: true } : e,
        ),
      },
    };
    expect(saveRunState(resolvedBossFloor5, storageOk, () => 1000).ok).toBe(true);
    expect(loadRunSave(storageOk).status).toBe('ok');
  });

  // ---------------------------------------------------------------------------
  // 4.3 [P1]: battle.pactFactors forgery bypasses (unknown speciesId + Turn-1 shield_broken/advantage_hits)
  // ---------------------------------------------------------------------------
  it('[4.3] rejects unknown speciesId in battle.enemies & party.members and blocks Turn-1 shield_broken & advantage_hits forgeries', () => {
    const floor3 = descendToFloor(20261130, 3, { maxFloors: 5 });
    const bossBattle = stepIntoEncounter(floor3, (e) => e.tier === 'boss');
    expect(bossBattle.battle?.turn).toBe(1);
    expect(bossBattle.battle?.isBoss).toBe(true);
    const bossEnemy = bossBattle.battle!.enemies[0]!;
    expect(bossEnemy.shield).toBeGreaterThan(0);

    const expectCorrupted = (mutated: RunState, label: string): void => {
      const storage = new MemoryStorage();
      writeHashValidRun(storage, mutated);
      expect(loadRunSave(storage).status, label).toBe('corrupted');
    };

    // 1a. Unknown speciesId in battle.enemies attempting to skip baseBp & bondCondition verification
    expectCorrupted(
      {
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemies: bossBattle.battle!.enemies.map((e, i) =>
            i === 0 ? { ...e, speciesId: 'forged_unknown_boss' } : e,
          ),
          pactFactors: {
            ...bossBattle.battle!.pactFactors,
            chanceBp: 9500,
            breakdown: {
              ...bossBattle.battle!.pactFactors.breakdown,
              baseBp: 9500,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      },
      'unknown enemy speciesId bypass',
    );

    // 1b. Starter fallback speciesId smuggled into battle.enemies -> MUST reject!
    expectCorrupted(
      {
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemies: bossBattle.battle!.enemies.map((e, i) =>
            i === 0 ? { ...e, speciesId: 'starter_echo' } : e,
          ),
        },
      },
      'starter_echo smuggled into battle.enemies',
    );

    // 1c. Unknown speciesId in party.members -> MUST reject!
    expectCorrupted(
      {
        ...floor3,
        party: {
          ...floor3.party,
          members: floor3.party.members.map((m, i) =>
            i === 0 ? { ...m, speciesId: 'forged_party_beast' } : m,
          ),
        },
      },
      'unknown party member speciesId',
    );

    // 1d. Genuine pure fallback starter party (starter_echo with empty skillIds) remains valid,
    //     while mixed real+fallback parties carrying non-empty skillIds are rejected (R20 Finding 4a).
    const fallbackPartyOk = createRun(20261130, {
      starterParty: [{ speciesId: 'starter_echo' }],
      maxFloors: 5,
    });
    const sFallback = new MemoryStorage();
    writeHashValidRun(sFallback, fallbackPartyOk);
    expect(loadRunSave(sFallback).status).toBe('ok');

    expectCorrupted(
      {
        ...floor3,
        party: {
          ...floor3.party,
          members: floor3.party.members.map((m, i) =>
            i === 0 ? { ...m, speciesId: 'starter_echo' } : m,
          ),
        },
      },
      'mixed party with starter_echo carrying non-empty skillIds',
    );

    // 2a. Turn-1 shield_broken forgery with omitted brokenEnemyUids (legacy fallback bypass) -> MUST reject!
    expectCorrupted(
      {
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemyShieldBroken: true,
          brokenEnemyUids: undefined,
          pactFactors: {
            ...bossBattle.battle!.pactFactors,
            conditionMet: true,
          },
        },
      },
      'Turn-1 shield_broken with omitted brokenEnemyUids',
    );

    // 2b. Turn-1 shield_broken forgery WITH explicit brokenEnemyUids while party has NO on_enter breaker -> MUST reject!
    expectCorrupted(
      {
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemyShieldBroken: true,
          brokenEnemyUids: [bossEnemy.uid],
          pactFactors: {
            ...bossBattle.battle!.pactFactors,
            conditionMet: true,
          },
        },
      },
      'Turn-1 shield_broken with explicit brokenEnemyUids and no on_enter breaker',
    );

    // 2c. Turn-1 shield_broken forgery WITH explicit brokenEnemyUids & on_enter breaker party while boss still has shield > 0 -> MUST reject!
    const forgeFloor3 = descendToFloor(20261130, 3, {
      starterParty: [{ speciesId: 'ember_forge' }],
      maxFloors: 5,
    });
    const forgeBossBattle = stepIntoEncounter(forgeFloor3, (e) => e.tier === 'boss');
    const forgeBoss = forgeBossBattle.battle!.enemies[0]!;
    if (forgeBoss.shield > 0) {
      expectCorrupted(
        {
          ...forgeBossBattle,
          battle: {
            ...forgeBossBattle.battle!,
            enemyShieldBroken: true,
            brokenEnemyUids: [forgeBoss.uid],
            pactFactors: {
              ...forgeBossBattle.battle!.pactFactors,
              conditionMet: true,
            },
          },
        },
        'Turn-1 shield_broken with explicit brokenEnemyUids while boss shield > 0',
      );
    }

    // 3a. Turn-1 advantage_hits forgery with omitted enemyAdvantageHitsByUid (enemyAdvantageHits: 99) -> MUST reject!
    expectCorrupted(
      {
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemyAdvantageHits: 99,
          enemyAdvantageHitsByUid: undefined,
        },
      },
      'Turn-1 enemyAdvantageHits: 99 with omitted enemyAdvantageHitsByUid',
    );

    // 3b. Turn-1 advantage_hits: 99 even WITH explicit enemyAdvantageHitsByUid -> MUST reject!
    expectCorrupted(
      {
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemyAdvantageHits: 99,
          enemyAdvantageHitsByUid: { [bossEnemy.uid]: 99 },
        },
      },
      'Turn-1 enemyAdvantageHits: 99 with explicit enemyAdvantageHitsByUid',
    );

    // 3c. Turn-1 advantage_hits: 2 forged onto echo_chime (bondCondition: advantage_hits 2) with non-on_enter party -> MUST reject!
    const f1Run = createRun(20261130, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const f1Battle = stepIntoEncounter(f1Run);
    const echoChimeSpec = CONTENT_PACK.species.find((s) => s.id === 'echo_chime')!;
    const chimeUid = f1Battle.battle!.enemies[0]!.uid;
    const forgedChimeEnemy: CreatureInstance = {
      ...f1Battle.battle!.enemies[0]!,
      speciesId: 'echo_chime',
      element: echoChimeSpec.element,
      clan: echoChimeSpec.clan,
      weakness: 0,
      hostility: echoChimeSpec.baseHostility,
      skillIds: [...echoChimeSpec.skillIds],
    };
    const chimeBaseBp = echoChimeSpec.basePactBp ?? 2500;
    const chimeHostility = f1Battle.floorHostility + forgedChimeEnemy.hostility;
    expectCorrupted(
      {
        ...f1Battle,
        battle: {
          ...f1Battle.battle!,
          turn: 1,
          enemies: [forgedChimeEnemy, ...f1Battle.battle!.enemies.slice(1)],
          enemyAdvantageHits: 2,
          enemyAdvantageHitsByUid: { [chimeUid]: 2 },
          pactTargetUid: chimeUid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: chimeHostility,
            chanceBp: Math.max(500, Math.min(9500, chimeBaseBp - chimeHostility * 50)),
            breakdown: {
              baseBp: chimeBaseBp,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: chimeHostility * 50,
            },
            bondCondition: echoChimeSpec.bondCondition ?? null,
            conditionMet: true,
          },
        },
      },
      'Turn-1 advantage_hits=2 forged on echo_chime without on_enter advantage skill',
    );

    // Legitimate Turn-1 battle with echo_bamboo (on_enter wood > earth 2 hits) breaking/hitting earth enemy MUST load ok!
    const bambooRun = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_bamboo' }],
      content: CONTENT_PACK,
    });
    const bambooBattle = stepIntoEncounter(bambooRun);
    const sBamboo = new MemoryStorage();
    expect(saveRunState(bambooBattle, sBamboo, () => 2000).ok).toBe(true);
    expect(loadRunSave(sBamboo).status).toBe('ok');
  });

  // ---------------------------------------------------------------------------
  // 4.4 [P1]: isValidPendingShrineOffer unknown relic IDs & remote shrine position
  // ---------------------------------------------------------------------------
  it('[4.4] rejects pendingShrineOffer with unknown relic IDs or when playerPos !== matchedShrine.pos', () => {
    const start = createRun(881234, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    const pending = stepOntoShrine(start);
    const offer = pending.pendingShrineOffer!;
    const shrine = pending.dungeon.shrines.find((s) => s.id === offer.shrineId)!;

    // Legitimate save while standing on shrine loads ok
    const sOk = new MemoryStorage();
    expect(saveRunState(pending, sOk, () => 1000).ok).toBe(true);
    expect(loadRunSave(sOk).status).toBe('ok');

    // 1. Unknown/forged relic ID in pendingShrineOffer.relicIds -> MUST reject!
    const sUnknownRelic = new MemoryStorage();
    writeHashValidRun(sUnknownRelic, {
      ...pending,
      pendingShrineOffer: {
        shrineId: offer.shrineId,
        relicIds: ['relic_forged_god_mode'],
      },
    });
    expect(loadRunSave(sUnknownRelic)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 2. Remote shrine re-open (playerPos !== matchedShrine.pos, even on another visible floor tile) -> MUST reject!
    const { width, height, tiles } = pending.dungeon;
    let remotePos: { x: number; y: number } | null = null;
    for (const d of DIRS) {
      const nx = shrine.pos.x + d.dx;
      const ny = shrine.pos.y + d.dy;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < width &&
        ny < height &&
        tiles[ny * width + nx] !== 'wall' &&
        pending.dungeon.visible[ny * width + nx] === true
      ) {
        remotePos = { x: nx, y: ny };
        break;
      }
    }
    expect(remotePos).not.toBeNull();
    const sRemote = new MemoryStorage();
    writeHashValidRun(sRemote, {
      ...pending,
      dungeon: {
        ...pending.dungeon,
        playerPos: remotePos!,
      },
    });
    expect(loadRunSave(sRemote)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  // ---------------------------------------------------------------------------
  // 4.5 [P1]: loadMetaSave forged codex (pactedCount > seenCount), unknown discoveredAffixes & unknown unlockedRelicIds
  // ---------------------------------------------------------------------------
  it('[4.5] rejects pactedCount > seenCount, unknown discoveredAffixes, and unknown unlockedRelicIds in loadMetaSave/loadRunSave while honoring custom content', () => {
    const storage = new MemoryStorage();
    const baseMeta = createDefaultMetaProgress();
    expect(saveMetaProgress(baseMeta, storage, () => 1000).ok).toBe(true);
    const saved = JSON.parse(storage.getItem(META_STORAGE_KEY)!) as MetaSavePayload;

    const writeSignedV2 = (overrides: Partial<MetaSavePayload>): void => {
      const next: MetaSavePayload = { ...saved, ...overrides };
      storage.setItem(
        META_STORAGE_KEY,
        JSON.stringify({ ...next, metaHash: computeMetaHash(next) }),
      );
    };

    // 1. pactedCount > seenCount (e.g. pactedCount: 3, seenCount: 1) -> MUST reject!
    writeSignedV2({
      codex: {
        entries: {
          echo_eave: {
            speciesId: 'echo_eave',
            seenCount: 1,
            pactedCount: 3,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: Math.floor(1000 / CONTENT_PACK.species.length),
      },
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // 2. Unknown discoveredAffixes -> MUST reject!
    writeSignedV2({
      codex: {
        entries: {
          echo_eave: {
            speciesId: 'echo_eave',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: ['affix_forged_cheat'],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: Math.floor(1000 / CONTENT_PACK.species.length),
      },
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // 3. Unknown unlockedRelicIds -> MUST reject!
    writeSignedV2({
      unlockedRelicIds: ['relic_forged_cheat'],
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // 4. Custom ContentPack with custom affix & relic IDs passes cleanly when options.content is provided!
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      affixes: [
        ...CONTENT_PACK.affixes,
        {
          id: 'affix_custom_dlc',
          name: '异谱新词',
          description: '自定义扩展词缀',
          rarity: 'common',
          statMod: { hpFlat: 2 },
        },
      ],
      relics: [
        ...CONTENT_PACK.relics,
        {
          id: 'relic_custom_dlc',
          name: '异谱新物',
          description: '自定义扩展遗物',
          rarity: 'common',
          category: 'dungeon',
          synergyTags: ['custom'],
          upsideSummary: '扩展测试',
          downsideSummary: '无',
          effects: [],
        },
      ],
    };
    const customMeta = {
      ...baseMeta,
      codex: {
        entries: {
          echo_eave: {
            speciesId: 'echo_eave',
            seenCount: 2,
            pactedCount: 2,
            discoveredAffixes: ['affix_custom_dlc'],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: customPack.species.length,
        globalBonusBp: Math.floor(1000 / customPack.species.length),
      },
      unlockedRelicIds: ['relic_custom_dlc'],
    };
    expect(saveMetaProgress(customMeta, storage, () => 2000, { content: customPack }).ok).toBe(true);
    expect(loadMetaSave(storage, { content: customPack }).status).toBe('ok');
    // Without customPack, default CONTENT_PACK rejects the unknown custom IDs
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // 5. Monotonic codex helpers (cloneCodexWithStarters & mergeCodexMonotonic) guarantee pactedCount <= seenCount
    const dirtyCodex = {
      entries: {
        echo_eave: {
          speciesId: 'echo_eave',
          seenCount: 1,
          pactedCount: 4,
          discoveredAffixes: [],
        },
      },
      pactedSpeciesCount: 1,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: Math.floor(1000 / CONTENT_PACK.species.length),
    };
    const mergedClean = mergeCodexMonotonic(undefined, dirtyCodex);
    expect(mergedClean.entries['echo_eave']?.seenCount).toBe(4);
    expect(mergedClean.entries['echo_eave']?.pactedCount).toBe(4);

    const runFromDirtyCodex = createRun(999, {
      starterParty: [{ speciesId: 'echo_eave' }],
      codex: dirtyCodex,
      content: CONTENT_PACK,
    });
    expect(runFromDirtyCodex.codex.entries['echo_eave']?.seenCount).toBeGreaterThanOrEqual(
      runFromDirtyCodex.codex.entries['echo_eave']?.pactedCount ?? 0,
    );

    // 6. loadRunSave ALSO rejects pactedCount > seenCount and unknown discoveredAffixes inside RunState.codex
    const sRunBadCount = new MemoryStorage();
    writeHashValidRun(sRunBadCount, {
      ...runFromDirtyCodex,
      codex: dirtyCodex,
    });
    expect(loadRunSave(sRunBadCount)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const sRunBadAffix = new MemoryStorage();
    writeHashValidRun(sRunBadAffix, {
      ...runFromDirtyCodex,
      codex: {
        ...runFromDirtyCodex.codex,
        entries: {
          ...runFromDirtyCodex.codex.entries,
          echo_eave: {
            speciesId: 'echo_eave',
            seenCount: 4,
            pactedCount: 4,
            discoveredAffixes: ['affix_forged_run_cheat'],
          },
        },
      },
    });
    expect(loadRunSave(sRunBadAffix)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  // ---------------------------------------------------------------------------
  // 4.6 [P2]: pendingSanctuaryId player-tile visibility bypass
  // ---------------------------------------------------------------------------
  it('[4.6] rejects pendingSanctuaryId save when playerPos tile is not visible or not explored', () => {
    const floor2 = descendToFloor(606060, 2, { sanctuaryMode: true });
    const pending = stepOntoSanctuary(floor2);
    const { width, playerPos } = pending.dungeon;
    const pIdx = playerPos.y * width + playerPos.x;
    expect(pending.dungeon.visible[pIdx]).toBe(true);
    expect(pending.dungeon.explored[pIdx]).toBe(true);

    // Legitimate pendingSanctuaryId save loads ok
    const sOk = new MemoryStorage();
    expect(saveRunState(pending, sOk, () => 1000).ok).toBe(true);
    expect(loadRunSave(sOk).status).toBe('ok');

    // Forged visible[playerPos] === false while pendingSanctuaryId is set -> MUST reject!
    const badVisible = [...pending.dungeon.visible];
    badVisible[pIdx] = false;
    const sHiddenVis = new MemoryStorage();
    writeHashValidRun(sHiddenVis, {
      ...pending,
      dungeon: {
        ...pending.dungeon,
        visible: badVisible,
      },
    });
    expect(loadRunSave(sHiddenVis)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // Forged visible[playerPos] === false AND explored[playerPos] === false -> MUST reject!
    const badExplored = [...pending.dungeon.explored];
    badExplored[pIdx] = false;
    const sHiddenBoth = new MemoryStorage();
    writeHashValidRun(sHiddenBoth, {
      ...pending,
      dungeon: {
        ...pending.dungeon,
        visible: badVisible,
        explored: badExplored,
      },
    });
    expect(loadRunSave(sHiddenBoth)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
  });

  // ---------------------------------------------------------------------------
  // 4.7 [P2]: Remaining isValidRunStateShape schema hardening
  // ---------------------------------------------------------------------------
  it('[4.7] rejects duplicate/unknown statuses, empty skillIds, spd=0, empty rooms, unknown difficultyId/startingRelicIds, and unknown intent skillId', () => {
    const exploreRun = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const battleRun = stepIntoEncounter(exploreRun);

    const expectCorrupted = (mutated: unknown, label: string): void => {
      const storage = new MemoryStorage();
      writeHashValidRun(storage, mutated);
      expect(loadRunSave(storage).status, label).toBe('corrupted');
    };

    // 1. Duplicate status IDs in CreatureInstance.statuses
    expectCorrupted(
      {
        ...battleRun,
        party: {
          ...battleRun.party,
          members: battleRun.party.members.map((m, i) =>
            i === 0
              ? {
                  ...m,
                  statuses: [
                    { id: 'corrode', stacks: 2, duration: 0 },
                    { id: 'corrode', stacks: 3, duration: 0 },
                  ],
                }
              : m,
          ),
        },
      },
      'duplicate status IDs',
    );

    // 2. Unknown status ID in CreatureInstance.statuses
    expectCorrupted(
      {
        ...battleRun,
        party: {
          ...battleRun.party,
          members: battleRun.party.members.map((m, i) =>
            i === 0
              ? { ...m, statuses: [{ id: 'forged_invulnerable', stacks: 1, duration: 1 }] }
              : m,
          ),
        },
      },
      'unknown status ID',
    );

    // 3. Empty CreatureInstance.skillIds
    expectCorrupted(
      {
        ...exploreRun,
        party: {
          ...exploreRun.party,
          members: exploreRun.party.members.map((m, i) => (i === 0 ? { ...m, skillIds: [] } : m)),
        },
      },
      'empty skillIds',
    );

    // 4. CreatureInstance.spd === 0
    expectCorrupted(
      {
        ...exploreRun,
        party: {
          ...exploreRun.party,
          members: exploreRun.party.members.map((m, i) => (i === 0 ? { ...m, spd: 0 } : m)),
        },
      },
      'spd === 0',
    );

    // 5. Empty dungeon.rooms
    expectCorrupted(
      {
        ...exploreRun,
        dungeon: { ...exploreRun.dungeon, rooms: [] },
      },
      'empty dungeon.rooms',
    );

    // 6. Unknown RunState.difficultyId
    expectCorrupted({ ...exploreRun, difficultyId: 'forged_easy_mode' }, 'unknown difficultyId');

    // 7. Unknown RunState.startingRelicIds
    expectCorrupted(
      { ...exploreRun, startingRelicIds: ['relic_forged_cheat'] },
      'unknown startingRelicIds',
    );

    // 8. Unknown battle.enemyIntents[].skillId
    expectCorrupted(
      {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          enemyIntents: battleRun.battle!.enemyIntents.map((intent, i) =>
            i === 0 ? { ...intent, skillId: 'forged_skill_xyz' } : intent,
          ),
        },
      },
      'unknown enemyIntent skillId',
    );

    // Legitimate 'basic_strike' enemyIntent skillId MUST still be accepted
    const sBasic = new MemoryStorage();
    writeHashValidRun(sBasic, {
      ...battleRun,
      battle: {
        ...battleRun.battle!,
        enemyIntents: battleRun.battle!.enemyIntents.map((intent, i) =>
          i === 0 ? { ...intent, skillId: 'basic_strike' } : intent,
        ),
      },
    });
    expect(loadRunSave(sBasic).status).toBe('ok');
  });

  // ---------------------------------------------------------------------------
  // 4.1 [P2]: Empty party / 0-living-member explore descend-to-victory & encounter guard
  // ---------------------------------------------------------------------------
  it('[4.1] prevents empty or all-fainted party from descending to victory, prevents duplicate phase_changed on encounter entry, and rejects empty party in saveRunState', () => {
    const base = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 1,
      content: CONTENT_PACK,
    });

    const emptyPartyOnFinalStairs: RunState = {
      ...base,
      party: { ...base.party, members: [], activeIndex: 0 },
      dungeon: {
        ...base.dungeon,
        playerPos: { ...base.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    };
    const allFaintedOnFinalStairs: RunState = {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m) => ({ ...m, hp: 0 })),
        activeIndex: 0,
      },
      dungeon: {
        ...base.dungeon,
        playerPos: { ...base.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    };

    // 1. Empty / all-fainted party CANNOT descend or interact on final stairs to reach victory!
    for (const badState of [emptyPartyOnFinalStairs, allFaintedOnFinalStairs]) {
      for (const input of [{ type: 'descend' } as const, { type: 'interact' } as const]) {
        const res = step(badState, input, CONTENT_PACK);
        expect(res.phase).toBe('gameover');
        expect(res.phase).not.toBe('victory');
        expect(res.battle).toBeNull();
        expect(res.stats.deathCause).toBe('party_defeated');
        expect(res.stats.deathFloor).toBe(badState.floor);
        expect(res.lastEvents).toEqual([
          { type: 'phase_changed', from: 'explore', to: 'gameover' },
        ]);
      }
    }

    // 2. Empty party stepping into an encounter emits single explore -> gameover phase_changed (NO explore -> battle -> gameover duplicate!)
    const floor1Multi = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const enc = floor1Multi.dungeon.encounters.find((e) => !e.resolved)!;
    const { width, height, tiles } = floor1Multi.dungeon;
    let adjPos: { x: number; y: number } | null = null;
    let enterDir: Direction = 'right';
    for (const d of DIRS) {
      const px = enc.pos.x - d.dx;
      const py = enc.pos.y - d.dy;
      if (px >= 0 && py >= 0 && px < width && py < height && tiles[py * width + px] !== 'wall') {
        adjPos = { x: px, y: py };
        enterDir = d.dir;
        break;
      }
    }
    expect(adjPos).not.toBeNull();
    const emptyAdjState: RunState = {
      ...floor1Multi,
      party: { ...floor1Multi.party, members: [], activeIndex: 0 },
      dungeon: {
        ...floor1Multi.dungeon,
        playerPos: adjPos!,
        encounters: floor1Multi.dungeon.encounters.map((e) =>
          e.id === enc.id ? e : { ...e, resolved: true },
        ),
      },
    };
    const bumped = step(emptyAdjState, { type: 'move', dir: enterDir }, CONTENT_PACK);
    expect(bumped.phase).toBe('gameover');
    expect(bumped.battle).toBeNull();
    expect(bumped.stats.deathCause).toBe('party_defeated');
    const phaseChanges = bumped.lastEvents.filter((ev) => ev.type === 'phase_changed');
    expect(phaseChanges).toEqual([{ type: 'phase_changed', from: 'explore', to: 'gameover' }]);

    // 3. R33 non-destructive save-protection upgrade:
    //    - Malformed empty-party states (`party.members = []`) are rejected with `invalid_run_fields`
    //      WITHOUT destroying an existing valid run save.
    //    - Structurally valid all-fainted or terminal (`gameover`) states return `invalid_phase`
    //      and clear the stale run slot so dead/finished runs cannot resurrect.
    const storage = new MemoryStorage();
    expect(saveRunState(base, storage, () => 1000).ok).toBe(true);
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(true);

    expect(saveRunState(emptyPartyOnFinalStairs, storage, () => 2000)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(true);

    const allFaintedStructurallyValid: RunState = {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m) => ({ ...m, hp: 0 })),
        activeIndex: 0,
      },
    };
    expect(saveRunState(allFaintedStructurallyValid, storage, () => 4000)).toEqual({
      ok: false,
      reason: 'invalid_phase',
    });
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);

    expect(saveRunState(base, storage, () => 5000).ok).toBe(true);
    const genuineGameover: RunState = {
      ...allFaintedStructurallyValid,
      phase: 'gameover',
      battle: null,
      stats: {
        ...allFaintedStructurallyValid.stats,
        deathFloor: 1,
        deathCause: 'party_defeated',
      },
    };
    expect(saveRunState(genuineGameover, storage, () => 6000)).toEqual({
      ok: false,
      reason: 'invalid_phase',
    });
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);
  });
});
