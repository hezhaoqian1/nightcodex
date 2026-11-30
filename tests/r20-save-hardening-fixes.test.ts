import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/progression';
import {
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  computeMetaHash,
  loadMetaSave,
  loadRunSave,
  parseBootQuery,
  resolveBootPlan,
  saveMetaProgress,
  saveRunState,
  type MetaSavePayload,
  type StorageLike,
} from '../src/save/storage';
import { findPath } from '../src/sim/dungeon/movement';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type CodexSnapshot,
  type Direction,
  type RunState,
} from '../src/sim/index';

class SpyStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public removeCalls = 0;

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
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
      savedAt: 1796400000000,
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

function stepDir(
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): Direction | null {
  if (to.x > from.x) return 'right';
  if (to.x < from.x) return 'left';
  if (to.y > from.y) return 'down';
  if (to.y < from.y) return 'up';
  return null;
}

function walkIntoEncounter(
  initial: RunState,
  predicate: (enc: RunState['dungeon']['encounters'][number]) => boolean = () => true,
  content?: typeof CONTENT_PACK,
): RunState {
  let state = initial;
  for (let i = 0; i < 120 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => !e.resolved && predicate(e));
    if (enc === undefined) break;
    const path = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (path === null || path.length < 2) break;
    const dir = stepDir(state.dungeon.playerPos, path[1]!);
    if (dir === null) break;
    state = step(state, { type: 'move', dir }, content);
  }
  if (state.phase === 'battle' && state.battle !== null) {
    return state;
  }
  throw new Error('Failed to walk into battle with encounter');
}

function stepIntoEncounter(
  state: RunState,
  predicate: (enc: RunState['dungeon']['encounters'][number]) => boolean = () => true,
  content?: typeof CONTENT_PACK,
): RunState {
  const enc = state.dungeon.encounters.find((e) => !e.resolved && predicate(e));
  if (enc === undefined) {
    throw new Error('Expected matching unresolved encounter');
  }
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = enc.pos.x - d.dx;
    const py = enc.pos.y - d.dy;
    if (px >= 0 && py >= 0 && px < width && py < height && tiles[py * width + px] !== 'wall') {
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
      const entered = step(positioned, { type: 'move', dir: d.dir }, content);
      if (entered.phase === 'battle' && entered.battle !== null) {
        return entered;
      }
    }
  }
  throw new Error('Failed to enter battle with encounter');
}

function computeRawOrderMetaHash(payload: Omit<MetaSavePayload, 'savedAt' | 'metaHash'>): string {
  // Independent FNV-1a 64-bit encoder using exact raw unlockedRelicIds order (no re-sorting)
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

describe('R20 Save Hardening Fixes (Findings 3, 4, 5)', () => {
  // ---------------------------------------------------------------------------
  // [R20 Finding 3 — P1] resolveBootPlan slot protection & no implicit global localStorage mutation
  // ---------------------------------------------------------------------------
  it('[Finding 3] preserves valid non-standard RUN_STORAGE_KEY when metaResult is version_mismatch / corrupted / storage_unavailable and never mutates globalThis.localStorage when storage is omitted', () => {
    const storage = new SpyStorage();
    const validAbyssalRun = createRun(91001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      difficultyId: 'abyssal',
      startingRelicIds: ['relic_night_lantern'],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(validAbyssalRun, storage, () => 1796400001000).ok).toBe(true);
    const savedRunRaw = storage.getItem(RUN_STORAGE_KEY)!;
    const loadedRun = loadRunSave(storage);
    expect(loadedRun.status).toBe('ok');

    const unreadableMetaCases = [
      { label: 'version_mismatch', meta: { status: 'version_mismatch', foundVersion: 99 } as const },
      { label: 'corrupted (invalid_json)', meta: { status: 'corrupted', reason: 'invalid_json' } as const },
      {
        label: 'corrupted (meta_hash_mismatch)',
        meta: { status: 'corrupted', reason: 'meta_hash_mismatch' } as const,
      },
      {
        label: 'empty (storage_unavailable)',
        meta: { status: 'empty', reason: 'storage_unavailable' } as const,
      },
    ];

    for (const tc of unreadableMetaCases) {
      for (const search of ['', '?resume=1']) {
        storage.removeCalls = 0;
        const plan = resolveBootPlan(parseBootQuery(search), tc.meta, loadedRun, {
          defaultSeed: 9001,
          defaultFloors: 5,
          authoritativeTotalSpecies: CONTENT_PACK.species.length,
          storage,
        });
        expect(plan.mode, `${tc.label} (${search}): mode fresh (R18 anti-tamper)`).toBe('fresh');
        expect(plan.resumedState, `${tc.label} (${search}): resumedState null`).toBeNull();
        expect(plan.persistRun, `${tc.label} (${search}): persistRun false (protects run slot)`).toBe(false);
        expect(plan.persistMeta, `${tc.label} (${search}): persistMeta false (protects meta slot)`).toBe(false);
        expect(plan.notice, `${tc.label} (${search}): notice run_degraded`).toBe('run_degraded');
        expect(storage.removeCalls, `${tc.label} (${search}): zero removeItem calls`).toBe(0);
        expect(storage.getItem(RUN_STORAGE_KEY), `${tc.label} (${search}): RUN_STORAGE_KEY preserved`).toBe(
          savedRunRaw,
        );
      }
    }

    // Standard run STILL resumes cleanly under version_mismatch meta (slot protection only blocks unverified non-standard unlocks)
    const standardStorage = new SpyStorage();
    const standardRun = createRun(91002, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(standardRun, standardStorage, () => 1796400002000).ok).toBe(true);
    const loadedStandard = loadRunSave(standardStorage);
    const stdPlan = resolveBootPlan(
      parseBootQuery(''),
      { status: 'version_mismatch', foundVersion: 99 },
      loadedStandard,
      { defaultSeed: 9001, defaultFloors: 5, storage: standardStorage },
    );
    expect(stdPlan.mode).toBe('resume');
    expect(stdPlan.persistRun).toBe(true);
    expect(stdPlan.persistMeta).toBe(false);

    // Omitting `storage` & `defaults.storage` MUST NOT touch globalThis.localStorage even when meta authoritatively rejects the run!
    const globalSpy = new SpyStorage();
    globalSpy.setItem(RUN_STORAGE_KEY, savedRunRaw);
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: globalSpy,
      });

      const lockedMetaStorage = new SpyStorage();
      const lockedMeta: MetaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        codex: buildCodexFromPacted(['echo_eave']),
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      };
      expect(saveMetaProgress(lockedMeta, lockedMetaStorage, () => 1796400003000).ok).toBe(true);
      const loadedLockedMeta = loadMetaSave(lockedMetaStorage);
      expect(loadedLockedMeta.status).toBe('ok');

      // Case A: authoritative ok meta rejecting abyssal run, NO storage passed
      const planNoStorageOk = resolveBootPlan(
        parseBootQuery(''),
        loadedLockedMeta,
        loadedRun,
        { defaultSeed: 9001, defaultFloors: 5 },
      );
      expect(planNoStorageOk.mode).toBe('fresh');
      expect(planNoStorageOk.notice).toBe('run_degraded');
      expect(globalSpy.removeCalls).toBe(0);
      expect(globalSpy.getItem(RUN_STORAGE_KEY)).toBe(savedRunRaw);

      // Case B: authoritative empty(not_found) meta rejecting abyssal run under ?resume=1, NO storage passed
      const planNoStorageEmpty = resolveBootPlan(
        parseBootQuery('?resume=1'),
        { status: 'empty', reason: 'not_found' },
        loadedRun,
        { defaultSeed: 9001, defaultFloors: 5 },
      );
      expect(planNoStorageEmpty.mode).toBe('fresh');
      expect(planNoStorageEmpty.notice).toBe('run_degraded');
      expect(globalSpy.removeCalls).toBe(0);
      expect(globalSpy.getItem(RUN_STORAGE_KEY)).toBe(savedRunRaw);
    } finally {
      if (origDesc !== undefined) {
        Object.defineProperty(globalThis, 'localStorage', origDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });

  // ---------------------------------------------------------------------------
  // [R20 Finding 4a — P2] Mixed-party & non-empty skillIds fallback starter loopholes
  // ---------------------------------------------------------------------------
  it('[Finding 4a] rejects mixed parties containing fallback starters AND rejects fallback starters carrying non-empty skillIds while accepting genuine pure fallback parties', () => {
    const contentRun = createRun(92001, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const pureFallbackRun = createRun(92002, {
      starterParty: [{ speciesId: 'starter_echo' }],
      maxFloors: 5,
    });

    // 1. Mixed party [echo_eave, starter_echo (carrying arbitrary/boss skillIds)] -> MUST REJECT!
    const sMixedWithBossSkills = new SpyStorage();
    writeHashValidRun(sMixedWithBossSkills, {
      ...contentRun,
      party: {
        ...contentRun.party,
        members: [
          contentRun.party.members[0]!,
          {
            ...pureFallbackRun.party.members[0]!,
            uid: 'beast_smuggled_boss_skills',
            row: 'back',
            skillIds: ['seal_shackle', 'ember_pyre', 'corrode_seep'],
          },
        ],
      },
    });
    expect(loadRunSave(sMixedWithBossSkills)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 2. Mixed party [echo_eave, starter_echo (with empty skillIds)] -> MUST REJECT!
    const sMixedEmptySkills = new SpyStorage();
    writeHashValidRun(sMixedEmptySkills, {
      ...contentRun,
      party: {
        ...contentRun.party,
        members: [
          contentRun.party.members[0]!,
          {
            ...pureFallbackRun.party.members[0]!,
            uid: 'beast_smuggled_empty_skills',
            row: 'back',
            skillIds: [],
          },
        ],
      },
    });
    expect(loadRunSave(sMixedEmptySkills)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 3. Pure fallback starter party carrying non-empty skillIds -> MUST REJECT!
    const sPureWithSkills = new SpyStorage();
    writeHashValidRun(sPureWithSkills, {
      ...pureFallbackRun,
      party: {
        ...pureFallbackRun.party,
        members: [{ ...pureFallbackRun.party.members[0]!, skillIds: ['ember_pyre'] }],
      },
    });
    expect(loadRunSave(sPureWithSkills)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 4. Genuine pure fallback party (multi-member, skillIds: []) -> MUST ACCEPT!
    const sPureOk = new SpyStorage();
    const legitPureFallback = createRun(92003, {
      starterParty: [{ speciesId: 'starter_echo' }, { speciesId: 'starter_corrode' }],
      maxFloors: 5,
    });
    expect(saveRunState(legitPureFallback, sPureOk, () => 1796400010000).ok).toBe(true);
    const loadedPure = loadRunSave(sPureOk);
    expect(loadedPure.status).toBe('ok');
    if (loadedPure.status === 'ok') {
      expect(stateHash(loadedPure.data.state)).toBe(stateHash(legitPureFallback));
    }
  });

  // ---------------------------------------------------------------------------
  // [R20 Finding 4b — P2] Contentless battle save/load round-trip (common + boss) + anti-tamper
  // ---------------------------------------------------------------------------
  it('[Finding 4b] achieves exact save/load symmetry for real contentless createRun(42) battles (common & boss) while rejecting forged fallback enemies and codex inflation', () => {
    // 1. Real contentless createRun(42) walked legitimately into an actual common battle via step(...)
    const run42 = createRun(42, { starterParty: [{ speciesId: 'starter_echo' }] });
    const commonBattle = walkIntoEncounter(run42, (e) => e.tier !== 'boss');
    expect(commonBattle.phase).toBe('battle');
    expect(commonBattle.battle).not.toBeNull();
    const commonEnemy = commonBattle.battle!.enemies[0]!;
    expect(commonEnemy.speciesId).toMatch(/^wild_/);
    expect(commonEnemy.skillIds).toEqual(['basic_strike']);
    expect(commonBattle.codex.entries[commonEnemy.speciesId]).toEqual({
      speciesId: commonEnemy.speciesId,
      seenCount: 1,
      pactedCount: 0,
      discoveredAffixes: [],
    });

    const memCommon = new SpyStorage();
    expect(saveRunState(commonBattle, memCommon, () => 1796400020000).ok).toBe(true);
    const loadedCommon = loadRunSave(memCommon);
    expect(loadedCommon.status).toBe('ok');
    if (loadedCommon.status === 'ok') {
      expect(stateHash(loadedCommon.data.state)).toBe(stateHash(commonBattle));
      // Stepping both original and resumed state produces identical next stateHash
      const nextOrig = step(commonBattle, { type: 'use_skill', skillIndex: 0 });
      const nextResumed = step(loadedCommon.data.state, { type: 'use_skill', skillIndex: 0 });
      expect(stateHash(nextResumed)).toBe(stateHash(nextOrig));
    }

    // 2. Real contentless boss battle (descend createRun(42) to Floor 3 boss_ruin_warden)
    let bossFloorRun = createRun(42, {
      starterParty: [{ speciesId: 'starter_echo' }],
      maxFloors: 5,
    });
    for (let f = 1; f < 3; f += 1) {
      bossFloorRun = step(
        {
          ...bossFloorRun,
          dungeon: {
            ...bossFloorRun.dungeon,
            playerPos: { ...bossFloorRun.dungeon.stairsPos },
            stairsUnlocked: true,
          },
        },
        { type: 'descend' },
      );
    }
    expect(bossFloorRun.floor).toBe(3);
    expect(bossFloorRun.dungeon.isBossFloor).toBe(true);
    const bossBattle = stepIntoEncounter(bossFloorRun, (e) => e.tier === 'boss');
    expect(bossBattle.phase).toBe('battle');
    expect(bossBattle.battle!.isBoss).toBe(true);
    expect(bossBattle.battle!.enemies[0]!.speciesId).toBe('boss_ruin_warden');
    expect(bossBattle.battle!.pactFactors.breakdown.baseBp).toBe(2500);
    expect(bossBattle.battle!.pactFactors.bondCondition).toEqual({ kind: 'shield_broken' });

    const memBoss = new SpyStorage();
    expect(saveRunState(bossBattle, memBoss, () => 1796400021000).ok).toBe(true);
    const loadedBoss = loadRunSave(memBoss);
    expect(loadedBoss.status).toBe('ok');
    if (loadedBoss.status === 'ok') {
      expect(stateHash(loadedBoss.data.state)).toBe(stateHash(bossBattle));
    }

    // 2b. Contentless battle -> flee back to explore (codex retains seen-only fallback species) -> save/load succeeds!
    const fledExplore = step(commonBattle, { type: 'flee' });
    expect(fledExplore.phase).toBe('explore');
    expect(fledExplore.codex.entries[commonEnemy.speciesId]?.seenCount).toBeGreaterThanOrEqual(1);
    expect(fledExplore.codex.entries[commonEnemy.speciesId]?.pactedCount).toBe(0);
    const memFled = new SpyStorage();
    expect(saveRunState(fledExplore, memFled, () => 1796400022000).ok).toBe(true);
    const loadedFled = loadRunSave(memFled);
    expect(loadedFled.status).toBe('ok');
    if (loadedFled.status === 'ok') {
      expect(stateHash(loadedFled.data.state)).toBe(stateHash(fledExplore));
    }

    // 3. Anti-tamper: forging pactedCount: 1 on fallback encounter species in codex MUST be rejected (blocks globalBonusBp inflation)
    const sForgedCodex = new SpyStorage();
    const inflatedEntries: Record<string, CodexEntry> = {
      ...commonBattle.codex.entries,
      [commonEnemy.speciesId]: {
        speciesId: commonEnemy.speciesId,
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: [],
      },
    };
    writeHashValidRun(sForgedCodex, {
      ...commonBattle,
      codex: {
        entries: inflatedEntries,
        pactedSpeciesCount: 2,
        totalSpeciesCount: commonBattle.codex.totalSpeciesCount,
        globalBonusBp: Math.floor((2 * 1000) / commonBattle.codex.totalSpeciesCount),
      },
    });
    expect(loadRunSave(sForgedCodex)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 4. Anti-tamper: smuggling real/boss skills or affixes onto fallback battle enemy MUST be rejected
    const sForgedEnemySkill = new SpyStorage();
    writeHashValidRun(sForgedEnemySkill, {
      ...commonBattle,
      battle: {
        ...commonBattle.battle!,
        enemies: [{ ...commonEnemy, skillIds: ['ember_pyre'] }],
      },
    });
    expect(loadRunSave(sForgedEnemySkill)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const sForgedEnemyAffix = new SpyStorage();
    writeHashValidRun(sForgedEnemyAffix, {
      ...commonBattle,
      battle: {
        ...commonBattle.battle!,
        enemies: [{ ...commonEnemy, affixes: ['affix_sharp_fang'] }],
      },
    });
    expect(loadRunSave(sForgedEnemyAffix)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 5. Anti-tamper: forging pactFactors.baseBp or bondCondition on contentless boss battle MUST be rejected
    const sForgedBossPact = new SpyStorage();
    writeHashValidRun(sForgedBossPact, {
      ...bossBattle,
      battle: {
        ...bossBattle.battle!,
        pactFactors: {
          ...bossBattle.battle!.pactFactors,
          bondCondition: null,
          conditionMet: true,
        },
      },
    });
    expect(loadRunSave(sForgedBossPact)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 6. Anti-tamper: pure fallback party on a CONTENT_PACK floor (known encounters) smuggling wild_corrode_01 into battle.enemies MUST be rejected
    const contentFallbackRun = createRun(42, {
      starterParty: [{ speciesId: 'starter_echo' }],
      content: CONTENT_PACK,
    });
    const contentFallbackBattle = stepIntoEncounter(contentFallbackRun, () => true, CONTENT_PACK);
    const sSmuggledIntoContent = new SpyStorage();
    writeHashValidRun(sSmuggledIntoContent, {
      ...contentFallbackBattle,
      battle: {
        ...contentFallbackBattle.battle!,
        enemies: [
          {
            ...commonEnemy,
            uid: contentFallbackBattle.battle!.enemies[0]!.uid,
          },
        ],
        pactTargetUid: contentFallbackBattle.battle!.enemies[0]!.uid,
        pactFactors: commonBattle.battle!.pactFactors,
      },
    });
    expect(loadRunSave(sSmuggledIntoContent)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  // ---------------------------------------------------------------------------
  // [R20 Finding 5 — P2] loadMetaSave canonicalizes data.unlockedRelicIds on legacy raw-order v2 & v1->v2 migration
  // ---------------------------------------------------------------------------
  it('[Finding 5] canonicalizes data.unlockedRelicIds to sorted code-unit order on legacy raw-order v2 saves and v1->v2 migrated saves so data matches metaHash', () => {
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const unsortedRelics = ['relic_vermilion_cord', 'relic_bronze_ruler', 'relic_night_lantern'];
    const canonicalRelics = ['relic_bronze_ruler', 'relic_night_lantern', 'relic_vermilion_cord'];

    // 1. Pre-R18 legacy v2 save with UNSORTED unlockedRelicIds & raw-order metaHash
    const refStorage = new SpyStorage();
    expect(
      saveMetaProgress({ ...baseMeta, unlockedRelicIds: unsortedRelics }, refStorage, () => 1796400030000).ok,
    ).toBe(true);
    const refSaved = JSON.parse(refStorage.getItem(META_STORAGE_KEY)!) as MetaSavePayload;

    const legacyV2Body: Omit<MetaSavePayload, 'savedAt' | 'metaHash'> = {
      schemaVersion: META_SCHEMA_VERSION,
      codex: refSaved.codex,
      unlockedRelicIds: unsortedRelics,
      bestFloor: refSaved.bestFloor,
      runsCompleted: refSaved.runsCompleted,
      runsAttempted: refSaved.runsAttempted,
      unlockedStarterIds: refSaved.unlockedStarterIds,
      unlockedStartingRelicIds: refSaved.unlockedStartingRelicIds,
      unlockedDifficultyIds: refSaved.unlockedDifficultyIds,
      unlockedRuleIds: refSaved.unlockedRuleIds,
      selectedStarterIds: refSaved.selectedStarterIds,
      selectedStartingRelicId: refSaved.selectedStartingRelicId,
      selectedDifficultyId: refSaved.selectedDifficultyId,
      lastRunSummary: refSaved.lastRunSummary,
      lastRunUnlocks: refSaved.lastRunUnlocks,
    };
    const legacyRawHash = computeRawOrderMetaHash(legacyV2Body);
    expect(legacyRawHash).not.toBe(refSaved.metaHash);

    const legacyV2Storage = new SpyStorage();
    legacyV2Storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        ...legacyV2Body,
        savedAt: 1796400031000,
        metaHash: legacyRawHash,
      }),
    );

    const loadedLegacyV2 = loadMetaSave(legacyV2Storage);
    expect(loadedLegacyV2.status).toBe('ok');
    if (loadedLegacyV2.status === 'ok') {
      expect(loadedLegacyV2.data.unlockedRelicIds).toEqual(canonicalRelics);
      expect(loadedLegacyV2.data.metaHash).toBe(refSaved.metaHash);
      expect(computeMetaHash(loadedLegacyV2.data)).toBe(loadedLegacyV2.data.metaHash);
      // Strict raw-order hash of returned data ALSO matches metaHash (no unsorted drift!)
      expect(computeRawOrderMetaHash(loadedLegacyV2.data)).toBe(loadedLegacyV2.data.metaHash);
    }

    // 2. Legacy v1 -> v2 migration with UNSORTED unlockedRelicIds
    const legacyV1Storage = new SpyStorage();
    legacyV1Storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 1796400032000,
        codex: buildCodexFromPacted(CONTENT_PACK.species.slice(0, 6).map((s) => s.id)),
        unlockedRelicIds: unsortedRelics,
        bestFloor: 3,
        runsCompleted: 0,
        runsAttempted: 2,
      }),
    );

    const loadedV1 = loadMetaSave(legacyV1Storage);
    expect(loadedV1.status).toBe('ok');
    if (loadedV1.status === 'ok') {
      expect(loadedV1.data.migratedFromVersion).toBe(1);
      expect(loadedV1.data.unlockedRelicIds).toEqual(canonicalRelics);
      expect(computeMetaHash(loadedV1.data)).toBe(loadedV1.data.metaHash);
      // Strict raw-order hash of returned migrated data ALSO matches metaHash!
      expect(computeRawOrderMetaHash(loadedV1.data)).toBe(loadedV1.data.metaHash);

      // Re-saving & reloading produces exact same canonical unlockedRelicIds and metaHash
      expect(saveMetaProgress(loadedV1.data, legacyV1Storage, () => 1796400033000).ok).toBe(true);
      const reloadedV2 = loadMetaSave(legacyV1Storage);
      expect(reloadedV2.status).toBe('ok');
      if (reloadedV2.status === 'ok') {
        expect(reloadedV2.data.unlockedRelicIds).toEqual(canonicalRelics);
        expect(reloadedV2.data.metaHash).toBe(loadedV1.data.metaHash);
      }
    }
  });
});
