import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  settleRunToMeta,
  type MetaProgress,
} from '../src/save/progression';
import {
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  commitSettledRunToStorage,
  computeMetaHash,
  hasNewRelics,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  parseBootQuery,
  resolveBootPlan,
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
  type CodexEntry,
  type CodexSnapshot,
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

class QuotaLimitedStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public setCalls = 0;
  public removeCalls = 0;

  public constructor(private readonly maxTotalChars: number) {}

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.setCalls += 1;
    let total = value.length;
    for (const [existingKey, existingValue] of this.store.entries()) {
      if (existingKey !== key) {
        total += existingValue.length;
      }
    }
    if (total > this.maxTotalChars) {
      throw new Error('QuotaExceededError');
    }
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.removeCalls += 1;
    this.store.delete(key);
  }
}

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function writeHashValidRun(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796200000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function buildCodexFromPacted(
  pactedSpeciesIds: readonly string[],
  totalSpeciesCount = CONTENT_PACK.species.length,
): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  for (const speciesId of pactedSpeciesIds) {
    entries[speciesId] = {
      speciesId,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const pactedCount = Object.keys(entries).length;
  const total = Math.max(totalSpeciesCount, pactedCount);
  return {
    entries,
    pactedSpeciesCount: pactedCount,
    totalSpeciesCount: total,
    globalBonusBp: total > 0 ? Math.min(1000, Math.floor((pactedCount * 1000) / total)) : 0,
  };
}

function findAdjacentMove(
  state: RunState,
  target: { readonly x: number; readonly y: number },
): { readonly pos: { readonly x: number; readonly y: number }; readonly dir: Direction } {
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px >= 0 && py >= 0 && px < width && py < height && tiles[py * width + px] !== 'wall') {
      return { pos: { x: px, y: py }, dir: d.dir };
    }
  }
  throw new Error(`No walkable tile adjacent to (${target.x}, ${target.y})`);
}

function findOpenNeighbor(
  state: RunState,
): { readonly pos: { readonly x: number; readonly y: number }; readonly dir: Direction } {
  const { width, height, tiles, playerPos } = state.dungeon;
  for (const d of DIRS) {
    const nx = playerPos.x + d.dx;
    const ny = playerPos.y + d.dy;
    if (nx >= 0 && ny >= 0 && nx < width && ny < height && tiles[ny * width + nx] !== 'wall') {
      return { pos: { x: nx, y: ny }, dir: d.dir };
    }
  }
  throw new Error('Expected open neighbor next to playerPos');
}

function computePreR18RawMetaHash(payload: Omit<MetaSavePayload, 'savedAt' | 'metaHash'>): string {
  // Independent FNV-1a 64-bit canonical encoder matching pre-R18 raw unlockedRelicIds order
  const FNV_OFFSET = 0xcbf29ce484222325n;
  const FNV_PRIME = 0x100000001b3n;
  const FNV_MASK = 0xffffffffffffffffn;
  let hash = FNV_OFFSET;
  const updateByte = (b: number): void => {
    hash = ((hash ^ BigInt(b & 0xff)) * FNV_PRIME) & FNV_MASK;
  };
  const updateAscii = (s: string): void => {
    for (let i = 0; i < s.length; i += 1) updateByte(s.charCodeAt(i) & 0xff);
  };
  const updateUtf16 = (s: string): void => {
    for (let i = 0; i < s.length; i += 1) {
      const code = s.charCodeAt(i);
      updateByte(code & 0xff);
      updateByte((code >>> 8) & 0xff);
    }
  };
  const feed = (val: unknown): void => {
    if (val === null) {
      updateAscii('N;');
      return;
    }
    switch (typeof val) {
      case 'undefined':
        updateAscii('U;');
        return;
      case 'boolean':
        updateAscii(val ? 'B1;' : 'B0;');
        return;
      case 'number': {
        const norm = !Number.isFinite(val) || Object.is(val, -0) ? 0 : val;
        updateAscii(`D${String(norm)};`);
        return;
      }
      case 'string':
        updateAscii(`S${String(val.length)}:`);
        updateUtf16(val);
        updateAscii(';');
        return;
      case 'object': {
        if (Array.isArray(val)) {
          updateAscii(`A${String(val.length)}[`);
          for (let i = 0; i < val.length; i += 1) {
            feed(val[i]);
            updateAscii(',');
          }
          updateAscii(']');
          return;
        }
        const rec = val as Record<string, unknown>;
        const keys = Object.keys(rec)
          .filter((k) => Object.prototype.hasOwnProperty.call(rec, k) && rec[k] !== undefined)
          .sort((a, b) => (a === b ? 0 : a < b ? -1 : 1));
        updateAscii(`O${String(keys.length)}{`);
        for (const k of keys) {
          updateAscii(`K${String(k.length)}:`);
          updateUtf16(k);
          updateAscii('=');
          feed(rec[k]);
          updateAscii(',');
        }
        updateAscii('}');
        return;
      }
      default:
        updateAscii('X;');
        return;
    }
  };
  feed({
    schemaVersion: META_SCHEMA_VERSION,
    codex: payload.codex,
    unlockedRelicIds: payload.unlockedRelicIds,
    bestFloor: payload.bestFloor,
    runsCompleted: payload.runsCompleted,
    runsAttempted: payload.runsAttempted,
    unlockedStarterIds: payload.unlockedStarterIds,
    unlockedStartingRelicIds: payload.unlockedStartingRelicIds,
    unlockedDifficultyIds: payload.unlockedDifficultyIds,
    unlockedRuleIds: payload.unlockedRuleIds,
    selectedStarterIds: payload.selectedStarterIds,
    selectedStartingRelicId: payload.selectedStartingRelicId,
    selectedDifficultyId: payload.selectedDifficultyId,
    lastRunSummary: payload.lastRunSummary,
    lastRunUnlocks: payload.lastRunUnlocks,
  });
  return hash.toString(16).padStart(16, '0');
}

describe('R18 Sim & Save Audit P0/P1 Fixes', () => {
  it('preserves strict src/sim/index.ts runtime exports [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  // ---------------------------------------------------------------------------
  // [P0-1] Cross-slot unlock bypass in isValidRunStateShape & resolveBootPlan
  // ---------------------------------------------------------------------------
  it('[P0-1] restricts startingRelicIds to unlockable starting_relic pool and blocks cross-slot unlock bypass in resolveBootPlan', () => {
    const storage = new MemoryStorage();

    // 1. Non-starting-pool shrine relic (relic_corrode_censer, relic_shadow_compass) MUST be rejected in startingRelicIds
    //    even when owned in state.relics with a valid stateHash!
    const shrineOnlyStartingRun = createRun(81001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      startingRelicIds: ['relic_corrode_censer'],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    writeHashValidRun(storage, shrineOnlyStartingRun);
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // Valid starting_relic pool ID still passes loadRunSave shape validation
    const validStartingRelicRun = createRun(81002, {
      starterParty: [{ speciesId: 'echo_eave' }],
      startingRelicIds: ['relic_obsidian_jade'],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(validStartingRelicRun, storage, () => 1796200001000).ok).toBe(true);
    const loadedObsidianRun = loadRunSave(storage);
    expect(loadedObsidianRun.status).toBe('ok');

    // 2. Cross-slot bypass #1: 0-clear / 3-bound valid meta + forged run with locked startingRelicIds ['relic_obsidian_jade']
    const lockedMeta: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: buildCodexFromPacted(['echo_eave', 'corrode_moss', 'ember_candle']),
      bestFloor: 2,
      runsCompleted: 0,
      runsAttempted: 1,
    };
    expect(saveMetaProgress(lockedMeta, storage, () => 1796200002000).ok).toBe(true);
    const metaRawBefore = storage.getItem(META_STORAGE_KEY)!;
    const loadedLockedMeta = loadMetaSave(storage);
    expect(loadedLockedMeta.status).toBe('ok');

    const defaults = {
      defaultSeed: 9001,
      defaultFloors: 5,
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
      storage,
    };

    const blockedRelicPlan = resolveBootPlan(
      parseBootQuery(''),
      loadedLockedMeta,
      loadedObsidianRun,
      defaults,
    );
    expect(blockedRelicPlan.mode).toBe('fresh');
    expect(blockedRelicPlan.resumedState).toBeNull();
    expect(blockedRelicPlan.notice).toBe('run_degraded');
    expect(blockedRelicPlan.metaLoaded).toBe(true);
    expect(blockedRelicPlan.initialCodex?.pactedSpeciesCount).toBe(3);
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(META_STORAGE_KEY)).toBe(metaRawBefore);

    // 3. Cross-slot bypass #2: 0-clear valid meta + forged run with locked difficultyId 'abyssal' (even under ?resume=1!)
    const lockedAbyssalRun = createRun(81003, {
      starterParty: [{ speciesId: 'echo_eave' }],
      difficultyId: 'abyssal',
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(lockedAbyssalRun, storage, () => 1796200003000).ok).toBe(true);
    const loadedAbyssalRun = loadRunSave(storage);
    expect(loadedAbyssalRun.status).toBe('ok');

    const blockedForcePlan = resolveBootPlan(
      parseBootQuery('?resume=1'),
      loadedLockedMeta,
      loadedAbyssalRun,
      defaults,
    );
    expect(blockedForcePlan.mode).toBe('fresh');
    expect(blockedForcePlan.resumedState).toBeNull();
    expect(blockedForcePlan.notice).toBe('run_degraded');
    expect(blockedForcePlan.metaLoaded).toBe(true);
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(META_STORAGE_KEY)).toBe(metaRawBefore);

    // 4. Cross-slot bypass #3: EMPTY meta + run claiming difficultyId 'ashen' or startingRelicIds ['relic_night_lantern']
    const emptyStorage = new MemoryStorage();
    const lockedAshenRun = createRun(81004, {
      starterParty: [{ speciesId: 'echo_eave' }],
      difficultyId: 'ashen',
      startingRelicIds: ['relic_night_lantern'],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(lockedAshenRun, emptyStorage, () => 1796200004000).ok).toBe(true);
    const loadedAshenRun = loadRunSave(emptyStorage);
    expect(loadedAshenRun.status).toBe('ok');

    const emptyMetaPlan = resolveBootPlan(
      parseBootQuery(''),
      { status: 'empty', reason: 'not_found' },
      loadedAshenRun,
      { ...defaults, storage: emptyStorage },
    );
    expect(emptyMetaPlan.mode).toBe('fresh');
    expect(emptyMetaPlan.resumedState).toBeNull();
    expect(emptyMetaPlan.notice).toBe('run_degraded');
    expect(emptyMetaPlan.metaLoaded).toBe(false);
    expect(emptyStorage.getItem(RUN_STORAGE_KEY)).toBeNull();

    // 5. Legitimate unlocked meta (12 bound + 1 clear -> ashen & relic_night_lantern unlocked) resumes cleanly!
    const unlockedStorage = new MemoryStorage();
    const unlockedMeta: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: buildCodexFromPacted(CONTENT_PACK.species.slice(0, 12).map((s) => s.id)),
      bestFloor: 5,
      runsCompleted: 1,
      runsAttempted: 2,
    };
    expect(saveMetaProgress(unlockedMeta, unlockedStorage, () => 1796200005000).ok).toBe(true);
    expect(saveRunState(lockedAshenRun, unlockedStorage, () => 1796200005000).ok).toBe(true);

    const legitResumePlan = resolveBootPlan(
      parseBootQuery(''),
      loadMetaSave(unlockedStorage),
      loadRunSave(unlockedStorage),
      { ...defaults, storage: unlockedStorage },
    );
    expect(legitResumePlan.mode).toBe('resume');
    expect(legitResumePlan.notice).toBe('resumed');
    expect(legitResumePlan.resumedState?.difficultyId).toBe('ashen');
    expect(legitResumePlan.resumedState?.startingRelicIds).toEqual(['relic_night_lantern']);
    expect(unlockedStorage.getItem(RUN_STORAGE_KEY)).not.toBeNull();
  });

  // ---------------------------------------------------------------------------
  // [P0-2] saveMetaProgress & normalizePrevMetaForNonTerminal TypeError guard & write-wide/read-strict protection
  // ---------------------------------------------------------------------------
  it('[P0-2] guards non-array unlockedRelicIds without TypeError and prevents saveMetaProgress from overwriting valid storage with unloadable meta', () => {
    const storage = new MemoryStorage();
    const validMeta: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: buildCodexFromPacted(['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele']),
      unlockedRelicIds: ['relic_night_lantern'],
      bestFloor: 3,
      runsCompleted: 0,
      runsAttempted: 2,
    };
    expect(saveMetaProgress(validMeta, storage, () => 1796200010000).ok).toBe(true);
    const validRawBefore = storage.getItem(META_STORAGE_KEY)!;

    // 1. Non-array unlockedRelicIds (null / undefined / number / object) MUST NOT throw in saveMetaProgress,
    //    settleRunToMeta (non-terminal & terminal), mergeMetaFromRun, buildHubRunLoadout, or hasNewRelics
    const activeExplore = createRun(82001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const terminalVictory: RunState = {
      ...activeExplore,
      phase: 'victory',
      floor: 5,
      maxFloors: 5,
      stats: { ...activeExplore.stats, maxFloorReached: 5 },
    };

    for (const badRelics of [null, undefined, 42, 'relic_night_lantern', { a: 1 }]) {
      const malformedRelicsMeta = {
        ...validMeta,
        unlockedRelicIds: badRelics as unknown as readonly string[],
      };
      const scratchStorage = new MemoryStorage();
      expect(() => saveMetaProgress(malformedRelicsMeta, scratchStorage, () => 1796200011000)).not.toThrow();
      expect(loadMetaSave(scratchStorage).status).toBe('ok');

      expect(() => settleRunToMeta(malformedRelicsMeta, activeExplore, CONTENT_PACK)).not.toThrow();
      expect(() => settleRunToMeta(malformedRelicsMeta, terminalVictory, CONTENT_PACK)).not.toThrow();
      expect(() => mergeMetaFromRun(malformedRelicsMeta, activeExplore)).not.toThrow();
      expect(() => buildHubRunLoadout(malformedRelicsMeta, CONTENT_PACK)).not.toThrow();
      expect(() => hasNewRelics(malformedRelicsMeta, activeExplore)).not.toThrow();
    }

    // 2. Unsanitizable / invalid meta (totalSpeciesCount: 0, NaN, < 19, codex: null, entries: null)
    //    MUST return { ok: false, reason: 'invalid_meta_fields' } and NEVER overwrite valid storage!
    const invalidWriteCases: readonly { readonly label: string; readonly meta: MetaProgress }[] = [
      {
        label: 'totalSpeciesCount: 0',
        meta: {
          ...validMeta,
          codex: { ...validMeta.codex, totalSpeciesCount: 0 },
        },
      },
      {
        label: 'totalSpeciesCount: NaN',
        meta: {
          ...validMeta,
          codex: { ...validMeta.codex, totalSpeciesCount: Number.NaN },
        },
      },
      {
        label: 'totalSpeciesCount: 5 (< MIN_VALID_CODEX_TOTAL_SPECIES)',
        meta: {
          ...validMeta,
          codex: { ...validMeta.codex, totalSpeciesCount: 5 },
        },
      },
      {
        label: 'codex: null',
        meta: {
          ...validMeta,
          codex: null as unknown as CodexSnapshot,
        },
      },
      {
        label: 'entries: null',
        meta: {
          ...validMeta,
          codex: {
            entries: null as unknown as Record<string, CodexEntry>,
            pactedSpeciesCount: 0,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 0,
          },
        },
      },
    ];

    for (const tc of invalidWriteCases) {
      const writeRes = saveMetaProgress(tc.meta, storage, () => 1796200012000);
      expect(writeRes, tc.label).toEqual({ ok: false, reason: 'invalid_meta_fields' });
      expect(storage.getItem(META_STORAGE_KEY), `${tc.label}: preserved prior valid meta`).toBe(
        validRawBefore,
      );
      expect(loadMetaSave(storage).status, `${tc.label}: prior valid meta still loadable`).toBe(
        'ok',
      );
    }

    // 3. Sanitizable dirty IDs (unknown unlockedRelicIds, unknown species in codex, unknown discoveredAffixes,
    //    pactedCount > seenCount) are filtered cleanly on save so loadMetaSave ALWAYS succeeds!
    const dirtyIdsStorage = new MemoryStorage();
    const dirtyIdsMeta: MetaProgress = {
      ...validMeta,
      unlockedRelicIds: ['relic_unknown_ghost', 'relic_night_lantern', 'relic_deleted_old'],
      codex: {
        entries: {
          echo_eave: {
            speciesId: 'echo_eave',
            seenCount: 1,
            pactedCount: 3,
            discoveredAffixes: ['affix_sharp_fang', 'affix_nonexistent_bug'],
          },
          ghost_unknown_species: {
            speciesId: 'ghost_unknown_species',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: 2,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 41,
      },
    };
    expect(saveMetaProgress(dirtyIdsMeta, dirtyIdsStorage, () => 1796200013000).ok).toBe(true);
    const reloadedDirty = loadMetaSave(dirtyIdsStorage);
    expect(reloadedDirty.status).toBe('ok');
    if (reloadedDirty.status === 'ok') {
      expect(reloadedDirty.data.unlockedRelicIds).toEqual(['relic_night_lantern']);
      expect(Object.keys(reloadedDirty.data.codex.entries)).toEqual(['echo_eave']);
      expect(reloadedDirty.data.codex.entries['echo_eave']).toEqual({
        speciesId: 'echo_eave',
        seenCount: 3,
        pactedCount: 3,
        discoveredAffixes: ['affix_sharp_fang'],
      });
    }
  });

  // ---------------------------------------------------------------------------
  // [P1-1] Explore-phase empty/dead-party guards + contentless enterBattle dead-lead promotion
  // ---------------------------------------------------------------------------
  it('[P1-1] blocks ALL explore actions when 0 party members are alive and promotes a living bench lead in contentless enterBattle', () => {
    const floor2Base = (() => {
      const start = createRun(83001, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        maxFloors: 5,
        content: CONTENT_PACK,
        shrineChoiceMode: true,
        sanctuaryMode: true,
      });
      return step(
        {
          ...start,
          dungeon: {
            ...start.dungeon,
            playerPos: { ...start.dungeon.stairsPos },
            stairsUnlocked: true,
          },
        },
        { type: 'descend' },
        CONTENT_PACK,
      );
    })();

    const allDeadMembers = floor2Base.party.members.map((m) => ({ ...m, hp: 0 }));
    const openMove = findOpenNeighbor(floor2Base);
    const shrine = floor2Base.dungeon.shrines.find((s) => !s.claimed)!;
    const shrineMove = findAdjacentMove(floor2Base, shrine.pos);
    const sanctuary = floor2Base.dungeon.sanctuaries!.find((s) => !s.used)!;

    const assertExploreGameOver = (res: RunState, label: string): void => {
      expect(res.phase, `${label}: phase`).toBe('gameover');
      expect(res.battle, `${label}: battle null`).toBeNull();
      expect(res.stats.deathCause, `${label}: deathCause`).toBe('party_defeated');
      expect(res.party.members.some((m) => m.hp > 0), `${label}: no resurrection`).toBe(false);
      expect(res.lastEvents, `${label}: phase_changed`).toEqual([
        { type: 'phase_changed', from: 'explore', to: 'gameover' },
      ]);
    };

    for (const [partyLabel, deadParty] of [
      ['all-fainted', { ...floor2Base.party, members: allDeadMembers }],
      ['empty', { ...floor2Base.party, members: [], activeIndex: 0 }],
    ] as const) {
      const deadBase: RunState = {
        ...floor2Base,
        party: deadParty,
        dungeon: {
          ...floor2Base.dungeon,
          encounters: floor2Base.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        },
      };

      // 1. move onto open tile
      assertExploreGameOver(
        step(deadBase, { type: 'move', dir: openMove.dir }, CONTENT_PACK),
        `${partyLabel}: move open`,
      );

      // 2. move onto unclaimed shrine (MUST NOT resurrect via healPartyAtShrine!)
      const adjShrineState: RunState = {
        ...deadBase,
        dungeon: { ...deadBase.dungeon, playerPos: shrineMove.pos },
      };
      assertExploreGameOver(
        step(adjShrineState, { type: 'move', dir: shrineMove.dir }, CONTENT_PACK),
        `${partyLabel}: move shrine`,
      );

      // 3. wait
      assertExploreGameOver(
        step(deadBase, { type: 'wait' }, CONTENT_PACK),
        `${partyLabel}: wait`,
      );

      // 4. interact on shrine (MUST NOT resurrect via healPartyAtShrine!)
      const onShrineState: RunState = {
        ...deadBase,
        dungeon: { ...deadBase.dungeon, playerPos: { ...shrine.pos } },
      };
      assertExploreGameOver(
        step(onShrineState, { type: 'interact' }, CONTENT_PACK),
        `${partyLabel}: interact shrine`,
      );

      // 5. switch_active in explore
      assertExploreGameOver(
        step(deadBase, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK),
        `${partyLabel}: switch_active`,
      );

      // 6. choose_sanctuary ('kindle' MUST NOT resurrect!)
      const pendingSanctuaryState: RunState = {
        ...deadBase,
        dungeon: { ...deadBase.dungeon, playerPos: { ...sanctuary.pos } },
        pendingSanctuaryId: sanctuary.id,
      };
      assertExploreGameOver(
        step(pendingSanctuaryState, { type: 'choose_sanctuary', choice: 'kindle' }, CONTENT_PACK),
        `${partyLabel}: choose_sanctuary kindle`,
      );
      assertExploreGameOver(
        step(pendingSanctuaryState, { type: 'choose_sanctuary', choice: 'meditate' }, CONTENT_PACK),
        `${partyLabel}: choose_sanctuary meditate`,
      );

      // 7. choose_reward with pending shrine offer
      const pendingOfferState: RunState = {
        ...deadBase,
        dungeon: {
          ...deadBase.dungeon,
          playerPos: { ...shrine.pos },
          shrines: deadBase.dungeon.shrines.map((s) =>
            s.id === shrine.id ? { ...s, claimed: true } : s,
          ),
        },
        pendingShrineOffer: {
          shrineId: shrine.id,
          relicIds: ['relic_night_lantern'],
        },
      };
      assertExploreGameOver(
        step(pendingOfferState, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK),
        `${partyLabel}: choose_reward`,
      );
    }

    // 8. Contentless enterBattle with dead activeIndex=0 and living bench index=1 MUST promote bench index=1!
    const contentlessRun = createRun(83002, {
      starterParty: [{ speciesId: 'starter_echo' }, { speciesId: 'starter_corrode' }],
    });
    const enc = contentlessRun.dungeon.encounters.find((e) => !e.resolved)!;
    const adjEnc = findAdjacentMove(contentlessRun, enc.pos);
    const deadLeadContentless: RunState = {
      ...contentlessRun,
      party: {
        ...contentlessRun.party,
        activeIndex: 0,
        members: contentlessRun.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 0, row: 'front' } : { ...m, row: 'back' },
        ),
      },
      dungeon: {
        ...contentlessRun.dungeon,
        playerPos: adjEnc.pos,
        encounters: contentlessRun.dungeon.encounters.map((e) =>
          e.id === enc.id ? e : { ...e, resolved: true },
        ),
      },
    };

    const enteredBattle = step(deadLeadContentless, { type: 'move', dir: adjEnc.dir });
    expect(enteredBattle.phase).toBe('battle');
    expect(enteredBattle.battle).not.toBeNull();
    expect(enteredBattle.party.activeIndex).toBe(1);
    expect(enteredBattle.party.members[1]!.hp).toBeGreaterThan(0);
    expect(enteredBattle.party.members[1]!.row).toBe('front');
    expect(enteredBattle.party.members[0]!.row).toBe('back');
    expect(
      enteredBattle.lastEvents.some(
        (ev) => ev.type === 'active_switched' && ev.fromIndex === 0 && ev.toIndex === 1,
      ),
    ).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // [P1-2] commitSettledRunToStorage QuotaExceededError retry after clearing terminal run
  // ---------------------------------------------------------------------------
  it('[P1-2] retries meta settlement once after clearing RUN_STORAGE_KEY when tight storage quota throws QuotaExceededError', () => {
    const baseRun = createRun(84001, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const probeStorage = new MemoryStorage();
    expect(saveRunState(baseRun, probeStorage, () => 1796200020000).ok).toBe(true);
    const runPayloadLen = probeStorage.getItem(RUN_STORAGE_KEY)!.length;

    const terminalVictory: RunState = {
      ...baseRun,
      phase: 'victory',
      floor: 5,
      maxFloors: 5,
      stats: { ...baseRun.stats, battlesWon: 6, maxFloorReached: 5 },
    };
    const expectedMeta = settleRunToMeta(null, terminalVictory, CONTENT_PACK);
    expect(saveMetaProgress(expectedMeta, probeStorage, () => 1796200021000).ok).toBe(true);
    const metaPayloadLen = probeStorage.getItem(META_STORAGE_KEY)!.length;

    // Quota fits EITHER run OR meta comfortably, but NOT both simultaneously!
    const tightQuota = Math.max(runPayloadLen, metaPayloadLen) + 64;
    expect(tightQuota).toBeLessThan(runPayloadLen + metaPayloadLen);

    const tightStorage = new QuotaLimitedStorage(tightQuota);
    expect(saveRunState(baseRun, tightStorage, () => 1796200020000).ok).toBe(true);
    expect(tightStorage.getItem(RUN_STORAGE_KEY)).not.toBeNull();
    tightStorage.setCalls = 0;
    tightStorage.removeCalls = 0;

    const committed = commitSettledRunToStorage(
      null,
      terminalVictory,
      CONTENT_PACK,
      tightStorage,
      () => 1796200021000,
    );
    expect(committed.metaWrite).toEqual({ ok: true });
    expect(tightStorage.setCalls).toBe(2); // 1st failed with QuotaExceededError -> cleared run -> 2nd succeeded
    expect(tightStorage.removeCalls).toBe(1);
    expect(tightStorage.getItem(RUN_STORAGE_KEY)).toBeNull();

    const reloaded = loadMetaSave(tightStorage);
    expect(reloaded.status).toBe('ok');
    if (reloaded.status === 'ok') {
      expect(reloaded.data.runsCompleted).toBe(1);
      expect(reloaded.data.bestFloor).toBe(5);
    }

    // Permanent quota failure (quota=10 chars) retries once and returns quota_or_write_error while still clearing run
    const tinyStorage = new QuotaLimitedStorage(10);
    tinyStorage.store.set(RUN_STORAGE_KEY, 'stale_run');
    const failedCommit = commitSettledRunToStorage(
      null,
      terminalVictory,
      CONTENT_PACK,
      tinyStorage,
      () => 1796200022000,
    );
    expect(failedCommit.metaWrite).toEqual({ ok: false, reason: 'quota_or_write_error' });
    expect(tinyStorage.setCalls).toBe(2);
    expect(tinyStorage.getItem(RUN_STORAGE_KEY)).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // [P1-3] Fallback starter species save/load symmetry
  // ---------------------------------------------------------------------------
  it('[P1-3] achieves exact save/load symmetry for all 4 fallback starter species with empty skillIds while still rejecting real species with empty skillIds', () => {
    const fallbackIds = [
      'starter_echo',
      'starter_corrode',
      'starter_ember',
      'starter_seal',
    ] as const;

    for (const speciesId of fallbackIds) {
      // 1. Contentless createRun (skillIds: [], fallback wild encounters, fallback starter in codex)
      const storageNoContent = new MemoryStorage();
      const noContentRun = createRun(42, { starterParty: [{ speciesId }] });
      expect(noContentRun.party.members[0]!.skillIds).toEqual([]);
      expect(saveRunState(noContentRun, storageNoContent, () => 1796200030000).ok).toBe(true);
      const loadedNoContent = loadRunSave(storageNoContent);
      expect(loadedNoContent.status, `${speciesId} no-content loadRunSave`).toBe('ok');
      if (loadedNoContent.status === 'ok') {
        expect(stateHash(loadedNoContent.data.state)).toBe(stateHash(noContentRun));
      }

      // 2. Fallback starter WITH CONTENT_PACK (still skillIds: [] since fallback IDs aren't in CONTENT_PACK.species)
      const storageWithContent = new MemoryStorage();
      const withContentRun = createRun(42, {
        starterParty: [{ speciesId }],
        content: CONTENT_PACK,
      });
      expect(withContentRun.party.members[0]!.skillIds).toEqual([]);
      expect(saveRunState(withContentRun, storageWithContent, () => 1796200031000).ok).toBe(true);
      const loadedWithContent = loadRunSave(storageWithContent);
      expect(loadedWithContent.status, `${speciesId} with-content loadRunSave`).toBe('ok');
      if (loadedWithContent.status === 'ok') {
        expect(stateHash(loadedWithContent.data.state)).toBe(stateHash(withContentRun));
      }
    }

    // 3. Invalid non-empty skillIds element on fallback starter MUST still be rejected
    const badSkillStorage = new MemoryStorage();
    const baseFallback = createRun(42, { starterParty: [{ speciesId: 'starter_echo' }] });
    writeHashValidRun(badSkillStorage, {
      ...baseFallback,
      party: {
        ...baseFallback.party,
        members: [{ ...baseFallback.party.members[0]!, skillIds: ['__proto__'] }],
      },
    });
    expect(loadRunSave(badSkillStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 4. Real species with empty skillIds MUST still be rejected
    const realEmptySkillStorage = new MemoryStorage();
    const realRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    writeHashValidRun(realEmptySkillStorage, {
      ...realRun,
      party: {
        ...realRun.party,
        members: [{ ...realRun.party.members[0]!, skillIds: [] }],
      },
    });
    expect(loadRunSave(realEmptySkillStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  // ---------------------------------------------------------------------------
  // [P1-4] Determinism: restart fallback modify_max_hp_bp drift & canonical unlockedRelicIds ordering
  // ---------------------------------------------------------------------------
  it('[P1-4A] undoes non-starting shrine modify_max_hp_bp relics on restart for fallback/unknown species so repeated restarts never drift', () => {
    // 1. Fallback starter ('starter_echo') picks up shrine relic_obsidian_jade (-1200 bp) on Floor 1 & Floor 2, then restarts
    const run0 = createRun(85001, {
      starterParty: [{ speciesId: 'starter_echo' }],
      maxFloors: 5,
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    expect(run0.party.members[0]!.maxHp).toBe(36);

    const shrine = run0.dungeon.shrines.find((s) => !s.claimed)!;
    const withPendingJade: RunState = {
      ...run0,
      dungeon: {
        ...run0.dungeon,
        playerPos: { ...shrine.pos },
        shrines: run0.dungeon.shrines.map((s) =>
          s.id === shrine.id ? { ...s, claimed: true } : s,
        ),
      },
      pendingShrineOffer: {
        shrineId: shrine.id,
        relicIds: ['relic_obsidian_jade'],
      },
    };
    const afterJadePickup = step(withPendingJade, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(afterJadePickup.relics.map((r) => r.id)).toEqual(['relic_obsidian_jade']);
    expect(afterJadePickup.party.members[0]!.maxHp).toBe(32); // 36 * 0.88 = 32

    // Restart after shrine pickup MUST restore clean base maxHp (36), NOT drift at 32!
    const restartedF1 = step(afterJadePickup, { type: 'restart', seed: 85002 }, CONTENT_PACK);
    expect(restartedF1.relics).toEqual([]);
    expect(restartedF1.party.members[0]!.maxHp).toBe(36);
    expect(restartedF1.party.members[0]!.hp).toBe(36);

    // Also test: descend to Floor 2 (36 -> 39), pick up relic_obsidian_jade (39 -> 34), then restart -> MUST still be exact 36!
    const f2 = step(
      {
        ...run0,
        dungeon: { ...run0.dungeon, playerPos: { ...run0.dungeon.stairsPos }, stairsUnlocked: true },
      },
      { type: 'descend' },
      CONTENT_PACK,
    );
    expect(f2.party.members[0]!.maxHp).toBe(39);
    const f2Shrine = f2.dungeon.shrines.find((s) => !s.claimed)!;
    const f2PickedJade = step(
      {
        ...f2,
        dungeon: {
          ...f2.dungeon,
          playerPos: { ...f2Shrine.pos },
          shrines: f2.dungeon.shrines.map((s) =>
            s.id === f2Shrine.id ? { ...s, claimed: true } : s,
          ),
        },
        pendingShrineOffer: { shrineId: f2Shrine.id, relicIds: ['relic_obsidian_jade'] },
      },
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    expect(f2PickedJade.party.members[0]!.maxHp).toBe(34);
    const restartedF2 = step(f2PickedJade, { type: 'restart', seed: 85003 }, CONTENT_PACK);
    expect(restartedF2.party.members[0]!.maxHp).toBe(36);
    expect(restartedF2.party.members[0]!.hp).toBe(36);

    // 2. Starting relic (-800 bp: 36 -> 33) + shrine relic (-1200 bp: 33 -> 29) -> restart restores exact 33!
    const startWithTallies = createRun(85004, {
      starterParty: [{ speciesId: 'starter_echo' }],
      startingRelicIds: ['relic_scorched_tallies'],
      maxFloors: 5,
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    expect(startWithTallies.party.members[0]!.maxHp).toBe(33);
    const s2 = startWithTallies.dungeon.shrines.find((s) => !s.claimed)!;
    const withBothRelics = step(
      {
        ...startWithTallies,
        dungeon: {
          ...startWithTallies.dungeon,
          playerPos: { ...s2.pos },
          shrines: startWithTallies.dungeon.shrines.map((s) =>
            s.id === s2.id ? { ...s, claimed: true } : s,
          ),
        },
        pendingShrineOffer: { shrineId: s2.id, relicIds: ['relic_obsidian_jade'] },
      },
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    expect(withBothRelics.party.members[0]!.maxHp).toBe(29);
    const restartedTallies = step(withBothRelics, { type: 'restart', seed: 85005 }, CONTENT_PACK);
    expect(restartedTallies.startingRelicIds).toEqual(['relic_scorched_tallies']);
    expect(restartedTallies.relics.map((r) => r.id)).toEqual(['relic_scorched_tallies']);
    expect(restartedTallies.party.members[0]!.maxHp).toBe(33);
    expect(restartedTallies.party.members[0]!.hp).toBe(33);

    // 3. Custom non-catalog species (speciesId: 'custom_ruin_beast', maxHp: 80) picks up shrine relic_obsidian_jade (80 -> 70) -> restart restores 80!
    const customRun: RunState = {
      ...withPendingJade,
      party: {
        ...withPendingJade.party,
        members: [
          {
            ...withPendingJade.party.members[0]!,
            speciesId: 'custom_ruin_beast',
            maxHp: 80,
            hp: 80,
          },
        ],
      },
    };
    const customAfterJade = step(customRun, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(customAfterJade.party.members[0]!.maxHp).toBe(70);
    const customRestarted = step(customAfterJade, { type: 'restart', seed: 85006 }, CONTENT_PACK);
    expect(customRestarted.party.members[0]!.maxHp).toBe(80);
    expect(customRestarted.party.members[0]!.hp).toBe(80);
  });

  it('[P1-4B] canonicalizes unlockedRelicIds ordering across saveMetaProgress, mergeMetaFromRun, settleRunToMeta, and computeMetaHash while loading legacy unsorted v2 saves', () => {
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const orderA = ['relic_vermilion_cord', 'relic_bronze_ruler', 'relic_night_lantern'];
    const orderB = ['relic_night_lantern', 'relic_vermilion_cord', 'relic_bronze_ruler'];
    const canonical = ['relic_bronze_ruler', 'relic_night_lantern', 'relic_vermilion_cord'];

    // 1. saveMetaProgress produces identical metaHash and canonical sorted unlockedRelicIds for [A, B, C] vs [B, A, C]
    const storageA = new MemoryStorage();
    const storageB = new MemoryStorage();
    expect(
      saveMetaProgress({ ...baseMeta, unlockedRelicIds: orderA }, storageA, () => 1796200040000).ok,
    ).toBe(true);
    expect(
      saveMetaProgress({ ...baseMeta, unlockedRelicIds: orderB }, storageB, () => 1796200040000).ok,
    ).toBe(true);

    const savedA = JSON.parse(storageA.getItem(META_STORAGE_KEY)!) as MetaSavePayload;
    const savedB = JSON.parse(storageB.getItem(META_STORAGE_KEY)!) as MetaSavePayload;
    expect(savedA.unlockedRelicIds).toEqual(canonical);
    expect(savedB.unlockedRelicIds).toEqual(canonical);
    expect(savedA.metaHash).toBe(savedB.metaHash);
    expect(computeMetaHash({ ...savedA, unlockedRelicIds: orderA })).toBe(savedA.metaHash);
    expect(computeMetaHash({ ...savedB, unlockedRelicIds: orderB })).toBe(savedB.metaHash);

    // 2. mergeMetaFromRun & settleRunToMeta emit canonical sorted unlockedRelicIds regardless of pickup order
    const run = createRun(86001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const runWithRelicsA: RunState = {
      ...run,
      phase: 'victory',
      floor: 5,
      maxFloors: 5,
      relics: orderA.map((id) => ({
        id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
    };
    const runWithRelicsB: RunState = {
      ...runWithRelicsA,
      relics: orderB.map((id) => ({
        id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
    };

    const mergedA = mergeMetaFromRun(null, runWithRelicsA);
    const mergedB = mergeMetaFromRun(null, runWithRelicsB);
    expect(mergedA.unlockedRelicIds).toEqual(canonical);
    expect(mergedB.unlockedRelicIds).toEqual(canonical);

    const settledA = settleRunToMeta(null, runWithRelicsA, CONTENT_PACK);
    const settledB = settleRunToMeta(null, runWithRelicsB, CONTENT_PACK);
    expect(settledA.unlockedRelicIds).toEqual(canonical);
    expect(settledB.unlockedRelicIds).toEqual(canonical);

    // 3. Backward compatibility: pre-R18 legacy v2 save on disk with UNSORTED unlockedRelicIds
    //    and raw-order metaHash MUST still load cleanly via loadMetaSave!
    const legacyStorage = new MemoryStorage();
    const legacyBody: Omit<MetaSavePayload, 'savedAt' | 'metaHash'> = {
      schemaVersion: META_SCHEMA_VERSION,
      codex: savedA.codex,
      unlockedRelicIds: orderA, // unsorted!
      bestFloor: savedA.bestFloor,
      runsCompleted: savedA.runsCompleted,
      runsAttempted: savedA.runsAttempted,
      unlockedStarterIds: savedA.unlockedStarterIds,
      unlockedStartingRelicIds: savedA.unlockedStartingRelicIds,
      unlockedDifficultyIds: savedA.unlockedDifficultyIds,
      unlockedRuleIds: savedA.unlockedRuleIds,
      selectedStarterIds: savedA.selectedStarterIds,
      selectedStartingRelicId: savedA.selectedStartingRelicId,
      selectedDifficultyId: savedA.selectedDifficultyId,
      lastRunSummary: savedA.lastRunSummary,
      lastRunUnlocks: savedA.lastRunUnlocks,
    };
    const legacyRawHash = computePreR18RawMetaHash(legacyBody);
    expect(legacyRawHash).not.toBe(savedA.metaHash);
    legacyStorage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        ...legacyBody,
        savedAt: 1796200041000,
        metaHash: legacyRawHash,
      }),
    );

    const loadedLegacy = loadMetaSave(legacyStorage);
    expect(loadedLegacy.status).toBe('ok');
    if (loadedLegacy.status === 'ok') {
      expect(loadedLegacy.data.metaHash).toBe(savedA.metaHash);
    }

    // Tampered legacy payload (changing a relic ID while keeping old hash) MUST still fail!
    legacyStorage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        ...legacyBody,
        unlockedRelicIds: ['relic_moss_gourd', 'relic_bronze_ruler', 'relic_night_lantern'],
        savedAt: 1796200041000,
        metaHash: legacyRawHash,
      }),
    );
    expect(loadMetaSave(legacyStorage)).toEqual({
      status: 'corrupted',
      reason: 'meta_hash_mismatch',
    });
  });

  // ---------------------------------------------------------------------------
  // RedTeam R1 Regression Tests (Blocker #1, Blocker #2, Minor Nits)
  // ---------------------------------------------------------------------------
  it('[RedTeam Blocker #1] blocks mixed-party fallback encounter smuggling, mixed-party fallback codex inflation, fallback encounters with unlocks/relics, and mixed encounter pools', () => {
    // Build a real Floor 5 abyssal run with CONTENT_PACK
    let realF5 = createRun(87001, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      difficultyId: 'abyssal',
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    for (let f = 1; f < 5; f += 1) {
      realF5 = step(
        {
          ...realF5,
          dungeon: {
            ...realF5.dungeon,
            playerPos: { ...realF5.dungeon.stairsPos },
            stairsUnlocked: true,
            encounters: realF5.dungeon.encounters.map((e) =>
              e.tier === 'boss' ? { ...e, resolved: true } : e,
            ),
          },
        },
        { type: 'descend' },
        CONTENT_PACK,
      );
    }
    expect(realF5.floor).toBe(5);
    expect(realF5.dungeon.isBossFloor).toBe(true);

    const fallbackSample = createRun(87002, { starterParty: [{ speciesId: 'starter_echo' }] });
    const faintedFallbackBench = {
      ...fallbackSample.party.members[0]!,
      uid: 'beast_smuggled_bench',
      row: 'back' as const,
      hp: 0,
      skillIds: [] as readonly string[],
    };

    // 1. Mixed party [echo_eave, corrode_moss, fainted starter_echo] + smuggled boss_ruin_warden & wild_corrode_01 -> MUST REJECT!
    const smuggledEncStorage = new MemoryStorage();
    writeHashValidRun(smuggledEncStorage, {
      ...realF5,
      party: {
        ...realF5.party,
        members: [...realF5.party.members, faintedFallbackBench],
      },
      dungeon: {
        ...realF5.dungeon,
        encounters: realF5.dungeon.encounters.map((e) => ({
          ...e,
          speciesId: e.tier === 'boss' ? 'boss_ruin_warden' : 'wild_corrode_01',
        })),
      },
    });
    expect(loadRunSave(smuggledEncStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 2. Mixed party [echo_eave, starter_corrode] attempting to inflate codex globalBonusBp via fallback starter in codex -> MUST REJECT!
    const baseStandard = createRun(87003, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const fallbackCorrode = createRun(87004, { starterParty: [{ speciesId: 'starter_corrode' }] });
    const inflatedCodex = buildCodexFromPacted(['echo_eave', 'starter_corrode']);
    const mixedCodexStorage = new MemoryStorage();
    writeHashValidRun(mixedCodexStorage, {
      ...baseStandard,
      party: {
        ...baseStandard.party,
        members: [
          baseStandard.party.members[0]!,
          {
            ...fallbackCorrode.party.members[0]!,
            uid: 'beast_mixed_corrode',
            row: 'back' as const,
            skillIds: [] as readonly string[],
          },
        ],
      },
      codex: inflatedCodex,
    });
    expect(loadRunSave(mixedCodexStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 3. Pure fallback party WITH difficultyId / startingRelicIds / CONTENT_PACK relic cannot use fallback encounters -> MUST REJECT!
    const fallbackWithDiffStorage = new MemoryStorage();
    writeHashValidRun(fallbackWithDiffStorage, {
      ...fallbackSample,
      difficultyId: 'ashen',
    });
    expect(loadRunSave(fallbackWithDiffStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const fallbackWithRelicStorage = new MemoryStorage();
    writeHashValidRun(fallbackWithRelicStorage, {
      ...fallbackSample,
      relics: [
        {
          id: 'relic_night_lantern',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
    });
    expect(loadRunSave(fallbackWithRelicStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 4. Pure fallback party with NO relics/difficulty mixing KNOWN_SPECIES_IDS and FALLBACK_ENCOUNTER_SPECIES_IDS on the same floor -> MUST REJECT!
    expect(fallbackSample.dungeon.encounters.length).toBeGreaterThanOrEqual(2);
    const mixedFloorEncStorage = new MemoryStorage();
    writeHashValidRun(mixedFloorEncStorage, {
      ...fallbackSample,
      dungeon: {
        ...fallbackSample.dungeon,
        encounters: fallbackSample.dungeon.encounters.map((e, idx) =>
          idx === 0 ? { ...e, speciesId: 'corrode_moss' } : e,
        ),
      },
    });
    expect(loadRunSave(mixedFloorEncStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  it('[RedTeam Blocker #2] preserves RUN_STORAGE_KEY and avoids retry when commitSettledRunToStorage fails with invalid_meta_fields', () => {
    const storage = new QuotaLimitedStorage(1024 * 1024);
    const activeRun = createRun(88001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(activeRun, storage, () => 1796200050000).ok).toBe(true);
    const runRawBefore = storage.getItem(RUN_STORAGE_KEY)!;
    storage.setCalls = 0;
    storage.removeCalls = 0;

    // Construct a terminal state + custom pack whose settled codex yields totalSpeciesCount: 0 (invalid_meta_fields)
    const emptySpeciesPack = {
      ...CONTENT_PACK,
      species: [],
    };
    const brokenTerminal: RunState = {
      ...activeRun,
      phase: 'gameover',
      codex: {
        entries: {},
        pactedSpeciesCount: 0,
        totalSpeciesCount: 0,
        globalBonusBp: 0,
      },
    };

    const res = commitSettledRunToStorage(
      null,
      brokenTerminal,
      emptySpeciesPack,
      storage,
      () => 1796200051000,
    );
    expect(res.metaWrite).toEqual({ ok: false, reason: 'invalid_meta_fields' });
    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(runRawBefore);
  });

  it('[RedTeam Nits] clamps pathological clock timestamps in safeTimestamp so savedAt stays a safe integer and reloads cleanly', () => {
    const storage = new MemoryStorage();
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    const run = createRun(89001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    expect(saveMetaProgress(meta, storage, () => 1e20).ok).toBe(true);
    const loadedMeta = loadMetaSave(storage);
    expect(loadedMeta.status).toBe('ok');
    if (loadedMeta.status === 'ok') {
      expect(loadedMeta.data.savedAt).toBe(Number.MAX_SAFE_INTEGER);
    }

    expect(saveRunState(run, storage, () => 1e20).ok).toBe(true);
    const loadedRun = loadRunSave(storage);
    expect(loadedRun.status).toBe('ok');
    if (loadedRun.status === 'ok') {
      expect(loadedRun.data.savedAt).toBe(Number.MAX_SAFE_INTEGER);
    }
  });
});
